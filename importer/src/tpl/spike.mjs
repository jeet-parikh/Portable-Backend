#!/usr/bin/env node
// SPIKE: turn a copied site's pages into templates filled from Portable's data.
//
//   node src/tpl/spike.mjs <host> <import dir> <clone dir> <port>
//
// For the home page and project pages it can tie to the data:
//  1. finds the repeating items (grid cells, pictures in a project) in the copied page
//  2. ties each item to a project or a work (by link, or by the picture's file)
//  3. keeps the page as a template: items keyed to data, texts bound to fields
//  4. fills the template from site.json, as imported and with edits
//  5. screenshots original / copy / template / template+edits / today's rebuild, and scores them
// Writes into <clone dir>/dist/_tpl*/ and <clone dir>/../spike/.

import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { cp, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import sharp from 'sharp';
import { imageKey } from '../dom.mjs';

const [host, importDir, cloneDir, portArg] = process.argv.slice(2);
const PORT = Number(portArg);
const dist = path.join(cloneDir, 'dist');
const outDir = path.join(cloneDir, '..', 'spike');
await mkdir(outDir, { recursive: true });
const sha = (s) => createHash('sha1').update(s).digest('hex').slice(0, 12);
// A picture's file name in our copy: the copier may already have pointed it at /_media/.
const mediaKey = (u) => { const m = /\/_media\/([0-9a-f]{12})\.webp/.exec(u); return m ? m[1] : sha(imageKey(new URL(u, 'https://x').href)); };
const site = JSON.parse(await readFile(path.join(importDir, 'portable', 'site.json'), 'utf8'));
const pagesJson = JSON.parse(await readFile(path.join(cloneDir, 'pages.json'), 'utf8'));
const log = (...a) => console.log(host, ...a);

// ---------- serve the copy (its pages use absolute /_portable/ paths) and the rebuild ----------
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf', '.json': 'application/json' };
function serve(root, port) {
  return new Promise((ok) => {
    const s = createServer(async (req, res) => {
      let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      let f = path.join(root, p);
      const st = await stat(f).catch(() => null);
      if (st?.isDirectory()) f = path.join(f, 'index.html');
      const st2 = await stat(f).catch(() => null);
      if (!st2?.isFile()) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'content-type': TYPES[path.extname(f).toLowerCase()] || 'application/octet-stream' });
      createReadStream(f).pipe(res);
    }).listen(port, '127.0.0.1', () => ok(s));
  });
}
// New pictures (edits) are served by the copy from /_media/.
await cp(path.join(importDir, 'portable', 'media'), path.join(dist, '_media'), { recursive: true });
const srv1 = await serve(dist, PORT);
const srv2 = await serve(path.join(importDir, 'portable'), PORT + 100);
const COPY = `http://127.0.0.1:${PORT}`;
const REBUILD = `http://127.0.0.1:${PORT + 100}/look/`;

