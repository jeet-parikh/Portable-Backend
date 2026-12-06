// Portable: the copied site's own scripts are gone, so this makes the copy behave.
//
// 1. REPLAY. When the copy was made each page was tried out in a real browser (clone-states.mjs):
//    everything that could be pressed was pressed and what that did to the page was written into
//    it. That record is replayed here. It sits at the end of each page:
//
//    <script type="application/json" id="pt-states">    { v, S, T, F?, W?, mid?, old?, scroll? }
//    <script type="text/pt-html" data-pt-f="N">          a piece of page that some state puts in
//
//    S  states. S[0] is the page as saved ({}); every other one lists how it differs from that:
//         "c|id|name": 1|0        class name on / off
//         "s|id|prop": value|null inline style property set / taken off
//         "a|id|attr": value|null any other attribute
//         "t|id|k": text          the k-th run of words directly inside (old[key] = what it said)
//         "r|id": 1               taken out of the page
//         "m|id": "parent|before" moved
//         "f|parent|before": N    piece N put into parent, before `before` (or at the end)
//         "p|id": 1|0             a film or sound playing / stopped
//         "u": "?query#hash"      the address shown (so Back shuts what was opened)
//       id is an element's data-pt-id; "id^" means its shadow root.
//    T  transitions [from, on, target, to, extra?]. on: click | click< | click> (left/right half)
//       | clickself (on the element itself, not what is in it) | enter | leave | key:Escape |
//       key:ArrowRight | key:ArrowLeft | timer (target = milliseconds). extra {h}: go to that page; {y, b}: scroll
//       there (b: the box that scrolls, when it is not the window); {syn}: a slideshow's last
//       step back to its first, when the original was not watched that long.
//       A transition applies whenever the parts of the page it changes stand as they did in
//       `from`, so two things opened independently do not get in each other's way.
//    F  families: things of one kind of which only some were pressed. { on, t: T index of the one
//       pressed, o: members in page order, c: {member: state} for those pressed, k/i: strings and
//       ids in that one's states to swap, m: {member: [strings, ids]} what to swap them for,
//       r: [[on, target|"@", "b"|n]] what works inside any member's state: back, or n along }.
//       States made this way were not seen in the original: marked syn.
//       x: 1 marks a gallery template: k are pieces of strings (file names, slugs) swapped inside
//       longer strings, d: [offsets] the neighbours that state shows as well (-1 = previous),
//       a: {member: width/height} so a picture keeps its own shape in the large view.
//    L  groups of pictures that open large in the original in a way that could not be worked out
//       from one to the next: the plain viewer below shows them.   N  ids of things pressed on the
//       original that did nothing there: the fallbacks leave them alone.
//    W  [[id, k]] boxes that the original's script scrolled sideways by k/devicePixelRatio pixels per pixel of wheel.
//    mid    {state: [[id, "class"|"style", value]]} a look held for a moment on the way in (fades).
//    scroll { box: id|0, list: [[id, [[from, add, drop]...]|0, {prop: [[y, value]...]}|0]] }
//
// 2. FALLBACKS, for pages copied before that record existed or things it did not reach: a few
//    hand-written patterns. They stand aside for anything the record covers.
(() => {
  const deep = (root, fn) => { for (const el of root.querySelectorAll('*')) { fn(el); if (el.shadowRoot) deep(el.shadowRoot, fn); } };

  // A Cargo 3 project copied open over the home page (an overlay): its Close, Escape, or a click on the dimmed page
  // around it go back to what was under it, as on the original.
  {
    const ov = document.querySelector('.overlay-content.overlay-open');
    if (ov && location.pathname !== '/') {
      const out = () => { location.href = '/'; };
      document.addEventListener('click', (e) => {
        if (e.defaultPrevented || e.pt) return;
        const t = e.target;
        const close = t.closest?.('[id$="close" i], [class*="close" i], [aria-label*="close" i]') || (!t.childElementCount && /^\s*(close|×|✕)\s*$/i.test(t.textContent || ''));
        const around = ov.classList.contains('is-content-clickout-overlay') && (t === ov || t.matches?.('.overlay-content > .page'));
        if (close || around) { e.preventDefault(); out(); }
      });
      document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !e.defaultPrevented) out(); });
    }
  }

  // "Copy email address …" buttons: the site's script put the address on the clipboard; so does the copy.
  document.addEventListener('click', (e) => {
    const b = e.target.closest?.('button, [role=button]');
    const say = b && [b.getAttribute('aria-label'), b.getAttribute('title'), b.textContent].filter(Boolean).join(' ');
    if (!say || !/\bcopy\b/i.test(say)) return;
    const what = say.match(/[\w.+-]+@[\w-]+(\.[\w-]+)+|https?:\/\/\S+/)?.[0];
    if (!what || !navigator.clipboard) return;
    navigator.clipboard.writeText(what).then(() => { b.animate([{ opacity: 0.4 }, { opacity: 1 }], { duration: 500 }); }).catch(() => {});
  });

  // Elements that are links without being <a> (custom elements with an href).
  document.addEventListener('click', (e) => {
    if (e.defaultPrevented) return;
    for (const n of e.composedPath()) {
      if (!(n instanceof Element)) continue;
      if (n.tagName === 'A') return;
      if (n.hasAttribute('data-pt-link')) {
        const href = n.getAttribute('href');
        if (n.getAttribute('target') === '_blank' || e.metaKey || e.ctrlKey) window.open(href, '_blank', 'noopener'); else location.href = href;
        e.pt = 1;
        return;
      }
    }
  });
  const css = document.createElement('style');
  css.textContent = '[data-pt-link]{cursor:pointer}';
  document.head.append(css);

  // Drawings: each canvas that held a picture gets it painted back.
  const paint = (root) => {
    for (const c of root.querySelectorAll('canvas[data-pt-img]')) {
      const img = new Image();
      img.onload = () => { try { c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); } catch {} };
      img.src = c.getAttribute('data-pt-img');
    }
    for (const el of root.querySelectorAll('*')) if (el.shadowRoot) paint(el.shadowRoot);
  };
  paint(document);

  // ---------- replay ----------
  let G = null;
  try { G = JSON.parse(document.getElementById('pt-states').textContent); } catch {}
  // An <a> with nowhere to go and nothing recorded for it is a heading in a menu: no hand over it.
  {
    const used = new Set();
    for (const t of G?.T || []) if (t[2]) used.add(String(t[2]));
    for (const f of G?.F || []) { f.o.forEach((x) => used.add(x)); f.r.forEach((r) => used.add(String(r[1]))); }
    for (const a of document.querySelectorAll('a:not([href]):not([data-action]):not([data-folder-id]):not([aria-controls]):not([role])')) {
      const id = a.getAttribute('data-pt-id');
      if ((!id || !used.has(id)) && getComputedStyle(a).cursor === 'pointer') a.style.cursor = 'default';
    }
  }
  const known = new Set(); // ids something is recorded for
  const tracked = new Set(); // elements whose scrolled look is recorded
  const covered = (e) => !!e.pt || e.composedPath().some((n) => n.nodeType === 1 && known.has(n.getAttribute('data-pt-id')));
  const safely = (fn) => (...a) => { try { return fn(...a); } catch {} };
  if (G && G.v === 1) safely(() => {
    const S = G.S, T = G.T, F = G.F || [];
    const cur = {}, undo = {}, index = new Map(), frags = [];
    deep(document, (el) => { const id = el.getAttribute('data-pt-id'); if (id) index.set(id, el); });
    for (const s of document.querySelectorAll('script[data-pt-f]')) frags[s.getAttribute('data-pt-f')] = s.textContent;
    // What was recorded keeps the original addresses (a viewer works each picture's out from them);
    // once the pictures are saved with the site, pt-media says where each one now is. An address
    // put together for a picture at a size nobody saved goes to the saved one sharing its id.
    let media = {};
    try { media = JSON.parse(document.getElementById('pt-media')?.textContent || '{}'); } catch {}
    const mk = Object.keys(media);
    const near = (u) => {
      if (media[u]) return media[u];
      let host; try { host = new URL(u).host; } catch { return null; }
      const segs = u.split(/[/?#&=]/).filter((s) => s.length >= 6).sort((a, b) => b.length - a.length);
      for (const s of segs) {
        const c = mk.filter((k) => k.includes(host) && k.includes(s));
        if (!c.length) continue;
        const score = (k) => segs.filter((x) => k.includes(x)).length * 1000 + k.length;
        return media[c.sort((a, b) => score(b) - score(a))[0]];
      }
      return null;
    };
    const loc = (v) => (mk.length && typeof v === 'string' && v.includes('//') ? v.replace(/https?:\/\/[^\s"'()<>]+/g, (m) => { const t = m.replace(/,+$/, ''), raw = t.replace(/&amp;/g, '&'); const to = near(raw); return to ? to + m.slice(t.length) : m; }) : v);
    const locAll = (root) => { if (mk.length) deep(root, (el) => { for (const a of [...el.attributes]) { const v = loc(a.value); if (v !== a.value) el.setAttribute(a.name, v); } }); };
    const node = (id) => {
      if (!id) return null;
      if (id.endsWith('^')) return node(id.slice(0, -1))?.shadowRoot || null;
      let el = index.get(id);
      if (el?.isConnected) return el;
      el = null;
      deep(document, (x) => { if (!el && x.getAttribute('data-pt-id') === id) el = x; });
      if (el) index.set(id, el);
      return el;
    };
    // Words directly inside an element, as runs of text nodes; read once, before anything moves.
    const runs = {};
    const runOf = (id, k) => {
      if (!runs[id]) { const out = []; let r = null; for (const c of node(id)?.childNodes || []) { if (c.nodeType === 3) { if (!r) out.push((r = [])); r.push(c); } else r = null; } runs[id] = out.filter((x) => x.some((t) => t.data)); }
      return runs[id][k];
    };
    for (const d of S) for (const k in d) if (k[0] === 't') runOf(k.split('|')[1], 0);
    // A piece of page from its text. Shadow trees written as <template shadowrootmode> come alive.
    const build = (html) => {
      const t = document.createElement('template');
      if (t.setHTMLUnsafe) t.setHTMLUnsafe(html); else t.innerHTML = html;
      const grow = (root) => { for (const el of [...root.querySelectorAll('template[shadowrootmode]')]) { const host = el.parentNode; if (host.nodeType === 1 && !host.shadowRoot) { const sr = host.attachShadow({ mode: 'open' }); sr.append(el.content); el.remove(); grow(sr); } } root.querySelectorAll('*').forEach((el) => el.shadowRoot && grow(el.shadowRoot)); };
      grow(t.content);
      return t.content;
    };
    let twoStep = []; // looks to hold for one frame before the final one
    const put = (k, v) => {
      if (k in undo) { undo[k](); delete undo[k]; }
      delete cur[k];
      if (v === undefined) return;
      cur[k] = v;
      const p = k.split('|'), t = p[0], n = t === 'u' ? null : node(p[1]);
      if (!n && t !== 'u') return;
      const name = p.slice(2).join('|');
      if (t === 'c') { const had = n.classList.contains(name); n.classList.toggle(name, !!v); undo[k] = () => n.classList.toggle(name, had); }
      else if (t === 's') {
        const was = n.style.getPropertyValue(name), pri = n.style.getPropertyPriority(name);
        setStyle(n, name, v);
        undo[k] = () => (was ? n.style.setProperty(name, was, pri) : n.style.removeProperty(name));
      } else if (t === 'a') { const was = n.getAttribute(name); if (v == null) n.removeAttribute(name); else n.setAttribute(name, loc(v)); undo[k] = () => (was == null ? n.removeAttribute(name) : n.setAttribute(name, was)); }
      else if (t === 't') { const r = runOf(p[1], Number(p[2])); if (!r || (G.old?.[k] != null && r.map((x) => x.data).join('') !== G.old[k])) return; const was = r.map((x) => x.data); r.forEach((x, i) => { x.data = i ? '' : v; }); undo[k] = () => r.forEach((x, i) => { x.data = was[i]; }); }
      else if (t === 'r') { const mark = document.createComment(''); n.replaceWith(mark); undo[k] = () => mark.replaceWith(n); }
      else if (t === 'm') { const [pid, bid] = v.split('|'), par = node(pid), b = node(bid), mark = document.createComment(''); if (!par) return; n.before(mark); par.insertBefore(n, b && b.parentNode === par ? b : null); undo[k] = () => mark.replaceWith(n); }
      else if (t === 'f') {
        const b = node(p[2]), frag = build(typeof v === 'number' ? frags[v] || '' : v), nodes = [...frag.childNodes];
        locAll(frag);
        deep(frag, (el) => { for (const [a, real] of [['data-pt-c0', 'class'], ['data-pt-s0', 'style']]) if (el.hasAttribute(a)) { twoStep.push([el, real, el.getAttribute(real)]); el.setAttribute(real, el.getAttribute(a)); el.removeAttribute(a); } });
        n.insertBefore(frag, b && b.parentNode === n ? b : null);
        for (const x of nodes) if (x.nodeType === 1) { paint(x.parentNode); deep(x.parentNode, (el) => { if (el.hasAttribute('data-pt-play')) { el.muted = true; el.play?.().catch(() => {}); } }); break; }
        undo[k] = () => nodes.forEach((x) => x.remove());
      } else if (t === 'p') { v ? (n.muted = true, n.play?.().catch(() => {})) : n.pause?.(); undo[k] = () => (v ? n.pause?.() : n.play?.().catch(() => {})); }
      else if (t === 'u') { const was = location.search + location.hash; history.pushState({ pt: 1 }, '', location.pathname + (v === '?' ? '' : v)); undo[k] = () => { if (history.state?.pt) { quiet = true; history.back(); } else history.replaceState(null, '', location.pathname + was); }; }
    };
    let quiet = false;
    addEventListener('popstate', () => { if (quiet) { quiet = false; return; } if ('u' in cur) reset(); });
    const ORDER = 'utrmfasc';
    const diff = (A, B) => { const ks = []; for (const k in A) if (A[k] !== B[k]) ks.push(k); for (const k in B) if (!(k in A)) ks.push(k); return ks.sort((x, y) => ORDER.indexOf(x[0]) - ORDER.indexOf(y[0])); };
    // How well a transition fits the page as it stands: every part it changes must stand as in
    // A (or already as in B), and at least one as in A. 0: does not apply.
    const fit = (A, B) => { let n = 0; for (const k of diff(A, B)) { if (cur[k] === A[k]) n++; else if (cur[k] !== B[k]) return 0; } return n; };
    const setStyle = (el, p, v) => (v == null ? el.style.removeProperty(p) : el.style.setProperty(p, String(v).replace(/\s*!important$/, ''), /!important$/.test(v) ? 'important' : ''));
    const go = (A, B, mid) => {
      const ks = diff(A, B).filter((k) => cur[k] !== B[k]);
      // A look the original held for a moment on the way (so that a fade has somewhere to start
      // from) is put on first, drawn, and only then replaced by the final one.
      const held = [];
      for (const [id, name, v] of mid || []) { const el = node(id); if (el && ks.some((k) => k.split('|')[1] === id)) { held.push([el, name, el.getAttribute(name)]); el.setAttribute(name, v); } }
      twoStep = [];
      const late = ks.filter((k) => 'asc'.includes(k[0]));
      for (const k of ks) if (!late.includes(k)) safely(put)(k, B[k]);
      if (held.length || twoStep.length) void document.documentElement.offsetHeight;
      for (const [el, name, was] of held) (was == null ? el.removeAttribute(name) : el.setAttribute(name, was));
      for (const k of late) safely(put)(k, B[k]);
      for (const [el, name, v] of twoStep) (v == null ? el.removeAttribute(name) : el.setAttribute(name, v));
      arm();
    };
    const reset = () => { for (const k of Object.keys(cur).reverse()) safely(put)(k, undefined); arm(); };

    // Families: the state for a member nobody pressed, made from the one that was.
    const made = new Map();
    const statesOf = (f, fi, id) => {
      const key = fi + '|' + id;
      if (made.has(key)) return made.get(key);
      const t = T[f.t];
      let pair = null;
      if (id === t[2]) pair = [S[t[0]], S[t[3]]];
      else if (f.c[id] != null) { const own = T.find((x) => x[1] === f.on && x[2] === id && x[3] === f.c[id]); pair = [own ? S[own[0]] : S[t[0]], S[f.c[id]]]; }
      else if (f.m[id]) {
        const [vals, ids] = f.m[id], sv = new Map(), si = new Map(), slotOf = new Map();
        f.k.forEach((a, i) => { if (vals[i]) { sv.set(a, vals[i]); slotOf.set(a, i); } });
        f.i.forEach((a, i) => { if (ids[i]) si.set(a, ids[i]); });
        const idm = (x) => { const b = x.replace(/\^$/, ''), m = si.get(b); return m ? m + (x.endsWith('^') ? '^' : '') : x; };
        // x: the strings are pieces of longer ones (a file's name inside an address); otherwise whole values.
        const keys = f.x ? [...sv.keys()].sort((a, b) => b.length - a.length) : [];
        const rx = keys.length ? new RegExp(keys.map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g') : null;
        const sub = (v) => (f.x ? (rx ? v.replace(rx, (m) => sv.get(m)) : v) : sv.has(v) ? sv.get(v) : v);
        const me = f.o.indexOf(id), n = f.o.length;
        const piece = (pn) => {
          const frag = build(frags[pn] || ''), box = document.createElement('template');
          // Pictures drawn at a size of their own (a lightbox sizes each to fit): sized again for the picture now shown.
          const sized = [];
          // Which picture a piece holds: the first string of the family found on it or inside it.
          const slotIn = (el) => {
            let s = -1;
            const look = (x) => { if (s >= 0 || !rx) return; for (const at of x.attributes || []) { const m = at.value.match(rx); if (m) { s = slotOf.get(m[0]) ?? -1; if (s >= 0) return; } } };
            look(el); if (s < 0) { deep(el, look); if (s < 0 && el.shadowRoot) deep(el.shadowRoot, look); }
            rx && (rx.lastIndex = 0);
            return s;
          };
          if (f.x && f.a) deep(frag, (el) => {
            const st = el.style, w = parseFloat(st?.width), h = parseFloat(st?.height);
            const px = st && /px$/.test(st.width) && /px$/.test(st.height) && w > 0 && h > 0;
            if (el.tagName !== 'IMG' && !px) return;
            const slot = slotIn(el);
            // Its own measurements, which some sites lay the picture out by.
            const a = slot >= 0 ? f.a[(((me + (f.d?.[slot] || 0)) % n) + n) % n] : 0, aw = Number(el.getAttribute('width'));
            if (el.tagName === 'IMG' && a > 0 && aw > 0 && Number(el.getAttribute('height')) > 0) el.setAttribute('height', String(Math.round(aw / a)));
            if (px) sized.push([el, w, h, slot]);
          });
          deep(frag, (el) => {
            let src = false;
            for (const a of [...el.attributes]) { const v = sub(a.value); if (v !== a.value) { el.setAttribute(a.name, v); if (a.name === 'src') src = true; } }
            // A list of sizes that could not be worked out would show the other picture: do without.
            if (!f.x && src && el.hasAttribute('srcset') && !sv.has(el.getAttribute('srcset'))) { el.removeAttribute('srcset'); el.removeAttribute('sizes'); }
            for (const c of el.childNodes) if (c.nodeType === 3) { const v = sub(c.data); if (v !== c.data) c.data = v; }
          });
          if (sized.length) {
            const W = Math.max(...sized.map((x) => x[1])), H = Math.max(...sized.map((x) => x[2]));
            const els = sized.map((x) => x[0]), done = new Map();
            const outer = (el) => { for (let p = el.parentNode; p; p = p.parentNode || p.host) if (els.includes(p)) return p; return null; };
            // A viewer filling the screen leaves the same margin all round as the picture recorded had on its tight side.
            const m = Math.max(0, Math.min((innerWidth - W) / 2, (innerHeight - H) / 2)), full = Math.max(W / innerWidth, H / innerHeight) > 0.6;
            const big = full ? [Math.max(W, innerWidth - 2 * m), Math.max(H, innerHeight - 2 * m)] : [W, H];
            for (const [el, w0, h0, slot] of sized) {
              if (slot < 0) continue;
              const a = f.a[(((me + (f.d?.[slot] || 0)) % n) + n) % n];
              if (!(a > 0)) continue;
              // Only what was shaped like the picture recorded (not the whole viewer around it).
              const a0 = f.a[(((f.o.indexOf(f.i[0]) + (f.d?.[slot] || 0)) % n) + n) % n];
              if (a0 > 0 && Math.abs(w0 / h0 - a0) > 0.04 * a0) continue;
              // Inside its box as large as it goes; a box inside a box of the same size takes the new size, only the outermost moves.
              const up = outer(el), was = up && done.get(up);
              let w, h;
              if (was && Math.abs(was[2] - w0) < 1 && Math.abs(was[3] - h0) < 1) [w, h] = was;
              else { if (Math.abs(a - w0 / h0) < 0.01 && !full) continue; const bx = up ? [w0, h0] : big; w = Math.min(bx[0], bx[1] * a); h = w / a; }
              done.set(el, [w, h, w0, h0]);
              el.style.width = Math.round(w) + 'px'; el.style.height = Math.round(h) + 'px';
              // Lengths the page's own styles size by (--frame-padding: 822px), when they were the old height or width.
              for (const p of [...el.style]) if (p.startsWith('--')) { const t = el.style.getPropertyValue(p).trim(), v = parseFloat(t); if (!/px$/.test(t)) continue; if (Math.abs(v - h0) < 1) el.style.setProperty(p, Math.round(h) + 'px'); else if (Math.abs(v - w0) < 1) el.style.setProperty(p, Math.round(w) + 'px'); }
              if (!up) el.style.translate = `${Math.round((w0 - w) / 2)}px ${Math.round((h0 - h) / 2)}px`;
              el.removeAttribute('data-pt-s0');
            }
          }
          box.content.append(frag);
          const sr = []; deep(box.content, (el) => el.shadowRoot && sr.push(el.shadowRoot));
          return box.getHTML ? box.getHTML({ serializableShadowRoots: true, shadowRoots: sr }) : box.innerHTML;
        };
        const swap = (d) => { const o = {}; for (const k in d) { const p = k.split('|'); if (p[1]) p[1] = idm(p[1]); if (k[0] === 'f' && p[2]) p[2] = idm(p[2]); let v = d[k]; if (k[0] === 'f') v = piece(v); else if (k[0] === 'm') v = v.split('|').map(idm).join('|'); else if (typeof v === 'string') v = sub(v); o[p.join('|')] = v; } return o; };
        pair = [swap(S[t[0]]), swap(S[t[3]])];
      }
      made.set(key, pair);
      return pair;
    };
    const by = {};
    (G.N || []).forEach((id) => known.add(id)); // pressed on the original, did nothing there
    T.forEach((t) => { if (t[1] === 'timer') return; const k = t[1] + '|' + t[2]; (by[k] = by[k] || []).push(t); if (t[2]) known.add(t[2]); });
    F.forEach((f) => { f.o.forEach((id) => known.add(id)); f.r.forEach((r) => r[1] !== '@' && r[1] !== '0' && known.add(r[1])); });
    const fire = (on, id, e) => {
      let best = null, score = 0;
      for (const t of by[on + '|' + id] || []) {
        // A key that went to another page from the page as it stood does not do so over something put in since (a viewer opened).
        if (t[4]?.h && Object.keys(cur).some((k) => k[0] === 'f' && cur[k] != null && !(k in S[t[0]]))) continue;
        // One that changes nothing but scrolls somewhere counts when the page stands as it did then.
        const n = t[0] === t[3] ? (best || !Object.keys(S[t[0]]).every((k) => cur[k] === S[t[0]][k]) ? 0 : 0.5) : fit(S[t[0]], S[t[3]]);
        if (n > score) { best = t; score = n; }
      }
      // A press recorded as changing nothing the first time (the original needed two) goes straight on to its next.
      if (best && best[0] !== best[3] && !best[4] && !diff(S[best[0]], S[best[3]]).length) {
        const then = (by[on + '|' + id] || []).find((t) => t[0] === best[3] && t[3] !== best[3] && diff(S[t[0]], S[t[3]]).length);
        if (then) best = then;
      }
      // A key that leads to another page leads there only if the copy has it (Cargo's arrows also step onto unlisted drafts).
      if (best?.[4]?.h && on.startsWith('key:')) { const h = best[4].h; fetch(h, { method: 'HEAD' }).then((r) => { if (r.ok) location.href = h; }).catch(() => {}); return true; }
      if (best) { if (best[4]?.h) { location.href = best[4].h; return true; } if (best[4]?.y != null) (best[4].b && node(best[4].b) || window).scrollTo({ top: best[4].y, behavior: 'smooth' }); if (best[0] !== best[3]) go(S[best[0]], S[best[3]], G.mid?.[best[3]]); return true; }
      // No such press was recorded from here: is it one of a family?
      for (let fi = 0; fi < F.length; fi++) {
        const f = F[fi];
        if (f.on === on && f.o.includes(id)) { const pr = statesOf(f, fi, id); if (pr && fit(pr[0], pr[1])) { go(pr[0], pr[1], G.mid?.[T[f.t][3]]); return true; } }
        for (const [ron, target, step] of f.r) {
          if (ron !== on || (String(target) !== String(id) && !(target === '@' && f.o.includes(id)))) continue;
          // Which member's state is the page in?
          const at = f.o.findIndex((m) => { if (target === '@' && m !== id) return false; const pr = made.get(fi + '|' + m) || (f.c[m] != null || m === T[f.t][2] ? statesOf(f, fi, m) : null); if (!pr) return false; const ks = diff(pr[0], pr[1]); return ks.length && ks.every((k) => cur[k] === pr[1][k]); });
          if (at < 0) continue;
          const here = statesOf(f, fi, f.o[at]);
          if (step === 'b') { go(here[1], here[0]); return true; }
          const next = statesOf(f, fi, f.o[(at + step + f.o.length) % f.o.length]);
          if (next) { go(here[1], next[1]); return true; }
        }
      }
      // Pressed from a state it was never pressed from (one folder of several, opened first):
      // what it did then, as far as that changes anything now, rather than nothing at all.
      const near = nearest(on, id);
      if (near) { go(S[near[0]], S[near[3]], G.mid?.[near[3]]); return true; }
      return false;
    };
    function nearest(on, id) {
      if (!/^click/.test(on)) return null;
      let pick = null, size = Infinity;
      for (const t of by[on + '|' + id] || []) {
        if (t[0] === t[3] || t[4]?.h) continue;
        const ks = diff(S[t[0]], S[t[3]]);
        if (ks.length < size && ks.some((k) => cur[k] !== S[t[3]][k])) { pick = t; size = ks.length; }
      }
      return pick;
    }
    // A hand shows only over what will answer: pressed on the original to no effect, or nothing
    // recorded and no link, it is a label, and looks like one.
    const answers = (id) => ['click', 'click<', 'click>', 'clickself'].some((on) => (by[on + '|' + id] || []).length) || F.some((f) => f.o.includes(id) || f.r.some((r) => String(r[1]) === id));
    for (const id of G.N || []) { const el = node(id); if (el && !el.closest?.('a[href], button, label, summary, [data-pt-link]') && !answers(id)) el.style.cursor = 'default'; }
    // Something recorded is standing over the page as it came (a viewer, a menu, a panel).
    const isOpen = () => Object.keys(cur).some((k) => /^[ftr]/.test(k) && cur[k] !== undefined);
    const CLOSE = /(^|[\s_-])(close|closer|dismiss|exit|cancel)([\s_-]|$)|close-button|btn-close|icon-close|lightbox-close/i;
    const closeLike = (n) => {
      if (n === document.body || n === document.documentElement) return false;
      const words = [n.getAttribute('aria-label'), n.getAttribute('title'), n.getAttribute('class')?.baseVal ?? n.getAttribute('class'), n.id, n.getAttribute('data-action')].filter(Boolean).join(' ');
      if (CLOSE.test(words)) return true;
      const t = (n.childElementCount ? '' : n.textContent || '').trim();
      return /^(×|✕|✖|x|close)$/i.test(t);
    };
    // Back the way that was recorded, else as the page came.
    const shut = () => { if (!fire('key:Escape', 0)) reset(); };
    // Things that move by themselves.
    let clock = null;
    const arm = () => {
      clearTimeout(clock);
      let best = null, score = 0;
      for (const t of T) if (t[1] === 'timer') { const n = fit(S[t[0]], S[t[3]]); if (n > score) { best = t; score = n; } }
      if (best) clock = setTimeout(safely(() => { if (fit(S[best[0]], S[best[3]])) go(S[best[0]], S[best[3]], G.mid?.[best[3]]); else arm(); }), Math.max(400, best[2]));
    };
    arm();
    // Pictures of a kind that opened large in the original but were not each recorded: the plain viewer below.
    const boxOf = new Map();
    const picIn = (el) => (el.tagName === 'IMG' ? el : el.querySelector('img'));
    for (const group of G.L || []) { const els = group.map(node).filter((el) => el && picIn(el)); els.forEach((el, i) => boxOf.set(el, [els, i])); }
    document.addEventListener('click', safely((e) => {
      if (e.defaultPrevented || e.pt || e.button) return;
      const path = e.composedPath();
      for (let i = 0; i < path.length; i++) {
        const n = path[i];
        if (n.nodeType !== 1) continue;
        const id = n.getAttribute('data-pt-id');
        if (id && known.has(id)) {
          const r = n.getBoundingClientRect();
          if ((n === path[0] && fire('clickself', id)) || fire(e.clientX < r.left + r.width / 2 ? 'click<' : 'click>', id) || fire('click', id)) { e.preventDefault(); e.pt = 1; return; }
        }
        if (boxOf.has(n) && !box) { e.preventDefault(); e.pt = 1; openBox(...boxOf.get(n), picIn); return; }
        // A real link on the way up is what was pressed; nothing further out answers for it.
        if ((n.tagName === 'A' && /^[^#]/.test(n.getAttribute('href') || '') ) || n.hasAttribute('data-pt-link')) return;
      }
      // Nothing recorded answers it. A close button on something put over the page still closes it:
      // the original may have been closed another way while it was tried out (its background, Escape).
      if (isOpen() && path.some((n) => n.nodeType === 1 && closeLike(n))) { e.preventDefault(); e.pt = 1; shut(); }
    }));
    document.addEventListener('keydown', safely((e) => {
      if (e.defaultPrevented || !/^(Escape|ArrowRight|ArrowLeft)$/.test(e.key) || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName || '')) return;
      if (fire('key:' + e.key, 0)) e.pt = 1;
      else if (e.key === 'Escape' && isOpen()) { e.pt = 1; shut(); }
    }));
    let over = [];
    const hover = safely((e) => {
      const now = e.type === 'mouseleave' ? [] : e.composedPath().filter((n) => n.nodeType === 1 && known.has(n.getAttribute('data-pt-id'))).map((n) => n.getAttribute('data-pt-id'));
      for (const id of over) if (!now.includes(id)) fire('leave', id);
      for (const id of now) if (!over.includes(id)) fire('enter', id);
      over = now;
    });
    if (T.some((t) => t[1] === 'enter') || F.some((f) => f.on === 'enter')) { document.addEventListener('mouseover', hover); document.documentElement.addEventListener('mouseleave', hover); }

    // Galleries that run sideways: the wheel turned up or down moves them across, as the original's script did.
    const wide = (G.W || []).map(([id, k]) => [node(id), k]).filter((w) => w[0]);
    if (wide.length) addEventListener('wheel', safely((e) => {
      if (e.defaultPrevented || e.ctrlKey || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      const dy = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? innerHeight : 1), path = e.composedPath();
      let moved = false;
      for (const [el, k] of wide) {
        if (!path.includes(el)) continue;
        const max = el.scrollWidth - el.clientWidth, was = el.scrollLeft;
        el.scrollLeft = Math.max(0, Math.min(max, was + (dy * k) / (devicePixelRatio || 1)));
        if (el.scrollLeft !== was) moved = true;
      }
      if (moved) e.preventDefault();
    }), { passive: false });

    // Looks that follow the scroll position: class names switch at the heights noted, numbers in
    // styles slide between the heights they were read at.
    const sc = G.scroll;
    if (sc) {
      const box = sc.box ? node(sc.box) : null;
      const list = sc.list.map(([id, c, s]) => ({ el: node(id), c, s, at: -1 })).filter((k) => k.el);
      for (const k of list) if (k.c) tracked.add(k.el);
      const NUM = /-?\d*\.?\d+(?:e-?\d+)?/g;
      const mix = (a, b, f) => { if (a == null || b == null || a === b) return f < 1 ? a : b; const na = a.match(NUM), nb = b.match(NUM); if (!na || !nb || na.length !== nb.length || a.replace(NUM, '#') !== b.replace(NUM, '#')) return f < 0.5 ? a : b; let i = 0; return a.replace(NUM, () => { const x = Number(na[i]), y = Number(nb[i++]); return String(Math.round((x + (y - x) * f) * 1000) / 1000); }); };
      let due = false;
      const check = safely(() => {
        due = false;
        const y = box ? box.scrollTop : scrollY;
        for (const k of list) {
          if (k.c) { let at = -1; k.c.forEach((e, i) => { if (y > e[0]) at = i; }); if (at !== k.at) { const was = k.c[k.at], now = k.c[at]; if (was) { for (const c of was[1]) k.el.classList.remove(c); for (const c of was[2]) k.el.classList.add(c); } if (now) { for (const c of now[1]) k.el.classList.add(c); for (const c of now[2]) k.el.classList.remove(c); } k.at = at; } }
          if (k.s) for (const p in k.s) { const v = k.s[p]; let i = 0; while (i < v.length - 2 && y >= v[i + 1][0]) i++; const [y0, a] = v[i], [y1, b] = v[i + 1]; const val = mix(a, b, Math.max(0, Math.min(1, (y - y0) / (y1 - y0 || 1)))); if (val == null) k.el.style.removeProperty(p); else k.el.style.setProperty(p, val.replace(/\s*!important$/, ''), /!important$/.test(val) ? 'important' : ''); }
        }
      });
      (box || window).addEventListener('scroll', () => { if (!due) { due = true; requestAnimationFrame(check); } }, { passive: true });
      check();
    }
  })();

  // ---------- fallbacks ----------
  // Squarespace: the phone menu, and the folders inside it.
  document.addEventListener('click', (e) => {
    const t = e.target instanceof Element ? e.target : null;
    if (!t || e.defaultPrevented || covered(e)) return;
    const burger = t.closest('.header-burger-btn, .burger');
    if (burger && document.querySelector('.header-menu')) {
      const open = !document.body.classList.contains('header--menu-open');
      for (const el of [document.body, ...document.querySelectorAll('.header')]) el.classList.toggle('header--menu-open', open);
      for (const b of document.querySelectorAll('.header-burger-btn, .burger')) b.classList.toggle('burger--active', open);
      return;
    }
    const into = t.closest('.header-menu-nav a[data-folder-id]');
    const back = t.closest('.header-menu-nav a[data-action="back"]');
    if (into || back) {
      e.preventDefault();
      const want = into ? into.getAttribute('data-folder-id') : 'root';
      for (const f of document.querySelectorAll('.header-menu-nav-folder')) f.classList.toggle('header-menu-nav-folder--active', f.getAttribute('data-folder') === want);
    }
  });

  // Galleries whose pictures open large when clicked (the original showed them over the page).
  const LB = '[class*="lightbox-link"], a[data-lightbox], a.sqs-gallery-lightbox';
  let box = null;
  const big = (img) => {
    const src = img.getAttribute('data-image') || img.getAttribute('data-src') || img.currentSrc || img.src;
    return /squarespace-cdn|sqspcdn/.test(src) ? src.replace(/([?&])format=\d+w/, '$1format=2500w') : src;
  };
  const picOfLink = (link) => link.querySelector('img') || link.parentElement?.querySelector('img');
  const openBox = (links, at, picOf = picOfLink) => {
    const pics = links.map(picOf).filter(Boolean);
    if (!pics.length) return;
    let i = Math.max(0, pics.indexOf(picOf(links[at])));
    const bg = getComputedStyle(document.body).backgroundColor;
    const dark = (bg.match(/\d+/g) || [255, 255, 255]).slice(0, 3).reduce((a, b) => a + Number(b), 0) < 380;
    box = document.createElement('div');
    box.setAttribute('role', 'dialog');
    box.style.cssText = `position:fixed;inset:0;z-index:2147483000;background:${/rgba?\(0, 0, 0, 0\)/.test(bg) ? '#fff' : bg};display:flex;align-items:center;justify-content:center;cursor:pointer`;
    const img = document.createElement('img');
    img.style.cssText = 'max-width:calc(100% - 12vw);max-height:calc(100% - 12vh);object-fit:contain';
    const close = document.createElement('button');
    close.textContent = '×'; close.setAttribute('aria-label', 'Close');
    close.style.cssText = `position:absolute;top:18px;right:24px;border:0;background:none;font:300 34px/1 sans-serif;cursor:pointer;color:${dark ? '#fff' : '#000'}`;
    const show = (n) => { i = (n + pics.length) % pics.length; img.src = big(pics[i]); img.alt = pics[i].alt || ''; };
    box.append(img, close);
    box.addEventListener('click', (ev) => { if (ev.target === close) return shut(); show(i + (ev.clientX < innerWidth / 2 ? -1 : 1)); });
    box.show = show; box.at = () => i;
    document.body.append(box);
    document.documentElement.style.overflow = 'hidden';
    show(i);
  };
  const shut = () => { box?.remove(); box = null; document.documentElement.style.overflow = ''; };
  // Only on pages that were never tried out: where they were, the original was seen to do what it
  // does with these links (often: open the picture as a page of its own), and that stands.
  document.addEventListener('click', (e) => {
    const link = !G && e.target instanceof Element && !box && !e.defaultPrevented && !covered(e) ? e.target.closest(LB) : null;
    if (!link) return;
    e.preventDefault();
    const group = link.closest('section, .sqs-gallery, .gallery') || document;
    const links = [...group.querySelectorAll(LB)];
    openBox(links, links.indexOf(link));
  });
  document.addEventListener('keydown', (e) => {
    if (!box) return;
    if (e.key === 'Escape') shut(); else if (e.key === 'ArrowRight') box.show(box.at() + 1); else if (e.key === 'ArrowLeft') box.show(box.at() - 1);
  });

  // Cargo slideshows: a click on the right half goes on, on the left half goes back.
  const slideshows = (root) => {
    for (const g of root.querySelectorAll('gallery-slideshow')) {
      const slides = [...(g.shadowRoot?.querySelectorAll('.slide') || [])].sort((a, b) => parseInt((a.getAttribute('slot') || '').replace(/\D/g, '') || 0, 10) - parseInt((b.getAttribute('slot') || '').replace(/\D/g, '') || 0, 10));
      if (slides.length < 2) continue;
      let i = Math.max(0, slides.findIndex((s) => s.classList.contains('active-slide')));
      const show = (n) => {
        i = (n + slides.length) % slides.length;
        slides.forEach((s, k) => {
          const d = Math.min((k - i + slides.length) % slides.length, (i - k + slides.length) % slides.length);
          s.classList.toggle('active-slide', d === 0); s.classList.toggle('destination-slide', d === 0);
          s.classList.toggle('adjacent-slide', d <= 1); s.classList.toggle('non-adjacent-slide', d > 1);
        });
      };
      // On the document, after the replay above has had its say, so one click is never answered twice.
      document.addEventListener('click', (e) => { if (e.defaultPrevented || covered(e) || !e.composedPath().includes(g) || e.target.closest?.('a')) return; const r = g.getBoundingClientRect(); show(i + (e.clientX < r.left + r.width / 2 ? -1 : 1)); });
      g.style.cursor = 'pointer';
    }
    for (const el of root.querySelectorAll('*')) if (el.shadowRoot) slideshows(el.shadowRoot);
  };
  slideshows(document);

  // Folders that open and shut (menus built from <details> work on their own).
  // Menus whose sub-list is shown by a class on click:
  document.addEventListener('click', (e) => {
    const t = !e.defaultPrevented && !covered(e) && e.target.closest ? e.target.closest('[aria-expanded][aria-controls]') : null;
    if (!t) return;
    const panel = document.getElementById(t.getAttribute('aria-controls'));
    if (!panel) return;
    const open = t.getAttribute('aria-expanded') !== 'true';
    t.setAttribute('aria-expanded', String(open));
    panel.hidden = !open;
  });

  // Looks that change once the page is scrolled (noted when the copy was made).
  const scrolled = [...document.querySelectorAll('[data-pt-scrolled]')].filter((el) => !tracked.has(el)).map((el) => {
    const top = new Set((el.getAttribute('class') || '').split(/\s+/).filter(Boolean));
    const down = new Set(el.getAttribute('data-pt-scrolled').split(/\s+/).filter(Boolean));
    return { el, from: Number(el.getAttribute('data-pt-scrolled-from')) || 50, add: [...down].filter((c) => !top.has(c)), drop: [...top].filter((c) => !down.has(c)), on: false };
  });
  if (scrolled.length) {
    const check = () => {
      for (const k of scrolled) {
        const on = scrollY > k.from;
        if (on === k.on) continue;
        k.on = on;
        for (const c of k.add) k.el.classList.toggle(c, on);
        for (const c of k.drop) k.el.classList.toggle(c, !on);
      }
    };
    addEventListener('scroll', check, { passive: true });
    check();
  }
})();
