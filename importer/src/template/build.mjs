// At import: turn the artist's own pages into templates that Portable's data fills.
//
//   node src/template/build.mjs <run dir>        (after portable.mjs has made <run>/portable/site.json)
//
// 1. copy    the home page, the text pages and two project pages, as drawn, desktop and phone (clone.mjs)
// 2. detect  the repeating items on each copied page (works, projects)
// 3. tie     each item to the work or project it shows
// 4. mark    the page with the markers fill() reads, pictures pointed at our own copies
// 5. check   the home page filled from the data against a screenshot of the original
//
// Writes <run>/template/:
//   index.json            {url, pages: [{key, path, kind, id, devices}], projectTemplate, known, check}
//   pages/<path>/desk.html, phone.html
//   shared/_portable/     the copy's stylesheets, fonts and runtime
// Other project pages, and ones made later, are made from a copied project page (render.mjs).

import { chromium } from 'playwright';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { cp, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { slugify } from '../dom.mjs';
import { detect, annotate, textsOf } from './inpage.mjs';
import { lookups, mediaKey, pathOf, sha, projectPath } from './plan.mjs';
import { imageKey } from '../dom.mjs';
import { renderPage, closeBrowser } from './render.mjs';
import { trustLocalPort } from '../netguard.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const UA_DESK = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';
const UA_PHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
export const DEVICES = {
  desk: { viewport: { width: 1440, height: 900 }, userAgent: UA_DESK },
  phone: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, userAgent: UA_PHONE },
};
/** The copier tries each page's buttons for this long, menu buttons first, so a phone menu opens in the copy. */
const INTERACT = ['--interact-ms', '8000', '--interact-clicks', '8'];
/** The lowest score (0-1, 1 = the same picture) at which the copy is used instead of the rebuild. */
export const GOOD_ENOUGH = 0.9;
/** ...and it must be at most this share as far from the original as a blank page is. */
export const BLANK_SHARE = 0.3;
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf' };
const exists = (f) => stat(f).then(() => true, () => false);
const localPath = (key) => (key === '/' ? '' : key.slice(1).split('/').map(encodeURIComponent).join('/') + '/');

/** Serve folders on a free local port: [prefix, dir] pairs, first match wins. */
function serve(routes) {
  return new Promise((ok) => {
    const s = createServer(async (req, res) => {
      const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      for (const [prefix, dir] of routes) {
        if (!p.startsWith(prefix)) continue;
        let f = path.join(dir, p.slice(prefix.length));
        if (!f.startsWith(dir)) break;
        if ((await stat(f).catch(() => null))?.isDirectory()) f = path.join(f, 'index.html');
        if (!(await stat(f).catch(() => null))?.isFile()) continue;
        res.writeHead(200, { 'content-type': TYPES[path.extname(f).toLowerCase()] || 'application/octet-stream' });
        return createReadStream(f).pipe(res);
      }
      res.writeHead(404); res.end();
    }).listen(0, '127.0.0.1', () => { trustLocalPort(s.address().port); ok(s); });
  });
}

/** 1 = the same picture: greyscale, 180px wide, top 1800px, mean absolute difference. */
export async function similarity(a, b) {
  const W = 180;
  const load = (f) => sharp(f).resize({ width: W }).greyscale().raw().toBuffer({ resolveWithObject: true });
  const [A, B] = await Promise.all([load(a), load(b)]);
  const h = Math.min(A.info.height, B.info.height, Math.round(1800 * W / 1440));
  let sum = 0;
  for (let i = 0; i < W * h; i++) sum += Math.abs(A.data[i] - B.data[i]);
  return Math.round((1 - sum / (W * h * 255)) * 1000) / 1000;
}

/** Pages a copy has no use for: shop machinery, accounts, search. */
const SKIP = /^\/(cart|checkout|account|login|signin|sign-in|register|search|basket|bag|wishlist|password)(\/|$)/i;

