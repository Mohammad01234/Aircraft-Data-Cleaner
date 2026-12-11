<img src="docs/images/helitune-logo.svg" alt="Helitune logo" width="300">

# Aircraft Data Cleaner

A local web and desktop app for reviewing, analysing and cleaning helicopter **track & balance** datasets (JSON exports with balance, track and FFT measurements), for the **CH-53G**, **H145 / H145-LUH** and **BK117 D2/D3** fleets. Other aircraft types get approximate generic limits.

You import a dataset, look at its statistics and histograms, choose cleanup options, **preview** what would change, **apply** the reviewed plan, and **export** a cleaned JSON file. The original file is never modified. The cleaned file keeps the source file's exact number text, string escapes and layout. Cleanup only removes or regroups data; it never edits a measured value.

## Main features

- **Import** JSON files up to 2 GB. Sessions are saved on disk and survive restarts.
- **Overview:** aircraft, tests, flights, balance/track readings, FFT captures and samples, per-rotor counts.
- **Rotor statistics:** ground-only and other-condition flights, tests within Qa limits, first-vs-last flight comparisons.
- **Histograms 1–7** (flight distribution per test) and **plot 8** (first vs last flight per condition, with Qa limit lines).
- **FFT sample audit:** data-quality findings, values never edited.
- **13 cleanup options:** empty flights, merge/split tests by day gap, near-zero readings, Qa worsening, Main/Tail/Cabin within-limits filters, documented corrections.
- **Before → After preview** with every proposed operation listed, then apply and download `<name>_CLEANED.json`.

## Quick start (development)

Requirements: Node.js 24, pnpm.

```powershell
cd C:\Dev\Aircraft-Data-Cleaner
pnpm install
```

Backend (API, port 8080):
```powershell
cd artifacts\api-server; $env:PORT = "8080"; pnpm run build; pnpm run start
```

Frontend (in a second window; the Vite dev server proxies `/api` to port 8080):
```powershell
cd artifacts\ch53-data-cleaner; $env:PORT = "5173"; $env:BASE_PATH = "/"; pnpm run dev
```

Open http://localhost:5173.

## Documentation

| Document | Contents |
|---|---|
| [User guide](docs/user-guide.md) | Using the app from import to export, every section of the page |
| [Cleanup options](docs/cleanup-options.md) | What each of the 13 options does, exactly |
| [Statistics, limits and Qa](docs/statistics-and-limits.md) | Limit tables, Qa, rotor statistics, histogram rules, plot 8, FFT audit |
| [Data format](docs/data-format.md) | Input JSON structure and how the output preserves it |
| [Architecture and API](docs/architecture.md) | Monorepo layout, backend, REST API, session storage |
| [Development guide](docs/development.md) | Setup, codegen, typecheck, adding a cleanup option, building the desktop and portable apps, known issues |

## Repository layout (short)

```
artifacts/api-server/        Express backend: import, statistics, cleanup, export
artifacts/ch53-data-cleaner/ React + Vite frontend (single page, src/App.tsx)
lib/api-spec/openapi.yaml    API contract; generates the client and Zod schemas
lib/api-zod, lib/api-client-react   Generated code (do not edit by hand)
desktop-build/               Built server + web files used by the desktop app
```
