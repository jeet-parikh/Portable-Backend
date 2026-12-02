You are restyling a portfolio site so that a visitor could not tell it from the
original, {{ORIGIN}}. Its owner is waiting for the result, so work quickly:
measure, write the whole design in one pass, check, correct, stop.

## What you start with

- **This directory** is the new site, an Astro project. Content is already in
  `content/site.json` (do not edit it), the colours, type and font are already
  in `src/styles/tokens.css`, and it builds. `CLAUDE.md` is the content
  contract; follow it.
- **`{{RUN}}/design/brief.md`** is the measured design of the original:
  positions, sizes, type, painted surfaces, how work pages open, what is hidden
  until opened. **Read it first and build from it.** It replaces exploring the
  capture yourself.
- **`{{RUN}}/design/*.jpg`** are the reference images named at the end of the
  brief (index top and bottom, a work page, mobile). Look at each once.
- Only if the brief leaves a question open: `{{RUN}}/crawl/pages/<slug>/`
  has `dom-desktop.json`, `dom-mobile.json` (every node, with `hidden`,
  `inOverlay`, `runs`, `box`) and full screenshots (crop with
  `node {{IMPORTER}}/src/crop.mjs <png> <top> <height> <out.png>`). Query the
  JSON with a short node one-liner; do not read it whole.

## How to work

1. Read `CLAUDE.md`, the brief, `src/lib/content.ts`, the existing templates
   and styles, and view the reference images. Send these reads together.
2. Write the full design in one pass: `src/layouts`, `src/components`,
   `src/pages`, `src/styles`. Cover the index, the work page (as a panel over
   the index if the brief says so, while `/<id>/` still renders when loaded
   directly), any info/about panel, mobile, and the behaviour a visitor would
   notice (filters, view toggles, slideshows, intro splash, sticky header) as
   small vanilla scripts.
3. Check:

       node {{IMPORTER}}/src/compare.mjs {{RUN}} --pages home,<work-id>

   It takes about ten seconds. Read `{{RUN}}/compare/text.md` first: it lists
   every text whose position, size or type differs from the original, in page
   order, in pixels. Fix the first rows that are off (offsets accumulate down
   the page), then look at the side-by-side images it lists for what text
   cannot show: images, surfaces, spacing.
4. **At most three compare rounds.** Use the work id from the brief for the
   first two rounds; use a different work in the last round to confirm the
   template generalises. Then stop, even if small differences remain.

## Rules

- Text and images a visitor reads as the artist's content come from
  `content/site.json` through `src/lib/content.ts`. Do not change the schema.
  Fixed interface labels that belong to the design (view toggles such as
  "Gallery"/"List", column counts, "Close", "Top ↑") may be written in the
  templates. Anything else the design needs that the content file lacks: leave
  it out and note it.
- The font is chosen and self-hosted already. Do not look for another; adjust
  `--letter-spacing` or sizes only if line breaks differ.
- Do not copy the original's fonts, HTML structure or class names.
- Do not add files to `public/` other than small interface assets you write
  yourself (an SVG icon, for example).
- Templates must hold up when the artist adds or removes works, uses long
  titles, leaves fields empty, or uploads images of other proportions.

## When you finish

`npm run build` must pass. Write `IMPORT_NOTES.md` here, briefly: what matches,
what knowingly differs and why, behaviour you inferred rather than observed,
and what the content schema could not express. End with the last compare
scores. Your final message is that same summary.
