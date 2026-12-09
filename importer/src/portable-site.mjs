// The imported site in Portable's own format. This is the contract with
// portable-web: works and the site design follow the mobile app's model
// (mobile/src/data/types.ts and design.ts), plus what builder portfolios have
// that the app does not yet: sections, projects, text pages and links.
//
// Every import passes through `normalizeSite` before it is saved, so the apps
// can trust the shape whatever the reader or the model produced.

/**
 * @typedef {{ id: string, uri: string, width: number, height: number }} Photo
 * @typedef {{ title: boolean, year: boolean, size: boolean, material: boolean }} Shown
 *
 * One picture (or video) and its details, as in the app. `project` says which
 * project it belongs to; null for work shown on its own.
 * @typedef {{
 *   id: string, createdAt: string, photo: Photo,
 *   kind: 'image' | 'video' | 'embed', src?: string,
 *   title: string, year: string, size: string, material: string,
 *   caption: string,
 *   shown: Shown, onSite: boolean, hidden?: boolean, featured?: boolean,
 *   project: string | null,
 * }} Work
 *
 * A group of works with its own page on the original site: a series, an
 * exhibition, a commission. `works` is their order on that page.
 * @typedef {{
 *   id: string, title: string, year: string, section: string | null,
 *   statement: string[], statementHtml?: string[], details: { label: string, value: string }[],
 *   cover: string | null, works: string[], hidden: boolean, sourceUrl: string,
 *   links?: { text: string, href: string }[],
 * }} Project
 *
 * A category in the original menu or filters ("Painting", "Print").
 * @typedef {{ id: string, title: string }} Section
 *
 * About, CV, Contact and the like. A text block keeps its words in `text`
 * (plain, for anything that only reads words) and, when the original set some
 * of them in bold, italics or as links, the same words as `html`: only <b>,
 * <i>, <br> and <a href> (to the web, an address, or a path on the site), see
 * cleanHtml. A picture on the page is an image block, copied into media/.
 * @typedef {{
 *   type: 'heading' | 'text' | 'list' | 'links' | 'image',
 *   text?: string, html?: string, title?: string,
 *   items?: { text: string, href?: string, note?: string }[],
 *   uri?: string, width?: number, height?: number, alt?: string, caption?: string,
 * }} Block
 * `sourceUrl` is the page's address on the original site.
 * @typedef {{ id: string, title: string, blocks: Block[], sourceUrl: string }} Page
 *
 * The original's menu, entry by entry in its order. `kind` says where an entry
 * goes: home, a project, a text page, a section of the index, a link off the
 * site (`href`), or a label with no link of its own that heads a folder
 * (`children`, one level deep: "Galleries" over its projects).
 * @typedef {{ label: string, kind: 'home' | 'project' | 'page' | 'section' | 'link' | 'label', id?: string, href?: string, children?: MenuItem[] }} MenuItem
 *
 * The look of the artist's previous site, measured on import, so their work can
 * be drawn the way they had it. Kept apart from the work: the same site can be
 * drawn with this look or with Portable's own (`site.design`).
 *   tokens  CSS custom properties: colours, fonts, sizes, spacing, columns
 *   fonts   per role, the font the original used and the free one standing in for it
 *   layout  the choices that are not numbers:
 *     nav       placement top|side, align split|left|center, style plain|chips,
 *               listWorks (the menu names each project), group (projects listed under their section)
 *     logo      a picture standing in for the name (uri into media/, or a URL)
 *     home      grid (cells linking to projects) | gallery (one project's pictures are the home page)
 *               | cover (one picture leads, `cover` names the work)
 *     homeProject  the project shown when home is gallery (mirror: the home page is that project's own page)
 *     grid      kind even|masonry, caption below|over|hover|none
 *     project   text above|below|left|right, align left|center, open page|panel (over the index),
 *               media stack (one under another) | strip (a row that scrolls sideways) | slideshow (one at a time)
 *     intro     plain | statement (large type) | none (the home page has no introduction)
 * @typedef {{
 *   version: 1,
 *   tokens: Record<string, string | number>,
 *   fonts: Record<string, { original: string, used: string, substituted: boolean }>,
 *   layout: {
 *     nav: { placement: 'top' | 'side', align: 'split' | 'left' | 'center', style: 'plain' | 'chips', listWorks: boolean, group: boolean },
 *     logo: { uri: string, width: number, height: number, alt: string } | null,
 *     home: 'grid' | 'gallery' | 'cover', homeProject: string | null, mirror: boolean, homeMedia: 'strip' | 'slideshow' | null, cover: string | null,
 *     grid: { kind: 'even' | 'masonry', caption: 'below' | 'over' | 'hover' | 'none', place: { [projectOrWorkId]: column } },
 *     project: { text: 'above' | 'below' | 'left' | 'right', title: boolean, titles: { [id]: boolean }, pager: boolean, align: 'left' | 'center', open: 'page' | 'panel', media: 'stack' | 'strip' | 'slideshow' },
 *     intro: 'plain' | 'statement' | 'none',
 *   },
 * }} Look
 *
 * @typedef {{
 *   version: 1,
 *   source: { url: string, typed?: string, importedAt: string, seconds: number },
 *   account: { name: string, bio: string, location?: string, footer?: string },
 *   site: { design: object, look: Look | null, order: string[] | null },
 *   sections: Section[], projects: Project[], works: Work[], pages: Page[],
 *   links: { email: string, other: { label: string, href: string }[] },
 *   home: string[],
 *   homeSections: Block[],
 *   menu: MenuItem[],
 *   labels: Record<string, string>,
 *   notes: string[],
 * }} PortableSite
 *
 * `source.url` is the address the import actually reached (www. or not, after
 * redirects); `source.typed` what the artist typed, when different.
 * `homeSections` are the home page's own words and pictures in order (a
 * headline, an introduction, "Behind the canvas"), not the works.
 * `labels` are the fixed words the site shows around the work, by key:
 * previous, next, back, close, share, footer, and other short lines every page
 * repeats (keyed by their words), so a theme never has to hold them.
 *
 * `site.order` lists project ids and loose work ids in the order the original
 * showed them on its index; `home` is the same list (kept apart so the apps
 * can let the artist reorder without losing where things came from).
 */

