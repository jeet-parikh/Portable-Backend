// The original's menu, read off the live page: every link and folder title in the site's
// navigation, desktop and phone, including dropdown entries the page keeps hidden until hovered.
// The model turns that outline into Portable's menu, entry by entry, pointing each at the project,
// page or section the import made of it. Checked against the site's own ids by normalizeSite.
//
//   readMenu({ url, site }) -> MenuItem[] | null   (null: keep the menu the import has)

import { chromium } from 'playwright';
import { extractJson } from './llm.mjs';

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';

/** The navigation of the page as an indented outline: links (with where they go) and folder titles. */
async function outlineOf(browser, url) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, userAgent: UA });
  try {
    const page = await ctx.newPage();
    await page.goto(url, { waitUntil: 'load', timeout: 45000 });
    await page.waitForTimeout(1500);
    return await page.evaluate(() => {
      const vh = innerHeight;
      const shown = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && +s.opacity !== 0; };
      // Where menus live: nav elements and headers, and side or top bars of links.
      const roots = [...document.querySelectorAll('nav, header, [role="navigation"], aside, [class*="nav" i], [class*="menu" i], [id*="nav" i], [id*="menu" i]')]
        .filter((el) => el.querySelectorAll('a[href]').length >= 2 && el.querySelectorAll('a[href]').length <= 120);
      // Outermost only.
      const tops = roots.filter((el) => !roots.some((o) => o !== el && o.contains(el)));
      // Plus links in the first screen outside any of those (sites without nav markup).
      // (Words, not pictures: a thumbnail is a work, not a menu entry. Cargo puts its menu in plain
      // blocks anywhere on the first screen, often the bottom left.)
      const loose = [...document.querySelectorAll('a[href]')].filter((a) => !tops.some((t) => t.contains(a)) && shown(a) && a.getBoundingClientRect().top < vh && !a.querySelector('img, picture, video') && (a.innerText || '').trim().length > 0 && (a.innerText || '').trim().length <= 40).slice(0, 60);
      const lines = [];
      const walk = (el, depth) => {
        for (const c of el.children) {
          if (['SCRIPT', 'STYLE', 'SVG', 'IMG', 'PICTURE', 'VIDEO', 'NOSCRIPT'].includes(c.tagName)) continue;
          const own = [...c.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent.trim()).filter(Boolean).join(' ').slice(0, 60);
          const r = c.getBoundingClientRect();
          const where = shown(c) ? `@${Math.round(r.x)},${Math.round(r.y)}` : '(hidden)';
          if (c.tagName === 'A' && c.getAttribute('href')) {
            const text = (c.innerText || c.textContent || c.getAttribute('aria-label') || c.title || '').replace(/\s+/g, ' ').trim().slice(0, 60);
            lines.push(`${'  '.repeat(depth)}link "${text}" -> ${c.href} ${where}`);
            continue;
          }
          if (own && own.length <= 40) lines.push(`${'  '.repeat(depth)}${c.tagName.toLowerCase()} "${own}" ${where}`);
          walk(c, depth + (c.children.length > 1 ? 1 : 0));
        }
      };
      tops.forEach((t, i) => { const r = t.getBoundingClientRect(); lines.push(`# navigation ${i + 1}: <${t.tagName.toLowerCase()} class="${String(t.className).slice(0, 60)}"> ${shown(t) ? `@${Math.round(r.x)},${Math.round(r.y)} ${Math.round(r.width)}x${Math.round(r.height)}` : '(hidden: likely the phone menu)'}`); walk(t, 1); });
      if (loose.length) { lines.push('# other links on the first screen'); loose.forEach((a) => { const r = a.getBoundingClientRect(); lines.push(`  link "${(a.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 60)}" -> ${a.href} @${Math.round(r.x)},${Math.round(r.y)}`); }); }
      return lines.join('\n').slice(0, 24000);
    });
  } finally { await ctx.close(); }
}

const ITEM = {
  type: 'object', additionalProperties: false, required: ['label', 'kind'],
  properties: {
    label: { type: 'string' },
    kind: { type: 'string', enum: ['home', 'project', 'page', 'section', 'link', 'label'] },
    id: { type: 'string' }, href: { type: 'string' },
  },
};
const SCHEMA = {
  type: 'object', additionalProperties: false, required: ['menu'],
  properties: { menu: { type: 'array', items: { ...ITEM, properties: { ...ITEM.properties, children: { type: 'array', items: ITEM } } } } },
};

const SYSTEM = `You read an artist's portfolio website's navigation and write down its menu as a visitor on a desktop computer sees it.

You get an outline of the page's navigation elements (links with their addresses, folder titles, positions; "(hidden)" means not visible until hovered or opened, often dropdown contents or the phone menu) and the list of what the import made of the site: projects, pages and sections, each with its id and original address.

Write the menu in its order, as the desktop shows it. Each entry:
- points at a project, page or section by its id when its address is one of theirs (match on the address, allowing for trailing slashes, http/https and www);
- "home" for a link to the home page (often the artist's name or logo is not a menu entry; only include a home entry if the menu itself has one, like "Home" or "Work" pointing at /);
- "link" with href for a link to another website (Instagram, a shop elsewhere is NOT included, see below);
- "label" with children for a folder or dropdown: a title that opens a list (its entries go in children, one level deep). Use the folder's own title as the visitor sees it ("Exhibition"), never the title of its first entry.
Leave out: anything to do with selling (shop, store, cart, bag, checkout, prints for sale, "collect", buy, prices), log in, search, language switchers, "menu"/"close" buttons, the site builder's credits, and entries whose address is on this site but isn't among the projects, pages or sections (they weren't imported). Leave out social icons that have no words unless they are clearly in the menu itself. Don't invent entries.
If the desktop and phone menus differ, follow the desktop one. Many sites show a reduced menu, or none, on a splash home page (a big picture with two or three words over it): the site's real menu is the one on its inner pages, which you also get. Write the site's main menu: the fullest one the site consistently shows. If there is no menu at all, return an empty list.`;

export async function readMenu({ url, site }) {
  // The home page, and an inner page: a project's (or a text page's) own address on the original.
  const home = new URL(url).href.replace(/\/+$/, '');
  const inner = [...site.projects.filter((p) => !p.hidden), ...site.pages].map((p) => p.sourceUrl).find((u) => u && u.replace(/\/+$/, '') !== home);
  const browser = await chromium.launch();
  let outline;
  try {
    const parts = [`## Home page (${url})\n${await outlineOf(browser, url).catch((e) => `(could not open: ${e.message})`)}`];
    if (inner) parts.push(`## An inner page (${inner})\n${await outlineOf(browser, inner).catch((e) => `(could not open: ${e.message})`)}`);
    outline = parts.join('\n\n');
  } finally { await browser.close(); }
  if (!/link "/.test(outline)) return null;
  const targets = [
    ...site.projects.map((p) => `project ${p.id} "${p.title}" ${p.sourceUrl || ''}${p.hidden ? ' (hidden)' : ''}`),
    ...site.pages.map((p) => `page ${p.id} "${p.title}" ${p.sourceUrl || ''}`),
    ...site.sections.map((s) => `section ${s.id} "${s.title || s.label || s.id}" ${s.sourceUrl || ''}`),
  ].join('\n');
  const { data } = await extractJson({
    system: SYSTEM, schema: SCHEMA, model: 'sonnet',
    prompt: `Site: ${url}\n\nWhat the import made of it:\n${targets}\n\nThe page's navigation:\n${outline}`,
  });
  const menu = Array.isArray(data?.menu) ? data.menu : null;
  return menu && menu.length ? menu : null;
}
