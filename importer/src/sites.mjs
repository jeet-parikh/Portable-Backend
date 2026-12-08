// Artists' sites: what an import becomes once the artist keeps it. The import
// service (service.mjs) mounts these routes next to the imports.
//
// A site lives in SITES_DIR/<slug>/:
//   site.json   the working copy the studio edits (Portable's format)
//   meta.json   {slug, importId, owner, createdAt, updatedAt, publishedAt, pending}
//   media/      every picture the site uses: the import's, and ones uploaded since
//   template/   their own pages from the import, as templates the data fills (src/template/),
//               when the copy came out close to the original (meta.design "copy")
//   live/       the published site: live/site.json and its pages, drawn from template/
//               (design "copy") or in Portable's rebuild of their look ("rebuild").
//               Replaced whole on each publish. Phone pages, if any, are under live/_phone/.
//
//   POST /sites                    {importId, slug, by}  make a site from a finished import
//   GET  /sites?by=<user id>       the sites someone made
//   GET  /sites/check/<slug>       {available}
//   GET  /sites/<slug>             {meta, site, live}  live: the published site.json, or null
//   PUT  /sites/<slug>             {site, pending?}    save the working copy
//   POST /sites/<slug>/media       a picture (the body is the file)  -> {uri, width, height}
//   POST /sites/<slug>/publish     draw the working copy and make it the live site
//   GET  /sites/<slug>/media/<f>   one picture
//   GET  /sites/<slug>/draft/<page>  the working copy drawn, for the studio's preview
//   GET  /s/<slug>/<page>          the live site (public, no token)
//
// Files on disk for now; the storage moves to Supabase later.

