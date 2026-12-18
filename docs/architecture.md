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
| `package.json` | Root of the workspace. Its scripts run for the whole project: `pnpm run typecheck` checks the libraries and then every app, and `pnpm run build` runs the typecheck and then each package's own build. It also pins the TypeScript version (5.9) used everywhere |
| `pnpm-workspace.yaml` | Tells pnpm which folders are packages (`artifacts/*`, `lib/*`, `scripts`), so they can use each other as `@workspace/...`. It also holds the shared version list (`catalog`) for packages like React, Vite and Zod, fixed versions (`overrides`) |
| `pnpm-lock.yaml` | The exact version of every installed package, written by pnpm. It makes `pnpm install` give the same result on every PC. Don't edit it by hand |
| `tsconfig.base.json` | Shared TypeScript settings (strict type checks, ES2022 output) that every package's own `tsconfig.json` builds on |
| `tsconfig.json` | Lets `tsc --build` (`pnpm run typecheck:libs`) check the shared libraries in `lib/` together, in the right order |
| `.npmrc` | pnpm install settings: don't install or enforce peer dependencies automatically |
| `artifacts/api-server` | Express 5 backend, bundled with esbuild to `dist/index.mjs` |
| `artifacts/api-server/src/index.ts`, `app.ts` | Server start-up and Express setup |
| `artifacts/api-server/src/lib/datasetSessions.ts` | Almost all the logic: streaming JSON reader, statistics, limits, cleanup rules, output writer |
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

- **Server start-up** (`index.ts`, `app.ts`): the server stops at once if `PORT` is missing or invalid. It logs every request (method, path, status), allows requests from any origin (CORS), puts all routes under `/api`, and also serves the built page from `STATIC_DIR` when that is set.
- **Streaming:** the uploaded file is streamed to disk, then read aircraft by aircraft with `stream-json` (`aircraftItems`). Files are never fully in memory; uploads over **2 GB** are rejected. Top-level metadata (everything except `Aircraft`) is read separately (`collectMetadata`).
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
| `aircraft-N.json` | Per-aircraft files written during a preview. They are **never deleted** until the session is closed, and a smaller later preview leaves the older higher-numbered files behind, so a large CH-53G session can grow to several GB |

At start the server loads every session folder. A broken folder (missing `source.json` or `session.json`) is deleted once it is more than a day old. If a session's `statsVersion` is older than `STATS_VERSION`, its statistics are recounted once.

- **Sessions never expire.** They survive restarts and stay until you close them in the app; closing deletes the whole folder.
- **Disk use adds up.** Each session keeps a full copy of the uploaded file, so many open sessions can take many GB. Close old sessions in the app, or delete their folders while the app is closed.
- **A failed upload is cleaned up right away:** its folder is deleted (file too large, empty, or no aircraft found).
- **`session.json` is saved safely:** it is written to a `.tmp` file and then renamed, and saves for one session never overlap, so a crash can't leave a half-written file.
- **A session folder can be moved:** file paths are stored by name only and rebuilt on load.
- **Every preview starts from `source.json`,** not from the cleaned file, so cleanups don't build on each other: a new preview replaces the previous one.
- **Known bug:** Apply doesn't copy anything; it marks `preview.json` as the cleaned file. A new preview after Apply overwrites it, so an export made then contains the new, unapplied preview. Export right after Apply.

### Environment variables

| Variable | Used by | Meaning |
|---|---|---|
| `PORT` | server, Vite | Port to listen on (required) |
| `BASE_PATH` | Vite | Base URL path of the page (required, usually `/`) |
| `DATA_SESSIONS_DIR` | server | Optional: where sessions are stored |
| `STATIC_DIR` | server | Optional: also serve the built page from this folder (desktop and portable apps) |
| `NODE_ENV` | server, Vite | `production` for release builds. On the server it also switches logs to plain JSON (no `pino-pretty`); in Vite it turns off the Replit plugins |
| `LOG_LEVEL` | server | How much the server logs: `info` (default), `debug`, `warn`, `error`, … |
| `LOCALAPPDATA` | server | Set by Windows itself. Decides where sessions go when `DATA_SESSIONS_DIR` isn't set |

- **`PORT` and `BASE_PATH` are needed even for a build:** `vite.config.ts` stops with an error if either is missing, although a build never opens a port.
- **The dev proxy is fixed to port 8080:** in development Vite forwards `/api` to `http://localhost:8080`, so the backend must run with `PORT=8080`.
- **What the `.bat` scripts set:**

  | Script | Sets |
  |---|---|
  | `build-exe-update.bat`, `build-portable.bat` | `PORT=5000`, `BASE_PATH=/`, `NODE_ENV=production` (for the build only) |
  | `start-aircraft-data-cleaner.bat` | `PORT=5000`, `NODE_ENV=production`, `STATIC_DIR=<folder>\web` |

  None of them set `DATA_SESSIONS_DIR`, so the desktop and portable apps both store sessions in `%LOCALAPPDATA%\ch53-data-cleaner\sessions`.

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
  "mergeKnownTailVariants": false,
  "removeJunkAircraft": false,
  "applyDateCorrections": false,
  "removeTargetedTests": false
}
```

The values above are the page's defaults: only `removeEmptyFlights` is on.

The request is checked against the generated Zod schema, which **drops any field it doesn't know**. A new option therefore does nothing until it has been added to `openapi.yaml` and codegen has been run.

## Frontend

A single React page (`App.tsx`) using the generated hooks (`useCreateDataSession`, `usePreviewCleanup`, …). No chart library is used: the histograms are plain HTML bars and plot 8 is drawn as SVG, both in `App.tsx`. The Vite dev server proxies `/api` to `http://localhost:8080` (set in `vite.config.ts`). In the desktop and portable apps, the server itself serves the built page (`STATIC_DIR`).

