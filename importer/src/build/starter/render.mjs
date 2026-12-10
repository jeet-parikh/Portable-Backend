// Portable's own design for an artist who had no site: a one-page gallery. The builder starts every
// "Build one" site from this theme and changes it to suit the artist's notes and work (see
// BRIEF-NEW.md). Everything shown comes from `site`; the only words here are labels around it.
//
//   /            the name, a few lines about the artist, every project's works, contact
//   /<project>/  one project on its own page (every project needs one)
//   /<page>/     About, CV and other text pages, when the artist has them
import { data, esc, list, item, field } from './portable.mjs';

const FONTS = 'https://fonts.googleapis.com/css2?family=Instrument+Serif:ital@0;1&family=Inter+Tight:wght@400;500&display=swap';
const COLUMNS = 3; // on desktop; phones show one column

/** A label around the work: the artist's own wording when they changed it, else ours. */
const label = (site, key, fallback) => site.labels?.[key] || fallback;
const pad = (n) => String(n).padStart(2, '0');
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

function head(site, title, d) {
  const desc = d.account.bio || '';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
${desc ? `<meta name="description" content="${esc(desc.slice(0, 160))}">` : ''}
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="${FONTS}">
<link rel="stylesheet" href="/_theme/style.css">
<script src="/_theme/script.js" defer></script>
</head>`;
}

/** The bar along the top: the name, then the projects (when there are several), text pages and contact. */
function bar(site, d, { home }) {
  const projects = d.homeProjects.length > 1 ? d.homeProjects : [];
  const links = [
    ...projects.map((p) => `<a href="${home ? '#' + esc(p.id) : esc(d.projectHref(p))}" ${field('project', p.id, 'title')}>${esc(p.title)}</a>`),
    ...d.pages.map((pg) => `<a href="${esc(d.pageHref(pg))}" ${field('page', pg.id, 'title')}>${esc(pg.title)}</a>`),
    d.links.email || d.links.other.length ? `<a href="${home ? '' : '/'}#contact">${esc(label(site, 'contact', 'Contact'))}</a>` : '',
  ].filter(Boolean);
  return `<header class="bar">
  <a class="bar__name" href="/" ${field('account', null, 'name')}>${esc(d.account.name)}</a>
  ${links.length ? `<nav class="bar__nav">${links.join('')}</nav>` : ''}
</header>`;
}

/** The name, large; its last word set in italics. */
function bigName(name) {
  const words = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return '';
  const last = words.pop();
  const long = name.length > 18 ? ' hero__name--long' : '';
  return `<h1 class="hero__name${long}" ${field('account', null, 'name')}>${words.map((w) => `<span>${esc(w)}</span> `).join('')}<em>${esc(last)}</em></h1>`;
}

/** The years the shown work spans ("2019 – 2025"), from the works' own years. */
function yearsOf(d) {
  const years = d.homeProjects.flatMap((p) => d.worksOf(p)).map((w) => Number(String(w.year).match(/\d{4}/)?.[0])).filter(Boolean);
  if (!years.length) return '';
  const lo = Math.min(...years), hi = Math.max(...years);
  return lo === hi ? String(lo) : `${lo} – ${hi}`;
}

/** The name, large, and under it what the artist told us about themselves (nothing when they didn't). */
function hero(site, d) {
  const facts = [
    d.account.location ? [label(site, 'based', 'Based in'), d.account.location, field('account', null, 'location')] : null,
    yearsOf(d) ? [label(site, 'years', 'Work from'), yearsOf(d)] : null,
  ].filter(Boolean);
  const below = d.account.bio || d.account.location;
  return `<section class="hero${below ? '' : ' hero--bare'}">
  ${bigName(d.account.name)}
  ${below ? `<div class="hero__below">
    ${d.account.bio ? `<p class="hero__bio" ${field('account', null, 'bio')}>${esc(d.account.bio)}</p>` : '<span></span>'}
    <dl class="hero__facts">${facts.map(([k, v, f]) => `<div><dt>${esc(k)}</dt><dd ${f || ''}>${esc(v)}</dd></div>`).join('')}</dl>
  </div>` : ''}
</section>`;
}

/** One work: its picture (or video), then its title and details when it has them. */
function work(w, i, d) {
  const meta = ['year', 'material', 'size'].filter((k) => w[k] && w.shown?.[k] !== false)
    .map((k) => `<span ${field('work', w.id, k)}>${esc(w[k])}</span>`).join('');
  const title = w.title && w.shown?.title !== false ? `<span class="work__title" ${field('work', w.id, 'title')}>${esc(w.title)}</span>` : '';
  const ratio = `aspect-ratio:${w.photo.width || 4} / ${w.photo.height || 5}`;
  let media;
  if (d.videoOf(w)) media = `<video src="${esc(d.videoOf(w))}" poster="${esc(d.img(w))}" muted loop autoplay playsinline style="${ratio}"></video>`;
  else if (d.embedOf(w)) media = `<iframe src="${esc(d.embedOf(w))}" title="${esc(w.title)}" loading="lazy" allow="autoplay; fullscreen; picture-in-picture" allowfullscreen style="aspect-ratio:16 / 9"></iframe>`;
  else media = `<img src="${esc(d.img(w))}" alt="${esc(w.title || w.caption || '')}" width="${w.photo.width || ''}" height="${w.photo.height || ''}" loading="${i < 6 ? 'eager' : 'lazy'}" decoding="async" style="${ratio}">`;
  const zoom = !d.videoOf(w) && !d.embedOf(w);
  return `<figure class="work reveal" ${item('work', w.id)}>
  ${zoom ? `<button class="work__frame" type="button" data-zoom="${i}" aria-label="${esc(w.title || 'View larger')}">${media}</button>` : `<div class="work__frame">${media}</div>`}
  ${title || meta ? `<figcaption>${title}${meta ? `<span class="work__meta">${meta}</span>` : ''}</figcaption>` : ''}
  ${w.caption ? `<p class="work__caption" ${field('work', w.id, 'caption')} hidden>${esc(w.caption)}</p>` : ''}
</figure>`;
}

/**
 * A project's works, in their order. On desktop script.js arranges them in columns, each work, in
 * order, going into the column that is shortest so far, so the first works run across the top
 * (without it they sit in plain rows). Phones show one column.
 */
function grid(p, d) {
  const ws = d.worksOf(p);
  const n = Math.max(1, Math.min(COLUMNS, ws.length));
  return `<div class="grid grid--${n}" style="--cols:${n}" ${list('work', p.id)}>${ws.map((w, i) => work(w, i, d)).join('')}</div>`;
}

function statement(p) {
  if (!p.statement.length) return '';
  return `<div class="series__text">${p.statement.map((t, i) => `<p ${field('project', p.id, `statement.${i}`)}>${p.statementHtml?.[i] || esc(t)}</p>`).join('')}</div>`;
}

/** A project as a section of a page: its number, title and count, a few words, its works. */
function series(site, p, i, d, { link }) {
  const n = d.worksOf(p).length;
  return `<section class="series" id="${esc(p.id)}" ${item('project', p.id)}>
  <header class="series__head reveal">
    <span class="series__no">(${pad(i + 1)})</span>
    <h2 class="series__title">${link ? `<a href="${esc(d.projectHref(p))}" ${field('project', p.id, 'title')}>${esc(p.title)}</a>` : `<span ${field('project', p.id, 'title')}>${esc(p.title)}</span>`}</h2>
    <span class="series__count">${p.year ? `<span ${field('project', p.id, 'year')}>${esc(p.year)}</span> · ` : ''}${plural(n, 'work', 'works')}</span>
  </header>
  ${statement(p)}
  ${grid(p, d)}
</section>`;
}

function contact(site, d) {
  if (!d.links.email && !d.links.other.length) return '';
  return `<section class="contact" id="contact">
  <p class="contact__label">${esc(label(site, 'contact-line', 'For commissions, exhibitions and everything else'))}</p>
  ${d.links.email ? `<a class="contact__email" href="mailto:${esc(d.links.email)}">${esc(d.links.email)}</a>` : ''}
  ${d.links.other.length ? `<ul class="contact__links">${d.links.other.map((l) => `<li><a href="${esc(l.href)}" target="_blank" rel="noopener">${esc(l.label || l.href.replace(/^https?:\/\/(www\.)?/, ''))}</a></li>`).join('')}</ul>` : ''}
</section>`;
}

function foot(site, d) {
  return `<footer class="foot">
  <span>© ${new Date().getFullYear()} ${esc(d.account.name)}</span>
  ${d.account.footer ? `<span ${field('account', null, 'footer')}>${esc(d.account.footer)}</span>` : ''}
  <a href="#top" class="foot__top">${esc(label(site, 'top', 'Back to top'))} ↑</a>
</footer>
<dialog class="lightbox" aria-label="${esc(label(site, 'viewer', 'Work viewer'))}">
  <button class="lightbox__close" type="button" aria-label="${esc(label(site, 'close', 'Close'))}">×</button>
  <button class="lightbox__prev" type="button" aria-label="${esc(label(site, 'previous', 'Previous'))}">←</button>
  <figure class="lightbox__stage"><img alt=""><figcaption><span class="lightbox__count"></span><span class="lightbox__title"></span><span class="lightbox__meta"></span><span class="lightbox__caption"></span></figcaption></figure>
  <button class="lightbox__next" type="button" aria-label="${esc(label(site, 'next', 'Next'))}">→</button>
</dialog>`;
}

function homePage(site, d) {
  const many = d.homeProjects.length > 1;
  return `${head(site, d.account.name || 'Portfolio', d)}
<body id="top" class="page page--home">
${bar(site, d, { home: true })}
<main>
${hero(site, d)}
<div class="home" ${list('home')}>
${d.homeProjects.map((p, i) => series(site, p, i, d, { link: many })).join('\n')}
</div>
${contact(site, d)}
</main>
${foot(site, d)}
</body>
</html>`;
}

function projectPage(site, p, d) {
  const i = Math.max(0, d.homeProjects.indexOf(p));
  return `${head(site, `${p.title} — ${d.account.name}`, d)}
<body id="top" class="page page--project">
${bar(site, d, { home: false })}
<main>
<a class="back" href="/">← ${d.homeProjects.length > 1 ? esc(label(site, 'back', 'All work')) : esc(d.account.name)}</a>
${series(site, p, i, d, { link: false })}
${p.details.length ? `<dl class="details">${p.details.map((x) => `<div><dt>${esc(x.label)}</dt><dd>${esc(x.value)}</dd></div>`).join('')}</dl>` : ''}
${contact(site, d)}
</main>
${foot(site, d)}
</body>
</html>`;
}

function block(pg, b, i, d) {
  const f = field('page', pg.id, `block.${i}`);
  if (b.type === 'heading') return `<h2 ${f}>${esc(b.text)}</h2>`;
  if (b.type === 'image') return `<figure ${f}><img src="/${esc(String(b.uri || '').replace(/^\/+/, ''))}" alt="${esc(b.alt || '')}" loading="lazy">${b.caption ? `<figcaption>${esc(b.caption)}</figcaption>` : ''}</figure>`;
  if (b.type === 'list' || b.type === 'links') {
    return `<div ${f}>${b.title ? `<h3>${esc(b.title)}</h3>` : ''}<ul>${(b.items || []).map((x) => `<li>${x.href ? `<a href="${esc(x.href)}">${esc(x.text)}</a>` : esc(x.text)}${x.note ? ` <span class="note">${esc(x.note)}</span>` : ''}</li>`).join('')}</ul></div>`;
  }
  return `<p ${f}>${b.html || esc(b.text)}</p>`;
}

function textPage(site, pg, d) {
  return `${head(site, `${pg.title} — ${d.account.name}`, d)}
<body id="top" class="page page--text">
${bar(site, d, { home: false })}
<main class="text">
<h1 class="text__title" ${field('page', pg.id, 'title')}>${esc(pg.title)}</h1>
<div class="text__body">${pg.blocks.map((b, i) => block(pg, b, i, d)).join('\n')}</div>
</main>
${contact(site, d)}
${foot(site, d)}
</body>
</html>`;
}

export function pages(site) {
  const d = data(site);
  return [
    { path: '/', html: homePage(site, d) },
    ...d.shownProjects.map((p) => ({ path: d.projectHref(p), html: projectPage(site, p, d) })),
    ...d.pages.map((pg) => ({ path: d.pageHref(pg), html: textPage(site, pg, d) })),
  ];
}
