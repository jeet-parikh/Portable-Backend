// What a page DOES, learnt by trying it: while the original is still alive in the browser (its
// own scripts running) every thing a visitor could press is pressed, and what that changed in the
// page is written down. The copy has none of the site's scripts; clone-runtime.js replays what
// was written down here.
//
//   pageLib   runs inside the page: watches the document, says what there is to press, and works
//             out how the page now differs from how it stood at the start ("the base").
//   explore   runs here: does the pressing (a real mouse, real keys), keeps count, and hands the
//             page what was learnt so serialise() in clone.mjs can save it with the copy.
//
// Order of things for one page: settle -> explore (the page is changed, again and again) -> put
// back exactly as it stood -> serialise. The base that is saved is the same document, node for
// node, that would have been saved without any of this.

import sharp from 'sharp';

// ---------- in the page, before its own scripts ----------
// Slow clocks (a slideshow's "next picture in five seconds") are made holdable: while the page is
// being tried out they are stopped, so nothing moves by itself between one press and the next;
// and to learn what such a clock does it is rung by hand instead of waited for. Until told to
// hold, every clock runs exactly as it would have.
export function timersLib() {
  if (window.__ptTimers) return;
  const st = (window.__ptTimers = { hold: false, live: new Map() });
  const native = { setInterval: window.setInterval, setTimeout: window.setTimeout, clearInterval: window.clearInterval, clearTimeout: window.clearTimeout };
  st.native = native;
  const wrap = (name, repeat) => function (fn, ms, ...args) {
    if (typeof fn !== 'function' || !(ms >= 700)) return native[name].call(window, fn, ms, ...args);
    const rec = { fn, ms, args, repeat };
    rec.id = native[name].call(window, () => { if (!repeat) st.live.delete(rec.id); if (st.hold) { st.live.set(rec.id, rec); rec.due = true; return; } fn.apply(window, args); }, ms);
    st.live.set(rec.id, rec);
    return rec.id;
  };
  window.setInterval = wrap('setInterval', true);
  window.setTimeout = wrap('setTimeout', false);
  window.clearInterval = function (id) { st.live.delete(id); return native.clearInterval.call(window, id); };
  window.clearTimeout = function (id) { st.live.delete(id); return native.clearTimeout.call(window, id); };
}

