# Spec: imported sites in their own look

## What it does

1. **Import:** an artist pastes their site. The site they get looks the same as their old one, with all their works in Portable's data.
2. **Works:** adding, editing, hiding and reordering works in the studio keeps the site's look.
3. **Design in words:** the artist describes a change, and the site changes.

## Model

A site is:

```
sites/<slug>/
  site.json            content (same format as today)
  media/               our copies of every picture
  template/
    shared/            CSS, fonts and other files the pages share
    <page>/index.html  each page: their HTML, with markers
  history/             earlier template versions (design undo)
  live/                the published output
```

- `site.json` is content and `template/` is design. The studio only writes `site.json`. Design edits only write `template/`.
- Publishing makes `live/<page>/index.html = fill(template/<page>/index.html, site.json)`.

## Markers

The only contract between the template and the data:

| Attribute | On | Means |
|---|---|---|
| `data-pt-list="<id>"` | a list's parent element | a list of works or projects |
| `data-pt-item="<id>"` | each entry | one work or project |
| `data-pt-part="<item id>"` | extra blocks of an entry | e.g. a Fluid Engine caption block |
| `data-pt-key="work:<id>"` / `"project:<id>"` | each entry | which one it shows |
| `data-pt-text="title\|caption\|year\|size\|material"` | text elements | the field this text shows |
| `data-pt-wrap="…{}…"` | text elements | the text around the value (e.g. quotes) |
| `data-pt-img="work:<id>"` | `<img>` | the work this picture shows |
| `data-pt-fluid` | a list's parent element | Squarespace Fluid Engine grid |
| `data-pt-layout="masonry"` + JSON | a list's parent element | positions to redo when the list changes |

## Import (`src/template/`)

After the crawl and `site.json` are done, for each page the copier saves:

1. **`copy`:** their HTML and CSS as drawn, with scripts removed (`clone.mjs`). Use a normal browser identity, because Cargo serves no pictures to headless Chrome.
2. **`detect(page)`:** a list is the lowest parent with at least 3 similar children that each hold a picture. Builder rules:
   - **Fluid Engine:** every block on the grid is a candidate. A picture block owns the caption blocks directly under it in the same columns.
   - **Masonry:** placed items record their position, so it can be redone.
   - **Stacked items** (a slideshow, all in one place): left as they are.
   - **Text between items** (a written page): items stay where they are.
3. **`tie(lists, site)`:**
   - An entry linking to a project's page (via a link inside it or its own `href`, and not to the current page) is that project.
   - Otherwise, a picture whose media name matches a work is that work. Media name = `sha1(imageKey(src))[0:12]`, or the name directly if the src is already `/_media/<name>.webp`.
   - If several works share that picture, use the one in this page's project, then one that isn't hidden.
   - Text whose content equals a field's value, ignoring quotes around it, is marked as that field.
4. **`mark(page)`:**
   - write the markers
   - point every picture we have at `media/` and remove `srcset`
   - add the reveal style for scroll-in animations (`.preSlide` etc.)
   - save the page to `template/`

Untied entries (pictures the import missed) keep their markers without a key.

## Fill (`src/template/fill.mjs`)

`fill(html, site) → html`. A pure function using linkedom, with no browser.

For each list:

1. **Order.** Start from the page's own order. A list that shows at least half of a project's shown works mirrors that project: works added to the project join after the work before them. Any other list keeps only its own picks.
2. **Drop** entries whose work or project is hidden or deleted, along with their parts.
3. **Keep** each existing entry:
   - its picture is set from `media/`
   - if the work changed, its `data-pt-text` fields are set (using `data-pt-wrap`)
   - its link goes to the project page
4. **New** entries are copied from the first tied entry:
   - fields are filled from the data
   - all other text is cleared
   - the first picture is set and the other pictures are removed
5. **Untied entries** stay right after the entry before them.
6. **Layout:**
   - **Fluid Engine:** entries take the original cells in reading order, separately for each screen size, from the template's CSS. Extra entries get new cells: cells continue down the page one row-height at a time, using the gap between the first two rows. Captions keep their distance below their picture. Blocks below the list move by the change in rows, and the grid's row count is updated. Output goes in a `<style data-pt="grid-<list>">`.
   - **Masonry:** each entry goes into the shortest column. Its height is the recorded one, or for a new work, column width × picture aspect from `site.json`.
   - **Everything else:** document order is the layout.
7. If a list's entries and their order didn't change, leave it exactly as it was.

## API (in `sites.mjs`; the existing routes stay the same)

| Call | Change |
|---|---|
| `POST /sites` | Copies `template/` from the import too |
| `GET /sites/:slug/draft/<page>` | `fill(working template, working site.json)` |
| `POST /sites/:slug/publish` | Fills every page into `live/` and publishes the working template |
| `POST /sites/:slug/design` `{page?, request}` | New: design in words (below). Answers `{ok, pages, note}` |
| `POST /sites/:slug/design/undo` | New: restores the previous template version |

## Design in words

1. **Input** to the model (`claude-opus-5-5`):
   - the request
   - the page's template HTML, or the shared CSS if the request is about the whole site
   - the list of markers on that page
   - a screenshot of the current draft
2. **Output:** edits as search-and-replace pairs on named template files, or a new page made by copying an existing one.
3. **Rules given to the model:**
   - edit design only
   - keep every `data-pt-*` attribute and the element it's on, unless the request removes that section
   - to add a list of works, copy an existing marked list's structure
   - never write content (work titles, captions) into the template
4. **Check after applying:**
   - every marker key that was there is still there, except in sections the request removes
   - `fill` runs without errors
   - a screenshot of the draft is not blank

   If a check fails, send the error back to the model once. If it fails again, discard the change and answer `{ok: false, note}`.
5. **Save:** the template before the change goes to `history/<n>/`. The change is a draft until Publish.

## Studio (portable-web)

- Works, projects, pages and uploads stay as they are, saving to `site.json`.
- The preview shows the draft fill.
- **New:** a design box on the preview, showing the result with an undo button. The publish list includes design changes.
- When a page has no list a new work can go into, say so and suggest a design request ("add a grid of my latest works here").

## Removed from imports

- the look step (`theme`)
- `look/render.mjs` (`renderSite`)

Portable's own themes stay for artists who start fresh.

## Done when

On 20 builder sites (Squarespace 7.0 and Fluid Engine, Cargo, Wix, Format, Pixpa, Adobe Portfolio):

- **Look:** the published site vs. the original scores ≥ 0.95 on desktop and phone, using greyscale mean-absolute-difference at 180px width over the top 1800px.
- **Edits:** renaming one work, hiding one and adding two shows the right works, titles and pictures, with nothing overlapping, in the site's own style.
- **Design:** five standard requests apply and keep the works list working:
  - 3 columns
  - bigger titles
  - a darker background
  - add an About page like this page
  - add a grid of latest works on home

## Known gaps (fixed in the copier and tie steps)

- Web fonts lost on some Wix sites.
- Lists without pictures (text-only project links) aren't detected yet.
- Slideshows and other script-driven parts show their first frame.
