declare const require: (moduleName: string) => unknown;

import type { CircularRoutePrivacyZone } from "../src/domain/route-privacy";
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

type WrittenFile = {
  uri: string;
  content: string;
};

const writtenFiles: WrittenFile[] = [];
const deletedUris: string[] = [];
const sharedUris: string[] = [];
let sharingAvailable = true;
let writeFailure: unknown = null;
let deleteFailure: unknown = null;
let shareFailure: unknown = null;

const fileSystemMock = {
  cacheDirectory: "file:///private-cache/",
  EncodingType: { UTF8: "utf8" },
  async writeAsStringAsync(uri: string, content: string): Promise<void> {
    writtenFiles.push({ uri, content });
    if (writeFailure !== null) throw writeFailure;
  },
  async deleteAsync(uri: string): Promise<void> {
    deletedUris.push(uri);
    if (deleteFailure !== null) throw deleteFailure;
  },
};

const sharingMock = {
  async isAvailableAsync(): Promise<boolean> {
    return sharingAvailable;
  },
  async shareAsync(uri: string): Promise<void> {
    sharedUris.push(uri);
    if (shareFailure !== null) throw shareFailure;
  },
};

type ModuleLoader = {
  _load: (request: string, parent: unknown, isMain: boolean) => unknown;
};

// The production service deliberately owns Expo I/O. Install small module
// doubles before loading it so these tests exercise its privacy boundary on
// Node without a device or an actual share sheet.
const moduleLoader = require("node:module") as ModuleLoader;
const originalLoad = moduleLoader._load;
moduleLoader._load = (request, parent, isMain) => {
  if (request === "expo-file-system/legacy") return fileSystemMock;
  if (request === "expo-sharing") return sharingMock;
  return originalLoad(request, parent, isMain);
};
const { shareLocalGpxExport } = require("../src/services/local-gpx-sharing") as typeof import("../src/services/local-gpx-sharing");
moduleLoader._load = originalLoad;

