// Load a captured DOM. Many builders (Webflow, Wix, Squarespace galleries)
// paint pictures as CSS backgrounds on empty boxes; those are turned into image
// nodes here so the rest of the pipeline treats them like <img>.
import { readFile } from 'node:fs/promises';

export async function readDom(file) {
  const dom = JSON.parse(await readFile(file, 'utf8'));
  const vw = dom.viewport?.w || 1440;
  for (const n of dom.nodes || []) {
    // Words parked far off screen ("Skip to content") are for screen readers, not part of the page.
    if (n.text && (n.rect.x + n.rect.w < -200 || n.rect.y + n.rect.h < -200)) n.hidden = true;
    if (n.tag === 'img' || n.text || !n.backgroundImage) continue;
    if (n.bgTiled) continue; // a repeating pattern behind the page, not a picture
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
// An address with letters the slug cannot keep ("(___)" and "{___}", Korean words)
// gets a short tag from the address itself, so two such pages never share an id.
const tag = (t) => { let h = 5381; for (const c of t) h = ((h * 33) ^ c.codePointAt(0)) >>> 0; return h.toString(36).slice(-4); };
export const idForUrl = (u) => {
  const raw = new URL(u).pathname.replace(/^\/|\/$/g, '');
  let plain = raw;
  try { plain = decodeURIComponent(raw); } catch {}
  const id = slugify(raw);
  return /[^A-Za-z0-9\-_/.~ ]/.test(plain.normalize('NFKD').replace(/[\u0300-\u036f]/g, '')) ? `${id === 'home' && raw ? 'page' : id}-${tag(plain)}` : id;
};
export const idForHref = (href, origin) => { try { const u = new URL(href, origin + '/'); return u.origin === origin ? idForUrl(u.href) : null; } catch { return null; } };

// Identity of an image independent of the size variant that happened to load.
export function imageKey(src) {
  const cargo = src.match(/freight\.cargo\.site\/.*?\/i\/([^/]+)\//);
  if (cargo) return cargo[1];
  const wix = src.match(/wixstatic\.com\/media\/([^/?]+)/);
  if (wix) return decodeURIComponent(wix[1]);
  // Format: .../0,0,2077,2200,1600,2200/0-0-0/<picture id>/1/1/name.jpg?signature, one address per size.
  const format = src.match(/creatorcdn\.com\/.*\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/\d+\/\d+\/[^/?]+/);
  if (format) return `format:${format[1]}`;
  // Pixpa: .../<signature>/rs:fit:2560:0/q:80/<the original's path, base64>, one address per size.
  const pixpa = src.match(/pixpa\.com\/[^?]*\/([A-Za-z0-9_-]{24,}={0,2})(?:\.[a-z]+)?(?:\?|$)/);
  if (pixpa) return `pixpa:${pixpa[1]}`;
  // Squarespace: the same picture with and without a size asked for.
  if (/squarespace-cdn\.com/.test(src)) return src.split('?')[0].replace(/^https?:/, '');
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

// How a page presents its run of pictures: one under another ('stack'), one
// at a time in the same place ('slideshow'), or a row that scrolls sideways
// ('strip'). Read from where the pictures sit, so it works on any builder.
export function galleryKind(dom, nodes) {
  const vw = dom.viewport?.w || 1440, vh = dom.viewport?.h || 900;
  const imgs = nodes.filter((n) => ['img', 'video', 'iframe'].includes(n.tag) && n.rect.w >= 200 && n.rect.h >= 150);
  if (imgs.length < 3) return 'stack';
  const ys = imgs.map((n) => n.rect.y);
  if (Math.max(...ys) - Math.min(...ys) > vh * 0.5) return 'stack';
  const first = imgs.find((n) => !n.hidden) || imgs[0];
  const shared = (a, b) => {
    const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x), h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
    return w > 0 && h > 0 ? (w * h) / Math.min(a.w * a.h, b.w * b.h) : 0;
  };
  if (imgs.filter((n) => shared(n.rect, first.rect) > 0.5).length >= imgs.length * 0.6) return 'slideshow';
  const left = Math.min(...imgs.map((n) => n.rect.x)), right = Math.max(...imgs.map((n) => n.rect.x + n.rect.w));
  if (right - left > vw * 1.05) return 'strip';
  return 'stack';
}

// Words that operate a gallery rather than say anything.
export const isControl = (text) => /^(prev(ious)?|next|prev(ious)?\s*[/|·–-]\s*next|(show|hide|view)\s+thumbnails|thumbnails|\d{1,3}(\s*(\/|of)\s*\d{1,3})?|(↑\s*)?back to top|close|×|x|[←→‹›<>]+)$/i.test((text || '').trim());
