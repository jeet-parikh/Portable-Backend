// The checks a built site must pass before an artist sees it.
//
//   checkTheme({ siteDir, themeDir, workDir, browser }) → { ok, failures: [string], details }
//
// 1. Content rule: no text from the data written into the theme's code.
// 2. Every project and text page has a page; the theme draws in seconds.
// 3. Studio edits show up, on desktop and phone: the site.json is edited the way the studio does
//    (a new work uploaded, one renamed, one hidden, the order reversed, the project retitled,
//    another project hidden, a new project with 3 works, the home order changed, a paragraph
//    edited), drawn again with the theme, and each edit looked for in a browser.
import { copyFile, mkdir, readFile, readdir, writeFile, rm } from 'node:fs/promises';
import http from 'node:http';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { data } from './portable.mjs';
import { renderSite } from './render.mjs';
// Chromium reaches only public addresses, plus the local servers we start (serveDir).
import { trustLocalPort } from '../netguard.mjs';

const low = (s) => String(s || '').replace(/\s+/g, ' ').toLowerCase();

/** Serve a built folder on a free port. Returns { base, close }. */
export async function serveDir(dir) {
  const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.woff': 'font/woff', '.mp4': 'video/mp4', '.json': 'application/json' };
  const srv = http.createServer(async (req, res) => {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p.includes('..')) { res.writeHead(400); return res.end(); }
    let f = path.join(dir, p);
    const s = await stat(f).catch(() => null);
    if (s?.isDirectory()) f = path.join(f, 'index.html');
    else if (!s && !path.extname(f)) f += '/index.html';
    if (!(await stat(f).catch(() => null))) { res.writeHead(404, { 'content-type': 'text/html' }); return res.end('not found'); }
    res.writeHead(200, { 'content-type': types[path.extname(f).toLowerCase()] || 'application/octet-stream', 'cache-control': 'no-store' });
    createReadStream(f).pipe(res);
  });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  trustLocalPort(srv.address().port);
  return { base: `http://127.0.0.1:${srv.address().port}`, close: () => new Promise((ok) => { srv.close(() => ok()); srv.closeAllConnections(); }) };
// (closeAllConnections: a browser streaming a video keeps its connection open, and close alone waits for it.)
}

export const DEVICES = { desktop: { viewport: { width: 1440, height: 900 }, isMobile: false, hasTouch: false }, phone: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } };

/** Strings from the data that must not appear in the theme's code. */
async function hardcoded(site, themeDir) {
  const files = (await readdir(themeDir)).filter((f) => /\.(mjs|js|css|html)$/.test(f) && f !== 'portable.mjs');
  const code = (await Promise.all(files.map((f) => readFile(path.join(themeDir, f), 'utf8')))).join('\n')
    .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, ''); // comments may name things
  const strings = [site.account?.name, site.account?.bio?.slice(0, 40), ...site.projects.map((p) => p.title), ...site.projects.map((p) => p.statement?.[0]?.slice(0, 40)),
    ...site.works.map((w) => w.title), ...site.works.map((w) => w.caption?.slice(0, 40)),
    ...site.pages.flatMap((p) => [p.title, ...p.blocks.map((b) => b.text?.slice(0, 40))]),
    ...(site.homeSections || []).map((b) => b.text?.slice(0, 40))]
    .filter((s) => s && s.trim().length >= 6 && !/^(untitled|about|contact|works?|projects?|home|news|shop|cv|bio|biography|statement|information|index|gallery|portfolio)$/i.test(s.trim()));
  return [...new Set(strings.filter((s) => code.includes(s)))];
}

