// Portable: the copied site's own scripts are gone, so this restores the
// interactions visitors rely on. Each part looks for a pattern in the page
// and does nothing when it is not there.
(() => {
  // Elements that are links without being <a> (custom elements with an href).
  document.addEventListener('click', (e) => {
    for (const n of e.composedPath()) {
      if (!(n instanceof Element)) continue;
      if (n.tagName === 'A') return;
      if (n.hasAttribute('data-pt-link')) {
        const href = n.getAttribute('href');
        if (n.getAttribute('target') === '_blank' || e.metaKey || e.ctrlKey) window.open(href, '_blank', 'noopener'); else location.href = href;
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

  // Squarespace: the phone menu, and the folders inside it.
  document.addEventListener('click', (e) => {
    const t = e.target instanceof Element ? e.target : null;
    if (!t) return;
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
  const picOf = (link) => link.querySelector('img') || link.parentElement?.querySelector('img');
  const openBox = (links, at) => {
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
  document.addEventListener('click', (e) => {
    const link = e.target instanceof Element && !box ? e.target.closest(LB) : null;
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
      g.addEventListener('click', (e) => { if (e.target.closest?.('a')) return; const r = g.getBoundingClientRect(); show(i + (e.clientX < r.left + r.width / 2 ? -1 : 1)); });
      g.style.cursor = 'pointer';
    }
    for (const el of root.querySelectorAll('*')) if (el.shadowRoot) slideshows(el.shadowRoot);
  };
  slideshows(document);

  // Folders that open and shut (menus built from <details> work on their own).
  // Menus whose sub-list is shown by a class on click:
  document.addEventListener('click', (e) => {
    const t = e.target.closest('[aria-expanded][aria-controls]');
    if (!t) return;
    const panel = document.getElementById(t.getAttribute('aria-controls'));
    if (!panel) return;
    const open = t.getAttribute('aria-expanded') !== 'true';
    t.setAttribute('aria-expanded', String(open));
    panel.hidden = !open;
  });

  // Looks that change once the page is scrolled (noted when the copy was made).
  const scrolled = [...document.querySelectorAll('[data-pt-scrolled]')].map((el) => {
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
