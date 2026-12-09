// What the import keeps beyond works and the words of text pages, read from the
// crawl's record of each page (crawl/pages/<slug>/dom-desktop.json):
//
//   richBlocks     a text page's blocks with bold, italics and links kept (block.html)
//                  and its pictures in place (image blocks), plus the page's address
//   homeSections   the home page's own words, buttons and pictures in order
//   chrome         words every page repeats (menu, footer, a clock line): labels
//   socialLinks    links to the artist's profiles and email, wherever they sit
//   menuFrom       the original's menu, entry by entry, as site.json's `menu`
//
// Everything here only reads the crawl; nothing calls the model.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { imageKey } from './dom.mjs';

// The builder's own credit ("Made with Pixpa", a link to Format) is not the artist's.
export const BUILDER = /(^|\.)(format\.com|squarespace\.com|cargo\.site|cargocollective\.com|wix\.com|wixsite\.com|webflow\.(com|io)|myportfolio\.com|adobe\.com|pixpa\.com|weebly\.com|wordpress\.(com|org)|carbonmade\.com|smugmug\.com|zenfolio\.com|godaddy\.com|showit\.co|readymag\.com|framer\.(com|website)|krop\.com|portfoliobox\.net|foliotheme\.com)$/i;
const CREDIT = /^(made with|powered by|built with|created with|using|site by|website by)\b/i;
const readJson = async (f, d = null) => { try { return JSON.parse(await readFile(f, 'utf8')); } catch { return d; } };
const norm = (t) => String(t || '').toLowerCase().replace(/&amp;/g, '&').replace(/[^\p{L}\p{N}]+/gu, '');
const esc = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// Pager and counter lines ("Previous / Next (2 of 39)", "3 / 12").
const CONTROL_LINE = /^(\(?\d+\s*(\/|of)\s*\d+\)?|(previous|prev)\s*\/\s*next.*|next|previous|prev|back|close|share)$/i;
const byPos = (a, b) => Math.round(a.rect.y / 8) - Math.round(b.rect.y / 8) || a.rect.x - b.rect.x;

/** Every crawled page with its record, by crawl slug. */
export async function readCrawl(run) {
  const crawl = await readJson(path.join(run, 'crawl', 'site.json'), { pages: [] });
  const pages = [];
  for (const p of crawl.pages || []) {
    if (p.desktop?.error || p.status >= 400) continue;
    const dom = await readJson(path.join(run, 'crawl', p.dir, 'dom-desktop.json'));
    if (dom?.nodes) pages.push({ slug: p.slug, url: p.url, dom });
  }
  return { origin: crawl.origin || '', pages, home: pages.find((p) => p.slug === 'home') || pages[0] || null };
}

/** Words and pictures every page (or most) repeats: the site's frame, not any page's own. */
export function chromeOf(pages) {
  const texts = new Map(), pics = new Map();
  for (const p of pages) {
    for (const t of new Set(p.dom.nodes.filter((n) => n.text && !n.hidden).map((n) => norm(n.text)).filter(Boolean))) texts.set(t, (texts.get(t) || 0) + 1);
    for (const k of new Set(p.dom.nodes.filter((n) => n.tag === 'img' && n.src).map((n) => imageKey(n.src)))) pics.set(k, (pics.get(k) || 0) + 1);
  }
  const enough = (n) => pages.length >= 2 && n >= Math.max(2, pages.length * 0.5);
  return { texts: new Set([...texts].filter(([, n]) => enough(n)).map(([t]) => t)), pics: new Set([...pics].filter(([, n]) => enough(n)).map(([k]) => k)) };
}

