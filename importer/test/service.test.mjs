#!/usr/bin/env node
// End-to-end checks for the import service (src/service.mjs). Starts its own
// copies of the service on spare ports, against real public sites.
//
//   node test/service.test.mjs          (about 3 minutes)
//
// With ANTHROPIC_API_KEY set, the one full import and the spend-cap check use
// the model: about $0.10 in all.
import { spawn, execSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const here = path.dirname(fileURLToPath(import.meta.url));
const SERVICE = path.join(here, '..', 'src', 'service.mjs');
const TOKEN = 'test-' + Math.random().toString(36).slice(2);
const SITE = process.env.TEST_SITE || 'https://moshopefoluwa.cargo.site/';
const BIG_SITE = process.env.TEST_BIG_SITE || 'https://monicamueller.ch/';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (ok, what, detail = '') => { console.log(`${ok ? '  ok  ' : '  FAIL'} ${what}${detail ? `  (${detail})` : ''}`); if (!ok) failures++; };

async function startService(env, dir) {
  const port = 18000 + Math.floor(Math.random() * 1000);
  const child = spawn(process.execPath, [SERVICE], { env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), SERVICE_TOKEN: TOKEN, DATA_DIR: dir, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d) => (out += d)); child.stderr.on('data', (d) => (out += d));
  for (let i = 0; i < 50 && !out.includes('import service on'); i++) await sleep(100);
  const B = `http://127.0.0.1:${port}`;
  const api = async (method, p, body, headers = { authorization: `Bearer ${TOKEN}` }) => {
    const r = await fetch(B + p, { method, headers: { ...headers, 'content-type': 'application/json' }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
    const text = await r.text();
    let json; try { json = JSON.parse(text); } catch {}
    return { status: r.status, json, text };
  };
  const stop = async (sig = 'SIGTERM') => { child.kill(sig); await new Promise((r) => child.once('close', r)); };
  return { B, api, stop, child, log: () => out };
}
const until = async (api, id, test, ms = 600000) => {
  const t0 = Date.now();
  for (;;) { const { json } = await api('GET', `/imports/${id}`); if (test(json) || Date.now() - t0 > ms) return json; await sleep(1000); }
};
const finished = (j) => !['queued', 'running'].includes(j.status);
const procsFor = (dir) => { try { return execSync(`pgrep -f ${JSON.stringify(dir)} || true`).toString().trim().split('\n').filter(Boolean).length; } catch { return 0; } };

const root = await mkdtemp(path.join(tmpdir(), 'portable-service-test-'));
try {
  // ---------- requests ----------
  console.log('requests');
  const s = await startService({ MAX_CONCURRENT: '1' }, path.join(root, 'a'));
  const { api } = s;
  check((await api('GET', '/health', undefined, {})).status === 200, 'health needs no token');
  check((await api('GET', '/imports', undefined, {})).status === 401, 'no token is refused');
  check((await api('GET', '/imports', undefined, { authorization: 'Bearer wrong' })).status === 401, 'a wrong token is refused');
  check((await api('POST', '/imports', '{not json')).status === 400, 'bad JSON is refused');
  check((await api('POST', '/imports', { url: SITE })).status === 400, 'an import without the "my site" box is refused');
  for (const url of ['http://127.0.0.1:8080', 'localhost', 'http://10.0.0.5/', 'http://169.254.169.254/', 'localtest.me', 'file:///etc/passwd', 'ftp://example.com', 'not a url', 'http://[::1]/'])
    check((await api('POST', '/imports', { url, owner: true })).status === 400, `refuses ${url}`);
  check((await api('GET', '/imports/0123456789abcdef')).status === 404, 'an unknown import is 404');
  check((await api('GET', '/imports/../../etc')).status === 404, 'a path for an id is 404');
  const health = (await api('GET', '/health', undefined, {})).json;
  await sleep(1500); // the key is checked at start
  const model = (await api('GET', '/health', undefined, {})).json?.model;
  check(process.env.ANTHROPIC_API_KEY ? model === 'ok' : model === 'no key', 'health says whether the model key works', model || JSON.stringify(health));

  // ---------- build one: a draft that takes pictures ----------
  console.log('build one');
  check((await api('POST', '/imports', { kind: 'new', name: '  ' })).status === 400, 'a new site needs a name');
  const { status: dStatus, json: draft } = await api('POST', '/imports', { kind: 'new', name: 'Test Artist', notes: '' });
  check(dStatus === 201 && draft?.status === 'draft', 'a new site starts as a draft', draft?.status);
  check((await api('POST', `/imports/${draft.id}/start`)).status === 400, 'a draft with no pictures does not start');
  const picture = await sharp({ create: { width: 600, height: 800, channels: 3, background: '#c8553d' } }).jpeg().toBuffer();
  const up = await fetch(`${s.B}/imports/${draft.id}/media`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'x-filename': encodeURIComponent('Red field, 2024.jpg'), 'x-index': '0' }, body: picture });
  const upJson = await up.json();
  check(up.status === 201 && /^media\/[a-f0-9]+\.webp$/.test(upJson.uri) && upJson.width === 600, 'a picture is saved as webp', JSON.stringify(upJson));
  const bad = await fetch(`${s.B}/imports/${draft.id}/media`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}` }, body: 'not a picture' });
  check(bad.status === 400, 'a file that is not a picture is refused');
  check((await api('GET', `/imports/${draft.id}`)).json?.pictureCount === 1, 'the draft counts its pictures');
  const started = (await api('POST', `/imports/${draft.id}/start`)).json;
  check(['queued', 'running'].includes(started?.status), 'a draft with pictures starts', started?.status);
  check((await api('POST', `/imports/${draft.id}/start`)).status === 409, 'it starts only once');
  if (process.env.ANTHROPIC_API_KEY) await api('DELETE', `/imports/${draft.id}`); // the build itself costs; test/fresh pieces cover it
  else {
    const ended = await until(api, draft.id, finished, 60000);
    check(ended.status === 'failed' && /couldn’t build/i.test(ended.error || ''), 'without the model it fails and says so', ended.error);
  }
  const { titleFromFile } = await import('../src/fresh.mjs');
  for (const [file, want] of [['Blue hour, 2023.jpg', 'Blue hour|2023'], ['IMG_4021.JPG', '|'], ['tidepool-study-2.png', 'Tidepool study 2|'], ['Screenshot 2025-01-02 at 10.11.png', '|'], ['night_garden (2021).webp', 'Night garden|2021']])
    { const t = titleFromFile(file); check(`${t.title}|${t.year}` === want, `title from "${file}"`, `${t.title}|${t.year}`); }

  // ---------- one full import ----------
  console.log('a full import');
  const { json: job } = await api('POST', '/imports', { url: SITE, owner: true, by: 'test-user' });
  check(job?.status === 'running', 'it starts at once', job?.status);
  const { json: again } = await api('POST', '/imports', { url: SITE, owner: true });
  check(again?.id === job.id, 'the same site again is the same import', again?.status);
  const { json: queued } = await api('POST', '/imports', { url: 'https://example.com/', owner: true });
  check(queued?.status === 'queued', 'a second one waits its turn (1 at once)', queued?.status);
  check((await api('GET', `/imports/${job.id}/site`)).status === 409, 'the site is not served before it is done');
  check((await api('DELETE', `/imports/${queued.id}`)).json?.status === 'stopped', 'a waiting import can be stopped');
  const seen = new Set();
  const done = await until(api, job.id, (j) => { if (j.step) seen.add(j.step); return finished(j); });
  if (!process.env.ANTHROPIC_API_KEY) {
    // Every site is built by the model: without it the import ends, saying why.
    check(done.status === 'failed' && /needs the model/.test(done.detail || ''), 'without the model, the import fails and says why', done.status);
    console.log('  skip  the rest of the full import (no ANTHROPIC_API_KEY)');
  } else {
  check(done.status === 'done', 'it finishes', `${done.status} in ${done.seconds}s, $${done.costUsd}`);
  check(seen.has('build their site'), 'progress moves through the steps, to building the site', [...seen].join(' > '));
  check(done.counts?.works > 0 && done.counts?.projects > 0, 'it finds works and projects', JSON.stringify(done.counts));
  check(done.by === 'test-user', 'it keeps who asked');
  const site = await api('GET', `/imports/${job.id}/site`);
  check(site.status === 200 && site.json?.works?.length === done.counts.works, 'site.json is served');
  const pic = site.text.match(/media\/[a-z0-9]+\.webp/)?.[0];
  const media = pic && (await fetch(`${s.B}/imports/${job.id}/${pic}`, { headers: { authorization: `Bearer ${TOKEN}` } }));
  check(media?.status === 200 && media.headers.get('content-type') === 'image/webp', 'its pictures are served');
  check(pic && (await fetch(`${s.B}/imports/${job.id}/${pic}`)).status === 401, 'pictures need the token');
  const prev = await fetch(s.B + done.previewUrl);
  check(prev.status === 200 && (await prev.text()).includes('<html'), 'the preview link works without a token');
  check(pic && (await fetch(s.B + done.previewUrl.replace('look/index.html', pic))).status === 200, 'the preview\'s pictures load');
  check((await fetch(s.B + done.previewUrl.replace(/-[0-9a-f]{32}\//, '-' + '0'.repeat(32) + '/'))).status === 404, 'a forged preview link is 404');
  check((await fetch(s.B + done.previewUrl.replace('look/index.html', 'look/..%2F..%2Fjob.json'))).status === 404, 'the preview cannot reach other files');
  }
  check((await api('GET', '/imports')).json?.filter((j) => j.kind !== 'new').length === 2, 'the list shows both imports');

  // ---------- limits on starting ----------
  console.log('limits on starting');
  {
    const l = await startService({ MAX_CONCURRENT: '1', IMPORTS_PER_VISITOR_HOUR: '2', MAX_QUEUED: '2' }, path.join(root, 'l'));
    const as = (who) => ({ authorization: `Bearer ${TOKEN}`, 'x-portable-visitor': who });
    const go = (url, who) => l.api('POST', '/imports', { url, owner: true }, as(who));
    const a = await go('https://example.com/', 'v1');
    check(a.status === 202, 'a first import starts', a.status);
    check((await go('https://example.org/', 'v1')).status === 202, 'a second from the same visitor starts');
    const third = await go('https://example.net/', 'v1');
    check(third.status === 429 && /hour/.test(third.json?.error || ''), 'a third within the hour is refused', `${third.status} ${third.json?.error}`);
    check((await go('https://example.net/', 'v2')).status === 202, 'another visitor can still start one');
    const busy = await go('https://example.edu/', 'v3');
    check(busy.status === 429 && /busy/.test(busy.json?.error || ''), 'too many waiting is refused', `${busy.status} ${busy.json?.error}`);
    for (const j of (await l.api('GET', '/imports')).json || []) await l.api('DELETE', `/imports/${j.id}`);
    await l.stop();
  }

  // ---------- stopping ----------
  console.log('stopping');
  const { json: big } = await api('POST', '/imports', { url: BIG_SITE, owner: true });
  await until(api, big.id, () => procsFor(path.join(root, 'a', big.id)) >= 2, 30000);
  check(procsFor(path.join(root, 'a', big.id)) >= 2, 'an import runs as several processes');
  check((await api('DELETE', `/imports/${big.id}`)).json?.status === 'stopped', 'a running import can be stopped');
  await sleep(6000);
  check(procsFor(path.join(root, 'a', big.id)) === 0, 'stopping it leaves no process behind', `${procsFor(path.join(root, 'a', big.id))} left`);
  check((await until(api, big.id, finished)).status === 'stopped', 'it stays stopped');

  // ---------- restart ----------
  console.log('restart');
  const { json: cut } = await api('POST', '/imports', { url: BIG_SITE, owner: true });
  await until(api, cut.id, () => procsFor(path.join(root, 'a', cut.id)) >= 2, 30000);
  await s.stop('SIGTERM');
  await sleep(6000);
  check(procsFor(path.join(root, 'a', cut.id)) === 0, 'shutting down stops the imports under way', `${procsFor(path.join(root, 'a', cut.id))} left`);
  const s2 = await startService({}, path.join(root, 'a'));
  const after = (await s2.api('GET', `/imports/${cut.id}`)).json;
  check(after?.status === 'failed' && /restarted/.test(after.error), 'after a restart it says the import was cut short', after?.status);
  if (process.env.ANTHROPIC_API_KEY) {
    check((await s2.api('GET', `/imports/${job.id}`)).json?.status === 'done', 'finished imports survive a restart');
    check((await s2.api('GET', `/imports/${job.id}/site`)).status === 200, 'and are still served');
  } else check((await s2.api('GET', `/imports/${job.id}`)).json?.status === 'failed', 'ended imports survive a restart');
  await s2.stop();

  // ---------- limits ----------
  console.log('limits');
  const s3 = await startService({ IMPORT_TIMEOUT_MIN: '0.2' }, path.join(root, 'b'));
  const { json: slow } = await s3.api('POST', '/imports', { url: BIG_SITE, owner: true });
  const timed = await until(s3.api, slow.id, finished, 60000);
  check(timed.status === 'failed' && /longer than/.test(timed.error ?? ''), 'an import that runs too long is stopped', timed.error);
  await sleep(6000);
  check(procsFor(path.join(root, 'b', slow.id)) === 0, 'and leaves no process behind');
  await s3.stop();

  if (process.env.ANTHROPIC_API_KEY) {
    const s4 = await startService({ IMPORT_MAX_USD: '0.01' }, path.join(root, 'c'));
    const { json: capped } = await s4.api('POST', '/imports', { url: SITE, owner: true });
    const c = await until(s4.api, capped.id, finished);
    // A call goes out only while spend plus the calls under way is below the cap,
    // so a cap smaller than one call lets exactly one through.
    const calls = (await readFile(path.join(root, 'c', capped.id, 'spend.log'), 'utf8').catch(() => '')).split('\n').filter(Boolean).length;
    check(c.status === 'done', 'a spend cap still gives a finished site', `${c.status}, $${c.costUsd} of $${c.capUsd}`);
    check(calls === 1, 'the cap stops further model calls', `${calls} call(s), $${c.costUsd}`);
    check(c.counts?.works > 0, 'pages past the cap keep the layout-only draft', JSON.stringify(c.counts));
    await s4.stop();
  } else console.log('  skip  spend cap (no ANTHROPIC_API_KEY)');
} finally {
  await rm(root, { recursive: true, force: true });
}
console.log(failures ? `\n${failures} failed` : '\nall passed');
process.exit(failures ? 1 : 0);
