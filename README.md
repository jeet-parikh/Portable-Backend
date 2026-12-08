# Portable backend

Paste the address of an existing portfolio site and get back the artist's
work in Portable's own format: projects, works, captions, pages and a design,
ready for the portable-web apps (web and mobile) to show and edit.

```
app/        a local test app for the copier: paste a link, check, change, publish
importer/   the importer (Node, Playwright, sharp)
```

## Importing into Portable's format

```
cd importer && npm run import -- https://artist.example [--out DIR] [--no-model]
```

Writes `runs/<host>/portable/site.json` and `runs/<host>/portable/media/`.
Takes 20–40 seconds for a typical builder site.

1. **Read** (`crawl.mjs --content-only`): every page once, text and picture
   addresses only. Pictures are answered with a one-pixel stand-in so nothing
   heavy is downloaded.
2. **Structure** (`extract.mjs`): sort pages into projects, text pages and
   the index order. A layout-only draft always runs; a model then reads the
   text to fix titles, sections and pages when one is available.
3. **Measure** (`crawl.mjs --layout`, `theme.mjs`): load a few pages with
   real pictures and fonts to read colours, type, columns and captions.
4. **Convert** (`portable.mjs`): into the format below. Menu headings become
   sections, folder landing pages that repeat a project are dropped, a page
   with one picture becomes a single work, captions are split into title,
   year, size and material, and pictures are saved at up to 2000px (webp).

### The format

`importer/src/portable-site.mjs` defines it and checks every import
(`normalizeSite`). Works and the design are the mobile app's own model
(`portable-web/mobile/src/data/types.ts`, `design.ts`) so they drop straight
in; on top of that:

| Field | What it is |
|---|---|
| `projects` | A series, exhibition or commission with its own page: title, year, section, statement, details, cover, and its works in order |
| `works[].project` | The project a work belongs to, or null for a work on its own |
| `works[].caption` | The original caption, kept whole beside the split fields |
| `sections` | Categories from the original menu ("Painting", "Print") |
| `pages` | About, CV, Contact as blocks of text and links |
| `links` | Email and other sites (Instagram etc.) |
| `home`, `site.order` | Projects and loose works in the original's order |
| `notes` | Anything the import could not do (pictures that would not download) |

### Model access

The structure and caption steps use Claude when it is available:
`ANTHROPIC_API_KEY` (production) or a signed-in `claude` CLI (development).
Without either, or with `--no-model`, they fall back to layout and pattern
rules; names, numbered titles, emails and menu sections are still handled, but
titles hidden in body text and unusual captions come out rougher.

## The copier

The rest of this file describes the earlier approach, a page-by-page copy of
the original site, kept for a possible "keep my exact site" option and for
checking imports against the original.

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

There are two ways, and the app picks one per site:

| The site is… | Copied by | How it behaves like the original |
|---|---|---|
| made on a builder (Squarespace, Cargo, Wix, Format, Webflow, Adobe Portfolio…) | `clone.mjs`: finished pages without the builder's scripts | what each page does when clicked, hovered or scrolled is recorded while copying and replayed |
| hand-made (React, Next, Vue, Svelte, Astro, plain HTML, self-hosted WordPress…) | `clone-live.mjs`: the site's own pages and scripts, with everything they load | by construction: it is the same code |

`clone-live.mjs` exports `platformOf(url)`, which reads the home page and
names the builder, or `null` for a hand-made site. A live copy checks itself
before it is accepted (`clone-live-check.mjs`): every page is opened with the
original out of reach, and must look like the original, load nothing from
elsewhere that it needs, and respond to a few presses the way the original
does. If it does not pass, the app copies the site as finished pages instead.

### Builder sites: finished pages, with recorded interactions

`importer/src/clone.mjs <url> --out <dir>` opens every page of the site in a
real browser, twice (1440 wide and 390 wide), waits for it to settle, scrolls
it through so everything that loads late has loaded, and writes down the page
as the browser has it: the HTML after scripts have run, the stylesheets, and
the typefaces actually used. The site's own scripts are left out; a small
script of ours (`clone-runtime.js`) brings back what they did that matters to
a visitor (menus that open, slideshows, things that change on scroll).

Things it takes care of along the way:

- only links a visitor can reach are followed: hidden draft pages that the
  builder still lists in its markup are left out
- a Cargo 2 page is copied as a visitor arriving from another page sees it
  (Cargo shows a set as a grid of thumbnails that way, and as a long feed when
  its address is opened directly)

- pictures that only load when scrolled to, and sites that unload them again
- content that fades or slides in on scroll (it is shown, not left hidden)
- custom elements with shadow trees (Cargo 3), whose repeated styles are
  shared between pages rather than written into each one
- headers that change once the page is scrolled
- links between pages, pointed at the copy; pages are found by following them

Before each page is saved, `clone-states.mjs` tries it out while the
original's scripts are still running: it presses everything a visitor could
press (menus, thumbnails, arrows, folders), hovers, lets self-running
slideshows run, and scrolls, and records how each changes the page and how a
visitor gets back. The page is then put back exactly as it was and saved, with
what was recorded written into it; `clone-runtime.js` replays it in the copy.

