#!/usr/bin/env node
// Crop a horizontal band out of a tall screenshot:
//   node src/crop.mjs <png> <top> <height> <out.png> [resizeWidth]
import sharp from 'sharp';

const [src, top, height, out, width] = process.argv.slice(2);
if (!out) {
  console.error('usage: node src/crop.mjs <png> <top> <height> <out.png> [resizeWidth]');
  process.exit(1);
}
const m = await sharp(src).metadata();
const t = Math.max(0, Math.min(Number(top), m.height - 1));
const h = Math.min(Number(height), m.height - t);
let img = sharp(src).extract({ left: 0, top: t, width: m.width, height: h });
if (width) img = img.resize({ width: Number(width) });
await img.toFile(out);
console.log(`${out}: rows ${t}-${t + h} of ${m.height}`);
