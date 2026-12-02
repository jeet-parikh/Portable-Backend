# Portable site

This repository is one artist's portfolio site, managed by Portable. It is an
Astro static site. The artist never sees this code; they edit through
Portable's app.

## The contract

- **Content lives only in `content/site.json`** (typed in `src/lib/content.ts`)
  and media files under `public/media/`. Portable's backend overwrites both on
  every publish. Never hardcode an artist's text, titles, links or image paths
  in templates or styles, and never edit `content/site.json` or
  `src/lib/content.ts` as part of a design change.
- **Everything else is the design** and is free to change: `src/layouts`,
  `src/components`, `src/pages`, `src/styles`, client-side scripts.
- Templates must keep working when content changes: any number of works,
  sections and pages, missing optional fields, long titles, portrait and
  landscape images.
- Only works with `visible !== false` are shown. Use the helpers exported from
  `src/lib/content.ts`.
- Keep `data-portable` attributes on the elements that render a content field
  (`site.intro`, `work:<id>`, `work:<id>.title`, `page:<id>`). The editor uses
  them to map a click on the page back to the content behind it.
- URLs: `/` is the index, `/<work.id>/` a work, `/<page.id>/` a page.
- No new runtime dependencies without a strong reason; no external requests
  at runtime except fonts and embeds the content itself references.

## Commands

- `npm run build` must pass before any change is considered done.
- `npm run dev` serves the site locally.
