#!/usr/bin/env node
// Design brief: everything the rebuild agent would otherwise have to dig out
// of raw captures, measured up front and written as one readable file.
//
//   node src/design.mjs runs/<host>
//
// Reads  crawl/ (the pages captured in full), extract/pages.json, extract/theme.json
// Writes design/brief.md and design/*.jpg (reference crops sized for reading)
//
// The first rebuild spent most of its 18 minutes measuring colours, paddings
// and positions from pixels. This does that measuring in about a second.

import { mkdir, readFile, writeFile, access } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const readJson = async (f) => JSON.parse(await readFile(f, 'utf8'));
const exists = (f) => access(f).then(() => true, () => false);
const r0 = (n) => Math.round(n);
const median = (a) => (a.length ? [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)] : null);

const rect = (n) => `(${r0(n.rect.x)},${r0(n.rect.y)} ${r0(n.rect.w)}×${r0(n.rect.h)})`;
const boxText = (b) => !b ? '' : [b.bg && `bg ${b.bg}`, b.border && `border ${Object.entries(b.border).map(([k, v]) => `${k} ${v}`).join(', ')}`, b.radius && `radius ${b.radius}`, b.padding && `padding ${b.padding}`, b.backdrop && `backdrop ${b.backdrop}`, b.opacity != null && `opacity ${b.opacity}`, b.blend && `blend ${b.blend}`, b.position].filter(Boolean).join('; ');
const typeText = (s) => !s ? '' : `${s.fontSize}/${s.lineHeight} w${s.fontWeight} ${s.color}${s.textTransform !== 'none' ? ` ${s.textTransform}` : ''}${s.letterSpacing !== 'normal' ? ` ls ${s.letterSpacing}` : ''}`;
const line = (n) => `- ${rect(n)} ${n.tag === 'img' ? `IMG ${n.natural?.w}×${n.natural?.h}` : JSON.stringify(n.text.length > 70 ? n.text.slice(0, 67) + '…' : n.text)}${n.href ? ` → ${n.href}` : ''}${n.style ? ` · ${typeText(n.style)}` : ''}${n.box ? ` · ${boxText(n.box)}` : ''}`;
// Distinct painted boxes, most common first: "what kinds of surfaces exist here".
function boxKinds(boxes, limit = 8) {
  const kinds = new Map();
  for (const b of boxes) {
    const { rect: r, tag, inOverlay, hidden, ...style } = b;
    const key = boxText(style) + (r.w <= 4 ? ' [vertical rule]' : r.h <= 4 ? ' [horizontal rule]' : '');
    const k = kinds.get(key) || { count: 0, sample: b };
    k.count++;
    kinds.set(key, k);
  }
  return [...kinds.entries()].sort((a, b) => b[1].count - a[1].count).slice(0, limit).map(([key, k]) => `- ×${k.count} ${key}, e.g. <${k.sample.tag}> ${rect(k.sample)}`);
}

async function crop(src, out, top, height, width) {
  if (!(await exists(src))) return null;
  const m = await sharp(src).metadata();
  if (top >= m.height) return null;
  let img = sharp(src).extract({ left: 0, top, width: m.width, height: Math.min(height, m.height - top) });
  if (width && width < m.width) img = img.resize({ width });
  await img.jpeg({ quality: 82 }).toFile(out);
  return `\`${out}\` (rows ${top}–${Math.min(top + height, m.height)} of ${m.height})`;
}

