#!/usr/bin/env node
// Import a portfolio into Portable's own format.
//
//   node src/portable.mjs https://artist.example [--out DIR] [--no-model]
//
// 1. read      every page once, text and picture addresses only (crawl.mjs --content-only)
// 2. structure model sorts the text into projects, sections and pages (extract.mjs)
// 3. measure   real layout of a few pages, for the design (crawl.mjs --layout, theme.mjs)
// 4. convert   into Portable's model (portable-site.mjs): projects of works,
//              captions split into title / year / size / material, pictures
//              saved at up to 2000px
// 5. build     an agent writes the site as its own code in their look (src/build/)
//
// Writes <out>/portable/site.json and <out>/portable/media/*, the site's code in <out>/theme/
// (with build.json) and its pages, drawn, in <out>/portable/look/. Without model
// access (or with --no-model) step 2 uses the layout-only draft and captions
// are split by pattern.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { appendFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { imageKey, slugify } from './dom.mjs';
import './netguard.mjs';
import { extractJson, hasApiKey, spent } from './llm.mjs';
import { ALL_SHOWN, PALETTE_COLORS, normalizeMenu, normalizeSite } from './portable-site.mjs';
import { buildTheme, layoutTargets } from './theme.mjs';
import { chromeOf, homeSectionsOf, labelsOf, linkFor, locationIn, menuFrom, readCrawl, projectLinks, richBlocks, richStatement, socialLinks } from './page-extras.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const url = args.find((a) => /^https?:\/\//.test(a));
const flag = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const main = process.argv[1] === fileURLToPath(import.meta.url);
if (main && !url) { console.error('usage: node src/portable.mjs <url> [--out DIR] [--no-model] [--reuse]'); process.exit(1); }
const host = url ? new URL(url).host.replace(/^www\./, '') : '';
const run = path.resolve(flag('--out', path.join(here, '..', 'runs', host)));
const out = path.join(run, 'portable');
let useModel = main && !args.includes('--no-model') && (hasApiKey() || (() => { try { return JSON.parse(execFileSync('claude', ['auth', 'status']).toString()).loggedIn; } catch { return false; } })());
const readJson = async (f) => JSON.parse(await readFile(f, 'utf8'));
const exists = (f) => access(f).then(() => true, () => false);
const sha = (s) => createHash('sha1').update(s).digest('hex').slice(0, 12);

