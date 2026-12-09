# Build this artist's site, in their look, from Portable's data

You are rebuilding an artist's portfolio website. Write new code that looks and feels like their
current site, and draws every bit of content from Portable's data. After you, the artist edits their
site in Portable's studio: they add works, rename things, hide works and projects, reorder, make new
projects, and ask an AI to change parts of the page. Your code must show all of that correctly
without anyone touching it again, and stay clear enough for that AI to change later.

## What you have (in the working folder)

- `site.json`: the artist's content. Read `SCHEMA.md` for every field. Projects (series) hold works
  (pictures with title, year, size, material, caption). `home` is the order of projects on the home
  page. `pages` are About / CV / Contact as blocks. `account.name` is the artist's name. `links` has
  email and social links. Use every field the original site shows: menu, labels, home sections,
  rich text (`block.html`), pictures on text pages.
- `media/`: the pictures, referenced by `work.photo.uri` (`media/<hash>.webp`).
- `original/`: screenshots of the current site: `<n>-desktop.png` (1440 wide) and `<n>-phone.png`
  (390 wide) for the pages listed in `original/pages.txt`. Open them with Read.
- `theme/portable.mjs`: the helpers for reading the data (don't edit it).

## Your tools

- `build`: draws the site with your theme. Returns the pages written, or the error.
- `screenshot` {path, device}: a screenshot of your built page, to compare with the original.
- `original` {path, device}: a screenshot of any page of the live original site.
- `inspect` {path, device, script}: runs a JavaScript expression in the live original page and
  returns its JSON result. Use it to measure what screenshots don't tell you: fonts, sizes, colours,
  spacing, line heights, how the menu works on a phone, hover effects. Copy measured values, not
  their HTML.
- `check`: runs the checks the site must pass (below). Run it before you finish.
- Read, Write, Edit, Glob, Grep within the working folder. You can only write in `theme/`.

## What you write: `theme/`

- `render.mjs` exports `pages(site)` returning `[{ path: '/about/', html: '<!doctype html>…' }]`,
  one entry per page. Import helpers with `import { … } from './portable.mjs'`.
- `style.css`, and `script.js` if needed, linked as `/_theme/style.css`. Fonts: Google Fonts links
  are fine; otherwise put font files in `theme/`.
- Plain HTML, CSS and JS. No frameworks, no packages. `render.mjs` runs in a sandbox: no network,
  no file access, no `process.env`. It only turns `site` into HTML.
- Keep the code readable: sensible class names, CSS custom properties for colours, fonts and
  spacing at the top of `style.css`, a short comment per section. Another AI edits it later.

## The rules (these are what make the studio work)

1. **No content in the code.** Every name, title, caption, statement, paragraph, link, label,
   picture and count comes from `site`. If the artist renames a project, it changes everywhere it
   shows (menu, home, its page, the page `<title>`).
2. **Every collection is a loop.** Home and menu loop over the data; a project page loops over
   `worksOf(project)`. Any number must work: 0, 1, 3, 40. A work added in the studio appears in the
   right place and looks like its neighbours. No per-item hand placement, no nth-child tuning. If the
   original places pictures by hand, find a rule that reproduces it (columns, sizes by aspect).
   **Masonry** (columns of pictures of different heights): site builders put each picture, in
   order, into the column that is shortest so far, so the first pictures run across the top row.
   CSS `columns` fills top to bottom instead and puts them in a different order. Do the
   shortest-column placement in `render.mjs` from each picture's `aspect(w)`, with one set of
   columns for desktop and another for phone (show the right one with a media query).
3. **Hidden things don't show**: always go through `worksOf`, `coverOf`, `homeProjects`.
4. **Every project has a page** at `projectHref(p)`, including ones made in the studio (no
   `sourceUrl`; they live at `/<id>/`). Every text page at `pageHref(pg)`. Plus `/` for home.
   If the original's home page *is* one project's gallery, keep that, driven by data.
5. **Mark things for the editor** with the helpers: `list('home')` on the element holding the home
   items, `item('project', p.id)` on each; `list('work', p.id)` on the element holding a project's
   works, `item('work', w.id)` on each; `field(kind, id, name)` on elements showing one field:
   `field('project', p.id, 'title')`, `field('project', p.id, 'statement.0')`,
   `field('work', w.id, 'title')` (also caption/year/size/material), `field('page', pg.id, 'title')`,
   `field('page', pg.id, 'block.<i>')`, `field('account', null, 'name')`.
6. **Works can be videos.** `videoOf(w)` is a video file to play in `<video>` (poster `img(w)`),
   `embedOf(w)` a YouTube/Vimeo/… player for an `<iframe>`. Show them as the original does (often
   muted, looping and playing by themselves in a grid; with controls on a project page). Every
   other work is a picture: `img(w)`.
7. **Escape all text** with `esc()`. `block.html` is already safe to insert as it is.
8. **Desktop and phone**, like the original.
9. **No shop.** Portable doesn't sell things (yet). Leave out carts and bag icons, item counts,
   prices, "Buy", "Add to cart", "Shop" or "Store" links and buttons, checkout, newsletter sign-up
   forms, cookie banners and site-builder badges, even when the original shows them. Keep the
   space they took looking natural (the menu just has one item fewer). "Sold" notes in the
   artist's own text are fine: they come from `site`.

## What "done" means

Side by side with the original, someone who knows the site should feel it's the same site: same
layout, type, spacing, colours, menu, how pictures are arranged, how a project page reads. Small
differences are fine; a different feel is not. Don't add things the original doesn't have.

Work in this order:

1. Read SCHEMA.md and site.json, and look at every screenshot in original/.
2. **Measure before you write CSS.** Screenshots are small; numbers are exact. With `inspect`, on
   desktop and phone, read the original's: fonts (family, size, weight, line height, letter
   spacing, case) of the menu, site title, headings, captions and body text; colours (text,
   links, backgrounds); the page width, side margins and spacing between blocks; the header and
   footer (height, what's in them, fixed or not); and how pictures are laid out: columns, gaps,
   each picture's width and height, cropped or whole, captions under, beside or on hover. Load
   the fonts the original uses (Google Fonts, or the closest free match if it's a paid font).
   One `inspect` can return many numbers at once: `[...document.querySelectorAll('nav a')].map(e =>
   ({t: e.innerText, ...(({fontFamily, fontSize, fontWeight, letterSpacing, textTransform, color}) =>
   ({fontFamily, fontSize, fontWeight, letterSpacing, textTransform, color}))(getComputedStyle(e))}))`.
3. Write the theme, build, and compare your screenshots with the originals page by page, desktop
   and phone. Look at the original pages you haven't been given too (a project page that looks
   different, a text page) with `original`.
4. Fix differences until it's as close as you can get. Run `check` and fix every failure.

After that, a reviewer compares your pages with the original side by side and may send you
differences to fix: fix them the same careful way.

When you finish, write `theme/NOTES.md`: what you matched, what you couldn't, and any place the
data was missing something you needed.
