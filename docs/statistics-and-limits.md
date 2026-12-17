<img src="images/helitune-logo.svg" alt="Helitune logo" width="300">

# Statistics, limits and Qa

Every number the app shows (counts, rotor statistics, Qa, compliance, histograms, FFT audit and the flight table) is calculated by the **server**, not by the page and not stored in the data file. The work is done in [`datasetSessions.ts`](../artifacts/api-server/src/lib/datasetSessions.ts): `scanDataset` reads a whole file from start to end and counts everything, and the Qa and rotor helpers check each reading against its limit.

The statistics are always **calculated fresh from a file**, at three moments:
- **Import:** from the uploaded source file, so you see the original data.
- **Preview:** from the preview file, to get the "After" numbers of the proposal.
- **Apply:** from the cleaned file, so the whole page switches to the cleaned data.

When a reading is compared with a limit or threshold, its **sign is ignored**: `-0.28` counts the same as `+0.28`, because the sign only shows direction and quality depends on the size. The values in the file are never changed.

The sections below explain each step in detail.

## When statistics are computed

Statistics are never stored in the data file. The server counts them fresh by reading a whole file from start to end with `scanDataset`, aircraft by aircraft. One scan produces four results:

| Result | Used for |
|---|---|
| **counts** | Aircraft, tests, flights, readings, FFT totals, tests/flights per rotor, **rotor statistics** (first-vs-last tables, within-limits numbers) |
| **analytics** | Conditions, parts, compliance, histograms 1–7, plot 8 |
| **fftAudit** | FFT captures, samples and data-quality findings |
| **flights** | The flight table (at most 100,000 rows) |

The scan runs at three moments, each on a different file:

```
Import    source.json ──scan──► statistics shown (original data)
Preview   source.json ─cleanup─► preview.json ──scan──► "After" numbers only
Apply     preview.json = cleaned file ──scan──► statistics shown (cleaned data)
```

1. **At import, on the source file.** The upload is saved as `source.json` and scanned once (`createDataSession`). Everything shown after importing comes from this scan: summary, rotor statistics, histograms, FFT audit and flight table. The results are saved in `session.json`, so reopening a session needs no new scan. This is also why an import takes a while: the file is read twice, once to save it and once to count it.
2. **At preview, on `preview.json`.** The cleanup options are applied and the result is written to `preview.json`, which is then scanned (`previewCleanup`). The preview uses only the **counts** from this scan:
   - **Before** = the counts saved at import (from the source)
   - **After** = the counts from the scan of `preview.json`

   The "After" numbers are therefore **measured on the real output file**, not estimated: if the preview says 1037 → 1025 tests, the file really contains 1025 tests. The FFT change (`fftSamplesChanged`) is measured the same way: FFT samples before minus FFT samples after. The page still shows the **old** statistics, histograms and flight table, because a preview is only a proposal.
3. **At apply, on the cleaned file.** `preview.json` becomes the cleaned file and is scanned again (`applyCleanup`). The counts are taken from the preview's "After" numbers; the analytics, FFT audit and flight table are replaced with the new scan. From then on the whole page shows the **cleaned data**. `source.json` stays unchanged.

