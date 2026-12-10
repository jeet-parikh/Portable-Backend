#!/usr/bin/env node
// The import service: the long-running worker that turns an artist's old site
// into a Portable site. portable-web (or anything holding the token) asks for
// an import, follows it, and reads the result.
//
//   node src/service.mjs                       http://127.0.0.1:8080
//
//   POST   /imports            {url, owner: true}   -> 202 {id, ...job}
//   GET    /imports/:id        the job: status, steps, spend, counts
//   GET    /imports/:id/site   site.json (when done)
//   GET    /imports/:id/media/<file>     a copied picture
//   GET    /imports/:id/files[/<path>]   what the import left behind, in any state (for finding faults)
//   GET    /preview/<key>/look/<page>    the site as built, in their look; the
//          job's previewUrl gives the link, which needs no token, so it can
//          sit in an <iframe>
//   DELETE /imports/:id        stop a queued or running import
//   GET    /health
//   /sites/...                 artists' sites made from imports (sites.mjs)
//   GET    /s/<slug>/<page>    a published site (no token)
//
// Every request but /health and preview links needs "Authorization: Bearer $SERVICE_TOKEN".
// Settings (environment):
//   SERVICE_TOKEN       required unless HOST is 127.0.0.1 (local development)
//   PORT, HOST          8080, 0.0.0.0 (127.0.0.1 when no token is set)
//   DATA_DIR            where imports are kept (./data/imports)
//   MAX_CONCURRENT      imports at once (2; each runs its own browser)
//   IMPORT_MAX_USD      model spend cap per import (3)
//   IMPORT_TIMEOUT_MIN  an import still running after this is stopped (45)
//   IMPORT_BUILD_MAX_USD  spend cap for building the site as its own code (5)
//   IMPORT_BUILD_MODEL    the building model (claude-sonnet-5-5)
//   IMPORT_BUILD_REVIEWS  rounds of comparing with the original and fixing (3)
//   IMPORTS_PER_DAY, IMPORTS_PER_VISITOR_HOUR, MAX_QUEUED   limits on starting imports (200, 6, 20; 0 = none)
//   ANTHROPIC_API_KEY   the model; without it imports use the layout-only draft
//   SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY   also store results in Supabase
//
// No dependencies beyond the importer's own.

