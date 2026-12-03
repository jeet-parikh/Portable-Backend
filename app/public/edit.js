// Portable: the part of the editor that lives inside the previewed site.
//
// The app shows a copied site in a frame and talks to this script by message.
// When editing is switched on: moving over the page outlines what is under
// the pointer, a click selects it (and tells the app what it is), and a
// selected piece of text can be retyped in place. Nothing here is part of a
// published site; the app's server adds it to previews only.
(() => {
  if (window.parent === window || window.__portableEditor) return;
  window.__portableEditor = true;
  const say = (type, data = {}) => window.parent.postMessage({ portable: true, type, ...data }, '*');
  let on = false, hover = null, picked = null, editing = null;

  const css = document.createElement('style');
  css.textContent = `
    [data-pt-hover] { cursor: pointer !important; }
    .pt-box { position: fixed !important; z-index: 2147483646 !important; pointer-events: none !important; box-sizing: border-box !important; margin: 0 !important; display: none; border-radius: 2px; }
    .pt-box.hover { border: 1px dashed #e2401c !important; }
    .pt-box.picked { border: 2px solid #e2401c !important; }
    [data-pt-editing] { outline: 2px solid #e2401c !important; outline-offset: 2px !important; cursor: text !important; -webkit-user-select: text !important; user-select: text !important; }
    html[data-pt-on] * { -webkit-user-select: none; user-select: none; }
    html[data-pt-on] [data-pt-editing], html[data-pt-on] [data-pt-editing] * { -webkit-user-select: text; user-select: text; }`;
  document.head.append(css);
  // The outline is drawn as a box laid over the page, so it shows even where the page would clip it.
  const boxes = { hover: document.createElement('div'), picked: document.createElement('div') };
  for (const k in boxes) { boxes[k].className = 'pt-box ' + k; document.documentElement.append(boxes[k]); }
  function frame() {
    for (const [k, el] of [['hover', on && !editing && hover !== picked ? hover : null], ['picked', on && !editing ? picked : null]]) {
      const b = boxes[k];
      if (!el || !el.isConnected) { b.style.display = 'none'; continue; }
      const r = el.getBoundingClientRect();
      const x = Math.max(r.left - 3, 1), y = Math.max(r.top - 3, 1);
      const w = Math.min(r.right + 3, innerWidth - 1) - x, h = Math.min(r.bottom + 3, innerHeight - 1) - y;
      if (w < 2 || h < 2) { b.style.display = 'none'; continue; }
      b.style.cssText = `display:block;left:${x}px;top:${y}px;width:${w}px;height:${h}px`;
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  const realTarget = (e) => { const p = e.composedPath ? e.composedPath() : [e.target]; return p.find((n) => n instanceof Element) || null; };
  const visibleText = (el) => (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
  // The thing a person means when they point: the picture, the piece of text, the link or button around it.
  const bgOf = (el) => { const m = /url\(["']?([^"')]+)["']?\)/.exec(getComputedStyle(el).backgroundImage || ''); return m && !m[1].startsWith('data:') ? m[1] : null; };
  function meant(el, e) {
    const m = meantPlain(el);
    // Pointing at a picture that sits behind an empty layer (a banner, a background) means the picture.
    if (m && e && kindOf(m) === 'area') {
      // By where it is, not by what the pointer can touch: such pictures are often set to ignore the pointer.
      const hit = (n) => { const r = n.getBoundingClientRect(); return r.width > 30 && r.height > 30 && e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom && getComputedStyle(n).visibility !== 'hidden' && parseFloat(getComputedStyle(n).opacity) > 0.1; };
      const area = (n) => { const r = n.getBoundingClientRect(); return r.width * r.height; };
      const under = [...document.querySelectorAll('img, video')].filter(hit).sort((a, b) => area(a) - area(b))[0]
        || document.elementsFromPoint(e.clientX, e.clientY).find((n) => n !== document.body && n !== document.documentElement && bgOf(n));
      if (under) return under;
    }
    return m;
  }
  function meantPlain(el) {
    if (!el || el === document.documentElement || el === document.body || el.classList?.contains('pt-box')) return null;
    if (el.tagName === 'IMG' || el.tagName === 'VIDEO' || el.tagName === 'PICTURE') return el.tagName === 'PICTURE' ? el.querySelector('img') || el : el;
    // A wrapper that only holds one picture stands for the picture.
    const imgs = el.querySelectorAll ? el.querySelectorAll('img') : [];
    if (imgs.length === 1 && !visibleText(el)) return imgs[0];
    let n = el;
    // Climb out of bare inline wrappers to the piece of text itself.
    while (n.parentElement && /^(SPAN|EM|STRONG|B|I|U|FONT|SMALL)$/.test(n.tagName) && n.parentElement !== document.body && visibleText(n.parentElement).length < 600) n = n.parentElement;
    return n;
  }
  const kindOf = (el) => (el.tagName === 'IMG' ? 'picture' : el.tagName === 'VIDEO' ? 'film' : visibleText(el) ? 'text' : bgOf(el) ? 'picture' : 'area');
  const inShared = (el) => { for (let n = el; n; n = n.parentElement || n.getRootNode()?.host) if (n.matches?.('header, nav, footer, [role="navigation"], [role="banner"], [role="contentinfo"]')) return true; return false; };
  function label(el) {
    const k = kindOf(el);
    if (k === 'picture') return el.alt ? `the picture “${el.alt.slice(0, 40)}”` : 'this picture';
    if (k === 'film') return 'this film';
    const t = visibleText(el);
    if (k === 'text') return `“${t.length > 46 ? t.slice(0, 46) + '…' : t}”`;
    return 'this area';
  }
  function describe(el) {
    const r = el.getBoundingClientRect();
    const clone = el.cloneNode(true);
    for (const a of ['data-pt-hover', 'data-pt-picked', 'data-pt-editing', 'contenteditable']) { clone.removeAttribute?.(a); for (const c of clone.querySelectorAll?.(`[${a}]`) || []) c.removeAttribute(a); }
    let html = clone.outerHTML || '';
    if (html.length > 2600) html = html.slice(0, 2000) + ' … ' + html.slice(-400);
    return {
      kind: kindOf(el), label: label(el), html, text: visibleText(el).slice(0, 400), shared: inShared(el),
      src: el.tagName === 'IMG' ? el.currentSrc || el.src : kindOf(el) === 'picture' ? new URL(bgOf(el), location.href).href : null,
      canType: kindOf(el) === 'text' && textNodes(el).length > 0 && textNodes(el).length <= 12,
      rect: { x: r.left, y: r.top, w: r.width, h: r.height },
    };
  }
  const textNodes = (el) => { const out = []; const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); for (let n = w.nextNode(); n; n = w.nextNode()) if (n.data.trim()) out.push(n); return out; };
  // Where a text node sits among the page's identical ones, so the saved file can be changed at the same place.
  function place(node, was) {
    const same = [];
    const w = document.createTreeWalker(document.documentElement, NodeFilter.SHOW_TEXT);
    const key = was.trim().replace(/\s+/g, ' ');
    for (let n = w.nextNode(); n; n = w.nextNode()) if (n === node || n.data.trim().replace(/\s+/g, ' ') === key) same.push(n);
    return { nth: same.indexOf(node), of: same.length };
  }

  const clear = (attr) => { for (const n of document.querySelectorAll(`[${attr}]`)) n.removeAttribute(attr); };
  function pick(el) {
    clear('data-pt-picked');
    picked = el;
    if (el) { el.setAttribute('data-pt-picked', ''); say('picked', { target: describe(el), page: location.pathname }); } else say('picked', { target: null });
  }
  function stopTyping(keep) {
    if (!editing) return;
    const { el, before } = editing;
    editing = null;
    el.removeAttribute('contenteditable'); el.removeAttribute('data-pt-editing');
    const after = textNodes(el);
    const changes = [];
    if (keep && after.length === before.length) {
      after.forEach((n, i) => { if (n.data.trim() !== before[i].was.trim() && n.data.trim()) changes.push({ old: before[i].was, text: n.data, ...before[i].place }); });
    } else if (keep && visibleText(el) !== before.map((b) => b.was).join(' ').replace(/\s+/g, ' ').trim()) {
      // Lines were joined or split: too much for a plain retype. Put it back and say so.
      say('note', { text: 'That change adds or removes a line. Describe it in words instead and we’ll make it.' });
      location.reload();
      return;
    }
    if (!keep) { before.forEach((b, i) => { if (after[i]) after[i].data = b.was; }); return; }
    if (changes.length) say('typed', { page: location.pathname, shared: inShared(el), changes });
  }
  function startTyping(el) {
    stopTyping(true);
    const nodes = textNodes(el);
    if (!nodes.length) return;
    editing = { el, before: nodes.map((n) => ({ was: n.data, place: place(n, n.data) })) };
    clear('data-pt-picked'); clear('data-pt-hover');
    el.setAttribute('contenteditable', 'plaintext-only');
    if (el.contentEditable !== 'plaintext-only') el.setAttribute('contenteditable', 'true');
    el.setAttribute('data-pt-editing', '');
    el.focus();
    // Everything selected, so typing replaces it and an arrow key puts the caret in it.
    const all = document.createRange(); all.selectNodeContents(el);
    const sel = getSelection(); sel.removeAllRanges(); sel.addRange(all);
    say('typing', { on: true });
  }

  document.addEventListener('mousemove', (e) => {
    if (!on || editing) return;
    const el = meant(realTarget(e), e);
    if (el === hover) return;
    clear('data-pt-hover');
    hover = el;
    if (el && el !== picked) el.setAttribute('data-pt-hover', '');
  }, true);
  document.addEventListener('mouseleave', () => { clear('data-pt-hover'); hover = null; }, true);
  document.documentElement.addEventListener('mouseleave', () => { clear('data-pt-hover'); hover = null; });
  // In edit mode a click chooses; it never follows a link or opens a picture.
  for (const type of ['click', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'touchstart', 'touchend']) {
    document.addEventListener(type, (e) => {
      if (!on) return;
      const el = meant(realTarget(e), e);
      if (editing) {
        if (editing.el.contains(realTarget(e))) return; // caret moves inside the text being typed
        if (type === 'click') { e.preventDefault(); e.stopImmediatePropagation(); stopTyping(true); say('typing', { on: false }); }
        return;
      }
      e.preventDefault(); e.stopImmediatePropagation();
      if (type !== 'click') return;
      clear('data-pt-hover'); hover = null;
      pick(el);
    }, true);
  }
  document.addEventListener('dblclick', (e) => {
    if (!on || editing) return;
    e.preventDefault(); e.stopImmediatePropagation();
    const el = meant(realTarget(e));
    if (el && describe(el).canType) startTyping(el);
  }, true);
  document.addEventListener('keydown', (e) => {
    if (!on) return;
    if (editing) {
      if (e.key === 'Escape') { e.preventDefault(); stopTyping(false); say('typing', { on: false }); }
      else if (e.key === 'Enter') { e.preventDefault(); stopTyping(true); say('typing', { on: false }); }
      e.stopPropagation();
      return;
    }
    if (e.key === 'Escape') pick(null);
  }, true);

  window.addEventListener('message', (e) => {
    const m = e.data;
    if (!m || !m.portable) return;
    if (m.type === 'mode') {
      on = !!m.edit;
      document.documentElement.toggleAttribute('data-pt-on', on);
      if (!on) { stopTyping(true); clear('data-pt-hover'); clear('data-pt-picked'); picked = null; hover = null; }
    }
    if (m.type === 'type' && picked) startTyping(picked);
    if (m.type === 'unpick') pick(null);
    if (m.type === 'swap' && picked?.tagName === 'IMG') { picked.removeAttribute('srcset'); picked.src = m.src; for (const s of picked.parentElement?.querySelectorAll('source') || []) s.remove(); }
    else if (m.type === 'swap' && picked) picked.style.backgroundImage = `url("${m.src}")`;
  });
  // Scrolling here and in the picture of the original beside it stay in step.
  // Some sites scroll the window, some a full-height box inside it: follow whichever moves.
  let scrollFromApp = 0, scroller = null;
  document.addEventListener('scroll', (e) => {
    const t = e.target === document || e.target === document.documentElement || e.target === document.body ? null : e.target;
    if (t && t.clientHeight < innerHeight * 0.7) return;
    scroller = t;
    if (Date.now() - scrollFromApp > 150) say('scroll', { y: t ? t.scrollTop : scrollY, width: innerWidth });
  }, { passive: true, capture: true });
  window.addEventListener('message', (e) => {
    if (!e.data?.portable || e.data.type !== 'scrollTo') return;
    scrollFromApp = Date.now();
    if (scroller) scroller.scrollTop = e.data.y; else scrollTo(0, e.data.y);
  });
  // The app keeps its page list and address in step with where the frame is.
  say('here', { path: location.pathname, title: document.title });
})();
