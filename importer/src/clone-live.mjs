#!/usr/bin/env node
// Copy a site and keep it alive: for sites somebody wrote by hand (React,
// Next, Vue, Svelte, plain scripts) rather than made on a site-builder. The
// site's own code is kept and everything it loads is mirrored, so the copy
// behaves like the original by construction (what opens on a click, what
// changes on scroll) and needs nothing from the original host.
//
//   node src/clone-live.mjs https://site.example [--out runs/live/site.example] [--max-pages 120] [--budget 30] [--no-check]
//
// Every page is opened in a real browser at desktop and phone width, scrolled
// through, and everything on it that can be pressed is pressed, while every
// answer the network gives is written down. Each answer becomes a file of
// the copy: at its own path when a plain static host would serve it from
// there, otherwise under _portable/x/ with a line in a manifest that
// clone-live-runtime.js (loaded first by every page) uses to send the site's
// requests to the copy. Saved pages and stylesheets are pointed at the copy;
// scripts are left as they are.
//
// Writes <out>/clone/dist/ (the site), pages.json (as clone.mjs does, with
// mode "live"), live.json (where every answer is kept, and which files are
// the sizes of one picture), original/ (pictures of the original pages) and,
// from clone-live-check.mjs, live-check.json: the verdict on whether this
// copy can stand in for the original, or the static copier should be used.

import { chromium } from 'playwright';
import sharp from 'sharp';
import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile, copyFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { calm, checkLive, clickables, scrollBoxes, shotName, stillShot, NOISE, UA, UA_PHONE, VIEW, PHONE } from './clone-live-check.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const bare = (h) => h.replace(/^www\./, '').toLowerCase();
const sha = (s) => createHash('sha1').update(s).digest('hex');
// What a POST sent, as a short name (clone-live-runtime.js works out the same one in the page).
function hash(s) {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); h1 = Math.imul(h1 ^ c, 2654435761); h2 = Math.imul(h2 ^ c, 1597334677); }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