const started = Date.now();
const timings = [];
async function step(name, fn) {
  const t0 = Date.now();
  const r = await fn();
  timings.push({ step: name, seconds: Math.round((Date.now() - t0) / 100) / 10 });
  console.log(`✓ ${name}  ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  return r;
}
const node = (script, ...a) => {
  try { execFileSync('node', [path.join(here, script), ...a], { stdio: ['ignore', 'ignore', 'inherit'] }); }
  catch (e) { if (e.status === 2) { console.error('Import stopped: the site could not be read.'); process.exit(2); } throw e; }
};

// ---------- design: measured look -> nearest Portable settings ----------
const rgb = (c) => (c || '').match(/[\d.]+/g)?.slice(0, 3).map(Number) || [255, 255, 255];
const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const fontKind = (f) => (/mono|courier|cousine/i.test(f?.used || '') || /mono/i.test(f?.original || '') ? 'mono' : /garamond|fraunces|serif|tinos|gelasio/i.test(f?.used || '') && !/sans/i.test(f?.used || '') ? 'serif' : 'sans');
const pxOf = (v) => parseFloat(v) || 0;

export function designFrom(theme, bio) {
  const t = theme?.tokens || {}, d = theme?.design || {};
  const bg = rgb(t['--bg']);
  const lum = 0.2126 * bg[0] + 0.7152 * bg[1] + 0.0722 * bg[2];
  const palette = lum < 90 ? 'ink' : Object.entries(PALETTE_COLORS).filter(([k]) => k !== 'ink').sort((a, b) => dist(bg, hex(a[1])) - dist(bg, hex(b[1])))[0][0];
  const cols = Number(t['--cols']) || 3;
  const size = pxOf(t['--font-size']);
  const pad = pxOf(t['--pad']);
  const gap = pxOf(t['--gap']);
  const ratio = Number(t['--cell-ratio']) || 1;
  const cap = d.grid?.caption;
  return {
    palette,
    headingFont: fontKind(theme?.fonts?.heading || theme?.fonts?.title),
    bodyFont: fontKind(theme?.font) === 'serif' ? 'serif' : 'sans',
    textSize: size && size < 13.5 ? 'small' : size > 17 ? 'large' : 'regular',
    desktopColumns: cols, phoneColumns: cols >= 3 ? 2 : 1,
    imageSize: cols === 1 ? 'large' : 'medium',
    aspect: d.grid?.kind === 'masonry' || d.grid?.fit === 'contain' ? 'original' : ratio > 1.15 ? 'landscape' : ratio < 0.87 ? 'portrait' : 'square',
    gap: Math.round((gap - 16) / 16), margin: pad < 24 ? 'tight' : pad > 64 ? 'roomy' : 'regular',
    align: t['--heading-align'] === 'center' ? 'center' : 'left',
    captions: cap === 'none' ? 'none' : cap === 'hover' ? 'title' : 'full',
    captionAlign: t['--caption-align'] === 'center' ? 'center' : 'left',
    frame: 'none',
    nav: d.nav?.placement === 'side' ? 'stacked' : d.nav ? 'top' : 'hidden',
    bioPosition: bio ? 'top' : 'hidden', bio: (bio || '').slice(0, 400),
    showName: !d.logo,
  };
}

// ---------- captions -> title / year / size / material ----------
const YEAR = /\(?\b((?:1[89]|20)\d{2}(?:\s*[–-]\s*(?:\d{2}|\d{4}))?)\b\)?/;
const U = String.raw`\s*(?:cm|mm|in\.?|inches|ft|m|"|”|″|''|'|’)?`;
const N = String.raw`\d+(?:[.,]\d+)?(?:\s+\d\/\d)?`;
const SIZE = new RegExp(`${N}${U}\\s*(?:x|×|by)\\s*${N}${U}(?:\\s*(?:x|×|by)\\s*${N}${U})?`, 'i');
const MATERIAL = /\b(oil|acrylic|watercolou?r|gouache|ink|marker|pen|graphite|pencil|charcoal|pastel|crayon|tempera|linen|canvas|paper|bristol|panel|wood|bronze|ceramic|clay|porcelain|stoneware|steel|resin|glass|textile|thread|wool|silk|cotton|print|screenprint|lithograph|etching|linocut|woodcut|risograph|photograph|archival|pigment|giclée|c-print|inkjet|mixed media|collage|digital video|marble|plaster|aluminium|aluminum|enamel|foam|found objects?)\b/i;
const tidy = (s) => s.replace(/^[\s,;:.–—-]+|[\s,;:–—-]+$/g, '').trim();

// Best effort without a model: a quoted or first-line title, then size, year
// and material picked out of what is left, wherever they sit.
export function splitByPattern(caption) {
  const r = { title: '', year: '', size: '', material: '' };
  let rest = caption.replace(/[ \t]+/g, ' ').replace(/\n{2,}/g, '\n').trim();
  const q = rest.match(/^[“"‘']([^”"’']{1,80})[”"’']/) || rest.match(/^<([^>]{1,80})>/);
  if (q) { r.title = q[1].trim(); rest = rest.slice(q[0].length); }
  else if (caption.includes('\n')) { const first = caption.split('\n')[0].trim(); if (first.length <= 80 && !SIZE.test(first)) { r.title = first; rest = caption.split('\n').slice(1).join('\n'); } }
  const sz = rest.match(SIZE);
  if (sz) { r.size = tidy(sz[0]); rest = rest.replace(sz[0], rest.includes('\n') ? '' : ', '); }
  // Several lines: each line is one field ("Sewn ribbon, inkjet prints on mylar"). One line: commas separate them.
  const parts = (rest.includes('\n') ? rest.split(/\s*\n\s*/) : rest.split(/\s*[,;|·•]\s*/)).map(tidy).filter(Boolean);
  const left = [];
  for (const part of parts) {
    const y = part.match(YEAR);
    if (!r.year && y && part.replace(y[0], '').trim().length <= 2) { r.year = y[1]; continue; }
    if (!r.material && MATERIAL.test(part) && part.length < 80) { r.material = part; continue; }
    left.push(part);
  }
  // "Field, orange" with no quotes: what is left at the start is the title.
  if (!r.title && left.length && left.join(', ').length <= 80) r.title = left.join(', ');
  else if (!r.title && left[0]?.length <= 80) r.title = left[0];
  // "Field, orange, 2025" or "Cage (2019)": the year at the end of the title is the year.
  const ty = r.title.match(/(?:,\s*|\s+[I|/·–—-]\s+|\s+\(|\s+)((?:1[89]|20)\d{2}(?:\s*[–-]\s*(?:1[89]|20)?\d{2})?)\)?$/);
  if (ty) { r.year ||= ty[1]; r.title = tidy(r.title.slice(0, ty.index)); }
  return r;
}

// An answer whose words are not in its caption belongs to another caption: the pattern split stays.
const squashWords = (t) => String(t || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const fitsCaption = (caption, r) => [r.title, r.size, r.material].every((f) => !f || squashWords(caption).includes(squashWords(f)));

// (The model's answers are kept beside the run, so a re-run asks only about captions it has not seen.)
async function splitCaptions(items, cacheFile = null) {
  const res = items.map((c) => splitByPattern(c));
  if (!useModel || !items.length) return res;
  const cache = cacheFile ? await readJson(cacheFile).catch(() => ({})) : {};
  const todo = [];
  items.forEach((c, i) => { if (cache[c] && fitsCaption(c, cache[c])) res[i] = cache[c]; else todo.push(i); });
  if (!todo.length) return res;
  const fresh = await splitCaptionsByModel(todo.map((i) => items[i]));
  todo.forEach((i, k) => { if (fresh[k]) { res[i] = fresh[k]; cache[items[i]] = fresh[k]; } });
  if (cacheFile && fresh.some(Boolean)) await writeFile(cacheFile, JSON.stringify(cache)).catch(() => {});
  return res;
}
// The model's split of each caption, or null where it gave none.
async function splitCaptionsByModel(items) {
  const res = items.map(() => null);
  const SCHEMA = { type: 'object', additionalProperties: false, required: ['items'], properties: { items: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['i', 'title', 'year', 'size', 'material'], properties: {
    i: { type: 'integer' }, title: { type: 'string', description: 'The work\'s title, exactly as written. Empty if the caption gives none.' },
    year: { type: 'string' }, size: { type: 'string', description: 'Dimensions exactly as written, e.g. "120 × 150 cm"' },
    material: { type: 'string', description: 'Medium / materials exactly as written, e.g. "Oil on linen"' } } } } } };
  const SYSTEM = 'You split captions from an artist\'s portfolio into fields. Copy text exactly as written: same language, spelling and punctuation. Never translate, correct or invent. A field the caption does not give is empty. Descriptive sentences are not a title.';
  const BATCH = 60;
  const jobs = [];
  for (let s = 0; s < items.length; s += BATCH) {
    const chunk = items.slice(s, s + BATCH);
    jobs.push(extractJson({ system: SYSTEM, schema: SCHEMA, model: 'haiku', prompt: `Split each caption. Return one entry per caption, with its number as i.\n\n${chunk.map((c, k) => `[${s + k}] ${JSON.stringify(c)}`).join('\n')}` })
      .then(({ data }) => {
        for (const x of data.items) {
          if (!(x.i >= s && x.i < s + chunk.length) || !fitsCaption(items[x.i], x)) continue;
          res[x.i] = { title: x.title, year: x.year, size: x.size, material: x.material };
        }
      })
      .catch((e) => console.log(`  caption model failed (${String(e.message).slice(0, 80)}); kept pattern split`)));
  }
  await Promise.all(jobs);
  return res;
}

// ---------- pictures ----------
// Largest useful size from hosts that resize on request.
function masterUrl(src) {
  const cargo = src.match(/^(https:\/\/freight\.cargo\.site)\/(?:[a-z]\/[^/]+\/)+(i\/.+)$/);
  if (cargo) return `${cargo[1]}/w/2000/q/90/${cargo[2]}`;
  if (/images\.squarespace-cdn\.com/.test(src)) return src.split('?')[0] + '?format=2500w';
  if (/static\.wixstatic\.com\/media\//.test(src)) return src.replace(/\/v1\/.*$/, '');
  if (/format-cdn|myportfolio\.com/.test(src)) return src.replace(/_rw_\d+/, '_rw_1920');
  return src;
}
async function savePicture(src) {
  const name = `${sha(imageKey(src))}.webp`;
  const file = path.join(out, 'media', name);
  if (await exists(file)) { const m = await sharp(file).metadata(); return { uri: `media/${name}`, width: m.width, height: m.height }; }
  for (const u of [...new Set([masterUrl(src), src])]) {
    try {
      const res = await fetch(u, { signal: AbortSignal.timeout(60000), headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36' } });
      if (!res.ok) continue;
      const info = await sharp(Buffer.from(await res.arrayBuffer()), { failOn: 'none', animated: /\.gif(\?|$)|~mv2\.gif/i.test(u) }).rotate().resize({ width: 2000, height: 2000, fit: 'inside', withoutEnlargement: true }).webp({ quality: 82 }).toFile(file);
      return { uri: `media/${name}`, width: info.width, height: info.height };
    } catch {}
  }
  return null;
}
// A video file the site plays itself (an .mp4 on the builder's own servers, as Cargo has): copied
// like the pictures, with a still from its first second as the work's picture.
const VIDEO_FILE = /\.(mp4|webm|mov|m4v)(\?|$)/i;
async function saveVideos(works) {
  const { chromium } = await import('playwright');
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 2000, height: 2000 }, userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36' });
  let done = 0;
  try {
    await pool(works, 3, async (w) => {
      const src = w.src;
      const name = sha(src);
      // The file itself, up to 80 MB.
      try {
        const res = await fetch(src, { signal: AbortSignal.timeout(120000), headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36' } });
        const len = Number(res.headers.get('content-length') || 0);
        if (res.ok && (!len || len <= 80e6)) {
          const buf = Buffer.from(await res.arrayBuffer());
          if (buf.length <= 80e6) { const ext = (src.match(VIDEO_FILE)?.[1] || 'mp4').toLowerCase(); await writeFile(path.join(out, 'media', `${name}.${ext}`), buf); w.src = `media/${name}.${ext}`; }
        }
      } catch {}
      // A still, drawn by the browser from the video.
      const page = await ctx.newPage();
      try {
        await page.setContent(`<body style="margin:0;background:#000"><video id="v" muted playsinline preload="auto" src="${src.replace(/"/g, '&quot;')}"></video></body>`);
        const size = await page.evaluate(() => new Promise((res) => {
          const v = document.getElementById('v');
          const seek = () => { v.currentTime = Math.min(1, (v.duration || 2) / 4); };
          v.addEventListener('seeked', () => res({ w: v.videoWidth, h: v.videoHeight }), { once: true });
          if (v.readyState >= 2) seek(); else v.addEventListener('loadeddata', seek, { once: true });
          setTimeout(() => res(null), 30000);
        }));
        if (size?.w) {
          await page.evaluate(({ w, h }) => { const v = document.getElementById('v'); const k = Math.min(1, 2000 / Math.max(w, h)); v.style.width = `${Math.round(w * k)}px`; v.style.height = `${Math.round(h * k)}px`; }, size);
          const shot = await page.locator('#v').screenshot();
          const file = path.join(out, 'media', `${name}.webp`);
          const info = await sharp(shot).webp({ quality: 82 }).toFile(file);
          w.photo = { id: `photo_${w.id}`, uri: `media/${name}.webp`, width: info.width, height: info.height };
          done++;
        }
      } catch {} finally { await page.close(); }
    });
  } finally { await browser.close(); }
  return done;
}
async function pool(items, n, fn) {
  const results = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (next < items.length) { const i = next++; results[i] = await fn(items[i], i); } }));
  return results;
}

// ---------- their look ----------
// The measured theme, plus what the reader saw of how the site behaves: whether
// a project opens over the index, and whether the home page is a gallery of its own.
async function lookFrom(theme, projects, sections, content, { works, pages, arrange }) {
  if (!theme?.tokens) return null;
  const d = theme.design || {};
  const read = await readJson(path.join(run, 'extract', 'pages.json')).catch(() => ({ pages: [] }));
  const real = read.pages.filter((p) => !p.synthetic && p.media?.length);
  const panel = real.length >= 2 && real.filter((p) => p.hasPanel).length >= real.length * 0.6;
  let gallery = read.pages.find((p) => p.synthetic && ['stack', 'strip', 'slideshow'].includes(p.gallery) && projects.some((pr) => pr.id === slugify(p.id) && !pr.hidden));
  // A home page that shows one project's own pictures, as its page does, is that page.
  // (So is a home strip or slideshow of pictures: it is drawn the way the site draws a work.)
  let mirror = (gallery?.gallery === 'strip' && d.work?.media === 'strip') || (gallery?.gallery === 'slideshow' && d.work?.media === 'slideshow');
  // A site with one body of work on show opens on it: its pictures, not a grid of one tile.
  if (!gallery && !d.stage && !(content.site.cover?.src && /^(hero|cover)$/.test(content.site.layout || ''))) {
    const shown = projects.filter((pr) => !pr.hidden);
    // (Not when works on their own are on show beside it: the home lists them.)
    const loose = works.some((w) => !w.project && !w.hidden && !w.featured);
    const only = shown.length === 1 && !loose ? read.pages.find((p) => slugify(p.id) === shown[0].id) : null;
    if (only) { gallery = only; mirror = true; }
  }
  if (!gallery && read.home) {
    const dom = await readJson(path.join(run, 'crawl', read.home, 'dom-desktop.json')).catch(() => null);
    const keys = new Set((dom?.nodes || []).filter((n) => ['img', 'video'].includes(n.tag) && n.src && !n.hidden && n.rect.w >= 200).map((n) => (n.tag === 'img' ? imageKey(n.src) : n.src)));
    const same = (p) => p.media.filter((m) => keys.has(m.key)).length;
    const best = keys.size >= 2 ? real.filter((p) => projects.some((pr) => pr.id === slugify(p.id)) && p.media.length >= 2).sort((a, b) => same(b) - same(a))[0] : null;
    if (best && same(best) >= Math.max(2, best.media.length * 0.6) && same(best) >= keys.size * 0.6) { gallery = best; mirror = true; }
  }
  const homeProject = gallery ? slugify(gallery.id) : null;
  const picture = async (src, w, h, alt = '') => { const saved = src && (await savePicture(src)); return saved ? { uri: saved.uri, width: w || saved.width, height: h || saved.height, alt } : null; };
  const logo = d.logo?.src ? await picture(d.logo.src, d.logo.width, d.logo.height, d.logo.alt || '') : null;

  // Where a link of the original goes, among the imported things.
  const has = (list, id) => list.some((x) => x.id === id);
  const contentIds = new Set(content.works.map((w) => w.id));
  const target = (href) => {
    if (href == null) return null;
    if (/^(mailto:|tel:|https?:)/.test(href)) return { to: 'url', href };
    if (href === '/') return { to: 'home' };
    if (href === '/~index/') return { to: 'index' };
    const sec = href.match(/^\/#(.+)$/)?.[1];
    // (A section with nothing on show in it, a shop left out of the import, is not a place to go.)
    if (sec) return has(sections, sec) && projects.some((pr) => pr.section === sec && !pr.hidden) ? { to: 'section', id: sec } : undefined;
    const raw = href.replace(/^\/|\/$/g, ''), id = slugify(raw);
    if (id === homeProject) return { to: 'home' };
    if (has(projects, id)) return { to: 'project', id };
    if (has(works, id)) return { to: 'work', id };
    if (has(pages, raw)) return { to: 'page', id: raw };
    if (has(pages, id)) return { to: 'page', id };
    // A page the import folded away (an index again, a folder's landing page) shows the index.
    if (contentIds.has(raw)) return { to: 'index' };
    return undefined;
  };

  const menu = [];
  const srcMenu = content.site.menu || [];
  for (const [i, m] of srcMenu.entries()) {
    let t = m.action ? { to: 'action', action: m.action } : target(m.href);
    // (A "Works" or "Index" heading with nothing under it opens the index of the work: on the copy, the home page.)
    if (t === null && !m.level && !srcMenu[i + 1]?.level && /^(works?|index|projects?|portfolio|archive)$/i.test((m.label || '').trim())) t = { to: 'home' };
    if (t === undefined) continue;
    // (A separator ("—", "/"), a cart count ("0"; a year is an entry), or a link already in the menu (the phone menu's copy of it) is not an entry.)
    if (!m.image && !/\p{L}|\d{2,}/u.test(m.label || '')) continue;
    if (menu.some((x) => x.label === m.label && JSON.stringify(x.target) === JSON.stringify(t))) continue;
    const image = m.image ? await picture(m.image.src, m.image.width, m.image.height, m.label) : null;
    menu.push({ label: m.label, target: t, ...(m.level ? { level: m.level } : {}), ...(m.tucked ? { tucked: true } : {}), ...(m.gap ? { gap: true } : {}), ...(m.active ? { active: true } : {}), ...(image ? { image } : {}) });
  }

  let stage = null;
  if (d.stage) {
    const items = [];
    for (const it of d.stage.items) {
      const t = target(it.href);
      if (t === undefined) continue;
      const at = { x: it.x, y: it.y, w: it.w, h: it.h };
      if (it.kind === 'image') { const p = await picture(it.src, 0, 0, it.alt); if (p) items.push({ kind: 'image', image: p, target: t, ...at }); }
      else items.push({ kind: 'text', text: it.text, target: t, style: it.style, ...at });
    }
    const background = d.stage.background ? await picture(d.stage.background.src, 0, 0, d.stage.background.alt) : null;
    if (items.length >= 2) stage = { background, items };
  }

  // Headings over groups of pictures, at the size the original set them.
  const groupSizes = content.works.flatMap((w) => (w.groups || []).map((g) => g.size)).filter((v) => v > 0).sort((a, b) => a - b);
  const tokens = { ...theme.tokens, ...(groupSizes.length ? { '--group-size': `${groupSizes[Math.floor(groupSizes.length / 2)]}px` } : {}) };
  return {
    tokens, fonts: theme.fonts || {},
    layout: {
      nav: { ...d.nav, group: !!d.nav?.listWorks && sections.length > 0 },
      logo,
      // The original's own menu, entry by entry, when it could be read.
      menu: menu.length >= 1 ? menu : null,
      // How the home page starts: one composed screen, a project's pictures, one picture, or the grid.
      home: stage ? 'stage' : gallery ? 'gallery' : content.site.cover?.src && /^(hero|cover)$/.test(content.site.layout || '') ? 'cover' : 'grid',
      // (A home strip or slideshow stays one, whatever the project pages do.)
      homeMedia: gallery?.synthetic && ['strip', 'slideshow'].includes(gallery.gallery) ? gallery.gallery : null,
      stage, homeProject, mirror, cover: content.site.cover?.src ? 'home-cover' : null,
      // (Column places are by the original's ids; the rebuilt ones are slugs of them.)
      grid: { ...(d.grid || {}), ...(d.grid?.place ? { place: Object.fromEntries(Object.entries(d.grid.place).map(([id, c]) => [slugify(id), c])) } : {}) },
      project: { text: d.work?.text === 'side' ? 'left' : d.work?.text, title: d.work?.title !== false, titles: Object.fromEntries(Object.entries(d.work?.titles || {}).map(([id, t]) => [slugify(id), !!t])), pager: d.work?.pager !== false, align: d.work?.align, open: panel ? 'panel' : 'page', media: d.work?.media },
      arrange,
      // The bio may come from an About page; only words on the home page itself are an introduction there.
      intro: content.site.intro?.trim() ? d.intro : 'none',
    },
  };
}

// ---------- convert ----------
// Icon links ("︎") get the service's name.
// The still picture YouTube or Vimeo shows for a video, from its player address.
async function videoStill(src) {
  const yt = src.match(/(?:youtube(?:-nocookie)?\.com\/(?:embed\/|watch\?v=|v\/|shorts\/)|youtu\.be\/)([\w-]{11})/)?.[1];
  if (yt) return `https://i.ytimg.com/vi/${yt}/hqdefault.jpg`;
  const vm = src.match(/vimeo\.com\/(?:video\/)?(\d+)/)?.[1];
  if (!vm) return null;
  try {
    const r = await fetch(`https://vimeo.com/api/oembed.json?url=${encodeURIComponent(`https://vimeo.com/${vm}`)}&width=1280`, { signal: AbortSignal.timeout(10000) });
    return r.ok ? (await r.json()).thumbnail_url || null : null;
  } catch { return null; }
}

const SERVICES = { instagram: 'Instagram', behance: 'Behance', linkedin: 'LinkedIn', twitter: 'Twitter', x: 'X', facebook: 'Facebook', vimeo: 'Vimeo', youtube: 'YouTube', tiktok: 'TikTok', pinterest: 'Pinterest', dribbble: 'Dribbble', tumblr: 'Tumblr', substack: 'Substack', etsy: 'Etsy', bsky: 'Bluesky', threads: 'Threads', are: 'Are.na', github: 'GitHub', spotify: 'Spotify', soundcloud: 'SoundCloud' };
const safeHost = (u) => { try { return new URL(u).hostname; } catch { return ''; } };
function labelFor(l) {
  if (/\p{L}{2}/u.test(l.label || '')) return l.label;
  try { const h = new URL(l.href).hostname.replace(/^www\./, ''); return SERVICES[h.split('.')[0]] || h; } catch { return l.label; }
}

// Text pages get their address, formatting and pictures; the home page its own sections;
// the site its menu, fixed words and profile links. Pictures found here are saved like works'.
async function extras({ content, crawl, name, projects, works, pages, pics, look, logoKey }) {
  const read = await readCrawl(run);
  const origin = read.origin || crawl.origin || url;
  const chrome = chromeOf(read.pages);
  const byUrl = new Map(read.pages.map((p) => [p.url.replace(/\/+$/, ''), p]));
  const bySlug = new Map(read.pages.map((p) => [p.slug, p]));
  const readPages = (await readJson(path.join(run, 'extract', 'pages.json')).catch(() => ({ pages: [] }))).pages || [];
  const urlOf = new Map(readPages.map((p) => [p.id, p.url]));
  const workKeys = new Set(pics.map((p) => imageKey(p.src)));
  const toSave = [];
  // Text pages.
  for (const pg of pages) {
    const crawled = bySlug.get(pg.id) || byUrl.get((urlOf.get(pg.id) || '').replace(/\/+$/, ''));
    pg.sourceUrl = crawled?.url || urlOf.get(pg.id) || '';
    pg.blocks = richBlocks(pg.blocks || [], crawled, origin, { chrome, skip: (src) => imageKey(src) === logoKey });
    for (const b of pg.blocks) if (b.type === 'image') toSave.push(b);
  }
  // Projects' statements, with their links and emphasis.
  for (const pr of projects) {
    const crawled = byUrl.get((pr.sourceUrl || '').replace(/\/+$/, ''));
    const html = richStatement(pr.statement, crawled, origin, { chrome });
    if (html) pr.statementHtml = html;
    const links = projectLinks(crawled, origin, { chrome });
    if (links.length) pr.links = links;
  }
  // The home page's own sections.
  const menuHrefs = new Set([...(read.home?.dom.menu || []).map((m) => linkFor(m.href, read.home.url, origin)), ...(content.site.menu || []).map((m) => linkFor(m.href, origin, origin))].filter(Boolean));
  const captions = new Set(works.flatMap((w) => [w.caption, ...(w.caption || '').split('\n'), w.title]).map((t) => String(t || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')).filter(Boolean));
  const said = new Set([name, content.site.footer].map((t) => String(t || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')).filter(Boolean));
  const n = (t) => String(t || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  const menuLabels = new Set([...(look?.layout?.menu || []).map((m) => n(m.label)), ...(content.site.menu || []).map((m) => n(m.label)), ...projects.map((p) => n(p.title))].filter(Boolean));
  const pagePaths = new Set(pages.map((pg) => linkFor(pg.sourceUrl, origin, origin)).filter(Boolean));
  const homeSections = homeSectionsOf(read.home, origin, { chrome, menuHrefs, menuLabels, pagePaths, captions, skipText: said,
    isWorkPicture: (src) => workKeys.has(imageKey(src)) });
  for (const b of homeSections) if (b.type === 'image') toSave.push(b);
  // (A home page that is only a gallery says nothing of its own.)
  const saved = await pool(toSave, 6, (b) => savePicture(b.src));
  toSave.forEach((b, i) => { if (saved[i]) Object.assign(b, saved[i]); b.width = saved[i]?.width || b.width; b.height = saved[i]?.height || b.height; delete b.src; });
  const keep = (list) => list.filter((b) => b.type !== 'image' || b.uri);
  for (const pg of pages) pg.blocks = keep(pg.blocks);
  const menu = menuFrom(look?.layout?.menu);
  const labels = labelsOf(read.pages, { chrome, footer: (content.site.footer || '').trim(), name, menuLabels: new Set([...menu.map((m) => m.label), ...menu.flatMap((m) => (m.children || []).map((c) => c.label)), ...(content.site.menu || []).map((m) => m.label)]) });
  return { homeSections: keep(homeSections), menu, labels, social: socialLinks(read.pages) };
}

async function convert(theme) {
  const content = await readJson(path.join(run, 'site', 'content', 'site.json'));
  const importedAt = new Date().toISOString();
  await rm(out, { recursive: true, force: true });
  await mkdir(path.join(out, 'media'), { recursive: true });
  const notes = [];

  // About text, for the bio when the index has no introduction.
  const aboutPage = content.pages.find((p) => /about|bio|info|statement/i.test(`${p.id} ${p.title}`));
  const firstPara = aboutPage?.blocks.find((b) => b.type === 'text' && (b.text || '').length >= 40)?.text || '';
  // A bio is sentences, not a line of client names ("Creative Boom / Lagom Design").
  const sentence = (t) => (t || '').length >= 60 && (t.match(/\s/g) || []).length >= 8 && /[.!?]/.test(t);
  let bio = sentence(content.site.intro) ? content.site.intro : sentence(firstPara) ? firstPara : '';

  // The artist's name: the part every page's browser title shares ("Drawing — Quinn Girard"),
  // else what the reader found, so long as it reads like a name and not a menu item.
  const crawl = await readJson(path.join(run, 'crawl', 'site.json'));
  const tails = new Map();
  for (const pg of crawl.pages) for (const part of (pg.title || '').split(/\s+[|–—·•-]\s+/).map((x) => x.trim()).filter(Boolean)) tails.set(part, (tails.get(part) || 0) + 1);
  const shared = [...tails].filter(([t, n]) => n >= Math.max(2, crawl.pages.length * 0.6) && /\p{L}{2}/u.test(t) && t.length <= 60).sort((a, b) => b[1] - a[1])[0]?.[0];
  const nameLike = (t) => t && /\p{L}{2}/u.test(t) && !/^\d/.test(t) && t.length <= 60;
  let name = [content.site.ownerName, shared, content.site.title].find(nameLike) || '';
  // "jenniferxiao" is an address, not a name: a bio that opens with the name has it written properly.
  if (name && !/\s/.test(name)) {
    const squash = (t) => t.toLowerCase().replace(/[^\p{L}]/gu, '');
    const said = [bio, firstPara, ...content.pages.flatMap((pg) => pg.blocks.map((b) => b.text || '')), ...content.works.flatMap((w) => w.text || [])].join('\n');
    const full = [...said.matchAll(/(\p{Lu}\p{Ll}[\p{L}'’-]*(?:\s+\p{Lu}\p{Ll}[\p{L}'’-]*){1,3})/gu)].map((m) => m[1]).find((t) => squash(t) === squash(name) || squash(t).startsWith(squash(name)));
    if (full) name = full;
  }

  // An email anywhere on the site, when the reader did not find one.
  const allText = JSON.stringify([content.pages, content.works.map((w) => w.text), content.site.footer]);
  const email = content.site.email || allText.match(/[\w.+-]+@[\w-]+(\.[\w-]+)+/)?.[0] || '';

  const projects = [], works = [], pages = [...content.pages], home = [];
  const arrange = {}; // work id -> { span, row }: the original's rows, for their look
  const pics = []; // { work, src }
  const captions = []; // { work, text }
  const addWork = (id, m, project, base = {}) => {
    const w = { id, createdAt: importedAt, photo: null, kind: m.type === 'video' ? 'video' : m.type === 'embed' ? 'embed' : 'image', ...(m.type !== 'image' ? { src: m.src } : {}),
      title: base.title || '', year: base.year || '', size: base.size || '', material: base.material || '', caption: m.caption || '', shown: ALL_SHOWN, onSite: true, hidden: !!base.hidden, project };
    works.push(w);
    if (m.type === 'image') pics.push({ work: w, src: m.src });
    else if (m.poster) pics.push({ work: w, src: m.poster });
    else w.photo = { id: `photo_${id}`, uri: m.src, width: m.width || 16, height: m.height || 9 };
    if (/^(copyright|©|\(c\))|\b(powered by|made with|built with|created with)\s+(adobe|squarespace|cargo|wix|format|pixpa|wordpress|webflow|carbonmade|smugmug)/i.test(w.caption.trim())) w.caption = '';
    if (w.caption) captions.push({ work: w, text: w.caption });
    return w;
  };
  const detail = (p, re) => p.details?.find((d) => re.test(d.label))?.value || '';

  // The site's logo picture shows up on pages too; it is not a work. Nor is a picture
  // that turns up in several projects (a menu made of pictures, a shared banner).
  const logoKey = theme?.design?.logo?.src ? imageKey(theme.design.logo.src) : null;
  const seenIn = new Map();
  for (const p of content.works) for (const k of new Set((p.media || []).filter((m) => m.src).map((m) => imageKey(m.src)))) seenIn.set(k, (seenIn.get(k) || 0) + 1);
  // (On most pages, that is: a project's picture shown again under "more work" elsewhere is still its own.)
  const withPics = content.works.filter((p) => p.media?.length).length;
  const furniture = (src) => (logoKey && imageKey(src) === logoKey) || (seenIn.get(imageKey(src)) || 0) >= Math.max(3, withPics * 0.6);
  // "Publications - Seif Kousmate": the site's name after a title is the browser title, not the title.
  const nameTail = name ? new RegExp(`\\s+[-–—|·:]\\s+${name.replace(/[.*+?^${}()|[\]\\]/g, (c) => '\\' + c)}$`, 'i') : null;
  if (nameTail) for (const x of [...content.works, ...pages]) if (x.title && nameTail.test(x.title)) x.title = x.title.replace(nameTail, '').trim();
  // The same words after a bar on several titles ("Greenland | zarialynn") are a signature, not part of each title.
  {
    const TAIL = /\s+[|–—·]\s+([^|–—·]{2,40})$/;
    const tails = new Map();
    for (const x of content.works) { const t = (x.title || '').match(TAIL)?.[1]?.trim().toLowerCase(); if (t) tails.set(t, (tails.get(t) || 0) + 1); }
    for (const x of [...content.works, ...pages]) { const m = (x.title || '').match(TAIL); if (m && (tails.get(m[1].trim().toLowerCase()) || 0) >= 3) x.title = x.title.slice(0, m.index).trim(); }
  }
  for (const p of content.works) {
    const media = (p.media || []).filter((m) => m.src && !m.missing && !furniture(m.src));
    const id = slugify(p.id);
    if (!media.length) {
      // Words and no pictures: a page, not a project.
      // (The home page listed as a work, its picture being the logo, is neither.)
      if (p.text?.length && !/^(home|index)$/i.test((p.title || '').trim()) && !pages.some((x) => x.id === id)) pages.push({ id, title: p.title, blocks: p.text.map((t) => ({ type: 'text', text: t })) });
      continue;
    }
    // A menu that numbers its projects ("1", "2"): the page's own first line is the title.
    if (/^\d{1,3}$/.test(p.title) && p.text?.[0] && p.text[0].length <= 60) { p.title = p.text[0].replace(/^[<\[(]|[>\])]$/g, '').trim(); p.text = p.text.slice(1); }
    // "Away from the dreamland I 2016-2019": the year goes in its own field.
    { const ty = (p.title || '').match(/\s+(?:[I|/·–—-]\s+)?\(?((?:1[89]|20)\d{2}(?:\s*[–-]\s*(?:1[89]|20)?\d{2})?)\)?$/); if (ty && ty.index > 0 && !/^\s*(1[89]|20)\d{2}[\s,;:–—-]*$/.test(p.title.slice(0, ty.index))) { p.year ||= ty[1].replace(/\s+/g, ''); p.title = p.title.slice(0, ty.index).replace(/[\s,;:–—-]+$/, '').trim(); } }
    // The page repeating its own title as its first line is not part of the statement.
    const plain = (t) => (t || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
    if (p.text?.[0] && plain(p.text[0]) && plain(p.title).includes(plain(p.text[0]))) p.text = p.text.slice(1);
    // A title that is only the page's address ("personalcomics") is no title.
    // A bare year as the title ("2024" over a page at /paintings): the address names it, the year is the year.
    if (/^(19|20)\d{2}$/.test((p.title || '').trim()) && /^[a-z][a-z-]{2,}$/.test(p.id)) { p.year ||= p.title.trim(); p.title = p.id.replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase()); }
    if (p.title === p.id && /^[a-z0-9-]+$/.test(p.title) && !/^\d+$/.test(p.title)) {
      const yearLine = /^(19|20)\d{2}$/.test((p.text?.[0] || '').trim());
      if (yearLine) { p.year ||= p.text[0].trim(); p.text = p.text.slice(1); }
      // A plain word ("paintings", "woodblock") reads fine as a title; run-together words ("personalcomics") do not.
      if (/^[a-z]+(-[a-z]+)*$/.test(p.title) && p.title.replace(/-/g, '').length <= 13) p.title = p.title.replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase());
      else if (p.text?.[0] && p.text[0].length <= 60 && media.length > 1 && !/^\d+$/.test(p.text[0].trim())) { p.title = p.text[0]; p.text = p.text.slice(1); }
      else p.title = '';
    } else if (p.title === p.id && /^[a-z]+\d+$/.test(p.title)) { p.title = '';
    }
    const base = { title: p.title, year: p.year, material: detail(p, /medium|material|technique|media/i), size: detail(p, /size|dimension/i), hidden: p.visible === false };
    // An About or Bio page with a portrait is a text page; the home page listed as a work is not one.
    if (/^(bio|biography|about|info|information|cv|resume|contact|statement)$/i.test(p.title.trim()) && (p.text || []).length) {
      if (!pages.some((x) => x.id === id)) pages.push({ id, title: p.title.trim().replace(/^./, (c) => c.toUpperCase()).replace(/^(\w)(\w+)$/, (m, a, b) => a + (b === b.toUpperCase() ? b.toLowerCase() : b)), blocks: p.text.map((t) => ({ type: 'text', text: t })) });
      continue;
    }
    if (/^(home|index)$/i.test(p.title.trim()) && media.length === 1) continue;
    if (media.length === 1) {
      // One picture on its own page: a single work, not a project of one. Its words become its caption.
      const words = (p.text || []).join('\n\n');
      addWork(id, { ...media[0], caption: [media[0].caption, words].filter(Boolean).join('\n\n') }, null, base);
      if (p.visible !== false) home.push(id);
      continue;
    }
    const ids = media.map((m, i) => addWork(`${id}-${String(i + 1).padStart(2, '0')}`, m, id, { hidden: p.visible === false }).id);
    // How the original sets each picture in its row (share of the row, and where a row starts).
    media.forEach((m, i) => { if (m.span > 0 && m.span <= 1) arrange[ids[i]] = { span: m.span, ...(m.row ? { row: true } : {}) }; });
    // Headed groups of pictures ("2025", "2024"), and their headings out of the statement.
    const groups = (p.groups || []).map((g) => ({ title: g.title, works: g.items.map((k) => ids[media.indexOf(p.media[k])]).filter(Boolean) })).filter((g) => g.works.length);
    const heads = new Set(groups.map((g) => g.title.trim()));
    const statement = (p.text || []).filter((t) => !heads.has(t.trim()));
    const coverKey = p.cover?.src ? imageKey(p.cover.src) : null;
    const coverIdx = coverKey ? media.findIndex((m) => imageKey(m.src) === coverKey) : -1;
    projects.push({ id, title: p.title, year: p.year, section: p.section || null, statement, details: p.details || [],
      cover: ids[Math.max(0, coverIdx)], works: ids, ...(groups.length >= 2 ? { groups } : {}), hidden: p.visible === false, sourceUrl: p.sourceUrl || '' });
    if (p.visible !== false) home.push(id);
  }
  // About pages found among the projects (words, no pictures) can give the bio too.
  if (!bio) bio = pages.filter((pg) => /about|bio|info|statement/i.test(`${pg.id} ${pg.title}`)).flatMap((pg) => pg.blocks).map((b) => b.text || '').find(sentence) || '';

  // A project whose pictures all appear in another project is a folder's landing
  // page showing its first child again: drop it.
  const headings = new Set((content.site.menu || []).filter((m) => !m.href && !m.level).map((m) => slugify(m.label)));
  const keysOf = (pr) => new Set(pr.works.map((id) => pics.find((x) => x.work.id === id)?.src).filter(Boolean).map(imageKey));
  for (const pr of [...projects]) {
    const mine = keysOf(pr);
    // (Two with the very same pictures: the one the import named itself goes, else the later one.)
    const ours = (x) => /^(work|selected-work|home-gallery|home-work)$/.test(x.id);
    const same = (o) => o.works.length === pr.works.length && (ours(pr) ? !ours(o) : !ours(o) && projects.indexOf(o) < projects.indexOf(pr));
    if (mine.size && projects.some((o) => o !== pr && (o.works.length > pr.works.length || same(o) || headings.has(pr.id.replace(/-\d+$/, ''))) && [...mine].every((k) => keysOf(o).has(k)))) {
      projects.splice(projects.indexOf(pr), 1);
      home.splice(home.indexOf(pr.id), 1);
      for (let i = works.length - 1; i >= 0; i--) if (works[i].project === pr.id) { const j = pics.findIndex((x) => x.work === works[i]); if (j >= 0) pics.splice(j, 1); works.splice(i, 1); }
    }
  }

  // Sections from the menu: a heading with no link of its own, over the projects listed under it.
  const sections = [...content.sections];
  const byHref = (href) => {
    const pathId = slugify((href || '').replace(/^\/|\/$/g, '') || 'home');
    return projects.find((pr) => pr.id === pathId) || (pathId === 'home' ? projects.find((pr) => /^(home-gallery|home-work|work|selected-work)$/.test(pr.id)) : null);
  };
  const menuOrder = [];
  let group = null;
  for (const m of content.site.menu || []) {
    if (!m.href && !m.level) { group = { id: slugify(m.label), title: m.label }; continue; }
    if (!m.level) group = null;
    const pr = byHref(m.href);
    if (!pr) continue;
    menuOrder.push(pr.id);
    // Whatever the menu links to is on the site, whatever the index showed.
    if (pr.hidden) { pr.hidden = false; for (const w of works) if (w.project === pr.id) w.hidden = false; }
    if (!home.includes(pr.id)) home.push(pr.id);
    if (group && !pr.section) {
      if (!sections.some((x) => x.id === group.id)) sections.push(group);
      pr.section = group.id;
    }
    // "1", "2019" under a heading reads as "End Of Ground 1", "Sculpture 2019" out of the menu.
    if (group && /^\d{1,4}$/.test(m.label) && (/^\d{1,4}$/.test(pr.title) || pr.title === 'Work')) pr.title = `${group.title} ${m.label}`;
  }
  // The menu's order is the site's order, where the index does not give one.
  if (menuOrder.length >= home.length * 0.6) home.sort((a, b) => (menuOrder.indexOf(a) + 1 || 1e6) - (menuOrder.indexOf(b) + 1 || 1e6));

  // A full-screen picture on the home page leads the site.
  if (content.site.cover?.src) {
    const w = addWork('home-cover', { type: 'image', src: content.site.cover.src, caption: content.site.cover.caption || '' }, null);
    w.featured = true;
    home.unshift(w.id);
  }

  // Captions -> fields. A work that is a project's only picture keeps the project's own.
  const split = await step(`split ${captions.length} captions${useModel ? ' (model)' : ''}`, () => splitCaptions(captions.map((c) => c.text), path.join(run, 'extract', 'captions.output.json')));
  captions.forEach((c, i) => { for (const k of ['title', 'year', 'size', 'material']) if (split[i][k] && !c.work[k]) c.work[k] = split[i][k]; });

  // A video from YouTube or Vimeo with no picture of its own gets the still those sites show for it.
  const bare = works.filter((w) => w.kind !== 'image' && w.src && w.photo?.uri === w.src);
  if (bare.length) await step(`find stills for ${bare.length} videos`, () => pool(bare, 6, async (w) => {
    const still = await videoStill(w.src);
    if (still) pics.push({ work: w, src: still });
  }));
  // A video file the site plays itself gets copied, and a still of its own.
  const files = works.filter((w) => w.kind === 'video' && VIDEO_FILE.test(w.src || '') && /^https:/.test(w.src) && w.photo?.uri === w.src);
  if (files.length) await step(`save ${files.length} videos`, () => saveVideos(files));
  // A video whose still couldn't be had keeps no picture: left out rather than shown as an empty box.
  for (const w of files) if (w.photo?.uri === w.src || VIDEO_FILE.test(w.photo?.uri || '')) { w.hidden = true; w.onSite = false; }
  // (A widget that is not a video, a feed of posts, has nothing to show here.)
  for (const w of bare) if (w.kind === 'embed' && !/(youtube|youtu\.be|vimeo|soundcloud|spotify|bandcamp)/.test(w.src) && !pics.some((p) => p.work === w)) { w.hidden = true; w.onSite = false; }
  const saved = await step(`save ${pics.length} pictures`, () => pool(pics, 8, (p) => savePicture(p.src)));
  let lost = 0;
  pics.forEach((p, i) => { if (saved[i]) p.work.photo = { id: `photo_${p.work.id}`, ...saved[i] }; else lost++; });
  if (lost) notes.push(`${lost} picture(s) could not be downloaded and were left out.`);

  // Their own look, to draw the same work the way their site had it.
  const look = await lookFrom(theme, projects, sections, content, { works, pages, arrange });

  // Everything else the pages show: formatting and pictures on text pages, the home page's own
  // words, the menu as written, the words every page repeats, and the artist's profiles.
  const site0 = await step('keep the rest of each page', () => extras({ content, crawl, name, projects, works, pages, pics, look, logoKey }));

  const otherLinks = (content.site.links || []).filter((l) => /^https?:/.test(l.href || '') && safeHost(l.href).includes('.') && !/(^|\.)(format\.com|squarespace\.com|cargo\.site|cargocollective\.com|wix\.com|webflow\.(com|io)|myportfolio\.com|adobe\.com|pixpa\.com)/i.test(safeHost(l.href)) && !/^(using|powered by|made with|built with)\b/i.test(l.label || '')).map((l) => ({ ...l, label: labelFor(l) }));
  for (const l of site0.social.other) if (!otherLinks.some((o) => o.href.replace(/\/+$/, '').toLowerCase() === l.href.replace(/\/+$/, '').toLowerCase())) otherLinks.push(l);
  const footer = (content.site.footer || '').trim();
  const site = normalizeSite({
    // (The address the crawl reached, www. or not: the one the original answers at.)
    source: { url: crawl.origin ? crawl.origin.replace(/\/?$/, '/') : url, typed: url, importedAt, seconds: Math.round((Date.now() - started) / 1000) },
    account: { name, bio, location: locationIn(footer, name), footer },
    site: { design: designFrom(theme, bio), look, order: home },
    sections, projects, works, pages, home,
    links: { email: email || site0.social.email, other: otherLinks },
    homeSections: site0.homeSections, menu: site0.menu, labels: site0.labels,
    notes,
  });
  site.source.seconds = Math.round((Date.now() - started) / 1000);
  await writeFile(path.join(out, 'site.json'), JSON.stringify(site, null, 2));
  return site;
}

// ---------- run ----------
if (main) {
  await mkdir(run, { recursive: true });
  console.log(`importing ${url}${useModel ? '' : ' (no model: layout-only structure, pattern captions)'}\n`);
  // --reuse (development): keep the last read and the model's answers, redo the rest.
  const reuse = args.includes('--reuse') && (await exists(path.join(run, 'crawl', 'site.json')));
  if (!reuse) {
    await rm(path.join(run, 'crawl'), { recursive: true, force: true });
    await rm(path.join(run, 'extract'), { recursive: true, force: true });
  }
  await rm(path.join(run, 'site'), { recursive: true, force: true });
  // Model spend for this import, shared with the extract processes (see llm.mjs).
  process.env.IMPORT_SPEND_FILE ||= path.join(run, 'spend.log');
  if (!reuse) await rm(process.env.IMPORT_SPEND_FILE, { force: true });
  if (!reuse) await step('read every page', () => node('crawl.mjs', url, '--content-only', '--out', run));
  await step(useModel ? 'sort into projects and pages (model)' : 'sort into projects and pages', async () => {
    node('extract.mjs', run, '--stage', 'prepare', '--media', 'remote');
    if (useModel) {
      // A model that cannot be reached leaves the layout-only draft in place.
      try { node('extract.mjs', run, '--stage', 'model'); }
      catch { useModel = false; console.log('  model unavailable: kept the layout-only structure'); }
      // Calls that failed one by one (a bad key, an outage) leave their pages to the draft: say so.
      const ms = await readJson(path.join(run, 'extract', 'model-status.json')).catch(() => null);
      if (ms?.failed) {
        const msg = `model failed for ${ms.failed} of ${ms.calls} calls (${ms.firstError}); those pages kept the layout-only structure`;
        console.log(`  ${msg}`);
        if (ms.failed === ms.calls) { useModel = false; console.error(`import ${url}: ${msg}`); }
      }
    }
    node('extract.mjs', run, '--stage', 'assemble', '--media', 'remote');
  });
  const theme = await step('measure the design', async () => {
    const { urls } = await layoutTargets(run, 6);
    try { node('crawl.mjs', url, '--layout', '--only', urls.join(','), '--out', run); } catch {}
    return buildTheme(run);
  });
  const site = await step('convert to Portable', async () => {
    const s = await convert(theme);
    // The menu, read off the live page (folders and dropdowns included): truer than the layout's guess.
    if (useModel) {
      try {
        const { readMenu } = await import('./menu.mjs');
        const menu = await readMenu({ url: s.source.url || url, site: s });
        if (menu) {
          const ids = { projects: new Set(s.projects.map((p) => p.id)), pages: new Set(s.pages.map((p) => p.id)), sections: new Set(s.sections.map((x) => x.id)) };
          const clean = normalizeMenu(menu, ids);
          if (clean.length) {
            console.log(`  menu: ${clean.map((m) => m.label + (m.children ? ` (${m.children.map((c) => c.label).join(', ')})` : '')).join(' | ')}`);
            s.menu = clean;
            await writeFile(path.join(out, 'site.json'), JSON.stringify(s, null, 2));
          }
        }
      } catch (e) { console.log(`  menu: kept the measured one (${String(e.message).slice(0, 120)})`); }
    }
    return s;
  });
  // The site as its own code, in their look (src/build/): an agent writes it from site.json,
  // looking at the original; checks send it back to fix what's wrong (3 tries). A theme that draws
  // the site is used even if some checks still fail: the artist touches it up by asking. One that
  // can't draw the site at all fails the import.
  if (!useModel) throw new Error('Building the site needs the model (ANTHROPIC_API_KEY), which is unavailable.');
  await step('build their site', async () => {
    const { buildSite } = await import('./build/agent.mjs');
    const { renderSite, makeRelative } = await import('./build/render.mjs');
    const r = await buildSite({ siteDir: out, workDir: path.join(run, 'build'), liveUrl: site.source.url, budgetUsd: Number(process.env.IMPORT_BUILD_MAX_USD || 5), reviews: Number(process.env.IMPORT_BUILD_REVIEWS || 3), onStep: (s) => console.log(`  ${s}`) })
      .catch((e) => ({ ok: false, error: String(e.message || e), costUsd: 0 }));
    if (process.env.IMPORT_SPEND_FILE && r.costUsd) appendFileSync(process.env.IMPORT_SPEND_FILE, `${r.costUsd.toFixed(6)}\n`);
    await rm(path.join(run, 'theme'), { recursive: true, force: true });
    if (r.themeDir) await cp(r.themeDir, path.join(run, 'theme'), { recursive: true });
    // The builder's working copies (three more copies of every picture: over 1 GB on a big site)
    // are used by nothing after this. The reviews, screenshots and original captures stay.
    for (const d of ['.check', 'media', 'out']) await rm(path.join(run, 'build', d), { recursive: true, force: true }).catch(() => {});
    // The preview the artist checks before going on, drawn by the theme as the live site will be.
    await rm(path.join(out, 'look'), { recursive: true, force: true });
    let pages = 0, drawError = r.error || (r.themeDir ? null : 'no theme was written');
    if (!drawError) {
      try {
        pages = (await renderSite({ siteDir: out, themeDir: path.join(run, 'theme'), outDir: path.join(out, 'look'), media: false })).pages?.length ?? 1;
        await makeRelative(path.join(out, 'look'));
      } catch (e) { drawError = e.message; }
    }
    const record = { ok: !drawError && pages > 0, checksPassed: r.ok, verdict: r.verdict ?? null, reviewed: r.reviewed ?? 0, costUsd: r.costUsd, seconds: r.seconds, tries: r.tries, failures: r.checks?.failures || [], issues: r.issues || [], error: drawError };
    await mkdir(path.join(run, 'theme'), { recursive: true });
    await writeFile(path.join(run, 'theme', 'build.json'), JSON.stringify(record, null, 1));
    if (!record.ok) throw new Error(`Couldn't build the site: ${String(drawError || 'it draws no pages').slice(0, 300)}`);
    console.log(`  built in ${r.seconds}s for $${r.costUsd}${r.ok ? '' : `; still open: ${record.failures.length} check(s), e.g. ${String(record.failures[0]).slice(0, 160)}`}`);
  });
  await writeFile(path.join(out, 'timings.json'), JSON.stringify({ url, seconds: site.source.seconds, costUsd: Math.round(spent() * 10000) / 10000, steps: timings }, null, 2));

  const loose = site.works.filter((w) => !w.project).length;
  console.log(`\n${host}: ${site.projects.length} projects, ${site.works.length} works (${loose} on their own), ${site.sections.length} sections, ${site.pages.length} pages in ${site.source.seconds}s`);
  console.log(`  design: ${Object.entries(site.site.design).filter(([k]) => k !== 'bio').map(([k, v]) => `${k}=${v}`).join(' ')}`);
  for (const n of site.notes) console.log(`  note: ${n}`);
  console.log(`  model spend: $${spent().toFixed(4)}${Number(process.env.IMPORT_MAX_USD) > 0 ? ` (cap $${Number(process.env.IMPORT_MAX_USD).toFixed(2)})` : ''}`);
  console.log(`  -> ${path.join(out, 'site.json')}`);
  // Done: a browser left behind by a step must not keep the import running.
  setTimeout(() => process.exit(0), 3000);
}
