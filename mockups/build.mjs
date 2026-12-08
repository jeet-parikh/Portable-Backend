// Mockups: one artist's imported data (Portable's model) drawn two ways.
//   own      their old look: the importer's renderer (importer/src/look) drawing
//            the data with the look measured from their site, nothing set by hand
//   portable Portable's own look, following portable-web's SitePreview rules
// next to a screenshot of the original. Open mockups/index.html.
//
//   node mockups/build.mjs <runs dir>     (the dir holding <host>-api/portable/)

import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { lookCss, renderSite } from '../importer/src/look/render.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const runs = process.argv[2];
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const para = (s) => esc(s).replace(/\n/g, '<br>');

async function load(host, key) {
  const dir = path.join(runs, `${host}-api`, 'portable');
  const site = JSON.parse(await readFile(path.join(dir, 'site.json'), 'utf8'));
  const theme = JSON.parse(await readFile(path.join(runs, `${host}-api`, 'extract', 'theme.json'), 'utf8'));
  await mkdir(path.join(here, 'media', key), { recursive: true });
  const used = new Set();
  const src = (w) => { used.add(w.photo.uri); return `media/${key}/${path.basename(w.photo.uri)}`; };
  return { site, theme, src, copy: () => Promise.all([...used].map((u) => copyFile(path.join(dir, u), path.join(here, 'media', key, path.basename(u))))) };
}

const page = (title, fonts, css, body) => `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title>
<link rel="preconnect" href="https://fonts.gstatic.com"><link href="https://fonts.googleapis.com/css2?${fonts}&display=swap" rel="stylesheet">
<style>*{box-sizing:border-box;margin:0;padding:0}img{display:block}a{color:inherit;text-decoration:none}${css}</style></head><body>${body}</body></html>`;

// ---------- Portable's look: portable-web SitePreview, at desktop size, plus a project page ----------
const PALETTE = {
  paper: { bg: '#FAFAF7', text: '#1B1A18', muted: '#6B6862', rule: '#E4E2DC', mat: '#FFFFFF' },
  white: { bg: '#FFFFFF', text: '#111111', muted: '#666666', rule: '#E6E6E6', mat: '#F4F4F2' },
  stone: { bg: '#ECEAE4', text: '#1B1A18', muted: '#5E5B55', rule: '#D6D3CB', mat: '#F7F6F2' },
  warm: { bg: '#F5EFE5', text: '#2A2420', muted: '#6E6258', rule: '#E2D9CB', mat: '#FBF8F2' },
  ink: { bg: '#151514', text: '#F2F0EA', muted: '#A19D94', rule: '#2E2D2A', mat: '#22211F' },
};
const FONT = { sans: "'Inter', sans-serif", serif: "'Instrument Serif', serif", mono: "'Geist Mono', monospace" };
const PORTABLE_FONTS = 'family=Inter:wght@400;500&family=Instrument+Serif&family=Geist+Mono';

