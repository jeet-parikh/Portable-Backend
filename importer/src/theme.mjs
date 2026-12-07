#!/usr/bin/env node
// Instant theme: measure the original's look from the crawl and write it as
// design tokens plus a few layout choices. No model, no screenshots; about a
// second.
//
//   node src/theme.mjs runs/<host>
//
// Reads  crawl DOM captures (home, the works index, a handful of work pages)
// Writes site/src/styles/tokens.css   numbers: colours, type, spacing, columns
//        site/src/design.json         choices: menu placement and style, logo,
//                                     grid kind, caption kind, work-page layout
//        site/public/fonts/*          openly licensed fonts, self-hosted
//        extract/theme.json           everything above plus what it was based on
//
// The starter's templates read both files, so the first preview already has
// the original's structure (sidebar or top menu, masonry or even grid, one
// column of pictures or several). Exact layout is the rebuild agent's job.

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readDom, idForHref, imageKey, galleryKind, isControl } from './dom.mjs';

const readJson = async (f) => JSON.parse(await readFile(f, 'utf8'));
const median = (a) => (a.length ? [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)] : null);
const px = (v) => (typeof v === 'string' && v.endsWith('px') ? parseFloat(v) : null);
const round = (v, d = 2) => Math.round(v * 10 ** d) / 10 ** d;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// Most common value, weighted.
function mode(items, key, weight = () => 1) {
  const tally = new Map();
  for (const it of items) {
    const k = key(it);
    if (k == null || k === '') continue;
    tally.set(k, (tally.get(k) || 0) + weight(it));
  }
  return [...tally.entries()].sort((a, b) => b[1] - a[1]);
}
const top = (items, key, weight) => mode(items, key, weight)[0]?.[0];
const lum = (c) => { const m = (c || '').match(/[\d.]+/g)?.map(Number) || [0, 0, 0]; return 0.2126 * m[0] + 0.7152 * m[1] + 0.0722 * m[2]; };
const alpha = (c) => { const m = (c || '').match(/[\d.]+/g)?.map(Number) || []; return m.length >= 4 ? m[3] : 1; };

