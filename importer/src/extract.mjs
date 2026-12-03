#!/usr/bin/env node
// Stage 2: turn a crawl into structured content and a site repository.
//
//   node src/extract.mjs runs/<host> [--stage prepare,assemble] [--media remote]
//
//   prepare   crawl -> extract/*.input.md   compact text of each page (no model)
//   model     *.input.md -> *.output.json   model structures text into works/pages
//   assemble  outputs + crawl -> site/      copy of the starter, content/site.json,
//                                           and resized media under public/media
//
// Text is structured by a model; which images belong to which work, and in
// what order, is read straight from the crawl so nothing can be invented.

import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, readdir, rm, writeFile, access } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { extractJson } from './llm.mjs';

const run = path.resolve(process.argv[2] || '');
const stageArg = process.argv.includes('--stage') ? process.argv[process.argv.indexOf('--stage') + 1] : 'all';
if (!process.argv[2]) { console.error('usage: node src/extract.mjs runs/<host> [--stage prepare|model|assemble]'); process.exit(1); }
const crawlDir = path.join(run, 'crawl');
const extractDir = path.join(run, 'extract');
const siteDir = path.join(run, 'site');
const starterDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../starter');
const BATCH = 16;
// --media remote: point at the original host's image URLs instead of copying
// files. Nothing is downloaded, so the first preview can be built immediately.
const remoteMedia = process.argv.includes('--media') && process.argv[process.argv.indexOf('--media') + 1] === 'remote';
const WIDTHS = [640, 1400];

const readJson = async (f) => JSON.parse(await readFile(f, 'utf8'));
import { readDom, slugify, idForUrl, idForHref, imageKey, siteName, galleryKind, isControl } from './dom.mjs';
export { slugify };
const exists = (f) => access(f).then(() => true, () => false);
const sha = (s) => createHash('sha1').update(s).digest('hex').slice(0, 12);

// URL for a given width, where the host resizes on request.
function sizedUrl(src, width) {
  const cargo = src.match(/^(https:\/\/freight\.cargo\.site)\/(?:[a-z]\/[^/]+\/)+(i\/.+)$/);
  if (cargo) return `${cargo[1]}/w/${width}/q/${width >= 2000 ? 90 : 80}/${cargo[2]}`;
  if (/images\.squarespace-cdn\.com/.test(src)) return src.split('?')[0] + `?format=${width >= 2000 ? 2500 : 1500}w`;
  return src;
}

function pageContent(dom) {
  const inPanel = dom.overlay ? dom.nodes.filter((n) => n.inOverlay) : dom.nodes;
  // Reading order: rows top to bottom (a few px of tolerance, so columns that
  // start on the same line stay left-to-right), then left to right.
  const row = (n) => Math.round(n.rect.y / 8);
  const byPos = (a, b) => row(a) - row(b) || a.rect.x - b.rect.x || a.rect.y - b.rect.y;
  const gallery = galleryKind(dom, inPanel);
  let captionAlign = null;
  let texts = inPanel.filter((n) => n.text && !n.hidden && !isControl(n.text)).sort(byPos);
  const seen = new Set();
  const media = [];
  // A slideshow keeps its pictures in one place, so position says nothing about their order; the document does.
  const mediaNodes = inPanel.filter((n) => ['img', 'video', 'iframe'].includes(n.tag) && n.src && !n.src.startsWith('data:') && n.rect.w >= 40);
  if (gallery !== 'slideshow') mediaNodes.sort(byPos);
  for (const n of mediaNodes) {
    const kind = n.tag === 'img' ? 'image' : n.tag === 'video' ? 'video' : 'embed';
    const key = kind === 'image' ? imageKey(n.src) : n.src;
    if (seen.has(key)) continue;
    seen.add(key);
    media.push(kind === 'image'
      ? { kind, key, src: n.src, ...(n.natural?.w > 2 && n.natural?.h > 2 ? { width: n.natural.w, height: n.natural.h } : { width: Math.round(n.rect.w) || null, height: Math.round(n.rect.h) || null }), alt: (n.alt || '').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim() }
      : { kind, key, src: n.src, width: Math.round(n.rect.w), height: Math.round(n.rect.h), poster: n.poster || null });
  }
  // Slideshows show one caption at a time and keep the rest in the page,
  // switched off. Each picture's alt text opens with its caption's first
  // line, which is how the two are matched.
  if (gallery === 'slideshow') {
    const norm = (s) => (s || '').replace(/&amp;/g, '&').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
    const cands = inPanel.filter((n) => n.text && !isControl(n.text) && n.text.trim().length >= 2 && !(n.href && !/^https?:|^mailto:/.test(n.href)));
    const alts = media.map((m) => (m.kind === 'image' ? norm(m.alt) : ''));
    const opens = (t) => { const k = norm(t.text); return k.length >= 3 && alts.some((a) => a && a.startsWith(k)); };
    const used = new Set();
    media.forEach((m, i) => {
      if (!alts[i]) return;
      const j = cands.findIndex((t, k) => !used.has(k) && norm(t.text).length >= 3 && alts[i].startsWith(norm(t.text)));
      if (j < 0) return;
      const lines = [cands[j].text.trim()];
      used.add(j);
      for (let k = j + 1; k < cands.length && k <= j + 3; k++) {
        const t = cands[k];
        if (used.has(k) || opens(t) || !!t.hidden !== !!cands[j].hidden || Math.abs(t.rect.x - cands[j].rect.x) > 40 || t.rect.y < cands[j].rect.y) break;
        lines.push(t.text.trim());
        used.add(k);
      }
      m.caption = lines.join('\n');
    });
    const taken = new Set([...used].map((k) => cands[k]));
    texts = texts.filter((t) => !taken.has(t));
  }
  // Stacks and rows: words set directly under a picture are that picture's
  // caption (title, medium, size), when at least two pictures have them.
  if (gallery !== 'slideshow') {
    const pics = mediaNodes.filter((n) => n.tag === 'img' && !n.hidden && n.rect.w >= 160 && n.rect.h >= 100).sort(byPos);
    const free = texts.filter((t) => !(t.href && !/^https?:|^mailto:/.test(t.href)) && t.text.trim().length <= 700);
    const used = new Set();
    const found = [];
    for (const p of pics) {
      const bottom = p.rect.y + p.rect.h, l = p.rect.x - 24, r = p.rect.x + p.rect.w + 24;
      const under = (t) => { const c = t.rect.x + t.rect.w / 2; return c >= l && c <= r; };
      // The next picture below in the same column ends this one's caption.
      const nextTop = Math.min(...pics.filter((q) => q !== p && q.rect.y >= bottom - 4 && q.rect.x < r && q.rect.x + q.rect.w > l).map((q) => q.rect.y), Infinity);
      const lines = [];
      let y = bottom;
      for (const t of free.filter((t) => !used.has(t) && under(t) && t.rect.y >= bottom - 6 && t.rect.y < nextTop - 2).sort((a, b) => a.rect.y - b.rect.y)) {
        if (t.rect.y > y + (lines.length ? 28 : 70) || lines.length >= 6) break;
        lines.push(t);
        y = t.rect.y + t.rect.h;
      }
      if (lines.length && lines.reduce((n, t) => n + t.text.length, 0) <= 900) found.push({ p, lines });
    }
    if (found.length >= 2 && found.length >= pics.length * 0.3) {
      for (const { p, lines } of found) {
        const m = media.find((x) => x.key === imageKey(p.src));
        if (!m || m.caption) continue;
        m.caption = lines.map((t) => t.text.trim()).join('\n');
        for (const t of lines) used.add(t);
      }
      // Where pictures carry captions, the other short texts among them stay with the picture they follow.
      const firstY = Math.min(...pics.map((p) => p.rect.y));
      for (const t of free.filter((t) => !used.has(t) && !t.hidden && t.rect.y > firstY).sort(byPos)) {
        const c = t.rect.x + t.rect.w / 2;
        const above = pics.filter((p) => p.rect.y + p.rect.h <= t.rect.y + 6 && c >= p.rect.x - 80 && c <= p.rect.x + p.rect.w + 80).sort((a, b) => (b.rect.y + b.rect.h) - (a.rect.y + a.rect.h))[0];
        const m = above && media.find((x) => x.key === imageKey(above.src));
        if (!m || (m.caption || '').length + t.text.length > 1500) continue;
        m.caption = [m.caption, t.text.trim()].filter(Boolean).join('\n\n');
        used.add(t);
      }
      const aligns = [...used].map((t) => t.style?.textAlign).filter(Boolean);
      captionAlign = aligns.filter((a) => a === 'center').length > aligns.length / 2 ? 'center' : 'left';
      texts = texts.filter((t) => !used.has(t));
    }
  }
  return { texts, media, gallery, captionAlign };
}

