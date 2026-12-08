#!/usr/bin/env node
// Does a copy BEHAVE like its original? clone-audit.mjs checks that the two look alike
// when nobody touches them; this clicks, hovers, scrolls and presses keys on both and
// compares what happens.
//
//   node src/clone-interact.mjs [--only a,b] [--pages 3] [--widths 1440,390]
//                               [--max-triggers 14] [--concurrency 2] [--self]
//                               [--page-seconds 45] [--site-seconds 130] [--verbose]
//   node src/clone-interact.mjs --original <url> --copy <dist dir | http url> [--name x]
//
// For each sampled page and width it opens the original and the copy side by side and:
//   click   finds things a visitor would click that act without leaving the page, clicks
//           the same spot in both, and compares what each did;
//   escape / arrow / nested   when a click changed the page (a picture opened large, a
//           menu), presses ArrowRight then Escape, and tries the new buttons that appeared;
//   hover   moves the mouse onto links and thumbnails;
//   scroll  wheels down in steps and compares each screen (pinned headers, fade-ins, snap);
//   idle    leaves both alone to see whether one moves by itself (reported, not scored).
// A check is `same` or `different`; `skipped` means the original did nothing there, or the
// thing could not be pressed, and it does not count. --verbose prints the skipped ones too.
// --self uses the original as both sides: anything it reports as different is noise in
// this tool, not a fault in a copy.
// Writes runs/interact/report.json and, for every difference, a side-by-side picture
// (original after | copy after) in runs/interact/<site>/.
import { chromium } from 'playwright';
import sharp from 'sharp';
import { createServer } from 'node:http';
import { access, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const args = process.argv.slice(2);
const flag = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const SELF = args.includes('--self');
const VERBOSE = args.includes('--verbose');
const perSite = Number(flag('--pages', 3));
const widths = flag('--widths', '1440,390').split(',').map(Number);
const maxTriggers = Number(flag('--max-triggers', 14));
// Never more than two sites at once: the originals are other people's servers.
const concurrency = Math.min(2, Number(flag('--concurrency', 2)));
// One slow site must not hang the run: a page gets this long at one width, a site this long at one width.
const PAGE_MS = Number(flag('--page-seconds', 45)) * 1000;
const SITE_MS = Number(flag('--site-seconds', 130)) * 1000;
// These two block or rate-limit us; leave them alone whatever is asked.
const NEVER = [['yale-mesias', 'josemanuelmesias.com'], ['adobe-hoffmann', 'susannhoffmann.com']];
const never = (s) => NEVER.some(([n, h]) => s.name === n || String(s.url).includes(h));
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';
const UA_PHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const exists = (f) => access(f).then(() => true, () => false);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TYPES = { '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.avif': 'image/avif', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf', '.mp4': 'video/mp4', '.webm': 'video/webm' };

// The same small server clone-audit.mjs uses: a phone gets the phone copy of a page when there is one.
function serve(dir) {
  const server = createServer(async (req, res) => {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    let f = path.join(dir, p);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); } catch {}
    if (f.endsWith('index.html') && /Mobi|Android|iPhone/i.test(req.headers['user-agent'] || '')) { const m = path.join(dir, '_phone', path.relative(dir, f)); try { await stat(m); f = m; } catch {} }
    try { const body = await readFile(f); res.writeHead(200, { 'content-type': TYPES[path.extname(f).toLowerCase()] || 'text/html; charset=utf-8' }); res.end(body); }
    catch { res.writeHead(404); res.end('not found'); }
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() })));
}