export async function buildBrief(run) {
  const crawl = path.join(run, 'crawl');
  const out = path.join(run, 'design');
  await mkdir(out, { recursive: true });
  const site = await readJson(path.join(crawl, 'site.json'));
  const { pages, covers, origin } = await readJson(path.join(run, 'extract', 'pages.json'));
  const theme = (await exists(path.join(run, 'extract', 'theme.json'))) ? await readJson(path.join(run, 'extract', 'theme.json')) : null;
  const known = new Map(pages.map((p) => [p.url, p.id]));
  const home = site.pages.find((p) => p.slug === 'home') || site.pages[0];
  const samples = site.pages.filter((p) => p !== home && p.mode !== 'content' && known.has(p.url) && !p.desktop?.error);
  const md = [];
  const refs = [];

  md.push(`# Design brief: ${origin}`, '', 'Measured from the captures. Positions are `(x,y width×height)` in px; desktop is 1440 wide, mobile 390. Type is `size/line-height weight colour`.', '');

  if (theme) {
    md.push('## Already applied', '', 'The site in this directory already has these tokens in `src/styles/tokens.css`, and its font is chosen and self-hosted. Do not spend time re-deriving them; adjust only if a comparison shows one is wrong.', '',
      ...Object.entries(theme.tokens).map(([k, v]) => `- \`${k}: ${v}\``),
      `- Font: original uses **${theme.font.original}**${theme.font.substituted ? ` (not openly licensed); **${theme.font.used}** stands in. Tune letter-spacing if line breaks differ.` : ', which is openly licensed and used as is.'}`, '');
  }

  for (const vp of ['desktop', 'mobile']) {
    const f = path.join(crawl, home.dir, `dom-${vp}.json`);
    if (!(await exists(f))) continue;
    const dom = await readJson(f);
    const vis = dom.nodes.filter((n) => !n.hidden);
    const isWork = (n) => { try { const u = new URL(n.href, origin + '/'); return [...known.keys()].some((k) => decodeURI(new URL(k).pathname) === decodeURI(u.pathname)); } catch { return false; } };
    const workLinks = vis.filter((n) => n.text && n.href && isWork(n));
    const firstCell = Math.min(...vis.filter((n) => n.tag === 'img' && n.rect.w >= 80).map((n) => n.rect.y), ...workLinks.map((n) => n.rect.y), dom.scrollHeight);
    const header = vis.filter((n) => n.text && n.rect.y < firstCell - 4 && !isWork(n)).slice(0, 28);
    const footer = vis.filter((n) => n.text && n.rect.y > dom.scrollHeight - 220 && !isWork(n)).slice(0, 10);
    const cols = [...new Set(workLinks.map((n) => r0(n.rect.x)))].sort((a, b) => a - b);
    const rows = [...new Set(workLinks.map((n) => r0(n.rect.y)))].sort((a, b) => a - b);
    const pitch = median(rows.slice(1).map((y, i) => y - rows[i]).filter((d) => d > 30));
    md.push(`## Index, ${vp} (${dom.viewport.w}px wide, page ${r0(dom.scrollHeight)}px tall, background ${dom.background})`, '');
    if (home[vp]?.intro) md.push(`Intro splash: "${home[vp].intro.text}" on ${home[vp].intro.background}, clears after about ${home[vp].intro.seconds + 1}s. See the intro image below.`, '');
    md.push('**Above the works** (header, intro, controls):', ...header.map(line), '');
    md.push(`**Grid:** ${workLinks.length} work titles; title x positions ${cols.slice(0, 8).join(', ')} → ${cols.length} column(s); row pitch ${pitch ?? 'n/a'}px; first row of titles at y=${rows[0]}.`, '');
    md.push('First cells (image areas, then caption text on the same line as each title):');
    for (const l of workLinks.slice(0, Math.min(4, Math.max(2, cols.length)))) {
      const imgs = dom.nodes.filter((n) => n.tag === 'img' && n.rect.w >= 80 && n.rect.x + n.rect.w / 2 >= l.rect.x && n.rect.y < l.rect.y && l.rect.y - (n.rect.y + n.rect.h) < 260 && (cols.find((c) => c > l.rect.x) ?? Infinity) > n.rect.x + n.rect.w / 2);
      md.push(`- ${JSON.stringify(l.text)} title ${rect(l)} · ${typeText(l.style)}`);
      for (const im of imgs.slice(0, 3)) md.push(`  - image ${rect(im)} natural ${im.natural?.w}×${im.natural?.h}${im.hidden ? ' (hidden slide)' : ''}`);
      for (const t of vis.filter((n) => n.text && n !== l && Math.abs(n.rect.y - l.rect.y) < 8 && n.rect.x > l.rect.x && n.rect.x < (cols.find((c) => c > l.rect.x) ?? Infinity))) md.push(`  - ${rect(t)} ${JSON.stringify(t.text)} · ${typeText(t.style)}`);
    }
    md.push('', '**Painted surfaces on this page** (chips, panels, rules, cell borders):', ...boxKinds((dom.boxes || []).filter((b) => !b.inOverlay && !(b.rect.w >= dom.viewport.w && b.rect.h > 2000))), '');
    if (footer.length) md.push('**Footer:**', ...footer.map(line), '');
    const tucked = dom.nodes.filter((n) => n.hidden && n.text && !isWork(n));
    if (vp === 'desktop' && tucked.length > 5) {
      const xs = [...new Set(tucked.map((n) => r0(n.rect.x)))].sort((a, b) => a - b);
      md.push(`**Hidden until opened** (${tucked.length} text nodes; probably an info/about panel). Column x positions: ${xs.slice(0, 10).join(', ')}. Where it sits when open is given by these positions; first lines:`, ...tucked.slice(0, 10).map(line), '');
    }
    if (vp === 'desktop') {
      const n = Object.values(covers).map((c) => c.length);
      if (median(n) >= 2) md.push(`**Index cells are slideshows.** Each cell cycles several images; only the previous/current/next slide exist in the DOM at any time, so \`work.covers\` (${median(n)} per work) is a partial list. Size and populate cells from \`work.media\`, starting with \`work.cover\`.`, '');
      refs.push(await crop(path.join(crawl, home.dir, 'desktop.png'), path.join(out, 'index-desktop-top.jpg'), 0, 1800, 1200));
      refs.push(await crop(path.join(crawl, home.dir, 'desktop.png'), path.join(out, 'index-desktop-bottom.jpg'), Math.max(0, r0(dom.scrollHeight) - 1500), 1500, 1200));
      refs.push(await crop(path.join(crawl, home.dir, 'intro-desktop.png'), path.join(out, 'intro-desktop.jpg'), 0, 900, 900));
    } else {
      refs.push(await crop(path.join(crawl, home.dir, 'mobile.png'), path.join(out, 'index-mobile-top.jpg'), 0, 2400));
      refs.push(await crop(path.join(crawl, home.dir, 'mobile.png'), path.join(out, 'index-mobile-bottom.jpg'), Math.max(0, r0(dom.scrollHeight) - 1700), 1700));
    }
  }

  // Work pages: the first sample in detail, the others as reference images only.
  for (const [i, p] of samples.entries()) {
    const id = known.get(p.url);
    for (const vp of ['desktop', 'mobile']) {
      const f = path.join(crawl, p.dir, `dom-${vp}.json`);
      if (!(await exists(f))) continue;
      const dom = await readJson(f);
      const panel = !!dom.overlay;
      const shot = path.join(crawl, p.dir, panel ? `overlay-${vp}.png` : `${vp}.png`);
      refs.push(await crop(shot, path.join(out, `work-${id}-${vp}.jpg`), 0, vp === 'desktop' ? 2400 : 2600));
      if (vp === 'desktop' && panel) refs.push(await crop(path.join(crawl, p.dir, 'fold-desktop.png'), path.join(out, `work-${id}-desktop-fold.jpg`), 0, 900, 1200));
      if (i > 0) continue;
      const inside = dom.nodes.filter((n) => (panel ? n.inOverlay : true) && !n.hidden);
      const region = p[vp]?.shots?.overlay?.region;
      md.push(`## Work page, ${vp}: \`/${id}/\``, '');
      md.push(panel
        ? `Opens as a **panel over the index** (the index stays visible behind it). Scroll area ${JSON.stringify(dom.overlay.rect)}, content ${dom.overlay.scrollHeight}px tall${region ? `; the visible panel occupies x ${region.x}–${region.x + region.w}` : ''}. Positions below are relative to the scroll area.`
        : `A page of its own, ${r0(dom.scrollHeight)}px tall.`, '');
      md.push('**Text:**', ...inside.filter((n) => n.text).slice(0, 14).map(line), '');
      const media = inside.filter((n) => ['img', 'video', 'iframe'].includes(n.tag) && n.rect.w >= 40);
      const mx = [...new Set(media.map((n) => r0(n.rect.x)))].sort((a, b) => a - b);
      md.push(`**Media:** ${media.length} items; x positions ${mx.slice(0, 6).join(', ')} → ${mx.length} column(s); widths ${[...new Set(media.map((n) => r0(n.rect.w)))].slice(0, 5).join(', ')}. First items:`, ...media.slice(0, 6).map((n) => `- <${n.tag}> ${rect(n)}`), '');
      md.push('**Painted surfaces:**', ...boxKinds((dom.boxes || []).filter((b) => (panel ? b.inOverlay : true)), 6), '');
    }
  }

  md.push('## Reference images', '', 'Already cropped and sized for reading; open these instead of cropping the raw screenshots.', '', ...refs.filter(Boolean).map((r) => `- ${r}`), '');
  if (samples.length) md.push(`Pages captured in full (both widths), usable with the compare tool: home, ${samples.map((p) => known.get(p.url)).join(', ')}.`, '');
  await writeFile(path.join(out, 'brief.md'), md.join('\n'));
  return { brief: path.join(out, 'brief.md'), samples: samples.map((p) => known.get(p.url)), images: refs.filter(Boolean).length };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) { console.error('usage: node src/design.mjs runs/<host>'); process.exit(1); }
  const r = await buildBrief(path.resolve(process.argv[2]));
  console.log(`design brief: ${r.brief} (${r.images} reference images; samples: ${r.samples.join(', ')})`);
}