// One page of the site <-> one folder of the copy. Same rules as clone.mjs.
const NOT_PAGE = /\.(jpe?g|png|gif|webp|avif|svg|pdf|zip|mp4|mov|mp3|wav|css|js|json|xml|ico|woff2?|ttf|otf|docx?|xlsx?)$/i;
const NOT_PAGE_PATH = /(^|\/)(cart|checkout|account|login|search|wp-admin|wp-login\.php|cdn-cgi)(\/|$)/i;
const EXT = { 'text/html': '.html', 'text/css': '.css', 'text/javascript': '.js', 'application/javascript': '.js', 'application/x-javascript': '.js', 'application/json': '.json', 'text/plain': '.txt', 'text/x-component': '.txt', 'text/xml': '.xml', 'application/xml': '.xml', 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/avif': '.avif', 'image/gif': '.gif', 'image/svg+xml': '.svg', 'image/x-icon': '.ico', 'image/vnd.microsoft.icon': '.ico', 'font/woff2': '.woff2', 'font/woff': '.woff', 'application/font-woff2': '.woff2', 'application/font-woff': '.woff', 'font/ttf': '.ttf', 'font/otf': '.otf', 'application/vnd.ms-fontobject': '.eot', 'video/mp4': '.mp4', 'video/webm': '.webm', 'video/quicktime': '.mov', 'audio/mpeg': '.mp3', 'audio/mp4': '.m4a', 'audio/wav': '.wav', 'application/pdf': '.pdf', 'application/wasm': '.wasm', 'model/gltf-binary': '.glb', 'application/manifest+json': '.webmanifest' };
const FILE_EXT = /\.(js|mjs|css|json|png|jpe?g|gif|webp|avif|svg|ico|bmp|woff2?|ttf|otf|eot|mp4|webm|mov|m4v|ogv|mp3|m4a|wav|ogg|pdf|txt|xml|glb|gltf|wasm|map|vtt|webmanifest|zip|docx?|xlsx?|html?)$/i;
const FETCHABLE = /\.(css|png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf|otf|eot|mp4|webm|mov|m4v|mp3|m4a|wav|pdf|zip|docx?|xlsx?|vtt|glb|gltf)$/i;
const SIZE_PARAM = new Set(['w', 'q', 'h', 'width', 'height', 'quality', 'dpr', 'fit', 'fm', 'format', 'auto', 'resize', 'size']);
const BUST_PARAM = new Set(['_rsc', 'v', 't', '_', 'cb', 'ver', 'ts', 'dpl', 'cachebust', 'cacheBust', 'nocache', 'timestamp', 'rnd', 'rand']);
const MAX_FILE = 200 * 1024 * 1024;
const typeOf = (t) => (t || '').split(';')[0].trim().toLowerCase();
const tidy = (m) => String(m).split('\n')[0].replace(/https?:\/\/[^\s)'"]+/g, '<url>').replace(/\d+/g, '#').slice(0, 200);

// ---------- which site-builder, if any ----------
// Live copying is meant for sites that are on none of these (platform null): a site-builder's
// scripts expect their own servers behind them, and the static copier does those sites better.
// Each: name, a pattern for the addresses a page loads its scripts, styles and pictures from, and
// a pattern for the markup itself. (A mere link to somebody's Behance or Tumblr proves nothing.)
const PLATFORMS = [
  ['squarespace', /static1\.squarespace\.com|assets\.squarespace\.com|squarespace-cdn\.com/i, /Static\.SQUARESPACE_CONTEXT|<!-- This is Squarespace/],
  ['wix', /static\.wixstatic\.com|static\.parastorage\.com/i, /wix-warmup-data|content="Wix\.com Website Builder"/i],
  ['cargo', /freight\.cargo\.site|static\.cargo\.site|cargocollective\.com\/|cargo\.site\/(assets|_jsapps|libs)/i, /content="Cargo|__cargo_context__|window\.__cargo|Cargo\.API/],
  ['webflow', /website-files\.com|assets\.webflow\.com|webflow\.(js|css)/i, /data-wf-site=|data-wf-page=|content="Webflow"/i],
  ['format', /format-assets\.com|format\.creatorcdn\.com|4ormat/i, /content="Format"|_4ORMAT/],
  ['adobe-portfolio', /cdn\.myportfolio\.com|pro2-bar-s3-cdn-cf|use\.typekit\.net\/ik\/.*myportfolio/i, /content="Adobe Portfolio"|myportfolio\.com/i],
  ['wordpress-com', /s[0-2]\.wp\.com|\.files\.wordpress\.com|wpcomstaticx?/i, /content="WordPress\.com"/i],
  ['shopify', /cdn\.shopify\.com|\/cdn\/shop\//i, /Shopify\.theme|shopify-section/],
  ['framer', /framerusercontent\.com|framer\.com\/m\//i, /content="Framer|data-framer-(name|hydrate|appear)/i],
  ['readymag', /readymag\.com|rmcdn\d?\.net/i, /content="Readymag"/i],
  ['carrd', /carrd\.co\//i, /content="Carrd"/i],
  ['weebly', /editmysite\.com|weeblycloud\.com|cdn\d*\.weebly\.com/i, /_W\.configDomain|wsite-/],
  ['godaddy', /img1\.wsimg\.com/i, /content="(Starfield Technologies; )?Go Daddy Website Builder/i],
  ['tumblr', /assets\.tumblr\.com|static\.tumblr\.com/i, /content="Tumblr"|tumblr-theme/i],
  ['blogger', /blogger\.com\/(static|dyn-css)|blogblog\.com/i, /content=["']blogger["']/i],
  ['google-sites', /sites\.google\.com\/|gstatic\.com\/atari/i, /content="Google Sites"/i],
  ['strikingly', /strikinglycdn\.com/i, /content="Strikingly"/i],
  ['jimdo', /jimstatic\.com|jimcdn\.com|assets\.jimdo/i, /content="Jimdo/i],
  ['tilda', /tildacdn\.(com|net|info)/i, /content="Tilda/i],
  ['duda', /multiscreensite\.com|cdn-website\.com/i, /dudaone|dmBody/],
  ['showit', /static\.showit\.co|lib\.showit\.co/i, /content="Showit/i],
  ['pixieset', /pixieset\.com|pixiesetcdn/i, null],
  ['smugmug', /cdn\.smugmug\.com|smugmug\.com\/include/i, /content="SmugMug/i],
  ['zenfolio', /zenfolio\.com\/|zenfoliosite/i, null],
  ['bigcartel', /bigcartel\.(com|net)\//i, null],
  ['portfoliobox', /portfoliobox\.(net|io)\//i, /content="Portfoliobox/i],
  ['fabrik', /fabrik\.io\/|fabrikmagic/i, null],
  ['carbonmade', /carbon-media\.accelerator\.net|carbonmade\.com\//i, null],
  ['notion', /notion\.(so|site)\/|super\.so\//i, /content="Super"/i],
  ['hostinger', /cdn\.zyrosite\.com|zyrosite\.com\//i, /content="Hostinger Website Builder/i],
  ['ucraft', /ucraft\.(com|net)\//i, /content="Ucraft/i],
  ['webnode', /webnode\.(com|page)\/|d\d+-a\.sdn\.cz/i, /content="Webnode/i],
  ['site123', /site123\.(com|me)\//i, null],
  ['mmm-page', /mmm\.page\//i, null],
  ['hotglue', /hotglue\.me\//i, /content="hotglue/i],
  ['wordpress', /\/wp-content\/|\/wp-includes\//i, /content="WordPress/i],
];
const FRAMEWORKS = [
  ['next', /\/_next\/static\/|__NEXT_DATA__|self\.__next_f/], ['nuxt', /\/_nuxt\/|__NUXT__|id="__nuxt"/], ['gatsby', /id="___gatsby"|\/page-data\/|content="Gatsby/],
  ['astro', /astro-island|content="Astro|\/_astro\//], ['sveltekit', /__sveltekit|\/_app\/immutable\//], ['remix', /__remixContext|__reactRouterContext/],
  ['vite', /type="module"[^>]*src="[^"]*\/assets\/index-[\w-]+\.js|src="[^"]*\/assets\/index-[\w-]+\.js"[^>]*type="module"/], ['create-react-app', /\/static\/js\/main\.[0-9a-f]+\.(chunk\.)?js/], ['vue', /id="app"[^>]*data-v-app|data-v-[0-9a-f]{8}/],
  ['angular', /ng-version=/], ['hugo', /content="Hugo/], ['jekyll', /content="Jekyll/], ['eleventy', /content="Eleventy/], ['kirby', /content="Kirby/], ['jquery', /jquery[.-][\w.-]*js|\/jquery\.js/i],
];
// `input` is an address, or the HTML of a home page already fetched.
export async function platformOf(input) {
  let html = input, headers = {};
  if (/^https?:\/\/\S+$/i.test(String(input).trim())) {
    try {
      const res = await fetch(String(input).trim(), { headers: { 'user-agent': UA, accept: 'text/html,*/*' }, redirect: 'follow', signal: AbortSignal.timeout(20000) });
      html = await res.text();
      headers = Object.fromEntries(res.headers);
      headers[':url'] = res.url; headers[':status'] = String(res.status);
    } catch (e) { return { platform: null, evidence: [], framework: null, error: String(e.message || e) }; }
  }
  html = String(html || '');
  const head = `${headers.server || ''} ${headers['x-powered-by'] || ''} ${Object.keys(headers).join(' ')}`;
  const evidence = [];
  let platform = null;
  const byHeader = [['squarespace', /squarespace/i], ['wix', /x-wix-|pepyaka/i], ['shopify', /x-shopify|x-shopid/i], ['webflow', /webflow/i], ['wordpress-com', /x-ac\b|wordpress\.com/i], ['weebly', /weebly/i], ['framer', /framer/i], ['cargo', /cargo/i]];
  for (const [name, re] of byHeader) { const m = re.exec(head); if (m) { platform = name; evidence.push(`header: ${m[0]}`); break; } }
  const gen = /<meta[^>]+name=["']generator["'][^>]*content=["']([^"']+)/i.exec(html) || /<meta[^>]+content=["']([^"']+)["'][^>]*name=["']generator["']/i.exec(html);
  if (gen) evidence.push(`generator: ${gen[1]}`);
  // What the page loads, apart from what it merely links to or says.
  const loads = [...html.matchAll(/<(?:script|link|img|source|video|iframe)\b[^>]*?\s(?:src|href|data-src|srcset)\s*=\s*["']?([^"'\s>]+)/gi)].map((m) => m[1]).join('\n') + '\n' + [...html.matchAll(/url\(\s*["']?([^"')\s]+)/gi)].map((m) => m[1]).join('\n');
  for (const [name, byLoad, byMarkup] of PLATFORMS) {
    const m = (byLoad && byLoad.exec(loads)) || (byMarkup && byMarkup.exec(html));
    if (!m) continue;
    // A WordPress site run by its owner is not a site-builder site, but is named, since the caller treats it with more caution.
    if (!platform || (platform === 'wordpress' && name !== 'wordpress')) platform = name;
    evidence.push(`${name}: ${m[0].slice(0, 60)}`);
    if (evidence.length > 6) break;
  }
  // Hosted WordPress names itself in both ways; the hosted kind wins.
  if (evidence.some((e) => e.startsWith('wordpress-com')) && platform === 'wordpress') platform = 'wordpress-com';
  const framework = FRAMEWORKS.filter(([, re]) => re.test(html)).map(([n]) => n);
  return { platform, evidence, framework: framework.length ? framework : null, server: headers.server || null, finalUrl: headers[':url'] || null, status: headers[':status'] ? Number(headers[':status']) : null, html: headers[':url'] ? html : undefined };
}

// ---------- pointing saved text at the copy ----------
const unent = (s) => s.replace(/&(amp|quot|lt|gt|apos|#39|#x27|#x2F|#47);/gi, (m, n) => ({ amp: '&', quot: '"', lt: '<', gt: '>', apos: "'", '#39': "'", '#x27': "'", '#x2f': '/', '#47': '/' })[n.toLowerCase()]);
const ent = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
// The choices in a srcset, read the way a browser reads them (an address may hold commas).
function parseSrcset(v) {
  const out = [];
  let s = v;
  for (;;) {
    s = s.replace(/^[\s,]+/, '');
    if (!s) break;
    let u = s.match(/^\S+/)[0];
    s = s.slice(u.length);
    if (/,$/.test(u)) { out.push({ u: u.replace(/,+$/, ''), d: '' }); continue; }
    const d = s.match(/^[^,]*/)[0];
    s = s.slice(d.length);
    out.push({ u, d: d.trim() });
  }
  return out;
}
const TAG = /<!--[\s\S]*?-->|<(script|style)\b((?:"[^"]*"|'[^']*'|[^'">])*)>([\s\S]*?)<\/\1\s*>|<([a-zA-Z][^\s/>]*)((?:"[^"]*"|'[^']*'|[^'">])*)>/gi;
const ATTR = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
// Every attribute of a tag is offered to `fn(name, value)`: undefined keeps it, null drops it, a string replaces it.
function mapAttrs(attrs, fn) {
  return attrs.replace(ATTR, (m, name, a, b, c) => {
    const raw = a ?? b ?? c;
    const out = fn(name.toLowerCase(), raw == null ? null : unent(raw));
    return out === undefined ? m : out === null ? '' : `${name}="${ent(out)}"`;
  });
}
const attrOf = (attrs, name) => { let v; attrs.replace(ATTR, (m, n, a, b, c) => { if (v === undefined && n.toLowerCase() === name) v = unent(a ?? b ?? c ?? ''); return m; }); return v; };
const TRACKER_INLINE = /cdn-cgi\/challenge-platform|__CF\$cv\$params|googletagmanager\.com|google-analytics\.com|GoogleAnalyticsObject|gtag\s*\(\s*['"](js|config)|fbq\s*\(\s*['"]init|hotjar\.com|clarity\.ms|_paq\.push|plausible\.io|window\.dataLayer\s*=\s*window\.dataLayer|mixpanel\.init|_hsq|static\.cloudflareinsights|statcounter|snaptr\(|ttq\.load/;

// ---------- the copy ----------
export async function cloneLive({ url, out, maxPages = 120, log = console.log, budget = 30, concurrency = 3, check = true } = {}) {
  const t0 = Date.now();
  const pre = await platformOf(url);
  if (pre.error || !pre.finalUrl) throw new Error(`Could not load ${url}: ${pre.error || 'no answer'}. The site may be down or limiting visits; try again in a few minutes.`);
  if (pre.status >= 400) throw new Error(`Could not load ${url}: the site answered with status ${pre.status}.`);
  const start = new URL(pre.finalUrl);
  const ORIGIN = start.origin;
  const host = bare(start.host);
  out = path.resolve(out || path.join(here, '..', 'runs', 'live', host), 'clone');
  const dist = path.join(out, 'dist');
  const sameSite = (u) => { try { const x = u instanceof URL ? u : new URL(u); return /^https?:$/.test(x.protocol) && bare(x.host) === host; } catch { return false; } };
  // One spelling for every address of the site itself (with or without www, http or https).
  const canon = (u) => { const x = new URL(u); x.hash = ''; return sameSite(x) ? ORIGIN + x.pathname + x.search : x.href; };
  function pageKey(u) {
    let x;
    try { x = new URL(u, start); } catch { return null; }
    if (!sameSite(x)) return null;
    let p;
    try { p = decodeURIComponent(x.pathname); } catch { return null; }
    p = p.replace(/\/index\.html?$/i, '/').replace(/\/+$/, '');
    if (NOT_PAGE.test(p) || NOT_PAGE_PATH.test(p)) return null;
    return p || '/';
  }

  await rm(out, { recursive: true, force: true });
  await mkdir(path.join(dist, '_portable', 'x'), { recursive: true });
  await writeFile(path.join(dist, '_portable', 'live.js'), await readFile(path.join(here, 'clone-live-runtime.js'), 'utf8'));
  await writeFile(path.join(dist, '_portable', 'edits.css'), '/* Changes to the look of the whole site go here. Every page loads this file last. */\n');
  await writeFile(path.join(dist, '_portable', 'edits.json'), '{ "text": [], "images": [] }\n');

  // ---------- writing down what the network answers ----------
  const entries = new Map();    // request -> where its answer is kept
  const redirects = new Map();  // address -> the address it sent the browser on to
  const broken = new Set();     // what the original itself fails to serve
  const again = new Map();      // answers that could not be read as they arrived: fetched once more at the end
  const cut = new Map();        // requests cut short before any answer came
  const notMirrored = [];       // what could not be brought over at all
  const embeds = new Set();     // players and widgets from elsewhere, left where they are
  const bodies = new Set();
  const taken = new Map();      // file paths in use (lower case: some disks do not tell A from a)
  const dirs = new Set();
  const asked = new WeakMap();  // page -> how many new things it has asked for
  const flying = new WeakMap(); // page -> requests not yet answered
  const everAsked = new WeakMap(); // page -> everything it has asked for
  taken.set('/_portable', 'dir'); dirs.add('/_portable');

  // Where an answer goes. Its own path when a plain static host would serve it from there.
  function place(e, type) {
    const u = new URL(e.url);
    const own = (() => {
      if (e.method !== 'GET' || !sameSite(u)) return null;
      let p;
      try { p = decodeURIComponent(u.pathname); } catch { return null; }
      if (p.includes('\0') || p.includes('\\') || p.startsWith('/_portable') || p.length > 900) return null;
      const html = type === 'text/html' || type === 'application/xhtml+xml';
      let file;
      if (html && !/\.html?$/i.test(p)) file = p.replace(/\/+$/, '') + '/index.html';
      else if (p.endsWith('/')) return null;
      else if (FILE_EXT.test(p) || (path.extname(p) && EXT[type] === path.extname(p).toLowerCase())) file = p;
      else return null;
      // The query is lost on a static host: only the first answer for a path may have the path.
      if (u.search && html) return null;
      const segs = file.split('/').slice(1);
      if (segs.some((s) => !s || s === '.' || s === '..' || Buffer.byteLength(s) > 200)) return null;
      const low = file.toLowerCase();
      if (taken.has(low)) return null;
      for (let i = 1; i < segs.length; i++) { const d = '/' + segs.slice(0, i).join('/').toLowerCase(); if (taken.get(d) === 'file') return null; }
      for (let i = 1; i < segs.length; i++) { const d = '/' + segs.slice(0, i).join('/').toLowerCase(); taken.set(d, 'dir'); }
      taken.set(low, 'file');
      return { file, web: html && !/\.html?$/i.test(p) ? u.pathname : u.pathname };
    })();
    if (own) { e.file = own.file; e.path = own.web; e.own = true; return; }
    let ext = EXT[type] || '';
    if (!ext) { const m = /\.[a-z0-9]{1,8}$/i.exec(u.pathname); ext = m ? m[0].toLowerCase() : '.bin'; }
    e.file = e.path = `/_portable/x/${sha(e.key).slice(0, 16)}${ext}`;
  }
  const sameBytes = new Map();
  const unbust = (key) => { const q = key.indexOf('?'); if (q < 0) return key; const keep = key.slice(q + 1).split('&').filter((p) => p && !BUST_PARAM.has(p.split('=')[0])); return key.slice(0, q) + (keep.length ? '?' + keep.join('&') : ''); };
  async function store(e, body, type) {
    e.type = type;
    place(e, type);
    // The same picture asked for under several addresses (sizes a server did not really make) is kept once.
    if (!e.own) {
      // (Text that will be pointed at the copy is only shared between addresses that differ in nothing but a cache-defeating part.)
      const texty = /html|css|javascript|json/.test(type) || /\.(css|m?js|json|html?)$/i.test(e.file);
      const h = sha(body) + path.extname(e.file) + (texty ? unbust(e.key) : '');
      if (sameBytes.has(h)) { e.file = e.path = sameBytes.get(h); e.bytes = body.length; e.shared = true; e.pending = false; return; }
      sameBytes.set(h, e.file);
    }
    const f = path.join(dist, e.file);
    await mkdir(path.dirname(f), { recursive: true });
    await writeFile(f, body);
    e.bytes = body.length;
    e.pending = false;
  }
  const keyOf = (method, url, post) => (method === 'GET' ? canon(url) : `${method} ${canon(url)}${post != null ? ' ' + hash(post) : ''}`);

  function onRequest(req) {
    const u = req.url();
    if (!/^https?:/.test(u)) return;
    let page; try { page = req.frame().page(); } catch { return; }
    if (!flying.has(page)) flying.set(page, new Set());
    flying.get(page).add(req);
    if (!everAsked.has(page)) everAsked.set(page, new Set());
    const mine = everAsked.get(page);
    if (!mine.has(req.method() + u)) { mine.add(req.method() + u); asked.set(page, (asked.get(page) || 0) + 1); }
  }
  const landed = (req) => { try { flying.get(req.frame().page())?.delete(req); } catch {} };
  function onResponse(res) {
    const req = res.request();
    const u = req.url();
    if (!/^https?:/.test(u) || NOISE.test(u)) return;
    const method = req.method();
    if (method === 'OPTIONS' || method === 'HEAD') return;
    // What a player from another site asks for inside its own frame stays that site's business.
    let frame; try { frame = req.frame(); } catch { return; }
    try {
      const top = frame.page().mainFrame();
      if (frame !== top) {
        const inFrame = req.isNavigationRequest() ? u : frame.url();
        if (!sameSite(inFrame) && /^https?:/.test(inFrame)) { embeds.add(new URL(inFrame).host); return; }
        let f = frame; while (f && f !== top) { const fu = f.url(); if (/^https?:/.test(fu) && !sameSite(fu)) { embeds.add(new URL(fu).host); return; } f = f.parentFrame(); }
      }
    } catch { return; }
    const status = res.status();
    const headers = res.headers();
    if (status >= 300 && status < 400) { if (headers.location) { try { redirects.set(keyOf(method, u, req.postData()), canon(new URL(headers.location, u).href)); } catch {} } return; }
    // The site saying "too many visits", or shutting the door on a page: stop asking, at once.
    if (sameSite(u) && (status === 429 || (status === 403 && req.resourceType() === 'document' && frame === frame.page().mainFrame())) && !site.refused) { site.refused = status; log(`  the site answered ${status} (it is limiting or refusing visits): stopping here`); }
    if (status >= 400) { broken.add(canon(u)); return; }
    if (status === 204 || status === 304) return;
    const post = method === 'GET' ? null : req.postData();
    const key = keyOf(method, u, post);
    if (entries.has(key)) return;
    const e = { key, method, url: canon(u), kind: req.resourceType(), pending: true, ctype: headers['content-type'] || '' };
    entries.set(key, e);
    if (method !== 'GET') entries.set(`${method} ${canon(u)}`, entries.get(`${method} ${canon(u)}`) || e);
    const type = typeOf(headers['content-type']);
    // What the site said about a data answer that its scripts may look at.
    if (/^(fetch|xhr)$/.test(e.kind)) {
      const keep = {};
      for (const [k, v] of Object.entries(headers)) if (/^x-(nextjs|next|middleware|nuxt|remix|sveltekit)-|^content-language$/.test(k)) keep[k] = v;
      if (Object.keys(keep).length) e.headers = keep;
      const rh = req.headers();
      if (rh.rsc) e.vary = `${rh['next-router-prefetch'] || '0'}|${rh['next-router-segment-prefetch'] || ''}`;
    }
    const size = Number(headers['content-length'] || 0);
    if (size > MAX_FILE) { entries.delete(key); notMirrored.push({ url: u, why: `too large (${Math.round(size / 1048576)} MB)` }); return; }
    // A film arrives in pieces as it plays; the whole of it is fetched afterwards.
    if (status === 206 || headers['content-range'] || (e.kind === 'media' && size > 8 * 1048576)) { again.set(key, { e, type, referer: req.headers().referer }); return; }
    // The browser sometimes hands back nothing, or less than was sent (answers to early "preload" requests): those are asked for again.
    const short = (body) => !body.length || (size && !headers['content-encoding'] && body.length < size);
    const p = res.body().then((body) => (short(body) ? again.set(key, { e, type, referer: req.headers().referer }) : store(e, body, type)), () => { again.set(key, { e, type, referer: req.headers().referer }); });
    bodies.add(p);
    p.finally(() => bodies.delete(p));
  }

  const turns = new WeakMap(), spinning = new WeakSet();
  const browser = await chromium.launch();
  const inPage = { host, ext: NOT_PAGE.source };
  // Nothing a visit does may leave a mark: no new windows, nothing sent, nothing downloaded.
  const guard = ({ host, ext }) => {
    const bare = (h) => h.replace(/^www\./, '').toLowerCase();
    const notPage = new RegExp(ext, 'i');
    window.open = () => null;
    window.print = () => {};
    document.addEventListener('submit', (e) => { e.preventDefault(); e.stopImmediatePropagation(); }, true);
    try { HTMLFormElement.prototype.submit = function () {}; HTMLFormElement.prototype.requestSubmit = function () {}; } catch {}
    document.addEventListener('click', (e) => {
      const a = e.target && e.target.closest && e.target.closest('a[href]');
      if (!a) return;
      const h = a.getAttribute('href') || '';
      if (/^(mailto:|tel:|sms:|javascript:)/i.test(h) || a.hasAttribute('download') || (a.host && bare(a.host) !== host) || notPage.test(a.pathname || '')) e.preventDefault();
      else if (a.target && a.target !== '_self') a.removeAttribute('target');
    }, true);
  };
  async function visitor(phone) {
    const context = await browser.newContext({ viewport: phone ? PHONE : VIEW, deviceScaleFactor: phone ? 2 : 1, isMobile: phone, hasTouch: phone, userAgent: phone ? UA_PHONE : UA, serviceWorkers: 'block', acceptDownloads: false });
    await context.addInitScript(guard, inPage);
    await context.route('**/*', (route) => {
      const req = route.request();
      const u = req.url();
      if (NOISE.test(u)) return route.abort();
      // A page that sends the browser round in circles (to itself, over and over) is stopped: every lap is a request the host has to answer.
      try {
        if (req.isNavigationRequest() && req.frame() === req.frame().page().mainFrame()) {
          const page = req.frame().page(), now = Date.now();
          const laps = (turns.get(page) || []).filter((t) => now - t < 4000);
          laps.push(now); turns.set(page, laps);
          if (laps.length > 5) { spinning.add(page); return route.abort(); }
        }
      } catch {}
      // A click that would leave the site is stopped at the door.
      try { if (req.isNavigationRequest() && req.frame() === req.frame().page().mainFrame() && !sameSite(u)) return route.abort(); } catch {}
      return route.continue();
    });
    context.on('request', onRequest);
    context.on('requestfinished', landed);
    context.on('requestfailed', (req) => {
      landed(req);
      const u = req.url(), f = req.failure()?.errorText || '';
      if (!/^https?:/.test(u) || NOISE.test(u)) return;
      if (!/ERR_ABORTED|BLOCKED_BY_CLIENT/i.test(f)) { broken.add(canon(u)); return; }
      // Asked for, then cut short (by the page moving on, or by us): it is fetched at the end all the same.
      if (req.method() !== 'GET' || !/^(image|media|font|stylesheet|script|fetch|xhr)$/.test(req.resourceType())) return;
      try { const fr = req.frame(); if (fr !== fr.page().mainFrame() && !sameSite(fr.url())) return; } catch { return; }
      const key = canon(u);
      if (!entries.has(key) && !again.has(key) && !/[?&]_rsc=/.test(u)) cut.set(key, { referer: req.headers().referer, kind: req.resourceType() });
    });
    context.on('response', onResponse);
    return context;
  }
  // Every visit is a visitor who has never been before: what one page's presses leave behind (a
  // dark mode switched on, a banner dismissed) must not colour the next page's picture.
  const open = async (phone) => {
    const c = await visitor(phone);
    let first = true;
    // A window the site opens by itself is shut again.
    c.on('page', (p) => { if (first) first = false; else p.close().catch(() => {}); });
    const p = await c.newPage();
    p.on('dialog', (d) => d.dismiss().catch(() => {}));
    p.on('download', (d) => d.cancel().catch(() => {}));
    return p;
  };
  const fetcher = await browser.newContext({ userAgent: UA });

  // ---------- the pages ----------
  const queue = ['/'];
  const urlOf = new Map([['/', start.href.split('#')[0]]]);
  const seen = new Set(queue);
  const pages = [];
  const nameOf = new Map();
  const errorsThere = {};
  const site = { router: null, dull: new Map(), refused: 0 };
  const enqueue = (links, from, names) => {
    for (const l of links) {
      const abs = (() => { try { return new URL(l, from).href; } catch { return null; } })();
      const key = abs && pageKey(abs);
      if (!key) continue;
      if (names?.[l] && !nameOf.has(key)) nameOf.set(key, names[l]);
      if (seen.has(key)) continue;
      seen.add(key); queue.push(key); urlOf.set(key, abs.split('#')[0]);
    }
  };
  // Where a page of the copy is: a folder, or for an address ending .html the file itself.
  const copyPath = (key) => (/\.html?$/i.test(key) ? key.split('/').map(encodeURIComponent).join('/') : key === '/' ? '/' : key.split('/').map(encodeURIComponent).join('/') + '/');
  const listed = () => pages.map(({ links, names, errors, final, ...p }) => ({ ...p, name: nameOf.get(p.key) || null, path: copyPath(p.key) }));
  let noting = Promise.resolve();
  const notePartial = () => { noting = noting.then(() => writeFile(path.join(out, 'pages.partial.json'), JSON.stringify({ url: start.href, host, mode: 'live', partial: true, found: Math.min(queue.length, maxPages), pages: listed() }))).catch(() => {}); };

  // A picture of the whole page as someone scrolling down it sees it (as clone.mjs takes it).
  async function wholeShot(page, file, h, view, boxed) {
    const snap = () => page.screenshot({ type: 'jpeg', quality: 80, scale: 'css' });
    const parts = [{ buf: await snap(), top: 0, skip: 0 }];
    const hid = await page.evaluate(() => {
      const list = [];
      for (const el of document.querySelectorAll('body *')) {
        const pos = getComputedStyle(el).position;
        if (pos === 'fixed' || (pos === 'sticky' && el.getBoundingClientRect().top < 120)) { list.push([el, el.style.getPropertyValue('visibility'), el.style.getPropertyPriority('visibility')]); el.style.setProperty('visibility', 'hidden', 'important'); }
      }
      window.__ptHid = list;
      return list.length;
    }).catch(() => 0);
    for (let y = view.height; y < h; y += view.height) {
      const at = await page.evaluate(([yy, boxed]) => {
        if (!boxed) { window.scrollTo(0, yy); return window.scrollY; }
        const b = window.__ptBox; b.style.scrollBehavior = 'auto'; b.style.scrollSnapType = 'none'; b.scrollTop = yy; return b.scrollTop;
      }, [y, boxed]);
      if (at < 1) break;
      await page.waitForTimeout(380);
      const skip = Math.max(0, y - at);
      if (skip >= view.height) break;
      parts.push({ buf: await snap(), top: y, skip });
      if (at < y) break;
    }
    // The page goes on being used after its picture is taken: put back what was hidden.
    if (hid) await page.evaluate(() => { for (const [el, v, pr] of window.__ptHid || []) { if (v) el.style.setProperty('visibility', v, pr); else el.style.removeProperty('visibility'); } delete window.__ptHid; window.scrollTo(0, 0); if (window.__ptBox) { const b = window.__ptBox; b.scrollTop = 0; b.style.scrollBehavior = ''; b.style.scrollSnapType = ''; } }).catch(() => {});
    else if (boxed) await page.evaluate(() => { const b = window.__ptBox; b.scrollTop = 0; b.style.scrollBehavior = ''; b.style.scrollSnapType = ''; }).catch(() => {});
    if (parts.length === 1) return page.screenshot({ path: file, type: 'jpeg', quality: 70, fullPage: true, clip: { x: 0, y: 0, width: view.width, height: h } });
    const last = parts[parts.length - 1];
    const total = Math.min(h, last.top + view.height - last.skip);
    const layers = [];
    for (const q of parts) {
      const m = await sharp(q.buf).metadata();
      const keep = Math.min(view.height - q.skip, total - q.top);
      if (keep > 0) layers.push({ input: await sharp(q.buf).resize(view.width, Math.round(m.height * view.width / m.width)).extract({ left: 0, top: q.skip, width: view.width, height: keep }).toBuffer(), left: 0, top: q.top });
    }
    await sharp({ create: { width: view.width, height: total, channels: 3, background: '#ffffff' } }).composite(layers).jpeg({ quality: 72 }).toFile(file);
  }

  // Do what a visitor might: follow the menu, hover, press everything that can be pressed, so
  // that whatever any of it loads is written down. Things that are alike (the thumbnails of a
  // grid) stop being pressed once three of them have brought nothing new.
  async function exercise(page, { key, url, phone, ms, clicks }) {
    const end = Date.now() + ms;
    const left = () => (site.refused || spinning.has(page) ? 0 : end - Date.now());
    const count = () => asked.get(page) || 0;
    const mark = () => page.evaluate(() => { window.__ptHere = 1; }).catch(() => {});
    const stillHere = () => page.evaluate(() => window.__ptHere === 1).catch(() => false);
    const quiet = async (max) => { const t = Date.now(); await page.waitForTimeout(260); while ((flying.get(page)?.size || 0) > 0 && Date.now() - t < max) await page.waitForTimeout(90); };
    let reopens = 0, dirty = true;
    // A page that opens with an animation is not all there at once: wait until about as much of it has arrived as before.
    const els0 = await page.evaluate(() => document.querySelectorAll('body *').length).catch(() => 0);
    const ready = async () => { for (let i = 0; i < 24; i++) { const n = await page.evaluate(() => document.querySelectorAll('body *').length).catch(() => 0); if (n >= els0 * 0.8) return; await page.waitForTimeout(300); } };
    // Down the page and back up: things that only show themselves once scrolled to can then be found and pressed.
    const reveal = async () => { for (let i = 1; i <= 5; i++) { await page.evaluate((f) => window.scrollTo(0, document.documentElement.scrollHeight * f), i / 5).catch(() => {}); await page.waitForTimeout(90); } await page.evaluate(() => window.scrollTo(0, 0)).catch(() => {}); await page.waitForTimeout(120); };
    const reopen = async () => { reopens++; dirty = false; await page.evaluate(() => { try { localStorage.clear(); sessionStorage.clear(); } catch {} }).catch(() => {}); await page.context().clearCookies().catch(() => {}); await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {}); await page.waitForLoadState('load', { timeout: 6000 }).catch(() => {}); await page.waitForTimeout(400); await ready(); await reveal(); await mark(); };
    const find = () => page.evaluate(clickables, { host }).catch(() => ({ list: [], links: [] }));
    const skim = async () => { for (let i = 1; i <= 4; i++) { await page.evaluate((f) => window.scrollTo(0, document.documentElement.scrollHeight * f), i / 4).catch(() => {}); await page.waitForTimeout(110); } await quiet(900); };
    let saying = '';
    const act = async (sel, hoverOnly = false) => {
      const at = await page.evaluate((s) => {
        const el = document.querySelector(s);
        if (!el) return null;
        el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
        const r = el.getBoundingClientRect();
        if (r.width < 4 || r.height < 4) return null;
        const x = Math.min(innerWidth - 2, Math.max(1, r.left + r.width / 2)), y = Math.min(innerHeight - 2, Math.max(1, r.top + r.height / 2));
        const top = document.elementFromPoint(x, y);
        if (!top || !(el.contains(top) || top.contains(el))) return { covered: true };
        return { x, y, text: (el.innerText || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim().slice(0, 48) };
      }, sel).catch(() => null);
      if (!at) return 'gone';
      if (at.covered) return 'covered';
      saying = at.text; // what it says now: an earlier press may have put something else in its place
      if (hoverOnly) { await page.mouse.move(at.x, at.y).catch(() => {}); return 'ok'; }
      if (phone) await page.touchscreen.tap(at.x, at.y).catch(() => {});
      else { await page.mouse.move(at.x, at.y).catch(() => {}); await page.waitForTimeout(130); await page.mouse.click(at.x, at.y).catch(() => {}); }
      return 'ok';
    };
    // After a press: are we still on this page? If the site moved to another of its pages, note it and come back.
    const settle = async (text) => {
      if (!(await stillHere())) { const k = pageKey(page.url()); if (k) enqueue([page.url()], url, text ? { [page.url()]: text } : null); await reopen(); return 'left'; }
      const k = pageKey(page.url());
      if (k && k !== key) {
        site.router = 'spa';
        enqueue([page.url()], url, text ? { [page.url()]: text } : null);
        await skim();
        await page.goBack({ waitUntil: 'commit', timeout: 5000 }).catch(() => {});
        await page.waitForTimeout(350);
        if (pageKey(page.url()) !== key || !(await stillHere())) await reopen(); else { await ready(); await reveal(); }
        return 'routed';
      }
      return 'here';
    };
    // Is the thing just pressed now hidden under something (what it opened)?
    const covers = (sel) => page.evaluate((s) => {
      const el = document.querySelector(s);
      if (!el) return false;
      const r = el.getBoundingClientRect();
      if (r.width < 4 || r.bottom < 0 || r.top > innerHeight) return false;
      const x = Math.min(innerWidth - 2, Math.max(1, r.left + r.width / 2)), y = Math.min(innerHeight - 2, Math.max(1, r.top + r.height / 2));
      const top = document.elementFromPoint(x, y);
      return !!top && !(el.contains(top) || top.contains(el));
    }, sel).catch(() => false);
    const view = page.viewportSize();
    await mark();
    let found = await find();

    // A page that does not scroll at all may still move on the wheel (one screen at a time).
    if (!phone) {
      const fixed = await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight + 40 && ![...document.querySelectorAll('body *')].some((el) => el.scrollHeight > el.clientHeight + 40 && el.clientHeight > 200 && /auto|scroll/.test(getComputedStyle(el).overflowY))).catch(() => false);
      if (fixed) {
        await page.mouse.move(VIEW.width / 2, VIEW.height / 2).catch(() => {});
        for (let i = 0; i < 10 && left() > ms * 0.7; i++) { await page.mouse.wheel(0, 700).catch(() => {}); await page.waitForTimeout(650); }
        await quiet(1200);
        await reopen();
        found = await find();
      }
    }

    // The site's own links, pressed: a site that changes pages without loading them fetches each
    // page's data and code as it goes, and those must be written down too.
    if (!phone && site.router !== 'mpa') {
      const until = Date.now() + ms * 0.4, done = new Set([key]);
      for (const l of found.links) {
        if (Date.now() > until) break;
        const k = pageKey(l.href);
        if (!k || done.has(k)) continue;
        done.add(k);
        if ((await act(l.sel)) !== 'ok') continue;
        await quiet(2000);
        if (!(await stillHere())) { if (site.router == null) site.router = 'mpa'; await reopen(); if (site.router === 'mpa') break; continue; }
        await settle(saying || l.text);
      }
      found = await find();
    }
    // Hovering: lists that show a picture as the pointer passes over a name.
    if (!phone) {
      const n0 = count();
      let i = 0;
      for (const l of [...found.links, ...found.list].slice(0, 60)) { if (left() < ms * 0.5) break; if ((await act(l.sel, true)) === 'ok') await page.waitForTimeout(70); if (++i === 8 && count() === n0) break; }
      await quiet(600);
    }

    const dbg = (...a) => { if (process.env.PT_DEBUG) console.log('   ', phone ? 'phone' : 'desk', key, ...a); };
    dbg('things to press', found.list.length, 'links', found.links.length, 'router', site.router, 'left', left());
    const tried = new Set(), kinds = new Map(), known = new Set(found.list.map((c) => c.sel));
    let n = 0;
    // One of each kind first, then the rest in page order.
    const firsts = [], rest = [], seenKind = new Set();
    for (const c of found.list) (seenKind.has(c.kind) ? rest : (seenKind.add(c.kind), firsts)).push(c);
    const present = (sel) => page.evaluate((s) => { const el = document.querySelector(s); if (!el) return false; const r = el.getBoundingClientRect(); return r.width >= 4 && r.height >= 4; }, sel).catch(() => false);
    const url0 = page.url();
    // Put the page back as it was before a press, the way a visitor would: Escape, a press beside
    // whatever opened, the back button; and when none of that does it, the page is loaded afresh.
    const restore = async (c) => {
      await page.keyboard.press('Escape').catch(() => {});
      await page.waitForTimeout(140);
      const there = await present(c.sel);
      if (there && !(await covers(c.sel))) return;
      if (there) {
        for (const [x, y] of [[12, view.height / 2], [view.width - 12, 12], [view.width / 2, view.height - 8]]) {
          if (phone) await page.touchscreen.tap(x, y).catch(() => {}); else await page.mouse.click(x, y).catch(() => {});
          await page.waitForTimeout(420);
          if (!(await stillHere()) || pageKey(page.url()) !== key) { await settle(); return; }
          if (!(await covers(c.sel))) return;
        }
      }
      if (page.url() !== url0) {
        await page.goBack({ waitUntil: 'commit', timeout: 4000 }).catch(() => {});
        await page.waitForTimeout(350);
        if ((await stillHere()) && (await present(c.sel)) && !(await covers(c.sel))) return;
      }
      if (left() > 2500) await reopen();
    };
    const pressAll = async (list, depth) => {
      for (const c of list) {
        if (left() <= 0 || n >= clicks) return;
        if (tried.has(c.sel)) continue;
        tried.add(c.sel);
        const k = kinds.get(c.kind) || { n: 0, hits: 0 };
        kinds.set(c.kind, k);
        if (k.n >= 3 && !k.hits) continue;
        const sig = c.kind + '|' + c.text;
        if ((site.dull.get(sig) || 0) >= 2) continue; // the same thing on other pages (the menu) brought nothing
        const n0 = count();
        let r = await act(c.sel);
        // Hidden, or under something: an earlier press left the page changed. Try it on the page as it first was.
        if (r !== 'ok' && depth === 0 && dirty && left() > 4000) { await reopen(); r = await act(c.sel); }
        dbg(r, c.text || c.kind);
        if (r !== 'ok') continue;
        n++; k.n++; dirty = true;
        await quiet(900);
        const where = await settle(saying);
        if (where === 'here') {
          // Keep pressing while it brings new things (the "next" arrow of a slideshow).
          for (let i = 0, last = n0; i < 40 && count() > last && left() > 0 && /next|prev|arrow|more|›|»|→|>|</i.test(c.text + c.kind); i++) { last = count(); if ((await act(c.sel)) !== 'ok') break; n++; await quiet(700); }
          if (depth === 0) {
            // What the press opened has buttons of its own (arrows, tabs, a grid of another kind).
            const fresh = (await find()).list.filter((x) => !known.has(x.sel));
            for (const f of fresh) known.add(f.sel);
            if (fresh.length) await pressAll(fresh.slice(0, 80), 1);
            if (await stillHere()) await restore(c);
          } else { await page.keyboard.press('Escape').catch(() => {}); await page.waitForTimeout(120); }
        }
        if (count() > n0) k.hits++; else site.dull.set(sig, (site.dull.get(sig) || 0) + 1);
      }
    };
    await pressAll(firsts, 0);
    await pressAll(rest, 0);
    await quiet(1500);
    return { clicks: n, reopens };
  }

  async function visit(url, key, phone, whole, ms) {
    const page = await open(phone);
    const t0 = Date.now();
    const errors = [];
    page.on('pageerror', (e) => errors.push(tidy(e.message)));
    try {
      // A script from a host that no longer answers can hold a page up for a minute: do not wait on it for ever.
      const res = await page.goto(url, { waitUntil: 'commit', timeout: 45000 });
      await page.waitForLoadState('domcontentloaded', { timeout: 20000 }).catch(() => {});
      const type = res?.headers()['content-type'] || '';
      if (type && !/html/i.test(type)) return { key, url, skipped: type };
      if (res && res.status() >= 400) return { key, url, skipped: `status ${res.status()}` };
      await calm(page);
      if (spinning.has(page)) return { key, url, error: 'the page keeps sending the browser back to itself' };
      if (site.refused) return { key, url, error: `the site answered ${site.refused}` };
      const shotDir = path.join(out, 'original', shotName(key));
      await mkdir(shotDir, { recursive: true });
      { const shot = await stillShot(page); if (shot) await writeFile(path.join(shotDir, phone ? 'fold-phone.jpg' : 'fold.jpg'), shot); }
      const view = page.viewportSize();
      const r = await page.evaluate(() => {
        const names = {};
        const as = [...document.querySelectorAll('a[href]')];
        for (const a of as) { const t = (a.innerText || a.textContent || '').replace(/\s+/g, ' ').trim(); const h = a.getAttribute('href'); if (t && t.length <= 48 && !(h in names)) names[h] = t; }
        return { title: document.title, links: [...new Set(as.map((a) => a.getAttribute('href')))], names, height: Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight || 0), bytes: document.documentElement.outerHTML.length };
      });
      if (whole) {
        // A page that scrolls inside a box of its own is photographed by scrolling the box.
        const boxH = r.height > view.height * 1.2 ? 0 : await page.evaluate((fn) => { const b = new Function('return (' + fn + ')()')().find((b) => b.y && b.el.clientHeight > innerHeight * 0.7 && b.el.clientWidth > innerWidth * 0.7); window.__ptBox = b ? b.el : null; return b ? b.el.scrollHeight : 0; }, scrollBoxes.toString()).catch(() => 0);
        const h = Math.min(8000, boxH || r.height);
        if (h > view.height * 1.2) await Promise.race([wholeShot(page, path.join(shotDir, phone ? 'full-phone.jpg' : 'full.jpg'), h, view, !!boxH).catch(() => {}), new Promise((done) => setTimeout(done, 15000))]);
      }
      const loaded = Date.now() - t0;
      const finalUrl = page.url(), finalKey = pageKey(finalUrl);
      const ex = ms > 0 ? await exercise(page, { key: finalKey || key, url, phone, ms, clicks: phone ? 60 : 200 }).catch((e) => ({ error: String(e.message || e).split('\n')[0] })) : {};
      // Answers still on their way belong to this page: let them finish before it is shut.
      const t = Date.now();
      while (bodies.size && Date.now() - t < 8000) await new Promise((d) => setTimeout(d, 100));
      return { key, url, finalKey, final: finalUrl, status: res?.status(), title: r.title, links: r.links, names: r.names, height: r.height, ms: Date.now() - t0, loadMs: loaded, clicks: ex.clicks || 0, errors: [...new Set(errors)] };
    } catch (e) {
      return { key, url, error: String(e.message || e).split('\n')[0], ms: Date.now() - t0 };
    } finally {
      await page.context().close().catch(() => {});
    }
  }
  // The same page as a desktop and as a phone sees it, side by side. The desktop visit decides whether the page counts.
  async function visitBoth(url, key, whole) {
    // A big site gets less time a page, so the whole does not take for ever.
    const ms = Math.round(1000 * Math.max(6, Math.min(budget * 2.5, (budget * 8) / Math.max(1, Math.min(queue.length, maxPages)))));
    const cap = (p, phone) => { let timer; return Promise.race([p, new Promise((res) => { timer = setTimeout(() => res({ key, url, error: 'timed out' }), 60000 + ms * (phone ? 0.5 : 1.1)); })]).finally(() => clearTimeout(timer)); };
    const [d, p] = await Promise.all([cap(visit(url, key, false, whole, ms), false), cap(visit(url, key, true, whole, Math.round(ms * 0.4)), true)]);
    if (d.errors || p.errors) errorsThere[key] = [...new Set([...(d.errors || []), ...(p.errors || [])])];
    if (p.links && d.links) { d.links = [...new Set([...d.links, ...p.links])]; d.names = { ...p.names, ...d.names }; }
    d.phone = false;
    return d;
  }
  const say = (r, key) => log(`  [${pages.length}/${Math.min(queue.length, maxPages)}] ${r.error ? 'ERR ' + r.error : r.skipped ? 'skip ' + r.skipped : `${r.status} ${r.clicks} pressed`} ${((r.ms || 0) / 1000).toFixed(1)}s ${key}`);
  {
    let first = await visitBoth(urlOf.get('/'), '/', true);
    const refused = (r) => { if (r.skipped && !r.error) r.error = /^status/.test(r.skipped) ? `the site answered with ${r.skipped}` : 'the address is not a web page'; return r; };
    refused(first);
    // A refusal is not argued with: asking again would only be less welcome.
    if (first.error) { await browser.close().catch(() => {}); throw new Error(`Could not load ${start.href}: ${first.error}. The site may be down or limiting visits; try again in a few minutes.`); }
    pages.push(first);
    if (first.finalKey && first.finalKey !== '/') seen.add(first.finalKey);
    enqueue(first.links, first.url, first.names);
    notePartial();
    say(first, '/');
  }
  let cursor = 1, active = 0;
  const unvisited = []; // pages left unvisited because the site began refusing visits
  async function worker() {
    for (;;) {
      if (site.refused) { while (cursor < queue.length && cursor < maxPages) unvisited.push(queue[cursor++]); }
      if (cursor >= queue.length || cursor >= maxPages) { if (!active) return; await new Promise((r) => setTimeout(r, 100)); continue; }
      const whole = cursor < 8;
      const key = queue[cursor++];
      active++;
      try {
        const r = await visitBoth(urlOf.get(key), key, whole);
        pages.push(r);
        if (r.links) enqueue(r.links, r.url, r.names);
        notePartial();
        say(r, key);
      } finally { active--; }
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker));
  await noting;
  { const t = Date.now(); while (bodies.size && Date.now() - t < 15000) await new Promise((d) => setTimeout(d, 100)); }

  // ---------- what did not arrive whole ----------
  const refused = new Set(); // a host that says no (403, 429) is not asked again
  const get = async (u, referer) => {
    const res = await fetcher.request.get(u, { headers: referer ? { referer } : {}, timeout: 90000, failOnStatusCode: false, maxRedirects: 5 });
    if (res.status() >= 400) { const err = new Error('status ' + res.status()); err.status = res.status(); throw err; }
    return { body: await res.body(), type: typeOf(res.headers()['content-type']) };
  };
  async function fetchAll(list, fn) {
    await Promise.all(Array.from({ length: 4 }, async () => { while (list.length) await fn(list.shift()); }));
  }
  const fetchInto = async ({ key, url, e, type, referer }) => {
    const h = new URL(url).host;
    if (refused.has(h)) { entries.delete(key); if (!notMirrored.some((n) => n.url === url)) notMirrored.push({ url, why: 'the host refused earlier requests' }); return; }
    try {
      const got = await get(url, referer || ORIGIN + '/');
      if (got.body.length > MAX_FILE) throw new Error('too large');
      await store(e, got.body, type || got.type);
    } catch (err) {
      if (err.status === 403 || err.status === 429) refused.add(h);
      entries.delete(key);
      if (err.status === 404 || err.status === 410) broken.add(url); else if (!notMirrored.some((n) => n.url === url)) notMirrored.push({ url, why: String(err.message || err).split('\n')[0] });
    }
  };
  for (const [key, v] of cut) if (!entries.has(key) && !again.has(key)) { const e = { key, method: 'GET', url: key, kind: v.kind, pending: true }; entries.set(key, e); again.set(key, { e, referer: v.referer }); }
  if (site.refused) { for (const [key, v] of again) { entries.delete(key); notMirrored.push({ url: v.e.url, why: `the site answered ${site.refused} before this was fetched` }); } again.clear(); refused.add(start.host); }
  if (again.size) {
    log(`  fetching ${again.size} file${again.size > 1 ? 's' : ''} that arrived in pieces or were cut short`);
    await fetchAll([...again].map(([key, v]) => ({ key, url: v.e.url, ...v })), fetchInto);
  }
  for (const [key, e] of [...entries]) if (e.pending) { entries.delete(key); if (!notMirrored.some((n) => n.url === e.url)) notMirrored.push({ url: e.url, why: 'the answer was never read' }); }

  // ---------- pointing the saved pages and styles at the copy ----------
  const followed = (key) => { let k = key; for (let i = 0; i < 6 && !entries.has(k) && redirects.has(k); i++) k = redirects.get(k); return entries.get(k) || null; };
  const copied = new Set(pages.filter((p) => p.status && !p.error && !p.skipped).flatMap((p) => [p.key, p.finalKey].filter(Boolean)));
  const wanted = new Map(); // files the pages name that no visit happened to load
  // Where an address written in a page or stylesheet should point.
  function point(raw, base) {
    raw = (raw || '').trim();
    if (!raw || /^(data:|blob:|about:|javascript:|mailto:|tel:|sms:|#)/i.test(raw)) return null;
    let abs;
    try { abs = new URL(raw, base); } catch { return null; }
    if (!/^https?:$/.test(abs.protocol)) return null;
    const hashPart = abs.hash;
    const key = canon(abs.href);
    const e = followed(key);
    const same = sameSite(abs);
    if (e) return { to: e.path + hashPart, e, abs: key, same };
    return { to: same ? abs.pathname + abs.search + hashPart : null, abs: key, same, full: abs.href };
  }
  const want = (r, kinds) => { if (r && !r.e && !wanted.has(r.abs) && !broken.has(r.abs) && !NOISE.test(r.abs) && kinds.test(new URL(r.abs).pathname) && (r.same || hostsSeen.has(new URL(r.abs).host))) wanted.set(r.abs, 1); };
  const hostsSeen = new Set();
  const noteHosts = () => { for (const e of entries.values()) { const h = new URL(e.url).host; if (!sameSite(e.url)) hostsSeen.add(h); } };
  noteHosts();

  function rewriteCss(text, base) {
    const fix = (u) => {
      const r = point(unent(u), base);
      if (!r) return null;
      want(r, r.same ? FETCHABLE : /\.(png|jpe?g|gif|webp|avif|svg)$/i);
      return r.to || r.full;
    };
    return text
      .replace(/url\(\s*(?:(["'])([^"']*)\1|([^"')\s][^)]*?))\s*\)/g, (m, q, a, b) => { const to = fix((a ?? b).trim()); return to == null ? m : `url("${to.replace(/"/g, '%22')}")`; })
      .replace(/@import\s+(["'])([^"']+)\1/g, (m, q, u) => { const to = fix(u); return to == null ? m : `@import "${to}"`; });
  }
  // Addresses of pictures, fonts and films on other hosts written out whole in a script: pointed
  // at the copy when (and only when) the script holds exactly the address that was recorded.
  function literals(text) {
    return text.replace(/(["'`])(https?:(?:\/\/|\\\/\\\/)[^"'`\s\\<>]*(?:\\\/[^"'`\s\\<>]*)*)\1/g, (m, q, u) => {
      const escaped = u.includes('\\/');
      let key; try { key = canon(u.replace(/\\\//g, '/')); } catch { return m; }
      if (sameSite(key)) return m;
      const e = entries.get(key);
      if (!e || !/^(image|font|media|stylesheet)$/.test(e.kind)) return m;
      return q + (escaped ? e.path.replace(/\//g, '\\/') : e.path) + q;
    });
  }
  function rewriteHtml(text, e, { utf8 }) {
    let base = e.url, dropBase = false;
    const b = /<base\b[^>]*\shref\s*=\s*["']?([^"'\s>]+)/i.exec(text);
    if (b) { try { base = new URL(unent(b[1]), e.url).href; } catch {} }
    const res = (name, v, kinds = FETCHABLE) => { const r = point(v, base); if (!r) return undefined; want(r, kinds); return r.to == null ? undefined : r.to; };
    const set = (v) => {
      const list = parseSrcset(v).map((c) => ({ ...c, r: point(c.u, base) }));
      for (const c of list) want(c.r, FETCHABLE);
      // A size the copy does not have is left out, and the browser picks from those it has.
      const have = list.filter((c) => c.r?.e || (c.r && !c.r.same && c.r.to == null && !hostsSeen.has(new URL(c.r.abs).host)));
      const keep = have.length ? have : list;
      return keep.map((c) => [c.r?.to || c.r?.full || c.u, c.d].filter(Boolean).join(' ')).join(', ');
    };
    let out = text.replace(TAG, (m, st, stAttrs, inner, tag, attrs) => {
      if (m.startsWith('<!--')) return m;
      if (st) {
        const name = st.toLowerCase();
        if (name === 'style') return `<style${stAttrs}>${inner.includes('url(') || inner.includes('@import') ? rewriteCss(inner, base) : inner}</style>`;
        const src = attrOf(stAttrs, 'src');
        const type = (attrOf(stAttrs, 'type') || '').toLowerCase();
        // Nothing the copy does may be reported to the artist's (or anyone's) counters.
        if (src != null && NOISE.test(point(src, base)?.abs || src)) return '';
        if (src == null && (TRACKER_INLINE.test(inner) && inner.length < 6000)) return '';
        if (type === 'speculationrules') return '';
        const a = mapAttrs(stAttrs, (n, v) => (n === 'integrity' ? null : n === 'src' && v ? res(n, v, /\.(m?js)$/i) : undefined));
        return `<script${a}>${src == null && inner.includes('http') ? literals(inner) : inner}</script>`;
      }
      const name = tag.toLowerCase();
      if (name === 'base') {
        const href = attrOf(attrs, 'href');
        if (href && /^(https?:)?\/\//i.test(href) && sameSite(new URL(href, e.url))) { const p = new URL(href, e.url).pathname; if (p === '/') { dropBase = true; return ''; } return `<base${mapAttrs(attrs, (n) => (n === 'href' ? p : undefined))}>`; }
        return m;
      }
      if (name === 'meta') {
        const eq = (attrOf(attrs, 'http-equiv') || '').toLowerCase();
        if (eq === 'content-security-policy' || eq === 'content-security-policy-report-only') return '';
        if (attrOf(attrs, 'charset') != null && !utf8) return '<meta charset="utf-8">';
        if (eq === 'content-type' && !utf8) return '<meta charset="utf-8">';
        // The picture shown when the site is shared: nothing on the page loads it, but the copy should have it.
        if (/^(og:image|twitter:image)/i.test(attrOf(attrs, 'property') || attrOf(attrs, 'name') || '')) { const r = point(attrOf(attrs, 'content'), base); if (r?.same) want(r, FETCHABLE); return m; }
        if (eq === 'refresh') return `<meta${mapAttrs(attrs, (n, v) => (n === 'content' && v ? v.replace(/(url\s*=\s*['"]?)([^'"\s;]+)/i, (x, p, u) => { const r = point(u, base); return p + (r?.same ? r.to : u); }) : undefined))}>`;
        return m;
      }
      if (name === 'link') {
        const rel = (attrOf(attrs, 'rel') || '').toLowerCase();
        const href = attrOf(attrs, 'href');
        if (/preconnect|dns-prefetch/.test(rel)) return '';
        if (href && NOISE.test(point(href, base)?.abs || href)) return '';
        if (/canonical|alternate|author|license|shortlink|profile|pingback|\bme\b|edituri|wlwmanifest|https:\/\/api\.w\.org/.test(rel)) return m;
        const r = href ? point(href, base) : null;
        // A hint to fetch early something the copy does not have would only reach for the original.
        if (/preload|prefetch|modulepreload/.test(rel) && r && !r.e && !r.same) return '';
        return `<link${mapAttrs(attrs, (n, v) => (n === 'integrity' ? null : n === 'href' && v ? res(n, v) : n === 'imagesrcset' && v ? set(v) : undefined))}>`;
      }
      if (name === 'a' || name === 'area') {
        if (!/\shref\s*=/i.test(attrs)) return m;
        return `<${tag}${mapAttrs(attrs, (n, v) => {
          if (n !== 'href' || !v || /^[#?]/.test(v)) return undefined;
          const r = point(v, base);
          if (!r || !r.same) return undefined;
          if (r.e) return /^(https?:)?\/\//i.test(v) || r.e.path.startsWith('/_portable/') ? r.to : undefined;
          const k = pageKey(r.abs);
          // A file the page links to (a CV as a PDF) is fetched for the copy; a page that was not copied is linked on the original.
          if (!k) { want(r, FETCHABLE); return /^(https?:)?\/\//i.test(v) ? r.to : undefined; }
          if (copied.has(k)) return /^(https?:)?\/\//i.test(v) ? r.to : undefined;
          return r.full;
        })}>`;
      }
      if (!/\s(src|srcset|poster|href|xlink:href|style|data|integrity)\s*=/i.test(attrs)) return m;
      const media = /^(img|source|video|audio|track|embed|input|image|use|iframe|object|picture)$/.test(name);
      return `<${tag}${mapAttrs(attrs, (n, v) => {
        if (v == null) return undefined;
        if (n === 'style') return v.includes('url(') ? rewriteCss(v, base) : undefined;
        if (!media) return undefined;
        if (n === 'srcset') return set(v);
        if (n === 'src' || n === 'poster' || (n === 'data' && name === 'object') || ((n === 'href' || n === 'xlink:href') && (name === 'image' || name === 'use'))) {
          if (name === 'iframe') { const r = point(v, base); return r?.e || r?.same ? r.to : undefined; }
          if (name === 'use' && v.startsWith('#')) return undefined;
          return res(n, v);
        }
        return undefined;
      })}>`;
    });
    // The manifest and the runtime first of all, the artist's stylesheet last of all.
    const boot = '<script src="/_portable/live-manifest.js" data-pt="live"></script><script src="/_portable/live.js" data-pt="live"></script>';
    const edits = '<link rel="stylesheet" href="/_portable/edits.css" data-pt="shared">';
    if (/<head\b[^>]*>/i.test(out)) out = out.replace(/<head\b[^>]*>/i, (m) => m + (utf8 ? '' : '<meta charset="utf-8">') + boot);
    else if (/<html\b[^>]*>/i.test(out)) out = out.replace(/<html\b[^>]*>/i, (m) => m + boot);
    else out = out.replace(/^(\s*<!doctype[^>]*>)?/i, (m) => m + boot);
    const end = out.search(/<\/head\s*>/i);
    if (end >= 0) out = out.slice(0, end) + edits + out.slice(end);
    else { const at = out.indexOf(boot) + boot.length; out = out.slice(0, at) + edits + out.slice(at); }
    return out;
  }
  const charsetOf = (e, buf) => {
    const head = buf.subarray(0, 2048).toString('latin1');
    const m = /charset\s*=\s*["']?([\w-]+)/i.exec(e.ctype || '') || (e.type === 'text/html' ? /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(head) : /^@charset\s+["']([\w-]+)/i.exec(head));
    return (m ? m[1] : 'utf-8').toLowerCase();
  };
  const isText = (e) => (e.type === 'text/html' || e.type === 'application/xhtml+xml' ? 'html' : e.type === 'text/css' || (/\.css$/i.test(e.file) && !e.type.startsWith('image/')) ? 'css' : /javascript|ecmascript/.test(e.type) || /\.m?js$/i.test(e.file) ? 'js' : e.type === 'application/json' || /\.json$/i.test(e.file) ? 'js' : null);
  // `write` false: read only, to find the files the pages name that are not yet in the copy.
  async function rewriteAll(write) {
    const done = new Set(); // a file kept once for several addresses is pointed at the copy once
    for (const e of new Set(entries.values())) {
      if (e.pending || !e.file || done.has(e.file)) continue;
      done.add(e.file);
      const kind = isText(e);
      if (!kind || e.bytes > 20 * 1048576) continue;
      if (!write && kind === 'js') continue;
      const f = path.join(dist, e.file);
      const buf = e.raw || await readFile(f);
      e.raw = write ? null : buf;
      const cs = charsetOf(e, buf);
      let text;
      try { text = /^utf-?8$/.test(cs) ? buf.toString('utf8') : new TextDecoder(cs).decode(buf); } catch { text = buf.toString('utf8'); }
      const utf8 = /^utf-?8$/.test(cs);
      const outText = kind === 'html' ? rewriteHtml(text, e, { utf8 }) : kind === 'css' ? rewriteCss(utf8 ? text : text.replace(/^@charset[^;]*;/i, ''), e.url) : literals(text);
      if (write && (outText !== text || !utf8)) { await writeFile(f, outText); e.bytes = Buffer.byteLength(outText); }
    }
  }
  // Two rounds: a stylesheet fetched in the first may name pictures and fonts of its own.
  let extras = 0;
  for (let round = 0; round < 2; round++) {
    wanted.clear();
    await rewriteAll(false);
    const list = [...wanted.keys()].filter((u) => !entries.has(u)).slice(0, 300 - extras);
    if (!list.length) break;
    log(`  fetching ${list.length} more file${list.length > 1 ? 's' : ''} the pages name (other sizes of pictures, linked files)`);
    extras += list.length;
    const until = Date.now() + 45000;
    await fetchAll(list.map((u) => { const e = { key: u, method: 'GET', url: u, kind: /\.css$/i.test(new URL(u).pathname) ? 'stylesheet' : /\.m?js$/i.test(new URL(u).pathname) ? 'script' : /\.(woff2?|ttf|otf|eot)$/i.test(new URL(u).pathname) ? 'font' : /\.(mp4|webm|mov|m4v|mp3|m4a|wav)$/i.test(new URL(u).pathname) ? 'media' : /\.(pdf|zip|docx?|xlsx?)$/i.test(new URL(u).pathname) ? 'other' : 'image', pending: true, extra: true }; entries.set(u, e); return { key: u, url: u, e }; }), async (job) => {
      if (Date.now() > until) { entries.delete(job.key); notMirrored.push({ url: job.url, why: 'ran out of time for extra files' }); return; }
      await fetchInto(job);
    });
    noteHosts();
  }
  // Pictures numbered in a row (photo-01.png, photo-03.png, ...) of which a page shows a few at
  // random: the visits saw some, a later visitor will be shown others. The gaps in the row are
  // filled, and the row followed past its end until the site has no more.
  {
    const rows = new Map();
    for (const e of new Set(entries.values())) {
      if (!e.own || e.pending || !/^(image|media)$/.test(e.kind)) continue;
      const m = /^(.*?)(\d{1,4})(\.[a-z0-9]+)$/i.exec(e.url);
      if (!m || m[1].includes('?')) continue;
      const k = `${m[1]}|${m[3]}|${m[2].length > 1 && m[2][0] === '0' ? m[2].length : 0}`;
      if (!rows.has(k)) rows.set(k, { pre: m[1], ext: m[3], pad: m[2].length > 1 && m[2][0] === '0' ? m[2].length : 0, have: new Set(), type: e.kind });
      rows.get(k).have.add(Number(m[2]));
    }
    let tries = 0;
    const guessed = new Set();
    for (const row of rows.values()) {
      if (row.have.size < 2 || tries >= 60) continue;
      const max = Math.max(...row.have), name = (n) => row.pre + String(n).padStart(row.pad, '0') + row.ext;
      const gaps = []; for (let n = Math.min(1, ...row.have); n < max; n++) if (!row.have.has(n)) gaps.push(n);
      if (gaps.length > Math.max(4, row.have.size * 2)) continue; // not a row, just numbers in names
      const fetchOne = async (n) => {
        const u = name(n);
        if (entries.has(u) || broken.has(u)) return entries.has(u);
        tries++; guessed.add(u);
        const e = { key: u, method: 'GET', url: u, kind: row.type, pending: true, extra: true };
        entries.set(u, e);
        await fetchInto({ key: u, url: u, e });
        return entries.has(u);
      };
      for (const n of gaps) { if (tries >= 60) break; await fetchOne(n); }
      for (let n = max + 1, miss = 0; n <= max + 30 && miss < 1 && tries < 60; n++) if (!(await fetchOne(n))) miss++;
    }
    if (tries) { log(`  looked for ${tries} more numbered picture${tries > 1 ? 's' : ''} in rows the pages draw from`); for (let i = notMirrored.length - 1; i >= 0; i--) if (guessed.has(notMirrored[i].url)) notMirrored.splice(i, 1); }
  }
  // Files named by a page that turned out not to exist on the original either are nobody's loss.
  for (let i = notMirrored.length - 1; i >= 0; i--) if (broken.has(notMirrored[i].url)) notMirrored.splice(i, 1);
  wanted.clear();
  await rewriteAll(true);

  // An address that only sends the visitor on (/ to /home) shows the same page in the copy.
  for (const [from, to] of redirects) {
    if (from.includes(' ') || entries.has(from)) continue;
    const e = followed(from);
    if (!e) continue;
    let u; try { u = new URL(from); } catch { continue; }
    if (sameSite(u) && !u.search && e.own && e.type === 'text/html' && pageKey(from) && pageKey(from) !== pageKey(e.url)) {
      const alias = { key: from, method: 'GET', url: from, kind: 'document' };
      place(alias, 'text/html');
      if (alias.own) { await mkdir(path.dirname(path.join(dist, alias.file)), { recursive: true }); await copyFile(path.join(dist, e.file), path.join(dist, alias.file)); alias.type = e.type; alias.bytes = e.bytes; alias.aliasOf = e.url; entries.set(from, alias); continue; }
    }
    entries.set(from, { ...e, key: from, aliasOf: e.url });
  }
  await Promise.race([browser.close(), new Promise((r) => setTimeout(r, 3000))]);

  // ---------- the manifest ----------
  const map = {}, files = [], hosts = new Set(), same = new Set(), onceOnly = new Set();
  const unique = new Set();
  for (const [key, e] of entries) {
    if (e.pending || !e.file) continue;
    const isPost = key.includes(' ');
    const u = new URL(e.url);
    if (!sameSite(u)) hosts.add(u.host);
    if (e.own && !isPost && !u.search && !e.aliasOf) { files.push(u.pathname); continue; }
    if (e.own && e.aliasOf && e.type === 'text/html') continue;
    // Asked for many times with a different cache-defeating part each time, the same answer each time: one line is enough.
    if (!isPost && u.search && e.vary == null) { const k = unbust(key) + '>' + e.path; if (k !== key + '>' + e.path) { if (onceOnly.has(k)) continue; onceOnly.add(k); } }
    map[key] = e.headers || e.vary != null ? [e.path, e.ctype || e.type || '', e.headers || 0, e.vary ?? ''] : /^(fetch|xhr)$/.test(e.kind) ? [e.path, e.ctype || e.type || ''] : /^image\//.test(e.type || '') ? [e.path, e.type] : e.path;
  }
  for (const v of ['https://', 'http://']) for (const h of [host, 'www.' + host]) if (v + h !== ORIGIN) same.add(v + h);
  const pageSlash = {};
  for (const p of pages) { if (!p.status || p.error) continue; for (const k of new Set([p.key, p.finalKey].filter(Boolean))) { if (k === '/') continue; const asked = (() => { try { return new URL(p.final || p.url, start).pathname; } catch { return k; } })(); pageSlash[k.split('/').map(encodeURIComponent).join('/')] = asked.endsWith('/') ? 1 : 0; } }
  const manifest = { origin: ORIGIN, same: [...same], hosts: [...hosts], noise: NOISE.source, pages: pageSlash, files, map };
  await writeFile(path.join(dist, '_portable', 'live-manifest.js'), `window.__ptLive=${JSON.stringify(manifest).replace(/</g, '\\u003c')};\n`);

  // The sizes of one picture, together: to change the picture, replace every file in its group.
  const groups = new Map();
  let bytes = 0;
  const largest = [];
  for (const e of new Set(entries.values())) {
    if (e.pending || !e.file || e.aliasOf) continue;
    unique.add(e);
    if (!e.shared) { bytes += e.bytes || 0; largest.push({ path: e.file, bytes: e.bytes }); }
    if (!/^image\//.test(e.type || '') || e.method !== 'GET') continue;
    const u = new URL(e.url);
    let g = e.url;
    if (u.search) {
      const keep = [...u.searchParams].filter(([k]) => !SIZE_PARAM.has(k) && !BUST_PARAM.has(k));
      const inner = u.searchParams.get('url');
      if (inner && /\/(_next\/image|_vercel\/image|_ipx|cdn-cgi\/image)/.test(u.pathname)) { try { g = canon(new URL(inner, ORIGIN + '/').href); } catch {} }
      else g = u.origin + u.pathname + (keep.length ? '?' + keep.map(([k, v]) => `${k}=${v}`).join('&') : '');
    }
    if (!groups.has(g)) groups.set(g, []);
    const w = Number(u.searchParams.get('w') || u.searchParams.get('width') || 0) || undefined;
    groups.get(g).push({ url: e.url, path: e.path, bytes: e.bytes, ...(w ? { w } : {}) });
  }
  largest.sort((a, b) => b.bytes - a.bytes);
  const liveInfo = {
    url: start.href, origin: ORIGIN, host, mode: 'live', made: new Date().toISOString(), ...(site.refused ? { refused: site.refused } : {}), framework: pre.framework, platform: pre.platform,
    router: site.router === 'spa' ? 'changes pages without loading them' : 'loads each page',
    files: new Set([...unique].map((e) => e.file)).size, bytes, largest: largest.slice(0, 8),
    hosts: [...hosts], embeds: [...embeds], same: [...same],
    images: [...groups].map(([key, list]) => ({ key, files: list.sort((a, b) => (a.w || 0) - (b.w || 0)) })),
    entries: Object.fromEntries([...entries].filter(([, e]) => !e.pending && e.file).map(([k, e]) => [k, { path: e.path, type: e.type, bytes: e.bytes, kind: e.kind, ...(e.headers ? { headers: e.headers } : {}), ...(e.vary != null ? { vary: e.vary } : {}), ...(e.aliasOf ? { sameAs: e.aliasOf } : {}), ...(e.extra ? { extra: true } : {}) }])),
    redirects: Object.fromEntries(redirects),
    broken: [...broken].filter((u) => !entries.has(u)).slice(0, 500),
    notMirrored,
    errors: Object.fromEntries(Object.entries(errorsThere).filter(([, v]) => v.length)),
  };
  await writeFile(path.join(out, 'live.json'), JSON.stringify(liveInfo, null, 1));
  await writeFile(path.join(out, 'media.json'), '{}\n');

  const okPages = pages.filter((p) => p.status && !p.error && !p.skipped);
  for (const p of okPages) { const e = followed(canon(p.url)); p.bytes = e?.bytes || 0; }
  const info = { url: start.href, host, mode: 'live', seconds: Math.round((Date.now() - t0) / 100) / 10, notCopied: [...new Set([...unvisited, ...queue.slice(maxPages), ...notMirrored.map((n) => n.url)])], pages: listed().map(({ loadMs, clicks, ...p }) => p) };
  await writeFile(path.join(out, 'pages.json'), JSON.stringify(info, null, 1));
  await rm(path.join(out, 'pages.partial.json'), { force: true });
  log(`copied ${okPages.filter((p) => p.bytes).length} pages, ${liveInfo.files} files, ${(bytes / 1048576).toFixed(1)} MB in ${((Date.now() - t0) / 1000).toFixed(1)}s -> ${dist}${notMirrored.length ? ` (${notMirrored.length} files could not be brought over)` : ''}`);

  let verdict = null;
  if (check) {
    const r = await checkLive({ out: path.dirname(out), log });
    verdict = r.verdict;
    log(`${verdict.ok ? 'check passed' : 'check FAILED'}: likeness ${r.summary.likeness.desktop} desktop / ${r.summary.likeness.phone} phone, ${r.summary.clicksWorking}/${r.summary.clicksOriginalChanged} presses working (${r.seconds}s)`);
    for (const x of verdict.reasons.slice(0, 12)) log('  - ' + x);
  }
  return { out, dist, pages: info.pages, live: liveInfo, verdict, platform: pre.platform, framework: pre.framework, seconds: Math.round((Date.now() - t0) / 100) / 10 };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const flag = (name, d) => (args.includes(name) ? args[args.indexOf(name) + 1] : d);
  const url = args.find((a) => /^https?:\/\//.test(a));
  if (!url) { console.error('usage: node src/clone-live.mjs <url> [--out DIR] [--max-pages N] [--budget SECONDS] [--no-check]'); process.exit(1); }
  if (args.includes('--platform')) { const { html, ...p } = await platformOf(url); console.log(JSON.stringify(p, null, 1)); process.exit(0); }
  try {
    const r = await cloneLive({ url, out: flag('--out'), maxPages: Number(flag('--max-pages', 120)), budget: Number(flag('--budget', 30)), concurrency: Number(flag('--concurrency', 3)), check: !args.includes('--no-check') });
    process.exit(r.verdict && !r.verdict.ok ? 3 : 0);
  } catch (e) { console.error(String(e.message || e)); process.exit(2); }
}