// ---------- draft (no model) ----------
// A first pass at the content from layout alone, so a preview exists within
// seconds of the crawl. The model stage later replaces it with a careful one.
function draftContent(homeDom, origin, pages) {
  const known = new Set(pages.map((p) => p.id));
  const texts = homeDom.nodes.filter((n) => n.text);
  const workId = (n) => { const id = n.href ? idForHref(n.href, origin) : null; return id && known.has(id) ? id : null; };
  const YEAR = /^(19|20)\d{2}$/;

  // Works, in index order: the first link to each page is its title.
  // A page linked only through a picture still counts; its title comes from the page itself.
  const entries = [];
  const byEntry = new Map();
  for (const n of homeDom.nodes) {
    const id = workId(n);
    if (!id || (!n.text && n.tag !== 'img')) continue;
    let e = byEntry.get(id);
    if (!e) { e = { id, node: n, titled: !!n.text }; byEntry.set(id, e); entries.push(e); }
    else if (!e.titled && n.text) { e.node = n; e.titled = true; }
  }
  // Text on the same line as a title, before the next title, is its year and category.
  const labelCount = new Map();
  for (const e of entries) {
    const y = e.node.rect.y, x = e.node.rect.x;
    const nextX = Math.min(...entries.filter((o) => o !== e && Math.abs(o.node.rect.y - y) < 8 && o.node.rect.x > x).map((o) => o.node.rect.x), Infinity);
    const extras = texts.filter((t) => !t.hidden && !workId(t) && Math.abs(t.rect.y - y) < 8 && t.rect.x > x && t.rect.x < nextX).sort((a, b) => a.rect.x - b.rect.x).map((t) => t.text.trim());
    e.year = extras.find((t) => YEAR.test(t)) || '';
    const label = extras.find((t) => !YEAR.test(t) && t.length <= 40) || '';
    e.tags = label.match(/\[[^\]]+\]/g) || [];
    e.label = label.replace(/\[[^\]]+\]/g, '').trim();
    if (e.label) labelCount.set(e.label, (labelCount.get(e.label) || 0) + 1);
  }
  // A label is a section when several works share it. Order follows the site's own filter controls if it has them.
  const names = [...labelCount.entries()].filter(([, n]) => n >= 2).map(([name]) => name);
  const controlPos = (name) => { const c = texts.find((t) => t.text.trim() === name && !entries.some((e) => Math.abs(e.node.rect.y - t.rect.y) < 8)); return c ? c.rect.y * 10000 + c.rect.x : Infinity; };
  names.sort((a, b) => controlPos(a) - controlPos(b));
  const sections = names.map((title) => ({ id: slugify(title), title }));
  const works = entries.map((e) => ({ id: e.id, title: e.titled ? e.node.text.trim() : '', year: e.year, section: names.includes(e.label) ? slugify(e.label) : '', tags: e.tags }));

  // --- Sites with more than one level: the home page links to "Work" /
  // "Illustration" pages that list the works, and to About / Contact pages.
  const skip = [];
  const textPages = [];
  if (pages.length >= 4) {
    const linkIds = new Map(pages.map((p) => [p.id, [...new Set((p.links || []).map((l) => idForHref(l.href, origin)).filter((id) => id && known.has(id) && id !== p.id))]]));
    const inbound = new Map();
    for (const ids of linkIds.values()) for (const id of ids) inbound.set(id, (inbound.get(id) || 0) + 1);
    const nav = new Set([...inbound].filter(([, n]) => n >= pages.length * 0.7).map(([id]) => id));
    const byId = new Map(pages.map((p) => [p.id, p]));
    // A home page that is only a splash ("Enter") says nothing about the
    // site's structure; the menu on the inner pages does.
    if (works.length < 3 && nav.size >= 3) {
      const menuPage = pages.find((p) => [...nav].every((id) => id === p.id || linkIds.get(p.id).includes(id))) || pages[0];
      for (const id of linkIds.get(menuPage.id).filter((x) => nav.has(x))) {
        if (works.some((w) => w.id === id)) continue;
        const text = (menuPage.links || []).find((l) => l.text && idForHref(l.href, origin) === id)?.text || '';
        works.push({ id, title: text, year: '', section: '', tags: [] });
        entries.push({ id });
      }
      if (nav.has(menuPage.id) && !works.some((w) => w.id === menuPage.id)) { works.push({ id: menuPage.id, title: '', year: '', section: '', tags: [] }); entries.push({ id: menuPage.id }); }
    }
    const homeOrder = new Map(entries.map((e, i) => [e.id, i]));
    const listedBy = (p) => linkIds.get(p.id).filter((id) => !nav.has(id));
    // A menu item that repeats most of the home page's own list of works ("Work", "All projects") is the index again.
    const homeWorkIds = new Set(works.map((w) => w.id));
    const alias = new Set(pages.filter((p) => (nav.has(p.id) || homeOrder.has(p.id)) && homeWorkIds.size >= 4
      && (listedBy(p).filter((id) => homeWorkIds.has(id)).length >= homeWorkIds.size * 0.6
        || (/^(work|works|all|index|portfolio|projects|selected-works?|home|gallery)$/i.test(p.id) && linkIds.get(p.id).filter((id) => homeWorkIds.has(id)).length >= homeWorkIds.size * 0.6))).map((p) => p.id));
    for (const id of alias) skip.push(id);
    const indexPages = pages.filter((p) => !alias.has(p.id) && (nav.has(p.id) || homeOrder.has(p.id)) && listedBy(p).length >= 3)
      .sort((a, b) => (homeOrder.get(a.id) ?? 1e6) - (homeOrder.get(b.id) ?? 1e6));
    const isIndex = new Set(indexPages.map((p) => p.id));
    for (const ip of indexPages) {
      const title = works.find((w) => w.id === ip.id)?.title || ip.heading || ip.id;
      if (!sections.some((x) => x.id === ip.id)) sections.push({ id: ip.id, title });
      for (const id of listedBy(ip)) {
        if (isIndex.has(id)) continue;
        const existing = works.find((w) => w.id === id);
        if (existing) { existing.section ||= ip.id; continue; }
        const linkText = (ip.links || []).find((l) => l.text && idForHref(l.href, origin) === id)?.text || '';
        works.push({ id, title: byId.get(id)?.heading || linkText, year: '', section: ip.id, tags: [] });
      }
      skip.push(ip.id);
    }
    // Navigation targets with text and hardly any pictures are pages, not works.
    const TEXTY = /^(about|contact|info|information|bio|biography|cv|resume|services|press|news|faq|statement|imprint|impressum|privacy|terms)\b/i;
    const candidates = works.filter((w) => nav.has(w.id) && !isIndex.has(w.id) && (byId.get(w.id)?.media.length ?? 0) <= 2);
    for (const w of candidates) {
      const p = byId.get(w.id);
      const wordy = p.media.length === 0 && p.texts.reduce((n, t) => n + t.text.length, 0) >= 80;
      if (!TEXTY.test(w.id) && !TEXTY.test(w.title) && !wordy) continue;
      const blocks = p.texts.filter((t) => !(t.href && known.has(idForHref(t.href, origin))) && !homeDom.nodes.some((n) => n.text === t.text))
        .map((t) => (t.href ? { type: 'links', items: [{ text: t.text.trim(), href: t.href }] } : { type: 'text', text: t.text }));
      textPages.push({ id: w.id, title: w.title, blocks });
    }
    for (let i = works.length - 1; i >= 0; i--) if (alias.has(works[i].id) || isIndex.has(works[i].id) || textPages.some((t) => t.id === works[i].id)) works.splice(i, 1);
  }

  // A link label is not always a title ("View project →", "Enter", a whole
  // caption, or the same words on every tile). Fall back to the page's own heading.
  {
    const byId = new Map(pages.map((p) => [p.id, p]));
    const count = new Map();
    for (const w of works) count.set(w.title.toLowerCase(), (count.get(w.title.toLowerCase()) || 0) + 1);
    const GENERIC = /^(view|see|read|learn|enter|open|more|click|details|project|→|>|\+)\b|→$/i;
    const pretty = (id) => id.replace(/[-_]+/g, ' ').replace(/^./, (c) => c.toUpperCase());
    for (const w of works) {
      if (w.title && !GENERIC.test(w.title) && w.title.length <= 70 && !w.title.includes('\n') && count.get(w.title.toLowerCase()) === 1) continue;
      const p = byId.get(w.id);
      const linked = pages.flatMap((q) => q.links || []).find((l) => l.text && idForHref(l.href, origin) === w.id && !GENERIC.test(l.text) && l.text.length <= 70 && l.text.toLowerCase() !== (w.title || '').toLowerCase());
      if (linked && (!w.title || GENERIC.test(w.title))) { w.title = linked.text; continue; }
      const fromTitle = (p?.title || '').split(/\s[–—|-]\s/)[0].trim();
      w.title = p?.heading || (fromTitle && fromTitle !== (homeDom.title || '').split(/\s[–—|-]\s/)[0].trim() ? fromTitle : '') || pretty(w.id);
    }
  }

  const visible = texts.filter((t) => !t.hidden && !workId(t));
  const introNodes = visible.filter((t) => !t.href && t.text.length >= 120 && !/cookie|privacy policy/i.test(t.text) && t.rect.y < homeDom.viewport.h * 1.5).slice(0, 2);
  // Captions under pictures are not an introduction.
  const captionLike = (t) => homeDom.nodes.some((n) => n.tag === 'img' && n.rect.w >= 200 && Math.abs(n.rect.x - t.rect.x) < 30 && t.rect.y >= n.rect.y + n.rect.h - 4 && t.rect.y - (n.rect.y + n.rect.h) < 60);
  const intro = introNodes.filter((t, i) => !captionLike(t) && (i === 0 || t.style?.fontSize === introNodes[0].style?.fontSize)).map((t) => t.text).join('\n\n');
  const email = texts.find((t) => t.href?.startsWith('mailto:'))?.href.replace(/^mailto:/, '').split('?')[0] || '';
  const links = [];
  for (const t of texts) {
    if (!/^https?:/.test(t.href || '') || t.href.startsWith(origin) || t.text.length > 30 || links.some((l) => l.href === t.href)) continue;
    links.push({ label: t.text.trim(), href: t.href });
  }
  const footer = visible.find((t) => /©|\(c\)/i.test(t.text))?.text || '';

  // Text that only appears after an interaction (an info or about panel) becomes a page.
  const tucked = texts.filter((t) => t.hidden && !workId(t) && t.text.trim().length > 1);
  const draftPages = [];
  if (tucked.reduce((n, t) => n + t.text.length, 0) >= 150) {
    const column = (t) => Math.round(t.rect.x / 60);
    const blocks = [];
    for (const t of [...tucked].sort((a, b) => column(a) - column(b) || a.rect.y - b.rect.y)) {
      if (t.href) {
        const last = blocks.at(-1);
        const item = { text: t.text.trim(), href: t.href };
        if (last?.type === 'links') last.items.push(item); else blocks.push({ type: 'links', items: [item] });
      } else blocks.push({ type: 'text', text: t.text });
    }
    const title = visible.map((t) => t.text.trim()).find((t) => /^(info|information|about|bio|contact|cv)$/i.test(t)) || 'About';
    draftPages.push({ id: slugify(title), title, blocks });
  }
  for (const t of textPages) if (!draftPages.some((d) => d.id === t.id)) draftPages.push(t);

  // Per work: everything on its page except the title line is description.
  const detail = {};
  const titleOf = new Map(works.map((w) => [w.id, w.title]));
  const pageIds = new Set(pages.map((p) => p.id));
  for (const p of pages) {
    const title = titleOf.get(p.id) || p.heading || (p.title || '').split(/\s[–—|-]\s/)[0].trim() || p.id;
    let year = '';
    const text = [];
    for (const t of p.texts) {
      const lines = t.text.split('\n');
      // A short link to another page of the site is a menu entry, not this work's words.
      if (t.href && lines.length === 1 && t.text.length <= 90) { const to = idForHref(t.href, origin); if (to && to !== p.id && pageIds.has(to)) continue; }
      // A short block that opens with the title is the title line (often with year and category).
      if (lines[0].trim().toLowerCase() === title.toLowerCase() && lines.length <= 3 && t.text.length < 140) {
        year ||= lines.slice(1).join(' ').match(/\b(19|20)\d{2}\b/)?.[0] || '';
        continue;
      }
      text.push(...t.text.split(/\n{2,}/).map((s) => s.trim()).filter(Boolean));
    }
    detail[p.id] = { id: p.id, title, year, category: '', text, details: [] };
  }
  return {
    home: { site: { title: siteName(homeDom, origin) || homeDom.title || '', ownerName: '', favicon: homeDom.favicon || '', lang: homeDom.lang || 'en', intro, email, links, footer }, sections, works, pages: draftPages, skip, notes: 'Draft built from layout without a model.' },
    works: detail,
  };
}

