// Runs inside the sandbox (see render.mjs): no network, no child processes, no environment,
// reads only the site, the theme and this folder, writes only the output folder.
//   node --permission ... render-child.mjs <site dir> <theme dir> <out dir>
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const [siteDir, themeDir, outDir] = process.argv.slice(2);
const site = JSON.parse(await readFile(path.join(siteDir, 'site.json'), 'utf8'));
const { pages } = await import(pathToFileURL(path.join(themeDir, 'render.mjs')).href);
if (typeof pages !== 'function') throw new Error('render.mjs must export pages(site)');
const out = await pages(site);
if (!Array.isArray(out)) throw new Error('pages(site) must return an array of { path, html }');
const written = [];
for (const { path: p, html } of out) {
  if (typeof p !== 'string' || !p.startsWith('/') || p.includes('..') || typeof html !== 'string') throw new Error(`bad page entry: ${JSON.stringify(p)}`);
  const f = path.join(outDir, p.endsWith('/') ? p + 'index.html' : p.endsWith('.html') ? p : p + '/index.html');
  await mkdir(path.dirname(f), { recursive: true });
  await writeFile(f, html);
  written.push(p);
}
process.stdout.write(JSON.stringify({ pages: written }));
