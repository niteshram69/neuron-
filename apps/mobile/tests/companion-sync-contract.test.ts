import { createCompanionIngestionWorkout } from "../src/domain/companion-sync-contract";
import type { LocalWorkout } from "../src/types/workout";

function equal<T>(actual: T, expected: T, message: string): void {
  if (!Object.is(actual, expected)) {
    throw new Error(`${message}. Expected ${String(expected)}, received ${String(actual)}.`);
  }
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

const workout: LocalWorkout = {
  workoutId: "00000000-0000-4000-8000-000000000001",
  batchId: "00000000-0000-4000-8000-000000000002",
  source: "mobile",
  activityType: "running",
  trackingMode: "native",
  startedAt: "2026-10-13T01:00:00.000Z",
  endedAt: "2026-10-13T01:30:00.000Z",
  durationSeconds: 1_800,
  movingSeconds: 1_200,
  pausedDurationSeconds: 600,
  nativeLastSequence: 3,
  perceivedExertion: 7,
  distanceMeters: 4_000,
  samples: [
    { elapsedSeconds: 0, latitude: 12.97, longitude: 77.59 },
    { elapsedSeconds: 600, latitude: 12.98, longitude: 77.60, isGpsReacquisition: true },
    { elapsedSeconds: 1_200, latitude: 12.99, longitude: 77.61, isGpsReacquisition: false },
  ],
  status: "completed",
  syncStatus: "pending",
};

function testTimingAndRouteLineageArePreserved(): void {
  const payload = createCompanionIngestionWorkout(
    workout,
    "00000000-0000-4000-8000-000000000003",
    "Asia/Kolkata",
  );

  equal(payload.duration_seconds, 1_800, "wall duration is retained");
  equal(payload.moving_seconds, 1_200, "pause-excluded moving duration is retained");
  equal(payload.paused_duration_seconds, 600, "explicit pause duration is retained");
  equal(payload.samples[1].is_gps_reacquisition, true, "GPS reacquisition begins a remote route boundary");
  assert(
    !("is_gps_reacquisition" in payload.samples[0]) && !("is_gps_reacquisition" in payload.samples[2]),
    "continuous points stay backwards-compatible when no boundary is present",
  );
  equal(
    payload.metadata.self_reported_perceived_exertion,
    7,
    "an initial companion payload preserves a direct local exertion report",
  );

  const omitted = createCompanionIngestionWorkout(
    { ...workout, perceivedExertion: undefined },
    "00000000-0000-4000-8000-000000000003",
    "Asia/Kolkata",
  );
  const invalid = createCompanionIngestionWorkout(
    { ...workout, perceivedExertion: 11 },
    "00000000-0000-4000-8000-000000000003",
    "Asia/Kolkata",
  );
  assert(
    !("self_reported_perceived_exertion" in omitted.metadata) &&
      !("self_reported_perceived_exertion" in invalid.metadata),
    "missing or invalid local ratings are never emitted to a companion payload",
  );
}

testTimingAndRouteLineageArePreserved();
console.log("1 companion sync contract test passed");
