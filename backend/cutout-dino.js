// Cut the dino drawing out of its sky for the site background.
//   npm run dino -- path/to/drawing.png
// Removes the cyan sky and anything not connected to the bottom edge (the sun and its rays),
// cleans the cyan tint off outline edges, trims, and writes frontend/public/assets/dino.webp (+ .png).
import sharp from 'sharp';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = process.argv[2];
if (!src) {
  console.error('Usage: npm run dino -- path/to/drawing.png');
  process.exit(1);
}

const { data, info } = await sharp(src).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
const { width: W, height: H } = info;
const px = (i) => [data[i * 4], data[i * 4 + 1], data[i * 4 + 2]];
// "sky" = close to cyan
const isSky = (i) => {
  const [r, g, b] = px(i);
  return r < 110 && g > 170 && b > 170 && Math.abs(g - b) < 60;
};

// Keep only what is connected to the bottom edge (hill + dino); the sun and rays float in the sky.
const keep = new Uint8Array(W * H);
const queue = [];
for (let x = 0; x < W; x++) {
  const i = (H - 1) * W + x;
  if (!isSky(i)) { keep[i] = 1; queue.push(i); }
}
while (queue.length) {
  const i = queue.pop();
  const x = i % W, y = (i / W) | 0;
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    const nx = x + dx, ny = y + dy;
    if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
    const j = ny * W + nx;
    if (!keep[j] && !isSky(j)) { keep[j] = 1; queue.push(j); }
  }
}

// Build RGBA output; soften cyan-tinted outline pixels next to the sky into dark, semi-transparent ink.
const out = Buffer.alloc(W * H * 4);
let minX = W, minY = H, maxX = 0, maxY = 0;
for (let i = 0; i < W * H; i++) {
  if (!keep[i]) continue;
  let [r, g, b] = px(i);
  let a = 255;
  const x = i % W, y = (i / W) | 0;
  const nearSky = [[-1, 0], [1, 0], [0, -1], [0, 1]].some(([dx, dy]) => {
    const nx = x + dx, ny = y + dy;
    return nx >= 0 && ny >= 0 && nx < W && ny < H && !keep[ny * W + nx];
  });
  if (nearSky && g > r + 30 && b > r + 30) {
    a = Math.max(0, Math.min(255, 255 - Math.min(g, b) + r)); // more cyan = more transparent
    r = g = b = 17;
  }
  out.set([r, g, b, a], i * 4);
  if (x < minX) minX = x; if (x > maxX) maxX = x;
  if (y < minY) minY = y; if (y > maxY) maxY = y;
}

const cut = sharp(out, { raw: { width: W, height: H, channels: 4 } })
  .extract({ left: minX, top: minY, width: maxX - minX + 1, height: maxY - minY + 1 })
  .resize({ width: 640, withoutEnlargement: true });
const dest = path.join(ROOT, 'frontend/public/assets/dino');
await cut.clone().webp({ quality: 90, alphaQuality: 100 }).toFile(dest + '.webp');
await cut.clone().png({ compressionLevel: 9 }).toFile(dest + '.png');
console.log(`Wrote ${path.relative(ROOT, dest)}.webp/.png from ${W}x${H} source (kept ${maxX - minX + 1}x${maxY - minY + 1}).`);
