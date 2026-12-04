#!/usr/bin/env node
// Checks a "live" copy (made by clone-live.mjs) the hard way: the copy is
// served from a throwaway static server on this machine, and every request to
// anywhere else is refused, so nothing can quietly load from the original.
//
//   node src/clone-live-check.mjs <out dir> [--pages 12] [--probe-pages 4] [--no-original]
//
// For each page, at desktop and phone width, it records what the copy asked
// for and could not have (by host and kind), errors the page threw, how alike
// its first screen is to the picture of the original taken during the copy,
// and whether clicking things still does something (the same clicks are made
// on the original, so a click that does nothing there is not held against the
// copy). Writes <out>/clone/live-check.json with a verdict { ok, reasons }.
// The caller uses the verdict to keep the live copy or fall back to the
// static copier, so it errs on the side of saying no.

import { chromium } from 'playwright';
import sharp from 'sharp';
import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';
export const UA_PHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
export const VIEW = { width: 1440, height: 900 };
export const PHONE = { width: 390, height: 844 };
// Counters, trackers and adverts: never copied, and never asked for by the copy. (clone.mjs keeps a
// looser list; here each name is tied to its own hosts or to a telltale path, because in a live
// copy a match is dropped altogether, and a designer's picture called tiktok-campaign.jpg must not be.)
export const NOISE = new RegExp('^(?:https?:)?//[^/?#]*(?:' + [
  'google-analytics\\.com', 'googletagmanager\\.com', 'doubleclick\\.net', 'googlesyndication\\.com', 'googleadservices\\.com', 'googleoptimize\\.com', 'adservice\\.google\\.',
  'facebook\\.net', 'hotjar\\.(?:com|io)', 'segment\\.(?:io|com)', 'sentry\\.io', 'sentry-cdn\\.com', 'newrelic\\.com', 'nr-data\\.net', 'clarity\\.ms', 'mixpanel\\.com',
  'intercom\\.io', 'intercomcdn\\.com', 'klaviyo\\.com', 'frog\\.wix\\.com', 'bi\\.wix\\.com', 'panorama\\.wixapps\\.net', 'events\\.framer\\.com', 'stats\\.wp\\.com', 'pixel\\.wp\\.com',
  'ct\\.pinterest\\.com', 'analytics\\.tiktok\\.com', 'bugsnag\\.com', 'fullstory\\.com', 'optimizely\\.com', 'mc\\.yandex\\.ru', 'vercel-scripts\\.com', 'vercel-insights\\.com', 'vercel-analytics\\.com',
  'plausible\\.io', 'umami\\.is', 'goatcounter\\.com', 'gc\\.zgo\\.at', 'simpleanalytics(?:cdn)?\\.com', 'statcounter\\.com', 'matomo\\.cloud', 'usefathom\\.com', 'posthog\\.com', 'amplitude\\.com',
  'heapanalytics\\.com', 'heap\\.io', 'cloudflareinsights\\.com', 'mouseflow\\.com', 'logrocket\\.(?:com|io)', 'lr-ingest\\.(?:com|io)', 'datadoghq\\.com', 'snap\\.licdn\\.com', 'ads\\.linkedin\\.com',
  'analytics\\.twitter\\.com', 'ads-twitter\\.com', 'bat\\.bing\\.com', 'counter\\.dev', 'pirsch\\.io', 'splitbee\\.io', 'tinybird\\.co', 'analytics\\.ahrefs\\.com', 'scorecardresearch\\.com',
  'quantserve\\.com', 'crazyegg\\.com', 'luckyorange\\.com', 'smartlook\\.com', 'getclicky\\.com', 'gaug\\.es', 'p\\.typekit\\.net',
].join('|') + ')(?:[:/?#]|$)|facebook\\.com/tr[/?]|pinterest\\.com/ct[/?.]|/cdn-cgi/(?:rum|zaraz|challenge-platform|beacon)|/_vercel/(?:insights|speed-insights)/|/gtag/js|/gtm\\.js|/(?:ga|analytics|umami|matomo|piwik|plausible[\\w.-]*|fathom|script\\.tagged-events)\\.js(?:[?#]|$)|/(?:matomo|piwik)\\.php', 'i');

