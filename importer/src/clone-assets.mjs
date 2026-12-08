// Brings a copied site's stylesheets and fonts home.
//
// A copy made by clone.mjs still asks the original host for its stylesheets
// and fonts. Fonts asked for from another address are refused by browsers
// unless the host allows it, which is why icons and custom typefaces go
// missing. This fetches each stylesheet and each font it names, saves them
// under <dist>/_portable/assets/, and points the pages at the saved files.
// Pictures and films are left where they are for now.
//
//   node src/clone-assets.mjs <dist dir> <original site url>
import { readFile, writeFile, readdir, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';
const name = (url, ext) => createHash('sha1').update(url).digest('hex').slice(0, 14) + ext;
const unamp = (s) => s.replace(/&amp;/g, '&');
const FONT_EXT = /\.(woff2|woff|ttf|otf|eot)(?=$|[?#])/i;
const URL_IN_CSS = /url\(\s*(['"]?)([^'")]+)\1\s*\)/g;
const FONT_FACE = /@font-face\s*\{[^}]*\}/gi;

// `used`: the typefaces the pages really drew with. Given, only those are fetched (a theme can
// name hundreds it never shows); each in the one format a current browser asks for.
export async function localise(dist, siteUrl, used = null) {
  const dir = path.join(dist, '_portable', 'assets');
  await mkdir(dir, { recursive: true });
  const saved = new Map(); // remote address -> promise of local path (or null when it could not be fetched)
  const count = { css: 0, fonts: 0, failed: 0 };

  const get = async (url, type) => {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 20000);
    try {
      const res = await fetch(url, { headers: { 'user-agent': UA, referer: siteUrl, accept: type === 'css' ? 'text/css,*/*;q=0.1' : '*/*' }, signal: ctl.signal, redirect: 'follow' });
      if (!res.ok) throw new Error(`status ${res.status}`);
      return { body: Buffer.from(await res.arrayBuffer()), type: res.headers.get('content-type') || '' };
    } finally { clearTimeout(t); }
  };

  const font = (url) => {
    if (!saved.has(url)) saved.set(url, (async () => {
      try {
        const { body, type } = await get(url, 'font');
        if (body.length < 200 || /html/i.test(type)) throw new Error('not a font');
        const ext = url.match(FONT_EXT)?.[0].toLowerCase() || (/woff2/.test(type) ? '.woff2' : /woff/.test(type) ? '.woff' : /opentype|otf/.test(type) ? '.otf' : /truetype|ttf/.test(type) ? '.ttf' : '.woff2');
        const file = name(url, ext);
        await writeFile(path.join(dir, file), body);
        count.fonts++;
        return `/_portable/assets/${file}`;
      } catch { count.failed++; return null; }
    })());
    return saved.get(url);
  };

  // Every address in a stylesheet made whole; fonts fetched and pointed at the saved file.
  const fixCss = async (text, base, depth = 0) => {
    const absolute = (u) => { try { return /^(data:|#|about:)/i.test(u) ? u : new URL(u, base).href; } catch { return u; } };
    const jobs = [];
    for (const block of text.match(FONT_FACE) || []) {
      const family = (block.match(/font-family\s*:\s*([^;}]+)/i)?.[1] || '').trim().replace(/^['"]|['"]$/g, '').toLowerCase();
      if (used?.size && family && !used.has(family)) continue;
      const src = [...block.matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)(\s*format\(\s*['"]?([\w-]+)['"]?\s*\))?/g)].map((m) => ({ u: absolute(m[2].trim()), kind: (m[4] || m[2].match(FONT_EXT)?.[1] || '').toLowerCase() })).filter((x) => /^https?:/.test(x.u));
      const pick = src.find((x) => x.kind === 'woff2') || src.find((x) => x.kind === 'woff') || src.find((x) => /truetype|opentype|ttf|otf/.test(x.kind)) || src[0];
      if (pick) jobs.push(font(pick.u));
    }
    if (depth < 3) for (const m of text.matchAll(/@import\s+(?:url\(\s*)?['"]?([^'")\s;]+)['"]?\s*\)?/gi)) { const u = absolute(m[1]); if (/^https?:/.test(u)) jobs.push(sheet(u, depth + 1)); }
    await Promise.all(jobs);
    const where = async (u) => (saved.has(u) ? (await saved.get(u)) || u : u);
    let out = '';
    let last = 0;
    for (const m of text.matchAll(URL_IN_CSS)) {
      out += text.slice(last, m.index) + `url("${await where(absolute(m[2].trim()))}")`;
      last = m.index + m[0].length;
    }
    out += text.slice(last);
    const imports = [...out.matchAll(/@import\s+['"]([^'"]+)['"]/gi)];
    for (const m of imports) out = out.replace(m[0], `@import "${await where(absolute(m[1]))}"`);
    return out;
  };

  const sheet = (url, depth = 0) => {
    if (!saved.has(url)) saved.set(url, (async () => {
      try {
        const { body, type } = await get(url, 'css');
        if (/html/i.test(type)) throw new Error('not a stylesheet');
        const file = name(url, '.css');
        await writeFile(path.join(dir, file), await fixCss(body.toString('utf8'), url, depth));
        count.css++;
        return `/_portable/assets/${file}`;
      } catch { count.failed++; return null; }
    })());
    return saved.get(url);
  };

  const pages = [];
  const walk = async (d) => { for (const e of await readdir(d, { withFileTypes: true })) { if (e.name === '_portable') continue; const p = path.join(d, e.name); if (e.isDirectory()) await walk(p); else if (e.name === 'index.html') pages.push(p); } };
  await walk(dist);

  for (const file of pages) {
    let html = await readFile(file, 'utf8');
    // linked stylesheets
    const links = [...html.matchAll(/<link\b[^>]*>/gi)].filter((m) => /rel=["']?[^"'>]*stylesheet/i.test(m[0]));
    const swaps = await Promise.all(links.map(async (m) => {
      const href = m[0].match(/href=(["'])(.*?)\1/i)?.[2];
      if (!href || !/^https?:/i.test(href)) return null;
      const local = await sheet(unamp(href));
      return local ? [m[0], m[0].replace(href, local).replace(/\s(integrity|crossorigin)(=(["']).*?\3)?/gi, '')] : null;
    }));
    for (const s of swaps) if (s) html = html.split(s[0]).join(s[1]);
    // stylesheets written into the page: only their fonts need fetching (addresses are already whole)
    const blocks = [...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)];
    for (const b of blocks) {
      if (!/@font-face|@import/i.test(b[1])) continue;
      const fixed = await fixCss(b[1], siteUrl);
      if (fixed !== b[1]) html = html.split(b[1]).join(fixed);
    }
    await writeFile(file, html);
  }
  return { pages: pages.length, ...count };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [dist, siteUrl] = process.argv.slice(2);
  if (!dist || !siteUrl) { console.error('usage: node src/clone-assets.mjs <dist dir> <original site url>'); process.exit(1); }
  console.log(await localise(path.resolve(dist), siteUrl));
}
