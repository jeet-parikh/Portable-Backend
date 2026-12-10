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
async function makeSite(slug, owner, extra = {}) {
  const dir = path.join(sitesDir, slug);
  await mkdir(path.join(dir, 'media'), { recursive: true });
  await writeFile(path.join(dir, 'site.json'), JSON.stringify({ site: { title: slug }, works: [], projects: [], home: [] }));
  await writeFile(path.join(dir, 'meta.json'), JSON.stringify({ slug, importId: 'x', url: `https://${slug}.example/`, owner, createdAt: 1, updatedAt: 1, publishedAt: null, pending: [], ...extra }));
}

const port = 19000 + Math.floor(Math.random() * 1000);
const child = spawn(process.execPath, [SERVICE], { env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), SERVICE_TOKEN: TOKEN, DATA_DIR: path.join(root, 'data'), SITES_DIR: sitesDir, ANTHROPIC_API_KEY: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
let out = '';
child.stdout.on('data', (d) => (out += d)); child.stderr.on('data', (d) => (out += d));

try {
  // Made before sign-in (no `shared` yet): the service shares them when it starts.
  await makeSite('old-site', 'user-old');
  await makeSite('older-site', null);
  // Made since: private to their owners.
  await makeSite('anns-site', 'user-ann', { shared: false });
  await makeSite('bobs-site', 'user-bob', { shared: false });
  for (let i = 0; i < 50 && !out.includes('import service on'); i++) await sleep(100);

  // As the web app's proxy sends it: the token, and who is signed in.
  const as = (user, { email = '' } = {}) => async (method, p, body) => {
    const headers = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' };
    if (user !== undefined) Object.assign(headers, { 'x-portable-user': user ?? '', 'x-portable-email': email });
    const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    let json; try { json = JSON.parse(await r.text()); } catch {}
    return { status: r.status, json };
  };
  const service = as(undefined);
  const nobody = as(null);
  const ann = as('user-ann', { email: 'ann@example.com' });

  console.log('signed out');
  check((await nobody('GET', '/sites')).status === 401, 'can’t list sites');
  check((await nobody('GET', '/sites/anns-site')).status === 401, 'can’t open a site');
  check((await nobody('POST', '/imports', { url: 'https://example.com/', owner: true })).status === 401, 'can’t start an import');
  check((await fetch(`http://127.0.0.1:${port}/s/anns-site/`)).status !== 401, 'live sites are still public');

  console.log('signed in');
  const mine = await ann('GET', '/sites');
  const slugs = (mine.json || []).map((s) => s.slug).sort().join();
  check(mine.status === 200 && slugs === 'anns-site,old-site,older-site', 'lists their own sites and the shared ones', slugs);
  check(!(await ann('GET', '/sites?by=user-bob')).json?.some((s) => s.slug === 'bobs-site'), '?by= can’t list someone else’s');
  check((await ann('GET', '/sites/anns-site')).status === 200, 'opens their own site');
  check((await ann('GET', '/sites/bobs-site')).status === 404, 'someone else’s site is “no such site”');
  check((await ann('PUT', '/sites/bobs-site', { site: {} })).status === 404, 'can’t save someone else’s site');
  check((await ann('GET', '/sites/old-site')).status === 200, 'opens a shared site, whoever made it');
  check((await ann('GET', '/sites/older-site')).status === 200, 'opens a shared site with no owner');
  check((await ann('GET', '/imports')).status === 404, 'can’t list every import');
  const meta = JSON.parse(await readFile(path.join(sitesDir, 'old-site', 'meta.json'), 'utf8'));
  check(meta.shared === true && meta.owner === 'user-old', 'sites made before sign-in were shared at start, keeping their owner');
  const ann2 = JSON.parse(await readFile(path.join(sitesDir, 'anns-site', 'meta.json'), 'utf8'));
  check(ann2.shared === false, 'sites made since stay private');

  console.log('the service itself (no user)');
  check((await service('GET', '/sites')).json?.length === 4, 'lists every site');
  check((await service('GET', '/sites?by=user-bob')).json?.map((s) => s.slug).join() === 'bobs-site', 'lists someone’s with ?by=');
  check((await service('GET', '/sites/bobs-site')).status === 200, 'opens any site');
} finally {
  child.kill();
  await rm(root, { recursive: true, force: true });
}
console.log(failures ? `\n${failures} failed` : '\nall passed');
process.exit(failures ? 1 : 0);