import { cp, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import sharp from 'sharp';
import { normalizeSite } from './portable-site.mjs';
import { renderSite, lookCss } from './look/render.mjs';
import { pageFile, renderPage, writeSite } from './template/render.mjs';

const SLUG = /^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/;
// Names nobody gets: they'd be confusing as an address, or we need them.
const RESERVED = new Set(['www', 'app', 'api', 'admin', 'studio', 'portable', 'help', 'support', 'mail', 'blog', 'docs', 'static', 'assets', 'media', 'login', 'signup', 'account', 'settings', 'status']);
const TYPES = { '.html': 'text/html; charset=utf-8', '.json': 'application/json', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf', '.avif': 'image/avif', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.mp4': 'video/mp4' };
const readJson = async (f, d) => { try { return JSON.parse(await readFile(f, 'utf8')); } catch (e) { if (d !== undefined) return d; throw e; } };

export function sitesFor({ dir, importSite }) {
  const root = path.resolve(dir);
  const home = (slug) => path.join(root, slug);
  // One write at a time per site, so two saves can't interleave.
  const locks = new Map();
  const locked = (slug, fn) => {
    const prev = locks.get(slug) || Promise.resolve();
    const next = prev.then(fn, fn);
    locks.set(slug, next.catch(() => {}));
    return next;
  };

  const metaOf = (slug) => readJson(path.join(home(slug), 'meta.json'), null);
  const saveMeta = (meta) => writeFile(path.join(home(meta.slug), 'meta.json'), JSON.stringify(meta, null, 1));
  const available = async (slug) => SLUG.test(slug) && !RESERVED.has(slug) && !(await stat(home(slug)).catch(() => null));

  async function create({ importId, slug, by }) {
    const found = await importSite(importId);
    if (!found) return { error: [404, 'That import isn’t finished or doesn’t exist.'] };
    if (!(await available(slug))) return { error: [409, 'That address is taken.'] };
    const dir = home(slug);
    await mkdir(dir, { recursive: true });
    await cp(path.join(found.dir, 'media'), path.join(dir, 'media'), { recursive: true }).catch(() => mkdir(path.join(dir, 'media'), { recursive: true }));
    const site = normalizeSite(found.site);
    await writeFile(path.join(dir, 'site.json'), JSON.stringify(site));
    // Their own pages, when the import's copy of them came out close enough to the original.
    const tdir = path.join(found.dir, '..', 'template');
    const copy = await readJson(path.join(tdir, 'index.json'), null);
    const design = copy?.check?.ok ? 'copy' : 'rebuild';
    if (design === 'copy') await cp(tdir, path.join(dir, 'template'), { recursive: true });
    const now = Date.now();
    const meta = { slug, importId, url: site.source.url, owner: by || null, design, createdAt: now, updatedAt: now, publishedAt: null, pending: [] };
    await saveMeta(meta);
    // A new site goes live as it was imported, so the address works straight away.
    await publish(slug);
    return { site: await read(slug) };
  }

  async function read(slug) {
    const meta = await metaOf(slug);
    if (!meta) return null;
    return { meta, site: await readJson(path.join(home(slug), 'site.json')), live: await readJson(path.join(home(slug), 'live', 'site.json'), null) };
  }

  async function save(slug, body) {
    return locked(slug, async () => {
      const meta = await metaOf(slug);
      if (!meta) return null;
      const site = normalizeSite(body.site || {});
      // Every picture must be one this site has.
      const have = new Set(await readdir(path.join(home(slug), 'media')).catch(() => []));
      site.works = site.works.filter((w) => !w.photo.uri.startsWith('media/') || have.has(w.photo.uri.slice(6)));
      const clean = normalizeSite(site);
      await writeFile(path.join(home(slug), 'site.json.tmp'), JSON.stringify(clean));
      await rename(path.join(home(slug), 'site.json.tmp'), path.join(home(slug), 'site.json'));
      meta.updatedAt = Date.now();
      if (Array.isArray(body.pending)) meta.pending = [...new Set(body.pending.filter((x) => typeof x === 'string').map((x) => x.slice(0, 100)))].slice(0, 1000);
      await saveMeta(meta);
      return read(slug);
    });
  }

  async function addMedia(slug, buf) {
    if (!(await metaOf(slug))) return null;
    const img = sharp(buf, { failOn: 'error', limitInputPixels: 120e6 }).rotate();
    const { width = 0, height = 0 } = await img.metadata();
    if (!width || !height) throw new Error('not a picture');
    const out = await img.resize({ width: 2000, height: 2000, fit: 'inside', withoutEnlargement: true }).webp({ quality: 84 }).toBuffer({ resolveWithObject: true });
    const name = `${randomBytes(6).toString('hex')}.webp`;
    await writeFile(path.join(home(slug), 'media', name), out.data);
    return { uri: `media/${name}`, width: out.info.width, height: out.info.height };
  }

  async function draw(site, mediaBase) {
    if (!site.site.look) throw new Error('This site has no look of its own yet.');
    return renderSite(site, { mediaBase, css: await lookCss() }).files;
  }

  async function publish(slug) {
    return locked(slug, async () => {
      const meta = await metaOf(slug);
      if (!meta) return null;
      const site = await readJson(path.join(home(slug), 'site.json'));
      // Drawn to the side, then swapped in, so visitors never see half a site.
      const next = path.join(home(slug), `live.${randomBytes(4).toString('hex')}`);
      if (meta.design === 'copy') await writeSite(path.join(home(slug), 'template'), site, next);
      else {
        const files = await draw(site, 'media/');
        await mkdir(next, { recursive: true });
        for (const [name, html] of Object.entries(files)) await writeFile(path.join(next, name), html);
      }
      await writeFile(path.join(next, 'site.json'), JSON.stringify(site));
      const old = path.join(home(slug), `old.${randomBytes(4).toString('hex')}`);
      await rename(path.join(home(slug), 'live'), old).catch(() => {});
      await rename(next, path.join(home(slug), 'live'));
      await rm(old, { recursive: true, force: true });
      Object.assign(meta, { publishedAt: Date.now(), pending: [] });
      await saveMeta(meta);
      return read(slug);
    });
  }

  async function list(by) {
    const out = [];
    for (const slug of await readdir(root).catch(() => [])) {
      const meta = await metaOf(slug);
      if (meta && (!by || meta.owner === by)) out.push(meta);
    }
    return out.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  // ---------- http ----------
  const send = (res, code, body, type = 'application/json') => {
    res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store' });
    res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
  };
  const fail = (res, code, error) => send(res, code, { error });
  const within = (base, rel) => { const f = path.resolve(base, '.' + path.sep + decodeURIComponent(rel || 'index.html')); return f.startsWith(base + path.sep) ? f : null; };
  async function sendFile(res, file, cache = 'no-cache') {
    const st = await stat(file).catch(() => null);
    if (!st?.isFile()) return fail(res, 404, 'not found');
    res.writeHead(200, { 'content-type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream', 'content-length': st.size, 'cache-control': cache });
    createReadStream(file).pipe(res);
  }
  async function raw(req, limit) {
    const chunks = [];
    let n = 0;
    for await (const c of req) { n += c.length; if (n > limit) throw Object.assign(new Error('too large'), { status: 413 }); chunks.push(c); }
    return Buffer.concat(chunks);
  }
  const json = async (req, limit) => { const b = await raw(req, limit); return b.length ? JSON.parse(b.toString('utf8')) : {}; };

  /** The public live site: GET /s/<slug>/<page>. Needs no token. */
  async function servePublic(req, res, parts) {
    const slug = parts[1];
    if (!SLUG.test(slug || '') || req.method !== 'GET') return fail(res, 404, 'not found');
    // /s/<slug> -> /s/<slug>/ so the pages' relative links resolve.
    if (parts.length === 2 && !req.url.split('?')[0].endsWith('/')) { res.writeHead(301, { location: `/s/${slug}/` }); return res.end(); }
    const rest = await pageFile(path.join(home(slug), 'live'), parts.slice(2).join('/') + (req.url.split('?')[0].endsWith('/') && parts.length > 2 ? '/' : ''), req.headers['user-agent']);
    if (parts[2] === 'media') { const f = within(path.join(home(slug), 'media'), parts.slice(3).join('/')); return f ? sendFile(res, f, 'public, max-age=31536000, immutable') : fail(res, 404, 'not found'); }
    const f = within(path.join(home(slug), 'live'), rest);
    if (!f || f.endsWith('site.json')) return fail(res, 404, 'not found');
    return sendFile(res, f);
  }

  /** The token-holding API: everything under /sites. */
  async function serve(req, res, parts, url) {
    if (parts.length === 1 && req.method === 'GET') return send(res, 200, await list(url.searchParams.get('by')));
    if (parts.length === 1 && req.method === 'POST') {
      const b = await json(req, 10000).catch(() => null);
      if (!b) return fail(res, 400, 'Send JSON: {"importId": "...", "slug": "..."}');
      const slug = String(b.slug || '').toLowerCase();
      if (!SLUG.test(slug)) return fail(res, 400, 'An address is 3 to 40 letters, numbers or dashes.');
      const r = await create({ importId: String(b.importId || ''), slug, by: typeof b.by === 'string' ? b.by.slice(0, 200) : null });
      return r.error ? fail(res, ...r.error) : send(res, 201, r.site);
    }
    if (parts[1] === 'check' && parts.length === 3 && req.method === 'GET') {
      const slug = String(parts[2]).toLowerCase();
      return send(res, 200, { slug, available: await available(slug), reason: !SLUG.test(slug) ? 'invalid' : RESERVED.has(slug) ? 'reserved' : undefined });
    }
    const slug = parts[1];
    if (!SLUG.test(slug || '') || !(await metaOf(slug))) return fail(res, 404, 'no such site');

    if (parts.length === 2 && req.method === 'GET') return send(res, 200, await read(slug));
    if (parts.length === 2 && req.method === 'PUT') {
      const b = await json(req, 20e6).catch((e) => (e.status === 413 ? 'large' : null));
      if (b === 'large') return fail(res, 413, 'That’s too much to save at once.');
      if (!b?.site) return fail(res, 400, 'Send JSON: {"site": {...}}');
      return send(res, 200, await save(slug, b));
    }
    if (parts[2] === 'media' && parts.length === 3 && req.method === 'POST') {
      const buf = await raw(req, 40e6).catch(() => null);
      if (!buf) return fail(res, 413, 'Pictures can be up to 40 MB.');
      try { return send(res, 201, await addMedia(slug, buf)); }
      catch { return fail(res, 400, 'That file isn’t a picture we can read.'); }
    }
    if (parts[2] === 'publish' && parts.length === 3 && req.method === 'POST') {
      try { return send(res, 200, await publish(slug)); }
      catch (e) { return fail(res, 422, e.message); }
    }
    if (parts[2] === 'media' && parts.length === 4 && req.method === 'GET') {
      const f = within(path.join(home(slug), 'media'), parts[3]);
      return f ? sendFile(res, f, 'private, max-age=31536000, immutable') : fail(res, 404, 'not found');
    }
    if (parts[2] === 'draft' && req.method === 'GET') {
      // Drawn fresh each time: the studio shows edits as soon as they're saved.
      const meta = await metaOf(slug);
      if (meta.design === 'copy') return serveDraftCopy(req, res, slug, parts, url);
      const name = parts.slice(3).join('/') || 'index.html';
      if (parts.length === 3 && !url.pathname.endsWith('/')) { res.writeHead(301, { location: `${url.pathname}/` }); return res.end(); }
      let files;
      try { files = await draw(await readJson(path.join(home(slug), 'site.json')), '../media/'); }
      catch (e) { return send(res, 422, `<p style="font:14px system-ui;padding:24px">${String(e.message).replace(/</g, '&lt;')}</p>`, 'text/html; charset=utf-8'); }
      return files[name] ? send(res, 200, files[name], 'text/html; charset=utf-8') : fail(res, 404, 'not found');
    }
    return fail(res, 404, 'not found');
  }

  /** The draft of a copied site: GET /sites/<slug>/draft/<page path>/ fills that page's template now. */
  async function serveDraftCopy(req, res, slug, parts, url) {
    const tdir = path.join(home(slug), 'template');
    const rest = parts.slice(3);
    if (rest[0] === 'media') { const f = within(path.join(home(slug), 'media'), rest.slice(1).join('/')); return f ? sendFile(res, f, 'private, max-age=31536000, immutable') : fail(res, 404, 'not found'); }
    if (rest[0] === '_portable') { const f = within(path.join(tdir, 'shared', '_portable'), rest.slice(1).join('/')); return f ? sendFile(res, f, 'private, max-age=3600') : fail(res, 404, 'not found'); }
    // Pages are folders: /about -> /about/ so the page's relative links resolve.
    if (rest.at(-1) === 'index.html') rest.pop();
    else if (!url.pathname.endsWith('/')) { res.writeHead(301, { location: `${url.pathname}/` }); return res.end(); }
    const key = '/' + rest.map((p) => decodeURIComponent(p)).join('/');
    const phone = /iPhone|iPod|Android.+Mobile|Mobile Safari|Windows Phone/i.test(req.headers['user-agent'] || '');
    let html;
    try { html = await renderPage(tdir, await readJson(path.join(home(slug), 'site.json')), { key, device: phone ? 'phone' : 'desk' }); }
    catch (e) { return send(res, 422, `<p style="font:14px system-ui;padding:24px">${String(e.message).replace(/</g, '&lt;')}</p>`, 'text/html; charset=utf-8'); }
    return html ? send(res, 200, html, 'text/html; charset=utf-8') : fail(res, 404, 'not found');
  }

  return { serve, servePublic, publish, read };
}
