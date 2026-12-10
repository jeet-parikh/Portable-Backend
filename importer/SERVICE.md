# Import service

The worker that turns an artist's old site into a Portable site
(`src/service.mjs`). It runs the importer (`src/portable.mjs`) for each
request, one Chromium per import, and keeps the result.

## Run it locally

```bash
cd importer && node src/service.mjs        # http://127.0.0.1:8080, no token
```

With `ANTHROPIC_API_KEY` set, imports use the model to sort text into
projects; without it they still finish, with a layout-only draft.

## API

All calls but `/health` and preview links need
`Authorization: Bearer $SERVICE_TOKEN`.

| Call | What it does |
|---|---|
| `POST /imports` `{"url": "...", "owner": true, "by": "<user id>"}` | Starts an import. `owner` is the artist's "this is my site" checkbox; it must be `true`. `by` is optional (stored in Supabase as `requested_by`). Answers `202` with the job; `200` with the existing job if the same site is already queued or running; `429` with a message to show when over a limit (see Settings). |
| `GET /imports/:id` | The job (below). Poll every few seconds while `status` is `queued` or `running`. |
| `GET /imports/:id/site` | `site.json`, once `done`. Pictures in it are `media/<file>` paths. |
| `GET /imports/:id/media/<file>` | One copied picture. |
| `GET /imports/:id/files` | Lists what the import left behind (its log, what the crawler saw), in any state. `GET /imports/:id/files/<path>` returns one. For finding out why an import went wrong. |
| `DELETE /imports/:id` | Stops a queued or running import. |
| `GET /imports` | The last 100 jobs. |
| `GET /health` | `{ok, running, queued}`. |

`POST /imports` also takes `"reuse": true`: if the same site (by host name) was imported before and finished, that import comes back (`200`) instead of a new one.

### Build one

For an artist with no site: Portable designs one from their name, pictures and notes (`src/fresh.mjs`).
It is an import job like the others (`kind: "new"`, `url: ""`), followed with `GET /imports/:id`
and kept with `POST /sites {importId}`, but it starts as a draft that takes the pictures first.

