# Portable backend

Paste the address of an existing portfolio site and get back a copy of it
that looks the same, can be changed, and can be published somewhere else.

```
app/        the web app: paste a link, check the copy, change it, publish
importer/   the copier and its checks (Node, Playwright, sharp)
starter/    the earlier template approach (kept, not used by the app)
```

## Run it

```
(cd importer && npm install && npx playwright install chromium)
node app/server.mjs        # http://localhost:4500
```

The app has no dependencies of its own. Optional settings, all environment
variables:

| Variable | What it does |
|---|---|
| `PORT` | Port to listen on (default 4500) |
| `VERCEL_TOKEN` | Turns on Publish. Without it the app offers a download instead |
| `VERCEL_TEAM_ID` | Publish into a team instead of the token's own account |

"Change in words" needs the `claude` CLI signed in on the machine
(`claude auth login`); without it the app says so and the rest still works.

## What the artist does

1. **Paste.** The site's address goes in; copying starts.
2. **Check.** The original and the copy side by side, scrolling together, at
   desktop or phone width, page by page. On a large site this opens while
   pages are still being copied (once 8 pages are in and 15 seconds have passed).
3. **Change.** Click anything on the copy:
   - double-click text to retype it in place (Enter saves, Esc puts it back);
     a menu word or footer line is changed on every page
   - click a picture to swap it for one from the computer
   - or say what should change in words
   Every change can be undone, newest first.
4. **Publish.** To Vercel when a token is set, otherwise a zip of the site.

Sites live in `app/data/sites/<host>/clone/` and each one is previewed at
`http://<host>.localhost:4500/` (`m.<host>.localhost` forces the phone copy).

## How the copy is made

`importer/src/clone.mjs <url> <out dir>` opens every page of the site in a
real browser, twice (1440 wide and 390 wide), waits for it to settle, scrolls
it through so everything that loads late has loaded, and writes down the page
as the browser has it: the HTML after scripts have run, the stylesheets, and
the typefaces actually used. The site's own scripts are left out; a small
script of ours (`clone-runtime.js`) brings back what they did that matters to
a visitor (menus that open, slideshows, things that change on scroll).

Things it takes care of along the way:

- pictures that only load when scrolled to, and sites that unload them again
- content that fades or slides in on scroll (it is shown, not left hidden)
- custom elements with shadow trees (Cargo 3), whose repeated styles are
  shared between pages rather than written into each one
- headers that change once the page is scrolled
- links between pages, pointed at the copy; pages are found by following them

`clone-media.mjs` then downloads every picture and film the pages show into
`dist/_portable/media/` (two sizes of each picture, films up to 150 MB) so
the copy no longer leans on the original host. The app runs this in the
background while the artist is checking the copy.

What comes out:

```
clone/
  dist/                  the site, one folder per page, plus
    _phone/              the same pages as copied at phone width
    _portable/           runtime.js, edits.css, assets/ (CSS, fonts), media/
  original/<page>/       pictures of the original, for the side-by-side
  pages.json             every page: address, title, size
  media.json             where each saved picture came from
```

`dist` is a git repository: the copy is the first commit and every change the
artist makes is one more, which is what undo steps through.
`_portable/edits.css` is loaded last by every page; changes to the look of
the whole site go there.

A phone gets the `_phone` page and everything else gets the desktop one. The
preview does this by user agent; the published site does it with two rewrite
rules in a generated `vercel.json`.

## Checking accuracy

```
cd importer
node src/clone-bench.mjs [--only a,b]     # copy every site in bench/sites.json
node src/clone-audit.mjs [--pages 6]      # then compare whole pages
```

`clone-bench` copies each site into `runs/clone/<name>/` and scores the first
screen of three pages against the original. `clone-audit` is stricter: for a
sample of pages at both widths it loads the original and the copy, scrolls
both, photographs the whole page (up to 6000px) and records how alike they
are, the page heights, pictures that failed to load and sideways scrolling.
Results go to `runs/clone/audit.json`, pictures to `runs/clone/audit/`.

The test set is mostly Yale School of Art painting and printmaking students'
sites, on Cargo 2 and 3, Squarespace, Wix, Webflow, Format and Adobe
Portfolio.

## Known limits

- **Publishing has not been run against Vercel.** The upload and deploy code
  is written and the plan it would send can be read at
  `/api/sites/<id>/plan`, but no token has been set on this machine.
- **Typefaces.** The copy keeps the fonts the original uses, including ones
  the platform licenses (Typekit, Cargo, Squarespace). Whether an artist may
  serve those from another host is a licensing question to settle before
  publishing for real users.
- **Forms.** Contact forms are copied as they look but have nothing behind
  them. Shops, password pages and anything that needs the platform's server
  are the same.
- **Sites that turn automated browsers away** cannot be copied.
- **Size.** Picture-heavy sites are large once the media is saved (hundreds
  of MB for 50 to 60 pages).
- **Speed.** Most sites copy in one to two minutes; a 60-page Cargo 3 site
  with long pages takes several.
- **Movement.** Pages with a running clock, an animated background or a
  slideshow that advances by itself will not match the original at any given
  moment, and score lower in the audit for that reason.

## The earlier approach

`importer/src/import.mjs` and the stages beside it (`crawl`, `extract`,
`rebuild`, `compare`, `theme`) read a site's content into `content/site.json`
and rebuilt it on the Astro template in `starter/`. It was put aside because a
template could not match arbitrary sites closely enough. The code still runs
(`node src/import.mjs https://site.example --serve`) but the app does not use
it.

## Model access

`importer/src/llm.mjs` shells out to the Claude Code CLI (`claude -p`). Only
"change in words" uses it; copying a site uses no model. A request runs in the
site's own repository with a six-minute limit, and is put back if it fails.