// Commercial families mapped to the closest openly licensed one. Checked only
// when the original's family is not itself on Google Fonts.
const SUBSTITUTES = [
  // Builder fonts that are themselves open, under another name.
  [/madefor.?display/i, 'Wix Madefor Display'],
  [/madefor/i, 'Wix Madefor Text'],
  // Metric twins of the system fonts: the same widths, so lines break where they did.
  [/courier/i, 'Cousine'],
  [/^(helvetica|helveticaneue|helvetica.?neue|arial)([\s-]|$)/i, 'Arimo'],
  [/^times( new roman)?([\s-]|$)/i, 'Tinos'],
  [/^georgia([\s-]|$)/i, 'Gelasio'],
  [/freight.?sans|source.?sans/i, 'Source Sans 3'],
  [/mono|menlo|consolas|typewriter/i, 'IBM Plex Mono'],
  [/futura|avenir|circular|gotham|proxima|brandon|century gothic|poppins|good.?sans|sofia|gilroy|cera|euclid/i, 'Jost'],
  [/morion|recoleta|cooper|windsor|souvenir/i, 'Fraunces'],
  [/times|garamond|caslon|georgia|baskerville|tiempos|lyon|canela|freight|minion|sabon|bodoni|didot|palatino|editorial|ogg|romana|serif$/i, 'EB Garamond'],
  [/riforma|suisse|helvetica|haas|akzidenz|arial|s[öo]hne|untitled sans|founders|univers|aktiv|graphik|sf pro|system-ui|grotesk|neue|diatype|inter/i, 'Inter'],
];
const GENERIC_FAMILY = /^(sans-serif|serif|monospace|system-ui|ui-sans-serif|ui-serif|inherit|-apple-system|blinkmacsystemfont|cursive|fantasy)$/i;
// What a family's name says about its letters, when it says anything.
const kindByName = (f) => (/mono|courier|typewriter|code/i.test(f) ? 'mono' : /sans|gothic|grotesk|grotesque|helvetica|arial|futura|avenir|gotham|akzidenz|univers|frutiger|din\b|aktiv|diatype|haas|inter\b|roboto|lato|montserrat|poppins|nunito|raleway|work.?sans|karla/i.test(f) ? 'sans' : /serif|garamond|times|caslon|baskerville|bodoni|didot|georgia|palatino|jenson|minion|tiempos|lyon|canela|freight|sabon|bembo|plantin|cormorant|playfair|libre.?baskerville|lora|merriweather/i.test(f) ? 'serif' : null);
function substituteFor(family, stack) {
  for (const [re, name] of SUBSTITUTES) if (re.test(family)) return name;
  const k = kindByName(family);
  if (k) return k === 'mono' ? 'IBM Plex Mono' : k === 'serif' ? 'EB Garamond' : 'Inter';
  if (/monospace/i.test(stack)) return 'IBM Plex Mono';
  if (/(^|[^-])serif/i.test(stack)) return 'EB Garamond';
  return 'Inter';
}
const fallbackStack = (name) => (/mono|cousine/i.test(name) ? 'ui-monospace, Menlo, monospace' : /garamond|fraunces|serif|tinos|gelasio/i.test(name) ? "Georgia, 'Times New Roman', serif" : "system-ui, -apple-system, 'Helvetica Neue', Arial, sans-serif");
// A family as Google Fonts names it: "open sans" -> "Open Sans", "Work Sans Regular" -> "Work Sans", "work-sans" -> "Work Sans".
function googleName(family) {
  const words = family.replace(/[-_]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').split(/\s+/).filter(Boolean);
  while (words.length > 1 && /^(regular|roman|book|light|extralight|ultralight|thin|medium|semibold|demibold|bold|extrabold|black|heavy|italic|variable|vf|pro|std|w0\d|lt|web|webfont)$/i.test(words.at(-1))) words.pop();
  return words.map((w) => (/^[A-Z0-9]+$/.test(w) && w.length <= 3 ? w : w[0].toUpperCase() + w.slice(1).toLowerCase())).join(' ');
}

const fontCache = new Map();
// Fetch one family/weight from Google Fonts for self-hosting. Returns @font-face CSS or null.
async function fetchFont(family, weight, fontsDir) {
  const id = `${family}|${weight}`;
  if (fontCache.has(id)) return fontCache.get(id);
  const job = (async () => {
    const url = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(family).replace(/%20/g, '+')}:wght@${weight}&display=swap`;
    try {
      const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36' }, signal: AbortSignal.timeout(5000) });
      if (!res.ok) return null;
      const css = await res.text();
      const faces = await Promise.all([...css.matchAll(/\/\*\s*([\w-]+)\s*\*\/\s*@font-face\s*{([^}]*)}/g)].map(async (m) => {
        if (!['latin', 'latin-ext'].includes(m[1])) return null;
        const src = m[2].match(/url\((https:[^)]+\.woff2)\)/)?.[1];
        const range = m[2].match(/unicode-range:\s*([^;]+);/)?.[1];
        if (!src) return null;
        const file = `${family.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${weight}-${m[1]}.woff2`;
        const bin = await fetch(src, { signal: AbortSignal.timeout(8000) });
        if (!bin.ok) return null;
        await mkdir(fontsDir, { recursive: true });
        await writeFile(path.join(fontsDir, file), Buffer.from(await bin.arrayBuffer()));
        return `@font-face { font-family: '${family}'; font-style: normal; font-weight: ${weight}; font-display: swap; src: url('/fonts/${file}') format('woff2');${range ? ` unicode-range: ${range};` : ''} }`;
      }));
      const ok = faces.filter(Boolean);
      return ok.length ? ok.join('\n') : null;
    } catch {
      return null;
    }
  })();
  fontCache.set(id, job);
  return job;
}

// Resolve a measured font stack to something this site may serve: the same
// family if it is open, else the closest open match.
async function resolveFont(stack, weight, fontsDir, traits = {}) {
  const families = (stack || 'sans-serif').split(',').map((f) => f.replace(/["']/g, '').trim()).filter(Boolean);
  const family = families.find((f) => !GENERIC_FAMILY.test(f)) || families[0] || 'sans-serif';
  const w = clamp(Math.round((Number(weight) || 400) / 100) * 100, 100, 900);
  let used = family, faces = GENERIC_FAMILY.test(family) ? null : await fetchFont(family, w, fontsDir);
  if (!faces && !GENERIC_FAMILY.test(family)) faces = await fetchFont(family, 400, fontsDir);
  // The same family written another way ("open sans", "Work Sans Regular").
  const g = GENERIC_FAMILY.test(family) ? family : googleName(family);
  if (!faces && g !== family) { faces = (await fetchFont(g, w, fontsDir)) || (await fetchFont(g, 400, fontsDir)); if (faces) used = g; }
  let substituted = false;
  if (!faces) {
    used = substituteFor(family, stack || '');
    // An unfamiliar family: go by what its letters look like.
    const t = traits[stack];
    if (t && !SUBSTITUTES.some(([re]) => re.test(family)) && !kindByName(family)) used = t.mono ? 'IBM Plex Mono' : t.serif ? 'EB Garamond' : 'Inter';
    substituted = true;
    faces = (await fetchFont(used, w, fontsDir)) || (await fetchFont(used, 400, fontsDir));
  }
  return { faces, name: faces ? used : 'system', css: faces ? `'${used}', ${fallbackStack(used)}` : fallbackStack(used), original: family, substituted: substituted || !faces };
}

// Group rectangles that share a horizontal band into rows.
function rowsOf(rects) {
  const rows = [];
  for (const r of [...rects].sort((a, b) => a.y - b.y || a.x - b.x)) {
    const row = rows.find((g) => { const o = Math.min(g.bottom, r.y + r.h) - Math.max(g.top, r.y); return o > Math.min(g.bottom - g.top, r.h) * 0.5; });
    if (row) { row.items.push(r); row.top = Math.min(row.top, r.y); row.bottom = Math.max(row.bottom, r.y + r.h); }
    else rows.push({ top: r.y, bottom: r.y + r.h, items: [r] });
  }
  return rows;
}
// Distinct left edges, tolerant of a few pixels.
function columnsOf(rects, tol = 20) {
  const xs = [];
  for (const r of [...rects].sort((a, b) => a.x - b.x)) {
    const c = xs.find((c) => Math.abs(c.x - r.x) <= tol);
    if (c) c.items.push(r); else xs.push({ x: r.x, items: [r] });
  }
  return xs;
}

// The pages whose true layout the theme is measured from: the home page, the
// pages that list works, and a spread of work pages.
export async function layoutTargets(run, max = 4) {
  const { pages } = await readJson(path.join(run, 'extract', 'pages.json'));
  const content = await readJson(path.join(run, 'site', 'content', 'site.json'));
  const draft = await readJson(path.join(run, 'extract', 'draft.json')).catch(() => ({ home: {} }));
  const pageById = new Map(pages.map((p) => [p.id, p]));
  const shown = content.works.filter((w) => w.visible !== false && pageById.get(w.id) && !pageById.get(w.id).synthetic);
  const ranked = [...shown].sort((a, b) => (b.media.length >= 2) - (a.media.length >= 2));
  const n = Math.min(max, ranked.length);
  const works = [...new Set(Array.from({ length: n }, (_, i) => ranked[Math.floor((i * ranked.length) / n)]))];
  const indexes = (draft.home?.skip || []).map((id) => pageById.get(id)).filter(Boolean).slice(0, 2);
  return { works: works.map((w) => w.id), urls: ['/', ...indexes.map((p) => new URL(p.url).pathname), ...works.map((w) => new URL(pageById.get(w.id).url).pathname)] };
}

export async function buildTheme(run) {
  const { home, pages, origin, covers = {}, chrome = [] } = await readJson(path.join(run, 'extract', 'pages.json'));
  const content = await readJson(path.join(run, 'site', 'content', 'site.json'));
  const draft = await readJson(path.join(run, 'extract', 'draft.json')).catch(() => ({ home: {} }));
  const fontsDir = path.join(run, 'site', 'public', 'fonts');
  const chromeKeys = new Set(chrome);
  const pageById = new Map(pages.map((p) => [p.id, p]));
  // A layout capture (real pictures and fonts) when there is one, else the content pass.
  const loadDom = (dir) => readDom(path.join(run, 'crawl', dir, 'dom-layout.json')).catch(() => readDom(path.join(run, 'crawl', dir, 'dom-desktop.json'))).catch(() => null);
  const homeDom = await loadDom(home);
  const vw = homeDom.viewport.w, vh = homeDom.viewport.h;
  const idOf = (href) => (href ? idForHref(href, origin) : null);
  // What belongs to a page itself: when a work opens as a panel over the index, only the panel.
  const own = (dom) => (dom.overlay ? dom.nodes.filter((n) => n.inOverlay) : dom.nodes);
  const isCookie = (n) => /cookie|consent|privacy policy|datenschutz/i.test(n.text || '');
  const textsOf = (nodes) => nodes.filter((n) => n.text && n.style && !n.hidden && !isCookie(n));

  // ----- sample pages: a spread of work pages, which is where visitors spend their time
  const shown = content.works.filter((w) => w.visible !== false && pageById.get(w.id) && !pageById.get(w.id).synthetic);
  const onePage = !!pageById.get(content.works.find((w) => w.visible !== false)?.id)?.synthetic;
  const targets = await layoutTargets(run);
  const pick = targets.works.map((id) => shown.find((w) => w.id === id)).filter(Boolean);
  const samples = (await Promise.all(pick.map(async (w) => ({ work: w, dom: await loadDom(pageById.get(w.id).dir) })))).filter((s) => s.dom);
  const aliasIds = new Set(['home', ...(draft.home?.skip || [])]);
  const traits = Object.assign({}, ...[homeDom, ...samples.map((s) => s.dom)].map((d) => d.fontTraits || {}));

  // ----- colour and body type
  const homeTexts = textsOf(homeDom.nodes);
  const sampleTexts = samples.flatMap((s) => textsOf(own(s.dom)));
  const allTexts = [...homeTexts, ...sampleTexts];
  const chars = (n) => n.text.length;
  let body = allTexts.filter((n) => !n.href && n.text.length >= 60);
  if (body.reduce((s, n) => s + chars(n), 0) < 300) body = allTexts.filter((n) => !n.href);
  if (!body.length) body = allTexts;
  const fontSize = Number(top(body, (n) => px(n.style.fontSize), chars)) || 16;
  const atSize = body.filter((n) => px(n.style.fontSize) === fontSize);
  const weight = Number(top(atSize, (n) => n.style.fontWeight, chars)) || 400;
  const lh = top(atSize, (n) => px(n.style.lineHeight), chars);
  const lineHeight = lh ? clamp(round(lh / fontSize), 1, 2) : 1.4;
  const ls = Number(top(atSize, (n) => px(n.style.letterSpacing) ?? 0, chars)) || 0;
  const bodyStack = top(atSize, (n) => n.style.fontFamily, chars) || 'sans-serif';

  // Background: the pages visitors read (work pages) outvote a splash home page.
  // The colour a visitor sees behind the content: the innermost painted box that fills
  // the screen (a page wrapper, a fixed backdrop), else the body's own.
  const paintedBg = (dom) => {
    const W = dom.viewport?.w || vw, H = dom.viewport?.h || vh;
    const full = (dom.boxes || []).filter((b) => b.bg && alpha(b.bg) >= 0.85 && !b.hidden && !b.inOverlay && b.rect.x <= W * 0.05 && b.rect.x + b.rect.w >= W * 0.95 && b.rect.y <= H * 0.2 && b.rect.h >= Math.min(H, (dom.scrollHeight || H) * 0.8) - 2);
    const one = full.length ? full[full.length - 1].bg : dom.background;
    // (Builders that paint each section on its own, Squarespace among them: sections of one colour,
    // stacked across the whole width, that together cover the page are its background.)
    const page = dom.scrollHeight || H;
    const bands = (dom.boxes || []).filter((b) => b.bg && alpha(b.bg) >= 0.85 && !b.hidden && !b.inOverlay && b.rect.x <= W * 0.05 && b.rect.x + b.rect.w >= W * 0.95);
    // What shows at each height down the page is the last box painted there; the colour showing most is the background.
    const shows = new Map();
    for (let y = 0; y < page; y += 20) {
      let c = null;
      for (const b of bands) if (b.rect.y <= y && b.rect.y + b.rect.h > y) c = b.bg;
      if (c) shows.set(c, (shows.get(c) || 0) + 1);
    }
    const steps = Math.ceil(page / 20);
    const best = [...shows].sort((x, z) => z[1] - x[1])[0];
    // (Only where no wrapper inside the body fills the screen: then the body's own colour is what the sections hide.)
    // A screen-sized box painted after everything else is a fixed backdrop (Cargo): that is the colour.
    const back = bands.length && bands[bands.length - 1];
    if (back && back.rect.y <= 2 && Math.abs(back.rect.h - H) <= H * 0.03 && page > H * 1.2) return back.bg;
    // A wrapper inside the body that runs the length of the page is the page; a screen-tall hero is not.
    const wrapper = full.some((b) => !/^(body|html)$/i.test(b.tag || '') && b.rect.h >= page * 0.8);
    return !wrapper && best && best[1] >= steps * 0.6 ? best[0] : one;
  };
  // (The home page counts a little more than any one work page.)
  const bgVotes = mode([...samples.map((s) => paintedBg(s.dom)), paintedBg(homeDom), paintedBg(homeDom)].filter(Boolean), (c) => c);
  let bg = bgVotes[0]?.[0] || 'rgb(255, 255, 255)';
  if (alpha(bg) < 0.5) bg = 'rgb(255, 255, 255)';
  const bgLum = lum(bg);
  const colourVotes = mode(body.length >= 3 ? body : allTexts, (n) => n.style.color, chars).filter(([c]) => alpha(c) > 0.3);
  const readable = colourVotes.filter(([c]) => Math.abs(lum(c) - bgLum) >= 70);
  const fg = readable[0]?.[0] || (bgLum > 128 ? 'rgb(17, 17, 17)' : 'rgb(240, 240, 240)');
  // Secondary text: another colour the site really uses, if it is quieter than the main one.
  const allVotes = mode(allTexts, (n) => n.style.color, chars).filter(([c]) => alpha(c) > 0.3 && c !== fg && Math.abs(lum(c) - bgLum) >= 45);
  const quieter = allVotes.find(([c]) => Math.abs(lum(c) - bgLum) < Math.abs(lum(fg) - bgLum) - 20);
  const muted = quieter ? quieter[0] : `color-mix(in srgb, ${fg} 60%, ${bg})`;

  // ----- menu: which links, where they sit, how they are drawn
  const inbound = new Map();
  for (const p of pages) for (const id of new Set((p.links || []).map((l) => idOf(l.href)).filter(Boolean))) inbound.set(id, (inbound.get(id) || 0) + 1);
  const navIds = new Set([...inbound].filter(([id, n]) => pages.length >= 4 && n >= pages.length * 0.7 && id !== 'home').map(([id]) => id));
  const pageIds = new Set(content.pages.map((p) => p.id));
  const dropped = new Set(content.dropped || []);
  const menuDom = samples.find((s) => !s.dom.overlay)?.dom || homeDom;
  const navNodesIn = (dom) => dom.nodes.filter((n) => n.text && n.href && !n.hidden && n.text.trim().length <= 30 && (navIds.has(idOf(n.href)) || pageIds.has(idOf(n.href))));
  let navNodes = navNodesIn(menuDom);
  // Links in the same place at the top of every sampled work page are the menu too
  // (where stray pages crawled from the site thin out the count of links to them).
  if (navNodes.length < 2 && samples.length >= 2) {
    const tops = (dom) => dom.nodes.filter((n) => n.text && n.href && !n.hidden && n.text.trim().length <= 30 && (n.rect.y < 360 || n.rect.x < vw * 0.25) && n.rect.y < vh);
    const shared = tops(menuDom).filter((n) => samples.filter((s) => tops(s.dom).some((m) => m.href === n.href && Math.abs(m.rect.x - n.rect.x) < 30 && Math.abs(m.rect.y - n.rect.y) < 60)).length >= samples.length - 1);
    if (shared.length >= 2) navNodes = shared;
  }
  if (navNodes.length < 2) navNodes = navNodesIn(homeDom);
  if (navNodes.length < 2) navNodes = homeDom.nodes.filter((n) => n.text && n.href && !n.hidden && n.text.trim().length <= 24 && (n.rect.y < 140 || n.rect.x < vw * 0.2) && n.rect.y < vh);
  // The same links again in the footer are not the menu: the menu is the ones on the first screen.
  if (navNodes.filter((n) => n.rect.y < vh).length >= 2) navNodes = navNodes.filter((n) => n.rect.y < vh);
  // (Folder labels in a side column, "Portfolios", "Information", whose entries open on a click, are part of
  // the menu: with them a column of two links and three labels reads as the side menu it is.)
  if (navNodes.length >= 1 && navNodes.length < 3) {
    const labels = menuDom.nodes.filter((n) => n.text && !n.href && !n.hidden && !n.text.includes('\n') && n.text.trim().length <= 24 && !/^[@©]/.test(n.text.trim()) && n.rect.y < vh && n.rect.x < vw * 0.3
      && navNodes.some((m) => Math.abs(m.rect.x - n.rect.x) <= 24 && Math.abs(m.rect.y - n.rect.y) <= 300));
    if (labels.length >= 2 && navNodes.length + labels.length >= 4) navNodes = [...navNodes, ...labels].sort((a, b) => a.rect.y - b.rect.y);
  }
  const nav = { placement: 'top', align: 'split', style: 'plain' };
  let sideWidth = 0;
  if (navNodes.length >= 3) {
    const stacked = columnsOf(navNodes.map((n) => n.rect), 40).sort((a, b) => b.items.length - a.items.length)[0];
    const distinctY = new Set(stacked.items.map((r) => Math.round(r.y / 6))).size;
    const isColumn = stacked.items.length >= Math.max(3, navNodes.length * 0.6) && distinctY >= stacked.items.length * 0.8;
    if (isColumn && stacked.x < vw * 0.3) {
      nav.placement = 'side';
      sideWidth = Math.max(...stacked.items.map((r) => r.x + Math.min(r.w, 260)));
    } else if (isColumn && stacked.x > vw * 0.62) {
      nav.placement = 'side'; nav.side = 'right';
      sideWidth = vw - stacked.x + 30;
    } else {
      const minX = Math.min(...navNodes.map((n) => n.rect.x)), maxX = Math.max(...navNodes.map((n) => n.rect.x + n.rect.w));
      const mid = (minX + maxX) / 2;
      nav.align = Math.abs(mid - vw / 2) < vw * 0.08 ? 'center' : minX > vw * 0.45 ? 'split' : maxX < vw * 0.6 ? 'left' : 'split';
    }
  }
  const painted = navNodes.filter((n) => n.box?.bg && alpha(n.box.bg) > 0.2).length;
  if (navNodes.length && painted >= navNodes.length * 0.5) nav.style = 'chips';
  // Chips also when most of the home page's controls sit on painted pills.
  const pillBoxes = (homeDom.boxes || []).filter((b) => b.tag !== 'body' && b.bg && alpha(b.bg) > 0.2 && b.rect.h < 44 && b.rect.w < 400);
  const inBox = (n) => pillBoxes.some((b) => n.rect.x >= b.rect.x - 2 && n.rect.x + n.rect.w <= b.rect.x + b.rect.w + 2 && n.rect.y >= b.rect.y - 2 && n.rect.y + n.rect.h <= b.rect.y + b.rect.h + 2);
  const pills = homeDom.nodes.filter((n) => n.text && !n.hidden && n.text.length <= 20 && n.rect.h < 40 && ((n.box?.bg && alpha(n.box.bg) > 0.2) || inBox(n)));
  if (pills.length >= 4) nav.style = 'chips';
  const navStyle = (k, d) => top(navNodes, (n) => n.style?.[k]) ?? d;
  const navSize = px(navStyle('fontSize', `${fontSize}px`)) || fontSize;
  const navTransform = navStyle('textTransform', 'none');
  const navSpacing = px(navStyle('letterSpacing', '0px')) || 0;
  const navWeight = Number(navStyle('fontWeight', weight)) || weight;
  const navStack = navStyle('fontFamily', bodyStack);
  const navColor = navStyle('color', null);
  const navItalic = navStyle('fontStyle', 'normal') === 'italic';
  // A side menu whose lines share a centre rather than a left edge is centred.
  if (nav.placement === 'side' && navNodes.length >= 3) {
    const mids = navNodes.map((n) => n.rect.x + n.rect.w / 2), lefts = navNodes.map((n) => n.rect.x);
    if (Math.max(...mids) - Math.min(...mids) < 8 && Math.max(...lefts) - Math.min(...lefts) > 14) nav.align = 'center';
  }

  // ----- wordmark: a logo picture or the site's name as text
  const isHome = (n) => n.href && idOf(n.href) === 'home';
  const isHomeish = (n) => n.href && aliasIds.has(idOf(n.href));
  const headerZone = (n) => (nav.placement === 'side' ? (nav.side === 'right' ? n.rect.x > vw - sideWidth - 60 : n.rect.x < Math.max(sideWidth + 60, vw * 0.3)) && n.rect.y < vh : n.rect.y < 260);
  // A picture that links home, a shared picture in the header, a small painted
  // link home (Webflow), or, on a one-page site, a drawn wordmark above the work.
  const bgUrl = (n) => n.backgroundImage?.match(/url\(["']?([^"')]+)["']?\)/)?.[1];
  const logoSized = (n) => !n.hidden && headerZone(n) && n.rect.w >= 36 && n.rect.w <= vw && n.rect.h >= 16 && n.rect.h <= 420;
  let logoNode = [menuDom, homeDom].flatMap((d) => d.nodes.filter((n) => n.tag === 'img' && n.src && !n.src.startsWith('data:') && logoSized(n)
    && (isHomeish(n) || (chromeKeys.has(imageKey(n.src)) && (!n.href || n.rect.w >= vw * 0.4) && n.rect.w >= 70))))[0];
  if (!logoNode) {
    const painted = [menuDom, homeDom].flatMap((d) => d.nodes.filter((n) => !n.text && isHomeish(n) && bgUrl(n) && !bgUrl(n).startsWith('data:') && logoSized(n)))[0];
    if (painted) logoNode = { ...painted, src: bgUrl(painted) };
  }
  if (!logoNode && onePage) logoNode = homeDom.nodes.filter((n) => n.tag === 'img' && /\.svg(\?|$)/i.test(n.src || '') && !n.hidden && n.rect.y < vh && n.rect.w >= 200 && n.rect.h >= 40)[0];
  const titleNode = [menuDom, homeDom].flatMap((d) => d.nodes.filter((n) => n.text && !n.hidden && isHome(n) && headerZone(n) && n.text.trim().length <= 40))[0];
  const logo = logoNode ? { src: new URL(logoNode.src, origin + '/').href, width: Math.round(logoNode.rect.w), height: Math.round(logoNode.rect.h), alt: content.site.title } : null;
  if (logoNode && nav.placement === 'top' && Math.abs(logoNode.rect.x + logoNode.rect.w / 2 - vw / 2) < vw * 0.06) nav.align = 'center';
  const titleSize = titleNode ? clamp(px(titleNode.style.fontSize) || fontSize, 10, 72) : fontSize;
  const titleWeight = titleNode ? Number(titleNode.style.fontWeight) || weight : weight;
  const titleStack = titleNode?.style.fontFamily || bodyStack;
  const titleTransform = titleNode?.style.textTransform || 'none';
  const titleSpacing = titleNode ? px(titleNode.style.letterSpacing) || 0 : 0;
  const titleLine = titleNode ? clamp(round((px(titleNode.style.lineHeight) || titleSize * 1.2) / titleSize), 0.9, 1.6) : 1.2;

  // ----- headings on work pages
  const headingNodes = samples.map((s) => {
    const title = (s.work.title || '').trim().toLowerCase();
    const cands = textsOf(own(s.dom)).filter((n) => !n.href && n.text.trim().length <= 120);
    return cands.find((n) => title && n.text.trim().toLowerCase().split('\n')[0] === title) || null;
  }).filter(Boolean);
  const hSize = headingNodes.length ? clamp(median(headingNodes.map((n) => px(n.style.fontSize) || fontSize)), fontSize, 96) : fontSize;
  const hWeight = Number(top(headingNodes, (n) => n.style.fontWeight)) || weight;
  const hStack = top(headingNodes, (n) => n.style.fontFamily) || bodyStack;
  const hTransform = top(headingNodes, (n) => n.style.textTransform) || 'none';
  const hSpacing = headingNodes.length ? px(top(headingNodes, (n) => n.style.letterSpacing)) || 0 : 0;
  const hLine = headingNodes.length ? clamp(round((px(top(headingNodes, (n) => n.style.lineHeight)) || hSize * 1.15) / hSize), 0.9, 1.6) : 1.15;
  const hAlign = top(headingNodes, (n) => n.style.textAlign) === 'center' ? 'center' : 'left';
  const hColor = top(headingNodes, (n) => n.style.color);

  // ----- intro: a large statement on the home page is part of the look
  const introNode = homeTexts.filter((n) => !n.href && n.text.length >= 60 && n.rect.y < vh * 1.5).sort((a, b) => (px(b.style.fontSize) || 0) - (px(a.style.fontSize) || 0))[0];
  const introSize = introNode ? clamp(px(introNode.style.fontSize) || fontSize, fontSize, 72) : fontSize;
  const introStack = introNode?.style.fontFamily || bodyStack;
  const introWeight = introNode ? Number(introNode.style.fontWeight) || weight : weight;
  const introLine = introNode ? clamp(round((px(introNode.style.lineHeight) || introSize * 1.3) / introSize), 1, 1.8) : lineHeight;

  // ----- index grid: measured where the original lists its works
  const coverKeys = new Map();
  for (const [id, list] of Object.entries(covers)) for (const c of list) coverKeys.set(c.key, id);
  const leadWork = onePage ? content.works.find((w) => w.visible !== false) : null;
  if (leadWork) for (const m of pageById.get(leadWork.id).media) if (!coverKeys.has(m.key)) coverKeys.set(m.key, leadWork.id);
  const indexDirs = [home, ...(draft.home?.skip || []).map((id) => pageById.get(id)?.dir).filter(Boolean)];
  let grid = null;
  for (const dir of indexDirs) {
    const dom = dir === home ? homeDom : await loadDom(dir);
    if (!dom) continue;
    // (Pictures far down a long index are often switched off until scrolled to; their boxes still count.)
    const imgs = dom.nodes.filter((n) => n.tag === 'img' && n.src && n.rect.w >= 80 && n.rect.h >= 60 && coverKeys.has(imageKey(n.src)));
    // Slideshows stack several pictures in one place: one per position.
    const cells = [];
    for (const n of imgs) if (!cells.some((c) => Math.abs(c.rect.x - n.rect.x) < 8 && Math.abs(c.rect.y - n.rect.y) < 8)) cells.push(n);
    if (!grid || cells.length > grid.cells.length) grid = { dom, cells };
  }
  const g = { cols: 3, gap: 16, ratio: 1, kind: 'even', caption: 'below', basis: 0, left: 0, right: vw };
  const oneRow = grid && grid.cells.length >= 3 && rowsOf(grid.cells.map((n) => n.rect)).length === 1; // a sideways strip, not a grid
  if (grid && grid.cells.length >= 5 && !oneRow) {
    const rects = grid.cells.map((n) => n.rect);
    const head = rects.filter((r) => r.y < Math.min(...rects.map((x) => x.y)) + 3000);
    const cols = columnsOf(head).filter((c, _, a) => c.items.length >= Math.max(1, Math.max(...a.map((x) => x.items.length)) * 0.3)).sort((a, b) => a.x - b.x);
    const rows = rowsOf(head);
    const perRow = median(rows.map((r) => r.items.length));
    const w = median(head.map((r) => r.w));
    g.left = Math.min(...head.map((r) => r.x));
    g.top = Math.min(...head.map((r) => r.y));
    g.right = Math.max(...head.map((r) => r.x + r.w));
    // Gap: the smallest clear space between a picture and the next one to its right in the same row.
    const gapsX = rows.flatMap((r) => { const it = [...r.items].sort((a, b) => a.x - b.x); return it.slice(1).map((c, i) => c.x - (it[i].x + it[i].w)); }).filter((d) => d > -6 && d < 240);
    g.gap = gapsX.length ? Math.round(clamp(median(gapsX), 0, 120)) : 16;
    // Columns: how many pictures of the usual width fit across the grid.
    g.cols = clamp(Math.round((g.right - g.left + g.gap) / (w + g.gap)), 1, 6);
    void perRow; void cols;
    const ratios = head.map((r) => r.w / r.h);
    const mean = ratios.reduce((s, x) => s + x, 0) / ratios.length;
    const cv = Math.sqrt(ratios.reduce((s, x) => s + (x - mean) ** 2, 0) / ratios.length) / mean;
    g.ratio = round(clamp(median(ratios), 0.4, 2.5));
    // Tiles of differing shapes: masonry. (Rows of differing widths are shown as masonry too.)
    g.kind = cv > 0.14 && g.cols >= 2 ? 'masonry' : 'even';
    // Pictures of differing shapes at an even row rhythm sit inside equal cells, not masonry.
    const tops = rows.map((r) => r.top);
    const pitches = tops.slice(1).map((t, i) => t - tops[i]).filter((d) => d > 60);
    const pitch = median(pitches);
    if (g.kind === 'masonry' && pitches.length >= 3 && pitches.filter((d) => Math.abs(d - pitch) < pitch * 0.04).length >= pitches.length * 0.7) {
      const colW = (g.right - g.left + g.gap) / g.cols;
      const gridW = vw - (nav.placement === 'side' ? sideWidth : 0);
      g.cols = clamp(Math.round(gridW / colW), 1, 6);
      g.kind = 'even'; g.fit = 'contain';
      g.ratio = round(clamp((gridW / g.cols) / (pitch - fontSize * lineHeight * 2), 0.5, 2));
      g.coverPad = `${Math.round(clamp((1 - w / (gridW / g.cols)) / 2, 0, 0.2) * 100)}%`;
      g.gap = 0;
    }
    g.basis = head.length;
    // Masonry: which column each work sits in, so the columns can be rebuilt as
    // the original fills them (a browser left to balance them fills them its own way).
    if (g.kind === 'masonry') {
      const colW = (g.right - g.left + g.gap) / g.cols;
      const place = {};
      for (const n of grid.cells) { const id = coverKeys.get(imageKey(n.src)); if (id && place[id] == null) place[id] = clamp(Math.round((n.rect.x - g.left) / colW), 0, g.cols - 1); }
      if (Object.keys(place).length >= grid.cells.length * 0.8) g.place = place;
    }
    // Captions: a visible title under the picture, on it, or only on hover.
    const votes = [];
    for (const n of grid.cells.slice(0, 24)) {
      const id = coverKeys.get(imageKey(n.src));
      const r = n.rect;
      const labels = grid.dom.nodes.filter((t) => t.text && idOf(t.href) === id);
      const inside = (t) => t.rect.x >= r.x - 4 && t.rect.x + t.rect.w <= r.x + r.w + 4 && t.rect.y >= r.y - 4 && t.rect.y + t.rect.h <= r.y + r.h + 4;
      const under = (t) => t.rect.y >= r.y + r.h - 6 && t.rect.y < r.y + r.h + 120 && t.rect.x < r.x + r.w && t.rect.x + t.rect.w > r.x;
      votes.push(labels.some((t) => !t.hidden && under(t)) ? 'below' : labels.some((t) => !t.hidden && inside(t)) ? 'over' : labels.some((t) => t.hidden || inside(t)) ? 'hover' : 'none');
    }
    g.caption = top(votes, (v) => v) || 'below';
    // In the quick crawl pictures are stand-ins, so boxes sized by the picture
    // itself collapse. If many did, the proportions seen are not to be trusted.
  } else {
    // No measurable pictures: fall back to where the index puts its titles.
    const known = new Set(shown.map((w) => w.id));
    const links = homeDom.nodes.filter((n) => n.text && !n.hidden && known.has(idOf(n.href)) && n.rect.y > 140 && !navNodes.includes(n) && (nav.placement !== 'side' || n.rect.x > sideWidth));
    const lcols = columnsOf(links.map((n) => n.rect), 24).filter((c, _, a) => c.items.length >= Math.max(1, Math.max(...a.map((x) => x.items.length)) * 0.3));
    const ys = [...new Set(links.map((n) => Math.round(n.rect.y)))].sort((a, b) => a - b);
    const pitch = median(ys.slice(1).map((y, i) => y - ys[i]).filter((d) => d > 40));
    if (links.length >= 4 && lcols.length) {
      g.cols = clamp(lcols.length, 1, 4);
      const colW = (vw - (nav.placement === 'side' ? sideWidth : 0)) / g.cols;
      if (pitch && pitch > 80) { g.ratio = round(clamp(colW / (pitch - fontSize * lineHeight * 2), 0.5, 2)); g.kind = 'even'; g.fit = 'contain'; }
      else g.kind = 'masonry';
      g.gap = 0;
      g.basis = links.length;
    } else {
      g.cols = shown.length <= 4 ? 2 : 3;
      g.kind = 'masonry';
    }
  }

  // ----- work page: how pictures and words are arranged
  const wk = { cols: 1, width: 0.7, gap: 16, text: 'above', align: 'center', textWidth: 640, basis: 0, media: 'stack', stage: 0.86, index: false };
  const perPage = [];
  // A work page as measured; where lazy loading left most of its pictures out of that
  // reading, the first full reading (same width) is used instead.
  const loadLayout = async (dir, keys) => {
    const lay = await readDom(path.join(run, 'crawl', dir, 'dom-layout.json')).catch(() => null);
    if (!keys?.size) return lay;
    const seen = (d) => (d ? new Set(d.nodes.filter((n) => ['img', 'video', 'iframe'].includes(n.tag) && n.src && !n.hidden && n.rect.w >= 60).map((n) => (n.tag === 'img' ? imageKey(n.src) : n.src)).filter((k) => keys.has(k))).size : 0);
    if (lay && seen(lay) >= keys.size * 0.8) return lay;
    const full = await readDom(path.join(run, 'crawl', dir, 'dom-desktop.json')).catch(() => null);
    return full && full.viewport?.w === vw && seen(full) > seen(lay) * 1.5 ? full : lay;
  };
  const sideLeft = nav.placement === 'side' && nav.side !== 'right' ? sideWidth : 0;
  const sideRight = nav.placement === 'side' && nav.side === 'right' ? sideWidth : 0;
  const allCoverKeys = new Set(Object.values(covers).flat().map((c) => c.key));
  const arranged = new Map(); // work id -> media key -> { span, row }
  const rawRows = new Map();
  for (const work of [...shown, ...(leadWork ? [leadWork] : [])]) {
    const page = pageById.get(work.id);
    const real = await loadLayout(page.dir, new Set(page.media.map((m) => m.key)));
    if (!real) continue;
    const s = { work, dom: real };
    const nodes = own(s.dom);
    const frame = s.dom.overlay ? { x: 0, w: s.dom.overlay.rect?.w || s.dom.overlay.w || vw } : { x: sideLeft, w: vw - sideLeft - sideRight };
    // Only this work's own pictures: not the logo, menu icons or an index repeated under the work.
    const keyOf = (n) => (n.tag === 'img' ? imageKey(n.src || '') : n.src);
    const order = new Map(page.media.map((m, i) => [m.key, i]));
    const firstByKey = new Map();
    for (const n of nodes) {
      if (!['img', 'video', 'iframe'].includes(n.tag) || !n.src || n.rect.w < 60 || n.rect.h < 40) continue;
      const k = keyOf(n);
      if (order.has(k) && !firstByKey.has(k)) firstByKey.set(k, n);
    }
    const mediaNodes = [...firstByKey.values()];
    if (!mediaNodes.length) continue;
    const kind = galleryKind(s.dom, mediaNodes);
    const seen = kind === 'stack' ? mediaNodes.filter((n) => !n.hidden) : mediaNodes;
    const imgs = (seen.length ? seen : mediaNodes).map((n) => n.rect);
    const rows = rowsOf(imgs);
    let cols = median(rows.map((r) => r.items.length));
    const left = Math.min(...imgs.map((r) => r.x)), right = Math.max(...imgs.map((r) => r.x + r.w));
    const topY = Math.min(...imgs.map((r) => r.y)), bottomY = Math.max(...imgs.map((r) => r.y + r.h));
    const colGaps = rows.filter((r) => r.items.length >= 2).flatMap((r) => { const it = [...r.items].sort((x, y) => x.x - y.x); return it.slice(1).map((c, i) => c.x - (it[i].x + it[i].w)); }).filter((d) => d >= 0 && d < 160);
    const rowGaps = rows.slice(1).map((r, i) => r.top - rows[i].bottom).filter((d) => d >= 0 && d < 300);
    const gap = median(colGaps.length ? colGaps : rowGaps) ?? 16;
    let span = right - left;
    if (kind === 'slideshow') cols = 1;
    if (kind === 'strip') { cols = 1; span = Math.min(frame.w, vw - left); }
    // Rows that do not overlap each other, whose pictures line up (along
    // their tops, middles or bottoms), can be rebuilt exactly, picture by picture. (Columns of differing
    // heights cannot; those keep the column layout.)
    const clean = kind === 'stack' && rows.every((r, i) => (i === 0 || r.top >= rows[i - 1].bottom - 6) && ['top', 'mid', 'bottom'].some((edge) => { const at = (it) => (edge === 'top' ? it.y : edge === 'mid' ? it.y + it.h / 2 : it.y + it.h); return r.items.every((it) => Math.abs(at(it) - at(r.items[0])) <= 12); }));
    if (clean && span > 100 && (work !== leadWork || rows.some((r) => r.items.length >= 2))) rawRows.set(work.id, { rows, gap, extent: span, frameW: s.dom.overlay ? frame.w : 0, nodes: mediaNodes, keyOf });
    if (work === leadWork) continue;
    // Words: the visible caption of a slideshow, else the page's paragraphs.
    const captionLines = new Set(page.media.flatMap((m) => (m.caption || '').split('\n')).map((t) => t.trim()).filter(Boolean));
    const texts = textsOf(nodes).filter((n) => n.text.length >= 2 && !isControl(n.text) && !navNodes.some((v) => v.text === n.text));
    const caps = texts.filter((n) => captionLines.has(n.text.trim()));
    const bodyTexts = texts.filter((n) => !n.href && n.text.length >= 40);
    // (A bare year read as the title is replaced by the address's name later; that is the name to look for.)
    const name = /^(19|20)\d{2}$/.test((work.title || '').trim()) ? work.id.replace(/-/g, ' ') : work.title;
    const flat = (t) => (t || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
    // (A slideshow's caption is its words; elsewhere captions sit under each picture, and the work's own words are what place the text.)
    const named = textsOf(nodes).filter((n) => !n.href && n.rect.x >= sideLeft - 4 && n.rect.x < vw - sideRight && flat(n.text).startsWith(flat(name) || '\u0000'));
    // (The work's name, where shown, heads its words: it says best where they sit.)
    const tb = kind === 'slideshow' && caps.length ? caps : named.length ? [...named, ...bodyTexts.filter((n) => n.rect.x < named[0].rect.x + named[0].rect.w && n.rect.x + n.rect.w > named[0].rect.x && n.rect.y - named[0].rect.y < 400)] : bodyTexts.length ? bodyTexts : caps;
    let text = 'above';
    if (tb.length) {
      const tl = Math.min(...tb.map((n) => n.rect.x)), tr = Math.max(...tb.map((n) => n.rect.x + Math.min(n.rect.w, 900)));
      const ty = median(tb.map((n) => n.rect.y));
      if ((sideLeft && tr <= sideLeft + 40) || (sideRight && tl >= vw - sideRight - 40)) text = 'side';
      else if (kind !== 'strip' && tr <= left + 8 && ty < bottomY) text = 'left';
      else if (kind !== 'strip' && tl >= right - 8 && ty < bottomY) text = 'right';
      // (A statement set over the pictures says above, even with a call to action under them.)
      else text = ty <= topY + 20 || tb.some((n) => !n.href && n.text.length >= 40 && n.rect.y + n.rect.h <= topY + 20) ? 'above' : 'below';
    }
    // (Pictures across the whole width are centred by any measure; then the words, lined up with their left edge, say left.)
    const centred = Math.abs((left + right) / 2 - (frame.x + frame.w / 2)) < frame.w * 0.06
      && !(span > frame.w * 0.8 && tb.length && tb.every((n) => n.style?.textAlign !== 'center') && Math.abs(Math.min(...tb.map((n) => n.rect.x)) - left) < 24);
    // Whether the page shows the work's name at all (many show only the pictures).
    // (Words that match a menu entry still count here: "Flatworks" over the Flatworks page.)
    const titled = !!flat(name) && textsOf(nodes).some((n) => !n.href && n.rect.x >= sideLeft - 4 && n.rect.x < vw - sideRight && (flat(n.text).startsWith(flat(name)) || (flat(n.text).length >= 4 && flat(name).startsWith(flat(n.text)))));
    // The whole index again under the work (common on Cargo).
    const others = new Set(nodes.filter((n) => n.tag === 'img' && n.src && !order.has(imageKey(n.src)) && allCoverKeys.has(imageKey(n.src))).map((n) => imageKey(n.src)));
    perPage.push({ kind, cols, spanPx: span, left, right, top: Math.min(topY, ...tb.filter((n) => n.rect.x >= frame.x && n.rect.x < vw - sideRight).map((n) => n.rect.y)), panelW: s.dom.overlay ? frame.w : 0, width: clamp(span / frame.w, 0.25, 1), gap, text, align: centred ? 'center' : 'left', textWidth: (() => { const wd = tb.filter((n) => n.text.length >= 40); return wd.length ? median(wd.map((n) => n.rect.w)) : tb.length ? median(tb.map((n) => n.rect.w)) : 640; })(),
      stage: clamp((kind === 'strip' ? median(imgs.map((r) => r.h)) : bottomY - topY) / vh, 0.3, 1), index: !s.dom.overlay && others.size >= Math.min(6, Math.max(3, shown.length * 0.5)), many: mediaNodes.length >= 3, titled, id: work.id, rowGap: rowGaps.length ? median(rowGaps) : null,
      // Whether the page offers a way on to the next or previous work.
      pager: textsOf(nodes).some((n) => n.href && n.text.trim().length <= 40 && /^(next|prev(ious)?|back|older|newer)\b|^[←→<>‹›«»]|[←→‹›«»]$/i.test(n.text.trim())) });
  }
  if (perPage.length) {
    // A slideshow or strip is how the site shows any work with several pictures.
    const multi = perPage.filter((p) => p.many);
    wk.media = top(multi.length ? multi : perPage, (p) => p.kind) || 'stack';
    const like = perPage.filter((p) => p.kind === wk.media || !p.many);
    const basis = perPage.filter((p) => p.kind === wk.media).length ? perPage.filter((p) => p.kind === wk.media) : like;
    wk.cols = clamp(Math.round(top(basis, (p) => p.cols)), 1, 4);
    wk.width = round(median(basis.map((p) => p.width)));
    wk.gap = Math.round(clamp(median(basis.map((p) => p.gap)), 0, 80));
    // (Rows may sit closer together, or further apart, than pictures side by side.)
    const rg = basis.map((p) => p.rowGap).filter((x) => x != null);
    wk.rowGap = rg.length ? Math.round(clamp(median(rg), 0, 160)) : wk.gap;
    wk.text = top(basis, (p) => p.text);
    wk.align = top(basis, (p) => p.align);
    wk.textWidth = Math.round(clamp(median(basis.map((p) => p.textWidth)), 240, 900));
    wk.stage = round(median(basis.map((p) => p.stage)));
    wk.index = perPage.filter((p) => p.index).length >= perPage.length * 0.5;
    wk.basis = perPage.length;
    wk.title = perPage.filter((p) => p.titled).length >= perPage.length * 0.5;
    // (Per work too: a site may name some works' pages and not others.)
    wk.titles = Object.fromEntries(perPage.filter((p) => p.id).map((p) => [p.id, p.titled]));
    wk.pager = perPage.filter((p) => p.pager).length >= perPage.length * 0.5;
  }
  // ----- page padding and sidebar
  // Two different insets: the header's (--pad) and the content's (--gutter).
  const leftEdges = [...homeTexts, ...sampleTexts].map((n) => n.rect.x).filter((x) => x > 0 && x < 160);
  const measured = g.basis > 0 && g.right > g.left && !g.fit;
  const stackPages = perPage.filter((p) => p.kind === wk.media);
  // The widest pages define the margin (a low percentile, so one full-bleed page does not erase it).
  const low = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length * 0.2)];
  const contentLeft = measured ? g.left : stackPages.length ? low(stackPages.map((p) => p.left)) : null;
  const contentRight = measured ? g.right : stackPages.length ? vw - low(stackPages.map((p) => vw - p.right)) : null;
  const contentTop = measured && g.top != null ? g.top : stackPages.length ? median(stackPages.map((p) => p.top)) : null;
  const side = nav.placement === 'side';
  let pad = Math.round(clamp(measured && !side ? Math.min(g.left, median(leftEdges) ?? g.left) : median(leftEdges) ?? 16, 4, 96));
  let gutter = pad, mainTop = pad;
  if (side && nav.side === 'right') {
    pad = 30;
    sideWidth = Math.round(clamp(contentRight != null && wk.media !== 'strip' ? Math.min(sideWidth + 60, Math.max(sideWidth, vw - contentRight)) : sideWidth, 140, 420));
    gutter = contentLeft != null ? Math.round(clamp(contentLeft, 0, 160)) : pad;
  } else if (side) {
    const navLeft = Math.min(...navNodes.map((n) => n.rect.x), logoNode?.rect.x ?? Infinity, titleNode?.rect.x ?? Infinity);
    if (Number.isFinite(navLeft)) pad = Math.round(clamp(navLeft, 4, 96));
    if (contentLeft != null) {
      const right = wk.media === 'strip' && !measured ? 0 : clamp(vw - contentRight, 0, 160);
      gutter = Math.round(Math.max(0, Math.min(right, contentLeft - (sideWidth + 16))));
      sideWidth = Math.round(clamp(contentLeft - gutter, 140, 420));
    } else sideWidth = Math.round(clamp(sideWidth + 40, 140, 420));
  } else if (contentLeft != null) {
    // The index and the work pages may be inset differently; the smaller inset is the page's margin.
    const insets = [Math.min(contentLeft, vw - contentRight)];
    if (stackPages.length) insets.push(Math.max(0, Math.min(...stackPages.map((p) => Math.min(p.left, vw - p.right)))));
    gutter = Math.round(clamp(Math.min(...insets), 0, 200));
  }
  if (side) mainTop = Math.round(clamp(contentTop ?? pad, 0, 200));
  // A top header's own spacing: from the top of the page to its first line, and from its last line to the work.
  let headTop = null, headBottom = null;
  // (Only for a header led by a name or logo; a header of controls under a paragraph is drawn its own way.)
  if (!side && (logoNode || titleNode) && !nav.pictures) {
    const items = [...navNodes, logoNode, titleNode].filter((n) => n && !n.hidden && n.rect.y < 400);
    if (items.length) {
      const top = Math.min(...items.map((n) => n.rect.y)), bottom = Math.max(...items.map((n) => n.rect.y + n.rect.h));
      headTop = Math.round(clamp(top, 0, 160));
      if (contentTop != null && contentTop > bottom) headBottom = Math.round(clamp(contentTop - bottom, 0, 200));
    }
  }
  // The work page's width is a share of what is left inside the gutters.
  if (stackPages.length) wk.width = round(clamp(median(stackPages.map((p) => p.spanPx / Math.max(200, p.panelW ? p.panelW - 2 * gutter : vw - (side ? sideWidth : 0) - 2 * gutter))), 0.25, 1));

  // Each picture's share of its row. Rows are measured against the full
  // content width, so a narrow, centred work stays narrow; beside a text
  // column they are measured against the pictures' own extent.
  const innerW = Math.max(200, vw - (side ? sideWidth : 0) - 2 * gutter);
  const beside = wk.text === 'left' || wk.text === 'right';
  for (const [id, r] of rawRows) {
    const full = beside ? r.extent : Math.max(r.extent, r.frameW ? r.frameW - 2 * gutter : innerW);
    const byRect = new Map();
    for (const row of r.rows) [...row.items].sort((x, y) => x.x - y.x).forEach((rect, i) => byRect.set(rect, { span: Math.min(1, Math.floor(((rect.w + r.gap) / (full + r.gap)) * 1000) / 1000), row: i === 0 }));
    arranged.set(id, new Map(r.nodes.filter((n) => byRect.has(n.rect)).map((n) => [r.keyOf(n), byRect.get(n.rect)])));
  }
  // Write each work's own arrangement into the content.
  let arrangedCount = 0;
  for (const w of content.works) {
    const a = arranged.get(w.id), keys = pageById.get(w.id)?.media.map((m) => m.key) || [];
    for (const m of w.media) { delete m.span; delete m.row; }
    if (!a || (wk.media !== 'stack' && w !== leadWork) || keys.length !== w.media.length || !keys.every((k) => a.has(k))) continue;
    w.media.forEach((m, i) => { const x = a.get(keys[i]); m.span = x.span; if (x.row) m.row = true; });
    arrangedCount++;
  }
  // ----- the menu itself, as the original has it: the same entries in the
  // same order, with indented sub-entries, labels that are not links, and
  // links that leave the site. Used when most of it can be pointed at the
  // rebuilt pages; otherwise the menu is put together from the works and pages.
  {
    const dom = navNodes.every((n) => menuDom.nodes.includes(n)) ? menuDom : homeDom;
    const xs = navNodes.map((n) => n.rect.x), ys = navNodes.map((n) => n.rect.y);
    const minX = Math.min(...xs), minY = Math.min(...ys), maxY = Math.max(...ys.map((y, i) => y + navNodes[i].rect.h));
    const side = nav.placement === 'side';
    // (A side menu's band reaches a little above the links found so far: a long first entry is not among them.)
    const inBand = (n) => (side ? n.rect.x >= minX - 12 && n.rect.x <= minX + 70 && n.rect.y >= minY - (n.href ? 90 : 40) && n.rect.y <= maxY + 260 : n.rect.y + n.rect.h / 2 >= minY - 6 && n.rect.y + n.rect.h / 2 <= maxY + 6);
    const title = (content.site.title || '').trim().toLowerCase();
    // (Icon links, an SVG or a small picture, count too: they are named after where they go.)
    const icon = (n) => !n.text && !n.hidden && n.href && (n.tag === 'svg' || (n.tag === 'img' && n.rect.w <= 48 && n.rect.h <= 48)) && inBand(n);
    const cand = navNodes.length >= 2 ? dom.nodes.filter((n) => icon(n) || (n.text && !n.hidden && (!n.text.includes('\n') || (n.href && n.text.split('\n').length === 2)) && n.text.trim().length >= 1 && n.text.trim().length <= 60 && inBand(n)
      && n.text.trim().toLowerCase() !== title && (n.href || (side && n.rect.y > minY - 60 && n.rect.y < maxY)))) : [];
    const at = new Map(dom.nodes.map((n, i) => [n, i]));
    if (side && cand.length >= 2) {
      // Folders: entries tucked away under a label until it is clicked sit between the visible ones in the page's own order.
      const first = Math.min(...cand.map((n) => at.get(n))), last = Math.max(...cand.map((n) => at.get(n)));
      const tucked = dom.nodes.filter((n, i) => i > first && i < last && n.hidden && n.text && n.href && !n.text.includes('\n') && n.text.trim().length <= 40 && n.rect.x >= minX - 12 && n.rect.x <= minX + 70 && n.rect.w <= 420);
      for (const n of tucked) n.tucked = true;
      cand.push(...tucked);
    }
    cand.sort(side ? (a, b) => at.get(a) - at.get(b) : (a, b) => a.rect.x - b.rect.x);
    const workIds = new Map(content.works.map((w) => [w.id, w])), sectionIds = new Set((content.sections || []).map((x) => x.id));
    const slug = (t) => t.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    const items = [];
    let unresolved = 0, internal = 0, prevBottom = null;
    const seen = cand.filter((n) => !n.tucked);
    const lineGap = median(seen.slice(1).map((n, i) => n.rect.y - (seen[i].rect.y + seen[i].rect.h)).filter((g) => g >= 0)) || 0;
    for (const n of cand) {
      // (A long entry wrapped onto two lines is one entry.)
      // (An icon with no words, a social link drawn in an icon font, is named for where it goes, or left out.)
      let label = (n.text || '').trim().replace(/\s*\n\s*/g, ' ');
      if (!label.replace(/[\s\uFE00-\uFE0F\u200B-\u200D\uE000-\uF8FF]/g, '')) {
        const host = (() => { try { return new URL(n.href, origin + '/').hostname.replace(/^www\./, ''); } catch { return ''; } })();
        const social = { 'instagram.com': 'Instagram', 'facebook.com': 'Facebook', 'twitter.com': 'Twitter', 'x.com': 'X', 'linkedin.com': 'LinkedIn', 'vimeo.com': 'Vimeo', 'youtube.com': 'YouTube', 'tiktok.com': 'TikTok', 'behance.net': 'Behance', 'pinterest.com': 'Pinterest', 'threads.net': 'Threads', 'bsky.app': 'Bluesky', 'tumblr.com': 'Tumblr', 'dribbble.com': 'Dribbble' }[host];
        if (/^mailto:/i.test(n.href || '')) label = 'Email';
        else if (social) label = social;
        else continue;
      }
      let href = null, section;
      if (/^(log ?in|sign ?in|cart|search|menu|close)$/i.test(label)) continue;
      if (n.href && !/^#|^javascript:/.test(n.href)) {
        if (/^(mailto:|tel:)/.test(n.href)) href = n.href;
        else {
          const id = idOf(n.href);
          if (id && (workIds.has(id) || pageIds.has(id))) { href = `/${id}/`; internal++; }
          else if (sectionIds.has(slug(label)) || (id && sectionIds.has(id))) { section = sectionIds.has(slug(label)) ? slug(label) : id; href = `/#${section}`; internal++; }
          else if (id && aliasIds.has(id)) { href = '/'; internal++; }
          else if (/^https?:/.test(n.href) && !n.href.startsWith(origin)) href = n.href;
          else if (/^#|^javascript:/.test(n.href) || !id) href = null;
          // (A page left out of the import on purpose, a shop or a blog, leaves the menu quietly.)
          else if (dropped.has(id) || /^(cart|cart-page|checkout|basket|bag|account|my-account|login|log-in|sign-in|search|wishlist)$/.test(id)) continue;
          else { unresolved++; if (process.env.PT_DEBUG) console.log('menu: unresolved', id, label); continue; }
        }
      }
      if (items.some((it) => it.label === label && it.href === href)) continue;
      const it = { label, href };
      if (section) it.section = section;
      if (side && (n.tucked || n.rect.x >= minX + 4)) it.level = 1;
      if (n.tucked) it.tucked = true;
      if (side && !n.tucked && prevBottom != null && n.rect.y - prevBottom > Math.max(10, lineGap * 2.2)) it.gap = true;
      if (!n.tucked) prevBottom = n.rect.y + n.rect.h;
      items.push(it);
    }
    // (A band of links taller than a menu bar, or a very long one, is an index of the works, not a menu.)
    const menuLike = side ? items.length <= 45 : maxY - minY <= 90 && items.filter((x) => !x.tucked).length <= 14;
    // Folders and dropdowns: a label in the menu ("Work") with entries that only show on
    // hover or click. The crawl wrote the menu out as the page has it, switched-off
    // entries included; those under a label become that folder's entries.
    if (!side && !items.some((it) => it.tucked)) {
      const outline = (dom.menu?.length ? dom.menu : homeDom.menu) || [];
      const resolve = (href) => {
        if (!href || /^#|^javascript:/.test(href)) return undefined;
        const id = idOf(href);
        if (!id || dropped.has(id)) return undefined;
        if (workIds.has(id) || pageIds.has(id)) return `/${id}/`;
        if (aliasIds.has(id)) return '/';
        return undefined;
      };
      const norm = (t) => (t || '').toLowerCase().replace(/^folder:\s*/, '').replace(/\s+/g, ' ').trim();
      const folders = [];
      for (let i = 0; i < outline.length; i++) {
        const e = outline[i];
        if (e.hidden || !e.text) continue;
        const kids = [];
        for (let j = i + 1; j < outline.length && outline[j].depth > e.depth && outline[j].hidden; j++) {
          const to = resolve(outline[j].href);
          if (to && outline[j].text && !kids.some((k) => k.href === to)) kids.push({ label: outline[j].text, href: to });
        }
        if (kids.length && !folders.some((f) => norm(f.label) === norm(e.text))) folders.push({ label: e.text, href: resolve(e.href) ?? null, kids, at: i });
      }
      if (folders.length) {
        // The menu in the outline's order: its visible top entries, each folder opened out.
        const out = [], used = new Set();
        for (let i = 0; i < outline.length; i++) {
          const e = outline[i];
          if (e.hidden || !e.text) continue;
          const f = folders.find((x) => x.at === i);
          const it = items.find((x) => !used.has(x) && norm(x.label) === norm(e.text));
          if (f) {
            if (it) used.add(it);
            out.push({ label: f.label, href: null });
            if (f.href && !f.kids.some((k) => k.href === f.href)) out.push({ label: f.label, href: f.href, level: 1, tucked: true });
            for (const k of f.kids) out.push({ ...k, level: 1, tucked: true });
            for (const k of f.kids) for (const x of items) if (x.href === k.href && !x.level) used.add(x);
          } else if (it) { used.add(it); out.push(it); }
        }
        if (out.filter((x) => !x.level).length >= 2) {
          for (const x of items) if (!used.has(x)) out.push(x);
          items.splice(0, items.length, ...out);
          internal = Math.max(internal, items.filter((x) => x.href && x.href.startsWith('/')).length);
        }
      }
    }
    // A side menu's folders whose entries the page leaves out until clicked: the menu's outline still lists them,
    // in order. Labels left with nothing under them take those entries, a run each (works, then pages), when the
    // runs and the labels match up; else the entries follow as they are.
    if (side && !items.some((it) => it.tucked)) {
      const outline = (dom.menu?.length ? dom.menu : homeDom.menu) || [];
      const extra = [];
      for (const o of outline) {
        const label = (o.text || '').trim();
        if (!o.hidden || !o.href || !label || label.length > 40) continue;
        const id = idOf(o.href);
        if (!id || !(workIds.has(id) || pageIds.has(id)) || items.some((it) => it.href === `/${id}/`) || extra.some((x) => x.href === `/${id}/`)) continue;
        extra.push({ label, href: `/${id}/`, kind: workIds.has(id) ? 'work' : 'page' });
      }
      if (extra.length) {
        const empty = items.filter((it, i) => !it.href && !(items[i + 1]?.level));
        const runs = [];
        for (const x of extra) { if (runs.at(-1)?.kind === x.kind) runs.at(-1).list.push(x); else runs.push({ kind: x.kind, list: [x] }); }
        if (empty.length && runs.length === empty.length) {
          runs.forEach((r, i) => items.splice(items.indexOf(empty[i]) + 1, 0, ...r.list.map((x) => ({ label: x.label, href: x.href, level: 1, tucked: true }))));
        } else {
          for (const e of empty) items.splice(items.indexOf(e), 1);
          extra.forEach((x, i) => items.push({ label: x.label, href: x.href, ...(i === 0 ? { gap: true } : {}) }));
        }
        internal += extra.length;
      }
    }
    if (process.env.PT_DEBUG) console.log('menu read:', JSON.stringify({ items, internal, unresolved, band: maxY - minY, side }));
    // (A menu of one or two entries, "About" beside the name, is still the site's menu when every entry was found.)
    const small = !side && internal >= 1 && unresolved === 0 && items.length <= 3 && items.filter((it) => it.href).length === internal;
    if (menuLike && (internal >= 2 || small) && unresolved <= items.length * 0.34) {
      content.site.menu = items;
      // What the menu links to is part of the site, whatever the index shows.
      for (const it of items) { const w = it.href && workIds.get(it.href.replace(/\//g, '')); if (w && w.visible === false && w.media?.length) w.visible = true; }
    } else delete content.site.menu;
  }

  // ----- menus the text reader misses, and home pages composed as one screen
  const workIdSet = new Set(content.works.map((w) => w.id)), sectionIdSet = new Set((content.sections || []).map((x) => x.id));
  const slugOf = (t) => t.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const abs = (src) => new URL(src, origin + '/').href;
  // Where a link goes, in the rebuilt site's terms; undefined when it cannot be followed.
  // (`index`: an address that shows the index again, e.g. "Enter" on a cover, as opposed to the cover itself.)
  const route = (href, label = '', { index = false } = {}) => {
    if (!href || /^#|^javascript:/.test(href)) return null;
    if (/^(mailto:|tel:)/.test(href)) return href;
    const id = idOf(href);
    if (id && (workIdSet.has(id) || pageIds.has(id))) return `/${id}/`;
    if (sectionIdSet.has(slugOf(label))) return `/#${slugOf(label)}`;
    if (id && sectionIdSet.has(id)) return `/#${id}`;
    if (id && aliasIds.has(id)) return index && id !== 'home' ? '/~index/' : '/';
    if (/^https?:/.test(href) && !href.startsWith(origin)) return href;
    return undefined;
  };
  const titleOf = (r) => { const id = r && r.replace(/^\/|\/$/g, ''); return content.works.find((w) => w.id === id)?.title || content.pages.find((p) => p.id === id)?.title || ''; };
  const isPainted = (n) => !!(n.box?.bg && alpha(n.box.bg) > 0.2);

  // A menu of pictures: three or more linked pictures in a row at the top (or in the side column).
  if (!content.site.menu) {
    const logoKey = logo ? imageKey(logo.src) : null;
    const picsIn = (dom, low = false) => dom.nodes.filter((n) => n.tag === 'img' && n.src && !n.src.startsWith('data:') && !n.hidden && n.href && imageKey(n.src) !== logoKey && n.rect.w >= 36 && n.rect.w <= 320 && n.rect.h >= 36 && n.rect.h <= 320
      && (nav.placement === 'side' ? n.rect.x < vw * 0.3 : n.rect.y < (low ? vh * 0.6 : 320)));
    // (A label is words: no bullets around it, and a file's address reads as the file's name, "Resume".)
    const picLabel = (t, href) => {
      let x = String(t).replace(/^[\s\u2022\u25CF\u00B7*·•●○◦\-–—|]+|[\s\u2022\u25CF\u00B7*·•●○◦\-–—|]+$/g, '').trim();
      if (/^https?:|^\//.test(x)) {
        const file = decodeURIComponent((x.split('?')[0].split('/').filter(Boolean).pop() || '')).replace(/\.[a-z0-9]+$/i, '');
        const word = file.split(/[_\-\s]+/).find((w) => /^(cv|resume|résumé|portfolio|bio|statement)$/i.test(w));
        x = word ? (word.length <= 2 ? word.toUpperCase() : word.charAt(0).toUpperCase() + word.slice(1).toLowerCase()) : file.replace(/[_-]+/g, ' ') || x;
      }
      return x;
    };
    const doms = [menuDom, ...samples.map((s) => s.dom)];
    // (Lower on the first screen too, when the row leads to the site's own pages, an About or a CV, not only to works.)
    const pagey = (n) => { const r = route(n.href); return !!r && (/\.pdf(\?|$)/i.test(n.href) || (r.startsWith('/') && pageIds.has(r.replace(/\//g, '')))); };
    for (const [dom, low] of [...doms.map((d) => [d, false]), [menuDom, true]]) {
      const pics = low ? picsIn(dom, true).filter((n, _, all) => all.some(pagey)) : picsIn(dom);
      if (pics.length < 3) continue;
      const row = rowsOf(pics.map((n) => n.rect)).sort((a, b) => b.items.length - a.items.length)[0];
      const inRow = pics.filter((n) => row.items.includes(n.rect)).sort((a, b) => (nav.placement === 'side' ? a.rect.y - b.rect.y : a.rect.x - b.rect.x));
      const items = inRow.map((n) => ({ n, href: route(n.href) })).filter((x) => x.href).map(({ n, href }) => ({
        label: picLabel((n.alt && !/\.(png|jpe?g|gif|webp|svg)$/i.test(n.alt) ? n.alt : titleOf(href)) || href, href),
        href, image: { src: abs(n.src), width: Math.round(n.rect.w), height: Math.round(n.rect.h) } }));
      if (items.length >= 3) {
        content.site.menu = items; nav.pictures = true;
        const xs = [...inRow.map((n) => n.rect), ...(logoNode ? [logoNode.rect] : [])];
        const left = Math.min(...xs.map((r) => r.x)), right = Math.max(...xs.map((r) => r.x + r.w));
        if (nav.placement === 'top' && Math.abs((left + right) / 2 - vw / 2) < vw * 0.06 && left > vw * 0.08) nav.align = 'middle';
        break;
      }
    }
  }

  // A menu kept on a page of its own (Wix "Menu" pages): the home page links to it, and it is
  // little more than a list of links to the site's pages. Its links are the menu.
  if (!content.site.menu) {
    const homeFull = await readDom(path.join(run, 'crawl', home, 'dom-desktop.json')).catch(() => null);
    const linked = [...new Set([...homeDom.nodes, ...(homeFull?.nodes || []), ...(homeDom.menu || []), ...(homeFull?.menu || [])].filter((n) => n.href).map((n) => idOf(n.href)).filter((id) => id && pageById.has(id) && !workIdSet.has(id) && !pageIds.has(id)))];
    for (const id of linked) {
      const p = pageById.get(id);
      if (p.media.length > 2) continue;
      const dom = await readDom(path.join(run, 'crawl', p.dir, 'dom-desktop.json')).catch(() => null);
      if (!dom) continue;
      const raw = [];
      for (const n of dom.nodes) {
        if (n.href && n.text) raw.push({ text: n.text, href: n.href });
        for (const r of n.runs || []) if (r.href && r.text) raw.push({ text: r.text, href: r.href });
      }
      const items = [];
      for (const l of raw) {
        const label = l.text.trim();
        if (!label || label.length > 40 || label.includes('\n')) continue;
        const href = route(l.href, label);
        if (!href || items.some((x) => x.href === href)) continue;
        if (/^(menu|close)$/i.test(label) || (href === '/' && /^home$/i.test(label))) continue;
        items.push({ label: label === 'IG' ? 'Instagram' : label, href });
      }
      if (items.filter((x) => x.href.startsWith('/')).length >= 4) { content.site.menu = items; break; }
    }
  }

  // A row of controls (Cargo): view switches, a column count, filters by section, Info, Email.
  if (!content.site.menu) {
    // (A line of words with links in it, "EMAIL / INSTAGRAM / VIMEO", is a row of entries too.)
    const linkRuns = (n) => (n.runs || []).filter((r) => r.href && (r.text || '').trim() && (r.text || '').trim().length <= 30);
    const short = homeDom.nodes.filter((n) => n.text && !n.hidden && n.rect.y < 320 && n.rect.h < 44 && ((!n.text.includes('\n') && n.text.trim().length <= 20) || (!n.href && linkRuns(n).length && n.text.trim().length <= 80)));
    const row = rowsOf(short.map((n) => n.rect)).sort((a, b) => b.items.length - a.items.length)[0];
    const inRow = row ? short.filter((n) => row.items.includes(n.rect)).sort((a, b) => a.rect.x - b.rect.x) : [];
    const about = content.pages.find((p) => /about|info|bio/i.test(`${p.id} ${p.title}`));
    const items = [];
    let prevRight = null;
    for (const n of inRow) {
      if (!n.href && linkRuns(n).length && (n.text.trim().length > 20 || n.text.includes('\n'))) {
        let first = false;
        for (const r of linkRuns(n)) {
          const href = route(r.href, r.text.trim());
          // (A link back to the home page under another name, "Email" to a form, is not that entry.)
          if (!href || (href === '/' && !/^(home|index|all|work|works)$/i.test(r.text.trim())) || items.some((x) => x.href === href)) continue;
          items.push({ label: r.text.trim(), href, ...(prevRight != null && n.rect.x - prevRight > 6 && !first ? { gap: true } : {}) });
          first = true;
        }
        prevRight = n.rect.x + n.rect.w;
        continue;
      }
      const label = n.text.trim();
      let href = n.href ? route(n.href, label) : null, action = null;
      if (!n.href) {
        if (/^(all|everything)$/i.test(label)) href = '/';
        else if (sectionIdSet.has(slugOf(label))) href = `/#${slugOf(label)}`;
        else if (/^(gallery|grid|images|thumbnails)$/i.test(label)) action = 'view:grid';
        else if (/^(list|index|text)$/i.test(label)) action = 'view:list';
        else if (/^[1-9]$/.test(label)) action = `cols:${label}`;
        else if (/^(info|about|information|bio)$/i.test(label) && about) href = `/${about.id}/`;
      }
      if (!href && !action) { prevRight = n.rect.x + n.rect.w; continue; }
      const it = { label, href };
      if (action) it.action = action;
      if (isPainted(n) && !inRow.every(isPainted)) it.active = true;
      if (prevRight != null && n.rect.x - prevRight > 6) it.gap = true;
      prevRight = n.rect.x + n.rect.w;
      items.push(it);
    }
    if (process.env.PT_DEBUG) console.log('control row:', JSON.stringify({ row: inRow.map((n) => n.text.trim().slice(0, 20)), items, sections: [...sectionIdSet] }));
    if (items.length >= 4 && items.filter((it) => it.href).length >= 2) content.site.menu = items;
  }

  // A home page made as one composed screen (a splash of pictures around a name, a
  // painting with the name and a few buttons over it): kept as placed, by share of the
  // screen, when it does not carry the header the other pages share.
  let stage = null;
  if (homeDom.scrollHeight <= vh * 1.15 && menuDom !== homeDom) {
    const sig = (dom) => dom.nodes.filter((n) => n.href && !n.hidden && n.rect.y < 320).map((n) => ({ href: n.href, x: n.rect.x, y: n.rect.y }));
    const inner = sig(menuDom), onHome = sig(homeDom);
    const same = inner.filter((a) => onHome.some((b) => b.href === a.href && Math.abs(b.x - a.x) < 40 && Math.abs(b.y - a.y) < 40)).length;
    const vis = homeDom.nodes.filter((n) => !n.hidden && !isCookie(n) && n.rect.w > 4 && n.rect.h > 4 && n.rect.y < vh && n.rect.x < vw && n.rect.y + n.rect.h > 0
      && ((n.tag === 'img' && n.src && !n.src.startsWith('data:')) || (n.text && n.text.trim().length <= 200)));
    if (!(inner.length >= 2 && same >= inner.length * 0.6) && vis.length >= 2 && vis.length <= 30) {
      const bg = vis.find((n) => n.tag === 'img' && n.rect.w >= vw * 0.9 && n.rect.h >= vh * 0.85);
      const items = vis.filter((n) => n !== bg).map((n) => {
        const href = n.href ? route(n.href, n.text || '', { index: true }) : null;
        // A button's painted box (fill, outline, rounding) around its words is part of it.
        const cx = n.rect.x + n.rect.w / 2, cy = n.rect.y + n.rect.h / 2;
        const box = n.tag === 'img' ? null : (homeDom.boxes || []).filter((b) => b.tag !== 'body' && b.tag !== 'html' && !b.hidden && b.rect.w < vw * 0.6 && b.rect.h < vh * 0.3
          && cx >= b.rect.x && cx <= b.rect.x + b.rect.w && cy >= b.rect.y && cy <= b.rect.y + b.rect.h).sort((a, b) => a.rect.w * a.rect.h - b.rect.w * b.rect.h)[0];
        const r = box ? box.rect : n.rect;
        const at = { x: round(r.x / vw, 4), y: round(r.y / vh, 4), w: round(r.w / vw, 4), h: round(r.h / vh, 4) };
        if (n.tag === 'img') return { kind: 'image', src: abs(n.src), alt: n.alt || '', href: href || null, ...at };
        return { kind: 'text', text: n.text.trim(), href: href || null, ...at,
          style: { size: px(n.style.fontSize) || fontSize, color: n.style.color || null, background: box?.bg || (isPainted(n) ? n.box.bg : null), align: n.style.textAlign || 'left',
            font: n.style.fontFamily || null, weight: n.style.fontWeight || null, border: box?.border?.top || null, radius: box?.radius || null } };
      }).filter((it) => it.href !== undefined);
      if (items.length >= 2) stage = { background: bg ? { src: abs(bg.src), alt: bg.alt || '' } : null, items };
    }
  }
  await writeFile(path.join(run, 'site', 'content', 'site.json'), JSON.stringify(content, null, 2));

  // ----- fonts
  const [fBody, fHead, fNav, fTitle, fIntro] = await Promise.all([
    resolveFont(bodyStack, weight, fontsDir, traits), resolveFont(hStack, hWeight, fontsDir, traits), resolveFont(navStack, navWeight, fontsDir, traits),
    resolveFont(titleStack, titleWeight, fontsDir, traits), resolveFont(introStack, introWeight, fontsDir, traits),
  ]);
  const fonts = { body: fBody, heading: fHead, nav: fNav, title: fTitle, intro: fIntro };
  const faces = [...new Set(Object.values(fonts).map((f) => f.faces).filter(Boolean).flatMap((f) => f.split('\n')))].join('\n');
  const em = (v, size) => (v ? `${round(v / size, 3)}em` : '0');

  const coverText = draft.home?.layout === 'cover' ? [...homeTexts].sort((a, b) => (px(b.style.fontSize) || 0) - (px(a.style.fontSize) || 0))[0] : null;
  const tokens = {
    '--bg': bg, '--fg': fg, '--muted': muted,
    '--font-body': fBody.css, '--font-size': `${round(clamp(fontSize, 11, 22))}px`, '--font-weight': weight,
    '--line-height': lineHeight, '--letter-spacing': em(ls, fontSize),
    '--font-heading': fHead.css, '--heading-size': `${round(hSize)}px`, '--heading-weight': hWeight, '--heading-line': hLine,
    '--heading-transform': hTransform, '--heading-spacing': em(hSpacing, hSize), '--heading-align': hAlign,
    '--heading-color': hColor && Math.abs(lum(hColor) - bgLum) >= 45 ? hColor : fg,
    '--font-nav': fNav.css, '--nav-size': `${round(clamp(navSize, 10, 24))}px`, '--nav-weight': navWeight, '--nav-transform': navTransform, '--nav-spacing': em(navSpacing, navSize), '--nav-style': navItalic ? 'italic' : 'normal',
    '--nav-color': navColor && Math.abs(lum(navColor) - bgLum) >= 45 ? navColor : fg,
    '--font-title': fTitle.css, '--title-size': `${round(titleSize)}px`, '--title-weight': titleWeight, '--title-transform': titleTransform, '--title-spacing': em(titleSpacing, titleSize), '--title-line': titleLine,
    '--title-color': titleNode && Math.abs(lum(titleNode.style.color) - bgLum) >= 45 ? titleNode.style.color : fg,
    '--font-intro': fIntro.css, '--intro-size': `${round(introSize)}px`, '--intro-weight': introWeight, '--intro-line': introLine,
    '--pad': `${pad}px`, '--gutter': `${gutter}px`, '--main-top': `${mainTop}px`, ...(headTop != null ? { '--head-top': `${headTop}px` } : {}), ...(headBottom != null ? { '--head-bottom': `${headBottom}px` } : {}), '--gap': `${g.gap}px`, '--cols': g.cols, '--cell-ratio': g.ratio,
    '--side-width': `${sideWidth || 220}px`, '--logo-width': logo ? `${logo.width}px` : 'auto',
    '--work-cols': wk.cols, '--work-width': `${Math.round(wk.width * 100)}%`, '--work-gap': `${wk.gap}px`, '--work-row-gap': `${wk.rowGap ?? wk.gap}px`, '--text-width': `${wk.textWidth}px`, '--stage-height': `${Math.round(wk.stage * 100)}vh`,
    '--caption-align': draft.home?.captionAlign || 'left', '--hero-width': `${Math.round((draft.home?.heroWidth || 1) * 100)}%`, ...(draft.home?.banner ? { '--banner': String(draft.home.banner) } : {}), '--splash-color': coverText?.style.color || 'rgb(255, 255, 255)', '--cover-fit': g.fit || 'cover', '--cover-pad': g.coverPad || (g.fit ? '8%' : '0px'), '--rule': 'transparent',
  };
  // A menu that names the works themselves (common with a sidebar and a small body of work).
  const shownIds = new Set(shown.map((w) => w.id));
  const namedInMenu = new Set(navNodes.map((n) => idOf(n.href)).filter((id) => shownIds.has(id))).size;
  nav.listWorks = shown.length <= (nav.placement === 'side' ? 16 : 8) && (namedInMenu >= 2 || [...navIds].filter((id) => shownIds.has(id)).length >= Math.min(3, shown.length));
  // A gallery home page under a name of our own making ("Work") has no menu entry of its own on the original.
  { const lead = content.works.find((w) => w.visible !== false); if (nav.listWorks && lead && /^(work|selected-work|home-gallery|home-work)$/.test(lead.id) && lead.title === 'Work') nav.hideLead = true; }
  const design = {
    nav, logo,
    grid: { kind: g.kind, caption: g.caption, ...(g.place ? { place: g.place } : {}), sizes: `(max-width: 480px) 100vw, (max-width: 800px) 50vw, ${Math.ceil(100 / g.cols)}vw` },
    work: { text: wk.text, align: wk.align, media: wk.media, title: wk.title !== false && (headingNodes.length > 0 || samples.length < 2), titles: wk.titles || {}, pager: wk.pager !== false, index: wk.index },
    intro: introSize >= fontSize * 1.6 ? 'statement' : 'plain',
    ...(stage ? { stage } : {}),
    ...(onePage ? { home: 'gallery' } : draft.home?.layout === 'cover' && content.site.cover ? { home: 'cover' } : draft.home?.layout === 'hero' && content.site.cover ? { home: 'hero' } : {}),
  };
  const css = [
    `/* Measured from ${origin} by importer/src/theme.mjs. */`,
    faces,
    ':root {', ...Object.entries(tokens).map(([k, v]) => `  ${k}: ${v};`), '}', '',
  ].filter((l) => l !== '').join('\n') + '\n';
  await mkdir(path.join(run, 'site', 'src', 'styles'), { recursive: true });
  await writeFile(path.join(run, 'site', 'src', 'styles', 'tokens.css'), css);
  await writeFile(path.join(run, 'site', 'src', 'design.json'), JSON.stringify(design, null, 2) + '\n');
  const report = {
    tokens, design,
    font: { original: fBody.original, used: fBody.name, substituted: fBody.substituted },
    fonts: Object.fromEntries(Object.entries(fonts).map(([k, f]) => [k, { original: f.original, used: f.name, substituted: f.substituted }])),
    basis: { samplePages: samples.map((s) => s.work.id), bodyTextNodes: body.length, navLinks: navNodes.map((n) => n.text.trim()), gridCells: g.basis, workPagesMeasured: wk.basis, worksArranged: arrangedCount, sideWidth },
  };
  await writeFile(path.join(run, 'extract', 'theme.json'), JSON.stringify(report, null, 2));
  return report;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) { console.error('usage: node src/theme.mjs runs/<host>'); process.exit(1); }
  const r = await buildTheme(path.resolve(process.argv[2]));
  const d = r.design, t = r.tokens;
  console.log(`menu ${d.nav.placement}/${d.nav.align}/${d.nav.style} [${r.basis.navLinks.slice(0, 6).join('|')}] · ${d.logo ? `logo ${d.logo.width}x${d.logo.height}` : `title ${t['--title-size']} ${r.fonts.title.used}`} · grid ${t['--cols']} ${d.grid.kind} gap ${t['--gap']} ratio ${t['--cell-ratio']} cap ${d.grid.caption} (${r.basis.gridCells} cells) · work ${d.work.media} ${t['--work-cols']} col ${t['--work-width']} text ${d.work.text} ${d.work.align}${d.work.index ? ' +index' : ''}${d.work.title ? '' : ' no-title'} (${r.basis.workPagesMeasured}p, ${r.basis.worksArranged} arranged) · body ${t['--font-size']} ${r.font.used}${r.font.substituted ? `←${r.font.original}` : ''} · h ${t['--heading-size']} ${r.fonts.heading.used} · intro ${d.intro} ${t['--intro-size']} · pad ${t['--pad']} side ${r.basis.sideWidth} · ${t['--bg']}/${t['--fg']}`);
}