The runtime also makes sure nothing in the copy is dead:

- something that shows a hand but was never seen to do anything shows the
  plain arrow instead
- a press with no recording of its own, from the state the page is in, does
  the nearest thing recorded for it
- anything that opened can be closed: a close button (×, "close") or Escape
  puts the page back even where only a click on the background was recorded
`--no-interact` leaves this out; `--interact-ms` and `--interact-clicks` set
how long each page may be tried for.

`clone-media.mjs` then downloads every picture and film the pages show into
`dist/_portable/media/` (two sizes of each picture, films up to 150 MB) so
the copy no longer leans on the original host. Camera originals are brought
down to 2600px on the long side, which no screen shows better (a 22 MB Cargo
original becomes about 1.5 MB). The recorded states and fragments keep the
original addresses; a `pt-media` map on each page lets the runtime swap them
for the saved files as they are shown. The app runs this in the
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

### Hand-made sites: the live copy

`importer/src/clone-live.mjs <url> --out <dir>` loads every page at both
widths, presses and scrolls through it so everything it could ask for is
asked for, and keeps every answer: the site's own files at their own paths,
everything else (other hosts, addresses with queries, data requests) under
`_portable/x/` with a manifest. `_portable/live.js`, loaded first on every
page, sends each request the site's scripts make to the kept file, so the copy
runs with nothing from the original host. Trackers and analytics are dropped.

Because the site's scripts draw the page, changes cannot be written into the
HTML. Words and pictures the artist changes go in `_portable/edits.json`,
which `live.js` keeps applying as the page is drawn; looks go in
`_portable/edits.css`. A live copy has no `_phone/` (the site is responsive by
its own code), no `media.json` (it already holds every file), and is published
as it is, with no rewrite rules. `live.json` records what was kept, which
files are sizes of the same picture, and anything that could not be.

## Checking a copy

```
cd importer
node src/clone-deadcheck.mjs http://<host>.localhost:4500 [--limit 60] [--pages a,b]
```

`clone-deadcheck` looks at the copy alone, at desktop and phone width, the way
a visitor would. It reports links to pages that are not there, pictures that
do not load, anything that looks pressable and does nothing, close buttons
that do not close, things that open and cannot be shut, and script errors. It
exits with 2 when it finds anything.

## Checking accuracy against the original

```
cd importer
node src/clone-bench.mjs [--only a,b]     # copy every site in bench/sites.json
node src/clone-audit.mjs [--pages 6]      # then compare whole pages
node src/clone-interact.mjs [--only a,b]  # and compare behaviour
node src/clone-interact.mjs --original <url> --copy <dist dir> --name x
```

`clone-interact` opens the original and the copy side by side and does the
same things to both: presses everything pressable (then Escape, ArrowRight and
whatever appeared, such as a close button), hovers, scrolls with the wheel,
and waits. It scores how often the copy did what the original did, and saves a
side-by-side picture of every difference in `runs/interact/<site>/`. Run
against the original itself (`--self`) it scores about 100%, so a difference
is a real one.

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

- **Interactions on builder sites are not all there yet.** Menus and
  folders replay well; galleries whose pictures open over the page, and
  slideshows, are being improved. `clone-interact` shows where each site stands.
- **Very long pages run out of time.** Trying a page out has a time limit,
  and on a page tens of thousands of pixels tall it is used up before every
  control is pressed: monicamueller.ch's own filter bar (Gallery/List, columns,
  categories) is not recorded. Close buttons and Escape still work there.
- **Live copies** cannot hold what the site asks its server for on demand
  (search, forms, data nobody asked for while copying), and leave embedded
  players (YouTube, Vimeo) pointing at their own hosts.
- **Publishing** has been tried with one small site; large sites (hundreds of
  MB, single films near 100 MB) have not been tried against Vercel's limits.
- **Typefaces.** The copy keeps the fonts the original uses, including ones
  the platform licenses (Typekit, Cargo, Squarespace). Whether an artist may
  serve those from another host is a licensing question to settle before
  publishing for real users.
- **Forms.** Contact forms are copied as they look but have nothing behind
  them. Shops, password pages and anything that needs the platform's server
  are the same.
- **Sites that turn automated browsers away** cannot be copied.
- **Size.** Picture-heavy sites are large once the media is saved (hundreds
  of MB for 50 to 60 pages), and each site's history keeps every version.
- **Speed.** Most sites copy in one to two minutes; a 60-page site with long
  pages takes several. Trying each page out is most of that time.
- **Cargo text size.** Cargo sets the page's base text size by script from the
  screen's pixel density; the copy keeps the size seen while copying (a Retina
  screen), so on a plain monitor text is about 12% larger than the original.
- **Movement.** Pages with a running clock, an animated background or a
  slideshow that advances by itself will not match the original at any given
  moment, and score lower in the audit for that reason.

## Model access

`importer/src/llm.mjs` shells out to the Claude Code CLI (`claude -p`). Only
"change in words" uses it; copying a site uses no model. A request runs in the
site's own repository with a six-minute limit, and is put back if it fails.
