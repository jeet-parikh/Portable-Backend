#!/usr/bin/env node
// A stricter check of copies already made by clone-bench.mjs: whole pages,
// not only the first screen, at desktop and at phone width, against the
// original as it is right now.
//
//   node src/clone-audit.mjs [--only a,b] [--pages 6] [--widths 1440,390]
//
// For each sampled page and width it loads the original and the copy, scrolls
// both through, photographs the whole page (up to 6000px tall) and records:
// how alike the two are, each page's height, pictures that failed to load in
// the copy, and whether the copy scrolls sideways when the original does not.
// Writes runs/clone/audit.json and, for the worst pages, side-by-side
// pictures in runs/clone/audit/.
import { chromium } from 'playwright';
import sharp from 'sharp';
import { createServer } from 'node:http';
import { access, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const args = process.argv.slice(2);
const flag = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const out = path.join(root, 'runs', 'clone');
const shots = path.join(out, 'audit');
await mkdir(shots, { recursive: true });
let sites = JSON.parse(await readFile(path.join(root, 'bench', 'sites.json'), 'utf8'));
if (flag('--only')) sites = sites.filter((s) => flag('--only').split(',').includes(s.name));
const perSite = Number(flag('--pages', 6));
const widths = flag('--widths', '1440,390').split(',').map(Number);
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';
const UA_PHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const MAX_H = 6000;
const exists = (f) => access(f).then(() => true, () => false);
const TYPES = { '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.avif': 'image/avif', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf', '.mp4': 'video/mp4', '.webm': 'video/webm' };

function serve(dir) {
  const server = createServer(async (req, res) => {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    let f = path.join(dir, p);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); } catch {}
    // A phone gets the phone copy of a page when there is one, as the app and the published site do.
    if (f.endsWith('index.html') && /Mobi|Android|iPhone/i.test(req.headers['user-agent'] || '')) { const m = path.join(dir, '_phone', path.relative(dir, f)); try { await stat(m); f = m; } catch {} }
    try { const body = await readFile(f); res.writeHead(200, { 'content-type': TYPES[path.extname(f).toLowerCase()] || 'text/html; charset=utf-8' }); res.end(body); }
    catch { res.writeHead(404); res.end('not found'); }
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() })));
}

async function look(context, url, file) {
  const page = await context.newPage();
  try {
    await page.goto(url, { waitUntil: 'load', timeout: 45000 }).catch(() => {});
    await page.waitForTimeout(1500);
    const vh = page.viewportSize().height;
    const h0 = Math.min(await page.evaluate(() => Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight || 0)), 20000);
    for (let y = 0; y < h0; y += vh) { await page.evaluate((yy) => window.scrollTo(0, yy), y); await page.waitForTimeout(y < MAX_H ? 350 : 60); }
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.evaluate(() => Promise.race([Promise.all([document.fonts?.ready, ...[...document.images].filter((i) => !i.complete).map((i) => new Promise((r) => { i.addEventListener('load', r); i.addEventListener('error', r); }))]), new Promise((r) => setTimeout(r, 7000))])).catch(() => {});
    await page.waitForTimeout(500);
    const facts = await page.evaluate(() => {
      const all = [];
      const walk = (r) => { for (const el of r.querySelectorAll('*')) { if (el.tagName === 'IMG') all.push(el); if (el.shadowRoot) walk(el.shadowRoot); } };
      walk(document);
      const seen = all.filter((i) => { const r = i.getBoundingClientRect(); return r.width > 8 && r.height > 8; });
      return {
        height: Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight || 0),
        sideways: document.documentElement.scrollWidth > innerWidth + 4,
        pictures: seen.length,
        broken: seen.filter((i) => i.complete && !i.naturalWidth && (i.currentSrc || i.src)).map((i) => (i.currentSrc || i.src).slice(0, 140)).slice(0, 5),
        text: (document.body?.innerText || '').replace(/\s+/g, ' ').trim().length,
      };
    });
    // Photographed a screen at a time, as someone scrolling would see it, and joined up.
    const vw = page.viewportSize().width;
    const h = Math.max(vh, Math.min(facts.height, MAX_H));
    const parts = [];
    for (let y = 0; y < h; y += vh) {
      const at = await page.evaluate((yy) => { window.scrollTo(0, yy); return window.scrollY; }, y);
      await page.waitForTimeout(450);
      const buf = await page.screenshot({ type: 'jpeg', quality: 80 });
      // The last screen may not scroll all the way: keep only the rows not already taken.
      const skip = Math.max(0, y - at);
      if (skip >= vh) break;
      parts.push({ buf, top: y, skip });
      if (at < y) break;
    }
    const total = Math.min(h, parts.length ? parts[parts.length - 1].top + vh - parts[parts.length - 1].skip : vh);
    const layers = [];
    for (const q of parts) { const keep = Math.min(vh - q.skip, total - q.top); if (keep > 0) layers.push({ input: await sharp(q.buf).extract({ left: 0, top: q.skip, width: vw, height: keep }).toBuffer(), left: 0, top: q.top }); }
    await sharp({ create: { width: vw, height: total, channels: 3, background: '#ffffff' } }).composite(layers).jpeg({ quality: 70 }).toFile(file);
    return facts;
  } catch (e) { return { error: String(e.message).split('\n')[0] }; }
  finally { await page.close(); }
}

