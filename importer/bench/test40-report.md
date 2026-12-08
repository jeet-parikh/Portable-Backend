# Import test: 37 builder sites (2026-12-07)

## Run 4 (overnight fixes), 50 sites

All 50 sites were imported fresh through the service ($5.48 of model spend), refreshed with the final code, screenshotted and judged against run 3 using the same brief.

| | Run 3 | Run 4 |
|---|---|---|
| All the work came through | 36 | 38 |
| Some missing, or junk | 14 | 11 |
| Main portfolio missed | 0 | 1 * |
| Look close | 8 | 14 |
| Look recognizable | 35 | 35 |
| Look off | 7 | 1 |
| Ready as is | 3 | 1 * |

\* Three run-4 regressions were found by the judges and fixed afterwards: mariafernandarivera (the home showed 1 of 17 works), and samanthakeelysmith and bryanfernandezstudio (year galleries were dropped from the menu). The fixed output was checked, but not re-judged. With them, it should be 41 complete, 0 missed and 3 ready.

**Better in run 4:** 877858.cargo.site, wynneneilly, lisamaltby, katemcquillen, alicexz, seifkousmate (content); elissamedina, armankuzel, ardalansadeghikivi, lauraberger, matthewparkart (look).
**Worse:** helenahauss (6 drawings linked from the home were not imported).

### What changed

**Crawl**
- Format: horizontal strips, content that scrolls inside its own box, and Format's own pictures now load. For example, wynneneilly's Have / Hold page went from 0 pictures to 9.
- Cargo sites on their own domain are followed there: 877858.cargo.site redirects to averymei.com in a script, and its Animation page is now found.
- Wix galleries that open pages on click get their links from the page's own data. This is untested end to end; see below.
- A large size in an image's srcset is preferred over the small grid thumbnail. Format signs each size, so a larger one can't be requested later.

**What becomes a project**
- Works that no menu or home link leads to become drafts.
- A single-artwork page stays visible unless a series on show already holds its pictures.
- A page made of other works' covers becomes a section.
- 404 pages are skipped. About, contact, CV and press pages are kept.

**Home**
- A one-project site opens on that project.
- These homes are now galleries: Format single-artwork galleries, a long "Featured" thumbnail wall (alicexz, 78 pictures), and a home strip or slideshow, which stays one (sophiekahn).
- A home of headings over picture strips stays an index (jogoodberry).
- A full-width banner leads a long home page.

**Titles**
- Fixed: sentence-like titles, dates used as titles, pager words, "Skip to Content", one site title repeated on several works, and repeated "| Name" tails.

**Menus**
- Removed: separators, cart counts, duplicate copies from the phone menu, and entries that lead to empty sections.
- Side menus with click-to-open folders are read from the menu outline.
- Also read: picture menus set lower on the page (with cleaned labels such as "Resume"), Cargo text-run links, short menus such as "About" alone, and Wix "Menu" pages. A "Works" toggle leads home.

**Look**
- Painted page backgrounds are found: elissamedina is pink and mindynguyen is cream.
- Slideshows no longer overflow the page.
- YouTube and Vimeo videos get stills and play on project pages.
- Feed widgets and "Powered by …" captions are dropped.

**Other**
- Caption splits are cached, so a re-run doesn't call the model again.

### Not done, or not verified

- **The Anthropic API credit ran out** near the end of the night. Fresh imports after that point had no model, so the Wix gallery-link change could not be tested end to end. A no-model crawl of yukaidu went from 4 to 30 visible client projects, but that needs a run with the model. Refreshes after that point used pattern caption splits instead of the model's.
- **Known open issues:**
  - Menus that are only a hamburger icon (yukaidu), and 16 sites still on a generated menu.
  - Squarespace folder dropdowns (alicexz, jennisparks).
  - Wix HTML-embed galleries (charlypalmer).
  - Format thumbnails that are signed at 300px on pages that only show the small size (wynneneilly).
  - Leftover form labels on contact pages (lauraberger).
  - Header and font differences on many sites. These are the main reason only a few sites are "ready".
