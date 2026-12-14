import { randomUUID } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { once } from "node:events";
import { StringDecoder } from "node:string_decoder";
import { chain } from "stream-chain";
import { parser } from "stream-json";
import { ignore } from "stream-json/filters/ignore.js";
import { pick } from "stream-json/filters/pick.js";
import { streamArray } from "stream-json/streamers/stream-array.js";
import { streamObject } from "stream-json/streamers/stream-object.js";

type RecordValue = Record<string, unknown>;
type CleanupOptions = {
  removeEmptyFlights: boolean;
  mergeByDays: boolean;
  mergeGapDays: number;
  splitByDays: boolean;
  splitGapDays: number;
  keepTestswithMaininLIMITS: boolean;
  keepTestswithTailinLIMITS: boolean;
  keepTestswithCabininLIMITS: boolean;
  removeSmallAmplitude: boolean;
  removeWorseningQa: boolean;
  mergeKnownTailVariants: boolean;
  removeJunkAircraft: boolean;
  applyDateCorrections: boolean;
  removeTargetedTests: boolean;
  mergeEvidenceBasedChains: boolean;
};
type Counts = {
  aircraft: number;
  tests: number;
  flights: number;
  balanceReadings: number;
  trackReadings: number;
  fftCaptures: number;
  fftSamples: number;
  // All flights / all tests (0 when there are no tests).
  averageFlightsPerTest?: number;
  // Tests per rotor (Part); a test counts for a rotor only if one of its flights
  // has a BalanceData or TrackData entry for that rotor.
  testsPerRotor?: Array<{ rotor: string; tests: number }>;
  // Flights per rotor (Part); a flight counts for a rotor only if it has a
  // BalanceData or TrackData entry for that rotor. "Cabin" is not counted.
  flightsPerRotor?: Array<{ rotor: string; flights: number }>;
  // Detailed per-rotor statistics shown in the "Rotor statistics" menu (Cabin excluded).
  rotorStats?: RotorStats[];
  // All rotors together: tests with at least 2 flights that have data in a condition
  // other than Bodenlauf/Ground, and the number of such flights in those tests.
  otherConditionTotals?: OtherConditionTotals;
  // Version of the statistics rules these counts were made with (see STATS_VERSION).
  statsVersion?: number;
};
type SummaryStat = { n: number; mean: number | null; sd: number | null };
type GroundMeasurementStats = { measurement: string; first: SummaryStat; last: SummaryStat };
// limit: the current Qa limit for this rotor, condition and measurement (null when unknown).
type ConditionMeasurementStats = GroundMeasurementStats & { condition: string; limit: number | null };
type RotorStats = {
  rotor: string;
  tests: number;
  flights: number;
  avgFlightsPerTest: number;
  groundOnlyTests: number;
  groundOnlyFlights: number;
  avgGroundOnlyFlightsPerTest: number;
  otherConditionTests: number;
  otherConditionFlights: number;
  avgOtherConditionFlightsPerTest: number;
  limitsKnown: boolean;
  lastFlightWithinLimitsTests: number;
  anyFlightWithinLimitsTests: number;
  testsWithTwoGroundOnlyFlights: number;
  groundFirstLast: GroundMeasurementStats[];
  testsWithTwoOtherConditionFlights: number;
  otherFirstLast: ConditionMeasurementStats[];
};
type BalanceReading = {
  testCondition: string;
  part: string;
  axis: string;
  amplitude: number | null;
  phase: number | null;
};
type FlightReading = {
  tailNumber: string;
  testNumber: string;
  flightNumber: string;
  started: string | null;
  ended: string | null;
  balanceData: BalanceReading[];
  trackData: RecordValue[];
};
type HistogramData = {
  allFlightsPerTest: number[];
  hauptFlightsPerTest: number[];
  heckFlightsPerTest: number[];
  hauptBodenlaufPerTest: number[];
  hauptOtherConditionsPerTest: number[];
  heckBodenlaufPerTest: number[];
  heckOtherConditionsPerTest: number[];
};
type Analytics = {
  counts: Counts;
  byCondition: Array<{ name: string; flights: number }>;
  byPart: Array<{ name: string; readings: number }>;
  compliance: Array<{ axis: string; limit: number; violations: number }>;
  histograms: HistogramData;
  averageFlightsPerTest: number;
};
type FftFinding = {
  code: string;
  label: string;
  count: number;
  severity: "info" | "warning" | "critical";
};
type FftAudit = {
  captures: number;
  samples: number;
  findings: FftFinding[];
  preserved: boolean;
};
type Session = {
  id: string;
  directory: string;
  rawPath: string;
  previewPath?: string;
  cleanedPath?: string;
  filename: string;
  bytes: number;
  importedAt: string;
  counts: Counts;
  log: string[];
  flights: FlightReading[];
  analytics: Analytics;
  fftAudit: FftAudit;
  preview?: RecordValue;
  options?: CleanupOptions;
  separatedTests: unknown[];
};

const sessions = new Map<string, Session>();
// Sessions do not expire and survive server restarts: each session lives in its own
// folder under SESSIONS_ROOT (uploaded file, preview/cleaned file and a session.json
// with its details) until it is closed in the app. Override the location with the
// DATA_SESSIONS_DIR environment variable.
const SESSIONS_ROOT =
  process.env.DATA_SESSIONS_DIR ||
  join(process.env.LOCALAPPDATA || join(homedir(), ".local", "share"), "ch53-data-cleaner", "sessions");
const SESSION_FILE = "session.json";
const MAX_UPLOAD_BYTES = 2 * 1024 * 1024 * 1024;
const MAX_FLIGHT_ROWS = 100_000;
// Parts that are not rotors and are left out of the flights-per-rotor count.
const NOT_A_ROTOR = new Set(["cabin"]);
// Bodenlauf (CH-53), Ground (H145) and Parallel are all the ground condition.
const GROUND_CONDITION_KEYS = new Set(["bodenlauf", "ground", "parallel"]);
// Rotor names used by the flight-distribution histograms (normalized with normKey).
const HISTO_MAIN_ROTOR = new Set(["haupt", "main"]);
const HISTO_TAIL_ROTOR = new Set(["heck", "tail"]);
// Bump when a statistic's rules change: saved sessions with an older version are
// recounted once when the server starts.
const STATS_VERSION = 9;
const PAIRS: Array<[string, string]> = [
  ["84+39", "8439"],
  ["84+43", "8443"],
  ["84+91", "8491"],
  ["84+97", "8497"],
  ["85+01", "8501"],
  ["85+03", "8503"],
];
const digits = (value: string) => value.replace(/\D/g, "");
const pairByDigits = new Map<string, [string, string]>(
  PAIRS.map((pair) => [digits(pair[0]), pair]),
);

// --------------------------------------------------------------------------
// Number-preserving JSON
//
// Every number in the uploaded file is read as a RawNumber, which still
// behaves like a normal number in comparisons and arithmetic (valueOf), but
// also remembers its exact source text. When written back out, it emits that
// exact text, so trailing zeros (1.2300), exponent notation/case (1.23E+00)
// and full decimal precision are kept instead of being reformatted.
// --------------------------------------------------------------------------
const jsonWithRaw = JSON as unknown as JSON & { rawJSON(text: string): unknown };

class RawNumber {
  constructor(readonly raw: string) {}
  valueOf(): number {
    return Number(this.raw);
  }
  toString(): string {
    return String(Number(this.raw));
  }
  toJSON(): unknown {
    return jsonWithRaw.rawJSON(this.raw);
  }
}

// Numbers are tagged with this prefix while stream-json assembles values, then
// turned into RawNumber objects. It is unique per run, so it cannot collide.
const RAW_NUMBER_MARK = `\u0000raw-number-${randomUUID()}:`;

type JsonToken = { name: string; value?: unknown };

function tagNumberToken(token: JsonToken): JsonToken {
  if (token.name === "numberValue") {
    return { name: "stringValue", value: RAW_NUMBER_MARK + String(token.value) };
  }
  if (token.name === "stringValue" && String(token.value).startsWith(RAW_NUMBER_MARK)) {
    throw new Error("Internal number placeholder collided with file content; please re-upload.");
  }
  return token;
}

function reviveRawNumbers(value: unknown): unknown {
  if (typeof value === "string") {
    return value.startsWith(RAW_NUMBER_MARK)
      ? new RawNumber(value.slice(RAW_NUMBER_MARK.length))
      : value;
  }
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) value[index] = reviveRawNumbers(value[index]);
    return value;
  }
  if (value && typeof value === "object") {
    const record = value as RecordValue;
    for (const key of Object.keys(record)) record[key] = reviveRawNumbers(record[key]);
  }
  return value;
}

function parsePreservingNumbers(source: string): unknown {
  return JSON.parse(source, (_key, value, context?: { source?: string }) =>
    typeof value === "number" && context?.source != null ? new RawNumber(context.source) : value,
  );
}

// Converts RawNumber values to plain numbers (for data sent to the browser).
function plainNumbers(value: unknown): unknown {
  if (value instanceof RawNumber) return value.valueOf();
  if (Array.isArray(value)) return value.map(plainNumbers);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as RecordValue).map(([key, item]) => [key, plainNumbers(item)]),
    );
  }
  return value;
}

function asRecord(value: unknown): RecordValue {
  return value && typeof value === "object" && !Array.isArray(value) && !(value instanceof RawNumber)
    ? (value as RecordValue)
    : {};
}

function asItems(value: unknown): unknown[] {
  if (value == null) return [];
  return Array.isArray(value) ? value : [value];
}

function text(value: unknown, fallback = ""): string {
  return value == null ? fallback : String(value);
}

function numberOrNull(value: unknown): number | null {
  const number = value instanceof RawNumber ? value.valueOf() : value;
  return typeof number === "number" && Number.isFinite(number) ? number : null;
}

function dateKey(value: unknown): string {
  const source = text(value).trim();
  const iso = source.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const local = source.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})/);
  return local
    ? `${local[3]}-${local[2].padStart(2, "0")}-${local[1].padStart(2, "0")}`
    : "";
}