function resetFakes(): void {
  writtenFiles.splice(0);
  deletedUris.splice(0);
  sharedUris.splice(0);
  sharingAvailable = true;
  writeFailure = null;
  deleteFailure = null;
  shareFailure = null;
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

const home: CircularRoutePrivacyZone = {
  id: "home",
  latitude: 0,
  longitude: 0,
  radiusMeters: 50,
};

const tests: Array<readonly [string, () => Promise<void>]> = [
  ["preserves the legacy GPX path for an explicit no-zone export", async () => {
    resetFakes();
    const result = await shareLocalGpxExport(workout({
      samples: [
        { elapsedSeconds: 0, latitude: 0, longitude: 0 },
        // This is intentionally longer than the privacy redactor's default
        // maximum component length. An explicit [] must retain prior GPX
        // behavior rather than quietly changing its route segmentation.
        { elapsedSeconds: 10, latitude: 0, longitude: 0.01 },
      ],
    }), []);

    assert(result.status === "shared", "an explicit no-zone export should open the share sheet");
    equal(result.exportedPointCount, 2, "both recorded points remain exportable without zones");
    equal(result.trackSegmentCount, 1, "no-zone export retains legacy GPX segmentation");
    equal((writtenFiles[0]?.content.match(/<trkseg>/g) ?? []).length, 1, "the file contains one track component");
    equal(sharedUris.length, 1, "the share sheet receives the temporary file");
    equal(deletedUris.length, 1, "the temporary file is removed after sharing");
  }],
  ["redacts active-zone points and preserves hard GPX segment boundaries", async () => {
    resetFakes();
    const result = await shareLocalGpxExport(workout({
      samples: [
        { elapsedSeconds: 0, latitude: 0, longitude: -0.0015 },
        { elapsedSeconds: 5, latitude: 0, longitude: 0 },
        { elapsedSeconds: 10, latitude: 0, longitude: 0.0015 },
      ],
    }), [home]);

    assert(result.status === "shared", "a route with safe remaining components is shareable");
    equal(result.exportedPointCount, 2, "only outside recorded points are exported");
    equal(result.trackSegmentCount, 2, "the privacy gap remains two independent GPX segments");
    const content = writtenFiles[0]?.content ?? "";
    excludes(content, 'lon="0"', "the privacy-zone coordinate is not placed in the GPX");
    includes(content, 'lon="-0.0015"', "the original safe source coordinate is retained");
    includes(content, 'lon="0.0015"', "the later safe source coordinate is retained");
    equal((content.match(/<trkseg>/g) ?? []).length, 2, "the serialized GPX cannot reconnect across the zone");
  }],
  ["fails closed for malformed zone settings before file or share I/O", async () => {
    resetFakes();
    const invalidZone = { ...home, radiusMeters: 0 } as CircularRoutePrivacyZone;
    const result = await shareLocalGpxExport(workout(), [invalidZone]);

    assert(result.status === "unavailable", "an invalid privacy configuration blocks publication");
    equal(result.reason, "privacy_zones_invalid", "the blocked outcome is explicit and repairable");
    equal(result.exportedPointCount, 0, "no points are exported after failed validation");
    equal(result.trackSegmentCount, 0, "no segments are exported after failed validation");
    assert(result.validationIssues?.some((issue) => issue.code === "zone_radius"), "the zone error is disclosed safely");
    equal(writtenFiles.length, 0, "no raw GPX is written before validation succeeds");
    equal(sharedUris.length, 0, "the share sheet is never opened for invalid zones");
  }],
  ["does not treat a malformed disabled zone as a no-zone export", async () => {
    resetFakes();
    const malformedDisabledZone = { ...home, enabled: "false" } as unknown as CircularRoutePrivacyZone;
    const result = await shareLocalGpxExport(workout(), [malformedDisabledZone]);

    assert(result.status === "unavailable", "disabled settings are still validated before publication");
    equal(result.reason, "privacy_zones_invalid", "a malformed disabled zone fails closed");
    assert(result.validationIssues?.some((issue) => issue.code === "zone_enabled"), "the disabled-flag error is repairable");
    equal(writtenFiles.length, 0, "malformed disabled settings never fall through to raw GPX I/O");
  }],
  ["returns a clear zero-export result when privacy removes every valid point", async () => {
    resetFakes();
    const result = await shareLocalGpxExport(workout({
      samples: [
        { elapsedSeconds: 0, latitude: 0, longitude: 0 },
        { elapsedSeconds: 10, latitude: 0, longitude: 0.0001 },
      ],
    }), [home]);

    assert(result.status === "unavailable", "an empty redacted trace does not make an empty file");
    equal(result.reason, "all_points_redacted", "the owner can distinguish privacy redaction from bad GPS data");
    equal(result.exportedPointCount, 0, "zero safe points are reported");
    equal(result.trackSegmentCount, 0, "zero safe components are reported");
    equal(writtenFiles.length, 0, "no empty or raw GPX temporary file is created");
    equal(sharedUris.length, 0, "no share sheet is opened for a zero-point export");
  }],
  ["never resurrects a timestamp that was out of order before redaction", async () => {
    resetFakes();
    const result = await shareLocalGpxExport(workout({
      samples: [
        { elapsedSeconds: 0, latitude: 0, longitude: -0.0015 },
        { elapsedSeconds: 10, latitude: 0, longitude: 0 },
        // The normal GPX exporter withholds this source timestamp because
        // it follows the t=10 point. Removing that privacy point must not
        // cause a synthetic-looking t=5 timestamp to reappear.
        { elapsedSeconds: 5, latitude: 0, longitude: 0.0015 },
      ],
    }), [home]);

    assert(result.status === "shared", "safe points can still be shared after redaction");
    const content = writtenFiles[0]?.content ?? "";
    excludes(content, "2026-10-13T01:00:05.000Z", "a source-order-ineligible point time stays absent");
    excludes(content, "2026-10-13T01:00:10.000Z", "the redacted source point time is absent with its coordinate");
    includes(content, "2026-10-13T01:00:00.000Z", "a truthful eligible recorded time remains available");
  }],
  ["validates disabled zones but treats a valid all-disabled set as no-zone", async () => {
    resetFakes();
    const result = await shareLocalGpxExport(workout({
      samples: [
        { elapsedSeconds: 0, latitude: 0, longitude: 0 },
        { elapsedSeconds: 10, latitude: 0, longitude: 0.01 },
      ],
    }), [{ ...home, enabled: false }]);

    assert(result.status === "shared", "a deliberately disabled zone does not redact the owner route");
    equal(result.trackSegmentCount, 1, "all-disabled zones retain no-zone GPX behavior");
    includes(writtenFiles[0]?.content ?? "", 'lon="0"', "the disabled-zone coordinate remains part of the explicit no-zone export");
  }],
  ["attempts to remove the cache file even when a write rejects after creating it", async () => {
    resetFakes();
    writeFailure = new Error("simulated partial cache write");
    let thrown: unknown = null;
    try {
      await shareLocalGpxExport(workout(), []);
    } catch (error) {
      thrown = error;
    }

    assert(thrown instanceof Error, "the write failure remains visible to the caller");
    equal(sharedUris.length, 0, "a failed write never opens the share sheet");
    equal(deletedUris.length, 1, "a possibly partial cache file is still removed");
    equal(deletedUris[0], writtenFiles[0]?.uri, "cleanup targets the exact temporary file URI");
  }],
  ["does not claim success when the temporary cache file cannot be removed", async () => {
    resetFakes();
    deleteFailure = new Error("simulated cache deletion failure");
    const result = await shareLocalGpxExport(workout(), []);

    assert(result.status === "unavailable", "an unconfirmed cache cleanup is not reported as a successful share");
    equal(result.reason, "cache_cleanup_failed", "the caller receives a privacy-relevant cleanup outcome");
    equal(sharedUris.length, 1, "the share sheet may already have received the file before cleanup fails");
    equal(deletedUris.length, 1, "the service makes one explicit cleanup attempt");
  }],
  ["removes the temporary cache file when the share sheet itself rejects", async () => {
    resetFakes();
    shareFailure = new Error("simulated share-sheet failure");
    let thrown: unknown = null;
    try {
      await shareLocalGpxExport(workout(), []);
    } catch (error) {
      thrown = error;
    }

    assert(thrown instanceof Error, "the share-sheet failure remains visible to the caller");
    equal(sharedUris.length, 1, "the failed share receives exactly one temporary URI");
    equal(deletedUris.length, 1, "a rejected share still triggers cache cleanup");
    equal(deletedUris[0], writtenFiles[0]?.uri, "cleanup targets the shared temporary URI");
  }],
  ["does not normalize an impossible saved start date in a privacy-redacted GPX", async () => {
    resetFakes();
    const result = await shareLocalGpxExport(workout({
      startedAt: "2026-02-30T01:00:00.000Z",
      samples: [
        { elapsedSeconds: 0, latitude: 0, longitude: -0.0015 },
        { elapsedSeconds: 5, latitude: 0, longitude: 0 },
        { elapsedSeconds: 10, latitude: 0, longitude: 0.0015 },
      ],
    }), [home]);

    assert(result.status === "shared", "valid safe coordinates remain shareable without a trustworthy start timestamp");
    const content = writtenFiles[0]?.content ?? "";
    equal((content.match(/<time>/g) ?? []).length, 0, "an impossible date cannot become normalized GPX metadata or point time");
    excludes(content, "2026-03-02", "the date parser never invents a normalised March timestamp");
  }],
];

async function main(): Promise<void> {
  for (const [name, test] of tests) {
    await test();
    console.log(`✓ ${name}`);
  }
  console.log(`${tests.length} local GPX sharing tests passed`);
}

void main();