- **Noise:** the layout pass measures the live site each time, so menu reads can differ slightly between runs (pingszoo).

The sites are listed in `test40.json`. They ran through the import service (`src/service.mjs`) at its real settings: 2 imports at a time and a $3 cap per import.

## Result

- **Ran clean:** all 37 imports finished in 18 minutes for $3.66 of model spend ($4.02 counting the re-runs). There were no crashes, timeouts or stuck imports.
- **One refused correctly:** vh1312portfolio.cargo.site is private, and the artist would get the right message.
- **Scope:** 36 imports finished. matthewparkart.com belongs to a UX designer, not an artist, so it is out of scope. That leaves **35 sites to judge**.

| | Sites | Share |
|---|---|---|
| All the work came through | 25 | 71% |
| Some of the work missing, or a lot of junk | 6 | 17% |
| Main portfolio missed | 4 | 11% |
| Look close to the original | 8 | 23% |
| Look recognizable | 20 | 57% |
| Look off | 7 | 20% |

"All the work came through" is not the same as "ready to show the artist". Most of those 25 sites still had junk projects or a broken preview page (fixes 2 and 3 below). About 8 would pass the "yes, that's my site" moment with no cleanup.

By builder:

| Builder | Sites | Complete | Partial | Missed |
|---|---|---|---|---|
| Squarespace | 13 | 9 | 3 | 1 |
| Cargo | 10 | 8 | 1 | 1 |
| Wix | 6 | 5 | 0 | 1 |
| Format | 3 | 0 | 2 | 1 |
| Adobe Portfolio | 2 | 2 | 0 | 0 |
| Pixpa | 1 | 1 | 0 | 0 |

The 8 weakest sites were re-run and gave identical counts. These failures happen every time; they are not flaky.

## What to fix, most important first

1. **Work that only shows after a click gets missed.** This causes all 4 misses and most of the partials. Seen as:
   - Format slideshows (andycherewick: 1 of 39)
   - Format horizontal-scroll galleries (seifkousmate: 2 of about 16)
   - Cargo click-through slideshows (ericavincenzi: 1 of 7)
   - Squarespace home slideshows (benjaminhardman: 1 of 9)
   - Wix menus hidden in a dropdown (charlypalmer: the whole portfolio)
   - Squarespace pages the crawl never reached (honorbowden /portfolio, lisamaltby /project-updates)

   The crawl is a fixed script that follows links and scrolls; it never clicks. The fix is to open menus and step through galleries. That can be done per builder, or with an agent "second look" that runs only when checks flag a site (nav items not imported, an "x of N" counter, few works).
2. **Non-art pages become projects.** About 15 sites. These are:
   - blog posts, shop and product pages
   - course, services and tour pages
   - hidden, unlisted and "copy of" pages, and Wix sitemap leftovers
   - Format per-painting detail pages, imported twice

   The fix: only what the site's own menu or home page links to becomes a project. The rest are kept as hidden drafts or dropped, and the model labels shop, blog and services pages.
3. **Preview defects.**
   - The home-gallery project page returns 404 (charlypalmer, jessicachouphotography, saraandreasson).
   - Squarespace menu folders are lost, so imported projects can't be reached (sophiekahn, sethsclark, benjaminhardman, vanyaportfolio).
   - Duplicate menu items (mindynguyen, sophiekahn, ardalansadeghikivi, elizasoros).
   - Titles cut short or wrong (samanthakeelysmith, zariaforman).
4. **Look misses** (7 sites): background colours and gradients lost or wrong (lisamaltby, younggracecho, vanyaportfolio), custom fonts replaced, and two-column or masonry layouts flattened to one column.
5. **Test harness:** Cargo sites load images in a headless browser only with a normal desktop browser identity. This is why the "original" screenshots were blank. It is a problem in the screenshot script, not the importer, but check that the crawl sends the same identity.

