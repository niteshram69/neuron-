/**
 * The portable subset of a synced workout that the web workspace can render.
 * Timing and route-lineage additions are optional so records created before
 * this contract revision remain usable without a synthetic migration.
 */
export type WorkoutSample = {
  elapsed_seconds: number;
  heart_rate_bpm: number | null;
  latitude: number | null;
  longitude: number | null;
  accuracy_meters: number | null;
  /** A trusted GPS trace resumes at this point; never draw a connector over it. */
  is_gps_reacquisition?: boolean;
};

export type Workout = {
  id: string;
  device_id: string;
  source: string;
  activity_type: string;
  started_at: string;
  ended_at: string;
  /** Wall-clock duration, including intentional pauses. */
  duration_seconds: number;
  /** Active/moving duration when a newer recorder can provide it. */
  moving_seconds?: number | null;
  /** Completed pause duration when a newer recorder can provide it. */
  paused_duration_seconds?: number | null;
  distance_meters: number | null;
  timezone: string;
  sample_count: number;
  samples: WorkoutSample[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function stringValue(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function numberValue(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function nullableNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * Timing values must fit inside the wall-clock session. Treat malformed or
 * future-incompatible values as absent so the workspace can use its legacy
 * elapsed-time fallback instead of inventing a pace or load.
 */
function optionalSessionSeconds(value: unknown, durationSeconds: number): number | null {
  const seconds = nullableNumber(value);
  if (seconds === null || seconds < 0 || seconds > durationSeconds) return null;
  return seconds;
}

function parseSample(value: unknown): WorkoutSample | null {
  if (!isRecord(value)) return null;

  return {
    elapsed_seconds: Math.max(0, numberValue(value.elapsed_seconds)),
    heart_rate_bpm: nullableNumber(value.heart_rate_bpm),
    latitude: nullableNumber(value.latitude),
    longitude: nullableNumber(value.longitude),
    accuracy_meters: nullableNumber(value.accuracy_meters),
    // Only a literal true can create a visual route break. This keeps unknown
    // legacy values from silently fragmenting a recorded trace.
    is_gps_reacquisition: value.is_gps_reacquisition === true,
  };
}

/**
 * Parse one API workout defensively. This remains a pure module so contract
 * evolution can be regression-tested without loading the server-only fetch
 * client used by the Next.js page.
 */
export function parseWorkoutPayload(value: unknown): Workout | null {
  if (!isRecord(value)) return null;

  const id = stringValue(value.id);
  const startedAt = stringValue(value.started_at);
  const duration = numberValue(value.duration_seconds, -1);
  if (!id || !startedAt || duration < 0) return null;

  const samples = Array.isArray(value.samples)
    ? value.samples.map(parseSample).filter((sample): sample is WorkoutSample => sample !== null)
    : [];
  const movingSeconds = optionalSessionSeconds(value.moving_seconds, duration);
  const pausedSeconds = optionalSessionSeconds(value.paused_duration_seconds, duration);
  // Keep the client aligned with the server contract: a pair that cannot fit
  // in the wall-clock session is unusable rather than partly trusted.
  const hasInconsistentTiming = movingSeconds !== null && pausedSeconds !== null &&
    movingSeconds + pausedSeconds > duration;

  return {
    id,
    device_id: stringValue(value.device_id, "unknown-device"),
    source: stringValue(value.source, "mobile"),
    activity_type: stringValue(value.activity_type, "other"),
    started_at: startedAt,
    ended_at: stringValue(value.ended_at, startedAt),
    duration_seconds: duration,
    moving_seconds: hasInconsistentTiming ? null : movingSeconds,
    paused_duration_seconds: hasInconsistentTiming ? null : pausedSeconds,
    distance_meters: nullableNumber(value.distance_meters),
    timezone: stringValue(value.timezone, "UTC"),
    sample_count: Math.max(0, numberValue(value.sample_count, samples.length)),
    samples,
  };
}
