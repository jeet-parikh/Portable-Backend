#!/usr/bin/env node
// Stage 1 of the import pipeline: a deterministic crawl of an existing site.
//
//   node src/crawl.mjs https://example.com [--max-pages 80] [--out runs/example.com] [--only /a,/b] [--fast | --content-only]
//
// Produces, under <out>/crawl:
//   site.json                     summary: pages, fonts, colours, asset index
//   pages/<slug>/desktop.png      full-page screenshot at 1440 wide
//   pages/<slug>/mobile.png       full-page screenshot at 390 wide
//   pages/<slug>/fold-*.png       above-the-fold screenshots
//   pages/<slug>/dom.json         visible text + media nodes with computed styles
//   pages/<slug>/page.html        rendered HTML with scripts/styles stripped
//   pages/<slug>/intro-*.png      intro splash screen, if the site shows one
//   pages/<slug>/overlay-*.png    a project panel opened over the index, if any
//   assets/images, assets/fonts   every image and font file the site loaded
//
// No model calls happen here; later stages read this folder.

import './netguard.mjs';
import { chromium } from 'playwright';
import sharp from 'sharp';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const VIEWPORTS = {
  desktop: { width: 1440, height: 900 },
  mobile: { width: 390, height: 844 },
};
const MAX_SHOT_HEIGHT = Number(process.argv.includes('--max-height') ? process.argv[process.argv.indexOf('--max-height') + 1] : 32000); // px; longer pages are truncated and flagged
const CONCURRENCY = 3;

// ---------- args ----------
const args = process.argv.slice(2);
const startUrl = args.find((a) => /^https?:\/\//.test(a));
if (!startUrl) {
  console.error('usage: node src/crawl.mjs <url> [--max-pages N] [--out DIR]');
  process.exit(1);
}
const flag = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : dflt;
};
// People paste "site.com" when the site lives at "www.site.com" (or http vs
// https). Follow the redirect once so every link on the site counts as internal.
// (A bare domain that does not answer often lives at www., and the other way round.)
const probe = (u) => fetch(u, { redirect: 'follow', signal: AbortSignal.timeout(10000), headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36' } }).then((r) => new URL(r.url).origin, () => null);
const origin = await (async () => {
  const first = await probe(startUrl);
  // (A Cargo site on its own domain sends visitors there in script, not by a redirect: its own domain is the site.)
  if (first && /\.cargo\.site$/.test(new URL(first).hostname)) {
    const html = await fetch(first + '/', { signal: AbortSignal.timeout(10000) }).then((r) => r.text(), () => '');
    const direct = html.match(/"direct_link":"(https?:\/\/[^"]+)"/)?.[1]?.replace(/\\\//g, '/');
    if (direct && new URL(direct).hostname !== new URL(first).hostname) { const moved = await probe(direct); if (moved) return moved; }
  }
  if (first) return first;
  const u = new URL(startUrl);
  u.hostname = u.hostname.startsWith('www.') ? u.hostname.slice(4) : `www.${u.hostname}`;
  return (await probe(u.href)) || new URL(startUrl).origin;
})();
const host = new URL(startUrl).host.replace(/^www\./, '');
const maxPages = Number(flag('--max-pages', 100));
// --fast: full capture for the first page and a few samples, content-only for the rest.
const contentOnly = args.includes('--content-only'); // every page content-only: the quickest pass
const fast = contentOnly || args.includes('--fast');
const designSamples = Number(flag('--design', 3));
const concurrency = Number(flag('--concurrency', fast ? 10 : CONCURRENCY));
// --only /a,/b : capture exactly these paths; no sitemap, no link discovery.
const only = flag('--only', null)?.split(',').map((p) => normalize(p)).filter(Boolean) || null;
const outRoot = path.resolve(flag('--out', path.join('runs', host)), 'crawl');

// ---------- helpers ----------
const sha = (s) => createHash('sha1').update(s).digest('hex').slice(0, 12);

function normalize(u) {
  try {
    const url = new URL(u, origin);
    if (url.origin !== origin) return null;
    url.hash = '';
    url.search = '';
    let p = decodeURI(url.pathname).replace(/\/+$/, '');
    if (/\.(jpe?g|png|gif|webp|svg|pdf|zip|mp4|mov|xml|json|css|js)$/i.test(p)) return null;
    return origin + encodeURI(p || '/');
  } catch {
    return null;
  }
}

function slugFor(u) {
  const p = decodeURI(new URL(u).pathname).replace(/^\/|\/$/g, '');
  if (!p) return 'home';
  return p
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\w\-/]+/g, '-')
    .replace(/\//g, '__')
    .replace(/-+/g, '-')
    .toLowerCase()
    .slice(0, 80);
}

// Per-host rules that turn a resized image URL into its full-resolution original.
function originalImageUrl(u) {
  // Cargo: https://freight.cargo.site/w/1000/q/75/i/<id>/name.jpg -> /t/original/i/<id>/name.jpg
  let m = u.match(/^(https:\/\/freight\.cargo\.site)\/(?:[a-z]\/[^/]+\/)+(i\/.+)$/);
  if (m) return `${m[1]}/t/original/${m[2]}`;
  // Squarespace: ...?format=750w -> ?format=2500w
  if (/images\.squarespace-cdn\.com/.test(u)) return u.replace(/([?&])format=\d+w/, '$1format=2500w');
  return u;
}

async function readSitemap() {
  const found = new Set();
  const queue = [origin + '/sitemap.xml'];
  for (let i = 0; i < queue.length && i < 10; i++) {
    try {
      const res = await fetch(queue[i], { signal: AbortSignal.timeout(15000) });
      if (!res.ok) continue;
      const xml = await res.text();
      for (const [, loc] of xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)) {
        const url = loc.replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
        if (/\.xml(\?|$)/.test(url)) queue.push(url);
        else {
          const n = normalize(url);
          if (n) found.add(n);
        }
      }
    } catch {}
  }
  return [...found];
}