import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { access, mkdir, readFile, readdir, writeFile, stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { storageFor } from './storage.mjs';
import { isPublicHost } from './netguard.mjs';
import { sitesFor } from './sites.mjs';
import { checkModel } from './llm.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const TOKEN = process.env.SERVICE_TOKEN || '';
const HOST = process.env.HOST || (TOKEN ? '0.0.0.0' : '127.0.0.1');
const PORT = Number(process.env.PORT || 8080);
const DATA = path.resolve(process.env.DATA_DIR || path.join(here, '..', 'data', 'imports'));
const MAX_CONCURRENT = Math.max(1, Number(process.env.MAX_CONCURRENT || 2));
const MAX_USD = Number(process.env.IMPORT_MAX_USD || 3);
const TIMEOUT_MS = Number(process.env.IMPORT_TIMEOUT_MIN || 45) * 60000;
if (!TOKEN && HOST !== '127.0.0.1') { console.error('SERVICE_TOKEN is required when the service is reachable from outside this machine.'); process.exit(1); }

const exists = (f) => access(f).then(() => true, () => false);
const readJson = async (f, d) => { try { return JSON.parse(await readFile(f, 'utf8')); } catch (e) { if (d !== undefined) return d; throw e; } };
const storage = storageFor(process.env);
await mkdir(DATA, { recursive: true });
const SITES = path.resolve(process.env.SITES_DIR || path.join(DATA, '..', 'sites'));
await mkdir(SITES, { recursive: true });

// ---------- jobs ----------
// A job is kept in memory and in DATA/<id>/job.json, so a restart keeps the list.
const jobs = new Map();
const running = new Map(); // id -> child process
const queue = [];
const dirOf = (id) => path.join(DATA, id);
const safeId = (id) => (/^[a-z0-9]{16}$/.test(id) ? id : null);
const save = (job) => writeFile(path.join(dirOf(job.id), 'job.json'), JSON.stringify(job, null, 1));
// Preview links carry their own key: the id signed with the service token.
const SECRET = TOKEN || randomBytes(16).toString('hex');
const previewKey = (id) => `${id}-${createHmac('sha256', SECRET).update(id).digest('hex').slice(0, 32)}`;
const fromPreviewKey = (key) => { const id = safeId(key.split('-')[0]); return id && key.length === previewKey(id).length && timingSafeEqual(Buffer.from(key), Buffer.from(previewKey(id))) ? id : null; };
const view = (job) => ({ ...job, log: undefined, previewUrl: job.status === 'done' ? `/preview/${previewKey(job.id)}/look/index.html` : undefined });

for (const id of await readdir(DATA).catch(() => [])) {
  const job = await readJson(path.join(dirOf(id), 'job.json'), null);
  if (!job) continue;
  // Whatever was under way when the service stopped did not finish.
  if (job.status === 'running' || job.status === 'queued') Object.assign(job, { status: 'failed', error: 'The service restarted during this import. Start it again.', finishedAt: Date.now() });
  jobs.set(id, job);
  await save(job);
}

function normalUrl(raw) {
  let u;
  try { u = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`); } catch { return null; }
  if (!/^https?:$/.test(u.protocol) || !u.hostname.includes('.')) return null;
  // Only public sites: no addresses on this machine or a private network.
  if (/^(localhost|.*\.localhost|.*\.local|.*\.internal)$/i.test(u.hostname)) return null;
  if (/^(\d+\.){3}\d+$/.test(u.hostname) || u.hostname.startsWith('[')) return null;
  u.hash = '';
  return u.toString();
}

// Limits on starting imports, so a stranger can't run up the model bill or bury the queue.
// Imports a day, all told; imports an hour for one visitor (the app's proxy names them with
// x-portable-visitor; else the user id given as `by`, else the address the request came from);
// and imports waiting at once.
const PER_DAY = Number(process.env.IMPORTS_PER_DAY || 200);
const PER_VISITOR_HOUR = Number(process.env.IMPORTS_PER_VISITOR_HOUR || 6);
const MAX_QUEUED = Number(process.env.MAX_QUEUED || 20);
const startedBy = new Map(); // visitor -> times their imports started, this past hour
let today = { day: '', n: 0 };
function refuse(req, by) {
  if (queue.length >= MAX_QUEUED) return 'Portable is busy importing other sites. Try again in a few minutes.';
  const day = new Date().toISOString().slice(0, 10);
  if (today.day !== day) today = { day, n: 0 };
  if (PER_DAY > 0 && today.n >= PER_DAY) return 'Portable has imported as many sites as it can today. Try again tomorrow.';
  const who = String(req.headers['x-portable-visitor'] || by || req.socket.remoteAddress || '').split(',')[0].trim().slice(0, 100);
  const hour = Date.now() - 3600000;
  const mine = (startedBy.get(who) || []).filter((t) => t > hour);
  if (PER_VISITOR_HOUR > 0 && who && mine.length >= PER_VISITOR_HOUR) return 'That’s a lot of imports at once. Try again in an hour.';
  mine.push(Date.now());
  startedBy.set(who, mine);
  if (startedBy.size > 5000) for (const [k, ts] of startedBy) if (!ts.some((t) => t > hour)) startedBy.delete(k);
  today.n++;
  return null;
}

async function create(url, by) {
  const id = randomBytes(8).toString('hex');
  const job = { id, url, by: by || null, status: 'queued', step: null, steps: [], costUsd: 0, capUsd: MAX_USD, createdAt: Date.now() };
  await mkdir(dirOf(id), { recursive: true });
  jobs.set(id, job);
  await save(job);
  queue.push(id);
  pump();
  return job;
}

function pump() {
  while (running.size < MAX_CONCURRENT && queue.length) {
    const id = queue.shift();
    const job = jobs.get(id);
    if (job?.status === 'queued') start(job);
  }
}

// The importer prints "✓ <step>  12.3s" as each step ends; the step under way
// is the next one in this list.
const STEPS = ['read every page', 'sort into projects and pages', 'measure the design', 'convert to Portable', 'build their site'];
// An import is a tree of processes (importer, crawler, Chromium). Each runs in
// its own process group so stopping it stops all of them.
function stopTree(child) {
  const kill = (sig) => { try { process.kill(-child.pid, sig); } catch {} };
  kill('SIGTERM');
  setTimeout(() => kill('SIGKILL'), 5000).unref();
}
function start(job) {
  const out = dirOf(job.id);
  Object.assign(job, { status: 'running', startedAt: Date.now(), step: STEPS[0] });
  save(job);
  const child = spawn(process.execPath, [path.join(here, 'portable.mjs'), job.url, '--out', out], {
    env: { ...process.env, IMPORT_MAX_USD: String(MAX_USD), IMPORT_SPEND_FILE: path.join(out, 'spend.log') },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  });
  running.set(job.id, child);
  let log = '';
  const timer = setTimeout(() => { job.error = `The import took longer than ${TIMEOUT_MS / 60000} minutes and was stopped.`; stopTree(child); }, TIMEOUT_MS);
  const onLine = (line) => {
    const done = line.match(/^✓ (.+?)\s{2,}([\d.]+)s$/);
    if (done) {
      const name = done[1].replace(/ \(model\)$/, '');
      job.steps.push({ step: name, seconds: Number(done[2]) });
      // Smaller steps inside "convert" ("save 62 pictures") are listed but don't move it on.
      if (STEPS.includes(name)) job.step = STEPS[STEPS.indexOf(name) + 1] ?? null;
      save(job);
    }
  };
  let buf = '';
  child.stdout.on('data', (d) => { log += d; buf += d; const lines = buf.split('\n'); buf = lines.pop(); lines.forEach(onLine); });
  child.stderr.on('data', (d) => { log += d; });
  child.on('close', async (code, signal) => {
    clearTimeout(timer);
    running.delete(job.id);
    await writeFile(path.join(out, 'import.log'), log).catch(() => {});
    job.costUsd = await spendOf(out);
    job.finishedAt = Date.now();
    job.seconds = Math.round((job.finishedAt - job.startedAt) / 1000);
    job.step = null;
    if (job.status === 'stopped') { /* stopped on request */ }
    else if (code === 0 && (await exists(path.join(out, 'portable', 'site.json')))) {
      const site = await readJson(path.join(out, 'portable', 'site.json'));
      job.counts = { projects: site.projects.length, works: site.works.length, pages: site.pages.length, sections: site.sections.length };
      job.notes = site.notes;
      job.modelUsed = /\(model\)/.test(log);
      // A site that came back with nothing in it was not read, whatever the importer says.
      if (!site.works.length && !site.pages.length && !site.sections.length) {
        job.status = 'unreadable';
        job.error = 'We couldn’t read anything from this site. It may be blocking visits from our server; try again in a few minutes.';
      } else
      try { job.stored = await storage.store(job, path.join(out, 'portable')); job.status = 'done'; }
      catch (e) { job.status = 'failed'; job.error = `The site was imported but could not be stored: ${e.message}`; }
    } else if (code === 2) {
      job.status = 'unreadable';
      // The importer says why on its way out; turn that into words for the artist.
      job.error = /not open to visitors/.test(log) ? 'This site isn’t open to visitors yet (it’s private or password-protected). Make it public, then try again.'
        : /blocked: .* not a public address/.test(log) ? 'That address isn’t a public website.'
        : /Could not load/.test(log) ? 'The site didn’t respond. It may be down or busy; try again in a few minutes.'
        : 'This site could not be read. It may not be a portfolio site we can import yet.';
      job.detail = log.trim().split('\n').slice(-3).join('\n');
    } else {
      job.status = 'failed';
      if (/Couldn't build the site/.test(log)) job.error = 'We read your site but couldn’t build it this time. Try the import again.';
      job.error ||= `The import failed${signal ? ` (${signal})` : ''}.`;
      job.detail = log.trim().split('\n').slice(-6).join('\n');
    }
    await save(job);
    console.log(`${job.id} ${job.status} ${job.url} ${job.seconds}s $${job.costUsd.toFixed(3)}`);
    pump();
  });
}

async function spendOf(dir) {
  const text = await readFile(path.join(dir, 'spend.log'), 'utf8').catch(() => '');
  return Math.round(text.split('\n').reduce((a, l) => a + (Number(l) || 0), 0) * 10000) / 10000;
}

// ---------- sites ----------
// A finished import's site.json and pictures, for making an artist's site from it.
const sites = sitesFor({
  dir: SITES,
  importSite: async (id) => {
    const job = safeId(id) && jobs.get(id);
    if (job?.status !== 'done') return null;
    const dir = path.join(dirOf(id), 'portable');
    return { dir, site: await readJson(path.join(dir, 'site.json')) };
  },
});
// The newest finished import of the same site, so trying the same address again
// doesn't import it all over (asked for with {"reuse": true}).
const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };
const latestDone = (url) => [...jobs.values()].filter((j) => j.status === 'done' && hostOf(j.url) === hostOf(url)).sort((a, b) => b.createdAt - a.createdAt)[0];

// ---------- http ----------
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.mp4': 'video/mp4', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf' };
const send = (res, code, body, type = 'application/json') => {
  res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
};
const fail = (res, code, error) => send(res, code, { error });
async function sendFile(res, file) {
  const st = await stat(file).catch(() => null);
  if (!st?.isFile()) return fail(res, 404, 'not found');
  res.writeHead(200, { 'content-type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream', 'content-length': st.size, 'cache-control': 'private, max-age=3600' });
  createReadStream(file).pipe(res);
}
// A path under `base`, never outside it.
const within = (base, rel) => { const f = path.resolve(base, '.' + path.sep + decodeURIComponent(rel)); return f.startsWith(base + path.sep) ? f : null; };
/**
 * Who is asking. The web app's proxy, the only caller with the token, checks the artist's Google
 * sign-in and says who they are in x-portable-user (empty: signed out), x-portable-email and
 * x-portable-admin ("1": may claim sites made before sign-in). Without x-portable-user the caller is
 * the service itself (a script, an older proxy): trusted, as before.
 */
export function whoIs(req) {
  const id = req.headers['x-portable-user'];
  if (id === undefined) return { service: true };
  return {
    service: false,
    id: String(id).slice(0, 200) || null,
    email: String(req.headers['x-portable-email'] || '').slice(0, 320) || null,
    admin: req.headers['x-portable-admin'] === '1',
  };
}
function authorized(req) {
  if (!TOKEN) return true;
  const got = Buffer.from((req.headers.authorization || '').replace(/^Bearer\s+/i, ''));
  const want = Buffer.from(TOKEN);
  return got.length === want.length && timingSafeEqual(got, want);
}
async function body(req, limit = 10000) {
  let s = '';
  for await (const c of req) { s += c; if (s.length > limit) throw new Error('too large'); }
  return s ? JSON.parse(s) : {};
}

// On shutdown (a deploy, a restart) stop the imports under way and say so.
let closing = false;
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, async () => {
  if (closing) return;
  closing = true;
  for (const [id, child] of running) {
    const job = jobs.get(id);
    Object.assign(job, { status: 'failed', error: 'The service restarted during this import. Start it again.', finishedAt: Date.now() });
    await save(job);
    stopTree(child);
  }
  for (const id of queue) { const job = jobs.get(id); Object.assign(job, { status: 'failed', error: 'The service restarted before this import began. Start it again.', finishedAt: Date.now() }); await save(job); }
  process.exit(0);
});

// Whether the model key works, for /health: a rejected key otherwise only shows as imports
// quietly falling back to the layout-only structure. Checked at start and every 10 minutes.
let model = { state: 'unchecked', at: 0 };
const refreshModel = () => {
  if (Date.now() - model.at < 600000) return;
  model.at = Date.now();
  checkModel().then((state) => {
    model = { state, at: Date.now() };
    if (state !== 'ok') console.error(`model: ${state}`);
  });
};
refreshModel();

createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  const parts = u.pathname.split('/').filter(Boolean);
  try {
    if (u.pathname === '/health') { refreshModel(); return send(res, 200, { ok: true, running: running.size, queued: queue.length, model: model.state }); }
    if (parts[0] === 'preview' && req.method === 'GET') {
      const id = fromPreviewKey(parts[1] || '');
      if (!id || jobs.get(id)?.status !== 'done') return fail(res, 404, 'not found');
      // The pages link each other and their pictures (../media/) relatively.
      const site = path.join(dirOf(id), 'portable');
      // The built site's pages are folders (about/index.html) linking each other relatively.
      let area = { look: 'look', media: 'media' }[parts[2]];
      let rel = parts.slice(3).join('/');
      if (area === 'look' && parts[3] === 'media') { area = 'media'; rel = parts.slice(4).join('/'); }
      else if (area === 'look' && (!rel || rel.endsWith('/') || u.pathname.endsWith('/'))) rel = path.join(rel, 'index.html');
      else if (area === 'look' && !path.extname(rel)) { res.writeHead(301, { location: `${parts.at(-1)}/` }); return res.end(); }
      const f = area && rel && within(path.join(site, area), rel);
      return f ? sendFile(res, f) : fail(res, 404, 'not found');
    }
    if (parts[0] === 's') return sites.servePublic(req, res, parts);
    if (!authorized(req)) return fail(res, 401, 'unauthorized');

    const who = whoIs(req);
    if (parts[0] === 'sites') return sites.serve(req, res, parts, u, who);
    if (parts[0] !== 'imports') return fail(res, 404, 'not found');
    if (parts.length === 1 && req.method === 'POST') {
      const b = await body(req).catch(() => null);
      if (!b) return fail(res, 400, 'Send JSON: {"url": "...", "owner": true}');
      if (!who.service && !who.id) return fail(res, 401, 'Sign in first.');
      const url = normalUrl(String(b.url || ''));
      if (!url || !(await isPublicHost(new URL(url).hostname))) return fail(res, 400, 'That is not a public web address.');
      // For now the artist says the site is theirs; real checks come later.
      if (b.owner !== true) return fail(res, 400, 'Confirm this is your own site (owner: true).');
      const again = b.reuse === true && latestDone(url);
      if (again) return send(res, 200, view(again));
      // The same site already on its way: that import, not a second one.
      const going = [...jobs.values()].find((j) => j.url === url && (j.status === 'queued' || j.status === 'running'));
      if (going) return send(res, 200, view(going));
      const by = who.service ? (typeof b.by === 'string' ? b.by.slice(0, 200) : null) : who.id;
      const no = refuse(req, by);
      if (no) return fail(res, 429, no);
      return send(res, 202, view(await create(url, by)));
    }
    if (parts.length === 1 && req.method === 'GET') {
      if (!who.service) return fail(res, 404, 'not found');
      return send(res, 200, [...jobs.values()].sort((a, b) => b.createdAt - a.createdAt).slice(0, 100).map(view));
    }
    const id = safeId(parts[1] || '');
    const job = id && jobs.get(id);
    if (!job) return fail(res, 404, 'no such import');
    const site = path.join(dirOf(id), 'portable');

    if (parts.length === 2 && req.method === 'GET') return send(res, 200, view(job));
    if (parts.length === 2 && req.method === 'DELETE') {
      if (!who.service && job.by !== who.id) return fail(res, 404, 'no such import');
      if (job.status === 'queued') { job.status = 'stopped'; job.finishedAt = Date.now(); queue.splice(queue.indexOf(id), 1); await save(job); }
      else if (job.status === 'running') { job.status = 'stopped'; stopTree(running.get(id)); }
      return send(res, 200, view(job));
    }
    if (req.method !== 'GET') return fail(res, 405, 'method not allowed');
    // Everything an import left behind (its log, what the crawler saw), in any
    // state: for finding out why an import went wrong.
    if (parts[2] === 'files') {
      if (!who.service) return fail(res, 404, 'not found');
      if (parts.length === 3) {
        const all = await readdir(dirOf(id), { recursive: true, withFileTypes: true }).catch(() => []);
        return send(res, 200, all.filter((e) => e.isFile()).map((e) => path.relative(dirOf(id), path.join(e.parentPath, e.name))).filter((f) => !/(^|\/)media\//.test(f)).sort());
      }
      const f = within(dirOf(id), parts.slice(3).join('/'));
      return f && (await exists(f)) ? sendFile(res, f) : fail(res, 404, 'not found');
    }
    if (job.status !== 'done') return fail(res, 409, `The import is ${job.status}.`);
    if (parts[2] === 'site' && parts.length === 3) return sendFile(res, path.join(site, 'site.json'));
    if (parts[2] === 'media' && parts.length === 4) { const f = within(path.join(site, 'media'), parts[3]); return f ? sendFile(res, f) : fail(res, 404, 'not found'); }
    return fail(res, 404, 'not found');
  } catch (e) {
    console.error(e);
    if (!res.headersSent) fail(res, 500, 'Something went wrong.');
  }
}).listen(PORT, HOST, () => console.log(`import service on http://${HOST}:${PORT} (${MAX_CONCURRENT} at once, $${MAX_USD} cap per import, storage: ${storage.name})`));