// ---------- prepare ----------
async function prepare() {
  await mkdir(extractDir, { recursive: true });
  const site = await readJson(path.join(crawlDir, 'site.json'));
  const home = site.pages.find((p) => p.slug === 'home') || site.pages[0];
  const homeDom = await readDom(path.join(crawlDir, home.dir, 'dom-desktop.json'));

  const pages = [];
  const notPages = [];
  const homeTexts = new Set(homeDom.nodes.filter((n) => n.text).map((n) => n.text));
  const homeHrefs = new Set(homeDom.nodes.filter((n) => n.href).map((n) => n.href));
  const homeIds = new Set([...homeHrefs].map((h) => idForHref(h, site.origin)).filter(Boolean));
  // (A page with pictures of its own is a page, whether or not the home page links to it in plain sight.)
  const homePics = new Set(pageContent(homeDom).media.map((m) => m.key));
  for (const p of site.pages) {
    if (p === home || p.desktop?.error) continue;
    // Listing, search and shop plumbing is not content.
    if (/(^|[/-])(tag|tags|category|categories|search|cart|checkout|account|login)([/-]|$)/i.test(new URL(p.url).pathname.slice(1))) { notPages.push(p.url); continue; }
    const dom = await readDom(path.join(crawlDir, p.dir, 'dom-desktop.json'));
    const c = pageContent(dom);
    // A URL that shows nothing the index does not already show is not a page
    // of its own: a soft 404, an alias of the index, or a template fragment.
    const chars = (list) => list.reduce((n, t) => n + t.text.length, 0);
    const own = c.texts.filter((t) => !homeTexts.has(t.text));
    // (A page that links to several pages the home page does not link to is a works index; keep it.)
    const newLinks = new Set(dom.nodes.filter((n) => n.href && !homeHrefs.has(n.href) && idForHref(n.href, site.origin)).map((n) => n.href));
    // (So is a page with pictures that the home page links to, however few words it has.)
    const hasOwn = c.media.length > 0 && (homeIds.has(idForUrl(p.url)) || c.media.some((m) => !homePics.has(m.key) && (m.kind !== 'image' || (m.width || 200) >= 200)));
    if (!dom.overlay && !hasOwn && newLinks.size < 3 && chars(own) < Math.max(20, chars(c.texts) * 0.05)) { notPages.push(p.url); continue; }
    // Largest text the page does not share with the home page: usually its title.
    const px = (n) => parseFloat(n.style?.fontSize) || 0;
    const heading = dom.nodes.filter((n) => n.text && !n.hidden && !n.href && !homeTexts.has(n.text) && n.text.trim().length >= 2 && n.text.trim().length <= 90 && !n.text.includes('\n'))
      .sort((a, b) => px(b) - px(a) || a.rect.y - b.rect.y)[0];
    // Every internal link on the page (hidden hover captions and linked images included), in page order.
    const links = dom.nodes.filter((n) => n.href && !n.inOverlay).map((n) => ({ href: n.href, text: n.text && n.text.length <= 80 ? n.text.trim() : '' }));
    pages.push({ id: idForUrl(p.url), url: p.url, dir: p.dir, title: p.title, heading: heading && px(heading) >= 15 ? heading.text.trim() : '', hasPanel: !!dom.overlay, texts: c.texts.map((t) => ({ text: t.text, href: t.href })), links, media: c.media, gallery: c.gallery, captionAlign: c.captionAlign });
  }

  const chrome = new Set();
  // Pictures that appear on most pages are the site's chrome (logo, menu
  // icons, social buttons), not any one page's work.
  if (pages.length >= 5) {
    const seenOn = new Map();
    for (const p of pages) for (const k of new Set(p.media.map((m) => m.key))) seenOn.set(k, (seenOn.get(k) || 0) + 1);
    for (const [k, n] of seenOn) if (n >= pages.length * 0.6) chrome.add(k);
    // The same goes for words: menu, footer, cookie notice.
    const said = new Map();
    for (const p of pages) for (const t of new Set(p.texts.map((x) => x.text))) said.set(t, (said.get(t) || 0) + 1);
    for (const p of pages) p.texts = p.texts.filter((t) => said.get(t.text) < pages.length * 0.6);
  }

  // Covers: the images each index entry shows for a linked page. An image
  // inside the link is unambiguous. Otherwise (a slideshow above a linked
  // title is common) it belongs to the nearest page link at or below its
  // bottom edge, in its own column.
  const covers = {};
  const known = new Set(pages.map((p) => p.id));
  const collectCovers = (dom, selfId, only) => {
    const pageLinks = dom.nodes.filter((n) => n.text && n.href && known.has(idForHref(n.href, site.origin)));
    for (const n of dom.nodes) {
      if (n.tag !== 'img' || !n.src || n.src.startsWith('data:') || n.rect.w < 80) continue;
      let id = n.href ? idForHref(n.href, site.origin) : null;
      if (!id || !known.has(id)) {
        const cx = n.rect.x + n.rect.w / 2, bottom = n.rect.y + n.rect.h;
        // A link label drawn on top of the picture (hover captions), else the
        // nearest link at or below the picture's bottom edge in its column.
        const inside = pageLinks.filter((l) => l.rect.x >= n.rect.x - 2 && l.rect.x + l.rect.w <= n.rect.x + n.rect.w + 2 && l.rect.y >= n.rect.y - 2 && l.rect.y + l.rect.h <= bottom + 2);
        const insideIds = [...new Set(inside.map((l) => idForHref(l.href, site.origin)))];
        const near = insideIds.length === 1 ? inside[0] : pageLinks
          .filter((l) => l.rect.x <= cx && l.rect.y >= bottom - 12 && l.rect.y - bottom < 240)
          .sort((a, b) => b.rect.x - a.rect.x || a.rect.y - b.rect.y)[0];
        id = near ? idForHref(near.href, site.origin) : null;
      }
      if (!id || id === selfId || (only && !only.has(id))) continue;
      (covers[id] ||= []).push({ kind: 'image', key: imageKey(n.src), src: n.src, width: n.natural?.w || null, height: n.natural?.h || null, alt: n.alt || '' });
    }
  };
  collectCovers(homeDom, null, null);
  // The works index is not always the home page (a "Work" or "Projects" page
  // is common). Other pages may supply covers for works the home page shows
  // none for; pages that list the most works go first.
  const others = [];
  for (const p of pages) {
    const dom = await readDom(path.join(crawlDir, p.dir, 'dom-desktop.json'));
    const linked = new Set(dom.nodes.filter((n) => n.href).map((n) => idForHref(n.href, site.origin)).filter((id) => known.has(id) && id !== p.id));
    others.push({ p, dom, linked: linked.size });
  }
  for (const o of others.sort((a, b) => b.linked - a.linked)) {
    const missing = new Set([...known].filter((id) => !covers[id]));
    if (!missing.size) break;
    collectCovers(o.dom, o.p.id, missing);
  }
  for (const id of Object.keys(covers)) covers[id] = covers[id].filter((m, i, a) => a.findIndex((x) => x.key === m.key) === i);
  // (A page keeps a shared picture when the index shows it as that page's cover:
  // some sites repeat the whole index under every work.)
  for (const p of pages) p.media = p.media.filter((m) => !chrome.has(m.key) || (covers[p.id] || []).some((c) => c.key === m.key));

  // One-page portfolios: when hardly anything links out to work pages, the
  // home page itself is the work. Keep its pictures as one gallery.
  // A page that shows the home page's own pictures over again is the home page under another address.
  const homeKeys = new Set(pageContent(homeDom).media.filter((m) => !chrome.has(m.key)).map((m) => m.key));
  const sameAsHome = homeKeys.size >= 4 ? pages.filter((p) => p.media.length >= homeKeys.size * 0.8 && p.media.filter((m) => homeKeys.has(m.key)).length >= Math.max(p.media.length, homeKeys.size) * 0.8).map((p) => p.id) : [];
  for (const id of sameAsHome) pages.splice(pages.findIndex((p) => p.id === id), 1);
  const draft = draftContent(homeDom, site.origin, pages);
  draft.home.skip.push(...sameAsHome);
  {
    const al = [pageContent(homeDom).captionAlign, ...pages.map((p) => p.captionAlign)].filter(Boolean);
    if (al.length) draft.home.captionAlign = al.filter((x) => x === 'center').length > al.length / 2 ? 'center' : 'left';
  }
  // How many of the site's pages the home page links to: whether its menu could be read.
  draft.home.menuLinks = new Set(homeDom.nodes.filter((n) => n.href && n.text && !n.hidden).map((n) => idForHref(n.href, site.origin)).filter((id) => id && id !== 'home' && pages.some((p) => p.id === id))).size;
  const withMedia = new Set(pages.filter((p) => p.media.length).map((p) => p.id));
  const homeMedia = pageContent(homeDom).media.filter((m) => !chrome.has(m.key) && (m.kind !== 'image' || ((m.width || 200) >= 200 && !/\.svg(\?|$)/i.test(m.src))));
  if (draft.home.works.filter((w) => withMedia.has(w.id)).length < 3 && homeMedia.length >= 6) {
    const id = known.has('work') ? 'selected-work' : 'work';
    pages.push({ id, url: site.origin + '/', dir: home.dir, title: 'Work', heading: 'Work', hasPanel: false, texts: [], links: [], media: homeMedia, synthetic: true });
    draft.home.works.unshift({ id, title: 'Work', year: '', section: '', tags: [] });
    // The words on a one-page site sit among its pictures: they go with the gallery, not above the menu.
    const words = pageContent(homeDom).texts.filter((t) => !t.href && t.text.length >= 40 && !/cookie|privacy policy/i.test(t.text)).map((t) => t.text.trim());
    draft.works[id] = { id, title: 'Work', year: '', category: '', text: [...new Set(words)].slice(0, 40), details: [] };
    draft.home.site.intro = '';
    draft.home.layout = 'gallery';
  } else {
    // A home page that is itself a gallery: pictures of its own, which no
    // other page shows and which do not link to one. It becomes the first work.
    const elsewhere = new Set([...Object.values(covers).flat().map((c) => c.key), ...pages.flatMap((p) => p.media.map((m) => m.key))]);
    const linked = new Set(homeDom.nodes.filter((n) => n.tag === 'img' && n.src && n.href && known.has(idForHref(n.href, site.origin))).map((n) => imageKey(n.src)));
    const ownMedia = homeMedia.filter((m) => !elsewhere.has(m.key) && !linked.has(m.key));
    if (ownMedia.length >= (draft.home.works.length ? 6 : 2)) {
      const id = known.has('home-gallery') ? 'home-work' : 'home-gallery';
      // Its name is what the menu calls the link back to the home page, when that is not the site's own name.
      const name = homeDom.nodes.find((n) => n.text && n.href && !n.hidden && idForHref(n.href, site.origin) === 'home' && n.text.trim().length <= 40 && n.text.trim().toLowerCase() !== (draft.home.site.title || '').toLowerCase() && !/^(home|index)$/i.test(n.text.trim()))?.text.trim() || 'Work';
      pages.push({ id, url: site.origin + '/', dir: home.dir, title: name, heading: name, hasPanel: false, texts: [], links: [], media: ownMedia, gallery: 'stack', synthetic: true });
      draft.home.works.unshift({ id, title: name, year: '', section: '', tags: [] });
      draft.works[id] = { id, title: name, year: '', category: '', text: [], details: [] };
      draft.home.layout = 'gallery';
    }
  }
  // A home page that is one full-screen picture with a way in ("Enter"): a cover.
  {
    const vw = homeDom.viewport.w, vh = homeDom.viewport.h;
    const big = homeDom.nodes.find((n) => n.tag === 'img' && n.src && !n.src.startsWith('data:') && !n.hidden && n.rect.w >= vw * 0.8 && n.rect.h >= vh * 0.7 && n.rect.y < vh * 0.3);
    const said = homeDom.nodes.filter((n) => n.text && !n.hidden);
    // With a menu on the page it is a hero picture under the menu, not a cover to click through.
    const menu = draft.home.menuLinks >= 1;
    const hero = menu && !big && draft.home.layout !== 'gallery' && homeDom.scrollHeight <= vh * 1.4
      ? homeDom.nodes.filter((n) => n.tag === 'img' && n.src && !n.src.startsWith('data:') && !n.hidden && !chrome.has(imageKey(n.src)) && n.rect.w >= vw * 0.25 && n.rect.h >= vh * 0.3) : [];
    const one = big || (hero.length === 1 ? hero[0] : null);
    if (one && menu && homeDom.scrollHeight <= vh * 1.4 && draft.home.layout !== 'gallery') {
      draft.home.layout = 'hero';
      draft.home.site.cover = { kind: 'image', key: imageKey(one.src), src: one.src, width: one.natural?.w > 2 ? one.natural.w : Math.round(one.rect.w), height: one.natural?.h > 2 ? one.natural.h : Math.round(one.rect.h), alt: one.alt || '' };
      draft.home.heroWidth = Math.round((one.rect.w / vw) * 1000) / 1000;
      // Words set right under the picture are its caption.
      const cap = said.filter((n) => !n.href && n.rect.y >= one.rect.y + one.rect.h - 4 && n.rect.y <= one.rect.y + one.rect.h + 80 && n.rect.x + n.rect.w / 2 >= one.rect.x - 40 && n.rect.x + n.rect.w / 2 <= one.rect.x + one.rect.w + 40 && n.text.length <= 400).sort((a, b) => a.rect.y - b.rect.y).slice(0, 4);
      if (cap.length) draft.home.site.cover.caption = cap.map((n) => n.text.trim()).join('\n');
    } else if (big && !menu && homeDom.scrollHeight <= vh * 1.15 && said.length <= 8 && draft.home.layout !== 'gallery') {
      const enter = said.find((n) => n.href && known.has(idForHref(n.href, site.origin)) && n.text.trim().length <= 16);
      draft.home.layout = 'cover';
      draft.home.site.cover = { kind: 'image', key: imageKey(big.src), src: big.src, width: big.natural?.w > 2 ? big.natural.w : Math.round(big.rect.w), height: big.natural?.h > 2 ? big.natural.h : Math.round(big.rect.h), alt: big.alt || '' };
      draft.home.site.enter = enter ? { label: enter.text.trim(), href: `/${idForHref(enter.href, site.origin)}/` } : null;
    }
  }
  await writeFile(path.join(extractDir, 'pages.json'), JSON.stringify({ origin: site.origin, home: home.dir, pages, covers, chrome: [...chrome], notPages }, null, 1));

  // Home: the index. Gives site identity, sections, the order of works, and
  // any text tucked behind toggles (info panels are in the DOM but hidden).
  const lines = [];
  for (const n of homeDom.nodes) {
    if (!n.text) continue;
    const link = n.href ? (idForHref(n.href, site.origin) ? ` -> /${idForHref(n.href, site.origin)}` : ` -> ${n.href}`) : '';
    lines.push(`${n.hidden ? '[hidden] ' : ''}(${Math.round(n.rect.x)},${Math.round(n.rect.y)}) ${JSON.stringify(n.text)}${link}`);
  }
  await writeFile(path.join(extractDir, 'home.input.md'), [
    `Site: ${site.origin}`, `Page title: ${homeDom.title}`, `Meta description: ${homeDom.description || ''}`, `Language attribute: ${homeDom.lang || ''}`,
    `Other crawled pages (ids): ${pages.map((p) => p.id).join(', ')}`,
    '', 'Text on the index page at 1440px wide, in document order, as (x,y) "text" -> link target.',
    'Lines marked [hidden] are in the page but only appear after an interaction (for example an Info panel).', '',
    ...lines,
  ].join('\n'));

  let n = 0;
  for (let i = 0; i < pages.length; i += BATCH) {
    const chunk = pages.slice(i, i + BATCH);
    const body = chunk.map((p) => [
      `### ${p.id}`, `Browser title: ${p.title}`, `Media: ${p.media.filter((m) => m.kind === 'image').length} images, ${p.media.filter((m) => m.kind !== 'image').length} videos/embeds`,
      'Text blocks in reading order:', ...p.texts.map((t) => `- ${JSON.stringify(t.text)}${t.href ? ` -> ${t.href}` : ''}`),
    ].join('\n')).join('\n\n');
    await writeFile(path.join(extractDir, `batch-${String(++n).padStart(2, '0')}.input.md`), body);
  }
  await writeFile(path.join(extractDir, 'draft.json'), JSON.stringify(draft, null, 1));
  await writeFile(path.join(extractDir, 'schemas.json'), JSON.stringify({ system: SYSTEM, home: HOME_SCHEMA, batch: BATCH_SCHEMA }, null, 1));
  console.log(`prepare: ${pages.length} pages in ${n} batches, ${Object.keys(covers).length} index entries with covers, ${notPages.length} urls skipped as not real pages`);
}

