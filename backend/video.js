// Video uploads: compress with ffmpeg on this machine, then store in Cloudflare R2.
// Nothing video-related is written to the repo, so git and the VPS stay small.
//
//   mode "loop"   → muted clip that plays like a moving photo (audio removed)
//   mode "player" → clip with sound, shown with player controls
import { execFile } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { promisify } from 'node:util';
import { AwsClient } from 'aws4fetch';

const run = promisify(execFile);

const env = process.env;
export const r2 = {
  accountId: env.R2_ACCOUNT_ID,
  accessKeyId: env.R2_ACCESS_KEY_ID,
  secretAccessKey: env.R2_SECRET_ACCESS_KEY,
  bucket: env.R2_BUCKET,
  publicUrl: (env.R2_PUBLIC_URL || '').replace(/\/+$/, ''),
  // Override only for testing; normally derived from the account id.
  endpoint: (env.R2_ENDPOINT || (env.R2_ACCOUNT_ID ? `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com` : '')).replace(/\/+$/, ''),
};
const missing = ['R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET', 'R2_PUBLIC_URL'].filter((k) => !env[k]);
if (!env.R2_ACCOUNT_ID && !env.R2_ENDPOINT) missing.unshift('R2_ACCOUNT_ID');
export const r2Missing = missing;

const client = missing.length ? null : new AwsClient({ accessKeyId: r2.accessKeyId, secretAccessKey: r2.secretAccessKey, service: 's3', region: 'auto' });

export async function hasFfmpeg() {
  try {
    await run('ffmpeg', ['-version']);
    return true;
  } catch {
    return false;
  }
}

/** Upload a local file to R2 and return its public URL. */
async function put(key, file, contentType) {
  const body = await readFile(file);
  const res = await client.fetch(`${r2.endpoint}/${r2.bucket}/${key}`, {
    method: 'PUT',
    body,
    headers: { 'Content-Type': contentType, 'Cache-Control': 'public, max-age=31536000, immutable' },
  });
  if (!res.ok) throw new Error(`R2 upload failed (${res.status}): ${(await res.text()).slice(0, 300)}`);
  return `${r2.publicUrl}/${key}`;
}

/** R2 objects are cached as immutable, so never overwrite: use name-2, name-3… if taken. */
async function freeKey(key) {
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? key : `${key}-${n}`;
    const res = await client.fetch(`${r2.endpoint}/${r2.bucket}/${candidate}.mp4`, { method: 'HEAD' });
    if (res.status === 404) return candidate;
    if (!res.ok) throw new Error(`R2 check failed (${res.status})`);
  }
}

/**
 * Compress `input`, make a poster frame, upload both.
 * Long side is capped at 1280px and frame rate at 30fps; output starts playing before it fully downloads.
 */
export async function processVideo(input, workBase, key, mode) {
  if (client === null) throw new Error(`R2 is not configured. Missing in .env: ${missing.join(', ')}`);
  if (!(await hasFfmpeg())) throw new Error('ffmpeg is not installed on this machine (sudo apt install ffmpeg).');

  const mp4 = `${workBase}.mp4`;
  const jpg = `${workBase}.jpg`;
  // Cap frame rate at 30fps (phones often record 60fps, which doubles the size for no visible gain in a loop).
  const { stdout: rateOut } = await run('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=r_frame_rate', '-of', 'csv=p=0', input]);
  const [num, den] = rateOut.trim().split('/').map(Number);
  const fps = den ? num / den : num;
  const scale = "scale='if(gt(iw,ih),min(1280,iw),-2)':'if(gt(iw,ih),-2,min(1280,ih))'" + (fps > 30 ? ',fps=30' : '');
  const audio = mode === 'player' ? ['-c:a', 'aac', '-b:a', '128k'] : ['-an'];
  await run('ffmpeg', ['-y', '-v', 'error', '-i', input, '-vf', scale, '-c:v', 'libx264', '-preset', 'slow', '-crf', mode === 'player' ? '26' : '28',
    '-pix_fmt', 'yuv420p', '-movflags', '+faststart', ...audio, mp4], { maxBuffer: 1 << 24 });
  await run('ffmpeg', ['-y', '-v', 'error', '-i', mp4, '-vf', 'thumbnail', '-frames:v', '1', '-q:v', '4', jpg]);

  const { stdout } = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=width,height', '-of', 'json', mp4]);
  const probe = JSON.parse(stdout);
  const v = (probe.streams || []).find((s) => s.width) || {};

  key = await freeKey(key);
  const url = await put(`${key}.mp4`, mp4, 'video/mp4');
  const poster = await put(`${key}.jpg`, jpg, 'image/jpeg');
  return {
    url,
    poster,
    width: v.width,
    height: v.height,
    duration: Math.round(Number(probe.format?.duration || 0)),
    sizeMB: Number(((await stat(mp4)).size / 1048576).toFixed(1)),
  };
}

// ---------- listing / deleting (used by the "Unused files" page) ----------
export const r2Ready = () => client !== null;

/** All objects in the bucket: [{ key, size }]. */
export async function listObjects() {
  if (!client) return [];
  const out = [];
  let token = '';
  do {
    const qs = new URLSearchParams({ 'list-type': '2', 'max-keys': '1000', ...(token ? { 'continuation-token': token } : {}) });
    const res = await client.fetch(`${r2.endpoint}/${r2.bucket}?${qs}`);
    if (!res.ok) throw new Error(`R2 list failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
    const xml = await res.text();
    for (const m of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
      const key = m[1].match(/<Key>([\s\S]*?)<\/Key>/)?.[1];
      const size = Number(m[1].match(/<Size>(\d+)<\/Size>/)?.[1] || 0);
      if (key) out.push({ key: key.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>'), size });
    }
    token = /<IsTruncated>true<\/IsTruncated>/.test(xml) ? xml.match(/<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/)?.[1] || '' : '';
  } while (token);
  return out;
}

export async function deleteObject(key) {
  const res = await client.fetch(`${r2.endpoint}/${r2.bucket}/${key.split('/').map(encodeURIComponent).join('/')}`, { method: 'DELETE' });
  if (!res.ok && res.status !== 404) throw new Error(`R2 delete failed (${res.status})`);
}

export const publicUrlFor = (key) => `${r2.publicUrl}/${key}`;
