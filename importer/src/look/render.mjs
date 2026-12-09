// Draws an imported site (Portable's format) in the look of the artist's old
// site: `site.site.look`. One page for the home page, the index of work, each
// project, each work shown on its own, and each text page. Plain HTML and CSS
// (with a few lines of script for filters and view switches), so the same rules
// can move into portable-web.
//
//   node src/look/render.mjs <portable dir> [--out <dir>]
//   (default out: <portable dir>/look, pictures read from ../media)

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const SYSTEM_FONTS = /^(system-ui|-apple-system|helvetica( neue)?|arial|times( new roman)?|georgia|courier( new)?|menlo|monaco|ui-\w+|sans-serif|serif|monospace|verdana)$/i;

// Small glyphs for links drawn as icons on the original (a label with no letters).
const glyph = (inner) => `<svg viewBox="0 0 24 24" width="1.25em" height="1.25em" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">${inner}</svg>`;
const letter = (t, size = 15, family = 'Georgia, serif') => glyph(`<text x="12" y="17" text-anchor="middle" font-size="${size}" font-family="${family}" font-weight="700" fill="currentColor" stroke="none">${t}</text>`);
const ICONS = {
  instagram: glyph('<rect x="3.5" y="3.5" width="17" height="17" rx="5"/><circle cx="12" cy="12" r="4"/><circle cx="17.2" cy="6.8" r="0.9" fill="currentColor" stroke="none"/>'),
  email: glyph('<rect x="3" y="5.5" width="18" height="13" rx="1.5"/><path d="M3.5 6.5 12 13l8.5-6.5"/>'),
  linkedin: glyph('<rect x="3.5" y="3.5" width="17" height="17" rx="2.5"/><path d="M8 10.5v6M8 7.6v.1M11.5 16.5v-6M11.5 13c0-1.6 1-2.6 2.4-2.6s2.1 1 2.1 2.6v3.5"/>'),
  behance: letter('Bē', 13, 'Helvetica, Arial, sans-serif'),
  etsy: letter('E', 16),
  pinterest: glyph('<circle cx="12" cy="12" r="8.5"/><path d="M10.5 19.5 12.3 11M10.4 13.6c.4 1.3 1.4 1.9 2.6 1.9 2 0 3.3-1.8 3.3-4.1 0-2.2-1.8-3.9-4.3-3.9-2.8 0-4.4 1.9-4.4 3.9 0 .9.3 1.7.9 2.1"/>'),
  twitter: glyph('<path d="M5 4.5l14 15M19 4.5l-14 15"/>'),
  facebook: letter('f', 17, 'Helvetica, Arial, sans-serif'),
  vimeo: letter('v', 17, 'Helvetica, Arial, sans-serif'),
  youtube: glyph('<rect x="3" y="6" width="18" height="12" rx="3.5"/><path d="M10.5 9.5v5l4.2-2.5z" fill="currentColor"/>'),
  tiktok: glyph('<path d="M14 4v10.2a3.3 3.3 0 1 1-3.3-3.3M14 4c.4 2.3 1.9 3.8 4.5 4"/>'),
  link: glyph('<path d="M9 15 19 5M12 5h7v7M17 13.5V19H5V7h5.5"/>'),
};
const serviceOf = (href) => {
  if (/^mailto:/.test(href)) return 'email';
  const h = (() => { try { return new URL(href).hostname.replace(/^www\./, ''); } catch { return ''; } })();
  return ['instagram', 'linkedin', 'behance', 'etsy', 'pinterest', 'facebook', 'vimeo', 'youtube', 'tiktok'].find((s) => h.includes(s))
    || (/(^|\.)(twitter|x)\.com$/.test(h) ? 'twitter' : 'link');
};
const hasLetters = (s) => /[\p{L}\p{N}]/u.test(s || '');

/**
 * @param {import('../portable-site.mjs').PortableSite} site
 * @param {{ mediaBase?: string, css?: string }} opts  css: the stylesheet, inlined
 * @returns {{ files: Record<string, string>, media: Set<string> }}
 */