// ---------------------------------------------------------------------------------------
// Runs inside every page (original and copy) before its own scripts. It only watches and
// answers questions; it changes nothing a visitor could see.
function inject() {
  if (window.top !== window || window.__pi) return;
  const pi = (window.__pi = { last: performance.now(), heard: new Set(), pool: [] });
  const opts = { subtree: true, childList: true, attributes: true, characterData: true };
  const mo = new MutationObserver(() => { pi.last = performance.now(); });
  mo.observe(document, opts);
  // Changes inside shadow roots (Cargo 3) are not seen from the document, so each root is watched too.
  const attach = Element.prototype.attachShadow;
  Element.prototype.attachShadow = function (init) { const r = attach.call(this, init); try { mo.observe(r, opts); } catch {} return r; };
  const kids = (el) => (el.shadowRoot ? [...el.shadowRoot.children, ...el.children] : el.children);
  const up = (el) => el.parentElement || (el.getRootNode() instanceof ShadowRoot ? el.getRootNode().host : null);
  const each = (fn, el = document.documentElement) => { for (const c of kids(el)) { fn(c); each(fn, c); } };
  pi.watch = () => each((el) => { if (el.shadowRoot) try { mo.observe(el.shadowRoot, opts); } catch {} });

  // Some pages scroll inside a full-height box and the window itself never moves.
  // Everything below speaks of "the scroller", whichever it is.
  pi.scroller = () => {
    if (pi.sc !== undefined && (!pi.sc || pi.sc.isConnected)) return pi.sc;
    const de = document.documentElement, hid = (e) => e && /hidden|clip/.test(getComputedStyle(e).overflowY);
    let best = null, area = 0;
    if (!(de.scrollHeight > innerHeight + 40 && !hid(de) && !hid(document.body))) {
      each((el) => {
        if (el.scrollHeight <= el.clientHeight + 40 || el.clientHeight < innerHeight * 0.6 || el.clientWidth < innerWidth * 0.5) return;
        if (!/auto|scroll|overlay/.test(getComputedStyle(el).overflowY)) return;
        const a = el.clientHeight * el.clientWidth;
        if (a > area) { area = a; best = el; }
      });
    }
    return (pi.sc = best);
  };
  pi.top = () => { const s = pi.scroller(); return s ? s.scrollTop : scrollY; };
  pi.max = () => { const s = pi.scroller(); return s ? s.scrollHeight - s.clientHeight : Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight || 0) - innerHeight; };
  pi.to = (y) => { (pi.scroller() || window).scrollTo({ top: y, left: 0, behavior: 'instant' }); return pi.top(); };

  const two = (el) => (typeof el.className === 'string' ? el.className.trim().split(/\s+/).filter(Boolean).slice(0, 2).join('.') : '');
  const words = (el) => (el.innerText || el.getAttribute('aria-label') || el.getAttribute('alt') || el.getAttribute('title') || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  const isLink = (el) => el.tagName === 'A' || el.tagName === 'AREA' || (el.tagName.includes('-') && el.hasAttribute('href'));
  // A link that stays on this page (empty, #…, javascript:, a picture, or this same page plus #…) is a trigger; any other is a plain link.
  const staysHere = (el) => {
    const h = (el.getAttribute('href') || '').trim();
    if (!h || h.startsWith('#') || /^javascript:/i.test(h)) return true;
    // A link to a picture file, or one marked as a lightbox, opens the picture over the page rather than leaving.
    if (/\.(jpe?g|png|webp|gif|avif)(\?|$)/i.test(h) || /lightbox|fancybox|zoom/i.test(`${el.className} ${el.getAttributeNames().join(' ')}`) || el.getAttribute('role') === 'button') return true;
    if (/^(mailto|tel|sms):/i.test(h)) return false;
    try { const u = new URL(h, location.href); return !!u.hash && u.origin === location.origin && u.pathname === location.pathname && u.search === location.search; } catch { return false; }
  };
  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'HEAD', 'IFRAME', 'OBJECT', 'EMBED', 'VIDEO', 'AUDIO', 'FORM', 'INPUT', 'SELECT', 'TEXTAREA', 'LABEL', 'OPTION']);
  const PLAYER = /vjs-|plyr|mejs|jwplayer|video-?(player|overlay|controls|icon)|play-?button/i;

  // Elements worth asking the browser about click listeners (a cheap first cut; the tool asks through CDP).
  pi.listPool = () => {
    pi.pool = [];
    each((el) => {
      if (pi.pool.length >= 500 || SKIP.has(el.tagName) || /^(HTML|BODY|A|BUTTON)$/.test(el.tagName)) return;
      const r = el.getBoundingClientRect();
      if (r.width < 12 || r.height < 12 || (r.width >= innerWidth * 0.9 && r.height >= innerHeight * 0.9)) return;
      pi.pool.push(el);
    });
    return pi.pool;
  };
  pi.hear = (idx) => { pi.heard = new Set(idx.map((i) => pi.pool[i])); };

  // Everything a visitor might click or point at, in document order, outermost first.
  // x,y is the centre: in page coordinates (scroll added) unless the thing is pinned to the screen.
  pi.find = () => {
    const sc = pi.scroller(), top = pi.top(), vw = innerWidth, vh = innerHeight, out = [];
    const walk = (el, pinned, pcur) => {
      for (const c of kids(el)) {
        const tag = c.tagName;
        if (SKIP.has(tag) || (typeof c.className === 'string' && PLAYER.test(c.className)) || c.isContentEditable) continue;
        const cs = getComputedStyle(c);
        if (cs.display === 'none') continue;
        const fixed = pinned || cs.position === 'fixed' || (sc ? !sc.contains(c) && !c.contains(sc) && c.getRootNode() === document : false);
        const cur = cs.cursor === 'pointer';
        const r = c.getBoundingClientRect();
        let why = null;
        if (isLink(c)) why = staysHere(c) ? 'anchor' : 'link';
        else if (tag === 'BUTTON') { if (c.type === 'submit' && c.form) continue; why = 'button'; }
        else if (c.getAttribute('role') === 'button') why = 'role';
        else if (tag === 'SUMMARY') why = 'summary';
        else if (c.hasAttribute('aria-expanded') || c.hasAttribute('aria-haspopup')) why = 'aria';
        else if (c.hasAttribute('onclick')) why = 'onclick';
        else if (pi.heard.has(c)) why = 'listener';
        else if (cur && !pcur) why = 'cursor';
        else if (tag === 'IMG' && r.width >= 60 && r.height >= 60) why = 'img';
        // A pointer cursor or a listener on a box as big as the screen says nothing about where to click: look inside instead.
        if (/onclick|listener|cursor/.test(why) && r.width >= vw * 0.9 && r.height >= vh * 0.9) why = null;
        const x = r.left + r.width / 2, y = (fixed ? r.top : r.top + top) + r.height / 2;
        const seen = r.width >= 8 && r.height >= 8 && cs.visibility === 'visible' && cs.pointerEvents !== 'none' && (c.checkVisibility ? c.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) : true)
          && x > 2 && x < vw - 2 && y > 2 && (fixed ? y < vh - 2 : y < 15000);
        if (why && seen) {
          const cls = two(c), size = `${Math.round(Math.log2(r.width))}x${Math.round(Math.log2(r.height))}`;
          out.push({ x: Math.round(x), y: Math.round(y), w: Math.round(r.width), h: Math.round(r.height), fixed, tag, cls, text: words(c), why, kind: `${tag.toLowerCase()}${cls ? '.' + cls : ''}@${size}${fixed ? ':pinned' : ''}` });
          continue;
        }
        if (why === 'link' || why === 'anchor' || why === 'button') continue;
        walk(c, fixed, cur);
      }
    };
    walk(document.documentElement, false, false);
    return out;
  };

  // The innermost element at a point of the screen, through shadow roots.
  pi.hit = (x, y) => {
    let el = document.elementFromPoint(x, y);
    while (el && el.shadowRoot) { const inner = el.shadowRoot.elementFromPoint(x, y); if (!inner || inner === el || !el.shadowRoot.contains(inner)) break; el = inner; }
    return el;
  };
  // What is at this point, and is it (or is it inside) the thing we meant to press?
  pi.at = (x, y, want) => {
    const el = pi.hit(x, y);
    if (!el) return { tag: '', text: '', ok: false };
    let ok = false, link = null;
    for (let a = el, i = 0; a && i < 12; a = up(a), i++) {
      if (want && a.tagName === want.tag && (two(a) === want.cls || (want.text && words(a) === want.text))) ok = true;
      if (!link && isLink(a) && !staysHere(a)) link = a.getAttribute('href');
    }
    return { tag: el.tagName, cls: two(el), text: words(el), ok, link };
  };
  // Is something pinned across the top of the screen (a header that follows you down)?
  pi.pinnedTop = () => {
    let n = 0;
    for (const fx of [0.1, 0.3, 0.5, 0.7, 0.9]) for (let a = pi.hit(innerWidth * fx, 24), i = 0; a && i < 30; a = up(a), i++) { const p = getComputedStyle(a).position; if (p === 'fixed' || p === 'sticky') { n++; break; } }
    return n;
  };
  // A few numbers that change when the page's content does.
  pi.facts = () => {
    let els = 0;
    each(() => els++);
    const vw = innerWidth, vh = innerHeight;
    let overlay = false;
    for (const [fx, fy] of [[0.5, 0.5], [0.25, 0.3], [0.75, 0.3], [0.25, 0.7], [0.75, 0.7]]) {
      for (let a = pi.hit(vw * fx, vh * fy), i = 0; a && i < 30; a = up(a), i++) {
        if (getComputedStyle(a).position !== 'fixed') continue;
        const r = a.getBoundingClientRect();
        if (r.width * r.height >= vw * vh * 0.5) overlay = true;
        break;
      }
    }
    return { els, text: (document.body?.innerText || '').length, overlay, top: Math.round(pi.top()) };
  };
  // Has the page finished reacting? Time since the last DOM change, transitions still running
  // (endless ones do not count), pictures on screen still loading.
  pi.quiet = () => {
    let anim = 0, imgs = 0;
    try { for (const a of document.getAnimations()) { if (a.playState !== 'running') continue; const t = a.effect?.getComputedTiming?.(); if (t && Number.isFinite(t.endTime) && t.endTime - (t.localTime || 0) < 3000) anim++; } } catch {}
    for (const i of document.images) { if (i.complete) continue; const r = i.getBoundingClientRect(); if (r.bottom > 0 && r.top < innerHeight && r.width > 8) imgs++; }
    return { since: performance.now() - pi.last, anim, imgs, ready: document.readyState === 'complete' };
  };
}

