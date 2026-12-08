// Keeps imports on the public internet. An artist's address is checked when it
// is submitted, but a public name can still resolve to, or redirect to, an
// address inside the worker's own network (Fly's private network, cloud
// metadata, localhost). Imported for its side effects: every fetch() and every
// Chromium request then goes only to public addresses.
//
// IMPORT_ALLOW_PRIVATE=1 turns this off (local development against a local site).
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import { chromium } from 'playwright';

const blocked = new BlockList();
for (const [a, n] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]]) blocked.addSubnet(a, n, 'ipv4');
for (const [a, n] of [['::', 127], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8], ['64:ff9b::', 96]]) blocked.addSubnet(a, n, 'ipv6');

const isPrivateIp = (ip) => {
  const mapped = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  if (mapped) ip = mapped[1];
  return blocked.check(ip, isIP(ip) === 6 ? 'ipv6' : 'ipv4');
};

// Local servers this process started itself (the template builder serves its copies to its own
// browser): Chromium may reach these ports on 127.0.0.1, and nothing else private.
const trusted = new Set();
export const trustLocalPort = (port) => trusted.add(Number(port));
const isTrusted = (host, port) => host === '127.0.0.1' && trusted.has(Number(port));

const cache = new Map();
/** True when every address the host resolves to is public. */
export function isPublicHost(host) {
  host = host.replace(/^\[|\]$/g, '');
  if (isIP(host)) return Promise.resolve(!isPrivateIp(host));
  if (/(^|\.)(localhost|local|internal)$/i.test(host)) return Promise.resolve(false);
  if (!cache.has(host)) cache.set(host, lookup(host, { all: true }).then((as) => as.length > 0 && as.every((a) => !isPrivateIp(a.address)), () => true /* unresolvable: the request fails on its own */));
  return cache.get(host);
}
export async function isPublicUrl(url) {
  let u;
  try { u = new URL(url); } catch { return false; }
  if (u.protocol === 'data:' || u.protocol === 'blob:') return true;
  if (!/^https?:$/.test(u.protocol)) return false;
  return isPublicHost(u.hostname);
}

if (process.env.IMPORT_ALLOW_PRIVATE !== '1' && !globalThis.__portableNetGuard) {
  globalThis.__portableNetGuard = true;

  // fetch(): check the address, and follow redirects by hand so each hop is checked.
  const realFetch = globalThis.fetch;
  globalThis.fetch = async function guardedFetch(input, init = {}) {
    let url = typeof input === 'string' || input instanceof URL ? String(input) : input.url;
    const follow = (init.redirect ?? 'follow') === 'follow';
    for (let hop = 0; hop < 10; hop++) {
      if (!(await isPublicUrl(url))) throw new TypeError(`blocked: ${new URL(url).host} is not a public address`);
      const res = await realFetch(hop === 0 ? input : url, { ...init, redirect: 'manual' });
      if (!follow || res.status < 300 || res.status > 399 || !res.headers.get('location')) {
        if (hop > 0) Object.defineProperty(res, 'url', { value: url });
        return res;
      }
      url = new URL(res.headers.get('location'), url).toString();
    }
    throw new TypeError('too many redirects');
  };

  // Chromium: all its traffic goes through a small proxy in this process, which
  // connects only to the public address it checked itself. That covers every
  // redirect hop and a name that changes its answer between check and connect.
  // (Playwright routes see only the first address of a redirect.)
  let proxy;
  const realLaunch = chromium.launch.bind(chromium);
  chromium.launch = async (opts = {}) => {
    proxy ||= await startProxy();
    // "<-loopback>" stops Chromium from skipping the proxy for localhost.
    return realLaunch({ ...opts, proxy: { server: `http://127.0.0.1:${proxy}`, bypass: '<-loopback>' } });
  };
}

async function publicAddress(host) {
  host = host.replace(/^\[|\]$/g, '');
  const addrs = isIP(host) ? [{ address: host }] : await lookup(host, { all: true }).catch(() => []);
  if (!addrs.length || addrs.some((a) => isPrivateIp(a.address))) return null;
  return addrs[0].address;
}

async function startProxy() {
  const { createServer, request } = await import('node:http');
  const { connect } = await import('node:net');
  const server = createServer(async (req, res) => {
    // Plain http: the request line carries the full address.
    let u;
    try { u = new URL(req.url); } catch { res.writeHead(400).end(); return; }
    const ip = u.protocol === 'http:' && (isTrusted(u.hostname, u.port) ? u.hostname : await publicAddress(u.hostname));
    if (!ip) { res.writeHead(403).end('blocked: not a public address'); return; }
    const headers = { ...req.headers, host: u.host };
    delete headers['proxy-connection'];
    const up = request({ host: ip, port: u.port || 80, path: u.pathname + u.search, method: req.method, headers }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
    up.on('error', () => res.destroy());
    req.pipe(up);
  });
  // https and websockets: a tunnel to host:port.
  server.on('connect', async (req, client, head) => {
    const [host, port] = [req.url.replace(/:\d+$/, ''), Number(req.url.match(/:(\d+)$/)?.[1] || 443)];
    const ip = await publicAddress(host);
    if (!ip) { client.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return; }
    const up = connect(port, ip, () => { client.write('HTTP/1.1 200 Connection Established\r\n\r\n'); if (head?.length) up.write(head); up.pipe(client); client.pipe(up); });
    up.on('error', () => client.destroy());
    client.on('error', () => up.destroy());
  });
  server.on('clientError', (_, sock) => sock.destroy());
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  server.unref();
  return server.address().port;
}
