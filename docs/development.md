<img src="images/helitune-logo.svg" alt="Helitune logo" width="300">

# Development guide

## Requirements

- Windows 10/11 (the scripts are `.bat` files; the code itself runs anywhere Node runs)
- Node.js 24 or newer 
- pnpm recent version (`npm install -g pnpm`)

```powershellgit clone https://github.com/Mohammad01234/Aircraft-Data-Cleaner.git C:\Dev\Aircraft-Data-Cleaner
pnpm install
```

## Running in development

Two windows:

**Backend**, on port 8080. The Vite proxy expects exactly this port.
```powershell
cd C:\Dev\Aircraft-Data-Cleaner\artifacts\api-server
$env:PORT = "8080"; pnpm run build; pnpm run start
```

**Frontend**, on port 5173. It reloads by itself when `App.tsx` changes.
```powershell
cd C:\Dev\Aircraft-Data-Cleaner\artifacts\ch53-data-cleaner
$env:PORT = "5173"; $env:BASE_PATH = "/"; pnpm run dev
```

Open http://localhost:5173.

> **Backend changes need a rebuild.** `pnpm run start` runs the last build in `dist/index.mjs`. After editing anything under `artifacts/api-server/src`, stop the server (Ctrl+C) and run `pnpm run build; pnpm run start` again, otherwise the old code keeps running.

> **Keep test sessions apart from the desktop app.** Without `DATA_SESSIONS_DIR`, the development backend stores sessions in the same folder as the desktop app (`%LOCALAPPDATA%\ch53-data-cleaner\sessions`), so test imports also appear in the real app and use its disk space. Give the development backend its own folder:
> ```powershell
> $env:PORT = "8080"; $env:DATA_SESSIONS_DIR = "C:\Dev\dev-sessions"; pnpm run build; pnpm run start
> ```

## Checks

```powershell
cd C:\Dev\Aircraft-Data-Cleaner\artifacts\api-server; pnpm run typecheck
```
```powershell
cd C:\Dev\Aircraft-Data-Cleaner\artifacts\ch53-data-cleaner; pnpm run typecheck
```

The backend currently reports one known error, `data-sessions.ts(124,70)`, the `removeWorseningQ` / `removeWorseningQa` mismatch (see Known issues). Any other error is new.

## Changing the API (codegen)

When you change [`lib/api-spec/openapi.yaml`](../lib/api-spec/openapi.yaml), regenerate the client and the Zod schemas:

```powershell
cd C:\Dev\Aircraft-Data-Cleaner\lib\api-spec; pnpm run codegen
```

Commit the regenerated files with the spec change.

- **What codegen does:** it reads `openapi.yaml`, **deletes and rewrites** `lib/api-zod/src/generated` and `lib/api-client-react/src/generated`, and then typechecks the libraries (`typecheck:libs`). Anything edited by hand in those folders is lost, so never edit them directly.
- **Why it matters:** the Zod schemas **remove every field that is not in the spec**, in both directions. A new option sent by the page never reaches the backend, and a new statistic sent by the backend never reaches the page. There is no error; the field is simply missing. So also run codegen when you add a field to a **response**, not only to a request.
- **After codegen:** typecheck both projects, rebuild and restart the backend, and update the REST API table in [Architecture](architecture.md#rest-api) if a route or its fields changed.

## Adding a cleanup option (checklist)

Use the same option name everywhere, with exactly the same spelling. A misspelled name breaks the option without an obvious error.

1. **`lib/api-spec/openapi.yaml`**, schema `CleanupOptions`: add the name to `required` and under `properties` as `{ type: boolean }`.
2. **Run codegen** (see above).
3. **`artifacts/api-server/src/lib/datasetSessions.ts`**:
   - add the field to `type CleanupOptions`
   - write the rule as a function
   - call it inside `if (options.yourOption) { ... }`, at the right place in the order: in `applyEarlyAircraftRules` (runs per record, before junk removal and tail-variant merging) or in `applyLateAircraftRules` (runs after them, on the merged record)
   - push a line to `log` for each change, so it shows under Proposed operations
4. **`artifacts/ch53-data-cleaner/src/App.tsx`**: add `{ key, title, detail }` to `cleanupChoices`, and the default value to `initialOptions`.
5. **Typecheck both projects**, then rebuild and restart the backend.
6. **Check it in the app:** generate a preview with only the new option ticked, and check the Before → After numbers on a file you know.

**Options with a number** (like `mergeGapDays` / `splitGapDays`): steps 1 and 4 above cover checkboxes only. A number needs its own field in `CleanupOptions`, for example `yourValue: { type: integer, minimum: 1 }` (also listed in `required`), its default in `initialOptions`, and extra page code for the input box: `cleanupChoices` only draws checkboxes, and merge/split by days are special-cased where the list is drawn in `App.tsx` (`cleanupChoices.map`).

**`log` or `warnings`:** the rule functions only get `log`. Push a line to `log` for every change the rule makes, and also when it could not act on a record, for example "needs manual review" or "no test matched"; all of these appear under Proposed operations. `warnings` is filled only in `previewCleanup` itself, once per preview, for general notes that are not about one aircraft (for example the 84+64 and 84+51 notes); these appear as warnings in the preview.

If you change a **statistics** rule rather than a cleanup rule, increase `STATS_VERSION` in `datasetSessions.ts` so saved sessions are recounted.

## Building the desktop and portable apps

Both scripts are in the repository root folder on the development PC (not yet committed to git). They install dependencies if needed and build the page and server in production mode.

**`build-exe-update.bat`** updates the installed desktop app **safely**:
- Copies `C:\Program Files\Aircraft Data Cleaner` to `%LOCALAPPDATA%\Programs\Aircraft Data Cleaner (Updated)`, and replaces `resources\server` and `resources\web` with the fresh builds.
- Creates a Desktop shortcut **"Aircraft Data Cleaner (Updated)"**.
- Creates `portable\Aircraft-Data-Cleaner-Updated.zip` for other PCs.
- **The installed version is not changed**, so you can always go back to it. Close the app before running the script.

**`build-portable.bat`** builds a browser-based version:
- Writes `portable\Aircraft-Data-Cleaner\` with the server, the page, a copy of `node.exe` and `Start Aircraft Data Cleaner.bat`, and zips it as `portable\Aircraft-Data-Cleaner.zip`.
- On another PC: unzip it and double-click the start file. It opens http://localhost:5000; keep the window open while you use the app.

**`start-aircraft-data-cleaner.bat`** is the start file copied into the portable folder. It sets `PORT=5000`, `NODE_ENV=production` and `STATIC_DIR`, and starts the server.

Neither build script runs codegen or the typechecks, so run those first.

## Safe update routine

1. Make the change, run codegen if the spec changed, and typecheck both projects.
2. Rebuild and restart the backend, then check the change with a preview on a known file.
3. Commit and push.
4. Run `build-exe-update.bat` and check the "(Updated)" app before relying on it.

## Known issues

- **"Remove tests with worsening quality (Qa)" never runs.** The page and API send `removeWorseningQ`, but the backend reads `removeWorseningQa`. To fix it, rename the field in `type CleanupOptions` and its `if` in `datasetSessions.ts` to `removeWorseningQ`.
- **No automated tests or CI.** Checks are done by hand.
- **Unused template code.** `lib/db`, `artifacts/mockup-sandbox` and `scripts` come from the project template and are unused by the code. `artifacts/api-server/package.json` still lists `@workspace/db` as a dependency, so it is installed, but nothing imports it. `replit.md` is a template file.
- **Old desktop build.** `desktop-build/` is an older build, not updated by the scripts.