function portable({ site, src }, view, projectId) {
  const d = site.site.design, p = PALETTE[d.palette];
  const margin = { tight: 32, regular: 56, roomy: 88 }[d.margin];
  const gap = 16 + d.gap * 16;
  const size = { small: 14, regular: 15, large: 17 }[d.textSize];
  const aspect = { square: '1 / 1', portrait: '4 / 5', landscape: '4 / 3' }[d.aspect];
  const css = `body{background:${p.bg};color:${p.text};font:400 ${size}px/1.42 ${FONT[d.bodyFont]};padding:0 ${margin}px 80px}
  .name{font:500 ${size * 2}px/1.15 ${FONT[d.headingFont]};margin-top:40px;letter-spacing:-.01em}
  nav{display:flex;gap:22px;margin-top:20px;font-family:${FONT[d.headingFont]}} nav a{color:${p.muted}} nav a.on{color:${p.text}}
  .bio{max-width:560px;margin-top:22px} .grid{display:grid;grid-template-columns:repeat(${d.desktopColumns},1fr);gap:${gap * 1.4}px ${Math.max(12, gap)}px;margin-top:48px}
  .cell img{width:100%;${aspect ? `aspect-ratio:${aspect};object-fit:cover` : 'height:auto'}} .cap{margin-top:8px;text-align:${d.captionAlign}} .muted{color:${p.muted}}
  h1{font:500 ${size * 1.6}px/1.2 ${FONT[d.headingFont]};margin-top:48px} .meta{color:${p.muted};margin-top:4px} .stmt{max-width:640px;margin-top:20px} .stmt p+p{margin-top:12px}
  dl{display:grid;grid-template-columns:200px 1fr;gap:4px 16px;margin-top:20px;max-width:640px} dt{color:${p.muted}}`;
  const sec = (id) => site.sections.find((x) => x.id === id)?.title || '';
  const nav = d.nav === 'hidden' ? '' : `<nav><a class="${view === 'home' ? 'on' : ''}">Selected work</a>${site.sections.slice(0, 6).map((x) => `<a>${esc(x.title)}</a>`).join('')}<a>About</a></nav>`;
  const head = `${d.showName ? `<div class="name">${esc(site.account.name)}</div>` : '<div style="height:40px"></div>'}${nav}`;
  if (view === 'home') {
    const cells = site.home.slice(0, 12).map((id) => {
      const pr = site.projects.find((x) => x.id === id);
      const w = pr ? site.works.find((x) => x.id === pr.cover) : site.works.find((x) => x.id === id);
      if (!w) return '';
      const title = pr ? pr.title : w.title || 'Untitled';
      const year = pr ? pr.year : w.year;
      const line2 = pr ? sec(pr.section) : [w.material, w.size].filter(Boolean).join(', ');
      return `<div class="cell"><img src="${src(w)}">${d.captions === 'none' ? '' : `<div class="cap">${esc([title, year].filter(Boolean).join(', '))}${d.captions === 'full' && line2 ? `<div class="muted">${esc(line2)}</div>` : ''}</div>`}</div>`;
    }).join('');
    return page('Portable look', PORTABLE_FONTS, css, `${head}${d.bioPosition === 'top' && site.account.bio ? `<div class="bio">${para(site.account.bio)}</div>` : ''}<div class="grid">${cells}</div>`);
  }
  const pr = site.projects.find((x) => x.id === projectId);
  const cells = pr.works.map((id) => site.works.find((x) => x.id === id)).filter(Boolean).map((w) => {
    const l1 = [w.title, w.year].filter(Boolean).join(', '), l2 = [w.material, w.size].filter(Boolean).join(', ');
    return `<div class="cell"><img src="${src(w)}">${d.captions !== 'none' && (l1 || l2) ? `<div class="cap">${esc(l1)}${l2 ? `<div class="muted">${esc(l2)}</div>` : ''}</div>` : ''}</div>`;
  }).join('');
  return page('Portable look', PORTABLE_FONTS, css, `${head}<h1>${esc(pr.title)}</h1><div class="meta">${esc([pr.year, sec(pr.section)].filter(Boolean).join(' · '))}</div>
    ${pr.statement.length ? `<div class="stmt">${pr.statement.map((t) => `<p>${para(t)}</p>`).join('')}</div>` : ''}
    ${pr.details.length ? `<dl>${pr.details.map((x) => `<dt>${esc(x.label)}</dt><dd>${esc(x.value)}</dd>`).join('')}</dl>` : ''}<div class="grid">${cells}</div>`);
}