// ---------------------------------------------------------------------------------------
// Pictures. Screenshots are of the screen as the visitor has it; films and embedded frames
// are greyed out in both because they are never at the same moment twice.
const shot = (page) => page.screenshot({ type: 'jpeg', quality: 80, mask: [page.locator('video, iframe')], maskColor: '#808080', caret: 'hide', timeout: 10000 });
const smalls = new WeakMap();
const small = (buf) => { if (!smalls.has(buf)) smalls.set(buf, sharp(buf).resize(360).greyscale().blur(1.1).raw().toBuffer()); return smalls.get(buf); };
// alike: clone-audit's measure (mean difference, 0..100). frac: the share of the picture that is
// plainly different, which notices a small menu opening where the mean barely moves.
// `mask` marks parts of the screen to leave out (see still()).
async function cmp(a, b, mask) {
  const [x, y] = await Promise.all([small(a), small(b)]);
  const len = Math.min(x.length, y.length);
  let d = 0, far = 0, n = 0;
  for (let i = 0; i < len; i++) { if (mask && mask[i]) continue; const v = Math.abs(x[i] - y[i]); d += v; n++; if (v > 20) far++; }
  return n ? { alike: Math.round((1 - d / n / 255) * 1000) / 10, frac: far / n } : { alike: 100, frac: 0 };
}
// Two pictures taken a moment apart with nothing done in between: whatever differs is moving by
// itself (an animated drawing, a ticker, a film) and would be mistaken for the click's doing.
// Returns those parts, widened a little, or null when the screen was still.
async function still(a, b) {
  const [x, y] = await Promise.all([small(a), small(b)]);
  const w = 360, h = Math.floor(Math.min(x.length, y.length) / w), m = new Uint8Array(x.length);
  let any = 0;
  for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) {
    if (Math.abs(x[r * w + c] - y[r * w + c]) <= 12) continue;
    any++;
    for (let rr = Math.max(0, r - 3); rr <= Math.min(h - 1, r + 3); rr++) for (let cc = Math.max(0, c - 3); cc <= Math.min(w - 1, c + 3); cc++) m[rr * w + cc] = 1;
  }
  return any ? m : null;
}
const either = (a, b) => (a && b ? a.map((v, i) => v | b[i]) : a || b);
// original | copy, with a ring where the click landed.
async function sideBySide(file, a, b, pts) {
  const one = async (buf, p) => {
    const m = await sharp(buf).metadata();
    const ring = p ? [{ input: Buffer.from(`<svg width="${m.width}" height="${m.height}" xmlns="http://www.w3.org/2000/svg"><circle cx="${p.x}" cy="${p.y}" r="20" fill="none" stroke="#ff2d55" stroke-width="4"/></svg>`), left: 0, top: 0 }] : [];
    return sharp(await sharp(buf).composite(ring).toBuffer()).resize(Math.min(697, m.width)).toBuffer({ resolveWithObject: true });
  };
  const [x, y] = await Promise.all([one(a, pts?.[0]), one(b, pts?.[1])]);
  await mkdir(path.dirname(file), { recursive: true });
  await sharp({ create: { width: x.info.width + 6 + y.info.width, height: Math.max(x.info.height, y.info.height), channels: 3, background: '#ff2d55' } })
    .composite([{ input: x.data, left: 0, top: 0 }, { input: y.data, left: x.info.width + 6, top: 0 }]).jpeg({ quality: 72 }).toFile(file);
}

// ---------------------------------------------------------------------------------------
// Loading and waiting.
const live = new WeakMap();
function track(page) {
  const m = new Map();
  live.set(page, m);
  page.on('request', (r) => { if (!['media', 'websocket', 'eventsource', 'ping'].includes(r.resourceType())) m.set(r, Date.now()); });
  page.on('requestfinished', (r) => m.delete(r));
  page.on('requestfailed', (r) => m.delete(r));
  page.on('dialog', (d) => d.dismiss().catch(() => {}));
}
// Requests still in flight; one that has hung for three seconds is a beacon or a stream, not the page reacting.
const busy = (page) => { const m = live.get(page), now = Date.now(); let n = 0; for (const [r, t] of m) { if (now - t > 3000) m.delete(r); else n++; } return n; };

// Load a page and let it come to rest the way clone-audit does: scroll through once so lazy
// pictures load, back to the top, wait for pictures and fonts. `quick` is for coming back to
// a page already seen (its files are cached).
async function settle(page, url, quick) {
  const resp = await page.goto(url, { waitUntil: 'load', timeout: quick ? 20000 : 40000 }).catch(() => null);
  await page.waitForTimeout(quick ? 500 : 1500);
  await page.evaluate(async (pace) => {
    const pi = window.__pi;
    if (!pi) return;
    pi.watch();
    const max = Math.min(pi.max(), 20000);
    for (let y = 0; y <= max; y += innerHeight) { pi.to(y); await new Promise((r) => setTimeout(r, pace)); }
    pi.to(0);
  }, quick ? 50 : 300).catch(() => {});
  await page.evaluate((cap) => Promise.race([Promise.all([document.fonts?.ready, ...[...document.images].filter((i) => !i.complete).map((i) => new Promise((r) => { i.addEventListener('load', r); i.addEventListener('error', r); }))]), new Promise((r) => setTimeout(r, cap))]), quick ? 1500 : 5000).catch(() => {});
  await page.waitForTimeout(quick ? 250 : 500);
  return !!resp && resp.status() < 400;
}

