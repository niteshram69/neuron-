import {
  createLocalGpxExport,
  createLocalGpxFileName,
  LOCAL_GPX_EXPORT_LIMITATIONS,
  LOCAL_GPX_MIME_TYPE,
} from "../src/domain/gpx-export";
import type { LocalGpxExportReady } from "../src/domain/gpx-export";
import type { LocalWorkout } from "../src/types/workout";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function equal<T>(actual: T, expected: T, message: string): void {
  if (!Object.is(actual, expected)) {
    throw new Error(`${message}. Expected ${String(expected)}, received ${String(actual)}.`);
  }
}

function includes(content: string, expected: string, message: string): void {
  assert(content.includes(expected), `${message}. Missing ${expected}.`);
}

function excludes(content: string, unexpected: string, message: string): void {
  assert(!content.includes(unexpected), `${message}. Unexpected ${unexpected}.`);
}

function workout(overrides: Partial<LocalWorkout> = {}): LocalWorkout {
  return {
    workoutId: "workout-001",
    batchId: "batch-001",
    source: "mobile",
    activityType: "running",
    trackingMode: "native",
    startedAt: "2026-10-13T01:00:00.000Z",
    endedAt: "2026-10-13T01:30:00.000Z",
    durationSeconds: 1_800,
    movingSeconds: 1_800,
    pausedDurationSeconds: 0,
    nativeLastSequence: 0,
    distanceMeters: 4_000,
    samples: [
      { elapsedSeconds: 0, latitude: 12.9715987, longitude: 77.5945627 },
      { elapsedSeconds: 10, latitude: 12.9717, longitude: 77.5947 },
    ],
    status: "completed",
    syncStatus: "pending",
    ...overrides,
  };
}

function ready(result: ReturnType<typeof createLocalGpxExport>): LocalGpxExportReady {
  assert(result.status === "ready", `expected GPX export to be ready, received ${result.status}`);
  return result;
}

