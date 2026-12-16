<img src="images/helitune-logo.svg" alt="Helitune logo" width="300">

# Cleanup options

Cleanup never edits a measured value. Every option either **removes** data (aircraft, tests, flights, readings) or **regroups** it (merges or splits tests, merges tail-number variants). The source file is never changed: cleanup writes a new preview file, which becomes the cleaned file when you apply it.

The code is in `applyEarlyAircraftRules`, `applyLateAircraftRules` and `previewCleanup` in [`artifacts/api-server/src/lib/datasetSessions.ts`](../artifacts/api-server/src/lib/datasetSessions.ts).

## Order of operations

The options always run in this fixed order, whatever order you tick them in. Each step works on the result of the one before.

1. Remove empty flights
2. Keep tests with a Main flight within limits
3. Keep tests with a Tail flight within limits
4. Keep tests with a Cabin flight within limits
5. Remove near-zero balance measurements
6. Merge tests by day gap
7. Split tests by day gap
8. Remove tests with worsening Qa
9. Remove junk aircraft (the whole record is dropped)
10. Merge known tail variants (the records of one aircraft are combined into one)
11. Apply date corrections (84+24, 84+34, 85+07)
12. Remove targeted tests, including moving the 85+01 tests to `AndreasSeparatedTests`
13. Merge evidence-based chains (only writes a log line)

Steps 1–8 run on each aircraft record as it is read. Steps 11–13 run after the tail variants are merged, so for a merged aircraft they see the combined record under its main tail number (for example `85+03`, including the tests that were stored under `8503`).

Results depend on the order. For example:
- The within-limits filters (2–4) check the original tests, before merging or splitting by day gap. Ticking all three keeps only tests that pass all three.
- The date corrections and targeted removals (11–12) find their tests by start date. When merge or split by days (6–7) is also ticked, those dates can change, and a correction that no longer finds its test writes a "needs manual review" line instead of changing anything.

## Defaults

Only **Remove empty flights** is on by default; every other option starts off and must be ticked on purpose. Both day gaps default to 6. The defaults are set in `initialOptions` in `artifacts/ch53-data-cleaner/src/App.tsx`.

---

## Remove empty flights (`removeEmptyFlights`)

Removes every flight that has **neither BalanceData nor TrackData**. Missing, `null`, `[]`, `{}` and `""` all count as empty.

- FftData is ignored: a flight that only has FFT captures is still removed, FFT included. Most datasets have no such flights. The CH-53G Tit file has 7, holding 267 FFT captures.
- If the test's first flight is removed, the test's `Started` becomes the new first flight's `Started`. If the last flight is removed, `Ended` becomes the new last flight's `Ended`. The date text is copied exactly as written.
- Removing only middle flights, or every flight, leaves the test dates unchanged.

## Merge regarding chosen days (`mergeByDays`, `mergeGapDays`)

Within one aircraft, merges a test into the previous one when the gap between the **last flight day** of the earlier test and the **first flight day** of the next test is **at most** `mergeGapDays` calendar days.

- Tests are ordered by their first flight day. Chains merge step by step (A+B, then (A+B)+C).
- The merged test keeps the first test's number. Flights are appended, and `Ended` is extended if needed.
- Tests without any usable flight date are left alone.

## Split regarding chosen days (`splitByDays`, `splitGapDays`)

Splits a test wherever the gap between one flight's end day (its start day if the end is missing) and the next flight's start day is **at least** `splitGapDays` calendar days.

- The first part keeps the original TestNumber. Each new part gets a new unique number: the next free integer for numeric test numbers, otherwise `<original>-split-N`. A number that was a JSON number stays a number.
- Each part's `Started`/`Ended` is recomputed from its flights. Flights are kept whole, with all nested data.
- Tests with fewer than two flights are never split.

**Example.** An aircraft has tests 1, 2 and 3, and test 2 is split into three parts. Existing tests are never renumbered: test 3 keeps its number, and the new parts get the next free numbers, 4 and 5.

| Before | After |
|---|---|
| Test 1 | Test 1 (unchanged) |
| Test 2 | Test 2: first part of the old test 2 |
| | Test 4: second part of the old test 2 |
| | Test 5: third part of the old test 2 |
| Test 3 | Test 3 (unchanged) |

The aircraft now has five tests. In the file they appear in the order 1, 2, 4, 5, 3, because the new parts are placed directly after the first part. That order still follows the dates; only the numbers are out of sequence. A test number is an ID, not a position, so keeping the old numbers means every existing test can still be found under its original number.

## Keep tests with a Main flight within limits (`keepTestswithMaininLIMITS`)

Keeps a test only if **at least one flight** passes this check for the **main rotor** (Haupt on the CH-53, Main on H145/BK117). Every other test is removed.

