#!/usr/bin/env node
// Brings a copied site's pictures and films home, so the copy no longer
// depends on the original host (which the artist may be about to leave).
//
//   node src/clone-media.mjs <clone dir> [--fetch-only | --apply]
//
// Two steps, so the slow one can run while the site is being looked at and
// changed:
//   fetch   reads every page for the pictures, films and sounds it shows,
//           downloads each to <clone>/dist/_portable/media/ and records
//           where each came from in <clone>/media.json
//   apply   points the pages (and saved stylesheets) at the saved files
// With neither flag it does both.
//
// A picture offered at many sizes is kept at two: the largest up to 2600px
// wide, and one near 900px for small screens. Films over 150 MB are left
// where they are, and so is anything that could not be fetched.
import { readFile, writeFile, readdir, mkdir, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import sharp from 'sharp';

const args = process.argv.slice(2);
const cloneDir = path.resolve(args.find((a) => !a.startsWith('--')) || '');
if (!args.find((a) => !a.startsWith('--'))) { console.error('usage: node src/clone-media.mjs <clone dir> [--fetch-only | --apply]'); process.exit(1); }
const dist = path.join(cloneDir, 'dist');
const mediaDir = path.join(dist, '_portable', 'media');
const mapFile = path.join(cloneDir, 'media.json');
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';
const unamp = (s) => s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
const amp = (s) => s.replace(/&/g, '&amp;');
const remote = (u) => /^https?:\/\//i.test(u);
const FONT = /\.(woff2?|ttf|otf|eot)(?=$|[?#])/i;
const EXT = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/avif': '.avif', 'image/gif': '.gif', 'image/svg+xml': '.svg', 'image/x-icon': '.ico', 'image/vnd.microsoft.icon': '.ico', 'video/mp4': '.mp4', 'video/webm': '.webm', 'video/quicktime': '.mov', 'audio/mpeg': '.mp3', 'audio/mp4': '.m4a', 'audio/wav': '.wav', 'application/pdf': '.pdf' };

// The choices in a srcset, read the way a browser reads them (an address may hold commas).
function parseSrcset(v) {
  const out = [];
  let s = v;
  for (;;) {
    s = s.replace(/^[\s,]+/, '');
    if (!s) break;
    let u = s.match(/^\S+/)[0];
    s = s.slice(u.length);
    if (/,$/.test(u)) { out.push({ u: u.replace(/,+$/, ''), d: '' }); continue; }
    const d = s.match(/^[^,]*/)[0];
    s = s.slice(d.length);
    out.push({ u, d: d.trim() });
  }
  return out;
}
// Which of those to keep: by width, the largest up to 2600 and the one nearest 900; by density, 1x and 2x.
function keepers(list) {
  const c = list.filter((x) => remote(x.u));
  if (c.length <= 2) return c;
  const w = c.filter((x) => /^\d+w$/.test(x.d)).map((x) => ({ ...x, n: parseInt(x.d, 10) }));
  if (w.length === c.length) {
    const fit = w.filter((x) => x.n <= 2600);
    const big = (fit.length ? fit : w).reduce((a, b) => ((fit.length ? b.n > a.n : b.n < a.n) ? b : a));
    const mid = w.reduce((a, b) => (Math.abs(b.n - 900) < Math.abs(a.n - 900) ? b : a));
    return [...new Set([mid, big])].sort((a, b) => a.n - b.n);
  }
  const x = c.filter((v) => /^[\d.]+x$/.test(v.d)).map((v) => ({ ...v, n: parseFloat(v.d) }));
  if (x.length === c.length) return x.filter((v) => v.n === 1 || v.n === 2).length ? x.filter((v) => v.n === 1 || v.n === 2) : x.slice(0, 2);
  return c.slice(0, 2);
}
const SRCSET_ATTR = /\ssrcset="([^"]*)"/gi;
const TAG = /<(img|source|video|audio|image|use|link|input|embed|object)\b[^>]*>/gi;
const attr = (tag, name) => { const m = new RegExp(`\\s${name}="([^"]*)"`, 'i').exec(tag); return m ? unamp(m[1]).trim() : null; };
const CSS_URL = /url\(\s*(?:&quot;|["'])?([^"')]+?)(?:&quot;|["'])?\s*\)/gi;

async function files() {
  const html = [], css = [];
  const walk = async (d) => { for (const e of await readdir(d, { withFileTypes: true })) { if (e.name === '.git' || e.name === 'media' || e.name === 'uploads') continue; const p = path.join(d, e.name); if (e.isDirectory()) await walk(p); else if (e.name === 'index.html') html.push(p); else if (e.name.endsWith('.css')) css.push(p); } };
  await walk(dist);
  return { html, css };
}

function wanted(text, isCss) {
  const urls = new Set();
  const add = (u) => { if (u && remote(u) && !FONT.test(u)) urls.add(u); };
  for (const m of text.matchAll(CSS_URL)) add(unamp(m[1]).trim());
  if (isCss) return urls;
  for (const m of text.matchAll(TAG)) {
    const tag = m[0], name = m[1].toLowerCase();
    if (name === 'link') { if (/rel="[^"]*(icon|apple-touch)/i.test(tag)) add(attr(tag, 'href')); continue; }
    if (name === 'image' || name === 'use') { add(attr(tag, 'href')); add(attr(tag, 'xlink:href')); continue; }
    if (name === 'input' && !/type="image"/i.test(tag)) continue;
    for (const k of ['src', 'poster', 'data-src', 'data-image', 'data']) add(attr(tag, k));
  }
  for (const m of text.matchAll(SRCSET_ATTR)) for (const k of keepers(parseSrcset(unamp(m[1])))) add(k.u);
  return urls;
}

