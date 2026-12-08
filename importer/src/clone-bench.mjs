#!/usr/bin/env node
// Copy each benchmark site with clone.mjs and score the copy against the
// original, screen for screen.
//
//   node src/clone-bench.mjs [--only a,b] [--reuse] [--max-pages N]
//
// Writes runs/clone/<name>/, a side-by-side sheet runs/clone/sheet-<name>.jpg
// (original | copy for the home page and two inner pages) and report.json.
// Score: how alike the two first screens are, 0-100 (100 = pixel-identical).
import { chromium } from 'playwright';
import sharp from 'sharp';
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { access, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const args = process.argv.slice(2);
const flag = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const out = path.join(root, 'runs', 'clone');
await mkdir(out, { recursive: true });
let sites = JSON.parse(await readFile(path.join(root, 'bench', 'sites.json'), 'utf8'));
if (flag('--only')) sites = sites.filter((s) => flag('--only').split(',').includes(s.name));
const exists = (f) => access(f).then(() => true, () => false);

function serve(dir) {
  const server = createServer(async (req, res) => {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    let f = path.join(dir, p);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); } catch {}
    try { const body = await readFile(f); res.writeHead(200, { 'content-type': f.endsWith('.js') ? 'text/javascript' : f.endsWith('.css') ? 'text/css' : 'text/html; charset=utf-8' }); res.end(body); }
    catch { res.writeHead(404); res.end('not found'); }
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() })));
}
// How alike two screenshots are: mean difference of small blurred greyscale versions, as a 0-100 score.
async function alike(a, b) {
  const small = (f) => sharp(f).resize(360, 225, { fit: 'fill' }).greyscale().blur(1.2).raw().toBuffer();
  const [x, y] = await Promise.all([small(a), small(b)]);
  let d = 0;
  for (let i = 0; i < x.length; i++) d += Math.abs(x[i] - y[i]);
  return Math.round((1 - d / x.length / 255) * 1000) / 10;
}

const browser = await chromium.launch();
const rows = [];
for (const s of sites) {
  const run = path.join(out, s.name);
  const t0 = Date.now();
  let error = null;
  if (!(args.includes('--reuse') && (await exists(path.join(run, 'clone', 'pages.json'))))) {
    try { execFileSync('node', [path.join(here, 'clone.mjs'), s.url, '--out', run, '--max-pages', flag('--max-pages', '60')], { stdio: ['ignore', 'ignore', 'pipe'], timeout: 900000 }); }
    catch (e) { error = String(e.stderr || e.message).trim().split('\n').slice(-1)[0]; }
  }
  const seconds = Math.round((Date.now() - t0) / 100) / 10;
  const row = { name: s.name, url: s.url, platform: s.platform, seconds, error, pages: 0, scores: [] };
  if (!error) {
    const info = JSON.parse(await readFile(path.join(run, 'clone', 'pages.json'), 'utf8'));
    const ok = info.pages.filter((p) => p.bytes);
    row.pages = ok.length; row.failed = info.pages.filter((p) => p.error).length;
    // Home, then two inner pages spread through the site.
    const inner = ok.slice(1);
    const picks = [ok[0], inner[0], inner[Math.floor(inner.length / 2)]].filter((p, i, a) => p && a.indexOf(p) === i);
    const srv = await serve(path.join(run, 'clone', 'dist'));
    // The same browser identity the copier uses: some picture hosts (Cargo's) refuse one that says "Headless".
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36' });
    const tiles = [];
    for (const p of picks) {
      const orig = path.join(run, 'clone', 'original', p.key === '/' ? 'home' : p.key.slice(1).replace(/\//g, '--'), 'fold.jpg');
      const copy = path.join(run, `copy-${picks.indexOf(p)}.jpg`);
      const page = await context.newPage();
      try {
        await page.goto(srv.url + p.path, { waitUntil: 'load', timeout: 45000 }).catch(() => {});
        await page.evaluate(() => Promise.race([Promise.all([document.fonts?.ready, ...[...document.images].filter((i) => i.getBoundingClientRect().top < innerHeight && !i.complete).map((i) => new Promise((r) => { i.addEventListener('load', r); i.addEventListener('error', r); }))]), new Promise((r) => setTimeout(r, 6000))])).catch(() => {});
        await page.waitForTimeout(700);
        await page.screenshot({ path: copy, type: 'jpeg', quality: 72 });
        row.scores.push({ page: p.key, score: (await exists(orig)) ? await alike(orig, copy) : null });
        tiles.push(orig, copy);
      } catch (e) { row.scores.push({ page: p.key, score: null, error: String(e.message).split('\n')[0] }); }
      await page.close();
    }
    await context.close(); srv.close();
    const W = 700, H = 438;
    const imgs = await Promise.all(tiles.map((f) => sharp(f).resize(W, H, { fit: 'cover', position: 'top' }).toBuffer().catch(() => sharp({ create: { width: W, height: H, channels: 3, background: '#888' } }).jpeg().toBuffer())));
    const rowsN = Math.ceil(imgs.length / 2);
    if (imgs.length) await sharp({ create: { width: W * 2 + 8, height: rowsN * (H + 8) - 8, channels: 3, background: '#ff00ff' } })
      .composite(imgs.map((input, i) => ({ input, left: (i % 2) * (W + 8), top: Math.floor(i / 2) * (H + 8) }))).jpeg({ quality: 78 }).toFile(path.join(out, `sheet-${s.name}.jpg`));
  }
  const sc = row.scores.map((x) => x.score).filter((x) => x != null);
  row.score = sc.length ? Math.round((sc.reduce((a, b) => a + b, 0) / sc.length) * 10) / 10 : null;
  rows.push(row);
  console.log(`${s.name.padEnd(20)} ${String(seconds).padStart(6)}s  ${String(row.pages).padStart(3)}p  ${error ? 'ERROR ' + error : `alike ${row.score}  [${row.scores.map((x) => `${x.page} ${x.score}`).join(' | ')}]`}`);
}
await browser.close();
await writeFile(path.join(out, 'report.json'), JSON.stringify(rows, null, 1));
const good = rows.filter((r) => r.score != null);
console.log(`\n${good.length}/${rows.length} sites copied · mean alike ${good.length ? (good.reduce((a, r) => a + r.score, 0) / good.length).toFixed(1) : '-'}`);
process.exit(0);
