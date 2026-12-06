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
| `POST /imports` `{"url": "...", "owner": true, "by": "<user id>"}` | Starts an import. `owner` is the artist's "this is my site" checkbox; it must be `true`. `by` is optional (stored in Supabase as `requested_by`). Answers `202` with the job. |
| `GET /imports/:id` | The job (below). Poll every few seconds while `status` is `queued` or `running`. |
| `GET /imports/:id/site` | `site.json`, once `done`. Pictures in it are `media/<file>` paths. |
| `GET /imports/:id/media/<file>` | One copied picture. |
| `DELETE /imports/:id` | Stops a queued or running import. |
| `GET /imports` | The last 100 jobs. |
| `GET /health` | `{ok, running, queued}`. |

A job:

```json
{
  "id": "b01f7946e80d0719", "url": "https://example.com/",
  "status": "queued | running | done | unreadable | failed | stopped",
  "step": "read every page | sort into projects and pages | measure the design | convert to Portable",
  "steps": [{"step": "read every page", "seconds": 41.2}],
  "costUsd": 0.21, "capUsd": 3,
  "counts": {"projects": 9, "works": 30, "pages": 1, "sections": 0},
  "previewUrl": "/preview/<key>/look/index.html",
  "error": "shown to the artist when status is unreadable or failed"
}
```

`previewUrl` (when `done`) is the rebuilt site in its own look. It needs no
token, so it can go straight into an `<iframe>` for the "is this your site?"
step; the key in it is the job id signed with the service token.

## Settings

| Variable | Default | |
|---|---|---|
| `SERVICE_TOKEN` | none | Required unless the service listens on 127.0.0.1 only. |
| `ANTHROPIC_API_KEY` | none | The model. |
| `IMPORT_MAX_USD` | 3 | Model spend cap per import. Once reached, the remaining pages keep the layout-only draft. |
| `MAX_CONCURRENT` | 2 | Imports at once. |
| `IMPORT_TIMEOUT_MIN` | 20 | Longer imports are stopped. |
| `DATA_DIR` | `./data/imports` | Where imports are kept. |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | none | When set, finished imports are also stored in Supabase: run `supabase/imports.sql` once first. |

## Safety

- Imports only reach public addresses (`src/netguard.mjs`). This covers the address submitted, every redirect, and every request the page makes, all checked against the address actually connected to. Private networks, localhost and cloud metadata are refused. `IMPORT_ALLOW_PRIVATE=1` turns this off for local development only.
- Stopping an import, a timeout, or shutting the service down ends the whole import: importer, crawler and browser.
- Model calls running in parallel count against the spend cap before they are billed.

## Test

```bash
node test/service.test.mjs
```

Takes about 3 minutes against real public sites. It starts its own copies of the service and covers requests, auth, a full import, stopping, restart, the timeout and the spend cap. With `ANTHROPIC_API_KEY` set it spends about $0.10.

## Deploy (Fly.io)

See the top of `fly.toml`. Not deployed yet.