/** Which pages to copy: home, the text pages, the two biggest projects' pages, and the other top-level pages (menus link to them). */
function choosePages(site, crawl) {
  const keys = ['/'];
  const crawled = (crawl?.pages || []).map((p) => pathOf(p.url)).filter((p) => p && !SKIP.test(p));
  // Project pages first (new projects are made from one): the first two on the home page (usually
  // regular bodies of work) and the biggest (the longest list to learn the layout from).
  const shown = site.projects.filter((p) => !p.hidden && p.sourceUrl && pathOf(p.sourceUrl) !== '/' && p.works.length >= 2);
  const byHome = site.home.map((id) => shown.find((p) => p.id === id)).filter(Boolean);
  const projs = [...byHome.slice(0, 2), [...shown].sort((a, b) => b.works.length - a.works.length)[0]].filter(Boolean);
  for (const p of projs) if (!keys.includes(pathOf(p.sourceUrl))) keys.push(pathOf(p.sourceUrl));
  for (const pg of site.pages) {
    const hit = crawled.find((p) => p !== '/' && (slugify(p.split('/').pop()) === pg.id || slugify(p.split('/').pop()) === slugify(pg.title)));
    if (hit && !keys.includes(hit)) keys.push(hit);
  }
  for (const p of crawled) if (p.split('/').length === 2 && !keys.includes(p)) keys.push(p);
  return keys.slice(0, 12);
}