// After a click or a key: wait until the network is quiet, nothing in the page has changed for
// 400ms, and transitions have run to their end, so the picture taken is the end state.
async function calm(page, cap = 2500) {
  const t0 = Date.now();
  await page.waitForTimeout(300);
  for (;;) {
    const q = await page.evaluate(() => window.__pi?.quiet()).catch(() => null);
    const left = cap - (Date.now() - t0);
    if (left <= 0) return false;
    if (q && q.ready && q.since >= 400 && !q.anim && !q.imgs && !busy(page)) return true;
    await page.waitForTimeout(Math.min(100, left));
  }
}
const facts = (page) => page.evaluate(() => window.__pi?.facts() || null).catch(() => null);
const bare = (u) => u.replace(/#.*$/, '');

// Do one thing to one page and say what came of it.
async function act(side, doIt) {
  const { page } = side;
  const early = await shot(page), f0 = await facts(page), url0 = page.url();
  // A page that is never still (a ticker, a drawing that animates) would use the whole wait every time: give it less.
  const q0 = await page.evaluate(() => window.__pi?.quiet()).catch(() => null);
  await sleep(250);
  const s0 = await shot(page), mask = await still(early, s0);
  side.popups.length = 0;
  await doIt(page).catch(() => {});
  await calm(page, q0 && q0.since < 400 ? 1000 : 2500);
  let nav = null;
  const pops = await Promise.all(side.popups.splice(0));
  if (pops.length) nav = { url: pops[0], tab: true };
  else if (bare(page.url()) !== bare(url0)) { await page.waitForLoadState('load', { timeout: 6000 }).catch(() => {}); await calm(page, 3000); nav = { url: page.url() }; }
  return grade({ s0, f0, s1: await shot(page), f1: await facts(page), nav, mask });
}
// nothing / changed / navigated, from the before and after pictures and the page's own numbers.
async function grade(r) {
  r.d = await cmp(r.s0, r.s1, r.mask);
  const a = r.f0, b = r.f1, dom = a && b && (a.els !== b.els || a.text !== b.text || a.overlay !== b.overlay);
  r.cat = r.nav ? 'navigated' : r.d.frac > 0.001 || (dom && r.d.frac > 0.0002) || (a && b && Math.abs(a.top - b.top) > 8) ? 'changed' : 'nothing';
  r.did = r.nav ? (r.nav.tab ? 'opened a new tab' : 'went to another page') : r.cat === 'nothing' ? 'did nothing'
    : a && b && !a.overlay && b.overlay ? 'opened something over the page' : a && b && a.overlay && !b.overlay ? 'closed what was over the page'
    : a && b && Math.abs(a.top - b.top) > 40 ? 'scrolled the page' : a && b && (b.els > a.els + 3 || b.text > a.text + 20) ? 'showed more content'
    : a && b && (b.els < a.els - 3 || b.text < a.text - 20) ? 'took content away' : r.d.frac > 0.3 ? 'changed most of the screen' : 'changed part of the screen';
  return r;
}

// ---------------------------------------------------------------------------------------
// Which candidates to try: a few of each kind, every kind once before any kind twice, so a
// grid of forty thumbnails does not use up the budget.
const RANK = { button: 0, role: 0, summary: 0, aria: 0, anchor: 0, onclick: 1, cursor: 1, listener: 1, img: 2, link: 3 };
function sample(list, max, per, rank = (c) => RANK[c.why]) {
  const kinds = new Map();
  for (const c of list) (kinds.get(c.kind) || kinds.set(c.kind, []).get(c.kind)).push(c);
  const groups = [...kinds.values()].map((l) => (l.length <= per ? l : per === 1 ? [l[0]] : per === 2 ? [l[0], l[l.length - 1]] : [l[0], l[l.length >> 1], l[l.length - 1]])).sort((a, b) => rank(a[0]) - rank(b[0]));
  const out = [];
  for (let i = 0; i < per; i++) for (const g of groups) if (g[i] && out.length < max) out.push({ ...g[i], round: i });
  return out;
}
const label = (t) => `${t.tag.toLowerCase()}${t.cls ? '.' + t.cls : ''}${t.text ? ` "${t.text}"` : ''} at ${t.x},${t.y}${t.fixed ? ' pinned' : ''} (${t.why})`;
const keyOf = (t) => `${t.tag}|${t.cls}|${t.text}|${Math.round(t.x / 10)}|${Math.round(t.y / 10)}`;

// One page at one width. T carries the two sides and collects the checks.
async function testPage(context, site, p, width, copyUrl, budget) {
  const phone = width < 700, vh = context.vh;
  const deadline = Date.now() + budget, left = () => deadline - Date.now();
  const pageTag = `${width}-${(p.key === '/' ? 'home' : p.key.slice(1)).replace(/[^a-z0-9]+/gi, '-').slice(0, 40)}`;
  const checks = [], open = [];
  const out = { page: p.key, url: p.url, width, checks };
  const say = (c) => console.log(`${site.name.padEnd(18)} ${String(width).padStart(4)} ${p.key.slice(0, 22).padEnd(22)} ${c.kind.padEnd(6)} ${c.verdict.padEnd(9)} ${String(c.alike ?? '-').padStart(5)}  ${c.what.slice(0, 70)}${c.note ? '  · ' + c.note : ''}`);

  // Where a URL points, in the original's terms, so the two sides can be compared.
  const clean = (q) => { try { q = decodeURIComponent(q); } catch {} return q.replace(/index\.html$/, '').replace(/\/+$/, '').toLowerCase() || '/'; };
  const where = (u, base) => {
    try {
      const x = new URL(u), b = new URL(base), h = (s) => s.replace(/^www\./, '');
      if (h(x.hostname) !== h(b.hostname) || x.port !== b.port) return h(x.hostname) + clean(x.pathname);
      let q = x.pathname;
      const bp = b.pathname.replace(/\/$/, '');
      if (bp && q.startsWith(bp)) q = q.slice(bp.length);
      return base === site.copyBase && !SELF ? site.keyOf.get(clean(q)) || clean(q) : clean(q);
    } catch { return u; }
  };

  // Compare what the two sides did. The copy is `same` when it went where the original went,
  // or when its picture afterwards is as close to the original's as it was beforehand: a page
  // that already looked different before the click is clone-audit's business, not ours.
  async function judge(o, c) {
    const mask = either(o.mask, c.mask);
    const before = await cmp(o.s0, c.s0, mask), after = await cmp(o.s1, c.s1, mask);
    const notes = [];
    if (mask && mask.reduce((a, v) => a + v, 0) > mask.length * 0.3) notes.push('much of the screen moves by itself');
    let same;
    if (!!o.nav !== !!c.nav) same = false;
    else if (o.nav) {
      const a = where(o.nav.url, site.url), b = where(c.nav.url, site.copyBase);
      same = a === b && (!a.startsWith('/') || after.alike >= 90);
      if (a !== b) notes.push(`original went to ${a}, copy to ${b}`);
    } else {
      // How much of the screen may differ: little when one side moved and the other did not, more
      // when both moved (a picture opened large is never placed to the pixel).
      const room = o.cat === c.cat ? Math.max(0.01, Math.min(0.5 * o.d.frac, 0.08)) : 0.25 * Math.max(o.d.frac, c.d.frac);
      same = after.alike >= Math.min(95, before.alike - 1) && after.frac - before.frac <= room;
    }
    if (before.alike < 95) notes.push(`already ${before.alike} alike before`);
    return { same, alike: after.alike, notes };
  }
  async function record(sides, kind, what, o, c, extra = {}) {
    let j = await judge(o, c);
    // A difference gets a second look a moment later: a picture still loading or a transition
    // still running is not a difference in behaviour.
    if (!j.same && !o.nav && !c.nav && left() > 1500) {
      await sleep(800);
      [o.s1, c.s1] = await both(sides, (s) => shot(s.page));
      [o.f1, c.f1] = await both(sides, (s) => facts(s.page));
      await grade(o); await grade(c);
      j = await judge(o, c);
    }
    const counts = o.cat !== 'nothing';
    const check = { kind, what, original: o.cat, copy: c.cat, alike: j.alike, verdict: !counts ? 'skipped' : j.same ? 'same' : 'different', note: [...(extra.notes || []), ...j.notes, !counts && c.cat !== 'nothing' ? 'original did nothing, copy did' : ''].filter(Boolean).join('; '), did: { original: o.did, copy: c.did } };
    await push(check, o.s1, c.s1, extra.pts);
    return check;
  }
  async function push(check, a, b, pts) {
    if (check.verdict === 'different' && a && b) {
      check.picture = `${pageTag}-${String(checks.length + 1).padStart(2, '0')}-${check.kind}.jpg`;
      await sideBySide(path.join(site.shots, check.picture), a, b, pts).catch(() => { delete check.picture; });
    }
    checks.push(check);
    if (check.verdict !== 'skipped' || VERBOSE) say(check);
  }

  // A pair of tabs: [original, copy], loaded together.
  async function pair() {
    const sides = [];
    for (const [name, url] of [['original', p.url], ['copy', copyUrl]]) {
      const page = await context.newPage();
      open.push(page);
      page.setDefaultTimeout(10000);
      track(page);
      const side = { name, url, page, popups: [] };
      // A link that opens a new tab: note where it went and shut it.
      page.on('popup', (pop) => side.popups.push((async () => { for (let i = 0; i < 15 && pop.url() === 'about:blank'; i++) await sleep(100); const u = pop.url(); await pop.close().catch(() => {}); return u; })()));
      sides.push(side);
    }
    const ok = await Promise.all(sides.map((s) => settle(s.page, s.url, false)));
    return ok[0] ? sides : null;
  }
  const both = (sides, fn) => Promise.all(sides.map((s, i) => fn(s, i)));
  const reload = (sides) => both(sides, (s) => settle(s.page, s.url, true));

  // Bring the trigger to the same place on both screens and check it is really there.
  // Returns the point to press on each side, or null (with the reason recorded) when it cannot be pressed.
  async function aim(sides, t, kind, wantLink) {
    const want = t.fixed ? 0 : Math.max(0, t.y - Math.round(vh / 2));
    await both(sides, (s) => s.page.evaluate((y) => window.__pi?.to(y), t.vy != null ? t.top : want).catch(() => 0));
    await sleep(250);
    const tops = await both(sides, (s) => s.page.evaluate(() => window.__pi?.top() ?? 0).catch(() => 0));
    const pts = tops.map((top) => ({ x: t.x, y: t.vy != null ? t.vy : t.fixed ? t.y : t.y - top }));
    const skip = async (note) => { await push({ kind, what: label(t), original: null, copy: null, alike: null, verdict: 'skipped', note }); return null; };
    if (pts[0].y < 1 || pts[0].y > vh - 1) return skip('not on screen after scrolling');
    const [ao, ac] = await both(sides, (s, i) => s.page.evaluate(([x, y, w]) => window.__pi?.at(x, y, w), [pts[i].x, pts[i].y, t]).catch(() => null));
    if (!ao || (!ao.ok && t.why !== 'img')) return skip(`covered or moved: <${ao?.tag.toLowerCase()}> "${ao?.text}" is there`);
    if (ao.link && !wantLink) return skip('is a plain link');
    const notes = [];
    if (pts[1].y < 1 || pts[1].y > vh - 1) notes.push('mismatch: off screen in the copy');
    else if (!ac || (ac.tag !== ao.tag && (!ao.text || ac.text !== ao.text))) notes.push(`mismatch: copy has <${ac?.tag.toLowerCase()}> "${ac?.text || ''}" there`);
    return { pts, notes };
  }
  const press = (pts) => (s, i) => act(s, (pg) => (phone ? pg.touchscreen.tap(pts[i].x, pts[i].y) : pg.mouse.click(pts[i].x, pts[i].y)));
  async function click(sides, t, kind, quiet) {
    const a = await aim(sides, t, kind);
    if (!a) return null;
    // The mouse arrives first, so the "before" picture already has any hover effect in it.
    if (!phone) { await both(sides, (s, i) => s.page.mouse.move(a.pts[i].x, a.pts[i].y)); await sleep(450); }
    const [o, c] = await both(sides, press(a.pts));
    if (!quiet) await record(sides, kind, label(t), o, c, a);
    return { o, c };
  }
  const key = async (sides, k, kind, what) => { const [o, c] = await both(sides, (s) => act(s, (pg) => pg.keyboard.press(k))); await record(sides, kind, what, o, c); return { o, c }; };
  // Is each side back to the picture it had before we touched it?
  const pristine = async (sides, first) => (await both(sides, async (s, i) => { const r = i ? first.c : first.o; if (bare(s.page.url()) !== bare(s.url)) return false; const f = await facts(s.page); return !!f && f.els === r.f0?.els && f.top === r.f0?.top && (await cmp(r.s0, await shot(s.page), r.mask)).frac < 0.0005; })).every(Boolean);

  // ---- clicks, and what follows from them ----
  let found = () => {};
  const candidates = new Promise((r) => { found = r; });
  async function clicks() {
    const sides = await pair();
    if (!sides) { found([]); out.error = 'original did not load'; return; }
    const [O1] = sides;
    // Ask the browser which elements have click listeners (frameworks that listen at the root will not show; cursor and role catch most of those).
    await Promise.race([(async () => {
      const cdp = await context.newCDPSession(O1.page);
      const { result } = await cdp.send('Runtime.evaluate', { expression: 'window.__pi ? window.__pi.listPool() : []' });
      const { result: props } = await cdp.send('Runtime.getProperties', { objectId: result.objectId, ownProperties: true });
      const heard = [];
      await Promise.all(props.filter((q) => /^\d+$/.test(q.name) && q.value?.objectId).map(async (q) => {
        const { listeners } = await cdp.send('DOMDebugger.getEventListeners', { objectId: q.value.objectId, depth: 0 }).catch(() => ({ listeners: [] }));
        if (listeners.some((l) => /^(click|mousedown|mouseup|pointerdown|pointerup)$/.test(l.type))) heard.push(Number(q.name));
      }));
      await O1.page.evaluate((h) => window.__pi.hear(h), heard);
      await cdp.detach().catch(() => {});
    })().catch(() => {}), sleep(2500)]);
    const all = await O1.page.evaluate(() => window.__pi.find()).catch(() => []);
    found(all);
    const known = new Set(all.map(keyOf));
    const picks = sample(all.filter((c) => c.why !== 'link'), maxTriggers * 2, 3);
    out.triggers = { found: all.filter((c) => c.why !== 'link').length, kinds: new Set(all.filter((c) => c.why !== 'link').map((c) => c.kind)).size, tried: 0 };
    const spent = () => { if (left() >= 5000) return false; out.triggers.ranOutOfTime = true; return true; };
    const restore = async (first, dirty) => { if (dirty || !(await pristine(sides, first))) await reload(sides); };
    // Press one trigger; when the page changed and nobody left, try the keys from that state. Leaves both sides as they were found.
    const opened = [];
    const one = async (t) => {
      const first = await click(sides, t, 'click');
      if (!first) return;
      out.triggers.tried++;
      const { o, c } = first;
      if (o.cat === 'nothing' && c.cat === 'nothing') return;
      if (o.cat === 'changed' && !o.nav && !c.nav) {
        opened.push(t);
        // Keys are a desktop matter. ArrowRight first, then Escape, so both are tried from the opened state without reloading.
        if (!phone && left() > 6000) {
          await key(sides, 'ArrowRight', 'arrow', `ArrowRight after ${label(t)}`);
          await key(sides, 'Escape', 'escape', `Escape after ${label(t)}`);
        }
      }
      await restore(first, !!(o.nav || c.nav));
    };
    // New things to press that a click brought out (close, next, previous), one level deep.
    const deeper = async (t) => {
      let first = await click(sides, t, 'click', true);
      if (!first || first.o.cat !== 'changed' || first.o.nav) return first && restore(first, true);
      const now = await sides[0].page.evaluate(() => ({ top: window.__pi.top(), list: window.__pi.find() })).catch(() => ({ list: [] }));
      let fresh = now.list.filter((n) => n.why !== 'link' && !known.has(keyOf(n))).map((n) => ({ ...n, top: now.top, vy: n.fixed ? n.y : n.y - now.top })).filter((n) => n.vy > 2 && n.vy < vh - 2);
      fresh = sample(fresh.sort((a, b) => Number(b.fixed) - Number(a.fixed)), 3, 1);
      for (let i = 0; i < fresh.length && left() > 6000; i++) {
        if (i) { await restore(first, false); first = await click(sides, t, 'click', true); if (!first || first.o.cat !== 'changed' || first.o.nav) break; }
        const a = await aim(sides, fresh[i], 'nested');
        if (!a) continue;
        if (!phone) { await both(sides, (s, j) => s.page.mouse.move(a.pts[j].x, a.pts[j].y)); await sleep(450); }
        const [no, nc] = await both(sides, press(a.pts));
        await record(sides, 'nested', `${label(fresh[i])} after ${label(t)}`, no, nc, a);
        if (no.nav || nc.nav) return reload(sides);
      }
      if (first) await restore(first, false);
    };
    // Breadth first: one of every kind, then a look inside the first two that opened something, then the rest.
    for (const t of picks.filter((q) => !q.round)) { if (out.triggers.tried >= maxTriggers || spent()) break; await one(t); }
    for (const t of opened.slice(0, 2)) { if (spent()) break; await deeper(t); }
    for (const t of picks.filter((q) => q.round)) { if (out.triggers.tried >= maxTriggers || spent()) break; await one(t); }
  }

  // ---- idle, scroll, hover: in a second pair of tabs, so the clicks above get the whole time ----
  async function rest() {
    const sides = await pair();
    if (!sides) return;
        // idle: does the page move when nobody touches it?
    const series = [[], []];
    for (let i = 0; i < 3; i++) { await sleep(2000); const s = await both(sides, (x) => shot(x.page)); series[0].push(s[0]); series[1].push(s[1]); }
    const moves = await Promise.all(series.map(async (s) => Math.max((await cmp(s[0], s[1])).frac, (await cmp(s[1], s[2])).frac) > 0.002));
    out.restless = moves[0];
    await push({ kind: 'idle', what: 'left alone for 6s at the top', original: moves[0] ? 'changed' : 'nothing', copy: moves[1] ? 'changed' : 'nothing', alike: (await cmp(series[0][2], series[1][2])).alike, verdict: moves[0] === moves[1] ? 'same' : 'different', note: moves[0] ? 'original moves by itself' : moves[1] ? 'copy moves by itself' : '', did: { original: moves[0] ? 'moved by itself' : 'stayed still', copy: moves[1] ? 'moved by itself' : 'stayed still' } }, series[0][2], series[1][2]);

    // scroll: real wheel events with the pointer over the middle, so inner scrollers move too.
    await both(sides, (s) => s.page.mouse.move(Math.round(width / 2), Math.round(vh / 2)));
    const state = (s) => s.page.evaluate(() => ({ top: Math.round(window.__pi.top()), end: window.__pi.top() >= window.__pi.max() - 2, pinned: window.__pi.pinnedTop() })).catch(() => ({ top: 0, pinned: 0 }));
    let prev = await both(sides, state), last = await both(sides, (s) => shot(s.page));
    const doubt = [];
    for (let step = 1; step <= 8 && left() > 4000; step++) {
      await both(sides, (s) => s.page.mouse.wheel(0, Math.round(vh * 0.6)));
      await sleep(350);
      // Smooth scrolling may still be coasting: wait until neither side is moving.
      let now = await both(sides, state);
      for (let i = 0; i < 8; i++) { await sleep(120); const n = await both(sides, state); const still = n[0].top === now[0].top && n[1].top === now[1].top; now = n; if (still) break; }
      let shots = await both(sides, (s) => shot(s.page)), d = await cmp(shots[0], shots[1]);
      // Both at their own bottom but at different depths: one page is longer, which is about looks, not scrolling.
      const longer = Math.abs(now[0].top - now[1].top) > Math.max(24, vh * 0.05) && now[0].end && now[1].end;
      const off = Math.abs(now[0].top - now[1].top) > Math.max(24, vh * 0.05) && !longer, pin = !!now[0].pinned !== !!now[1].pinned;
      if (!off && !pin && d.alike < 95) { await sleep(700); shots = await both(sides, (s) => shot(s.page)); d = await cmp(shots[0], shots[1]); }
      // A page that scrolls sideways or inside something we did not find still shows a new picture.
      const moved = await Promise.all(now.map(async (n, i) => n.top !== prev[i].top || (await cmp(last[i], shots[i])).frac > 0.002));
      // One side moving and the other not only matters when the screens end up apart; a small thing animating by itself is not scrolling.
      const stuck = moved[0] !== moved[1] && (d.alike < 95 || Math.abs(now[0].top - now[1].top) > Math.max(24, vh * 0.05));
      if (moved[0] !== moved[1] && !stuck) moved[0] = moved[1] = now[0].top !== prev[0].top || now[1].top !== prev[1].top;
      const note = stuck ? (moved[0] ? 'original moved, copy stayed put' : 'copy moved, original stayed put') : off ? `original at ${now[0].top}px, copy at ${now[1].top}px` : pin ? (now[0].pinned ? 'original keeps something pinned at the top, copy does not' : 'copy keeps something pinned at the top, original does not') : d.alike < 95 ? 'screens look different at this point' : '';
      const check = { kind: 'scroll', what: `wheel step ${step} (original at ${now[0].top}px)`, original: moved[0] ? 'changed' : 'nothing', copy: moved[1] ? 'changed' : 'nothing', alike: d.alike, verdict: !moved[0] && !moved[1] ? 'skipped' : note ? 'different' : 'same', note };
      if (longer) Object.assign(check, { verdict: 'same', note: `both reached the bottom; the copy's page is ${Math.abs(now[1].top - now[0].top)}px ${now[1].top > now[0].top ? 'longer' : 'shorter'}` });
      // Only the pictures differ: that may be how the two pages look anyway, wheel or no wheel. Decided below.
      if (check.verdict === 'different' && !stuck && !off && !pin && !longer) doubt.push({ check, tops: now.map((n) => n.top), shots });
      else await push(check, shots[0], shots[1]);
      prev = now; last = shots;
      if (!moved[0] && !moved[1]) break;
    }
    // For the doubtful steps, load both afresh and jump straight to the same places. If the two are no
    // more alike there, the difference is in how the copy looks (clone-audit's business), not in how it scrolls.
    if (doubt.length && left() > 6000) {
      await reload(sides);
      for (const q of doubt) {
        await both(sides, (s, i) => s.page.evaluate((y) => window.__pi?.to(y), q.tops[i]).catch(() => {}));
        await sleep(350);
        const flat = await both(sides, (s) => shot(s.page)), base = await cmp(flat[0], flat[1]);
        if (q.check.alike >= base.alike - 2) { q.check.verdict = 'same'; q.check.note = `looks different here (${q.check.alike}) but no more than without wheeling (${base.alike})`; }
      }
    } else for (const q of doubt) Object.assign(q.check, { verdict: 'skipped', note: 'looked different, but no time was left to tell looks from scrolling' });
    for (const q of doubt) await push(q.check, q.shots[0], q.shots[1]);
    out.scrollEnd = { original: prev[0].top, copy: prev[1].top };

    // hover: links and thumbnails as well as triggers. Only a desktop has a pointer to hover with.
    if (phone) return;
    const all = await candidates;
    await reload(sides);
    for (const t of sample(all, 8, 2, () => 0)) {
      if (left() < 3000) break;
      await both(sides, (s) => s.page.mouse.move(1, 1));
      const a = await aim(sides, t, 'hover', true);
      if (!a) continue;
      const early = await both(sides, (s) => shot(s.page));
      await sleep(250);
      const s0 = await both(sides, (s) => shot(s.page));
      const masks = await Promise.all([0, 1].map((i) => still(early[i], s0[i])));
      await both(sides, (s, i) => s.page.mouse.move(a.pts[i].x, a.pts[i].y));
      await sleep(500);
      await both(sides, (s) => calm(s.page, 1200));
      const s1 = await both(sides, (s) => shot(s.page));
      const [o, c] = await Promise.all([0, 1].map((i) => grade({ s0: s0[i], s1: s1[i], f0: null, f1: null, nav: null, mask: masks[i] })));
      for (const r of [o, c]) r.did = r.cat === 'nothing' ? 'did nothing' : r.d.frac > 0.05 ? 'changed a large area' : 'changed a little';
      await record(sides, 'hover', label(t), o, c, a);
    }
  }

  const guard = (fn) => fn().catch((e) => { if (left() > 0) out.error = String(e.message).split('\n')[0]; });
  // The hard stop: when the budget is spent the tabs are shut, which ends whatever was still waiting.
  await Promise.race([Promise.all([guard(clicks), guard(rest)]), sleep(budget + 12000)]);
  found([]);
  await Promise.all(open.map((pg) => pg.close().catch(() => {})));
  // A page that moves by itself makes click pictures less certain: say so beside each difference.
  if (out.restless) for (const c of checks) if (c.verdict === 'different' && c.kind !== 'idle') c.note = [c.note, 'page moves by itself'].filter(Boolean).join('; ');
  return out;
}

// ---------------------------------------------------------------------------------------
// One site: pages one after another at each width, the widths side by side.
const browser = await chromium.launch();
const outDir = path.join(root, 'runs', 'interact', ...(SELF ? ['self'] : []));
await mkdir(outDir, { recursive: true });
const GROUPS = { clicks: ['click', 'nested'], keys: ['escape', 'arrow'], hover: ['hover'], scroll: ['scroll'], idle: ['idle'] };
const tally = (checks) => Object.fromEntries(Object.entries(GROUPS).map(([g, kinds]) => { const c = checks.filter((x) => kinds.includes(x.kind) && x.verdict !== 'skipped'); return [g, { same: c.filter((x) => x.verdict === 'same').length, of: c.length }]; }));
const frac = (t) => (t.of ? `${t.same}/${t.of}` : '-');
const report = [];

async function run(site) {
  let srv = null;
  if (SELF) site.copyBase = site.url;
  else if (/^https?:/.test(site.copy)) site.copyBase = site.copy.replace(/\/$/, '');
  else { srv = await serve(site.copy); site.copyBase = srv.url; }
  site.shots = path.join(outDir, site.name);
  site.keyOf = new Map(site.pages.map((p) => [p.path.replace(/index\.html$/, '').replace(/\/+$/, '').toLowerCase() || '/', p.key.replace(/\/+$/, '').toLowerCase() || '/']));
  const step = Math.max(1, Math.floor((site.pages.length - 1) / Math.max(1, perSite - 1)));
  const picks = [site.pages[0], ...site.pages.slice(1).filter((_, i) => i % step === 0)].slice(0, perSite);
  const row = { site: site.name, url: site.url, platform: site.platform, self: SELF, pages: [] };
  const t0 = Date.now();
  await Promise.all(widths.map(async (w) => {
    const phone = w < 700, vh = phone ? 844 : 900;
    const context = await browser.newContext({ viewport: { width: w, height: vh }, deviceScaleFactor: 1, userAgent: phone ? UA_PHONE : UA, isMobile: phone, hasTouch: phone, reducedMotion: 'no-preference' });
    context.vh = vh;
    await context.addInitScript(inject);
    for (let i = 0; i < picks.length; i++) {
      const budget = Math.min(PAGE_MS, (t0 + SITE_MS - Date.now()) / (picks.length - i));
      if (budget < 10000) { row.pages.push({ page: picks[i].key, url: picks[i].url, width: w, checks: [], error: 'site ran out of time' }); continue; }
      const copyUrl = SELF ? picks[i].url : site.copyBase + picks[i].path;
      row.pages.push(await testPage(context, site, picks[i], w, copyUrl, budget).catch((e) => ({ page: picks[i].key, url: picks[i].url, width: w, checks: [], error: String(e.message).split('\n')[0] })));
    }
    await context.close().catch(() => {});
  }));
  srv?.close();
  const checks = row.pages.flatMap((p) => p.checks);
  row.tally = tally(checks);
  row.seconds = Math.round((Date.now() - t0) / 1000);
  const bad = checks.filter((c) => c.verdict === 'different' && c.kind !== 'idle').sort((a, b) => (a.alike ?? 0) - (b.alike ?? 0))[0];
  row.worst = bad ? `${bad.kind} ${bad.what}` : '';
  const errs = row.pages.filter((p) => p.error).map((p) => p.error);
  console.log(`\n${site.name}  clicks ${frac(row.tally.clicks)} same · keys ${frac(row.tally.keys)} · hover ${frac(row.tally.hover)} · scroll ${frac(row.tally.scroll)} · idle ${frac(row.tally.idle)}${bad ? ` · worst: ${row.worst.slice(0, 90)}` : ''}${errs.length ? ` · ${errs.length} page(s) with errors: ${errs[0]}` : ''}  (${row.seconds}s)\n`);
  report.push(row);
}

// What to run over: the benchmark, or one site given on the command line.
let sites = [];
if (flag('--original')) {
  const url = flag('--original'), copy = flag('--copy', '');
  const s = { name: flag('--name', new URL(url).hostname.replace(/^www\./, '')), url, platform: '?', copy, pages: [{ key: new URL(url).pathname.replace(/(.)\/$/, '$1'), url, path: '/' }] };
  const list = copy && !/^https?:/.test(copy) ? path.join(path.resolve(copy), '..', 'pages.json') : '';
  if (list && (await exists(list))) s.pages = JSON.parse(await readFile(list, 'utf8')).pages.filter((p) => p.bytes);
  if (!SELF && !copy) { console.error('--copy <dist dir | http url> is needed (or --self)'); process.exit(1); }
  sites = [s];
} else {
  sites = JSON.parse(await readFile(path.join(root, 'bench', 'sites.json'), 'utf8'));
  if (flag('--only')) sites = sites.filter((s) => flag('--only').split(',').includes(s.name));
  for (const s of sites) {
    const dir = path.join(root, 'runs', 'clone', s.name, 'clone');
    s.copy = path.join(dir, 'dist');
    s.pages = (await exists(path.join(dir, 'pages.json'))) ? JSON.parse(await readFile(path.join(dir, 'pages.json'), 'utf8')).pages.filter((p) => p.bytes) : [];
  }
}
for (const s of sites.filter(never)) console.log(`${s.name}: skipped, its host does not want us`);
const todo = sites.filter((s) => !never(s) && s.pages.length);
const started = Date.now();
await Promise.all(Array.from({ length: concurrency }, async () => { while (todo.length) { const s = todo.shift(); await run(s).catch((e) => console.log('ERROR', s.name, e.message)); } }));
await browser.close();

// ---------------------------------------------------------------------------------------
// The report: a table, overall percentages, and the commonest failures so fixes can be ranked.
report.sort((a, b) => sites.findIndex((s) => s.name === a.site) - sites.findIndex((s) => s.name === b.site));
const total = tally(report.flatMap((r) => r.pages.flatMap((p) => p.checks)));
const pct = (t) => (t.of ? `${Math.round((t.same / t.of) * 100)}%` : '-');
const failures = new Map();
for (const r of report) for (const p of r.pages) for (const c of p.checks) {
  if (c.verdict !== 'different') continue;
  const what = c.kind === 'scroll' || c.kind === 'idle' ? c.note.split(';')[0].replace(/\d+px/g, 'N px') : `original ${c.did.original}, copy ${c.did.copy}${c.did.original === c.did.copy ? ' but it looks different' : ''}`;
  const k = `${c.kind}: ${what}`;
  const f = failures.get(k) || failures.set(k, { kind: c.kind, what, count: 0, sites: new Set(), example: null }).get(k);
  f.count++; f.sites.add(r.site);
  f.example ||= { site: r.site, page: p.page, width: p.width, what: c.what, alike: c.alike, note: c.note, picture: c.picture ? path.join(r.site, c.picture) : undefined };
}
const ranked = [...failures.values()].sort((a, b) => b.count - a.count).map((f) => ({ ...f, sites: [...f.sites] }));
const file = path.join(outDir, flag('--original') ? `report-${sites[0].name}.json` : 'report.json');
await writeFile(file, JSON.stringify({ when: new Date().toISOString(), self: SELF, widths, pagesPerSite: perSite, maxTriggers, seconds: Math.round((Date.now() - started) / 1000), total, failures: ranked, sites: report }, null, 1));

console.log(`${'site'.padEnd(20)} ${'clicks'.padStart(8)} ${'keys'.padStart(7)} ${'hover'.padStart(7)} ${'scroll'.padStart(8)} ${'idle'.padStart(6)}  worst`);
for (const r of report) console.log(`${r.site.padEnd(20)} ${frac(r.tally.clicks).padStart(8)} ${frac(r.tally.keys).padStart(7)} ${frac(r.tally.hover).padStart(7)} ${frac(r.tally.scroll).padStart(8)} ${frac(r.tally.idle).padStart(6)}  ${r.worst.slice(0, 70)}`);
console.log(`${(SELF ? 'OVERALL (self)' : 'OVERALL').padEnd(20)} ${frac(total.clicks).padStart(8)} ${frac(total.keys).padStart(7)} ${frac(total.hover).padStart(7)} ${frac(total.scroll).padStart(8)} ${frac(total.idle).padStart(6)}`);
console.log(`\nclicks ${pct(total.clicks)} same · keys ${pct(total.keys)} · hover ${pct(total.hover)} · scroll ${pct(total.scroll)} · idle ${pct(total.idle)} (not scored)   ${Math.round((Date.now() - started) / 1000)}s   ${path.relative(root, file)}`);
if (ranked.length) {
  console.log('\nMost common differences:');
  for (const f of ranked.slice(0, 25)) console.log(`${String(f.count).padStart(4)}×  ${f.kind.padEnd(7)} ${f.what}   [${f.sites.length} site(s)]  e.g. ${f.example.site} ${f.example.page} @${f.example.width}: ${f.example.what.slice(0, 80)}`);
}
process.exit(0);
