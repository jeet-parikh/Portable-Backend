// Planning, in Node: which work or project each item of a copied page shows (tie), and what each
// list of a template should show now (planPage). The page side is in inpage.mjs.

import { createHash } from 'node:crypto';
import { imageKey } from '../dom.mjs';

export const sha = (s) => createHash('sha1').update(s).digest('hex').slice(0, 12);
/** A picture's file name in media/: the copier may already have pointed it at /_media/. */
export const mediaKey = (u) => { const m = /\/_?media\/([0-9a-f]{12})\.webp/.exec(u); return m ? m[1] : sha(imageKey(new URL(u, 'https://x').href)); };
/** A page's path: "/", "/about", "/art/paintings" (no trailing slash). */
export const pathOf = (u) => { try { return decodeURIComponent(new URL(u, 'https://x').pathname).replace(/\/index\.html?$/i, '').replace(/\/+$/, '') || '/'; } catch { return null; } };
const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
const mediaName = (w) => w.photo.uri.replace(/^media\//, '').replace(/\.webp$/, '');

/** Where a project's page is: its old address, or /<id> for one made in Portable. */
export const projectPath = (p) => (p.sourceUrl && pathOf(p.sourceUrl)) || `/${p.id}`;

export function lookups(site) {
  const worksByMedia = new Map();
  for (const w of site.works) { const k = mediaName(w); if (!worksByMedia.has(k)) worksByMedia.set(k, []); worksByMedia.get(k).push(w); }
  const projectByPath = new Map(site.projects.filter((p) => p.sourceUrl).map((p) => [pathOf(p.sourceUrl), p]));
  // One picture can belong to several works (the same piece under two projects, the extra copies
  // hidden): the one in this page's project, else one that's shown.
  const workFor = (k, here) => {
    const ws = worksByMedia.get(k);
    if (!ws) return null;
    const proj = here && projectByPath.get(here);
    return (proj && ws.find((w) => w.project === proj.id && !w.hidden)) || ws.find((w) => !w.hidden) || ws[0];
  };
  /** The work or project an item of a page at `here` shows: by a link to a project's page, else by its picture. */
  const keyOf = (item, here) => {
    for (const l of item.links) {
      const p = pathOf(l);
      if (!p || p === here) continue; // a lightbox or anchor on this same page
      const proj = projectByPath.get(p);
      if (proj) return { key: `project:${proj.id}`, fields: { title: norm(proj.title), year: norm(proj.year) } };
    }
    for (const s of item.srcs) {
      let k;
      try { k = mediaKey(s); } catch { continue; }
      const w = workFor(k, here);
      if (w) return { key: `work:${w.id}`, fields: { title: norm(w.title), caption: norm(w.caption), year: norm(w.year), size: norm(w.size), material: norm(w.material) } };
    }
    return null;
  };
  return { worksByMedia, projectByPath, workFor, keyOf };
}

/**
 * What a template page shows now.
 *   lists     readLists() of the template
 *   known     keys the site had when the template was made (anything else is new since)
 *   page      {kind, id}: the page this template was made from
 *   as        for a project page made from another project's page: the project to show
 * Returns the plan fill() takes: {<listId>: {order, entities, positioned}, $page: {fields, nav, navNew}}.
 */
export function planPage({ lists, site, known, orders: was = null, hiddenThen = null, page, as = null, have = null }) {
  // Links go only to pages the site has (have: their paths); a project without one isn't linked.
  const linkable = (p) => !have || have.has(projectPath(p));
  const knownSet = new Set(known);
  const byId = (arr) => new Map(arr.map((x) => [x.id, x]));
  const works = byId(site.works), projects = byId(site.projects);
  const shownWorks = (p) => p.works.filter((id) => works.get(id) && !works.get(id).hidden);
  // A project's picture: its cover, unless the artist hid that work; then its first shown work.
  const coverOf = (p) => (works.get(p.cover) && !works.get(p.cover).hidden ? works.get(p.cover) : works.get(shownWorks(p)[0])) || works.get(p.cover);
  const plan = {};
  // Which collection each list shows part of: a project's works ("work:<project>") or the home page's
  // projects ("home"). One collection is often split over several lists (columns, rows), so whether
  // the lists mirror it is judged on all of them together.
  const home = site.home.filter((id) => projects.has(id));
  const info = lists.map((list) => {
    const own = list.items.map((i) => i.key).filter(Boolean);
    if (!own.length) return null;
    // Mostly works: a picture also used as another project's cover may carry that project's key.
    const wk = own.filter((k) => k.startsWith('work:'));
    if (wk.length * 2 >= own.length) {
      const ids = wk.map((k) => k.split(':')[1]);
      const proj = site.projects.find((p) => ids.filter((id) => p.works.includes(id)).length >= ids.length * 0.6);
      return { list, own, ids, group: proj ? `work:${proj.id}` : null, proj };
    }
    const ids = own.map((k) => k.split(':')[1]);
    return { list, own, ids, group: ids.filter((id) => home.includes(id)).length >= ids.length * 0.6 ? 'home' : null };
  }).filter(Boolean);
  const groups = new Map();
  for (const x of info) if (x.group) { if (!groups.has(x.group)) groups.set(x.group, []); groups.get(x.group).push(x); }
  const orders = new Map(info.map((x) => [x, [...x.own]]));
  const replaced = new Set(); // lists showing another project than the one they were made from
  // Keys poured into a collection's lists in turn, each up to the size it had, the rest in the last;
  // in the order they come in the page.
  const pour = (xs, want) => {
    xs = [...xs].sort((a, b) => (a.list.at ?? 0) - (b.list.at ?? 0));
    let at = 0; xs.forEach((x, i) => { const n = i === xs.length - 1 ? want.length - at : x.own.length; orders.set(x, want.slice(at, at + n)); at += n; });
  };
  for (const [g, xs] of groups) {
    const ids = new Set(xs.flatMap((x) => x.ids));
    const proj = xs[0].proj;
    // This page made from another project's page: its lists of that project's works show this
    // project's instead.
    if (proj && as && proj.id === page.id) {
      pour(xs, as.works.filter((id) => works.get(id) && !works.get(id).hidden).map((id) => `work:${id}`));
      for (const x of xs) replaced.add(x);
      continue;
    }
    // Only lists that show most of the collection mirror it.
    const coll = proj ? proj.works.map((id) => `work:${id}`) : home.map((id) => `project:${id}`);
    const size = proj ? shownWorks(proj).length : home.length;
    // Reordered in the studio (the order differs from the one imported): the lists follow it.
    const then = was?.[proj ? proj.id : 'home']?.map((id) => `${proj ? 'work' : 'project'}:${id}`);
    const reordered = then && JSON.stringify(coll.filter((k) => then.includes(k))) !== JSON.stringify(then.filter((k) => coll.includes(k)));
    // (on the project's own page, its list is its list, however few it showed: new works join it)
    const ownPage = proj && page.kind === 'project' && page.id === proj.id;
    if (ids.size < size * (proj ? 0.5 : 0.6) && !ownPage) {
      // A few picked ones stay as picked, in the new order.
      if (reordered) for (const x of xs) orders.set(x, [...x.own].sort((a, b) => coll.indexOf(a) - coll.indexOf(b)));
      continue;
    }
    if (reordered) {
      pour(xs, coll.filter((k) => xs.some((x) => x.own.includes(k)) || !knownSet.has(k)));
      continue;
    }
    // The page's own order stands. Things added since join after whatever comes before them in the
    // collection, in the list that has that; at the very start, in the first list.
    for (const [n, k] of coll.entries()) {
      if (xs.some((x) => orders.get(x).includes(k)) || knownSet.has(k)) continue;
      const before = coll.slice(0, n).reverse().find((y) => xs.some((x) => orders.get(x).includes(y)));
      const x = before ? xs.find((x) => orders.get(x).includes(before)) : xs[0];
      const order = orders.get(x);
      order.splice(before ? order.indexOf(before) + 1 : 0, 0, k);
    }
  }
  for (const x of info) {
    const { list } = x;
    const own = replaced.has(x) ? [] : x.own;
    const order = orders.get(x);
    const entities = {};
    for (const key of order) {
      const [k, id] = key.split(':');
      const x = k === 'work' ? works.get(id) : projects.get(id);
      if (!x || x.hidden) continue;
      const coverW = k === 'project' ? coverOf(x) : x;
      entities[key] = {
        picKey: k === 'project' && coverW ? `work:${coverW.id}` : key,
        aspect: coverW?.photo?.height && coverW.photo.width ? coverW.photo.height / coverW.photo.width : 1,
        title: x.title, caption: x.caption, year: x.year, size: x.size, material: x.material,
        changed: true, // fill() rewrites only what differs from what's drawn
        img: coverW ? `/media/${coverW.photo.uri.replace(/^media\//, '')}` : null,
        href: k === 'project' && !own.includes(key) ? (linkable(x) ? projectPath(x) + '/' : '#') : null,
      };
    }
    let positioned = null;
    if (list.layout) {
      positioned = { ...list.layout, heights: {} };
      const keyOfItem = new Map(list.items.map((i) => [i.id, i.key]));
      for (const [itemId, h] of list.layout.ids || []) if (keyOfItem.get(itemId)) positioned.heights[keyOfItem.get(itemId)] = h;
    }
    plan[list.id] = { order: order.filter((k) => entities[k]), entities, positioned, ...(replaced.has(x) ? { replaced: true } : {}) };
  }
  // The page's own fields.
  const fields = {};
  const proj = page.kind === 'project' ? as || projects.get(page.id) : null;
  if (proj) {
    fields['project.title'] = proj.title || '';
    fields['project.year'] = proj.year || '';
    const marked = (page.statementMarks || 0);
    const st = (proj.statement || []).filter(Boolean);
    for (let i = 0; i < marked; i++) fields[`project.statement.${i}`] = i < marked - 1 ? st[i] || '' : st.slice(i).join(' ');
  }
  if (page.kind === 'page') {
    const pg = site.pages.find((p) => p.id === page.id);
    if (pg) {
      fields['page.title'] = pg.title || '';
      pg.blocks.forEach((b, i) => { if (b.text != null) fields[`page.block.${i}`] = b.text; });
    }
  }
  const nav = {}, navNew = [];
  for (const p of site.projects) nav[`project:${p.id}`] = { title: p.title, hidden: !!p.hidden };
  for (const id of site.home) {
    const p = projects.get(id);
    if (p && !p.hidden && !knownSet.has(`project:${p.id}`) && linkable(p)) navNew.push({ key: `project:${p.id}`, title: p.title || 'Untitled', href: projectPath(p) + '/' });
  }
  // Pictures only of works the artist hid since the import (none shown, none a shown project's
  // cover): wherever the page shows them outside its lists, they don't show.
  const keep = new Set([...site.works.filter((w) => !w.hidden).map(mediaName),
    ...site.projects.filter((p) => !p.hidden && coverOf(p)).map((p) => mediaName(coverOf(p)))]);
  const before = new Set(hiddenThen || []);
  const hiddenPics = !hiddenThen ? [] : [...new Set(site.works.filter((w) => w.hidden && !before.has(w.id) && w.photo?.uri).map(mediaName))].filter((k) => !keep.has(k));
  plan.$page = { fields, nav, navNew, hiddenPics, as: as ? `project:${as.id}` : null };
  return plan;
}
