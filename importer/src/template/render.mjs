// Fill a site's templates from its data: for the studio's preview (one page) and for publishing (all).
//
// A template is filled in a browser page with its scripts off (one browser, kept open), because the
// layouts it redoes (Squarespace Fluid Engine, Cargo grids) are read from the page's own CSS.
//
// Pages: every copied page whose project or text page still exists, plus a page for every other
// shown project (one the import didn't copy, or one made in Portable), made from a copied project page.
// Paths in the output are relative, so the site works at any address (/s/<slug>/ or its own domain).

import { chromium } from 'playwright';
import { cp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fill, readLists, serialize } from './inpage.mjs';
import { pathOf, planPage, projectPath } from './plan.mjs';

let browser = null;
const getBrowser = () => (browser ||= chromium.launch().catch((e) => { browser = null; throw e; }));
export async function closeBrowser() { if (browser) { const b = await browser; browser = null; await b.close().catch(() => {}); } }

const localPath = (key) => (key === '/' ? '' : key.slice(1).split('/').map(encodeURIComponent).join('/') + '/');
const indexCache = new Map();
async function indexOf(tdir) {
  const f = path.join(tdir, 'index.json');
  const raw = await readFile(f, 'utf8');
  const hit = indexCache.get(f);
  if (hit?.raw === raw) return hit.index;
  const index = JSON.parse(raw);
  indexCache.set(f, { raw, index });
  return index;
}

/** Every page the site has now: [{key, entry (the template), as (project shown, for made pages)}]. */
export async function pagesOf(tdir, site) {
  const index = await indexOf(tdir);
  const projects = new Map(site.projects.map((p) => [p.id, p]));
  const out = [];
  const tpl = index.pages.find((p) => p.key === index.projectTemplate);
  for (const entry of index.pages) {
    const proj = entry.kind === 'project' && projects.get(entry.id);
    if (entry.kind === 'project' && (!proj || proj.hidden)) continue;
    if (entry.kind === 'page' && !site.pages.some((p) => p.id === entry.id)) continue;
    // A project page whose pictures aren't in any list we found (placed one by one) can't take new
    // works or a new order: once the artist adds or reorders, it's drawn like the site's other
    // project pages.
    const then = index.orders?.[entry.id];
    if (proj && entry.workLists === 0 && then && tpl && tpl !== entry) {
      const now = proj.works.filter((id) => then.includes(id) || site.works.some((w) => w.id === id && !w.hidden));
      if (now.some((id) => !then.includes(id)) || JSON.stringify(now) !== JSON.stringify(then.filter((id) => now.includes(id)))) {
        out.push({ key: entry.key, entry: tpl, as: proj });
        continue;
      }
    }
    out.push({ key: entry.key, entry, as: null });
  }
  if (tpl) {
    const have = new Set(out.map((p) => p.key));
    for (const p of site.projects) {
      const key = projectPath(p);
      if (p.hidden || have.has(key) || !p.works.length) continue;
      out.push({ key, entry: tpl, as: p });
      have.add(key);
    }
  }
  return out;
}

