import { normalizePerceivedExertion } from "./perceived-exertion";
import type { IngestionWorkout, LocalWorkout } from "../types/workout";

/**
 * Build the canonical companion payload from the phone's local source of
 * truth. This module deliberately has no network or storage dependency so its
 * timing and route-lineage semantics can be regression-tested in Node.
 *
 * `duration_seconds` is wall-clock time. `moving_seconds` and
 * `paused_duration_seconds` preserve the local recorder's pause ledger rather
 * than asking a companion to infer it from samples. A true
 * `is_gps_reacquisition` marks a boundary before that point, so consumers must
 * not draw or measure a segment from the previous coordinate into it.
 */
export function createCompanionIngestionWorkout(
  workout: LocalWorkout,
  deviceId: string,
  timezone: string,
): IngestionWorkout {
  const perceivedExertion = normalizePerceivedExertion(workout.perceivedExertion);
  return {
    schema_version: 1,
    workout_id: workout.workoutId,
    device_id: deviceId,
    source: workout.source,
    activity_type: workout.activityType,
    started_at: workout.startedAt,
    duration_seconds: workout.durationSeconds,
    moving_seconds: workout.movingSeconds,
    paused_duration_seconds: workout.pausedDurationSeconds,
    distance_meters: workout.distanceMeters,
    timezone,
    samples: workout.samples.map((sample) => ({
      elapsed_seconds: sample.elapsedSeconds,
      ...(sample.heartRateBpm === undefined ? {} : { heart_rate_bpm: sample.heartRateBpm }),
      ...(sample.latitude === undefined ? {} : { latitude: sample.latitude }),
      ...(sample.longitude === undefined ? {} : { longitude: sample.longitude }),
      ...(sample.accuracyMeters === undefined ? {} : { accuracy_meters: sample.accuracyMeters }),
      // Absence remains the backwards-compatible "continuous" default. Only
      // emit true because that is the lineage signal a remote renderer needs.
      ...(sample.isGpsReacquisition === true ? { is_gps_reacquisition: true } : {}),
    })),
    metadata: {
      client: "neuron-android",
      sample_count: workout.samples.length,
      // An initial companion payload can preserve an explicit local rating,
      // but changing a rating later remains local until a mutable-record sync
      // protocol exists. It is intentionally not treated as physiology.
      ...(perceivedExertion === undefined
        ? {}
        : { self_reported_perceived_exertion: perceivedExertion }),
    },
  };
}