// Both pictures are laid on the same canvas (the taller one's size) before comparing, so a page
// that came out shorter or longer loses points for the part that is missing.
async function alike(a, b) {
  const [ma, mb] = await Promise.all([sharp(a).metadata(), sharp(b).metadata()]);
  const w = 300, h = Math.max(60, Math.round((Math.max(ma.height, mb.height) / ma.width) * w));
  const small = async (f, m) => sharp({ create: { width: w, height: h, channels: 3, background: '#808080' } })
    .composite([{ input: await sharp(f).resize(w, Math.min(h, Math.max(1, Math.round((m.height / m.width) * w))), { fit: 'fill' }).toBuffer(), left: 0, top: 0 }]).greyscale().blur(1.1).raw().toBuffer();
  const [x, y] = await Promise.all([small(a, ma), small(b, mb)]);
  let d = 0;
  for (let i = 0; i < x.length; i++) d += Math.abs(x[i] - y[i]);
  return Math.round((1 - d / x.length / 255) * 1000) / 10;
}

const browser = await chromium.launch();
const rows = [];
async function audit(s) {
  const run = path.join(out, s.name);
  if (!(await exists(path.join(run, 'clone', 'pages.json')))) return;
  const info = JSON.parse(await readFile(path.join(run, 'clone', 'pages.json'), 'utf8'));
  const ok = info.pages.filter((p) => p.bytes);
  const step = Math.max(1, Math.floor((ok.length - 1) / Math.max(1, perSite - 1)));
  const picks = [ok[0], ...ok.slice(1).filter((_, i) => i % step === 0)].slice(0, perSite);
  const srv = await serve(path.join(run, 'clone', 'dist'));
  for (const w of widths) {
    const phone = w < 700;
    const context = await browser.newContext({ viewport: { width: w, height: phone ? 844 : 900 }, deviceScaleFactor: 1, userAgent: phone ? UA_PHONE : UA, isMobile: phone, hasTouch: phone, reducedMotion: 'reduce' });
    for (const p of picks) {
      const tag = `${s.name}-${w}-${(p.key === '/' ? 'home' : p.key.slice(1)).replace(/[^a-z0-9]+/gi, '-').slice(0, 50)}`;
      const fo = path.join(shots, `${tag}-orig.jpg`), fc = path.join(shots, `${tag}-copy.jpg`);
      const [o, c] = await Promise.all([look(context, p.url, fo), look(context, srv.url + p.path, fc)]);
      const row = { site: s.name, width: w, page: p.key, tag, orig: o, copy: c, score: null };
      if (!o.error && !c.error && (await exists(fo)) && (await exists(fc))) row.score = await alike(fo, fc).catch(() => null);
      rows.push(row);
      const flags = [c.broken?.length ? `${c.broken.length} broken pictures` : '', c.sideways && !o.sideways ? 'scrolls sideways' : '', o.height && c.height && Math.abs(o.height - c.height) / o.height > 0.08 ? `height ${o.height}→${c.height}` : '', o.text && Math.abs(o.text - c.text) / o.text > 0.15 ? `text ${o.text}→${c.text}` : ''].filter(Boolean).join(', ');
      console.log(`${s.name.padEnd(20)} ${String(w).padStart(4)}  ${String(row.score ?? '-').padStart(5)}  ${p.key.slice(0, 44).padEnd(44)} ${flags}`);
    }
    await context.close();
  }
  srv.close();
}
const todo = [...sites];
await Promise.all(Array.from({ length: Number(flag('--concurrency', 3)) }, async () => { while (todo.length) await audit(todo.shift()).catch((e) => console.log('ERROR', e.message)); }));
await browser.close();
await writeFile(path.join(out, 'audit.json'), JSON.stringify(rows, null, 1));
for (const w of widths) {
  const r = rows.filter((x) => x.width === w && x.score != null);
  const bad = r.filter((x) => x.score < 95);
  console.log(`\nwidth ${w}: ${r.length} pages · mean ${(r.reduce((a, x) => a + x.score, 0) / Math.max(1, r.length)).toFixed(1)} · ${bad.length} under 95 · ${r.filter((x) => x.copy.broken?.length).length} with broken pictures`);
}
process.exit(0);
