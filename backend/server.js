// Local admin backend for the portfolio.
// Reads/writes content/*.json and stores uploads in frontend/public/<section>/<id>/img,
// so every change lives in the repo and ships with the static build.
import express from 'express';
import multer from 'multer';
import { writeWebp, isThumb } from './images.js';
import { processVideo, r2Missing, hasFfmpeg, r2Ready, listObjects, deleteObject, publicUrlFor } from './video.js';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { mkdir, readFile, readdir, rename, writeFile, copyFile, stat, rm, mkdtemp, unlink } from 'node:fs/promises';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CONTENT_DIR = path.join(ROOT, 'content');
const BACKUP_DIR = path.join(CONTENT_DIR, '.backup');
const PUBLIC_DIR = path.join(ROOT, 'frontend', 'public');

const PORT = Number(process.env.ADMIN_PORT || 4000);
const HOST = process.env.ADMIN_HOST || '127.0.0.1';
const FRONTEND_URL = process.env.FRONTEND_URL || 'http://localhost:4321';

const COLLECTIONS = {
  site: 'object',
  projects: 'array',
  awards: 'array',
  blogs: 'array',
};
const IMAGE_EXT = /\.(png|jpe?g|webp|gif|avif|svg)$/i;
const SLUG = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

const app = express();
app.use(express.json({ limit: '5mb' }));

// ---------- helpers ----------
const contentFile = (name) => path.join(CONTENT_DIR, `${name}.json`);

async function readJson(name) {
  return JSON.parse(await readFile(contentFile(name), 'utf8'));
}

/** Atomic write with a timestamped backup of the previous version. */
async function writeJson(name, data) {
  const file = contentFile(name);
  await mkdir(BACKUP_DIR, { recursive: true });
  try {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    await copyFile(file, path.join(BACKUP_DIR, `${name}.${stamp}.json`));
  } catch {
    /* first write, nothing to back up */
  }
  const tmp = `${file}.tmp`;
  await writeFile(tmp, JSON.stringify(data, null, 2) + '\n');
  await rename(tmp, file);
}

function validate(name, data) {
  const kind = COLLECTIONS[name];
  if (kind === 'object') {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return 'Expected an object';
    return null;
  }
  if (!Array.isArray(data)) return 'Expected an array';
  const ids = new Set();
  for (const [i, item] of data.entries()) {
    if (!item || typeof item !== 'object') return `Item ${i + 1} is not an object`;
    if (!item.id || !SLUG.test(item.id)) return `Item ${i + 1} ("${item.title || ''}") needs an id using only letters, numbers, - and _`;
    if (ids.has(item.id)) return `Duplicate id "${item.id}"`;
    ids.add(item.id);
  }
  return null;
}

const safeSegment = (s = '') => String(s).replace(/[^A-Za-z0-9_-]/g, '-').replace(/-+/g, '-').slice(0, 60) || 'misc';

// ---------- content API ----------
app.get('/api/config', async (_req, res) =>
  res.json({ frontendUrl: FRONTEND_URL, collections: Object.keys(COLLECTIONS), video: { r2Missing, ffmpeg: await hasFfmpeg() } }),
);

app.get('/api/content/:name', async (req, res) => {
  const { name } = req.params;
  if (!COLLECTIONS[name]) return res.status(404).json({ error: 'Unknown collection' });
  res.json(await readJson(name));
});

app.put('/api/content/:name', async (req, res) => {
  const { name } = req.params;
  if (!COLLECTIONS[name]) return res.status(404).json({ error: 'Unknown collection' });
  const error = validate(name, req.body);
  if (error) return res.status(400).json({ error });
  await writeJson(name, req.body);
  res.json({ ok: true, savedAt: new Date().toISOString() });
});

// ---------- uploads ----------
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 50 * 1024 * 1024 } });

// Media layout (same for hand-added and admin-uploaded files):
//   /<section>/<id>/img/<name>.webp   for projects, awards and blogs (+ <name>.thumb.webp)
//   /assets/<name>                    for site-wide files (portrait, banner, résumé)
const SECTIONS = new Set(['projects', 'awards', 'blogs']);