export const PALETTES = ['paper', 'white', 'stone', 'warm', 'ink'];
export const HEADING_FONTS = ['sans', 'serif', 'mono'];
export const BODY_FONTS = ['sans', 'serif'];
export const TEXT_SIZES = ['small', 'regular', 'large'];
export const IMAGE_SIZES = ['small', 'medium', 'large', 'full'];
export const ASPECTS = ['original', 'square', 'portrait', 'landscape'];
export const MARGINS = ['tight', 'regular', 'roomy'];
export const ALIGNS = ['left', 'center'];
export const CAPTIONS = ['full', 'title', 'none'];
export const FRAMES = ['none', 'hairline', 'mat'];
export const NAVS = ['top', 'stacked', 'hidden'];
export const BIO_POSITIONS = ['top', 'bottom', 'hidden'];

// Kept identical to portable-web's DEFAULT_DESIGN.
export const DEFAULT_DESIGN = {
  palette: 'paper', headingFont: 'sans', bodyFont: 'sans', textSize: 'regular',
  phoneColumns: 1, desktopColumns: 2, imageSize: 'medium', aspect: 'original',
  gap: 1, margin: 'regular', align: 'center', captions: 'full', captionAlign: 'left',
  frame: 'none', nav: 'stacked', bioPosition: 'top', bio: '', showName: false,
};

export const PALETTE_COLORS = {
  paper: '#FAFAF7', white: '#FFFFFF', stone: '#ECEAE4', warm: '#F5EFE5', ink: '#151514',
};

export const ALL_SHOWN = { title: true, year: true, size: true, material: true };

