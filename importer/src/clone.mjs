#!/usr/bin/env node
// Copy a site page for page: every page is loaded in a real browser, and what
// the browser ended up drawing (the finished structure, with the site's own
// styles) is saved as a static page. Nothing is fitted to a template, so the
// copy looks like the original by construction.
//
//   node src/clone.mjs https://site.example [--out runs/site.example] [--max-pages 60] [--concurrency 5]
//                      [--no-interact] [--interact-ms 22000] [--interact-clicks 60]
//
// Writes <out>/clone/dist/ (one index.html per page, same paths as the
// original) and <out>/clone/pages.json. The original's scripts are not kept;
// a small script of our own (clone-runtime.js) restores the common
// interactions, and replays what each page was seen to do when it was tried
// out here (clone-states.mjs; --no-interact leaves that out). Pictures, fonts and linked stylesheets still load from the
// original host: copying them over is a separate step before publishing.

import { chromium } from 'playwright';
import { localise } from './clone-assets.mjs';
import { explore, timersLib } from './clone-states.mjs';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const flag = (name, d) => (args.includes(name) ? args[args.indexOf(name) + 1] : d);
const startUrl = args.find((a) => /^https?:\/\//.test(a));
if (!startUrl) { console.error('usage: node src/clone.mjs <url> [--out DIR] [--max-pages N]'); process.exit(1); }
const start = new URL(startUrl);
const bare = (h) => h.replace(/^www\./, '').toLowerCase();
const host = bare(start.host);
const out = path.resolve(flag('--out', path.join(here, '..', 'runs', host)), 'clone');
const dist = path.join(out, 'dist');
const maxPages = Number(flag('--max-pages', 120));
// Only these pages (besides the home page), and links are left as they are: for the importer,
// which makes the other pages from these (src/template/).
const onlyPages = flag('--pages', null) ? flag('--pages').split(',').filter(Boolean) : null;
const concurrency = Number(flag('--concurrency', 5));
// Trying each page out (pressing what can be pressed) and how much of that one page may take.
const interact = !args.includes('--no-interact');
const interactMs = Number(flag('--interact-ms', 22000));
const interactClicks = Number(flag('--interact-clicks', 60));
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';
const VIEW = { width: 1440, height: 900 };
const UA_PHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const NOISE = /google-analytics|googletagmanager|doubleclick|facebook\.net|connect\.facebook|hotjar|segment\.(io|com)|sentry|newrelic|nr-data|clarity\.ms|mixpanel|intercom|klaviyo|frog\.wix\.com|bi\.wix|panorama\.wixapps|events\.framer|stats\.wp\.com|pinterest\.com\/ct|tiktok|bugsnag|fullstory|optimizely|mc\.yandex|cdn-cgi\/rum/i;

// One page of the site <-> one folder of the copy. Same path as the original.
const NOT_PAGE = /\.(jpe?g|png|gif|webp|avif|svg|pdf|zip|mp4|mov|mp3|wav|css|js|json|xml|ico|woff2?|ttf|otf|docx?|xlsx?)$/i;
function pageKey(u) {
  let url;
  try { url = new URL(u, start); } catch { return null; }
  if (!/^https?:$/.test(url.protocol) || bare(url.host) !== host) return null;
  let p = decodeURIComponent(url.pathname).replace(/\/index\.html?$/i, '/').replace(/\/+$/, '');
  if (NOT_PAGE.test(p)) return null;
  if (/(^|\/)(cart|checkout|account|login|search|wp-admin|wp-login\.php|cdn-cgi)(\/|$)/i.test(p)) return null;
  return p || '/';
}
const localPath = (key) => (key === '/' ? '/' : key.split('/').map(encodeURIComponent).join('/') + '/');

// ---------- in the page ----------
// Runs in the loaded page. Tidies the live document into something that
// stands on its own, and returns it as text.
async function serialise({ host, notPage }) {
  clearInterval(window.__ptNote);
  // The page was tried out (clone-states.mjs): put back, node for node, as it stood before.
  try { window.__ptx?.restore(); } catch {}
  for (const [c, beside] of window.__ptHiders || []) for (const el of document.querySelectorAll('.' + CSS.escape(c))) if (!beside.length || [...el.classList].some((o) => beside.includes(o))) el.classList.remove(c);
  // Read before anything is touched: rewriting a stylesheet makes the browser forget which typefaces it had loaded.
  const fontsUsed = [...new Set([...document.fonts].filter((f) => f.status === 'loaded').map((f) => f.family.replace(/^['"]|['"]$/g, '').toLowerCase()))];
  const bare = (h) => h.replace(/^www\./, '').toLowerCase();
  const abs = (u, base = location.href) => { try { return new URL(u, base).href; } catch { return u; } };
  const cssUrls = (text, base) => text.replace(/url\(\s*(['"]?)([^'")]*)\1\s*\)/g, (m, q, u) => (!u || /^(data:|blob:|#|about:)/i.test(u) ? m : `url("${abs(u.trim(), base)}")`));
  const NOT_PAGE = new RegExp(notPage, 'i');
  const origOf = {};
  const local = (href) => {
    let url;
    try { url = new URL(href, location.href); } catch { return null; }
    if (!/^https?:$/.test(url.protocol) || bare(url.host) !== host) return null;
    const p = decodeURIComponent(url.pathname).replace(/\/index\.html?$/i, '/').replace(/\/+$/, '');
    if (NOT_PAGE.test(p)) return null;
    const out = (p ? p.split('/').map(encodeURIComponent).join('/') + '/' : '/') + url.hash;
    // The address exactly as the site wrote it: some sites answer differently with a slash on the end.
    if (!(out in origOf)) origOf[out] = url.href;
    return out;
  };

  // Every document or shadow root, outermost first.
  const roots = [document];
  const shadowRoots = [];
  for (let i = 0; i < roots.length; i++) for (const el of roots[i].querySelectorAll('*')) if (el.shadowRoot) { roots.push(el.shadowRoot); shadowRoots.push(el.shadowRoot); }

  // A stylesheet as text, with every address in it made absolute. Sheets the
  // page may not read (another host, no permission) stay as links.
  const sheetText = (sheet, depth = 0) => {
    let rules;
    try { rules = sheet.cssRules; } catch { return null; }
    const base = sheet.href || location.href;
    let text = '';
    for (const r of rules) {
      if (r.type === CSSRule.IMPORT_RULE) {
        const inner = r.styleSheet && depth < 4 ? sheetText(r.styleSheet, depth + 1) : null;
        const media = r.media?.mediaText;
        text += inner == null ? `@import url("${abs(r.href, base)}")${media ? ' ' + media : ''};\n` : media && media !== 'all' ? `@media ${media} {\n${inner}}\n` : inner;
      } else text += cssUrls(r.cssText, base) + '\n';
    }
    return text;
  };
  const links = [];
  const textOf = new Map();
  for (const root of roots) {
    const made = [];
    for (const sheet of root.styleSheets) {
      const owner = sheet.ownerNode;
      if (!owner || sheet.disabled) continue;
      if (owner.tagName === 'LINK') {
        // Linked sheets keep loading from where they are; their own relative addresses then still resolve.
        owner.setAttribute('href', abs(owner.getAttribute('href')));
        owner.removeAttribute('integrity'); owner.removeAttribute('crossorigin');
        links.push(owner.href);
      } else if (owner.tagName === 'STYLE') {
        // Rules added by script are not in the element's text; write out what the sheet really holds.
        const text = sheetText(sheet);
        if (text != null) owner.textContent = text;
      }
    }
    // Sheets attached by script alone have no element at all: give them one.
    for (const sheet of root.adoptedStyleSheets || []) {
      // One sheet is often attached to hundreds of parts of a page: read it once.
      if (!textOf.has(sheet)) textOf.set(sheet, sheetText(sheet));
      const text = textOf.get(sheet);
      if (!text) continue;
      const el = document.createElement('style');
      el.setAttribute('data-pt', 'adopted');
      el.textContent = text;
      made.push(el);
    }
    const into = root === document ? document.head : root;
    for (const el of made) into.append(el);
  }
  // The same styles written out inside every one of a page's self-contained parts can make a page
  // many megabytes. Styles repeated like that are kept once, in a file each part links to.
  const shared = {};
  const hash = (text) => { let h1 = 0x811c9dc5, h2 = 5381; for (let i = 0; i < text.length; i++) { const c = text.charCodeAt(i); h1 = Math.imul(h1 ^ c, 16777619) >>> 0; h2 = (Math.imul(h2, 33) + c) >>> 0; } return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0'); };
  const linkTo = (text) => {
    const name = `shared-${hash(text)}.css`;
    if (!shared[name]) { shared[name] = text; const pre = document.createElement('link'); pre.setAttribute('rel', 'preload'); pre.setAttribute('as', 'style'); pre.setAttribute('href', '/_portable/assets/' + name); pre.setAttribute('data-pt', 'shared'); document.head.prepend(pre); }
    const l = document.createElement('link'); l.setAttribute('rel', 'stylesheet'); l.setAttribute('href', '/_portable/assets/' + name); l.setAttribute('data-pt', 'shared');
    return l;
  };
  {
    // Word for word the same in three or more places.
    const groups = new Map();
    for (const root of shadowRoots) for (const el of root.querySelectorAll('style')) { const t = el.textContent; if (t.length > 300) { if (!groups.has(t)) groups.set(t, []); groups.get(t).push(el); } }
    for (const [text, els] of groups) if (els.length >= 3) for (const el of els) el.replaceWith(linkTo(text));
    // The same but for a few rules (each part carrying its own measurements): the rules they all
    // have go to the file, and each part keeps only its own, in the same order relative to the rest.
    const kinds = new Map();
    for (const root of shadowRoots) for (const el of root.querySelectorAll('style')) { if (el.textContent.length < 2000) continue; const k = root.host.tagName; if (!kinds.has(k)) kinds.set(k, []); kinds.get(k).push(el); }
    for (const els of kinds.values()) {
      if (els.length < 3) continue;
      const lines = els.map((el) => el.textContent.split('\n'));
      let common = new Set(lines[0]);
      for (const l of lines.slice(1)) { const here = new Set(l); common = new Set([...common].filter((x) => here.has(x))); if (!common.size) break; }
      const kept = lines[0].filter((x) => common.has(x));
      const sharedText = kept.join('\n');
      if (sharedText.length < 1500 || sharedText.length < lines[0].join('\n').length * 0.6) continue;
      els.forEach((el, i) => {
        const own = lines[i].filter((x) => !common.has(x));
        const firstShared = lines[i].findIndex((x) => common.has(x));
        const ownBefore = lines[i].slice(0, firstShared).filter((x) => !common.has(x)).length;
        const link = linkTo(sharedText);
        if (!own.join('').trim()) { el.replaceWith(link); return; }
        el.textContent = own.join('\n');
        if (ownBefore > own.length / 2) el.after(link); else el.before(link);
      });
    }
  }

  // An address may itself hold commas (Wix sizes: w_241,h_362), so choices are told apart the way a
  // browser does it: an address runs to the next space, and only then may a size and a comma follow.
  const srcset = (v) => {
    const out = [];
    let s = v;
    for (;;) {
      s = s.replace(/^[\s,]+/, '');
      if (!s) break;
      let u = s.match(/^\S+/)[0];
      s = s.slice(u.length);
      if (/,$/.test(u)) { out.push(abs(u.replace(/,+$/, ''))); continue; }
      const d = s.match(/^[^,]*/)[0];
      s = s.slice(d.length);
      out.push([abs(u), d.trim()].filter(Boolean).join(' '));
    }
    return out.join(', ');
  };
  const DROP = 'script, noscript, base, template:not([shadowrootmode]), link[rel~="preload"]:not([data-pt]), link[rel~="modulepreload"], link[rel~="prefetch"], link[rel~="dns-prefetch"], link[rel~="preconnect"], link[rel~="manifest"], link[rel~="canonical"], link[rel~="alternate"], link[as="script"], meta[http-equiv], meta[name="robots"]';
  // One element made to stand on its own. `live`: it is part of the page being shown (so the
  // browser can be asked what it chose to load); otherwise it is a piece set aside by
  // clone-states.mjs, which noted such facts on it beforehand.
  const tidyEl = (el, live) => {
    for (const a of [...el.attributes]) if (/^on/i.test(a.name)) el.removeAttribute(a.name);
    const tag = el.tagName;
    // Pictures and films asked for "with permission" are refused from a new address; ask plainly.
    if (/^(IMG|VIDEO|AUDIO|SOURCE|LINK)$/.test(tag)) el.removeAttribute('crossorigin');
    // Custom elements that act as links (Cargo's <media-item href>): point them at the copy too.
    if (tag !== 'A' && tag !== 'AREA' && tag !== 'LINK' && tag !== 'BASE' && !el.namespaceURI?.includes('svg') && el.hasAttribute('href')) {
      const href = el.getAttribute('href');
      if (href && !/^(#|mailto:|tel:|javascript:|data:)/i.test(href)) { el.setAttribute('href', local(href) ?? abs(href)); el.setAttribute('data-pt-link', ''); }
    }
    if (tag === 'IMG') {
      // What the browser chose to show, or what a lazy loader was going to put there.
      let src = (live ? el.currentSrc : el.getAttribute('data-pt-cur')) || el.getAttribute('src') || el.getAttribute('data-src') || el.getAttribute('data-image') || '';
      // A blank left where a picture was taken away again: put back the picture seen there earlier.
      if ((!src || (src.startsWith('data:') && src.length < 400)) && window.__ptSeen?.get(el)) { src = window.__ptSeen.get(el); el.removeAttribute('srcset'); }
      if (src && !src.startsWith('data:')) el.setAttribute('src', abs(src));
      if (el.getAttribute('srcset')) el.setAttribute('srcset', srcset(el.getAttribute('srcset')));
      el.removeAttribute('loading');
      if (!el.getAttribute('srcset')) el.removeAttribute('sizes');
    } else if (tag === 'SOURCE') {
      if (el.getAttribute('srcset')) el.setAttribute('srcset', srcset(el.getAttribute('srcset')));
      if (el.getAttribute('src')) el.setAttribute('src', abs(el.getAttribute('src')));
    } else if (tag === 'VIDEO' || tag === 'AUDIO') {
      const src = (live ? el.currentSrc : el.getAttribute('data-pt-cur')) || el.getAttribute('src');
      if (src && !src.startsWith('blob:')) el.setAttribute('src', abs(src));
      if (el.getAttribute('poster')) el.setAttribute('poster', abs(el.getAttribute('poster')));
    } else if (tag === 'IFRAME') {
      const r = el.getBoundingClientRect();
      if (live && (r.width < 4 || r.height < 4) || !el.getAttribute('src')) el.remove();
      else el.setAttribute('src', abs(el.getAttribute('src')));
    } else if (tag === 'A' || tag === 'AREA') {
      const href = el.getAttribute('href');
      if (href && !/^(#|mailto:|tel:|javascript:)/i.test(href)) el.setAttribute('href', local(href) ?? abs(href));
      if (href && /^javascript:/i.test(href)) el.setAttribute('href', '#');
    } else if (tag === 'FORM') {
      if (el.getAttribute('action')) el.setAttribute('action', abs(el.getAttribute('action')));
    } else if (tag === 'LINK' && el.getAttribute('href')) {
      if (el.getAttribute('data-pt') !== 'shared') el.setAttribute('href', abs(el.getAttribute('href')));
    } else if (tag === 'image' || tag === 'use') {
      for (const k of ['href', 'xlink:href']) { const v = el.getAttribute(k); if (v && !v.startsWith('#') && !v.startsWith('data:')) el.setAttribute(k, abs(v)); }
    } else if (tag === 'CANVAS' && live) {
      // A drawing made by script: keep it as the picture it was.
      // The canvas itself stays (the page's styles and sizes are written for it); the copy's
      // script paints the picture back in. An empty canvas, used only to hold a shape, stays empty.
      try {
        if (!el.getAttribute('data-pt-img')) {
          const data = el.toDataURL('image/png');
          const blank = document.createElement('canvas'); blank.width = el.width; blank.height = el.height;
          if (data !== blank.toDataURL('image/png') && data.length < 400000) el.setAttribute('data-pt-img', data);
        }
      } catch {}
    } else if (tag === 'INPUT' || tag === 'TEXTAREA') {
      if (el.type === 'password') el.removeAttribute('value');
    }
    const style = el.getAttribute('style');
    if (style && style.includes('url(')) el.setAttribute('style', cssUrls(style, location.href));
  };
  // Links a visitor can reach: ones on show, and ones in a menu that opens (a folder, a burger).
  // Others (left over in the builder, hidden, drafts) are kept as they are but not followed.
  const reachable = new WeakSet();
  const MENU = 'nav, header, [role="navigation"], [role="menu"], [class*="menu" i], [class*="nav" i], [class*="folder" i], [class*="dropdown" i]';
  for (const root of roots) for (const a of root.querySelectorAll('a[href], [href][data-pt-link], media-item[href]')) {
    const s = getComputedStyle(a);
    let inMenu = false;
    for (let n = a; n && !inMenu; n = n.parentNode || n.host) if (n.nodeType === 1 && n.matches(MENU)) inMenu = true;
    if (inMenu || (a.getClientRects().length && s.visibility !== 'hidden')) reachable.add(a);
  }
  for (const root of roots) {
    for (const el of root.querySelectorAll(DROP)) el.remove();
    for (const el of root.querySelectorAll('*')) tidyEl(el, true);
  }
  const head = document.head;
  for (const el of head.querySelectorAll('meta[charset]')) el.remove();
  const charset = document.createElement('meta'); charset.setAttribute('charset', 'utf-8'); head.prepend(charset);
  if (!head.querySelector('meta[name="viewport"]')) { const m = document.createElement('meta'); m.name = 'viewport'; m.content = 'width=device-width, initial-scale=1'; head.append(m); }
  const mark = document.createElement('meta'); mark.name = 'generator'; mark.content = 'Portable (copied from ' + location.host + ')'; head.append(mark);
  // One stylesheet of the artist's own, loaded last by every page: a change to the look of the
  // whole site is then a change to one file.
  const ed = document.createElement('link'); ed.setAttribute('rel', 'stylesheet'); ed.setAttribute('href', '/_portable/edits.css'); ed.setAttribute('data-pt', 'shared'); head.append(ed);
  // What the page was seen to do when tried out, written into it for runtime.js to replay.
  let packed = null;
  try { packed = window.__ptx?.pack({ tidyEl, DROP, linkTo, sheetText }) || null; } catch (e) { packed = { stats: { error: 'pack: ' + String(e.message || e).slice(0, 160) }, links: [] }; }
  const rt = document.createElement('script'); rt.setAttribute('src', '/_portable/runtime.js'); rt.setAttribute('defer', ''); document.body.append(rt);

  const root = document.documentElement;
  const attrs = [...root.attributes].map((a) => ` ${a.name}="${a.value.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"`).join('');
  const inner = root.getHTML ? root.getHTML({ serializableShadowRoots: true, shadowRoots }) : root.innerHTML;
  const found = [...new Set([...roots.flatMap((r) => [...r.querySelectorAll('a[href], [data-pt-link]')].filter((a) => reachable.has(a)).map((a) => a.getAttribute('href'))), ...(packed?.links || []).map((l) => l[0])])];
  const names = {};
  for (const r of roots) for (const a of r.querySelectorAll('a[href], [data-pt-link]')) {
    const t = (a.innerText || a.textContent || '').replace(/\s+/g, ' ').trim();
    const h = a.getAttribute('href');
    if (t && t.length <= 48 && !(h in names)) names[h] = t;
  }
  for (const [h, t] of packed?.links || []) if (t && t.length <= 48 && !(h in names)) names[h] = t;
  return { html: `<!doctype html>\n<html${attrs}>${inner}</html>\n`, title: document.title, links: found, names, orig: origOf, shared, fonts: fontsUsed, height: document.documentElement.scrollHeight, sheets: links.length, shadow: shadowRoots.length, interact: packed?.stats || null };
}

// A browser writes a page out as a few enormous lines. A line break just inside the end of each
// tag (which changes nothing about how the page is drawn) gives one element per line, so a later
// change touches a line, not the whole file. Styles, scripts and preformatted text are left alone.
function breakLines(html) {
  return html.split(/(<(?:style|script|textarea|pre)\b[\s\S]*?<\/(?:style|script|textarea|pre)>)/gi)
    .map((part, i) => (i % 2 ? part : part.replace(/(?<!--)>(?=<)/g, '\n>'))).join('');
}

// Scroll the whole page once so pictures that wait to be seen are loaded, and
// things that appear on scroll have appeared.
async function settle(page) {
  const T0 = Date.now(); const lap = (n) => { if (process.env.PT_DEBUG) console.log('   settle', n, Date.now() - T0); };
  let last = -1;
  for (let i = 0, stable = 0; i < 40 && stable < 3; i++) {
    await page.waitForTimeout(250);
    const n = await page.evaluate(() => (document.body?.innerText || '').length + document.querySelectorAll('*').length).catch(() => 0);
    stable = n === last && n > 0 ? stable + 1 : 0;
    last = n;
  }
  lap('stable');
  // Some sites take a picture away again once it is scrolled out of view, leaving a blank in its
  // place. Keep note of every picture's address while it is there, to put it back in the copy.
  await page.evaluate(() => {
    const seen = window.__ptSeen = new WeakMap();
    const note = () => { const walk = (r) => { for (const el of r.querySelectorAll('*')) { if (el.tagName === 'IMG') { const s = el.currentSrc || el.getAttribute('src') || ''; if (s && !s.startsWith('data:')) seen.set(el, s); } else if (el.shadowRoot) walk(el.shadowRoot); } }; walk(document); };
    note();
    window.__ptNote = setInterval(note, 100);
  });
  const tall = () => page.evaluate(() => Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight || 0)).catch(() => 0);
  let height = Math.min(await tall(), 150000);
  // A page can grow as its pictures arrive; follow it down, though not for ever (some never end).
  const most = Math.min(150000, height + 30 * page.viewportSize().height);
  let spare = 6000; // how long, in all, this page may be waited on for pictures while scrolling
  for (let y = 0; y < height; y += page.viewportSize().height, height = Math.max(height, Math.min(await tall(), most))) {
    await page.evaluate((yy) => window.scrollTo(0, yy), y);
    await page.waitForTimeout(90);
    // Give the pictures on this screen a moment to arrive: sites size and place them once they have.
    if (spare > 0) spare -= await page.evaluate((most) => new Promise((done) => {
      const t0 = Date.now();
      const tick = () => {
        const waiting = [...document.images].some((i) => { if (i.complete) return false; const r = i.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight && r.width > 2; });
        if (!waiting || Date.now() - t0 > most) done(Date.now() - t0); else setTimeout(tick, 60);
      };
      tick();
    }), Math.min(600, spare)).catch(() => 0);
  }
  // Galleries that run sideways load and show their pictures as they come into view across: run along each once too.
  await page.evaluate(async () => {
    const wide = [...document.querySelectorAll('body *')].filter((el) => el.scrollWidth > el.clientWidth + 40 && el.clientWidth > innerWidth * 0.4 && el.clientHeight > 80 && /auto|scroll/.test(getComputedStyle(el).overflowX)).slice(0, 3);
    const t0 = Date.now();
    for (const el of wide) {
      for (let x = 0; x < el.scrollWidth && Date.now() - t0 < 6000; x += el.clientWidth * 0.7) { el.scrollLeft = x; await new Promise((r) => setTimeout(r, 160)); }
      el.scrollLeft = 0;
    }
  }).catch(() => {});
  lap('scrolled');
  await page.evaluate(() => window.scrollTo(0, 0));
  // Pictures on the first screen, and fonts, before the copy is taken.
  await page.evaluate(() => Promise.race([
    Promise.all([document.fonts?.ready, ...[...document.images].filter((i) => i.getBoundingClientRect().top < innerHeight * 2 && !i.complete).map((i) => new Promise((r) => { i.addEventListener('load', r); i.addEventListener('error', r); }))]),
    new Promise((r) => setTimeout(r, 4000)),
  ])).catch(() => {});
  lap('firstpics');
  // Pictures swapped in late for sharper ones can change the layout: give the page a moment of quiet.
  await page.waitForLoadState('networkidle', { timeout: 2500 }).catch(() => {});
  await page.waitForTimeout(300);
  lap('idle');
  await scrollStates(page).catch(() => {});
  lap('states');
  await reveal(page).catch((e) => { if (process.env.PT_DEBUG) console.log("reveal failed", e.message); });
  if (interact) { await scrollStates(page, true).catch(() => {}); await page.waitForTimeout(250); }
}

// Many sites change how they look once the page has been scrolled a little (a header that
// shrinks, an introduction that folds away) by switching class names. Note which names switch
// and how far down, so the copy can do the same.
// Two passes. The first (before reveal) looks only near the top, for headers. The second (after
// reveal, and only when pages are replayed) goes all the way down for the fuller record: done
// first, it would use up the one-time fades that reveal() needs to watch happen.
async function scrollStates(page, deep = false) {
  // The page may scroll inside a box of its own rather than as a whole.
  const tall = await page.evaluate((inner) => {
    const whole = Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight || 0) - innerHeight;
    if (whole >= 450 || !inner) return whole;
    let box = null;
    for (const el of document.querySelectorAll('body *')) {
      if (el.scrollHeight - el.clientHeight < 450 || el.clientWidth < innerWidth * 0.6 || el.clientHeight < innerHeight * 0.6) continue;
      if (/auto|scroll/.test(getComputedStyle(el).overflowY)) { box = el; break; }
    }
    window.__ptBox = box;
    return box ? box.scrollHeight - box.clientHeight : whole;
  }, interact);
  if (tall < 450) return;
  // Each stop is one call: scroll there at once (a box may glide smoothly by its own style), wait, and
  // note every element's classes and style. A busy page answers each call slowly, so fewer calls is quicker.
  // Class names reveal() took off (the site's "not yet scrolled to") are left out: the copy shows those things for good.
  const at = (y, wait) => page.evaluate(async ([yy, w]) => {
    if (yy != null) (window.__ptBox || window).scrollTo({ top: yy, behavior: 'instant' });
    if (w) await new Promise((r) => setTimeout(r, w));
    window.__ptEls = window.__ptEls || [document.documentElement, ...document.querySelectorAll('body, body *')].slice(0, 6000);
    const hid = new Set((window.__ptHiders || []).map(([c]) => c));
    const cls = (el) => { const c = el.getAttribute('class') || ''; return hid.size ? c.split(/\s+/).filter((w) => w && !hid.has(w)).join(' ') : c; };
    return window.__ptEls.map((el) => [cls(el), el.getAttribute('style') || '']);
  }, [y, wait]);
  const top = await at(null, 0);
  const changed = new Map();
  // Further down as well when the page is to be replayed: a header that hides, a bar that fills, things that drift.
  const stops = [[30, 5], [400, 120]];
  if (deep) for (const y of [900, ...[0.3, 0.45, 0.6, 0.8, 1].map((f) => Math.round(tall * f))]) { const last = stops[stops.length - 1][0]; if (y > last + 250 && stops.length < 8) stops.push([y, Math.round(last + (y - last) * 0.3)]); }
  const seen = [];
  for (const [y, from] of stops) {
    if (y > tall + 200) break;
    const now = await at(y, 280);
    seen.push({ y, from, now });
    if (!deep && y <= 400 && !(await page.evaluate(() => !!window.__ptBox))) now.forEach((c, i) => { if (c[0] !== top[i][0] && !changed.has(i)) changed.set(i, { cls: c[0], from }); });
  }
  const back = await at(0, 320);
  // Only what goes back to how it was at the top is a scrolled look; the rest simply happened once.
  const keep = [...changed].filter(([i]) => back[i][0] === top[i][0]).slice(0, 40).map(([i, v]) => ({ i, ...v }));
  // The fuller record (every stop, styles too), for clone-states.mjs to save.
  const tracks = [];
  if (deep) top.forEach((t, i) => {
    if (tracks.length >= 60) return;
    const k = { i, c0: t[0] };
    if (back[i][0] === t[0]) { let last = t[0]; for (const s of seen) if (s.now[i][0] !== last) { (k.c = k.c || []).push([s.from, s.now[i][0]]); last = s.now[i][0]; } }
    if (back[i][1] === t[1] && seen.some((s) => s.now[i][1] !== t[1])) k.s = [[0, t[1]], ...seen.map((s) => [s.y, s.now[i][1]])];
    if (k.c || k.s) tracks.push(k);
  });
  await page.evaluate(([list, tracks]) => {
    for (const k of list) { window.__ptEls[k.i].setAttribute('data-pt-scrolled', k.cls); window.__ptEls[k.i].setAttribute('data-pt-scrolled-from', k.from); }
    if (deep) window.__ptScroll = { box: window.__ptBox || null, list: tracks.map((k) => ({ ...k, el: window.__ptEls[k.i] })) };
    delete window.__ptEls; delete window.__ptBox;
  }, [keep, tracks]);
}

// Some sites fade things in as they are scrolled to, and hide them again once they are scrolled
// away. The copy has no script to do that, so anything left hidden would stay hidden for good.
// Find what is hidden further down the page, scroll to it, and where it shows itself keep it shown.
async function reveal(page) {
  const found = await page.evaluate(() => {
    const list = [];
    for (const el of document.querySelectorAll('body *')) {
      const r = el.getBoundingClientRect();
      if (r.top < innerHeight * 0.45 || r.width < 4 || r.height < 4) continue;
      const cs = getComputedStyle(el);
      if (cs.display !== 'none' && (parseFloat(cs.opacity) < 0.05 || cs.visibility === 'hidden')) list.push({ el, y: r.top + scrollY, cls0: el.getAttribute('class') || '' });
    }
    window.__ptHidden = list;
    return list.length ? { n: list.length, from: list[0].y, to: list[list.length - 1].y } : null;
  });
  if (!found) return;
  // With fades switched off for the moment, each thing shows the instant the site decides to show it.
  await page.evaluate(() => { const st = document.createElement('style'); st.id = 'pt-nofade'; st.textContent = '*, *::before, *::after { transition: none !important; }'; document.head.append(st); });
  const vh = page.viewportSize().height;
  const ys = [...new Set(await page.evaluate(() => window.__ptHidden.map((h) => h.y)))].sort((a, b) => a - b);
  const stops = [];
  for (const y of ys) if (!stops.length || y > stops[stops.length - 1] + vh * 0.55) stops.push(Math.max(0, y - vh * 0.25));
  // Once a class name is known to do the hiding it is dealt with everywhere at the end, so a few
  // more stops (for anything hidden some other way) are enough.
  let since = -1, idle = 0;
  const began = Date.now();
  for (const y of stops.slice(0, 36)) {
    if (since >= 3 || idle >= 4 || Date.now() - began > 8000) break; // nothing shows itself on scrolling: hidden for other reasons
    await page.evaluate((yy) => window.scrollTo(0, yy), y);
    const got = await page.evaluate(async () => {
      const inView = () => window.__ptHidden.filter((h) => { if (h.show) return false; const r = h.el.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight; });
      const read = (list) => list.map((h) => getComputedStyle(h.el).opacity + getComputedStyle(h.el).visibility + getComputedStyle(h.el).transform).join('|');
      // Wait for whatever fades in here to finish fading (some sites animate it frame by frame).
      let last = null, same = 0;
      for (let t = 0; t < 1600 && same < 2; t += 90) {
        await new Promise((r) => setTimeout(r, 90));
        const now = read(inView());
        same = now === last && t >= 270 ? same + 1 : 0;
        last = now;
        if (!now) break;
      }
      let byClass = 0, plain = 0;
      for (const h of inView()) {
        const cs = getComputedStyle(h.el);
        if (!(parseFloat(cs.opacity) > 0.5 && cs.visibility !== 'hidden' && cs.display !== 'none')) continue;
        const r = h.el.getBoundingClientRect();
        // One of a stack taking turns (a slideshow) is left to the page as it was.
        const stacked = [...(h.el.parentElement?.children || [])].some((o) => { if (o === h.el || o.tagName !== h.el.tagName || (o.classList[0] || '') !== (h.el.classList[0] || '')) return false; const q = o.getBoundingClientRect(); return q.width > 4 && Math.abs(q.left - r.left) < 4 && Math.abs(q.top - r.top) < 4 && Math.abs(q.width - r.width) < 4; });
        if (!stacked) { h.show = { opacity: cs.opacity, transform: cs.transform, visibility: cs.visibility, cls: h.el.getAttribute('class') || '' }; if (h.show.cls !== h.cls0) byClass++; else plain++; }
      }
      return { byClass, plain };
    });
    if (got.plain) since = -1; else if (got.byClass || since >= 0) since++;
    idle = got.plain || got.byClass ? 0 : idle + 1;
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(550); // sites react to scrolling a beat late
  await page.evaluate(() => {
    document.getElementById('pt-nofade')?.remove();
    // Where a class name does the hiding ("below-viewport"), that name is taken off everything like it:
    // which things carry it at any moment depends on where the page was last scrolled from.
    const words = (c) => c.split(/\s+/).filter(Boolean);
    const hiders = new Map(); // class name -> the other names seen beside it
    for (const h of window.__ptHidden) {
      if (!h.show) continue;
      const shownAs = new Set(words(h.show.cls));
      const hid = words(h.cls0).filter((c) => !shownAs.has(c));
      for (const c of hid) { if (!hiders.has(c)) hiders.set(c, new Set()); for (const o of words(h.cls0)) if (!hid.includes(o)) hiders.get(c).add(o); }
      h.byClass = hid.length > 0;
    }
    for (const [c, beside] of hiders) for (const el of document.querySelectorAll('.' + CSS.escape(c))) if (!beside.size || [...el.classList].some((o) => beside.has(o))) el.classList.remove(c);
    // The site may put the name back when the page is next scrolled; it is taken off once more as the copy is written.
    window.__ptHiders = [...hiders].map(([c, beside]) => [c, [...beside]]);
    for (const h of window.__ptHidden) {
      if (!h.show || h.byClass) continue;
      const cs = getComputedStyle(h.el);
      if (parseFloat(cs.opacity) > 0.5 && cs.visibility !== 'hidden') continue; // stays shown by itself
      h.el.style.setProperty('opacity', h.show.opacity, 'important');
      h.el.style.setProperty('visibility', h.show.visibility, 'important');
      h.el.style.setProperty('transform', h.show.transform, 'important');
      h.el.style.setProperty('transition', 'none', 'important');
    }
    const n = window.__ptHidden.filter((h) => h.show).length, all = window.__ptHidden.length;
    delete window.__ptHidden;
    return [all, n];
  }).then((r) => { if (process.env.PT_DEBUG) console.log('reveal', found, stops.length, r); });
}

// A picture of the whole page as someone scrolling down it sees it: a screen at a time, joined up.
// (Asking the browser for the whole page in one go misses whatever only shows once scrolled to.)
// Bars that stay at the top of the screen are kept in the first screen only.
async function wholeShot(page, file, h, view) {
  const snap = () => page.screenshot({ type: 'jpeg', quality: 80, scale: 'css' });
  const parts = [{ buf: await snap(), top: 0, skip: 0 }];
  await page.evaluate(() => {
    for (const el of document.querySelectorAll('body *')) {
      const pos = getComputedStyle(el).position;
      if (pos === 'fixed' || (pos === 'sticky' && el.getBoundingClientRect().top < 120)) el.style.setProperty('visibility', 'hidden', 'important');
    }
  });
  for (let y = view.height; y < h; y += view.height) {
    const at = await page.evaluate((yy) => { window.scrollTo(0, yy); return window.scrollY; }, y);
    if (at < 1) break; // the page scrolls inside a box of its own
    await page.waitForTimeout(420);
    const skip = Math.max(0, y - at);
    if (skip >= view.height) break;
    parts.push({ buf: await snap(), top: y, skip });
    if (at < y) break;
  }
  if (parts.length === 1) return page.screenshot({ path: file, type: 'jpeg', quality: 70, fullPage: true, clip: { x: 0, y: 0, width: view.width, height: h } });
  const last = parts[parts.length - 1];
  const total = Math.min(h, last.top + view.height - last.skip);
  const layers = [];
  for (const q of parts) { const keep = Math.min(view.height - q.skip, total - q.top); if (keep > 0) layers.push({ input: await sharp(q.buf).extract({ left: 0, top: q.skip, width: view.width, height: keep }).toBuffer(), left: 0, top: q.top }); }
  await sharp({ create: { width: view.width, height: total, channels: 3, background: '#ffffff' } }).composite(layers).jpeg({ quality: 72 }).toFile(file);
}

const spent = { copying: 0, trying: 0 }; // milliseconds, over all pages so far
const memo = new Map(); // what kinds of thing did nothing on earlier pages
// `phone`: the same page as a phone is given it, kept beside the desktop copy under _phone/.
// Cargo 2 draws a set (a page holding other pages) one way when its address is opened and
// another when a visitor reaches it from inside the site: opened, it runs every page in it one
// after another; reached by a link, it shows their thumbnails. Visitors of the copy reach it by
// its links, so it is copied as they would see it, by going out and back in through Cargo's router.
async function asVisited(page) {
  const out = await page.evaluate(async () => {
    const H = window.Backbone?.history;
    if (!window.Cargo || !H || !document.querySelector('[data-container="set"]')) return false;
    const here = H.fragment;
    // Out to another page of the site (its home when there is no link to one), then back.
    const away = [...document.querySelectorAll('a[rel="history"]')].map((a) => a.getAttribute('href')).find((h) => h && h !== here && !/^(https?:|mailto:|#)/.test(h)) ?? (here ? '' : null);
    if (away == null) return false;
    H.navigate(away, { trigger: true });
    await new Promise((r) => setTimeout(r, 1500));
    H.navigate(here, { trigger: true });
    return here;
  }).catch(() => false);
  if (out === false) return;
  await page.waitForTimeout(2500);
  await page.evaluate(() => scrollTo(0, 0)).catch(() => {});
}

async function copyPage(context, url, key, phone = false, whole = false, tryOut = interact) {
  const page = await context.newPage();
  const t0 = Date.now();
  try {
    const res = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
    const type = res?.headers()['content-type'] || '';
    if (type && !/html/i.test(type)) return { key, url, skipped: type };
    if (res && res.status() >= 400) return { key, url, skipped: `status ${res.status()}` };
    await asVisited(page);
    await settle(page);
    if (process.env.PT_DEBUG) console.log('settled', key, phone ? 'phone' : 'desk', Date.now() - t0);
    // The page as it stands, before it is tidied: the reference the copy is checked against.
    const dir = path.join(dist, phone ? '_phone' : '', key === '/' ? '' : key.slice(1));
    await mkdir(dir, { recursive: true });
    const shotDir = path.join(out, 'original', key === '/' ? 'home' : key.slice(1).replace(/\//g, '--'));
    await mkdir(shotDir, { recursive: true });
    await page.screenshot({ path: path.join(shotDir, phone ? 'fold-phone.jpg' : 'fold.jpg'), type: 'jpeg', quality: 72 }).catch(() => {});
    const view = page.viewportSize();
    // Drawings made by script (animated backdrops) cannot be read back out; photograph each on its own instead.
    const canvases = await page.$$('canvas');
    let ci = 0;
    for (const c of canvases.slice(0, 6)) {
      // Only drawings the page cannot hand back itself (3D ones, or ones holding pictures from elsewhere).
      const unreadable = await c.evaluate((el) => { try { if (el.getContext('2d') === null) return true; el.toDataURL(); return false; } catch { return true; } }).catch(() => false);
      if (!unreadable) continue;
      const box = await c.boundingBox().catch(() => null);
      if (!box || box.width < 40 || box.height < 40) continue;
      const clip = { x: Math.max(0, box.x), y: Math.max(0, box.y), width: Math.min(box.width, view.width - Math.max(0, box.x)), height: Math.min(box.height, view.height - Math.max(0, box.y)) };
      if (clip.width < 40 || clip.height < 40) continue;
      await c.evaluate((el) => { document.documentElement.style.setProperty('visibility', 'hidden', 'important'); el.dataset.ptWas = el.style.visibility; el.style.setProperty('visibility', 'visible', 'important'); });
      const png = await page.screenshot({ clip, omitBackground: true, type: 'png' }).catch(() => null);
      await c.evaluate((el) => { document.documentElement.style.visibility = ''; el.style.visibility = el.dataset.ptWas || ''; delete el.dataset.ptWas; });
      if (!png) continue;
      const name = `canvas-${phone ? 'phone-' : ''}${key === '/' ? 'home' : key.slice(1).replace(/[^a-z0-9]+/gi, '-')}-${ci++}.png`;
      await writeFile(path.join(dist, '_portable', name), png);
      await c.evaluate((el, src) => el.setAttribute('data-pt-img', src), `/_portable/${name}`);
    }
    const finalKey = pageKey(page.url());
    // Try the page out: press what can be pressed and note what each press does (clone-states.mjs).
    let tried = null;
    if (tryOut) {
      const at = page.url();
      // Trying pages out may about double the time a copy takes, not more: once it has cost as
      // much as the copying itself (and a little), each further page gets a quarter of the allowance.
      const tight = spent.trying > spent.copying + 12000;
      const allow = (tight ? 0.25 : 1) * (phone ? 0.6 : 1);
      const began = Date.now();
      spent.copying += began - t0;
      tried = await explore(page, { phone, ms: Math.max(4000, Math.round(interactMs * allow)), clicks: Math.max(6, Math.round(interactClicks * allow)), keyOf: (u) => pageKey(u), debug: !!process.env.PT_DEBUG, memo }).catch((e) => ({ stats: { error: String(e.message || e).split('\n')[0] }, links: [], alive: false }));
      spent.trying += Date.now() - began;
      if (tight && tried.stats) tried.stats.tight = true;
      // Should the page have got away from us all the same, it is loaded afresh and copied untouched.
      if (!tried.alive || pageKey(page.url()) !== pageKey(at)) { await page.close().catch(() => {}); const again = await copyPage(context, url, key, phone, whole, false); if (again.interact === undefined) again.interact = { ...tried.stats, error: tried.stats.error || 'page was lost; copied without' }; again.links = [...(again.links || []), ...tried.links]; return again; }
    }
    if (process.env.PT_DEBUG) console.log('to serialise', key, phone ? 'phone' : 'desk', Date.now() - t0);
    const r = await page.evaluate(serialise, { host, notPage: NOT_PAGE.source });
    if (process.env.PT_DEBUG) console.log('serialised', key, phone ? 'phone' : 'desk', Date.now() - t0);
    for (const [name, text] of Object.entries(r.shared || {})) { await mkdir(path.join(dist, '_portable', 'assets'), { recursive: true }); await writeFile(path.join(dist, '_portable', 'assets', name), text); }
    await writeFile(path.join(dir, 'index.html'), breakLines(r.html));
    // The whole page, top to bottom (to 8000px), for the pages the artist is shown beside their copy.
    if (whole) {
      const h = Math.min(8000, await page.evaluate(() => Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight || 0)).catch(() => 0));
      if (h > view.height * 1.2) await Promise.race([wholeShot(page, path.join(shotDir, phone ? 'full-phone.jpg' : 'full.jpg'), h, view).catch(() => {}), new Promise((res) => setTimeout(res, 15000))]);
    }
    const row = { key, url, finalKey, status: res?.status(), title: r.title, links: [...r.links, ...(tried?.links || [])], names: r.names, orig: r.orig, fonts: r.fonts, bytes: r.html.length, height: r.height, sheets: r.sheets, shadow: r.shadow, ms: Date.now() - t0 };
    if (tried) row.interact = r.interact || tried.stats;
    return row;
  } catch (e) {
    return { key, url, error: String(e.message || e).split('\n')[0], ms: Date.now() - t0 };
  } finally {
    await page.close().catch(() => {});
  }
}

const t0 = Date.now();
await rm(out, { recursive: true, force: true });
await mkdir(path.join(dist, '_portable'), { recursive: true });
// The runtime goes out without its notes and indents (whole-line comments only: nothing clever).
await writeFile(path.join(dist, '_portable', 'runtime.js'), (await readFile(path.join(here, 'clone-runtime.js'), 'utf8')).split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('//')).join('\n') + '\n');
await writeFile(path.join(dist, '_portable', 'edits.css'), '/* Changes to the look of the whole site go here. Every page loads this file last. */\n');

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: VIEW, deviceScaleFactor: 1, userAgent: UA });
await context.route('**/*', (route) => (NOISE.test(route.request().url()) ? route.abort() : route.continue()).catch(() => {}));
// A second visitor, on a phone. Many sites hand a phone a different page, or lay it out by script,
// so the desktop copy squeezed narrow is not what a phone visitor saw.
const withPhone = !args.includes('--no-phone');
const phoneContext = withPhone ? await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: UA_PHONE }) : null;
if (interact) for (const c of [context, phoneContext]) if (c) await c.addInitScript(timersLib);
if (phoneContext) await phoneContext.route('**/*', (route) => (NOISE.test(route.request().url()) ? route.abort() : route.continue()).catch(() => {}));
// Both copies of one page, taken side by side. The desktop one decides whether the page counts.
async function copyBoth(url, key, whole = false, tryOut = interact) {
  const [desk, ph] = await Promise.all([copyPage(context, url, key, false, whole, tryOut), phoneContext ? copyPage(phoneContext, url, key, true, whole, tryOut) : null]);
  if (ph?.bytes && desk.bytes) { desk.phone = true; desk.fonts = [...new Set([...(desk.fonts || []), ...(ph.fonts || [])])]; }
  // What trying the page out found, at each width: how much there was to press and how much of it the copy now does.
  if (desk.interact || ph?.interact) { desk.interact = { desk: desk.interact || null, phone: ph?.interact || null }; if (ph?.links && desk.links) desk.links = [...new Set([...desk.links, ...ph.links.filter((l) => /^https?:/.test(l))])]; }
  return desk;
}

const queue = ['/'];
const urlOf = new Map([['/', start.origin + (start.pathname || '/')]]);
const seen = new Set(queue);
const pages = [];
let cursor = 0, active = 0;
const nameOf = new Map(); // page -> what the link to it says
const enqueue = (links, from, names, orig) => {
  for (const l of links) {
    const abs = (() => { try { return new URL(l, from).href; } catch { return null; } })();
    const key = abs && pageKey(abs);
    if (!key || seen.has(key)) continue;
    seen.add(key); queue.push(key); urlOf.set(key, (orig?.[l] || abs).split('#')[0]);
    if (names?.[l]) nameOf.set(key, names[l]);
  }
};
const listed = () => pages.map(({ links, fonts, names, orig, ...p }) => ({ ...p, name: nameOf.get(p.key) || null, path: localPath(p.key) }));
// While the copy is still going, what there is so far: the first pages can be looked at already.
let noting = Promise.resolve();
const notePartial = () => { noting = noting.then(() => writeFile(path.join(out, 'pages.partial.json'), JSON.stringify({ url: start.href, host, partial: true, found: Math.min(queue.length, maxPages), pages: listed() }))).catch(() => {}); };
// A page is copied within a time limit. Too slow to try out (a very long page, a busy machine, a page
// whose own script spins): copied as it stands instead of left out, so it and the pages only it links to are still there.
const LIMIT = 75000 + (interact ? interactMs + 15000 : 0);
async function copyWithin(key, whole) {
  let timer;
  const within = (job, ms) => Promise.race([job, new Promise((res) => { timer = setTimeout(() => res({ key, url: urlOf.get(key), error: 'timed out' }), ms); })]).finally(() => clearTimeout(timer));
  let r = await within(copyBoth(urlOf.get(key), key, whole), LIMIT);
  if (r.error === 'timed out' && interact) { console.log(`  ${key} too slow to try out; copying it as it stands`); r = await within(copyBoth(urlOf.get(key), key, whole, false), 75000); }
  return r;
}
async function worker() {
  for (;;) {
    if (cursor >= queue.length || cursor >= maxPages) { if (!active) return; await new Promise((r) => setTimeout(r, 100)); continue; }
    const whole = cursor < 8;
    const key = queue[cursor++];
    active++;
    try {
      const r = await copyWithin(key, whole);
      pages.push(r);
      if (r.links && !onlyPages) enqueue(r.links, r.url, r.names, r.orig);
      notePartial();
      console.log(`  [${pages.length}/${Math.min(queue.length, maxPages)}] ${r.error ? 'ERR ' + r.error : r.skipped ? 'skip ' + r.skipped : `${r.status} ${(r.bytes / 1024).toFixed(0)}k`} ${(((r.ms || 0)) / 1000).toFixed(1)}s ${key}`);
    } finally { active--; }
  }
}
// The first page alone, since every other address comes from it.
{
  let first = await copyWithin('/', true);
  // A refusal (the site answering "too many visits", or with something that is not a page) is a failure too.
  const refused = (r) => { if (r.skipped && !r.error) r.error = /^status/.test(r.skipped) ? `the site answered with ${r.skipped}` : 'the address is not a web page'; return r; };
  refused(first);
  if (first.error) { console.log(`  first page failed (${first.error}), trying again`); await new Promise((r) => setTimeout(r, 4000)); first = refused(await copyWithin('/', true)); }
  if (first.error) { console.error(`Could not load ${start.href}: ${first.error}. The site may be down or limiting visits; try again in a few minutes.`); process.exit(2); }
  cursor = 1;
  pages.push(first);
  // A home page that lives at another address (/home) is the same page: do not copy it twice.
  if (first.finalKey && first.finalKey !== '/') seen.add(first.finalKey);
  if (onlyPages) for (const p of onlyPages) { const k = pageKey(new URL(p, start).href); if (k && !seen.has(k)) { seen.add(k); queue.push(k); urlOf.set(k, new URL(p, start).href); } }
  else enqueue(first.links, first.url, first.names, first.orig);
  notePartial();
  console.log(`  [1/${Math.min(queue.length, maxPages)}] ${first.status} ${(first.bytes / 1024).toFixed(0)}k ${(first.ms / 1000).toFixed(1)}s /`);
}
await Promise.all(Array.from({ length: concurrency }, worker));
await noting;
await Promise.race([browser.close(), new Promise((r) => setTimeout(r, 3000))]);

// A home page that also answers at another address (/home): that address shows the same page.
{
  const first = pages[0];
  if (first?.finalKey && first.finalKey !== '/') {
    const dir = path.join(dist, first.finalKey.slice(1));
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, 'index.html'), await readFile(path.join(dist, 'index.html')));
    if (first.phone) { const pd = path.join(dist, '_phone', first.finalKey.slice(1)); await mkdir(pd, { recursive: true }); await writeFile(path.join(pd, 'index.html'), await readFile(path.join(dist, '_phone', 'index.html'))); }
  }
}
// A link to a page that was not copied (a shop cart, a login, a page past the limit, one that
// failed) goes to the original site rather than nowhere.
if (!onlyPages) {
  const have = new Set(pages.filter((p) => p.bytes).flatMap((p) => [p.key, p.finalKey].filter(Boolean)));
  const walk = async (d) => {
    for (const e of await readdir(d, { withFileTypes: true })) {
      if (e.name === '_portable') continue;
      const f = path.join(d, e.name);
      if (e.isDirectory()) { await walk(f); continue; }
      if (e.name !== 'index.html') continue;
      const before = await readFile(f, 'utf8');
      const after = before.replace(/(\shref=")(\/[^"#?]*)([^"]*")/g, (m, a, p, c) => {
        if (p.startsWith('/_portable/')) return m;
        let key; try { key = decodeURIComponent(p).replace(/\/+$/, '') || '/'; } catch { return m; }
        return have.has(key) ? m : a + start.origin + p + c;
      });
      if (after !== before) await writeFile(f, after);
    }
  };
  await walk(dist);
}
// Stylesheets and fonts come home, so the copy does not lean on the original host for its look.
let assets = null;
if (!args.includes('--no-assets')) {
  const ta = Date.now();
  if (process.env.PT_DEBUG) console.log('  typefaces used:', [...new Set(pages.flatMap((p) => p.fonts || []))].join(', '));
  assets = await Promise.race([localise(dist, start.href, new Set(pages.flatMap((p) => p.fonts || []))), new Promise((r) => setTimeout(() => r(null), 60000))]).catch(() => null);
  if (assets) console.log(`  styles and fonts: ${assets.css} stylesheets, ${assets.fonts} fonts${assets.failed ? `, ${assets.failed} could not be fetched` : ''} (${((Date.now() - ta) / 1000).toFixed(1)}s)`);
}
const ok = pages.filter((p) => p.bytes);
await writeFile(path.join(out, 'pages.json'), JSON.stringify({ url: start.href, host, seconds: Math.round((Date.now() - t0) / 100) / 10, notCopied: queue.slice(maxPages), pages: listed() }, null, 1));
await rm(path.join(out, 'pages.partial.json'), { force: true });
console.log(`copied ${ok.length} pages in ${((Date.now() - t0) / 1000).toFixed(1)}s -> ${dist}`);
process.exit(0);
