// Code that runs inside a browser page (passed to Playwright's page.evaluate), so each exported
// function must stand on its own: no imports, no outside names.
//
//   detect()          find the repeating items (works, projects) in a copied page
//   annotate(args)    write the markers (data-pt-*) that tie the page to Portable's data
//   fill(plan)        fill a marked page (a template) from the data
//
// The markers are the only contract between a template and the data; see TEMPLATE-PLAN.md.

// ---------- in the page: find repeating items ----------
export function detect() {
  const roots = [document];
  for (let i = 0; i < roots.length; i++) for (const el of roots[i].querySelectorAll('*')) if (el.shadowRoot) roots.push(el.shadowRoot);
  const all = (sel) => roots.flatMap((r) => [...r.querySelectorAll(sel)]);
  const up = (n) => n.parentElement || (n.parentNode && n.parentNode.host) || null;
  // In the page's header, menu or footer. (Not by <body>/<html> classes: builders put "header-…" settings there.)
  const CHROME_CLASS = /^(site-?)?(header|footer|nav|navbar|navigation|menu)([-_](inner|wrapper|container|bar|display[-_]\w+|title|logo))?$/i;
  const inChrome = (el) => { for (let n = el; n && n !== document.body && n !== document.documentElement; n = up(n)) if (n.matches?.('header, nav, footer, [role="navigation"], [role="banner"]') || [...(n.classList || [])].some((c) => CHROME_CLASS.test(c))) return true; return false; };
  // A picture of the work: an <img> or a box with a background picture, big enough to be art.
  const pics = [];
  for (const img of all('img')) {
    const r = img.getBoundingClientRect();
    const src = img.getAttribute('src') || '';
    // (A copied picture of a work counts at any size: some builders size pictures by script, and
    // the page is read here with scripts off.)
    // A lazy loader's picture (data-src/data-srcset) too: its script gives it its size.
    const lazy = /^(https?:)?\/\//.test(img.getAttribute('data-src') || img.getAttribute('data-srcset') || '');
    const big = (r.width >= 60 && r.height >= 60) || /\/_?media\/[0-9a-f]{12}\.webp/.test(src) || lazy;
    if (big && (lazy || !src.startsWith('data:')) && !/\.svg(\?|$)/i.test(src) && !inChrome(img)) pics.push(img);
  }
  for (const el of all('div, span, a, figure, section')) {
    const bg = getComputedStyle(el).backgroundImage;
    const r = el.getBoundingClientRect();
    if (bg && bg.startsWith('url(') && r.width >= 80 && r.height >= 80 && !el.querySelector('img') && !inChrome(el)) pics.push(el);
  }
  const picSet = new Set(pics);
  const hasPic = (el) => pics.some((p) => el === p || el.contains(p) || (el.shadowRoot && el.shadowRoot.contains(p)));
  const sig = (el) => el.tagName + '.' + [...el.classList].filter((c) => !/\d{3,}|active|current|loaded|visible|show|selected/i.test(c)).sort().join('.');
  // For each picture, the lowest ancestor that is one of ≥3 like siblings that each hold a picture.
  const lists = new Map();
  for (const p of pics) {
    for (let a = p, depth = 0; a && up(a) && depth < 12; a = up(a), depth++) {
      const parent = up(a);
      const kids = [...parent.children].filter((c) => sig(c) === sig(a) && hasPic(c));
      if (kids.length >= 3) {
        if (!lists.has(parent)) lists.set(parent, { parent, sig: sig(a), items: new Set() });
        lists.get(parent).items.add(a);
        break;
      }
    }
  }
  // Items: the like siblings of each list (including ones whose pictures weren't counted).
  const out = [];
  let li = 0;
  for (const L of lists.values()) {
    let items = [...L.parent.children].filter((c) => sig(c) === L.sig);
    if (items.length < 3) continue;
    // Squarespace Fluid Engine: pictures and captions are separate blocks on one grid.
    // A caption belongs to the picture just above it whose columns it shares.
    const partsOf = new Map();
    if (L.parent.classList.contains('fluid-engine')) {
      const g = (el) => { const cs = getComputedStyle(el); return { r1: +cs.gridRowStart, r2: +cs.gridRowEnd, c1: +cs.gridColumnStart, c2: +cs.gridColumnEnd }; };
      const isPic = (x) => hasPic(x) || !!x.querySelector('.sqs-block-image img, .sqs-block-gallery img');
      // Every block on the grid counts (a block's classes can differ from its neighbours').
      const blocks = [...L.parent.children].filter((c) => c.classList.contains('fe-block'));
      const picBlocks = blocks.filter(isPic);
      if (picBlocks.length >= 3) {
        for (const b of blocks.filter((x) => !isPic(x))) {
          const a = g(b);
          const owner = picBlocks.map((p) => [p, g(p)]).filter(([, q]) => q.c1 < a.c2 && a.c1 < q.c2 && q.r2 <= a.r1 + 1 && a.r1 - q.r2 <= 3).sort((x, y) => y[1].r2 - x[1].r2)[0];
          if (owner) { if (!partsOf.has(owner[0])) partsOf.set(owner[0], []); partsOf.get(owner[0]).push(b); }
        }
        items = picBlocks;
        L.parent.setAttribute('data-pt-fluid', '');
      }
    }
    const listId = `L${li++}`;
    L.parent.setAttribute('data-pt-list', listId);
    const info = items.map((it0, i) => {
      const it = it0;
      it.setAttribute('data-pt-item', `${listId}-${i}`);
      const parts = partsOf.get(it) || [];
      for (const p of parts) p.setAttribute('data-pt-part', `${listId}-${i}`);
      const imgs = [...(it.tagName === 'IMG' ? [it] : []), ...it.querySelectorAll('img'), ...(it.shadowRoot ? it.shadowRoot.querySelectorAll('img') : [])];
      const srcs = imgs.flatMap((im) => [im.getAttribute('src'), ...['data-src', 'data-lazy', 'data-original', 'data-url', 'data-image'].map((a) => im.getAttribute(a)), ...[im.getAttribute('srcset'), im.getAttribute('data-srcset')].filter(Boolean).join(', ').split(/,\s+/).map((s) => s.trim().split(/\s+/)[0])]).filter(Boolean);
      for (const el of [it, ...it.querySelectorAll('*')]) { const bg = getComputedStyle(el).backgroundImage; const m = bg && bg.match(/url\("?([^")]+)"?\)/); if (m) srcs.push(m[1]); }
      const links = [it.closest('a'), it.hasAttribute('href') ? it : null, ...it.querySelectorAll('a[href], [data-pt-link]')].filter(Boolean).map((a) => a.getAttribute('href')).filter(Boolean);
      for (const p of parts) links.push(...[...p.querySelectorAll('a[href]')].map((a) => a.getAttribute('href')));
      const texts = [it, ...parts].flatMap((x) => [...x.querySelectorAll('*')]).filter((e) => e.children.length === 0 && e.textContent.trim()).map((e) => e.textContent.replace(/\s+/g, ' ').trim()).slice(0, 8);
      const st = it.getAttribute('style') || '';
      return { id: `${listId}-${i}`, srcs, links, texts, pics: imgs.filter((im) => picSet.has(im)).length, positioned: /(^|;)\s*(top|left|transform)\s*:/.test(st) || getComputedStyle(it).position === 'absolute' };
    });
    const r = L.parent.getBoundingClientRect();
    const pcs = getComputedStyle(L.parent);
    r.left += parseFloat(pcs.borderLeftWidth) || 0; // (placed from the padding box)
    let layout = null;
    if (items.filter((it) => getComputedStyle(it).position === 'absolute').length >= items.length * 0.8) {
      // Measured the way the page placed them: against the box they're placed in.
      // Where each was drawn, against the box they're placed in (some sites place by transform, some by top/left).
      const q = items.map((it) => { const b = it.getBoundingClientRect(); return { x: Math.round(b.left - r.left), y: Math.round(b.top - r.top), w: Math.round(b.width), h: Math.round(b.height) }; });
      const byTransform = items.some((it) => /translate/.test(it.style.transform || ''));
      const spots = new Set(q.map((b) => `${b.x},${b.y}`));
      if (spots.size <= 2) layout = { kind: 'stack' }; // a slideshow: every slide in the same place
      else {
        const cols = [...new Set(q.map((b) => b.x))].sort((a, b) => a - b);
        const byCol = cols.map((c) => q.filter((b) => b.x === c).sort((a, b) => a.y - b.y));
        const gaps = byCol.flatMap((col) => col.slice(1).map((b, i) => b.y - (col[i].y + col[i].h))).filter((g) => g >= 0);
        const imgH = (it) => { const im = it.querySelector('img'); return im ? im.getBoundingClientRect().height : it.getBoundingClientRect().height; };
        layout = { kind: 'masonry', byTransform, imgH: Math.round(imgH(items[0])), cols, top: Math.min(...q.map((b) => b.y)), gap: gaps.length ? gaps.sort((a, b) => a - b)[Math.floor(gaps.length / 2)] : 0, width: q[0].w,
          extra: Math.max(0, q[0].h - imgH(items[0])), heights: {}, ids: items.map((it, i) => [`${listId}-${i}`, q[i].h]) };
      }
    }
    out.push({ id: listId, layout, sig: L.sig, items: info, rect: { y: Math.round(r.top + scrollY), h: Math.round(r.height), w: Math.round(r.width) } });
  }
  return out;
}

