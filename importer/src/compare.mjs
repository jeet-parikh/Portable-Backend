#!/usr/bin/env node
// Visual check: build the rebuilt site, capture it exactly the way the
// original was captured, and lay the two side by side.
//
//   node src/compare.mjs runs/<host> [--pages home,<work-id>,...] [--max-height 6000] [--strips 3]
//
// Writes runs/<host>/compare/<page>-<viewport>-<n>.jpg (original left, rebuild
// right), a similarity score per page, and compare/text.md: every piece of
// text matched between the two captures with how far it sits from where the
// original has it. The text table is the fastest way to find what to fix; the
// first row that is off is usually the cause of everything below it.

import { spawn, execFileSync } from 'node:child_process';
import { mkdir, readFile, rm, writeFile, access } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const here = path.dirname(fileURLToPath(import.meta.url));
const run = path.resolve(process.argv[2] || '');
if (!process.argv[2]) { console.error('usage: node src/compare.mjs runs/<host> [--pages a,b,c]'); process.exit(1); }
const flag = (n, d) => (process.argv.includes(n) ? process.argv[process.argv.indexOf(n) + 1] : d);
const siteDir = path.join(run, 'site');
const outDir = path.join(run, 'compare');
const PORT = 4391;
const CHUNK = 1800; // px of page height per comparison image
const MAXH = Number(flag('--max-height', 6000)); // only the top of long pages is captured and compared
const STRIPS = Number(flag('--strips', 3));
const exists = (f) => access(f).then(() => true, () => false);
const readJson = async (f) => JSON.parse(await readFile(f, 'utf8'));

const { pages } = await readJson(path.join(run, 'extract', 'pages.json'));
const wanted = flag('--pages', 'home').split(',');
const targets = wanted.map((id) => {
  if (id === 'home') return { id, origDir: path.join(run, 'crawl', 'pages', 'home'), path: '/' };
  const p = pages.find((x) => x.id === id);
  // Content pages (about/info) may not be separate URLs on the original; compare against home.
  return { id, origDir: path.join(run, 'crawl', p ? p.dir : 'pages/home'), path: `/${id}/` };
});