export async function buildTemplates(run, { log = console.log } = {}) {
  const site = JSON.parse(await readFile(path.join(run, 'portable', 'site.json'), 'utf8'));
  const crawl = JSON.parse(await readFile(path.join(run, 'crawl', 'site.json'), 'utf8').catch(() => 'null'));
  const url = site.source.url;
  const out = path.join(run, 'template');
  await rm(out, { recursive: true, force: true });

  // 1. copy
  const keys = choosePages(site, crawl);
  await new Promise((ok, no) => execFile(process.execPath, [path.join(here, '..', 'clone.mjs'), url, '--out', run, ...INTERACT, '--pages', keys.slice(1).join(','), '--max-pages', String(keys.length), '--concurrency', '4'],
    { maxBuffer: 64e6, env: process.env }, (e, so, se) => (e ? no(new Error(`copy failed: ${(se || e.message).split('\n').filter(Boolean).pop()}`)) : ok())));
  const dist = path.join(run, 'clone', 'dist');
  const copied = JSON.parse(await readFile(path.join(run, 'clone', 'pages.json'), 'utf8')).pages.filter((p) => p.bytes && !p.error);
  if (!copied.some((p) => p.key === '/')) throw new Error('the home page could not be copied');

  const media = path.join(run, 'portable', 'media');
  const MEDIA = new Set((await readdir(media).catch(() => [])).map((f) => f.replace(/\.webp$/, '')));
  const { keyOf, workFor, projectByPath } = lookups(site);
  // Menu links to project pages (not a project shown on the home page itself: links there are "Home").
  const nav = Object.fromEntries(site.projects.filter((p) => p.sourceUrl && pathOf(p.sourceUrl) !== '/').map((p) => [pathOf(p.sourceUrl), `project:${p.id}`]));
  const navTitles = Object.fromEntries(site.projects.map((p) => [`project:${p.id}`, String(p.title || '').replace(/\s+/g, ' ').trim().toLowerCase()]));
  const hosts = [new URL(url).host];
  const srv = await serve([['/media/', media], ['/', dist]]);
  const base = `http://127.0.0.1:${srv.address().port}`;
  const browser = await chromium.launch();
  const pages = [];
  try {
    // Each page's words, so a project page's own (its description, its show dates) can be told
    // from what every page has (footer, contact line): a page made from it for another project
    // drops its own.
    const words = new Map();
    for (const rec of copied) {
      const ctx = await browser.newContext({ ...DEVICES.desk, javaScriptEnabled: false });
      const page = await ctx.newPage();
      await page.goto(base + '/' + localPath(rec.key), { waitUntil: 'load', timeout: 60000 }).catch(() => {});
      words.set(rec.key, await page.evaluate(textsOf).catch(() => []));
      await ctx.close();
    }
    const sharedWith = (key) => [...new Set([...words].filter(([k]) => k !== key).flatMap(([, t]) => t))];
    for (const rec of copied) {
      const key = rec.key;
      const proj = projectByPath.get(key);
      const textPage = !proj && key !== '/' ? site.pages.find((pg) => slugify(key.split('/').pop()) === pg.id || slugify(key.split('/').pop()) === slugify(pg.title)) : null;
      const kind = key === '/' ? 'home' : proj ? 'project' : textPage ? 'page' : 'other';
      const entry = { key, path: localPath(key), kind, id: proj?.id || textPage?.id || null, devices: [], statementMarks: 0 };
      for (const [dev, opts] of Object.entries(DEVICES)) {
        const src = dev === 'phone' ? (rec.phone ? '/_phone/' + localPath(key) : null) : '/' + localPath(key);
        if (!src) continue;
        // 2-4. detect, tie, mark. The page's own script is off: what was copied is what's kept.
        const ctx = await browser.newContext({ ...opts, javaScriptEnabled: false });
        const page = await ctx.newPage();
        await page.goto(base + src, { waitUntil: 'load', timeout: 60000 }).catch(() => {});
        await page.waitForTimeout(500);
        const lists = await page.evaluate(detect);
        const tie = {}, srcKey = {}, layouts = {};
        for (const L of lists) {
          for (const it of L.items) {
            const k = keyOf(it, key);
            if (k) tie[it.id] = k;
            for (const u of it.srcs) { try { const w = workFor(mediaKey(u), key); if (w) srcKey[u] = `work:${w.id}`; } catch {} }
          }
          if (L.layout) layouts[L.id] = L.layout;
        }
        const fields = {};
        if (proj) {
          fields['project.title'] = proj.title; fields['project.year'] = proj.year;
          (proj.statement || []).forEach((t, i) => { fields[`project.statement.${i}`] = t; });
        }
        if (textPage) {
          fields['page.title'] = textPage.title;
          textPage.blocks.forEach((b, i) => { if (b.text) fields[`page.block.${i}`] = b.text; });
        }
        let html = await page.evaluate(annotate, { keys: tie, srcKey, layouts, page: { fields, nav, navTitles, self: key, hosts, shared: proj ? sharedWith(key) : null } });
        await ctx.close();
        // Every picture we have comes from our own copy, not the old host.
        html = html.replace(/(\s(?:src|data-src)=")([^"]+)"/g, (m, a, u) => {
          if (/^\/_?media\/[0-9a-f]{12}\.webp$/.test(u)) return `${a}/media/${u.split('/').pop()}"`;
          if (!/^(https?:)?\/\//.test(u)) return m;
          try { const f = sha(imageKey(new URL(u.replace(/&amp;/g, '&'), 'https://x').href)); return MEDIA.has(f) ? `${a}/media/${f}.webp"` : m; } catch { return m; }
        }).replace(/\s(?:srcset|data-srcset)="[^"]*https?:[^"]*"/g, '');
        const dir = path.join(out, 'pages', entry.path);
        await mkdir(dir, { recursive: true });
        await writeFile(path.join(dir, `${dev}.html`), html);
        entry.devices.push(dev);
        if (proj) entry.statementMarks = Math.max(entry.statementMarks, (html.match(/data-pt-field="project\.statement\.\d+"/g) || []).length);
        entry.lists = (entry.lists || 0) + lists.filter((L) => L.items.some((i) => tie[i.id])).length;
        // Lists of works (not a page of projects, like a category page): what a new project's page needs.
        entry.workLists = (entry.workLists || 0) + lists.filter((L) => { const ks = L.items.map((i) => tie[i.id]?.key).filter(Boolean); return ks.length && ks.filter((k) => k.startsWith('work:')).length * 2 >= ks.length; }).length;
      }
      pages.push(entry);
    }
  } finally {
    await browser.close();
    srv.close();
  }
  await cp(path.join(dist, '_portable'), path.join(out, 'shared', '_portable'), { recursive: true });

  // A project page that new and uncopied projects are made from: one showing works, the plainest (fewest
  // lists; a page scattering single pictures, like an archive, has many), then the earliest on the
  // home page, which is usually a regular body of work.
  const homeAt = (p) => { const i = site.home.indexOf(p.id); return i < 0 ? Infinity : i; };
  const projectTemplate = pages.filter((p) => p.kind === 'project' && p.lists).sort((a, b) => !a.workLists - !b.workLists || a.lists - b.lists || homeAt(a) - homeAt(b))[0]?.key || null;
  const known = [...site.works.map((w) => `work:${w.id}`), ...site.projects.map((p) => `project:${p.id}`)];
  // The orders as imported: once the artist reorders, the page follows theirs.
  const orders = { home: site.home, ...Object.fromEntries(site.projects.map((p) => [p.id, p.works])) };
  // Works hidden as imported (extra copies, ones the site didn't show): those stay as the page has them.
  const hiddenThen = site.works.filter((w) => w.hidden).map((w) => w.id);
  const index = { url, madeAt: Date.now(), pages, projectTemplate, known, orders, hiddenThen, check: null };
  await writeFile(path.join(out, 'index.json'), JSON.stringify(index, null, 1));

  // 5. check: the home page, filled from the data as imported, against the original.
  index.check = await check(run, site, index).catch((e) => ({ ok: false, error: String(e.message || e) }));
  // New projects need a project page to be made from; without one the studio's edits wouldn't show.
  if (index.check.ok && !projectTemplate && site.projects.some((p) => !p.hidden)) Object.assign(index.check, { ok: false, why: 'no project page to make new ones from' });
  await writeFile(path.join(out, 'index.json'), JSON.stringify(index, null, 1));
  log(`  template: ${pages.length} pages copied (${pages.map((p) => p.kind).join(', ')}); check ${JSON.stringify(index.check)}`);
  return index;
}

