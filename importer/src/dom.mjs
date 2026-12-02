// Load a captured DOM. Many builders (Webflow, Wix, Squarespace galleries)
// paint pictures as CSS backgrounds on empty boxes; those are turned into image
// nodes here so the rest of the pipeline treats them like <img>.
import { readFile } from 'node:fs/promises';

export async function readDom(file) {
  const dom = JSON.parse(await readFile(file, 'utf8'));
  const vw = dom.viewport?.w || 1440;
  for (const n of dom.nodes || []) {
    if (n.tag === 'img' || n.text || !n.backgroundImage) continue;
    const url = n.backgroundImage.match(/url\(["']?([^"')]+)["']?\)/)?.[1];
    if (!url || url.startsWith('data:') || /\.svg(\?|$)/i.test(url)) continue;
    if (n.rect.w < 80 || n.rect.h < 80) continue;
    if (n.rect.w >= vw * 0.98 && n.rect.h > 1400) continue; // a page backdrop, not a picture
    n.tag = 'img';
    n.src = url;
    n.fromBackground = true;
  }
  return dom;
}

export function slugify(s) {
  return decodeURIComponent(s).normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80) || 'home';
}
export const idForUrl = (u) => slugify(new URL(u).pathname.replace(/^\/|\/$/g, ''));
export const idForHref = (href, origin) => { try { const u = new URL(href, origin + '/'); return u.origin === origin ? idForUrl(u.href) : null; } catch { return null; } };

// Identity of an image independent of the size variant that happened to load.
export function imageKey(src) {
  const cargo = src.match(/freight\.cargo\.site\/.*?\/i\/([^/]+)\//);
  if (cargo) return cargo[1];
  const wix = src.match(/wixstatic\.com\/media\/([^/?]+)/);
  if (wix) return decodeURIComponent(wix[1]);
  return src.split('?')[0];
}

// The site's name as its owner shows it: the text of the link back to the
// home page if there is one (a header wordmark), else the browser title with
// page names and job titles stripped.
export function siteName(dom, origin) {
  const homeLink = (dom.nodes || []).filter((n) => n.text && n.href && !n.hidden && idForHref(n.href, origin) === 'home' && /^\/?$|^#?$/.test(new URL(n.href, origin + '/').pathname.replace(/^\//, '')) && n.text.trim().length >= 2 && n.text.trim().length <= 40 && !/^(home|index|work|portfolio|start|back|top|menu|all)\b/i.test(n.text.trim()))
    .sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x)[0];
  if (homeLink) return homeLink.text.trim().replace(/\s+/g, ' ');
  const GENERIC = /^(home|homepage|index|portfolio|work|works|welcome|illustrator|illustration|designer|graphic designer|photographer|photography|artist|studio)$/i;
  const parts = (dom.title || '').split(/\s+[|–—·•:-]\s+|\s*\|\s*/).map((x) => x.trim()).filter(Boolean);
  return parts.find((x) => !GENERIC.test(x)) || parts[0] || '';
}