/** The studio's edits, applied to a copy of site.json. Returns what to look for. */
function edit(site, d0) {
  const p = d0.homeProjects.find((x) => d0.worksOf(x).length >= 3) || d0.shownProjects.find((x) => d0.worksOf(x).length >= 3);
  if (!p) return null;
  const sw = d0.worksOf(p).map((w) => w.id);
  const w0 = site.works.find((w) => w.id === sw[0]);
  const src = site.works.find((w) => w.id === sw[2]);
  const photo = { id: 'photo_up', uri: 'media/aaaaaaaaaaaa.webp', width: src.photo.width, height: src.photo.height };
  const nw = { ...structuredClone(w0), kind: 'image', src: undefined, id: 'up-work', title: 'Uploaded Work', caption: 'Uploaded caption', year: '2026', hidden: false, photo };
  site.works.push(nw); p.works.push(nw.id);
  const e = { p, sw, src, oldTitle: w0.title, oldPTitle: p.title, hadStatement: p.statement.length > 0 };
  w0.title = 'Renamed Work';
  e.hid = site.works.find((w) => w.id === sw[1]); e.hid.hidden = true;
  p.works = [...p.works].reverse();
  p.title = 'Retitled Project';
  p.statement = ['An edited statement about this work.', ...p.statement.slice(1)];
  e.q = d0.homeProjects.find((x) => x !== p);
  if (e.q) e.q.hidden = true;
  const np = { id: 'studio-project', title: 'Studio Project', year: '2026', section: p.section, statement: ['Made in the studio.'], details: [], cover: 'sp-w0', works: [], hidden: false, sourceUrl: '' };
  for (let i = 0; i < 3; i++) { const w = { ...structuredClone(nw), id: `sp-w${i}`, title: `SP ${i}`, project: np.id, photo: { ...photo, id: `photo_sp${i}` } }; site.works.push(w); np.works.push(w.id); }
  site.projects.push(np); site.home.push(np.id);
  const homeShown = site.home.filter((id) => site.projects.find((x) => x.id === id && !x.hidden));
  e.moved = homeShown.at(-2) !== p.id ? homeShown.at(-2) : null;
  if (e.moved) site.home = [e.moved, ...site.home.filter((id) => id !== e.moved)];
  e.tp = site.pages.find((x) => x.blocks.some((b) => b.text && b.text.length > 20));
  const bi = e.tp ? e.tp.blocks.findIndex((b) => b.text && b.text.length > 20) : -1;
  e.oldBlock = e.tp ? e.tp.blocks[bi].text : '';
  if (e.tp) { e.tp.blocks[bi].text = 'This paragraph was edited in the studio.'; if (e.tp.blocks[bi].html != null) e.tp.blocks[bi].html = 'This paragraph was edited in the studio.'; }
  return e;
}

async function look(page, url) {
  const res = await page.goto(url, { waitUntil: 'load', timeout: 20000 }).catch(() => null);
  await page.waitForTimeout(300);
  return page.evaluate(() => {
    const items = [...document.querySelectorAll('[data-pt-key]')].map((e) => { const b = e.getBoundingClientRect(); return { k: e.dataset.ptKey, x: b.left, y: b.top + scrollY, w: b.width, h: b.height }; });
    return {
      html: document.documentElement.outerHTML, text: document.body?.textContent || '', items, title: document.title,
      lists: [...document.querySelectorAll('[data-pt-list]')].map((l) => l.dataset.ptList),
      links: [...document.querySelectorAll('a')].map((a) => [a.textContent.replace(/\s+/g, ' ').trim(), a.getAttribute('href')]),
    };
  }).then((v) => ({ ...v, status: res?.status() })).catch(() => ({ status: res?.status() || 0, html: '', text: '', items: [], lists: [], links: [], title: '' }));
}