/** Make a page's absolute paths relative to where it's served (depth: folders below the site's root). */
export function relativize(html, depth, have, origin) {
  const pre = depth ? '../'.repeat(depth) : './';
  const fix = (p) => {
    if (/^\/(_portable|media)\//.test(p)) return pre + p.slice(1);
    const m = p.match(/^([^?#]*)(.*)$/);
    const key = pathOf(m[1]);
    if (key && have.has(key)) return pre + localPath(key) + m[2];
    return origin ? origin.replace(/\/$/, '') + p : pre + p.slice(1);
  };
  return html
    .replace(/(\s(?:src|href|poster|data-src|action)=")(\/(?!\/)[^"]*)"/g, (_, a, p) => `${a}${fix(p)}"`)
    .replace(/(\ssrcset=")([^"]*)"/g, (_, a, v) => `${a}${v.split(/,\s*/).map((e) => (e.startsWith('/') && !e.startsWith('//') ? pre + e.slice(1) : e)).join(', ')}"`)
    .replace(/url\((["']?)\/(?!\/)/g, (_, q) => `url(${q}${pre}`);
}

/**
 * One page, filled. key: the page's path ("/", "/about"); device: desk or phone.
 * relative: make paths relative (for serving); have: the paths of every page the site has.
 * Returns null when the site has no such page.
 */
export async function renderPage(tdir, site, { key, device = 'desk', relative = true, have = null, origin = null }) {
  const all = await pagesOf(tdir, site);
  const hit = all.find((p) => p.key === key);
  if (!hit) return null;
  const index = await indexOf(tdir);
  const dev = hit.entry.devices.includes(device) ? device : 'desk';
  const html = await readFile(path.join(tdir, 'pages', hit.entry.path, `${dev}.html`), 'utf8');
  const b = await getBrowser();
  const ctx = await b.newContext({ javaScriptEnabled: false });
  let out;
  try {
    const page = await ctx.newPage();
    // Served from a made-up address so the page parses as a real one (shadow DOM included); nothing else loads.
    const at = 'http://portable.invalid/' + localPath(key);
    await page.route('**/*', (r) => (r.request().url() === at ? r.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html }) : r.abort()));
    await page.goto(at, { waitUntil: 'domcontentloaded', timeout: 30000 });
    const lists = await page.evaluate(readLists);
    const plan = planPage({ lists, site, known: index.known, orders: index.orders, hiddenThen: index.hiddenThen, page: hit.entry, as: hit.as, have: have || new Set(all.map((p) => p.key)) });
    await page.evaluate(fill, plan);
    out = await page.evaluate(serialize);
  } finally {
    await ctx.close();
  }
  // A made page's tab title: the project's name, keeping the site's " | Name" ending if it had one.
  if (hit.as) out = out.replace(/(<title[^>]*>)([^<]*)(<\/title>)/i, (m, a, t, c) => { const at = t.search(/\s[|–—·•-]\s/); return a + (hit.as.title || 'Untitled') + (at >= 0 ? t.slice(at) : '') + c; });
  if (!relative) return out;
  const depth = key === '/' ? 0 : key.split('/').length - 1;
  return relativize(out, depth, have || new Set(all.map((p) => p.key)), origin || (index.url ? new URL(index.url).origin : null));
}

/** Write every page into `out` (made empty first), with the shared files under _portable/. */
export async function writeSite(tdir, site, out) {
  const files = await renderAll(tdir, site);
  await rm(out, { recursive: true, force: true });
  for (const [f, html] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(out, f)), { recursive: true });
    await writeFile(path.join(out, f), html);
  }
  await cp(path.join(tdir, 'shared', '_portable'), path.join(out, '_portable'), { recursive: true }).catch(() => {});
  return files;
}

const PHONE_UA = /iPhone|iPod|Android.+Mobile|Mobile Safari|Windows Phone/i;
/** The page a request gets: a phone gets the phone page under _phone/ when there is one. rel: "", "about/", "about/index.html". */
export async function pageFile(dir, rel, userAgent) {
  let clean = rel.replace(/^\/+/, '');
  try { clean = decodeURIComponent(clean); } catch {}
  const file = !clean || clean.endsWith('/') ? clean + 'index.html' : clean;
  if (PHONE_UA.test(userAgent || '') && file.endsWith('.html') && !file.startsWith('_phone/')) {
    const ph = path.join(dir, '_phone', file);
    if (await stat(ph).then((s) => s.isFile(), () => false)) return '_phone/' + file;
  }
  return file;
}

/** Every page, filled: {relative file path: html}. Phone pages go under _phone/, made for the same address. */
export async function renderAll(tdir, site) {
  const all = await pagesOf(tdir, site);
  const have = new Set(all.map((p) => p.key));
  const files = {};
  for (const p of all) {
    for (const dev of p.entry.devices) {
      const html = await renderPage(tdir, site, { key: p.key, device: dev, have });
      // File names are the plain path (the server decodes request paths); links use the encoded one.
      if (html) files[(dev === 'phone' ? '_phone/' : '') + (p.key === '/' ? '' : p.key.slice(1) + '/') + 'index.html'] = html;
    }
  }
  return files;
}
