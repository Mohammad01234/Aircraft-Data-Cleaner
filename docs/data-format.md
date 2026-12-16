<img src="images/helitune-logo.svg" alt="Helitune logo" width="300">

# Data format

The app reads the JSON export of a track & balance system: one file per aircraft type, which can be well over 1 GB. The file is read as a stream, so it is never loaded into memory in one piece.

## Input structure

Only the fields the app uses are listed. Every other field is kept unchanged in the output.

```text
{
  "AircraftType": "BK117 D3",          selects limits and conditions (see statistics-and-limits.md)
  "AmplitudeUnits": "ips",
  "TrackUnits": "mm",                  "mm" or inches; selects the track limit
  "Configurations": [ ... ],           kept as is
  "AndreasSeparatedTests": [ ... ],    optional; tests moved out by cleanup are added here
  "Aircraft": [                        required; import fails without it
    {
      "TailNumber": "84+24",
      "Tests": [
        {
          "TestNumber": 1,
          "Started": "2021-03-03T08:12:00", "Ended": "...",
          "Flights": [
            {
              "FlightNumber": 1,
              "Started": "...", "Ended": "...",
              "BalanceData": [
                { "TestCondition": "Ground", "Part": "Main", "Axis": "Lateral",
                  "Amplitude": 0.12, "Phase": 45.0 }
              ],
              "TrackData": [
                { "TestCondition": "Ground", "Part": "Main",
                  "TrackSplit": 3.1, "BladeHeights": [ ... ] }
              ],
              "FftData": [
                { "FftRange": "0 - 10 Harmonic", "Part": "...", "TestCondition": "...",
                  "Transducers": [ { "Samples": [ { "Frequency": 1.0, "Amplitude": 0.01 } ] } ] }
              ],
              "SolveResults": [
                { "PredictedBalance": [ ... ], "PredictedTrack": [ ... ],
                  "Adjustments": [ { "Parts": [ ... ] } ] }
              ],
              "CurrentSettings": [ ... ], "QuestionAnswers": [ ... ], "Notes": [ ... ]
            }
          ]
        }
      ]
    }
  ]
}
```

**Part names used:**
- **CH-53:** `Haupt` (main rotor) and `Heck` (tail rotor), with axes `Lateral`, `Vertikal`, `Radial` and `Axial`.
- **H145 / BK117:** `Main`, `Tail` and `Cabin`, with axes `Lateral`, `Vertical`, `Radial` and `Vert Cabi`.

**Test conditions:**
- **CH-53:** `Bodenlauf`, `Hovern OGE`, `90 Knoten`, `110 Knoten`, `130 Knoten`.
- **H145 / BK117:** `Ground`, `Hover (IGE)`, `80 KIAS`, `120 KIAS`, `VH`.
- `Parallel` (both families) counts as the ground condition.

**Dates:** only the date part (`YYYY-MM-DD`) is used for day gaps, date corrections and the CH-53 lateral limit change.

**Observed in the current files:** TrackData only has the main rotor (Haupt/Main), except one Cabin entry in BK117 D3. The CH-53G file has two balance entries with Part `GB #1`, which the statistics and cleanup ignore as a rotor.

## Import limits

- Up to **2 GB** per file.
- The file must contain an `Aircraft` array, otherwise the import is rejected.
- The flight table in the page shows at most 100,000 flights; statistics always use all of them.

## What the output preserves

The cleaned file is written by the app's own writer (`pretty` / `writeDataset` in `datasetSessions.ts`). It copies the source exactly wherever cleanup didn't change anything:

| What | How it is kept |
|---|---|
| **Numbers** | Every number keeps its exact source text (`RawNumber`): `12.50` stays `12.50`, `2.50E-1` stays `2.50E-1`, full precision is kept. |
| **Strings** | Escapes keep their original spelling: `"é"` stays `"é"` (not `é`), `"a\/b"` stays `"a\/b"`. Keys too. |
| **Layout** | Line endings (CRLF or LF), indentation (2 spaces, 4 spaces or tabs), the space after `:`, and one-line (compact) files are copied from the source. |
| **Field order and unknown fields** | Kept as in the source. |

With every cleanup option off, the output is **byte-for-byte identical** to the source. This was tested on a 786 MB H145-LUH file, comparing SHA-256 hashes.

Limits of this preservation:
- If the same text is spelled two different ways in one file, every copy is written with the first spelling found.
- A file with irregular formatting gets the first style it uses, everywhere (so if there is more than one style in the same file, the app uses the first style) 
- Values the app creates itself, such as new TestNumbers from splitting tests, use standard JSON spelling.

## Output file

- **Name:** `<original name>_CLEANED.json`.
- **Structure:** the same as the input.
- **Separated tests:** tests moved out by **Remove targeted tests** (85+01, 07.09.2023) are added to the top-level `AndreasSeparatedTests` array.
