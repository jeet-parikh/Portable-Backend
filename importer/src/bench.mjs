#!/usr/bin/env node
// Run the quick import over every site in bench/sites.json and report.
//
//   node src/bench.mjs [--reuse] [--shots] [--only name,name]
//
// --reuse  keep each site's existing crawl and redo only extract/theme/build
// --shots  screenshot each preview next to its original into runs/bench/sheet-*.jpg
//
// Writes runs/bench/report.json and prints changes against the previous report.
import { execFile, execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { access, mkdir, readFile, writeFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const out = path.join(root, 'runs', 'bench');
const args = process.argv.slice(2);
const flag = (n) => (args.includes(n) ? args[args.indexOf(n) + 1] : null);
const exists = (f) => access(f).then(() => true, () => false);
const readJson = async (f) => JSON.parse(await readFile(f, 'utf8'));
let sites = await readJson(path.join(root, 'bench', 'sites.json'));
if (flag('--only')) sites = sites.filter((s) => flag('--only').split(',').includes(s.name));
await mkdir(path.join(out, 'shots'), { recursive: true });

const TYPES = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.png': 'image/png', '.mp4': 'video/mp4' };
function serve(dir) {
  const server = createServer(async (req, res) => {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    let f = path.join(dir, p);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); } catch { f = path.join(dir, p.replace(/\/$/, ''), 'index.html'); }
    try { const body = await readFile(f); res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' }); res.end(body); }
    catch { res.writeHead(404); res.end('not found'); }
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() })));
}
// Async, so the in-process static server can answer while the screenshot runs.
const shot = (...a) => new Promise((res, rej) => execFile('node', [path.join(here, 'shot.mjs'), ...a], { timeout: 120000 }, (e) => (e ? rej(e) : res())));

const rows = [];
for (const s of sites) {
  const run = path.join(out, s.name);
  const t0 = Date.now();
  let error = null;
  try {
    execFileSync('node', [path.join(here, 'import.mjs'), s.url, '--out', run, ...(args.includes('--reuse') ? ['--reuse'] : [])], { stdio: ['ignore', 'ignore', 'pipe'], timeout: 600000 });
  } catch (e) { error = String(e.stderr || e.message).trim().split('\n').slice(-3).join(' | '); }
  const row = { name: s.name, platform: s.platform, url: s.url, error };
  try {
    const c = await readJson(path.join(run, 'site', 'content', 'site.json'));
    const t = await readJson(path.join(run, 'timings.json'));
    const crawl = await readJson(path.join(run, 'crawl', 'site.json'));
    const theme = await readJson(path.join(run, 'extract', 'theme.json'));
    const shown = c.works.filter((w) => w.visible);
    const media = shown.flatMap((w) => w.media);
    Object.assign(row, {
      seconds: t.previewSeconds, firstPaint: t.indexSeconds ?? null, pagesCrawled: crawl.pages.length,
      works: c.works.length, shown: shown.length, withCover: shown.filter((w) => w.cover).length, emptyWorks: shown.filter((w) => !w.media.length).length,
      media: media.length, medianMedia: [...shown.map((w) => w.media.length)].sort((a, b) => a - b)[shown.length >> 1] ?? 0,
      noDims: media.filter((m) => m.type === 'image' && !(m.width > 2 && m.height > 2)).length,
      withText: shown.filter((w) => w.text?.length).length, withYear: shown.filter((w) => w.year).length,
      sections: c.sections.length, pages: c.pages.map((p) => p.id).join(','), intro: (c.site.intro || '').length,
      font: `${theme.font.original}→${theme.font.used}`, cols: theme.tokens['--cols'], size: theme.tokens['--font-size'],
    });
    if (args.includes('--shots')) {
      const orig = path.join(out, 'shots', `${s.name}-orig.png`);
      if (!(await exists(orig))) try { await shot(s.url, orig); } catch {}
      const srv = await serve(path.join(run, 'site', 'dist'));
      try {
        await shot(srv.url + '/', path.join(out, 'shots', `${s.name}-new.png`));
        const first = shown.find((w) => w.media.length > 1) || shown[0];
        if (first) {
          const o2 = path.join(out, 'shots', `${s.name}-work-orig.png`);
          if (!(await exists(o2)) && first.sourceUrl) try { await shot(first.sourceUrl, o2); } catch {}
          await shot(`${srv.url}/${first.id}/`, path.join(out, 'shots', `${s.name}-work-new.png`));
        }
      } catch (e) { console.log('  shot failed:', String(e.message).split('\n')[0]); } finally { srv.close(); }
      const tile = async (f) => ((await exists(f)) ? sharp(f).resize({ width: 700, height: 438, fit: 'cover', position: 'top' }).toBuffer() : sharp({ create: { width: 700, height: 438, channels: 3, background: '#888' } }).png().toBuffer());
      const names = ['orig', 'new', 'work-orig', 'work-new'].map((k) => path.join(out, 'shots', `${s.name}-${k}.png`));
      const tiles = await Promise.all(names.map(tile));
      await sharp({ create: { width: 1408, height: 884, channels: 3, background: '#ff00ff' } })
        .composite(tiles.map((input, i) => ({ input, left: (i % 2) * 708, top: Math.floor(i / 2) * 446 }))).jpeg({ quality: 78 }).toFile(path.join(out, `sheet-${s.name}.jpg`));
    }
  } catch (e) { row.error ||= String(e.message); }
  row.wall = Math.round((Date.now() - t0) / 100) / 10;
  rows.push(row);
  console.log(`${s.name.padEnd(15)} ${row.error ? 'ERROR ' + row.error : `${String(row.seconds).padStart(5)}s  ${row.pagesCrawled}p  shown ${row.shown}/${row.works}  cover ${row.withCover}  empty ${row.emptyWorks}  media ${row.media} (median ${row.medianMedia}, ${row.noDims} no size)  text ${row.withText}  year ${row.withYear}  sections ${row.sections}  pages [${row.pages}]  ${row.cols} cols ${row.size} ${row.font}`}`);
}
const prevFile = path.join(out, 'report.json');
if (await exists(prevFile)) {
  const prev = await readJson(prevFile);
  for (const r of rows) {
    const p = prev.find((x) => x.name === r.name);
    if (!p) continue;
    const diff = ['seconds', 'shown', 'withCover', 'emptyWorks', 'media', 'noDims', 'withText', 'withYear', 'sections', 'pages', 'cols', 'size'].filter((k) => p[k] !== r[k]).map((k) => `${k} ${p[k]}→${r[k]}`);
    if (diff.length) console.log(`  Δ ${r.name}: ${diff.join(', ')}`);
  }
  await writeFile(path.join(out, 'report.prev.json'), JSON.stringify(prev, null, 1));
}
const all = (await exists(prevFile)) ? (await readJson(prevFile)).filter((p) => !rows.some((r) => r.name === p.name)) : [];
await writeFile(prevFile, JSON.stringify([...all, ...rows], null, 1));
