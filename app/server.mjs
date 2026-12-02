#!/usr/bin/env node
// Portable, minimal web app: paste a link, watch the import, check the
// preview, then edit the site in the sketchbook.
//
//   node app/server.mjs            http://127.0.0.1:4500
//
// No dependencies. Sites live in app/data/sites/<id>/ (one importer run each):
// the content is site/content/site.json, the design is site/src/design.json
// and site/src/styles/tokens.css, and the built preview is site/dist.

import { createServer } from 'node:http';
import { spawn, execFile } from 'node:child_process';
import { access, mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const dataDir = path.join(here, 'data', 'sites');
const importer = path.join(root, 'importer', 'src');
const PORT = Number(process.env.PORT || 4500);
const exists = (f) => access(f).then(() => true, () => false);
const readJson = async (f) => JSON.parse(await readFile(f, 'utf8'));
await mkdir(dataDir, { recursive: true });

const jobs = new Map(); // id -> { status, steps[], log, error, startedAt, seconds }
const siteDir = (id) => path.join(dataDir, id, 'site');
const safeId = (id) => (/^[a-z0-9][a-z0-9.-]{0,80}$/.test(id) ? id : null);

function startImport(url) {
  const u = new URL(/^https?:\/\//.test(url) ? url : `https://${url}`);
  const id = u.host.replace(/^www\./, '').toLowerCase();
  if (jobs.get(id)?.status === 'importing') return id;
  const job = { id, url: u.href, status: 'importing', steps: [], log: '', startedAt: Date.now() };
  jobs.set(id, job);
  const child = spawn('node', [path.join(importer, 'import.mjs'), u.href, '--out', path.join(dataDir, id)], { cwd: path.join(root, 'importer') });
  const onData = (buf) => {
    job.log += buf.toString();
    for (const m of buf.toString().matchAll(/✓ (.+?)\s+([\d.]+)s\s+\(total ([\d.]+)s\)/g)) job.steps.push({ name: m[1], seconds: Number(m[2]), total: Number(m[3]) });
  };
  child.stdout.on('data', onData);
  child.stderr.on('data', onData);
  child.on('close', (code) => {
    job.seconds = Math.round((Date.now() - job.startedAt) / 100) / 10;
    job.status = code === 0 ? 'ready' : 'failed';
    if (code !== 0) job.error = job.log.trim().split('\n').slice(-4).join('\n');
  });
  return id;
}

// One build at a time per site; a save that arrives mid-build triggers another afterwards.
const building = new Map();
function rebuild(id) {
  const state = building.get(id) || { running: null, again: false };
  building.set(id, state);
  if (state.running) { state.again = true; return state.running; }
  const t0 = Date.now();
  state.running = new Promise((resolve) => {
    execFile(path.join(siteDir(id), 'node_modules', '.bin', 'astro'), ['build'], { cwd: siteDir(id) }, (err, stdout, stderr) => {
      state.running = null;
      const result = { ok: !err, seconds: Math.round((Date.now() - t0) / 100) / 10, error: err ? (stderr || stdout || String(err)).trim().split('\n').slice(-6).join('\n') : null };
      if (state.again) { state.again = false; rebuild(id).then(resolve); } else resolve(result);
    });
  });
  return state.running;
}

async function siteSummary(id) {
  const dir = siteDir(id);
  const job = jobs.get(id);
  const out = { id, status: job?.status || ((await exists(path.join(dir, 'dist', 'index.html'))) ? 'ready' : 'missing'), steps: job?.steps || [], error: job?.error || null, url: job?.url || null, seconds: job?.seconds ?? null };
  if (out.status === 'importing') out.elapsed = Math.round((Date.now() - job.startedAt) / 100) / 10;
  try {
    const c = await readJson(path.join(dir, 'content', 'site.json'));
    out.title = c.site.title;
    out.works = c.works.length;
    out.shown = c.works.filter((w) => w.visible !== false).length;
    out.cover = c.works.find((w) => w.visible !== false && w.cover)?.cover?.src || null;
    if (!out.url) out.url = (await readJson(path.join(dataDir, id, 'timings.json')).catch(() => ({}))).url || null;
  } catch {}
  return out;
}

const TOKEN_KEYS = ['--bg', '--fg', '--muted', '--cols', '--gap', '--pad', '--font-size', '--work-cols', '--work-width', '--cell-ratio', '--side-width'];
async function readTokens(id) {
  const css = await readFile(path.join(siteDir(id), 'src', 'styles', 'tokens.css'), 'utf8');
  return Object.fromEntries(TOKEN_KEYS.map((k) => [k, css.match(new RegExp(`${k}:\\s*([^;]+);`))?.[1]?.trim() ?? '']));
}
async function writeTokens(id, tokens) {
  const file = path.join(siteDir(id), 'src', 'styles', 'tokens.css');
  let css = await readFile(file, 'utf8');
  for (const [k, v] of Object.entries(tokens)) {
    if (!TOKEN_KEYS.includes(k) || typeof v !== 'string' || !/^[#\w\s.,%()-]{1,80}$/.test(v)) continue;
    css = new RegExp(`${k}:\\s*[^;]+;`).test(css) ? css.replace(new RegExp(`${k}:\\s*[^;]+;`), `${k}: ${v};`) : css.replace(/:root\s*{/, `:root {\n  ${k}: ${v};`);
    if (k === '--pad') css = css.replace(/--gutter:\s*[^;]+;/, `--gutter: ${v};`);
  }
  await writeFile(file, css);
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif', '.mp4': 'video/mp4', '.ico': 'image/x-icon' };
async function sendFile(res, base, rel) {
  let f = path.normalize(path.join(base, rel));
  if (!f.startsWith(base)) return send(res, 403, { error: 'forbidden' });
  try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); } catch { f = path.join(base, rel.replace(/\/$/, ''), 'index.html'); }
  try {
    const body = await readFile(f);
    res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(body);
  } catch { send(res, 404, { error: 'not found' }); }
}
const send = (res, code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
const body = (req) => new Promise((resolve, reject) => {
  let s = '';
  req.on('data', (c) => { s += c; if (s.length > 20e6) reject(new Error('too large')); });
  req.on('end', () => { try { resolve(s ? JSON.parse(s) : {}); } catch (e) { reject(e); } });
});
const modelAvailable = () => new Promise((resolve) => execFile('claude', ['auth', 'status'], (err, out) => { try { resolve(!err && JSON.parse(out).loggedIn === true); } catch { resolve(false); } }));

createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const parts = url.pathname.split('/').filter(Boolean);
  try {
    // Each site's preview is served at http://<id>.localhost:<port>/ so its own absolute links work.
    const sub = (req.headers.host || '').match(/^(.+)\.localhost(:\d+)?$/)?.[1];
    if (sub && safeId(sub)) return sendFile(res, path.join(siteDir(sub), 'dist'), decodeURIComponent(url.pathname.slice(1)));
    // Built previews: /preview/<id>/...
    if (parts[0] === 'preview' && safeId(parts[1] || '')) return sendFile(res, path.join(siteDir(parts[1]), 'dist'), decodeURIComponent(parts.slice(2).join('/')) + (url.pathname.endsWith('/') ? '/' : ''));
    if (parts[0] !== 'api') return sendFile(res, path.join(here, 'public'), url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1)));

    if (parts[1] === 'import' && req.method === 'POST') {
      const { url: target } = await body(req);
      if (!target || !/^[\w.-]+\.[a-z]{2,}|^https?:\/\//i.test(target)) return send(res, 400, { error: 'Enter a website address.' });
      return send(res, 200, { id: startImport(target.trim()) });
    }
    if (parts[1] === 'sites' && parts.length === 2) {
      const ids = new Set([...(await readdir(dataDir).catch(() => [])).filter((d) => safeId(d)), ...jobs.keys()]);
      return send(res, 200, { sites: await Promise.all([...ids].map(siteSummary)), model: await modelAvailable() });
    }
    const id = safeId(parts[2] || '');
    if (parts[1] !== 'sites' || !id) return send(res, 404, { error: 'not found' });
    const dir = siteDir(id);
    if (parts.length === 3) return send(res, 200, await siteSummary(id));

    if (parts[3] === 'original.jpg') {
      // The old site's home page as captured during the import, for the side-by-side check.
      const { home } = await readJson(path.join(dataDir, id, 'extract', 'pages.json'));
      return sendFile(res, path.join(dataDir, id, 'crawl', home), 'fold-layout.jpg');
    }
    if (parts[3] === 'content') {
      const file = path.join(dir, 'content', 'site.json');
      if (req.method === 'GET') return send(res, 200, await readJson(file));
      if (req.method === 'PUT') {
        const content = await body(req);
        if (!content?.site || !Array.isArray(content.works) || !Array.isArray(content.pages)) return send(res, 400, { error: 'not a site' });
        await writeFile(file, JSON.stringify(content, null, 2));
        return send(res, 200, await rebuild(id));
      }
    }
    if (parts[3] === 'design') {
      const file = path.join(dir, 'src', 'design.json');
      if (req.method === 'GET') return send(res, 200, { design: await readJson(file), tokens: await readTokens(id) });
      if (req.method === 'PUT') {
        const { design, tokens } = await body(req);
        if (design) await writeFile(file, JSON.stringify(design, null, 2) + '\n');
        if (tokens) await writeTokens(id, tokens);
        return send(res, 200, await rebuild(id));
      }
    }
    if (parts[3] === 'ask' && req.method === 'POST') {
      // "Edit in words": a coding agent changes the design in the site's repository.
      const { request } = await body(req);
      if (!request?.trim()) return send(res, 400, { error: 'Say what to change.' });
      if (!(await modelAvailable())) return send(res, 200, { ok: false, error: 'Editing in words needs model access. Sign the Claude CLI in on this machine (claude auth login), then try again.' });
      const { runAgent } = await import(path.join(importer, 'llm.mjs'));
      const prompt = `The artist who owns this portfolio site asks for a change:\n\n"${request.trim()}"\n\nRead CLAUDE.md first and follow its contract. Content changes go in content/site.json; design changes go in src/design.json, src/styles and the templates. Make the smallest change that does what was asked, run \`./node_modules/.bin/astro build\`, and reply with one or two plain sentences saying what you changed.`;
      const r = await runAgent({ prompt, cwd: dir, addDirs: [] });
      const built = await rebuild(id);
      return send(res, 200, { ok: r.ok && built.ok, summary: r.summary, error: built.error });
    }
    if (parts[3] === 'publish' && req.method === 'POST') return send(res, 200, { ok: false, error: 'Publishing is not connected yet. The site is built and ready in ' + path.join(dir, 'dist') });
    send(res, 404, { error: 'not found' });
  } catch (e) {
    send(res, 500, { error: String(e.message || e) });
  }
}).listen(PORT, '127.0.0.1', () => console.log(`Portable running at http://127.0.0.1:${PORT}`));
