#!/usr/bin/env node
// Who can reach which site (src/service.mjs whoIs, src/sites.mjs serve). Starts its own copy of the
// service on a spare port, with two made-up sites on disk. No network, no model: a few seconds.
//
//   node test/owners.test.mjs
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const SERVICE = path.join(here, '..', 'src', 'service.mjs');
const TOKEN = 'test-' + Math.random().toString(36).slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (ok, what, detail = '') => { console.log(`${ok ? '  ok  ' : '  FAIL'} ${what}${detail ? `  (${detail})` : ''}`); if (!ok) failures++; };

const root = await mkdtemp(path.join(tmpdir(), 'portable-owners-test-'));
const sitesDir = path.join(root, 'sites');
async function makeSite(slug, owner) {
  const dir = path.join(sitesDir, slug);
  await mkdir(path.join(dir, 'media'), { recursive: true });
  await writeFile(path.join(dir, 'site.json'), JSON.stringify({ site: { title: slug }, works: [], projects: [], home: [] }));
  await writeFile(path.join(dir, 'meta.json'), JSON.stringify({ slug, importId: 'x', url: `https://${slug}.example/`, owner, createdAt: 1, updatedAt: 1, publishedAt: null, pending: [] }));
}

const port = 19000 + Math.floor(Math.random() * 1000);
const child = spawn(process.execPath, [SERVICE], { env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), SERVICE_TOKEN: TOKEN, DATA_DIR: path.join(root, 'data'), SITES_DIR: sitesDir, ANTHROPIC_API_KEY: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
let out = '';
child.stdout.on('data', (d) => (out += d)); child.stderr.on('data', (d) => (out += d));

try {
  await makeSite('anns-site', 'user-ann');
  await makeSite('bobs-site', 'user-bob');
  await makeSite('old-site', null);
  for (let i = 0; i < 50 && !out.includes('import service on'); i++) await sleep(100);

  // As the web app's proxy sends it: the token, and who is signed in.
  const as = (user, { email = '', admin = false } = {}) => async (method, p, body) => {
    const headers = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' };
    if (user !== undefined) Object.assign(headers, { 'x-portable-user': user ?? '', 'x-portable-email': email, 'x-portable-admin': admin ? '1' : '0' });
    const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    let json; try { json = JSON.parse(await r.text()); } catch {}
    return { status: r.status, json };
  };
  const service = as(undefined);
  const nobody = as(null);
  const ann = as('user-ann', { email: 'ann@example.com' });
  const admin = as('user-ada', { email: 'ada@example.com', admin: true });

  console.log('signed out');
  check((await nobody('GET', '/sites')).status === 401, 'can’t list sites');
  check((await nobody('GET', '/sites/anns-site')).status === 401, 'can’t open a site');
  check((await nobody('POST', '/imports', { url: 'https://example.com/', owner: true })).status === 401, 'can’t start an import');
  check((await fetch(`http://127.0.0.1:${port}/s/anns-site/`)).status !== 401, 'live sites are still public');

  console.log('signed in');
  const mine = await ann('GET', '/sites');
  check(mine.status === 200 && mine.json.map((s) => s.slug).join() === 'anns-site', 'lists only their own sites', JSON.stringify(mine.json?.map((s) => s.slug)));
  check((await ann('GET', '/sites?by=user-bob')).json?.map((s) => s.slug).join() === 'anns-site', '?by= can’t list someone else’s');
  check((await ann('GET', '/sites/anns-site')).status === 200, 'opens their own site');
  check((await ann('GET', '/sites/bobs-site')).status === 404, 'someone else’s site is “no such site”');
  check((await ann('PUT', '/sites/bobs-site', { site: {} })).status === 404, 'can’t save someone else’s site');
  check((await ann('GET', '/sites/old-site')).status === 404, 'a site with no owner is closed until claimed');
  check((await ann('GET', '/sites?unclaimed=1')).status === 403, 'only admins see sites with no owner');
  check((await ann('POST', '/sites/old-site/claim')).status === 403, 'only admins can claim');
  check((await ann('GET', '/imports')).status === 404, 'can’t list every import');

  console.log('admin');
  const old = await admin('GET', '/sites?unclaimed=1');
  check(old.status === 200 && old.json.map((s) => s.slug).join() === 'old-site', 'sees sites with no owner');
  const claimed = await admin('POST', '/sites/old-site/claim');
  check(claimed.status === 200 && claimed.json.owner === 'user-ada', 'claims one');
  const meta = JSON.parse(await readFile(path.join(sitesDir, 'old-site', 'meta.json'), 'utf8'));
  check(meta.owner === 'user-ada' && meta.ownerEmail === 'ada@example.com', 'the owner’s id and email are kept');
  check((await admin('GET', '/sites/old-site')).status === 200, 'then opens it');
  check((await admin('POST', '/sites/anns-site/claim')).status === 409, 'can’t claim a site that has an owner');
  check((await ann('GET', '/sites/old-site')).status === 404, 'a claimed site is closed to others');

  console.log('the service itself (no user)');
  check((await service('GET', '/sites')).json?.length === 3, 'lists every site');
  check((await service('GET', '/sites?by=user-bob')).json?.map((s) => s.slug).join() === 'bobs-site', 'lists someone’s with ?by=');
  check((await service('GET', '/sites/bobs-site')).status === 200, 'opens any site');
} finally {
  child.kill();
  await rm(root, { recursive: true, force: true });
}
console.log(failures ? `\n${failures} failed` : '\nall passed');
process.exit(failures ? 1 : 0);
