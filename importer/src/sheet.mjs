#!/usr/bin/env node
// One overview image of the benchmark: a row per site, original home | preview home | original work | preview work.
//   node src/sheet.mjs [out.jpg] [--only a,b]
import { access, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'runs', 'bench');
const args = process.argv.slice(2);
const only = args.includes('--only') ? args[args.indexOf('--only') + 1].split(',') : null;
const file = args.find((a) => a.endsWith('.jpg')) || path.join(out, 'overview.jpg');
const sites = JSON.parse(await readFile(path.join(root, 'bench', 'sites.json'), 'utf8')).filter((s) => !only || only.includes(s.name));
const W = Number(args.includes('--w') ? args[args.indexOf('--w') + 1] : 480), H = Math.round(W * 0.625);
const exists = (f) => access(f).then(() => true, () => false);
const tiles = [];
for (const [r, s] of sites.entries()) for (const [c, k] of ['orig', 'new', 'work-orig', 'work-new'].entries()) {
  const f = path.join(out, 'shots', `${s.name}-${k}.png`);
  const input = (await exists(f)) ? await sharp(f).resize({ width: W, height: H, fit: 'cover', position: 'top' }).toBuffer() : await sharp({ create: { width: W, height: H, channels: 3, background: '#888' } }).png().toBuffer();
  tiles.push({ input, left: c * (W + 4), top: r * (H + 4) });
}
await sharp({ create: { width: 4 * (W + 4), height: sites.length * (H + 4), channels: 3, background: '#ff00ff' } }).composite(tiles).jpeg({ quality: 76 }).toFile(file);
console.log(file);
