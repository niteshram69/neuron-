export type WorkoutSource = "mobile";
export type WorkoutActivityType = "running" | "walking" | "cycling";
export type WorkoutTrackingMode = "native" | "expo";

export type CoordinateSample = {
  elapsedSeconds: number;
  heartRateBpm?: number;
  latitude?: number;
  longitude?: number;
  accuracyMeters?: number;
  /**
   * True when GPS reacquired a coherent new position after rejecting a jump.
   * It preserves the route without counting an implausible straight-line leap
   * toward distance or drawing a misleading connector in the local sketch.
   */
  isGpsReacquisition?: boolean;
};

export type WorkoutStatus = "recording" | "paused" | "completed";
export type SyncStatus = "pending" | "synced";

export type LocalWorkout = {
  workoutId: string;
  batchId: string;
  source: WorkoutSource;
  activityType: WorkoutActivityType;
  trackingMode: WorkoutTrackingMode;
  startedAt: string;
  endedAt?: string;
  /** Wall-clock session duration, including intentional pauses. */
  durationSeconds: number;
  /** Time during which the workout was actively recording, excluding pauses. */
  movingSeconds: number;
  pausedAt?: string;
  pausedDurationSeconds: number;
  /** Last native foreground-service point copied into the canonical SQLite record. */
  nativeLastSequence: number;
  /**
   * Native cumulative completed-pause time already reflected in
   * `pausedDurationSeconds`. It is a monotonic watermark, not a clock.
   */
  nativePausedMsApplied?: number;
  /** Native pause/recovery boundary currently represented by `pausedAt`, if any. */
  nativeOpenPauseStartedAtMs?: number;
  /** Most recent accepted native state-transition boundary, used to reject stale bridge events. */
  nativeLastTransitionAtMs?: number;
  /**
   * Optional whole-number 1–10 rating entered by the person after a completed
   * workout. It is a self-report, not a physiological measurement or a
   * readiness/recovery score.
   */
  perceivedExertion?: number;
  distanceMeters: number;
  samples: CoordinateSample[];
  status: WorkoutStatus;
  syncStatus: SyncStatus;
  /**
   * A locally reserved, per-account device sequence for an optional future
   * companion sync. It remains stable across retries and is not used by the
   * standalone recorder.
   */
  syncSequenceNumber?: number;
  lastSyncError?: string;
};

/**
 * The small dashboard/card representation read without parsing `samples_json`.
 * Route traces are intentionally fetched only when a person opens a single
 * session detail, keeping years of private local GPS history off the launch
 * path.
 */
export type LocalWorkoutSummary = Omit<LocalWorkout, "samples">;

export type IngestionWorkout = {
  schema_version: 1;
  workout_id: string;
  device_id: string;
  source: WorkoutSource;
  activity_type: LocalWorkout["activityType"];
  started_at: string;
  /** Wall-clock duration, including intentional pauses. */
  duration_seconds: number;
  /** Pause-excluded active recording time; distinct from wall duration. */
  moving_seconds: number;
  /** Explicitly recorded pause/interruption time within the wall duration. */
  paused_duration_seconds: number;
  distance_meters: number;
  timezone: string;
  samples: Array<{
    elapsed_seconds: number;
    heart_rate_bpm?: number;
    latitude?: number;
    longitude?: number;
    accuracy_meters?: number;
    /** Begins a new trusted GPS component rather than connecting to the prior point. */
    is_gps_reacquisition?: boolean;
  }>;
  metadata: Record<string, string | number | boolean | null>;
};