/** Map the admin's folder hint ("site" or "<section>/<id>") to a public URL folder. */
function mediaFolder(hint = '') {
  const [section, id] = String(hint).split('/');
  if (SECTIONS.has(section) && id) return `/${section}/${safeSegment(id)}/img`;
  return '/assets';
}

/** Clean, readable file name; adds -2, -3… instead of overwriting. */
function freeName(dirAbs, name, ext) {
  const base = safeSegment(name).toLowerCase().replace(/_/g, '-').replace(/^-+|-+$/g, '') || 'file';
  let candidate = `${base}${ext}`;
  for (let n = 2; existsSync(path.join(dirAbs, candidate)); n++) candidate = `${base}-${n}${ext}`;
  return candidate;
}

app.post('/api/upload', upload.array('files', 50), async (req, res) => {
  const folder = mediaFolder(req.body.folder);
  const dir = path.join(PUBLIC_DIR, folder);
  await mkdir(dir, { recursive: true });

  const urls = [];
  for (const file of req.files || []) {
    const parsed = path.parse(file.originalname);
    let outName;
    // Raster images become a resized WebP plus a .thumb.webp, with EXIF/GPS data stripped.
    if (/^image\/(png|jpe?g|webp|avif|heic|heif|tiff)$/i.test(file.mimetype)) {
      outName = freeName(dir, parsed.name, '.webp');
      await writeWebp(file.buffer, path.join(dir, outName));
    } else {
      outName = freeName(dir, parsed.name, parsed.ext.toLowerCase());
      await writeFile(path.join(dir, outName), file.buffer);
    }
    urls.push(`${folder}/${outName}`);
  }
  res.json({ urls });
});

// Videos: compressed locally with ffmpeg, stored in Cloudflare R2 (never in the repo).
const videoUpload = multer({ dest: os.tmpdir(), limits: { fileSize: 4 * 1024 * 1024 * 1024 } });

app.post('/api/upload-video', videoUpload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file received' });
  const mode = req.body.mode === 'player' ? 'player' : 'loop';
  const folder = mediaFolder(req.body.folder).replace(/\/img$/, '/video').replace(/^\/assets$/, '/assets/video').slice(1);
  const base = safeSegment(path.parse(req.file.originalname).name).toLowerCase().replace(/_/g, '-').replace(/^-+|-+$/g, '') || 'video';
  const work = await mkdtemp(path.join(os.tmpdir(), 'portfolio-video-'));
  try {
    const result = await processVideo(req.file.path, path.join(work, base), `${folder}/${base}`, mode);
    console.log(`Video uploaded: ${result.url} (${result.sizeMB} MB, ${result.duration}s)`);
    res.json(result);
  } finally {
    await rm(work, { recursive: true, force: true });
    await rm(req.file.path, { force: true });
  }
});

// ---------- unused files ----------
// A file is "used" when its URL appears anywhere in content/*.json (saved state on disk).
// Thumbnails and video posters count as used when their main file is.
const MEDIA_ROOTS = ['projects', 'awards', 'blogs', 'assets'];
const MEDIA_EXT = /\.(webp|png|jpe?g|gif|avif|svg|pdf|mp4|webm|mov)$/i;

async function referencedUrls() {
  const refs = new Set();
  const collect = (v) => {
    if (typeof v === 'string') refs.add(v);
    else if (Array.isArray(v)) v.forEach(collect);
    else if (v && typeof v === 'object') Object.values(v).forEach(collect);
  };
  for (const name of Object.keys(COLLECTIONS)) collect(await readJson(name));
  return refs;
}