function timeValue(value: unknown): number {
  const parsed = Date.parse(text(value));
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

function emptyCounts(): Counts {
  return {
    aircraft: 0,
    tests: 0,
    flights: 0,
    balanceReadings: 0,
    trackReadings: 0,
    fftCaptures: 0,
    fftSamples: 0,
  };
}

function complianceLimit(axis: string, part: string, ended: unknown): number | null {
  const date = dateKey(ended);
  if (part === "Haupt" && axis === "Vertikal") return 0.2;
  if (part === "Haupt" && axis === "Lateral")
    return date && date >= "2023-07-20" ? 0.25 : 0.3;
  if (part === "Heck" && (axis === "Radial" || axis === "Axial")) return 0.2;
  return null;
}

function recordFinding(
  findings: Map<string, number>,
  code: string,
  amount = 1,
): void {
  findings.set(code, (findings.get(code) ?? 0) + amount);
}

function buildFftAudit(
  aircraft: RecordValue,
  counters: { captures: number; samples: number; findings: Map<string, number> },
  counts: Counts,
): void {
  for (const testValue of asItems(aircraft.Tests)) {
    for (const flightValue of asItems(asRecord(testValue).Flights)) {
      for (const captureValue of asItems(asRecord(flightValue).FftData)) {
        const capture = asRecord(captureValue);
        counters.captures += 1;
        counts.fftCaptures += 1;
        const label = text(capture.FftRange);
        const rangeMatch = label.match(/0\s*-\s*(\d+)\s*[TR]?\s*Harmonic/i);
        if (label && !rangeMatch) recordFinding(counters.findings, "unknown-range-label");

        for (const transducerValue of asItems(capture.Transducers)) {
          const samples = asItems(asRecord(transducerValue).Samples);
          const seenFrequency = new Set<number>();
          let previousFrequency = Number.NEGATIVE_INFINITY;
          for (const sampleValue of samples) {
            const sample = asRecord(sampleValue);
            counters.samples += 1;
            counts.fftSamples += 1;
            const frequency = numberOrNull(sample.Frequency);
            const amplitude = numberOrNull(sample.Amplitude);
            if (frequency == null || amplitude == null) {
              recordFinding(counters.findings, "invalid-sample-number");
            } else {
              if (amplitude < 0) recordFinding(counters.findings, "negative-amplitude");
              if (seenFrequency.has(frequency))
                recordFinding(counters.findings, "repeated-frequency");
              if (frequency < previousFrequency)
                recordFinding(counters.findings, "frequency-not-increasing");
              seenFrequency.add(frequency);
              previousFrequency = frequency;
            }
          }
        }
      }
    }
  }
}

function finishFftAudit(
  counters: { captures: number; samples: number; findings: Map<string, number> },
): FftAudit {
  const labels: Record<string, string> = {
    "invalid-sample-number": "Samples missing a finite frequency or amplitude",
    "negative-amplitude": "Negative FFT amplitudes",
    "repeated-frequency": "Repeated frequency bins within a transducer capture",
    "frequency-not-increasing": "Frequency bins that are not in ascending order",
    "unknown-range-label": "FFT range labels that do not match the documented harmonic format",
  };
  return {
    captures: counters.captures,
    samples: counters.samples,
    findings: [...counters.findings.entries()].map(([code, count]) => ({
      code,
      label: labels[code] ?? code,
      count,
      severity: code === "invalid-sample-number" ? "critical" : "warning",
    })),
    preserved: true,
  };
}

function makeAnalytics(
  counts: Counts,
  conditionCounts: Map<string, number>,
  partCounts: Map<string, number>,
  violations: Map<string, { limit: number; count: number }>,
  histograms: HistogramData,
): Analytics {
  return {
    counts,
    byCondition: [...conditionCounts.entries()]
      .map(([name, flights]) => ({ name, flights }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    byPart: [...partCounts.entries()]
      .map(([name, readings]) => ({ name, readings }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    compliance: [...violations.entries()].map(([axis, value]) => ({
      axis,
      limit: value.limit,
      violations: value.count,
    })),
    histograms,
    averageFlightsPerTest:
      counts.tests > 0 ? counts.flights / counts.tests : 0,
  };
}


async function jsonRootIsArray(path: string): Promise<boolean> {
  const source = createReadStream(path, {
    encoding: "utf8",
    highWaterMark: 4096,
  });

  try {
    for await (const chunk of source) {
      const first = String(chunk).match(/\S/);
      if (first) return first[0] === "[";
    }
  } finally {
    source.destroy();
  }

  throw new Error("The uploaded file is empty or does not contain JSON data.");
}

async function* aircraftAtPath(
  path: string,
  filter?: string,
): AsyncGenerator<RecordValue> {
  const source = createReadStream(path);
  const stages = [source, parser()];

  const stream = chain(
    filter
      ? [...stages, pick({ filter }), tagNumberToken, streamArray()]
      : [...stages, tagNumberToken, streamArray()],
  );

  for await (const item of stream) {
    const value = asRecord(reviveRawNumbers((item as { value?: unknown }).value));
    if (Object.keys(value).length) yield value;
  }
}

async function* aircraftItems(
  path: string,
): AsyncGenerator<RecordValue> {
  // Format 1: a JSON root array of aircraft records.
  if (await jsonRootIsArray(path)) {
    yield* aircraftAtPath(path);
    return;
  }

  // Format 2: an Aircraft array at the root or inside a common wrapper.
  const candidates = [
    "Aircraft",
    "aircraft",
    "aircrafts",
    "data.Aircraft",
    "data.aircraft",
    "dataset.Aircraft",
    "Dataset.Aircraft",
    "Export.Aircraft",
  ];

  for (const candidate of candidates) {
    let found = false;

    for await (const aircraft of aircraftAtPath(path, candidate)) {
      found = true;
      yield aircraft;
    }

    if (found) return;
  }

  throw new Error(
    'Could not find aircraft records. Expected an "Aircraft" array, ' +
      '"data.Aircraft", "aircraft", or a root array of aircraft records.',
  );
}


async function collectMetadata(path: string): Promise<RecordValue> {
  // A root array has no separate metadata object.
  if (await jsonRootIsArray(path)) {
    return {};
  }

  const source = createReadStream(path);

  const stream = chain([
    source,
    parser(),
    ignore({ filter: "Aircraft" }),
    tagNumberToken,
    streamObject(),
  ]);

  const metadata: RecordValue = {};

  for await (const entry of stream) {
    const { key, value } = entry as {
      key: string;
      value: unknown;
    };

    metadata[key] = reviveRawNumbers(value);
  }

  return metadata;
}

async function scanDataset(path: string): Promise<{
  counts: Counts;
  flights: FlightReading[];
  analytics: Analytics;
  fftAudit: FftAudit;
}> {
  const counts = emptyCounts();
  const flights: FlightReading[] = [];
  const conditionCounts = new Map<string, number>();
  const partCounts = new Map<string, number>();
  const violations = new Map<string, { limit: number; count: number }>();
  const histograms: HistogramData = {
    allFlightsPerTest: [],
    hauptFlightsPerTest: [],
    heckFlightsPerTest: [],
    hauptBodenlaufPerTest: [],
    hauptOtherConditionsPerTest: [],
    heckBodenlaufPerTest: [],
    heckOtherConditionsPerTest: [],
  };
  const fft = {
    captures: 0,
    samples: 0,
    findings: new Map<string, number>(),
  };

  const testsPerRotor = new Map<string, number>();
  const flightsPerRotor = new Map<string, number>();
  const rotorStats = new Map<string, RotorAccumulator>();
  const otherConditionTotals: OtherConditionTotals = { testsWithTwoOtherConditionFlights: 0, otherConditionFlightsInThoseTests: 0 };
  let lastQaConfig: QaConfig | null = null;
  // Aircraft type and track units select the Qa limits used by the rotor statistics.
  const metadata = await collectMetadata(path).catch((): RecordValue => ({}));

  for await (const aircraft of aircraftItems(path)) {
    counts.aircraft += 1;
    buildFftAudit(aircraft, fft, counts);
    const tailNumber = text(aircraft.TailNumber, "Unknown tail");
    const qaConfig = buildQaConfig(
      metadata.AircraftType ?? aircraft.AircraftType,
      metadata.TrackUnits ?? aircraft.TrackUnits,
      asItems(aircraft.Tests).map(asRecord),
    );
    // Only used to order conditions in the statistics tables.
    if (!lastQaConfig || (qaConfig.family !== "GENERIC" && lastQaConfig.family === "GENERIC")) lastQaConfig = qaConfig;
    for (const testValue of asItems(aircraft.Tests)) {
      const test = asRecord(testValue);
      counts.tests += 1;
      addTestToRotorStats(test, qaConfig, rotorStats, otherConditionTotals);

      // Rotors (Parts) with at least one BalanceData or TrackData entry in this test.
      const testRotors = new Set<string>();
      for (const flightValue of asItems(test.Flights)) {
        const flight = asRecord(flightValue);
        const flightRotors = new Set<string>();
        for (const entry of [...asItems(flight.BalanceData), ...asItems(flight.TrackData)]) {
          const rotor = text(asRecord(entry).Part).trim();
          if (rotor) {
            testRotors.add(rotor);
            flightRotors.add(rotor);
          }
        }
        // Each flight counts at most once per rotor; Cabin is skipped.
        for (const rotor of flightRotors) {
          if (!NOT_A_ROTOR.has(rotor.toLowerCase())) {
            flightsPerRotor.set(rotor, (flightsPerRotor.get(rotor) ?? 0) + 1);
          }
        }
      }
      for (const rotor of testRotors) testsPerRotor.set(rotor, (testsPerRotor.get(rotor) ?? 0) + 1);
      const testNumber = text(test.TestNumber, "—");

      let allFlights = 0;
      let hauptFlights = 0;
      let heckFlights = 0;
      let hauptBodenlauf = 0;
      let hauptOtherConditions = 0;
      let heckBodenlauf = 0;
      let heckOtherConditions = 0;

      for (const flightValue of asItems(test.Flights)) {
        const flight = asRecord(flightValue);
        counts.flights += 1;
        const balanceData = asItems(flight.BalanceData).map((entry) => {
          const item = asRecord(entry);
          const reading: BalanceReading = {
            testCondition: text(item.TestCondition, "Unknown"),
            part: text(item.Part, "Unknown"),
            axis: text(item.Axis, "Unknown"),
            amplitude: numberOrNull(item.Amplitude),
            phase: numberOrNull(item.Phase),
          };
          counts.balanceReadings += 1;
          const partKey = reading.part;
          partCounts.set(partKey, (partCounts.get(partKey) ?? 0) + 1);
          const limit = complianceLimit(reading.axis, reading.part, flight.Ended);
          if (limit != null && reading.amplitude != null) {
            const previous = violations.get(reading.axis) ?? { limit, count: 0 };
            if (Math.abs(reading.amplitude) > limit) previous.count += 1;
            violations.set(reading.axis, previous);
          }
          return reading;
        });
        const trackData = asItems(flight.TrackData).map((entry) => {
          const item = asRecord(entry);
          counts.trackReadings += 1;
          partCounts.set(
            text(item.Part, "Unknown"),
            (partCounts.get(text(item.Part, "Unknown")) ?? 0) + 1,
          );
          return plainNumbers({
            TestCondition: item.TestCondition,
            Part: item.Part,
            TrackSplit: item.TrackSplit,
            BladeHeights: item.BladeHeights,
          }) as RecordValue;
        });
        const conditions = new Set<string>();
        for (const reading of balanceData) conditions.add(reading.testCondition);
        for (const reading of trackData)
          conditions.add(text(reading.TestCondition, "Unknown"));
        for (const condition of conditions)
          conditionCounts.set(condition, (conditionCounts.get(condition) ?? 0) + 1);
        // Histogram counts: every flight counts, even without measurement data.
        allFlights += 1;

        // Same rules as the flight-distribution MATLAB script, for any aircraft type:
        // the main rotor is "Haupt" (CH-53) or "Main" (H145 etc.), the tail rotor is
        // "Heck" or "Tail". The main rotor is found in BalanceData or TrackData, the
        // tail rotor in BalanceData only.
        const hasHaupt =
          balanceData.some((reading) => HISTO_MAIN_ROTOR.has(normKey(reading.part))) ||
          trackData.some((reading) => HISTO_MAIN_ROTOR.has(normKey(reading.Part)));
        const hasHeck = balanceData.some((reading) => HISTO_TAIL_ROTOR.has(normKey(reading.part)));

        // Ground-only belongs to the flight: every condition of the whole flight (all
        // parts) is Bodenlauf/Ground/Parallel. A flight with any other condition is not
        // ground-only for either rotor.
        // Other condition belongs to the rotor: that rotor's own entries include a
        // condition that is not Bodenlauf/Ground/Parallel (a missing condition counts as
        // neither). Example: Main in Hover + Tail in Parallel counts as Haupt other,
        // but neither as Heck ground-only nor as Heck other.
        const isOtherCondition = (condition: unknown) => {
          const name = text(condition, "Unknown");
          return name !== "Unknown" && !GROUND_CONDITION_KEYS.has(normKey(name));
        };
        const isBodenlaufOnly =
          conditions.size > 0 && [...conditions].every((condition) => GROUND_CONDITION_KEYS.has(normKey(condition)));
        const hauptHasOtherCondition =
          balanceData.some((reading) => HISTO_MAIN_ROTOR.has(normKey(reading.part)) && isOtherCondition(reading.testCondition)) ||
          trackData.some((reading) => HISTO_MAIN_ROTOR.has(normKey(reading.Part)) && isOtherCondition(reading.TestCondition));
        const heckHasOtherCondition = balanceData.some(
          (reading) => HISTO_TAIL_ROTOR.has(normKey(reading.part)) && isOtherCondition(reading.testCondition),
        );

        if (hasHaupt) {
          hauptFlights += 1;
          if (isBodenlaufOnly) hauptBodenlauf += 1;
          if (hauptHasOtherCondition) hauptOtherConditions += 1;
        }

        if (hasHeck) {
          heckFlights += 1;
          if (isBodenlaufOnly) heckBodenlauf += 1;
          if (heckHasOtherCondition) heckOtherConditions += 1;
        }
        if (flights.length < MAX_FLIGHT_ROWS) {
          flights.push({
            tailNumber,
            testNumber,
            flightNumber: text(flight.FlightNumber, "—"),
            started: flight.Started == null ? null : text(flight.Started),
            ended: flight.Ended == null ? null : text(flight.Ended),
            balanceData,
            trackData,
          });
        }
      }

      // Store one histogram value for this test.
      histograms.allFlightsPerTest.push(allFlights);
      histograms.hauptFlightsPerTest.push(hauptFlights);
      histograms.heckFlightsPerTest.push(heckFlights);
      histograms.hauptBodenlaufPerTest.push(hauptBodenlauf);
      histograms.hauptOtherConditionsPerTest.push(hauptOtherConditions);
      histograms.heckBodenlaufPerTest.push(heckBodenlauf);
      histograms.heckOtherConditionsPerTest.push(heckOtherConditions);
    }
  }

  counts.averageFlightsPerTest = counts.tests > 0 ? counts.flights / counts.tests : 0;
  counts.testsPerRotor = [...testsPerRotor.entries()]
    .map(([rotor, tests]) => ({ rotor, tests }))
    .sort((a, b) => a.rotor.localeCompare(b.rotor));
  counts.flightsPerRotor = [...flightsPerRotor.entries()]
    .map(([rotor, flights]) => ({ rotor, flights }))
    .sort((a, b) => a.rotor.localeCompare(b.rotor));
  counts.rotorStats = finishRotorStats(rotorStats, lastQaConfig);
  counts.otherConditionTotals = otherConditionTotals;
  counts.statsVersion = STATS_VERSION;

  // A separate token pass counts FFT containers as captures, including captures
  // with no transducer samples. buildFftAudit already counts these per aircraft.
  return {
    counts,
    flights,
    analytics: makeAnalytics(
      counts,
      conditionCounts,
      partCounts,
      violations,
      histograms,
    ),
    fftAudit: finishFftAudit(fft),
  };
}

function sessionResponse(session: Session): RecordValue {
  return {
    sessionId: session.id,
    filename: session.filename,
    bytes: session.bytes,
    importedAt: session.importedAt,
    expiresInSeconds: 0, // sessions no longer expire
    cleaned: Boolean(session.cleanedPath),
    counts: session.counts,
    log: session.log,
  };
}


async function removeSession(session: Session): Promise<void> {
  sessions.delete(session.id);
  savesInProgress.delete(session.id);
  await rm(session.directory, { recursive: true, force: true });
}

// Saves are queued per session so two writes never overlap.
const savesInProgress = new Map<string, Promise<void>>();

function saveSession(session: Session): Promise<void> {
  const previous = savesInProgress.get(session.id) ?? Promise.resolve();
  const next = previous.then(async () => {
    if (!sessions.has(session.id)) return;
    // File paths are stored by name only and rebuilt on load, so the folder can move.
    const stored = {
      ...session,
      directory: undefined,
      rawPath: basename(session.rawPath),
      previewPath: session.previewPath && basename(session.previewPath),
      cleanedPath: session.cleanedPath && basename(session.cleanedPath),
    };
    const target = join(session.directory, SESSION_FILE);
    const temporary = `${target}.tmp`;
    await writeFile(temporary, JSON.stringify(stored), "utf8");
    await rename(temporary, target);
  });
  const settled = next.catch(() => undefined);
  savesInProgress.set(session.id, settled);
  return next;
}

// Reloads every saved session when the server starts. A folder without a valid
// session.json is a leftover of an interrupted upload; it is skipped, and removed
// once it is more than a day old.
function loadSavedSessions(): void {
  if (!existsSync(SESSIONS_ROOT)) return;
  for (const entry of readdirSync(SESSIONS_ROOT, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const directory = join(SESSIONS_ROOT, entry.name);
    try {
      // session.json is the app's own summary (counts, previews): plain numbers are
      // correct here. Exact number text only matters in the aircraft data files.
      const stored = JSON.parse(readFileSync(join(directory, SESSION_FILE), "utf8")) as Session;
      const rawPath = join(directory, basename(stored.rawPath));
      if (!existsSync(rawPath)) throw new Error("source file missing");
      const fileIn = (name?: string) => {
        const path = name ? join(directory, basename(name)) : undefined;
        return path && existsSync(path) ? path : undefined;
      };
      const session: Session = {
        ...stored,
        id: entry.name,
        directory,
        rawPath,
        previewPath: fileIn(stored.previewPath),
        cleanedPath: fileIn(stored.cleanedPath),
      };
      if (!session.previewPath) delete session.preview;
      sessions.set(session.id, session);
      // Sessions saved with older statistics rules: recount once (counts and histograms).
      if (session.counts.statsVersion !== STATS_VERSION) {
        void scanDataset(session.cleanedPath ?? session.rawPath)
          .then((scanned) => {
            session.counts = scanned.counts;
            session.analytics = scanned.analytics;
            return saveSession(session);
          })
          .catch(() => undefined);
      }
    } catch {
      try {
        if (Date.now() - statSync(directory).mtimeMs > 24 * 60 * 60 * 1000) {
          rmSync(directory, { recursive: true, force: true });
        }
      } catch {
        // Leave it; it is checked again on the next start.
      }
    }
  }
}


export async function createDataSession(
  request: NodeJS.ReadableStream,
  filename: string,
  declaredLength?: number,
): Promise<RecordValue> {
  if (declaredLength != null && declaredLength > MAX_UPLOAD_BYTES) {
    throw new Error("The upload is larger than the 2 GB session limit.");
  }
  const id = randomUUID();
  const directory = join(SESSIONS_ROOT, id);
  await mkdir(directory, { recursive: true });
  const rawPath = join(directory, "source.json");
  let bytes = 0;
  const output = createWriteStream(rawPath, { flags: "wx" });
  try {
    for await (const chunk of request) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      bytes += buffer.length;
      if (bytes > MAX_UPLOAD_BYTES) {
        output.destroy(new Error("The upload is larger than the 2 GB session limit."));
        throw new Error("The upload is larger than the 2 GB session limit.");
      }
      if (!output.write(buffer)) await once(output, "drain");
    }
    output.end();
    await once(output, "finish");
    if (bytes === 0) throw new Error("The uploaded file is empty.");
    const scanned = await scanDataset(rawPath);
    if (scanned.counts.aircraft === 0)
      throw new Error('No "Aircraft" array was found in the uploaded JSON.');
    const session: Session = {
      id,
      directory,
      rawPath,
      filename: filename.trim() || "aircraft-data.json",
      bytes,
      importedAt: new Date().toISOString(),
      counts: scanned.counts,
      flights: scanned.flights,
      analytics: scanned.analytics,
      fftAudit: scanned.fftAudit,
      log: [
        `Imported ${filename || "aircraft-data.json"} (${(bytes / (1024 ** 3)).toFixed(2)} GB).`,
        `Read ${scanned.counts.aircraft} aircraft, ${scanned.counts.tests} tests, and ${scanned.counts.flights} flights.`,
        `FFT audit found ${scanned.fftAudit.findings.reduce((sum, item) => sum + item.count, 0)} data-quality flags; no FFT samples were changed.`,
      ],
      separatedTests: [],
    };
    sessions.set(id, session);
    await saveSession(session);
    return sessionResponse(session);
  } catch (error) {
    output.destroy();
    sessions.delete(id);
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}

export function getDataSession(id: string): RecordValue | null {
  const session = sessions.get(id);
  if (!session) return null;
  return sessionResponse(session);
}

export function getSessionAnalytics(id: string): Analytics | null {
  const session = sessions.get(id);
  if (!session) return null;
  return session.analytics;
}

export function getFftAudit(id: string): FftAudit | null {
  const session = sessions.get(id);
  if (!session) return null;
  return session.fftAudit;
}

export function getSessionFlights(
  id: string,
  filters: { search?: string; tailNumber?: string; condition?: string; page: number; limit: number },
): { items: FlightReading[]; page: number; limit: number; total: number } | null {
  const session = sessions.get(id);
  if (!session) return null;
  const needle = (filters.search ?? "").toLocaleLowerCase();
  const matched = session.flights.filter((flight) => {
    const matchesTail = !filters.tailNumber || flight.tailNumber === filters.tailNumber;
    const matchesCondition =
      !filters.condition ||
      flight.balanceData.some((reading) => reading.testCondition === filters.condition) ||
      flight.trackData.some((reading) => reading.TestCondition === filters.condition);
    const matchesSearch =
      !needle ||
      `${flight.tailNumber} ${flight.testNumber} ${flight.flightNumber} ${flight.started ?? ""}`
        .toLocaleLowerCase()
        .includes(needle);
    return matchesTail && matchesCondition && matchesSearch;
  });
  const start = (filters.page - 1) * filters.limit;
  return {
    items: matched.slice(start, start + filters.limit),
    page: filters.page,
    limit: filters.limit,
    total: matched.length,
  };
}

type OutputRecord = { path: string } | { group: string };

function testFirstDate(test: RecordValue): number {
  const values = asItems(test.Flights)
    .map((flight) => timeValue(asRecord(flight).Started))
    .filter(Number.isFinite);
  return values.length ? Math.min(...values) : timeValue(test.Started);
}

// Sets a test's Started/Ended to the earliest flight Started and latest flight Ended.
// The flight's original date value is copied exactly as written (no reformatting
// or time-zone conversion).
function recomputeTestRange(test: RecordValue): void {
  const flights = asItems(test.Flights).map(asRecord);
  let earliest: { time: number; value: unknown } | null = null;
  let latest: { time: number; value: unknown } | null = null;
  for (const flight of flights) {
    const start = timeValue(flight.Started);
    if (Number.isFinite(start) && (!earliest || start < earliest.time)) earliest = { time: start, value: flight.Started };
    const end = timeValue(flight.Ended);
    if (Number.isFinite(end) && (!latest || end > latest.time)) latest = { time: end, value: flight.Ended };
  }
  if (earliest) test.Started = earliest.value;
  if (latest) test.Ended = latest.value;
}

const DAY_MS = 24 * 60 * 60 * 1000;

function dayNumber(value: unknown): number {
  const key = dateKey(value);
  if (!key) return Number.NaN;
  return Date.UTC(Number(key.slice(0, 4)), Number(key.slice(5, 7)) - 1, Number(key.slice(8, 10))) / DAY_MS;
}

// First and last flight day of a test (calendar days), or null if no flight has a usable date.
function testDayRange(test: RecordValue): { first: number; last: number } | null {
  const flights = asItems(test.Flights).map(asRecord);
  const firsts = flights.map((flight) => dayNumber(flight.Started)).filter(Number.isFinite);
  const lasts = flights
    .map((flight) => {
      const ended = dayNumber(flight.Ended);
      return Number.isFinite(ended) ? ended : dayNumber(flight.Started);
    })
    .filter(Number.isFinite);
  if (!firsts.length || !lasts.length) return null;
  return { first: Math.min(...firsts), last: Math.max(...lasts) };
}

// Merges tests of one aircraft when the gap between the last flight of one test and the
// first flight of the next test is at most `gapDays` calendar days. Chains merge step by step.
function mergeTestsByGap(
  tests: RecordValue[],
  gapDays: number,
  tail: string,
  log: string[],
): RecordValue[] {
  const limit = Math.max(1, Math.floor(gapDays));
  const dated = tests
    .map((test, index) => ({ test, index, range: testDayRange(test) }))
    .filter((item): item is { test: RecordValue; index: number; range: { first: number; last: number } } => item.range !== null)
    .sort((a, b) => a.range.first - b.range.first);

  const absorbed = new Set<number>();
  let current: (typeof dated)[number] | null = null;
  let currentLast = 0;
  for (const item of dated) {
    if (current && item.range.first - currentLast <= limit) {
      const target = current.test;
      const gap = item.range.first - currentLast;
      log.push(
        `${tail}: merged test ${text(item.test.TestNumber, "?")} into test ${text(target.TestNumber, "?")} (${gap} day${gap === 1 ? "" : "s"} between last and first flight).`,
      );
      target.Flights = [...asItems(target.Flights), ...asItems(item.test.Flights)];
      const targetEnd = timeValue(target.Ended);
      const itemEnd = timeValue(item.test.Ended);
      if (Number.isFinite(itemEnd) && !(Number.isFinite(targetEnd) && targetEnd >= itemEnd)) {
        target.Ended = item.test.Ended;
      }
      absorbed.add(item.index);
      currentLast = Math.max(currentLast, item.range.last);
    } else {
      current = item;
      currentLast = item.range.last;
    }
  }
  return tests.filter((_, index) => !absorbed.has(index));
}

// Splits a test at every gap where the calendar-day difference between
// the previous flight's Ended date and the next flight's Started date
// is greater than or equal to gapDays.
//
// Flight records are preserved, including BalanceData, TrackData and FftData.
function splitTestsByGap(
  tests: RecordValue[],
  gapDays: number,
  tail: string,
  log: string[],
): RecordValue[] {
  const limit = Math.max(1, Math.floor(gapDays));

  // Track existing test numbers so new test numbers remain unique.
  const usedNumbers = new Set(
    tests
      .map((test) => text(test.TestNumber).trim())
      .filter(Boolean),
  );

  const numericNumbers = tests
    .map((test) => text(test.TestNumber).trim())
    .filter((value) => value !== '')
    .map(Number)
    .filter(
      (value) => Number.isInteger(value) && value >= 0,
    );

  let nextNumericNumber = numericNumbers.length
    ? Math.max(...numericNumbers) + 1
    : 1;

  let generatedSuffix = 1;

  const makeUniqueTestNumber = (
    originalValue: unknown,
  ): string | number => {
    const original = text(originalValue).trim();
    const wasNumber = typeof originalValue === 'number' || originalValue instanceof RawNumber;

    const numericOriginal =
      original !== '' &&
      Number.isInteger(Number(original)) &&
      Number(original) >= 0;

    if (numericOriginal || original === '') {
      while (usedNumbers.has(String(nextNumericNumber))) {
        nextNumericNumber += 1;
      }

      const result = nextNumericNumber++;
      usedNumbers.add(String(result));

      return wasNumber ? result : String(result);
    }

    let candidate = '';

    do {
      candidate = `${original || 'test'}-split-${generatedSuffix++}`;
    } while (usedNumbers.has(candidate));

    usedNumbers.add(candidate);

    return candidate;
  };

  const result: RecordValue[] = [];

  for (const test of tests) {
    const flights = asItems(test.Flights);

    // A test with fewer than two flights cannot be split.
    if (flights.length < 2) {
      result.push(test);
      continue;
    }

    const chunks: unknown[][] = [];
    let currentChunk: unknown[] = [];
    let previousFlight: RecordValue | null = null;

    for (const flightValue of flights) {
      const flight = asRecord(flightValue);

      if (previousFlight) {
        // Prefer the previous flight's end date.
        // If it is missing, fall back to its start date.
        const endedDay = dayNumber(previousFlight.Ended);

        const previousEnd = Number.isFinite(endedDay)
          ? endedDay
          : dayNumber(previousFlight.Started);

        const nextStart = dayNumber(flight.Started);

        const gap = nextStart - previousEnd;

        // The threshold is inclusive: gap >= limit triggers a split.
        if (Number.isFinite(gap) && gap >= limit) {
          chunks.push(currentChunk);
          currentChunk = [];

          log.push(
            `${tail}: split test ${text(test.TestNumber, '?')} ` +
            `before flight ${text(flight.FlightNumber, '—')} ` +
            `(${gap} calendar days from the previous flight's end; ` +
            `threshold ${limit}).`,
          );
        }
      }

      // Keep the original flight object and all its nested data.
      currentChunk.push(flightValue);
      previousFlight = flight;
    }

    if (currentChunk.length) {
      chunks.push(currentChunk);
    }

    // If no gap qualified, preserve the original test.
    if (chunks.length === 1) {
      result.push(test);
      continue;
    }

    chunks.forEach((chunk, index) => {
      // Copy the test metadata and replace only its Flights array.
      const splitTest: RecordValue = {
        ...test,
        Flights: chunk,
      };

      // The first part keeps the original number.
      // Additional parts receive unique test numbers.
      if (index > 0) {
        splitTest.TestNumber = makeUniqueTestNumber(
          test.TestNumber,
        );

        log.push(
          `${tail}: created test ${text(splitTest.TestNumber, '?')} ` +
          `from test ${text(test.TestNumber, '?')} ` +
          `with ${chunk.length} flight(s).`,
        );
      }

      // Recalculate the date range for each resulting test.
      recomputeTestRange(splitTest);

      result.push(splitTest);
    });
  }

  return result;
}

const SMALL_AMP_THRESHOLD = 0.0005;

function normKey(value: unknown): string {
  return String(value ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

// Removes a flight's near-zero balance measurements (|Amplitude| <= threshold) and every
// reading linked to the same Part + TestCondition: TrackData, FftData, and the matching
// predicted values and adjustments inside SolveResults. Returns the removed part names.
function removeSmallAmplitudeFromFlight(flight: RecordValue, threshold: number): string[] {
  const triggers = new Set<string>();
  const removedParts = new Set<string>();
  const keptBalance: RecordValue[] = [];
  for (const entry of asItems(flight.BalanceData).map(asRecord)) {
    const amplitude = numberOrNull(entry.Amplitude);
    if (amplitude != null && Math.abs(amplitude) <= threshold) {
      triggers.add(`${normKey(entry.Part)}|${normKey(entry.TestCondition)}`);
      removedParts.add(text(entry.Part));
    } else {
      keptBalance.push(entry);
    }
  }
  if (!triggers.size) return [];
  flight.BalanceData = keptBalance;
  const matches = (item: RecordValue) => triggers.has(`${normKey(item.Part)}|${normKey(item.TestCondition)}`);
  flight.TrackData = asItems(flight.TrackData).map(asRecord).filter((item) => !matches(item));
  flight.FftData = asItems(flight.FftData).map(asRecord).filter((item) => !matches(item));
  const triggerParts = new Set([...triggers].map((key) => key.split("|")[0]));
  flight.SolveResults = asItems(flight.SolveResults).map(asRecord).map((solve) => {
    solve.PredictedBalance = asItems(solve.PredictedBalance).map(asRecord).filter((item) => !matches(item));
    solve.PredictedTrack = asItems(solve.PredictedTrack).map(asRecord).filter((item) => !matches(item));
    solve.Adjustments = asItems(solve.Adjustments).map(asRecord).map((adjustment) => {
      adjustment.Parts = asItems(adjustment.Parts)
        .map(asRecord)
        .filter((item) => !triggerParts.has(normKey(item.Part)));
      return adjustment;
    });
    return solve;
  });
  return [...removedParts].sort();
}

// Qa (track & balance quality) setup. CH-53 and H145/BK117 use their documented limits.
// Any other aircraft type falls back to a structure read from that aircraft's own data
// (whichever test conditions and part/axis combinations actually appear) with generic
// default limits, so Qa can still be computed, approximately, for unlisted aircraft types.
const QA_DEFAULT_FACTOR = 10;
const QA_CH53_CONDS = ["Bodenlauf", "Hovern OGE", "90 Knoten", "110 Knoten", "130 Knoten"];
const QA_CH53_COLS: Array<[string, string]> = [["Haupt", "Lateral"], ["Haupt", "Vertikal"], ["Heck", "Radial"], ["Heck", "Axial"]];
const QA_H145_CONDS = ["Ground", "Hover (IGE)", "80 KIAS", "120 KIAS", "VH"];
const QA_H145_COLS: Array<[string, string]> = [["Main", "Lateral"], ["Main", "Vertical"], ["Tail", "Radial"], ["Cabin", "Vert Cabi"]];
const QA_LATERAL_CHANGE_DAY = Date.UTC(2023, 6, 20) / DAY_MS;

type QaFamily = "CH53" | "H145" | "GENERIC";
type QaConfig = {
  family: QaFamily;
  // Within the H145 family: BK117 (D2/D3), H145-LUH and H145 have different Tail/Cabin limits.
  model?: "BK117" | "H145LUH" | "H145";
  conds: string[];
  cols: Array<[string, string]>;
  rotors: string[];
  trackPart: string;
  trackLimit: number;
};

function qaFamily(aircraftType: unknown): QaFamily {
  const key = normKey(aircraftType);
  if (key.includes("ch53")) return "CH53";
  if (key.includes("h145") || key.includes("bk117")) return "H145";
  return "GENERIC";
}

// For an unlisted aircraft type: read which test conditions and Part/Axis balance
// combinations actually appear in this aircraft's own tests, and use the most common
// TrackData Part as the track rotor. Generic limits (0.2 balance, ~2 in / 50.8 mm track)
// are then applied uniformly; this is an approximation, not a documented limit table.
function buildQaConfig(aircraftType: unknown, trackUnits: unknown, tests: RecordValue[]): QaConfig {
  const family = qaFamily(aircraftType);
  const mm = !trackUnits || normKey(trackUnits).includes("mm");
  if (family === "CH53") {
    return { family, conds: QA_CH53_CONDS, cols: QA_CH53_COLS, rotors: ["Haupt", "Heck"], trackPart: "Haupt", trackLimit: mm ? 50.8 : 2.0 };
  }
  if (family === "H145") {
    const typeKey = normKey(aircraftType);
    const model = typeKey.includes("bk117") ? "BK117" : typeKey.includes("luh") ? "H145LUH" : "H145";
    return { family, model, conds: QA_H145_CONDS, cols: QA_H145_COLS, rotors: ["Main", "Tail", "Cabin"], trackPart: "Main", trackLimit: mm ? 40.0 : 40.0 / 25.4 };
  }
  const conds: string[] = [];
  const cols: Array<[string, string]> = [];
  const colKeys = new Set<string>();
  const trackPartCounts = new Map<string, number>();
  const addCond = (value: unknown) => {
    const name = text(value);
    if (name && !conds.some((cond) => normKey(cond) === normKey(name))) conds.push(name);
  };
  for (const test of tests) {
    for (const flight of asItems(test.Flights).map(asRecord)) {
      for (const entry of asItems(flight.BalanceData).map(asRecord)) {
        addCond(entry.TestCondition);
        const part = text(entry.Part);
        const axis = text(entry.Axis);
        const key = `${normKey(part)}|${normKey(axis)}`;
        if (part && axis && !colKeys.has(key)) {
          colKeys.add(key);
          cols.push([part, axis]);
        }
      }
      for (const entry of asItems(flight.TrackData).map(asRecord)) {
        addCond(entry.TestCondition);
        const part = text(entry.Part);
        if (part) trackPartCounts.set(part, (trackPartCounts.get(part) ?? 0) + 1);
      }
    }
  }
  const trackPart = [...trackPartCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
  const rotors: string[] = [];
  for (const [rotor] of cols) if (!rotors.some((item) => normKey(item) === normKey(rotor))) rotors.push(rotor);
  return { family: "GENERIC", conds, cols, rotors, trackPart, trackLimit: mm ? 50.8 : 2.0 };
}

function qaConditionKey(cfg: QaConfig, cond: unknown): string {
  const key = normKey(cond);
  if (key === "parallel") {
    if (cfg.family === "H145") return normKey("Ground");
    if (cfg.family === "CH53") return normKey("Bodenlauf");
  }
  return key;
}

function qaBalanceLimit(cfg: QaConfig, rotor: string, axis: string, cond: string, flightDay: number): number | null {
  if (cfg.family === "CH53") {
    if (normKey(axis) === "lateral") return Number.isFinite(flightDay) && flightDay < QA_LATERAL_CHANGE_DAY ? 0.3 : 0.25;
    return 0.2;
  }
  if (cfg.family === "H145") {
    // cond is already a Qa key: Bodenlauf/Ground/Parallel all arrive as "ground".
    const base: Record<string, number> = { ground: 0.4, hoverige: 0.1, "80kias": 0.15, "120kias": 0.15, vh: 0.15 };
    const part = normKey(rotor);
    // BK117 D2/D3 and H145-LUH: Tail Radial has a limit (0.2) only in
    // Bodenlauf/Ground/Parallel, none in other conditions.
    if ((cfg.model === "BK117" || cfg.model === "H145LUH") && part === "tail") {
      return normKey(cond) === "ground" ? 0.2 : null;
    }
    if (cfg.model === "BK117") {
      // BK117 D2/D3: Tail Radial has a limit (0.2) only on the ground, none in other
      // conditions. Cabin (Vert Cabi) uses the same limits as Main.
      if (part === "tail") return normKey(cond) === "ground" ? 0.2 : null;
      return base[normKey(cond)] ?? 0.2;
    }
    // H145 (incl. LUH): Cabin has no limits in any condition; H145 Tail 0.2 on the ground, else as Main.
    if (part === "cabin") return null;
    if (part === "tail" && normKey(cond) === "ground") return 0.2;
    return base[normKey(cond)] ?? 0.2;
  }
  return 0.2;
}

// Qa per rotor part for one flight: the average, over every (condition x part/axis) term,
// of value / limit, with a missing measurement counted as 10x its limit. Returns null when
// this aircraft's Qa structure could not be determined (no usable conditions or columns).
function computeFlightRotorQa(flight: RecordValue, cfg: QaConfig, flightDay: number): Map<string, number> | null {
  if (!cfg.conds.length || !cfg.cols.length) return null;
  const track = new Map<string, number>();
  for (const entry of asItems(flight.TrackData).map(asRecord)) {
    if (normKey(entry.Part) === normKey(cfg.trackPart)) {
      const value = numberOrNull(entry.TrackSplit);
      if (value != null) track.set(qaConditionKey(cfg, entry.TestCondition), Math.abs(value));
    }
  }
  const balance = new Map<string, number>();
  for (const entry of asItems(flight.BalanceData).map(asRecord)) {
    const value = numberOrNull(entry.Amplitude);
    if (value != null) {
      balance.set(`${qaConditionKey(cfg, entry.TestCondition)}|${normKey(entry.Part)}|${normKey(entry.Axis)}`, Math.abs(value));
    }
  }
  const terms: Array<{ rotor: string; ratio: number }> = [];
  for (const cond of cfg.conds) {
    const key = qaConditionKey(cfg, cond);
    const trackValue = track.get(key);
    terms.push({ rotor: cfg.trackPart, ratio: trackValue == null ? QA_DEFAULT_FACTOR : trackValue / cfg.trackLimit });
    for (const [rotor, axis] of cfg.cols) {
      const value = balance.get(`${key}|${normKey(rotor)}|${normKey(axis)}`);
      const limit = qaBalanceLimit(cfg, rotor, axis, cond, flightDay);
      if (limit == null) continue; // no limit for this measurement: not part of Qa
      terms.push({ rotor, ratio: value == null ? QA_DEFAULT_FACTOR : value / limit });
    }
  }
  const rotorQa = new Map<string, number>();
  for (const rotor of cfg.rotors) {
    const ratios = terms.filter((term) => normKey(term.rotor) === normKey(rotor)).map((term) => term.ratio);
    if (ratios.length) rotorQa.set(rotor, ratios.reduce((sum, value) => sum + value, 0) / ratios.length);
  }
  return rotorQa;
}

// ---------------------------------------------------------------------------
// Per-rotor statistics ("Rotor statistics" menu). Works for any aircraft type:
// rotors are the Part names found in BalanceData/TrackData ("Cabin" excluded),
// limits and required conditions come from the same Qa configuration as above.
// ---------------------------------------------------------------------------

type RotorFlightData = {
  hasGround: boolean;
  hasOther: boolean;
  // `${conditionKey}|${axisKey}` -> |Amplitude|, with the condition and axis as written.
  balance: Map<string, { condition: string; axis: string; value: number }>;
  // conditionKey -> |TrackSplit|, with the condition as written.
  track: Map<string, { condition: string; value: number }>;
};

type FirstLastAccumulator = {
  // key -> label parts and the values of the first / last qualifying flight per test.
  rows: Map<string, { condition: string; measurement: string; first: number[]; last: number[] }>;
};

type RotorAccumulator = {
  rotor: string;
  tests: number;
  flights: number;
  groundOnlyTests: number;
  groundOnlyFlights: number;
  otherConditionTests: number;
  otherConditionFlights: number;
  limitsKnown: boolean;
  lastFlightWithinLimitsTests: number;
  anyFlightWithinLimitsTests: number;
  testsWithTwoGroundOnlyFlights: number;
  testsWithTwoOtherConditionFlights: number;
  ground: FirstLastAccumulator;
  other: FirstLastAccumulator;
};

// Dataset-wide (all rotors together) other-condition totals.
type OtherConditionTotals = {
  testsWithTwoOtherConditionFlights: number;
  otherConditionFlightsInThoseTests: number;
};


function isGroundCondition(cfg: QaConfig, condition: unknown): boolean {
  return GROUND_CONDITION_KEYS.has(normKey(condition)) || GROUND_CONDITION_KEYS.has(qaConditionKey(cfg, condition));
}

// Collects, per rotor, what one flight contains for that rotor.
function rotorDataForFlight(flight: RecordValue, cfg: QaConfig): Map<string, RotorFlightData> {
  const result = new Map<string, RotorFlightData>();
  const forRotor = (part: unknown): RotorFlightData | null => {
    const rotor = text(part).trim();
    if (!rotor) return null;
    let data = result.get(rotor);
    if (!data) {
      data = { hasGround: false, hasOther: false, balance: new Map(), track: new Map() };
      result.set(rotor, data);
    }
    return data;
  };
  const markCondition = (data: RotorFlightData, condition: unknown) => {
    if (isGroundCondition(cfg, condition)) data.hasGround = true;
    else data.hasOther = true;
  };
  for (const entry of asItems(flight.BalanceData).map(asRecord)) {
    const data = forRotor(entry.Part);
    if (!data) continue;
    markCondition(data, entry.TestCondition);
    const value = numberOrNull(entry.Amplitude);
    if (value != null) {
      const axis = text(entry.Axis, "Unknown");
      data.balance.set(`${qaConditionKey(cfg, entry.TestCondition)}|${normKey(axis)}`, {
        condition: text(entry.TestCondition, "Unknown"),
        axis,
        value: Math.abs(value),
      });
    }
  }
  for (const entry of asItems(flight.TrackData).map(asRecord)) {
    const data = forRotor(entry.Part);
    if (!data) continue;
    markCondition(data, entry.TestCondition);
    const value = numberOrNull(entry.TrackSplit);
    if (value != null) {
      data.track.set(qaConditionKey(cfg, entry.TestCondition), {
        condition: text(entry.TestCondition, "Unknown"),
        value: Math.abs(value),
      });
    }
  }
  return result;
}

// True when this rotor has every required condition in this flight and every
// balance (and, for the track rotor, track) value is at or below its Qa limit.
// Returns null when no limits are defined for this rotor on this aircraft type.
function rotorWithinLimits(rotor: string, data: RotorFlightData, cfg: QaConfig, flightDay: number): boolean | null {
  const axes = cfg.cols.filter(([part]) => normKey(part) === normKey(rotor)).map(([, axis]) => axis);
  const needsTrack = normKey(cfg.trackPart) !== "" && normKey(cfg.trackPart) === normKey(rotor);
  if (!cfg.conds.length || (!axes.length && !needsTrack)) return null;
  // A rotor with no limit in any condition (e.g. H145 Cabin) has no "within limits".
  let anyLimit = needsTrack;
  for (const cond of cfg.conds) {
    const key = qaConditionKey(cfg, cond);
    for (const axis of axes) {
      const reading = data.balance.get(`${key}|${normKey(axis)}`);
      const limit = qaBalanceLimit(cfg, rotor, axis, cond, flightDay);
      if (limit == null) continue; // no limit: this measurement is not required
      anyLimit = true;
      if (!reading || reading.value > limit) return false;
    }
    if (needsTrack) {
      const reading = data.track.get(key);
      if (!reading || reading.value > cfg.trackLimit) return false;
    }
  }
  return anyLimit ? true : null;
}

const GROUND_LABEL = "Bodenlauf/Ground";

// Balance and track values of one rotor in one flight, for either the ground
// condition only or every condition other than ground. Ground values are pooled
// under one "Bodenlauf/Ground" label; other conditions keep their own name.
function conditionMeasurements(
  data: RotorFlightData,
  cfg: QaConfig,
  ground: boolean,
): Array<{ key: string; condition: string; measurement: string; value: number }> {
  const values: Array<{ key: string; condition: string; measurement: string; value: number }> = [];
  const conditionLabel = (condition: string) => (ground ? GROUND_LABEL : condition);
  const conditionKey = (condition: string) => (ground ? "ground" : qaConditionKey(cfg, condition));
  for (const reading of data.balance.values()) {
    if (isGroundCondition(cfg, reading.condition) !== ground) continue;
    const measurement = `Balance ${reading.axis}`;
    values.push({ key: `${conditionKey(reading.condition)}|${normKey(measurement)}`, condition: conditionLabel(reading.condition), measurement, value: reading.value });
  }
  for (const reading of data.track.values()) {
    if (isGroundCondition(cfg, reading.condition) !== ground) continue;
    values.push({ key: `${conditionKey(reading.condition)}|tracksplit`, condition: conditionLabel(reading.condition), measurement: "Track split", value: reading.value });
  }
  return values;
}

// Adds the first and the last qualifying flight of one test to the accumulator.
// For other-condition flights, the Bodenlauf/Ground values of those same flights are
// included too (pooled under one "Bodenlauf/Ground" row), next to each other condition.
function addFirstLast(target: FirstLastAccumulator, flights: RotorFlightData[], cfg: QaConfig, ground: boolean): void {
  const add = (data: RotorFlightData, which: "first" | "last") => {
    const seen = new Set<string>();
    const items = ground
      ? conditionMeasurements(data, cfg, true)
      : [...conditionMeasurements(data, cfg, true), ...conditionMeasurements(data, cfg, false)];
    for (const item of items) {
      // One value per measurement per flight (the first one found).
      if (seen.has(item.key)) continue;
      seen.add(item.key);
      let row = target.rows.get(item.key);
      if (!row) {
        row = { condition: item.condition, measurement: item.measurement, first: [], last: [] };
        target.rows.set(item.key, row);
      }
      row[which].push(item.value);
    }
  };
  add(flights[0], "first");
  add(flights[flights.length - 1], "last");
}

function addTestToRotorStats(
  test: RecordValue,
  cfg: QaConfig,
  stats: Map<string, RotorAccumulator>,
  totals: OtherConditionTotals,
): void {
  type PerTest = {
    flights: number;
    groundOnly: RotorFlightData[];
    other: RotorFlightData[];
    lastWithData: { data: RotorFlightData; day: number } | null;
    anyWithin: boolean;
  };
  const perTest = new Map<string, PerTest>();
  // Flights of this test with data in a condition other than ground, for any rotor.
  let otherConditionFlights = 0;
  for (const flight of asItems(test.Flights).map(asRecord)) {
    const day = dayNumber(flight.Started);
    let flightHasOther = false;
    for (const [rotor, data] of rotorDataForFlight(flight, cfg)) {
      let item = perTest.get(rotor);
      if (!item) {
        item = { flights: 0, groundOnly: [], other: [], lastWithData: null, anyWithin: false };
        perTest.set(rotor, item);
      }
      item.flights += 1;
      if (data.hasGround && !data.hasOther) item.groundOnly.push(data);
      if (data.hasOther) {
        item.other.push(data);
        flightHasOther = true;
      }
      item.lastWithData = { data, day };
      if (rotorWithinLimits(rotor, data, cfg, day) === true) item.anyWithin = true;
    }
    if (flightHasOther) otherConditionFlights += 1;
  }
  if (otherConditionFlights >= 2) {
    totals.testsWithTwoOtherConditionFlights += 1;
    totals.otherConditionFlightsInThoseTests += otherConditionFlights;
  }
  for (const [rotor, item] of perTest) {
    let acc = stats.get(rotor);
    if (!acc) {
      acc = {
        rotor,
        tests: 0,
        flights: 0,
        groundOnlyTests: 0,
        groundOnlyFlights: 0,
        otherConditionTests: 0,
        otherConditionFlights: 0,
        limitsKnown: false,
        lastFlightWithinLimitsTests: 0,
        anyFlightWithinLimitsTests: 0,
        testsWithTwoGroundOnlyFlights: 0,
        testsWithTwoOtherConditionFlights: 0,
        ground: { rows: new Map() },
        other: { rows: new Map() },
      };
      stats.set(rotor, acc);
    }
    acc.tests += 1;
    acc.flights += item.flights;
    acc.groundOnlyFlights += item.groundOnly.length;
    if (item.groundOnly.length) acc.groundOnlyTests += 1;
    acc.otherConditionFlights += item.other.length;
    if (item.other.length) acc.otherConditionTests += 1;
    if (item.lastWithData) {
      const lastOk = rotorWithinLimits(rotor, item.lastWithData.data, cfg, item.lastWithData.day);
      if (lastOk != null) acc.limitsKnown = true;
      if (lastOk === true) acc.lastFlightWithinLimitsTests += 1;
    }
    if (item.anyWithin) acc.anyFlightWithinLimitsTests += 1;
    if (item.groundOnly.length >= 2) {
      acc.testsWithTwoGroundOnlyFlights += 1;
      addFirstLast(acc.ground, item.groundOnly, cfg, true);
    }
    if (item.other.length >= 2) {
      acc.testsWithTwoOtherConditionFlights += 1;
      addFirstLast(acc.other, item.other, cfg, false);
    }
  }
}

// Mean and sample standard deviation (n - 1); sd is null for fewer than 2 values.
function summarize(values: number[] | undefined): SummaryStat {
  const list = values ?? [];
  const n = list.length;
  if (!n) return { n, mean: null, sd: null };
  const mean = list.reduce((sum, value) => sum + value, 0) / n;
  if (n < 2) return { n, mean, sd: null };
  const variance = list.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (n - 1);
  return { n, mean, sd: Math.sqrt(variance) };
}

function finishFirstLast(target: FirstLastAccumulator, cfg: QaConfig | null, rotor: string): ConditionMeasurementStats[] {
  // Conditions in their usual test order (when known), then by name; balance before track.
  const conditionRank = (condition: string) => {
    if (condition === GROUND_LABEL) return -1;
    const index = cfg ? cfg.conds.findIndex((cond) => qaConditionKey(cfg, cond) === qaConditionKey(cfg, condition)) : -1;
    return index < 0 ? Number.MAX_SAFE_INTEGER : index;
  };
  return [...target.rows.values()]
    .sort((a, b) =>
      conditionRank(a.condition) - conditionRank(b.condition) ||
      a.condition.localeCompare(b.condition) ||
      Number(a.measurement.startsWith("Track")) - Number(b.measurement.startsWith("Track")) ||
      a.measurement.localeCompare(b.measurement))
    .map((row) => ({
      condition: row.condition,
      measurement: row.measurement,
      // Current limit (no flight date: the newest CH-53 lateral limit applies).
      limit: !cfg
        ? null
        : row.measurement.startsWith("Balance ")
          ? qaBalanceLimit(
              cfg,
              rotor,
              row.measurement.slice("Balance ".length),
              row.condition === GROUND_LABEL ? (cfg.family === "H145" ? "ground" : "bodenlauf") : qaConditionKey(cfg, row.condition),
              Number.NaN,
            )
          : cfg.trackLimit,
      first: summarize(row.first),
      last: summarize(row.last),
    }));
}

function finishRotorStats(stats: Map<string, RotorAccumulator>, cfg: QaConfig | null): RotorStats[] {
  const ratio = (a: number, b: number) => (b > 0 ? a / b : 0);
  // Known rotors in their usual order (Main, Tail, Cabin / Haupt, Heck), then by name.
  const rank = (rotor: string) => {
    const index = cfg ? cfg.rotors.findIndex((name) => normKey(name) === normKey(rotor)) : -1;
    return index < 0 ? Number.MAX_SAFE_INTEGER : index;
  };
  return [...stats.values()]
    .sort((a, b) => rank(a.rotor) - rank(b.rotor) || a.rotor.localeCompare(b.rotor))
    .map((acc) => ({
      rotor: acc.rotor,
      tests: acc.tests,
      flights: acc.flights,
      avgFlightsPerTest: ratio(acc.flights, acc.tests),
      groundOnlyTests: acc.groundOnlyTests,
      groundOnlyFlights: acc.groundOnlyFlights,
      avgGroundOnlyFlightsPerTest: ratio(acc.groundOnlyFlights, acc.groundOnlyTests),
      otherConditionTests: acc.otherConditionTests,
      otherConditionFlights: acc.otherConditionFlights,
      avgOtherConditionFlightsPerTest: ratio(acc.otherConditionFlights, acc.otherConditionTests),
      limitsKnown: acc.limitsKnown,
      lastFlightWithinLimitsTests: acc.lastFlightWithinLimitsTests,
      anyFlightWithinLimitsTests: acc.anyFlightWithinLimitsTests,
      testsWithTwoGroundOnlyFlights: acc.testsWithTwoGroundOnlyFlights,
      groundFirstLast: finishFirstLast(acc.ground, cfg, acc.rotor).map(({ measurement, first, last }) => ({ measurement, first, last })),
      testsWithTwoOtherConditionFlights: acc.testsWithTwoOtherConditionFlights,
      otherFirstLast: finishFirstLast(acc.other, cfg, acc.rotor),
    }));
}

// Deletes an entire test when any rotor's Qa gets worse from one flight to the next flight
// within that same test (comparing flights in their stored order, not sorted by date).
function removeTestsWithWorseningQa(
  tests: RecordValue[],
  cfg: QaConfig,
  tail: string,
  log: string[],
): RecordValue[] {
  return tests.filter((test) => {
    let previous: Map<string, number> | null = null;
    let reason = "";
    for (const flight of asItems(test.Flights).map(asRecord)) {
      const current = computeFlightRotorQa(flight, cfg, dayNumber(flight.Started));
      if (previous && current) {
        for (const [rotor, newQa] of current) {
          const oldQa = previous.get(rotor);
          if (oldQa != null && newQa > oldQa && !reason) {
            reason = `${rotor} Qa increased (${oldQa.toFixed(4)} -> ${newQa.toFixed(4)})`;
          }
        }
      }
      if (current) previous = current;
    }
    if (reason) {
      log.push(`${tail}: removed test ${text(test.TestNumber, "?")} (${reason}).`);
      return false;
    }
    return true;
  });
}

// Keeps a test only if at least one of its flights has data for `rotor` in every
// Qa condition, with every balance amplitude (and, for the track rotor, every
// track split) at or under its limit. Measurements without a limit are not
// required. Every other test is removed.
function keepTestsWithRotorInLimits(
  tests: RecordValue[],
  cfg: QaConfig,
  rotor: string,
  label: string,
  tail: string,
  log: string[],
): RecordValue[] {
  return tests.filter((test) => {
    const passes = rotor !== "" && asItems(test.Flights).map(asRecord).some((flight) => {
      const data = [...rotorDataForFlight(flight, cfg).entries()].find(([part]) => normKey(part) === normKey(rotor))?.[1];
      if (!data) return false;
      return rotorWithinLimits(rotor, data, cfg, dayNumber(flight.Started)) === true;
    });
    if (!passes) {
      log.push(`${tail}: removed test ${text(test.TestNumber, "?")} (no flight with ${rotor || label} ${label === "Main" ? "balance and track" : "balance"} within limits in all conditions).`);
    }
    return passes;
  });
}

// Main rotor: the track rotor (Main / Haupt).
function keepTestswithMaininLIMITS(tests: RecordValue[], cfg: QaConfig, tail: string, log: string[]): RecordValue[] {
  return keepTestsWithRotorInLimits(tests, cfg, cfg.trackPart, "Main", tail, log);
}

// True when this flight has a Tail balance reading in every Qa condition for every
// Tail axis (H145/BK117: Radial, so 5 readings; CH-53: Radial and Axial, so 10), and
// every reading is at or under its limit. A reading whose condition has no limit
// (BK117 / H145-LUH Tail outside Ground) must still be there, but any value passes.
function tailFlightWithinLimits(rotor: string, data: RotorFlightData, cfg: QaConfig, flightDay: number): boolean {
  const axes = cfg.cols.filter(([part]) => normKey(part) === normKey(rotor)).map(([, axis]) => axis);
  if (!cfg.conds.length || !axes.length) return false;
  for (const cond of cfg.conds) {
    const key = qaConditionKey(cfg, cond);
    for (const axis of axes) {
      const reading = data.balance.get(`${key}|${normKey(axis)}`);
      if (!reading) return false;
      const limit = qaBalanceLimit(cfg, rotor, axis, cond, flightDay);
      if (limit != null && reading.value > limit) return false;
    }
  }
  return true;
}

// Tail rotor (Tail / Heck): keeps a test only if at least one flight passes
// tailFlightWithinLimits. Track is not checked (no Tail track data or limit).
function keepTestswithTailinLIMITS(tests: RecordValue[], cfg: QaConfig, tail: string, log: string[]): RecordValue[] {
  const tailRotor = cfg.rotors.find((rotor) => ["tail", "heck"].includes(normKey(rotor))) ?? "";
  return tests.filter((test) => {
    const passes = tailRotor !== "" && asItems(test.Flights).map(asRecord).some((flight) => {
      const data = [...rotorDataForFlight(flight, cfg).entries()].find(([part]) => normKey(part) === normKey(tailRotor))?.[1];
      return data ? tailFlightWithinLimits(tailRotor, data, cfg, dayNumber(flight.Started)) : false;
    });
    if (!passes) {
      log.push(`${tail}: removed test ${text(test.TestNumber, "?")} (no flight with ${tailRotor || "Tail"} balance in all conditions within limits).`);
    }
    return passes;
  });
}

// Cabin (vert cabi): same rule as the TAIL. A Cabin reading is required in every condition, each at or under its limit where one is defined.
function keepTestswithCabininLIMITS(tests: RecordValue[], cfg: QaConfig, tail: string, log: string[]): RecordValue[] {
  const cabinRotor = cfg.rotors.find((rotor) => normKey(rotor) === "cabin") ?? "";
  return tests.filter((test) => {
    const passes = cabinRotor !== "" && asItems(test.Flights).map(asRecord).some((flight) => {
      const data = [...rotorDataForFlight(flight, cfg).entries()].find(([part]) => normKey(part) === normKey(cabinRotor))?.[1];
      return data ? tailFlightWithinLimits(cabinRotor, data, cfg, dayNumber(flight.Started)) : false;
    });
    if (!passes) {
      log.push(`${tail}: removed test ${text(test.TestNumber, "?")} (no flight with Cabin balance in all conditions within limits).`);
    }
    return passes;
  });
}  

// Cleanup order (fixed, whatever order the boxes are ticked in):
//   1. Remove empty flights
//   2. Keep tests with Main / Tail / Cabin within limits (in that order)
//   3. Remove small amplitude
//   4. Merge by days, then split by days
//   5. Remove worsening Qa
//   -- the steps above run in applyEarlyAircraftRules --
//   6. Remove junk aircraft
//   7. Merge known tail variants
//   8. Apply date corrections, remove targeted tests, merge evidence-based chains
//   -- these last three run in applyLateAircraftRules, on the merged record --
function applyEarlyAircraftRules(
  aircraft: RecordValue,
  options: CleanupOptions,
  log: string[],
  aircraftType: unknown,
  trackUnits: unknown,
): RecordValue {
  const tail = text(aircraft.TailNumber);
  if (options.removeEmptyFlights) {
    // A flight is "empty" when it has neither BalanceData nor TrackData.
    // FftData is ignored: a flight with only FFT captures is still removed.
    // Missing, null, [], {} and "" all count as empty.
    const isEmptyField = (value: unknown): boolean =>
      value == null ||
      (typeof value === "string" && value.length === 0) ||
      (Array.isArray(value) && value.length === 0) ||
      (typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 0);
    for (const testValue of asItems(aircraft.Tests)) {
      const test = asRecord(testValue);
      const flights = asItems(test.Flights);
      const kept = flights.filter((flightValue) => {
        const flight = asRecord(flightValue);
        if (isEmptyField(flight.BalanceData) && isEmptyField(flight.TrackData)) {
          log.push(`${tail}: removed empty flight ${text(flight.FlightNumber, "—")} (no BalanceData/TrackData).`);
          return false;
        }
        return true;
      });
      test.Flights = kept;
      // If the first flight was removed, the test starts when the new first flight
      // starts; if the last flight was removed, it ends when the new last flight ends.
      // The flight's date text is copied exactly as written. Removing only middle
      // flights (or every flight) leaves the test's dates unchanged.
      if (kept.length && flights.length) {
        if (kept[0] !== flights[0]) test.Started = asRecord(kept[0]).Started;
        if (kept[kept.length - 1] !== flights[flights.length - 1]) {
          test.Ended = asRecord(kept[kept.length - 1]).Ended;
        }
      }
    }
  }

  let tests = asItems(aircraft.Tests).map(asRecord);
  if (options.keepTestswithMaininLIMITS) {
    const qaConfig = buildQaConfig(aircraftType, trackUnits, tests);
    tests = keepTestswithMaininLIMITS(tests, qaConfig, tail, log);
  }
  if (options.keepTestswithTailinLIMITS) {
    const qaConfig = buildQaConfig(aircraftType, trackUnits, tests);
    tests = keepTestswithTailinLIMITS(tests, qaConfig, tail, log);
  }
  if (options.keepTestswithCabininLIMITS) {
    const qaConfig = buildQaConfig(aircraftType, trackUnits, tests);
    tests = keepTestswithCabininLIMITS(tests, qaConfig, tail, log);
  }
  if (options.removeSmallAmplitude) {
    const smallAmpParts = new Set<string>();
    for (const test of tests) {
      for (const flight of asItems(test.Flights).map(asRecord)) {
        for (const part of removeSmallAmplitudeFromFlight(flight, SMALL_AMP_THRESHOLD)) smallAmpParts.add(part);
      }
    }
    if (smallAmpParts.size)
      log.push(`${tail}: removed near-zero balance measurements (<= ${SMALL_AMP_THRESHOLD} ips) and linked readings for ${[...smallAmpParts].join(", ")}.`);
  }
  if (options.mergeByDays) tests = mergeTestsByGap(tests, options.mergeGapDays, tail, log);
  if (options.splitByDays) tests = splitTestsByGap(tests, options.splitGapDays, tail, log);
  if (options.removeWorseningQa) {
    const qaConfig = buildQaConfig(aircraftType, trackUnits, tests);
    tests = removeTestsWithWorseningQa(tests, qaConfig, tail, log);
  }
  aircraft.Tests = tests;
  return aircraft;
}

// Runs after junk removal and tail-variant merging, so for a merged aircraft it
// sees the combined record (under the keeper's tail number, e.g. "85+03").
function applyLateAircraftRules(
  aircraft: RecordValue,
  options: CleanupOptions,
  log: string[],
  separatedTests: unknown[],
): RecordValue {
  const tail = text(aircraft.TailNumber);
  let tests = asItems(aircraft.Tests).map(asRecord);
  if (options.applyDateCorrections && tail === "84+24") {
    const donorIndex = tests.findIndex((test) => dateKey(test.Started) === "2021-04-20");
    const targetIndex = tests.findIndex((test) => dateKey(test.Started) === "2021-03-03");
    if (donorIndex >= 0 && targetIndex >= 0) {
      const donor = tests[donorIndex];
      const target = tests[targetIndex];
      const donorFlights = asItems(donor.Flights);
      const targetFlights = asItems(target.Flights);
      target.Flights = [
        ...targetFlights.slice(0, 1),
        ...donorFlights,
        ...targetFlights.slice(1),
      ];
      recomputeTestRange(target);
      tests = tests.filter((_, index) => index !== donorIndex);
      log.push("84+24: moved the 20.04.2021 single-flight test into the March–May 2021 test.");
    } else {
      log.push("84+24: date correction needs manual review; expected source or target test was not unique.");
    }
  }
  if (options.applyDateCorrections && tail === "84+34") {
    const donorIndex = tests.findIndex((test) => dateKey(test.Started) === "2020-08-31" && dateKey(test.Ended) === "2020-08-31");
    const targetIndex = tests.findIndex((test) => dateKey(test.Started) === "2020-08-31" && dateKey(test.Ended) === "2020-09-03");
    if (donorIndex >= 0 && targetIndex >= 0) {
      const donorFlights = asItems(tests[donorIndex].Flights);
      const targetFlights = asItems(tests[targetIndex].Flights);
      tests[targetIndex].Flights = [
        ...targetFlights.slice(0, 3),
        ...donorFlights,
        ...targetFlights.slice(3),
      ];
      recomputeTestRange(tests[targetIndex]);
      tests = tests.filter((_, index) => index !== donorIndex);
      log.push("84+34: inserted the 31.08.2020 three-flight test after flight 3.");
    } else {
      log.push("84+34: date correction needs manual review; expected source or target test was not unique.");
    }
  }
  if (options.applyDateCorrections && tail === "85+07") {
    const target = tests.find((test) => dateKey(test.Started) === "2022-07-23");
    if (target) {
      const flights = asItems(target.Flights);
      if (flights.length > 1) {
        const removed = flights.splice(1, 1);
        target.Flights = flights;
        recomputeTestRange(target);
        log.push(`85+07: removed the second flight from the 23.07.2022 test (${text(asRecord(removed[0]).FlightNumber, "flight number not set")}).`);
      }
    }
  }

  const targeted = new Map<string, Set<string>>([
    ["84+24", new Set(["2018-12-14"])],
    ["84+44", new Set(["2019-10-30"])],
    ["84+48", new Set(["2021-01-21"])],
    ["85+03", new Set(["2018-01-25"])],
  ]);
  if (options.removeTargetedTests) {
    if (tail === "84+51")
      log.push("84+51: the README calls for two test deletions but does not identify their dates; none were removed.");
    const dates = targeted.get(tail);
    if (dates) {
      const before = tests.length;
      tests = tests.filter((test) => {
        const remove = dates.has(dateKey(test.Started));
        if (!remove) return true;
        log.push(`${tail}: removed targeted test starting ${dateKey(test.Started)}.`);
        return false;
      });
      if (before === tests.length && dates.size)
        log.push(`${tail}: no test matched the targeted deletion date(s); left records unchanged.`);
    }
    if (tail === "85+01") {
      const extracted = tests.filter((test) => dateKey(test.Started) === "2023-09-07");
      if (extracted.length) {
        separatedTests.push(...extracted.map((test) => ({ TailNumber: tail, ...test })));
        tests = tests.filter((test) => dateKey(test.Started) !== "2023-09-07");
        log.push(`85+01: moved ${extracted.length} test(s) starting 07.09.2023 to AndreasSeparatedTests.`);
      }
    }
  }

  if (options.applyDateCorrections && tail === "84+64") {
    log.push("84+64: split-last-two-flights correction requires a unique new TestNumber; left it for manual review.");
  }
  if (options.mergeEvidenceBasedChains)
    log.push(`${tail}: evidence-based test-chain merging was not run; review the README's unresolved chains before treating merged history as final.`);
  aircraft.Tests = tests;
  return aircraft;
}

// --------------------------------------------------------------------------
// Source layout and string spelling
//
// The output copies the source file's layout: line ending (CRLF or LF),
// indentation unit, the space after ":" and compact (one-line) files. Strings
// keep their exact original spelling too: a string written as "\u00e9" or
// "a\/b" in the source is written back that way, not as "é" or "a/b".
// --------------------------------------------------------------------------
type SourceStyle = {
  eol: string;
  indent: string;
  colon: string;
  // Decoded string -> its exact source literal (quotes included), only for
  // strings whose source spelling differs from the standard JSON spelling.
  rawStrings: Map<string, string>;
};

const DEFAULT_STYLE: SourceStyle = { eol: "\r\n", indent: "  ", colon: ": ", rawStrings: new Map() };

async function readSourceStyle(path: string): Promise<SourceStyle> {
  const rawStrings = new Map<string, string>();
  const decoder = new StringDecoder("utf8");
  const stringLiteral = /"(?:[^"\\\r\n]|\\.)*"/g;
  let head = "";
  let carry = "";
  const scan = (part: string) => {
    if (!part.includes("\\")) return;
    stringLiteral.lastIndex = 0;
    for (let match = stringLiteral.exec(part); match; match = stringLiteral.exec(part)) {
      const literal = match[0];
      if (!literal.includes("\\")) continue;
      const decoded = JSON.parse(literal) as string;
      // The first spelling found wins if the same text is spelled differently elsewhere.
      if (JSON.stringify(decoded) !== literal && !rawStrings.has(decoded)) rawStrings.set(decoded, literal);
    }
  };
  for await (const chunk of createReadStream(path)) {
    const textChunk = carry + decoder.write(chunk as Buffer);
    if (head.length < 65536) head += textChunk.slice(0, 65536 - head.length);
    // A JSON string never contains a raw line break, so every complete line can
    // be scanned on its own. One-line (compact) files are scanned up to the last
    // complete string instead.
    let cut = textChunk.lastIndexOf("\n") + 1;
    if (cut === 0) {
      stringLiteral.lastIndex = 0;
      let end = 0;
      for (let match = stringLiteral.exec(textChunk); match; match = stringLiteral.exec(textChunk)) end = stringLiteral.lastIndex;
      const open = textChunk.indexOf('"', end);
      cut = open >= 0 ? open : textChunk.length;
    }
    scan(textChunk.slice(0, cut));
    carry = textChunk.slice(cut);
  }
  scan(carry + decoder.end());

  const eol = head.includes("\r\n") ? "\r\n" : head.includes("\n") ? "\n" : "";
  const indentMatch = head.match(/\n([ \t]+)["{\[\]}]/);
  const colonMatch = head.match(/"\s*:( *)[^\s]/);
  return {
    eol,
    indent: eol ? (indentMatch?.[1] ?? "  ") : "",
    colon: `:${colonMatch?.[1] ?? (eol ? " " : "")}`,
    rawStrings,
  };
}

// Like JSON.stringify(value, null, indent), but in the source file's style:
// RawNumber keeps its exact text, strings keep their source spelling, and
// nested lines start at the given depth.
function pretty(value: unknown, depth: number, style: SourceStyle = DEFAULT_STYLE): string {
  const quote = (textValue: string) => style.rawStrings.get(textValue) ?? JSON.stringify(textValue);
  const write = (item: unknown, level: number, inArray: boolean): string | undefined => {
    if (item instanceof RawNumber) return item.raw;
    if (item && typeof item === "object" && typeof (item as { toJSON?: unknown }).toJSON === "function") {
      item = (item as { toJSON: () => unknown }).toJSON();
    }
    if (item === null) return "null";
    if (typeof item === "string") return quote(item);
    if (typeof item === "number") return Number.isFinite(item) ? String(item) : "null";
    if (typeof item === "boolean") return item ? "true" : "false";
    if (typeof item === "bigint") return String(item);
    if (item === undefined || typeof item === "function" || typeof item === "symbol") return inArray ? "null" : undefined;
    const inner = style.eol + style.indent.repeat(level + 1);
    const close = style.eol + style.indent.repeat(level);
    if (Array.isArray(item)) {
      if (!item.length) return "[]";
      return `[${inner}${item.map((entry) => write(entry, level + 1, true)).join(`,${inner}`)}${close}]`;
    }
    const parts: string[] = [];
    for (const [key, entry] of Object.entries(item as RecordValue)) {
      const written = write(entry, level + 1, false);
      if (written !== undefined) parts.push(`${quote(key)}${style.colon}${written}`);
    }
    if (!parts.length) return "{}";
    return `{${inner}${parts.join(`,${inner}`)}${close}}`;
  };
  return write(value, depth, true) ?? "null";
}

async function writeObjectFile(path: string, value: unknown, style: SourceStyle = DEFAULT_STYLE): Promise<void> {
  await writeFile(path, pretty(value, 2, style), "utf8");
}

async function writeDataset(
  outputPath: string,
  metadata: RecordValue,
  records: OutputRecord[],
  groupFiles: Map<string, string[]>,
  separatedTests: unknown[],
  style: SourceStyle = DEFAULT_STYLE,
): Promise<void> {
  const { eol: EOL, indent } = style;
  const output = createWriteStream(outputPath, { flags: "w" });
  const write = async (value: string | Buffer) => {
    if (!output.write(value)) await once(output, "drain");
  };
  const meta = { ...metadata };
  delete meta.Aircraft;
  const currentSeparated = asItems(meta.AndreasSeparatedTests);
  if (separatedTests.length) meta.AndreasSeparatedTests = [...currentSeparated, ...separatedTests];

  await write("{" + EOL);
  for (const [key, value] of Object.entries(meta)) {
    if (value === undefined) continue;
    await write(`${indent}${pretty(key, 1, style)}${style.colon}${pretty(value, 1, style)},${EOL}`);
  }
  await write(`${indent}${pretty("Aircraft", 1, style)}${style.colon}[${EOL}`);
  let written = 0;
  for (const record of records) {
    if (written) await write("," + EOL);
    await write(indent.repeat(2));
    if ("path" in record) {
      const input = createReadStream(record.path);
      for await (const chunk of input) await write(chunk as Buffer);
    } else {
      const paths = groupFiles.get(record.group) ?? [];
      const aircraftGroup = (
        await Promise.all(paths.map((path) => import("node:fs/promises").then((fs) => fs.readFile(path, "utf8"))))
      ).map((source) => parsePreservingNumbers(source) as RecordValue);
      if (aircraftGroup.length) {
        const keeper = aircraftGroup.find((item) => {
          const tail = text(item.TailNumber);
          return pairByDigits.get(digits(tail))?.[0] === tail;
        }) ?? aircraftGroup[0];
        const combinedTests = aircraftGroup.flatMap((item) => asItems(item.Tests).map(asRecord));
        combinedTests.sort((a, b) => testFirstDate(a) - testFirstDate(b));
        keeper.Tests = combinedTests;
        await write(pretty(keeper, 2, style));
      }
    }
    written += 1;
  }
  await write(`${EOL}${indent}]${EOL}}`);
  output.end();
  await once(output, "finish");
}

export async function previewCleanup(
  id: string,
  options: CleanupOptions,
): Promise<RecordValue | null> {
  const session = sessions.get(id);
  if (!session) return null;
  const previewPath = join(session.directory, "preview.json");
  const metadata = await collectMetadata(session.rawPath);
  // Layout and string spelling of the source file, copied into the output.
  const style = await readSourceStyle(session.rawPath);
  const records: OutputRecord[] = [];
  const groups = new Map<string, string[]>();
  const groupOrder = new Set<string>();
  const separatedTests: unknown[] = [];
  const operations: string[] = [];
  const warnings: string[] = [];
  let serial = 0;

  for await (const source of aircraftItems(session.rawPath)) {
    const tail = text(source.TailNumber);
    // `source` is freshly parsed for this pass, so it is edited directly
    // (structuredClone would turn RawNumber values into plain objects).
    const aircraft = applyEarlyAircraftRules(
      source,
      options,
      operations,
      metadata.AircraftType,
      metadata.TrackUnits,
    );
    if (options.removeJunkAircraft && (tail === "J" || tail === "V85+00")) {
      operations.push(`Removed non-aircraft entry ${tail}.`);
      continue;
    }
    const canonical = digits(tail);
    const knownPair = pairByDigits.get(canonical);
    const groupKey =
      options.mergeKnownTailVariants && knownPair
        ? canonical
        : options.mergeKnownTailVariants && (tail === "85+01" || tail === "84+97")
          ? `exact-${tail}`
          : "";
    if (groupKey) {
      const group = groups.get(groupKey) ?? [];
      const itemPath = join(session.directory, `aircraft-${serial++}.json`);
      await writeObjectFile(itemPath, aircraft, style);
      group.push(itemPath);
      groups.set(groupKey, group);
      if (!groupOrder.has(groupKey)) {
        records.push({ group: groupKey });
        groupOrder.add(groupKey);
      }
      if (group.length > 1)
        operations.push(`Combined duplicate tail-number record(s) for ${knownPair?.[0] ?? tail}.`);
    } else {
      const itemPath = join(session.directory, `aircraft-${serial++}.json`);
      await writeObjectFile(itemPath, applyLateAircraftRules(aircraft, options, operations, separatedTests), style);
      records.push({ path: itemPath });
    }
  }
  // Merge each tail-variant group into one record, then run the late rules on it.
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index];
    if (!("group" in record)) continue;
    const paths = groups.get(record.group) ?? [];
    const aircraftGroup = (await Promise.all(paths.map((path) => readFile(path, "utf8")))).map(
      (source) => parsePreservingNumbers(source) as RecordValue,
    );
    if (!aircraftGroup.length) continue;
    const keeper =
      aircraftGroup.find((item) => {
        const itemTail = text(item.TailNumber);
        return pairByDigits.get(digits(itemTail))?.[0] === itemTail;
      }) ?? aircraftGroup[0];
    const combinedTests = aircraftGroup.flatMap((item) => asItems(item.Tests).map(asRecord));
    combinedTests.sort((a, b) => testFirstDate(a) - testFirstDate(b));
    keeper.Tests = combinedTests;
    const itemPath = join(session.directory, `aircraft-${serial++}.json`);
    await writeObjectFile(itemPath, applyLateAircraftRules(keeper, options, operations, separatedTests), style);
    records[index] = { path: itemPath };
  }
  if (options.mergeEvidenceBasedChains)
    warnings.push("The README describes evidence-based repair-chain merging, but its settings-direction helper has not been validated; chain merges are not performed automatically.");
  if (options.applyDateCorrections)
    warnings.push("The 84+64 split correction was not applied because the README does not define a safe new TestNumber.");
  if (options.removeTargetedTests)
    warnings.push("The two 84+51 test deletions are not specified by date and were left untouched.");

  await writeDataset(previewPath, metadata, records, groups, separatedTests, style);
  const after = await scanDataset(previewPath);
  // FFT values are never edited, so the only FFT change cleanup can make is removing
  // captures together with the flights, tests, aircraft or readings they belong to.
  const fftSamplesRemoved = session.counts.fftSamples - after.counts.fftSamples;
  const fftCapturesRemoved = session.counts.fftCaptures - after.counts.fftCaptures;
  const preview = {
    before: session.counts,
    after: after.counts,
    operations,
    warnings,
    // Measured: FFT samples in the original minus FFT samples after cleanup.
    fftSamplesChanged: fftSamplesRemoved,
  };
  session.previewPath = previewPath;
  session.preview = preview;
  session.options = options;
  session.separatedTests = separatedTests;
  session.log.push(`Cleanup preview ready: ${operations.length} proposed actions, ${warnings.length} manual-review warning(s).`);
  session.log.push(
    fftSamplesRemoved === 0 && fftCapturesRemoved === 0
      ? "No FFT captures or samples are removed by this proposal; FFT values are never edited."
      : `This proposal removes ${fftCapturesRemoved.toLocaleString("en-US")} FFT capture(s) with ${fftSamplesRemoved.toLocaleString("en-US")} sample(s), together with the data they belong to. Remaining FFT values are not edited.`,
  );
  await saveSession(session);
  return preview;
}

export async function applyCleanup(id: string): Promise<RecordValue | null> {
  const session = sessions.get(id);
  if (!session) return null;
  if (!session.previewPath || !session.preview) throw new Error("Create a cleanup preview before applying it.");
  session.cleanedPath = session.previewPath;
  session.counts = session.preview.after as Counts;
  const scanned = await scanDataset(session.cleanedPath);
  session.flights = scanned.flights;
  session.analytics = scanned.analytics;
  session.fftAudit = scanned.fftAudit;
  session.log.push("Approved cleanup preview applied; source file remains unchanged.");
  await saveSession(session);
  return sessionResponse(session);
}

export function getDownload(id: string): { path: string; filename: string; bytes: number } | null {
  const session = sessions.get(id);
  if (!session) return null;
  if (!session.cleanedPath) return null;
  return {
    path: session.cleanedPath,
    filename: session.filename.replace(/\.json$/i, "") + "_CLEANED.json",
    bytes: 0,
  };
}

export async function closeDataSession(id: string): Promise<boolean> {
  const session = sessions.get(id);
  if (!session) return false;
  await removeSession(session);
  return true;
}

// Runs last, once every helper above (RawNumber, parsePreservingNumbers) exists.
loadSavedSessions();