const oneOf = (list, v, fallback) => (list.includes(v) ? v : fallback);
const clampInt = (v, lo, hi, fallback) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : fallback);
export const cleanText = (s, max) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const cleanPara = (s, max) => String(s ?? '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, max);

/** Same rules as portable-web's normalizeDesign. */
export function normalizeDesign(d = {}, base = DEFAULT_DESIGN) {
  const out = {
    palette: oneOf(PALETTES, d.palette, base.palette),
    headingFont: oneOf(HEADING_FONTS, d.headingFont, base.headingFont),
    bodyFont: oneOf(BODY_FONTS, d.bodyFont, base.bodyFont),
    textSize: oneOf(TEXT_SIZES, d.textSize, base.textSize),
    phoneColumns: clampInt(d.phoneColumns, 1, 2, base.phoneColumns),
    desktopColumns: clampInt(d.desktopColumns, 2, 4, base.desktopColumns),
    imageSize: oneOf(IMAGE_SIZES, d.imageSize, base.imageSize),
    aspect: oneOf(ASPECTS, d.aspect, base.aspect),
    gap: clampInt(d.gap, 0, 3, base.gap),
    margin: oneOf(MARGINS, d.margin, base.margin),
    align: oneOf(ALIGNS, d.align, base.align),
    captions: oneOf(CAPTIONS, d.captions, base.captions),
    captionAlign: oneOf(ALIGNS, d.captionAlign, base.captionAlign),
    frame: oneOf(FRAMES, d.frame, base.frame),
    nav: oneOf(NAVS, d.nav, base.nav),
    bioPosition: oneOf(BIO_POSITIONS, d.bioPosition, base.bioPosition),
    bio: typeof d.bio === 'string' ? cleanText(d.bio, 400) : base.bio,
    showName: typeof d.showName === 'boolean' ? d.showName : base.showName,
  };
  if (out.phoneColumns > 1 && out.imageSize === 'full') out.imageSize = 'large';
  if (out.phoneColumns > 1 && out.captionAlign === 'center' && out.align === 'left') out.captionAlign = 'left';
  if (out.frame === 'mat' && out.gap === 0) out.gap = 1;
  return out;
}

/** Checks a look: known choices only, and token values that cannot break out of a CSS declaration. */
/**
 * Checks a look: known choices only, links only to things that exist, and
 * values that cannot break out of a CSS declaration.
 * @param {object} l
 * @param {{ projects?: Set<string>, works?: Set<string>, pages?: Set<string>, sections?: Set<string> }} ids
 */
export function normalizeLook(l, ids = {}) {
  if (!l || typeof l !== 'object') return null;
  const { projects = new Set(), works = new Set(), pages = new Set(), sections = new Set() } = ids;
  const safe = (v, max = 300) => (typeof v === 'string' && v.length <= max && !/[;{}<>\\]|url\(|expression/i.test(v) ? v.trim() : null);
  const tokens = {};
  for (const [k, v] of Object.entries(l.tokens || {})) {
    if (!/^--[a-z0-9-]{1,40}$/.test(k)) continue;
    if (typeof v === 'number' && Number.isFinite(v)) tokens[k] = v;
    else if (safe(v) != null) tokens[k] = safe(v);
  }
  const fonts = {};
  for (const [role, f] of Object.entries(l.fonts || {})) {
    if (/^[a-z]{1,12}$/.test(role) && f?.used) fonts[role] = { original: cleanText(f.original, 80), used: cleanText(f.used, 80).replace(/[^\p{L}\p{N} -]/gu, ''), substituted: !!f.substituted };
  }
  const picture = (p) => (p?.uri && (/^media\/[\w.-]+$/.test(p.uri) || /^https:\/\//.test(p.uri))
    ? { uri: p.uri, width: clampInt(p.width, 1, 6000, 160), height: clampInt(p.height, 1, 6000, 40), alt: cleanText(p.alt, 120) } : null);
  // A link: to something in the import, the home page, the index, a section, an address, or a control.
  const ACTIONS = /^(view:(grid|list)|cols:[1-6])$/;
  const target = (t) => {
    if (t == null) return null;
    switch (t.to) {
      case 'home': case 'index': return { to: t.to };
      case 'project': return projects.has(t.id) ? { to: 'project', id: t.id } : undefined;
      case 'work': return works.has(t.id) ? { to: 'work', id: t.id } : undefined;
      case 'page': return pages.has(t.id) ? { to: 'page', id: t.id } : undefined;
      case 'section': return sections.has(t.id) ? { to: 'section', id: t.id } : undefined;
      case 'url': return /^(https?:|mailto:|tel:)/.test(t.href || '') && t.href.length <= 500 ? { to: 'url', href: t.href } : undefined;
      case 'action': return ACTIONS.test(t.action || '') ? { to: 'action', action: t.action } : undefined;
      default: return undefined;
    }
  };
  const share = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(1.5, Math.max(-0.5, Math.round(v * 10000) / 10000)) : 0);
  const L = l.layout || {}, nav = L.nav || {}, grid = L.grid || {}, pr = L.project || {};
  const logo = picture(L.logo);
  const homeProject = projects.has(L.homeProject) ? L.homeProject : null;
  const cover = works.has(L.cover) ? L.cover : null;
  const menu = [];
  for (const m of Array.isArray(L.menu) ? L.menu : []) {
    const t = target(m?.target);
    if (t === undefined) continue;
    menu.push({ label: cleanText(m.label, 60), target: t, ...(m.level ? { level: 1 } : {}), ...(m.tucked ? { tucked: true } : {}), ...(m.gap ? { gap: true } : {}), ...(m.active ? { active: true } : {}), ...(picture(m.image) ? { image: picture(m.image) } : {}) });
  }
  let stage = null;
  if (L.stage && Array.isArray(L.stage.items)) {
    const items = [];
    for (const it of L.stage.items.slice(0, 40)) {
      const t = target(it?.target);
      if (t === undefined) continue;
      const at = { x: share(it.x), y: share(it.y), w: share(it.w), h: share(it.h) };
      if (it.kind === 'image' && picture(it.image)) items.push({ kind: 'image', image: picture(it.image), target: t, ...at });
      else if (it.kind === 'text' && it.text) {
        const st = it.style || {};
        items.push({ kind: 'text', text: cleanText(it.text, 200), target: t, ...at,
          style: { size: clampInt(st.size, 6, 200, 16), color: safe(st.color, 60), background: safe(st.background, 60), align: oneOf(['left', 'center', 'right'], st.align, 'left'),
            font: safe(st.font, 160), weight: /^[1-9]00$/.test(String(st.weight)) ? String(st.weight) : null, border: safe(st.border, 60), radius: safe(st.radius, 20) } });
      }
    }
    if (items.length >= 2) stage = { background: picture(L.stage.background), items };
  }
  const arrange = {};
  for (const [id, a] of Object.entries(L.arrange || {})) if (works.has(id) && a?.span > 0 && a.span <= 1) arrange[id] = { span: Math.round(a.span * 1000) / 1000, ...(a.row ? { row: true } : {}) };
  return {
    version: 1, tokens, fonts,
    layout: {
      nav: { placement: oneOf(['top', 'side'], nav.placement, 'top'), align: oneOf(['split', 'left', 'center', 'middle'], nav.align, 'split'), style: oneOf(['plain', 'chips'], nav.style, 'plain'), listWorks: !!nav.listWorks, group: !!nav.group },
      logo,
      menu: menu.length >= 1 ? menu : null,
      home: stage && L.home === 'stage' ? 'stage' : homeProject && L.home === 'gallery' ? 'gallery' : cover && L.home === 'cover' ? 'cover' : 'grid',
      stage: L.home === 'stage' ? stage : null, homeProject, mirror: !!L.mirror && homeProject != null && L.home === 'gallery',
      homeMedia: homeProject && L.home === 'gallery' && !L.mirror && ['strip', 'slideshow'].includes(L.homeMedia) ? L.homeMedia : null, cover,
      grid: { kind: oneOf(['even', 'masonry'], grid.kind, 'even'), caption: oneOf(['below', 'over', 'hover', 'none'], grid.caption, 'below'),
        place: grid.kind === 'masonry' && grid.place && typeof grid.place === 'object' ? Object.fromEntries(Object.entries(grid.place).filter(([id, c]) => (projects.has(id) || works.has(id)) && Number.isInteger(c) && c >= 0 && c < 8)) : {} },
      project: { text: oneOf(['above', 'below', 'left', 'right'], pr.text, 'above'), title: pr.title !== false, titles: Object.fromEntries(Object.entries(pr.titles && typeof pr.titles === 'object' ? pr.titles : {}).filter(([id]) => projects.has(id) || works.has(id)).map(([id, t]) => [id, !!t])), pager: pr.pager !== false, align: oneOf(['left', 'center'], pr.align, 'left'), open: oneOf(['page', 'panel'], pr.open, 'page'), media: oneOf(['stack', 'strip', 'slideshow'], pr.media, 'stack') },
      arrange,
      intro: oneOf(['plain', 'statement', 'none'], L.intro, 'plain'),
    },
  };
}

// A picture is one of the site's own copied files, or a picture on the web.
const SAFE_URI = /^(media\/[\w.-]+|https:\/\/[^\s"'<>]+)$/;
const SAFE_HREF = /^(https?:|mailto:|tel:)/i;

// A link inside text: to the web, an address, or a path on the site itself.
const SAFE_LINK = (h) => typeof h === 'string' && h.length <= 500 && (SAFE_HREF.test(h) || /^\/(?!\/)[^\s"'<>]*$/.test(h));
const escText = (t) => t.replace(/&(?!(#\d{1,6}|#x[0-9a-f]{1,6}|[a-z]{2,10});)/gi, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * Words with some of them in bold, italics or links: only <b>, <i>, <br> and
 * <a href> survive (<strong> and <em> become <b> and <i>), every tag is closed,
 * and a link can only go to the web, an address, or a path on the site.
 */
export function cleanHtml(s, max = 12000) {
  const src = String(s ?? '').slice(0, max);
  let out = '';
  const open = [];
  const MAP = { b: 'b', strong: 'b', i: 'i', em: 'i', a: 'a' };
  for (const m of src.matchAll(/<\s*(\/?)\s*([a-z0-9]+)([^>]*)>|([^<]+)|(<)/gi)) {
    if (m[4] != null) { out += escText(m[4]); continue; }
    if (m[5] != null) { out += '&lt;'; continue; }
    const tag = m[2].toLowerCase();
    if (tag === 'br') { out += '<br>'; continue; }
    const t = MAP[tag];
    if (!t) continue;
    if (m[1]) {
      const at = open.lastIndexOf(t);
      if (at < 0) continue;
      while (open.length > at) out += `</${open.pop()}>`;
      continue;
    }
    if (open.length >= 6) continue;
    if (t === 'a') {
      const href = (m[3].match(/href\s*=\s*"([^"]*)"/i) || m[3].match(/href\s*=\s*'([^']*)'/i) || [])[1]?.replace(/&amp;/g, '&');
      if (!SAFE_LINK(href) || open.includes('a')) continue;
      out += `<a href="${escText(href)}">`;
    } else out += `<${t}>`;
    open.push(t);
  }
  while (open.length) out += `</${open.pop()}>`;
  return out.trim();
}

/** A text page's blocks: known kinds only, and links that can only go somewhere real. */
export function normalizeBlocks(blocks) {
  const out = [];
  for (const b of Array.isArray(blocks) ? blocks.slice(0, 400) : []) {
    if (b?.type === 'heading' || b?.type === 'text') {
      const text = b.type === 'heading' ? cleanText(b.text, 200) : cleanPara(b.text, 8000);
      // (Formatting only where it adds something: html that says no more than the words is left out.)
      const html = b.html ? cleanHtml(b.html) : '';
      if (text) out.push({ type: b.type, text, ...(html && /<(b|i|a)\b/.test(html) ? { html } : {}) });
    } else if (b?.type === 'list' || b?.type === 'links') {
      const items = (Array.isArray(b.items) ? b.items.slice(0, 500) : [])
        .map((it) => ({ text: cleanText(it?.text, 500), ...(SAFE_LINK(it?.href) ? { href: it.href } : {}), ...(it?.note ? { note: cleanText(it.note, 200) } : {}) }))
        .filter((it) => it.text);
      if (items.length) out.push({ type: b.type, ...(b.title ? { title: cleanText(b.title, 120) } : {}), items });
    } else if (b?.type === 'image' && SAFE_URI.test(b.uri || '')) {
      out.push({ type: 'image', uri: b.uri, width: clampInt(b.width, 1, 10000, 0), height: clampInt(b.height, 1, 10000, 0), alt: cleanText(b.alt, 200), caption: cleanPara(b.caption, 1000) });
    }
  }
  return out;
}

/** The original's menu: entries that go somewhere that exists, folders one level deep. */
export function normalizeMenu(list, ids = {}, depth = 0) {
  const { projects = new Set(), pages = new Set(), sections = new Set() } = ids;
  const out = [];
  for (const m of Array.isArray(list) ? list.slice(0, 60) : []) {
    const label = cleanText(m?.label, 60);
    if (!label) continue;
    const children = depth === 0 && Array.isArray(m.children) ? normalizeMenu(m.children, ids, 1) : [];
    let it = null;
    switch (m.kind) {
      case 'home': it = { label, kind: 'home' }; break;
      case 'project': if (projects.has(m.id)) it = { label, kind: 'project', id: m.id }; break;
      case 'page': if (pages.has(m.id)) it = { label, kind: 'page', id: m.id }; break;
      case 'section': if (sections.has(m.id)) it = { label, kind: 'section', id: m.id }; break;
      case 'link': if (SAFE_HREF.test(m.href || '') && m.href.length <= 500) it = { label, kind: 'link', href: m.href }; break;
      case 'label': if (children.length || depth === 0) it = { label, kind: 'label' }; break;
      default: break;
    }
    if (!it) continue;
    if (children.length) it.children = children;
    out.push(it);
  }
  return out;
}

/** Fixed words by key ("next", "footer", "late-evening-of-the-eighth"). */
export function normalizeLabels(l) {
  const out = {};
  for (const [k, v] of Object.entries(l && typeof l === 'object' ? l : {}).slice(0, 60)) {
    const text = cleanPara(v, 300);
    if (/^[a-z0-9][a-z0-9-]{0,39}$/.test(k) && text) out[k] = text;
  }
  return out;
}

/**
 * Checks and tidies a whole import. Drops references to things that do not
 * exist, so the apps never meet a dangling id.
 * @returns {PortableSite}
 */
export function normalizeSite(s) {
  const sections = (s.sections || []).filter((x) => x?.id && x.title).map((x) => ({ id: String(x.id), title: cleanText(x.title, 60) }));
  const sectionIds = new Set(sections.map((x) => x.id));
  const workIds = new Set();
  const works = [];
  for (const w of s.works || []) {
    if (!w?.id || workIds.has(w.id) || !SAFE_URI.test(w.photo?.uri || '')) continue;
    workIds.add(w.id);
    works.push({
      id: String(w.id), createdAt: w.createdAt || new Date().toISOString(),
      photo: { id: w.photo.id || `photo_${w.id}`, uri: w.photo.uri, width: Math.round(w.photo.width) || 0, height: Math.round(w.photo.height) || 0 },
      kind: oneOf(['image', 'video', 'embed'], w.kind, 'image'), ...(/^https:\/\/[^\s"'<>]+$/.test(w.src || '') || SAFE_URI.test(w.src || '') ? { src: w.src } : {}),
      title: cleanText(w.title, 80), year: cleanText(w.year, 12), size: cleanText(w.size, 40), material: cleanText(w.material, 60),
      caption: cleanPara(w.caption, 1500),
      shown: { ...ALL_SHOWN, ...(w.shown || {}) }, onSite: w.onSite !== false,
      ...(w.hidden ? { hidden: true } : {}), ...(w.featured ? { featured: true } : {}),
      project: w.project || null,
    });
  }
  const projectIds = new Set();
  const projects = [];
  for (const p of s.projects || []) {
    if (!p?.id || projectIds.has(p.id)) continue;
    const list = (p.works || []).filter((id) => workIds.has(id));
    projectIds.add(p.id);
    projects.push({
      id: String(p.id), title: cleanText(p.title, 120) || 'Untitled', year: cleanText(p.year, 20),
      section: sectionIds.has(p.section) ? p.section : null,
      statement: (p.statement || []).map((t) => cleanPara(t, 4000)).filter(Boolean),
      // (The same paragraphs with their links and emphasis, '' where there is none; see cleanHtml.)
      ...(Array.isArray(p.statementHtml) && p.statementHtml.some(Boolean) ? { statementHtml: (p.statement || []).filter((t) => cleanPara(t, 4000)).map((t, i) => { const h = cleanHtml(p.statementHtml[(p.statement || []).indexOf(t)] || ''); return /<(b|i|a)\b/.test(h) ? h : ''; }) } : {}),
      details: (p.details || []).filter((d) => d?.label && d?.value).map((d) => ({ label: cleanText(d.label, 60), value: cleanText(d.value, 300) })),
      cover: list.includes(p.cover) ? p.cover : list[0] || null,
      works: list,
      ...(Array.isArray(p.groups) && p.groups.length >= 2 ? { groups: p.groups.map((g) => ({ title: cleanText(g.title, 80), works: (g.works || []).filter((id) => list.includes(id)) })).filter((g) => g.works.length) } : {}),
      hidden: !!p.hidden, sourceUrl: p.sourceUrl || '',
      ...(Array.isArray(p.links) && p.links.length ? { links: p.links.filter((l) => /^(https?:|mailto:)/.test(l?.href || '') && l.href.length <= 500 && cleanText(l.text, 120)).slice(0, 20).map((l) => ({ text: cleanText(l.text, 120), href: l.href })) } : {}),
    });
  }
  for (const w of works) if (w.project && !projectIds.has(w.project)) w.project = null;
  const known = (id) => projectIds.has(id) || workIds.has(id);
  const home = [...new Set((s.home || []).filter(known))];
  const order = s.site?.order ? [...new Set(s.site.order.filter(known))] : null;
  const pages = (s.pages || []).filter((p) => p?.id).map((p) => ({ id: String(p.id), title: cleanText(p.title, 60) || 'About', blocks: normalizeBlocks(p.blocks), sourceUrl: /^https?:\/\//.test(p.sourceUrl || '') ? String(p.sourceUrl).slice(0, 500) : '' })).filter((p) => p.blocks.length);
  const pageIds = new Set(pages.map((p) => p.id));
  const look = normalizeLook(s.site?.look, { projects: projectIds, works: workIds, pages: pageIds, sections: sectionIds });
  return {
    version: 1,
    source: { url: s.source?.url || '', ...(s.source?.typed && s.source.typed !== s.source.url ? { typed: String(s.source.typed).slice(0, 500) } : {}), importedAt: s.source?.importedAt || new Date().toISOString(), seconds: s.source?.seconds || 0 },
    account: { name: cleanText(s.account?.name, 80), bio: cleanPara(s.account?.bio, 2000),
      ...(cleanText(s.account?.location, 120) ? { location: cleanText(s.account.location, 120) } : {}), ...(cleanPara(s.account?.footer, 500) ? { footer: cleanPara(s.account.footer, 500) } : {}) },
    site: { design: normalizeDesign(s.site?.design || {}), look, order },
    sections, projects, works,
    pages,
    links: { email: cleanText(s.links?.email, 120), other: (s.links?.other || []).filter((l) => /^https?:/.test(l?.href || '')).map((l) => ({ label: cleanText(l.label, 40), href: l.href })) },
    home,
    homeSections: normalizeBlocks(s.homeSections),
    menu: normalizeMenu(s.menu, { projects: projectIds, pages: pageIds, sections: sectionIds }),
    labels: normalizeLabels(s.labels),
    notes: (s.notes || []).map((n) => cleanText(n, 400)).filter(Boolean),
  };
}