## Per site

| Site | Builder | Content | Look | Scope | Main problem |
|---|---|---|---|---|---|
| honorbowden.com | Squarespace | missed | off | in | Squarespace /portfolio (~30 paintings, main nav item) never imported; only the 'FOR ARTISTS' web-design services page became a project |
| sophiekahn.net | Squarespace | complete | recognizable | in | Squarespace nav folders (Work/About/Exhibitions) lost in preview: Sculpture, Print, Video, Web AR+VR, Public Art etc. imported but unreachable; nav shows blank item, LEGAL and Bio twice |
| benjaminhardman.com | Squarespace | partial | recognizable | in | Home slideshow (9 photos, the only public portfolio) reduced to 1 image; 26 unlisted sitemap pages imported as projects incl. course/workshop sales pages (Nature Filmmaking Academy x3, Workshop Signup, Online Courses), none linked from preview |
| jasonarkles.com | Squarespace | complete | recognizable | in | Instruction/course pages (marble carving, figure modeling, portrait courses, Florence tours, podcast) imported as art projects |
| jessicachouphotography.com | Squarespace | complete | close | in | None major; preview page for home 'Overview' gallery project returns 404 (home-gallery project has no page) |
| sethsclark.com | Squarespace | complete | close | in | SHOP (3 product images) imported as a project; Exhibition folder (5 shows + 2015 EAY) imported but missing from preview nav |
| lisamaltby.com | Squarespace | partial | off | in | 54 /blog/ articles imported as projects while the ~30 real portfolio projects (/project-updates/*) were not imported at all; only their home-grid covers survive as 'Work' (31) |
| lauraberger.com | Squarespace | complete | recognizable | in | Home 'Selected Work' slideshow becomes a tile grid (Work, Prints) rather than the single-image slideshow; Prints (shop, 2 imgs) kept as a project |
| jennisparks.com | Cargo | complete | recognizable | in | Landing page is the shop, so 'Work' project (27) is shop banners/product shots; real portfolio lives at /Home |
| saraandreasson.com | Cargo | complete | recognizable | in | Preview drops the clients columns/sidebar layout (bio shrunk to tiny text over a grid); Work (home feed, 106) project page 404 in preview |
| pingszoo.com | Cargo | complete | close | in | Minor: serif font replaces the custom sans; otherwise same cream sidebar layout |
| vanyaportfolio.cargo.site | Cargo | complete | off | in | Dark/gradient Cargo backgrounds and display font lost (preview is plain white); preview home links only 6 of 10 categories (Comics, Character Designs, Experimental 3D, Product Designs unlinked) |
| zariaforman.com | Wix | complete | recognizable | in | All 16 travel galleries + Drawings captured; extras PRESS/oldpress/UNESCO/Le Figaro imported as art projects |
| charlypalmer.com | Wix | missed | off | in | Wix: only a shop product page + home strip imported; Original Fine Art / Illustrations (29 imgs) / Commercial Art / Shop galleries never crawled (Portfolio is a dropdown) |
| lydiakahill.com | Wix | complete | recognizable | in | Home 14-tile project grid became 3 tiles; Contact form and Buy Stock Artwork shop imported as projects |
| karenjrevis.com | Wix | complete | recognizable | in | Wix background pattern and studio photos imported as works; shop/SWAG/copy-of-home/blank pages imported as projects; About/CV pages missing |
| katemcquillen.com | Format | partial | recognizable | in | Format: each painting's detail page imported as its own project, twice (numeric id + slug) -> ~35 junk 2-3 work projects; Paintings I (/gallery) not a project |
| andycherewick.com | Format | missed | recognizable | in | Format slideshow galleries: General Labor (1 of 39) and Follies (1 of 19) produced 0 projects; only 6 loose works |
| jcov.myportfolio.com | Adobe Portfolio | complete | close | in | None significant; home cover tiles differ slightly from original |
| porfoliociro.myportfolio.com | Adobe Portfolio | complete | recognizable | in | Adobe Portfolio long-form case-study pages: all text blocks dumped above images, layout of text/image pairs lost; 'Coming soon' page made the header title |
| julia-ulrich-art.com | Pixpa | complete | recognizable | in | Layout drift: centered header -> left logo/right nav; 3-col masonry Works -> single column; home split hero lost |
| matthewparkart.com | Pixpa | partial | off | out | Pixpa: 21 UX case-study pages (/ui/*) collapsed into one 'Work' project of 18 cover images; case study contents not imported; Other Work/Traditional only as text page |
| mindynguyen.me | Squarespace | complete | recognizable | in | Nav shows ABOUT x3 + EMAIL (about, about-old, about-1 duplicates); hidden pages (gallery-image, travel-guides, play) imported as projects |
| samanthakeelysmith.com | Squarespace | complete | recognizable | in | Squarespace slideshow gallery: preview pushes image off right edge (layout bug); project titles truncated '2024' instead of '2024 - 2026' |
| elizasoros.com | Squarespace | partial | off | in | Split STILL/MOVING home flattened: stills+films lumped into project 'Home Set Mobile' (mobile-variant page) with films duplicated in 'Work'; preview home shows 4 overlapping images, project pages render 0 images and aren't linked |
| nicholasdornellas.com | Squarespace | complete | recognizable | in | Extras/dups: hidden 'early1' duplicates 'early-works' (13 each), unlisted '⸬' blog and 'portraiture-wells' imported; 'Studio' (1 image) missing |
| mariafernandarivera.com | Squarespace | complete | close | in | None major; home captions shortened to title+year (medium/size dropped), 'Works' nav link and social icons missing |
| sydneykleinrock.com | Wix | complete | recognizable | in | Imported whole Wix sitemap: ~20 orphan/unlinked pages (2018-2025 year pages, project01-04, Gaudi, design, worn, 'Homepage', booking-form as 'WORK EXAMPLES') became projects beside the 2 real painting galleries |
| bryanfernandezstudio.com | Wix | complete | close | in | Minor: CV page titled 'About' (two 'About' pages) |
| seifkousmate.com | Format | partial | close | in | Format horizontal-scroll galleries: only first 2-3 images per project captured (e.g. Waha 2 of ~16, Silence 3 of ~9, Invisible Frontline 2 of ~12); 3 'Documentary work' dropdown projects missing (Haratins, Six meters from the dreamland, Portraits of Boujlouds) |
| younggracecho.com | Cargo | complete | off | in | Look: original white bg with big red What/Work/Who nav left and red name right; preview is dark bg with tiny white text in a sidebar |
| soniakahn.art | Cargo | complete | close | in | None major; original home is a 'website update in progress' text page, importer recovered 12 unlisted project pages and shows them as a home grid |
| ardalansadeghikivi.com | Cargo | complete | off | in | Duplicate nav: 'Selected Work'/'MISC' imported both as text-only pages (render 0 images) and as '● ● ●' projects; desktop/window metaphor of the original lost |
| ericavincenzi.com | Cargo | missed | recognizable | in | Cargo click-through slideshow on home: only image 1 of 7 captured (+ a 'LOREM IPSUM' template placeholder work); Information page not imported |
| clarinelee.com | Cargo | partial | recognizable | in | 3 projects missing (For All the Remnants ~15 imgs, the ocean/윤슬/mistranslated letters ~7, Letters of Illegibility (___) ~4); 4 category index pages (photography/book design/printmaking/textiles) imported as projects duplicating works; 4 projects titled by date ('2022 - ongoing' x3, '2024') |
| christianamayagarcia.com | Cargo | complete | recognizable | in | Home long scroll (86 imgs) became project 'Work' (87) but preview home shows only 2 images; ~25 unlisted/archive pages imported as projects (e.g. 'Archive homepage', 'by the pond home page') |
