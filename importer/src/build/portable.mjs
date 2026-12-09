// The helpers every theme uses to read Portable's data. A theme never hard-codes the artist's
// content: names, titles, captions, statements, pictures and the order of things all come from
// `site` (Portable's site.json) through these.

/** Escape text for HTML. */
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const byId = (arr) => new Map(arr.map((x) => [x.id, x]));

/** Everything a theme needs, ready to loop over. */
export function data(site) {
  const works = byId(site.works), projects = byId(site.projects);
  const pathOf = (u) => { try { return decodeURIComponent(new URL(u).pathname).replace(/\/index\.html?$/i, '').replace(/\/+$/, '') || '/'; } catch { return null; } };
  /** A project's works the artist shows, in their order. */
  const worksOf = (p) => p.works.map((id) => works.get(id)).filter((w) => w && !w.hidden);
  /** A project's picture: its cover, unless hidden; then its first shown work. */
  const coverOf = (p) => { const c = works.get(p.cover); return c && !c.hidden ? c : worksOf(p)[0] || null; };
  /** Projects in the order the artist put them (home order first), without hidden ones. */
  const order = [...site.home, ...site.projects.map((p) => p.id).filter((id) => !site.home.includes(id))];
  const shownProjects = order.map((id) => projects.get(id)).filter((p) => p && !p.hidden);
  /** The projects on the home page / in the menu, in order. */
  const homeProjects = site.home.map((id) => projects.get(id)).filter((p) => p && !p.hidden);
  /** Where a project's page lives: its old address, or /<id>/ for one made in Portable. Always ends in "/". */
  const projectHref = (p) => { const x = p.sourceUrl && pathOf(p.sourceUrl); return (x && x !== '/' ? x : `/${p.id}`) + '/'; };
  /** Where a text page lives. */
  const pageHref = (pg) => { const x = pg.sourceUrl && pathOf(pg.sourceUrl); return (x && x !== '/' ? x : `/${pg.id}`) + '/'; };
  /** A picture's address. */
  const img = (w) => (w ? '/' + w.photo.uri.replace(/^\/+/, '') : '');
  /** A video work's own file ("/media/x.mp4"), to play in a <video> with img(w) as its poster; '' otherwise. */
  const videoOf = (w) => (w?.kind === 'video' && w.src ? (/^media\//.test(w.src) ? '/' + w.src : /\.(mp4|webm|mov|m4v)(\?|$)/i.test(w.src) ? w.src : '') : '');
  /** A video or player from another site (YouTube, Vimeo, SoundCloud…), for an <iframe>; '' otherwise. */
  const embedOf = (w) => {
    if (!w || w.kind === 'image' || !w.src || videoOf(w)) return '';
    const yt = w.src.match(/(?:youtube(?:-nocookie)?\.com\/(?:embed\/|watch\?v=|v\/|shorts\/)|youtu\.be\/)([\w-]{11})/)?.[1];
    if (yt) return `https://www.youtube-nocookie.com/embed/${yt}`;
    const vm = w.src.match(/vimeo\.com\/(?:video\/)?(\d+)/)?.[1];
    if (vm) return `https://player.vimeo.com/video/${vm}`;
    return /^https:\/\//.test(w.src) ? w.src : '';
  };
  /** Height / width of a work's picture (1 when unknown). */
  const aspect = (w) => (w?.photo?.width && w.photo.height ? w.photo.height / w.photo.width : 1);
  const sections = site.sections;
  return { site, works, projects, worksOf, coverOf, shownProjects, homeProjects, projectHref, pageHref, img, videoOf, embedOf, aspect, sections, pages: site.pages, account: site.account, links: site.links };
}

/**
 * Marks for the editor. Put them on the elements that show the data:
 *   list('work', project.id) / list('home')        on the element whose children are the items
 *   item('work', w.id) / item('project', p.id)     on each item of a list
 *   field('work', w.id, 'title') etc.              on the element whose text is that field
 * They return attribute strings: `<li ${item('work', w.id)}>`.
 */
export const list = (kind, id) => `data-pt-list="${kind === 'home' ? 'home' : `${kind}:${esc(id)}`}"`;
export const item = (kind, id) => `data-pt-key="${kind}:${esc(id)}"`;
export const field = (kind, id, name) => `data-pt-field="${kind}${id != null ? ':' + esc(id) : ''}.${name}"`;
