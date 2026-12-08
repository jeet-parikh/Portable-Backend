// Is anything on the copy broken? Opens every page of a copy (desktop and phone width) and
// finds what a visitor would run into: links to pages that are not there, things that look
// pressable and do nothing, things that open and cannot be closed, pictures that do not load.
// It looks at the copy only, so it needs no original.
//
//   node src/clone-deadcheck.mjs <base url> [--pages a,b] [--max 40] [--out report.json]
//   e.g. node src/clone-deadcheck.mjs http://essillustration.com.localhost:4500
//
// Pages are read from <base>/_portable/pages.txt when present, else found by following links.

import { chromium } from 'playwright';
import { writeFile } from 'node:fs/promises';

const args = process.argv.slice(2);
const flag = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const base = (args.find((a) => /^https?:/.test(a)) || '').replace(/\/$/, '');
if (!base) { console.error('usage: node src/clone-deadcheck.mjs <base url> [--pages a,b] [--max 40] [--out file]'); process.exit(1); }
const maxPresses = Number(flag('--max', 40));
const maxPages = Number(flag('--limit', 60));
const only = flag('--pages', '');
const outFile = flag('--out', '');

const browser = await chromium.launch();
const host = new URL(base).host;
const exists = new Map();
const pageOk = async (href) => {
  const u = new URL(href, base); u.hash = '';
  if (u.host !== host) return true;
  const k = u.pathname;
  if (!exists.has(k)) exists.set(k, fetch(u.href, { redirect: 'follow' }).then((r) => r.ok).catch(() => false));
  return exists.get(k);
};

// What a page looks like right now, coarsely: enough to tell "something happened" from "nothing did".
const LOOK = () => {
  const vis = (el) => { const r = el.getBoundingClientRect(); if (r.width < 2 || r.height < 2 || r.bottom < 0 || r.top > innerHeight) return false; const s = getComputedStyle(el); return s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.05; };
  let n = 0, sig = 0, over = 0;
  // Layers over the page (a viewer, a menu, a dialog): what "opened" means. Tabs and toggles in place are not.
  const layer = (el) => { if (el.matches('dialog[open], [role=dialog], [aria-modal=true]')) return true; const p = getComputedStyle(el).position; if (p !== 'fixed' && p !== 'absolute') return false; const r = el.getBoundingClientRect(); return r.width * r.height > innerWidth * innerHeight * 0.25; };
  const walk = (root) => { for (const el of root.querySelectorAll('*')) { if (vis(el)) { n++; if (layer(el)) over++; const r = el.getBoundingClientRect(); sig = (sig * 31 + Math.round(r.x) * 7 + Math.round(r.y) * 13 + Math.round(r.width) + (el.className?.length || 0)) | 0; } if (el.shadowRoot) walk(el.shadowRoot); } };
  walk(document);
  return { n, sig, over, y: Math.round(scrollY), url: location.href, imgs: [...document.images].filter((i) => vis(i)).map((i) => i.currentSrc).join('|').length };
};

const PRESSABLES = (max) => {
  const out = [], seen = new Set();
  const vis = (el) => { const r = el.getBoundingClientRect(); return r.width >= 6 && r.height >= 6 && r.bottom > 0 && r.top < document.documentElement.scrollHeight; };
  const walk = (root) => {
    for (const el of root.querySelectorAll('*')) {
      if (el.shadowRoot) walk(el.shadowRoot);
      if (!vis(el)) continue;
      const s = getComputedStyle(el);
      // Inside a link, through any shadow tree on the way up (a link's icon drawn by a custom element).
      let link = null; for (let n = el; n && !link; n = n.parentNode || n.host) if (n.nodeType === 1 && n.matches('a[href]')) link = n;
      const press = el.matches('button, [role=button], summary, [onclick]') || s.cursor === 'pointer';
      if (!press || link) continue;
      if (el.matches('[aria-selected=true], [aria-current]:not([aria-current=false]), [aria-pressed=true]')) continue; // the tab already chosen
      // The outermost element that shows a hand for this spot.
      let top = el; for (let p = el.parentElement; p && getComputedStyle(p).cursor === 'pointer' && !p.matches('body,html'); p = p.parentElement) top = p;
      if (seen.has(top)) continue; seen.add(top);
      const r = top.getBoundingClientRect();
      if (r.width > innerWidth * 0.95 && r.height > innerHeight * 0.9) continue; // a whole-page wrapper
      // Controls that stay on screen (a header, a Close) first: they matter most and must not fall past the limit.
      let fixed = false; for (let n = top; n && n.nodeType === 1; n = n.parentElement) if (/fixed|sticky/.test(getComputedStyle(n).position)) { fixed = true; break; }
      out.push({ el: top, fixed, tag: top.tagName.toLowerCase(), cls: String(top.className?.baseVal ?? top.className ?? '').slice(0, 60), text: (top.innerText || top.getAttribute('aria-label') || '').trim().slice(0, 40), y: Math.round(r.top + scrollY) });
    }
  };
  walk(document);
  for (const el of document.querySelectorAll('[data-dc]')) el.removeAttribute('data-dc');
  return out.sort((a, b) => b.fixed - a.fixed).slice(0, max).map(({ el, fixed, ...it }, i) => { el.setAttribute('data-dc', String(i)); return { i, ...it }; });
};

