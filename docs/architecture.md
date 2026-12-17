<img src="images/helitune-logo.svg" alt="Helitune logo" width="300">

# Architecture and API

## Overview

```text
 Browser / desktop window
   React page (artifacts/ch53-data-cleaner, src/App.tsx)
        |  generated React Query hooks (lib/api-client-react)
        v  HTTP /api/...
 Express server (artifacts/api-server)
   routes/data-sessions.ts   validates every request and response with Zod (lib/api-zod)
   lib/datasetSessions.ts    import, statistics, cleanup, writing the output
        |
        v
 Session folders on disk: %LOCALAPPDATA%\ch53-data-cleaner\sessions\<id>\
```

The contract between page and server is [`lib/api-spec/openapi.yaml`](../lib/api-spec/openapi.yaml). Orval generates the React client (`lib/api-client-react/src/generated`) and the Zod schemas (`lib/api-zod/src/generated`) from it. **Never edit the generated files by hand**: change the spec and run codegen (see [Development](development.md)).

## Monorepo layout

pnpm workspace with Node.js 26.13.1 and TypeScript 5.9.

| Path | What it is |
|---|---|
| `package.json`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`, `tsconfig.json`, `tsconfig.base.json`, `.npmrc` | Root workspace and TypeScript configuration |
| `artifacts/api-server` | Express 5 backend, bundled with esbuild to `dist/index.mjs` |
| `artifacts/api-server/src/index.ts`, `app.ts` | Server start-up and Express setup |
| `artifacts/api-server/src/lib/datasetSessions.ts` | Almost all the logic: streaming JSON reader, statistics, Qa, cleanup rules, output writer |
| `artifacts/api-server/src/lib/logger.ts` | Logging |
| `artifacts/api-server/src/routes/data-sessions.ts` | REST routes |
| `artifacts/api-server/src/routes/health.ts`, `routes/index.ts` | Health-check route and the route list |
| `artifacts/ch53-data-cleaner` | React 19 + Vite + Tailwind frontend; nearly everything is in `src/App.tsx` |
| `artifacts/ch53-data-cleaner/src/main.tsx`, `index.css` | Page entry point and styles |
| `artifacts/ch53-data-cleaner/src/components/ui`, `components/error-boundary.tsx`, `hooks/`, `pages/not-found.tsx` | UI building blocks (buttons, dialogs…), error screen, helpers |
| `lib/api-spec` | OpenAPI spec and Orval config (`pnpm run codegen`) |
| `lib/api-zod`, `lib/api-client-react` | Generated Zod schemas and React Query hooks |
| `lib/db` | Drizzle/Postgres package from the project template; **not used** by the app |
| `artifacts/mockup-sandbox`, `scripts` | Template leftovers; not part of the app |
| `.agents/skills/frontend-design`, `skills-lock.json` | An AI coding-agent skill (Anthropic's "frontend-design"); not used by the app |
| `desktop-build/` | An older copy of the built server and web files |
| `build-exe-update.bat`, `build-portable.bat`, `start-aircraft-data-cleaner.bat` | Build and start scripts for the desktop and portable apps (see [Development](development.md#building-the-desktop-and-portable-apps)) |

These folders exist only on your PC. Git ignores them, so they are not in the repository:

- `node_modules/` holds installed packages.
- `artifacts/*/dist/` holds build output.
- `portable/` holds the zip made by the build script.

The desktop app's window (the Electron shell) is not in the repository either. `build-exe-update.bat` copies the installed app from `C:\Program Files\Aircraft Data Cleaner` and swaps in the new server and web files. So the repository alone can't produce a desktop app from scratch: the app must already be installed on the PC that runs the build.

## Backend

- **Streaming:** the uploaded file is streamed to disk, then read aircraft by aircraft with `stream-json` (`aircraftItems`). Even multi-GB files are never fully in memory. Top-level metadata (everything except `Aircraft`) is read separately (`collectMetadata`).
- **Exact numbers:** every number is parsed as a `RawNumber` that behaves like a number but remembers its source text, so writing the data back gives the exact original text.
- **Exact strings and layout:** before writing, `readSourceStyle` scans the source once for its line ending, indentation, colon spacing and every string literal spelled differently from standard JSON. `pretty` / `writeDataset` then write the output in that style.
- **Preview:** `previewCleanup` runs the rules on each aircraft and writes each result to a temporary `aircraft-N.json`. Records with tail-number variants are kept apart and merged at the end. Everything is joined into `preview.json`, which is then scanned again to get the "after" counts.
- **Apply:** `applyCleanup` makes `preview.json` the session's cleaned file and refreshes the session's statistics from it. **Export** streams that file.

### Session storage

Each session is a folder under `%LOCALAPPDATA%\ch53-data-cleaner\sessions\<uuid>\` (on other systems `~/.local/share/...`), or under `DATA_SESSIONS_DIR` if that is set:

| File | Contents |
|---|---|
| `source.json` | The uploaded file, unchanged |
| `session.json` | Session summary: counts, analytics, FFT audit, flight table, log, last preview |
| `preview.json` | The latest preview; after apply, also the cleaned file |
| `aircraft-N.json` | Temporary per-aircraft files from the last preview |

At start the server loads every session folder. A broken folder (missing `source.json` or `session.json`) is deleted once it is more than a day old. If a session's `statsVersion` is older than `STATS_VERSION`, its statistics are recounted once.

### Environment variables

| Variable | Used by | Meaning |
|---|---|---|
| `PORT` | server, Vite | Port to listen on (required) |
| `BASE_PATH` | Vite | Base URL path of the page (required, usually `/`) |
| `DATA_SESSIONS_DIR` | server | Optional: where sessions are stored |
| `STATIC_DIR` | server | Optional: also serve the built page from this folder (desktop and portable apps) |
| `NODE_ENV` | build | `production` for release builds |

## REST API

All routes are under `/api`. Errors are returned as `{ "error": "message" }`.

| Method & path | Purpose | Notes |
|---|---|---|
| `GET /healthz` | Health check | |
| `POST /data-sessions` | Import a file | Raw file as the request body; file name in the `x-filename` header. 201 with the session summary; 400 if rejected. |
| `GET /data-sessions?sessionId=` | Session summary | Counts, rotor statistics, log, cleaned flag. 404 if closed. |
| `GET /data-sessions/flights?sessionId=&search=&tailNumber=&condition=&page=&limit=` | Paged flight table | Default `limit` 25 |
| `GET /data-sessions/{id}/analytics` | Conditions, parts, compliance, histograms | |
| `GET /data-sessions/{id}/fft-audit` | FFT captures, samples and findings | |
| `POST /data-sessions/{id}/clean/preview` | Generate a preview | Body: `CleanupOptions` (every option is required). Returns before/after counts, operations, warnings, `fftSamplesChanged`. |
| `POST /data-sessions/{id}/clean/apply` | Apply the last preview | 409 if there is no preview |
| `GET /data-sessions/{id}/export` | Download information | `downloadUrl`, `filename`, `bytes`; 409 before apply |
| `GET /data-sessions/{id}/download` | Stream the cleaned file | |
| `DELETE /data-sessions/{id}` | Close the session | Deletes its folder; 204 |

### CleanupOptions body

```json
{
  "removeEmptyFlights": true,
  "mergeByDays": false, "mergeGapDays": 6,
  "splitByDays": false, "splitGapDays": 6,
  "keepTestswithMaininLIMITS": false,
  "keepTestswithTailinLIMITS": false,
  "keepTestswithCabininLIMITS": false,
  "removeSmallAmplitude": false,
  "removeWorseningQ": false,
  "mergeKnownTailVariants": false,
  "removeJunkAircraft": false,
  "applyDateCorrections": false,
  "removeTargetedTests": false
}
```

The values above are the page's defaults: only `removeEmptyFlights` is on.

The request is checked against the generated Zod schema, which **drops any field it doesn't know**. A new option therefore does nothing until it has been added to `openapi.yaml` and codegen has been run.

## Frontend

A single React page (`App.tsx`) using the generated hooks (`useCreateDataSession`, `usePreviewCleanup`, …) and Recharts for the charts. The Vite dev server proxies `/api` to `http://localhost:8080` (set in `vite.config.ts`). In the desktop and portable apps, the server itself serves the built page (`STATIC_DIR`).

## Desktop app

The installed app (`C:\Program Files\Aircraft Data Cleaner`) is an Electron shell, whose source is not in this repository. It runs the built server from `resources\server` and loads the page from `resources\web`. Updating it means replacing those two folders with fresh builds, which is what `build-exe-update.bat` does.
