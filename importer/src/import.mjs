#!/usr/bin/env node
// One command: paste a URL, get a preview.
//
//   node src/import.mjs https://site.example [--serve] [--full]
//
// Phase 1 (always, no model, about a minute): a content-only crawl, draft
// content from layout, images left on the original host, a theme measured from
// the crawl, and a build. The result is a recognisable preview of the artist's
// site with all their work in it.
//
// Phase 2 (--full, a few minutes, needs model access): design captures of a
// few sample pages, model-structured text, media copied over, and the rebuild
// agent matching the layout exactly. In the product this runs in the
// background while the artist continues onboarding.

import { execFileSync, spawn } from 'node:child_process';
import { access, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildTheme, layoutTargets } from './theme.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const starter = path.resolve(here, '../../starter');
const url = process.argv.slice(2).find((a) => /^https?:\/\//.test(a));
if (!url) { console.error('usage: node src/import.mjs <url> [--serve] [--full] [--out DIR]'); process.exit(1); }
const flag = (n, d) => (process.argv.includes(n) ? process.argv[process.argv.indexOf(n) + 1] : d);
const host = new URL(url).host.replace(/^www\./, '');
const run = path.resolve(flag('--out', path.join(here, '..', 'runs', host)));
const site = path.join(run, 'site');
const exists = (f) => access(f).then(() => true, () => false);

const timings = [];
const started = Date.now();
async function step(name, fn) {
  const t0 = Date.now();
  await fn();
  const s = (Date.now() - t0) / 1000;
  timings.push({ step: name, seconds: Math.round(s * 10) / 10 });
  console.log(`✓ ${name}  ${s.toFixed(1)}s  (total ${((Date.now() - started) / 1000).toFixed(1)}s)`);
}
const node = (script, ...args) => {
  try { execFileSync('node', [path.join(here, script), ...args], { stdio: ['ignore', 'ignore', 'inherit'] }); }
  catch (e) { if (e.status === 2) { console.error('Import stopped: the site could not be read.'); process.exit(2); } throw e; }
};
// Dependencies are identical for every site, so they are installed once in
// the starter and shared, instead of an npm install per import.
async function linkDeps() {
  if (!(await exists(path.join(starter, 'node_modules')))) execFileSync('npm', ['install'], { cwd: starter, stdio: 'ignore' });
  if (!(await exists(path.join(site, 'node_modules')))) await symlink(path.join(starter, 'node_modules'), path.join(site, 'node_modules'), 'dir');
}
const build = () => execFileSync(path.join(site, 'node_modules', '.bin', 'astro'), ['build'], { cwd: site, stdio: ['ignore', 'ignore', 'inherit'] });

await mkdir(run, { recursive: true });
console.log(`importing ${url}\n`);

// ---------- phase 1: first preview ----------
const reuse = process.argv.includes('--reuse') && (await exists(path.join(run, 'crawl', 'site.json')));
if (!reuse) {
  // Nothing from an earlier import of the same site may leak into this one.
  await rm(path.join(run, 'crawl'), { recursive: true, force: true });
  await step('read every page (content only)', () => node('crawl.mjs', url, '--content-only', '--out', run));
}
// The first preview always starts from a clean copy of the starter.
await rm(site, { recursive: true, force: true });
await step('draft content, point media at original host', () => node('extract.mjs', run, '--stage', 'prepare,assemble', '--media', 'remote'));
let theme;
await step('measure layout and theme', async () => {
  // Real pictures are loaded for the home page and a spread of work pages
  // first. If those show that each work has its own arrangement of rows, the
  // remaining work pages (up to a limit) are loaded too, so every one is
  // rebuilt as it was; slideshows and the like need no more than the sample.
  const all = await layoutTargets(run, Number(flag('--layout-pages', 40)));
  const sample = await layoutTargets(run, 8);
  const capture = (urls) => { try { node('crawl.mjs', url, '--layout', '--only', urls.join(','), '--out', run); } catch {} };
  const fresh = !reuse || !(await exists(path.join(run, 'crawl', 'pages', 'home', 'dom-layout.json')));
  if (fresh) capture(sample.urls);
  theme = await buildTheme(run);
  const rest = all.urls.filter((u) => !sample.urls.includes(u));
  const b = theme.basis;
  if (fresh && rest.length && theme.design.work.media === 'stack' && b.worksArranged >= Math.max(2, b.workPagesMeasured * 0.5)) {
    capture(rest);
    theme = await buildTheme(run);
  }
});
await step('build', async () => { await linkDeps(); build(); });
const previewSeconds = Math.round((Date.now() - started) / 100) / 10;
console.log(`\nfirst preview ready in ${previewSeconds}s: ${path.join(site, 'dist')}`);
console.log(`  theme: ${theme.tokens['--cols']} columns, ${theme.tokens['--font-size']}, font ${theme.font.used}${theme.font.substituted ? ` (stands in for ${theme.font.original})` : ''}`);

// ---------- phase 2: exact match ----------
if (process.argv.includes('--full')) {
  const auth = (() => { try { return JSON.parse(execFileSync('claude', ['auth', 'status']).toString()).loggedIn; } catch { return false; } })();
  if (!auth) {
    console.log('\nphase 2 skipped: the Claude CLI is not signed in (run `claude auth login`).');
  } else {
    console.log('');
    await step('capture design samples (screenshots, both widths)', () => node('crawl.mjs', url, '--fast', '--out', run));
    await step('structure text with a model, copy media', () => node('extract.mjs', run, '--stage', 'prepare,model,assemble'));
    await step('rebuild to match the original', () => node('rebuild.mjs', run));
    await step('build', () => build());
  }
}

await writeFile(path.join(run, 'timings.json'), JSON.stringify({ url, previewSeconds, totalSeconds: Math.round((Date.now() - started) / 100) / 10, steps: timings }, null, 2));

if (process.argv.includes('--serve')) {
  const port = flag('--port', '4400');
  console.log(`\nserving on http://127.0.0.1:${port}  (ctrl-c to stop)`);
  spawn(path.join(site, 'node_modules', '.bin', 'astro'), ['preview', '--force', '--port', port, '--host', '127.0.0.1'], { cwd: site, stdio: 'inherit' });
}