/** The home page filled from the data, desktop and phone, scored against the original's screenshots. */
async function check(run, site, index) {
  const tdir = path.join(run, 'template');
  const shots = path.join(run, 'clone', 'original', 'home');
  const work = path.join(run, 'template-check');
  await rm(work, { recursive: true, force: true });
  await mkdir(work, { recursive: true });
  const scores = {}, blanks = {}, unsure = {}, shown = {};
  const browser = await chromium.launch();
  try {
    for (const dev of ['desk', 'phone']) {
      const orig = path.join(shots, dev === 'desk' ? 'fold.jpg' : 'fold-phone.jpg');
      if (!(await exists(orig))) continue;
      const html = await renderPage(tdir, site, { key: '/', device: dev, relative: false });
      if (!html) continue;
      await writeFile(path.join(work, `${dev}.html`), html);
      const srv = await serve([['/media/', path.join(run, 'portable', 'media')], ['/_portable/', path.join(tdir, 'shared', '_portable')], ['/', work]]);
      const ctx = await browser.newContext({ ...DEVICES[dev], deviceScaleFactor: 1 });
      const page = await ctx.newPage();
      await page.goto(`http://127.0.0.1:${srv.address().port}/${dev}.html`, { waitUntil: 'load', timeout: 45000 }).catch(() => {});
      await page.waitForTimeout(1500);
      const shot = path.join(work, `${dev}.png`);
      await page.screenshot({ path: shot });
      await ctx.close();
      srv.close();
      scores[dev] = await similarity(orig, shot);
      // What a blank page would score: on a mostly white site that's already high, so the copy has
      // to close most of the gap between blank and the original, not just score well.
      const { width, height } = await sharp(orig).metadata();
      const blank = path.join(work, `${dev}-blank.png`);
      await sharp({ create: { width, height, channels: 3, background: '#fff' } }).png().toFile(blank);
      blanks[dev] = await similarity(orig, blank);
      // The original's screenshot came out empty (taken before it drew): it can't judge the copy,
      // so the copy only has to show something.
      if (blanks[dev] >= 0.985) { unsure[dev] = true; shown[dev] = (await similarity(shot, blank)) < 0.97; }
    }
  } finally {
    await browser.close();
  }
  const devs = Object.keys(scores);
  const good = (d) => (unsure[d] ? shown[d] : scores[d] >= GOOD_ENOUGH && 1 - scores[d] <= BLANK_SHARE * (1 - blanks[d]));
  return { scores, blanks, ...(Object.keys(unsure).length ? { unsure } : {}), ok: devs.length > 0 && devs.every(good) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const run = path.resolve(process.argv[2] || '.');
  await buildTemplates(run);
  await closeBrowser();
}