// ---------- data lookups ----------
const MEDIA = new Set((await readdir(path.join(dist, '_media'))).map((f) => f.replace(/\.webp$/, '')));
// One picture can belong to several works (the same piece under two projects; the extra copies hidden).
const worksByMedia = new Map();
for (const w of site.works) { const k = w.photo.uri.replace(/^media\//, '').replace(/\.webp$/, ''); if (!worksByMedia.has(k)) worksByMedia.set(k, []); worksByMedia.get(k).push(w); }
// The work a picture stands for on a page: the one in this page's project, else one that's shown.
const workFor = (k, here) => { const ws = worksByMedia.get(k); if (!ws) return null; const proj = here && projectByPath.get(here); return (proj && ws.find((w) => w.project === proj.id && !w.hidden)) || ws.find((w) => !w.hidden) || ws[0]; };
const workByMedia = { get: (k) => workFor(k, null) };
const pathOf = (u) => { try { return decodeURIComponent(new URL(u).pathname).replace(/\/+$/, '') || '/'; } catch { return null; } };
const projectByPath = new Map(site.projects.filter((p) => p.sourceUrl).map((p) => [pathOf(p.sourceUrl), p]));
const ORIGINAL_KEYS = new Set([...site.works.map((w) => `work:${w.id}`), ...site.projects.map((p) => `project:${p.id}`)]);
const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();

// ---------- in the page: find repeating items ----------
function detect() {
  const roots = [document];
  for (let i = 0; i < roots.length; i++) for (const el of roots[i].querySelectorAll('*')) if (el.shadowRoot) roots.push(el.shadowRoot);
  const all = (sel) => roots.flatMap((r) => [...r.querySelectorAll(sel)]);
  const up = (n) => n.parentElement || (n.parentNode && n.parentNode.host) || null;
  // In the page's header, menu or footer. (Not by <body>/<html> classes: builders put "header-…" settings there.)
  const CHROME_CLASS = /^(site-?)?(header|footer|nav|navbar|navigation|menu)([-_](inner|wrapper|container|bar|display[-_]\w+|title|logo))?$/i;
  const inChrome = (el) => { for (let n = el; n && n !== document.body && n !== document.documentElement; n = up(n)) if (n.matches?.('header, nav, footer, [role="navigation"], [role="banner"]') || [...(n.classList || [])].some((c) => CHROME_CLASS.test(c))) return true; return false; };
  // A picture of the work: an <img> or a box with a background picture, big enough to be art.
  const pics = [];
  for (const img of all('img')) {
    const r = img.getBoundingClientRect();
    const src = img.getAttribute('src') || '';
    if (r.width >= 60 && r.height >= 60 && !src.startsWith('data:') && !/\.svg(\?|$)/i.test(src) && !inChrome(img)) pics.push(img);
  }
  for (const el of all('div, span, a, figure, section')) {
    const bg = getComputedStyle(el).backgroundImage;
    const r = el.getBoundingClientRect();
    if (bg && bg.startsWith('url(') && r.width >= 80 && r.height >= 80 && !el.querySelector('img') && !inChrome(el)) pics.push(el);
  }
  const picSet = new Set(pics);
  const hasPic = (el) => pics.some((p) => el === p || el.contains(p) || (el.shadowRoot && el.shadowRoot.contains(p)));
  const sig = (el) => el.tagName + '.' + [...el.classList].filter((c) => !/\d{3,}|active|current|loaded|visible|show|selected/i.test(c)).sort().join('.');
  // For each picture, the lowest ancestor that is one of ≥3 like siblings that each hold a picture.
  const lists = new Map();
  for (const p of pics) {
    for (let a = p, depth = 0; a && up(a) && depth < 12; a = up(a), depth++) {
      const parent = up(a);
      const kids = [...parent.children].filter((c) => sig(c) === sig(a) && hasPic(c));
      if (kids.length >= 3) {
        if (!lists.has(parent)) lists.set(parent, { parent, sig: sig(a), items: new Set() });
        lists.get(parent).items.add(a);
        break;
      }
    }
  }
  // Items: the like siblings of each list (including ones whose pictures weren't counted).
  const out = [];
  let li = 0;
  for (const L of lists.values()) {
    let items = [...L.parent.children].filter((c) => sig(c) === L.sig);
    if (items.length < 3) continue;
    // Squarespace Fluid Engine: pictures and captions are separate blocks on one grid.
    // A caption belongs to the picture just above it whose columns it shares.
    const partsOf = new Map();
    if (L.parent.classList.contains('fluid-engine')) {
      const g = (el) => { const cs = getComputedStyle(el); return { r1: +cs.gridRowStart, r2: +cs.gridRowEnd, c1: +cs.gridColumnStart, c2: +cs.gridColumnEnd }; };
      const isPic = (x) => hasPic(x) || !!x.querySelector('.sqs-block-image img, .sqs-block-gallery img');
      // Every block on the grid counts (a block's classes can differ from its neighbours').
      const blocks = [...L.parent.children].filter((c) => c.classList.contains('fe-block'));
      const picBlocks = blocks.filter(isPic);
      if (picBlocks.length >= 3) {
        for (const b of blocks.filter((x) => !isPic(x))) {
          const a = g(b);
          const owner = picBlocks.map((p) => [p, g(p)]).filter(([, q]) => q.c1 < a.c2 && a.c1 < q.c2 && q.r2 <= a.r1 + 1 && a.r1 - q.r2 <= 3).sort((x, y) => y[1].r2 - x[1].r2)[0];
          if (owner) { if (!partsOf.has(owner[0])) partsOf.set(owner[0], []); partsOf.get(owner[0]).push(b); }
        }
        items = picBlocks;
        L.parent.setAttribute('data-pt-fluid', '');
      }
    }
    const listId = `L${li++}`;
    L.parent.setAttribute('data-pt-list', listId);
    const info = items.map((it0, i) => {
      const it = it0;
      it.setAttribute('data-pt-item', `${listId}-${i}`);
      const parts = partsOf.get(it) || [];
      for (const p of parts) p.setAttribute('data-pt-part', `${listId}-${i}`);
      const imgs = [...it.querySelectorAll('img'), ...(it.shadowRoot ? it.shadowRoot.querySelectorAll('img') : [])];
      const srcs = imgs.flatMap((im) => [im.getAttribute('src'), ...['data-src', 'data-lazy', 'data-original', 'data-url', 'data-image'].map((a) => im.getAttribute(a)), ...(im.getAttribute('srcset') || '').split(/,\s+/).map((s) => s.trim().split(/\s+/)[0])]).filter(Boolean);
      for (const el of [it, ...it.querySelectorAll('*')]) { const bg = getComputedStyle(el).backgroundImage; const m = bg && bg.match(/url\("?([^")]+)"?\)/); if (m) srcs.push(m[1]); }
      const links = [it.closest('a'), it.hasAttribute('href') ? it : null, ...it.querySelectorAll('a[href], [data-pt-link]')].filter(Boolean).map((a) => a.getAttribute('href')).filter(Boolean);
      for (const p of parts) links.push(...[...p.querySelectorAll('a[href]')].map((a) => a.getAttribute('href')));
      const texts = [it, ...parts].flatMap((x) => [...x.querySelectorAll('*')]).filter((e) => e.children.length === 0 && e.textContent.trim()).map((e) => e.textContent.replace(/\s+/g, ' ').trim()).slice(0, 8);
      const st = it.getAttribute('style') || '';
      return { id: `${listId}-${i}`, srcs, links, texts, pics: imgs.filter((im) => picSet.has(im)).length, positioned: /(^|;)\s*(top|left|transform)\s*:/.test(st) || getComputedStyle(it).position === 'absolute' };
    });
    const r = L.parent.getBoundingClientRect();
    const pcs = getComputedStyle(L.parent);
    r.left += parseFloat(pcs.borderLeftWidth) || 0; // (placed from the padding box)
    let layout = null;
    if (items.filter((it) => getComputedStyle(it).position === 'absolute').length >= items.length * 0.8) {
      // Measured the way the page placed them: against the box they're placed in.
      // Where each was drawn, against the box they're placed in (some sites place by transform, some by top/left).
      const q = items.map((it) => { const b = it.getBoundingClientRect(); return { x: Math.round(b.left - r.left), y: Math.round(b.top - r.top), w: Math.round(b.width), h: Math.round(b.height) }; });
      const byTransform = items.some((it) => /translate/.test(it.style.transform || ''));
      const spots = new Set(q.map((b) => `${b.x},${b.y}`));
      if (spots.size <= 2) layout = { kind: 'stack' }; // a slideshow: every slide in the same place
      else {
        const cols = [...new Set(q.map((b) => b.x))].sort((a, b) => a - b);
        const byCol = cols.map((c) => q.filter((b) => b.x === c).sort((a, b) => a.y - b.y));
        const gaps = byCol.flatMap((col) => col.slice(1).map((b, i) => b.y - (col[i].y + col[i].h))).filter((g) => g >= 0);
        const imgH = (it) => { const im = it.querySelector('img'); return im ? im.getBoundingClientRect().height : it.getBoundingClientRect().height; };
        layout = { kind: 'masonry', byTransform, imgH: Math.round(imgH(items[0])), cols, top: Math.min(...q.map((b) => b.y)), gap: gaps.length ? gaps.sort((a, b) => a - b)[Math.floor(gaps.length / 2)] : 0, width: q[0].w,
          extra: Math.max(0, q[0].h - imgH(items[0])), heights: {}, ids: items.map((it, i) => [`${listId}-${i}`, q[i].h]) };
      }
    }
    out.push({ id: listId, layout, sig: L.sig, items: info, rect: { y: Math.round(r.top + scrollY), h: Math.round(r.height), w: Math.round(r.width) } });
  }
  return out;
}

// In the page: write down which item is which, and which texts are which field.
function annotate({ keys, srcKey }) {
  const roots = [document];
  for (let i = 0; i < roots.length; i++) for (const el of roots[i].querySelectorAll('*')) if (el.shadowRoot) roots.push(el.shadowRoot);
  // Each picture: which work it shows.
  for (const r of roots) for (const im of r.querySelectorAll('img')) {
    const all = [im.getAttribute('src'), ...['data-src', 'data-lazy', 'data-original', 'data-url', 'data-image'].map((a) => im.getAttribute(a)), ...(im.getAttribute('srcset') || '').split(/,\s+/).map((x) => x.trim().split(/\s+/)[0])].filter(Boolean);
    const k = all.map((u) => srcKey[u]).find(Boolean);
    if (k) im.setAttribute('data-pt-img', k);
  }
  for (const [id, k] of Object.entries(keys)) {
    const it = roots.map((r) => r.querySelector(`[data-pt-item="${id}"]`)).find(Boolean);
    if (!it) continue;
    it.setAttribute('data-pt-key', k.key);
    const parts = it.parentNode ? [...it.parentNode.children].filter((c) => c.getAttribute('data-pt-part') === id) : [];
    for (const e of [it, ...parts].flatMap((x) => [...x.querySelectorAll('*')])) {
      if (e.children.length) continue;
      const t = e.textContent.replace(/\s+/g, ' ').trim().toLowerCase();
      // A title is often shown in quotes ("Pool Party"): keep the quotes, swap what's inside.
      const bare = t.replace(/^["“”'‘’]+|["“”'‘’]+$/g, '').trim();
      for (const [field, v] of Object.entries(k.fields)) if (v && (t === v || bare === v)) {
        e.setAttribute('data-pt-text', field);
        const raw = e.textContent, at = raw.toLowerCase().indexOf(v);
        if (t !== v && at >= 0) e.setAttribute('data-pt-wrap', raw.slice(0, at) + '{}' + raw.slice(at + v.length));
      }
    }
  }
  // Things a site reveals with a scroll animation start hidden; the copy has no such script, so show them.
  const reveal = document.createElement('style');
  reveal.setAttribute('data-pt', 'reveal');
  reveal.textContent = '.preSlide,.preFade,.preScale,.preClip,.preFlex{opacity:1!important;transform:none!important;clip-path:none!important}';
  document.head.append(reveal);
  const shadows = roots.slice(1);
  return '<!doctype html>\n' + (document.documentElement.getHTML ? `<html${[...document.documentElement.attributes].map((a) => ` ${a.name}="${a.value.replace(/"/g, '&quot;')}"`).join('')}>` + document.documentElement.getHTML({ serializableShadowRoots: true, shadowRoots: shadows }) + '</html>' : document.documentElement.outerHTML);
}

// In the page: fill the template from the data. plan: { [listId]: { order: [key], entities: { key: {title, caption, img, href, isNew} } } }
function fill(plan) {
  const roots = [document];
  for (let i = 0; i < roots.length; i++) for (const el of roots[i].querySelectorAll('*')) if (el.shadowRoot) roots.push(el.shadowRoot);
  const stats = { kept: 0, made: 0, dropped: 0 };
  // A copy that keeps shadow DOM too (a plain copy leaves web components like Cargo's empty).
  function cloneDeep(el) {
    const c = el.cloneNode(true);
    const a = [el, ...el.querySelectorAll('*')], b = [c, ...c.querySelectorAll('*')];
    a.forEach((x, i) => { if (x.shadowRoot && b[i] && !b[i].shadowRoot) { const r = b[i].attachShadow({ mode: 'open', serializable: true }); r.innerHTML = x.shadowRoot.innerHTML; } });
    return c;
  }
  // One element of an item, given its data: texts (when changed), pictures, links.
  function dress(el, e, key, fresh) {
    const fields = [el, ...el.querySelectorAll('[data-pt-text]')].filter((x) => x.hasAttribute('data-pt-text'));
    if (e.changed || fresh) for (const t of fields) { const v = e[t.getAttribute('data-pt-text')] ?? ''; const w = t.getAttribute('data-pt-wrap'); t.textContent = w && v ? w.replace('{}', v) : v; }
    // A new item copied from another: nothing of the other's own words stays (description, year, "Sold").
    if (fresh) {
      const tw = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      const drop = [];
      for (let n = tw.nextNode(); n; n = tw.nextNode()) if (n.textContent.trim() && !n.parentElement.closest('[data-pt-text]')) drop.push(n);
      for (const n of drop) n.textContent = '';
    }
    if (e.img) {
      const every = [...el.querySelectorAll('img'), ...[el, ...el.querySelectorAll('*')].filter((x) => x.shadowRoot).flatMap((x) => [...x.shadowRoot.querySelectorAll('img')])];
      // Kept: only the pictures of this work. New: the template's pictures of its work.
      const imgs = fresh ? every.filter((im) => im.hasAttribute('data-pt-img')).slice(0, 1) : every.filter((im) => im.getAttribute('data-pt-img') === (e.picKey || key));
      if (fresh) for (const im of every.filter((im) => im.hasAttribute('data-pt-img')).slice(1)) im.closest('[data-pt-item] > *')?.remove?.();
      for (const im of imgs) { im.src = e.img; im.removeAttribute('srcset'); im.removeAttribute('data-srcset'); im.removeAttribute('data-src'); if (fresh) im.style.objectFit ||= 'cover'; }
      for (const x of [el, ...el.querySelectorAll('*')]) if ((x.getAttribute('style') || '').includes('url(')) x.style.backgroundImage = `url("${e.img}")`;
      if (imgs.length || fresh) e.fresh = fresh;
    }
    if (e.href) for (const a of [...el.querySelectorAll('a[href]'), ...(el.matches('[href]') ? [el] : [])]) a.setAttribute('href', e.href);
  }

  // Squarespace Fluid Engine: every block is pinned to grid lines by its own CSS rule (one per
  // screen size). A work is its picture block plus the caption blocks under it. Works take the
  // cells in reading order; extra works get new cells at the same spacing; what's below moves.
  function fillFluid(listId, parent, P) {
    const rules = [];
    const walk = (list, media) => { for (const r of list) { if (r.conditionText !== undefined && r.cssRules && !(r instanceof CSSStyleRule)) walk(r.cssRules, r.conditionText); else if (r instanceof CSSStyleRule) rules.push({ sel: r.selectorText.trim(), media, style: r.style }); } };
    for (const s of document.styleSheets) { try { walk(s.cssRules, ''); } catch {} }
    const feCls = (el) => [...el.classList].find((c) => /^fe-block-/.test(c));
    const placed = rules.filter((r) => /^\.fe-block-[\w-]+$/.test(r.sel) && r.style.gridRowStart);
    const medias = [...new Set(placed.map((r) => r.media))].sort((a, b) => (a ? 1 : 0) - (b ? 1 : 0));
    const area = (el, m) => {
      const c = el.dataset.ptCls || feCls(el);
      const r = placed.filter((x) => x.sel === '.' + c && x.media === m).pop() || placed.filter((x) => x.sel === '.' + c && x.media === '').pop();
      return r ? { r1: +r.style.gridRowStart, c1: +r.style.gridColumnStart, r2: +r.style.gridRowEnd, c2: +r.style.gridColumnEnd } : null;
    };
    const items = [...parent.children].filter((c) => c.hasAttribute('data-pt-item'));
    const partsOf = (it) => [...parent.children].filter((c) => c.getAttribute('data-pt-part') === it.dataset.ptItem);
    const keysNow = items.filter((i) => i.dataset.ptKey).map((i) => i.dataset.ptKey);
    const byKey = new Map(items.filter((i) => i.dataset.ptKey).map((i) => [i.dataset.ptKey, i]));
    const tmpl = items.find((i) => i.dataset.ptKey) || items[0];
    for (const el of [...parent.children]) if (feCls(el)) el.dataset.ptCls = feCls(el);
    // Where everything was, per screen size, before any change.
    const orig = {};
    for (const m of medias) {
      const all = [...items, ...items.flatMap(partsOf)].map((el) => area(el, m)).filter(Boolean);
      orig[m] = { slots: items.map((it) => area(it, m)).filter(Boolean).sort((a, b) => a.r1 - b.r1 || a.c1 - b.c1), end: Math.max(...all.map((a) => a.r2)) };
    }
    const others = [...parent.children].filter((c) => !c.hasAttribute('data-pt-item') && !c.hasAttribute('data-pt-part') && c.dataset.ptCls);
    // Dropped works go, with their captions.
    for (const it of items) if (it.dataset.ptKey && !P.order.includes(it.dataset.ptKey)) { for (const p of partsOf(it)) p.remove(); it.remove(); stats.dropped++; }
    const groups = [];
    let n = 0, last = null;
    // Pictures we couldn't tie to a work (the import missed them) stay, and move along with
    // the work before them.
    const pinnedAfter = new Map();
    { let pred = null; for (const it of items) { if (!it.isConnected) continue; if (it.dataset.ptKey) pred = it.dataset.ptKey; else { if (!pinnedAfter.has(pred)) pinnedAfter.set(pred, []); pinnedAfter.get(pred).push(it); } } }
    const pin = (k) => { for (const it of pinnedAfter.get(k) || []) { const parts = partsOf(it); groups.push({ it, parts, fresh: false }); last = parts.length ? parts[parts.length - 1] : it; } };
    pin(null);
    for (const key of P.order) {
      const e = P.entities[key];
      let it = byKey.get(key), parts;
      const fresh = !it;
      if (fresh) {
        it = cloneDeep(tmpl);
        it.setAttribute('data-pt-item', `${listId}-new${n++}`);
        parts = partsOf(tmpl).map((p) => { const c = cloneDeep(p); c.setAttribute('data-pt-part', it.dataset.ptItem); return c; });
        const after = last ? last : null;
        let ref = after ? after.nextSibling : parent.firstChild;
        for (const x of [it, ...parts]) parent.insertBefore(x, ref);
        stats.made++;
      } else { parts = partsOf(it); stats.kept++; }
      it.setAttribute('data-pt-key', key);
      for (const x of [it, ...parts]) dress(x, e, key, fresh);
      groups.push({ it, parts, fresh });
      last = parts.length ? parts[parts.length - 1] : it;
      pin(key);
    }
    const changed = P.order.length !== keysNow.length || P.order.some((k, i) => keysNow[i] !== k) || groups.some((g) => g.fresh);
    if (!changed) return;
    let css = '', id = 0;
    const put = (el, a) => { if (!el.dataset.ptPlace) el.dataset.ptPlace = `${listId}-${id++}`; return `[data-pt-place="${el.dataset.ptPlace}"]{grid-area:${a.r1} / ${a.c1} / ${a.r2} / ${a.c2} !important}`; };
    for (const m of medias) {
      const S = orig[m].slots.slice();
      if (!S.length) continue;
      const perRow = S.filter((s) => s.r1 === S[0].r1).length;
      const step = S[perRow] ? S[perRow].r1 - S[0].r1 : orig[m].end - S[0].r1;
      while (S.length < groups.length) { const b = S[S.length - perRow]; S.push({ r1: b.r1 + step, r2: b.r2 + step, c1: b.c1, c2: b.c2 }); }
      let out = [], end = 0;
      groups.forEach((g, i) => {
        const own = area(g.it, m), slot = S[i];
        out.push(put(g.it, slot)); end = Math.max(end, slot.r2);
        for (const p of g.parts) {
          const a = area(p, m); if (!a || !own) continue;
          // A caption under the picture keeps its distance from the picture's bottom (cells differ in height).
          const below = a.r1 >= own.r2 - 1, dr = below ? slot.r2 - own.r2 : slot.r1 - own.r1;
          const q = { r1: a.r1 + dr, r2: a.r2 + dr, c1: slot.c1 + (a.c1 - own.c1), c2: slot.c1 + (a.c2 - own.c1) };
          out.push(put(p, q)); end = Math.max(end, q.r2);
        }
      });
      // Whatever sat below the works moves by as many rows as the works grew or shrank.
      const d = end - orig[m].end;
      if (d) {
        for (const o of others) { const a = area(o, m); if (a && a.r1 >= orig[m].end) out.push(put(o, { ...a, r1: a.r1 + d, r2: a.r2 + d })); }
        const cc = [...parent.classList].find((c) => /^fe-[0-9a-f]{12,}$/.test(c));
        const rr = rules.filter((r) => r.sel === '.' + cc && r.media === m && /repeat\(\s*\d+/.test(r.style.gridTemplateRows || '')).pop();
        if (rr) out.push(`[data-pt-list="${listId}"]{grid-template-rows:${rr.style.gridTemplateRows.replace(/repeat\(\s*(\d+)/, (x, k) => `repeat(${Math.max(1, +k + d)}`)} !important}`);
      }
      css += m ? `@media ${m}{${out.join('')}}` : out.join('');
    }
    const st = document.createElement('style');
    st.setAttribute('data-pt', `grid-${listId}`);
    st.textContent = css;
    document.head.append(st);
    stats.reflowed = true;
  }

  for (const [listId, P] of Object.entries(plan)) {
    const parent = roots.map((r) => r.querySelector(`[data-pt-list="${listId}"]`)).find(Boolean);
    if (!parent) continue;
    if (parent.hasAttribute('data-pt-fluid')) { fillFluid(listId, parent, P); continue; }
    const items = [...parent.children].filter((c) => c.hasAttribute('data-pt-item'));
    const byKey = new Map(items.filter((i) => i.dataset.ptKey).map((i) => [i.dataset.ptKey, i]));
    const tmpl = items.find((i) => i.dataset.ptKey) || items[0];
    const first = items[0];
    // Items with text between them (pictures in a written page): leave each where it is,
    // drop hidden ones, and put new ones after the one before them. Otherwise rebuild the run.
    const nodes = [...parent.childNodes];
    const span = nodes.slice(nodes.indexOf(first), nodes.indexOf(items[items.length - 1]) + 1);
    const inline = span.some((n) => (n.nodeType === 1 && !n.hasAttribute('data-pt-item') && n.tagName !== 'BR' ? true : n.nodeType === 3 && n.textContent.trim()));
    const anchor = document.createComment('pt');
    parent.insertBefore(anchor, first);
    let prev = null;
    const drawnH = new Map(items.map((i) => [i, i.getBoundingClientRect().height]));
    // Pictures we couldn't tie to a work (the import missed them) keep their place after the
    // work before them that is still shown.
    const pinnedAfter = new Map();
    { let pred = null; for (const it of items) { if (it.dataset.ptKey) { if (P.order.includes(it.dataset.ptKey)) pred = it.dataset.ptKey; } else { if (!pinnedAfter.has(pred)) pinnedAfter.set(pred, []); pinnedAfter.get(pred).push(it); } } }
    const pin = (k) => { if (inline) return; for (const it of pinnedAfter.get(k) || []) { parent.insertBefore(it, anchor); prev = it; } };
    if (inline) { for (const i of items) if (i.dataset.ptKey && !P.order.includes(i.dataset.ptKey)) i.remove(); }
    else for (const i of items) i.remove();
    pin(null);
    for (const key of P.order) {
      const e = P.entities[key];
      let el = byKey.get(key);
      const fresh = !el;
      if (fresh) { el = cloneDeep(tmpl); stats.made++; } else stats.kept++;
      el.setAttribute('data-pt-key', key);
      dress(el, e, key, fresh);
      if (!inline) parent.insertBefore(el, anchor);
      else if (fresh) parent.insertBefore(el, prev ? prev.nextSibling : anchor);
      prev = el;
      pin(key);
    }
    stats.dropped += items.filter((i) => i.dataset.ptKey && !P.order.includes(i.dataset.ptKey)).length;
    anchor.remove();
    // Items the site's script placed at fixed spots (masonry): lay them out again, the same way.
    const now = [...parent.children].filter((c) => c.hasAttribute('data-pt-item'));
    // Only when the list changed: as imported, it stays exactly as the site drew it.
    const changed = P.order.length !== items.filter((i) => i.dataset.ptKey).length || P.order.some((k, n) => items.filter((i) => i.dataset.ptKey)[n]?.dataset.ptKey !== k) || Object.values(P.entities).some((e) => e.fresh);
    if (P.positioned?.kind === 'masonry' && now.length && changed) {
      const cols = P.positioned.cols, gap = P.positioned.gap;
      const heights = cols.map(() => P.positioned.top);
      // A grid that crops every picture to one height (all items drawn alike): new ones take that height.
      const drawn = Object.values(P.positioned.heights);
      const uniform = drawn.length >= 3 && Math.max(...drawn) - Math.min(...drawn) <= 2 ? drawn[0] : null;
      for (const el of now) {
        const e = P.entities[el.dataset.ptKey];
        const w = P.positioned.width;
        // Kept items keep their drawn height; new ones get it from the picture's shape.
        const h = !e && drawnH.get(el) ? Math.round(drawnH.get(el)) : P.positioned.heights[el.dataset.ptKey] && !(e && e.fresh) ? P.positioned.heights[el.dataset.ptKey] : (uniform || Math.round(w * (e?.aspect || 1)) + P.positioned.extra);
        const c = heights.indexOf(Math.min(...heights));
        el.style.position = 'absolute';
        if (P.positioned.byTransform) { el.style.transform = `translate3d(${cols[c]}px, ${heights[c]}px, 0px)`; el.style.left = '0px'; el.style.top = '0px'; }
        else { el.style.left = cols[c] + 'px'; el.style.top = heights[c] + 'px'; }
        el.style.width = w + 'px';
        if (e && e.fresh && !uniform) {
          // A new picture's shape: everything drawn at the old picture's height takes the new one.
          const ih = h - P.positioned.extra;
          for (const x of el.querySelectorAll('[style]')) if (Math.abs(parseFloat(x.style.height) - P.positioned.imgH) <= 2) x.style.height = ih + 'px';
        }
        heights[c] += h + gap;
      }
      parent.style.height = Math.max(...heights) - gap + 'px';
      stats.reflowed = true;
    }
    // Cargo's gallery grid: each item sits in a named slot of a row in the grid's shadow DOM, and
    // a rule per slot gives its picture's shape and its spacing. Lay the rows out again.
    const sr = parent.shadowRoot;
    if (sr && changed && now.length && now.every((el) => /^row-\d+-\d+/.test(el.getAttribute('slot') || ''))) {
      const styleText = [...sr.querySelectorAll('style')].map((s) => s.textContent).join('\n');
      const ruleOf = (name) => { const i = styleText.indexOf(`::slotted(media-item[slot="${name}"])`); if (i < 0) return {}; const body = styleText.slice(styleText.indexOf('{', i) + 1, styleText.indexOf('}', i)); const v = (k) => (body.match(new RegExp(k + ':\\s*([^;]+)')) || [])[1]; return { fp: v('--frame-padding'), gw: v('--grid-width') }; };
      const rowsNow = [...sr.querySelectorAll('.row')];
      const cols = +parent.getAttribute('columns') || Math.max(1, rowsNow[0]?.querySelectorAll('slot').length || 1);
      const n = now.length, lastRow = Math.floor((n - 1) / cols);
      let css = '';
      const rows = [];
      now.forEach((el, i) => {
        const e = P.entities[el.dataset.ptKey];
        const own = ruleOf(el.getAttribute('slot'));
        const gw = parseFloat(own.gw) || 165;
        const fp = e && e.fresh ? Math.round(gw * (e.aspect || 1)) + 'px' : own.fp || Math.round(gw) + 'px';
        const r = Math.floor(i / cols), endOfRow = i % cols === cols - 1 || i === n - 1;
        const name = `pt-${i}`;
        el.setAttribute('slot', name);
        css += `::slotted(media-item[slot="${name}"]){margin-top:0;--frame-padding:${fp};--grid-width:${own.gw || gw + 'px'};${endOfRow ? 'flex-grow:1;--object-fit:fill;' : 'margin-right:var(--grid-gutter-width);'}${r < lastRow ? 'margin-bottom:var(--grid-gutter-height);' : ''}}`;
        (rows[r] ||= []).push(name);
      });
      const host = rowsNow[0]?.parentNode || sr;
      for (const row of rowsNow) row.remove();
      rows.forEach((names, r) => { const d = document.createElement('div'); d.className = 'row '; d.setAttribute('part', r ? 'row' : 'first-row'); for (const nm of names) { const s = document.createElement('slot'); s.name = nm; d.append(s); } host.append(d); });
      const st = document.createElement('style'); st.textContent = css; sr.append(st);
      stats.reflowed = true;
    }
  }
  return stats;
}

// ---------- tie items to data ----------
function keyOf(item, here) {
  for (const l of item.links) {
    const p = l && l.startsWith('/') ? l.split(/[?#]/)[0].replace(/\/+$/, '') || '/' : pathOf(l);
    if (p === here) continue; // a lightbox or anchor on this same page
    const proj = p && projectByPath.get(p);
    if (proj) return { key: `project:${proj.id}`, fields: { title: norm(proj.title), year: norm(proj.year) } };
  }
  for (const s of item.srcs) {
    let k;
    try { k = mediaKey(s); } catch { continue; }
    const w = workFor(k, here);
    if (w) return { key: `work:${w.id}`, fields: { title: norm(w.title), caption: norm(w.caption), year: norm(w.year), size: norm(w.size), material: norm(w.material) } };
  }
  return null;
}

// What a list shows, in order: the whole collection it mirrors, or its own fixed selection.
function planFor(list, keys, data, edits) {
  const own = list.items.map((i) => keys[i.id]?.key).filter(Boolean);
  if (!own.length) return null;
  const ids = own.map((k) => k.split(':')[1]);
  const kind = own[0].split(':')[0];
  // The page's own order stands. Things added since the import join the list after whatever comes
  // before them in the collection the list mirrors (a project's works, or the index).
  let coll = null;
  if (kind === 'work') {
    const proj = data.projects.find((p) => ids.filter((id) => p.works.includes(id)).length >= ids.length * 0.6);
    // Only a list that shows most of the project mirrors it; a few picked works stay as picked.
    if (proj && ids.length >= proj.works.filter((id) => !data.works.find((w) => w.id === id)?.hidden).length * 0.5) coll = proj.works.map((id) => `work:${id}`);
  } else {
    const home = data.home.filter((id) => data.projects.some((p) => p.id === id));
    if (ids.filter((id) => home.includes(id)).length >= home.length * 0.6) coll = home.map((id) => `project:${id}`);
  }
  const order = [...own];
  for (const [n, k] of (coll || []).entries()) {
    if (order.includes(k) || ORIGINAL_KEYS.has(k)) continue;
    const before = coll.slice(0, n).reverse().find((x) => order.includes(x));
    order.splice(before ? order.indexOf(before) + 1 : 0, 0, k);
  }
  const ent = {};
  for (const key of order) {
    const [k, id] = key.split(':');
    const x = k === 'work' ? data.works.find((w) => w.id === id) : data.projects.find((p) => p.id === id);
    if (!x || x.hidden) continue;
    const coverW = k === 'project' ? data.works.find((w) => w.id === x.cover) : x;
    ent[key] = { picKey: k === 'project' && coverW ? `work:${coverW.id}` : key, aspect: coverW?.photo.height && coverW.photo.width ? coverW.photo.height / coverW.photo.width : 1, title: x.title, caption: x.caption, year: x.year, size: x.size, material: x.material,
      // Pictures always come from our own copy (a site's picture server may refuse other sites).
      changed: !!edits.changed?.has(key) || !own.includes(key), img: coverW ? `/_media/${coverW.photo.uri.replace(/^media\//, '')}` : null,
      href: k === 'project' && !own.includes(key) ? '#' : null };
  }
  let positioned = null;
  if (list.layout) {
    positioned = { ...list.layout, heights: {} };
    for (const [id, h] of list.layout.ids || []) if (keys[id]) positioned.heights[keys[id].key] = h;
  }
  return { order: order.filter((k) => ent[k]), entities: ent, positioned };
}

// ---------- screenshots and scores ----------
const SHOT_H = 1800;
async function shot(page, url, file, { js = true } = {}) {
  try {
    await page.goto(url, { waitUntil: 'load', timeout: 45000 });
  } catch (e) { log('  shot failed', url, e.message.split('\n')[0]); return null; }
  await page.waitForTimeout(1500);
  await page.evaluate(async () => { for (let y = 0; y < 2400; y += 400) { scrollTo(0, y); await new Promise((r) => setTimeout(r, 120)); } scrollTo(0, 0); });
  await page.waitForTimeout(1200);
  // Wait (a while) for the pictures in view to arrive.
  await page.waitForFunction(() => { const roots = [document]; for (let i = 0; i < roots.length; i++) for (const el of roots[i].querySelectorAll('*')) if (el.shadowRoot) roots.push(el.shadowRoot);
    return roots.flatMap((r) => [...r.querySelectorAll('img')]).filter((i) => { const b = i.getBoundingClientRect(); return b.top < innerHeight * 2 && b.width > 40; }).every((i) => i.complete); }, null, { timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(500);
  const vw = page.viewportSize();
  await page.screenshot({ path: file, clip: { x: 0, y: 0, width: vw.width, height: Math.min(SHOT_H, vw.height * 2) }, fullPage: true });
  return file;
}
// 1 = same picture. Both are shrunk to 180px wide (small shifts and antialiasing then matter little).
async function similarity(a, b) {
  if (!a || !b) return null;
  const W = 180;
  const load = async (f) => { const img = sharp(f).resize({ width: W }).greyscale(); const { data, info } = await img.raw().toBuffer({ resolveWithObject: true }); return { data, info }; };
  const A = await load(a), B = await load(b);
  const h = Math.min(A.info.height, B.info.height);
  let sum = 0;
  for (let i = 0; i < W * h; i++) sum += Math.abs(A.data[i] - B.data[i]);
  return Math.round((1 - sum / (W * h * 255)) * 1000) / 1000;
}

// ---------- run ----------
const browser = await chromium.launch();
const results = { host, pages: [] };
const pageKeys = new Set(['/']);
for (const p of site.projects) { const k = pathOf(p.sourceUrl); if (k && pagesJson.pages.some((x) => x.key === k)) pageKeys.add(k); if (pageKeys.size >= 3) break; }

// The edits to try: rename the first thing, hide the second, add a new work (a picture borrowed from elsewhere).
function edited(data, firstKeys) {
  const d = structuredClone(data);
  const changed = new Set();
  const [k1, k2] = firstKeys;
  const find = (key) => { const [k, id] = key.split(':'); return k === 'work' ? d.works.find((w) => w.id === id) : d.projects.find((p) => p.id === id); };
  if (k1) { find(k1).title = 'Renamed in Portable'; changed.add(k1); }
  if (k2) find(k2).hidden = true;
  return { d, changed };
}

const UA_PHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
// Some builders (Cargo) send no pictures to a browser that calls itself HeadlessChrome.
const UA_DESK = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const DEVICES = { desk: { viewport: { width: 1440, height: 900 }, userAgent: UA_DESK }, phone: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, userAgent: UA_PHONE } };
const exists = (f) => stat(f).then(() => true, () => false);
for (const key of pageKeys) {
  const rec = pagesJson.pages.find((x) => x.key === key);
  const local = rec.path || (key === '/' ? '/' : key + '/');
  const base = key === '/' ? 'home' : key.replace(/\W+/g, '-').replace(/^-|-$/g, '');
  const pageOut = { key, url: rec.url, devices: {} };
  for (const [dev, opts] of Object.entries(DEVICES)) {
    // Phones are given their own copy of the page, when the site serves them one.
    const src = dev === 'phone' && (await exists(path.join(dist, '_phone', local, 'index.html'))) ? '/_phone' + local : local;
    const slug = `${base}-${dev}`;
    const ctx = await browser.newContext({ ...opts, javaScriptEnabled: false });
    const page = await ctx.newPage();
    await page.goto(COPY + src, { waitUntil: 'load', timeout: 60000 });
    await page.waitForTimeout(800);
    const lists = await page.evaluate(detect);
    const keys = {};
    const srcKey = {};
    for (const L of lists) for (const it of L.items) {
      const k = keyOf(it, key);
      if (k) keys[it.id] = k;
      for (const u of it.srcs) { try { const w = workFor(mediaKey(u), key); if (w) srcKey[u] = `work:${w.id}`; } catch {} }
    }
    let tmplHtml = await page.evaluate(annotate, { keys, srcKey });
    // Every picture we copied comes from our own /_media/, not the old host.
    tmplHtml = tmplHtml.replace(/(\s(?:src|data-src)=")(https?:\/\/[^"]+)"/g, (m, a, u) => { try { const f = sha(imageKey(u.replace(/&amp;/g, '&'))); return MEDIA.has(f) ? `${a}/_media/${f}.webp"` : m; } catch { return m; } })
      .replace(/\s(?:srcset|data-srcset)="[^"]*https:[^"]*"/g, '');
    await ctx.close();
    const tdir = path.join(dist, '_tpl-src', slug);
    await mkdir(tdir, { recursive: true });
    await writeFile(path.join(tdir, 'index.html'), tmplHtml);

    const listInfo = lists.map((L) => ({ id: L.id, items: L.items.length, bound: L.items.filter((i) => keys[i.id]).length, kinds: [...new Set(L.items.map((i) => keys[i.id]?.key.split(':')[0]).filter(Boolean))], layout: L.layout?.kind || null, multiPic: L.items.filter((i) => i.pics > 1).length }));
    const main = [...lists].filter((L) => L.items.some((i) => keys[i.id])).sort((a, b) => b.items.length - a.items.length)[0];
    const firstKeys = main ? main.items.map((i) => keys[i.id]?.key).filter(Boolean).slice(0, 2) : [];
    const variants = { as: { d: site, changed: new Set() }, edit: edited(site, firstKeys) };
    if (main) {
      const v = variants.edit;
      const kind = firstKeys[0]?.split(':')[0];
      const onPage = new Set(main.items.map((i) => keys[i.id]?.key));
      const donor = v.d.works.find((w) => !onPage.has(`work:${w.id}`)) || v.d.works.at(-1);
      if (kind === 'work') {
        v.d.works.push({ ...structuredClone(donor), id: 'new-work', title: 'New work added in Portable', caption: '', hidden: false });
        const proj = v.d.projects.find((p) => p.works.includes(firstKeys[0].split(':')[1]));
        // A second one at the end: the list grows by one (one hidden, two new).
        v.d.works.push({ ...structuredClone(v.d.works[0]), id: 'new-work-2', title: 'Second new work', caption: '', hidden: false });
        if (proj) proj.works.splice(2, 0, 'new-work'), proj.works.push('new-work-2');
      } else if (kind === 'project') {
        v.d.works.push({ ...structuredClone(donor), id: 'new-work', title: '' });
        v.d.projects.push({ id: 'new-project', title: 'New project added in Portable', year: '2026', works: ['new-work'], cover: 'new-work', hidden: false, statement: [], details: [], section: null, sourceUrl: '' });
        v.d.home.splice(2, 0, 'new-project');
      }
    }
    const fillStats = {};
    for (const [name, v] of Object.entries(variants)) {
      const plan = {};
      for (const L of lists) { const P = planFor(L, keys, v.d, v); if (P) plan[L.id] = P; }
      if (process.env.PT_DEBUG) for (const [id, P] of Object.entries(plan)) log('  plan', slug, name, id, lists.find((L) => L.id === id).items.length, '->', P.order.length, P.order.slice(0, 4).join(' '));
      const c2 = await browser.newContext({ ...opts, javaScriptEnabled: false });
      const p2 = await c2.newPage();
      await p2.goto(`${COPY}/_tpl-src/${slug}/`, { waitUntil: 'load', timeout: 60000 });
      fillStats[name] = await p2.evaluate(fill, plan);
      const html = await p2.evaluate(() => {
        const roots = [document]; for (let i = 0; i < roots.length; i++) for (const el of roots[i].querySelectorAll('*')) if (el.shadowRoot) roots.push(el.shadowRoot);
        return '<!doctype html>\n' + `<html${[...document.documentElement.attributes].map((a) => ` ${a.name}="${a.value.replace(/"/g, '&quot;')}"`).join('')}>` + document.documentElement.getHTML({ serializableShadowRoots: true, shadowRoots: roots.slice(1) }) + '</html>';
      });
      await c2.close();
      const d = path.join(dist, `_tpl-${name}`, slug);
      await mkdir(d, { recursive: true });
      await writeFile(path.join(d, 'index.html'), html);
    }

    const ctx3 = await browser.newContext({ ...opts, deviceScaleFactor: 1 });
    const pg = await ctx3.newPage();
    const f = (n) => path.join(outDir, `${base}-${dev}-${n}.png`);
    const shots = {
      original: await shot(pg, rec.url, f('original')),
      copy: await shot(pg, COPY + src, f('copy')),
      template: await shot(pg, `${COPY}/_tpl-as/${slug}/`, f('template')),
      edited: await shot(pg, `${COPY}/_tpl-edit/${slug}/`, f('edited')),
      rebuild: key === '/' ? await shot(pg, REBUILD + 'index.html', f('rebuild')) : null,
    };
    await ctx3.close();
    const score = { copy: await similarity(shots.original, shots.copy), template: await similarity(shots.original, shots.template), rebuild: await similarity(shots.original, shots.rebuild), templateVsCopy: await similarity(shots.copy, shots.template) };
    const boundItems = listInfo.reduce((a, l) => a + l.bound, 0), allItems = listInfo.reduce((a, l) => a + l.items, 0);
    pageOut.devices[dev] = { src, lists: listInfo, fill: fillStats, score, boundItems, allItems };
    log(base, dev, JSON.stringify({ lists: listInfo.map((l) => `${l.id}:${l.bound}/${l.items}${l.kinds.join('+')}${l.layout ? ' ' + l.layout : ''}${l.multiPic ? ' multi' + l.multiPic : ''}`), made: fillStats.edit?.made, score }));
  }
  results.pages.push(pageOut);
}
await browser.close();
srv1.close(); srv2.close();
await writeFile(path.join(outDir, 'results.json'), JSON.stringify(results, null, 1));