A fourth scan happens when the server starts and a saved session was counted with older statistics rules (its `statsVersion` is older than `STATS_VERSION`): it is scanned once more in the background and updated (see [When statistics rules change](#when-statistics-rules-change)).

### What the page shows after Apply

Apply updates the same session; no re-import is needed. The page replaces the summary counts and rotor statistics at once with the server's answer, and reloads the histograms, analytics, FFT audit and flight table from the server.

| Part of the page | After Apply |
|---|---|
| Summary card: Aircraft, Tests, Flights, Balance readings | Cleaned data |
| Summary card: Avg flights / test, Tests and Flights per rotor (e.g. GB #1, Haupt, Heck) | Cleaned data |
| Track readings, FFT captures, FFT samples | Cleaned data |
| Rotor statistics (Overview, Bodenlauf/Ground, Other conditions, Limits, first-vs-last tabs) | Cleaned data (part of the counts) |
| Histograms, analytics, FFT audit, flight table | Cleaned data, reloaded right after Apply |
| Badge **CLEANED COPY READY** | Appears only after Apply |
| File name, file size, "Imported" date and time | **Unchanged**: they describe the original upload, not the cleaned file |

Notes:
- **A new preview always starts from the original `source.json`**, not from the cleaned data, so cleanups do not add up. To combine options, tick them all in one preview.
- **Export before running another preview.** A new preview overwrites `preview.json`, which after Apply is also the cleaned file. The page would still show the applied statistics, but the export would contain the new, unapplied preview.
- **Flight table pages viewed before Apply** may briefly show the old rows before they reload.
- **File name:** the page currently does not send the original file name, so every import is shown as `aircraft-data.json`.

### Absolute values

Readings can be negative, for example a lateral amplitude of `-0.28` or a track split of `-4`. The sign only shows **direction** (which side or blade); for quality only the **size** matters. So the app drops the sign before comparing:

- `-0.28` is treated as `0.28`. With a limit of 0.25 it is **out of limits**, just like `+0.28`.
- `-0.0003` counts as a **small amplitude** (≤ 0.0005), just like `+0.0003`.

This applies everywhere a reading is compared: the compliance figures, Qa, the within-limits filters and the small-amplitude filter. The numbers in the data file are never changed; only the comparison ignores the sign.

## Aircraft families

The aircraft type comes from the file's top-level `AircraftType` field.

| `AircraftType` contains | Family / model | Rotors (Parts) | Qa conditions |
|---|---|---|---|
| `ch53` | CH53 | Haupt, Heck | Bodenlauf, Hovern OGE, 90 Knoten, 110 Knoten, 130 Knoten |
| `bk117` | H145 family, model BK117 | Main, Tail, Cabin | Ground, Hover (IGE), 80 KIAS, 120 KIAS, VH |
| `h145` + `luh` | H145 family, model H145LUH | Main, Tail, Cabin | same as above |
| `h145` | H145 family, model H145 | Main, Tail, Cabin | same as above |
| anything else | GENERIC | read from the data | read from the data |

Text is compared case-insensitively, ignoring spaces and punctuation, so `CH-53G Tit`, `BK117 D2` and `H145-LUH-SOF` all match.

**Ground condition:** Bodenlauf, Ground and Parallel are all treated as the ground condition. In Qa, Parallel counts as Ground (H145) or Bodenlauf (CH-53).

## Balance limits (ips)

### CH-53G

| Part / axis | Limit |
|---|---|
| Haupt Lateral | 0.30 for flights before 20.07.2023, 0.25 from that date |
| Haupt Vertikal | 0.20 |
| Heck Radial | 0.20 |
| Heck Axial | 0.20 |

The same limits apply in every condition.

### H145 family

Main limits by condition (a condition not in the table uses 0.2):

| Condition | Ground | Hover (IGE) | 80 KIAS | 120 KIAS | VH |
|---|---|---|---|---|---|
| Main Lateral / Vertical | 0.40 | 0.10 | 0.15 | 0.15 | 0.15 |

Tail (Radial) and Cabin (Vert Cabi):

| Model | Tail Radial | Cabin Vert Cabi |
|---|---|---|
| BK117 (D2/D3) | 0.2 on Ground, **no limit** in other conditions | same as Main |
| H145-LUH | 0.2 on Ground, **no limit** in other conditions | **no limit** |
| H145 | 0.2 on Ground, Main limits in other conditions | **no limit** |

### Generic types

0.2 for every balance measurement.

A measurement with **no limit** is skipped by Qa, by the within-limits statistics and by the Main option. The Tail and Cabin options still require it to be present (see [Cleanup options](cleanup-options.md)).

## Track limits (track split of the main rotor)

| Family | Track units mm | Track units inches |
|---|---|---|
| CH53 and generic | 50.8 mm | 2.0 in |
| H145 family | 40 mm | 40 / 25.4 in |

Units come from the top-level `TrackUnits` field (mm when missing). Only the main rotor (Haupt / Main) has a track limit.

## Qa (quality value)

Qa is computed per flight and per rotor. For every Qa condition and every Part/axis with a limit, the term is `|value| / limit`; for the main rotor, the track split `|TrackSplit| / trackLimit` is added for every condition too. A **missing** measurement counts as **10× its limit** (ratio 10). A rotor's Qa is the average of its terms, so lower is better and 1.0 means "on average at the limit".

The "Remove tests with worsening quality" option uses Qa; see the known issue in [Cleanup options](cleanup-options.md#remove-tests-with-worsening-quality-removeworseningq).

## Within limits

A rotor in a flight is **within limits** (`rotorWithinLimits`) when, in **every** Qa condition, it has every balance axis that has a limit, each at or under that limit, plus (main rotor only) a track split at or under the track limit. If a rotor has no limit anywhere, the result is "unknown", not "within".

## Counts in the Overview

- **Aircraft, tests, flights, balance readings, track readings, FFT captures, FFT samples:** simple totals.
- **AVG flights per test:** flights ÷ tests.
- **Tests per rotor:** a test counts for a rotor when one of its flights has a BalanceData or TrackData entry for that Part.
- **Flights per rotor:** each flight counts once per Part it has data for. Cabin is not counted here.
- **Compliance violations:** for CH-53 part names (Haupt, Heck), the number of balance readings above the CH-53 limit for each axis.

## Rotor statistics

Computed per rotor (every Part found, Cabin included), per test:

| Statistic | Rule |
|---|---|
| Overview | Flights with balance or track data for the rotor divided by tests with balance or track data for the rotor  
| Bodenlauf/Ground-only flights | Flights where the rotor's data is only in ground conditions |
| Other-condition flights | Flights where the rotor has at least one non-ground condition |
| Tests: last flight within limits | The last flight with data for the rotor is within limits |
| Tests: any flight within limits | At least one flight is within limits |
| Tests with ≥ 2 ground-only flights | Used for the ground first-vs-last table |
| Tests with ≥ 2 other-condition flights | Per rotor; used for the other first-vs-last table and plot 8 |
| All rotors: tests with ≥ 2 other-condition flights | Flights with a non-ground condition for any rotor |

### First vs last tables

- **Ground first vs last:** for tests with at least two ground-only flights for the rotor, the mean and SD of each ground measurement in the **first** and the **last** of those flights.
- **Other first vs last:** for tests with at least two other-condition flights for the rotor, the same for the first and the last other-condition flight. Each condition gets its own row. The ground values of those same two flights are pooled under one **Bodenlauf/Ground** row, listed first.
- The same two flights are used for every condition: they are the first and last flights where the rotor has a non-ground condition, not the first and last flight per condition.
- SD is the sample standard deviation (n − 1); with fewer than two values SD is empty. `n` is the number of tests that had a value.
- The limit shown for each row is today's limit (for the CH-53 Haupt Lateral, the newest 0.25).

## Histograms (See Histos)

One value per test; the histogram shows how many tests have each value. The bin 0 is hidden by default (Show Zeros shows it). The rules follow the original MATLAB flight-distribution script and work for every aircraft type: Haupt means Haupt or Main, Heck means Heck or Tail.

| # | Histogram | A flight counts when |
|---|---|---|
| 1 | All flights per test | always, even without measurement data |
| 2 | Haupt flights per test | it has Haupt balance **or** track data |
| 3 | Heck flights per test | it has Heck **balance** data |
| 4 | Haupt · ground only | it counts for 2 **and** the whole flight is ground-only |
| 5 | Haupt · other conditions | it counts for 2 **and** Haupt's own entries include a non-ground condition |
| 6 | Heck · ground only | it counts for 3 **and** the whole flight is ground-only |
| 7 | Heck · other conditions | it counts for 3 **and** Heck's own entries include a non-ground condition |

- **Ground-only** is decided for the **whole flight**: every condition of every part is Bodenlauf/Ground/Parallel.
- **Other condition** is decided **per rotor**: the rotor's own entries include a condition that is not ground ("Unknown" doesn't count).
- Example: Main in Hover + Tail in Parallel counts in histograms 1, 2, 3 and 5 only.

### Plot 8 · Other conditions · first vs last flight

A bar chart of the "Other first vs last" table for the chosen rotor (Main, Tail or Cabin): mean ± 1 SD of the first and last other-condition flight per condition and measurement, with `n` under each bar and a red Qa limit line. The limit line can be hidden with **Hide limit**; no line is drawn where there is no limit (for example BK117 and H145-LUH Tail outside Ground). **Show values** shows the numbers as a table.

## FFT sample audit

Read-only checks on every FFT capture (`FftData[].Transducers[].Samples[]`):

| Finding | Severity |
|---|---|
| Samples missing a finite frequency or amplitude | critical |
| Negative FFT amplitudes | warning |
| Repeated frequency bins within a transducer capture | warning |
| Frequency bins not in ascending order | warning |
| FFT range labels that don't match the `0 - N Harmonic` format | warning |

FFT values are never edited by the app.

## When statistics rules change

The constant `STATS_VERSION` in `datasetSessions.ts` is stored with each session. When a statistics rule changes, increase it: saved sessions with an older version are recounted once when the server starts.