export async function checkTheme({ siteDir, themeDir, workDir, browser }) {
  const failures = [], details = {};
  const site = JSON.parse(await readFile(path.join(siteDir, 'site.json'), 'utf8'));
  const d0 = data(site);

  // 1. content rule
  details.hardcoded = await hardcoded(site, themeDir);
  if (details.hardcoded.length) failures.push(`Text from the data is written into the theme's code (it must come from site): ${details.hardcoded.map((s) => JSON.stringify(s)).join(', ')}`);

  // 2. every page there, drawn quickly
  const out0 = path.join(workDir, 'check-out');
  let built;
  const t0 = Date.now();
  try { built = await renderSite({ siteDir, themeDir, outDir: out0 }); } catch (e) { failures.push(`The theme fails to draw the site: ${e.message}`); return { ok: false, failures, details }; }
  details.drawMs = Date.now() - t0;
  const have = new Set(built.pages);
  const missing = [...d0.shownProjects.map((p) => d0.projectHref(p)), ...site.pages.map((pg) => d0.pageHref(pg)), '/'].filter((h) => !have.has(h));
  // a project shown as the home page itself may live at "/" only
  const homeIs = site.site?.look?.layout?.homeProject;
  details.missingPages = missing.filter((h) => !(homeIs && h === d0.projectHref(d0.projects.get(homeIs) || {})));
  if (details.missingPages.length) failures.push(`These pages are not written by pages(site): ${details.missingPages.join(', ')}`);
  const before = (await Promise.all(built.pages.map((p) => readFile(path.join(out0, p.endsWith('/') ? p + 'index.html' : p), 'utf8').catch(() => '')))).join('\n');
  if (/http-equiv\s*=\s*["']?refresh/i.test(before)) failures.push('A page sends visitors elsewhere (meta refresh): every page must be a real page the studio can show and edit.');

  // 3. studio edits
  const ew = path.join(workDir, 'check-edited');
  await rm(ew, { recursive: true, force: true });
  await mkdir(path.join(ew, 'media'), { recursive: true });
  for (const f of await readdir(path.join(siteDir, 'media')).catch(() => [])) await copyFile(path.join(siteDir, 'media', f), path.join(ew, 'media', f));
  const s2 = structuredClone(site);
  const e = edit(s2, data(s2));
  if (!e) { details.edits = 'skipped: no project with 3 works'; return { ok: !failures.length, failures, details }; }
  await copyFile(path.join(siteDir, e.src.photo.uri), path.join(ew, 'media/aaaaaaaaaaaa.webp')).catch(() => {});
  await writeFile(path.join(ew, 'site.json'), JSON.stringify(s2));
  const out = path.join(workDir, 'check-edited-out');
  try { await renderSite({ siteDir: ew, themeDir, outDir: out }); } catch (err) { failures.push(`After studio edits, the theme fails to draw the site: ${err.message}`); return { ok: false, failures, details }; }
  const titleWasShown = e.oldTitle.length > 2 && before.includes(e.oldTitle.replace(/&/g, '&amp;'));
  const srv = await serveDir(out);
  const d = data(s2);
  try {
    for (const [dev, opts] of Object.entries(DEVICES)) {
      const ctx = await browser.newContext(opts);
      const page = await ctx.newPage();
      const x = {};
      const say = (ok, what) => { if (ok === false) failures.push(`${dev}: ${what}`); return ok; };
      let pv = await look(page, srv.base + d.projectHref(e.p));
      if (pv.status !== 200 || !pv.items.some((i) => i.k.startsWith('work:'))) pv = await look(page, srv.base + '/');
      const keys = pv.items.map((i) => i.k).filter((k, i, a) => k.startsWith('work:') && a.indexOf(k) === i);
      const want = d.worksOf(e.p).map((w) => `work:${w.id}`);
      const where = `the project page ${d.projectHref(e.p)}`;
      x.marked = say(pv.lists.includes(`work:${e.p.id}`) && keys.length > 0, `${where} has no element marked list('work', project.id) with item('work', id) children`);
      x.added = say(pv.html.includes('aaaaaaaaaaaa.webp') && keys.includes('work:up-work'), `a work added in the studio does not show on ${where}`);
      x.hiddenGone = say(!keys.includes(`work:${e.hid.id}`) && !pv.html.includes(e.hid.photo.uri.replace(/^media\//, '')), `a hidden work still shows on ${where}`);
      x.order = say(JSON.stringify(keys.filter((k) => want.includes(k))) === JSON.stringify(want.filter((k) => keys.includes(k))) && keys.length >= 2, `works on ${where} are not in the project's order after reordering`);
      x.allShown = say(want.every((k) => keys.includes(k)), `not every shown work appears on ${where}`);
      x.renamed = titleWasShown ? say(low(pv.text).includes('renamed work'), `a renamed work's new title does not show on ${where}`) : null;
      x.retitled = say(low(pv.text + pv.title).includes('retitled project'), `a project's new title does not show on ${where}`);
      x.statement = e.hadStatement ? say(low(pv.text).includes('an edited statement about this work.'), `an edited project statement does not show on ${where}`) : null;
      const boxes = pv.items.filter((i) => i.k.startsWith('work:') && i.w > 0 && i.h > 0);
      x.overlaps = boxes.filter((a, i) => boxes.some((c, j) => j > i && a.x < c.x + c.w - 2 && c.x < a.x + a.w - 2 && a.y < c.y + c.h - 2 && c.y < a.y + a.h - 2)).length;
      say(x.overlaps === 0, `${x.overlaps} works overlap each other on ${where} after a work was added (layouts must work for any number of works)`);
      const hv = await look(page, srv.base + '/');
      x.homeHiddenGone = e.q ? say(!hv.items.some((i) => i.k === `project:${e.q.id}`) && !hv.links.some(([t]) => low(t) === low(e.q.title)), `a hidden project still shows on the home page or menu`) : null;
      x.homeHasNew = say(hv.items.some((i) => i.k === 'project:studio-project') || hv.links.some(([t]) => /studio project/i.test(t)), `a project made in the studio does not show on the home page or in the menu`);
      if (e.moved) { const hk = hv.items.map((i) => i.k).filter((k) => k.startsWith('project:')); x.homeOrder = hk.includes(`project:${e.moved}`) ? say(hk[0] === `project:${e.moved}`, `the home page does not follow site.home's order`) : null; }
      const npv = await look(page, srv.base + '/studio-project/');
      x.newPage = say(npv.status === 200, `a project made in the studio has no page at /studio-project/`);
      x.newPageWorks = say(npv.items.filter((i) => i.k.startsWith('work:sp-w')).length === 3, `a project made in the studio does not show its 3 works, marked with item('work', id)`);
      x.newPageTitle = say(low(npv.text).includes('studio project'), `a project made in the studio does not show its title on its page`);
      if (e.tp) {
        const tv = await look(page, srv.base + d.pageHref(e.tp));
        x.textEdited = say(low(tv.text).includes('this paragraph was edited in the studio.'), `an edited paragraph does not show on ${d.pageHref(e.tp)}`);
      }
      details[dev] = x;
      await ctx.close();
    }
  } finally { await srv.close(); }
  return { ok: !failures.length, failures: [...new Set(failures)], details };
}