export function renderSite(site, { mediaBase = 'media/', css = '' } = {}) {
  const look = site.site.look;
  if (!look) throw new Error('this import has no look of its own');
  const L = look.layout;
  const media = new Set();
  const uri = (p) => { if (/^https?:/.test(p.uri)) return p.uri; media.add(p.uri); return mediaBase + p.uri.replace(/^media\//, ''); };
  const src = (w) => uri(w.photo);
  const work = new Map(site.works.map((w) => [w.id, w]));
  const project = new Map(site.projects.map((p) => [p.id, p]));
  const sectionTitle = (id) => site.sections.find((s) => s.id === id)?.title || '';

  // What the index shows, in order.
  const shown = site.home.filter((id) => (project.has(id) ? !project.get(id).hidden : work.has(id) && !work.get(id).hidden));
  const listed = shown.filter((id) => project.has(id));
  const loose = shown.filter((id) => work.has(id) && !work.get(id).featured);

  // Where each thing lives. Nothing shares a file.
  const taken = new Set(['index.html']);
  const claim = (base) => { let f = `${base}.html`, n = 2; while (taken.has(f)) f = `${base}-${n++}.html`; taken.add(f); return f; };
  const indexFile = L.home === 'stage' ? claim('work') : 'index.html';
  const pageFile = new Map(site.pages.map((p) => [p.id, claim(p.id)]));
  const projectFile = new Map(site.projects.map((p) => [p.id, L.home === 'gallery' && p.id === L.homeProject ? 'index.html' : claim(p.id)]));
  const workFile = new Map(loose.map((id) => [id, claim(id)]));

  const hrefOf = (t) => {
    if (!t) return null;
    switch (t.to) {
      case 'home': return 'index.html';
      case 'index': return indexFile;
      case 'project': return projectFile.get(t.id);
      case 'work': return workFile.get(t.id) || indexFile;
      case 'page': return pageFile.get(t.id);
      case 'section': return `${indexFile}#${t.id}`;
      case 'url': return t.href;
      default: return null;
    }
  };
  const isCurrent = (t, current) => !!t && ((t.to === 'project' || t.to === 'work' || t.to === 'page') ? current === `${t.to}:${t.id}`
    : t.to === 'home' ? current === 'home' || current === `project:${L.homeProject}` || (current === 'index' && indexFile === 'index.html') : t.to === 'index' ? current === 'index' || (indexFile === 'index.html' && current === `project:${L.homeProject}`) : false);

  const fontLinks = [...new Set(Object.values(look.fonts).map((f) => f.used))].filter((f) => f && !SYSTEM_FONTS.test(f))
    .map((f) => `<link href="https://fonts.googleapis.com/css2?family=${encodeURIComponent(f).replace(/%20/g, '+')}:ital,wght@0,300;0,400;0,500;0,600;0,700;1,400&display=swap" rel="stylesheet">`).join('');
  const tokens = Object.entries(look.tokens).map(([k, v]) => `${k}:${v}`).join(';');
  const intro = L.intro !== 'none' && site.account.bio ? site.account.bio : '';
  const chips = L.nav.style === 'chips';
  const cols = L.menu?.find((m) => m.active && m.target?.action?.startsWith('cols:'))?.target.action.slice(5);
  const view = L.menu?.find((m) => m.active && m.target?.action?.startsWith('view:'))?.target.action.slice(5) || 'grid';

  const shell = ({ title, current, body, bare = false, script = '' }) => `<!doctype html>
<html lang="en" data-nav="${L.nav.placement}" data-nav-align="${L.nav.align}" data-nav-style="${L.nav.style}" data-grid="${L.grid.kind}" data-caption="${L.grid.caption}" data-intro="${L.intro}" data-view="${view}" data-cols="${Number(look.tokens['--cols']) || 3}"${fold ? ' data-fold' : ''}${parseFloat(look.tokens['--gap']) ? '' : ' data-flush'}>
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title ? `${title} – ${site.account.name}` : site.account.name)}</title>
<link rel="preconnect" href="https://fonts.gstatic.com">${fontLinks}
<style>:root{${tokens}${cols ? `;--cols:${cols}` : ''}}</style><style>${css}</style></head>
<body${bare ? ' class="bare"' : ''}>${bare ? '' : header(current)}<main>${body}</main>${bare ? '' : footer()}${script}</body></html>`;

  // ---------- header ----------
  const brandHtml = () => `<a class="brand" href="index.html">${L.logo ? `<img src="${uri(L.logo)}" width="${L.logo.width}" height="${L.logo.height}" alt="${esc(L.logo.alt || site.account.name)}">` : esc(site.account.name)}</a>`;

  // One entry of the original menu: words, an icon, or a picture.
  function entry(m, current, extra = '') {
    const href = hrefOf(m.target);
    const action = m.target?.to === 'action' ? m.target.action : null;
    // An entry with no words is an icon: a service's, or a letter for an email or contact page.
    const icon = !m.image && !hasLetters(m.label) && m.target ? (m.target.to === 'url' ? serviceOf(m.target.href) : /mail|contact/i.test(m.target.id || '') ? 'email' : 'link') : null;
    // (A picture entry is drawn at the size it was shown, not the size of its file.)
    const body = m.image ? `<img src="${uri(m.image)}" width="${m.image.width}" height="${m.image.height}" style="width:${m.image.width}px" alt="${esc(m.label)}">`
      : icon ? ICONS[icon] : esc(m.label);
    const attrs = [
      `class="menu-link${m.image ? ' menu-picture' : ''}${icon ? ' menu-icon' : ''}${m.label.length > 26 ? ' menu-long' : ''}"`,
      action ? `data-action="${action}" role="button"${m.active ? ' aria-pressed="true"' : ''}` : '',
      m.target?.to === 'section' ? `data-section="${esc(m.target.id)}"` : m.target?.to === 'home' && current === 'index' ? 'data-section=""' : '',
      isCurrent(m.target, current) ? 'aria-current="page"' : '',
      icon ? `aria-label="${esc(icon)}"` : '',
      m.target?.to === 'url' && /^https?:/.test(m.target.href) ? 'target="_blank" rel="noopener"' : '',
      extra,
    ].filter(Boolean).join(' ');
    return href ? `<a href="${esc(href)}" ${attrs}>${body}</a>` : action ? `<a href="#" ${attrs}>${body}</a>` : `<span ${attrs}>${body}</span>`;
  }

  function menuFromLook(current) {
    // Runs of entries: a heading with entries under it is a folder, open where the visitor is
    // (or always, when the original kept it open); a wider space starts a new group.
    const grouped = (items) => {
      const groups = [[]];
      for (let i = 0; i < items.length; i++) {
        const m = items[i];
        if (m.gap && groups.at(-1).length) groups.push([]);
        if (!m.level && !m.target) {
          const kids = [];
          while (items[i + 1]?.level) kids.push(items[++i]);
          if (!kids.length) { groups.at(-1).push(`<span class="menu-link menu-label">${esc(m.label)}</span>`); continue; }
          const here = kids.some((k) => isCurrent(k.target, current));
          // (Where any folder on the original stays shut until clicked, they all do: the one read open was the page being read.)
          const open = here || !L.menu.some((k) => k.tucked);
          groups.at(-1).push(`<details class="menu-folder"${open ? ' open' : ''}><summary class="menu-link"${here ? ' aria-current="true"' : ''}>${esc(m.label)}</summary><div class="menu-group">${kids.map((k) => entry(k, current)).join('')}</div></details>`);
          continue;
        }
        groups.at(-1).push(entry(m, current));
      }
      return groups.filter((g) => g.length).map((g) => `<div class="menu-group">${g.join('')}</div>`);
    };
    // Icons for elsewhere (Instagram, email) at the end of a menu sit together at its far end.
    const items = L.menu;
    const isIcon = (m) => !m.image && !hasLetters(m.label) && m.target?.to === 'url';
    let k = items.length;
    while (k > 0 && isIcon(items[k - 1])) k--;
    if (items.length - k >= 2 && k > 0) return grouped(items.slice(0, k)).join('') + `<div class="menu-group menu-end">${items.slice(k).map((m) => entry(m, current)).join('')}</div>`;
    return grouped(items).join('');
  }

  // Without the original's menu: one put together from the projects and pages.
  function menuMade(current) {
    const groups = [];
    const used = site.sections.filter((s) => listed.some((id) => project.get(id).section === s.id));
    if (L.nav.listWorks) {
      const cur = project.get(current.replace(/^project:/, ''));
      const items = [];
      const label = (p, s) => (s && p.title.startsWith(s.title) && p.title.length > s.title.length ? p.title.slice(s.title.length).trim() : p.title);
      const link = (p, s) => `<a class="menu-link" href="${projectFile.get(p.id)}"${p === cur ? ' aria-current="page"' : ''}>${esc(label(p, s))}</a>`;
      const done = new Set();
      for (const id of listed) {
        const p = project.get(id);
        if (L.home === 'gallery' && id === L.homeProject) continue;
        const s = L.nav.group && p.section ? site.sections.find((x) => x.id === p.section) : null;
        if (!s) { items.push(link(p)); continue; }
        if (done.has(s.id)) continue;
        done.add(s.id);
        const kids = listed.map((k) => project.get(k)).filter((k) => k.section === s.id);
        items.push(kids.length === 1 ? link(kids[0])
          : `<details class="menu-folder"${kids.includes(cur) ? ' open' : ''}><summary class="menu-link"${kids.includes(cur) ? ' aria-current="true"' : ''}>${esc(s.title)}</summary><div class="menu-group">${kids.map((k) => link(k, s)).join('')}</div></details>`);
      }
      groups.push(`<div class="menu-group">${items.join('')}</div>`);
    } else if (used.length > 1) {
      groups.push(`<div class="menu-group"><a class="menu-link" href="${indexFile}" data-section=""${current === 'index' ? ' aria-current="true"' : ''}>All</a>${used.map((s) => `<a class="menu-link" href="${indexFile}#${esc(s.id)}" data-section="${esc(s.id)}">${esc(s.title)}</a>`).join('')}</div>`);
    }
    const hasContact = site.pages.some((p) => /contact|e-?mail|@/i.test(`${p.id} ${p.title}`));
    groups.push(`<div class="menu-group">${site.pages.map((p) => `<a class="menu-link" href="${pageFile.get(p.id)}"${current === `page:${p.id}` ? ' aria-current="page"' : ''}>${esc(p.title)}</a>`).join('')}${site.links.email && !hasContact ? `<a class="menu-link" href="mailto:${esc(site.links.email)}">Email</a>` : ''}</div>`);
    return groups.join('');
  }

  // On a phone a menu of several words folds away behind a button, as builder sites do;
  // a menu of pictures or of controls (views, filters) stays out.
  const fold = L.menu ? (L.menu.filter((m) => hasLetters(m.label) && !m.image).length >= 4 || L.menu.length >= 6) && !L.menu.some((m) => m.image || m.target?.to === 'action')
    : site.projects.length + site.pages.length >= 4 && !chips;
  function header(current) {
    const brand = chips && intro ? `<p class="intro">${esc(intro)}</p>` : brandHtml();
    const button = fold ? '<input type="checkbox" id="menu-open" class="menu-switch" aria-hidden="true" tabindex="-1"><label for="menu-open" class="menu-button" aria-label="Menu"><span></span><span></span></label>' : '';
    return `<header class="head">${brand}${button}<nav class="menu">${L.menu ? menuFromLook(current) : menuMade(current)}</nav></header>`;
  }

  const footer = () => {
    const inMenu = new Set((L.menu || []).map((m) => m.target?.href).filter(Boolean));
    const links = site.links.other.filter((l) => !inMenu.has(l.href));
    return links.length ? `<footer class="foot"><span></span><span>${links.map((l) => `<a href="${esc(l.href)}">${esc(l.label)}</a>`).join('')}</span></footer>` : '';
  };

  // ---------- pictures ----------
  // (On a project page a YouTube or Vimeo video plays where it sits; in a grid its still stands for it.)
  const player = (u) => /^https?:\/\/([\w-]+\.)?(youtube(-nocookie)?\.com|youtu\.be|vimeo\.com)\//.test(u || '');
  const picture = (w, eager, play = false) => (play || w.photo?.uri === w.src) && w.src && w.kind !== 'image' && player(w.src)
    ? `<div class="embed" style="aspect-ratio:${w.photo.width} / ${w.photo.height}"><iframe src="${esc(w.src)}" allow="autoplay; fullscreen; picture-in-picture" allowfullscreen loading="lazy" title="${esc(w.title || 'Video')}"></iframe></div>`
    : w.kind === 'video' && w.src && !player(w.src)
    ? `<video src="${esc(w.src)}" poster="${src(w)}" controls playsinline></video>`
    : `<img src="${src(w)}" width="${w.photo.width}" height="${w.photo.height}" alt="${esc(w.title)}"${eager ? '' : ' loading="lazy"'}>`;
  const captionOf = (w) => {
    const sh = w.shown;
    const line = [sh.title && w.title, sh.year && w.year].filter(Boolean).join(', ');
    const more = [sh.material && w.material, sh.size && w.size].filter(Boolean).join(', ');
    // The original's own words, when the fields do not already say them.
    const own = w.caption && ![w.title, w.material].some((x) => x && w.caption.includes(x)) ? w.caption : '';
    return [line, more, own].filter(Boolean).join('\n');
  };
  // A run of pictures: in rows as the original set them, when it did; else by the look's columns.
  function mediaRun(list, { stack = false } = {}) {
    const arranged = !stack && L.project.media === 'stack' && list.length && list.every((w) => L.arrange[w.id]);
    const figs = list.map((w, i) => {
      const a = arranged ? L.arrange[w.id] : null;
      const c = captionOf(w);
      return `${a?.row && i > 0 ? '<span class="row-break"></span>' : ''}<figure${a ? ` style="--span:${a.span}"` : ''}>${picture(w, i < 2, true)}${c ? `<figcaption>${esc(c)}</figcaption>` : ''}</figure>`;
    }).join('');
    return `<div class="work-media${arranged ? ' arranged' : ''}">${figs}</div>`;
  }

  // ---------- the index ----------
  function cells(ids) {
    return ids.map((id, i) => {
      const p = project.get(id), c = p && work.get(p.cover);
      // A cover the artist hid gives way to the project's first shown work.
      const w = p ? (c && !c.hidden ? c : p.works.map((x) => work.get(x)).find((x) => x && !x.hidden) || c) : work.get(id);
      if (!w) return '';
      const title = p ? p.title : w.title, year = p ? p.year : w.year, section = p ? sectionTitle(p.section) : '';
      return `<a class="cell" href="${p ? projectFile.get(p.id) : workFile.get(id) || '#'}" data-section="${esc(p?.section || '')}"><div class="cover">${picture(w, i < 6)}</div>`
        + `<div class="cap"><span class="cap-title">${esc(title)}</span><span class="meta">${year ? `<span>${esc(year)}</span>` : ''}${section ? `<span class="section">${esc(section)}</span>` : ''}</span></div></a>`;
    }).join('');
  }
  // The same entries as a list, for sites that offer one.
  const list = (ids) => `<ol class="list">${ids.map((id) => {
    const p = project.get(id), w = p ? null : work.get(id);
    const title = p ? p.title : w?.title || 'Untitled', year = p ? p.year : w?.year;
    return `<li data-section="${esc(p?.section || '')}"><a href="${p ? projectFile.get(p.id) : workFile.get(id) || '#'}"><span>${esc(title)}</span><span>${esc(year || '')}</span><span>${esc(p ? sectionTitle(p.section) : '')}</span></a></li>`;
  }).join('')}</ol>`;

  function index({ asHome }) {
    const parts = [];
    // (A banner across the top of the home page carries the introduction over it, as the original did.)
    const banner = asHome && Number(look.tokens['--banner']) > 0 && shown.map((id) => work.get(id)).find((w) => w?.featured);
    if (banner) parts.push(`<section class="banner" style="--banner:${Number(look.tokens['--banner'])}">${picture(banner, true)}${intro && !chips ? `<p class="intro">${esc(intro)}</p>` : ''}</section>`);
    else if (intro && !chips) parts.push(`<p class="intro">${esc(intro)}</p>`);
    if (asHome && !banner) for (const w of shown.map((id) => work.get(id)).filter((w) => w?.featured)) parts.push(`<figure class="hero">${picture(w, true)}</figure>`);
    // (A home page that is a project's own page shows that page and nothing more.)
    if (asHome && L.home === 'gallery' && L.mirror) return projectArticle(project.get(L.homeProject), { home: true });
    if (asHome && L.home === 'gallery') {
      // (A home gallery set out as a grid on the original, with no rows measured, takes the grid measured from it.)
      const hp = project.get(L.homeProject);
      const pics = hp.works.map((id) => work.get(id)).filter((w) => w && w.onSite !== false);
      if (L.homeMedia) parts.push(projectArticle(hp, { gallery: true, home: true, media: L.homeMedia }));
      else if ((Number(look.tokens['--cols']) || 1) >= 2 && pics.length >= 4 && !pics.every((w) => L.arrange?.[w.id]) && L.project.media !== 'slideshow')
        parts.push(`<div class="grid home-grid">${pics.map((w, i) => `<div class="cell"><div class="cover">${picture(w, i < 6)}</div>${captionOf(w) ? `<div class="cap"><span class="cap-title">${esc(captionOf(w))}</span></div>` : ''}</div>`).join('')}</div>`);
      else parts.push(projectArticle(hp, { gallery: true, home: true }));
    }
    // A gallery or cover home with every project in the menu needs no grid under it.
    const ledBy = asHome && (L.home === 'gallery' || L.home === 'cover');
    const ids = shown.filter((id) => !(L.home === 'gallery' && id === L.homeProject) && !(ledBy && L.nav.listWorks) && !work.get(id)?.featured);
    if (ids.length) {
      // Masonry with the original's column places: the columns built as it built them.
      const place = L.grid.kind === 'masonry' ? L.grid.place || {} : {};
      const ncols = Math.max(1, Number(look.tokens['--cols']) || 3);
      if (ids.filter((id) => place[id] != null).length >= ids.length * 0.6) {
        const columns = Array.from({ length: ncols }, () => []);
        for (const id of ids) (place[id] != null && place[id] < ncols ? columns[place[id]] : columns.reduce((a, b) => (b.length < a.length ? b : a))).push(id);
        parts.push(`<div class="grid placed">${columns.map((c) => `<div class="grid-col">${cells(c)}</div>`).join('')}</div>`);
      } else parts.push(`<div class="grid">${cells(ids)}</div>`);
      if (L.menu?.some((m) => m.target?.action === 'view:list')) parts.push(list(ids));
    }
    return parts.join('');
  }

  // A home page composed as one screen, each thing where the original put it.
  function stage() {
    const S = L.stage;
    // Each part's place as shares of the screen; on a phone the parts' own bounding box fills the width.
    const r4 = (v) => Math.round(v * 10000) / 10000;
    const bx = Math.max(0, Math.min(...S.items.map((it) => it.x))), by = Math.max(0, Math.min(...S.items.map((it) => it.y)));
    const bw = Math.max(0.05, Math.min(1, Math.max(...S.items.map((it) => it.x + it.w))) - bx), bh = Math.max(0.05, Math.min(1, Math.max(...S.items.map((it) => it.y + it.h))) - by);
    const items = S.items.map((it) => {
      const href = hrefOf(it.target);
      const place = `--x:${r4(it.x)};--y:${r4(it.y)};--w:${r4(it.w)};--h:${r4(it.h)}`;
      const tag = (inner, cls, style = '') => (href ? `<a class="${cls}" href="${esc(href)}" style="${place};${style}">${inner}</a>` : `<div class="${cls}" style="${place};${style}">${inner}</div>`);
      if (it.kind === 'image') return tag(`<img src="${uri(it.image)}" alt="${esc(it.image.alt)}">`, 'stage-item');
      const st = it.style;
      return tag(esc(it.text), `stage-item stage-text${st.background ? ' stage-chip' : ''}`,
        [`--size:${st.size}`, `text-align:${st.align}`, st.color && `color:${st.color}`, st.background && `background:${st.background}`, st.font && `font-family:${st.font}`,
          st.weight && `font-weight:${st.weight}`, st.border && `border:${st.border.replace(/^(\S+)\s/, '$1 solid ')}`, st.radius && `border-radius:${st.radius}`].filter(Boolean).join(';').replace(/"/g, "'"));
    }).join('');
    return `<section class="stage${S.background ? ' has-bg' : ''}" style="--bx:${r4(bx)};--by:${r4(by)};--bw:${r4(bw)};--bh:${r4(bh)}">${S.background ? `<img class="stage-bg" src="${uri(S.background)}" alt="${esc(S.background.alt)}">` : ''}${items}</section>`;
  }

  // ---------- a project ----------
  function projectArticle(p, { gallery = false, home = false, media = null } = {}) {
    // (The home page's own pictures show there even when kept out of the index.)
    const all = p.works.map((id) => work.get(id)).filter((w) => w && w.onSite !== false && (home || !w.hidden));
    const meta = [p.year, sectionTitle(p.section)].filter(Boolean).join(' — ');
    // (The original may show a work's pictures with no name over them.)
    const named = !gallery && (L.project.titles?.[p.id] ?? L.project.title) !== false;
    const words = !named && !p.statement.length && !p.details.length ? '' : `<div class="work-words">${!named ? '' : `<h1>${esc(p.title)}${meta && L.project.open === 'panel' ? `<br>${esc(meta)}` : ''}</h1>${meta && L.project.open !== 'panel' ? `<p class="muted">${esc(meta)}</p>` : ''}`}
      ${p.statement.length || p.details.length ? `<div class="work-text">${p.statement.map((t) => `<p>${esc(t)}</p>`).join('')}${p.details.length ? `<dl>${p.details.map((d) => `<dt>${esc(d.label)}</dt><dd>${esc(d.value)}</dd>`).join('')}</dl>` : ''}</div>` : ''}</div>`;
    // Headed groups ("2025", "2024"), each its own run; anything outside them first.
    let pictures;
    if (p.groups?.length && !gallery) {
      const inGroup = new Set(p.groups.flatMap((g) => g.works));
      const rest = all.filter((w) => !inGroup.has(w.id));
      pictures = `${rest.length ? mediaRun(rest) : ''}${p.groups.map((g) => `<section class="work-group"><h2 class="group-title">${esc(g.title)}</h2>${mediaRun(g.works.map((id) => work.get(id)).filter((w) => w && !w.hidden))}</section>`).join('')}`;
    // (A home gallery laid out in rows on the original keeps its rows.)
    } else pictures = mediaRun(all, { stack: gallery && !(all.length && all.every((w) => L.arrange?.[w.id])) });
    const at = listed.indexOf(p.id);
    const prev = at > 0 ? project.get(listed[at - 1]) : null, next = at >= 0 ? project.get(listed[at + 1]) : null;
    const nav = gallery || home || L.project.open === 'panel' || L.project.pager === false ? '' : `<nav class="work-nav"><span>${prev ? `<a href="${projectFile.get(prev.id)}" rel="prev">← ${esc(prev.title)}</a>` : ''}</span><span>${next ? `<a href="${projectFile.get(next.id)}" rel="next">${esc(next.title)} →</a>` : ''}</span></nav>`;
    return `<article class="work${gallery ? ' gallery' : ''}${p.groups?.length ? ' grouped' : ''}" data-text="${words ? L.project.text : 'none'}" data-align="${L.project.align}" data-count="${Math.min(all.length, 4)}" data-media="${media || (gallery ? 'stack' : L.project.media)}">${words}<div class="work-pictures">${pictures}</div>${nav}</article>`;
  }

  // A work shown on its own: the picture large, its words with it.
  function workArticle(w) {
    const words = [w.title && (L.project.titles?.[w.id] ?? L.project.title) !== false && `<h1>${esc(w.title)}</h1>`, (w.year || w.material || w.size) && `<p class="muted">${esc([w.year, w.material, w.size].filter(Boolean).join(', '))}</p>`,
      w.caption && w.caption !== w.title && `<div class="work-text">${w.caption.split(/\n{2,}/).map((t) => `<p>${esc(t)}</p>`).join('')}</div>`].filter(Boolean).join('');
    return `<article class="work single" data-text="${L.project.text}" data-align="${L.project.align}" data-count="1" data-media="stack">${words ? `<div class="work-words">${words}</div>` : ''}<div class="work-media"><figure>${picture(w, true, true)}</figure></div></article>`;
  }

  // ---------- pages ----------
  const files = {};
  const interactive = L.menu?.some((m) => m.target?.to === 'action' || m.target?.to === 'section') || site.sections.length > 1;
  const indexPage = (asHome) => shell({ current: asHome ? (L.home === 'gallery' ? `project:${L.homeProject}` : 'home') : 'index', body: index({ asHome }), script: (interactive ? SCRIPT : '') + (asHome && L.home === 'gallery' && ((L.mirror && L.project.media === 'slideshow') || L.homeMedia === 'slideshow') ? SLIDES : '') });
  if (L.home === 'stage') {
    files['index.html'] = shell({ current: 'home', body: stage(), bare: true });
    files[indexFile] = indexPage(false);
  } else files['index.html'] = indexPage(true);
  for (const p of site.projects) {
    if (L.home === 'gallery' && p.id === L.homeProject) continue;
    const body = L.project.open === 'panel'
      ? `${index({ asHome: false })}<div class="shade"></div><aside class="panel"><a class="close" href="${indexFile}">Close</a>${projectArticle(p)}</aside>`
      : projectArticle(p);
    files[projectFile.get(p.id)] = shell({ title: p.title, current: `project:${p.id}`, body, script: L.project.media === 'slideshow' ? SLIDES : '' });
  }
  for (const [id, file] of workFile) files[file] = shell({ title: work.get(id).title, current: `work:${id}`, body: workArticle(work.get(id)) });
  for (const pg of site.pages) {
    const blocks = pg.blocks.map((b) => b.type === 'heading' ? `<h2>${esc(b.text)}</h2>`
      : b.type === 'text' ? `<p>${esc(b.text)}</p>`
      : b.type === 'image' ? `<figure><img src="${esc(uri(b))}" alt="${esc(b.alt || '')}" width="${b.width || ''}" height="${b.height || ''}" loading="lazy">${b.caption ? `<figcaption>${esc(b.caption)}</figcaption>` : ''}</figure>`
      : `<section>${b.title ? `<h2>${esc(b.title)}</h2>` : ''}<ul>${(b.items || []).map((it) => `<li>${it.href ? `<a href="${esc(it.href)}">${esc(it.text)}</a>` : esc(it.text)}${it.note ? ` <span class="muted">${esc(it.note)}</span>` : ''}</li>`).join('')}</ul></section>`).join('');
    files[pageFile.get(pg.id)] = shell({ title: pg.title, current: `page:${pg.id}`, body: `<article class="page"><h1>${esc(pg.title)}</h1>${blocks}</article>` });
  }
  return { files, media };
}

// A slideshow: one picture at a time, with previous and next and a count, as the original had.
const SLIDES = `<script>
for (const run of document.querySelectorAll(".work[data-media='slideshow'] .work-media")) {
  const n = run.children.length;
  if (n < 2) continue;
  const bar = document.createElement('div');
  bar.className = 'slides-bar';
  bar.innerHTML = '<button type="button" aria-label="Previous">←</button><span></span><button type="button" aria-label="Next">→</button>';
  run.after(bar);
  const [prev, count, next] = bar.children;
  const at = () => Math.round(run.scrollLeft / Math.max(1, run.clientWidth));
  const show = () => { count.textContent = (at() + 1) + ' / ' + n; };
  const go = (d) => run.scrollTo({ left: ((at() + d + n) % n) * run.clientWidth, behavior: 'smooth' });
  prev.onclick = () => go(-1);
  next.onclick = () => go(1);
  run.addEventListener('click', (e) => { if (e.target.closest('img, video')) go(1); });
  run.addEventListener('scroll', () => requestAnimationFrame(show));
  show();
}
</script>`;

// Section filters, the gallery/list switch and the column count.
const SCRIPT = `<script>
const root = document.documentElement;
const apply = () => {
  const want = decodeURIComponent(location.hash.slice(1));
  const known = !!want && !!document.querySelector('[data-section="' + CSS.escape(want) + '"]:not(.cell):not(li)');
  for (const a of document.querySelectorAll('.menu [data-section]')) (a.dataset.section ?? '') === (known ? want : '') ? a.setAttribute('aria-current', 'true') : a.removeAttribute('aria-current');
  for (const c of document.querySelectorAll('.cell, .list li')) c.hidden = known && c.dataset.section !== want;
};
document.addEventListener('click', (e) => {
  const s = e.target.closest('.menu [data-section]');
  if (s && document.querySelector('.grid')) { e.preventDefault(); history.replaceState(null, '', s.dataset.section ? '#' + s.dataset.section : location.pathname); apply(); return; }
  const b = e.target.closest('[data-action]');
  if (!b) return;
  e.preventDefault();
  const [kind, value] = b.dataset.action.split(':');
  if (kind === 'view') root.dataset.view = value; else root.style.setProperty('--cols', value);
  for (const o of document.querySelectorAll('[data-action^="' + kind + ':"]')) o.toggleAttribute('aria-pressed', o === b);
});
addEventListener('hashchange', apply); apply();
</script>`;

export const lookCss = () => readFile(path.join(here, 'look.css'), 'utf8');

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = path.resolve(process.argv[2] || '.');
  const i = process.argv.indexOf('--out');
  const out = i > 0 ? path.resolve(process.argv[i + 1]) : path.join(dir, 'look');
  const site = JSON.parse(await readFile(path.join(dir, 'site.json'), 'utf8'));
  const { files } = renderSite(site, { mediaBase: path.relative(out, path.join(dir, 'media')) + '/', css: await lookCss() });
  await mkdir(out, { recursive: true });
  for (const [name, html] of Object.entries(files)) await writeFile(path.join(out, name), html);
  console.log(`${Object.keys(files).length} pages -> ${out}`);
}