/** A link as the rebuilt site writes it: a path for the site's own pages, the address otherwise. */
export function linkFor(href, base, origin) {
  if (!href || /^(#|javascript:)/i.test(href)) return null;
  if (/^(mailto:|tel:)/i.test(href)) return href;
  try {
    const u = new URL(href, base);
    const host = (h) => h.replace(/^www\./, '');
    if (origin && host(u.hostname) === host(new URL(origin).hostname)) return (u.pathname.replace(/\/+$/, '') || '/') + (u.hash && u.hash.length > 1 ? u.hash : '');
    return /^https?:$/.test(u.protocol) ? u.href : null;
  } catch { return null; }
}

/**
 * A text node's words as html, with the bold, italic and linked runs the crawl
 * saw inside it. Runs come innermost first; each is placed at its first free
 * occurrence, and runs that would cross another are left out. Null when nothing
 * in it is formatted.
 */
export function richHtml(node, base, origin) {
  const text = node.text || '';
  const TAG = { a: 'a', b: 'b', strong: 'b', i: 'i', em: 'i' };
  const runs = (node.runs || []).filter((r) => TAG[r.tag] && r.text && (r.tag !== 'a' || linkFor(r.href, base, origin)));
  // (Words that are a link as a whole: the node is the link.)
  const whole = node.href ? linkFor(node.href, base, origin) : null;
  if (whole && !runs.some((r) => r.tag === 'a')) runs.push({ tag: 'a', text, href: node.href });
  if (!runs.length) return null;
  const spans = [];
  for (const r of runs) {
    const tag = TAG[r.tag];
    let from = 0, at = -1;
    while ((at = text.indexOf(r.text, from)) >= 0 && spans.some((s) => s.tag === tag && s.start === at)) from = at + 1;
    if (at < 0) continue;
    const s = { start: at, end: at + r.text.length, tag, ...(tag === 'a' ? { href: linkFor(r.href, base, origin) } : {}) };
    // (Nested is fine; crossing is not.)
    if (spans.some((o) => (s.start < o.start && s.end > o.start && s.end < o.end) || (o.start < s.start && o.end > s.start && o.end < s.end))) continue;
    if (s.start === 0 && s.end === text.length && tag !== 'a') continue; // a whole block in bold is its style, not emphasis
    spans.push(s);
  }
  if (!spans.length) return null;
  const opens = new Map(), closes = new Map();
  for (const s of spans.sort((a, b) => a.start - b.start || b.end - a.end)) {
    (opens.get(s.start) || opens.set(s.start, []).get(s.start)).push(s);
    (closes.get(s.end) || closes.set(s.end, []).get(s.end)).unshift(s);
  }
  let out = '';
  for (let i = 0; i <= text.length; i++) {
    for (const s of closes.get(i) || []) out += `</${s.tag}>`;
    for (const s of opens.get(i) || []) out += s.tag === 'a' ? `<a href="${esc(s.href)}">` : `<${s.tag}>`;
    if (i < text.length) out += text[i] === '\n' ? '<br>' : esc(text[i]);
  }
  return out;
}

// One paragraph of a node's html: the model may split a node's words at blank lines.
const paragraphs = (html) => html.split(/(?:<br>){2,}/);
const stripTags = (h) => h.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"');

/**
 * A page's blocks with formatting and pictures added. `blocks` are what the
 * reader made of the page's words; the crawl's record of the page gives where
 * each sits, which words in it were bold, italic or links, and its pictures.
 * `skip(src)` leaves out a picture (the site's logo, a work shown elsewhere).
 */
export function richBlocks(blocks, page, origin, { chrome, skip = () => false } = {}) {
  if (!page) return blocks.map((b) => ({ ...b }));
  const base = page.url;
  const nodes = page.dom.nodes.filter((n) => n.text && !n.hidden && !(chrome?.texts.has(norm(n.text))));
  const out = [];
  const ys = [];
  for (const b of blocks) {
    const nb = { ...b };
    let y = null;
    if ((b.type === 'text' || b.type === 'heading') && b.text) {
      const k = norm(b.text);
      const n = nodes.find((x) => norm(x.text) === k) || (k.length >= 12 ? nodes.find((x) => norm(x.text).includes(k)) : null);
      if (n) {
        y = n.rect.y;
        const html = richHtml(n, base, origin);
        if (html) {
          const whole = norm(stripTags(html)) === k;
          const para = whole ? html : paragraphs(html).find((p) => norm(stripTags(p)) === k);
          if (para && /<(b|i|a)\b/.test(para)) nb.html = para;
        }
      }
    }
    out.push(nb);
    ys.push(y);
  }
  // Pictures of the page's own, set before the first block that comes after them on the page.
  const seen = new Set();
  const pics = page.dom.nodes.filter((n) => n.tag === 'img' && n.src && !n.hidden && !n.slide && !n.src.startsWith('data:') && n.rect.w >= 120 && n.rect.h >= 80
    && !(chrome?.pics.has(imageKey(n.src))) && !skip(n.src)).sort(byPos)
    .filter((n) => { const k = imageKey(n.src); if (seen.has(k)) return false; seen.add(k); return true; });
  for (const p of pics.reverse()) {
    const caption = captionUnder(p, page.dom.nodes);
    const block = { type: 'image', src: p.src, width: p.natural?.w || Math.round(p.rect.w), height: p.natural?.h || Math.round(p.rect.h), alt: (p.alt || '').trim(), caption };
    let at = ys.findIndex((y) => y != null && y > p.rect.y + p.rect.h / 2);
    if (at < 0) at = ys.some((y) => y != null) || !out.length ? out.length : 0;
    out.splice(at, 0, block);
    ys.splice(at, 0, p.rect.y);
  }
  return out;
}

/**
 * A project's statement paragraphs as html where the original set some words in bold,
 * italics or links ("Feature at the Frank-Ratchye Studio" linking out); '' where it did not.
 * Null when none has any.
 */
export function richStatement(statement, page, origin, { chrome } = {}) {
  if (!page || !statement?.length) return null;
  const blocks = richBlocks(statement.map((text) => ({ type: 'text', text })), { ...page, dom: { ...page.dom, nodes: page.dom.nodes.filter((n) => n.tag !== 'img') } }, origin, { chrome });
  const html = blocks.filter((b) => b.type === 'text').map((b) => b.html || '');
  return html.some(Boolean) ? html : null;
}

/**
 * Links a project's page gives that lead off the site ("Feature at the Frank-Ratchye Studio",
 * "Buy the book"): not the menu, the footer, the artist's profiles or the builder's credit.
 */
export function projectLinks(page, origin, { chrome } = {}) {
  if (!page) return [];
  const out = [];
  for (const n of [...page.dom.nodes].sort(byPos)) {
    if (n.hidden || !n.text) continue;
    for (const r of n.href ? [{ text: n.text, href: n.href }] : (n.runs || []).filter((x) => x.tag === 'a' && x.href)) {
      const href = linkFor(r.href, page.url, origin);
      const text = (r.text || '').replace(/\s+/g, ' ').trim();
      if (!href || !/^https?:/.test(href) || !text || text.length > 120 || chrome?.texts.has(norm(n.text)) || socialName(href) || BUILDER.test(hostOf(href)) || CREDIT.test(text)) continue;
      if (!out.some((o) => o.href === href)) out.push({ text, href });
    }
  }
  return out.slice(0, 20);
}

// Short words set right under a picture, as wide as it or narrower: its caption.
function captionUnder(p, nodes) {
  const bottom = p.rect.y + p.rect.h;
  const t = nodes.find((n) => n.text && !n.hidden && !n.href && n.rect.y >= bottom - 4 && n.rect.y - bottom <= 40 && n.rect.x >= p.rect.x - 20 && n.rect.x + n.rect.w <= p.rect.x + p.rect.w + 20 && n.text.length <= 200);
  return t ? t.text.trim() : '';
}

/**
 * The home page's own words, buttons and pictures, top to bottom: a headline,
 * an introduction, a "Behind the canvas" band. Not the menu, the footer or
 * anything every page repeats, not the works (their pictures, captions and the
 * links into projects), and not words already kept elsewhere.
 */
export function homeSectionsOf(home, origin, { chrome, menuHrefs = new Set(), menuLabels = new Set(), pagePaths = new Set(), isWorkPicture = () => false, captions = new Set(), skipText = new Set() } = {}) {
  if (!home) return [];
  const nodes = home.dom.nodes.filter((n) => !n.hidden && !n.inOverlay && n.rect.w > 0 && n.rect.x > -200);
  const sizes = nodes.filter((n) => n.text).map((n) => parseFloat(n.style?.fontSize) || 0).filter(Boolean).sort((a, b) => a - b);
  const body = sizes[Math.floor(sizes.length / 2)] || 14;
  const out = [];
  const seenPics = new Set();
  for (const n of [...nodes].sort(byPos)) {
    if (n.tag === 'img') {
      if (!n.src || n.slide || n.src.startsWith('data:') || n.rect.w < 200 || n.rect.h < 120) continue;
      const k = imageKey(n.src);
      // (A picture that leads to another page of the site is the way into a work, not the home page's own.)
      const to = n.href ? linkFor(n.href, home.url, origin) : null;
      if (seenPics.has(k) || chrome?.pics.has(k) || isWorkPicture(n.src) || (to && to.startsWith('/'))) continue;
      seenPics.add(k);
      out.push({ type: 'image', src: n.src, width: n.natural?.w || Math.round(n.rect.w), height: n.natural?.h || Math.round(n.rect.h), alt: (n.alt || '').trim(), caption: '' });
      continue;
    }
    if (!n.text) continue;
    const t = n.text.trim(), k = norm(t);
    if (!k || chrome?.texts.has(k) || captions.has(k) || skipText.has(k)) continue;
    if (/^(skip to (main )?content|open menu|close menu|menu|cart|search|\d+)$/i.test(t) || CONTROL_LINE.test(t) || menuLabels.has(k)) continue;
    if (n.href) {
      const href = linkFor(n.href, home.url, origin);
      // (Buttons to a text page, or off the site, are the home page's; links into the works are the index.)
      if (!href || menuHrefs.has(href) || (href.startsWith('/') && !pagePaths.has(href.split('#')[0]))) continue;
      if (t.length > 80) continue;
      const last = out.at(-1);
      const item = { text: t, href };
      if (last?.type === 'links' && Math.abs((last._y || 0) - n.rect.y) < 60) last.items.push(item);
      else out.push({ type: 'links', items: [item], _y: n.rect.y });
      continue;
    }
    const size = parseFloat(n.style?.fontSize) || body;
    const heading = (/^h[1-4]$/.test(n.tag) || size >= body * 1.5) && t.length <= 200;
    const html = richHtml(n, home.url, origin);
    out.push({ type: heading ? 'heading' : 'text', text: t, ...(html ? { html } : {}) });
  }
  for (const b of out) delete b._y;
  return out;
}

const SOCIAL = { 'instagram.com': 'Instagram', 'facebook.com': 'Facebook', 'twitter.com': 'Twitter', 'x.com': 'X', 'linkedin.com': 'LinkedIn', 'vimeo.com': 'Vimeo', 'youtube.com': 'YouTube', 'tiktok.com': 'TikTok', 'behance.net': 'Behance', 'pinterest.com': 'Pinterest', 'threads.net': 'Threads', 'bsky.app': 'Bluesky', 'tumblr.com': 'Tumblr', 'dribbble.com': 'Dribbble', 'artsy.net': 'Artsy', 'saatchiart.com': 'Saatchi Art', 'substack.com': 'Substack', 'soundcloud.com': 'SoundCloud', 'linktr.ee': 'Linktree', 'are.na': 'Are.na' };
const hostOf = (href) => { try { return new URL(href).hostname.replace(/^www\./, ''); } catch { return ''; } };
export const socialName = (href) => { const h = hostOf(href); return SOCIAL[h] || SOCIAL[Object.keys(SOCIAL).find((k) => h.endsWith('.' + k))] || null; };

/** Links to the artist's profiles, and an email, from every page: icons and footers included. */
export function socialLinks(pages) {
  const found = [], emails = new Map();
  for (const p of pages) {
    for (const n of p.dom.nodes) {
      for (const h of [n.href, ...(n.runs || []).map((r) => r.href)].filter(Boolean)) {
        if (/^mailto:/i.test(h)) { const e = h.replace(/^mailto:/i, '').split('?')[0].trim().toLowerCase(); if (/^[\w.+-]+@[\w-]+(\.[\w-]+)+$/.test(e)) emails.set(e, (emails.get(e) || 0) + 1); continue; }
        const name = /^https?:/.test(h) ? socialName(h) : null;
        if (!name) continue;
        // A share button ("share on Facebook") is not the artist's profile.
        if (/sharer|share\?|intent\/|\/share|pin\/create|shareArticle/i.test(h)) continue;
        let u; try { u = new URL(h); } catch { continue; }
        if (u.pathname.replace(/\/+$/, '') === '') continue;
        const href = u.href;
        if (found.some((f) => f.href.replace(/\/+$/, '').toLowerCase() === href.replace(/\/+$/, '').toLowerCase())) continue;
        const words = (n.text || '').trim();
        found.push({ label: words && words.length <= 40 && /\p{L}{2}/u.test(words) && !/^(follow|share)\b/i.test(words) ? words : name, href });
      }
    }
  }
  const email = [...emails].sort((a, b) => b[1] - a[1])[0]?.[0] || '';
  return { email, other: found };
}

const UI = { previous: /^(previous|prev|←\s*previous|‹\s*previous|older)$/i, next: /^(next|next\s*→|next\s*›|newer)$/i, back: /^(back|←\s*back|back to (top|index|work|projects?))$/i, close: /^(close|×|✕)$/i, share: /^share$/i, 'view-all': /^(view all|see all|all work|all projects)$/i, enquire: /^(enquire|inquire|enquiry|inquiry|enquire now|inquire now|purchase inquiry)$/i };

/**
 * The fixed words around the work: pager and control words, the footer, and
 * other short lines every page repeats that are not the menu or the name.
 */
export function labelsOf(pages, { chrome, footer = '', name = '', menuLabels = new Set() } = {}) {
  const labels = {};
  for (const p of pages) for (const n of p.dom.nodes) {
    for (const w of [n.text, ...(n.runs || []).map((r) => r.text)].filter(Boolean)) {
      const t = w.trim();
      for (const [k, re] of Object.entries(UI)) if (!labels[k] && re.test(t)) labels[k] = t;
    }
  }
  if (footer) labels.footer = footer;
  const taken = new Set([norm(footer), norm(name), ...[...menuLabels].map(norm)]);
  const own = new Set(Object.values(labels).map(norm));
  let extra = 0;
  const home = pages.find((p) => p.slug === 'home') || pages[0];
  for (const n of [...(home?.dom.nodes || [])].sort(byPos)) {
    if (extra >= 12 || !n.text || n.hidden || n.href) continue;
    const t = n.text.trim(), k = norm(t);
    if (!k || !chrome?.texts.has(k) || taken.has(k) || own.has(k) || t.length > 120 || norm(footer).includes(k) || CREDIT.test(t)) continue;
    // (Scraps of a sentence set in pieces, "of the", say nothing on their own.)
    if (t.split(/\s+/).every((w) => /^(of|the|a|an|and|or|in|on|at|to|for|by|with|is|it)$/i.test(w))) continue;
    const key = t.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40).replace(/-$/, '');
    if (!key || labels[key]) continue;
    labels[key] = t;
    own.add(k);
    extra++;
  }
  return labels;
}

/** Where the artist is, when the footer says it on a line of its own: "Gold Coast, Australia", "· Germany". */
export function locationIn(footer, name = '') {
  const parts = String(footer || '').split(/\n|\s+[·•|]\s+/).map((t) => t.trim()).filter(Boolean);
  const n = norm(name);
  return parts.find((t) => t.length <= 60 && !/©|\(c\)|copyright|all rights|reserved|powered|made with|built with|privacy|impressum|imprint|terms|cookie|@|https?:|\d{3}/i.test(t) && !(n && norm(t).includes(n)) && /^\p{Lu}/u.test(t) && /\p{L}{3}/u.test(t)) || '';
}

/**
 * The original's menu as site.json keeps it, from the measured look's menu
 * (entries with targets, level-1 entries under the label above them).
 */
export function menuFrom(lookMenu) {
  const out = [];
  for (const m of lookMenu || []) {
    const t = m.target;
    const it = !t ? { label: m.label, kind: 'label' }
      : t.to === 'home' || t.to === 'index' ? { label: m.label, kind: 'home' }
      : t.to === 'project' || t.to === 'work' ? { label: m.label, kind: 'project', id: t.id }
      : t.to === 'page' ? { label: m.label, kind: 'page', id: t.id }
      : t.to === 'section' ? { label: m.label, kind: 'section', id: t.id }
      : t.to === 'url' ? { label: m.label, kind: 'link', href: t.href } : null;
    if (!it || (it.kind === 'link' && (BUILDER.test(hostOf(it.href)) || CREDIT.test(it.label)))) continue;
    const last = out.at(-1);
    if (m.level && last?.kind === 'label') { (last.children ||= []).push(it); continue; }
    out.push(it);
  }
  // A label that is a control ("Share", "Menu"), not a folder, is dropped.
  return out.filter((x) => x.kind !== 'label' || x.children?.length || !/^(share|menu|close|search|open menu|close menu)$/i.test(x.label));
}