// ---------- model ----------
const SYSTEM = `You convert text scraped from an artist's or designer's portfolio website into structured content for a rebuild of the same site. Copy text exactly as written: same language, spelling, capitalisation and punctuation. Never translate, summarise, correct or invent. If something is not present, leave it empty.`;

const HOME_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['site', 'sections', 'works', 'pages', 'notes'],
  properties: {
    site: { type: 'object', additionalProperties: false, required: ['title', 'ownerName', 'lang', 'intro', 'email', 'links', 'footer'], properties: {
      title: { type: 'string', description: 'Site name as shown, without page-specific prefixes' }, ownerName: { type: 'string' },
      lang: { type: 'string', description: 'BCP 47 language of the main text' }, intro: { type: 'string', description: 'Introductory statement or bio shown on the index, if any' },
      email: { type: 'string' }, links: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['label', 'href'], properties: { label: { type: 'string' }, href: { type: 'string' } } } },
      footer: { type: 'string' } } },
    sections: { type: 'array', description: 'Categories the works are filed under (filters or navigation groups), in the order shown. Exclude "All".', items: { type: 'object', additionalProperties: false, required: ['id', 'title'], properties: { id: { type: 'string', description: 'lowercase-kebab' }, title: { type: 'string' } } } },
    works: { type: 'array', description: 'Every work/project listed on the index, in the order shown, once each.', items: { type: 'object', additionalProperties: false, required: ['id', 'title', 'year', 'section', 'tags'], properties: {
      id: { type: 'string', description: 'The link target id, exactly as given after "-> /"' }, title: { type: 'string' }, year: { type: 'string' },
      section: { type: 'string', description: 'sections[].id, or empty' }, tags: { type: 'array', items: { type: 'string' }, description: 'Extra labels shown beside the category, e.g. "[P]"' } } } },
    pages: { type: 'array', description: 'Non-work content such as About / Info / Contact / CV, including content marked [hidden].', items: { type: 'object', additionalProperties: false, required: ['id', 'title', 'blocks'], properties: {
      id: { type: 'string' }, title: { type: 'string' },
      blocks: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['type'], properties: {
        type: { type: 'string', enum: ['heading', 'text', 'list', 'links'] }, text: { type: 'string' }, title: { type: 'string' },
        items: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['text'], properties: { text: { type: 'string' }, href: { type: 'string' }, note: { type: 'string' } } } } } } } } } },
    notes: { type: 'string', description: 'Anything a designer rebuilding this site should know that the fields above cannot hold: controls seen (view toggles, pagination, filters), and anything ambiguous.' },
  },
};
const BATCH_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['works'],
  properties: { works: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['id', 'title', 'year', 'category', 'text', 'details'], properties: {
    id: { type: 'string', description: 'The id from the ### heading, unchanged' }, title: { type: 'string' }, year: { type: 'string' },
    category: { type: 'string', description: 'Category/discipline label exactly as shown on the page, e.g. "Identity [S]"' },
    text: { type: 'array', items: { type: 'string' }, description: 'Descriptive paragraphs, one string per paragraph' },
    details: { type: 'array', description: 'Label/value facts such as credits, medium, dimensions, client, date', items: { type: 'object', additionalProperties: false, required: ['label', 'value'], properties: { label: { type: 'string' }, value: { type: 'string' } } } } } } } },
};