const tests: Array<readonly [string, () => void]> = [
  ["exports only truthful recorded coordinates and timestamps", () => {
    const result = ready(createLocalGpxExport(workout({
      samples: [
        { elapsedSeconds: 0, latitude: 12.971598765, longitude: 77.594562745, heartRateBpm: 157 },
        { elapsedSeconds: 10.25, latitude: 12.9717, longitude: 77.5947, heartRateBpm: 160 },
      ],
    })));

    equal(result.mimeType, LOCAL_GPX_MIME_TYPE, "the portable MIME type is stable");
    equal(result.fileName, "neuron-running-20261013T010000Z-workout-001.gpx", "the suggested file name is deterministic");
    equal(result.exportedPointCount, 2, "each valid local coordinate is retained");
    equal(result.trackSegmentCount, 1, "continuous points remain one GPX segment");
    equal(result.timedPointCount, 2, "timestamps derive only from saved start plus elapsed point time");
    equal(result.untimedPointCount, 0, "valid timing is not discarded");
    includes(result.content, '<trkpt lat="12.9715988" lon="77.5945627">', "coordinates are bounded decimal GPX attributes");
    includes(result.content, "<time>2026-10-13T01:00:10.250Z</time>", "the recorded elapsed point time is deterministic");
    excludes(result.content, "<ele>", "elevation is never invented");
    excludes(result.content, "<hr>", "heart rate is never invented or silently exported");
    excludes(result.content, "TrackPointExtension", "no sensor extension is fabricated");
    const repeated = ready(createLocalGpxExport(workout({
      samples: [
        { elapsedSeconds: 0, latitude: 12.971598765, longitude: 77.594562745, heartRateBpm: 157 },
        { elapsedSeconds: 10.25, latitude: 12.9717, longitude: 77.5947, heartRateBpm: 160 },
      ],
    })));
    equal(repeated.content, result.content, "the exact GPX content is deterministic for the same local record");
  }],
  ["breaks a GPX route at invalid coordinates and GPS reacquisition", () => {
    const result = ready(createLocalGpxExport(workout({
      samples: [
        { elapsedSeconds: 0, latitude: 12, longitude: 77 },
        { elapsedSeconds: 5, latitude: Number.NaN, longitude: 77 },
        { elapsedSeconds: 10, latitude: 12.001, longitude: 77.001 },
        { elapsedSeconds: 15, latitude: 13, longitude: 78, isGpsReacquisition: true },
        { elapsedSeconds: 20, latitude: 13.001, longitude: 78.001 },
      ],
    })));

    equal(result.exportedPointCount, 4, "malformed coordinate samples are safely excluded");
    equal(result.skippedCoordinateSampleCount, 1, "the caller can disclose skipped local samples");
    equal(result.trackSegmentCount, 3, "unknown gaps and reacquisition preserve route discontinuities");
    equal((result.content.match(/<trkseg>/g) ?? []).length, 3, "each true local component gets a GPX track segment");
  }],
  ["omits unknown or out-of-order point time instead of making it up", () => {
    const result = ready(createLocalGpxExport(workout({
      samples: [
        { elapsedSeconds: 10, latitude: 12, longitude: 77 },
        { elapsedSeconds: -1, latitude: 12.001, longitude: 77.001 },
        { elapsedSeconds: 5, latitude: 12.002, longitude: 77.002 },
        { elapsedSeconds: 20, latitude: 12.003, longitude: 77.003 },
      ],
    })));

    equal(result.timedPointCount, 2, "only monotonic valid elapsed times receive GPX timestamps");
    equal(result.untimedPointCount, 2, "unknown or backwards timing remains visibly absent");
    includes(result.content, "<time>2026-10-13T01:00:10.000Z</time>", "first valid timestamp is retained");
    includes(result.content, "<time>2026-10-13T01:00:20.000Z</time>", "later valid timestamp is retained");
    equal((result.content.match(/<time>/g) ?? []).length, 3, "metadata start plus only two eligible point times are written");

    const missingStart = ready(createLocalGpxExport(workout({
      startedAt: "not-a-recorded-time",
      samples: [{ elapsedSeconds: 0, latitude: 12, longitude: 77 }],
    })));
    equal(missingStart.timedPointCount, 0, "an invalid workout start never creates a GPX point time");
    equal((missingStart.content.match(/<time>/g) ?? []).length, 0, "invalid start also omits GPX metadata time");
  }],
  ["escapes local metadata and never turns an identifier into XML markup", () => {
    const malicious = workout({
      workoutId: 'route<&"\' >',
      activityType: "running",
    });
    const result = ready(createLocalGpxExport(malicious));

    includes(result.content, "route&lt;&amp;&quot;&apos; &gt;", "workout metadata is XML escaped");
    excludes(result.content, "route<&\"' >", "raw identifier markup is absent from the GPX content");
    equal(result.fileName, "neuron-running-20261013T010000Z-route.gpx", "file names are filesystem-safe and deterministic");
  }],
  ["refuses incomplete or coordinate-free sessions with an explicit UI-safe reason", () => {
    const incomplete = createLocalGpxExport(workout({ status: "paused" }));
    assert(incomplete.status === "unavailable", "unfinished sessions must not become a portable track");
    equal(incomplete.reason, "workout_not_completed", "caller receives a stable incomplete-session reason");

    const noCoordinates = createLocalGpxExport(workout({
      samples: [{ elapsedSeconds: 0, latitude: 91, longitude: 77 }],
    }));
    assert(noCoordinates.status === "unavailable", "coordinate-free sessions cannot create an empty GPX route");
    equal(noCoordinates.reason, "no_valid_gps_points", "caller receives a stable no-route reason");
    equal(noCoordinates.limitations, LOCAL_GPX_EXPORT_LIMITATIONS, "all UI outcomes retain the export boundaries");
  }],
  ["keeps file helper deterministic even when a source date is malformed", () => {
    equal(
      createLocalGpxFileName(workout({ startedAt: "invalid", workoutId: "A / strange id" })),
      "neuron-running-undated-a-strange-id.gpx",
      "file helper never accepts an unsafe source identifier or invents a date",
    );
  }],
  ["rejects impossible explicit dates instead of letting Date.parse normalize them", () => {
    const result = ready(createLocalGpxExport(workout({
      startedAt: "2026-02-30T01:00:00.000Z",
      samples: [{ elapsedSeconds: 0, latitude: 12, longitude: 77 }],
    })));

    equal(result.fileName, "neuron-running-undated-workout-001.gpx", "an impossible start date does not become a file date");
    equal(result.timedPointCount, 0, "an impossible date cannot create a GPX point timestamp");
    equal((result.content.match(/<time>/g) ?? []).length, 0, "an impossible date cannot become GPX metadata time");
    excludes(result.content, "2026-03-02", "Date.parse normalization never fabricates a different date");
  }],
  ["retains a valid explicit offset without treating it as a device-local date", () => {
    const result = ready(createLocalGpxExport(workout({
      startedAt: "2026-10-13T06:30:00+05:30",
      samples: [{ elapsedSeconds: 0, latitude: 12, longitude: 77 }],
    })));

    includes(result.content, "2026-10-13T01:00:00.000Z", "the explicit saved offset resolves to its recorded UTC instant");
    equal(result.timedPointCount, 1, "a real offset timestamp remains eligible");
  }],
];

for (const [name, test] of tests) {
  test();
  console.log(`✓ ${name}`);
}
console.log(`${tests.length} GPX export tests passed`);
