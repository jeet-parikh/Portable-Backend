# Portable backend

Spike of the import pipeline: paste an existing portfolio URL, get back a
rebuilt site in its own repository, ready to deploy.

```
importer/   the pipeline (Node, Playwright, sharp)
starter/    the Astro template every artist's site starts from
app/        a minimal web app over both: paste a link, check the preview, edit
```

## The app

```
node app/server.mjs        # http://localhost:4500
```

No dependencies beyond the importer's. Styled after the Figma hi-fi screens
(paste your site, does this look like you?, Sketchbook / Split / Portfolio).
It covers the basic product flow:

- Paste a link, watch the four import steps, then "Does this look like you?"
  with the rebuilt site in a desktop or phone frame.
- Sketchbook: reorder, hide, rename, re-section and delete works, pick a cover,
  edit site name / intro / email, sections and page text. Each save rewrites
  `content/site.json` and rebuilds (about half a second).
- Design: colours, menu placement, columns, grid kind, captions, spacing.
  These write `src/design.json` and `src/styles/tokens.css`.
- In words: sends the request to a coding agent in the site's repository.
  Needs the `claude` CLI signed in on the machine; otherwise it says so.
- Publish is a stub. Sites live in `app/data/sites/<host>/` and each preview
  is served at `http://<host>.localhost:4500/`.

## Quick start

```
cd importer
node src/import.mjs https://site.example --serve
```

Phase 1 runs with no model and no screenshots and ends with a browsable
preview: every page read for content (parallel, images not downloaded), draft
content from layout, media left on the original host, and a theme (colours,
type, menu placement, grid, captions, work-page layout, nearest open font)
measured from a second, short capture of the home page and a few work pages
with real images. Typical totals are 13 to 30 seconds per site.

`node src/bench.mjs [--reuse] [--shots] [--only a,b]` runs the nine sites in
`bench/sites.json` and writes `runs/bench/report.json` with timings and counts,
with changes against the previous run.

Add `--full` for phase 2, which replaces the draft with the exact rebuild
using the stages below. It needs model access and takes minutes, so in the
product it runs in the background while the artist continues onboarding.

## Pipeline

Each stage reads and writes `importer/runs/<host>/`, so stages can be rerun
on their own.

| Stage | Command (from `importer/`) | Model? | Output |
|---|---|---|---|
| 1. Crawl | `node src/crawl.mjs https://site.example [--fast \| --content-only]` | no | `crawl/`: per-page screenshots (desktop + mobile), DOM text and computed styles, every image and font |
| 2. Extract | `node src/extract.mjs runs/site.example` | yes, text only | `site/`: starter copy with `content/site.json` and resized media |
| 3. Rebuild | `node src/rebuild.mjs runs/site.example` | yes, coding agent | `design/brief.md` (measured layout, type, surfaces, reference crops), then `site/` restyled to match, plus `IMPORT_NOTES.md` |
| 4. Compare | `node src/compare.mjs runs/site.example --pages home,<id>` | no | `compare/`: side-by-side images, similarity scores, and `text.md` (every text's offset from the original, in px). About 10 s. |

Stage 3 starts from the brief instead of exploring the capture, and calls
stage 4 at most three times.

## What the no-model draft understands

Tested on Cargo, Squarespace, Wix, Webflow, Format and Adobe Portfolio sites:

- Works listed on the home page, or on "Work"/"Projects" pages one level down
  (those become sections).
- Home pages that are only a splash: the menu on the inner pages is used.
- Pictures painted as CSS backgrounds, and tiles linked only through a picture.
- About / Contact / CV pages become pages, not works; menu icons and logos
  repeated on every page are not anyone's work.
- One-page portfolios: the home page's pictures and words become a single
  gallery that is laid out on the new home page (`design.home: "gallery"`).
- A bare domain that redirects to `www.`.

Known gaps: Wix galleries load only their first few pictures in the quick
crawl; work that is only an external link (YouTube, Vimeo) is not a work yet.

## Design decisions

- **Content and design are separate.** `starter/CLAUDE.md` is the contract:
  everything a visitor reads comes from `content/site.json`; everything else
  is design. Day-to-day edits (add a work, change a title, hide a piece)
  rewrite the JSON and redeploy, with no agent involved. Only design changes
  need the coding agent.
- **The crawl is deterministic.** No model looks at the live site. Lazy
  loading, shadow DOM, intro splashes and works that open as panels are
  handled in `crawl.mjs`.
- **Models structure text; they never choose images.** Which images belong to
  a work, and their order, come straight from the crawl.
- **Fonts are not copied.** Most portfolio hosts serve commercially licensed
  fonts. The rebuild substitutes open ones and records the substitution.

## Model access

`src/llm.mjs` shells out to the Claude Code CLI (`claude -p`), which must be
signed in (`claude auth login`). In production this becomes the Claude Agent
SDK running in a per-job sandbox.