// Runs in the page. Collects what a rebuild needs: visible text and media
// with geometry and the computed styles that define the look.
function snapshotDom() {
  const STYLE_KEYS = [
    'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'lineHeight', 'letterSpacing',
    'textTransform', 'textAlign', 'textDecorationLine', 'color',
  ];
  const round = (n) => Math.round(n * 10) / 10;
  const nodes = [];
  const boxes = [];
  const links = new Set();
  const visible = (el, r, cs) =>
    r.width > 1 && r.height > 1 && cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0.01;

  const overlay = window.__pt?.overlay || null;
  const overlayRect = overlay?.getBoundingClientRect();
  const within = (el, root) => {
    for (let n = el; n; n = n.parentNode || n.host) if (n === root) return true;
    return false;
  };
  // True when an ancestor collapses, clips or fades the element out: content
  // that exists but only appears after an interaction (menus, info panels).
  const hiddenByAncestor = (el, r) => {
    for (let n = el.parentNode || el.host; n; n = n.parentNode || n.host) {
      if (n.nodeType !== 1) continue;
      const cs = getComputedStyle(n);
      if (Number(cs.opacity) < 0.05 || cs.visibility === 'hidden') return true;
      // Collapsed or sideways-clipped containers. Content that is merely below
      // the fold of a scrolling panel is not hidden, so vertical overflow is ignored.
      if (/(hidden|clip)/.test(cs.overflowX + cs.overflowY)) {
        const a = n.getBoundingClientRect();
        if (a.width < 2 || a.height < 2) return true;
        if (/(hidden|clip)/.test(cs.overflowX) && (r.right <= a.left + 1 || r.left >= a.right - 1)) return true;
      }
    }
    return false;
  };
  // Painted box of an element: only the properties that are actually set.
  const clear = (c) => !c || c === 'transparent' || /rgba\([^)]*,\s*0\)$/.test(c);
  const boxOf = (cs) => {
    const b = {};
    if (!clear(cs.backgroundColor)) b.bg = cs.backgroundColor;
    for (const side of ['Top', 'Right', 'Bottom', 'Left']) {
      const w = parseFloat(cs[`border${side}Width`]);
      if (w > 0 && cs[`border${side}Style`] !== 'none' && !clear(cs[`border${side}Color`])) (b.border ||= {})[side.toLowerCase()] = `${w}px ${cs[`border${side}Color`]}`;
    }
    if (cs.borderTopLeftRadius !== '0px') b.radius = cs.borderTopLeftRadius;
    if (cs.padding !== '0px') b.padding = cs.padding;
    if (cs.backdropFilter && cs.backdropFilter !== 'none') b.backdrop = cs.backdropFilter;
    if (Number(cs.opacity) < 1) b.opacity = Number(cs.opacity);
    if (cs.mixBlendMode !== 'normal') b.blend = cs.mixBlendMode;
    return Object.keys(b).length ? b : null;
  };
  // Folders shut with <details> are opened for the reading, so the links
  // inside are seen; what was inside is marked as not on show.
  const shut = [...document.querySelectorAll('details:not([open])')];
  for (const d of shut) d.open = true;
  const inShut = (el) => shut.some((d) => d !== el && d.contains(el) && !(el.tagName === 'SUMMARY' && el.parentElement === d) && !el.closest('summary'));
  const consumed = new WeakSet();
  // The address of a picture that has not loaded (lazy, off to the side, a slide not
  // showing): the largest candidate in its srcset, else the first lazy-loading attribute.
  const placeholder = (u) => !u || u.startsWith('data:') || /^about:/.test(u);
  const bestSrc = (el) => {
    const set = el.getAttribute('data-srcset') || el.getAttribute('srcset') || el.closest('picture')?.querySelector('source')?.getAttribute('srcset') || el.closest('picture')?.querySelector('source')?.getAttribute('data-srcset') || '';
    let best = null, bw = -1;
    // (Candidates are split on a comma followed by a space: some hosts put commas inside their addresses.)
    for (const part of set.split(/,\s+/)) {
      const [u, d] = part.trim().split(/\s+/);
      const w = parseFloat(d) || 0;
      if (!placeholder(u) && w > bw) { best = u; bw = w; }
    }
    const attr = ['data-src', 'data-image', 'data-original', 'data-lazy-src', 'data-lazy', 'data-full', 'data-zoom-src', 'data-hi-res', 'src'].map((a) => el.getAttribute(a)).find((u) => !placeholder(u));
    const u = best || attr;
    try { return u ? new URL(u, location.href).href : null; } catch { return null; }
  };
  const largeInSet = (el) => {
    const set = el.getAttribute('srcset') || el.getAttribute('data-srcset') || '';
    let best = null, bw = 0;
    for (const part of set.split(/,\s+/)) {
      const [u, d] = part.trim().split(/\s+/);
      const w = /w$/.test(d || '') ? parseFloat(d) : 0;
      if (!placeholder(u) && w > bw) { best = u; bw = w; }
    }
    if (!best || bw < 1000) return null;
    try { return new URL(best, location.href).href; } catch { return null; }
  };
  const isInline = (c) => getComputedStyle(c).display === 'inline' && !['IMG', 'VIDEO', 'IFRAME', 'SVG'].includes(c.tagName.toUpperCase()) && [...c.children].every((g) => g.tagName === 'BR' || isInline(g));
  const all = [];
  const walk = (root) => {
    for (const el of root.querySelectorAll('*')) {
      all.push(el);
      if (el.shadowRoot) walk(el.shadowRoot);
    }
  };
  walk(document);

  for (const el of all) {
    const tag = el.tagName.toLowerCase();
    if (['script', 'style', 'noscript', 'template', 'head', 'meta', 'link'].includes(tag)) continue;
    if (tag === 'a' && el.href) links.add(el.href);
    const isMedia = ['img', 'video', 'iframe', 'svg', 'picture', 'canvas'].includes(tag);
    if (boxes.length < 400) {
      const bcs = getComputedStyle(el);
      const b = boxOf(bcs);
      if (b && (b.bg || b.border || b.backdrop) && bcs.display !== 'none' && bcs.visibility !== 'hidden') {
        const br = el.getBoundingClientRect();
        if (br.width >= 1 && br.height >= 1 && (br.width >= 24 || br.height >= 24)) {
          const inO = overlay ? within(el, overlay) : false;
          boxes.push({ tag, rect: inO
            ? { x: round(br.x - overlayRect.x), y: round(br.y - overlayRect.y + overlay.scrollTop), w: round(br.width), h: round(br.height) }
            : { x: round(br.x + (bcs.position === 'fixed' ? 0 : scrollX)), y: round(br.y + (bcs.position === 'fixed' ? 0 : scrollY)), w: round(br.width), h: round(br.height) },
            ...b, ...(inO ? { inOverlay: true } : {}), ...(['fixed', 'sticky'].includes(bcs.position) ? { position: bcs.position } : {}), ...(hiddenByAncestor(el, br) ? { hidden: true } : {}) });
        }
      }
    }
    if (consumed.has(el)) continue;
    // Text of this element. Inline formatting children (italics, bold, links)
    // are folded into the sentence they belong to; block children report their own.
    // (A heading or paragraph made only of styled spans, "<h1><span>Painting</span> <em>light</em>…</h1>",
    // is one sentence too: its words are its own when every child is inline.)
    const kids = [...el.childNodes];
    const hasOwn = kids.some((n) => n.nodeType === 3 && n.textContent.trim())
      || (kids.some((n) => n.nodeType === 1) && /^(P|H[1-6]|LI|BLOCKQUOTE|FIGCAPTION|DT|DD|TD|TH)$/.test(el.tagName) && kids.every((n) => n.nodeType === 3 || n.nodeType === 8 || (n.nodeType === 1 && (n.tagName === 'BR' || isInline(n)))) && (el.textContent || '').trim().length > 0);
    const runs = [];
    const read = (node) => [...node.childNodes].map((n) => {
      if (n.nodeType === 3) return n.textContent.replace(/\s+/g, ' ');
      if (n.nodeName === 'BR') return '\n';
      if (n.nodeType !== 1) return '';
      if (!isInline(n)) return ' ';
      consumed.add(n);
      const inner = read(n);
      if (inner.trim()) runs.push({ tag: n.tagName.toLowerCase(), text: inner.trim(), ...(n.tagName === 'A' && n.hasAttribute('href') ? { href: n.getAttribute('href') } : {}) });
      return inner;
    }).join('');
    const ownText = (hasOwn ? read(el) : '')
      .replace(/ *\n */g, '\n')
      .replace(/ {2,}/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    const cs = getComputedStyle(el);
    const bgImage = cs.backgroundImage && cs.backgroundImage !== 'none' ? cs.backgroundImage : null;
    if (!isMedia && !ownText && !bgImage) continue;
    const r = el.getBoundingClientRect();
    if (!visible(el, r, cs)) continue;
    const inOverlay = overlay ? within(el, overlay) : false;
    const node = {
      tag,
      rect: inOverlay
        ? { x: round(r.x - overlayRect.x), y: round(r.y - overlayRect.y + overlay.scrollTop), w: round(r.width), h: round(r.height) }
        : { x: round(r.x + scrollX), y: round(r.y + scrollY), w: round(r.width), h: round(r.height) },
    };
    if (inOverlay) node.inOverlay = true;
    const box = boxOf(cs);
    if (box) node.box = box;
    if (hiddenByAncestor(el, r) || (shut.length && inShut(el))) node.hidden = true;
    // Nearest link, looking out through shadow roots.
    let a = null;
    for (let n = el; n && !a; n = n.parentNode || n.host) if (n.nodeType === 1 && n.tagName === 'A' && n.hasAttribute('href')) a = n;
    if (a) node.href = a.getAttribute('href');
    if (ownText) {
      node.text = ownText.slice(0, 4000);
      if (runs.length) node.runs = runs;
      node.style = Object.fromEntries(STYLE_KEYS.map((k) => [k, cs[k]]));
    }
    if (tag === 'img') {
      // (A large size in its srcset beats the small one shown in a grid: some hosts sign each size, so it cannot be asked for later.)
      node.src = el.__ptSrc || largeInSet(el) || (!placeholder(el.currentSrc) && el.currentSrc) || (!placeholder(el.src) && el.src) || bestSrc(el) || '';
      node.alt = el.alt || '';
      node.natural = { w: Number(el.getAttribute('width')) || el.naturalWidth, h: Number(el.getAttribute('height')) || el.naturalHeight };
      node.objectFit = cs.objectFit;
    } else if (tag === 'video') {
      node.src = el.currentSrc || el.src || el.querySelector('source')?.src;
      node.poster = el.poster || null;
      node.autoplay = el.autoplay; node.loop = el.loop; node.muted = el.muted;
    } else if (tag === 'iframe') {
      node.src = el.src;
    } else if (tag === 'svg') {
      if (el.closest('svg') !== el) continue;
      node.svg = el.outerHTML.slice(0, 4000);
    }
    if (bgImage) { node.backgroundImage = bgImage.slice(0, 500); const tile = parseFloat(cs.backgroundSize); if (!/no-repeat/.test(cs.backgroundRepeat) && tile > 0 && tile <= 300 && (r.width > tile * 2 || r.height > tile * 2)) node.bgTiled = true; }
    // Words laid between pictures or other blocks inside one element (a
    // caption under each picture, all in one text box) are separate pieces of
    // text, each with its own place on the page.
    if (ownText && !isMedia) {
      const segs = [];
      let cur = null;
      for (const n of el.childNodes) {
        const inline = n.nodeType === 3 || n.nodeName === 'BR' || (n.nodeType === 1 && isInline(n));
        if (!inline) { if (n.nodeType === 1) cur = null; continue; }
        const t = n.nodeName === 'BR' ? '\n' : n.textContent.replace(/\s+/g, ' ');
        if (!cur) { if (!t.trim()) continue; segs.push(cur = { text: '', first: n, last: n }); }
        cur.text += t;
        if (t.trim()) cur.last = n;
      }
      if (segs.length >= 2) {
        let made = 0;
        for (const sg of segs) {
          const range = document.createRange();
          range.setStartBefore(sg.first); range.setEndAfter(sg.last);
          const rr = range.getBoundingClientRect();
          const text = sg.text.replace(/ *\n */g, '\n').replace(/ {2,}/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
          if (!text || rr.width < 1 || rr.height < 1) continue;
          const { runs: _r, backgroundImage: _b, box: _x, ...base } = node;
          nodes.push({ ...base, text: text.slice(0, 4000), rect: inOverlay
            ? { x: round(rr.x - overlayRect.x), y: round(rr.y - overlayRect.y + overlay.scrollTop), w: round(rr.width), h: round(rr.height) }
            : { x: round(rr.x + scrollX), y: round(rr.y + scrollY), w: round(rr.width), h: round(rr.height) } });
          made++;
        }
        if (made >= 2) { if (bgImage) { delete node.text; delete node.runs; delete node.style; nodes.push(node); } continue; }
        nodes.length -= made;
      }
    }
    nodes.push(node);
    if (nodes.length >= 2500) break;
  }

  // Slides not showing: pictures in the page that are switched off, inside a visible
  // gallery box that is showing another picture. Each takes the box's place, so the
  // run reads as a slideshow in document order.
  {
    const shownImgs = all.filter((el) => el.tagName === 'IMG' && (() => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width >= 150 && r.height >= 100 && visible(el, r, cs); })());
    const emitted = new Set(nodes.filter((n) => n.tag === 'img').map((n) => n.src));
    let added = 0;
    if (window.__ptSlides?.length && shownImgs.length) {
      const lead = [...shownImgs].sort((a, b) => b.getBoundingClientRect().width * b.getBoundingClientRect().height - a.getBoundingClientRect().width * a.getBoundingClientRect().height)[0];
      const sr = lead.getBoundingClientRect();
      for (const p of window.__ptSlides) {
        if (emitted.has(p.src)) continue;
        nodes.push({ tag: 'img', rect: { x: round(sr.x + scrollX), y: round(sr.y + scrollY), w: round(sr.width), h: round(sr.height) }, src: p.src, alt: p.alt, natural: { w: p.w, h: p.h }, slide: true });
        emitted.add(p.src);
        added++;
      }
    }
    for (const el of all) {
      if (el.tagName !== 'IMG' || added >= 400) continue;
      const r0 = el.getBoundingClientRect(), cs0 = getComputedStyle(el);
      if (visible(el, r0, cs0)) continue;
      const src = bestSrc(el);
      if (!src || emitted.has(src)) continue;
      // The nearest box that is on show.
      let box = null;
      for (let n = el.parentNode || el.host, depth = 0; n && depth < 12; n = n.parentNode || n.host, depth++) {
        if (n.nodeType !== 1) continue;
        const r = n.getBoundingClientRect(), cs = getComputedStyle(n);
        if (r.width >= 1 && r.height >= 1 && cs.display !== 'none' && cs.visibility !== 'hidden') { box = n; break; }
      }
      if (!box || box === document.body || box === document.documentElement || ['MAIN', 'ARTICLE'].includes(box.tagName)) continue;
      const br = box.getBoundingClientRect();
      // A slideshow's box is about a screen in size and shows one to three pictures at a time.
      if (br.width < 200 || br.height < 150 || br.width > innerWidth * 1.05 || br.height > innerHeight * 1.6) continue;
      const showing = shownImgs.filter((v) => within(v, box));
      if (!showing.length || showing.length > 3) continue;
      const w = Number(el.getAttribute('width')) || Number((el.getAttribute('data-image-dimensions') || '').split('x')[0]) || el.naturalWidth || 0;
      const h = Number(el.getAttribute('height')) || Number((el.getAttribute('data-image-dimensions') || '').split('x')[1]) || el.naturalHeight || 0;
      const sr = showing[0].getBoundingClientRect();
      const inO = overlay ? within(el, overlay) : false;
      nodes.push({ tag: 'img', rect: inO ? { x: round(sr.x - overlayRect.x), y: round(sr.y - overlayRect.y + overlay.scrollTop), w: round(sr.width), h: round(sr.height) } : { x: round(sr.x + scrollX), y: round(sr.y + scrollY), w: round(sr.width), h: round(sr.height) }, src, alt: el.alt || '', natural: { w, h }, slide: true, ...(inO ? { inOverlay: true } : {}) });
      emitted.add(src);
      added++;
    }
  }

  for (const d of shut) d.open = false;
  const body = getComputedStyle(document.body);
  const html = getComputedStyle(document.documentElement);
  const bg = [body.backgroundColor, html.backgroundColor].find((c) => c && c !== 'rgba(0, 0, 0, 0)') || 'rgb(255, 255, 255)';
  const meta = (n) => document.querySelector(`meta[name="${n}"], meta[property="${n}"]`)?.content || null;
  return {
    title: document.title,
    description: meta('description') || meta('og:description'),
    ogImage: meta('og:image'),
    lang: document.documentElement.lang || null,
    favicon: document.querySelector('link[rel~="icon"]')?.href || null,
    background: bg,
    scrollHeight: Math.max(document.documentElement.scrollHeight, document.body.scrollHeight),
    scrollWidth: document.documentElement.scrollWidth,
    viewport: { w: innerWidth, h: innerHeight },
    overlay: overlay ? { rect: { x: round(overlayRect.x), y: round(overlayRect.y), w: round(overlayRect.width), h: round(overlayRect.height) }, scrollHeight: overlay.scrollHeight, background: getComputedStyle(overlay).backgroundColor } : null,
    fontTraits: (() => {
      // Whether each family in use has serifs or is monospaced, read from its
      // glyphs, so an unfamiliar commercial font can be matched with an open one.
      const out = {};
      try {
        const families = new Set();
        for (const el of document.querySelectorAll('h1,h2,h3,p,a,span,li,div')) { if (families.size >= 8) break; const f = getComputedStyle(el).fontFamily; if (f && el.textContent.trim()) families.add(f); }
        const c = document.createElement('canvas'); c.width = 160; c.height = 240;
        const ctx = c.getContext('2d', { willReadFrequently: true });
        for (const fam of families) {
          // (A family that has not loaded would be measured in the browser's default serif.)
          const first = fam.split(',')[0].replace(/["']/g, '').trim();
          if (!/^(serif|sans-serif|monospace|system-ui)$/i.test(first) && ![...document.fonts].some((f) => f.status === 'loaded' && f.family.replace(/["']/g, '') === first)) continue;
          ctx.font = `160px ${fam}`;
          const mono = Math.abs(ctx.measureText('i').width - ctx.measureText('m').width) < 2;
          ctx.clearRect(0, 0, 160, 240); ctx.fillStyle = '#000'; ctx.textBaseline = 'alphabetic'; ctx.fillText('I', 30, 190);
          const data = ctx.getImageData(0, 0, 160, 240).data;
          const widthAt = (y) => { let a = -1, b = -1; for (let x = 0; x < 160; x++) if (data[(y * 160 + x) * 4 + 3] > 128) { if (a < 0) a = x; b = x; } return a < 0 ? 0 : b - a + 1; };
          let topY = 0; while (topY < 240 && !widthAt(topY)) topY++;
          let botY = 239; while (botY > 0 && !widthAt(botY)) botY--;
          const stem = widthAt(Math.round((topY + botY) / 2)), cap = Math.max(widthAt(topY + 3), widthAt(botY - 3));
          out[fam] = { serif: stem > 0 && cap > stem * 1.6, mono };
        }
      } catch {}
      return out;
    })(),
    fontsLoaded: [...document.fonts].filter((f) => f.status === 'loaded').map((f) => ({ family: f.family.replace(/["']/g, ''), weight: f.weight, style: f.style })),
    nodes,
    boxes,
    links: [...links],
    // What a slideshow or lightbox showed beside each picture, read while stepping through it.
    slideCaptions: window.__ptSlideCaptions || [],
    // The order a slideshow showed its pictures in, from the first: the page may be left on another slide.
    slideOrder: (window.__ptSlides || []).map((p) => p.src),
    menu: (() => {
      // The menu as written, folders and dropdowns included: entries that only show on
      // hover or click are in the page, switched off. Labels without a link (a folder's
      // name) count too. Depth is how many lists deep an entry sits.
      const out = [];
      const roots = all.filter((el) => el.matches?.('header, nav, [role="navigation"]') && !el.parentElement?.closest('header, nav, [role="navigation"]')).slice(0, 4);
      const seenLabel = new Set();
      for (const root of roots) {
        for (const el of root.querySelectorAll('a[href], button, summary, span, div, p, li')) {
          if (out.length >= 150) break;
          const isA = el.tagName === 'A';
          if (!isA && (el.closest('a') || el.querySelector('a, button, li'))) continue;
          const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
          if (!isA && !own) continue;
          const r = el.getBoundingClientRect();
          const shown = r.width > 1 && r.height > 1 && !(() => { for (let n = el; n && n !== root.parentElement; n = n.parentElement) { const cs = getComputedStyle(n); if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) < 0.05) return true; } return false; })();
          const text = ((shown ? el.innerText : el.textContent) || '').replace(/\s+/g, ' ').trim().slice(0, 60);
          if (!text && !isA) continue;
          let depth = 0;
          for (let n = el.parentElement; n && n !== root; n = n.parentElement) if (/^(UL|OL)$/.test(n.tagName) || /folder|dropdown|submenu|sub-menu|subnav/i.test(typeof n.className === 'string' ? n.className : '')) depth++;
          const href = isA ? el.getAttribute('href') : null;
          const k = `${text}|${href}|${depth}`;
          if (seenLabel.has(k)) continue;
          seenLabel.add(k);
          out.push({ text, href, depth, hidden: !shown });
        }
      }
      return out;
    })(),
  };
}

function cleanHtml() {
  const clone = document.documentElement.cloneNode(true);
  clone.querySelectorAll('script, style, noscript, link[rel="stylesheet"], template').forEach((n) => n.remove());
  clone.querySelectorAll('*').forEach((el) => {
    for (const a of [...el.attributes]) {
      if (a.value.length > 600 || a.name.startsWith('on')) el.removeAttribute(a.name);
    }
  });
  return '<!doctype html>\n' + clone.outerHTML;
}

// Installed in every page before its own scripts run. Many portfolio hosts
// (Cargo, Squarespace) lazy-load media inside shadow DOM and unload it again
// off-screen, so the crawl has to look at the page one viewport at a time.
function installPageTools() {
  const deepAll = () => {
    const out = [];
    const walk = (root) => {
      for (const el of root.querySelectorAll('*')) {
        out.push(el);
        if (el.shadowRoot) walk(el.shadowRoot);
      }
    };
    walk(document);
    return out;
  };
  const isPlaceholder = (src) => !src || src.startsWith('data:');
  const hidden = [];
  window.__pt = {
    overlay: null,
    // A fixed-position panel with its own scrollbar (a project opened "over" the index).
    findOverlay() {
      const vw = innerWidth * innerHeight;
      let best = null;
      for (const el of deepAll()) {
        const cs = getComputedStyle(el);
        if (!/(auto|scroll)/.test(cs.overflowY) || cs.display === 'none' || cs.visibility === 'hidden') continue;
        // Must actually hold something: an empty panel shell is always in the page.
        if (!(el.innerText || '').trim() && !el.querySelector('img, video, iframe, media-item')) continue;
        let fixed = false;
        for (let n = el; n && n.nodeType === 1; n = n.parentNode || n.host) {
          if (getComputedStyle(n).position === 'fixed') { fixed = true; break; }
        }
        const r = el.getBoundingClientRect();
        if (fixed && r.width * r.height >= vw * 0.25 && (!best || el.scrollHeight > best.scrollHeight)) best = el;
      }
      this.overlay = best;
      if (!best) return null;
      let r = best.getBoundingClientRect();
      // The scroller is often a transparent full-screen layer; the visible panel is a painted child.
      const queue = [...best.children].map((c) => [c, 1]);
      while (queue.length) {
        const [el, depth] = queue.shift();
        const cr = el.getBoundingClientRect();
        const bg = getComputedStyle(el).backgroundColor;
        if (cr.width > innerWidth * 0.2 && cr.width < r.width - 4 && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') {
          r = { x: cr.x, y: r.y, width: cr.width, height: r.height };
          break;
        }
        if (depth < 4) for (const c of el.children) queue.push([c, depth + 1]);
      }
      return { x: Math.max(0, r.x), y: Math.max(0, r.y), w: Math.min(r.width, innerWidth - Math.max(0, r.x)), h: Math.min(r.height, innerHeight - Math.max(0, r.y)), scrollHeight: best.scrollHeight, clientHeight: best.clientHeight };
    },
    // An opaque full-screen layer on top of everything: an intro splash or loader.
    splash() {
      for (const el of deepAll()) {
        const cs = getComputedStyle(el);
        if (cs.position !== 'fixed' || cs.display === 'none' || cs.visibility === 'hidden') continue;
        if (Number(cs.opacity) < 0.9 || !(Number(cs.zIndex) >= 1000)) continue;
        const r = el.getBoundingClientRect();
        if (r.width < innerWidth * 0.95 || r.height < innerHeight * 0.95) continue;
        const m = cs.backgroundColor.match(/rgba?\(([^)]+)\)/);
        const parts = m ? m[1].split(',').map(Number) : [];
        if (!m || (parts.length === 4 && parts[3] < 0.9)) continue;
        return { text: (el.innerText || '').trim().slice(0, 200), background: cs.backgroundColor };
      }
      return null;
    },
    scrollTo(target, y) {
      if (target === 'overlay') { this.overlay.scrollTo({ top: y, behavior: 'instant' }); return this.overlay.scrollTop; }
      window.scrollTo({ top: y, behavior: 'instant' });
      return window.scrollY;
    },
    pageHeight() {
      return Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight || 0);
    },
    // Wait until every image inside the viewport has real pixels, and remember its URL.
    async imagesReady(timeout = 5000) {
      const t0 = performance.now();
      for (;;) {
        let pending = 0;
        for (const el of deepAll()) {
          if (el.tagName !== 'IMG') continue;
          const src = el.currentSrc || el.src || el.getAttribute('src') || '';
          if (!isPlaceholder(src)) el.__ptSrc = src;
          const r = el.getBoundingClientRect();
          const onScreen = r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth && r.width > 1 && r.height > 1;
          if (onScreen && (isPlaceholder(src) || (!window.__ptContentOnly && (!el.complete || el.naturalWidth <= 1)))) pending++;
        }
        if (!pending || performance.now() - t0 > timeout) return pending;
        await new Promise((r) => setTimeout(r, 150));
      }
    },
    // A slideshow that loads its pictures one at a time: a counter ("1 / 9", "1 of 9")
    // or a next control beside one large picture. Returns how many slides it says it has.
    slideshow() {
      const els = deepAll();
      const vis = (e) => { const r = e.getBoundingClientRect(); const cs = getComputedStyle(e); return r.width > 1 && r.height > 1 && cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0.05; };
      let total = 0;
      for (const e of els) {
        if (e.children.length) continue;
        const m = (e.textContent || '').trim().match(/^(\d{1,3})\s*(?:\/|of)\s*(\d{1,3})$/i);
        if (m && vis(e) && Number(m[2]) > 1) total = Math.max(total, Number(m[2]));
      }
      const label = (e) => `${e.getAttribute('aria-label') || ''} ${e.getAttribute('title') || ''} ${typeof e.className === 'string' ? e.className : ''} ${e.id || ''}`;
      const next = els.find((e) => {
        if (!vis(e)) return false;
        const t = (e.innerText || '').trim();
        const r = e.getBoundingClientRect();
        if (r.width > 400 || r.height > 400) return false;
        const named = /(^|[\s_-])(next|arrow-?right|right-?arrow|forward)([\s_-]|$)|next slide|next image|nextbtn|next-button|flex-next|slick-next|swiper-button-next|sqs-gallery-controls/i.test(label(e)) || /^(next|→|›|>|❯|next\s*→)$/i.test(t);
        if (!named) return false;
        // Never a link to another page: only buttons and links that stay on this one.
        if (e.tagName === 'A') { const h = e.getAttribute('href') || ''; if (h && !h.startsWith('#') && !/^javascript:/i.test(h)) return false; }
        return true;
      });
      if (!next) return null;
      next.setAttribute('data-pt-next', '1');
      // Only worth stepping through when one large picture is showing at a time.
      const big = els.filter((e) => e.tagName === 'IMG' && vis(e) && e.getBoundingClientRect().width >= 300 && e.getBoundingClientRect().height >= 200);
      if (!total && big.length > 3) return null;
      return { total, showing: big.length };
    },
    // The large pictures on show now, by their real address.
    shownPictures() {
      const out = [];
      for (const e of deepAll()) {
        if (e.tagName !== 'IMG') continue;
        const r = e.getBoundingClientRect();
        if (r.width < 300 || r.height < 200 || r.right < 0 || r.left > innerWidth) continue;
        const cs = getComputedStyle(e);
        if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) < 0.3) continue;
        const u = e.__ptSrc || (e.currentSrc && !e.currentSrc.startsWith('data:') ? e.currentSrc : '') || e.getAttribute('data-src') || e.getAttribute('data-image') || '';
        if (u) out.push({ src: new URL(u, location.href).href, alt: e.alt || '', w: Number(e.getAttribute('width')) || e.naturalWidth || 0, h: Number(e.getAttribute('height')) || e.naturalHeight || 0 });
      }
      return out;
    },
    // The words on show now outside the menu and footer: what a slideshow or a
    // lightbox shows beside its picture is among them.
    shownTexts() {
      const out = [];
      for (const e of deepAll()) {
        if (!e.childNodes || ![...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue;
        if (e.closest('nav, header, footer, [role="navigation"], script, style, button')) continue;
        const r = e.getBoundingClientRect();
        if (r.width < 2 || r.height < 2 || r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) continue;
        const cs = getComputedStyle(e);
        if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) < 0.2) continue;
        const t = (e.innerText || '').replace(/[ \t]+/g, ' ').trim();
        if (t && t.length <= 400 && !out.includes(t)) out.push(t);
      }
      return out;
    },
    // The largest picture on show now: the one a slideshow or a lightbox is showing.
    leadPicture() {
      let best = null, area = 0;
      for (const p of this.shownPictures()) {
        const el = [...document.images].find((i) => (i.currentSrc || i.src) && new URL(i.__ptSrc || i.currentSrc || i.src, location.href).href === p.src);
        const r = el?.getBoundingClientRect();
        const a = r ? r.width * r.height : 0;
        if (a > area) { area = a; best = p.src; }
      }
      return best;
    },
    // A gallery whose pictures carry no words on the page, where clicking one may open it large over
    // the page with its caption (a lightbox). Marks the first picture to click; null when there is none.
    lightboxCandidate() {
      const imgs = [...document.images].filter((e) => { const r = e.getBoundingClientRect(); const cs = getComputedStyle(e); return r.width >= 150 && r.height >= 100 && cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0.3 && !e.closest('header, nav, footer'); });
      if (imgs.length < 3) return null;
      const top = Math.min(...imgs.map((e) => e.getBoundingClientRect().top + scrollY));
      // (Words under the pictures already: their captions are on the page.)
      const words = this.shownTexts.call(this).length;
      const under = [...document.querySelectorAll('p, span, div, h1, h2, h3, h4, figcaption')].filter((e) => [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()) && !e.closest('header, nav, footer') && e.getBoundingClientRect().top + scrollY > top && e.getBoundingClientRect().height > 2).length;
      if (under >= imgs.length * 0.5) return null;
      const first = imgs.sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top || a.getBoundingClientRect().left - b.getBoundingClientRect().left)[0];
      first.setAttribute('data-pt-open', '1');
      return { count: imgs.length, words };
    },
    // A picture shown large over the page: a fixed layer across most of the screen holding a wide picture
    // (its height may still be 0 while it loads). Returns that picture's address, or null.
    lightboxPicture() {
      for (const e of deepAll()) {
        const cs = getComputedStyle(e);
        if (cs.position !== 'fixed' || cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) < 0.3) continue;
        const r = e.getBoundingClientRect();
        if (r.width < innerWidth * 0.6 || r.height < innerHeight * 0.6) continue;
        // (While the crawl leaves pictures unloaded, the picture may have no size yet: the first such one counts.)
        let best = null, w = -1;
        for (const i of e.querySelectorAll('img')) {
          const b = i.getBoundingClientRect(), ics = getComputedStyle(i);
          if ((b.width > 0 && b.width < 250) || b.right < 0 || b.left > innerWidth || ics.visibility === 'hidden' || ics.display === 'none' || Number(ics.opacity) < 0.3 || i.closest('header, nav')) continue;
          const u = i.__ptSrc || (i.currentSrc && !i.currentSrc.startsWith('data:') ? i.currentSrc : '') || i.getAttribute('data-src') || i.getAttribute('src') || '';
          if (u && !u.startsWith('data:') && b.width > w) { w = b.width; best = new URL(u, location.href).href; }
        }
        if (best) return best;
      }
      return null;
    },
    lightboxShowing() { return !!this.lightboxPicture(); },
    // Fixed headers would repeat in every tile; hide them after the first one.
    hideFixed() {
      const vw = innerWidth * innerHeight;
      for (const el of deepAll()) {
        if (getComputedStyle(el).position !== 'fixed') continue;
        const r = el.getBoundingClientRect();
        if (r.width * r.height >= vw * 0.9) continue; // full-screen backdrops stay
        hidden.push([el, el.style.visibility]);
        el.style.visibility = 'hidden';
      }
    },
    showFixed() {
      for (const [el, v] of hidden.splice(0)) el.style.visibility = v;
    },
  };
}

// Screenshot a scrollable region one viewport at a time and stitch the tiles.
async function captureTiles(page, target, region, totalHeight, file) {
  const height = Math.min(totalHeight, MAX_SHOT_HEIGHT);
  const step = Math.floor(region.h);
  const tiles = [];
  let unloaded = 0;
  for (let y = 0, i = 0; y < height; y += step, i++) {
    const actual = await page.evaluate(([t, yy]) => window.__pt.scrollTo(t, yy), [target, y]);
    if (i === 1 && target === 'window') await page.evaluate(() => window.__pt.hideFixed());
    await page.waitForTimeout(120);
    unloaded += await page.evaluate(() => window.__pt.imagesReady());
    await page.waitForTimeout(80);
    const input = await page.screenshot({ clip: { x: region.x, y: region.y, width: region.w, height: region.h } });
    tiles.push({ input, top: Math.round(actual), left: 0 });
    if (actual + step >= height) break;
  }
  await page.evaluate((t) => { window.__pt.showFixed(); window.__pt.scrollTo(t, 0); }, target);
  const w = Math.round(region.w);
  const h = Math.round(Math.min(height, Math.max(...tiles.map((t) => t.top)) + region.h));
  const kept = [];
  for (const t of tiles) {
    const room = h - t.top;
    if (room <= 0) continue;
    kept.push(room >= region.h ? t : { ...t, input: await sharp(t.input).extract({ left: 0, top: 0, width: w, height: Math.floor(room) }).toBuffer() });
  }
  await sharp({ create: { width: w, height: h, channels: 3, background: '#ffffff' } }).composite(kept).png({ compressionLevel: 9 }).toFile(file);
  return { height: h, tiles: tiles.length, unloadedImages: unloaded, truncated: totalHeight > MAX_SHOT_HEIGHT };
}

async function settle(page, introShot) {
  await page.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => {});
  await page.evaluate(() => document.fonts.ready.then(() => true)).catch(() => {});
  await page.waitForTimeout(400);
  // If an intro splash covers the page, keep a picture of it and wait for it to clear.
  const intro = await page.evaluate(() => window.__pt.splash());
  if (intro) {
    await page.screenshot({ path: introShot });
    const t0 = Date.now();
    while (Date.now() - t0 < 12000 && (await page.evaluate(() => window.__pt.splash()))) await page.waitForTimeout(250);
    intro.seconds = Math.round((Date.now() - t0) / 100) / 10;
    await page.waitForTimeout(500);
  }
  return intro;
}

// ---------- main ----------
const assets = new Map(); // url -> { type, file, bytes, contentType }
const fontFaces = new Map();

async function saveAsset(url, type, body, contentType) {
  if (assets.has(url) || !body?.length) return;
  const extFromType = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif', 'image/svg+xml': '.svg', 'image/avif': '.avif', 'font/woff2': '.woff2', 'font/woff': '.woff', 'font/ttf': '.ttf', 'font/otf': '.otf', 'video/mp4': '.mp4' };
  const urlPath = new URL(url).pathname;
  let ext = path.extname(urlPath).toLowerCase();
  if (!ext || ext.length > 6) ext = extFromType[(contentType || '').split(';')[0]] || '';
  const base = path.basename(urlPath, path.extname(urlPath)).replace(/[^\w\-]+/g, '-').slice(0, 50) || 'file';
  const file = path.join('assets', type === 'font' ? 'fonts' : type === 'media' ? 'media' : 'images', `${base}-${sha(url)}${ext}`);
  assets.set(url, { type, file, bytes: body.length, contentType });
  await mkdir(path.dirname(path.join(outRoot, file)), { recursive: true });
  await writeFile(path.join(outRoot, file), body);
}

function watchNetwork(page) {
  page.on('response', async (res) => {
    try {
      const type = res.request().resourceType();
      const url = res.url();
      if (!res.ok() || url.startsWith('data:')) return;
      const ct = res.headers()['content-type'] || '';
      if (type === 'font' || /font\//.test(ct) || /\.(woff2?|ttf|otf)(\?|$)/.test(url)) {
        await saveAsset(url, 'font', await res.body(), ct);
      } else if (type === 'image') {
        await saveAsset(url, 'image', await res.body(), ct);
      } else if (type === 'stylesheet') {
        const css = await res.text();
        for (const [block] of css.matchAll(/@font-face\s*{[^}]+}/g)) {
          const family = block.match(/font-family:\s*["']?([^;"']+)/)?.[1]?.trim();
          const src = [...block.matchAll(/url\(["']?([^)"']+)/g)].map((m) => new URL(m[1], url).href);
          const weight = block.match(/font-weight:\s*([^;]+)/)?.[1]?.trim() || '400';
          const style = block.match(/font-style:\s*([^;]+)/)?.[1]?.trim() || 'normal';
          if (family) fontFaces.set(`${family}|${weight}|${style}`, { family, weight, style, src, stylesheet: url });
        }
      }
    } catch {}
  });
}

const PIXEL = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
const UA = {
  // A plain browser UA: some hosts (Cargo) withhold media from "HeadlessChrome".
  desktop: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36',
  mobile: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
};

// Full capture of one page at one viewport: screenshots, DOM, assets.
async function captureView(browser, url, dir, name) {
  const viewport = VIEWPORTS[name];
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1, isMobile: name === 'mobile', hasTouch: name === 'mobile', userAgent: UA[name] });
  await context.addInitScript(installPageTools);
  const page = await context.newPage();
  watchNetwork(page);
  try {
    const res = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
    const intro = await settle(page, path.join(dir, `intro-${name}.png`));
    const overlay = await page.evaluate(() => window.__pt.findOverlay());
    const full = { x: 0, y: 0, w: viewport.width, h: viewport.height };
    await page.screenshot({ path: path.join(dir, `fold-${name}.png`) });
    // With a project open over the index, the index underneath is already
    // captured on its own page; record only the fold here, plus the panel.
    const pageHeight = await page.evaluate(() => window.__pt.pageHeight());
    const shots = { page: await captureTiles(page, 'window', full, overlay ? viewport.height : pageHeight, path.join(dir, `${name}.png`)) };
    if (overlay) shots.overlay = await captureTiles(page, 'overlay', overlay, overlay.scrollHeight, path.join(dir, `overlay-${name}.png`));
    if (overlay) shots.overlay.region = { x: Math.round(overlay.x), y: Math.round(overlay.y), w: Math.round(overlay.w), h: Math.round(overlay.h) };
    await page.waitForTimeout(200);
    const snap = await page.evaluate(snapshotDom);
    const { links, nodes, boxes, ...meta } = snap;
    await writeFile(path.join(dir, `dom-${name}.json`), JSON.stringify({ url, viewport, ...meta, nodes, boxes }, null, 1));
    if (name === 'desktop') await writeFile(path.join(dir, 'page.html'), await page.evaluate(cleanHtml));
    return { status: res?.status(), title: snap.title, links, view: { ...meta, nodeCount: nodes.length, shots, intro } };
  } catch (err) {
    return { links: [], view: { error: String(err.message || err).split('\n')[0] } };
  } finally {
    await context.close();
  }
}

// Layout capture: one desktop load with real pictures and fonts, no
// screenshots. Positions and sizes in it are the ones a visitor sees, which
// the content-only pass cannot give (its pictures are one-pixel stand-ins).
// Each layout worker keeps one browser context for all its pages, so the
// site's scripts, fonts and repeated pictures (an index under every work) are
// fetched once per worker. One page at a time per context: pages that share a
// context share a renderer, and a heavy page would starve the others.
const layoutContexts = [];
function layoutContext(browser, slot) {
  layoutContexts[slot] ||= (async () => {
    const context = await browser.newContext({ viewport: VIEWPORTS.desktop, deviceScaleFactor: 1, userAgent: UA.desktop });
    await context.addInitScript(installPageTools);
    await context.route('**/*', (route) => (route.request().resourceType() === 'media' || NOISE.test(route.request().url()) ? route.abort() : route.continue()));
    return context;
  })();
  return layoutContexts[slot];
}
async function captureLayout(browser, url, dir, first = false, slot = 0) {
  const viewport = VIEWPORTS.desktop;
  const context = await layoutContext(browser, slot);
  const page = await context.newPage();
  const T0 = Date.now(); const mark = (n) => process.env.PT_TIMING && console.log(`    ${slot} ${n} ${Date.now() - T0} ${url.slice(-30)}`);
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
    mark('goto');
    await page.waitForLoadState('networkidle', { timeout: first ? 6000 : 3500 }).catch(() => {});
    await page.evaluate(() => document.fonts.ready.then(() => true)).catch(() => {});
    const t0 = Date.now();
    while (Date.now() - t0 < 8000 && (await page.evaluate(() => window.__pt.splash()))) await page.waitForTimeout(250);
    mark('splash');
    const overlay = await page.evaluate(() => window.__pt.findOverlay());
    mark('overlay');
    const target = overlay ? 'overlay' : 'window';
    const height = Math.min(overlay ? overlay.scrollHeight : await page.evaluate(() => window.__pt.pageHeight()), 5400);
    const step = overlay ? Math.floor(overlay.h) : viewport.height;
    for (let y = 0; y < height; y += step) {
      await page.evaluate(([t, yy]) => window.__pt.scrollTo(t, yy), [target, y]);
      await page.waitForTimeout(80);
      await page.evaluate(() => window.__pt.imagesReady(1500));
    }
    mark('scrolled');
    await page.evaluate((t) => window.__pt.scrollTo(t, 0), target);
    await page.waitForTimeout(500);
    const snap = await page.evaluate(snapshotDom);
    mark('snap');
    const { links, nodes, boxes, ...meta } = snap;
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, 'dom-layout.json'), JSON.stringify({ url, viewport, ...meta, nodes, boxes }, null, 1));
    if (first) await page.screenshot({ path: path.join(dir, 'fold-layout.jpg'), type: 'jpeg', quality: 70 }).catch(() => {});
    return true;
  } catch {
    return false;
  } finally {
    await page.close().catch(() => {});
  }
}

// Content-only capture: text and media URLs from one desktop load. Images,
// video and fonts are never downloaded and nothing is screenshotted, so this
// takes a few seconds. Used for every page that is not a design sample.
// Requests that never affect what a page says or shows.
const NOISE = /google-analytics|googletagmanager|doubleclick|facebook\.net|connect\.facebook|hotjar|segment\.(io|com)|sentry|newrelic|nr-data|clarity\.ms|mixpanel|intercom|klaviyo|frog\.wix\.com|bi\.wix|panorama\.wixapps|events\.framer|stats\.wp\.com|pinterest\.com\/ct|tiktok|bugsnag|fullstory|optimizely|mc\.yandex|cdn-cgi\/rum|performance\.squarespace|assets\.squarespace\.com\/universal\/scripts-compressed\/performance/i;
const CONTENT_CONTEXTS = Number(process.env.PT_CONTEXTS || 4);
const sharedContents = [];
let contentTurn = 0;
// One browser context for every content page, so the site's scripts and
// styles are downloaded once and come from cache for the other pages.
// A few contexts rather than one: pages of one site in one context share a
// single renderer process, which then becomes the bottleneck.
function contentContext(browser) {
  const slot = contentTurn++ % CONTENT_CONTEXTS;
  sharedContents[slot] ||= (async () => {
    const context = await browser.newContext({ viewport: VIEWPORTS.desktop, deviceScaleFactor: 1, userAgent: UA.desktop });
    await context.addInitScript(installPageTools);
    // Images are answered with a one-pixel stand-in rather than blocked: lazy
    // loaders only keep an image's real URL in place once it "loads".
    await context.route('**/*', (route) => {
      const req = route.request();
      const type = req.resourceType();
      // (Format sets its pictures out by their real size, and leaves out any that come back one pixel: those load.)
      if (type === 'image' && !/^https:\/\/format\.creatorcdn\.com\//.test(req.url())) return route.fulfill({ status: 200, contentType: 'image/gif', body: PIXEL });
      if (type === 'media' || type === 'font' || NOISE.test(req.url())) return route.abort();
      return route.continue();
    });
    await context.addInitScript(() => { window.__ptContentOnly = true; });
    return context;
  })();
  return sharedContents[slot];
}

async function captureContent(browser, url, dir) {
  const viewport = VIEWPORTS.desktop;
  const context = await contentContext(browser);
  const page = await context.newPage();
  const T0 = Date.now(); const marks = []; const mark = (n) => process.env.PT_TIMING && marks.push(`${n} ${Date.now() - T0}`);
  try {
    const res = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
    mark('goto');
    // Wait for client-side rendering to stop adding text.
    let last = -1;
    for (let i = 0, stable = 0; i < 40 && stable < 3; i++) {
      await page.waitForTimeout(200);
      const n = await page.evaluate(() => (document.body?.innerText || '').length + document.querySelectorAll('*').length);
      stable = n === last && n > 0 ? stable + 1 : 0;
      last = n;
    }
    mark('stable');
    const overlay = await page.evaluate(() => window.__pt.findOverlay());
    // Pass every lazy image through the viewport once so it is given its real URL.
    const target = overlay ? 'overlay' : 'window';
    const height = Math.min(overlay ? overlay.scrollHeight : await page.evaluate(() => window.__pt.pageHeight()), 150000); // nothing is screenshotted here, so a very long page is read to its end
    const step = overlay ? Math.floor(overlay.h) : viewport.height;
    for (let y = 0; y < height; y += step) {
      await page.evaluate(([t, yy]) => window.__pt.scrollTo(t, yy), [target, y]);
      await page.waitForTimeout(60);
      await page.evaluate(() => window.__pt.imagesReady(400));
    }
    // A page that scrolls inside a box of its own rather than the window (Format's content column) loads its pictures as that box scrolls.
    if (target === 'window') {
      const boxes = await page.evaluate(() => {
        const out = [];
        for (const e of document.querySelectorAll('*')) {
          if (e.scrollHeight <= e.clientHeight + 200 || e.clientHeight < innerHeight * 0.5 || e.clientWidth < innerWidth * 0.4) continue;
          const oy = getComputedStyle(e).overflowY;
          if (oy !== 'auto' && oy !== 'scroll') continue;
          e.setAttribute('data-pt-box', String(out.length));
          out.push({ h: e.scrollHeight, step: e.clientHeight });
        }
        return out.slice(0, 2);
      }).catch(() => []);
      for (let i = 0; i < boxes.length; i++) {
        for (let y = 0; y < Math.min(boxes[i].h, 150000); y += Math.max(300, boxes[i].step * 0.9)) {
          await page.evaluate(([k, yy]) => { const e = document.querySelector(`[data-pt-box="${k}"]`); if (e) e.scrollTop = yy; }, [i, y]);
          await page.waitForTimeout(80);
          await page.evaluate(() => window.__pt.imagesReady(400));
        }
        await page.evaluate((k) => { const e = document.querySelector(`[data-pt-box="${k}"]`); if (e) e.scrollTop = 0; }, i);
      }
      if (boxes.length) mark(`boxes(${boxes.length})`);
    }
    // Rows that scroll sideways (a Format or Cargo strip) load their pictures as they come into view: run along each.
    {
      const strips = await page.evaluate(() => {
        const out = [];
        for (const e of document.querySelectorAll('*')) {
          if (e.scrollWidth <= e.clientWidth + 200 || e.clientWidth < 300) continue;
          const ox = getComputedStyle(e).overflowX;
          if (ox !== 'auto' && ox !== 'scroll') continue;
          e.setAttribute('data-pt-strip', String(out.length));
          out.push({ w: e.scrollWidth, step: e.clientWidth });
        }
        return out.slice(0, 4);
      }).catch(() => []);
      for (let i = 0; i < strips.length; i++) {
        for (let x = 0; x < Math.min(strips[i].w, 60000); x += Math.max(300, strips[i].step * 0.8)) {
          await page.evaluate(([k, xx]) => { const e = document.querySelector(`[data-pt-strip="${k}"]`); if (e) e.scrollLeft = xx; }, [i, x]);
          await page.waitForTimeout(120);
          await page.evaluate(() => window.__pt.imagesReady(400));
        }
        await page.evaluate((k) => { const e = document.querySelector(`[data-pt-strip="${k}"]`); if (e) e.scrollLeft = 0; }, i);
      }
      if (strips.length) mark(`strips(${strips.length})`);
    }
    // Wix galleries open a page when a picture is clicked, from data in the page rather than a link:
    // give each such picture the link it stands for, so it reads like any linked picture.
    const wixLinks = await page.evaluate(() => {
      const json = (id) => { try { return JSON.parse(document.getElementById(id)?.textContent || 'null'); } catch { return null; } };
      const model = json('wix-viewer-model'), warm = json('wix-warmup-data');
      if (!warm) return 0;
      const find = (o, depth) => { if (!o || typeof o !== 'object' || depth > 6) return null; if (o.pagesMap && typeof o.pagesMap === 'object') return o; for (const k in o) { const r = find(o[k], depth + 1); if (r) return r; } return null; };
      const router = find(model, 0);
      const pages = router?.pagesMap || {}, base = (router?.baseUrl || location.origin).replace(/\/$/, ''), main = router?.mainPageId;
      const urlOf = (link) => {
        const d = link?.data || {};
        if (d.type === 'PageLink' || d.pageId) { const id = String(d.pageId || '').replace(/^#/, ''); const p = pages[id]; return p ? (id === main ? base + '/' : `${base}/${p.pageUriSEO}`) : null; }
        if (d.url || link?.url) return d.url || link.url;
        return null;
      };
      const items = new Map();
      const walk = (o, depth) => {
        if (!o || typeof o !== 'object' || depth > 12) return;
        if (Array.isArray(o)) { for (const x of o) walk(x, depth + 1); return; }
        if (o.itemId && o.metaData?.link) { const u = urlOf(o.metaData.link); if (u) items.set(o.itemId, u); }
        for (const k in o) walk(o[k], depth + 1);
      };
      walk(warm, 0);
      let n = 0;
      for (const [id, url] of items) {
        for (const box of document.querySelectorAll(`[data-hook="item-container"][data-id="${id}"], .gallery-item-container[data-id="${id}"]`)) {
          if (box.querySelector('a[href]') || box.closest('a[href]')) continue;
          const media = box.querySelector('img, video, canvas, picture');
          if (!media) continue;
          const a = document.createElement('a');
          a.href = url; a.style.display = 'contents';
          media.parentNode.insertBefore(a, media); a.appendChild(media);
          n++;
        }
      }
      return n;
    }).catch(() => 0);
    if (wixLinks) mark(`wix links(${wixLinks})`);
    await page.evaluate((t) => window.__pt.scrollTo(t, 0), target);
    // A slideshow that loads each picture only when it is shown: press next until it comes round.
    {
      const show = await page.evaluate(() => window.__pt.slideshow()).catch(() => null);
      if (show) {
        const start = page.url();
        const seen = new Map();
        const note = (list) => { for (const p of list) if (!seen.has(p.src)) seen.set(p.src, p); };
        const steps = [];
        const look = async () => { const r = await page.evaluate(() => ({ lead: window.__pt.leadPicture(), texts: window.__pt.shownTexts() })).catch(() => null); if (r?.lead) steps.push(r); };
        note(await page.evaluate(() => window.__pt.shownPictures()));
        await look();
        const limit = Math.min(show.total ? show.total + 1 : 40, 60);
        let still = 0;
        for (let i = 0; i < limit && still < 3; i++) {
          const before = seen.size;
          const ok = await page.click('[data-pt-next]', { timeout: 1500, force: true }).then(() => true, () => false);
          if (!ok || page.url().split('#')[0] !== start.split('#')[0]) break;
          await page.waitForTimeout(450);
          await page.evaluate(() => window.__pt.imagesReady(800));
          note(await page.evaluate(() => window.__pt.shownPictures()));
          await look();
          still = seen.size === before ? still + 1 : 0;
        }
        if (page.url().split('#')[0] !== start.split('#')[0]) await page.goto(start, { waitUntil: 'domcontentloaded', timeout: 45000 }).then(() => page.waitForTimeout(1500)).catch(() => {});
        else await page.evaluate(([list, caps]) => { window.__ptSlides = list; window.__ptSlideCaptions = caps; }, [[...seen.values()], captionsOf(steps)]);
      } else {
        // A lightbox: open the first picture, read what shows beside each one, step on with the arrow key, close.
        const lb = await page.evaluate(() => window.__pt.lightboxCandidate()).catch(() => null);
        if (lb) {
          const start = page.url();
          const before = await page.evaluate(() => window.__pt.shownTexts()).catch(() => []);
          const opened = await page.click('[data-pt-open]', { timeout: 1500, force: true }).then(() => true, () => false);
          await page.waitForTimeout(900);
          // (Some lightboxes give each picture an address of its own without leaving the page: that is fine.)
          if (opened && await page.evaluate(() => window.__pt?.lightboxShowing()).catch(() => false)) {
            const steps = [];
            const t0 = Date.now();
            let same = 0;
            for (let i = 0; i < Math.min(lb.count + 1, 60) && Date.now() - t0 < 25000 && same < 2; i++) {
              const r = await page.evaluate(() => ({ lead: window.__pt.lightboxPicture(), texts: window.__pt.shownTexts() })).catch(() => null);
              if (!r?.lead) break;
              if (steps.some((x) => x.lead === r.lead)) { same++; if (steps[0].lead === r.lead) break; } else { same = 0; steps.push(r); }
              await page.keyboard.press('ArrowRight').catch(() => {});
              await page.waitForTimeout(450);
            }
            await page.keyboard.press('Escape').catch(() => {});
            const caps = captionsOf(steps, before);
            mark(`lightbox(${steps.length} pictures, ${caps.length} captions)`);
            await page.waitForTimeout(400);
            // (A lightbox that will not close, or one that changed the address, is left by loading the page again.)
            if (await page.evaluate(() => window.__pt.lightboxShowing()).catch(() => true)) {
              await page.goto(start, { waitUntil: 'domcontentloaded', timeout: 45000 }).then(() => page.waitForTimeout(1500)).catch(() => {});
              await page.evaluate(() => window.__pt?.imagesReady?.(1500)).catch(() => {});
            }
            await page.evaluate((caps) => { window.__ptSlideCaptions = caps; }, caps).catch(() => {});
          } else if (opened && page.url().split('#')[0] !== start.split('#')[0]) {
            await page.goto(start, { waitUntil: 'domcontentloaded', timeout: 45000 }).then(() => page.waitForTimeout(1500)).catch(() => {});
          } else await page.keyboard.press('Escape').catch(() => {});
        }
      }
    }
    // Headers that hide while scrolling need a moment to come back.
    mark(`scroll(h=${height})`);
    if (height > step) await page.waitForTimeout(600);
    const snap = await page.evaluate(snapshotDom);
    mark('snap'); if (marks.length) console.log('   ', marks.join(' | '));
    const { links, nodes, boxes, ...meta } = snap;
    await writeFile(path.join(dir, 'dom-desktop.json'), JSON.stringify({ url, viewport, ...meta, nodes, boxes }, null, 1));
    return { status: res?.status(), title: snap.title, links, view: { ...meta, nodeCount: nodes.length } };
  } catch (err) {
    return { links: [], view: { error: String(err.message || err).split('\n')[0] } };
  } finally {
    await page.close().catch(() => {});
  }
}

// Each step of a slideshow or lightbox: the picture showing and the words showing. Its caption is
// what shows with it and not with most of the others (nor before it opened): counters and controls aside.
function captionsOf(steps, before = []) {
  if (steps.length < 2) return [];
  const count = new Map();
  for (const s of steps) for (const t of new Set(s.texts)) count.set(t, (count.get(t) || 0) + 1);
  const common = (t) => count.get(t) >= Math.max(2, steps.length * 0.6);
  const CONTROL = /^(\(?\d+(\s*(\/|of)\s*\d+)?\)?|previous|prev|next|close|share|×|✕|←|→|‹|›|<|>|\+|-|zoom|fullscreen|download|buy|add to cart|enquire|inquire)$|previous\s*\/\s*next/i;
  const out = [];
  for (const s of steps) {
    const own = s.texts.filter((t) => !common(t) && !before.includes(t) && !CONTROL.test(t.trim()));
    // (Words inside other words on show are counted once.)
    const lines = own.filter((t) => !own.some((o) => o !== t && o.includes(t)));
    const caption = lines.join('\n').slice(0, 600);
    if (caption && !out.some((o) => o.src === s.lead)) out.push({ src: s.lead, caption });
  }
  return out;
}

async function capturePage(browser, url, mode = 'full') {
  const slug = slugFor(url);
  const dir = path.join(outRoot, 'pages', slug);
  await mkdir(dir, { recursive: true });
  const result = { url, slug, dir: path.join('pages', slug), mode };
  const t0 = Date.now();
  if (mode === 'content') {
    // A host that stalls must not hold the import: one page gets a minute at most.
    let timer;
    const c = await Promise.race([captureContent(browser, url, dir), new Promise((r) => { timer = setTimeout(() => r({ links: [], view: { error: 'timed out' } }), 60000); })]);
    clearTimeout(timer);
    Object.assign(result, { status: c.status, title: c.title, desktop: c.view, ms: Date.now() - t0 });
    return { result, links: c.links };
  }
  // Both widths at once.
  const [d, m] = await Promise.all([captureView(browser, url, dir, 'desktop'), captureView(browser, url, dir, 'mobile')]);
  Object.assign(result, { status: d.status ?? m.status, title: d.title, desktop: d.view, mobile: m.view, ms: Date.now() - t0 });
  return { result, links: [...d.links, ...m.links] };
}

// Pages in bulk (blog posts, shop items, events): a few are read, to know what
// they are, but they must not use up the pages the portfolio needs.
const BULK = /^(blog|journal|news|posts?|diary|updates|product-page|products?|shop|store|stores|events?|category|categories|tags?|collections?|courses?|workshops?|classes|tours|podcast|episodes?)$/i;
const BULK_CAP = 6;
function familyOf(u) {
  const segs = decodeURI(new URL(u).pathname).split('/').filter(Boolean);
  if (segs.length < 2) return null;
  // "/shop/p/item", "/blog/2020/5/1/post", "/product-page/item"; Squarespace shops
  // of any name keep their items under "/<shop>/p/<item>"
  if (segs[1] === 'p' || /^(shop|store)-/i.test(segs[0])) return segs[0];
  const i = segs.slice(0, 2).findIndex((x) => BULK.test(x));
  return i >= 0 ? segs.slice(0, i + 1).join('/') : null;
}

async function main() {
  await mkdir(outRoot, { recursive: true });
  const t0 = Date.now();
  const start = normalize(origin + new URL(startUrl).pathname);
  // Pages in the order a visitor finds them: the first page, what it links to (its
  // menu, folders included), what those link to, and only then the sitemap's other
  // addresses. Blog posts and shop items are capped.
  const pending = [];
  const seen = new Set();
  const families = new Map();
  const capped = [];
  const taken = [];
  let seq = 0;
  const add = (u, depth) => {
    if (!u || seen.has(u)) return;
    seen.add(u);
    const fam = familyOf(u);
    if (fam) {
      const n = (families.get(fam) || 0) + 1;
      families.set(fam, n);
      if (n > BULK_CAP) { capped.push(u); return; }
    }
    pending.push({ url: u, depth, bulk: !!fam, seq: seq++ });
  };
  const take = () => {
    if (!pending.length) return null;
    let bi = 0;
    const key = (x) => [x.bulk ? 1 : 0, x.depth, x.seq];
    for (let i = 1; i < pending.length; i++) {
      const [a, b] = [key(pending[i]), key(pending[bi])];
      if (a[0] < b[0] || (a[0] === b[0] && (a[1] < b[1] || (a[1] === b[1] && a[2] < b[2])))) bi = i;
    }
    const x = pending.splice(bi, 1)[0];
    taken.push(x.url);
    return x;
  };
  if (only) for (const u of only) add(u, 0);
  else add(start, 0);
  const sitemap = only ? [] : await readSitemap();
  console.log(`crawl ${origin}: ${sitemap.length} urls from sitemap${fast ? ', fast mode' : ''}`);

  const samples = new Set([start]);
  const pickSamples = () => {
    const rest = [...taken.slice(1), ...pending.map((x) => x.url)].slice(0, maxPages - 1);
    for (let i = 0; i < designSamples && rest.length; i++) samples.add(rest[Math.floor(((i + 0.5) * rest.length) / designSamples)]);
  };
  const modeFor = (url) => (contentOnly ? 'content' : !fast || samples.has(url) ? 'full' : 'content');

  const browser = await chromium.launch();
  const pages = [];
  let active = 0;
  const enqueue = (links, depth) => {
    if (only) return;
    for (const l of links) add(normalize(l), depth);
  };
  async function worker() {
    for (;;) {
      if (taken.length >= maxPages || !pending.length) {
        if (!active || taken.length >= maxPages) return; // nothing running that could add more links
        await new Promise((r) => setTimeout(r, 100));
        continue;
      }
      const x = take();
      active++;
      try {
        const { result, links } = await capturePage(browser, x.url, modeFor(x.url));
        pages.push(result);
        enqueue(links, x.depth + 1);
        console.log(`  [${pages.length}/${Math.min(taken.length + pending.length, maxPages)}] ${result.status ?? 'ERR'} ${result.mode} ${(result.ms / 1000).toFixed(1)}s ${result.slug}`);
      } finally {
        active--;
      }
    }
  }
  if (!only) {
    // The first page on its own: nothing can be imported without it, and its links come first.
    const x = take();
    let first = await capturePage(browser, x.url, modeFor(x.url));
    // Nothing can be imported without the first page: try once more, then say so.
    if (first.result.desktop?.error) { console.log(`  first page failed (${first.result.desktop.error}), trying again`); first = await capturePage(browser, x.url, modeFor(x.url)); }
    {
      // A first page that came back with no words at all was read before it had drawn: read it again.
      const words = () => readFile(path.join(outRoot, first.result.dir, 'dom-desktop.json'), 'utf8').then((t) => JSON.parse(t).nodes.filter((n) => n.text).length).catch(() => 1);
      if (contentOnly && (await words()) === 0) { await new Promise((r) => setTimeout(r, 1500)); first = await capturePage(browser, x.url, modeFor(x.url)); }
    }
    {
      const said = await readFile(path.join(outRoot, first.result.dir, 'dom-desktop.json'), 'utf8').then((t) => JSON.parse(t).nodes.filter((n) => n.text).map((n) => n.text).join(' ')).catch(() => '');
      if (said.length < 200 && /this site is private|password protected|enter (the |your )?password|coming soon|under construction|domain (is )?for sale|account (has been )?suspended/i.test(said)) {
        console.error(`${new URL(x.url).host} is not open to visitors (it says: "${said.trim().slice(0, 80)}"). Make the site public, then try again.`);
        process.exit(2);
      }
    }
    if (first.result.desktop?.error) { console.error(`Could not load ${x.url}: ${first.result.desktop.error}. The site may be down or limiting visits; try again in a few minutes.`); process.exit(2); }
    pages.push(first.result);
    enqueue(first.links, 1);
    // Sitemap addresses nothing links to come after everything that is linked.
    for (const u of sitemap) add(u, 50);
    if (fast) pickSamples();
  }
  await Promise.all(Array.from({ length: concurrency }, worker));
  await Promise.race([browser.close(), new Promise((r) => setTimeout(r, 3000))]);

  // Map each resized image to its full-resolution original. Originals can be
  // 20 MB each, so they are fetched later, only for images the rebuild uses.
  const originals = {};
  for (const [u, a] of assets) {
    if (a.type !== 'image') continue;
    const o = originalImageUrl(u);
    if (o !== u) originals[u] = o;
  }

  pages.sort((a, b) => taken.indexOf(a.url) - taken.indexOf(b.url));
  const site = {
    origin,
    host,
    crawledAt: new Date().toISOString(),
    seconds: Math.round((Date.now() - t0) / 1000),
    pageCount: pages.length,
    skippedUrls: [...pending.map((x) => x.url), ...capped],
    pages,
    fontFaces: [...fontFaces.values()],
    assets: Object.fromEntries(assets),
    originals,
  };
  await writeFile(path.join(outRoot, 'site.json'), JSON.stringify(site, null, 1));
  const count = (t) => [...assets.values()].filter((a) => a.type === t).length;
  console.log(`done in ${site.seconds}s: ${pages.length} pages, ${count('image')} images, ${count('font')} fonts -> ${outRoot}`);
}

if (args.includes('--layout')) {
  // node src/crawl.mjs <url> --layout --only /,/a,/b --out DIR : layout captures only, nothing else touched.
  const t0 = Date.now();
  const browser = await chromium.launch();
  // A few pages at a time: each loads its real pictures.
  const urls = only || [normalize(origin + '/')];
  const budgetMs = Number(flag('--budget', 45)) * 1000;
  const done = new Array(urls.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(Number(flag('--concurrency', 8)), urls.length) }, async (_, slot) => {
    // A time budget for the whole pass: a slow or throttling host yields fewer measured pages, not a long wait.
    while (next < urls.length && (next === 0 || Date.now() - t0 < budgetMs)) { const i = next++;       // No single page may hold up the import.
      done[i] = await Promise.race([
        captureLayout(browser, urls[i], path.join(outRoot, 'pages', slugFor(urls[i])), i < 6, slot), // the first few also keep a picture of the page, for the side-by-side check
        new Promise((r) => setTimeout(() => { if (process.env.PT_TIMING) console.log('  layout timed out:', urls[i]); r(false); }, 20000)),
      ]);
    }
  }));
  await Promise.race([browser.close(), new Promise((r) => setTimeout(r, 3000))]);
  console.log(`layout: ${done.filter(Boolean).length}/${done.length} pages in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  process.exit(0);
// Done is done: a page's leftover timer or open connection mustn't keep the import waiting.
} else main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