async function model() {
  const inputs = (await readdir(extractDir)).filter((f) => f.endsWith('.input.md')).sort();
  let cost = 0;
  const queue = [...inputs];
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (queue.length) {
      const f = queue.shift();
      const out = path.join(extractDir, f.replace('.input.md', '.output.json'));
      if (await exists(out)) continue;
      const isHome = f.startsWith('home');
      const body = await readFile(path.join(extractDir, f), 'utf8');
      const prompt = isHome
        ? `Below is the text of a portfolio site's index page. Fill in the schema.\n\n${body}`
        : `Below are several work/project pages from one portfolio site. Return one entry per ### heading. If a page is clearly not a single work (for example an About page), still return it with what applies.\n\n${body}`;
      const { data, costUsd } = await extractJson({ prompt, schema: isHome ? HOME_SCHEMA : BATCH_SCHEMA, system: SYSTEM });
      cost += costUsd;
      await writeFile(out, JSON.stringify(data, null, 1));
      console.log(`model: ${f} done`);
    }
  }));
  console.log(`model: ${inputs.length} inputs, $${cost.toFixed(2)}`);
}

// ---------- assemble ----------
async function fetchMaster(src, cacheDir) {
  const url = sizedUrl(src, 2000);
  const file = path.join(cacheDir, sha(url));
  if (await exists(file)) return file;
  for (const u of [url, src]) {
    try {
      const res = await fetch(u, { signal: AbortSignal.timeout(90000) });
      if (!res.ok) continue;
      await writeFile(file, Buffer.from(await res.arrayBuffer()));
      return file;
    } catch {}
  }
  return null;
}