async function fetchAll() {
  await mkdir(mediaDir, { recursive: true });
  const info = JSON.parse(await readFile(path.join(cloneDir, 'pages.json'), 'utf8'));
  const { html, css } = await files();
  const urls = new Set();
  for (const f of html) for (const u of wanted(await readFile(f, 'utf8'), false)) urls.add(u);
  for (const f of css) for (const u of wanted(await readFile(f, 'utf8'), true)) urls.add(u);
  let map = {};
  try { map = JSON.parse(await readFile(mapFile, 'utf8')); } catch {}
  const todo = [...urls].filter((u) => !map[u]);
  let done = 0, failed = 0, bytes = 0;
  const total = todo.length;
  console.log(`[0/${total}] pictures and films to save`);
  const one = async (u) => {
    const ctl = new AbortController();
    const film = /\.(mp4|webm|mov|m4v)(?=$|[?#])/i.test(u);
    const timer = setTimeout(() => ctl.abort(), film ? 240000 : 40000);
    try {
      // Squarespace hands over the full original when no size is asked for; 2500px wide is plenty.
      const ask = /squarespace-cdn\.com|sqspcdn\.com/.test(u) && !/[?&]format=/.test(u) && !film ? u + (u.includes('?') ? '&' : '?') + 'format=2500w' : u;
      const res = await fetch(ask, { headers: { 'user-agent': UA, referer: info.url, accept: film ? '*/*' : 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8' }, signal: ctl.signal, redirect: 'follow' });
      if (!res.ok) throw new Error(`status ${res.status}`);
      const type = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      if (/text\/html|application\/json/.test(type)) throw new Error('not a media file');
      const len = Number(res.headers.get('content-length') || 0);
      if (len > 150e6) throw new Error('too large');
      let body = Buffer.from(await res.arrayBuffer());
      if (body.length > 150e6 || body.length < 20) throw new Error('unusable size');
      // A camera original (7000px, 20MB) shows no better than 2600px on any screen: kept at that.
      if (/^image\/(jpeg|png|webp)$/.test(type) && body.length > 900e3) body = await fit(body, type);
      const ext = EXT[type] || (new URL(u).pathname.match(/\.(jpe?g|png|webp|avif|gif|svg|ico|mp4|webm|mov|mp3|m4a|wav|pdf)$/i)?.[0].toLowerCase()) || (type.startsWith('image/') ? '.img' : '.bin');
      // Named for what is in it, so one picture reached by two addresses is held once.
      const name = createHash('sha1').update(body).digest('hex').slice(0, 16) + ext;
      await writeFile(path.join(mediaDir, name), body);
      map[u] = `/_portable/media/${name}`;
      bytes += body.length;
    } catch { failed++; }
    finally { clearTimeout(timer); done++; if (done % 5 === 0 || done === total) console.log(`[${done}/${total}]`); if (done % 40 === 0) await writeFile(mapFile, JSON.stringify(map)).catch(() => {}); }
  };
  let i = 0;
  await Promise.all(Array.from({ length: 8 }, async () => { while (i < todo.length) await one(todo[i++]); }));
  await writeFile(mapFile, JSON.stringify(map));
  console.log(`saved ${total - failed} of ${total} (${(bytes / 1e6).toFixed(1)} MB)${failed ? `, ${failed} left where they are` : ''}`);
}

const LONG = 2600;
async function fit(body, type) {
  try {
    const img = sharp(body, { failOn: 'none' });
    const m = await img.metadata();
    if (!m.width || Math.max(m.width, m.height) <= LONG) return body;
    const out = await img.rotate().resize({ width: LONG, height: LONG, fit: 'inside', withoutEnlargement: true })
      [type === 'image/png' ? 'png' : type === 'image/webp' ? 'webp' : 'jpeg']({ quality: 86, ...(type === 'image/jpeg' ? { mozjpeg: true } : {}) }).toBuffer();
    return out.length < body.length ? out : body;
  } catch { return body; }
}

async function apply() {
  const map = JSON.parse(await readFile(mapFile, 'utf8'));
  const { html, css } = await files();
  // Every address in the text that we hold a saved file for, however it is written down.
  const swap = (text, escaped) => text.replace(/https?:\/\/[^\s"'()<>]+/g, (m) => {
    let raw = escaped ? unamp(m) : m;
    // Inside a style attribute an address can end in an escaped quote.
    let tail = '';
    const q = /(&quot;|&#39;)$/.exec(m);
    if (escaped && q) { tail = q[1]; raw = unamp(m.slice(0, -q[1].length)); }
    if (map[raw]) return map[raw] + tail;
    const trimmed = raw.replace(/,+$/, '');
    return trimmed !== raw && map[trimmed] ? map[trimmed] + raw.slice(trimmed.length) + tail : m;
  });
  let changed = 0;
  // Recorded viewers (text/pt-html) work out each picture's address from pieces of the original
  // addresses (its id, its file name), so they keep the original ones. The page carries its own
  // original → saved list (pt-media), and runtime.js points what it builds at the saved file.
  const TEMPLATE = /<script type="(?:text\/pt-html"[^>]*|application\/json" id="pt-states")>[\s\S]*?<\/script>/g;
  const MEDIA = /<script type="application\/json" id="pt-media">([\s\S]*?)<\/script>\n?/;
  for (const f of html) {
    const before = await readFile(f, 'utf8');
    let own = {};
    try { own = JSON.parse(before.match(MEDIA)?.[1] || '{}'); } catch {}
    for (const m of before.replace(MEDIA, '').matchAll(/https?:\/\/[^\s"'()<>]+/g)) {
      const raw = unamp(m[0]).replace(/(&quot;|&#39;|,)+$/, '');
      if (map[raw]) own[raw] = map[raw];
    }
    const held = [];
    // A long list of sizes becomes the two that were saved.
    let text = before.replace(MEDIA, '').replace(TEMPLATE, (m) => `\u0000pt${held.push(m) - 1}\u0000`).replace(SRCSET_ATTR, (m, v) => {
      const kept = keepers(parseSrcset(unamp(v))).filter((k) => map[k.u]);
      return kept.length ? ` srcset="${kept.map((k) => [map[k.u], k.d].filter(Boolean).join(' ')).join(', ')}"` : m;
    });
    text = swap(text, true).replace(/\u0000pt(\d+)\u0000/g, (m, i) => held[Number(i)]);
    if (held.length && Object.keys(own).length) {
      const list = `<script type="application/json" id="pt-media">${JSON.stringify(own).replace(/</g, '\\u003c')}</script>\n`;
      text = text.includes('</body>') ? text.replace(/<\/body>(?![\s\S]*<\/body>)/, `${list}</body>`) : text + list;
    }
    if (text !== before) { await writeFile(f, text); changed++; }
  }
  for (const f of css) {
    const before = await readFile(f, 'utf8');
    const text = swap(before, false);
    if (text !== before) { await writeFile(f, text); changed++; }
  }
  let size = 0;
  try { for (const e of await readdir(mediaDir)) size += (await stat(path.join(mediaDir, e))).size; } catch {}
  console.log(`pointed ${changed} files at the saved pictures (${(size / 1e6).toFixed(1)} MB held)`);
}

if (!args.includes('--apply')) await fetchAll();
if (!args.includes('--fetch-only')) await apply();