| Call | What it does |
|---|---|
| `POST /imports` `{"kind": "new", "name": "...", "notes": "..."}` | Makes a draft (`201`, `status: "draft"`). Notes are optional, up to 4000 characters. |
| `POST /imports/:id/media` | Body: one picture (up to 40 MB), saved as webp at most 2000px. Headers: `x-filename` (URL-encoded; a title is taken from it when it reads like one, "Blue hour, 2023.jpg"), `x-index` (its place in the artist's order). Up to 60 (`NEW_MAX_PICTURES`). |
| `POST /imports/:id/start` | Queues the draft (`202`); the same limits as starting an import apply. |

Steps: `read your notes` (a small model call pulls a bio, location, email, links or an About page out
of the notes, when they give them), `arrange your work` (one project, "Selected Works", holding every
picture in order, shown on the home page), `build their site`. The builder starts from Portable's own
design (`src/build/starter/`, a one-page gallery that passes every check), shapes it to the notes, or
without notes tunes it to the work (`src/build/BRIEF-NEW.md`), then a designer-reviewer looks it over
(`reviewNewSite` in `src/build/review.mjs`). `NEW_BUILD_MAX_USD` (3) caps its spend, `NEW_BUILD_REVIEWS` (2)
its review rounds.

### Sites

What an import becomes once the artist keeps it (`src/sites.mjs`). Kept in `SITES_DIR` (default: `sites/` next to `DATA_DIR`).

| Call | What it does |
|---|---|
| `POST /sites` `{"importId": "...", "slug": "alice", "by": "<user id>"}` | Makes a site from a finished import and publishes it as imported. `409` if the address is taken. |
| `GET /sites/check/:slug` | `{available, reason?}`. 3–40 lowercase letters, numbers and dashes; some names are reserved. |
| `GET /sites?by=<user id>` | The sites someone made. |
| `GET /sites/:slug` | `{meta, site, live}`: the working copy, and the published `site.json` (or null). |
| `PUT /sites/:slug` `{"site": {...}, "pending": [...]}` | Saves the working copy, checked by `normalizeSite`. `pending` lists what changed since publishing (work ids, `project:<id>`, `page:<id>`, `about`). |
| `POST /sites/:slug/media` | Body: a picture file (up to 40 MB). Saved as webp, at most 2000px. Answers `{uri, width, height}` for a work's `photo`. |
| `POST /sites/:slug/publish` | Draws the working copy in the site's look and makes it live. |
| `GET /sites/:slug/media/<file>` | One picture. |
| `GET /sites/:slug/draft/<page>` | The working copy drawn, for the studio's preview. |
| `GET /s/:slug/<page>` | **The live site. Needs no token.** |
| `POST /sites/:slug/ask` `{path, message, rect, viewport, scrollY, elements}` | "Select an area, say what to change", for a site drawn as its own code (`meta.design: "code"`). `rect` is the box the artist drew in the page's CSS pixels, `viewport` their screen, `elements` the page elements under the box (with their `data-pt-*` marks). Answers `202 {id}`; `409` while another change runs; `429` over the day's spend (`ASK_DAILY_USD`). |
| `GET /sites/:slug/ask/:id` | `{status: running \| done \| failed, step, summary, changed, costUsd, error}`. Poll every second. `summary` is the note to show the artist. |
| `POST /sites/:slug/undo` | Puts back `site.json` and the site's code as they were before the last change or save. `409` when there's nothing to undo. |
| `GET /sites/:slug/history` | The last 20 changes and saves: `{at, kind: ask \| save, message, summary, costUsd}`. |

A site drawn as its own code keeps it in `theme/` (written by `src/build/`, see `src/build/BRIEF.md`). The theme runs in a sandbox (`src/build/render.mjs`: a separate Node process with no network, no environment and access only to the site's folders). Its links are made relative when served under a path.

A job:

```json
{
  "id": "b01f7946e80d0719", "url": "https://example.com/",
  "status": "queued | running | done | unreadable | failed | stopped",
  "step": "read every page | sort into projects and pages | measure the design | convert to Portable | build their site",
  "steps": [{"step": "read every page", "seconds": 41.2}],
  "costUsd": 0.21, "capUsd": 3,
  "counts": {"projects": 9, "works": 30, "pages": 1, "sections": 0},
  "previewUrl": "/preview/<key>/look/index.html",
  "error": "shown to the artist when status is unreadable or failed"
}
```

`previewUrl` (when `done`) is the site as built, in the artist's look. It needs no
token, so it can go straight into an `<iframe>` for the "is this your site?"
step; the key in it is the job id signed with the service token.

## Settings

| Variable | Default | |
|---|---|---|
| `SERVICE_TOKEN` | none | Required unless the service listens on 127.0.0.1 only. |
| `ANTHROPIC_API_KEY` | none | The model. Every import needs it: the site is built by it. Paste the bare key, without quote marks. `GET /health` says `"model": "ok"` when the key works, `"rejected (401)"` when it doesn't. Without a working key, imports fail and say why. |
| `IMPORT_MAX_USD` | 3 | Model spend cap per import. Once reached, the remaining pages keep the layout-only draft. |
| `MAX_CONCURRENT` | 2 | Imports at once. |
| `IMPORT_TIMEOUT_MIN` | 45 | Longer imports are stopped. Building the site takes 3–6 minutes of it. |
| `IMPORT_BUILD_MAX_USD` | 5 | Spend cap for building the site as its own code (the import's last step, `src/build/`). A build writes the site, fixes what the checks find, then has a reviewer compare it with the original page by page and fixes what it saw, up to three rounds (`IMPORT_BUILD_REVIEWS`, 3). The builder is Sonnet 5.5 (`IMPORT_BUILD_MODEL` to change it); the reviewer and asked-for changes use Opus 5.5. Builds have cost $0.65–1.35 and take 5–9 minutes. |
| `ASK_DAILY_USD` | 2 | What one site can spend a day on asked-for changes. |
| `IMPORTS_PER_DAY` | 200 | Imports started in a day (UTC), all told. Over it, `POST /imports` answers `429`. `0` = no limit. |
| `IMPORTS_PER_VISITOR_HOUR` | 6 | Imports one visitor can start in an hour. The visitor is the `x-portable-visitor` header (the app's proxy should set it to the browser's address), else `by`, else the caller's address. |
| `MAX_QUEUED` | 20 | Imports waiting to start. Over it, `POST /imports` answers `429`. |
| `DATA_DIR` | `./data/imports` | Where imports are kept. |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | none | When set, finished imports are also stored in Supabase: run `supabase/imports.sql` once first. |

## Safety

- Imports only reach public addresses (`src/netguard.mjs`). This covers the address submitted, every redirect, and every request the page makes, all checked against the address actually connected to. Private networks, localhost and cloud metadata are refused. `IMPORT_ALLOW_PRIVATE=1` turns this off for local development only.
- Stopping an import, a timeout, or shutting the service down ends the whole import: importer, crawler and browser.
- Model calls running in parallel count against the spend cap before they are billed.
- A site's own code is written by an AI after reading someone else's website, so it never runs in the service's process: it draws pages in a sandboxed Node process (no network, no child processes, no environment, its own folders only, 20 s). The building agent has no shell: it reads its working folder, writes only the theme, and reaches the original site only through the builder's own tools.

## Test

```bash
node test/service.test.mjs
```

Takes about 3 minutes against real public sites (about 9 with a key). It starts its own copies of the service and covers requests, auth, a full import, stopping, restart, the timeout and the spend cap. With `ANTHROPIC_API_KEY` set it does one real import and build, about $1.50; without it, it checks that imports fail and say why.

## Deploy (Railway)

See the top of `railway.toml`: root directory `importer`, a volume at `/data`, and the variables listed there. `fly.toml` is kept for Fly.io but no longer the plan.