// ---------- index ----------
const artists = [
  { key: 'monica', host: 'monicamueller.ch', name: 'Monica Müller', builder: 'Cargo 3', project: 'the-black-cube' },
  { key: 'quinn', host: 'quinngirard.com', name: 'Quinn Girard', builder: 'Squarespace', project: 'trip2store' },
];
const css = await lookCss();
const rows = [];
for (const a of artists) {
  const data = await load(a.host, a.key);
  for (const view of ['home', 'project']) await writeFile(path.join(here, `${a.key}-${view}-portable.html`), portable(data, view, a.project));
  // Their look: the whole site as the renderer draws it, browsable, in mockups/<key>/.
  const { files, media } = renderSite(data.site, { mediaBase: `../media/${a.key}/`, css });
  await rm(path.join(here, a.key), { recursive: true, force: true });
  await mkdir(path.join(here, a.key));
  for (const [name, html] of Object.entries(files)) await writeFile(path.join(here, a.key, name), html);
  for (const u of media) data.src({ photo: { uri: u } });
  await data.copy();
  const own = { home: `${a.key}/index.html`, project: `${a.key}/${a.project}.html` };
  const d = data.site.site.design;
  rows.push(`<section><h2>${esc(a.name)} <span>${esc(a.host)} · ${esc(a.builder)}</span></h2>${['home', 'project'].map((view) => `
    <h3>${view === 'home' ? 'Home page' : `Project page: ${esc(data.site.projects.find((x) => x.id === a.project).title)}`}</h3>
    <div class="row">
      <figure><div class="frame"><img src="shots/${a.key}-${view}.jpg"></div><figcaption><b>Today</b> their site on ${esc(a.builder)}</figcaption></figure>
      <figure><div class="frame"><iframe src="${own[view]}" scrolling="no"></iframe></div><figcaption><b>Their look, rebuilt</b> from Portable's data and the look measured on import · <a href="${own[view]}" target="_blank">open the whole site</a></figcaption></figure>
      <figure><div class="frame"><iframe src="${a.key}-${view}-portable.html" scrolling="no"></iframe></div><figcaption><b>Portable look</b> ${esc(d.palette)} palette, ${esc(d.headingFont)} type, ${d.desktopColumns} columns, captions ${esc(d.captions)}</figcaption></figure>
    </div>`).join('')}</section>`);
}
await writeFile(path.join(here, 'index.html'), `<!doctype html><html><head><meta charset="utf-8"><title>Portable: two looks for an imported site</title>
<style>body{font:14px/1.45 -apple-system,system-ui,sans-serif;background:#f2f2f0;color:#141414;margin:0;padding:32px 40px 80px}
h1{font-size:22px;font-weight:600} .lede{max-width:820px;color:#555;margin:8px 0 0} section{margin-top:48px} h2{font-size:18px;font-weight:600} h2 span{font-weight:400;color:#888;font-size:14px;margin-left:8px}
h3{font-size:13px;font-weight:500;color:#666;margin:20px 0 10px;text-transform:uppercase;letter-spacing:.04em} .row{display:grid;grid-template-columns:repeat(3,1fr);gap:20px}
figure{margin:0} .frame{position:relative;width:100%;aspect-ratio:1440/900;overflow:hidden;border:1px solid #d9d9d6;background:#fff}
.frame img{width:100%} .frame iframe{position:absolute;top:0;left:0;width:1440px;height:900px;border:0;transform-origin:0 0}
figcaption{margin-top:8px;color:#555} figcaption b{color:#141414;margin-right:4px}</style></head><body>
<h1>One imported site, two ways to draw it</h1>
<p class="lede">Each row uses the same imported data: projects, works, captions and bio in Portable's format. The middle column is the importer's renderer drawing it with the look it measured from their site (colours, type, spacing, columns, menu, how a project opens), nothing set by hand, and the whole site can be clicked through; the right column draws it with Portable's own look as portable-web renders it today (with a project page added).</p>
${rows.join('')}
<script>const fit=()=>document.querySelectorAll('.frame iframe').forEach(f=>f.style.transform='scale('+f.parentElement.clientWidth/1440+')');addEventListener('resize',fit);fit();</script>
</body></html>`);
console.log('wrote', path.join(here, 'index.html'));