## Desktop app

The installed app (`C:\Program Files\Aircraft Data Cleaner`) is an Electron shell, whose source is not in this repository. It runs the built server from `resources\server` and loads the page from `resources\web`. Updating it means replacing those two folders with fresh builds, which is what `build-exe-update.bat` does.

## Main functions

The most important functions, by file. Helper functions that only read or format a value (`asRecord`, `text`, `numberOrNull`, …) are left out.

### Backend: `artifacts/api-server/src/lib/datasetSessions.ts`

**Sessions** (called by the REST routes)

| Function | What it does |
|---|---|
| `createDataSession` | Saves an upload as `source.json`, scans it and creates the session |
| `getDataSession`, `getSessionAnalytics`, `getFftAudit`, `getSessionFlights` | Return a session's summary, analytics, FFT audit and a page of the flight table |
| `previewCleanup` | Runs the chosen cleanup options, writes `preview.json` and returns Before/After counts and the log |
| `applyCleanup` | Makes the preview the cleaned file and refreshes the statistics |
| `getDownload` | Returns the cleaned file for Export |
| `closeDataSession` | Deletes a session and its folder |
| `saveSession`, `loadSavedSessions` | Write `session.json` safely, and load every session at start-up |

**Reading the file**

| Function | What it does |
|---|---|
| `parsePreservingNumbers` | Parses JSON while keeping every number's exact source text (`RawNumber`) |
| `aircraftItems` | Streams the file and yields one aircraft at a time |
| `collectMetadata` | Reads the top-level fields except `Aircraft` |
| `scanDataset` | Reads a whole file and builds the counts, analytics, FFT audit and flight table |
| `buildFftAudit` | Runs the FFT checks on one aircraft |

**Statistics and limits**

| Function | What it does |
|---|---|
| `buildQaConfig` | Works out an aircraft type's conditions, rotor parts, axes and track limit |
| `qaBalanceLimit` | Returns the balance limit for one rotor, axis, condition and date |
| `rotorDataForFlight` | Collects one flight's balance and track readings per rotor |
| `rotorWithinLimits` | Decides whether a rotor in a flight is within limits in every condition |
| `addTestToRotorStats`, `finishRotorStats` | Build the rotor statistics (ground-only, other conditions, first vs last) |

**Cleanup rules**

| Function | What it does |
|---|---|
| `applyEarlyAircraftRules` | Runs steps 1–7 on each aircraft: empty flights, within-limits filters, small amplitude, merge and split by days |
| `applyLateAircraftRules` | Runs the steps that need the merged record: date corrections and targeted tests |
| `keepTestswithMaininLIMITS`, `keepTestswithTailinLIMITS`, `keepTestswithCabininLIMITS` | The three within-limits filters |
| `removeSmallAmplitudeFromFlight` | Removes near-zero balance readings and everything linked to them |
| `mergeTestsByGap`, `splitTestsByGap` | Merge or split tests by the gap in days between flights |
| `recomputeTestRange` | Resets a test's `Started`/`Ended` from its flights after a change |

**Writing the file**

| Function | What it does |
|---|---|
| `readSourceStyle` | Detects the source file's line ending, indentation and colon spacing |
| `pretty`, `writeDataset` | Write the output JSON in the source file's style |

### Routes: `artifacts/api-server/src/routes/data-sessions.ts`

One handler per REST route. Each checks the request with the generated Zod schema, calls the matching function above, and checks the response before sending it.

### Page: `artifacts/ch53-data-cleaner/src/App.tsx`

| Component | What it shows |
|---|---|
| `App` | Sets up React Query and shows the `Workbench` |
| `Workbench` | The whole page: import, summary, rotor statistics, histograms, FFT audit, flight table, cleanup options, preview, apply and export |
| `MergeDaysRow`, `SplitDaysRow` | The merge and split options with their day pickers |
| `HistogramCard` | One of histograms 1–7 |
| `FirstLastCharts`, `FirstLastChart` | Plot 8 (first vs last flight), drawn as SVG |
| `RotorStatsPanel`, `FirstLastTable` | The rotor statistics menu and its tables |
| `ActivityPanel` | The activity list |

## Libraries

The libraries the code actually uses. Many more packages are listed in the page's `package.json` (most Radix UI packages, `react-hook-form`, `recharts`, `wouter`, …); they come from the project template and are not used by the app.

### Backend

| Library | Used for |
|---|---|
| `express` | The web server and its routes |
| `cors` | Allows requests from any origin |
| `stream-json`, `stream-chain` | Reading large JSON files piece by piece, one aircraft at a time |
| `pino`, `pino-http` | Logging (`pino-pretty` makes the logs readable in development) |
| `zod` (through `@workspace/api-zod`) | Checking requests and responses against the API spec |
| Node.js built-ins (`node:fs`, `node:path`, `node:crypto`, …) | Files and folders, session IDs |
| `esbuild` | Bundles the server into `dist/index.mjs` |

### Page

| Library | Used for |
|---|---|
| `react`, `react-dom` | The page itself |
| `@tanstack/react-query` | Loading data from the server, caching it and refreshing it after Apply |
| `@workspace/api-client-react` | The generated hooks that call the API (`useCreateDataSession`, `usePreviewCleanup`, …) |
| `lucide-react` | The icons |
| `@radix-ui/react-popover`, `@radix-ui/react-menubar` | The day pickers and the rotor statistics menu |
| `tailwindcss`, `clsx`, `tailwind-merge`, `class-variance-authority` | Styling |
| `vite` | Development server and production build |

### Shared

| Library | Used for |
|---|---|
| `orval` | Generates the Zod schemas and React Query hooks from `openapi.yaml` |
| `typescript` | Type checking for all packages |