async function findUnused() {
  const refs = await referencedUrls();
  const local = [];
  for (const root of MEDIA_ROOTS) {
    const dir = path.join(PUBLIC_DIR, root);
    if (!existsSync(dir)) continue;
    for (const file of await walkFiles(dir)) {
      const url = '/' + path.relative(PUBLIC_DIR, file).split(path.sep).join('/');
      if (!MEDIA_EXT.test(url) || isThumb(url) || refs.has(url)) continue;
      const size = (await stat(file)).size + (existsSync(file.replace(/\.webp$/i, '.thumb.webp')) && /\.webp$/i.test(file) ? (await stat(file.replace(/\.webp$/i, '.thumb.webp'))).size : 0);
      local.push({ url, size });
    }
  }
  const remote = [];
  let remoteError = null;
  if (r2Ready()) {
    try {
      const objects = await listObjects();
      const keys = new Map(objects.map((o) => [o.key, o.size]));
      for (const { key, size } of objects) {
        const url = publicUrlFor(key);
        if (refs.has(url)) continue;
        const isPoster = /\.jpg$/i.test(key) && keys.has(key.replace(/\.jpg$/i, '.mp4'));
        if (isPoster) continue; // listed (and deleted) together with its video
        const poster = key.replace(/\.mp4$/i, '.jpg');
        const withPoster = /\.mp4$/i.test(key) && keys.has(poster) && !refs.has(publicUrlFor(poster));
        remote.push({ key, url, size: size + (withPoster ? keys.get(poster) : 0), poster: withPoster ? poster : undefined });
      }
    } catch (e) {
      remoteError = e.message;
    }
  }
  return { local, remote, r2: r2Ready(), remoteError };
}

async function walkFiles(dir) {
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const f = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await walkFiles(f)));
    else out.push(f);
  }
  return out;
}

app.get('/api/unused', async (_req, res) => res.json(await findUnused()));

app.post('/api/unused/delete', async (req, res) => {
  const { local = [], remote = [] } = req.body || {};
  // Re-check against the saved content right now, so nothing in use can be deleted.
  const current = await findUnused();
  const okLocal = new Set(current.local.map((f) => f.url));
  const okRemote = new Map(current.remote.map((f) => [f.key, f]));
  const deleted = [];
  const skipped = [];
  for (const url of local) {
    if (!okLocal.has(url)) { skipped.push(url); continue; }
    const file = path.join(PUBLIC_DIR, url);
    if (!file.startsWith(PUBLIC_DIR + path.sep)) { skipped.push(url); continue; }
    await rm(file, { force: true });
    if (/\.webp$/i.test(file)) await rm(file.replace(/\.webp$/i, '.thumb.webp'), { force: true });
    // tidy up folders left empty
    for (let d = path.dirname(file); d.startsWith(PUBLIC_DIR + path.sep) && (await readdir(d)).length === 0; d = path.dirname(d)) await rm(d, { recursive: true });
    deleted.push(url);
  }
  for (const key of remote) {
    if (!okRemote.has(key)) { skipped.push(key); continue; }
    await deleteObject(key);
    const { poster } = okRemote.get(key);
    if (poster) await deleteObject(poster);
    deleted.push(key);
  }
  res.json({ deleted, skipped });
});

/** List every image under frontend/public so the admin can reuse existing media. */
app.get('/api/media', async (_req, res) => {
  const out = [];
  async function walk(dir) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (IMAGE_EXT.test(entry.name) && !isThumb(entry.name)) {
        const { mtimeMs } = await stat(full);
        out.push({ url: '/' + path.relative(PUBLIC_DIR, full).split(path.sep).join('/'), mtime: mtimeMs });
      }
    }
  }
  await walk(PUBLIC_DIR);
  out.sort((a, b) => b.mtime - a.mtime);
  res.json(out.map((m) => m.url));
});

// ---------- build ----------
let building = false;
app.post('/api/build', (_req, res) => {
  if (building) return res.status(409).json({ error: 'A build is already running' });
  building = true;
  let log = '';
  const child = spawn('npm', ['run', 'build', '-w', 'frontend'], { cwd: ROOT, env: { ...process.env, ASTRO_TELEMETRY_DISABLED: '1' } });
  child.stdout.on('data', (d) => (log += d));
  child.stderr.on('data', (d) => (log += d));
  child.on('close', (code) => {
    building = false;
    res.status(code === 0 ? 200 : 500).json({ ok: code === 0, log: log.replace(/\x1b\[[0-9;]*m/g, '') });
  });
});

// Serve public media so image previews work in the admin, then the admin UI itself.
app.use(express.static(PUBLIC_DIR));
app.use(express.static(path.join(ROOT, 'backend', 'admin')));

app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(500).json({ error: err.message || 'Server error' });
});

app.listen(PORT, HOST, () => {
  console.log(`Admin dashboard → http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
  if (r2Missing.length) console.log(`Video uploads disabled until .env has: ${r2Missing.join(', ')} (see .env.example)`);
});
