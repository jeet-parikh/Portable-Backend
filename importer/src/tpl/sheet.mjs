// node src/tpl/sheet.mjs <spike dir> <out.png> <page> <dev>
import sharp from 'sharp';
import { existsSync } from 'node:fs';
const [dir, out, pg, dev = 'desk'] = process.argv.slice(2);
const names = ['original', 'copy', 'template', 'edited', 'rebuild'].filter((n) => existsSync(`${dir}/${pg}-${dev}-${n}.png`));
const W = dev === 'phone' ? 260 : 480;
const ims = await Promise.all(names.map((n) => sharp(`${dir}/${pg}-${dev}-${n}.png`).resize({ width: W }).extend({ top: 28, background: '#fff' })
  .composite([{ input: Buffer.from(`<svg width="${W}" height="28"><text x="6" y="20" font-size="18" font-family="Helvetica">${n}</text></svg>`), top: 0, left: 0 }]).png().toBuffer({ resolveWithObject: true })));
const H = Math.max(...ims.map((i) => i.info.height));
await sharp({ create: { width: W * names.length + 10 * (names.length - 1), height: H, channels: 3, background: '#ddd' } })
  .composite(ims.map((i, k) => ({ input: i.data, left: k * (W + 10), top: 0 }))).png().toFile(out);
