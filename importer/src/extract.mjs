#!/usr/bin/env node
// Read step 2: turn a crawl into structured content.
//
//   node src/extract.mjs runs/<host> [--stage prepare,model,assemble] [--media remote]
//
//   prepare   crawl -> extract/*.input.md   compact text of each page (no model)
//   model     *.input.md -> *.output.json   model structures text into works/pages
//   assemble  outputs + crawl -> site/content/site.json (and media, unless remote)
//
// "Works" here are the original site's projects; portable.mjs turns them into
// Portable's projects and single-image works.
//
// Text is structured by a model; which images belong to which work, and in
// what order, is read straight from the crawl so nothing can be invented.

import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, rm, writeFile, access } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import './netguard.mjs';
import { extractJson } from './llm.mjs';

const run = path.resolve(process.argv[2] || '');
const stageArg = process.argv.includes('--stage') ? process.argv[process.argv.indexOf('--stage') + 1] : 'all';
if (!process.argv[2]) { console.error('usage: node src/extract.mjs runs/<host> [--stage prepare|model|assemble]'); process.exit(1); }
const crawlDir = path.join(run, 'crawl');
const extractDir = path.join(run, 'extract');
const siteDir = path.join(run, 'site');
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
  // (Pictures in a row may be centred on a line rather than share a top: a
  // picture whose top is within half the row's height joins that row.)
  if (gallery !== 'slideshow') {
    const rows = [];
    for (const n of [...mediaNodes].sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x)) {
      const r = rows.find((r) => Math.abs(n.rect.y - r.top) <= Math.min(r.h, n.rect.h) * 0.5 && n.rect.y < r.top + r.h);
      if (r) r.items.push(n); else rows.push({ top: n.rect.y, h: n.rect.h, items: [n] });
    }
    mediaNodes.splice(0, mediaNodes.length, ...rows.sort((a, b) => a.top - b.top).flatMap((r) => r.items.sort((a, b) => a.rect.x - b.rect.x)));
  }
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
  // A slideshow's own order, from its first slide (the crawl may leave it on another).
  if (gallery === 'slideshow' && dom.slideOrder?.length >= 2) {
    const at = new Map(dom.slideOrder.map((src, i) => [imageKey(src), i]));
    const first = media.findIndex((m) => at.has(m.key));
    if (first >= 0) {
      const head = media.slice(0, first), rest = media.slice(first);
      rest.sort((a, b) => (at.has(a.key) ? at.get(a.key) : 1e6) - (at.has(b.key) ? at.get(b.key) : 1e6));
      media.splice(0, media.length, ...head, ...rest);
    }
  }
  // Words a slideshow or a lightbox showed beside each picture, read while the crawl stepped
  // through it (crawl.mjs): by picture where the addresses match, else in order when the counts do.
  if (dom.slideCaptions?.length) {
    // (A slide's number, "3" or "3 / 12", is not part of its caption.)
    const clean = (t) => String(t || '').split('\n').map((l) => l.trim()).filter((l) => l && !/^\(?\d{1,3}(\s*(\/|of)\s*\d{1,3})?\)?$/i.test(l)).join('\n');
    const caps = dom.slideCaptions.map((c) => ({ key: imageKey(c.src), caption: clean(c.caption) })).filter((c) => c.caption);
    const images = media.filter((m) => m.kind === 'image');
    let matched = 0;
    for (const m of images) { const c = caps.find((x) => x.key === m.key); if (c && !m.caption) { m.caption = c.caption; matched++; } }
    if (!matched && caps.length >= 2 && Math.abs(caps.length - images.length) <= 1) images.forEach((m, i) => { if (caps[i] && !m.caption) m.caption = caps[i].caption; });
    const said = new Set(caps.map((c) => c.caption));
    texts = texts.filter((t) => !said.has(t.text.trim()));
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
  // Groups: a page split by headings ("2025", "2024", "Exhibition views"), each over its own run of pictures.
  let groups = null;
  if (gallery !== 'slideshow' && media.length >= 4) {
    const sizes = texts.map((t) => parseFloat(t.style?.fontSize) || 0).filter(Boolean).sort((a, b) => a - b);
    const body = sizes[Math.floor(sizes.length / 2)] || 14;
    const pics = mediaNodes.filter((n) => !n.hidden);
    const firstPic = Math.min(...pics.map((n) => n.rect.y));
    const heads = texts.filter((t) => !t.href && !t.hidden && !t.text.includes('\n') && t.text.trim().length <= 60 && t.rect.y >= firstPic - 400
      && ((parseFloat(t.style?.fontSize) || 0) >= body * 1.3 || /^(19|20)\d{2}(\s*[–-]\s*(19|20)?\d{2})?$/.test(t.text.trim()))).sort((a, b) => a.rect.y - b.rect.y);
    if (heads.length >= 2) {
      // (A heading's box can wrap everything after it, so its own height is its type's.)
      const out = heads.map((h, i) => ({ head: h, title: h.text.trim(), keys: pics.filter((n) => n.rect.y >= h.rect.y + Math.min(h.rect.h, (parseFloat(h.style?.fontSize) || 16) * 1.1) - 4 && (i + 1 >= heads.length || n.rect.y < heads[i + 1].rect.y))
        .map((n) => (n.tag === 'img' ? imageKey(n.src) : n.src)).filter((k, j, a) => media.some((m) => m.key === k) && a.indexOf(k) === j) }));
      // A year in the footer ("© 2026") heads nothing.
      while (out.length && !out[out.length - 1].keys.length) out.pop();
      const grouped = out.reduce((n, g) => n + g.keys.length, 0);
      if (out.filter((g) => g.keys.length >= 1).length >= 2 && out.every((g) => g.keys.length >= 1) && grouped >= media.length * 0.7) {
        groups = out.map(({ head, title, keys }) => ({ title, keys, size: parseFloat(head.style?.fontSize) || null }));
        const taken = new Set(out.map((g) => g.head));
        texts = texts.filter((t) => !taken.has(t));
      }
    }
  }
  return { texts, media, gallery, captionAlign, groups };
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
    // (Only a list of works counts: a home page that links to nothing but the menu has none,
    // and a "Portfolio" page in that menu is the work itself.)
    const homeWorkIds = new Set(works.map((w) => w.id).filter((id) => !nav.has(id)));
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
    // (Pager words from a post's "Previous / Next" links are not titles either.)
    const GENERIC = /^(view|see|read|learn|enter|open|more|click|details|project|skip to|→|>|\+)\b|→$|^[←‹<]|^(prev|previous|next|older|newer|back|forward)(\s+(post|project|page|entry|work|article))?\s*[←→‹›<>]*$/i;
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
    // A page the server says is missing ("404 Not Found", "Oops! Page Not Found.") is not a page.
    if (p.status >= 400 || /^(404\b|page not found|not found\b|oops!? page not found)/i.test((p.title || '').trim())) { notPages.push(p.url); continue; }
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
    // (Links set inside a block of text, as a menu page written as one paragraph has them, count too.)
    for (const n of dom.nodes) if (!n.href && !n.inOverlay && n.runs) for (const r of n.runs) if (r.href && !links.some((l) => l.href === r.href)) links.push({ href: r.href, text: (r.text || '').trim().slice(0, 80) });
    pages.push({ id: idForUrl(p.url), url: p.url, dir: p.dir, title: p.title, heading: heading && px(heading) >= 15 ? heading.text.trim() : '', hasPanel: !!dom.overlay, texts: c.texts.map((t) => ({ text: t.text, href: t.href })), links, media: c.media, gallery: c.gallery, captionAlign: c.captionAlign, ...(c.groups ? { groups: c.groups } : {}) });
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
  // Unless the shared pictures are the menu itself: several of them, each the way into a different page.
  const pictureMenu = new Set(Object.values(covers).flat().map((c) => c.key).filter((k) => chrome.has(k)));
  const keepCover = pictureMenu.size < 3 || pictureMenu.size > 12;
  for (const p of pages) p.media = p.media.filter((m) => !chrome.has(m.key) || (keepCover && (covers[p.id] || []).some((c) => c.key === m.key)));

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
  // (A long grid of thumbnails, a "Featured" wall that opens each one large, counts too.)
  const homeRaw = pageContent(homeDom).media.filter((m) => !chrome.has(m.key) && !/\.svg(\?|$)/i.test(m.src || ''));
  const minW = homeRaw.filter((m) => m.kind === 'image' && (m.width || 200) >= 120).length >= 24 ? 120 : 200;
  const homeMedia = homeRaw.filter((m) => m.kind !== 'image' || (m.width || 200) >= minW);
  if (draft.home.works.filter((w) => withMedia.has(w.id)).length < 3 && homeMedia.length >= 6) {
    const id = known.has('work') ? 'selected-work' : 'work';
    const kind = pageContent(homeDom).gallery;
    pages.push({ id, url: site.origin + '/', dir: home.dir, title: 'Work', heading: 'Work', hasPanel: false, texts: [], links: [], media: homeMedia, synthetic: true, gallery: kind === 'strip' || kind === 'slideshow' ? kind : 'stack' });
    draft.home.works.unshift({ id, title: 'Work', year: '', section: '', tags: [] });
    // The words on a one-page site sit among its pictures: they go with the gallery, not above the menu.
    const words = pageContent(homeDom).texts.filter((t) => !t.href && t.text.length >= 40 && !/cookie|privacy policy/i.test(t.text)).map((t) => t.text.trim());
    draft.works[id] = { id, title: 'Work', year: '', category: '', text: [...new Set(words)].slice(0, 40), details: [] };
    draft.home.site.intro = '';
    draft.home.layout = 'gallery';
  } else {
    // A home page that is itself a gallery: pictures of its own, which no
    // other page shows and which do not link to one. It becomes the first work.
    // (A picture that opens a page of that one artwork, as Format galleries do, is still the gallery's own.)
    const single = new Set(pages.filter((p) => p.media.length <= 3).map((p) => p.id));
    const opensItself = (n) => { const id = idForHref(n.href, site.origin); const pg = pages.find((p) => p.id === id); return !!pg && single.has(id) && pg.media.some((m) => m.key === imageKey(n.src)); };
    const elsewhere = new Set([...Object.entries(covers).filter(([id]) => !single.has(id)).flatMap(([, list]) => list).map((c) => c.key), ...pages.filter((p) => !single.has(p.id)).flatMap((p) => p.media.map((m) => m.key))]);
    const linked = new Set(homeDom.nodes.filter((n) => n.tag === 'img' && n.src && n.href && known.has(idForHref(n.href, site.origin)) && !opensItself(n)).map((n) => imageKey(n.src)));
    const ownMedia = homeMedia.filter((m) => !elsewhere.has(m.key) && !linked.has(m.key));
    // (So is a single screen of a few large pictures of its own beside the menu, with no index on it.)
    const hc = pageContent(homeDom);
    // (Such a strip may borrow a picture or two from the works; it is still the home page's own.)
    const few = linked.size === 0 && ownMedia.length >= 2 && ownMedia.length >= homeMedia.length * 0.6 && homeMedia.length <= 8 && homeDom.scrollHeight <= homeDom.viewport.h * 1.2
      && !homeDom.nodes.some((n) => n.tag === 'img' && n.rect.w >= homeDom.viewport.w * 0.9 && n.rect.h >= homeDom.viewport.h * 0.8);
    // (And so is a long run of pictures that open no page, a "Featured" selection drawn from the projects.)
    const unlinked = homeMedia.filter((m) => !linked.has(m.key));
    // (Not when headings down the page lead to the projects and the pictures under them are those projects' own:
    // that home is an index of the work, "Books & Publishing - Click for more" over a few of its covers.)
    const heads = homeDom.nodes.filter((n) => n.text && n.href && !n.hidden && n.rect.x > homeDom.viewport.w * 0.2 && n.rect.y > homeDom.viewport.h * 0.3 && !['home', null, undefined, ''].includes(idForHref(n.href, site.origin))).sort((a, b) => a.rect.y - b.rect.y);
    const homePics = homeDom.nodes.filter((n) => (n.tag === 'img' || n.tag === 'video') && !n.hidden && n.rect.w >= 60);
    const headed = heads.filter((h, i) => homePics.filter((p) => p.rect.y > h.rect.y && p.rect.y < (heads[i + 1]?.rect.y ?? Infinity)).length >= 1).length;
    // (Three or more such headings, each over its pictures.)
    const borrowed = homeMedia.filter((m) => elsewhere.has(m.key)).length;
    const isIndex = headed >= 3 && heads.length <= 24;
    const curated = !isIndex && unlinked.length >= 24 && unlinked.length >= homeMedia.length * 0.8 && linked.size <= 3;
    if (process.env.PT_DEBUG) console.log('home gallery:', { headed, borrowed, isIndex, home: homeMedia.length, own: ownMedia.length, linked: linked.size, unlinked: unlinked.length, few, curated });
    if ((ownMedia.length >= (draft.home.works.length ? 6 : 2) && !isIndex) || few || curated) {
      const id = known.has('home-gallery') ? 'home-work' : 'home-gallery';
      // Its name is what the menu calls the link back to the home page, when that is not the site's own name.
      const name = homeDom.nodes.find((n) => n.text && n.href && !n.href.startsWith('#') && !n.hidden && idForHref(n.href, site.origin) === 'home' && n.text.trim().length <= 40 && n.text.trim().toLowerCase() !== (draft.home.site.title || '').toLowerCase() && !/^(home|index)$/i.test(n.text.trim()))?.text.trim() || 'Work';
      pages.push({ id, url: site.origin + '/', dir: home.dir, title: name, heading: name, hasPanel: false, texts: [], links: [], media: few ? homeMedia : homeMedia.filter((m) => !linked.has(m.key)), gallery: hc.gallery === 'strip' ? 'strip' : 'stack', synthetic: true });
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
    // A long page that opens on a picture across the whole screen under the menu (a builder's hero banner) starts with it too.
    const banner = menu && draft.home.layout !== 'gallery' && homeDom.scrollHeight > vh * 1.4
      ? homeDom.nodes.find((n) => n.tag === 'img' && n.src && !n.src.startsWith('data:') && !n.hidden && !n.slide && !chrome.has(imageKey(n.src)) && n.rect.w >= vw * 0.95 && n.rect.h >= vh * 0.4 && n.rect.y < vh * 0.25) : null;
    const one = big || (hero.length === 1 ? hero[0] : null) || banner;
    if (one && menu && (homeDom.scrollHeight <= vh * 1.4 || one === banner || (one === big && one.rect.w >= vw * 0.95)) && draft.home.layout !== 'gallery') {
      draft.home.layout = 'hero';
      draft.home.site.cover = { kind: 'image', key: imageKey(one.src), src: one.src, width: one.natural?.w > 2 ? one.natural.w : Math.round(one.rect.w), height: one.natural?.h > 2 ? one.natural.h : Math.round(one.rect.h), alt: one.alt || '' };
      draft.home.heroWidth = Math.round((one.rect.w / vw) * 1000) / 1000;
      // A banner: cropped to the band it fills on the original, with the words set over it.
      if (one === banner || (homeDom.scrollHeight > vh * 1.4 && one.rect.w >= vw * 0.95)) draft.home.banner = Math.round((Math.min(one.rect.h, vh) / vw) * 1000) / 1000;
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

  // The plan: every page with where it is linked from, and the menu as written, for
  // the model to say what each page is (a body of work, a shop, a blog post, a course
  // for sale, a leftover copy) and whether the site shows it to visitors.
  {
    const menu = (homeDom.menu?.length ? homeDom.menu : (await readDom(path.join(crawlDir, (pages.find((p) => !p.synthetic) || {}).dir || home.dir, 'dom-desktop.json')).catch(() => ({}))).menu) || [];
    const menuIds = new Set(menu.map((m) => m.href && idForHref(m.href, site.origin)).filter(Boolean));
    const homeLinkIds = new Set(homeDom.nodes.filter((n) => n.href).map((n) => idForHref(n.href, site.origin)).filter(Boolean));
    const from = new Map();
    for (const p of pages) for (const id of new Set((p.links || []).map((l) => idForHref(l.href, site.origin)).filter((x) => x && x !== p.id))) (from.get(id) || from.set(id, []).get(id)).push(p.id);
    const navLike = new Set([...from].filter(([, v]) => pages.length >= 4 && v.length >= pages.length * 0.7).map(([k]) => k));
    await writeFile(path.join(extractDir, 'reach.json'), JSON.stringify({ menu: [...new Set([...menuIds, ...navLike])], home: [...homeLinkIds], homeMedia: pageContent(homeDom).media.map((m) => m.key) }));
    const real = pages.filter((p) => !p.synthetic);
    // A page the home page shows by name without linking it (some sites link only a caption, or
    // open their projects by script): its title, before the site's name, is one of the home page's texts.
    const squash = (s) => String(s || '').toLowerCase().replace(/[’']/g, '').replace(/\s+/g, ' ').trim();
    const homeTexts = new Set(homeDom.nodes.filter((n) => n.text && !n.hidden).map((n) => squash(n.text)));
    const namedOnHome = (p) => { const t = squash(String(p.title || '').split(/\s+[—–|-]\s+/)[0]); return t.length >= 3 && homeTexts.has(t) && t !== squash(homeDom.title); };
    const line = (p) => {
      const src = [menuIds.has(p.id) || navLike.has(p.id) ? 'menu' : null, homeLinkIds.has(p.id) ? 'home page' : null, ...(from.get(p.id) || []).filter((x) => !navLike.has(p.id)).slice(0, 4)].filter(Boolean);
      if (!src.length && namedOnHome(p)) src.push('not linked, but the home page shows its title');
      const words = p.texts.map((t) => t.text).join(' / ').replace(/\s+/g, ' ').slice(0, 180);
      return `- ${p.id} | ${decodeURI(new URL(p.url).pathname)} | title: ${JSON.stringify(p.title || '')}${p.heading ? ` | heading: ${JSON.stringify(p.heading)}` : ''} | ${p.media.filter((m) => m.kind === 'image').length} pictures${p.media.some((m) => m.kind !== 'image') ? `, ${p.media.filter((m) => m.kind !== 'image').length} videos` : ''} | linked from: ${src.length ? src.join(', ') : 'nothing (only in the sitemap)'} | words: ${JSON.stringify(words)}`;
    };
    const synth = pages.filter((p) => p.synthetic).map((p) => p.id);
    await writeFile(path.join(extractDir, 'plan.input.md'), [
      `Site: ${site.origin}`, `Home page title: ${homeDom.title}`, '',
      'The menu, as written in the page (indented entries sit inside a folder or dropdown; [hidden] entries show only on hover or click):',
      ...(menu.length ? menu.map((m) => `${'  '.repeat(Math.min(m.depth, 4))}- ${m.hidden ? '[hidden] ' : ''}${JSON.stringify(m.text)}${m.href ? ` -> ${m.href}` : ''}`) : ['(no menu could be read)']),
      '', `Words on the home page: ${JSON.stringify(homeDom.nodes.filter((n) => n.text && !n.hidden).map((n) => n.text).join(' / ').replace(/\s+/g, ' ').slice(0, 600))}`,
      ...(synth.length ? ['', `(The home page's own pictures are kept as: ${synth.join(', ')}. Do not list it.)`] : []),
      '', `Pages that were read (${real.length}): id | address | browser title | heading | pictures | linked from | first words`,
      ...real.map(line),
    ].join('\n'));
  }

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

const PLAN_SYSTEM = `You help import an artist's existing portfolio website into a new portfolio site. You read a summary of the site's pages and judge what each one is, from its address, title, words, number of pictures and what links to it.`;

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
const PLAN_ROLES = ['project', 'work', 'works-index', 'about', 'contact', 'cv', 'press', 'text', 'shop', 'blog', 'events', 'services', 'legal', 'placeholder', 'other'];
const PLAN_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['pages', 'notes'],
  properties: {
    pages: { type: 'array', description: 'Every page listed, once each.', items: { type: 'object', additionalProperties: false, required: ['id', 'role', 'portfolio', 'duplicateOf'], properties: {
      id: { type: 'string', description: 'The page id exactly as listed' },
      role: { type: 'string', enum: PLAN_ROLES, description: [
        'project: a body of the artist\'s own work (a series, a project, a body of paintings, a client project, a gallery of their work), including a "Portfolio" or "Work" page that shows the pictures themselves.',
        'work: the page of one single artwork (title, medium, size), usually reached from a gallery.',
        'works-index: a page that only lists other project pages, each picture or title linking to its own page.',
        'about / contact / cv / press: as named. text: any other page of words the artist would keep (statement, exhibitions list, teaching history).',
        'shop: a shop, store, cart, product or prints-for-sale page. blog: a blog, journal, news or articles index or post, a newsletter. events: event listings or a single event.',
        'services: selling something other than the artworks: courses, classes, workshops, tours, coaching, booking, commission request forms, design or web services for others, a podcast.',
        'legal: privacy, terms, imprint, shipping, returns. placeholder: builder template or demo content (lorem ipsum, "example project", "your title here"), an empty or test page. other: none of these.',
      ].join(' ') },
      portfolio: { type: 'boolean', description: 'True when visitors reach this page from the menu (folders and dropdowns included), from the home page, or from a works index the menu leads to, or when the home page shows its title. False for pages nothing visible links to (only in the sitemap), old or hidden copies, and drafts.' },
      duplicateOf: { type: 'string', description: 'When this page repeats another listed page (an older copy, "copy-of-…", "-1"/"-old" variants, the same artwork under a second address), that page\'s id; else empty.' },
    } } },
    notes: { type: 'string', description: 'Anything unclear, briefly.' },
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
  let cost = 0, failed = 0, firstError = null;
  const queue = [...inputs];
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (queue.length) {
      const f = queue.shift();
      const out = path.join(extractDir, f.replace('.input.md', '.output.json'));
      if (await exists(out)) continue;
      const isHome = f.startsWith('home');
      const isPlan = f.startsWith('plan');
      const body = await readFile(path.join(extractDir, f), 'utf8');
      const prompt = isPlan
        ? `Below is the menu of an artist's portfolio website and every page that was read from it. Say what each page is and whether the site shows it to visitors as part of the portfolio. The goal is to rebuild the artist's portfolio: their bodies of work, and their about, CV and contact pages.\n\n${body}`
        : isHome
        ? `Below is the text of a portfolio site's index page. Fill in the schema.\n\n${body}`
        : `Below are several work/project pages from one portfolio site. Return one entry per ### heading. If a page is clearly not a single work (for example an About page), still return it with what applies.\n\n${body}`;
      // One call that fails leaves its pages to the layout-only draft; the rest still count.
      try {
        const { data, costUsd } = await extractJson({ prompt, schema: isPlan ? PLAN_SCHEMA : isHome ? HOME_SCHEMA : BATCH_SCHEMA, system: isPlan ? PLAN_SYSTEM : SYSTEM, timeoutMs: 150000 });
        cost += costUsd;
        await writeFile(out, JSON.stringify(data, null, 1));
        console.log(`model: ${f} done`);
      } catch (e) {
        failed++; firstError ||= String(e.message).slice(0, 160);
        console.log(`model: ${f} failed (${String(e.message).slice(0, 80)}); draft kept for it`);
      }
    }
  }));
  console.log(`model: ${inputs.length} inputs, $${cost.toFixed(2)}`);
  // For the import's log: this stage's own output isn't shown there.
  await writeFile(path.join(extractDir, 'model-status.json'), JSON.stringify({ calls: inputs.length, failed, firstError }));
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
  // What the layout saw of the home page itself (a cover picture, a gallery) the model never sees.
  if (modelled) {
    home.layout ||= draft.home.layout;
    home.menuLinks ??= draft.home.menuLinks;
    if (draft.home.site.cover && !home.site.cover) { home.site.cover = draft.home.site.cover; home.site.enter ||= draft.home.site.enter; }
  }
  const pageById = new Map(pages.map((p) => [p.id, p]));
  // The model reads only the index page's words, so a home page that is one big
  // picture or a splash gives it little to list. When its list misses most of
  // what the layout found, the layout's list stands; its site details still count.
  if (modelled) {
    const drafted = draft.home.works.map((w) => w.id);
    const found = new Set(home.works.map((w) => w.id));
    if (drafted.length >= 2 && drafted.filter((id) => found.has(id)).length < drafted.length * 0.5) {
      console.log(`assemble: model listed ${home.works.length} of ${drafted.length} works; kept the layout's list`);
      home.works = draft.home.works;
      home.sections = home.sections?.length ? home.sections : draft.home.sections;
      home.skip = [...new Set([...(home.skip || []), ...(draft.home.skip || [])])];
    }
    // Text pages the layout found that the model left out are kept.
    const named = new Set([...home.pages.map((p) => p.id), ...home.works.map((w) => w.id)]);
    for (const p of draft.home.pages) if (!named.has(p.id) && p.blocks?.length) home.pages.push(p);
  }
  // The model reads only the index page's words. A "page" it names that holds a
  // gallery (a splash index linking to "Paintings", "Prints") is a body of work.
  if (modelled) {
    const pics = (id) => pages.find((p) => p.id === id)?.media.filter((m) => m.kind === 'image').length || 0;
    const listed = new Set(home.works.map((w) => w.id));
    home.pages = home.pages.filter((p) => {
      if (pics(p.id) < 3 || listed.has(p.id)) return true;
      const d = draft.home.works.find((w) => w.id === p.id);
      home.works.push({ id: p.id, title: d?.title && !/^\d{4}$/.test(d.title) ? d.title : p.title, year: d?.year || '', section: d?.section || '', tags: [] });
      return false;
    });
  }
  // A page the model named but left empty keeps the draft's words for it.
  if (modelled) for (const p of home.pages) if (!p.blocks?.length) {
    p.blocks = draft.home.pages.find((d) => d.id === p.id)?.blocks
      || (pageById.get(p.id)?.texts || []).filter((t) => t.text.trim().length > 1).map((t) => (t.href ? { type: 'links', items: [{ text: t.text.trim(), href: t.href }] } : { type: 'text', text: t.text }));
  }
  if (modelled) for (const w of [...draft.home.works].reverse()) if (pageById.get(w.id)?.synthetic && !home.works.some((x) => x.id === w.id)) home.works.unshift(w);
  const details = new Map(Object.entries(draft.works));
  for (const f of (await readdir(extractDir)).filter((f) => /^batch-.*\.output\.json$/.test(f))) {
    for (const w of (await readJson(path.join(extractDir, f))).works) details.set(w.id, w);
  }

  await mkdir(path.join(siteDir, 'content'), { recursive: true });
  const cacheDir = path.join(run, 'media-cache');
  if (!remoteMedia) await mkdir(cacheDir, { recursive: true });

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
      // A menu that numbers its works ("1", "2") leaves the title to the page itself.
      id, title: (/^\d{1,3}$/.test(base.title || '') && d.title && !/^\d{1,3}$/.test(d.title) ? d.title.replace(/^[<\[]|[>\]]$/g, '') : '') || base.title || d.title || page?.title || id, year: base.year || d.year || '', section: base.section || '', tags: base.tags || [],
      visible: true, text: d.text || [], details: d.details || [], cover, covers: coverSet, media, sourceUrl: page?.url,
      // Headed runs of pictures within the page, by position in `media`.
      ...(page?.groups ? { groups: page.groups.map((g) => ({ title: g.title, size: g.size || null, items: g.keys.map((k) => page.media.findIndex((m) => m.key === k)).filter((i) => i >= 0) })).filter((g) => g.items.length) } : {}),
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
  // A page passed over as an index, or as the index again, that shows pictures of its
  // own (not the covers of what it lists, not another work's) is a gallery: nothing is lost.
  {
    const used = new Set([...works.flatMap((w) => (pageById.get(w.id)?.media || []).map((m) => m.key)), ...Object.values(covers).flat().map((c) => c.key)]);
    for (const id of home.skip || []) {
      const p = pageById.get(id);
      if (!p || listed.has(id) || p.synthetic || id === 'home') continue;
      const own = p.media.filter((m) => !used.has(m.key));
      if (own.length < 4 || own.length < p.media.length * 0.5) continue;
      const d = draft.home.works.find((w) => w.id === id);
      addWork(id, { title: d?.title || p.heading || (p.title || '').split(/\s+[|–—·-]\s+/)[0].trim() });
      console.log(`assemble: kept ${id} (${own.length} pictures of its own) as a work`);
    }
  }
  // If the index accounts for only a sliver of the pages that hold pictures,
  // the site's navigation was not readable; show everything rather than an empty site.
  const shown = works.filter((w) => w.visible && w.media.length).length;
  // Never an empty site: with nothing on show, everything that holds pictures is shown.
  if (shown === 0 && !home.site.cover) for (const w of works) if (w.media.length) w.visible = true;
  if (unlisted.length >= 5 && (home.menuLinks ?? 0) < 2 && shown < 0.2 * works.filter((w) => w.media.length).length) for (const w of works) if (w.media.length) w.visible = true;

  // The plan: pages that are not the portfolio (shop, blog, courses for sale, events,
  // templates, leftover copies) are not imported; bodies of work the site shows are on
  // show, and those nothing links to are kept as hidden drafts.
  const dropped = [];
  const plan = await readJson(path.join(extractDir, 'plan.output.json')).catch(() => null);
  if (plan?.pages?.length) {
    const role = new Map(plan.pages.map((p) => [p.id, p]));
    const JUNK = new Set(['shop', 'blog', 'events', 'services', 'legal', 'placeholder']);
    const synthetic = (w) => !!pageById.get(w.id)?.synthetic;
    const isDup = (w) => { const d = role.get(w.id)?.duplicateOf; return !!d && d !== w.id && (works.some((o) => o.id === d) || home.pages.some((p) => p.id === d)); };
    const junk = (w) => !synthetic(w) && role.has(w.id) && (JUNK.has(role.get(w.id).role) || isDup(w));
    // (Never an empty import: when everything would go, the plan is set aside.)
    if (works.some((w) => w.media.length && !junk(w))) {
      for (let i = works.length - 1; i >= 0; i--) if (junk(works[i])) { dropped.push(works[i].id); works.splice(i, 1); }
      // About, CV, contact and press are pages of words, whatever pictures they carry.
      for (let i = works.length - 1; i >= 0; i--) {
        const w = works[i];
        if (synthetic(w) || !['about', 'contact', 'cv', 'press'].includes(role.get(w.id)?.role)) continue;
        works.splice(i, 1);
        const words = [...(w.text || []), ...(w.details || []).map((d) => `${d.label}: ${d.value}`)];
        if (words.length && !home.pages.some((p) => p.id === w.id)) home.pages.push({ id: w.id, title: w.title, blocks: words.map((t) => ({ type: 'text', text: t })) });
      }
      // The page of one artwork whose pictures a body of work already shows is part of it.
      const keysOf = (w) => new Set((pageById.get(w.id)?.media || []).map((m) => m.key));
      for (let i = works.length - 1; i >= 0; i--) {
        const w = works[i];
        if (role.get(w.id)?.role !== 'work') continue;
        const mine = keysOf(w);
        if (mine.size && works.some((o) => o !== w && role.get(o.id)?.role !== 'work' && [...mine].every((k) => keysOf(o).has(k)))) { dropped.push(w.id); works.splice(i, 1); }
      }
      // On show: what the site shows. (Only when the plan finds a portfolio at all.)
      // (The home page's own gallery counts: some sites show their work only there.)
      if (works.some((w) => (role.get(w.id)?.portfolio || synthetic(w)) && w.media.length)) {
        // (The page of a single artwork, reached only from its series, stays a draft: the series shows it.)
        const reach = await readJson(path.join(extractDir, 'reach.json')).catch(() => null);
        const direct = reach ? new Set([...reach.menu, ...reach.home]) : null;
        const others = works.filter((w) => (synthetic(w) || (role.get(w.id)?.portfolio && role.get(w.id)?.role !== 'work')) && w.media.length).length;
        for (const w of works) {
          const r = role.get(w.id);
          if (!r || synthetic(w)) continue;
          // (Only when a series on show already holds most of its pictures: else its page is where they are.)
          const mine = (pageById.get(w.id)?.media || []).map((m) => m.key);
          const shownElsewhere = mine.length && works.some((o) => o !== w && role.get(o.id)?.role !== 'work' && role.get(o.id)?.portfolio && mine.filter((k) => (pageById.get(o.id)?.media || []).some((m) => m.key === k)).length >= mine.length * 0.7);
          w.visible = !!r.portfolio && !(r.role === 'work' && direct && !direct.has(w.id) && others >= 2 && shownElsewhere);
        }
        // What a visitor can reach, following links from the home page and the menu. A body of work
        // only an unlinked archive page leads to is a draft. (Only when the links were read well
        // enough to reach some of the work, so a menu the crawl could not read hides nothing.)
        // What the home page itself shows is on show, whatever links to it: a hidden page holding
        // most of the home page's pictures (a Format site whose home is its first gallery) is that gallery.
        if (reach?.homeMedia?.length >= 4) {
          const hk = new Set(reach.homeMedia);
          for (const w of works) {
            if (w.visible !== false || synthetic(w) || JUNK.has(role.get(w.id)?.role)) continue;
            const keys = (pageById.get(w.id)?.media || []).map((m) => m.key);
            const both = keys.filter((k) => hk.has(k)).length;
            if (both >= 4 && both >= keys.length * 0.6 && both >= hk.size * 0.5) { w.visible = true; direct?.add(w.id); console.log(`assemble: ${w.id} holds the home page's own pictures: on show`); }
          }
        }
        if (reach) {
          const linksOf = new Map(pages.map((p) => [p.id, (p.links || []).map((l) => idForHref(l.href, origin)).filter(Boolean)]));
          // (The site's own pages of words, an Information page opened by a script, are on the site too.)
          const start = [...new Set([...direct, ...home.pages.map((p) => p.id)])];
          const seen = new Set(start), queue = [...start];
          while (queue.length) for (const id of linksOf.get(queue.shift()) || []) if (!seen.has(id)) { seen.add(id); queue.push(id); }
          const shownNow = works.filter((w) => w.visible !== false && w.media.length);
          const reachable = shownNow.filter((w) => synthetic(w) || seen.has(w.id));
          if (direct.size >= 2 && reachable.filter((w) => !synthetic(w)).length >= 1) {
            const cut = shownNow.filter((w) => !reachable.includes(w));
            for (const w of cut) w.visible = false;
            if (cut.length) console.log(`assemble: ${cut.length} works no link leads to are drafts (${cut.slice(0, 8).map((w) => w.id).join(', ')})`);
          }
        }
      }
    }
    // An about, CV, contact or press page that nothing else picked up is still the artist's page.
    for (const r of plan.pages) {
      if (!['about', 'contact', 'cv', 'press'].includes(r.role) || (r.duplicateOf && r.duplicateOf !== r.id)) continue;
      if (home.pages.some((p) => p.id === r.id) || works.some((w) => w.id === r.id)) continue;
      const pg = pageById.get(r.id);
      const d = details.get(r.id);
      const words = d?.text?.length ? [...d.text, ...(d.details || []).map((x) => `${x.label}: ${x.value}`)] : null;
      const blocks = words ? words.map((t) => ({ type: 'text', text: t })) : (pg?.texts || []).filter((t) => t.text.trim().length > 1).map((t) => (t.href ? { type: 'links', items: [{ text: t.text.trim(), href: t.href }] } : { type: 'text', text: t.text }));
      if (blocks.length) home.pages.push({ id: r.id, title: d?.title || pg?.heading || (pg?.title || '').split(/\s[–—|-]\s/)[0].trim() || r.id, blocks });
    }
    home.pages = home.pages.filter((p) => { const r = role.get(p.id); const d = r?.duplicateOf; if (r && (JUNK.has(r.role) || (d && d !== p.id && (home.pages.some((q) => q.id === d) || works.some((o) => o.id === d))))) { dropped.push(p.id); return false; } return true; });
  }
  // A page whose pictures are mostly the covers of other works, each linking on, is an index of
  // them ("Commercial Work", "Personal Work"), not a body of work: it becomes the section they sit in.
  {
    const owner = new Map();
    for (const [id, list] of Object.entries(covers || {})) for (const c of list) if (!owner.has(c.key)) owner.set(c.key, id);
    const ids = new Set(works.map((w) => w.id));
    home.sections ||= [];
    for (let i = works.length - 1; i >= 0; i--) {
      const w = works[i];
      const pg = pageById.get(w.id);
      if (!pg || pg.synthetic || pg.media.length < 4) continue;
      const listed = [...new Set(pg.media.map((m) => owner.get(m.key)).filter((o) => o && o !== w.id && ids.has(o)))];
      const coverShare = pg.media.filter((m) => owner.has(m.key) && owner.get(m.key) !== w.id).length / pg.media.length;
      // (A "more work" strip of three or four under a project does not make it an index; nor does a
      // gallery whose pictures open single-artwork pages kept as drafts: those pictures are the work.)
      const onShow = listed.filter((o) => works.find((x) => x.id === o)?.visible !== false);
      if (onShow.length < 3 || onShow.length < listed.length * 0.6 || coverShare < 0.4 || (listed.length < 8 && coverShare < 0.7)) continue;
      if (!home.sections.some((x) => x.id === w.id)) home.sections.push({ id: w.id, title: w.title });
      for (const o of listed) { const ow = works.find((x) => x.id === o); if (ow && !ow.section) ow.section = w.id; }
      works.splice(i, 1);
      console.log(`assemble: ${w.id} lists ${listed.length} works by their covers: a section, not a work`);
    }
  }
  // A title that reads as a sentence ("Made at the Women's Studio Workshop.", "To see the
  // collection") is a caption the model took for a name; the site's own link to the page names it.
  {
    const PAGER = /^(view|see|read|learn|enter|open|more|click|details|project|prev|previous|next|older|newer|back|forward|home|menu|ig|shop|buy)\b|[→←]/i;
    const named = new Map();
    for (const q of pages) for (const l of q.links || []) {
      const id = idForHref(l.href, origin);
      const t = (l.text || '').trim();
      if (id && id !== q.id && t.length >= 2 && t.length <= 40 && !PAGER.test(t) && !t.includes('\n') && !named.has(id)) named.set(id, t);
    }
    const wordy = (t) => t.length > 42 || /[.!?]$/.test(t) || /^(to|for|click|see|made|this|these|a|an|the following)\s/i.test(t) && t.split(/\s+/).length >= 5;
    for (const w of works) if (w.title && wordy(w.title) && named.has(w.id) && named.get(w.id).toLowerCase() !== w.title.toLowerCase()) w.title = named.get(w.id);
    // A date for a title ("2024", "2022 - ongoing") is the year: the page's own name is in its browser title.
    const DATE = /^\(?(19|20)\d{2}(\s*[–—-]\s*((19|20)?\d{2}|ongoing|present|now|today))?\)?$/i;
    for (const w of works) {
      if (!DATE.test((w.title || '').trim())) continue;
      const fromTitle = (pageById.get(w.id)?.title || '').split(/\s[–—|-]\s/)[0].trim();
      const name = fromTitle && !DATE.test(fromTitle) && fromTitle.length <= 70 ? fromTitle : named.get(w.id);
      if (name && !DATE.test(name)) { w.year ||= w.title.trim(); w.title = name; }
    }
    // One title on several works ("Portfolio of Bay Area-based Product Designer") is the site's, not theirs:
    // each takes the link that leads to it, else a name made from its address ("other-work-digital" → "Digital").
    const count = new Map();
    for (const w of works) if (w.title) count.set(w.title.trim().toLowerCase(), (count.get(w.title.trim().toLowerCase()) || 0) + 1);
    const fromId = (id) => { const parts = id.replace(/\d+$/, '').split('-').filter(Boolean); const tail = parts.slice(-Math.min(2, parts.length)).filter((x) => !/^(work|works|other|page|gallery|copy)$/i.test(x)); const t = (tail.length ? tail : parts).join(' '); return t.charAt(0).toUpperCase() + t.slice(1); };
    for (const w of works) {
      if (!w.title || count.get(w.title.trim().toLowerCase()) < 2 || w.synthetic) continue;
      const linkName = named.get(w.id);
      w.title = linkName && count.get(linkName.toLowerCase()) == null ? linkName : fromId(w.id);
    }
  }
  // A page kept as a body of work is not also a section of others (a project page with a
  // "more work" strip is not an index); its works go back to no section.
  if (home.sections?.length) {
    const workIds = new Set(works.map((w) => w.id));
    const gone = new Set(home.sections.filter((x) => workIds.has(x.id)).map((x) => x.id));
    if (gone.size) {
      home.sections = home.sections.filter((x) => !gone.has(x.id));
      for (const w of works) if (gone.has(w.section)) w.section = '';
    }
  }
  // The home page's own words are its introduction, not a page called Home.
  home.pages = home.pages.filter((p) => !/^(home|index|homepage)$/i.test(p.id));
  // A "page" the model made of a part of the home page (a cookie notice, a banner, a welcome
  // line, a panel of project links) has no address of its own; only an about, contact or CV keeps one.
  home.pages = home.pages.filter((p) => {
    if (pageById.has(p.id) && !pageById.get(p.id).synthetic) return true;
    const keep = /about|bio|contact|info|cv|resume|statement|press|exhibition|news|clients|teaching/i.test(`${p.id} ${p.title}`) && !/cookie|banner|caption|welcome|panel/i.test(`${p.id} ${p.title}`);
    if (!keep) { dropped.push(p.id); console.log(`assemble: left out "${p.title}", a part of the home page, not a page`); }
    return keep;
  });
  if (plan?.pages?.length) {
    console.log(`assemble: plan dropped ${dropped.length} pages (${dropped.slice(0, 12).join(', ')}${dropped.length > 12 ? ', …' : ''})`);
  }

  let done = 0;
  const queue = [...jobs];
  await Promise.all(Array.from({ length: 8 }, async () => {
    while (queue.length) { await queue.shift()(); if (++done % 100 === 0) console.log(`assemble: media ${done}/${jobs.length}`); }
  }));
  const missing = works.flatMap((w) => [...w.covers, ...w.media]).filter((m) => m?.missing).length;

  // Pages of words that other pages link to (a CV in the header) are pages, even when the index never names them.
  {
    const named = new Set([...home.pages.map((p) => p.id), ...works.map((w) => w.id), ...(home.skip || []), ...dropped]);
    const inbound = new Map();
    for (const p of pages) for (const id of new Set((p.links || []).map((l) => idForHref(l.href, origin)).filter((id) => id && id !== p.id))) inbound.set(id, (inbound.get(id) || 0) + 1);
    for (const p of pages) {
      if (named.has(p.id) || p.media.length || p.synthetic || (inbound.get(p.id) || 0) < 2) continue;
      // (Not a page the plan judged a shop, a booking list, a blog or a placeholder.)
      if (['shop', 'blog', 'events', 'services', 'legal', 'placeholder'].includes(plan?.pages?.find((x) => x.id === p.id)?.role)) continue;
      const words = p.texts.filter((t) => !t.href || /^https?:|^mailto:/.test(t.href));
      if (words.reduce((n, t) => n + t.text.length, 0) < 200) continue;
      // Builder template filler ("Blog Post Title One", "It all begins with an idea") is no one's page.
      if (/blog post title|lorem ipsum|it all begins with an idea|sample page|hello world/i.test(`${p.title} ${words.slice(0, 3).map((t) => t.text).join(' ')}`)) continue;
      // The browser title names the page ("CV — Name"); the largest text can be a menu label.
      const title = (p.title?.split(/\s+[|–—·]\s+|\s+-\s+/)[0] || '').replace(/\s+\d+$/, '').trim() || p.heading || p.id;
      if (home.pages.some((q) => (q.title || '').toLowerCase() === title.toLowerCase())) continue;
      named.add(p.id);
      home.pages.push({ id: p.id, title, blocks: words.map((t) => (t.href ? { type: 'links', items: [{ text: t.text.trim(), href: t.href }] } : { type: 'text', text: t.text })) });
    }
  }
  const content = {
    site: { title: home.site.title, ownerName: home.site.ownerName, favicon: home.site.favicon || undefined, description: '', lang: home.site.lang || 'en', intro: home.site.intro, email: home.site.email, links: home.site.links, footer: home.site.footer, layout: home.layout || undefined,
      ...(home.site.cover ? { cover: mediaFor('site', home.site.cover, 'cover'), enter: home.site.enter || undefined } : {}) },
    sections: home.sections, works, pages: home.pages, ...(dropped.length ? { dropped } : {}),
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