A flight passes when, **in every Qa condition**:
- it has a balance reading for every Main axis (Lateral and Vertical/Vertikal), each at or under its limit
- it has a track split reading at or under the track limit

That is 10 balance readings and 5 track readings per flight. The limits are in [Statistics, limits and Qa](statistics-and-limits.md). The check is `rotorWithinLimits`, the same one the "Tests: any flight within limits" statistic uses. If no limits are defined for Main on an aircraft type, no flight passes.

## Keep tests with a Tail flight within limits (`keepTestswithTailinLIMITS`)

Same idea for the **tail rotor** (Heck on the CH-53, Tail on H145/BK117), with one difference: a reading is **required in every condition even where no limit exists**.

- A flight needs a Tail balance reading in every Qa condition for every Tail axis: Radial on H145/BK117 (5 readings), Radial and Axial on the CH-53 (10 readings).
- Each reading must be at or under its limit **where a limit is defined**. On BK117 and H145-LUH, the Tail has a limit (0.2) only on Ground, so the other four readings must be present but any value passes.
- Track is not checked: no dataset has Tail track data, and no Tail track limit exists.

The check is `tailFlightWithinLimits`.

## Keep tests with a Cabin flight within limits (`keepTestswithCabininLIMITS`)

Same rule as the Tail option, using the Cabin part (axis `Vert Cabi`), and the same function `tailFlightWithinLimits`.

- **BK117:** Cabin uses the Main limits.
- **H145 / H145-LUH:** Cabin has no limits, so all 5 readings must be present but any value passes.
- **CH-53G:** there is no Cabin, so this option removes every test. Don't use it on CH-53 files.

## Remove near-zero balance measurements (`removeSmallAmplitude`)

Removes balance readings with `|Amplitude| <= 0.0005` ips. For each removed reading, it also removes everything linked to the same **Part + TestCondition** in that flight:
- TrackData entries
- FftData captures
- `PredictedBalance` and `PredictedTrack` entries in `SolveResults`
- `Adjustments[].Parts` entries for that part

## Remove tests with worsening quality (`removeWorseningQ`)

Meant to delete a test when any rotor's Qa value increases from one flight to the next, comparing flights in stored order. Qa is explained in [Statistics, limits and Qa](statistics-and-limits.md#qa-quality-value).

> **Known issue: this option currently does nothing.** The frontend and API send `removeWorseningQ`, but the backend reads `removeWorseningQa`, so the rule never runs. The backend typecheck reports this mismatch (`data-sessions.ts(124,70)`). The fix is to rename `removeWorseningQa` to `removeWorseningQ` in the `CleanupOptions` type and in its `if` in `datasetSessions.ts`.

## Merge known tail variants (`mergeKnownTailVariants`)

Combines aircraft records that are the same aircraft written two ways. The documented pairs are:

| Kept tail number | Also written as |
|---|---|
| 84+39 | 8439 |
| 84+43 | 8443 |
| 84+91 | 8491 |
| 84+97 | 8497 |
| 85+01 | 8501 |
| 85+03 | 8503 |

All tests go into the record with the `+` spelling, sorted by first flight date.

## Remove junk aircraft records (`removeJunkAircraft`)

Skips the non-aircraft entries with tail numbers `J` and `V85+00`.

## Apply date corrections (`applyDateCorrections`)

Documented CH-53 corrections:

- **84+24:** moves the single-flight test starting 20.04.2021 into the test starting 03.03.2021, after its first flight, and removes the donor test.
- **84+34:** inserts the test of 31.08.2020 (that day only) into the 31.08.–03.09.2020 test, after flight 3.
- **85+07:** removes the second flight of the test starting 23.07.2022.
- **84+64:** the planned "split last two flights" correction is **not** applied, because no safe new TestNumber is defined. A warning is shown instead.

If a source or target test can't be found uniquely, nothing changes for that aircraft and the log says so.

## Remove targeted tests (`removeTargetedTests`)

Removes specific documented tests by start date:

| Tail | Test start date removed |
|---|---|
| 84+24 | 2018-12-14 |
| 84+44 | 2019-10-30 |
| 84+48 | 2021-01-21 |
| 85+03 | 2018-01-25 |

It also **moves** the 85+01 test(s) starting 2023-09-07 out of the aircraft into the top-level `AndreasSeparatedTests` array. The two 84+51 deletions from the original notes have no dates, so nothing is removed for 84+51 and a warning is shown.

## Merge evidence-based chains (`mergeEvidenceBasedChains`)

**Does not change data.** The repair-chain merge was never validated, so this option only adds a log line per aircraft and a warning in the preview.

---

## FFT data in cleanup

Cleanup has **no special FFT handling**: FFT data is kept or removed together with the flight, test, aircraft or reading it belongs to. The preview badge **"FFT samples removed: N"** is measured as samples before minus samples after. FFT sample values themselves are never edited.