const CLOSERS = () => {
  const re = /(^|[\s_-])(close|closer|dismiss|exit|cancel)([\s_-]|$)|close-button|btn-close|icon-close|lightbox-close/i;
  const out = [];
  const walk = (root) => { for (const el of root.querySelectorAll('*')) { if (el.shadowRoot) walk(el.shadowRoot); if (el === document.body || el === document.documentElement) continue; const r = el.getBoundingClientRect(); if (r.width < 8 || r.height < 8 || r.width > innerWidth * 0.5 || r.top > innerHeight || r.bottom < 0) continue; const cs = getComputedStyle(el); if (cs.visibility === 'hidden' || Number(cs.opacity) < 0.05 || /visually-hidden|sr-only|screen-reader/.test(String(el.className))) continue; const words = [el.getAttribute('aria-label'), el.getAttribute('title'), el.getAttribute('class'), el.id].filter(Boolean).join(' '); const t = el.childElementCount ? '' : (el.textContent || '').trim(); if (re.test(words) || /^(×|✕|✖|close)$/i.test(t)) out.push([Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2)]); } };
  walk(document);
  return out[0] || null;
};

const same = (a, b) => a.url === b.url && a.y === b.y && Math.abs(a.n - b.n) <= 1 && a.sig === b.sig && a.imgs === b.imgs;