async function assemble() {
  const { origin, pages, covers, notPages } = await readJson(path.join(extractDir, 'pages.json'));
  // Model output where it exists; the layout-only draft otherwise.
  const draft = await readJson(path.join(extractDir, 'draft.json'));
  const modelled = await exists(path.join(extractDir, 'home.output.json'));
  const home = modelled ? await readJson(path.join(extractDir, 'home.output.json')) : draft.home;
  const details = new Map(Object.entries(draft.works));
  for (const f of (await readdir(extractDir)).filter((f) => /^batch-.*\.output\.json$/.test(f))) {
    for (const w of (await readJson(path.join(extractDir, f))).works) details.set(w.id, w);
  }
  const pageById = new Map(pages.map((p) => [p.id, p]));

  // Keep an existing site's design: only a fresh site is created from the starter.
  if (!(await exists(path.join(siteDir, 'package.json')))) await cp(starterDir, siteDir, { recursive: true, filter: (src) => !['node_modules', 'dist', '.astro', '.git', '.vercel'].includes(path.basename(src)) || src === starterDir });
  const cacheDir = path.join(run, 'media-cache');
  await mkdir(cacheDir, { recursive: true });

  const jobs = [];
  const mediaFor = (workId, m, name) => {
    const cap = m.caption ? { caption: m.caption } : {};
    if (m.kind === 'embed') return { type: 'embed', src: m.src, width: m.width, height: m.height };
    if (remoteMedia) {
      if (m.kind === 'video') return { type: 'video', src: m.src, width: m.width, height: m.height };
      const small = sizedUrl(m.src, 640), large = sizedUrl(m.src, 1400);
      return { type: 'image', src: large, ...(small !== large ? { srcset: `${small} 640w, ${large} 1400w` } : {}), width: m.width, height: m.height, alt: m.alt, ...cap };
    }
    if (m.kind === 'video') {
      const entry = { type: 'video', src: m.src, width: m.width, height: m.height };
      jobs.push(async () => {
        try {
          const res = await fetch(m.src, { signal: AbortSignal.timeout(180000) });
          if (!res.ok) throw new Error(String(res.status));
          const dir = path.join(siteDir, 'public', 'media', workId);
          await mkdir(dir, { recursive: true });
          const out = `${name}${path.extname(new URL(m.src).pathname) || '.mp4'}`;
          await writeFile(path.join(dir, out), Buffer.from(await res.arrayBuffer()));
          entry.src = `/media/${workId}/${out}`;
        } catch { entry.missing = true; }
      });
      return entry;
    }
    const entry = { type: 'image', src: '', srcset: '', width: m.width, height: m.height, alt: m.alt, ...cap };
    jobs.push(async () => {
      const master = await fetchMaster(m.src, cacheDir);
      if (!master) { entry.missing = true; return; }
      const meta = await sharp(master).metadata();
      entry.width ||= meta.width; entry.height ||= meta.height;
      const dir = path.join(siteDir, 'public', 'media', workId);
      await mkdir(dir, { recursive: true });
      const widths = WIDTHS.filter((w, i) => i === 0 || meta.width > WIDTHS[i - 1]);
      const variants = [];
      for (const w of widths) {
        const out = `${name}-${w}.webp`;
        const info = await sharp(master, { animated: meta.pages > 1 }).resize({ width: w, withoutEnlargement: true }).webp({ quality: 78 }).toFile(path.join(dir, out));
        variants.push({ url: `/media/${workId}/${out}`, w: info.width });
      }
      entry.src = variants.at(-1).url;
      entry.srcset = variants.map((v) => `${v.url} ${v.w}w`).join(', ');
    });
    return entry;
  };

  const works = [];
  const listed = new Set();
  const addWork = (id, base) => {
    const page = pageById.get(id);
    const d = details.get(id) || {};
    const media = (page?.media || []).map((m, i) => mediaFor(id, m, String(i + 1).padStart(2, '0')));
    // Index images: reuse the work's own file when it is the same picture.
    let coverSet = (covers[id] || []).map((c, i) => {
      const same = page?.media.findIndex((m) => m.key === c.key) ?? -1;
      return same >= 0 ? media[same] : mediaFor(id, c, `cover-${i + 1}`);
    });
    if (!coverSet.length) coverSet = media.filter((m) => m.type === 'image').slice(0, 1);
    const cover = coverSet[0] || null;
    works.push({
      id, title: base.title || d.title || page?.title || id, year: base.year || d.year || '', section: base.section || '', tags: base.tags || [],
      visible: true, text: d.text || [], details: d.details || [], cover, covers: coverSet, media, sourceUrl: page?.url,
    });
    listed.add(id);
  };
  for (const w of home.works) addWork(w.id, w);
  // Pages the crawl found that the index does not list: keep them, hidden, so nothing is lost.
  const pageIds = new Set([...home.pages.map((p) => p.id), ...(home.skip || [])]);
  const unlisted = [];
  for (const p of pages) {
    if (listed.has(p.id) || pageIds.has(p.id) || !p.media.length) continue;
    addWork(p.id, {});
    works.at(-1).visible = false;
    unlisted.push(p.id);
  }
  // If the index accounts for only a sliver of the pages that hold pictures,
  // the site's navigation was not readable; show everything rather than an empty site.
  const shown = works.filter((w) => w.visible && w.media.length).length;
  // Never an empty site: with nothing on show, everything that holds pictures is shown.
  if (shown === 0 && !home.site.cover) for (const w of works) if (w.media.length) w.visible = true;
  if (unlisted.length >= 5 && (home.menuLinks ?? 0) < 2 && shown < 0.2 * works.filter((w) => w.media.length).length) for (const w of works) if (w.media.length) w.visible = true;

  let done = 0;
  const queue = [...jobs];
  await Promise.all(Array.from({ length: 8 }, async () => {
    while (queue.length) { await queue.shift()(); if (++done % 100 === 0) console.log(`assemble: media ${done}/${jobs.length}`); }
  }));
  const missing = works.flatMap((w) => [...w.covers, ...w.media]).filter((m) => m?.missing).length;

  const content = {
    site: { title: home.site.title, ownerName: home.site.ownerName, favicon: home.site.favicon || undefined, description: '', lang: home.site.lang || 'en', intro: home.site.intro, email: home.site.email, links: home.site.links, footer: home.site.footer,
      ...(home.site.cover ? { cover: mediaFor('site', home.site.cover, 'cover'), enter: home.site.enter || undefined } : {}) },
    sections: home.sections, works, pages: home.pages,
  };
  // Stale local copies would otherwise linger when switching media modes.
  if (remoteMedia) await rm(path.join(siteDir, 'public', 'media'), { recursive: true, force: true });
  await writeFile(path.join(siteDir, 'content', 'site.json'), JSON.stringify(content, null, 2));
  await writeFile(path.join(extractDir, 'report.json'), JSON.stringify({
    origin, content: modelled ? 'model' : 'draft', media: remoteMedia ? 'remote' : 'local', works: works.length, visibleWorks: works.filter((w) => w.visible).length, unlistedPagesKeptHidden: unlisted,
    mediaFiles: jobs.length, mediaMissing: missing, worksWithoutMedia: works.filter((w) => !w.media.length).map((w) => w.id),
    worksWithoutText: works.filter((w) => !w.text.length && !w.details.length).map((w) => w.id),
    notPages, homeNotes: home.notes,
  }, null, 2));
  console.log(`assemble: ${works.length} works (${modelled ? 'model' : 'draft'} content), ${remoteMedia ? 'media left on the original host' : `${jobs.length} media files copied (${missing} missing)`} -> ${siteDir}`);
}

const stages = { prepare, model, assemble };
for (const s of stageArg === 'all' ? ['prepare', 'model', 'assemble'] : stageArg.split(',')) await stages[s]();