// In the page: its words, one per text node, as annotate() compares them.
export function textsOf() {
  const out = new Set();
  const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let t = w.nextNode(); t; t = w.nextNode()) { const s = t.data.replace(/\s+/g, ' ').trim().toLowerCase(); if (s.length >= 2) out.add(s); }
  return [...out];
}

// In the page: write down which item is which, and which texts are which field.
export function annotate({ keys, srcKey, layouts = {}, page = {} }) {
  const roots = [document];
  for (let i = 0; i < roots.length; i++) for (const el of roots[i].querySelectorAll('*')) if (el.shadowRoot) roots.push(el.shadowRoot);
  // Each picture: which work it shows.
  for (const r of roots) for (const im of r.querySelectorAll('img')) {
    const all = [im.getAttribute('src'), ...['data-src', 'data-lazy', 'data-original', 'data-url', 'data-image'].map((a) => im.getAttribute(a)), ...[im.getAttribute('srcset'), im.getAttribute('data-srcset')].filter(Boolean).join(', ').split(/,\s+/).map((x) => x.trim().split(/\s+/)[0])].filter(Boolean);
    const k = all.map((u) => srcKey[u]).find(Boolean);
    if (k) im.setAttribute('data-pt-img', k);
  }
  for (const [id, k] of Object.entries(keys)) {
    const it = roots.map((r) => r.querySelector(`[data-pt-item="${id}"]`)).find(Boolean);
    if (!it) continue;
    it.setAttribute('data-pt-key', k.key);
    const parts = it.parentNode ? [...it.parentNode.children].filter((c) => c.getAttribute('data-pt-part') === id) : [];
    for (const e of [it, ...parts].flatMap((x) => [...x.querySelectorAll('*')])) {
      if (e.children.length) continue;
      const t = e.textContent.replace(/\s+/g, ' ').trim().toLowerCase();
      // A title is often shown in quotes ("Pool Party"): keep the quotes, swap what's inside.
      const bare = t.replace(/^["“”'‘’]+|["“”'‘’]+$/g, '').trim();
      for (const [field, v] of Object.entries(k.fields)) if (v && (t === v || bare === v)) {
        e.setAttribute('data-pt-text', field);
        const raw = e.textContent, at = raw.toLowerCase().indexOf(v);
        if (t !== v && at >= 0) e.setAttribute('data-pt-wrap', raw.slice(0, at) + '{}' + raw.slice(at + v.length));
      }
    }
  }
  // How each list was laid out (masonry positions, drawn heights), so filling needs no layout of its own.
  for (const [id, layout] of Object.entries(layouts)) {
    const parent = roots.map((r) => r.querySelector(`[data-pt-list="${id}"]`)).find(Boolean);
    if (parent && layout) parent.setAttribute('data-pt-layout', JSON.stringify(layout));
  }
  const norm = (x) => String(x || '').replace(/\s+/g, ' ').trim().toLowerCase();
  const inItem = (el) => !!el.closest('[data-pt-item], [data-pt-part]');
  // Page-level fields: the project's title, year and statement on its page; a text page's blocks.
  // The element marked is the smallest one whose whole text is the value.
  // (Not a link to this same page: that's its entry in the menu, which names the project too.)
  const pathOf0 = (u) => { try { return decodeURIComponent(new URL(u, location.href).pathname).replace(/\/index\.html?$/i, '').replace(/\/+$/, '') || '/'; } catch { return null; } };
  const selfPath = page.self || pathOf0(location.href);
  const isSelf = (a) => !!a && !a.getAttribute('href').startsWith('#') && pathOf0(a.getAttribute('href')) === selfPath;
  // (inside such a link, or wrapping one)
  const toSelf = (e) => isSelf(e.closest('a[href]')) || [...e.querySelectorAll('a[href]')].some(isSelf);
  const leaves = [...document.body.querySelectorAll('*')].filter((e) => !inItem(e) && !toSelf(e) && !/^(SCRIPT|STYLE|TEMPLATE|NOSCRIPT)$/.test(e.tagName));
  for (const [field, value] of Object.entries(page.fields || {})) {
    const v = norm(value);
    if (!v) continue;
    // (line breaks on the page are <br>s or paragraphs, with no space in the text: compared without spaces)
    const sv = v.replace(/\s+/g, '');
    const hits = leaves.filter((e) => { const t = norm(e.textContent); return t === v || t.replace(/^["“”'‘’]+|["“”'‘’]+$/g, '').trim() === v || (sv.length > 20 && t.replace(/\s+/g, '') === sv); });
    const smallest = hits.filter((e) => !hits.some((o) => o !== e && e.contains(o)));
    // A paragraph of a text written with <br>s between paragraphs: the run of words between
    // breaks that is the value gets a <span> of its own.
    if (!smallest.length && sv.length > 20) {
      const sq = (x) => x.textContent.replace(/\s+/g, '').toLowerCase();
      const holders = leaves.filter((e) => sq(e).includes(sv));
      const e = holders.find((h) => !holders.some((o) => o !== h && h.contains(o)));
      const ns = e ? [...e.childNodes] : [];
      const isBr = (x) => x && x.nodeType === 1 && x.tagName === 'BR';
      const inline = (x) => x.nodeType === 3 || (x.nodeType === 1 && /^(A|B|I|EM|STRONG|SPAN|SMALL|U|SUB|SUP|BR|MARK|S|CODE)$/.test(x.tagName));
      found: for (let i = 0; i < ns.length; i++) {
        if (isBr(ns[i]) || (i && !isBr(ns[i - 1]) && ns[i - 1].nodeType !== 8)) continue;
        let t = '';
        for (let j = i; j < ns.length; j++) {
          if (!inline(ns[j])) break;
          t += ns[j].textContent.replace(/\s+/g, '').toLowerCase();
          if (t.length > sv.length) break;
          if (t === sv && !isBr(ns[j]) && (j === ns.length - 1 || isBr(ns[j + 1]))) {
            const span = document.createElement('span');
            e.insertBefore(span, ns[i]);
            span.append(...ns.slice(i, j + 1));
            smallest.push(span);
            break found;
          }
        }
      }
    }
    for (const e of smallest.slice(0, 2)) {
      if (e.hasAttribute('data-pt-field')) continue;
      e.setAttribute('data-pt-field', field);
      const raw = e.textContent, at = raw.toLowerCase().indexOf(v);
      if (norm(raw) !== v && at >= 0) e.setAttribute('data-pt-wrap', raw.slice(0, at) + '{}' + raw.slice(at + v.length));
    }
  }
  // The browser tab's title names the page ("Follies — Andy Cherewick"): it follows too.
  const tt = document.querySelector('head > title');
  const tf = page.fields?.['project.title'] != null ? 'project.title' : page.fields?.['page.title'] != null ? 'page.title' : null;
  const tv = tf && norm(page.fields[tf]);
  if (tt && tv) {
    // (the whole name between separators: "Murals + Paintings" isn't the page "Murals")
    const raw = tt.textContent, at = raw.toLowerCase().indexOf(tv);
    const edge = (x) => !x.trim() || /^\s*[|\-—–·:•]/.test(x) || /[|\-—–·:•]\s*$/.test(x);
    if (at >= 0 && edge(raw.slice(0, at)) && edge(raw.slice(at + tv.length))) { tt.setAttribute('data-pt-field', tf); tt.setAttribute('data-pt-wrap', raw.slice(0, at) + '{}' + raw.slice(at + tv.length)); }
  }
  // Menu links to projects follow the data: renamed, hidden, new.
  const pathIs = (u) => decodeURIComponent(new URL(u, location.href).pathname).replace(/\/index\.html?$/i, '').replace(/\/+$/, '') || '/';
  const self = page.self || pathIs(location.href);
  const hosts = new Set([location.host, ...(page.hosts || [])].map((h) => h.replace(/^www\./, '')));
  for (const a of document.querySelectorAll('a[href]')) {
    const href = a.getAttribute('href');
    if (inItem(a) || href.startsWith('#')) continue; // "skip to content" and other links within the page
    let p; try { if (!hosts.has(new URL(href, location.href).host.replace(/^www\./, ''))) continue; p = pathIs(href); } catch { continue; }
    // A menu entry names the project ("Enter" or "See more" linking there isn't one, and keeps its words);
    // the name may come with a mark ("— Follies", "01 Follies"): the words that are the name are marked.
    const title = page.navTitles?.[page.nav?.[p]] || '';
    const named = !!title && [...a.querySelectorAll('*'), a].some((el) => {
      const t = [...el.childNodes].find((n) => n.nodeType === 3 && norm(n.data) === title);
      if (!t) return false;
      if (el.childNodes.length === 1) el.setAttribute('data-pt-label', '');
      else { const sp = document.createElement('span'); sp.setAttribute('data-pt-label', ''); t.replaceWith(sp); sp.append(t); }
      return true;
    });
    if (p !== self && page.nav?.[p] && named) a.setAttribute('data-pt-nav', page.nav[p]);
    // This page's own entry: on a page made from this one, the new project's entry takes its highlight.
    // (named: renamed with the project, like the others)
    if (p === self && page.nav?.[p]) a.setAttribute('data-pt-self', named ? page.nav[p] : '');
  }
  // A project page's own words (not on any other page, not a field, item or menu): a page made
  // from this one for another project leaves them out.
  if (page.shared) {
    const shared = new Set(page.shared);
    const KEEP = '[data-pt-item],[data-pt-part],[data-pt-field],[data-pt-text],nav,header,footer,[role="navigation"],a[data-pt-nav],a[data-pt-self],button,label,script,style,noscript,template,title';
    const MARKED = '[data-pt-item],[data-pt-part],[data-pt-field],[data-pt-text],[data-pt-list],[data-pt-nav],[data-pt-self],img,picture,video,iframe,button,form,input';
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const own = new Set();
    for (let t = w.nextNode(); t; t = w.nextNode()) {
      const s = norm(t.data);
      if (s.length < 2 || shared.has(s)) continue;
      const el = t.parentElement;
      if (!el || el.closest(KEEP)) continue;
      const block = el.closest('p,h1,h2,h3,h4,h5,h6,li,figcaption,blockquote,dd,dt,td') || el;
      own.add(block.closest(KEEP) || block.querySelector(MARKED) ? el : block);
    }
    for (const el of own) if (!el.closest(KEEP) && !el.querySelector(MARKED)) el.setAttribute('data-pt-own', '');
  }
  // Things a site reveals with a scroll animation start hidden; the copy has no such script, so show them.
  const reveal = document.createElement('style');
  reveal.setAttribute('data-pt', 'reveal');
  reveal.textContent = '.preSlide,.preFade,.preScale,.preClip,.preFlex{opacity:1!important;transform:none!important;clip-path:none!important}';
  document.head.append(reveal);
  const shadows = roots.slice(1);
  return '<!doctype html>\n' + (document.documentElement.getHTML ? `<html${[...document.documentElement.attributes].map((a) => ` ${a.name}="${a.value.replace(/"/g, '&quot;')}"`).join('')}>` + document.documentElement.getHTML({ serializableShadowRoots: true, shadowRoots: shadows }) + '</html>' : document.documentElement.outerHTML);
}

// In the page: fill the template from the data. plan: { [listId]: { order: [key], entities: { key: {title, caption, img, href, isNew} } } }
export function fill(plan) {
  const roots = [document];
  for (let i = 0; i < roots.length; i++) for (const el of roots[i].querySelectorAll('*')) if (el.shadowRoot) roots.push(el.shadowRoot);
  const stats = { kept: 0, made: 0, dropped: 0 };
  // A copy that keeps shadow DOM too (a plain copy leaves web components like Cargo's empty).
  function cloneDeep(el) {
    const c = el.cloneNode(true);
    const a = [el, ...el.querySelectorAll('*')], b = [c, ...c.querySelectorAll('*')];
    a.forEach((x, i) => { if (x.shadowRoot && b[i] && !b[i].shadowRoot) { const r = b[i].attachShadow({ mode: 'open', serializable: true }); r.innerHTML = x.shadowRoot.innerHTML; } });
    return c;
  }
  // One element of an item, given its data: texts (when changed), pictures, links.
  function dress(el, e, key, fresh) {
    const fields = [el, ...el.querySelectorAll('[data-pt-text]')].filter((x) => x.hasAttribute('data-pt-text'));
    // Only text that now differs from the data is rewritten, so an untouched work stays exactly as it was drawn.
    const same = (t, v) => { const w = t.getAttribute('data-pt-wrap'); const n = (x) => String(x || '').replace(/\s+/g, ' ').trim().toLowerCase(); return n(t.textContent) === n(w && v ? w.replace('{}', v) : v); };
    if (e.changed || fresh) for (const t of fields) { const v = e[t.getAttribute('data-pt-text')] ?? ''; const w = t.getAttribute('data-pt-wrap'); if (!fresh && same(t, v)) continue; t.textContent = w && v ? w.replace('{}', v) : v; }
    // A new item copied from another: nothing of the other's own words stays (description, year, "Sold").
    if (fresh) {
      const tw = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      const drop = [];
      for (let n = tw.nextNode(); n; n = tw.nextNode()) if (n.textContent.trim() && !n.parentElement.closest('[data-pt-text]')) drop.push(n);
      for (const n of drop) n.textContent = '';
    }
    if (e.img) {
      const every = [...el.querySelectorAll('img'), ...[el, ...el.querySelectorAll('*')].filter((x) => x.shadowRoot).flatMap((x) => [...x.shadowRoot.querySelectorAll('img')])];
      // Kept: only the pictures of this work. New: the template's pictures of its work.
      const imgs = fresh ? every.filter((im) => im.hasAttribute('data-pt-img')).slice(0, 1) : every.filter((im) => im.getAttribute('data-pt-img') === (e.picKey || key));
      if (fresh) for (const im of every.filter((im) => im.hasAttribute('data-pt-img')).slice(1)) im.closest('[data-pt-item] > *')?.remove?.();
      for (const im of imgs) { im.src = e.img; im.removeAttribute('srcset'); im.removeAttribute('data-srcset'); im.removeAttribute('data-src'); if (fresh) im.style.objectFit ||= 'cover'; }
      for (const x of [el, ...el.querySelectorAll('*')]) if ((x.getAttribute('style') || '').includes('url(')) x.style.backgroundImage = `url("${e.img}")`;
      if (imgs.length || fresh) e.fresh = fresh;
    }
    if (e.href) for (const a of [...el.querySelectorAll('a[href]'), ...(el.matches('[href]') ? [el] : [])]) a.setAttribute('href', e.href);
  }

  // Squarespace Fluid Engine: every block is pinned to grid lines by its own CSS rule (one per
  // screen size). A work is its picture block plus the caption blocks under it. Works take the
  // cells in reading order; extra works get new cells at the same spacing; what's below moves.
  function fillFluid(listId, parent, P) {
    const rules = [];
    const walk = (list, media) => { for (const r of list) { if (r.conditionText !== undefined && r.cssRules && !(r instanceof CSSStyleRule)) walk(r.cssRules, r.conditionText); else if (r instanceof CSSStyleRule) rules.push({ sel: r.selectorText.trim(), media, style: r.style }); } };
    for (const s of document.styleSheets) { try { walk(s.cssRules, ''); } catch {} }
    const feCls = (el) => [...el.classList].find((c) => /^fe-block-/.test(c));
    const placed = rules.filter((r) => /^\.fe-block-[\w-]+$/.test(r.sel) && r.style.gridRowStart);
    const medias = [...new Set(placed.map((r) => r.media))].sort((a, b) => (a ? 1 : 0) - (b ? 1 : 0));
    const area = (el, m) => {
      const c = el.dataset.ptCls || feCls(el);
      const r = placed.filter((x) => x.sel === '.' + c && x.media === m).pop() || placed.filter((x) => x.sel === '.' + c && x.media === '').pop();
      return r ? { r1: +r.style.gridRowStart, c1: +r.style.gridColumnStart, r2: +r.style.gridRowEnd, c2: +r.style.gridColumnEnd } : null;
    };
    const items = [...parent.children].filter((c) => c.hasAttribute('data-pt-item'));
    const partsOf = (it) => [...parent.children].filter((c) => c.getAttribute('data-pt-part') === it.dataset.ptItem);
    const keysNow = items.filter((i) => i.dataset.ptKey).map((i) => i.dataset.ptKey);
    const byKey = new Map(items.filter((i) => i.dataset.ptKey).map((i) => [i.dataset.ptKey, i]));
    const tmpl = items.find((i) => i.dataset.ptKey) || items[0];
    const tmplParts = partsOf(tmpl);
    for (const el of [...parent.children]) if (feCls(el)) el.dataset.ptCls = feCls(el);
    // Where everything was, per screen size, before any change.
    const orig = {};
    for (const m of medias) {
      const all = [...items, ...items.flatMap(partsOf)].map((el) => area(el, m)).filter(Boolean);
      orig[m] = { slots: items.map((it) => area(it, m)).filter(Boolean).sort((a, b) => a.r1 - b.r1 || a.c1 - b.c1), end: Math.max(...all.map((a) => a.r2)) };
    }
    const others = [...parent.children].filter((c) => !c.hasAttribute('data-pt-item') && !c.hasAttribute('data-pt-part') && c.dataset.ptCls);
    // Dropped works go, with their captions.
    for (const it of items) if (it.dataset.ptKey && !P.order.includes(it.dataset.ptKey)) { for (const p of partsOf(it)) p.remove(); it.remove(); stats.dropped++; }
    const groups = [];
    let n = 0, last = null;
    // Pictures we couldn't tie to a work (the import missed them) stay, and move along with
    // the work before them.
    // On a page made for another project, they belong to the other project: they go.
    const pinnedAfter = new Map();
    if (P.replaced) for (const i of items) if (!i.dataset.ptKey) { i.remove(); stats.dropped++; }
    if (!P.replaced) { let pred = null; for (const it of items) { if (!it.isConnected) continue; if (it.dataset.ptKey) pred = it.dataset.ptKey; else { if (!pinnedAfter.has(pred)) pinnedAfter.set(pred, []); pinnedAfter.get(pred).push(it); } } }
    const pin = (k) => { for (const it of pinnedAfter.get(k) || []) { const parts = partsOf(it); groups.push({ it, parts, fresh: false }); last = parts.length ? parts[parts.length - 1] : it; } };
    pin(null);
    for (const key of P.order) {
      const e = P.entities[key];
      let it = byKey.get(key), parts;
      const fresh = !it;
      if (fresh) {
        it = cloneDeep(tmpl);
        it.setAttribute('data-pt-item', `${listId}-new${n++}`);
        parts = tmplParts.map((p) => { const c = cloneDeep(p); c.setAttribute('data-pt-part', it.dataset.ptItem); return c; });
        const after = last ? last : null;
        let ref = after ? after.nextSibling : parent.firstChild;
        for (const x of [it, ...parts]) parent.insertBefore(x, ref);
        stats.made++;
      } else { parts = partsOf(it); stats.kept++; }
      it.setAttribute('data-pt-key', key);
      for (const x of [it, ...parts]) dress(x, e, key, fresh);
      groups.push({ it, parts, fresh });
      last = parts.length ? parts[parts.length - 1] : it;
      pin(key);
    }
    const changed = P.order.length !== keysNow.length || P.order.some((k, i) => keysNow[i] !== k) || groups.some((g) => g.fresh);
    if (!changed) return;
    let css = '', id = 0;
    const put = (el, a) => { if (!el.dataset.ptPlace) el.dataset.ptPlace = `${listId}-${id++}`; return `[data-pt-place="${el.dataset.ptPlace}"]{grid-area:${a.r1} / ${a.c1} / ${a.r2} / ${a.c2} !important}`; };
    for (const m of medias) {
      const S = orig[m].slots.slice();
      if (!S.length) continue;
      const perRow = S.filter((s) => s.r1 === S[0].r1).length;
      const step = S[perRow] ? S[perRow].r1 - S[0].r1 : orig[m].end - S[0].r1;
      while (S.length < groups.length) { const b = S[S.length - perRow]; S.push({ r1: b.r1 + step, r2: b.r2 + step, c1: b.c1, c2: b.c2 }); }
      let out = [], end = 0;
      groups.forEach((g, i) => {
        const own = area(g.it, m), slot = S[i];
        out.push(put(g.it, slot)); end = Math.max(end, slot.r2);
        for (const p of g.parts) {
          const a = area(p, m); if (!a || !own) continue;
          // A caption under the picture keeps its distance from the picture's bottom (cells differ in height).
          const below = a.r1 >= own.r2 - 1, dr = below ? slot.r2 - own.r2 : slot.r1 - own.r1;
          const q = { r1: a.r1 + dr, r2: a.r2 + dr, c1: slot.c1 + (a.c1 - own.c1), c2: slot.c1 + (a.c2 - own.c1) };
          out.push(put(p, q)); end = Math.max(end, q.r2);
        }
      });
      // Whatever sat below the works moves by as many rows as the works grew or shrank.
      const d = end - orig[m].end;
      if (d) {
        for (const o of others) { const a = area(o, m); if (a && a.r1 >= orig[m].end) out.push(put(o, { ...a, r1: a.r1 + d, r2: a.r2 + d })); }
        const cc = [...parent.classList].find((c) => /^fe-[0-9a-f]{12,}$/.test(c));
        const rr = rules.filter((r) => r.sel === '.' + cc && r.media === m && /repeat\(\s*\d+/.test(r.style.gridTemplateRows || '')).pop();
        if (rr) out.push(`[data-pt-list="${listId}"]{grid-template-rows:${rr.style.gridTemplateRows.replace(/repeat\(\s*(\d+)/, (x, k) => `repeat(${Math.max(1, +k + d)}`)} !important}`);
      }
      css += m ? `@media ${m}{${out.join('')}}` : out.join('');
    }
    const st = document.createElement('style');
    st.setAttribute('data-pt', `grid-${listId}`);
    st.textContent = css;
    document.head.append(st);
    stats.reflowed = true;
  }

  for (const [listId, P] of Object.entries(plan)) {
    if (listId === '$page') continue;
    const parent = roots.map((r) => r.querySelector(`[data-pt-list="${listId}"]`)).find(Boolean);
    if (!parent) continue;
    if (parent.hasAttribute('data-pt-fluid')) { fillFluid(listId, parent, P); continue; }
    const items = [...parent.children].filter((c) => c.hasAttribute('data-pt-item'));
    const byKey = new Map(items.filter((i) => i.dataset.ptKey).map((i) => [i.dataset.ptKey, i]));
    const tmpl = items.find((i) => i.dataset.ptKey) || items[0];
    const first = items[0];
    // Items with text between them (pictures in a written page): leave the text where it is,
    // drop hidden ones, and put new ones after the one before them. Otherwise rebuild the run.
    const nodes = [...parent.childNodes];
    const span = nodes.slice(nodes.indexOf(first), nodes.indexOf(items[items.length - 1]) + 1);
    const inline = span.some((n) => (n.nodeType === 1 && !n.hasAttribute('data-pt-item') && n.tagName !== 'BR' ? true : n.nodeType === 3 && n.textContent.trim()));
    const anchor = document.createComment('pt');
    parent.insertBefore(anchor, first);
    let prev = null;
    const recorded = new Map(P.positioned?.ids || []);
    const drawnH = new Map(items.map((i) => [i, recorded.get(i.dataset.ptItem) || i.getBoundingClientRect().height]));
    // A slideshow: the items sit on top of each other (or aren't drawn), and which one shows is in
    // each item's own class and style. That belongs to the place, not the work: the n-th item now
    // takes the n-th one's, so one still shows and the rest stay hidden behind it.
    const r0 = first.getBoundingClientRect();
    const stacked = items.length >= 2 && items.every((i) => { const r = i.getBoundingClientRect(); return !r.width || !r.height || (Math.abs(r.left - r0.left) < 2 && Math.abs(r.top - r0.top) < 2); });
    // Likewise items that each say where they sit (a Wix grid naming each one's cell, a carousel
    // shifting each slide along): the n-th item takes the n-th place, and ones past the end the
    // places after it, in the same steps.
    const styleOf = (i) => i.getAttribute('style') || '';
    const placed = !stacked && !P.positioned && items.length >= 2 && items.every((i) => /grid-(row|column|area)\s*:|translate|(^|;)\s*(left|top)\s*:/.test(styleOf(i)));
    const gcols = placed ? Math.max(...items.map((i) => +(/grid-column\s*:\s*(\d+)/.exec(styleOf(i)) || [0, 0])[1])) : 0;
    const slot = stacked ? items.map((i) => [i.getAttribute('class'), i.getAttribute('style')])
      : placed ? items.map((i) => [undefined, i.getAttribute('style')]) : null;
    const slotAt = (n) => {
      if (!placed || n < slot.length) return slot[Math.min(n, slot.length - 1)];
      const last = slot[slot.length - 1][1];
      if (gcols) {
        const r = Math.floor(n / gcols), c = n % gcols;
        return [undefined, last.replace(/(grid-row\s*:\s*)\d+/, `$1${r + 1}`).replace(/(grid-column\s*:\s*)\d+/, `$1${c + 1}`)
          .replace(/(--rowNum\s*:\s*)\d+/, `$1${r}`).replace(/(--colNum\s*:\s*)\d+/, `$1${c}`)];
      }
      // Each number goes on by the step between the last two.
      const num = /-?\d+(\.\d+)?/g, k = n - slot.length + 1;
      const a = (slot[slot.length - 2][1].match(num) || []).map(Number);
      let j = 0;
      return [undefined, last.replace(num, (x) => { const d = +x - (a[j++] ?? +x); return String(Math.round((+x + d * k) * 100) / 100); })];
    };
    // Pictures we couldn't tie to a work (the import missed them) keep their place after the
    // work before them that is still shown.
    // On a page made for another project, they belong to the other project: they go.
    const pinnedAfter = new Map();
    if (P.replaced) for (const i of items) if (!i.dataset.ptKey) { i.remove(); stats.dropped++; }
    if (!P.replaced) { let pred = null; for (const it of items) { if (it.dataset.ptKey) { if (P.order.includes(it.dataset.ptKey)) pred = it.dataset.ptKey; } else { if (!pinnedAfter.has(pred)) pinnedAfter.set(pred, []); pinnedAfter.get(pred).push(it); } } }
    const pin = (k) => { if (inline) return; for (const it of pinnedAfter.get(k) || []) { parent.insertBefore(it, anchor); prev = it; } };
    if (inline) {
      for (const i of items) if (i.dataset.ptKey && !P.order.includes(i.dataset.ptKey)) i.remove();
      // Reordered: the text stays where it is, the pictures take each other's places.
      const kept = items.filter((i) => i.dataset.ptKey && P.order.includes(i.dataset.ptKey) && byKey.get(i.dataset.ptKey) === i);
      const want = [...new Set(P.order)].filter((k) => kept.some((i) => i.dataset.ptKey === k));
      if (kept.some((i, n) => i.dataset.ptKey !== want[n])) {
        const slots = kept.map((i) => { const c = document.createComment('pt'); i.replaceWith(c); return c; });
        want.forEach((k, n) => slots[n].replaceWith(byKey.get(k)));
      }
    } else for (const i of items) i.remove();
    pin(null);
    for (const key of P.order) {
      const e = P.entities[key];
      let el = byKey.get(key);
      const fresh = !el;
      if (fresh) { el = cloneDeep(tmpl); stats.made++; } else stats.kept++;
      el.setAttribute('data-pt-key', key);
      dress(el, e, key, fresh);
      if (slot && !inline) {
        const [c, st] = slotAt(parent.querySelectorAll(':scope > [data-pt-item]').length);
        if (c !== undefined) c == null ? el.removeAttribute('class') : el.setAttribute('class', c);
        st == null ? el.removeAttribute('style') : el.setAttribute('style', st);
      }
      if (!inline) parent.insertBefore(el, anchor);
      else if (fresh) parent.insertBefore(el, prev ? prev.nextSibling : anchor);
      prev = el;
      pin(key);
    }
    stats.dropped += items.filter((i) => i.dataset.ptKey && !P.order.includes(i.dataset.ptKey)).length;
    anchor.remove();
    // Items the site's script placed at fixed spots (masonry): lay them out again, the same way.
    const now = [...parent.children].filter((c) => c.hasAttribute('data-pt-item'));
    // Only when the list changed: as imported, it stays exactly as the site drew it.
    const changed = P.order.length !== items.filter((i) => i.dataset.ptKey).length || P.order.some((k, n) => items.filter((i) => i.dataset.ptKey)[n]?.dataset.ptKey !== k) || Object.values(P.entities).some((e) => e.fresh);
    if (P.positioned?.kind === 'masonry' && now.length && changed) {
      const cols = P.positioned.cols, gap = P.positioned.gap;
      const heights = cols.map(() => P.positioned.top);
      // A grid that crops every picture to one height (all items drawn alike): new ones take that height.
      const drawn = Object.values(P.positioned.heights);
      const uniform = drawn.length >= 3 && Math.max(...drawn) - Math.min(...drawn) <= 2 ? drawn[0] : null;
      for (const el of now) {
        const e = P.entities[el.dataset.ptKey];
        const w = P.positioned.width;
        // Kept items keep their drawn height; new ones get it from the picture's shape.
        const h = !e && drawnH.get(el) ? Math.round(drawnH.get(el)) : P.positioned.heights[el.dataset.ptKey] && !(e && e.fresh) ? P.positioned.heights[el.dataset.ptKey] : (uniform || Math.round(w * (e?.aspect || 1)) + P.positioned.extra);
        const c = heights.indexOf(Math.min(...heights));
        el.style.position = 'absolute';
        if (P.positioned.byTransform) { el.style.transform = `translate3d(${cols[c]}px, ${heights[c]}px, 0px)`; el.style.left = '0px'; el.style.top = '0px'; }
        else { el.style.left = cols[c] + 'px'; el.style.top = heights[c] + 'px'; }
        el.style.width = w + 'px';
        if (e && e.fresh && !uniform) {
          // A new picture's shape: everything drawn at the height of the picture it was copied
          // from (the item itself included) takes the new one's.
          const ih = h - P.positioned.extra;
          const th = (P.positioned.heights[tmpl.dataset.ptKey] || drawnH.get(tmpl) || 0) - P.positioned.extra;
          for (const x of [el, ...el.querySelectorAll('[style]')]) {
            const hx = parseFloat(x.style.height);
            if (!hx) continue;
            if (Math.abs(hx - P.positioned.imgH) <= 2 || Math.abs(hx - th) <= 2) x.style.height = ih + 'px';
            else if (Math.abs(hx - th - P.positioned.extra) <= 2) x.style.height = h + 'px';
          }
        }
        heights[c] += h + gap;
      }
      parent.style.height = Math.max(...heights) - gap + 'px';
      stats.reflowed = true;
    }
    // Cargo's gallery grid: each item sits in a named slot of a row in the grid's shadow DOM, and
    // a rule per slot gives its picture's shape and its spacing. Lay the rows out again.
    const sr = parent.shadowRoot;
    if (sr && changed && now.length && now.every((el) => /^row-\d+-\d+/.test(el.getAttribute('slot') || ''))) {
      const styleText = [...sr.querySelectorAll('style')].map((s) => s.textContent).join('\n');
      const ruleOf = (name) => { const i = styleText.indexOf(`::slotted(media-item[slot="${name}"])`); if (i < 0) return {}; const body = styleText.slice(styleText.indexOf('{', i) + 1, styleText.indexOf('}', i)); const v = (k) => (body.match(new RegExp(k + ':\\s*([^;]+)')) || [])[1]; return { fp: v('--frame-padding'), gw: v('--grid-width') }; };
      const rowsNow = [...sr.querySelectorAll('.row')];
      const cols = +parent.getAttribute('columns') || Math.max(1, rowsNow[0]?.querySelectorAll('slot').length || 1);
      const n = now.length, lastRow = Math.floor((n - 1) / cols);
      let css = '';
      const rows = [];
      now.forEach((el, i) => {
        const e = P.entities[el.dataset.ptKey];
        const own = ruleOf(el.getAttribute('slot'));
        const gw = parseFloat(own.gw) || 165;
        const fp = e && e.fresh ? Math.round(gw * (e.aspect || 1)) + 'px' : own.fp || Math.round(gw) + 'px';
        const r = Math.floor(i / cols), endOfRow = i % cols === cols - 1 || i === n - 1;
        const name = `pt-${i}`;
        el.setAttribute('slot', name);
        css += `::slotted(media-item[slot="${name}"]){margin-top:0;--frame-padding:${fp};--grid-width:${own.gw || gw + 'px'};${endOfRow ? 'flex-grow:1;--object-fit:fill;' : 'margin-right:var(--grid-gutter-width);'}${r < lastRow ? 'margin-bottom:var(--grid-gutter-height);' : ''}}`;
        (rows[r] ||= []).push(name);
      });
      const host = rowsNow[0]?.parentNode || sr;
      for (const row of rowsNow) row.remove();
      rows.forEach((names, r) => { const d = document.createElement('div'); d.className = 'row '; d.setAttribute('part', r ? 'row' : 'first-row'); for (const nm of names) { const s = document.createElement('slot'); s.name = nm; d.append(s); } host.append(d); });
      const st = document.createElement('style'); st.textContent = css; sr.append(st);
      stats.reflowed = true;
    }
  }
  // The page's own fields (a project's title and statement, a text page's blocks) and its menu.
  const pg = plan.$page || {};
  if (pg.hiddenPics?.length) {
    const hid = new Set(pg.hiddenPics);
    const inItem = (el) => { for (let x = el; x; ) { if (x.closest?.('[data-pt-item]')) return true; const r = x.getRootNode(); x = r.host || (r.nodeType === 11 && [...document.querySelectorAll('template')].find((t) => t.content === r)?.parentElement) || null; } return false; };
    const sweep = (rs, items) => {
      let n = 0;
      // (and shadow roots still written as <template shadowrootmode>)
      const all = [...rs];
      for (let i = 0; i < all.length; i++) for (const t of all[i].querySelectorAll('template')) all.push(t.content);
      for (const im of all.flatMap((r) => [...r.querySelectorAll('img')])) {
        if (items && inItem(im)) continue;
        const refs = [im.getAttribute('src'), im.getAttribute('srcset'), im.getAttribute('data-src')].join(' ');
        const ks = [...refs.matchAll(/\/media\/([0-9a-f]{12})\.webp/g)].map((m) => m[1]);
        if (ks.length && ks.every((k) => hid.has(k))) { im.style.visibility = 'hidden'; im.removeAttribute('srcset'); im.setAttribute('src', 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'); n++; }
      }
      return n;
    };
    sweep(roots, true);
    // The page's saved states (an open lightbox and its slides): the same there.
    for (const sc of document.querySelectorAll('script[type="text/pt-html"]')) {
      const t = document.createElement('template');
      t.innerHTML = sc.textContent;
      if (sweep([t.content], false)) sc.textContent = t.innerHTML.replace(/<\/(script)/gi, '&lt;/$1').replace(/<!--/g, '&lt;!--');
    }
  }

  const n = (x) => String(x || '').replace(/\s+/g, ' ').trim().toLowerCase();
  for (const el of document.querySelectorAll('[data-pt-field]')) {
    const v = pg.fields?.[el.getAttribute('data-pt-field')];
    if (v === undefined) continue;
    const w = el.getAttribute('data-pt-wrap');
    const text = w && v ? w.replace('{}', v) : v;
    if (!v) { el.remove(); continue; }
    const sq = (x) => String(x || '').replace(/\s+/g, '').toLowerCase();
    if (sq(el.textContent) === sq(text)) continue; // unchanged: exactly as copied
    if (!/\n/.test(text) || w) { el.textContent = text; continue; }
    // Lines and paragraphs: in the page's own paragraphs when it has them, else lines with <br>s.
    const lines = (node, t) => { node.textContent = ''; t.split('\n').forEach((l, i) => { if (i) node.append(document.createElement('br')); node.append(l); }); };
    const kids = [...el.children];
    const paras = text.split(/\n\s*\n/).map((x) => x.trim()).filter(Boolean);
    if (kids.length && kids.every((k) => /^(P|DIV|H[1-6]|LI|BLOCKQUOTE)$/.test(k.tagName)) && ![...el.childNodes].some((x) => x.nodeType === 3 && x.data.trim())) {
      paras.forEach((t, i) => { let k = kids[i]; if (!k) { k = kids[kids.length - 1].cloneNode(false); el.append(k); } lines(k, t); });
      for (const k of kids.slice(paras.length)) k.remove();
    } else lines(el, text.replace(/\n\s*\n/g, '\n\n'));
  }
  const navs = [...document.querySelectorAll('a[data-pt-nav]')];
  // A menu link with its list item, when it has one of its own.
  // (or the box it sits alone in: <li>, or a builder's <div> per entry, up to two levels up)
  const entry = (a) => {
    const li = a.closest('li');
    if (li && li.querySelectorAll('a').length === 1) return li;
    let e = a;
    for (let i = 0; i < 2 && e.parentElement && e.parentElement !== document.body && e.parentElement.querySelectorAll('a').length === 1 && !/^(NAV|HEADER|UL|OL)$/.test(e.parentElement.tagName); i++) e = e.parentElement;
    return e;
  };
  for (const a of [...navs, ...document.querySelectorAll('a[data-pt-self]')]) {
    const it = pg.nav?.[a.getAttribute('data-pt-nav') || a.getAttribute('data-pt-self')];
    if (!it) continue;
    if (it.hidden) { entry(a).remove(); continue; }
    const leaf = a.querySelector('[data-pt-label]') || (a.hasAttribute('data-pt-label') ? a : null) || [a, ...a.querySelectorAll('*')].filter((x) => x.children.length === 0 && x.textContent.trim()).pop();
    if (leaf && it.title && n(leaf.textContent) !== n(it.title)) leaf.textContent = it.title;
  }
  // New projects join the menu after the last project link there, looking the same.
  // (The page's own entry counts as one of the menu's, though it isn't renamed.)
  const live = [...document.querySelectorAll('a[data-pt-nav], a[data-pt-self]')];
  const inMenu = (a) => { for (let x = a; x && x !== document.body; x = x.parentElement) if (x.matches('nav, header, [role="navigation"]') || /(^|[-_\s])(nav|menu|navigation)([-_\s]|$)/i.test(x.getAttribute('class') || '')) return true; return false; };
  // Classes and marks that say "this is the page you're on", not copied to a new entry.
  const CURRENT = /^(active|current|is-active|is-current|selected|.*[-_](active|current|selected))$/i;
  const plain = (c) => { for (const x of [c, ...c.querySelectorAll('*')]) { for (const k of [...x.classList]) if (CURRENT.test(k)) x.classList.remove(k); x.removeAttribute('aria-current'); x.removeAttribute('data-pt-self'); x.removeAttribute('data-pt-field'); } };
  if (live.length && pg.navNew?.length) {
    const groups = new Map();
    for (const a of live) { const box = entry(a).parentNode; if (!groups.has(box)) groups.set(box, []); groups.get(box).push(a); }
    for (const [, as] of groups) {
      // A menu, not a lone "next project" link: two entries or more, or one in the site's navigation.
      if (as.length < 2 && !inMenu(as[0])) continue;
      const last = entry(as[as.length - 1]);
      const model = entry([...as].reverse().find((a) => a.hasAttribute('data-pt-nav')) || as[as.length - 1]);
      let after = last;
      // What separates the menu's entries, to put between the new ones too: line breaks after the
      // last entry (the new ones go after those, each followed by the same), else what comes between
      // the last two (" / ", a comma).
      const blank = (x) => x.nodeType === 3 && !x.textContent.trim();
      const trail = [];
      for (let x = last.nextSibling; x && (blank(x) || (x.nodeType === 1 && x.tagName === 'BR')); x = x.nextSibling) trail.push(x);
      let before = [], behind = [];
      if (trail.some((x) => x.nodeType === 1)) { after = trail[trail.length - 1]; behind = trail; }
      else if (as.length >= 2) {
        const prev = entry(as[as.length - 2]), sep = [];
        if (prev.parentNode === last.parentNode) for (let x = prev.nextSibling; x && x !== last; x = x.nextSibling) sep.push(x);
        if (sep.length <= 4 && !sep.some((x) => x.nodeType === 1 && (x.matches('a') || x.querySelector('a')))) before = sep;
      }
      // Copied from the page's own entry (the only project in the menu): what only it has, among
      // the menu's entries, says "you are here" whatever it's called.
      const selfModel = !!model.querySelector?.('a[data-pt-self]') || model.matches?.('a[data-pt-self]');
      const peerCls = new Set();
      if (selfModel) for (const sib of model.parentNode.children) if (sib !== model && sib.querySelector?.('a, [href]')) for (const x of [sib, ...sib.querySelectorAll('*')]) for (const k of x.classList) peerCls.add(k);
      for (const it of pg.navNew) {
        for (const s of before) { const k = s.cloneNode(true); after.after(k); after = k; }
        const c = model.cloneNode(true);
        plain(c);
        if (selfModel && peerCls.size) for (const x of [c, ...c.querySelectorAll('*')]) for (const k of [...x.classList]) if (!peerCls.has(k)) x.classList.remove(k);
        const a = c.matches('a') ? c : c.querySelector('a');
        a.setAttribute('href', it.href);
        a.setAttribute('data-pt-nav', it.key);
        const leaf = a.querySelector('[data-pt-label]') || (a.hasAttribute('data-pt-label') ? a : null) || [a, ...a.querySelectorAll('*')].filter((x) => x.children.length === 0 && x.textContent.trim()).pop();
        if (leaf) leaf.textContent = it.title;
        after.after(c);
        after = c;
        for (const s of behind) { const k = s.cloneNode(true); after.after(k); after = k; }
      }
    }
  }
  // A page made from another project's page: the highlight (classes only that entry has) moves to
  // the shown project's entry.
  if (pg.as) {
    for (const el of document.querySelectorAll('[data-pt-own]')) el.remove();
    for (const meA of document.querySelectorAll('a[data-pt-self]')) {
      const box = entry(meA).parentNode;
      const toA = box && [...box.querySelectorAll(`a[data-pt-nav="${pg.as}"]`)][0];
      if (!toA) continue;
      const peers = [...box.querySelectorAll('a[data-pt-nav]')].filter((x) => x !== toA);
      // On the link, and on the box it sits in (some builders mark that).
      for (const [me, to, ps] of [[meA, toA, peers], [entry(meA), entry(toA), peers.map(entry)]]) {
        const own = [...me.classList].filter((c) => ps.length && !ps.some((x) => x.classList.contains(c)));
        if (!own.length || me === to) continue;
        me.classList.remove(...own);
        to.classList.add(...own);
      }
    }
  }
  return stats;
}


// The lists in a template, as planning needs them: which item shows which work or project, and how
// the list was laid out.
export function readLists() {
  const roots = [document];
  for (let i = 0; i < roots.length; i++) for (const el of roots[i].querySelectorAll('*')) if (el.shadowRoot) roots.push(el.shadowRoot);
  // (at: where the list's first item comes in the page; one list may wrap others)
  const all = roots.flatMap((r) => [...r.querySelectorAll('[data-pt-item]')]);
  return roots.flatMap((r) => [...r.querySelectorAll('[data-pt-list]')]).map((parent) => {
    let layout = null;
    try { layout = JSON.parse(parent.getAttribute('data-pt-layout') || 'null'); } catch {}
    const items = [...parent.children].filter((c) => c.hasAttribute('data-pt-item'));
    return { id: parent.getAttribute('data-pt-list'), layout, at: items.length ? all.indexOf(items[0]) : -1, items: items.map((c) => ({ id: c.getAttribute('data-pt-item'), key: c.getAttribute('data-pt-key') || null })) };
  });
}

// The whole page as HTML, shadow DOM included.
export function serialize() {
  const roots = [document];
  for (let i = 0; i < roots.length; i++) for (const el of roots[i].querySelectorAll('*')) if (el.shadowRoot) roots.push(el.shadowRoot);
  const attrs = [...document.documentElement.attributes].map((a) => ` ${a.name}="${a.value.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"`).join('');
  return '<!doctype html>\n' + `<html${attrs}>` + document.documentElement.getHTML({ serializableShadowRoots: true, shadowRoots: roots.slice(1) }) + '</html>';
}