async function checkPage(path, width) {
  const ctx = await browser.newContext({ viewport: { width, height: width < 600 ? 844 : 900 }, ...(width < 600 ? { isMobile: true, hasTouch: true, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1' } : {}) });
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {});
  const page = await ctx.newPage();
  const problems = [];
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e.message).slice(0, 120)));
  const open = async () => { await page.goto(base + path, { waitUntil: 'load', timeout: 45000 }); await page.waitForTimeout(800); };
  try { await open(); } catch (e) { await ctx.close(); return { path, width, problems: [{ kind: 'page does not open', detail: String(e.message).slice(0, 100) }] }; }

  // Pictures that did not load, once everything has had a chance to.
  await page.evaluate(async () => { for (let y = 0; y < document.documentElement.scrollHeight; y += innerHeight) { scrollTo(0, y); await new Promise((r) => setTimeout(r, 120)); } scrollTo(0, 0); });
  await page.waitForTimeout(800);
  const broken = await page.evaluate(() => [...document.images].filter((i) => i.complete && i.naturalWidth === 0 && i.getAttribute('src') && i.getBoundingClientRect().width > 4).map((i) => i.getAttribute('src').slice(0, 90)));
  for (const b of broken.slice(0, 10)) problems.push({ kind: 'picture does not load', detail: b });

  // Links to pages of the site that are not there.
  const links = await page.evaluate(() => [...new Set([...document.querySelectorAll('a[href]')].map((a) => a.href).filter((h) => /^https?:/.test(h)))]);
  for (const h of links) if (!(await pageOk(h))) problems.push({ kind: 'link to a missing page', detail: new URL(h).pathname });
  const found = links.filter((h) => { try { return new URL(h).host === host; } catch { return false; } }).map((h) => { const u = new URL(h); return decodeURI(u.pathname); });

  // Everything else that looks pressable.
  const list = await page.evaluate(PRESSABLES, maxPresses);
  let pressed = 0;
  for (const it of list) {
    const loc = page.locator(`[data-dc="${it.i}"]`).first();
    if (!(await loc.count())) { await open(); await page.evaluate(PRESSABLES, maxPresses); if (!(await loc.count())) continue; }
    try { await loc.scrollIntoViewIfNeeded({ timeout: 2000 }); } catch { continue; }
    await page.waitForTimeout(150);
    await page.evaluate(() => navigator.clipboard?.writeText('')).catch(() => {});
    const before = await page.evaluate(LOOK);
    try { await loc.click({ timeout: 2500 }); } catch { continue; }
    pressed++;
    await page.waitForTimeout(700);
    const after = await page.evaluate(LOOK).catch(() => null);
    const what = `${it.tag}${it.cls ? '.' + it.cls.split(/\s+/)[0] : ''}${it.text ? ` "${it.text}"` : ''}`;
    if (!after) { await open(); continue; }
    if (after.url !== before.url) { await open(); continue; }
    const copied = await page.evaluate(() => navigator.clipboard?.readText()).catch(() => '');
    if (same(before, after) && !copied) { problems.push({ kind: 'does nothing when pressed', detail: what, y: it.y }); continue; }
    // Something opened: can it be shut again?
    const grew = after.over > before.over;
    if (grew && after.y === before.y) {
      const x = await page.evaluate(CLOSERS);
      if (x) {
        await page.mouse.click(x[0], x[1]); await page.waitForTimeout(700);
        const shut = await page.evaluate(LOOK).catch(() => null);
        if (shut && same(shut, after)) {
          // A button that opens and closes the same thing (a menu's burger turning into an X) is its own close.
          let toggled = false;
          try { await loc.click({ timeout: 1500 }); await page.waitForTimeout(600); const t = await page.evaluate(LOOK); toggled = !same(t, after); } catch {}
          if (!toggled) problems.push({ kind: 'close button does nothing', detail: `after ${what}` });
        }
      }
      const still = await page.evaluate(LOOK).catch(() => null);
      if (still && !same(still, before)) {
        await page.keyboard.press('Escape'); await page.waitForTimeout(600);
        const esc = await page.evaluate(LOOK).catch(() => null);
        let toggled = false;
        if (esc && !same(esc, before)) { try { await loc.click({ timeout: 1500 }); await page.waitForTimeout(600); const t = await page.evaluate(LOOK); toggled = same(t, before) || !same(t, esc); } catch {} }
        if (esc && !same(esc, before) && same(esc, still) && !x && !toggled) problems.push({ kind: 'opens and cannot be closed', detail: what });
      }
    }
    await open(); await page.evaluate(PRESSABLES, maxPresses);
  }
  for (const e of [...new Set(errors)].slice(0, 3)) problems.push({ kind: 'script error', detail: e });
  await ctx.close();
  return { path, width, pressed, links: links.length, problems, found };
}

// Which pages: the copy's own list, else what the home page links to, followed.
let paths = only ? only.split(',').map((p) => (p.startsWith('/') ? p : '/' + p)) : null;
const results = [];
const queue = paths ? [...paths] : ['/'];
const done = new Set();
while (queue.length && done.size < (paths ? queue.length + done.size : maxPages)) {
  const p = queue.shift();
  if (done.has(p)) continue;
  done.add(p);
  for (const w of [1440, 390]) {
    const r = await checkPage(p, w);
    results.push(r);
    console.log(`${p} @${w}: ${r.problems.length ? r.problems.length + ' problem(s)' : 'ok'}${r.pressed != null ? ` (${r.pressed} pressed, ${r.links} links)` : ''}`);
    for (const x of r.problems) console.log(`   ${x.kind}: ${x.detail}`);
    if (!paths) for (const f of r.found || []) if (!done.has(f) && !queue.includes(f) && !/\.(jpe?g|png|gif|pdf|zip|mp4)$/i.test(f) && !f.startsWith('/_portable')) queue.push(f);
  }
}
await browser.close();
const all = results.flatMap((r) => r.problems.map((p) => ({ ...p, page: r.path, width: r.width })));
const byKind = {};
for (const p of all) byKind[p.kind] = (byKind[p.kind] || 0) + 1;
console.log(`\n${done.size} pages · ${all.length} problem(s)` + (all.length ? ': ' + Object.entries(byKind).map(([k, n]) => `${n} ${k}`).join(', ') : ''));
if (outFile) await writeFile(outFile, JSON.stringify({ base, pages: done.size, problems: all, byKind }, null, 1));
process.exit(all.length ? 2 : 0);