// ---------- in the page ----------
export function pageLib(cfg) {
  if (window.__ptx) return;
  const X = (window.__ptx = { last: 0, cur: 0, trig: [], linked: [], alias: {}, sheets: [] });
  const DANGER = /\b(buy|checkout|cart|purchase|pay|payment|order|delete|remove|log\s?out|sign\s?(out|in|up)|log\s?in|subscribe|unsubscribe|donate|add to|submit|send|download|share|print|register|book now)\b/i;
  const VOID = /^(area|base|br|col|embed|hr|img|input|link|meta|source|track|wbr)$/;
  // Nothing pressed here may leave the page, open a window or ask a question.
  try { window.open = () => null; window.alert = () => {}; window.confirm = () => false; window.prompt = () => null; window.print = () => {}; } catch {}
  addEventListener('submit', (e) => { e.preventDefault(); e.stopImmediatePropagation(); }, true);
  // A site that changes pages without asking the server does it through the address bar's history.
  // Asked to show another page, the history refuses (and the address is noted): the page stays.
  try {
    const path = (u) => new URL(u, location.href).pathname.replace(/\/+$/, '');
    for (const name of ['pushState', 'replaceState']) {
      const real = history[name];
      history[name] = function (state, title, url) {
        if (url != null && X.guard && path(url) !== path(location.href)) { X.navTo = new URL(url, location.href).href; throw new DOMException('not while the page is being copied', 'SecurityError'); }
        return real.apply(this, arguments);
      };
    }
    // The browser's own word on every change of page (a link, a script, a page it had ready in
    // advance): any that would replace this document is refused and its address noted.
    window.navigation?.addEventListener('navigate', (e) => {
      if (!X.guard || !e.cancelable || (e.destination.sameDocument && path(e.destination.url) === path(location.href))) return;
      X.navTo = e.destination.url; e.preventDefault();
    });
  } catch {}
  X.guard = true;

  const hash = (s) => { let a = 0x811c9dc5, b = 5381; for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = Math.imul(a ^ c, 16777619) >>> 0; b = (Math.imul(b, 33) + c) >>> 0; } return a.toString(36) + b.toString(36); };
  const up = (n) => n.parentNode || n.host || null;
  const inside = (n, el) => { for (; n; n = n.assignedSlot || up(n)) if (n === el) return true; return false; };
  const deep = (root, out = []) => { for (const el of root.querySelectorAll('*')) { out.push(el); if (el.shadowRoot) deep(el.shadowRoot, out); } return out; };
  const under = (el) => { const out = [el]; if (el.shadowRoot) deep(el.shadowRoot, out); return deep(el, out); };
  const shadows = (el, out = []) => { if (el.shadowRoot) { out.push(el.shadowRoot); for (const c of el.shadowRoot.children) shadows(c, out); } for (const c of el.children) shadows(c, out); return out; };
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const escA = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  const abs = (u) => { try { return new URL(u, location.href).href; } catch { return u; } };

  // ----- the base, and a watch on everything that happens to it -----
  const base = new WeakSet(), kids0 = new Map(), attr0 = new Map(), text0 = new Map();
  const dAttr = new Map(), dKids = new Set();
  const first = new WeakMap(), later = new WeakSet(); // added elements: how they looked when first seen; changed again in a later turn
  const ignore = new WeakSet(); // elements a script rewrites all the time (a ticker, a clock)
  let steps = new Map(), batch = 0, hot = null;
  const OPTS = { subtree: true, childList: true, attributes: true, attributeOldValue: true, characterData: true, characterDataOldValue: true };
  const fresh = (a) => {
    const all = under(a);
    for (const el of all.slice(0, 400)) if (!first.has(el)) first.set(el, { b: batch, c: el.getAttribute('class'), s: el.getAttribute('style') });
    for (const el of all) if (el.shadowRoot) mo.observe(el.shadowRoot, OPTS);
  };
  const take = (recs) => {
    if (!recs.length) return;
    batch++;
    let real = false;
    for (const r of recs) {
      const t = r.target;
      if (ignore.has(t)) continue;
      if (hot) hot.set(t, (hot.get(t) || 0) + 1);
      if (r.type === 'attributes') {
        const n = r.attributeName;
        // Housekeeping no visitor sees (focus order, made-up ids): not part of how the page stands.
        if (n.startsWith('data-pt-') || n === 'tabindex' || n === 'id' || n === 'aria-activedescendant' || n === 'data-focus-visible-added') continue;
        real = true;
        if (base.has(t)) {
          let m = attr0.get(t); if (!m) attr0.set(t, (m = new Map()));
          if (!m.has(n)) m.set(n, r.oldValue);
          let d = dAttr.get(t); if (!d) dAttr.set(t, (d = new Set()));
          d.add(n);
          if (n === 'class' || n === 'style') { let s = steps.get(t); if (!s) steps.set(t, (s = {})); (s[n] = s[n] || []).push([batch, r.oldValue]); }
        } else if ((n === 'class' || n === 'style') && first.has(t) && first.get(t).b !== batch) later.add(t);
      } else if (r.type === 'childList') {
        real = true;
        if (base.has(t)) dKids.add(t);
        for (const a of r.addedNodes) if (a.nodeType === 1 && !base.has(a)) fresh(a);
      } else {
        real = true;
        if (base.has(t)) { if (!text0.has(t)) text0.set(t, r.oldValue); const p = t.parentNode; if (p && base.has(p)) dKids.add(p); }
      }
    }
    if (real) X.last = performance.now();
  };
  const mo = new MutationObserver(take);
  const snap = (root) => {
    base.add(root);
    if (root.childNodes.length) kids0.set(root, [...root.childNodes]);
    mo.observe(root, OPTS);
    const w = document.createTreeWalker(root, 5);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      base.add(n);
      if (n.nodeType === 1) { if (n.childNodes.length) kids0.set(n, [...n.childNodes]); if (n.shadowRoot) snap(n.shadowRoot); }
    }
  };
  snap(document);
  const media = () => [...document.querySelectorAll('video, audio')];
  const playing0 = new Set(media().filter((v) => !v.paused));
  const url0 = location.search + location.hash;

  // ----- names for the nodes that take part -----
  // Part of the base: a short running number. Added later: a name made from where it sits, so the
  // "close" of one opened picture and the "close" of the next carry the same name.
  const ids = new WeakMap(), byId = new Map(), trigNo = new Map();
  let seq = 0;
  // A site that rebuilds a piece of the page puts a new node, alike to the letter, where a base one
  // was. Such a twin stands in for the base node: it carries its name, and is not a change at all.
  const twin = new WeakMap(), live = new WeakMap();
  const sig = (n) => { const c = n.cloneNode(true); for (const e of [c, ...c.querySelectorAll('*')]) { const A = [...e.attributes].map((a) => [a.name, a.name === 'style' ? e.style.cssText : a.value]).sort((x, y) => (x[0] < y[0] ? -1 : 1)); for (const [k] of A) e.removeAttribute(k); for (const [k, v] of A) if (!k.startsWith('data-pt-')) e.setAttribute(k, v); } return c.outerHTML; };
  const pair = (n, r) => {
    const A = [n, ...n.querySelectorAll('*')], B = [r, ...r.querySelectorAll('*')];
    if (A.length !== B.length) return;
    A.forEach((x, i) => { twin.set(x, B[i]); live.set(B[i], x); const t = trigNo.get(B[i]); if (t != null) { X.trig[t] = x; trigNo.set(x, t); } if (ids.has(B[i])) x.setAttribute('data-pt-id', ids.get(B[i])); });
  };
  const idOf = (el) => {
    if (el.nodeType === 11) return idOf(el.host) + '^';
    let id = ids.get(el);
    if (id) return id;
    const tw = twin.get(el);
    if (tw) { id = idOf(tw); el.setAttribute('data-pt-id', id); return id; }
    if (base.has(el)) id = 'a' + (seq++).toString(36);
    else {
      let s = '', n = el;
      while (n && !base.has(n)) {
        if (n.nodeType === 11) { s = '^' + s; n = n.host; continue; }
        const p = n.parentNode;
        if (!p) break;
        s = '/' + (base.has(p) ? [...p.children].filter((c) => !base.has(c)) : [...p.children]).indexOf(n) + s;
        n = p;
      }
      id = 'x' + hash((n && base.has(n) ? idOf(n) : '') + s).slice(0, 6);
    }
    ids.set(el, id); byId.set(id, el);
    el.setAttribute('data-pt-id', id);
    return id;
  };
  X.idOf = idOf;
  // The trigger number of whatever now carries a name (a rebuilt overlay's "close" is a new node with the old name).
  X.at = (id) => {
    let el = find(id);
    // A rebuilt piece: its nodes are new and not yet named; name them (by where they sit) until this one turns up.
    if (!el?.isConnected && id[0] === 'x') { el = null; for (const p of dKids) { if (el || !p.isConnected) continue; for (const c of p.childNodes) if (!el && c.nodeType === 1 && !base.has(c)) el = under(c).find((n) => idOf(n) === id) || null; } }
    if (!el?.isConnected) return null;
    let i = trigNo.get(el);
    if (i == null) { i = X.trig.length; X.trig.push(el); trigNo.set(el, i); }
    return i;
  };
  // Links written as "#name" that turned out to lead to the page /name: the same holds for the rest of their kind.
  X.hashLinks = (members, seen) => {
    const slug = (u) => decodeURIComponent(new URL(u, location.href).pathname).replace(/^\/+|\/+$/g, '').toLowerCase();
    const own = (i) => { const h = X.trig[i]?.getAttribute('href') || ''; return h[0] === '#' && h.length > 1 ? h.slice(1).toLowerCase() : null; };
    if (seen.length < 2 || !seen.every(([i, dest]) => own(i) && own(i) === slug(dest))) return null;
    const got = new Set(seen.map((x) => x[0])), out = [];
    for (const i of members) { if (got.has(i) || !own(i)) continue; const href = new URL('/' + X.trig[i].getAttribute('href').slice(1), location.href).href; X.linked.push([i, href]); out.push(href); }
    return out;
  };
  // Things of a kind that lead to pages named by something else on the page: a thumbnail carries an
  // id, a slide elsewhere carries the same id and the page's name (Squarespace's data-slide-id and
  // data-slide-url). Learnt from one that was pressed; holds for the rest of the kind.
  X.keyLinks = (members, seen) => {
    const segOf = (u) => { try { return decodeURIComponent(new URL(u, location.href).pathname).replace(/\/+$/, '').split('/').pop(); } catch { return ''; } };
    const attrs = (el) => { const out = []; for (const n of under(el).slice(0, 30)) if (n.attributes) for (const a of n.attributes) if (a.value.length >= 4 && !/^(class|style|src|srcset|alt|title|data-pt-|aria-)/.test(a.name)) out.push([a.name, a.value]); return out; };
    const all = deep(document);
    let rule = null;
    for (const [i, dest] of seen) {
      const el = X.trig[i], slug = segOf(dest);
      if (!el || slug.length < 3) continue;
      const mine = attrs(el);
      for (const E of all) {
        if (rule || inside(E, el)) continue;
        const named = [...E.attributes].find((a) => a.value === slug && a.name !== 'href');
        if (!named) continue;
        for (const [n, v] of mine) { const b = [...E.attributes].find((x) => x.value === v && x.name !== named.name); if (b) { rule = { n, key: b.name, slug: named.name, tag: E.localName, base: dest }; break; } }
      }
      if (rule) break;
    }
    if (!rule) return X.nthLinks(members, seen, all, segOf);
    const hrefFor = (el) => { const v = el && attrs(el).find(([n]) => n === rule.n)?.[1]; if (!v) return null; const E = all.find((x) => x.localName === rule.tag && x.getAttribute(rule.key) === v); const sl = E?.getAttribute(rule.slug); if (!sl) return null; const u = new URL(rule.base); u.pathname = u.pathname.replace(/\/+$/, '').replace(/[^/]*$/, encodeURIComponent(sl)); return u.href; };
    if (!seen.every(([i, dest]) => { const h = hrefFor(X.trig[i]); return h && segOf(h) === segOf(dest); })) return null;
    const got = new Set(seen.map((x) => x[0])), out = [];
    for (const i of members) { if (got.has(i)) continue; const h = hrefFor(X.trig[i]); if (h) { X.linked.push([i, h]); out.push(h); } }
    return out;
  };
  // A row of plain numbers (1 2 3 …) under a slideshow, each leading to the page of one slide: the
  // k-th of the row goes where the k-th slide that names a page does, as far as the presses tried show.
  X.nthLinks = (members, seen, all, segOf) => {
    const pos = (el) => { const p = el?.parentElement; if (!p) return -1; return [...p.children].filter((c) => c.tagName === el.tagName).indexOf(el); };
    const row = (el) => [...(el.parentElement?.children || [])].filter((c) => c.tagName === el.tagName);
    if (!seen.length) return null;
    const [i0, d0] = seen[0], el0 = X.trig[i0], slug = segOf(d0);
    if (!el0 || slug.length < 3) return null;
    const n = row(el0).length;
    if (n < 3 || (seen.length < 2 && pos(el0) === 0)) return null; // one press tells little; the first of a row tells nothing of the order
    for (const E of all) {
      const a = [...(E.attributes || [])].find((x) => x.value === slug && x.name !== 'href');
      if (!a) continue;
      const L = all.filter((x) => x.localName === E.localName && x.getAttribute?.(a.name));
      if (L.length !== n) continue;
      if (!seen.every(([i, d]) => { const el = X.trig[i]; return el && el.parentElement === el0.parentElement && L[pos(el)]?.getAttribute(a.name) === segOf(d); })) continue;
      const got = new Set(seen.map((x) => x[0])), out = [];
      for (const el of row(el0)) {
        const i = X.trig.indexOf(el);
        if (i < 0 || got.has(i) || X.linked.some((x) => x[0] === i)) continue;
        const u = new URL(d0); u.pathname = u.pathname.replace(/\/+$/, '').replace(/[^/]*$/, encodeURIComponent(L[pos(el)].getAttribute(a.name)));
        X.linked.push([i, u.href]); out.push(u.href);
      }
      return out;
    }
    return null;
  };
  // Boxes wider than they show, that the page's script may scroll sideways when the wheel turns.
  X.wide = () => {
    const out = [];
    for (const el of deep(document)) {
      if (out.length >= 4) break;
      if (el.nodeType !== 1 || el.scrollWidth <= el.clientWidth + 40 || el.clientWidth < innerWidth * 0.4 || el.clientHeight < 80) continue;
      if (!/auto|scroll|hidden/.test(getComputedStyle(el).overflowX)) continue;
      const r = el.getBoundingClientRect();
      if (r.bottom < 0 || r.top > innerHeight * 3) continue;
      let i = trigNo.get(el); if (i == null) { i = X.trig.length; X.trig.push(el); trigNo.set(el, i); }
      out.push(i);
    }
    return out;
  };
  X.lefts = (list) => list.map((i) => X.trig[i]?.scrollLeft || 0);
  // Did what resting the mouse changed (state h, from f) go away again in state a?
  X.clean = (h, f, a) => { const H = states[canon(h)].d, Fd = states[canon(f)].d, A = states[canon(a)].d; return Object.keys(H).every((k) => H[k] === Fd[k] || A[k] === Fd[k]); };
  const find = (id) => {
    const el = byId.get(id);
    if (el?.isConnected) return el;
    const l = el && live.get(el);
    if (l?.isConnected) return l;
    return deep(document).find((e) => e.getAttribute('data-pt-id') === id) || el || null;
  };

  // ----- a node as text -----
  const sheetNo = (s) => { let i = X.sheets.indexOf(s); if (i < 0) i = X.sheets.push(s) - 1; return i; };
  // Facts the text of a node does not carry, noted on it before it is written out.
  const mark = (el) => {
    for (const n of under(el)) {
      if (n.tagName === 'IMG' || n.tagName === 'VIDEO') { const c = n.currentSrc; if (c && !c.startsWith('blob:') && !c.startsWith('data:')) n.setAttribute('data-pt-cur', c); }
      if ((n.tagName === 'VIDEO' || n.tagName === 'AUDIO') && !n.paused) n.setAttribute('data-pt-play', '');
      const f = first.get(n);
      if (f && later.has(n)) {
        if ((f.c ?? '') !== (n.getAttribute('class') ?? '')) n.setAttribute('data-pt-c0', f.c ?? '');
        if ((f.s ?? '') !== (n.getAttribute('style') ?? '')) n.setAttribute('data-pt-s0', f.s ?? '');
      }
      if (n.shadowRoot?.adoptedStyleSheets?.length) n.setAttribute('data-pt-adopt', n.shadowRoot.adoptedStyleSheets.map(sheetNo).join(' '));
    }
  };
  const outer = (n) => {
    if (n.nodeType === 3) return esc(n.data);
    if (n.nodeType !== 1 || /^(SCRIPT|NOSCRIPT)$/.test(n.tagName)) return '';
    mark(n);
    const name = n.localName;
    const attrs = [...n.attributes].map((a) => ` ${a.name}="${escA(a.value)}"`).join('');
    if (VOID.test(name)) return `<${name}${attrs}>`;
    return `<${name}${attrs}>${n.getHTML ? n.getHTML({ serializableShadowRoots: true, shadowRoots: shadows(n) }) : n.innerHTML}</${name}>`;
  };

  // ----- how the page differs from the base, as a flat list of keyed changes -----
  //   c|id|name   a class name is on (1) or off (0)        s|id|prop   an inline style property (null: taken off)
  //   a|id|attr   any other attribute (null: taken off)    t|id|k      the k-th run of words directly inside
  //   r|id        taken out of the page                    m|id        moved: "parent|before"
  //   f|parent|before   new nodes put in (as text)         p|id        a film or sound started (1) or stopped (0)
  //   u           the address changed (?query#hash)
  const vol = new Set(); // keys that change by scrolling, or with nobody touching: not part of any state
  const scratch = document.createElement('i');
  const styleMap = (text) => { scratch.setAttribute('style', text || ''); const o = {}; for (const p of scratch.style) o[p] = scratch.style.getPropertyValue(p) + (scratch.style.getPropertyPriority(p) ? ' !important' : ''); return o; };
  const cssAbs = (v) => v.replace(/url\(\s*(['"]?)([^'")]*)\1\s*\)/g, (m, q, u) => (!u || /^(data:|blob:|#|about:)/i.test(u) ? m : `url(${abs(u.trim()).replace(/[\s()'"]/g, encodeURIComponent)})`));
  const lis = (a) => { // which places of `a` form its longest rising run (-1 never counts)
    const best = [], prev = new Array(a.length).fill(-1);
    let end = -1;
    if (a.length > 600) { const keep = new Set(); let hi = -1; a.forEach((v, i) => { if (v > hi) { hi = v; keep.add(i); } }); return keep; }
    for (let i = 0; i < a.length; i++) {
      if (a[i] < 0) { best[i] = 0; continue; }
      best[i] = 1;
      for (let j = 0; j < i; j++) if (a[j] >= 0 && a[j] < a[i] && best[j] + 1 > best[i]) { best[i] = best[j] + 1; prev[i] = j; }
      if (end < 0 || best[i] > best[end]) end = i;
    }
    const keep = new Set();
    for (let i = end; i >= 0; i = prev[i]) keep.add(i);
    return keep;
  };
  const told = (X.told = {});
  const delta = () => {
    take(mo.takeRecords());
    const d = {};
    let twins = false;
    const put = (k, v) => { if (!vol.has(k)) d[k] = v; };
    for (const [el, names] of dAttr) {
      if (!el.isConnected) continue;
      const m = attr0.get(el);
      for (const n of names) {
        const was = m.get(n), now = el.getAttribute(n);
        if (was === now) continue;
        if (n === 'class') {
          const A = new Set((was || '').split(/\s+/).filter(Boolean)), B = new Set((now || '').split(/\s+/).filter(Boolean));
          for (const c of B) if (!A.has(c)) put(`c|${idOf(el)}|${c}`, 1);
          for (const c of A) if (!B.has(c)) put(`c|${idOf(el)}|${c}`, 0);
        } else if (n === 'style') {
          const A = styleMap(was), B = styleMap(now);
          for (const p in B) if (A[p] !== B[p]) put(`s|${idOf(el)}|${p}`, cssAbs(B[p]));
          for (const p in A) if (!(p in B)) put(`s|${idOf(el)}|${p}`, null);
        } else put(`a|${idOf(el)}|${n}`, now);
      }
    }
    for (const p of dKids) {
      if (p === document || !p.isConnected) continue;
      const L0 = kids0.get(p) || [], L1 = [...p.childNodes];
      const in0 = new Set(L0), in1 = new Set(L1);
      let pid = null;
      const P = () => pid ?? (pid = idOf(p));
      const gone = L0.filter((n) => n.nodeType === 1 && !in1.has(n) && !n.isConnected), stand = new Map();
      if (gone.length) { const sg = new Map(); for (const n of L1) { if (n.nodeType !== 1 || base.has(n) || !gone.length) continue; const s = sig(n), k = gone.findIndex((g) => { if (!sg.has(g)) sg.set(g, sig(g)); return sg.get(g) === s; }); if (k >= 0) { const r = gone.splice(k, 1)[0]; stand.set(n, r); in1.add(r); if (twin.get(n) !== r) pair(n, r); twins = true; } } }
      for (const n of L0) if (n.nodeType === 1 && !in1.has(n) && !(n.isConnected && base.has(up(n)))) put('r|' + idOf(n), 1);
      // Children still in their old order stay put; the rest count as moved.
      const idx = new Map(L0.map((n, i) => [n, i]));
      const here = L1.filter((n) => n.nodeType === 1 && base.has(n));
      const stay = lis(here.map((n) => (in0.has(n) ? idx.get(n) : -1)));
      const fixed = new Set(here.filter((n, i) => stay.has(i)));
      const before = (i) => { for (let j = i; j < L1.length; j++) if (fixed.has(L1[j]) || stand.has(L1[j])) return idOf(L1[j]); return ''; };
      let run = '';
      for (let i = 0; i <= L1.length; i++) {
        const n = L1[i];
        if (n && !base.has(n) && !stand.has(n)) { run += outer(n); continue; }
        if (run.trim()) { let k = `f|${P()}|${before(i)}`; for (let q = 2; k in d; q++) k = `f|${P()}|${before(i)}|${q}`; put(k, run); }
        run = '';
        if (n && n.nodeType === 1 && !fixed.has(n) && !stand.has(n)) put('m|' + idOf(n), P() + '|' + before(i + 1));
      }
      // Words directly inside, run by run (a run: text nodes side by side).
      for (let i = 0, k = 0; i < L0.length;) {
        if (L0[i].nodeType !== 3) { i++; continue; }
        let was = '', now = '';
        for (; i < L0.length && L0[i].nodeType === 3; i++) { const t = L0[i]; was += text0.has(t) ? text0.get(t) : t.data; if (in1.has(t)) now += t.data; }
        if (!was) continue;
        if (was !== now) { const key = `t|${P()}|${k}`; put(key, now); told[key] = was; }
        k++;
      }
    }
    for (const v of media()) { if (!base.has(v)) continue; const on = !v.paused; if (on !== playing0.has(v)) put('p|' + idOf(v), on ? 1 : 0); }
    const u = location.search + location.hash;
    if (u !== url0) put('u', u || '?');
    if (!Object.keys(d).length && !twins) { dAttr.clear(); dKids.clear(); }
    return d;
  };

  // ----- states: each distinct way the page has been seen to stand -----
  const noId = (html) => html.replace(/ data-pt-id="[^"]*"/g, '');
  // A picture that loaded along the way stays loaded: written down with the state it came in, but
  // not part of telling one state from another (or nothing would ever be "back as it was").
  const sticky = new Set();
  const lazyKey = (k) => { const [t, , n] = k.split('|'); return (t === 'a' && /^(src|srcset|sizes|loading|data-loaded|data-load|data-ll-status|data-was-processed|data-image-loaded)$/.test(n)) || (t === 'c' && /lazy|loaded|loading|ls-is-cached|is-cached/i.test(n)); };
  X.stick = (from, to) => {
    const A = states[canon(from)].d, B = states[canon(to)].d, ks = Object.keys(B).filter((k) => B[k] !== A[k]);
    if (!ks.length || Object.keys(A).some((k) => !(k in B)) || !ks.every(lazyKey)) return null;
    for (const k of ks) sticky.add(k);
    rehash();
    return X.now();
  };
  const hashOf = (d) => { const ks = Object.keys(d).filter((k) => !sticky.has(k)).sort(); return ks.length ? hash(ks.map((k) => k + '=' + (k[0] === 'f' ? noId(d[k]) : d[k])).join('\n')) : ''; };
  const states = (X.states = [{ d: {}, h: '' }]);
  let byHash = new Map([['', 0]]);
  const canon = (s) => { while (X.alias[s] != null) s = X.alias[s]; return s; };
  const mids = () => { // a class or style that stood for a turn before the final one: replayed in two steps so fades run
    const out = [];
    for (const [el, s] of steps) for (const n of ['class', 'style']) {
      const e = s[n]; if (!e || !el.isConnected) continue;
      const next = e.find((x) => x[0] > e[0][0]);
      if (next && next[1] !== el.getAttribute(n) && next[1] !== attr0.get(el)?.get(n) && el.getAttribute(n) !== attr0.get(el)?.get(n)) out.push([idOf(el), n, next[1] ?? '']);
    }
    return out;
  };
  // (debugging) how two states differ
  X.diffKeys = (a, b) => { const A = states[canon(a)]?.d || {}, B = states[canon(b)]?.d || {}; const at = (x, y) => { x = noId(String(x)); y = noId(String(y)); let i = 0; while (i < x.length && x[i] === y[i]) i++; return Math.max(0, i - 30); }; return [...new Set([...Object.keys(A), ...Object.keys(B)])].filter((k) => A[k] !== B[k]).map((k) => { const i = at(A[k], B[k]); return k + "=" + noId(String(A[k])).slice(i, i + 120) + " >>> " + noId(String(B[k])).slice(i, i + 120); }).slice(0, 12); };
  X.now = () => {
    const d = delta(), h = hashOf(d);
    let s = byHash.get(h), isNew = false;
    if (s == null) { s = states.length; states.push({ d, h, mid: mids() }); byHash.set(h, s); isNew = true; } else if (s) states[s].d = d;
    X.cur = s;
    const nav = X.navTo || null; X.navTo = null;
    return { s, isNew, nav, n: Object.keys(d).length, adds: Object.keys(d).filter((k) => k[0] === 'f').length, url: location.href, dy: Y() - (X.y0 || 0), y: Y(), box: sc() ? idOf(sc()) : null, alias: X.alias };
  };
  // How far down the page stands: of the window, or of the box inside it that does the scrolling.
  const sc = () => { const b = window.__ptScroll?.box; return b?.isConnected ? b : null; };
  const Y = () => (sc() ? sc().scrollTop : scrollY);
  X.begin = () => { take(mo.takeRecords()); steps = new Map(); X.y0 = Y(); };
  // Wait until the page has stopped changing (and what is fading has faded).
  X.settle = (quiet = 350, cap = 2500) => new Promise((done) => {
    const t0 = performance.now();
    const tick = () => {
      take(mo.takeRecords());
      const t = performance.now();
      if (t - t0 > cap) return done();
      if (t - X.last < quiet || t - t0 < quiet * 0.6) return setTimeout(tick, 40);
      let busy = false;
      try { busy = document.getAnimations().some((a) => { if (a.playState !== 'running') return false; const c = a.effect?.getComputedTiming(); return c && isFinite(c.endTime) && c.endTime < 3000; }); } catch {}
      busy ? setTimeout(tick, 50) : done();
    };
    setTimeout(tick, 40);
  });
  X.arrive = async (quiet, cap) => { await X.settle(quiet, cap); return X.now(); };
  const rehash = () => {
    byHash = new Map();
    states.forEach((st, i) => { for (const k of Object.keys(st.d)) if (vol.has(k)) delete st.d[k]; st.h = hashOf(st.d); if (X.alias[i] != null) return; if (byHash.has(st.h)) X.alias[i] = byHash.get(st.h); else byHash.set(st.h, i); });
  };
  // The page is not as it was left, and nothing was pressed. After a scroll, or from the base, what
  // differs is something that moves by itself: left out from now on. Otherwise it is the tail end of
  // the last press arriving late, and belongs to the state that press led to.
  const drifted = new Map(), autoKeys = new Set();
  X.absorb = (from, scrolled) => {
    const a = states[from].d, b = delta();
    const ks = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k]);
    if (!ks.length) return X.now();
    const shape = (d) => Object.keys(d).filter((k) => 'frm'.includes(k[0])).sort().join(' ');
    if (shape(a) !== shape(b)) return { ...X.now(), moved: true };
    let late = !!from && !scrolled;
    if (!scrolled) for (const k of ks) { const n = (drifted.get(k) || 0) + 1; drifted.set(k, n); if (n > 1 || !from) { late = false; if (k[0] !== 'f') autoKeys.add(k); } }
    if (late) { states[from].d = b; states[from].h = hashOf(b); byHash.set(states[from].h, from); return X.now(); }
    if (ks.some((k) => k[0] === 'f')) return { ...X.now(), moved: true };
    for (const k of ks) if (scrolled || autoKeys.has(k) || !from) vol.add(k);
    rehash();
    return { ...X.now(), auto: autoKeys.size };
  };
  // What was set aside as moving by itself is looked at again, to record its round.
  X.unvol = () => { for (const k of autoKeys) vol.delete(k); return X.now(); };
  X.revol = () => { for (const k of autoKeys) vol.add(k); rehash(); return X.now(); };

  // ----- things that move by themselves -----
  X.watch = async (ms) => {
    hot = new Map();
    const b0 = batch;
    await new Promise((r) => setTimeout(r, ms));
    take(mo.takeRecords());
    // Rewritten many times a second: an animation run by script. Not something to replay; not to be waited for.
    for (const [el, n] of hot) if (n >= ms / 90) ignore.add(el);
    const busy = [...hot.values()].some((n) => n >= ms / 90);
    hot = null;
    if (busy) { for (const el of dAttr.keys()) if (ignore.has(el)) dAttr.delete(el); }
    return { moved: batch > b0, busy };
  };
  // One round of it: each way the page stands, and how long it stands so.
  X.cycle = async (cap) => {
    const t0 = performance.now(), seq = [[t0, X.now().s]];
    let seen = X.last;
    while (performance.now() - t0 < cap) {
      await new Promise((r) => setTimeout(r, 80));
      take(mo.takeRecords());
      if (X.last === seen || performance.now() - X.last < 200) continue;
      seen = X.last;
      const s = X.now().s;
      if (s === seq[seq.length - 1][1]) continue;
      seq.push([performance.now(), s]);
      if (s === seq[0][1] || seq.length > 24) break;
    }
    return seq.slice(1).map(([t, s], i) => [seq[i][1], Math.round(t - seq[i][0]), s]);
  };
  // A round of states that follow one another by themselves (a slideshow), and a press seen to take
  // one of them to another: the same press takes each of them the same number of steps along.
  X.chainRules = (chain, T) => {
    const n = chain.length, keys = [...new Set(chain.flatMap((s) => Object.keys(states[canon(s)].d)))].sort();
    const sig = (s) => { const d = states[canon(s)].d; return keys.map((k) => k + '=' + d[k]).join('\n'); };
    const where = new Map(chain.map((s, i) => [sig(s), i])), rule = new Map(), out = [];
    for (const t of T) {
      if (/^(timer|enter|leave)$/.test(t[1])) continue;
      const i = where.get(sig(t[0])), j = where.get(sig(t[3]));
      if (i == null || j == null || i === j) continue;
      const k = t[1] + '|' + t[2], d = (((j - i) % n) + n) % n;
      rule.set(k, rule.has(k) && rule.get(k) !== d ? -1 : d);
    }
    for (const [k, d] of rule) if (d > 0) { const at = k.indexOf('|'), id = k.slice(at + 1); for (let i = 0; i < n; i++) out.push([chain[i], k.slice(0, at), id === '0' ? 0 : id, chain[(i + d) % n], { syn: 1 }]); }
    return out;
  };
  // The page's slow clocks (see timersLib): stop them all; ring them by hand.
  X.hold = () => { const t = window.__ptTimers; if (t) t.hold = true; return t ? t.live.size : -1; };
  X.ring = () => {
    const t = window.__ptTimers;
    if (!t) return 0;
    let ms = 0;
    for (const rec of [...t.live.values()]) {
      if (rec.ms > 60000) continue;
      if (!rec.repeat) { t.native.clearTimeout.call(window, rec.id); t.live.delete(rec.id); }
      try { rec.fn.apply(window, rec.args); ms = ms ? Math.min(ms, rec.ms) : rec.ms; } catch {}
    }
    return ms;
  };

  // ----- what there is to press -----
  const IMGFILE = /\.(jpe?g|png|gif|webp|avif|svg)(\?|#|$)/i;
  // Cursors that say "press here": a hand, a magnifier, or an arrow to the side (the halves of a slideshow).
  const PRESSY = /^(pointer|zoom-in|zoom-out|[nsew]-resize|ew-resize|ns-resize)$/;
  const realHref = (h) => h != null && h !== '' && h[0] !== '#' && !/^javascript:/i.test(h);
  const toggleish = (el) => el.hasAttribute('aria-expanded') || el.hasAttribute('aria-haspopup') || el.hasAttribute('data-folder-id') || el.getAttribute('role') === 'button' || /toggle|folder|dropdown|accordion|lightbox|zoom|expand|collapse|modal|popup|burger/i.test(el.getAttribute('class') || '');
  const kindOf = (el, why) => {
    const cls = (el.getAttribute('class') || '').split(/\s+/).filter(Boolean).map((c) => c.replace(/\d+/g, '#')).sort().join('.');
    const p = up(el), pe = p && (p.nodeType === 11 ? p.host : p);
    return `${why[0]}:${el.localName}.${cls}<${pe ? pe.localName + '.' + String(pe.classList?.[0] || '').replace(/\d+/g, '#') : ''}`;
  };
  X.triggers = (hover) => {
    const vw = innerWidth, found = [];
    let unsafe = 0;
    const test = (el) => {
      const tag = el.tagName;
      if (/^(HTML|BODY|HEAD|SCRIPT|STYLE|LINK|META|IFRAME|INPUT|SELECT|TEXTAREA|LABEL|OPTION|FORM|VIDEO|AUDIO|OBJECT|EMBED|TEMPLATE|SLOT|BR)$/.test(tag)) return;
      let why = '';
      const href = el.getAttribute('href');
      if (hover) { if (tag === 'A' || tag === 'IMG' || tag === 'FIGURE' || tag === 'LI' || tag === 'BUTTON' || tag === 'H1' || tag === 'H2' || tag === 'H3' || tag === 'SPAN' && el.children.length === 0 && up(el)?.tagName === 'P' || (tag.includes('-') && el.hasAttribute('href')) || (el.children.length < 8 && PRESSY.test(getComputedStyle(el).cursor) && !PRESSY.test(getComputedStyle(up(el)?.nodeType === 1 ? up(el) : document.body).cursor))) why = 'hover'; else return; }
      else if (tag === 'A') { if (!realHref(href)) { if (href && href.length > 1 && document.getElementById(href.slice(1))) return; why = 'a'; } else if (IMGFILE.test(href)) why = 'apic'; else if (toggleish(el)) why = 'atoggle'; else return; }
      else if (tag === 'BUTTON' || tag === 'SUMMARY') why = 'button';
      else if (el.getAttribute('role') === 'button' || el.hasAttribute('aria-expanded') || el.hasAttribute('aria-haspopup')) why = 'role';
      else {
        const cur = getComputedStyle(el).cursor;
        if (PRESSY.test(cur)) { const p = up(el), pe = p && (p.nodeType === 11 ? p.host : p); if (pe && pe.nodeType === 1 && getComputedStyle(pe).cursor === cur) return; why = 'cursor'; }
        else if (tag === 'IMG') why = 'pic';
        else return;
      }
      const r = el.getBoundingClientRect();
      if (r.width < 8 || r.height < 8 || r.right < 2 || r.left > vw - 2) return;
      if (why === 'pic' && (r.width < 80 || r.height < 80)) return;
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.pointerEvents === 'none' || cs.display === 'none') return;
      if (!hover) {
        // Inside a real link the link is what gets pressed, and that is a page, not a state.
        for (let n = why === 'apic' || why === 'atoggle' ? up(el) : el; n; n = up(n)) if (n.nodeType === 1 && n !== el && realHref(n.getAttribute('href')) && (n.tagName === 'A' || n.hasAttribute('data-pt-link') || n.tagName.includes('-'))) return;
        if (tag !== 'A' && realHref(href) && tag.includes('-')) return;
        if (tag === 'BUTTON' && (el.type === 'submit' && el.form || el.closest('form') && el.getAttribute('type') !== 'button')) return;
        if (el.isContentEditable) return;
        const words = [(el.innerText || el.textContent || '').slice(0, 60), el.getAttribute('aria-label'), el.getAttribute('title'), el.id, why === 'cursor' || why === 'pic' ? '' : el.getAttribute('class')].filter(Boolean).join(' ');
        if (DANGER.test(words.replace(/[-_]/g, ' '))) { unsafe++; return; }
      }
      found.push({ el, why, r });
    };
    const walk = (root) => { for (const el of root.querySelectorAll('*')) { test(el); if (el.shadowRoot) walk(el.shadowRoot); } };
    walk(document);
    // Of things nested in one another the outermost is the one a visitor presses; unless it holds
    // several pressable things of its own (a whole overlay), when it only counts where it is bare.
    const set = new Map(found.map((f) => [f.el, f]));
    for (const f of found) { for (let n = up(f.el); n; n = up(n)) if (set.has(n)) { f.outer = set.get(n); (f.outer.inner = f.outer.inner || []).push(f); break; } }
    const out = [];
    const emit = (f, self) => {
      let i = trigNo.get(f.el);
      if (i == null) { i = X.trig.length; X.trig.push(f.el); trigNo.set(f.el, i); }
      out.push({ i, kind: (self ? '@' : '') + kindOf(f.el, f.why), why: f.why, self: !!self, w: Math.round(f.r.width), h: Math.round(f.r.height), top: Math.round(f.r.top + scrollY), txt: (f.el.innerText || f.el.getAttribute('aria-label') || f.el.getAttribute('alt') || '').replace(/\s+/g, ' ').trim().slice(0, 30), added: !base.has(f.el) });
    };
    const visit = (f) => {
      const inner = f.inner || [];
      const soft = f.why === 'cursor' || f.why === 'pic' || f.why === 'hover';
      // For the mouse, a small thing holding a few others (a menu item with its link and arrow) is rested on as a whole.
      if (hover && inner.length && inner.length <= 3 && f.r.width * f.r.height < innerWidth * innerHeight * 0.1) emit(f, false);
      else if (inner.length && soft && (inner.length >= 2 || f.r.width * f.r.height > innerWidth * innerHeight * 0.5)) { if (!hover) emit(f, true); inner.forEach(visit); } else emit(f, false);
    };
    for (const f of found) if (!f.outer) visit(f);
    return { list: out, unsafe };
  };
  // Something put over the whole page (the sheet behind an opened picture): pressing it where it is bare often shuts it.
  X.cover = () => {
    for (const [x, y] of [[6, 6], [innerWidth - 6, innerHeight - 6], [6, innerHeight - 6]]) {
      let n = hit(x, y), best = null;
      for (; n && n.nodeType === 1 && !base.has(n) && !twin.has(n); n = up(n)) { const r = n.getBoundingClientRect(); if (r.width >= innerWidth * 0.9 && r.height >= innerHeight * 0.85) best = best || n; }
      if (!best) continue;
      let i = trigNo.get(best);
      if (i == null) { i = X.trig.length; X.trig.push(best); trigNo.set(best, i); }
      return { i, id: idOf(best), x, y };
    }
    return null;
  };
  const hit = (x, y) => { let n = document.elementFromPoint(x, y); while (n?.shadowRoot) { const m = n.shadowRoot.elementFromPoint(x, y); if (!m || m === n) break; n = m; } return n; };
  // Where to press it: a point on it that nothing else covers. Scrolls it into view when need be.
  X.point = (i, fx = 0.5, self = false) => {
    let el = X.trig[i];
    // Drawn afresh by the page's script since it was found (a slideshow's numbers): the same thing anew.
    if (el && !el.isConnected) {
      const cls = (n) => [...n.classList].filter((c) => !/active|current|selected|loaded|hover|focus|visible|show/i.test(c)).sort().join(' '), k = cls(el), txt = (el.textContent || '').trim();
      const like = [...document.getElementsByTagName(el.tagName)].filter((n) => cls(n) === k && (n.textContent || '').trim() === txt);
      if (like.length === 1 && !X.trig.includes(like[0])) { X.trig[i] = el = like[0]; }
    }
    if (!el || !el.isConnected) return null;
    let r = el.getBoundingClientRect(), scrolled = false;
    if (r.top < 70 || r.bottom > innerHeight - 30 || r.left < 0 || r.right > innerWidth) { const y = scrollY; el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }); r = el.getBoundingClientRect(); scrolled = true; X.moved = scrollY !== y; }
    if (r.width < 4 || r.height < 4) return null;
    const L = Math.max(r.left, 0), T = Math.max(r.top, 0), W = Math.min(r.right, innerWidth) - L, H = Math.min(r.bottom, innerHeight) - T;
    if (W < 3 || H < 3) return null;
    const ok = (x, y) => { if (x < 1 || y < 1 || x > innerWidth - 1 || y > innerHeight - 1) return false; const n = hit(x, y); return !!n && (self ? n === el : inside(n, el)); };
    for (const [a, b] of [[fx, 0.5], [fx, 0.3], [fx, 0.7], [0.5, 0.5], [0.2, 0.2], [0.8, 0.8], [0.1, 0.5], [0.9, 0.5], [0.5, 0.1], [0.5, 0.9], [0.04, 0.04], [0.96, 0.96], [0.04, 0.96], [0.96, 0.04]]) {
      const x = L + W * a, y = T + H * b;
      if (ok(x, y)) return { x, y, scrolled };
    }
    return null;
  };
  // Somewhere to rest the mouse where it is over nothing in particular.
  X.rest = () => {
    for (const [x, y] of [[3, innerHeight - 3], [innerWidth - 3, innerHeight - 3], [3, innerHeight / 2], [innerWidth - 3, innerHeight / 2], [3, 3]]) {
      const n = hit(x, y);
      if (!n || n === document.body || n === document.documentElement || !X.trig.some((t) => inside(n, t))) return { x, y };
    }
    return { x: 1, y: 1 };
  };

  // ----- one of a kind standing for the rest -----
  // Two things of one kind were pressed and each did "the same" to the page but for its own
  // picture, words and neighbours. Work out, from the two elements themselves, which strings and
  // which nodes to swap to turn one result into the other; if that reproduces the second result
  // exactly, the same swap can stand in for every other one of the kind.
  const feats = (el) => {
    const out = new Map();
    under(el).slice(0, 80).forEach((n, i) => {
      for (const a of n.attributes) { if (/^(class|data-pt-)/.test(a.name) || (a.name === 'style' && !a.value.includes('url('))) continue; out.set(i + '@' + a.name, a.value); }
      if (n.currentSrc) out.set(i + '@:cur', n.currentSrc);
      let k = 0;
      for (const c of n.childNodes) if (c.nodeType === 3 && c.data.trim()) out.set(i + '#' + k++, c.data.trim());
    });
    return out;
  };
  const unitOf = (el, members) => {
    // lowest node holding every member
    let lca = members[0]; while (lca && !members.every((m) => inside(m, lca))) lca = up(lca);
    let u = el; while (u && up(u) !== lca) u = up(u);
    return u || el;
  };
  const URLISH = /^(https?:)?\/\/|^\/[^\s]*\.|^data:/;
  const pairs = (p, q, members) => {
    const P = unitOf(p, members), Q = unitOf(q, members);
    const fp = feats(P), fq = feats(Q), val = new Map();
    const add = (a, b) => { if (a !== b && a.length >= 3 && !val.has(a)) val.set(a, b); };
    for (const [k, a] of fp) {
      const b = fq.get(k);
      if (b == null || a === b) continue;
      add(a, b);
      const urls = (s) => (k.endsWith('srcset') ? s.split(/,\s+/).map((x) => x.trim().split(/\s+/)[0]) : [s]);
      const ua = urls(a), ub = urls(b);
      if (ua.length === ub.length) ua.forEach((x, i) => {
        const y = ub[i];
        if (!URLISH.test(x) || !URLISH.test(y)) return;
        add(x, y);
        // The parts of the two addresses that differ (a file's name without its ending): the large
        // version of a picture is most often the same name with other sizes around it.
        const tx = x.split(/[/?&,=]/), ty = y.split(/[/?&,=]/);
        if (tx.length === ty.length) tx.forEach((s, j) => { const a2 = s.replace(/\.[a-z0-9]{2,5}$/i, ''), b2 = ty[j].replace(/\.[a-z0-9]{2,5}$/i, ''); if (a2 !== b2 && a2.length >= 6 && b2.length >= 6 && !/^[a-z]{1,3}_[\d.]+$/i.test(a2)) add(a2, b2); });
        else { let i0 = 0; while (i0 < x.length && x[i0] === y[i0]) i0++; let j0 = 0; while (j0 < x.length - i0 && j0 < y.length - i0 && x[x.length - 1 - j0] === y[y.length - 1 - j0]) j0++; const lo = x.lastIndexOf('/', i0) + 1; const a2 = x.slice(lo, x.length - j0), b2 = y.slice(lo, y.length - j0); if (a2.length >= 6 && b2.length >= 6) add(a2, b2); }
      });
    }
    const id = new Map();
    const tie = (A, B) => { const a = under(A), b = under(B); if (a.length !== b.length || a.some((n, i) => n.localName !== b[i].localName)) { if (ids.has(A)) id.set(ids.get(A), idOf(B)); return; } a.forEach((n, i) => { if (ids.has(n)) id.set(ids.get(n), idOf(b[i])); }); };
    tie(P, Q);
    if (!id.has(ids.get(p)) && ids.has(p)) id.set(ids.get(p), idOf(q));
    for (const a of p.attributes) { // things named from afar (aria-controls, #target)
      const b = q.getAttribute(a.name);
      if (b == null || b === a.value || !/^(aria-controls|aria-owns|data-target|data-bs-target|href|for)$/.test(a.name)) continue;
      const A = document.getElementById(a.value.replace(/^#/, '')), B = document.getElementById(b.replace(/^#/, ''));
      if (A && B) tie(A, B);
    }
    return { val: [...val], id: [...id], ord: [members.indexOf(p), members.indexOf(q)] };
  };
  const inert = (html) => Document.parseHTMLUnsafe('<!doctype html><body>' + html).body;
  const htmlOf = (body) => body.getHTML({ serializableShadowRoots: true, shadowRoots: shadows(body) });
  const swapper = (pr, ord) => {
    const vals = pr.val.slice().sort((a, b) => b[0].length - a[0].length), map = new Map(vals);
    const rx = vals.length ? new RegExp(vals.map(([a]) => a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g') : null;
    const [oa, ob] = pr.ord;
    const num = (s, a, b) => s.replace(new RegExp(`(?<![\\d.,])${a}(?![\\d.,])`, 'g'), String(b));
    return {
      id: (x) => { const m = new Map(pr.id); return x.replace(/^[^|^]+/, (i) => m.get(i) || i); },
      ids: new Map(pr.id),
      str: (s, kind) => {
        let o = rx ? s.replace(rx, (m) => map.get(m)) : s;
        if (ord && kind === 'text' && /\d/.test(o) && o.length < 60) o = num(o, oa + 1, ob + 1);
        if (ord && o === s && kind && /^(aria-label|data-(index|idx|slide|slide-index|i|n|num|number|current|item|key))$/.test(kind)) o = /^\d+$/.test(s) ? (Number(s) === oa ? String(ob) : Number(s) === oa + 1 ? String(ob + 1) : s) : num(s, oa + 1, ob + 1);
        return o;
      },
    };
  };
  const swapHtml = (html, sw, note) => {
    const body = inert(html);
    for (const el of under(body)) {
      for (const a of [...el.attributes]) { if (a.name === 'data-pt-id') continue; const v = sw.str(a.value, a.name); if (v !== a.value) { note?.(a.value, v); el.setAttribute(a.name, v); } }
      for (const c of el.childNodes) if (c.nodeType === 3 && c.data.trim()) { const v = sw.str(c.data, 'text'); if (v !== c.data) { note?.(c.data, v); c.data = v; } }
    }
    return htmlOf(body);
  };
  const swapState = (d, sw, note) => {
    const o = {};
    const idm = (x) => { const m = sw.ids.get(x.replace(/\^$/, '')); return m ? m + (x.endsWith('^') ? '^' : '') : x; };
    for (const k in d) {
      const p = k.split('|');
      if (p[1]) p[1] = idm(p[1]);
      if (k[0] === 'f' && p[2]) p[2] = idm(p[2]);
      let v = d[k];
      if (k[0] === 'f') v = swapHtml(v, sw, note);
      else if (k[0] === 'm') v = v.split('|').map(idm).join('|');
      else if (typeof v === 'string' && (k[0] === 'a' || k[0] === 't' || k[0] === 's')) { const n = sw.str(v, k[0] === 't' ? 'text' : p[2]); if (n !== v) note?.(v, n); v = n; }
      o[p.join('|')] = v;
    }
    return o;
  };
  const norm = (d) => { const o = {}; for (const k in d) o[k] = k[0] === 'f' ? noId(htmlOf(inert(d[k]))).replace(/ data-pt-(cur|c0|s0)="[^"]*"/g, '') : d[k]; return o; };
  const same = (a, b) => { const ka = Object.keys(a).sort(), kb = Object.keys(b).sort(); return ka.length === kb.length && ka.every((k, i) => k === kb[i] && a[k] === b[k]); };
  // members: trigger numbers of one kind in page order. p, q: two that were pressed: [trigger, state before, state after].
  X.alike = (members, p, q) => {
    try {
      const els = members.map((i) => X.trig[i]);
      const pr = pairs(X.trig[p[0]], X.trig[q[0]], els);
      const want1 = norm(states[canon(q[2])].d), want0 = norm(states[canon(q[1])].d);
      for (const ord of [false, true]) {
        const sw = swapper(pr, ord);
        if (same(norm(swapState(states[canon(p[2])].d, sw)), want1) && same(norm(swapState(states[canon(p[1])].d, sw)), want0)) return ord ? 2 : 1;
      }
    } catch (e) { X.err = String(e); }
    return 0;
  };

  // A state that looks, on screen, just like another (a close that left a mark nobody sees: the
  // last-opened thumbnail marked "active"): the two are one. Never when pieces were added or taken.
  X.merge = (f, t) => {
    const A = states[canon(f)].d, B = states[canon(t)].d;
    const ks = [...new Set([...Object.keys(A), ...Object.keys(B)])].filter((k) => A[k] !== B[k]);
    if (!ks.length) return X.now();
    if (ks.length > 40) return null;
    // Pieces added or taken away (a menu left in the page, hidden): this one state stands for the other, nothing more.
    if (ks.length > 16 || ks.some((k) => 'frmpu'.includes(k[0]))) { if (canon(t) !== 0) X.alias[canon(t)] = canon(f); return X.now(); }
    for (const k of ks) sticky.add(k);
    rehash();
    return X.now();
  };

  X.twin = (w, g) => {
    const keys = (d) => Object.keys(d).filter((k) => k !== 'u' && !lazyKey(k) && !sticky.has(k)).sort();
    const A = states[canon(w)].d, B = states[canon(g)].d, ka = keys(A), kb = keys(B);
    if (canon(g) === 0 || ka.join() !== kb.join()) return null;
    X.alias[canon(g)] = canon(w);
    return X.now();
  };

  // ----- a gallery's overlay, filled in from each of its pictures -----
  // Pressing one picture of a gallery put an overlay over the page that shows that picture (and
  // often its neighbours, its caption). Which bits of the overlay come from which picture is found
  // by the strings the two share: a picture's own file name, the long id in its address, its words.
  // The same strings of any other picture of the gallery then make that picture's overlay.
  const roleTokens = (unit) => {
    const out = new Map();
    under(unit).slice(0, 120).forEach((n, i) => {
      if (n.nodeType !== 1) return;
      const vals = [];
      for (const a of n.attributes) { if (/^(class|data-pt-|id$|tabindex|aria-hidden|loading|decoding|width$|height$|sizes$|role$|draggable)/.test(a.name) || (a.name === 'style' && !a.value.includes('url('))) continue; vals.push([a.name, a.value]); }
      if (n.currentSrc) vals.push([':cur', n.currentSrc]);
      let k = 0;
      for (const c of n.childNodes) if (c.nodeType === 3 && c.data.trim()) vals.push(['#' + k++, c.data.trim()]);
      for (const [name, v] of vals) {
        if (v.length >= 5 && v.length <= 300 && !/^[\d\s.,:%px-]+$/.test(v)) out.set(`${i}@${name}`, v);
        let s = 0;
        for (const part of v.split(/[\s,]+|url\(|\)/)) {
          if (!/^(['"]?)((https?:)?\/\/|\/)/.test(part)) continue;
          // Path segments counted from the end (the file's name, then the folder that is its id), the query apart.
          const [path, query = ''] = part.replace(/^['"]|['"]$/g, '').split('?');
          const segs = path.split(/[/#~]+/), qs = query.split(/[&=]+/);
          const keep = (seg, role) => { const tk = seg; if (tk.length >= 8 && !/^(https?:|www\.)/.test(tk) && !/^[a-z]{1,2}_\d+(,[a-z]{1,4}_[\w.]+)*$/i.test(tk)) out.set(`${i}@${name}/${s}/${role}`, tk); };
          segs.forEach((seg, k) => keep(seg, k - segs.length));
          qs.forEach((seg, k) => keep(seg, 'q' + k));
          s++;
        }
      }
    });
    return out;
  };
  const aspectOf = (el) => {
    const img = under(el).find((n) => n.tagName === 'IMG' || n.tagName === 'VIDEO');
    if (img?.naturalWidth > 1 && img.naturalHeight > 1) return img.naturalWidth / img.naturalHeight;
    if (img?.videoWidth > 1) return img.videoWidth / img.videoHeight;
    const dim = under(el).map((n) => n.getAttribute?.('data-image-dimensions')).find(Boolean);
    if (dim && /^\d+x\d+$/.test(dim)) { const [w, h] = dim.split('x').map(Number); if (w && h) return w / h; }
    const w = Number(img?.getAttribute('width')), h = Number(img?.getAttribute('height'));
    if (w > 1 && h > 1) return w / h;
    const r = (img || el).getBoundingClientRect();
    return r.width > 1 && r.height > 1 ? r.width / r.height : 0;
  };
  // members: trigger numbers of the gallery, in page order. Works out each one's strings, and which
  // of them are its alone.
  const gallery = (members) => {
    const els = members.map((i) => X.trig[i]);
    // Each picture's own part of the page: the largest piece around it holding no other picture of the gallery.
    const host = (n) => (n && n.nodeType === 11 ? n.host : n);
    const own = (el) => { let u = el; for (let p = host(up(u)); p && p.nodeType === 1 && p !== document.body && !els.some((o) => o !== el && inside(o, p)); p = host(up(p))) u = p; return u; };
    const toks = els.map((el) => roleTokens(own(el)));
    const count = new Map();
    for (const m of toks) for (const v of new Set(m.values())) count.set(v, (count.get(v) || 0) + 1);
    const owner = new Map();
    toks.forEach((m, j) => { for (const v of m.values()) if (count.get(v) === 1 && v.length >= 5) owner.set(v, j); });
    return { els, toks, owner, n: els.length };
  };
  // Which pictures of the gallery a state shows (that the state before it did not).
  const shows = (g, a, b) => {
    const A = states[canon(a)].d, B = states[canon(b)].d, hit = new Set();
    for (const k in B) { const v = B[k]; if (typeof v !== 'string' || A[k] === v) continue; for (const [tok, j] of g.owner) if (v.includes(tok)) hit.add(j); }
    return hit;
  };
  // A picture's string in the same part as another's: the same place in its piece of page, or else
  // (its piece holds more or fewer wrappers) the only one of the same kind of part.
  const roleGet = (m, role) => {
    if (m.has(role)) return m.get(role);
    const tail = role.slice(role.indexOf('@'));
    const like = [...m.keys()].filter((k) => k.slice(k.indexOf('@')) === tail);
    return like.length === 1 ? m.get(like[0]) : undefined;
  };
  const wrapD = (d, n) => { d = ((d % n) + n) % n; return d > n / 2 ? d - n : d; };
  // The overlay of picture j, as the pictures it shows: j and its neighbours at the offsets D.
  const expect = (j, D, n, wrap) => new Set(D.map((d) => (wrap ? (((j + d) % n) + n) % n : j + d)).filter((x) => x >= 0 && x < n));
  const sameSet = (a, b) => a.size === b.size && [...a].every((x) => b.has(x));
  // samples: [trigger, state before, state after]. Returns the offsets the overlay shows, or 0.
  const tplOf = (g, samples) => {
    const pos = (i) => g.els.indexOf(X.trig[i]);
    const p = samples[0], jp = pos(p[0]);
    if (jp < 0) return 0;
    const hit = shows(g, p[1], p[2]);
    if (!hit.has(jp)) return 0;
    const D = [...hit].map((j) => wrapD(j - jp, g.n)).filter((d) => Math.abs(d) <= 3);
    let strict = true, common = new Set(D);
    for (const q of samples.slice(1)) {
      const jq = pos(q[0]), got = shows(g, q[1], q[2]);
      if (jq < 0 || !got.has(jq)) return 0;
      if (!sameSet(got, expect(jq, D, g.n, true)) && !sameSet(got, expect(jq, D, g.n, false))) strict = false;
      const ds = new Set([...got].map((j) => wrapD(j - jq, g.n)));
      common = new Set([...common].filter((d) => ds.has(d)));
    }
    if (strict) return { D, jp };
    // Overlays that keep pictures from before (a viewer holding the last ones it showed): what every
    // sample shows in the same place is the overlay's own part. Two samples at least.
    return samples.length >= 2 && common.has(0) ? { D: [...common], jp } : 0;
  };
  X.template = (members, samples) => {
    try {
      const g = gallery(members), r = tplOf(g, samples);
      if (!r) { const p = samples[0]; X.err = `template: own ${samples.map((q) => g.els.indexOf(X.trig[q[0]]) + ':' + [...shows(g, q[1], q[2])].slice(0, 8).join('.')).join(' ')}, tokens ${g.owner.size}, sample ${[...(g.toks[g.els.indexOf(X.trig[p[0]])] || new Map()).values()].slice(0, 6).join(' ')}`; }
      return r ? 3 : 0;
    } catch (e) { X.err = String(e); return 0; }
  };
  // Which picture of the gallery an overlay state (reached from `base`) stands for, given the offsets it shows.
  const whichOf = (g, D, base, s) => {
    const got = shows(g, base, s);
    if (!got.size) return null;
    for (const j of got) for (const d of D) { const c = ((j - d) % g.n + g.n) % g.n; if (sameSet(got, expect(c, D, g.n, true)) || sameSet(got, expect(c, D, g.n, false))) return c; }
    return null;
  };

  // ----- putting the page back exactly as it stood -----
  X.restore = () => {
    X.guard = false;
    X.trig.forEach((el, i) => { const b = el && twin.get(el); if (b) X.trig[i] = b; });
    const stays = (n, p) => n.nodeType === 1 && (n.tagName === 'STYLE' || (n.tagName === 'LINK' && /stylesheet/i.test(n.rel || ''))) && (p === document.head || p === document.body);
    for (let round = 0; round < 3; round++) {
      take(mo.takeRecords());
      let did = 0;
      for (const [t, was] of text0) if (t.data !== was) { t.data = was; did++; }
      for (const p of dKids) {
        if (p === document) continue;
        const L0 = kids0.get(p) || [], keep = new Set(L0);
        for (const n of [...p.childNodes]) if (!keep.has(n) && !stays(n, p)) { n.remove(); did++; }
        const nextOwn = (n) => { let x = n.nextSibling; while (x && !keep.has(x)) x = x.nextSibling; return x; };
        for (let i = L0.length - 1; i >= 0; i--) {
          const n = L0[i], want = L0[i + 1] || null;
          if (n.parentNode !== p || nextOwn(n) !== want) { try { p.insertBefore(n, want); did++; } catch {} }
        }
      }
      for (const [el, names] of dAttr) { const m = attr0.get(el); for (const n of names) { const was = m.get(n); if (el.getAttribute(n) !== was) { did++; was == null ? el.removeAttribute(n) : el.setAttribute(n, was); } } }
      if (!did) break;
    }
    for (const v of media()) { try { if (base.has(v) && !playing0.has(v) && !v.paused) v.pause(); } catch {} }
    if (location.search + location.hash !== url0) { try { history.replaceState(history.state, '', location.pathname + url0); } catch {} }
    // A thing that turned out to be a link in disguise becomes a link in the copy.
    for (const [i, href] of X.linked) { const el = X.trig[i]; if (el && base.has(el) && (el.tagName === 'A' ? !realHref(el.getAttribute('href')) : !el.hasAttribute('href'))) el.setAttribute('href', href); }
    X.linked = [];
    mo.takeRecords(); // that last was our own doing, and is to stay
  };

  // ----- writing down what was learnt, for the copy -----
  // h: the helpers serialise() uses on the base page, so that what was added later gets the same
  // treatment (addresses, lazy pictures, shared styles).
  X.pack = (h) => {
    mo.disconnect();
    const F = X.final;
    if (!F) return null;
    const seenT = new Set();
    let T = F.T.map((t) => [canon(t[0]), t[1], t[2], canon(t[3]), t[4]]).filter((t) => { const k = t[0] + '|' + t[1] + '|' + t[2]; if ((t[0] === t[3] && !t[4]) || seenT.has(k)) return false; seenT.add(k); return true; });
    const order = [0], no = new Map([[0, 0]]);
    const use = (s) => { if (!no.has(s)) { no.set(s, order.length); order.push(s); } return no.get(s); };
    // A key or press that leads to a page: its address as the copy has it.
    const localHref = (u) => { try { const a = inert('').ownerDocument.createElement('a'); a.setAttribute('href', u); h.tidyEl(a, false); return a.getAttribute('href') || u; } catch { return u; } };
    T = T.map((t) => { const o = [use(t[0]), t[1], t[2], use(t[3])]; if (t[4]) o.push(t[4].h ? { ...t[4], h: localHref(t[4].h) } : t[4]); return o; });
    const frags = [], fragNo = new Map(), hints = [], links = [], shared = [];
    const sheetText = [];
    const hint = (name, v) => { if (!/^(https?:)?\/\//.test(v) && name !== 'style') return; hints.push(name === 'srcset' ? `<img srcset="${escA(v)}">` : name === 'style' ? `<i style="${escA(v)}"></i>` : `<img src="${escA(v)}">`); };
    const tidyBody = (body) => {
      const rs = [body, ...shadows(body)];
      for (const r of rs) {
        for (const el of r.querySelectorAll(h.DROP)) el.remove();
        for (const el of r.querySelectorAll('*')) { h.tidyEl(el, false); el.removeAttribute('data-pt-cur'); const hr = el.getAttribute('href'); if (hr && (el.tagName === 'A' || el.hasAttribute('data-pt-link'))) links.push([hr, (el.textContent || '').replace(/\s+/g, ' ').trim()]); }
        const w = document.createTreeWalker(r, 128); const gone = []; for (let n = w.nextNode(); n; n = w.nextNode()) gone.push(n); for (const n of gone) n.remove();
      }
      for (const r of rs.slice(1)) {
        for (const n of (r.host.getAttribute('data-pt-adopt') || '').split(' ').filter(Boolean)) { const text = sheetText[n] ?? (sheetText[n] = h.sheetText(X.sheets[n]) || ''); if (!text) continue; const st = body.ownerDocument.createElement('style'); st.setAttribute('data-pt', 'adopted'); st.textContent = text; r.append(st); }
        r.host.removeAttribute('data-pt-adopt');
        for (const st of r.querySelectorAll('style')) if (st.textContent.length > 300) st.replaceWith(h.linkTo(st.textContent));
      }
      return htmlOf(body).replace(/<template shadowrootmode="open"(?! shadowrootclonable)/g, '<template shadowrootmode="open" shadowrootclonable=""');
    };
    // Names inside a piece are worked out again from where each node sits (the same sum idOf does on
    // the live page), so every state's copy of an overlay carries the names its presses refer to.
    const wantX = new Set(T.map((t) => t[2]).filter((x) => typeof x === 'string' && x[0] === 'x'));
    const wantA = new Set(T.map((t) => t[2]).filter((x) => typeof x === 'string' && x[0] === 'a'));
    const name = (root, prefix) => { let i = 0; for (const c of root.children) { const path = prefix + '/' + i++, id = 'x' + hash(path).slice(0, 6); const own = c.getAttribute('data-pt-id'); if (own && own[0] === 'a' && wantA.has(own)) { /* a twin of a base node keeps its name */ } else if (wantX.has(id)) c.setAttribute('data-pt-id', id); else c.removeAttribute('data-pt-id'); if (c.shadowRoot) name(c.shadowRoot, path + '^'); name(c, path); } };
    const fragOf = (html, key) => { const body = inert(html); name(body, key.split('|')[1]); const out = tidyBody(body); let i = fragNo.get(out); if (i == null) { i = frags.length; frags.push(out); fragNo.set(out, i); } return i; };
    const tidyAttr = (k, v) => {
      const [, id, name] = k.split('|');
      if (!/^(src|srcset|href|poster|data-src|data-image|action)$/.test(name)) return v;
      const el = find(id), c = inert('').ownerDocument.createElement(el?.localName || 'img');
      c.setAttribute(name, v); h.tidyEl(c, false);
      const o = c.getAttribute(name) ?? v;
      hint(name, o);
      return o;
    };
    const conv = (d) => { const o = {}; for (const k in d) { let v = d[k]; if (k[0] === 'f') v = fragOf(v, k); else if (k[0] === 'a' && typeof v === 'string') v = tidyAttr(k, v); else if (k[0] === 's' && typeof v === 'string' && v.includes('url(')) hint('style', 'background-image:' + v); o[k] = v; } return o; };

    // Families: one pressed, the rest worked out. Raw states are swapped first (as they were when
    // checked), then given the same tidying as everything else.
    const fams = [];
    for (const f of F.fams || []) {
      try {
        const els = f.members.map((i) => X.trig[i]);
        const p = f.samples[0], pe = X.trig[p[0]];
        const tIdx = T.findIndex((t) => t[0] === no.get(canon(p[1])) && t[1] === f.on && t[2] === ids.get(pe) && t[3] === no.get(canon(p[2])));
        if (tIdx < 0) continue;
        const A = states[canon(p[1])].d, B = states[canon(p[2])].d;
        const got = new Map(f.samples.map((s) => [s[0], s]));
        const slots = [], slotNo = new Map(), protoIds = [], idNo = new Map(), m = {}, at = {};
        const fam = { on: f.on, t: tIdx, o: [], k: slots, i: protoIds, m, c: at, r: [] };
        const pFrag = {}; // proto state's own tidied text, to read replacements against
        for (const k in B) if (k[0] === 'f') pFrag[k] = B[k];
        for (const i of f.members) {
          const el = X.trig[i], id = idOf(el);
          fam.o.push(id);
          if (got.has(i)) { at[id] = no.get(canon(got.get(i)[2])); continue; }
          const pr = pairs(pe, el, els), sw = swapper(pr, f.ord === 2);
          const vals = [], idv = [];
          const note = (a, b) => { let n = slotNo.get(a); if (n == null) { n = slots.length; slots.push(a); slotNo.set(a, n); } vals[n] = b; };
          // The strings to swap are found in the tidied text (that is what the copy holds).
          const tidy = (d) => { const o = {}; for (const k in d) o[k] = k[0] === 'f' ? frags[fragOf(d[k], k)] : k[0] === 'a' && typeof d[k] === 'string' ? tidyAttr(k, d[k]) : d[k]; return o; };
          const before = hints.length;
          swapState(tidy(A), sw, note); swapState(tidy(B), sw, note);
          hints.length = before;
          for (const [a, b] of pr.id) { let n = idNo.get(a); if (n == null) { n = protoIds.length; protoIds.push(a); idNo.set(a, n); } idv[n] = b; }
          for (const v of vals) if (v && /^(https?:)?\/\/\S+$/.test(v)) hints.push(`<img src="${escA(abs(v))}">`);
          for (const v of vals) if (v && /^(https?:)?\/\/\S+\s+[\d.]+[wx]/.test(v)) hints.push(`<img srcset="${escA(v)}">`);
          m[id] = [Array.from(vals, (v) => v ?? 0), Array.from(idv, (v) => v ?? 0)];
        }
        // What can be done from inside one of them, as a rule: back out, or on to a neighbour.
        const where = new Map(Object.entries(at).map(([id, s]) => [s, fam.o.indexOf(id)]));
        const rule = new Map();
        for (const s of f.samples) {
          const here = no.get(canon(s[2])), back = no.get(canon(s[1])), hov = s[3] != null ? no.get(canon(s[3])) : -1, me = ids.get(X.trig[s[0]]), n = fam.o.length;
          for (const t of T) {
            if (t[0] !== here || t[4]) continue;
            const key = t[1] + '|' + (t[2] === me ? '@' : t[2]);
            let v = null;
            if (t[3] === back || t[3] === hov) v = 'b'; else if (where.has(t[3])) { v = where.get(t[3]) - where.get(here); if (v > n / 2) v -= n; else if (v < -n / 2) v += n; if (Math.abs(v) > 2) v = null; }
            if (v == null) continue; // led somewhere not known as a member's state: says nothing either way
            if (rule.has(key) && rule.get(key) !== v) rule.set(key, 'x'); else rule.set(key, v);
          }
        }
        for (const [k, v] of rule) if (v !== 'x') { const i = k.indexOf('|'); fam.r.push([k.slice(0, i), k.slice(i + 1), v]); }
        fams.push(fam);
      } catch (e) { X.err = String(e); }
    }
    // Galleries whose overlay is filled in from each picture (see gallery() above).
    for (const f of F.tfams || []) {
      try {
        const g = gallery(f.members), tp = tplOf(g, f.samples);
        if (!tp) continue;
        const p = f.samples[0], pe = X.trig[p[0]], jp = tp.jp, n = g.n;
        const tIdx = T.findIndex((t) => t[0] === no.get(canon(p[1])) && t[1] === f.on && t[2] === ids.get(pe) && t[3] === no.get(canon(p[2])));
        if (tIdx < 0) continue;
        const A = states[canon(p[1])].d, B = states[canon(p[2])].d;
        // The strings as the copy holds them (pieces tidied as everything else is).
        const texts = [];
        for (const k in B) { if (A[k] === B[k]) continue; const v = B[k]; if (k[0] === 'f') texts.push(frags[fragOf(v, k)]); else if (typeof v === 'string') texts.push(v); }
        const slots = [], have = new Set();
        g.toks.forEach((m, j) => {
          const d = wrapD(j - jp, n);
          if (!tp.D.includes(d)) return;
          for (const [role, v] of m) if (g.owner.get(v) === j && !have.has(v) && texts.some((x) => x.includes(v))) { have.add(v); slots.push([v, d, role]); }
        });
        // A whole address that holds a shorter string of the same picture (its id, its file's name) is
        // left to that: swapping the piece keeps the rest as the overlay had it (the larger size asked for).
        for (let x = slots.length - 1; x >= 0; x--) if (slots.some((u, y) => y !== x && u[1] === slots[x][1] && slots[x][0] !== u[0] && slots[x][0].includes(u[0]))) slots.splice(x, 1);
        if (!slots.some((s) => s[1] === 0)) continue;
        const wrapJ = (j) => ((j % n) + n) % n;
        const pressed = new Map(f.samples.map((s) => [s[0], s]));
        const fam = { on: f.on, t: tIdx, o: [], c: {}, k: slots.map((s) => s[0]), d: slots.map((s) => s[1]), i: [idOf(pe)], m: {}, r: [], x: 1, a: g.els.map((el) => Math.round(aspectOf(el) * 1000) / 1000) };
        f.members.forEach((i, j) => {
          const el = X.trig[i], id = idOf(el);
          fam.o.push(id);
          if (pressed.has(i)) { fam.c[id] = no.get(canon(pressed.get(i)[2])); return; }
          const vals = slots.map(([, d, role]) => roleGet(g.toks[wrapJ(j + d)], role) ?? 0);
          // A longer string it lacks (a whole address) is still right when a piece inside it that it has is swapped (the file's name).
          if (slots.some((s, x) => s[1] === 0 && !vals[x] && !slots.some((u, y) => y !== x && u[1] === s[1] && vals[y] && s[0].includes(u[0])))) return; // its own picture could not be told: left to the plain viewer
          fam.m[id] = [vals, [id]];
        });
        // What works inside any picture's overlay: back out, or on to a neighbour.
        const rule = new Map();
        for (const s of f.samples) {
          const js = g.els.indexOf(X.trig[s[0]]), here = no.get(canon(s[2])), back = canon(s[1]), me = ids.get(X.trig[s[0]]);
          for (const t of T) {
            if (t[0] !== here || t[4]) continue;
            const key = t[1] + '|' + (t[2] === me ? '@' : t[2]), to = order[t[3]];
            let v = null;
            if (to === back || (s[3] != null && to === canon(s[3]))) v = 'b';
            else {
              let j2 = whichOf(g, tp.D, s[1], to);
              // A viewer that keeps what it showed before: the one picture new against the overlay it came from.
              if (j2 == null) { const nw = [...shows(g, s[2], to)].filter((j) => j !== js).map((j) => [j, Math.abs(wrapD(j - js, n))]).sort((x, y) => x[1] - y[1]); if (nw.length && (nw.length === 1 || nw[0][1] < nw[1][1])) j2 = nw[0][0]; } // the nearest one new (a viewer loads the next but one ahead)
              if (j2 != null && j2 !== js) {
                v = wrapD(j2 - js, n);
                if (Math.abs(v) > 2) v = null;
                // A neighbour's overlay seen for real: it is that picture's own (so its ways out work too).
                else { const id2 = fam.o[j2]; if (id2 && fam.c[id2] == null) { fam.c[id2] = t[3]; delete fam.m[id2]; } }
              }
            }
            if (v == null) continue;
            rule.set(key, rule.has(key) && rule.get(key) !== v ? 'x' : v);
          }
        }
        for (const [k, v] of rule) if (v !== 'x') { const i = k.indexOf('|'); fam.r.push([k.slice(0, i), k.slice(i + 1), v]); }
        fams.push(fam);
      } catch (e) { X.err = String(e); }
    }
    const S = order.map((s) => conv(states[s].d));
    const mid = {};
    order.forEach((s, i) => { if (states[s].mid?.length) mid[i] = states[s].mid; });

    // Looks that follow the scroll position.
    let scroll = null;
    const sc = window.__ptScroll;
    if (sc?.list.length) {
      const words = (c) => (c || '').split(/\s+/).filter(Boolean);
      scroll = { box: sc.box ? idOf(sc.box) : 0, list: [] };
      const selfMoving = new Set([...autoKeys, ...F.T.filter((t) => t[1] === 'timer').flatMap((t) => [...Object.keys(states[canon(t[0])].d), ...Object.keys(states[canon(t[3])].d)])].map((k) => k.split('|')[1]));
      for (const k of sc.list) {
        if (!k.el.isConnected || (ids.has(k.el) && selfMoving.has(ids.get(k.el)))) continue;
        // Against the class as it is saved (names that only hid things until scrolled to are gone by now).
        const top = new Set(words(k.c0)), have = new Set(words(k.el.getAttribute('class'))), hid = new Set((window.__ptHiders || []).map((x) => x[0]));
        const c = (k.c || []).map(([from, cls]) => { const now = new Set(words(cls)); return [from, [...now].filter((x) => !top.has(x) && !have.has(x) && !hid.has(x)), [...top].filter((x) => !now.has(x) && have.has(x))]; }).filter((e, i, a) => e[1].length || e[2].length || a.slice(0, i).some((x) => x[1].length || x[2].length));
        const s = {};
        if (k.s) { const maps = k.s.map(([y, text]) => [y, styleMap(text)]); const props = new Set(maps.flatMap(([, m2]) => Object.keys(m2))); for (const p of props) { const vals = maps.map(([y, m2]) => [y, m2[p] ?? null]); if (vals.some((v) => v[1] !== vals[0][1])) s[p] = vals; } }
        if (c.length || Object.keys(s).length) scroll.list.push([idOf(k.el), c.length ? c : 0, Object.keys(s).length ? s : 0]);
      }
      if (!scroll.list.length) scroll = null;
    }
    // Names nothing refers to come off again.
    const usedIds = new Set();
    const noteId = (x) => { if (x) usedIds.add(String(x).replace(/\^$/, '')); };
    for (const d of S) for (const k in d) { const p = k.split('|'); noteId(p[1]); if (k[0] === 'f') noteId(p[2]); if (k[0] === 'm') d[k].split('|').forEach(noteId); }
    for (const t of T) { noteId(t[2]); noteId(t[4]?.b); }
    for (const f of fams) { f.o.forEach(noteId); f.i.forEach(noteId); for (const id in f.m) f.m[id][1].forEach(noteId); f.r.forEach((r) => noteId(r[1])); }
    for (const k of scroll?.list || []) noteId(k[0]);
    noteId(scroll?.box);
    const W = (F.wheel || []).map(([i, k]) => { const el = X.trig[i]; return el?.isConnected && base.has(el) ? [idOf(el), k] : null; }).filter(Boolean);
    for (const w of W) usedIds.add(w[0]);
    for (const m of F.boxes || []) for (const i of m) { const el = X.trig[i]; if (el && ids.has(el)) usedIds.add(ids.get(el)); else if (el?.isConnected && base.has(el)) usedIds.add(idOf(el)); }
    for (const el of deep(document)) if (el.hasAttribute('data-pt-id') && !usedIds.has(el.getAttribute('data-pt-id'))) el.removeAttribute('data-pt-id');
    const old = {};
    for (const d of S) for (const k in d) if (k[0] === 't') old[k] = told[k];
    // Pictures of a kind that opens large, where not each could be pressed and they are too unlike
    // to work one out from another: the copy opens these in a plain viewer of its own.
    const L = (F.boxes || []).map((m) => m.map((i) => X.trig[i]).filter((el) => el?.isConnected && base.has(el)).map(idOf)).filter((m) => m.length);
    // Things that were pressed on the original and did nothing there: the copy leaves them alone too.
    const busy = new Set(T.map((t) => t[2]));
    const N = [...new Set((F.inert || []).map((i) => X.trig[i]).filter((el) => el?.isConnected && base.has(el)).map(idOf))].filter((id) => !busy.has(id) && !L.some((m) => m.includes(id)));
    const any = T.length || scroll || L.length || N.length || W.length;
    const stats = { ...(F.stats || {}), states: S.length - 1, transitions: T.length, families: fams.length, scroll: scroll?.list.length || 0, fragments: frags.length };
    // Even when nothing was learnt the record is written: it tells the copy this page was tried out,
    // so its stand-in behaviours keep to what the original was seen to do.
    const G = { v: 1, S: any ? S : [{}], T: any ? T : [] };
    if (!any) G.none = 1;
    if (L.length) { G.L = L; for (const m of L) for (const id of m) if (find(id)) find(id).setAttribute('data-pt-id', id); }
    if (N.length) { G.N = N; for (const id of N) if (find(id)) find(id).setAttribute('data-pt-id', id); }
    if (fams.length) G.F = fams;
    if (W.length) G.W = W;
    if (Object.keys(mid).length) G.mid = mid;
    if (Object.keys(old).length) G.old = old;
    if (scroll) G.scroll = scroll;
    const safe = (s) => s.replace(/<\/(script)/gi, '&lt;/$1').replace(/<!--/g, '&lt;!--');
    const add = (type, attrs, text) => { const s = document.createElement('script'); s.setAttribute('type', type); for (const k in attrs) s.setAttribute(k, attrs[k]); s.textContent = text; document.body.append(s); };
    add('application/json', { id: 'pt-states' }, JSON.stringify(G).replace(/</g, '\\u003c'));
    frags.forEach((html, i) => add('text/pt-html', { 'data-pt-f': i }, safe(html)));
    if (hints.length) add('text/pt-html', { id: 'pt-hints' }, [...new Set(hints)].join(''));
    stats.bytes = JSON.stringify(G).length + frags.reduce((a, b) => a + b.length, 0);
    return { stats, links };
  };
}

// ---------- here ----------
// Presses everything on the page that can be pressed without leaving it, within a budget of time
// and presses, and leaves what it learnt on the page (window.__ptx.final) for serialise() to save.
// Returns counts for pages.json and the addresses of any links in disguise.
export async function explore(page, { phone = false, ms = 25000, clicks = 45, keyOf = (u) => u, debug = false, memo = new Map() } = {}) {
  const t0 = Date.now();
  const st = { found: 0, captured: 0, dropped: {}, hover: 0, auto: 0 };
  const drop = (why, n = 1) => { st.dropped[why] = (st.dropped[why] || 0) + n; };
  const say = (...a) => { if (debug) console.log('   states', phone ? 'phone' : 'desk', ...a); };
  const links = [], T = [], fams = [], tfams = [], boxes = [], inert = [], wheel = [];
  let navHit = null, used = 0, cur = 0, alias = {}, lost = false;
  const navSeen = []; // [trigger, address, kind] of things inside an opened state that led to a page
  const innerKinds = new Map(); // kind -> triggers of that kind seen inside opened states
  const inflight = new Set();
  const onRoute = (route) => {
    const r = route.request();
    if (r.isNavigationRequest() && r.frame() === page.mainFrame()) { navHit = r.url(); return route.abort('aborted').catch(() => {}); }
    return route.fallback().catch(() => {});
  };
  const onReq = (r) => inflight.add(r), offReq = (r) => inflight.delete(r);
  const onDialog = (d) => d.dismiss().catch(() => {}), onPopup = (p) => p.close().catch(() => {}), onDownload = (d) => d.cancel().catch(() => {});
  await page.route('**/*', onRoute);
  page.on('request', onReq); page.on('requestfinished', offReq); page.on('requestfailed', offReq);
  page.on('dialog', onDialog); page.on('popup', onPopup); page.on('download', onDownload);
  const C = (s) => { while (alias[s] != null) s = alias[s]; return s; };
  const ok = () => !lost && used < clicks && Date.now() - t0 < ms;
  const took = (r) => { alias = r.alias || alias; cur = C(r.s); return r; };
  const arrive = async (quiet, cap) => took(await page.evaluate(([q, c]) => window.__ptx.arrive(q, c), [quiet, cap]));
  const rec = (from, on, id, to, extra) => { from = C(from); to = C(to); if (T.some((t) => C(t[0]) === from && t[1] === on && t[2] === id)) return; T.push(extra ? [from, on, id, to, extra] : [from, on, id, to]); };
  const idCache = new Map();
  const tid = async (i) => { if (!idCache.has(i)) idCache.set(i, await page.evaluate((n) => window.__ptx.idOf(window.__ptx.trig[n]), i)); return idCache.get(i); };
  const actOf = new Map(); // "on|id" -> how to do it again
  // Is the page as we left it? If not, find out what moved.
  const sync = async (scrolled = false) => {
    const want = cur;
    const r = took(await page.evaluate(() => window.__ptx.now()));
    if (cur === want) return r;
    const a = took(await page.evaluate(([f, s]) => window.__ptx.absorb(f, s), [want, scrolled]));
    if (a.auto) autoSeen = true;
    if (a.moved && pending && C(pending.from) === want) { rec(pending.from, pending.on, pending.id, cur); pending = null; st.captured++; drop('nochange', -1); }
    return a;
  };
  let autoSeen = false;
  const chain = []; // the states a self-moving thing goes through, in order
  let pending = null; // the last press, if it seemed to do nothing (its effect may yet arrive)
  let resting = false; // the mouse was moved out of the way and has not been anywhere since
  const perform = async (a) => {
    navHit = null;
    let pt = null;
    if (a.id) { const j = await page.evaluate((id) => window.__ptx.at(id), a.id).catch(() => null); if (j != null) a = { ...a, i: j }; else if (a.i == null) return { fail: 'hidden' }; }
    if (a.i != null) {
      pt = await page.evaluate(([i, fx, self]) => window.__ptx.point(i, fx, self), [a.i, a.fx ?? 0.5, !!a.self]).catch(() => null);
      // Hidden, perhaps, only under what the mouse still rests on (a menu that drops down): move it away once.
      if (!pt && !phone && !resting && a.on !== 'enter' && !(await page.evaluate((n) => { const el = window.__ptx.trig[n]; if (!el || !el.isConnected) return true; const r = el.getBoundingClientRect(); return r.width < 4 || r.height < 4; }, a.i).catch(() => true))) {
        const rr = await page.evaluate(() => window.__ptx.rest()).catch(() => null);
        if (rr) { resting = true; await page.evaluate(() => window.__ptx.begin()); await page.mouse.move(rr.x, rr.y); await arrive(200, 1500); pt = await page.evaluate(([i, fx, self]) => window.__ptx.point(i, fx, self), [a.i, a.fx ?? 0.5, !!a.self]).catch(() => null); }
      }
      if (!pt) return { fail: 'hidden' };
      if (pt.scrolled) { await page.waitForTimeout(160); await sync(true); pt = await page.evaluate(([i, fx, self]) => window.__ptx.point(i, fx, self), [a.i, a.fx ?? 0.5, !!a.self]).catch(() => null); if (!pt) return { fail: 'hidden' }; }
      if (a.at) pt = { x: a.at[0], y: a.at[1] };
      resting = false;
      if (debug) say("    at", a.on, a.i, Math.round(pt.x), Math.round(pt.y), await page.evaluate(([x, y]) => { const n = document.elementFromPoint(x, y); return n ? n.tagName + "." + String(n.className).slice(0, 40) : "-"; }, [pt.x, pt.y]).catch(() => ""));
    }
    const url0 = page.url();
    let pre = null;
    if (a.i != null && !phone && a.on !== 'enter') {
      // The mouse arrives before it presses; what arriving does is a change of its own.
      const before = cur;
      await page.evaluate(() => window.__ptx.begin());
      await page.mouse.move(pt.x, pt.y);
      await arrive(200, 1500);
      if (cur !== before) { pre = before; hovSample.set(a.i, [a.i, before, cur]); const id = await tid(a.i); rec(before, 'enter', id, cur); actOf.set('enter|' + id, { on: 'enter', id, self: a.self }); if (!hovered.has(id)) { hovered.set(id, [before, cur]); st.hover++; } }
    }
    const from = cur;
    const lookFrom = a.look ? await look() : null;
    inflight.clear();
    await page.evaluate(() => window.__ptx.begin());
    if (a.on === 'enter') await page.mouse.move(pt.x, pt.y);
    else if (a.on === 'leave') { const r = await page.evaluate(() => window.__ptx.rest()); if (phone) await page.touchscreen.tap(r.x, r.y); else await page.mouse.move(r.x, r.y); } // on a phone: a touch on nothing, which lets go of whatever the last touch left lit
    else if (a.on.startsWith('key:')) await page.keyboard.press(a.on.slice(4));
    else if (phone) await page.touchscreen.tap(pt.x, pt.y);
    else await page.mouse.click(pt.x, pt.y);
    used++;
    const soft = a.on === 'enter' || a.on === 'leave';
    let r = await arrive(soft ? 200 : 350, soft ? 1500 : 2500);
    // Nothing yet, but the page has asked for something: give it a moment to come.
    for (let w = 0; w < 5 && cur === from && !soft && !navHit && [...inflight].some((q) => /^(xhr|fetch|image|script|document)$/.test(q.resourceType())); w++) { await page.waitForTimeout(220); r = await arrive(200, 900); }
    if (navHit || r.nav) {
      const dest = navHit || r.nav; links.push(dest); await sync();
      // The page began to change itself before asking for the new address (a gallery turning to its
      // grid of thumbnails): put it back as it stood, where that is the page as it came.
      if (cur !== from && C(from) === 0) { await page.evaluate(() => { window.__ptx.restore(); window.__ptx.guard = true; }).catch(() => {}); await page.waitForTimeout(150); await sync(); say('    put back after leaving:', cur); }
      return { from, to: cur, nav: dest };
    }
    if (keyOf(r.url) !== keyOf(url0)) {
      // The page became another page without asking the server: a link all the same. Step back.
      links.push(r.url);
      await page.evaluate(() => history.back()).catch(() => {});
      await arrive(400, 3000);
      if (keyOf(page.url()) !== keyOf(url0) || cur !== from) lost = true;
      return { from, to: cur, nav: r.url };
    }
    return { from, to: cur, r, pre, lookFrom };
  };
  const navKinds = []; // [kind key, address] of things of one of a kind that led to another page here
  const keyNav = {}; // key -> address it led to here
  let keysDone = false;
  // Keys on the page as it stands: some sites go to the next or previous page with the arrows.
  const probeKeys = async () => {
    keysDone = true;
    if (phone || !ok() || lost || memo.get('keys') >= 2) return;
    let any = false;
    for (const on of ['key:ArrowRight', 'key:ArrowLeft', 'key:Escape']) {
      if (!ok() || lost || (cur !== C(home) && !(await goto(home)))) break;
      const r = await perform({ on });
      if (r.fail) continue;
      // Where a key leads is recorded, but not copied for that alone: on some builders the arrows step
      // through every page, unlisted drafts too. A page a visitor can see a link to is copied anyway.
      if (r.nav) { const j = links.lastIndexOf(r.nav); if (j >= 0) links.splice(j, 1); rec(r.from, on, 0, r.from, { h: r.nav }); keyNav[on] = r.nav; any = true; say('key leads to', r.nav); continue; }
      if (r.to !== r.from) { rec(r.from, on, 0, r.to); any = true; }
    }
    memo.set('keys', any ? -99 : (memo.get('keys') || 0) + 1);
  };
  const hovered = new Map(); // id -> [state before, state over]
  const hovSample = new Map(); // trigger -> [trigger, state before, state over]
  // Get the page to a state seen before, along presses already known to lead there.
  const way = (from, want) => {
    const seen = new Set([from]), q = [[from, []]];
    while (q.length) {
      const [s, path] = q.shift();
      if (s === want) return path;
      if (path.length >= 3) continue;
      for (const t of T) { if (C(t[0]) !== s || (t[4] && C(t[0]) === C(t[3])) || seen.has(C(t[3]))) continue; const act = t[1].startsWith('key:') ? { on: t[1] } : t[1] === 'leave' ? { on: 'leave' } : actOf.get(t[1] + '|' + t[2]); if (!act) continue; seen.add(C(t[3])); q.push([C(t[3]), [...path, { ...act, _from: s }]]); }
    }
    return null;
  };
  const looks = new Map(); // state -> how the screen looked in it (the starting state)
  const goto = async (want, tries = 0) => {
    await sync();
    want = C(want);
    if (cur === want) return true;
    const path = way(cur, want);
    if (path) {
      let last = null, act = null;
      for (const a of path) {
        last = cur === C(a._from) ? a : null; act = a;
        let r = await perform(a);
        if (r.fail || r.nav) { last = act = null; break; }
      }
      // Not there: some pages ignore a press while the last thing they did is still winding down. Once more, slowly.
      say('    goto', want, 'path', path.map((a) => a.on + ':' + (a.id || '') + '@' + a._from).join(' '), '->', cur, 'tries', tries);
      if (act && cur !== want && !tries && ok()) { const st0 = await page.evaluate(() => window.__ptx.now().adds).catch(() => 1); if (!st0) { await page.waitForTimeout(900); await sync(); await perform(act); if (cur === want) return true; } }
      if (cur === want) return true;
      // The very press that led there before, from the very same place, led somewhere a little
      // different (a picture that came from the cache this time): it is the same place.
      if (last && cur !== want) { const m = await page.evaluate(([w, g]) => window.__ptx.twin(w, g), [want, cur]).catch(() => null); if (m) { took(m); if (cur === want) return true; } }
    }
    // A page that is rebuilding a piece of itself may only now be done.
    if (!tries) { await page.waitForTimeout(600); await sync(); if (cur === want) return true; }
    // No known way from here, but a known press that led there from elsewhere: try it from here.
    if (!path && !tries && ok()) {
      const t = T.find((x) => C(x[3]) === want && C(x[0]) !== want && !x[4] && x[1] !== 'leave' && x[1] !== 'timer');
      const act = t && (t[1].startsWith('key:') ? { on: t[1] } : actOf.get(t[1] + '|' + t[2]));
      if (act) { const r = await perform(act); if (!r.fail && !r.nav && cur !== want) { const m = await page.evaluate(([w, g]) => window.__ptx.twin(w, g), [want, cur]).catch(() => null); if (m) took(m); } if (cur === want) return true; }
    }
    // Only marks nobody sees stand between here and there (a menu that remembers which item was last pointed at): the same.
    if (looks.has(want) && tries >= 1) { await asLooks({ to: cur }, want, looks.get(want)); if (cur === want) return true; }
    if (tries >= 2 || !ok()) {
      // The page as it came, and no way back to it found: it is put back as it was written down
      // (the page's script may think otherwise, but what is pressed next starts from what is seen).
      // Read as it stands, not synced: the put-back is no late effect of the last press.
      if (want === 0 && tries >= 2 && !lost) { putBack.add(cur); await page.evaluate(() => { window.scrollTo(0, 0); window.__ptx.restore(); window.__ptx.guard = true; }).catch(() => {}); await page.waitForTimeout(250); await page.evaluate(() => { window.__ptx.restore(); window.__ptx.guard = true; }).catch(() => {}); await page.waitForTimeout(100); took(await page.evaluate(() => window.__ptx.now())); say('    put back as it came:', cur); return cur === 0; }
      return false;
    }
    // No known way: rest the mouse, then the key that shuts most things.
    const a = tries === 0 ? { on: 'leave' } : { on: 'key:Escape' };
    const r = await perform(a);
    if (!r.fail && !r.nav && r.to !== r.from && a.on !== 'leave') rec(r.from, a.on, 0, r.to);
    return goto(want, tries + 1);
  };
  const triggers = async (hover) => page.evaluate((h) => window.__ptx.triggers(h), !!hover);
  const press = (t) => ({ on: t.self ? 'clickself' : 'click', i: t.i, self: t.self });

  // The first stretch of a round was joined part-way through: give it the usual length.
  const tidyCycle = (cyc) => { if (cyc.length > 1) { const rest = cyc.slice(1).map((c) => c[1]).sort((a, b) => a - b); cyc[0][1] = Math.max(cyc[0][1], rest[rest.length >> 1]); } };
  let home = 0, home0 = 0, away = false; // away: pushed off the state we meant to work from, for want of a way back
  const homeSet = new Set();
  // Inside a state just reached: how does a visitor get back, and on?
  // What the screen looks like, small and grey: to tell a state that only differs by marks nobody sees.
  const look = async () => { try { const b = await page.screenshot({ type: 'jpeg', quality: 60, scale: 'css', timeout: 4000 }); return await sharp(b).resize(240).greyscale().raw().toBuffer(); } catch { return null; } };
  const sameLook = (a, b) => { if (!a || !b || a.length !== b.length) return false; let far = 0, d = 0; for (let i = 0; i < a.length; i++) { const v = Math.abs(a[i] - b[i]); d += v; if (v > 28) far++; } return far / a.length < 0.003 && d / a.length < 2; };
  // Landed somewhere that looks just like `want`: count it as `want`.
  const putBack = new Set(); // states the page was forced out of by putting it back: their look no longer says what they are
  const asLooks = async (r, want, lk) => {
    if (!lk || r.to === C(want) || putBack.has(C(r.to))) return;
    if (!sameLook(await look(), lk)) return;
    const m = await page.evaluate(([f, x]) => window.__ptx.merge(f, x), [want, r.to]).catch(() => null);
    if (m) { took(m); r.to = cur; say('  looks like', want, '-> merged'); }
  };
  // Inside a state just reached: how does a visitor get back, and on? The ways back come first
  // (Escape, the sheet behind, the same button again), then whatever new there is to press.
  const within = async (A, F, t, K, depth, lookF = null) => {
    const fresh = (await triggers()).list.filter((x) => !homeSet.has(x.i));
    const acts = [{ on: 'key:Escape' }];
    const cover = depth ? null : await page.evaluate(() => window.__ptx.cover()).catch(() => null);
    if (cover) acts.push({ on: 'click', i: cover.i, id: cover.id, at: [cover.x, cover.y] });
    if (t) acts.push({ ...press(t), id: await tid(t.i), again: true });
    // The keys a gallery answers to (tried in any state a press opened, not only where pieces were added).
    if (!depth) acts.push({ on: 'key:ArrowRight' }, { on: 'key:ArrowLeft' });
    const kinds = new Set();
    for (const x of fresh) { if (!innerKinds.has(x.kind)) innerKinds.set(x.kind, new Set()); innerKinds.get(x.kind).add(x.i); }
    for (const x of fresh.sort((a, b) => a.w * a.h - b.w * b.h)) { if (kinds.has(x.kind) || kinds.size >= (depth ? 3 : 8)) continue; kinds.add(x.kind); const id = await tid(x.i); if (!acts.some((y) => y.id === id)) acts.push({ ...press(x), id, kind: x.kind }); }
    const seenHere = new Set(acts.map((x) => x.id).filter(Boolean));
    // Later ones of a kind: only what led onward the first time is tried again, and the way back.
    const later = K && K.samples.length > 1;
    let rest = null;
    for (const a of acts) {
      const key = a.on + '|' + (a.again ? '@' : a.id ?? 0);
      if (later && !K.onward.has(key) && key !== K.back) continue;
      if (!ok()) { drop('budget'); break; }
      if (cur !== C(A) && !(await goto(A))) { say('  within: could not get back to', A, 'from', cur, debug ? JSON.stringify(await page.evaluate(([a, b]) => window.__ptx.diffKeys(a, b), [A, cur]).catch(() => '')) + ' vs F ' + JSON.stringify(await page.evaluate(([a, b]) => window.__ptx.diffKeys(a, b), [F, cur]).catch(() => '')) : ''); break; }
      const r = await perform(a);
      say('  within', depth, a.on, a.id ?? '', a.again ? 'again' : '', r.fail || '', r.nav ? 'nav ' + r.nav : '', r.from, '->', r.to);
      if (r.fail) continue;
      if (r.nav) {
        // A key that leads to another page (a slideshow's next picture has a page of its own).
        if (a.on.startsWith('key:')) rec(A, a.on, 0, A, { h: r.nav });
        // Something that only appeared here and leads to a page: a link in disguise, like the rest of its kind.
        if (a.i != null && !a.again) { navSeen.push([a.i, r.nav, a.kind]); await page.evaluate(([i, href]) => window.__ptx.linked.push([i, href]), [a.i, r.nav]).catch(() => {}); }
        if (lost) return;
        continue;
      }
      if (r.to === C(A)) continue;
      if (r.to !== C(F)) { const m = await page.evaluate(([f, x]) => window.__ptx.stick(f, x), [F, r.to]).catch(() => null); if (m) { took(m); r.to = cur; } }
      if (r.to !== C(F)) await asLooks(r, F, lookF);
      rec(A, a.on, a.id ?? 0, r.to);
      if (a.id) actOf.set(a.on + '|' + a.id, { on: a.on, id: a.id, self: a.self, at: a.at });
      if (cur === C(F)) { if (K && !K.back) K.back = key; continue; }
      // Pressed again it shut, but left a trace (a height of 0 written on it): that is where this
      // thing rests from now on. Make sure it opens from there too.
      if (a.again && !depth) {
        const R = r.to, again = await perform(a);
        if (!again.fail && !again.nav && again.to === C(A)) { rec(R, a.on, a.id, A); const shut = await perform(a); if (!shut.fail && shut.to === C(R)) { rest = R; if (K && !K.back) K.back = key; continue; } }
        // Pressed again it went on to somewhere else again: a slideshow's next (or previous). Walk it
        // round until it comes to a place already seen, so every step is known.
        else if (!again.fail && !again.nav && again.to !== again.from && again.from === C(R)) {
          rec(R, a.on, a.id, again.to);
          const seen = new Set([C(A), C(F), C(R)]);
          let at = again.to, n = 0;
          while (!seen.has(C(at)) && n < 40 && ok() && !lost && Date.now() - t0 < ms * 0.45) { // half the time at most: the rest of the page waits
            seen.add(C(at));
            const s = await perform(a);
            if (s.fail || s.nav || s.to === s.from) break;
            rec(s.from, a.on, a.id, s.to); at = s.to; n++;
          }
          say('  walked round', n + 2, 'steps, back at', C(at));
          continue;
        }
      }
      K?.onward.add(key);
      const R = r.to;
      // Somewhere new with new things to press in it (a folder inside a menu): one more level.
      if (!depth && a.id && r.r?.isNew && ok()) {
        let more = 0;
        for (const x of (await triggers()).list) if (!homeSet.has(x.i) && !seenHere.has(await tid(x.i))) more++;
        if (more) await within(R, A, a.again ? null : { i: a.i, self: a.self }, null, 1);
      }
      // Still no known way back: the same thing pressed again (most menus and folders shut so).
      if (a.id && !a.again && a.on.startsWith('click') && ok() && !way(C(R), C(A)) && (cur === C(R) || (await goto(R)))) {
        const b = await perform(a);
        say('  again', a.id, b.fail || '', b.from, '->', b.to);
        if (!b.fail && !b.nav && b.to !== b.from) rec(R, a.on, a.id, b.to);
      }
    }
    return rest;
  };
  const jump = (r) => (r.box ? { y: Math.round(r.y), b: r.box } : { y: Math.round(r.y) }); // a press that also takes the page somewhere
  const tryOne = async (t, K) => {
    if (away && C(home0) !== C(home) && way(cur, C(home0))) { if (await goto(home0)) { home = home0; away = false; } }
    if (!(await goto(home))) { home0 = home; home = cur; away = true; }
    const a = press(t);
    const r = await perform({ ...a, look: true });
    if (r.fail) { say('cannot press', t.kind.slice(0, 60), JSON.stringify(t.txt), r.fail); return drop(r.fail); }
    if (r.nav) { K.links++; K.linkSeen.push([t.i, r.nav]); drop('link'); if (K.list.length === 1) navKinds.push([K.key, r.nav]); say('leads to', t.kind.slice(0, 50), r.nav); await page.evaluate(([i, href]) => window.__ptx.linked.push([i, href]), [t.i, r.nav]).catch(() => {}); return; }
    const id = await tid(t.i);
    if (r.to === r.from) {
      if (Math.abs(r.r.dy) > 120) { rec(r.from, a.on, id, r.from, jump(r.r)); st.captured++; await page.evaluate(() => window.scrollTo(0, 0)); return; }
      K.same++; drop('nochange'); pending = { from: r.from, on: a.on, id };
      return;
    }
    pending = null;
    rec(r.from, a.on, id, r.to, Math.abs(r.r.dy) > 120 ? jump(r.r) : undefined);
    actOf.set(a.on + '|' + id, { ...a, id });
    st.captured++;
    // Where resting the mouse on it changed something that the press then undid, the press also
    // counts from the state before the mouse came (a finger never rests).
    const clean = r.pre != null && r.pre !== r.from && (await page.evaluate(([h, f, x]) => window.__ptx.clean(h, f, x), [r.from, r.pre, r.to]).catch(() => false));
    if (clean) rec(r.pre, a.on, id, r.to);
    K.samples.push([t.i, clean ? r.pre : r.from, r.to, r.pre != null ? r.from : null]);
    if (r.r?.adds) K.overlay = true;
    say('press', t.kind.slice(0, 50), JSON.stringify(t.txt), r.from, '->', r.to);
    const rest = await within(r.to, r.from, t, K, 0, r.lookFrom);
    if (lost) return;
    if (rest != null && cur === C(rest)) { home = cur; return; }
    if (!(await goto(r.from)) && !(await asLooks({ to: cur }, r.from, r.lookFrom), cur === C(r.from))) { drop('norestore'); say('could not get back from', cur, 'to', r.from, debug ? await page.evaluate(([a, b]) => window.__ptx.diffKeys(a, b), [r.from, cur]).catch(() => '') : ''); }
    // A wide thing that is one of a kind may do different things on its two halves (a slideshow).
    if (!t.self && t.w > 300 && K.list.length < 3 && ok() && cur === C(r.from)) {
      const L = await perform({ ...a, fx: 0.12 });
      if (!L.fail && !L.nav && L.to !== L.from) {
        const sL = L.to;
        if (await goto(r.from)) {
          const R = await perform({ ...a, fx: 0.88 });
          if (!R.fail && !R.nav && R.to !== R.from && R.to !== sL) { rec(r.from, 'click<', id, sL); rec(r.from, 'click>', id, R.to); actOf.set('click<|' + id, { ...a, fx: 0.12 }); actOf.set('click>|' + id, { ...a, fx: 0.88 }); K.halves = true; }
          await goto(r.from);
        }
      }
    }
  };

  try {
    await page.evaluate(pageLib, {});
    // 1. Things that move with nobody touching them. A script redrawing all the time is told
    // apart and left alone; slow clocks are stopped, then rung by hand to see what each ring does.
    await page.evaluate(() => window.__ptx.watch(500));
    const clocks = await page.evaluate(() => window.__ptx.hold());
    if (clocks > 0) {
      await arrive(200, 1200);
      await sync();
      const first = cur;
      for (let i = 0, at = cur; i < 24; i++) {
        const dt = await page.evaluate(() => { window.__ptx.begin(); return window.__ptx.ring(); });
        if (!dt) break;
        await arrive(250, 2500);
        if (cur === at) break;
        T.push([at, 'timer', dt, cur]);
        st.auto++;
        if (!chain.includes(at)) chain.push(at);
        at = cur;
        if (cur === first) break;
        // Not seen to come round within the time allowed: the copy starts over from the first.
        if (i === 23 || Date.now() - t0 >= 9000) { chain.push(cur); T.push([cur, 'timer', dt, first, { syn: 1 }]); break; }
      }
      if (st.auto) say('moves by itself:', st.auto, 'steps');
    }
    // Galleries that run sideways and turn with the mouse wheel (Format): which boxes move, and how far.
    try {
      const wide = await page.evaluate(() => window.__ptx.wide());
      if (wide.length) {
        // Measured per device pixel: some sites move the gallery by the wheel's turn over the screen's pixel density.
        const [y0, dpr] = await page.evaluate(() => [scrollY, devicePixelRatio || 1]);
        for (const i of wide) {
          const pt = await page.evaluate((n) => { const el = window.__ptx.trig[n], r = el.getBoundingClientRect(); if (r.top < 0 || r.bottom > innerHeight) el.scrollIntoView({ block: 'center', behavior: 'instant' }); const q = el.getBoundingClientRect(); return { x: Math.max(2, Math.min(innerWidth - 2, q.left + q.width / 2)), y: Math.max(2, Math.min(innerHeight - 2, q.top + q.height / 2)) }; }, i);
          const before = await page.evaluate((l) => window.__ptx.lefts(l), wide), sy = await page.evaluate(() => scrollY);
          await page.mouse.move(pt.x, pt.y);
          await page.mouse.wheel(0, 300);
          // Some ease into place: wait until they stand still.
          let after = before;
          for (let w = 0, still = 0; w < 14 && still < 2; w++) { await page.waitForTimeout(150); const now = await page.evaluate((l) => window.__ptx.lefts(l), wide); still = now.join() === after.join() && w >= 2 ? still + 1 : 0; after = now; }
          wide.forEach((j, k) => { const dx = after[k] - before[k]; if (dx > 40 && !wheel.some((w) => w[0] === j)) wheel.push([j, Math.round((dx / 300) * dpr * 10) / 10]); });
          await page.evaluate(([l, yy, s]) => { for (const n of l) { const el = window.__ptx.trig[n]; if (el) el.scrollLeft = 0; } window.scrollTo(0, s); }, [wide, y0, sy]);
          if (wheel.length) break;
        }
        await page.evaluate((yy) => window.scrollTo(0, yy), y0);
        if (wheel.length) { say('turns sideways with the wheel:', JSON.stringify(wheel)); await page.waitForTimeout(300); await sync(true); }
      }
    } catch (e) { say('wheel', e.message); }
    home = cur;
    if (!phone) await page.mouse.move(1, 1).catch(() => {});
    looks.set(C(home), await look());
    // 2. Everything that can be pressed, one of each kind first.
    const found = await triggers();
    st.found = found.list.length;
    if (found.unsafe) drop('unsafe', found.unsafe);
    const kinds = new Map();
    for (const t of found.list) { homeSet.add(t.i); if (!kinds.has(t.kind)) kinds.set(t.kind, { linkSeen: [], key: (phone ? 'p ' : 'd ') + t.kind, list: [], samples: [], same: 0, links: 0, onward: new Set(), back: null, general: 0 }); kinds.get(t.kind).list.push(t); }
    // (linky: on an earlier page that kind turned out to be links by a rule, found in one or two presses.)
    // A menu's button first (seldom more than one press, and on a phone the way to every page), then what steps along (previous, next, the halves of a slideshow): it seldom changes the page
    // for good. What opens something (a grid of thumbnails over the slideshow) may leave no way back.
    const stepper = (K) => /\b(prev|previous|next|left|right|arrow|forward|back)\b|-(prev|next|left|right)\b|(prev|next|left|right)-/i.test(K.key + ' ' + (K.list[0].txt || ''));
    { const all = [...kinds.entries()]; const menuish = (K) => /\b(menu|burger|hamburger)\b|nav-?toggle|menu-?toggle/i.test(K.key + ' ' + (K.list[0].txt || '')) && K.list.length <= 2; const rank = (K) => (menuish(K) ? 3 : memo.get('linky|' + K.key) ? 2 : stepper(K) ? 1 : 0); all.sort((a, b) => rank(b[1]) - rank(a[1])); kinds.clear(); for (const [k, v] of all) kinds.set(k, v); }
    const done = new Set();
    // Learnt on earlier pages of the site: a thing of one of a kind that went to the page a key goes
    // to, or always to the same address, is made a link without pressing it (pages of a series).
    {
      const learnt = [...kinds.values()].filter((K) => K.list.length === 1 && memo.get('nav|' + K.key)?.n >= 2);
      if (learnt.some((K) => memo.get('nav|' + K.key).rule.startsWith('key|'))) await probeKeys();
      for (const K of learnt) {
        const rule = memo.get('nav|' + K.key).rule, href = rule.startsWith('key|') ? keyNav[rule.slice(4)] : rule.slice(4);
        if (!href) continue;
        const t = K.list[0];
        done.add(t.i); K.links++; drop('link'); links.push(href); navKinds.push([K.key, href]);
        await page.evaluate(([i, h]) => window.__ptx.linked.push([i, h]), [t.i, href]).catch(() => {});
        say('leads to (learnt)', t.kind.slice(0, 50), href);
      }
    }
    const pass = async (pick) => {
      for (const K of kinds.values()) {
        for (const t of pick(K)) {
          if (done.has(t.i)) continue;
          if ((K.same >= 2 || memo.get(K.key) >= 2) && !K.samples.length) { drop('nochange'); done.add(t.i); continue; } // the rest of a kind that does nothing (here, or on two pages before this one)
          if (K.general) { continue; }
          if (K.links >= 1 && !K.ruled && (K.links >= 2 || !K.keyTried)) {
            if (K.links >= 2) K.ruled = true;
            K.keyTried = true;
            let more = K.links >= 2 ? await page.evaluate(([m, seen]) => window.__ptx.hashLinks(m, seen), [K.list.map((x) => x.i), K.linkSeen]).catch(() => null) : null;
            if (!more) more = await page.evaluate(([m, seen]) => window.__ptx.keyLinks(m, seen), [K.list.map((x) => x.i), K.linkSeen]).catch(() => null);
            if (more && !more.length) more = null;
            if (more) { memo.set('linky|' + K.key, 1); links.push(...more); drop('link', more.length); st.worked = (st.worked || 0) + more.length; for (const x of K.list) done.add(x.i); continue; }
          }
          // A share of the time is kept for resting the mouse on things (desktop), which comes after.
          if (!ok()) return;
          if (!phone && Date.now() - t0 > ms * 0.8 && !(stepper(K) && t === K.list[0])) continue; // steps along (often to the next page) are cheap
          done.add(t.i);
          await tryOne(t, K).catch((e) => { say('failed', e.message.split('\n').slice(0, 6).join(' | ')); drop('error'); if (/context was destroyed|reading '(now|arrive)'|closed/.test(e.message)) lost = true; });
          if (lost) return;
          if (K.samples.length === 2 && K.list.length > 2 && !K.general) {
            K.general = await page.evaluate(([m, p, q]) => window.__ptx.alike(m, p, q), [K.list.map((x) => x.i), K.samples[0], K.samples[1]]).catch(() => 0);
            if (!K.general && K.overlay) K.general = await page.evaluate(([m, s]) => window.__ptx.template(m, s), [K.list.map((x) => x.i), K.samples]).catch(() => 0);
            say('kind', K.list.length, 'alike:', K.general, K.general ? '' : await page.evaluate(() => window.__ptx.err || '').catch(() => ''));
          }
        }
      }
    };
    await pass((K) => K.list.slice(0, 1));
    await pass((K) => K.list.slice(1, 2));
    // The last of a kind too: it shows what "next" does at the end of the row.
    for (const K of kinds.values()) if (K.general && K.list.length > 2 && ok() && !lost) { const t = K.list[K.list.length - 1]; done.add(t.i); const g = K.general; K.general = 0; await tryOne(t, K).catch(() => {}); K.general = g; }
    await pass((K) => K.list);
    for (const K of kinds.values()) {
      const left = K.list.filter((t) => !done.has(t.i)).length;
      // One picture of a gallery pressed (no time for more): its overlay may still serve for the rest.
      if (!K.general && K.overlay && K.samples.length === 1 && K.list.length >= 2) { K.general = await page.evaluate(([m, s]) => window.__ptx.template(m, s), [K.list.map((x) => x.i), K.samples]).catch(() => 0); say('one-sample template', K.kind?.slice(0, 40) || K.key.slice(0, 40), K.general, K.general ? '' : await page.evaluate(() => window.__ptx.err || '').catch(() => '')); }
      if (!K.samples.length && !K.links && (K.same >= 2 || (K.same && K.same === K.list.length) || memo.get(K.key) >= 2)) inert.push(...K.list.map((t) => t.i));
      memo.set(K.key, K.samples.length ? -99 : K.same ? (memo.get(K.key) || 0) + 1 : memo.get(K.key) || 0);
      if (K.general === 3) { tfams.push({ on: K.list[0].self ? 'clickself' : 'click', members: K.list.map((t) => t.i), samples: K.samples }); if (left && K.list[0].why !== 'button') boxes.push(K.list.map((t) => t.i)); st.filled = (st.filled || 0) + left; }
      else if (!K.general && K.overlay && left && K.list.length > 2 && K.list[0].why !== 'button') { boxes.push(K.list.map((t) => t.i)); st.plain = (st.plain || 0) + left; drop('budget', 0); }
      else if (K.general && K.samples.length >= 2) { fams.push({ on: K.list[0].self ? 'clickself' : 'click', members: K.list.map((t) => t.i), samples: K.samples, ord: K.general }); st.worked = (st.worked || 0) + left; } else if (left) drop(lost ? 'lost' : 'budget', left);
      if (st.dropped.budget === 0) delete st.dropped.budget;
      // The same for what resting the mouse on them does.
      const hs = K.list.map((t) => hovSample.get(t.i)).filter(Boolean);
      if (hs.length >= 2 && K.list.length > 2) { const g = await page.evaluate(([m, p, q]) => window.__ptx.alike(m, p, q), [K.list.map((x) => x.i), hs[0], hs[1]]).catch(() => 0); if (g) fams.push({ on: 'enter', members: K.list.map((t) => t.i), samples: hs, ord: g }); }
    }
    // Keys on the page as it stands: some sites go to the next or previous page with the arrows.
    if (!keysDone) await probeKeys();
    // What led to another page here, and whether it went where a key went or always to one address:
    // two pages alike in that, and the pages after are told without pressing (see `learnt`).
    for (const [k, url] of navKinds) {
      const on = Object.keys(keyNav).find((o) => keyOf(keyNav[o]) === keyOf(url));
      const rule = on ? 'key|' + on : 'url|' + url, was = memo.get('nav|' + k);
      memo.set('nav|' + k, was && was.rule === rule ? { rule, n: was.n + 1 } : { rule, n: 1 });
    }
    // 3. Things that answer to the mouse resting on them without being pressable (desktop only).
    if (!phone && ok()) {
      await goto(home);
      const vh = page.viewportSize().height;
      // Anywhere on the page (the pointer is brought to it), pressable or not, unless resting on it was already seen to do something.
      const hovIds = new Set(T.filter((t) => t[1] === 'enter').map((t) => t[2]));
      const hov = [];
      for (const t of (await triggers(true)).list) if (!hovIds.has(await tid(t.i))) hov.push(t);
      const rank = (t) => (t.top > vh * 1.5 ? 2 : 0) + (/^h:(li|button|[a-z]+-[a-z-]+)\b|menu|nav|dropdown/i.test(t.kind) ? 0 : 1);
      hov.sort((a, b) => rank(a) - rank(b));
      const hk = new Map();
      for (const t of hov) { if (!hk.has(t.kind)) hk.set(t.kind, []); hk.get(t.kind).push(t); }
      let tried = 0;
      for (const list of hk.values()) {
        if (tried >= 24 || !ok()) break;
        tried++;
        const samples = [];
        let idle = 0;
        // A menu's first item may open nothing where the next opens a sub-menu: up to three are tried.
        for (const t of [list[0], list[1], list[list.length - 1]].filter((x, i, a) => x && a.indexOf(x) === i)) {
          if (idle >= 2 || !ok()) break;
          if (cur !== C(home) && !(await goto(home))) break;
          const r = await perform({ on: 'enter', i: t.i });
          if (r.fail || r.nav) break;
          say('  hover', t.kind.slice(0, 50), JSON.stringify(t.txt), r.from, '->', r.to);
          if (r.to === r.from) { idle++; continue; }
          const id = await tid(t.i);
          rec(r.from, 'enter', id, r.to); actOf.set('enter|' + id, { on: 'enter', i: t.i });
          st.hover++;
          samples.push([t.i, r.from, r.to]);
          const b = await perform({ on: 'leave' });
          if (b.to !== b.from) rec(b.from, 'leave', id, b.to);
        }
        if (samples.length >= 2 && list.length > 2) {
          const g = await page.evaluate(([m, p, q]) => window.__ptx.alike(m, p, q), [list.map((x) => x.i), samples[0], samples[1]]).catch(() => 0);
          if (g) fams.push({ on: 'enter', members: list.map((t) => t.i), samples, ord: g });
        }
      }
    }
    // Links in disguise found inside opened states: the rest of their kind, by the same rule.
    for (const [i, , kind] of navSeen) {
      const members = [...(innerKinds.get(kind) || [])];
      if (members.length < 2) continue;
      const more = await page.evaluate(([m, seen]) => window.__ptx.keyLinks(m, seen), [members, navSeen.filter((x) => x[2] === kind).map((x) => [x[0], x[1]])]).catch(() => null);
      if (more?.length) { links.push(...more); st.worked = (st.worked || 0) + more.length; innerKinds.delete(kind); say('links by key:', kind.slice(0, 40), more.length); }
    }
    if (chain.length > 1) { const more = await page.evaluate(([c, t]) => window.__ptx.chainRules(c, t), [chain, T]).catch(() => []); for (const t of more) rec(t[0], t[1], t[2], t[3], t[4]); }
    // A control seen to undo, step for step, what another was walked round through (previous against
    // next): it does so all the way round.
    {
      const by = new Map();
      for (const t of T) { if (t[4] || !t[2] || /^(timer|enter|leave)$/.test(t[1])) continue; const k = t[1] + '|' + t[2]; if (!by.has(k)) by.set(k, []); by.get(k).push([C(t[0]), C(t[3])]); }
      for (const [p, E] of by) {
        if (E.length < 3) continue;
        for (const [q, Q] of by) {
          if (q === p || !Q.length || Q.length >= E.length || !Q.every(([x, y]) => E.some(([a, b]) => a === y && b === x))) continue;
          const on = q.slice(0, q.indexOf('|')), id = q.slice(q.indexOf('|') + 1);
          for (const [a, b] of E) rec(b, on, id, a);
          say('  undoes', q, 'what', p, 'did:', E.length, 'steps');
        }
      }
    }
    // Leaving again, for the things the mouse came to rest on while pressing.
    for (const [id, [before, over]] of hovered) if (!T.some((t) => t[1] === 'leave' && t[2] === id)) T.push([over, 'leave', id, before]);
    if (!lost) await goto(0).catch(() => {});
    // Something was seen moving by itself only once the pressing had begun: its round is recorded now.
    if (!lost && !st.auto && cur === 0 && autoSeen && Date.now() - t0 < ms + 9000) {
      took(await page.evaluate(() => window.__ptx.unvol()));
      const cyc = await page.evaluate(() => window.__ptx.cycle(8000));
      tidyCycle(cyc);
      for (const [a, dt, b] of cyc) T.push([a, 'timer', dt, b]);
      st.auto = cyc.length;
      say('moves by itself (seen late):', cyc.length, 'steps');
    }
  } catch (e) {
    say('stopped:', String(e.message || e).split('\n')[0]);
    st.error = String(e.message || e).split('\n')[0].slice(0, 120);
  }
  await page.unroute('**/*', onRoute).catch(() => {});
  page.off('request', onReq); page.off('requestfinished', offReq); page.off('requestfailed', offReq);
  page.off('dialog', onDialog); page.off('popup', onPopup); page.off('download', onDownload);
  st.presses = used;
  st.ms = Date.now() - t0;
  // Only a true round counts as moving by itself: every step leads to another, none faster than a
  // slideshow would go. Anything else (a mark that follows the scrolling, a one-off) is not replayed.
  { const tm = T.filter((t) => t[1] === 'timer');
    if (tm.length && !(tm.length > 1 && tm.every((t) => t[2] >= 600 && tm.some((u) => C(u[0]) === C(t[3]))))) { for (const t of tm) T.splice(T.indexOf(t), 1); st.auto = 0; say('not a round, left out:', tm.length, 'steps'); } }
  if (lost) st.lost = true;
  // Hand over, and put the page back as it stood (once now, so pictures can settle; once more as it is written).
  const alive = await page.evaluate((f) => {
    if (!window.__ptx) return false;
    window.__ptx.final = f;
    window.scrollTo(0, 0);
    window.__ptx.restore();
    return true;
  }, { T, fams, tfams, boxes, inert, wheel, stats: st }).catch(() => false);
  if (!phone) await page.mouse.move(1, 1).catch(() => {});
  if (alive) await page.evaluate(() => Promise.race([Promise.all([...document.images].filter((i) => !i.complete && i.getBoundingClientRect().top < innerHeight * 2).map((i) => new Promise((r) => { i.addEventListener('load', r); i.addEventListener('error', r); }))), new Promise((r) => setTimeout(r, 600))])).catch(() => {});
  await page.waitForTimeout(120);
  return { stats: st, links: [...new Set(links)], alive };
}