// The name of the folder a page's pictures are kept in (the same names clone.mjs uses).
export const shotName = (key) => (key === '/' ? 'home' : key.slice(1).replace(/\//g, '--'));

const TYPES = { '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml', '.map': 'application/json', '.wasm': 'application/wasm', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.avif': 'image/avif', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.bmp': 'image/bmp', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf', '.eot': 'application/vnd.ms-fontobject', '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.ogv': 'video/ogg', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.pdf': 'application/pdf', '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.webmanifest': 'application/manifest+json', '.vtt': 'text/vtt' };

// The plainest static host there is: a file is served if it exists, a folder serves its
// index.html, a query string is ignored, and nothing else is ever rewritten. `slash: true`
// answers a folder asked for without its closing slash with a redirect, as many hosts do.
export function serve(dir, { slash = false } = {}) {
  const server = createServer(async (req, res) => {
    let p;
    try { p = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { res.writeHead(400); return res.end(); }
    let f = path.join(dir, p);
    if (!f.startsWith(dir)) { res.writeHead(403); return res.end(); }
    let st;
    try {
      st = await stat(f);
      if (st.isDirectory()) {
        if (slash && !p.endsWith('/')) { res.writeHead(308, { location: encodeURI(p) + '/' + (new URL(req.url, 'http://x').search || '') }); return res.end(); }
        f = path.join(f, 'index.html'); st = await stat(f);
      }
    } catch { res.writeHead(404, { 'content-type': 'text/plain' }); return res.end('not found'); }
    const head = { 'content-type': TYPES[path.extname(f).toLowerCase()] || 'application/octet-stream', 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
    // Films ask for a piece at a time.
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (range && st.size) {
      const from = range[1] ? Number(range[1]) : Math.max(0, st.size - Number(range[2]));
      const to = range[1] && range[2] ? Math.min(Number(range[2]), st.size - 1) : st.size - 1;
      if (from > to || from >= st.size) { res.writeHead(416, { 'content-range': `bytes */${st.size}` }); return res.end(); }
      res.writeHead(206, { ...head, 'content-range': `bytes ${from}-${to}/${st.size}`, 'content-length': to - from + 1 });
      if (req.method === 'HEAD') return res.end();
      return createReadStream(f, { start: from, end: to }).pipe(res);
    }
    res.writeHead(200, { ...head, 'content-length': st.size });
    if (req.method === 'HEAD') return res.end();
    createReadStream(f).pipe(res);
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((d) => { server.closeAllConnections?.(); server.close(() => d()); }) })));
}

// How alike two pictures are, 0-100 (the measure clone-audit.mjs uses). Both are laid on the same
// canvas (the taller one's size) first, so a page that came out shorter loses points for what is missing.
export async function alike(a, b) {
  const [ma, mb] = await Promise.all([sharp(a).metadata(), sharp(b).metadata()]);
  const w = 300, h = Math.max(60, Math.round((Math.max(ma.height / ma.width, mb.height / mb.width)) * w));
  const small = async (f, m) => sharp({ create: { width: w, height: h, channels: 3, background: '#808080' } })
    .composite([{ input: await sharp(f).resize(w, Math.min(h, Math.max(1, Math.round((m.height / m.width) * w))), { fit: 'fill' }).toBuffer(), left: 0, top: 0 }]).greyscale().blur(1.1).raw().toBuffer();
  const [x, y] = await Promise.all([small(a, ma), small(b, mb)]);
  let d = 0;
  for (let i = 0; i < x.length; i++) d += Math.abs(x[i] - y[i]);
  return Math.round((1 - d / x.length / 255) * 1000) / 10;
}

// ---------- in the page ----------
// Every box on the page that scrolls by itself (the window apart), biggest first.
export function scrollBoxes() {
  const out = [];
  for (const el of document.querySelectorAll('body, body *')) {
    if (el.clientHeight < 120 || el.clientWidth < 120) continue;
    const dy = el.scrollHeight - el.clientHeight, dx = el.scrollWidth - el.clientWidth;
    if (dy < 40 && dx < 40) continue;
    const cs = getComputedStyle(el);
    const y = dy >= 40 && /auto|scroll/.test(cs.overflowY), x = dx >= 40 && /auto|scroll/.test(cs.overflowX);
    if (!y && !x) continue;
    // The body scrolling as the window does is the window, not a box of its own.
    if (el === document.body && document.documentElement.scrollHeight > innerHeight + 40 && cs.overflowY !== 'scroll') continue;
    out.push({ el, y, x, area: el.clientHeight * el.clientWidth, snap: cs.scrollSnapType });
  }
  return out.sort((a, b) => b.area - a.area).slice(0, 8);
}

// The things on a page a visitor can press that are not plain links to another page: buttons,
// tabs, anything showing a hand cursor. Each comes with a way to find it again (`sel`), and a
// `kind` shared by things that are alike (the thumbnails of one grid).
export function clickables({ host, max = 400 } = {}) {
  const bare = (h) => h.replace(/^www\./, '').toLowerCase();
  const site = host || bare(location.host);
  const selOf = (el) => {
    const parts = [];
    for (let e = el; e && e !== document.body && e.nodeType === 1; e = e.parentElement) {
      if (e.id && /^[A-Za-z][\w-]*$/.test(e.id) && document.querySelectorAll('#' + e.id).length === 1) { parts.unshift('#' + e.id); return parts.join('>'); }
      let i = 1; for (let s = e.previousElementSibling; s; s = s.previousElementSibling) i++;
      parts.unshift(`${e.localName.includes(':') ? '*' : e.localName}:nth-child(${i})`);
    }
    return 'body>' + parts.join('>');
  };
  const cls = (e) => (typeof e.className === 'string' ? e.className : e.getAttribute('class') || '').split(/\s+/).filter((c) => c && !/active|current|selected|open|hover|focus|visible|show|\d{3,}/i.test(c)).slice(0, 3).sort().join('.');
  const list = [], links = [];
  const seen = new Set();
  const all = document.querySelectorAll('body *');
  for (let i = 0; i < all.length && i < 12000 && list.length < max; i++) {
    const el = all[i];
    const tag = el.tagName;
    if (/^(SCRIPT|STYLE|LINK|META|NOSCRIPT|BR|HR|HTML|HEAD|IFRAME|SELECT|TEXTAREA|OPTION|PATH|G|DEFS)$/i.test(tag)) continue;
    const a = el.closest('a[href]');
    let href = a ? a.getAttribute('href') || '' : '';
    let realLink = false;
    if (a && href && !/^(#|javascript:)/i.test(href)) realLink = true;
    if (realLink) {
      if (el !== a) continue;
      let u; try { u = new URL(href, location.href); } catch { continue; }
      // A link to another part of this very page behaves like a button.
      const samePage = u.hash && u.origin === location.origin && u.pathname === location.pathname && u.search === location.search;
      if (!samePage) {
        if (/^https?:$/.test(u.protocol) && bare(u.host) === site && !a.hasAttribute('download') && !/\.(jpe?g|png|gif|webp|avif|svg|pdf|zip|mp4|mov|mp3|wav|css|js|json|xml|ico|woff2?|ttf|otf|docx?|xlsx?)$/i.test(u.pathname)) {
          const r = a.getBoundingClientRect();
          if (r.width > 3 && r.height > 3) links.push({ sel: selOf(a), href: u.href, text: (a.innerText || a.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim().slice(0, 48) });
        }
        continue;
      }
    }
    if (tag === 'INPUT' && !/^(button|checkbox|radio)$/i.test(el.type)) continue;
    if ((tag === 'BUTTON' || tag === 'INPUT') && /submit/i.test(el.type) && el.closest('form')) continue;
    const cs = getComputedStyle(el);
    const role = el.getAttribute('role') || '';
    let is = tag === 'BUTTON' || tag === 'SUMMARY' || tag === 'A' || tag === 'INPUT' || /^(button|tab|switch|menuitem|option|radio|checkbox)$/.test(role) || el.hasAttribute('onclick');
    if (!is && cs.cursor === 'pointer') { const p = el.parentElement; is = !p || getComputedStyle(p).cursor !== 'pointer'; }
    // A word that asks to be pressed, on a site that did not bother with the hand cursor.
    if (!is && el.children.length === 0) { const t = (el.textContent || '').trim(); is = t.length <= 24 && /^(start|enter|begin|play|open|continue|skip( intro)?|menu|close|next|prev(ious)?|more|show more|load more|view more|read more|click( here| to \w+)?|tap( here| to \w+)?|explore)$/i.test(t) && getComputedStyle(el.parentElement).cursor !== 'pointer'; }
    if (!is) continue;
    if (cs.visibility === 'hidden' || cs.display === 'none' || cs.pointerEvents === 'none' || parseFloat(cs.opacity) < 0.02) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 6 || r.height < 6) continue;
    // A label wrapped round the button it belongs to: one of the two is enough.
    if ([...seen].some((s) => s.contains(el)) && tag !== 'BUTTON') continue;
    seen.add(el);
    const img = el.tagName === 'IMG' ? el : el.querySelector('img');
    const text = (el.innerText || el.getAttribute('aria-label') || el.getAttribute('title') || (img && (img.alt || (img.currentSrc || '').split('/').pop())) || '').replace(/\s+/g, ' ').trim().slice(0, 48);
    const p = el.parentElement;
    list.push({ sel: selOf(el), kind: `${tag.toLowerCase()}.${cls(el)}<${p ? p.tagName.toLowerCase() + '.' + cls(p) : ''}`, text, top: Math.round(r.top + scrollY), inView: r.top < innerHeight && r.bottom > 0 && r.left < innerWidth && r.right > 0, fixed: cs.position === 'fixed' });
  }
  return { list, links };
}

// A number that changes when the page a visitor sees changes: used to tell whether a click did anything.
export function pageSignature() {
  let n = 0, shown = 0, h = 0;
  const add = (s) => { for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) | 0; };
  for (const el of document.querySelectorAll('body *')) {
    n++;
    if (n > 6000) break;
    const c = el.getAttribute('class'); if (c) add(c);
    const s = el.getAttribute('style'); if (s) add(s.replace(/[\d.]+/g, (m) => String(Math.round(parseFloat(m) / 8))));
    if (el.tagName === 'IMG') add(el.currentSrc || '');
    if (el.hasAttribute('open') || el.getAttribute('aria-expanded') === 'true' || el.getAttribute('aria-hidden') === 'false') shown++;
  }
  return [n, (document.body?.innerText || '').length, shown, h, location.pathname + location.hash, Math.round(scrollY / 8), ...[...document.querySelectorAll('body *')].slice(0, 4000).filter((e) => e.scrollTop > 8 || e.scrollLeft > 8).map((e) => Math.round(e.scrollTop / 8) + ':' + Math.round(e.scrollLeft / 8))].join('|');
}

// ---------- driving a page ----------
// Wait for a page to finish arriving, scroll it (and any box that scrolls by itself) to the end so
// everything that loads late has loaded, and come back to the top. Used on the original while
// copying and on the copy while checking, so the two are photographed after the same treatment.
export async function calm(page, { budget = 14000 } = {}) {
  const t0 = Date.now();
  const left = () => budget - (Date.now() - t0);
  let last = -1;
  for (let i = 0, stable = 0; i < 28 && stable < 3 && left() > 0; i++) {
    await page.waitForTimeout(250);
    const n = await page.evaluate(() => (document.body?.innerText || '').length + document.querySelectorAll('*').length).catch(() => 0);
    stable = n === last && n > 0 ? stable + 1 : 0;
    last = n;
  }
  // A page still showing its opening animation is nearly empty: give the real page a while to appear.
  const size = () => page.evaluate(() => [document.querySelectorAll('body *').length, (document.body?.innerText || '').trim().length]).catch(() => [0, 0]);
  let [els, text] = await size();
  for (let i = 0; i < 24 && (els < 120 || text < 80); i++) {
    await page.waitForTimeout(250);
    const [e2, t2] = await size();
    if (e2 > els * 1.5 + 20 || t2 > text * 2 + 100) {
      for (let j = 0, stable = 0, was = -1; j < 12 && stable < 3; j++) { await page.waitForTimeout(250); const [a, b] = await size(); stable = a + b === was ? stable + 1 : 0; was = a + b; }
      break;
    }
  }
  const vh = page.viewportSize().height;
  const tall = () => page.evaluate(() => Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight || 0)).catch(() => 0);
  let height = Math.min(await tall(), 60000);
  const most = Math.min(60000, height + 20 * vh);
  let spare = 4000; // how long, in all, pictures may be waited on while scrolling
  for (let y = 0; y < height && left() > 0; y += vh, height = Math.max(height, Math.min(await tall(), most))) {
    await page.evaluate((yy) => window.scrollTo(0, yy), y).catch(() => {});
    await page.waitForTimeout(90);
    if (spare > 0) spare -= await page.evaluate((most) => new Promise((done) => {
      const t0 = Date.now();
      const tick = () => {
        const waiting = [...document.images].some((i) => { if (i.complete) return false; const r = i.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight && r.width > 2; });
        if (!waiting || Date.now() - t0 > most) done(Date.now() - t0); else setTimeout(tick, 60);
      };
      tick();
    }), Math.min(500, spare)).catch(() => 0);
  }
  // Boxes that scroll inside the page: down (and across) each, a screen at a time, and back.
  await page.evaluate(async ({ fn, ms }) => {
    const boxes = new Function('return (' + fn + ')()')();
    const t0 = Date.now();
    const nap = (n) => new Promise((r) => setTimeout(r, n));
    for (const b of boxes) {
      const el = b.el, was = getComputedStyle(el).scrollBehavior;
      el.style.scrollBehavior = 'auto';
      if (b.y) for (let y = 0, i = 0; i < 60 && Date.now() - t0 < ms; i++, y += el.clientHeight) { el.scrollTop = y; await nap(110); if (y >= el.scrollHeight - el.clientHeight) break; }
      if (b.x) for (let x = 0, i = 0; i < 40 && Date.now() - t0 < ms; i++, x += el.clientWidth) { el.scrollLeft = x; await nap(110); if (x >= el.scrollWidth - el.clientWidth) break; }
      el.scrollTop = 0; el.scrollLeft = 0;
      el.style.scrollBehavior = was === 'auto' ? '' : was;
    }
  }, { fn: scrollBoxes.toString(), ms: Math.max(1500, Math.min(6000, left())) }).catch(() => {});
  await page.evaluate(() => window.scrollTo(0, 0)).catch(() => {});
  await page.evaluate(() => Promise.race([
    Promise.all([document.fonts?.ready, ...[...document.images].filter((i) => i.getBoundingClientRect().top < innerHeight * 2 && !i.complete).map((i) => new Promise((r) => { i.addEventListener('load', r); i.addEventListener('error', r); }))]),
    new Promise((r) => setTimeout(r, 4000)),
  ])).catch(() => {});
  await page.waitForLoadState('networkidle', { timeout: 2500 }).catch(() => {});
  await page.waitForTimeout(500);
  // Something still moving on the first screen (an opening animation, a fade): wait for it to come to rest, though not for ever.
  let before = await page.screenshot({ type: 'jpeg', quality: 50, scale: 'css' }).catch(() => null);
  for (let i = 0; i < 8 && before; i++) {
    await page.waitForTimeout(450);
    const now = await page.screenshot({ type: 'jpeg', quality: 50, scale: 'css' }).catch(() => null);
    if (!now || (await alike(before, now).catch(() => 100)) >= 99.9) break;
    before = now;
  }
}

// A picture of the first screen with films held at their first frame, so that the original and
// the copy are not caught at different moments of the same film. The films then play on.
export async function stillShot(page, opts = {}) {
  await page.evaluate(async () => {
    const vs = [...document.querySelectorAll('video')].filter((v) => !v.paused && v.readyState >= 1);
    window.__ptFilms = vs;
    await Promise.all(vs.map((v) => new Promise((done) => { v.pause(); const t = setTimeout(done, 1200); v.addEventListener('seeked', () => { clearTimeout(t); done(); }, { once: true }); try { v.currentTime = 0; } catch { done(); } })));
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  }).catch(() => {});
  const buf = await page.screenshot({ type: 'jpeg', quality: 72, ...opts }).catch(() => null);
  await page.evaluate(() => { for (const v of window.__ptFilms || []) v.play().catch(() => {}); delete window.__ptFilms; }).catch(() => {});
  return buf;
}

// How the page scrolls: how tall it is, and the boxes that scroll by themselves.
const scrollFacts = (page) => page.evaluate((fn) => {
  const boxes = new Function('return (' + fn + ')()')();
  return { height: Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight || 0), boxes: boxes.map((b) => ({ tag: b.el.tagName.toLowerCase(), h: b.el.scrollHeight, w: b.el.scrollWidth, snap: b.snap && b.snap !== 'none' ? b.snap : '' })) };
}, scrollBoxes.toString()).catch(() => null);

const tidy = (m) => String(m).split('\n')[0].replace(/https?:\/\/[^\s)'"]+/g, '<url>').replace(/\d+/g, '#').slice(0, 200);
const kindOf = (t) => (t === 'stylesheet' || t === 'script' || t === 'font' || t === 'image' || t === 'media' ? t : t === 'fetch' || t === 'xhr' ? 'data' : t === 'document' ? 'page' : 'other');

// Press one thing and say whether the page looked or was any different afterwards.
async function press(page, sel, phone) {
  const at = await page.evaluate((s) => {
    const el = document.querySelector(s);
    if (!el) return null;
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    const r = el.getBoundingClientRect();
    return { x: Math.min(innerWidth - 2, Math.max(1, r.left + r.width / 2)), y: Math.min(innerHeight - 2, Math.max(1, r.top + r.height / 2)) };
  }, sel).catch(() => null);
  if (!at) return { found: false };
  await page.waitForTimeout(250);
  const sig0 = await page.evaluate(pageSignature).catch(() => '');
  const shot0 = await page.screenshot({ type: 'jpeg', quality: 70 }).catch(() => null);
  if (phone) await page.touchscreen.tap(at.x, at.y).catch(() => {});
  else { await page.mouse.move(at.x, at.y).catch(() => {}); await page.waitForTimeout(120); await page.mouse.click(at.x, at.y).catch(() => {}); }
  await page.waitForTimeout(1100);
  const sig1 = await page.evaluate(pageSignature).catch(() => '');
  const shot1 = await page.screenshot({ type: 'jpeg', quality: 70 }).catch(() => null);
  const same = shot0 && shot1 ? await alike(shot0, shot1).catch(() => 100) : 100;
  return { found: true, changed: sig0 !== sig1 || same < 99.6, shot: shot1 };
}

// ---------- the check ----------
export async function checkLive({ out, pages: maxPages = 12, probePages = 4, original = true, log = console.log, browser: given } = {}) {
  const dir = path.join(path.resolve(out), 'clone');
  const dist = path.join(dir, 'dist');
  const info = JSON.parse(await readFile(path.join(dir, 'pages.json'), 'utf8'));
  const live = JSON.parse(await readFile(path.join(dir, 'live.json'), 'utf8').catch(() => '{}'));
  const brokenThere = new Set(live.broken || []);
  const errorsThere = live.errors || {};
  const ok = info.pages.filter((p) => p.bytes);
  // Every page of a small site; of a large one the first few and an even spread of the rest.
  const step = Math.max(1, Math.ceil((ok.length - 3) / Math.max(1, maxPages - 3)));
  const picks = ok.filter((_, i) => i < 3 || (i - 3) % step === 0).slice(0, maxPages);
  const shots = path.join(dir, 'check');
  const srv = await serve(dist);
  const browser = given || await chromium.launch();
  const t0 = Date.now();
  const rows = [];
  const bare = (h) => h.replace(/^www\./, '').toLowerCase();

  // One look at one page of the copy, cut off from everything but the local server.
  async function look(p, phone, { probe = false } = {}) {
    const row = { page: p.key, width: phone ? PHONE.width : VIEW.width, loaded: false, likeness: null, blocked: {}, missing: [], errors: [], console: [] };
    const context = await browser.newContext({ viewport: phone ? PHONE : VIEW, deviceScaleFactor: phone ? 2 : 1, isMobile: phone, hasTouch: phone, userAgent: phone ? UA_PHONE : UA, serviceWorkers: 'block' });
    const needed = []; // what the first screen asked for and did not get
    let phase = 'load';
    await context.route('**/*', (route) => {
      const req = route.request();
      const u = req.url();
      if (u.startsWith(srv.url + '/') || u === srv.url) return route.continue();
      let h = '?'; try { h = new URL(u).host; } catch {}
      // What an embedded player (a film from a video site) asks for inside its own frame is the player's business.
      let framed = false; try { framed = req.frame() !== req.frame().page().mainFrame() && req.resourceType() !== 'document'; } catch {}
      const kind = NOISE.test(u) ? 'tracking' : framed ? 'embed' : req.resourceType() === 'document' && req.isNavigationRequest() && (() => { try { return req.frame().parentFrame() != null; } catch { return false; } })() ? 'embed' : kindOf(req.resourceType());
      const g = (row.blocked[h] = row.blocked[h] || {});
      g[kind] = (g[kind] || 0) + 1;
      // Something the original site itself fails to load is not the copy's failing.
      if (/^(script|stylesheet|font|image|media|data)$/.test(kind) && !brokenThere.has(u.split('#')[0])) needed.push({ url: u.slice(0, 300), kind, phase });
      return route.abort('blockedbyclient');
    });
    const page = await context.newPage();
    page.on('response', (res) => {
      if (res.status() < 400 || !res.url().startsWith(srv.url)) return;
      const u = res.url().slice(srv.url.length);
      if (/^\/_portable\/(edits\.json|x\/missing)/.test(u) || u === '/favicon.ico') return;
      const kind = kindOf(res.request().resourceType());
      let orig = u; try { orig = new URL(u, info.url).href; } catch {}
      // Something the original site itself fails to serve is not the copy's failing.
      if (brokenThere.has(orig) || brokenThere.has(orig.split('?')[0])) return;
      row.missing.push({ path: u.slice(0, 300), kind, phase });
    });
    page.on('pageerror', (e) => row.errors.push({ message: tidy(e.message), phase }));
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|net::ERR_/.test(m.text())) row.console.push(tidy(m.text())); });
    try {
      const res = await page.goto(srv.url + p.path, { waitUntil: 'commit', timeout: 30000 });
      await page.waitForLoadState('domcontentloaded', { timeout: 20000 }).catch(() => {});
      row.loaded = !!res && res.status() < 400;
      await calm(page);
      const sd = path.join(shots, shotName(p.key));
      await mkdir(sd, { recursive: true });
      const mine = path.join(sd, phone ? 'fold-phone.jpg' : 'fold.jpg');
      const theirs = path.join(dir, 'original', shotName(p.key), phone ? 'fold-phone.jpg' : 'fold.jpg');
      await writeFile(mine, await stillShot(page));
      row.likeness = await alike(theirs, mine).catch(() => null);
      // Pages that move (a slideshow, a film) may simply have been caught at another moment.
      for (let i = 0; i < 2 && row.likeness != null && row.likeness < 95; i++) {
        await page.waitForTimeout(1500);
        const again = await stillShot(page);
        const s = await alike(theirs, again).catch(() => null);
        if (s > row.likeness) { row.likeness = s; await writeFile(mine, again); }
      }
      row.scroll = await scrollFacts(page);
      row.text = await page.evaluate(() => (document.body?.innerText || '').replace(/\s+/g, ' ').trim().length).catch(() => null);
      row.canvas = await page.evaluate(() => [...document.querySelectorAll('canvas')].some((c) => { const r = c.getBoundingClientRect(); return r.width * r.height > innerWidth * innerHeight * 0.5; })).catch(() => false);
      phase = 'after';
      if (probe) row.probe = await probeBoth(p, page, phone);
    } catch (e) { row.error = String(e.message || e).split('\n')[0]; }
    row.needed = needed.filter((n) => n.phase === 'load').slice(0, 30);
    row.neededLater = needed.filter((n) => n.phase !== 'load').slice(0, 30);
    row.missing = row.missing.slice(0, 40);
    row.console = [...new Set(row.console)].slice(0, 12);
    await context.close().catch(() => {});
    return row;
  }

  // The original, live, beside the copy: the same things pressed on both.
  async function probeBoth(p, copy, phone) {
    const context = await browser.newContext({ viewport: phone ? PHONE : VIEW, deviceScaleFactor: phone ? 2 : 1, isMobile: phone, hasTouch: phone, userAgent: phone ? UA_PHONE : UA, serviceWorkers: 'block' });
    await context.route('**/*', (route) => (NOISE.test(route.request().url()) ? route.abort() : route.continue()));
    await context.addInitScript(() => { window.open = () => null; });
    const orig = await context.newPage();
    const errors = [];
    orig.on('pageerror', (e) => errors.push(tidy(e.message)));
    const result = { original: {}, clicks: [] };
    try {
      const res = await orig.goto(p.url, { waitUntil: 'commit', timeout: 30000 });
      await orig.waitForLoadState('domcontentloaded', { timeout: 20000 }).catch(() => {});
      if (!res || res.status() >= 400) throw new Error('the original answered ' + (res ? res.status() : 'nothing'));
      await calm(orig);
      result.original.scroll = await scrollFacts(orig);
      result.original.text = await orig.evaluate(() => (document.body?.innerText || '').replace(/\s+/g, ' ').trim().length).catch(() => null);
      // A second picture of the original, now: if it does not match the first, the page changes by itself.
      const theirs = path.join(dir, 'original', shotName(p.key), phone ? 'fold-phone.jpg' : 'fold.jpg');
      result.original.selfLikeness = await alike(theirs, await stillShot(orig)).catch(() => null);
      const found = await orig.evaluate(clickables, { host: bare(new URL(p.url).host), max: 200 }).catch(() => ({ list: [] }));
      // One of each kind of thing, those on the first screen first.
      const kinds = new Set(), todo = [];
      for (const c of [...found.list.filter((c) => c.inView), ...found.list.filter((c) => !c.inView)]) { if (kinds.has(c.kind)) continue; kinds.add(c.kind); todo.push(c); if (todo.length >= 5) break; }
      const sd = path.join(shots, shotName(p.key));
      let n = 0;
      for (const c of todo) {
        const a = await press(orig, c.sel, phone);
        if (!a.found) continue;
        const b = await press(copy, c.sel, phone);
        const click = { what: c.text || c.kind, sel: c.sel, original: a.changed, copy: b.found ? b.changed : null, found: b.found };
        if (a.shot && b.shot) {
          click.likeness = await alike(a.shot, b.shot).catch(() => null);
          if (!phone) { await writeFile(path.join(sd, `click-${n}-original.jpg`), a.shot); await writeFile(path.join(sd, `click-${n}-copy.jpg`), b.shot); }
        }
        n++;
        result.clicks.push(click);
        // Each press starts from the page as it first was.
        for (const [pg, u] of [[orig, p.url], [copy, srv.url + p.path]]) { await pg.goto(u, { waitUntil: 'load', timeout: 30000 }).catch(() => {}); await pg.waitForTimeout(900); }
      }
    } catch (e) { result.error = String(e.message || e).split('\n')[0]; }
    result.original.errors = [...new Set(errors)];
    await context.close().catch(() => {});
    return result;
  }

  let done = 0;
  const jobs = picks.flatMap((p, i) => [[p, false, i < probePages && original], [p, true, i === 0 && original]]);
  await Promise.all(Array.from({ length: 3 }, async () => {
    while (jobs.length) {
      const [p, phone, probe] = jobs.shift();
      const row = await look(p, phone, { probe }).catch((e) => ({ page: p.key, width: phone ? PHONE.width : VIEW.width, loaded: false, error: String(e.message || e).split('\n')[0], blocked: {}, missing: [], errors: [], console: [], needed: [] }));
      rows.push(row);
      const lost = (row.needed?.length || 0) + row.missing.length;
      log(`  check [${++done}/${picks.length * 2}] ${String(row.width).padStart(4)} ${row.likeness ?? '-'} ${row.loaded ? '' : 'DID NOT LOAD '}${lost ? lost + ' not served, ' : ''}${row.errors.length ? row.errors.length + ' errors, ' : ''}${p.key}`);
    }
  }));
  if (!given) await browser.close().catch(() => {});
  await srv.close();
  rows.sort((a, b) => picks.findIndex((p) => p.key === a.page) - picks.findIndex((p) => p.key === b.page) || b.width - a.width);

  // ---------- the verdict ----------
  const reasons = [], notes = [];
  const errorKnown = (page, m) => (errorsThere[page] || []).includes(m) || rows.some((r) => r.page === page && r.probe?.original?.errors?.includes(m));
  const unlike = [];
  for (const r of rows) {
    const where = `${r.page} at ${r.width}`;
    if (!r.loaded || r.error) { reasons.push(`${where}: the page did not load${r.error ? ` (${r.error})` : ''}`); continue; }
    const self = rows.find((x) => x.page === r.page && x.width === r.width)?.probe?.original?.selfLikeness;
    if (r.likeness == null) reasons.push(`${where}: no picture of the original to compare with`);
    else if (r.likeness < 95) {
      // A page that does not look like itself from one visit to the next cannot be held to 95.
      if (self != null && self < 97 && r.likeness >= self - 2) notes.push(`${where}: likeness ${r.likeness}, but the original itself only scores ${self} against its earlier picture (it changes by itself)`);
      else unlike.push(r);
    }
    const need = [...(r.needed || []).filter((n) => /^(script|stylesheet|font|image)$/.test(n.kind)).map((n) => `${n.kind} ${n.url}`), ...r.missing.filter((m) => m.phase === 'load' && /^(script|stylesheet|font|image)$/.test(m.kind)).map((m) => `${m.kind} ${m.path} (no such file)`)];
    if (need.length) reasons.push(`${where}: ${need.length} thing${need.length > 1 ? 's' : ''} the page needs could not be served from the copy, e.g. ${need.slice(0, 3).join(', ')}`);
    // What a press asked for and did not get is a hole in the copy too.
    const later = r.missing.filter((m) => m.phase === 'after' && /^(script|stylesheet|font|image|media)$/.test(m.kind));
    if (later.length) reasons.push(`${where}: after pressing things, ${later.length} file${later.length > 1 ? 's' : ''} asked for ${later.length > 1 ? 'are' : 'is'} not in the copy, e.g. ${later[0].path}`);
    const data = [...(r.needed || []).filter((n) => /^(data|media)$/.test(n.kind)), ...r.missing.filter((m) => m.phase === 'load' && /^(data|media|page)$/.test(m.kind))];
    if (data.length) notes.push(`${where}: ${data.length} request${data.length > 1 ? 's' : ''} for data or film not served, e.g. ${data[0].url || data[0].path}`);
    let mine = [...new Set(r.errors.filter((e) => e.phase === 'load').map((e) => e.message))].filter((m) => !errorKnown(r.page, m));
    // Some scripts (visitor counters above all) refuse to run on a test address and say so by throwing: that is this check's doing.
    const testOnly = mine.filter((m) => /localhost|127\.0\.0\.1/i.test(m));
    if (testOnly.length) { notes.push(`${where}: an error only because the check runs on a local address: ${testOnly[0]}`); mine = mine.filter((m) => !testOnly.includes(m)); }
    if (mine.length) reasons.push(`${where}: the copy throws an error the original does not: ${mine.slice(0, 2).join(' | ')}`);
    for (const c of r.probe?.clicks || []) {
      if (c.original && c.copy === false) reasons.push(`${where}: pressing "${c.what}" changes the original but does nothing in the copy`);
      else if (c.original && !c.found) reasons.push(`${where}: "${c.what}" can be pressed on the original but is not there in the copy`);
      else if (c.original && c.likeness != null && c.likeness < 90) notes.push(`${where}: after pressing "${c.what}" the copy looks only ${c.likeness} like the original`);
    }
    if (r.probe?.error) notes.push(`${where}: the original could not be opened for comparison (${r.probe.error})`);
    const os = r.probe?.original?.scroll, cs = r.scroll;
    if (os && cs) {
      if (os.boxes.filter((b) => b.snap).length !== cs.boxes.filter((b) => b.snap).length) reasons.push(`${where}: the original has ${os.boxes.filter((b) => b.snap).length} snapping scroll box(es), the copy ${cs.boxes.filter((b) => b.snap).length}`);
      else if (Math.abs(os.height - cs.height) / Math.max(1, os.height) > 0.1) notes.push(`${where}: page height ${os.height} on the original, ${cs.height} in the copy`);
    }
    if (r.canvas) notes.push(`${where}: most of the page is drawn by script on a canvas; what happens inside it could not be pressed or compared`);
    const ot = r.probe?.original?.text;
    if (ot > 40 && r.text != null && Math.abs(ot - r.text) / ot > 0.2) reasons.push(`${where}: the copy shows ${r.text} characters of text, the original ${ot}`);
  }
  // "Nearly every page": one page in ten may fall short, never the home page.
  const allowed = Math.floor(picks.length / 10);
  const unlikePages = [...new Set(unlike.map((r) => r.page))];
  if (unlikePages.includes('/') || unlikePages.length > allowed) for (const r of unlike) reasons.push(`${r.page} at ${r.width}: first screen only ${r.likeness} like the original (95 needed)`);
  else for (const r of unlike) notes.push(`${r.page} at ${r.width}: first screen only ${r.likeness} like the original`);
  if (!rows.length) reasons.push('there were no pages to check');
  if (live.refused) reasons.push(`the site began refusing visits (it answered ${live.refused}) while it was being copied: the copy is incomplete`);
  if ((info.notCopied || []).length) notes.push(`${info.notCopied.length} page(s) or file(s) were not copied, e.g. ${info.notCopied[0]}`);
  // A frame filled from another address of the same site is part of the site, and the copy does not have it.
  for (const r of rows) for (const [h, kinds] of Object.entries(r.blocked)) if (kinds.embed && h.replace(/^www\./, '').toLowerCase().endsWith('.' + info.host)) reasons.push(`${r.page}: part of the page is a frame served from ${h}, which is the original's and not in the copy`);
  const blocked = {};
  for (const r of rows) for (const [h, kinds] of Object.entries(r.blocked)) for (const [k, n] of Object.entries(kinds)) { blocked[h] = blocked[h] || {}; blocked[h][k] = (blocked[h][k] || 0) + n; }
  const scores = (w) => rows.filter((r) => r.width === w && r.likeness != null).map((r) => r.likeness);
  const mean = (a) => (a.length ? Math.round((a.reduce((x, y) => x + y, 0) / a.length) * 10) / 10 : null);
  const result = {
    url: info.url, checked: new Date().toISOString(), seconds: Math.round((Date.now() - t0) / 100) / 10,
    verdict: { ok: reasons.length === 0, reasons: [...new Set(reasons)].slice(0, 40) },
    notes: [...new Set(notes)].slice(0, 40),
    summary: { pages: picks.length, of: ok.length, likeness: { desktop: mean(scores(VIEW.width)), phone: mean(scores(PHONE.width)), lowest: scores(VIEW.width).concat(scores(PHONE.width)).sort((a, b) => a - b)[0] ?? null }, blocked, embeds: Object.entries(blocked).filter(([, k]) => k.embed).map(([h]) => h), clicks: rows.flatMap((r) => r.probe?.clicks || []).length, clicksWorking: rows.flatMap((r) => r.probe?.clicks || []).filter((c) => c.original && c.copy).length, clicksOriginalChanged: rows.flatMap((r) => r.probe?.clicks || []).filter((c) => c.original).length },
    pages: rows,
  };
  await writeFile(path.join(dir, 'live-check.json'), JSON.stringify(result, null, 1));
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const flag = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
  const out = args.find((a) => !a.startsWith('--') && args[args.indexOf(a) - 1]?.startsWith('--pages') !== true && args[args.indexOf(a) - 1] !== '--probe-pages');
  if (!out) { console.error('usage: node src/clone-live-check.mjs <out dir> [--pages 12] [--probe-pages 4] [--no-original]'); process.exit(1); }
  const r = await checkLive({ out, pages: Number(flag('--pages', 12)), probePages: Number(flag('--probe-pages', 4)), original: !args.includes('--no-original') });
  console.log(`${r.verdict.ok ? 'OK' : 'NOT OK'}: ${r.summary.pages} pages, likeness ${r.summary.likeness.desktop} desktop / ${r.summary.likeness.phone} phone (lowest ${r.summary.likeness.lowest}), ${r.summary.clicksWorking}/${r.summary.clicksOriginalChanged} clicks working`);
  for (const x of r.verdict.reasons) console.log('  - ' + x);
  for (const x of r.notes) console.log('  note: ' + x);
  process.exit(r.verdict.ok ? 0 : 3);
}
