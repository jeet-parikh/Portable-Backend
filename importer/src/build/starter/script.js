// Small touches: works rise into view as the page scrolls, the bar gets a line once the page
// scrolls, and clicking a work opens it large (arrow keys, swipes and Escape work).
document.documentElement.classList.add('js');

document.addEventListener('DOMContentLoaded', () => {
  // Things appear as they scroll into view: anything whose top is above the bottom of the screen.
  let pending = [...document.querySelectorAll('.reveal')];
  const reveal = () => {
    pending = pending.filter((el) => {
      if (el.getBoundingClientRect().top < innerHeight * 0.95) { el.classList.add('is-in'); return false; }
      return true;
    });
  };
  let ticking = false;
  addEventListener('scroll', () => { if (!ticking) { ticking = true; requestAnimationFrame(() => { ticking = false; reveal(); }); } }, { passive: true });

  // Columns: each work, in order, goes where its column is shortest so far. The works stay in
  // their order in the page; only where they sit changes. Phones (one column) keep plain rows.
  const grids = [...document.querySelectorAll('.grid')];
  const lay = (grid) => {
    const items = [...grid.children];
    const cols = Number(getComputedStyle(grid).getPropertyValue('--cols')) || 1;
    if (cols < 2 || matchMedia('(max-width: 720px)').matches) {
      grid.classList.remove('is-laid'); grid.style.height = '';
      items.forEach((el) => { el.style.left = el.style.top = el.style.width = ''; });
      return;
    }
    const cs = getComputedStyle(grid);
    const gx = parseFloat(cs.columnGap) || 0, gy = parseFloat(cs.rowGap) || 0;
    const w = (grid.clientWidth - gx * (cols - 1)) / cols;
    grid.classList.add('is-laid');
    const heights = Array(cols).fill(0);
    for (const el of items) {
      el.style.width = `${w}px`;
      let c = 0;
      for (let i = 1; i < cols; i++) if (heights[i] < heights[c] - 1) c = i;
      el.style.left = `${c * (w + gx)}px`;
      el.style.top = `${heights[c]}px`;
      heights[c] += el.offsetHeight + gy;
    }
    grid.style.height = `${Math.max(0, Math.max(...heights) - gy)}px`;
  };
  const layAll = () => { grids.forEach(lay); reveal(); };
  layAll();
  let frame = 0;
  addEventListener('resize', () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(layAll); });
  if (document.fonts) document.fonts.ready.then(layAll);
  addEventListener('load', layAll);

  // Links within the page glide there.
  for (const a of document.querySelectorAll('a[href^="#"]')) a.addEventListener('click', (e) => {
    const to = a.getAttribute('href') === '#top' ? document.body : document.querySelector(a.getAttribute('href'));
    if (!to) return;
    e.preventDefault();
    to.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  });

  // The bar's line.
  const bar = document.querySelector('.bar');
  const big = document.querySelector('.hero__name');
  const onScroll = () => {
    if (!bar) return;
    bar.classList.toggle('is-scrolled', scrollY > 8);
    bar.classList.toggle('is-past', !big || big.getBoundingClientRect().bottom < bar.offsetHeight);
  };
  addEventListener('scroll', onScroll, { passive: true });
  onScroll();

  // The viewer: every zoomable work on the page, in order.
  const box = document.querySelector('.lightbox');
  if (!box || typeof box.showModal !== 'function') return;
  const buttons = [...document.querySelectorAll('[data-zoom]')];
  const img = box.querySelector('img');
  const text = (el, sel) => el.querySelector(sel)?.textContent.trim() || '';
  let at = 0;
  const show = (i) => {
    at = (i + buttons.length) % buttons.length;
    const fig = buttons[at].closest('.work');
    const src = buttons[at].querySelector('img');
    img.src = src.currentSrc || src.src;
    img.alt = src.alt;
    img.style.animation = 'none'; void img.offsetWidth; img.style.animation = '';
    box.querySelector('.lightbox__count').textContent = `${at + 1} / ${buttons.length}`;
    box.querySelector('.lightbox__title').textContent = text(fig, '.work__title');
    box.querySelector('.lightbox__meta').textContent = [...fig.querySelectorAll('.work__meta span')].map((s) => s.textContent.trim()).join(' · ');
    box.querySelector('.lightbox__caption').textContent = text(fig, '.work__caption');
  };
  buttons.forEach((b, i) => b.addEventListener('click', () => { show(i); box.showModal(); document.body.style.overflow = 'hidden'; }));
  box.addEventListener('close', () => { document.body.style.overflow = ''; });
  box.querySelector('.lightbox__close').addEventListener('click', () => box.close());
  box.querySelector('.lightbox__prev').addEventListener('click', () => show(at - 1));
  box.querySelector('.lightbox__next').addEventListener('click', () => show(at + 1));
  box.addEventListener('click', (e) => { if (e.target === box || e.target.classList.contains('lightbox__stage')) box.close(); });
  box.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft') show(at - 1);
    if (e.key === 'ArrowRight') show(at + 1);
  });
  let x0 = null;
  box.addEventListener('touchstart', (e) => { x0 = e.touches[0].clientX; }, { passive: true });
  box.addEventListener('touchend', (e) => {
    if (x0 == null) return;
    const dx = e.changedTouches[0].clientX - x0;
    if (Math.abs(dx) > 40) show(at + (dx < 0 ? 1 : -1));
    x0 = null;
  });
});
