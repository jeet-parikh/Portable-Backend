// The script every page of a "live" copy loads first (as /_portable/live.js,
// straight after /_portable/live-manifest.js). A live copy keeps the site's
// own scripts, and those scripts go on asking for things by the addresses
// they had on the original host. This script answers them from the copy:
// every way a page can ask for something (fetch, XMLHttpRequest, setting
// src/srcset/href/poster on an element, new Image(), markup written as text,
// styles set by script) is passed through the manifest, which says where in
// the copy the answer to each recorded request is kept.
//
// How an address is looked up:
//   1. exactly as asked (method + address, and for a POST what was sent)
//   2. ignoring parts that only defeat caching (_rsc, v, t, _, cb, ...)
//   3. for pictures, another size of the same picture (w=, q=, ...)
//   4. for files (the path ends in .js, .css, .jpg, ...), ignoring the query
// A request to the site itself that is not in the manifest is left alone (it
// may be a real file of the copy). A request to another host that the copy
// took files from fails at once instead of reaching the network. Trackers
// are dropped. Nothing here may ever throw into the site's own code.
//
// ---- The edit layer --------------------------------------------------------
// The page is drawn by the site's scripts, so changes the artist makes cannot
// be written into the HTML: the scripts would draw the old words again. They
// are kept in /_portable/edits.json and put back, continuously, by this file:
//
//   {
//     "text":   [ { "old": "Selected works", "new": "Recent works", "page": "/about" } ],
//     "images": [ { "match": "/images/portrait.jpg", "to": "/_portable/uploads/me.jpg" } ]
//   }
//
// text    every piece of text on the page that is `old` (capitals and runs of
//         spaces aside, since a style may show lower case as capitals) is
//         shown as `new`. `page` is the page's original path ("/" for home);
//         leave it out to change the words on every page. One entry per run of
//         text (a text node), so a sentence broken by a link is two entries.
//         Text changes start once the page has loaded, so the site's scripts
//         find the page as they expect it when they first take hold of it.
// images  every picture whose address (as the site asked for it, or as it is
//         kept in the copy) contains `match` is shown from `to` instead: <img>
//         and <source> (src and srcset), film posters, and background pictures
//         set in a style attribute. `match` may be any distinctive part of the
//         address, e.g. the file name; for a picture the site serves in many
//         sizes, the `key` of its group in live.json's `images` matches all of
//         them. (A picture can also be replaced by overwriting its files in
//         the copy, which live.json lists; then no entry is needed here.)
// An empty or absent edits.json changes nothing.
(function () {
  'use strict';
  if (window.__ptLiveOn) return;
  window.__ptLiveOn = true;
  var M = window.__ptLive || {};
  var MAP = M.map || {};            // request -> [path, content type, headers] or path
  var ORIGIN = M.origin || location.origin;   // the original site
  var SAME = {};                    // other addresses of the original site (no www, http)
  (M.same || []).concat([ORIGIN]).forEach(function (o) { SAME[o] = 1; });
  var HOSTS = {};                   // other hosts the copy took files from
  (M.hosts || []).forEach(function (h) { HOSTS[h] = 1; });
  var FILES = {};                   // files of the site kept at their own paths
  (M.files || []).forEach(function (f) { FILES[f] = 1; });
  var NOISE = null;
  try { NOISE = M.noise ? new RegExp(M.noise, 'i') : null; } catch (e) {}
  var BUST = { _rsc: 1, v: 1, t: 1, _: 1, cb: 1, ver: 1, ts: 1, dpl: 1, cachebust: 1, cacheBust: 1, nocache: 1, timestamp: 1, rnd: 1, rand: 1 };
  var SIZE = { w: 1, q: 1, h: 1, width: 1, height: 1, quality: 1, dpr: 1, fit: 1, fm: 1, format: 1, auto: 1, resize: 1, size: 1 };
  var FILE = /\.(js|mjs|css|json|png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf|otf|eot|mp4|webm|mov|m4v|mp3|m4a|wav|ogg|pdf|txt|xml|glb|gltf|wasm|map|vtt|webmanifest)$/i;
  var MISSING = '/_portable/x/missing';
  var EMPTY_GIF = 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==';
  var edits = { text: [], images: [] };

  // On a host that adds a closing slash to folder addresses, /about arrives as /about/. Put the
  // address back as the site had it: its scripts (routers above all) compare against it, and
  // addresses written relative to the page depend on it.
  try {
    var here = location.pathname;
    if (here.length > 1 && here.charAt(here.length - 1) === '/' && M.pages && M.pages[here.slice(0, -1)] === 0) history.replaceState(history.state, '', here.slice(0, -1) + location.search + location.hash);
  } catch (e) {}

  // The same small hash clone-live.mjs uses for what a POST sent.
  function hash(s) {
    var h1 = 0xdeadbeef, h2 = 0x41c6ce57;
    for (var i = 0; i < s.length; i++) { var c = s.charCodeAt(i); h1 = Math.imul(h1 ^ c, 2654435761); h2 = Math.imul(h2 ^ c, 1597334677); }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
  }
  function entry(k) { var e = MAP[k]; return e == null ? null : typeof e === 'string' ? [e] : e; }
  // An address without some of its query: `drop` says which names go; all of them when it is null.
  function without(u, drop, alsoSize) {
    var q = u.indexOf('?');
    if (q < 0) return u;
    if (!drop) return u.slice(0, q);
    var keep = u.slice(q + 1).split('&').filter(function (p) { var n = p.split('=')[0]; return p && !drop[n] && !(alsoSize && SIZE[n]); });
    return u.slice(0, q) + (keep.length ? '?' + keep.join('&') : '');
  }
  // A picture address some sites wrap another in (/_next/image?url=...): the picture itself.
  function inner(u) {
    var m = /[?&]url=([^&]+)/.exec(u);
    if (!m) return null;
    try { return new URL(decodeURIComponent(m[1]), ORIGIN + '/').href; } catch (e) { return null; }
  }
  var index = null;
  function build() {
    index = { bust: {}, size: {}, bare: {} };
    for (var k in MAP) {
      if (k.indexOf('?') < 0 || k.slice(0, 5) === 'POST ') continue;
      var a = without(k, BUST), b = without(k, BUST, true), c = without(k, null);
      (index.bust[a] = index.bust[a] || []).push(k);
      if (/^image\//.test(entry(k)[1] || '')) { var g = inner(b) || b; (index.size[g] = index.size[g] || []).push(k); }
      if (FILE.test(c) && !index.bare[c]) index.bare[c] = k;
    }
  }
  function width(u) { var m = /[?&](?:w|width)=(\d+)/.exec(u); return m ? +m[1] : 0; }
  // Of several recorded answers to nearly the same question, the one asked most nearly the same way.
  function best(list, key, vary) {
    if (list.length === 1) return list[0];
    var pick = list[0], score = -1, w = width(key);
    for (var i = 0; i < list.length; i++) {
      var e = entry(list[i]), s = 0;
      if (vary != null) s += (e[3] || '') === vary ? 4 : 0;
      if (w) { var ew = width(list[i]); s += ew >= w ? 2 - Math.min(1, (ew - w) / 4000) : ew / 8000; }
      if (s > score) { score = s; pick = list[i]; }
    }
    return pick;
  }

  // Where the answer to a request is. Returns { to, e } (serve it from `to`), { fail } (refuse it
  // at once), { drop } (a tracker: pretend it worked) or null (leave the request alone).
  function resolve(raw, method, body, vary) {
    try {
      if (raw == null) return null;
      raw = String(raw);
      if (!raw || /^(data:|blob:|about:|javascript:|mailto:|tel:|#)/i.test(raw)) return null;
      var u = new URL(raw, document.baseURI);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
      var mine = u.origin === location.origin, same = mine || SAME[u.origin] === 1;
      if (mine && u.pathname.indexOf('/_portable/') === 0) return null;
      var key = (same ? ORIGIN : u.origin) + u.pathname + u.search;
      if (NOISE && NOISE.test(key)) return { drop: true };
      method = (method || 'GET').toUpperCase();
      var e = null, k;
      if (method !== 'GET' && method !== 'HEAD') {
        e = (body != null && entry(method + ' ' + key + ' ' + hash(body))) || entry(method + ' ' + key);
        if (e) return { to: e[0], e: e };
        return same ? { fail: true } : HOSTS[u.host] ? { fail: true } : null;
      }
      e = entry(key);
      if (!e && u.search) {
        if (!index) build();
        k = index.bust[without(key, BUST)];
        // A page's data asked for in a way that was never recorded (Next's _rsc): take the nearest
        // recorded answer; with none, fall through so the site's router does a plain page load.
        if (k) e = entry(best(k, key, vary));
        if (!e) { var g = without(key, BUST, true); k = index.size[inner(g) || g]; if (k) e = entry(best(k, key)); }
        if (!e) { var c = without(key, null); if (FILE.test(c)) { k = index.bare[c]; e = k ? entry(k) : FILES[u.pathname] ? [u.pathname] : null; if (!e && !same) e = entry(c); } }
        // A wrapped picture never fetched through the wrapper: the picture itself, if the copy has it.
        if (!e) { var p = inner(key); if (p && p !== key) { var r = resolve(p, 'GET'); if (r && r.to) return r; if (!r && FILES[new URL(p).pathname]) return { to: new URL(p).pathname }; } }
      }
      if (e) return { to: e[0] + u.hash, e: e };
      if (same) return mine ? null : { to: u.pathname + u.search + u.hash };
      return HOSTS[u.host] ? { fail: true } : null;
    } catch (err) { return null; }
  }
  // For an element's address: always something that can be set.
  function local(v, kind) {
    var r = resolve(v, 'GET');
    if (!r) return v;
    if (r.to) return r.to;
    if (r.drop) return kind === 'script' ? 'data:text/javascript,' : kind === 'img' ? EMPTY_GIF : MISSING;
    return MISSING;
  }
  // A srcset, choice by choice (an address may hold commas, so it runs to the next space).
  function eachSrc(v, fn) {
    var out = [], s = String(v);
    for (;;) {
      s = s.replace(/^[\s,]+/, '');
      if (!s) break;
      var u = /^\S+/.exec(s)[0];
      s = s.slice(u.length);
      var d = '';
      if (/,$/.test(u)) u = u.replace(/,+$/, ''); else { d = /^[^,]*/.exec(s)[0]; s = s.slice(d.length); }
      var to = fn(u);
      if (to) out.push(to + (d.trim() ? ' ' + d.trim() : ''));
    }
    return out.join(', ');
  }
  function localSet(v) {
    try {
      var kept = 0, all = 0;
      var out = eachSrc(v, function (u) {
        all++;
        var sw = swap(u, null); if (sw) { kept++; return sw; }
        var r = resolve(u, 'GET');
        if (r && r.to) { kept++; return r.to; }
        if (r) return null;
        // A size of the picture the copy does not have: leave it out and the browser picks from those it has.
        try { var x = new URL(u, document.baseURI); if ((x.origin === location.origin || SAME[x.origin]) && M.files && !FILES[x.pathname] && FILE.test(x.pathname)) return null; } catch (e) {}
        kept++; return u;
      });
      return kept || !all ? out : v;
    } catch (e) { return v; }
  }
  function localCss(text) {
    try {
      if (typeof text !== 'string' || text.indexOf('url(') < 0) return text;
      return text.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g, function (m, q, u) {
        if (/^(data:|blob:|#)/i.test(u)) return m;
        var sw = swap(u, null); if (sw) return 'url("' + sw + '")';
        var r = resolve(u.trim(), 'GET');
        return r && r.to ? 'url("' + r.to + '")' : r ? 'url("' + MISSING + '")' : m;
      });
    } catch (e) { return text; }
  }
  // Markup handed over as text (innerHTML): the addresses in it.
  var ATTR = /(\s(?:src|srcset|poster|href|imagesrcset|xlink:href|style)\s*=\s*)(?:"([^"]*)"|'([^']*)')/gi;
  function localHtml(html) {
    try {
      if (typeof html !== 'string' || html.length < 12 || !/\s(?:src|srcset|poster|href|imagesrcset|style)\s*=/i.test(html)) return html;
      return html.replace(ATTR, function (m, pre, a, b) {
        var v = (a != null ? a : b).replace(/&amp;/g, '&'), name = pre.replace(/[\s=]/g, '').toLowerCase(), out;
        if (name === 'style') out = localCss(v);
        else if (name === 'srcset' || name === 'imagesrcset') out = localSet(v);
        else { var r = resolve(v, 'GET'); out = r && r.to ? r.to : r && name !== 'href' ? MISSING : v; if (name !== 'href') out = swap(v, out) || out; }
        return out === v ? m : pre + '"' + out.replace(/&/g, '&amp;').replace(/"/g, '&quot;') + '"';
      });
    } catch (e) { return html; }
  }

  // ---------- picture changes (the edit layer) ----------
  // The address a changed picture is shown from, or null when it has not been changed.
  var back = null; // where in the copy -> the address the site asked for
  function asked0(kept) {
    if (!back) { back = {}; for (var k in MAP) { var e = entry(k); if (!back[e[0]]) back[e[0]] = k; } }
    return back[String(kept).split('#')[0]] || '';
  }
  // The address as the original site knew it, whichever way it is written here.
  function whole(raw) {
    try { var u = new URL(raw, document.baseURI); return (u.origin === location.origin || SAME[u.origin] ? ORIGIN : u.origin) + u.pathname + u.search; } catch (e) { return ''; }
  }
  function swap(asked, kept) {
    var list = edits.images;
    if (!list.length || !asked) return null;
    var a = String(asked), b = kept ? String(kept) : '';
    for (var i = 0; i < list.length; i++) if (a === list[i].to) return null;
    // Everything this picture may be known by: as asked, as kept, as first asked of the original,
    // and the picture underneath when it was asked for at some size (the key of its group in live.json).
    var c = asked0(b || a) || whole(a), g = inner(c) || without(c, BUST, true), names = [a, b, c, g];
    try { names.push(decodeURIComponent(a)); } catch (e) {}
    for (i = 0; i < list.length; i++) {
      var m = list[i].match;
      if (!m) continue;
      for (var j = 0; j < names.length; j++) if (names[j] && names[j].indexOf(m) >= 0) return list[i].to;
    }
    return null;
  }

  // ---------- fetch ----------
  function head(init, input, name) {
    try {
      var h = (init && init.headers) || (input && typeof input === 'object' && input.headers);
      if (!h) return '';
      if (typeof h.get === 'function') return h.get(name) || '';
      for (var k in h) if (k.toLowerCase() === name) return String(h[k]);
    } catch (e) {}
    return '';
  }
  var oFetch = window.fetch;
  if (oFetch) window.fetch = function (input, init) {
    var r = null, asked = '';
    try {
      asked = typeof input === 'string' ? input : input && input.url ? input.url : String(input);
      var method = (init && init.method) || (input && typeof input === 'object' && input.method) || 'GET';
      var body = init && (typeof init.body === 'string' ? init.body : init.body && typeof URLSearchParams !== 'undefined' && init.body instanceof URLSearchParams ? init.body.toString() : null);
      // What Next sends along with a request for a page's data decides which answer it gets.
      var vary = head(init, input, 'rsc') ? (head(init, input, 'next-router-prefetch') || '0') + '|' + head(init, input, 'next-router-segment-prefetch') : null;
      r = resolve(asked, method, body, vary);
    } catch (e) { r = null; }
    if (!r) return oFetch.apply(this, arguments);
    if (r.drop) return Promise.resolve(new Response(null, { status: 204 }));
    if (r.fail) return Promise.reject(new TypeError('Failed to fetch'));
    var opts = { method: 'GET' };
    try { if (init && init.signal) opts.signal = init.signal; else if (input && input.signal) opts.signal = input.signal; } catch (e) {}
    return oFetch.call(window, r.to, opts).then(function (res) {
      // The static host knows nothing of what the original said about its answer; say it again.
      try {
        if (!res.ok || !r.e) return res;
        var h = new Headers(res.headers), extra = r.e[2] || {};
        if (r.e[1]) h.set('content-type', r.e[1]);
        for (var k in extra) h.set(k, extra[k]);
        var out = new Response(res.body, { status: 200, statusText: 'OK', headers: h });
        var url = new URL(asked, document.baseURI).href;
        Object.defineProperty(out, 'url', { value: url });
        return out;
      } catch (e) { return res; }
    });
  };

  // ---------- XMLHttpRequest ----------
  var XP = window.XMLHttpRequest && XMLHttpRequest.prototype;
  if (XP) {
    var oOpen = XP.open, oSend = XP.send, oGet = XP.getResponseHeader;
    XP.open = function (method, url) {
      var args = [].slice.call(arguments);
      try {
        var m = String(method || 'GET').toUpperCase();
        this.__pt = null;
        if (m === 'GET' || m === 'HEAD') {
          var r = resolve(url, m);
          if (r) { args[1] = r.to || MISSING; this.__pt = { e: r.e }; }
        } else this.__pt = { later: args };
      } catch (e) {}
      return oOpen.apply(this, args);
    };
    XP.send = function (body) {
      try {
        var p = this.__pt;
        if (p && p.later) {
          var r = resolve(p.later[1], p.later[0], typeof body === 'string' ? body : null);
          if (r) { var a = p.later.slice(); a[0] = 'GET'; a[1] = r.to || MISSING; oOpen.apply(this, a); this.__pt = { e: r.e }; return oSend.call(this); }
        }
      } catch (e) {}
      return oSend.apply(this, arguments);
    };
    XP.getResponseHeader = function (name) {
      try { var e = this.__pt && this.__pt.e; if (e && e[1] && String(name).toLowerCase() === 'content-type') return e[1]; } catch (err) {}
      return oGet.apply(this, arguments);
    };
  }

  // ---------- things that would talk to a server that is not there ----------
  try { if (navigator.sendBeacon) navigator.sendBeacon = function () { return true; }; } catch (e) {}
  // A connection that never opens and never complains: nothing retries, nothing is logged.
  function Quiet(url) {
    var t = document.createDocumentFragment();
    this.url = String(url); this.readyState = 0; this.bufferedAmount = 0; this.protocol = ''; this.extensions = ''; this.binaryType = 'blob'; this.withCredentials = false;
    this.onopen = this.onmessage = this.onerror = this.onclose = null;
    this.addEventListener = function () { t.addEventListener.apply(t, arguments); };
    this.removeEventListener = function () { t.removeEventListener.apply(t, arguments); };
    this.dispatchEvent = function (e) { return t.dispatchEvent(e); };
    this.send = function () {};
    this.close = function () { this.readyState = 3; };
  }
  ['WebSocket', 'EventSource'].forEach(function (name) {
    try {
      if (!window[name]) return;
      var F = function (url) { Quiet.call(this, url); };
      F.CONNECTING = 0; F.OPEN = 1; F.CLOSING = 2; F.CLOSED = name === 'WebSocket' ? 3 : 2;
      F.prototype.CONNECTING = 0; F.prototype.OPEN = 1; F.prototype.CLOSING = 2; F.prototype.CLOSED = F.CLOSED;
      window[name] = F;
    } catch (e) {}
  });
  // A service worker of the original would answer from its own store, or from the original host.
  try {
    if (navigator.serviceWorker) {
      navigator.serviceWorker.register = function () { return new Promise(function () {}); };
      navigator.serviceWorker.getRegistrations().then(function (l) { l.forEach(function (r) { r.unregister(); }); }).catch(function () {});
    }
  } catch (e) {}

  // ---------- elements ----------
  var ours = false; // set while this file itself writes an address, so it is not looked up twice
  function patchProp(proto, name, fn) {
    try {
      var d = Object.getOwnPropertyDescriptor(proto, name);
      if (!d || !d.set || !d.configurable) return;
      Object.defineProperty(proto, name, { configurable: true, enumerable: d.enumerable, get: d.get, set: function (v) {
        var out = v;
        if (!ours) { try { out = fn(v, this); } catch (e) { out = v; } }
        return d.set.call(this, out);
      } });
    } catch (e) {}
  }
  var W = window;
  function srcOf(kind) { return function (v) { var to = local(v, kind); return (kind !== 'script' && swap(v, to)) || to; }; }
  function setOf(v) { return localSet(v); }
  function linkHref(v, el) {
    // Only what a <link> loads; where a page says it lives (canonical, alternate) is left alone.
    var rel = (el.getAttribute && el.getAttribute('rel')) || '';
    return /canonical|alternate|author|license|me\b/i.test(rel) ? v : local(v, 'link');
  }
  if (W.HTMLImageElement) { patchProp(HTMLImageElement.prototype, 'src', srcOf('img')); patchProp(HTMLImageElement.prototype, 'srcset', setOf); }
  if (W.HTMLSourceElement) { patchProp(HTMLSourceElement.prototype, 'src', srcOf('img')); patchProp(HTMLSourceElement.prototype, 'srcset', setOf); }
  if (W.HTMLScriptElement) patchProp(HTMLScriptElement.prototype, 'src', srcOf('script'));
  if (W.HTMLLinkElement) { patchProp(HTMLLinkElement.prototype, 'href', linkHref); patchProp(HTMLLinkElement.prototype, 'imageSrcset', setOf); }
  if (W.HTMLMediaElement) patchProp(HTMLMediaElement.prototype, 'src', srcOf('media'));
  if (W.HTMLVideoElement) patchProp(HTMLVideoElement.prototype, 'poster', srcOf('img'));
  if (W.HTMLIFrameElement) patchProp(HTMLIFrameElement.prototype, 'src', function (v) { var r = resolve(v, 'GET'); return r && r.to ? r.to : v; });
  if (W.HTMLTrackElement) patchProp(HTMLTrackElement.prototype, 'src', srcOf('media'));
  var TAGS = { IMG: 'img', SOURCE: 'img', SCRIPT: 'script', LINK: 'link', VIDEO: 'media', AUDIO: 'media', IFRAME: 'frame', TRACK: 'media', image: 'img', use: 'img', INPUT: 'img', EMBED: 'media' };
  function attr(el, name, v) {
    var kind = TAGS[el.tagName];
    if (ours || !kind || v == null) return v;
    var n = String(name).toLowerCase();
    if (n === 'srcset' || n === 'imagesrcset') return localSet(v);
    if (n === 'src' || n === 'poster' || ((n === 'href' || n === 'xlink:href') && kind !== 'frame' && el.tagName !== 'use')) {
      if (kind === 'link') return linkHref(v, el);
      if (kind === 'frame') { var r = resolve(v, 'GET'); return r && r.to ? r.to : v; }
      var to = local(v, kind);
      return (kind !== 'script' && swap(v, to)) || to;
    }
    return v;
  }
  try {
    var EP = Element.prototype, oSet = EP.setAttribute, oSetNS = EP.setAttributeNS;
    EP.setAttribute = function (name, v) {
      var out = v;
      try { out = name === 'style' && typeof v === 'string' ? localCss(v) : attr(this, name, v); } catch (e) { out = v; }
      return oSet.call(this, name, out);
    };
    EP.setAttributeNS = function (ns, name, v) {
      var out = v;
      try { out = attr(this, String(name).replace(/^xlink:/, '') === 'href' ? 'href' : name, v); } catch (e) { out = v; }
      return oSetNS.call(this, ns, name, out);
    };
    patchProp(EP, 'innerHTML', localHtml);
    patchProp(EP, 'outerHTML', localHtml);
    var oAdj = EP.insertAdjacentHTML;
    EP.insertAdjacentHTML = function (where, html) { return oAdj.call(this, where, localHtml(html)); };
  } catch (e) {}
  try {
    var OA = window.Audio;
    if (OA) { window.Audio = function (src) { var a = new OA(); if (src != null) a.src = src; return a; }; window.Audio.prototype = OA.prototype; }
  } catch (e) {}
  ['Worker', 'SharedWorker'].forEach(function (name) {
    try {
      var O = window[name];
      if (!O) return;
      var F = function (url, opts) { var r = null; try { r = resolve(url, 'GET'); } catch (e) {} return new O(r && r.to ? r.to : url, opts); };
      F.prototype = O.prototype;
      window[name] = F;
    } catch (e) {}
  });

  // ---------- styles set by script ----------
  try {
    var SP = CSSStyleDeclaration.prototype, oSetProp = SP.setProperty;
    SP.setProperty = function (name, v, pri) { return oSetProp.call(this, name, typeof v === 'string' ? localCss(v) : v, pri); };
    ['cssText', 'background', 'backgroundImage', 'maskImage', 'webkitMaskImage', 'listStyleImage', 'borderImageSource', 'borderImage', 'content', 'cursor'].forEach(function (p) { patchProp(SP, p, localCss); });
    if (W.CSSStyleSheet) {
      var CP = CSSStyleSheet.prototype;
      ['insertRule', 'replaceSync', 'replace'].forEach(function (fn) {
        var o = CP[fn];
        if (o) CP[fn] = function (text) { var a = [].slice.call(arguments); a[0] = localCss(text); return o.apply(this, a); };
      });
    }
    if (W.FontFace) {
      var OF = window.FontFace;
      window.FontFace = function (family, source, desc) { return new OF(family, typeof source === 'string' ? localCss(source) : source, desc); };
      window.FontFace.prototype = OF.prototype;
    }
  } catch (e) {}

  // In some browsers el.style.backgroundImage = ... cannot be reached through the prototype. There
  // el.style is handed out wrapped, so that an address set that way is looked up like any other.
  try {
    if (!Object.getOwnPropertyDescriptor(CSSStyleDeclaration.prototype, 'backgroundImage') && typeof Proxy === 'function') {
      var wrapped = new WeakMap();
      var handler = {
        get: function (t, p) { var v = t[p]; return typeof v === 'function' ? function () { return v.apply(t, arguments); } : v; },
        set: function (t, p, v) { try { t[p] = typeof v === 'string' && v.indexOf('url(') >= 0 ? localCss(v) : v; } catch (e) {} return true; }
      };
      [W.HTMLElement, W.SVGElement].forEach(function (C) {
        var d = C && Object.getOwnPropertyDescriptor(C.prototype, 'style');
        if (!d || !d.get || !d.configurable) return;
        Object.defineProperty(C.prototype, 'style', { configurable: true, enumerable: d.enumerable,
          get: function () { var st = d.get.call(this), w = wrapped.get(st); if (!w) { w = new Proxy(st, handler); wrapped.set(st, w); } return w; },
          set: function (v) { return d.set ? d.set.call(this, typeof v === 'string' ? localCss(v) : v) : undefined; } });
      });
    }
  } catch (e) {}

  // A link written with the original's full address goes to the same page of the copy.
  document.addEventListener('click', function (ev) {
    try {
      var a = ev.target && ev.target.closest && ev.target.closest('a[href]');
      if (!a || !/^https?:/.test(a.protocol) || a.origin === location.origin || !SAME[a.origin]) return;
      // Only to pages the copy has; a page that was not copied is still read on the original.
      var p = a.pathname.length > 1 ? a.pathname.replace(/\/+$/, '') : '';
      if (p && !(M.pages && p in M.pages) && !FILES[a.pathname]) return;
      ours = true; a.href = a.pathname + a.search + a.hash; ours = false;
    } catch (e) { ours = false; }
  }, true);

  // ---------- what slipped past, and the artist's changes ----------
  var textFor = null, textsOn = false;
  function pageNow() { var p = location.pathname.replace(/\/index\.html?$/i, '/'); return p.length > 1 ? p.replace(/\/+$/, '') : '/'; }
  function texts() {
    var out = {}, any = false, at = pageNow();
    for (var i = 0; i < edits.text.length; i++) {
      var t = edits.text[i];
      if (!t || typeof t.old !== 'string' || typeof t.new !== 'string') continue;
      var pg = t.page ? (t.page.length > 1 ? String(t.page).replace(/\/+$/, '') : '/') : null;
      if (pg && pg !== at) continue;
      out[norm(t.old)] = t.new; any = true;
    }
    return any ? out : null;
  }
  // Words are compared without regard to capitals or runs of spaces: a page often shows in
  // capitals (by a style) what is written in lower case underneath.
  function norm(t) { return String(t).replace(/\s+/g, ' ').trim().toLowerCase(); }
  function fixText(node) {
    var v = node.nodeValue, k = v && norm(v);
    if (!k || !Object.prototype.hasOwnProperty.call(textFor, k) || v.trim() === textFor[k]) return;
    var p = node.parentNode && node.parentNode.nodeName;
    if (p === 'SCRIPT' || p === 'STYLE' || p === 'TEXTAREA') return;
    var to = (/^\s*/.exec(v)[0]) + textFor[k] + (/\s*$/.exec(v)[0]);
    if (to !== v) node.nodeValue = to;
  }
  function fixEl(el) {
    try {
      var tag = el.tagName, kind = TAGS[tag];
      if (kind && kind !== 'frame' && tag !== 'use') {
        var names = tag === 'LINK' ? ['href', 'imagesrcset'] : tag === 'image' ? ['href'] : ['src', 'srcset', 'poster'];
        for (var i = 0; i < names.length; i++) {
          var v = el.getAttribute(names[i]);
          if (!v) continue;
          var to = attr(el, names[i], v);
          if (to !== v) { ours = true; try { oSet.call(el, names[i], to); } finally { ours = false; } }
        }
      } else if (tag === 'STYLE') {
        var t = el.textContent;
        if (t && t.indexOf('url(') >= 0 && /url\(\s*['"]?(?:https?:)?\/\//.test(t)) { var c = localCss(t); if (c !== t) el.textContent = c; }
      }
      var s = el.getAttribute && el.getAttribute('style');
      if (s && s.indexOf('url(') >= 0) { var n = localCss(s); if (n !== s) oSet.call(el, 'style', n); }
    } catch (e) { ours = false; }
  }
  function sweep(root) {
    try {
      if (root.nodeType === 3) { if (textsOn && textFor) fixText(root); return; }
      if (root.nodeType !== 1 && root.nodeType !== 9 && root.nodeType !== 11) return;
      if (root.nodeType === 1) fixEl(root);
      var list = root.querySelectorAll ? root.querySelectorAll('img,source,video,audio,link,image,style,[style*="url("]') : [];
      for (var i = 0; i < list.length; i++) fixEl(list[i]);
      if (textsOn && textFor) { var w = document.createTreeWalker(root, 4), n; while ((n = w.nextNode())) fixText(n); }
    } catch (e) {}
  }
  try {
    new MutationObserver(function (recs) {
      for (var i = 0; i < recs.length; i++) {
        var r = recs[i];
        if (r.type === 'childList') { for (var j = 0; j < r.addedNodes.length; j++) sweep(r.addedNodes[j]); }
        else if (r.type === 'characterData') { if (textsOn && textFor) fixText(r.target); }
        else if (r.target.nodeType === 1) fixEl(r.target);
      }
    }).observe(document, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['src', 'srcset', 'poster', 'style', 'href'] });
  } catch (e) {}
  // A site that redraws its whole <head> would drop the artist's stylesheet: put it back, last.
  function keepCss() {
    try {
      if (!document.head || document.querySelector('link[href="/_portable/edits.css"]')) return;
      var l = document.createElement('link'); l.rel = 'stylesheet'; l.setAttribute('data-pt', 'shared'); oSet.call(l, 'href', '/_portable/edits.css'); document.head.appendChild(l);
    } catch (e) {}
  }
  document.addEventListener('DOMContentLoaded', keepCss);
  window.addEventListener('load', function () { keepCss(); setTimeout(keepCss, 1500); });
  function startTexts() {
    textsOn = true; textFor = texts();
    if (textFor && document.body) sweep(document.body);
  }
  // The router of a one-page site changes the address without loading a page: the words to change may differ there.
  ['pushState', 'replaceState'].forEach(function (fn) {
    try { var o = history[fn]; history[fn] = function () { var r = o.apply(this, arguments); try { if (textsOn) setTimeout(startTexts, 0); } catch (e) {} return r; }; } catch (e) {}
  });
  window.addEventListener('popstate', function () { if (textsOn) setTimeout(startTexts, 0); });
  if (oFetch) oFetch.call(window, '/_portable/edits.json', { cache: 'no-cache' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (j) {
    if (!j) return;
    edits = { text: Array.isArray(j.text) ? j.text : [], images: Array.isArray(j.images) ? j.images.filter(function (i) { return i && i.match && i.to; }) : [] };
    if (edits.images.length) sweep(document);
    if (!edits.text.length) return;
    if (document.readyState === 'complete') setTimeout(startTexts, 50);
    else window.addEventListener('load', function () { setTimeout(startTexts, 50); });
  }).catch(function () {});
})();
