<img src="images/helitune-logo.svg" alt="Helitune logo" width="300">

# User guide

The app is one page. You work through it top to bottom: **import → review → clean → export**.

## 1. Import a dataset

1. Drag a JSON file onto **Drop a dataset here**, or click to choose one.
2. Click **Import dataset**.

The file is copied into a new **session**: a folder in `%LOCALAPPDATA%\ch53-data-cleaner\sessions\<session id>\`. The page shows the file name, size and import time.

- Your original file is never touched; the app only works on its copy.
- Sessions survive closing the app and restarting the server. **Close session** (top right) deletes the session folder and its copy of the data.
- Files up to 2 GB are accepted. A file without an `Aircraft` array is rejected.

<img src="images/session-cleaner-overview.png" alt="Session cleaner overview" width="800">

## 2. Review the data

### Session summary
The first card shows the file name, size and import time, plus a status: **Source snapshot** before cleanup, **Cleaned copy ready** after apply. Below that are the totals: aircraft, tests, flights, balance readings, track readings, FFT captures and FFT samples, average flights per test, and tests and flights per rotor.

### Rotor statistics
Pick a group (Overview, Bodenlauf / Ground, Other conditions, Limits, Ground first vs last, Other first vs last) and a statistic. Each statistic shows one tile per rotor, plus an explanation of how it is counted. All rules are in [Statistics, limits and Qa](statistics-and-limits.md#rotor-statistics).

### Flight distribution (See Histos)
This card shows the average flights per test. **See Histos** opens the seven flight-distribution histograms and plot 8:
- **Show Zeros** adds the 0 bin, which is hidden by default.
- Each histogram header shows the number of tests, the maximum, and how many zero tests are hidden.
- **Plot 8** (other conditions, first vs last flight):
  - rotor buttons: Main, Tail, Cabin
  - **Hide limit / Show limit:** the red Qa limit line
  - **Show values:** the numbers as a table

### FFT · Sample audit
The number of FFT captures and samples, plus data-quality findings with their severity. FFT values are never edited.

### Flight readings (Section 03)
A searchable, paged table of every flight:
- **Filters:** free-text search, tail number, condition.
- **Columns:** tail/test, flight number, date range, balance readings, track records.
- **Details:** opens a flight to show each balance observation (condition · part · axis, amplitude / phase) and the raw track data.

### Session activity
A log of what happened in this session: import, scan results, previews, apply.

## 3. Clean (Section 02 · Cleanup proposal)

1. Tick the cleanup options you want. Only **Remove empty flights** is ticked when the page opens. Each one is explained in [Cleanup options](cleanup-options.md). For the two day-gap options, set the number of days.
2. Click **Generate preview**. Nothing is changed yet: the app writes a preview file and recounts everything.
3. Review the **Proposal review**:
   - **Before → After table:** aircraft, tests, flights, balance and track readings, FFT captures and samples, with the difference.
   - **FFT samples removed:** green when 0, amber otherwise.
   - **Proposed operations:** one line per change, for example "84+24: removed test 1 (no flight with Haupt balance and track within limits in all conditions)".
   - **Review notes:** warnings about rules that need manual review.
4. Click **Apply reviewed changes**. After you confirm the dialog, the preview becomes the session's cleaned data. The statistics, histograms and flight table now show the cleaned data. The source copy stays unchanged.

You can generate as many previews as you like before applying. Only the last preview can be applied.

## 4. Export (Section 04)

After applying, **Export cleaned dataset** downloads `<original name>_CLEANED.json`. The file keeps the source's number text, string escapes and layout (see [Data format](data-format.md#what-the-output-preserves)).

## Tips

- **Combining options:** the effects add up in a fixed order (see [Cleanup options](cleanup-options.md#order-of-operations)). The within-limits filters run first, on the original tests, before any merging or splitting by days.
- **Cabin option:** don't use "Keep tests with a Cabin flight within limits" on CH-53 files. They have no Cabin, so every test would be removed.
- **Worsening Qa option:** "Remove tests with worsening quality (Qa)" currently has no effect (known issue).