console.log('building…');
const astro = path.join(siteDir, 'node_modules', '.bin', 'astro');
execFileSync(astro, ['build'], { cwd: siteDir, stdio: ['ignore', 'ignore', 'inherit'] });
// astro preview keeps a background server per site; stop any left from an earlier run first.
const stopPreview = () => { try { execFileSync(astro, ['preview', 'stop', '--root', siteDir], { stdio: 'ignore', timeout: 10000 }); } catch {} };
stopPreview();
for (let i = 0; i < 20 && (await fetch(`http://127.0.0.1:${PORT}/`).then(() => true, () => false)); i++) await new Promise((r) => setTimeout(r, 250));
const server = spawn(astro, ['preview', '--force', '--port', String(PORT), '--host', '127.0.0.1'], { cwd: siteDir, stdio: 'ignore', detached: true });
try {
  for (let i = 0; i < 60; i++) {
    if (await fetch(`http://127.0.0.1:${PORT}/`).then((r) => r.ok, () => false)) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  const rebuildRun = path.join(run, 'rebuild-capture');
  await rm(rebuildRun, { recursive: true, force: true });
  execFileSync('node', [path.join(here, 'crawl.mjs'), `http://127.0.0.1:${PORT}/`, '--out', rebuildRun, '--only', targets.map((t) => t.path).join(','), '--max-height', String(MAXH)], { stdio: ['ignore', 'ignore', 'inherit'] });
  const captured = (await readJson(path.join(rebuildRun, 'crawl', 'site.json'))).pages;

  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });
  const report = [];
  for (const t of targets) {
    const cap = captured.find((c) => new URL(c.url).pathname.replace(/\/$/, '') === t.path.replace(/\/$/, ''));
    if (!cap) { report.push({ page: t.id, error: 'rebuilt page not found (404?)' }); continue; }
    const newDir = path.join(rebuildRun, 'crawl', cap.dir);
    for (const vp of ['desktop', 'mobile']) {
      // A project that opens as a panel over the index is compared panel-to-panel
      // when the rebuild also uses a panel, otherwise panel-to-page.
      const pairs = [];
      const origPanel = path.join(t.origDir, `overlay-${vp}.png`);
      const newPanel = path.join(newDir, `overlay-${vp}.png`);
      if (await exists(origPanel)) {
        pairs.push({ kind: 'fold', a: path.join(t.origDir, `fold-${vp}.png`), b: path.join(newDir, `fold-${vp}.png`) });
        pairs.push({ kind: 'panel', a: origPanel, b: (await exists(newPanel)) ? newPanel : path.join(newDir, `${vp}.png`) });
      } else {
        pairs.push({ kind: 'page', a: path.join(t.origDir, `${vp}.png`), b: path.join(newDir, `${vp}.png`) });
      }
      for (const pair of pairs) {
        const [ma, mb] = await Promise.all([sharp(pair.a).metadata(), sharp(pair.b).metadata()]);
        // Score: mean pixel difference at thumbnail scale over the shared height.
        const W = 240;
        const ha = Math.round((ma.height * W) / ma.width), hb = Math.round((mb.height * W) / mb.width);
        const H = Math.min(ha, hb, 8000);
        const thumb = (f) => sharp(f).resize({ width: W }).extract({ left: 0, top: 0, width: W, height: H }).greyscale().blur(2).raw().toBuffer();
        const [ta, tb] = await Promise.all([thumb(pair.a), thumb(pair.b)]);
        let diff = 0;
        for (let i = 0; i < ta.length; i++) diff += Math.abs(ta[i] - tb[i]);
        const similarity = Math.round((1 - diff / ta.length / 255) * 1000) / 10;
        // Side-by-side strips at a common width.
        const colW = vp === 'mobile' ? 390 : 900;
        const sa = ma.width / colW, sb = mb.width / colW;
        const total = Math.max(ma.height / sa, mb.height / sb);
        const files = [];
        for (let y = 0, n = 1; y < total && n <= STRIPS; y += CHUNK, n++) {
          const part = async (f, m, s) => {
            const top = Math.round(y * s);
            if (top >= m.height) return sharp({ create: { width: colW, height: 10, channels: 3, background: '#ff00ff' } }).png().toBuffer();
            return sharp(f).extract({ left: 0, top, width: m.width, height: Math.min(Math.round(CHUNK * s), m.height - top) }).resize({ width: colW }).png().toBuffer();
          };
          const [pa, pb] = await Promise.all([part(pair.a, ma, sa), part(pair.b, mb, sb)]);
          const [ia, ib] = await Promise.all([sharp(pa).metadata(), sharp(pb).metadata()]);
          const file = path.join(outDir, `${t.id}-${vp}-${pair.kind}-${n}.jpg`);
          await sharp({ create: { width: colW * 2 + 12, height: Math.max(ia.height, ib.height), channels: 3, background: '#ff00ff' } })
            .composite([{ input: pa, left: 0, top: 0 }, { input: pb, left: colW + 12, top: 0 }]).jpeg({ quality: 80 }).toFile(file);
          files.push(file);
        }
        report.push({ page: t.id, viewport: vp, kind: pair.kind, similarity, originalHeight: ma.height, rebuildHeight: mb.height, images: files });
      }
    }
  }
  // Text alignment: match text nodes by content and report position and type differences.
  const md = ['# Text alignment (rebuild minus original, px)', '', 'Rows are in page order. Fix the first row that is off before the ones below it: vertical offsets accumulate.', ''];
  for (const t of targets) {
    const cap = captured.find((c) => new URL(c.url).pathname.replace(/\/$/, '') === t.path.replace(/\/$/, ''));
    if (!cap) continue;
    for (const vp of ['desktop', 'mobile']) {
      const fa = path.join(t.origDir, `dom-${vp}.json`), fb = path.join(rebuildRun, 'crawl', cap.dir, `dom-${vp}.json`);
      if (!(await exists(fa)) || !(await exists(fb))) continue;
      const [da, db] = await Promise.all([readJson(fa), readJson(fb)]);
      const num = (v) => (v === 'normal' ? 0 : parseFloat(v));
      const key = (n) => n.text.replace(/\s+/g, ' ').trim().slice(0, 80);
      const texts = (d) => d.nodes.filter((n) => n.text && n.style && !n.hidden && n.rect.y < MAXH).sort((x, y) => x.rect.y - y.rect.y || x.rect.x - y.rect.x);
      const pool = new Map();
      for (const n of texts(db)) { const k = key(n); if (!pool.has(k)) pool.set(k, []); pool.get(k).push(n); }
      const rows = [], missing = [];
      for (const a of texts(da)) {
        const b = pool.get(key(a))?.shift();
        if (!b) { missing.push(a); continue; }
        const d = (k) => Math.round(b.rect[k] - a.rect[k]);
        const sty = ['fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'color'].filter((k) => a.style[k] !== b.style[k] && !(k !== 'color' && Math.abs(num(a.style[k]) - num(b.style[k])) < 0.3)).map((k) => `${k} ${a.style[k]} → ${b.style[k]}`);
        rows.push({ a, dx: d('x'), dy: d('y'), dw: d('w'), dh: d('h'), sty });
      }
      const extra = [...pool.values()].flat();
      const off = rows.filter((r) => Math.abs(r.dx) > 2 || Math.abs(r.dy) > 2 || Math.abs(r.dw) > 4 || Math.abs(r.dh) > 2 || r.sty.length);
      const summary = { page: t.id, viewport: vp, matched: rows.length, aligned: rows.length - off.length, missingInRebuild: missing.length, extraInRebuild: extra.length };
      report.push({ ...summary, kind: 'text' });
      const cell = (n) => `(${Math.round(n.rect.x)},${Math.round(n.rect.y)} ${Math.round(n.rect.w)}×${Math.round(n.rect.h)}) "${key(n).slice(0, 40)}"`;
      md.push(`## ${t.id}, ${vp}: ${summary.aligned}/${summary.matched} matched texts in place; ${missing.length} missing from rebuild, ${extra.length} only in rebuild`, '');
      if (off.length) md.push('| original | dx | dy | dw | dh | type differences |', '|---|---|---|---|---|---|', ...off.slice(0, 30).map((r) => `| ${cell(r.a)} | ${r.dx} | ${r.dy} | ${r.dw} | ${r.dh} | ${r.sty.join('; ')} |`), off.length > 30 ? `\n…and ${off.length - 30} more rows.` : '', '');
      if (missing.length) md.push('Missing from rebuild (first 12): ' + missing.slice(0, 12).map(cell).join(' · '), '');
      if (extra.length) md.push('Only in rebuild (first 12): ' + extra.slice(0, 12).map(cell).join(' · '), '');
    }
  }
  await writeFile(path.join(outDir, 'text.md'), md.join('\n'));
  await writeFile(path.join(outDir, 'report.json'), JSON.stringify(report, null, 1));
  for (const r of report.filter((x) => x.kind === 'text')) console.log(`${r.page} ${r.viewport} text: ${r.aligned}/${r.matched} in place, ${r.missingInRebuild} missing, ${r.extraInRebuild} extra`);
  console.log(`text table: ${path.join(outDir, 'text.md')}`);
  for (const r of report.filter((x) => x.kind !== 'text')) console.log(r.error ? `${r.page}: ${r.error}` : `${r.page} ${r.viewport} ${r.kind}: similarity ${r.similarity}%  height ${r.originalHeight} -> ${r.rebuildHeight}  ${r.images[0]}${r.images.length > 1 ? ` (+${r.images.length - 1} more)` : ''}`);
  console.log('Left = original, right = rebuild. Magenta = one side is shorter than the other.');
} finally {
  // Kill the whole process group: npx spawns the real server as a child.
  try { process.kill(-server.pid); } catch { server.kill(); }
  stopPreview();
}
