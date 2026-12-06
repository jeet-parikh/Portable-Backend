#!/usr/bin/env node
// Portable, the web app: paste a link, watch the site being copied, check the
// copy against the original, change it, publish it.
//
//   node app/server.mjs            http://127.0.0.1:4500
//
// No dependencies. Each site lives in app/data/sites/<id>/clone/:
//   dist/        the copied site, one index.html per page; _phone/ holds the
//                same pages as a phone is given them; _portable/ our files
//   original/    a picture of each original page, for the side-by-side check
//   pages.json   what was copied
//   state.json   where the artist is: confirmed, pictures saved, published
// dist/ is its own git repository: every change is one commit, so any change
// can be undone.
//
// The copy is previewed at http://<id>.localhost:4500/ (desktop) and
// http://m.<id>.localhost:4500/ (the phone copy).

import { createServer } from 'node:http';
import { spawn, execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const dataDir = path.join(here, 'data', 'sites');
const importer = path.join(root, 'importer', 'src');
const PORT = Number(process.env.PORT || 4500);
const exists = (f) => access(f).then(() => true, () => false);
const readJson = async (f, d) => { try { return JSON.parse(await readFile(f, 'utf8')); } catch (e) { if (d !== undefined) return d; throw e; } };
await mkdir(dataDir, { recursive: true });

const safeId = (id) => (/^[a-z0-9][a-z0-9.-]{0,80}$/.test(id) && !id.includes('..') ? id : null);
const cloneDir = (id) => path.join(dataDir, id, 'clone');
const distDir = (id) => path.join(cloneDir(id), 'dist');
const isSite = (id) => exists(path.join(cloneDir(id), 'pages.json'));
// Two kinds of copy. A "live" copy keeps the site's own scripts (hand-made sites, where the
// behaviour lives in those scripts); a "static" copy is the finished page without them (sites
// made on a builder). They are changed differently: see changeText and changePicture.
const isLive = async (id) => (await readJson(path.join(cloneDir(id), 'pages.json'), {}))?.mode === 'live';
const shotName = (key) => (key === '/' ? 'home' : key.slice(1).replace(/\//g, '--'));
const readState = (id) => readJson(path.join(cloneDir(id), 'state.json'), {});
const writeState = async (id, patch) => { const s = { ...(await readState(id)), ...patch }; await writeFile(path.join(cloneDir(id), 'state.json'), JSON.stringify(s, null, 1)); return s; };
// While a copy is still being made, the list is of what is there so far.
const partialOf = (id) => readJson(path.join(cloneDir(id), 'pages.partial.json'), null);
const pagesOf = async (id) => ((await readJson(path.join(cloneDir(id), 'pages.json'), null)) || (await partialOf(id)) || { pages: [] }).pages.filter((p) => p.bytes);

// ---------- one thing at a time per site ----------
// Changes, the picture-saving job's rewrite, undo and publish all touch the same files.
const queues = new Map();
function locked(id, fn) {
  const run = (queues.get(id) || Promise.resolve()).then(fn, fn);
  queues.set(id, run.catch(() => {}));
  return run;
}

// ---------- history: every change is a commit in the site's own repository ----------
const git = (id, ...args) => new Promise((resolve, reject) => execFile('git', ['-c', 'user.name=Portable', '-c', 'user.email=portable@localhost', '-c', 'commit.gpgsign=false', ...args], { cwd: distDir(id), maxBuffer: 20e6 }, (err, out, stderr) => (err ? reject(new Error((stderr || String(err)).trim().split('\n').slice(-2).join(' '))) : resolve(out))));
async function commit(id, message) {
  if (!(await exists(path.join(distDir(id), '.git')))) await git(id, 'init', '-q');
  await git(id, 'add', '-A');
  const dirty = (await git(id, 'status', '--porcelain')).trim();
  if (!dirty) return false;
  await git(id, 'commit', '-q', '-m', message);
  return true;
}
async function history(id) {
  if (!(await exists(path.join(distDir(id), '.git')))) return [];
  const out = await git(id, 'log', '--format=%H%x09%ct%x09%s', '-n', '400').catch(() => '');
  // The first commit is the copy itself; commits marked [auto] are ours (saving pictures), not the artist's.
  return out.trim().split('\n').filter(Boolean).map((l) => { const [hash, at, ...s] = l.split('\t'); return { hash, at: Number(at) * 1000, what: s.join('\t') }; });
}

// ---------- import ----------
const jobs = new Map(); // id -> { status, done, total, log, error, startedAt, seconds }
const media = new Map(); // id -> { status: 'saving'|'done'|'failed', done, total }
function startImport(url) {
  const u = new URL(/^https?:\/\//.test(url) ? url : `https://${url}`);
  const id = safeId(u.host.replace(/^www\./, '').toLowerCase());
  if (!id) throw new Error('That does not look like a website address.');
  if (jobs.get(id)?.status === 'importing') return id;
  const job = { id, url: u.href, status: 'importing', log: '', startedAt: Date.now(), done: 0, total: 0 };
  jobs.set(id, job);
  media.delete(id);
  const out = path.join(dataDir, id);
  const run = (file, args) => new Promise((resolve) => {
    job.done = 0; job.total = 0;
    const child = spawn('node', [path.join(importer, file), u.href, '--out', out, ...args], { cwd: path.join(root, 'importer') });
    const onData = (buf) => {
      job.log = (job.log + buf.toString()).slice(-20000);
      for (const m of buf.toString().matchAll(/\[(\d+)\/(\d+)\]/g)) { job.done = Number(m[1]); job.total = Math.max(job.total, Number(m[2])); }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('close', resolve);
  });
  (async () => {
    // A site made on a builder (Squarespace, Cargo, Wix …) is copied as finished pages, with the
    // builder's interactions captured and replayed. Anything else is hand-made: its own scripts
    // are what make it behave as it does, so they are kept, with everything they load.
    const { platformOf } = await import(path.join(importer, 'clone-live.mjs'));
    const kind = await platformOf(u.href).catch(() => ({ platform: 'unknown' }));
    job.platform = kind.platform;
    let code = 1;
    if (!kind.platform || kind.platform === 'wordpress') {
      job.mode = 'live';
      code = await run('clone-live.mjs', []);
      // The live copy checks itself with the original out of reach. If it does not hold up
      // (pages that will not load, things missing), the finished-page copy is the safer one.
      if (code !== 0) {
        job.log += `\n[live copy did not pass its check (exit ${code}); copying as finished pages instead]\n`;
        await rm(path.join(out, 'clone'), { recursive: true, force: true }).catch(() => {});
      }
    }
    if (code !== 0) { job.mode = 'static'; code = await run('clone.mjs', []); }
    job.seconds = Math.round((Date.now() - job.startedAt) / 100) / 10;
    if (code === 0) {
      await locked(id, () => commit(id, `Copied from ${u.host}`)).catch(() => {});
      job.status = 'ready';
      // A live copy already holds every file it uses; a static one fetches its pictures now,
      // in the background, while the artist is already looking at the copy.
      if (job.mode === 'live') { media.set(id, { status: 'done', done: 0, total: 0 }); await writeState(id, { mediaSaved: true }); }
      else saveMedia(id);
      return;
    }
    job.status = 'failed';
    // Say what went wrong in the importer's own plain words when it gave any.
    const lines = job.log.trim().split('\n');
    const plain = lines.filter((l) => /^Could not load|is not open to visitors/.test(l)).at(-1);
    job.error = plain ? plain.replace(/^Could not load (\S+): .*?\. /, 'We couldn’t reach $1. ') : 'Something went wrong while copying the site. Try again; if it keeps happening, the site may be blocking automated visits.';
  })().catch((e) => { job.status = 'failed'; job.error = 'Something went wrong while copying the site. Try again.'; job.log += String(e?.stack || e); });
  return id;
}
function saveMedia(id) {
  if (media.get(id)?.status === 'saving') return;
  const m = { status: 'saving', done: 0, total: 0 };
  media.set(id, m);
  const child = spawn('node', [path.join(importer, 'clone-media.mjs'), cloneDir(id), '--fetch-only'], { cwd: path.join(root, 'importer') });
  let log = '';
  const onData = (buf) => { log = (log + buf).slice(-4000); for (const x of buf.toString().matchAll(/\[(\d+)\/(\d+)\]/g)) { m.done = Number(x[1]); m.total = Number(x[2]); } };
  child.stdout.on('data', onData); child.stderr.on('data', onData);
  child.on('close', async (code) => {
    if (code !== 0) { m.status = 'failed'; m.error = log.trim().split('\n').at(-1); return; }
    // The rewrite is quick and must not cross a change being made.
    try {
      await locked(id, async () => {
        await new Promise((resolve, reject) => execFile('node', [path.join(importer, 'clone-media.mjs'), cloneDir(id), '--apply'], { cwd: path.join(root, 'importer'), maxBuffer: 20e6 }, (err, out, se) => (err ? reject(new Error(se || String(err))) : resolve(out))));
        await commit(id, '[auto] Saved pictures with the site');
      });
      m.status = 'done';
      await writeState(id, { mediaSaved: true });
    } catch (e) { m.status = 'failed'; m.error = String(e.message).split('\n')[0]; }
  });
}

async function summary(id) {
  let job = jobs.get(id);
  const site = await isSite(id);
  // A finished copy whose folder has since been removed is gone: forget it.
  if (job && job.status !== 'importing' && !site) { jobs.delete(id); media.delete(id); job = undefined; }
  const out = { id, status: job?.status || (site ? 'ready' : 'missing'), done: job?.done ?? 0, total: job?.total ?? 0, error: job?.error || null, url: job?.url || null, seconds: job?.seconds ?? null };
  if (out.status === 'importing') { out.elapsed = Math.round((Date.now() - job.startedAt) / 100) / 10; out.early = await exists(path.join(cloneDir(id), 'original', 'home', 'fold.jpg'));
    // Once the first pages are in (the ones shown side by side), they can be looked at while the rest follow.
    const part = await partialOf(id);
    const got = part ? part.pages.filter((p) => p.bytes) : [];
    out.look = got.length >= Math.min(8, Math.max(job.total, 2)) && (Date.now() - job.startedAt) > 15000;
    if (out.look) Object.assign(out, { title: (got[0]?.title || id).trim(), pages: got.length });
    return out;
  }
  if (!site) return out;
  const info = await readJson(path.join(cloneDir(id), 'pages.json'));
  const ok = info.pages.filter((p) => p.bytes);
  const st = await readState(id);
  const m = media.get(id);
  Object.assign(out, {
    title: (ok[0]?.title || id).trim(), pages: ok.length, notCopied: (info.notCopied || []).length, url: out.url || info.url, seconds: out.seconds ?? info.seconds,
    confirmed: !!st.confirmed, published: st.published || null,
    media: m ? { status: m.status, done: m.done, total: m.total, error: m.error } : { status: st.mediaSaved ? 'done' : 'waiting' },
  });
  return out;
}

// ---------- changes ----------
const escText = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/ /g, '&nbsp;');
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
async function htmlFiles(id, pagePath, everywhere) {
  const dist = distDir(id);
  if (!everywhere) {
    const rel = path.join(decodeURIComponent(pagePath).replace(/^\/+/, ''), 'index.html');
    const files = [path.join(dist, rel), path.join(dist, '_phone', rel)];
    return (await Promise.all(files.map(async (f) => ((await exists(f)) && path.normalize(f).startsWith(dist) ? f : null)))).filter(Boolean);
  }
  const out = [];
  const walk = async (d) => { for (const e of await readdir(d, { withFileTypes: true })) { if (e.name === '_portable' || e.name === '.git') continue; const p = path.join(d, e.name); if (e.isDirectory()) await walk(p); else if (e.name === 'index.html') out.push(p); } };
  await walk(dist);
  return out;
}

// A text change: the words of one piece of text, as they stand in the page, swapped for new ones.
// `nth`/`of`: which of the identical pieces on the page was meant; when the page file agrees on
// how many there are, only that one changes, otherwise all of them do.
// A live copy is drawn by the site's own scripts, so the words and pictures it shows cannot be
// changed in the HTML (the scripts would draw the old ones again). Its changes are kept in
// _portable/edits.json, which the copy's runtime keeps applying as the page is drawn.
async function liveEdits(id, fn) {
  const f = path.join(distDir(id), '_portable', 'edits.json');
  const e = await readJson(f, null) || {};
  e.text ||= []; e.images ||= [];
  fn(e);
  await writeFile(f, JSON.stringify(e, null, 1) + '\n');
}
async function changeText(id, args) {
  if (await isLive(id)) {
    const { page, old, text, everywhere } = args;
    if (typeof old !== 'string' || typeof text !== 'string' || !old.trim()) throw new Error('Nothing to change.');
    const o = old.trim(), n = text.trim().replace(/\s+/g, ' ');
    // Short words that stand on most pages (menu, name, footer) change everywhere, as in a static copy.
    let all = !!everywhere;
    if (!all && o.length <= 40) {
      const pages = await pagesOf(id);
      let has = 0;
      for (const p of pages) { const h = await readFile(path.join(distDir(id), p.path.replace(/^\/+/, ''), p.path.endsWith('.html') ? '' : 'index.html'), 'utf8').catch(() => ''); if (h.toLowerCase().includes(o.toLowerCase())) has++; }
      if (pages.length >= 3 && has / pages.length >= 0.7) all = true;
    }
    const key = page ? decodeURIComponent(page).replace(/\/+$/, '') || '/' : '/';
    await liveEdits(id, (e) => {
      // A second change to the same words replaces the first rather than piling up.
      e.text = e.text.filter((t) => !(t.new === o && (all ? !t.page : t.page === key)));
      const was = e.text.find((t) => t.old === o && (all ? !t.page : t.page === key));
      if (was) was.new = n; else e.text.push(all ? { old: o, new: n } : { old: o, new: n, page: key });
    });
    const short = (x) => (x.length > 40 ? x.slice(0, 40) + '…' : x);
    await commit(id, `Text: “${short(o)}” → “${short(n)}”`);
    return { files: 1, everywhere: all };
  }
  return changeTextStatic(id, args);
}
async function changeTextStatic(id, { page, old, text, nth, of, everywhere }) {
  if (typeof old !== 'string' || typeof text !== 'string' || !old.trim()) throw new Error('Nothing to change.');
  // Matched on the words alone: the same label often sits in the page twice (the menu, and the
  // phone menu) with different spacing around it, and each keeps its own spacing.
  const from = escText(old.trim()), to = escText(text.trim().replace(/\s+/g, ' '));
  const re = new RegExp(`(>\\s*)${escRe(from).replace(/\s+/g, '\\s+')}(?=\\s*<)`, 'g');
  // A short label that stands on nearly every page (a menu word on a site whose menu is not marked
  // up as one) is the same thing everywhere, and changes everywhere.
  if (!everywhere && old.trim().length <= 40) {
    const all = (await htmlFiles(id, '/', true)).filter((f) => !f.includes(`${path.sep}_phone${path.sep}`));
    let has = 0;
    for (const f of all) { re.lastIndex = 0; if (re.test(await readFile(f, 'utf8'))) has++; }
    re.lastIndex = 0;
    if (all.length >= 3 && has / all.length >= 0.7) everywhere = true;
  }
  let changed = 0;
  for (const f of await htmlFiles(id, page, everywhere)) {
    const html = await readFile(f, 'utf8');
    const count = (html.match(re) || []).length;
    if (!count) continue;
    let i = 0;
    const one = !everywhere && Number.isInteger(nth) && of === count;
    const next = html.replace(re, (m, lead) => (one && i++ !== nth ? m : `${lead}${to}`));
    if (next !== html) { await writeFile(f, next); changed++; }
  }
  if (!changed) throw new Error('We couldn’t find that text in the page. Try describing the change in words instead.');
  const short = (s) => (s.trim().length > 40 ? s.trim().slice(0, 40) + '…' : s.trim());
  await commit(id, `Text: “${short(old)}” → “${short(text)}”`);
  return { files: changed, everywhere: !!everywhere };
}

// What makes two addresses the same picture at different sizes: its file name (for Wix, its media id).
function pictureKey(src) {
  let u; try { u = new URL(src, 'http://x'); } catch { return null; }
  const segs = u.pathname.split('/').filter(Boolean).map((s) => { try { return decodeURIComponent(s); } catch { return s; } });
  const wix = segs.indexOf('media');
  if (/wixstatic/.test(u.host) && wix >= 0 && segs[wix + 1]) return segs[wix + 1];
  const last = segs.at(-1) || '';
  if (!last) return null;
  return last.replace(/\.\w{2,5}$/, '').length < 6 && segs.length > 1 ? `${segs.at(-2)}/${last}` : last;
}
// A picture change: every address of that picture, at any size, on every page, becomes the new file.
async function changePicture(id, args) {
  if (!(await isLive(id))) return changePictureStatic(id, args);
  const { src, data, name } = args;
  const m = /^data:(image\/(png|jpeg|webp|gif|avif|svg\+xml));base64,(.+)$/s.exec(data || '');
  if (!src || !m) throw new Error('That file is not a picture we can use.');
  const body = Buffer.from(m[3], 'base64');
  if (body.length > 30e6) throw new Error('That picture is over 30 MB. Use a smaller one.');
  const ext = { png: '.png', jpeg: '.jpg', webp: '.webp', gif: '.gif', avif: '.avif', 'svg+xml': '.svg' }[m[2]];
  const file = `${createHash('sha1').update(body).digest('hex').slice(0, 14)}${ext}`;
  await mkdir(path.join(distDir(id), '_portable', 'uploads'), { recursive: true });
  await writeFile(path.join(distDir(id), '_portable', 'uploads', file), body);
  const local = `/_portable/uploads/${file}`;
  // The picture as the page showed it: its place in the copy, or the address the site asked for.
  let at = src;
  try { const u = new URL(src, 'http://x'); at = u.host === 'x' || /\.localhost(:\d+)?$/.test(u.host) ? u.pathname + u.search : u.href; } catch {}
  // One picture is often several files (one per size); the record of the copy says which go together.
  const live = await readJson(path.join(cloneDir(id), 'live.json'), {});
  const plain = (x) => { try { return decodeURIComponent(x); } catch { return x; } };
  const group = (live.images || []).find((g) => (g.files || []).some((f) => plain(f.path) === plain(at.split('?')[0]) || f.url === at || f.url === src));
  const match = group ? group.key : at;
  await liveEdits(id, (e) => {
    e.images = e.images.filter((x) => x.match !== match && x.to !== src.replace(/^https?:\/\/[^/]+/, ''));
    e.images.push({ match, to: local });
  });
  await commit(id, `Picture replaced${name ? `: ${String(name).slice(0, 60)}` : ''}`);
  return { files: 1, src: local };
}
async function changePictureStatic(id, { src, data, name }) {
  const key = pictureKey(src);
  const m = /^data:(image\/(png|jpeg|webp|gif|avif|svg\+xml));base64,(.+)$/s.exec(data || '');
  if (!key || !m) throw new Error('That file is not a picture we can use.');
  const body = Buffer.from(m[3], 'base64');
  if (body.length > 30e6) throw new Error('That picture is over 30 MB. Use a smaller one.');
  const ext = { png: '.png', jpeg: '.jpg', webp: '.webp', gif: '.gif', avif: '.avif', 'svg+xml': '.svg' }[m[2]];
  const file = `${createHash('sha1').update(body).digest('hex').slice(0, 14)}${ext}`;
  await mkdir(path.join(distDir(id), '_portable', 'uploads'), { recursive: true });
  await writeFile(path.join(distDir(id), '_portable', 'uploads', file), body);
  const local = `/_portable/uploads/${file}`;
  // Any address (absolute, or one of ours) that names this picture, wherever it sits: src, srcset, style.
  // Once pictures are saved with the site, one picture is several files (a size for phones, a larger
  // one), each named for its contents. The record of where each came from says which belong together.
  const keys = new Set([key]);
  const m2 = /\/_portable\/media\/[^?#\s"']+/.exec(src);
  if (m2) {
    let map = {};
    try { map = JSON.parse(await readFile(path.join(cloneDir(id), 'media.json'), 'utf8')); } catch {}
    const from = new Set(Object.entries(map).filter(([, l]) => l === m2[0]).map(([u]) => pictureKey(u)).filter(Boolean));
    for (const [u, l] of Object.entries(map)) if (from.has(pictureKey(u))) { keys.add(pictureKey(l)); keys.add(pictureKey(u)); }
  }
  const enc = [...new Set([...keys].flatMap((k) => [k, encodeURI(k), encodeURIComponent(k)]))].map(escRe).join('|');
  const re = new RegExp(`(?:https?:)?//[^\\s"'()<>]*?(?:${enc})[^\\s"'()<>]*|/_portable/[^\\s"'()<>]*?(?:${enc})[^\\s"'()<>]*`, 'g');
  let changed = 0;
  for (const f of await htmlFiles(id, '/', true)) {
    const html = await readFile(f, 'utf8');
    const next = html.replace(re, local);
    if (next !== html) { await writeFile(f, next); changed++; }
  }
  if (!changed) throw new Error('We couldn’t find that picture in the pages. Try describing the change in words instead.');
  await commit(id, `Picture replaced${name ? `: ${String(name).slice(0, 60)}` : ''}`);
  return { files: changed, src: local };
}

// A change asked for in words: a coding agent edits the copied pages.
const modelAvailable = () => new Promise((resolve) => execFile('claude', ['auth', 'status'], (err, out) => { try { resolve(!err && JSON.parse(out).loggedIn === true); } catch { resolve(false); } }));
const asking = new Map(); // id -> { request, startedAt, note }
// One stylesheet every page loads last, for changes to the look of the whole site.
// Copies made before this existed get it added the first time it is needed.
async function ensureEdits(id) {
  const file = path.join(distDir(id), '_portable', 'edits.css');
  const tag = '<link rel="stylesheet" href="/_portable/edits.css" data-pt="shared">';
  try {
    if (!(await exists(file))) await writeFile(file, '/* Changes to the look of the whole site go here. Every page loads this file last. */\n');
    let all = true;
    for (const f of await htmlFiles(id, '/', true)) {
      const t = await readFile(f, 'utf8');
      if (t.includes('/_portable/edits.css')) continue;
      const at = t.indexOf('</head>');
      if (at < 0) { all = false; continue; }
      await writeFile(f, t.slice(0, at) + tag + t.slice(at));
    }
    await commit(id, '[auto] Added the site-wide style file');
    return all;
  } catch { return false; }
}

// The instructions for a live copy, where the pages are drawn by the site's own scripts.
function livePrompt({ pages, page, request, target }) {
  return `You are changing an artist's portfolio website for them. This folder is the whole site: the site's own pages and scripts, kept as they were, with everything they load. The pages are drawn by the site's own JavaScript when they open, so the HTML files are only a starting point: changing words or pictures in them does not work, because the scripts draw the old ones again.

The site has ${pages.length} pages: ${pages.slice(0, 40).map((p) => p.path).join(' ')}${pages.length > 40 ? ' …' : ''}

The artist is looking at the page ${page || '/'} and asks:

"${request.trim()}"
${target?.html ? `\nThey pointed at this element on that page${target.label ? ` (${target.label})` : ''}:\n\n${String(target.html).slice(0, 3000)}\n` : ''}
How to make changes here (these are the only two places to change anything):
- How things look (colours, sizes, spacing, type, hiding something): add CSS rules to ./_portable/edits.css. Every page loads that file last. Write selectors that match only what was asked about (use classes and structure you can see in the element above or find with Grep in the HTML), and use !important where the site's own styles would otherwise win.
- Words and pictures: edit ./_portable/edits.json, which is applied to the page as it is drawn. Its format:
  { "text": [ { "old": "words as they are now", "new": "new words", "page": "/about" } ],
    "images": [ { "match": "distinctive part of the picture's address", "to": "/path/of/new/picture.jpg" } ] }
  "page" is the page's path ("/" for home); leave it out to change those words on every page. One entry per run of text (a sentence broken by a link is two entries). Keep any entries already there.
- Do not edit the HTML or JavaScript files, and do not touch ./_portable/live.js or ./_portable/live-manifest.js.
- Keep everything else exactly as it is: the artist expects nothing to change that they did not ask about.
- If the request cannot be done with styles, words or pictures (new pages, new behaviour, a form backend, a shop), change nothing and say so plainly.
- Do not run git. Do not create files outside this folder.

When you are done, reply with one or two plain sentences for the artist saying what you changed, with no file names or code.`;
}
async function changeInWords(id, { request, page, target }) {
  if (!request?.trim()) throw new Error('Say what to change.');
  if (!(await modelAvailable())) throw new Error('Changing things in words needs model access. Sign the Claude CLI in on this machine (claude auth login), then try again.');
  const { runAgent } = await import(path.join(importer, 'llm.mjs'));
  const rel = path.join(decodeURIComponent(page || '/').replace(/^\/+/, ''), 'index.html');
  const pages = await pagesOf(id);
  const live = await isLive(id);
  const hasEdits = live ? true : await ensureEdits(id);
  const prompt = live ? livePrompt({ pages, page, rel, request, target }) : `You are changing an artist's portfolio website for them. This folder is the whole site as static files: one index.html per page (the home page is ./index.html, the page at /about/ is ./about/index.html). The folder ./_phone/ holds a second copy of every page, as a phone is given it; a change almost always has to be made in both copies. Parts repeated on every page (the menu, the header, the footer) are repeated in every file, so a change to them has to be made in every page, in both copies. ./_portable/ holds stylesheets, fonts, pictures and a small script; ./_portable/runtime.js restores menus, slideshows and enlarging pictures and should be left alone unless the request is about those.

The site has ${pages.length} pages: ${pages.slice(0, 40).map((p) => p.path).join(' ')}${pages.length > 40 ? ' …' : ''}

The artist is looking at the page ${page || '/'} (file ./${rel}) and asks:

"${request.trim()}"
${target?.html ? `\nThey pointed at this element on that page${target.label ? ` (${target.label})` : ''}:\n\n${String(target.html).slice(0, 3000)}\n` : ''}
How to work:
- The pages were written by a website builder, so the HTML is dense. Use Grep to find the exact place (search for a distinctive piece of text or a class name) and Edit to change it. Do not rewrite whole files.
- Prefer the smallest change that does what was asked.${hasEdits ? ' To change how something looks, add a rule to ./_portable/edits.css: every page, in both copies, loads that one file last, so one rule there covers the whole site (write the selector so it only matches what was asked about, and use !important where the site\'s own styles would otherwise win). Things inside custom elements with their own shadow tree are not reached by that file; restyle those with an inline style instead.' : ' To restyle something, add or change an inline style on the element, or add one rule to a <style data-portable-edits> block at the end of <head> in each page it applies to.'} Do not edit the files in ./_portable/assets/.
- When the same change to the HTML is needed in many files (a menu word, a link, a footer line), do it with one short Node script run once (node -e "...") that reads every index.html in both copies and makes the same replacement, then check a couple of files with Grep. Do not open and edit dozens of files one at a time.
- Keep everything else exactly as it is: this site is a faithful copy and the artist expects nothing to move that they did not ask about.
- If the request is unclear or cannot be done in static files (it needs a server, a shop, a form backend), change nothing and say so.
- Do not run git. Do not create files outside this folder.

When you are done, reply with one or two plain sentences for the artist saying what you changed, with no file names or code.`;
  const state = { request: request.trim(), startedAt: Date.now() };
  asking.set(id, state);
  try {
    const r = await runAgent({ prompt, cwd: distDir(id), maxBudgetUsd: 4, timeoutMs: 6 * 60000 });
    const changed = await commit(id, `Asked: ${request.trim().slice(0, 70)}`);
    return { ok: r.ok, changed, summary: (r.summary || '').trim(), seconds: r.seconds };
  } catch (e) {
    // Whatever was half done is put back.
    await git(id, 'checkout', '--', '.').catch(() => {});
    await git(id, 'clean', '-fdq').catch(() => {});
    if (/401|authenticat|OAuth|revoked|not logged in|login/i.test(String(e.message))) throw new Error('This machine is signed out of Claude, so changes in words cannot run. Sign in again (claude auth login in a terminal), then try once more. Nothing was altered.');
    if (/timed out/.test(String(e.message))) throw new Error('That change took too long and was stopped. Nothing was altered; try asking for a smaller change.');
    console.error('change in words failed:', String(e.message).slice(0, 400));
    throw new Error('That change did not go through. Nothing was altered; try again or say it another way.');
  } finally { asking.delete(id); }
}

// The artist's own changes that still stand, newest first: theirs, minus the ones since undone.
async function standing(id) {
  const h = await history(id);
  const undone = new Map();
  for (const c of h) if (c.what.startsWith('[auto] Undid: ')) { const k = c.what.slice('[auto] Undid: '.length); undone.set(k, (undone.get(k) || 0) + 1); }
  const out = [];
  for (const c of h) {
    if (/^\[auto\]|^Copied from /.test(c.what)) continue;
    if (undone.get(c.what)) { undone.set(c.what, undone.get(c.what) - 1); continue; }
    out.push(c);
  }
  return out;
}
async function undo(id) {
  const mine = await standing(id);
  if (!mine.length) throw new Error('There is nothing to undo.');
  // Put back the newest change still standing, keeping anything of ours made since.
  await git(id, 'revert', '--no-edit', mine[0].hash).catch(async () => { await git(id, 'revert', '--abort').catch(() => {}); throw new Error('That change can no longer be undone on its own.'); });
  await git(id, 'commit', '--amend', '-q', '-m', `[auto] Undid: ${mine[0].what}`).catch(() => {});
  return { undone: mine[0].what };
}
const changes = async (id) => (await standing(id)).map((c) => ({ what: c.what, at: c.at }));

// ---------- publish ----------
// What goes to the host, and how it is told to serve it. Pages are sent twice, under _desk/ and
// _phone/ (the desktop page standing in where no phone copy was made), and every address is handed
// to one or the other by the visitor's device. No page sits at its own address as a file, so the
// choice never depends on whether the host looks for a file before or after applying its rules.
async function publishPlan(id) {
  const dist = distDir(id);
  if (await isLive(id)) {
    // One responsive copy, served as it is: every address the pages ask for is a real file.
    const files = [];
    const walk = async (d) => { for (const e of await readdir(d, { withFileTypes: true })) { if (e.name === '.git' || e.name === 'vercel.json') continue; const p = path.join(d, e.name); if (e.isDirectory()) await walk(p); else files.push({ as: path.relative(dist, p).split(path.sep).join('/'), from: p }); } };
    await walk(dist);
    const config = { cleanUrls: false, headers: [{ source: '/_portable/x/(.*)', headers: [{ key: 'cache-control', value: 'public, max-age=31536000, immutable' }] }] };
    return { files, config };
  }
  const all = [];
  const walk = async (d) => { for (const e of await readdir(d, { withFileTypes: true })) { if (e.name === '.git' || e.name === 'vercel.json') continue; const p = path.join(d, e.name); if (e.isDirectory()) await walk(p); else all.push(p); } };
  await walk(dist);
  const files = []; // { as, from }
  const phoneHas = new Set();
  for (const f of all) { const rel = path.relative(dist, f).split(path.sep).join('/'); if (rel.startsWith('_phone/')) phoneHas.add(rel.slice(7)); }
  for (const f of all) {
    const rel = path.relative(dist, f).split(path.sep).join('/');
    if (rel.startsWith('_portable/') || rel.startsWith('_phone/')) { files.push({ as: rel, from: f }); continue; }
    files.push({ as: `_desk/${rel}`, from: f });
    if (!phoneHas.has(rel)) files.push({ as: `_phone/${rel}`, from: f });
  }
  const config = {
    cleanUrls: false, trailingSlash: true,
    rewrites: [
      { source: '/((?!_portable/|_phone/|_desk/).*)', has: [{ type: 'header', key: 'user-agent', value: '.*(Mobi|Android|iPhone|iPod).*' }], destination: '/_phone/$1' },
      { source: '/((?!_portable/|_phone/|_desk/).*)', destination: '/_desk/$1' },
    ],
    headers: [{ source: '/_portable/(.*)', headers: [{ key: 'cache-control', value: 'public, max-age=31536000, immutable' }] }, { source: '/((?!_portable/).*)', headers: [{ key: 'vary', value: 'user-agent' }] }],
  };
  return { files, config };
}
async function publish(id) {
  const token = process.env.VERCEL_TOKEN;
  const st = await readState(id);
  if (!st.mediaSaved) throw new Error(media.get(id)?.status === 'saving' ? 'Your pictures are still being saved. Publishing opens as soon as that finishes.' : 'Your pictures have not been saved with the site yet, so it cannot be published.');
  if (!token) throw new Error('Publishing is not connected on this machine yet. The site is ready to go: set VERCEL_TOKEN where this app runs, or download the site as a folder.');
  const { files, config } = await publishPlan(id);
  const team = process.env.VERCEL_TEAM_ID ? `?teamId=${encodeURIComponent(process.env.VERCEL_TEAM_ID)}` : '';
  const listed = [];
  const sent = new Set();
  const send1 = async (body) => {
    const sha = createHash('sha1').update(body).digest('hex');
    if (!sent.has(sha)) {
      sent.add(sha);
      let r;
      for (let attempt = 0; attempt < 3; attempt++) {
        r = await fetch(`https://api.vercel.com/v2/files${team}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/octet-stream', 'x-vercel-digest': sha }, body }).catch(() => null);
        if (r?.ok || (r && r.status < 500 && r.status !== 429)) break;
        await new Promise((res) => setTimeout(res, 1500 * (attempt + 1)));
      }
      if (!r?.ok) throw new Error(r?.status === 401 || r?.status === 403 ? 'The publishing key was refused. Check VERCEL_TOKEN.' : `Uploading failed (${r?.status || 'no answer'}).`);
    }
    return { sha, size: body.length };
  };
  let i = 0;
  const up = async () => { while (i < files.length) { const f = files[i++]; listed.push({ file: f.as, ...(await send1(await readFile(f.from))) }); } };
  await Promise.all(Array.from({ length: 8 }, up));
  listed.push({ file: 'vercel.json', ...(await send1(Buffer.from(JSON.stringify(config, null, 1)))) });
  const name = `portable-${id.replace(/[^a-z0-9]+/g, '-')}`.slice(0, 60);
  const r = await fetch(`https://api.vercel.com/v13/deployments${team}${team ? '&' : '?'}skipAutoDetectionConfirmation=1`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ name, files: listed, target: 'production', projectSettings: { framework: null, buildCommand: null, outputDirectory: null } }) });
  const out = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Publishing failed: ${out.error?.message || r.status}`);
  // Wait for it to go live, then use the public address: the one Vercel hands back first is
  // private to the account and asks visitors to sign in.
  let live = out;
  for (let n = 0; n < 60 && live.readyState !== 'READY' && live.readyState !== 'ERROR' && live.readyState !== 'CANCELED'; n++) {
    await new Promise((res) => setTimeout(res, 2000));
    live = await fetch(`https://api.vercel.com/v13/deployments/${out.id}${team}`, { headers: { authorization: `Bearer ${token}` } }).then((x) => x.json()).catch(() => live);
  }
  if (live.readyState === 'ERROR' || live.readyState === 'CANCELED') throw new Error(`Publishing failed: ${live.errorMessage || 'the host could not build the site'}`);
  const names = [...(live.alias || []), ...(out.alias || [])].filter((h) => !/-projects-/.test(h)).sort((x, y) => x.length - y.length);
  const published = { url: `https://${names[0] || live.alias?.[0] || out.url}`, at: Date.now(), deployment: out.id };
  await writeState(id, { published });
  return published;
}
const zipFolder = (id) => new Promise((resolve, reject) => {
  const file = path.join(cloneDir(id), 'site.zip');
  rm(file, { force: true }).then(() => execFile('zip', ['-qr', file, '.', '-x', '.git/*'], { cwd: distDir(id) }, (err) => (err ? reject(err) : resolve(file))));
});

// ---------- serving ----------
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf', '.eot': 'application/vnd.ms-fontobject', '.webp': 'image/webp', '.avif': 'image/avif', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif', '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.mp3': 'audio/mpeg', '.ico': 'image/x-icon', '.zip': 'application/zip', '.pdf': 'application/pdf', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.webmanifest': 'application/manifest+json', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml', '.m4a': 'audio/mp4', '.wav': 'audio/wav', '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.map': 'application/json' };
const send = (res, code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
async function sendFile(req, res, base, rel, { inject } = {}) {
  let f = path.normalize(path.join(base, rel));
  if (!f.startsWith(base) || f.includes(`${path.sep}.git`)) return send(res, 403, { error: 'forbidden' });
  try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); } catch { if (!path.extname(f)) f = path.join(f, 'index.html'); }
  try {
    const info = await stat(f);
    const type = TYPES[path.extname(f).toLowerCase()] || 'application/octet-stream';
    const head = { 'content-type': type, 'cache-control': 'no-store' };
    // Films are asked for a piece at a time.
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (range && !inject) {
      const start = range[1] ? Number(range[1]) : 0, end = range[2] ? Math.min(Number(range[2]), info.size - 1) : info.size - 1;
      const { createReadStream } = await import('node:fs');
      res.writeHead(206, { ...head, 'content-range': `bytes ${start}-${end}/${info.size}`, 'accept-ranges': 'bytes', 'content-length': end - start + 1 });
      return createReadStream(f, { start, end }).pipe(res);
    }
    let body = await readFile(f);
    if (inject && type.startsWith('text/html')) { const html = body.toString('utf8'); const at = html.search(/<\/body\s*>(?![\s\S]*<\/body\s*>)/i); body = Buffer.from(at < 0 ? html + inject : html.slice(0, at) + inject + html.slice(at)); }
    res.writeHead(200, head);
    res.end(body);
  } catch { res.writeHead(404, { 'content-type': 'text/html; charset=utf-8' }); res.end('<!doctype html><meta charset="utf-8"><title>Not here</title><body style="font:15px/1.5 system-ui;padding:40px;color:#444">This page was not copied.</body>'); }
}
const body = (req, limit = 45e6) => new Promise((resolve, reject) => {
  const parts = []; let n = 0;
  req.on('data', (c) => { n += c.length; if (n > limit) { reject(new Error('too large')); req.destroy(); } else parts.push(c); });
  req.on('end', () => { try { const s = Buffer.concat(parts).toString('utf8'); resolve(s ? JSON.parse(s) : {}); } catch (e) { reject(e); } });
});
const EDITOR = '<script src="/__portable/edit.js" data-portable-editor></script>';

createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const parts = url.pathname.split('/').filter(Boolean);
  try {
    // A site's copy: http://<id>.localhost/ for desktop, http://m.<id>.localhost/ for the phone copy.
    const sub = (req.headers.host || '').match(/^(.+)\.localhost(:\d+)?$/)?.[1];
    if (sub) {
      let id = safeId(sub), phone = false;
      if (sub.startsWith('m.') && !(id && (await isSite(id))) && safeId(sub.slice(2))) { id = sub.slice(2); phone = true; }
      if (!id) return send(res, 404, { error: 'not found' });
      if (parts[0] === '__portable') return sendFile(req, res, path.join(here, 'public'), parts.slice(1).join('/'));
      const rel = decodeURIComponent(url.pathname.slice(1));
      phone ||= /Mobi|Android|iPhone|iPod/i.test(req.headers['user-agent'] || '');
      const isAsset = rel.startsWith('_portable/') || /\.[a-z0-9]{2,5}$/i.test(rel);
      if (!isAsset && jobs.get(id)?.status === 'importing' && !(await exists(path.join(distDir(id), rel, 'index.html')))) {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        return res.end('<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="3"><title>Still copying</title><body style="font:15px/1.5 system-ui;padding:40px;color:#444">This page is still being copied. It will appear here in a moment.</body>');
      }
      if (phone && !isAsset && (await exists(path.join(distDir(id), '_phone', rel, 'index.html')))) return sendFile(req, res, path.join(distDir(id), '_phone'), rel, { inject: EDITOR });
      return sendFile(req, res, distDir(id), rel, { inject: isAsset ? null : EDITOR });
    }
    if (parts[0] !== 'api') return sendFile(req, res, path.join(here, 'public'), url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1)));

    if (parts[1] === 'import' && req.method === 'POST') {
      const { url: target } = await body(req);
      if (!target || !/^(https?:\/\/)?[\w-]+(\.[\w-]+)+/i.test(target.trim())) return send(res, 400, { error: 'Enter your website’s address, like yourname.com.' });
      try { return send(res, 200, { id: startImport(target.trim()) }); } catch (e) { return send(res, 400, { error: e.message }); }
    }
    if (parts[1] === 'sites' && parts.length === 2) {
      const ids = new Set([...(await readdir(dataDir).catch(() => [])).filter((d) => safeId(d)), ...jobs.keys()]);
      const sites = (await Promise.all([...ids].map((i) => summary(i).catch(() => null)))).filter((s) => s && s.status !== 'missing');
      return send(res, 200, { sites, model: await modelAvailable(), canPublish: !!process.env.VERCEL_TOKEN });
    }
    const id = safeId(parts[2] || '');
    if (parts[1] !== 'sites' || !id) return send(res, 404, { error: 'not found' });
    if (parts.length === 3) {
      // Opening a site whose pictures were never saved (the app was restarted mid-way) picks that up again.
      if (!media.has(id) && jobs.get(id)?.status !== 'importing' && (await isSite(id)) && !(await readState(id)).mediaSaved) saveMedia(id);
      return send(res, 200, await summary(id));
    }
    const what = parts[3];
    if (what === 'early.jpg') return sendFile(req, res, path.join(cloneDir(id), 'original', 'home'), 'fold.jpg');
    const copying = jobs.get(id)?.status === 'importing';
    if (!(await isSite(id)) && !(copying && (await partialOf(id)) && (what === 'pages' || what === 'original.jpg'))) return send(res, 404, { error: 'not found' });
    if (copying && req.method === 'POST') return send(res, 409, { ok: false, error: 'Your site is still being copied. This opens as soon as every page is in.' });

    if (what === 'pages') {
      const clean = (t, key) => ((t || '').split(/\s[–—|·:-]\s/)[0].trim() || key).slice(0, 48);
      const pages = await pagesOf(id);
      // What the site's own menu calls the page, when that is a word; else the page's title; else its address.
      const wordy = (t) => /[^\W\d_]{3}/u.test(t || '');
      const fromPath = (p) => { let t = p.key.split('/').pop(); try { t = decodeURIComponent(t); } catch {} t = t.replace(/[-_]+/g, ' ').trim(); return t.charAt(0).toUpperCase() + t.slice(1); };
      const nameFor = (p) => { const t = clean(p.title, ''); return wordy(p.name) ? p.name : wordy(t) ? t : wordy(fromPath(p)) ? fromPath(p) : p.name || t || fromPath(p); };
      return send(res, 200, { pages: pages.map((p, i) => ({ key: p.key, path: p.path, title: i === 0 ? 'Home' : nameFor(p), phone: !!p.phone })) });
    }
    if (what === 'original.jpg') {
      const pages = await pagesOf(id);
      const p = pages.find((x) => x.key === (url.searchParams.get('page') || '/')) || pages[0];
      const dir = path.join(cloneDir(id), 'original', shotName(p.key));
      // The whole page where it was photographed whole (the first pages), else its first screen.
      const phone = url.searchParams.get('view') === 'phone' && (await exists(path.join(dir, 'fold-phone.jpg')));
      const names = phone ? ['full-phone.jpg', 'fold-phone.jpg'] : ['full.jpg', 'fold.jpg'];
      return sendFile(req, res, dir, (await exists(path.join(dir, names[0]))) ? names[0] : names[1]);
    }
    if (what === 'changes') return send(res, 200, { changes: await changes(id), working: asking.get(id) || null });
    if (what === 'plan') {
      const { files } = await publishPlan(id);
      const seen = new Set(); let bytes = 0, largest = 0;
      for (const f of files) { if (seen.has(f.from)) continue; seen.add(f.from); const n = (await stat(f.from)).size; bytes += n; largest = Math.max(largest, n); }
      if (await isLive(id)) return send(res, 200, { files: files.length, bytes, largest, pages: (await pagesOf(id)).length, phonePages: 0, mode: 'live', connected: !!process.env.VERCEL_TOKEN });
      return send(res, 200, { files: files.length, bytes, largest, pages: files.filter((f) => f.as.startsWith('_desk/') && f.as.endsWith('index.html')).length, phonePages: files.filter((f) => f.as.startsWith('_phone/') && f.as.endsWith('index.html')).length, connected: !!process.env.VERCEL_TOKEN });
    }
    if (what === 'site.zip') { const f = await zipFolder(id); res.setHeader('content-disposition', `attachment; filename="${id}.zip"`); return sendFile(req, res, path.dirname(f), 'site.zip'); }
    if (req.method !== 'POST') return send(res, 404, { error: 'not found' });

    const data = await body(req);
    const act = {
      confirm: async () => writeState(id, { confirmed: true }),
      text: () => locked(id, () => changeText(id, data)),
      picture: () => locked(id, () => changePicture(id, data)),
      ask: () => locked(id, () => changeInWords(id, data)),
      undo: () => locked(id, () => undo(id)),
      media: async () => { saveMedia(id); return { started: true }; },
      publish: () => locked(id, () => publish(id)),
    }[what];
    if (!act) return send(res, 404, { error: 'not found' });
    try { return send(res, 200, { ok: true, ...(await act()) }); } catch (e) { return send(res, 200, { ok: false, error: String(e.message || e) }); }
  } catch (e) {
    send(res, 500, { error: String(e.message || e) });
  }
}).listen(PORT, '127.0.0.1', () => console.log(`Portable running at http://127.0.0.1:${PORT}`));
