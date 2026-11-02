import { normalizePerceivedExertion } from "./perceived-exertion";
import type { LocalWorkout, LocalWorkoutSummary, WorkoutActivityType } from "../types/workout";

/**
 * The analytics in this file deliberately work from the phone's local workout
 * records only.  They never infer physiology (HRV, sleep, readiness or VO2)
 * from a GPS trace.
 */

const MILLIS_PER_MINUTE = 60_000;
const MILLIS_PER_DAY = 24 * 60 * MILLIS_PER_MINUTE;
const MINIMUM_LOAD_DURATION_SECONDS = 5 * 60;
const MINIMUM_LOAD_DISTANCE_METERS = 400;
const MINIMUM_MEAN_SPEED_METERS_PER_SECOND = 0.2;
const MINIMUM_GPS_ROUTE_SPLIT_DISTANCE_METERS = 400;
const MINIMUM_PARTIAL_GPS_ROUTE_SPLIT_DISTANCE_METERS = 200;
const MAXIMUM_GPS_ROUTE_ANALYSIS_SAMPLES = 20_000;
const MAXIMUM_GPS_ROUTE_SPLIT_GAP_SECONDS = 30;
const GPS_ROUTE_SPLIT_PAUSE_TOLERANCE_SECONDS = 2;
const EARTH_RADIUS_METERS = 6_371_000;

const ACTIVITY_TYPES: readonly WorkoutActivityType[] = ["running", "walking", "cycling"];

export const LOCAL_ANALYTICS_SOURCE = "on_device" as const;
export const GPS_EFFORT_LOAD_LABEL = "GPS/effort-derived training-load estimate" as const;
export const GPS_EFFORT_LOAD_METHOD = "gps_effort_derived" as const;
export const GPS_ROUTE_SPLIT_LABEL = "continuous GPS route split" as const;
export const GPS_ROUTE_SPLIT_METHOD = "on_device_gps_trace" as const;
export const GPS_ROUTE_SPLIT_DISTANCE_METERS = 1_000;

/**
 * A pace is only considered a personal best after a session is long enough to
 * make its full-session average meaningful. These are not race-result PRs.
 */
export const PACE_BEST_MINIMUM_DISTANCE_METERS: Readonly<Record<WorkoutActivityType, number>> = Object.freeze({
  running: 1_000,
  walking: 1_000,
  cycling: 5_000,
});

export type AnalyticsNow = Date | string | number;

export type LocalAnalyticsOptions = {
  /** Defaults to the device's current time. Pass a value to make a calculation reproducible. */
  now?: AnalyticsNow;
  /**
   * Optional fixed offset, in minutes east of UTC (for example, 330 for India).
   * When omitted, each activity's device-local calendar day is used.
   */
  localUtcOffsetMinutes?: number;
};

/**
 * The dashboard uses metadata only. Both a full local route and the lightweight
 * SQLite history summary satisfy this contract, so analytics never needs to
 * parse every saved GPS trace just to total time or distance.
 */
export type WorkoutAnalyticsRecord = Pick<
  LocalWorkoutSummary,
  "workoutId" | "activityType" | "startedAt" | "durationSeconds" |
  "movingSeconds" | "distanceMeters" | "status" | "perceivedExertion"
>;

export type ActivityWindowDays = 7 | 28;

export type ActivityTotals = {
  workoutCount: number;
  activeDays: number;
  movingSeconds: number;
  distanceMeters: number;
  /** Full-window moving-time pace, not a split or race prediction. */
  averagePaceSecondsPerKilometre: number | null;
};

export type ActivityWindowSummary = ActivityTotals & {
  windowDays: ActivityWindowDays;
  fromLocalDate: string;
  toLocalDate: string;
  byActivity: Record<WorkoutActivityType, ActivityTotals>;
};

export type SessionLoadBasis =
  | "personal_gps_pace"
  | "gps_speed_band"
  | "insufficient_gps_data";

export type SessionLoadConfidence = "limited" | "low" | "moderate";

export type SessionLoadIntensity = "gentle" | "steady" | "brisk" | "unavailable";

export type SessionLoadEstimate = {
  workoutId: string;
  activityType: WorkoutActivityType;
  startedAt: string;
  localDate: string;
  label: typeof GPS_EFFORT_LOAD_LABEL;
  method: typeof GPS_EFFORT_LOAD_METHOD;
  /**
   * A conservative score based on moving minutes and GPS pace/speed. It is not
   * a physiological load, calorie, recovery, or readiness score.
   */
  effortPoints: number | null;
  movingMinutes: number;
  distanceMeters: number;
  averagePaceSecondsPerKilometre: number | null;
  averageSpeedMetersPerSecond: number | null;
  intensityMultiplier: number | null;
  intensity: SessionLoadIntensity;
  basis: SessionLoadBasis;
  confidence: SessionLoadConfidence;
  personalBaselineSampleCount: number;
  personalBaselinePaceSecondsPerKilometre: number | null;
  limitation: string;
};

/**
 * A pace segment traced from the phone's accepted GPS points.  It is only
 * published for an uninterrupted recording: a pause or recorder interruption, GPS
 * reacquisition, long sampling gap, or implausible segment withholds the
 * entire detail instead of turning elapsed time into a misleading pace.
 */
export type LocalRoutePaceSplit = {
  /** One-based kilometre segment order within the continuous GPS trace. */
  splitNumber: number;
  /** Usually 1,000 m; the final segment can be a clearly-labelled partial. */
  distanceMeters: number;
  /** Time between the recorded GPS trace boundaries, not a race-result split. */
  elapsedSeconds: number;
  paceSecondsPerKilometre: number;
  startElapsedSeconds: number;
  endElapsedSeconds: number;
  isPartial: boolean;
};

export type LocalRoutePaceDetailStatus = "available" | "withheld";

/**
 * On-demand route pacing detail for one completed local workout.  This is
 * intentionally separate from the dashboard-wide calculation so opening the
 * dashboard never walks every saved GPS trace on the JavaScript thread.
 */
export type LocalRoutePaceDetail = {
  workoutId: string | null;
  activityType: WorkoutActivityType | null;
  label: typeof GPS_ROUTE_SPLIT_LABEL;
  method: typeof GPS_ROUTE_SPLIT_METHOD;
  status: LocalRoutePaceDetailStatus;
  /** Null means the trace exceeded the bounded on-device scan limit. */
  recordedCoordinatePointCount: number | null;
  acceptedSegmentCount: number;
  /** Null when the trace was discontinuous and cannot be represented honestly. */
  routeDistanceMeters: number | null;
  /** The trace begins at this first accepted point, not at a guessed GPS position. */
  firstRecordedPointElapsedSeconds: number | null;
  splits: readonly LocalRoutePaceSplit[];
  partialSplit: LocalRoutePaceSplit | null;
  limitation: string;
};

export type TrainingLoadWindow = {
  windowDays: ActivityWindowDays;
  estimatedEffortPoints: number;
  estimatedSessionCount: number;
  sessionsWithoutEstimate: number;
  movingMinutes: number;
};

export type TrainingLoadSummary = {
  label: typeof GPS_EFFORT_LOAD_LABEL;
  method: typeof GPS_EFFORT_LOAD_METHOD;
  sevenDays: TrainingLoadWindow;
  twentyEightDays: TrainingLoadWindow;
  limitation: string;
};

/**
 * Optional, person-entered post-workout feedback. It remains a separate
 * display-only signal: it never changes GPS/effort load, coaching, recovery,
 * readiness, or any physiological claim.
 */
export type ReportedExertionWindow = {
  windowDays: ActivityWindowDays;
  ratedSessionCount: number;
  averageRating: number | null;
  latestRating: number | null;
  latestWorkoutId: string | null;
};

export type ReportedExertionSummary = {
  label: "Self-reported exertion";
  sevenDays: ReportedExertionWindow;
  twentyEightDays: ReportedExertionWindow;
  limitation: string;
};

export type DistanceBest = {
  workoutId: string;
  startedAt: string;
  activityType: WorkoutActivityType;
  distanceMeters: number;
  movingSeconds: number;
};

export type PaceBest = {
  workoutId: string;
  startedAt: string;
  activityType: WorkoutActivityType;
  paceSecondsPerKilometre: number;
  distanceMeters: number;
  movingSeconds: number;
  minimumQualifiedDistanceMeters: number;
};

export type ActivityPersonalBests = {
  activityType: WorkoutActivityType;
  longestDistance: DistanceBest | null;
  /** Fastest average pace across a complete, sufficiently long session. */
  fastestQualifiedPace: PaceBest | null;
  paceQualificationDistanceMeters: number;
};

export type PersonalBests = Record<WorkoutActivityType, ActivityPersonalBests>;

export type ConsistencySummary = {
  currentStreakDays: number;
  currentStreakEndsOn: string | null;
  longestStreakDays: number;
  longestStreakStartsOn: string | null;
  longestStreakEndsOn: string | null;
  activeDaysLast7Days: number;
  activeDaysLast28Days: number;
  activityDayPercentageLast28Days: number;
  completedSessionsLast28Days: number;
  averageSessionsPerWeekLast28Days: number;
  lastActiveLocalDate: string | null;
};

export type LocalCoachSuggestionKind =
  | "start_gently"
  | "reduce_or_rest"
  | "keep_it_easy"
  | "build_consistency"
  | "steady_progress";

export type LocalCoachSuggestion = {
  kind: LocalCoachSuggestionKind;
  title: string;
  recommendation: string;
  rationale: string;
  safetyNote: string;
  evidence: {
    activeDaysLast7Days: number;
    activeDaysLast28Days: number;
    currentStreakDays: number;
    sevenDayEstimatedEffortPoints: number;
    twentyEightDayEstimatedEffortPoints: number;
  };
};

export type LocalAnalytics = {
  generatedAt: string;
  source: typeof LOCAL_ANALYTICS_SOURCE;
  completedWorkoutCount: number;
  ignoredWorkoutCount: number;
  activity: {
    sevenDays: ActivityWindowSummary;
    twentyEightDays: ActivityWindowSummary;
  };
  trainingLoad: TrainingLoadSummary;
  reportedExertion: ReportedExertionSummary;
  personalBests: PersonalBests;
  consistency: ConsistencySummary;
  coachSuggestion: LocalCoachSuggestion;
  sessionLoadEstimates: SessionLoadEstimate[];
  limitations: readonly string[];
};

type LocalDay = {
  index: number;
  key: string;
};

type NormalizedWorkout = {
  workoutId: string;
  activityType: WorkoutActivityType;
  startedAt: string;
  startedAtMs: number;
  movingSeconds: number;
  distanceMeters: number;
  perceivedExertion: number | null;
  localDay: LocalDay;
};

type AnalyticsContext = {
  now: Date;
  today: LocalDay;
  localUtcOffsetMinutes?: number;
};

type LoadEntry = {
  workout: NormalizedWorkout;
  estimate: SessionLoadEstimate;
};

type GpsTrackPoint = {
  elapsedSeconds: number;
  latitude: number;
  longitude: number;
  isGpsReacquisition: boolean;
};

type ParsedGpsTrack = {
  points: GpsTrackPoint[];
  hasMalformedCoordinateSample: boolean;
};

function isActivityType(value: unknown): value is WorkoutActivityType {
  return value === "running" || value === "walking" || value === "cycling";
}

function finiteNonNegative(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function numericOrZero(value: unknown): number {
  return finiteNonNegative(value) ?? 0;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function asUnknownRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null ? value as Record<string, unknown> : null;
}

function parseGpsTrack(samples: unknown): ParsedGpsTrack {
  if (!Array.isArray(samples)) {
    return { points: [], hasMalformedCoordinateSample: true };
  }

  const points: GpsTrackPoint[] = [];
  let hasMalformedCoordinateSample = false;

  for (const sample of samples) {
    const candidate = asUnknownRecord(sample);
    if (!candidate) continue;

    const hasLatitude = candidate.latitude !== undefined;
    const hasLongitude = candidate.longitude !== undefined;
    // A stored sample is allowed to contain non-route sensor fields only. It
    // does not make the GPS trace incomplete by itself.
    if (!hasLatitude && !hasLongitude) continue;

    const latitude = finiteNumber(candidate.latitude);
    const longitude = finiteNumber(candidate.longitude);
    const elapsedSeconds = finiteNonNegative(candidate.elapsedSeconds);
    if (latitude === null || longitude === null || elapsedSeconds === null ||
      latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
      hasMalformedCoordinateSample = true;
      continue;
    }

    points.push({
      latitude,
      longitude,
      elapsedSeconds,
      isGpsReacquisition: candidate.isGpsReacquisition === true,
    });
  }

  return { points, hasMalformedCoordinateSample };
}

function routeDistanceBetween(previous: GpsTrackPoint, next: GpsTrackPoint): number {
  const radians = (value: number) => (value * Math.PI) / 180;
  const latitudeDelta = radians(next.latitude - previous.latitude);
  const longitudeDelta = radians(next.longitude - previous.longitude);
  const a = Math.sin(latitudeDelta / 2) ** 2 +
    Math.cos(radians(previous.latitude)) * Math.cos(radians(next.latitude)) * Math.sin(longitudeDelta / 2) ** 2;
  const distance = EARTH_RADIUS_METERS * (2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
  return Number.isFinite(distance) && distance >= 0 ? distance : Number.NaN;
}

function hasPauseOrRecordingInterruption(workout: LocalWorkout): boolean {
  const recordedPauseSeconds = finiteNonNegative(workout.pausedDurationSeconds) ?? 0;
  if (recordedPauseSeconds > GPS_ROUTE_SPLIT_PAUSE_TOLERANCE_SECONDS) return true;

  const durationSeconds = finiteNonNegative(workout.durationSeconds);
  const movingSeconds = finiteNonNegative(workout.movingSeconds);
  return durationSeconds !== null && movingSeconds !== null &&
    durationSeconds - movingSeconds > GPS_ROUTE_SPLIT_PAUSE_TOLERANCE_SECONDS;
}

function maximumAcceptedRouteSegmentSpeed(activityType: WorkoutActivityType): number {
  // These are the same deliberately broad per-sample ceilings used by the
  // recorder to reject obvious GPS jumps. They are a data-quality boundary,
  // not a claim about an athlete's capability.
  if (activityType === "cycling") return 45;
  if (activityType === "walking") return 8;
  return 15;
}

function parseDate(value: unknown): number | null {
  if (typeof value !== "string" && typeof value !== "number" && !(value instanceof Date)) return null;
  const time = new Date(value).getTime();
  return Number.isFinite(time) ? time : null;
}

function formatDateKey(year: number, month: number, day: number): string {
  return `${year.toString().padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function localDayFor(date: Date, localUtcOffsetMinutes?: number): LocalDay {
  let year: number;
  let month: number;
  let day: number;

  if (localUtcOffsetMinutes === undefined) {
    year = date.getFullYear();
    month = date.getMonth() + 1;
    day = date.getDate();
  } else {
    const shifted = new Date(date.getTime() + localUtcOffsetMinutes * MILLIS_PER_MINUTE);
    year = shifted.getUTCFullYear();
    month = shifted.getUTCMonth() + 1;
    day = shifted.getUTCDate();
  }

  return {
    index: Math.floor(Date.UTC(year, month - 1, day) / MILLIS_PER_DAY),
    key: formatDateKey(year, month, day),
  };
}

function localDayFromIndex(index: number): string {
  const date = new Date(index * MILLIS_PER_DAY);
  return formatDateKey(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
}

function resolveNow(value: AnalyticsNow | undefined): Date {
  const date = value === undefined ? new Date() : new Date(value);
  if (!Number.isFinite(date.getTime())) {
    throw new RangeError("Local analytics needs a valid 'now' value.");
  }
  return date;
}

function resolveOffset(value: number | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (!Number.isFinite(value) || value < -14 * 60 || value > 14 * 60) {
    throw new RangeError("localUtcOffsetMinutes must be between -840 and 840.");
  }
  return value;
}

function createContext(options: LocalAnalyticsOptions): AnalyticsContext {
  const now = resolveNow(options.now);
  const localUtcOffsetMinutes = resolveOffset(options.localUtcOffsetMinutes);
  return {
    now,
    today: localDayFor(now, localUtcOffsetMinutes),
    localUtcOffsetMinutes,
  };
}

function normalizeWorkouts(workouts: readonly WorkoutAnalyticsRecord[], context: AnalyticsContext): {
  normalized: NormalizedWorkout[];
  ignoredWorkoutCount: number;
} {
  const normalized: NormalizedWorkout[] = [];
  let ignoredWorkoutCount = 0;

  workouts.forEach((workout, index) => {
    if (workout.status !== "completed" || !isActivityType(workout.activityType)) {
      ignoredWorkoutCount += 1;
      return;
    }

    const startedAtMs = parseDate(workout.startedAt);
    if (startedAtMs === null || startedAtMs > context.now.getTime()) {
      ignoredWorkoutCount += 1;
      return;
    }

    const movingValue = finiteNonNegative(workout.movingSeconds);
    const movingSeconds = movingValue ?? numericOrZero(workout.durationSeconds);
    const distanceMeters = numericOrZero(workout.distanceMeters);

    // Ignore accidentally-finished, empty recordings. They should not create a
    // streak, best, or coaching signal.
    if (movingSeconds <= 0 && distanceMeters <= 0) {
      ignoredWorkoutCount += 1;
      return;
    }

    normalized.push({
      workoutId: typeof workout.workoutId === "string" && workout.workoutId.length > 0
        ? workout.workoutId
        : `unidentified-${index}-${startedAtMs}`,
      activityType: workout.activityType,
      startedAt: new Date(startedAtMs).toISOString(),
      startedAtMs,
      movingSeconds,
      distanceMeters,
      perceivedExertion: normalizePerceivedExertion(workout.perceivedExertion) ?? null,
      localDay: localDayFor(new Date(startedAtMs), context.localUtcOffsetMinutes),
    });
  });

  normalized.sort((left, right) =>
    left.startedAtMs - right.startedAtMs || left.workoutId.localeCompare(right.workoutId));

  return { normalized, ignoredWorkoutCount };
}

function createActivityTotals(): ActivityTotals {
  return {
    workoutCount: 0,
    activeDays: 0,
    movingSeconds: 0,
    distanceMeters: 0,
    averagePaceSecondsPerKilometre: null,
  };
}

function createByActivity<T>(factory: (activityType: WorkoutActivityType) => T): Record<WorkoutActivityType, T> {
  return {
    running: factory("running"),
    walking: factory("walking"),
    cycling: factory("cycling"),
  };
}

function paceSecondsPerKilometre(movingSeconds: number, distanceMeters: number): number | null {
  if (movingSeconds <= 0 || distanceMeters <= 0) return null;
  const pace = (movingSeconds * 1_000) / distanceMeters;
  return Number.isFinite(pace) && pace > 0 ? pace : null;
}

function averageSpeedMetersPerSecond(workout: NormalizedWorkout): number | null {
  if (workout.movingSeconds <= 0 || workout.distanceMeters <= 0) return null;
  const speed = workout.distanceMeters / workout.movingSeconds;
  return Number.isFinite(speed) && speed > 0 ? speed : null;
}

function isInWindow(workout: NormalizedWorkout, todayIndex: number, windowDays: ActivityWindowDays): boolean {
  return workout.localDay.index >= todayIndex - (windowDays - 1) && workout.localDay.index <= todayIndex;
}

function summarizeActivityWindowFromNormalized(
  workouts: readonly NormalizedWorkout[],
  windowDays: ActivityWindowDays,
  context: AnalyticsContext,
): ActivityWindowSummary {
  const totals = createActivityTotals();
  const byActivity = createByActivity(() => createActivityTotals());
  const allDays = new Set<number>();
  const activityDays = createByActivity(() => new Set<number>());

  for (const workout of workouts) {
    if (!isInWindow(workout, context.today.index, windowDays)) continue;

    const activity = byActivity[workout.activityType];
    totals.workoutCount += 1;
    totals.movingSeconds += workout.movingSeconds;
    totals.distanceMeters += workout.distanceMeters;
    allDays.add(workout.localDay.index);

    activity.workoutCount += 1;
    activity.movingSeconds += workout.movingSeconds;
    activity.distanceMeters += workout.distanceMeters;
    activityDays[workout.activityType].add(workout.localDay.index);
  }

  totals.activeDays = allDays.size;
  totals.averagePaceSecondsPerKilometre = paceSecondsPerKilometre(totals.movingSeconds, totals.distanceMeters);
  for (const activityType of ACTIVITY_TYPES) {
    const activity = byActivity[activityType];
    activity.activeDays = activityDays[activityType].size;
    activity.averagePaceSecondsPerKilometre = paceSecondsPerKilometre(
      activity.movingSeconds,
      activity.distanceMeters,
    );
  }

  return {
    ...totals,
    windowDays,
    fromLocalDate: localDayFromIndex(context.today.index - (windowDays - 1)),
    toLocalDate: context.today.key,
    byActivity,
  };
}

function isPlausibleGpsSpeed(activityType: WorkoutActivityType, speedMetersPerSecond: number): boolean {
  const maximumByActivity: Record<WorkoutActivityType, number> = {
    running: 8.5,
    walking: 3.5,
    cycling: 25,
  };
  return speedMetersPerSecond >= MINIMUM_MEAN_SPEED_METERS_PER_SECOND &&
    speedMetersPerSecond <= maximumByActivity[activityType];
}

function median(values: readonly number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[middle - 1] + sorted[middle]) / 2
    : sorted[middle];
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}

function fallbackIntensityMultiplier(activityType: WorkoutActivityType, speedMetersPerSecond: number): number {
  if (activityType === "running") {
    if (speedMetersPerSecond < 1.8) return 0.75;
    if (speedMetersPerSecond < 2.6) return 0.85;
    if (speedMetersPerSecond < 3.4) return 1;
    if (speedMetersPerSecond < 4.2) return 1.1;
    return 1.2;
  }
  if (activityType === "walking") {
    if (speedMetersPerSecond < 0.8) return 0.65;
    if (speedMetersPerSecond < 1.2) return 0.75;
    if (speedMetersPerSecond < 1.6) return 0.85;
    if (speedMetersPerSecond < 2) return 0.95;
    return 1.05;
  }
  if (speedMetersPerSecond < 3.5) return 0.65;
  if (speedMetersPerSecond < 5.5) return 0.75;
  if (speedMetersPerSecond < 7.5) return 0.85;
  if (speedMetersPerSecond < 9.5) return 1;
  if (speedMetersPerSecond < 11.5) return 1.1;
  return 1.2;
}

function intensityForMultiplier(multiplier: number | null): SessionLoadIntensity {
  if (multiplier === null) return "unavailable";
  if (multiplier < 0.9) return "gentle";
  if (multiplier <= 1.05) return "steady";
  return "brisk";
}

function estimateSessionLoadFromNormalized(
  workout: NormalizedWorkout,
  allWorkouts: readonly NormalizedWorkout[],
): SessionLoadEstimate {
  const speedMetersPerSecond = averageSpeedMetersPerSecond(workout);
  const pace = paceSecondsPerKilometre(workout.movingSeconds, workout.distanceMeters);
  const movingMinutes = workout.movingSeconds / 60;
  const hasUsableGpsEvidence = speedMetersPerSecond !== null &&
    pace !== null &&
    workout.movingSeconds >= MINIMUM_LOAD_DURATION_SECONDS &&
    workout.distanceMeters >= MINIMUM_LOAD_DISTANCE_METERS &&
    isPlausibleGpsSpeed(workout.activityType, speedMetersPerSecond);

  if (!hasUsableGpsEvidence) {
    return {
      workoutId: workout.workoutId,
      activityType: workout.activityType,
      startedAt: workout.startedAt,
      localDate: workout.localDay.key,
      label: GPS_EFFORT_LOAD_LABEL,
      method: GPS_EFFORT_LOAD_METHOD,
      effortPoints: null,
      movingMinutes,
      distanceMeters: workout.distanceMeters,
      averagePaceSecondsPerKilometre: pace,
      averageSpeedMetersPerSecond: speedMetersPerSecond,
      intensityMultiplier: null,
      intensity: "unavailable",
      basis: "insufficient_gps_data",
      confidence: "limited",
      personalBaselineSampleCount: 0,
      personalBaselinePaceSecondsPerKilometre: null,
      limitation: "No load estimate: the completed session needs at least 5 moving minutes, 400 m, and plausible GPS pace.",
    };
  }

  const historicalPaces = allWorkouts
    .filter((candidate) => candidate.activityType === workout.activityType && candidate.startedAtMs < workout.startedAtMs)
    .map((candidate) => paceSecondsPerKilometre(candidate.movingSeconds, candidate.distanceMeters))
    .filter((candidate): candidate is number => candidate !== null)
    .filter((candidate) => {
      const speed = 1_000 / candidate;
      return isPlausibleGpsSpeed(workout.activityType, speed);
    });
  const baselinePace = historicalPaces.length >= 3 ? median(historicalPaces) : null;

  const usingPersonalBaseline = baselinePace !== null && pace !== null;
  const intensityMultiplier = usingPersonalBaseline
    ? clamp(baselinePace / pace, 0.75, 1.2)
    : fallbackIntensityMultiplier(workout.activityType, speedMetersPerSecond);
  const effortPoints = Math.max(1, Math.round(movingMinutes * intensityMultiplier));

  return {
    workoutId: workout.workoutId,
    activityType: workout.activityType,
    startedAt: workout.startedAt,
    localDate: workout.localDay.key,
    label: GPS_EFFORT_LOAD_LABEL,
    method: GPS_EFFORT_LOAD_METHOD,
    effortPoints,
    movingMinutes,
    distanceMeters: workout.distanceMeters,
    averagePaceSecondsPerKilometre: pace,
    averageSpeedMetersPerSecond: speedMetersPerSecond,
    intensityMultiplier,
    intensity: intensityForMultiplier(intensityMultiplier),
    basis: usingPersonalBaseline ? "personal_gps_pace" : "gps_speed_band",
    confidence: usingPersonalBaseline && historicalPaces.length >= 5 ? "moderate" : "low",
    personalBaselineSampleCount: historicalPaces.length,
    personalBaselinePaceSecondsPerKilometre: baselinePace,
    limitation: usingPersonalBaseline
      ? "Uses GPS pace relative to earlier local sessions of the same activity; terrain, weather, and sensor error are not modeled."
      : "Uses only moving time and broad GPS-speed bands until at least three earlier sessions provide a personal pace reference.",
  };
}

function makeLoadEntries(workouts: readonly NormalizedWorkout[]): LoadEntry[] {
  return workouts.map((workout) => ({
    workout,
    estimate: estimateSessionLoadFromNormalized(workout, workouts),
  }));
}

function summarizeLoadWindow(
  entries: readonly LoadEntry[],
  windowDays: ActivityWindowDays,
  context: AnalyticsContext,
): TrainingLoadWindow {
  let estimatedEffortPoints = 0;
  let estimatedSessionCount = 0;
  let sessionsWithoutEstimate = 0;
  let movingMinutes = 0;

  for (const entry of entries) {
    if (!isInWindow(entry.workout, context.today.index, windowDays)) continue;
    movingMinutes += entry.estimate.movingMinutes;
    if (entry.estimate.effortPoints === null) {
      sessionsWithoutEstimate += 1;
    } else {
      estimatedSessionCount += 1;
      estimatedEffortPoints += entry.estimate.effortPoints;
    }
  }

  return {
    windowDays,
    estimatedEffortPoints,
    estimatedSessionCount,
    sessionsWithoutEstimate,
    movingMinutes,
  };
}

function roundOneDecimal(value: number): number {
  return Math.round(value * 10) / 10;
}

function summarizeReportedExertionWindow(
  workouts: readonly NormalizedWorkout[],
  windowDays: ActivityWindowDays,
  context: AnalyticsContext,
): ReportedExertionWindow {
  const rated = workouts.filter((workout) =>
    isInWindow(workout, context.today.index, windowDays) && workout.perceivedExertion !== null,
  );
  const total = rated.reduce((sum, workout) => sum + (workout.perceivedExertion ?? 0), 0);
  const latest = rated.length ? rated[rated.length - 1] : null;

  return {
    windowDays,
    ratedSessionCount: rated.length,
    averageRating: rated.length ? roundOneDecimal(total / rated.length) : null,
    latestRating: latest?.perceivedExertion ?? null,
    latestWorkoutId: latest?.workoutId ?? null,
  };
}

function calculatePersonalBestsFromNormalized(workouts: readonly NormalizedWorkout[]): PersonalBests {
  return createByActivity((activityType) => {
    const matching = workouts.filter((workout) => workout.activityType === activityType);
    let longestDistance: NormalizedWorkout | null = null;
    let fastestPace: NormalizedWorkout | null = null;
    let fastestPaceValue: number | null = null;

    for (const workout of matching) {
      if (workout.distanceMeters > 0 && (
        longestDistance === null ||
        workout.distanceMeters > longestDistance.distanceMeters ||
        (workout.distanceMeters === longestDistance.distanceMeters && workout.startedAtMs < longestDistance.startedAtMs)
      )) {
        longestDistance = workout;
      }

      const pace = paceSecondsPerKilometre(workout.movingSeconds, workout.distanceMeters);
      const requiredDistance = PACE_BEST_MINIMUM_DISTANCE_METERS[activityType];
      const speed = pace === null ? null : 1_000 / pace;
      if (pace !== null &&
        speed !== null &&
        workout.distanceMeters >= requiredDistance &&
        isPlausibleGpsSpeed(activityType, speed) &&
        (fastestPaceValue === null ||
          pace < fastestPaceValue ||
          (pace === fastestPaceValue && fastestPace !== null && workout.startedAtMs < fastestPace.startedAtMs))) {
        fastestPace = workout;
        fastestPaceValue = pace;
      }
    }

    return {
      activityType,
      longestDistance: longestDistance === null ? null : {
        workoutId: longestDistance.workoutId,
        startedAt: longestDistance.startedAt,
        activityType,
        distanceMeters: longestDistance.distanceMeters,
        movingSeconds: longestDistance.movingSeconds,
      },
      fastestQualifiedPace: fastestPace === null || fastestPaceValue === null ? null : {
        workoutId: fastestPace.workoutId,
        startedAt: fastestPace.startedAt,
        activityType,
        paceSecondsPerKilometre: fastestPaceValue,
        distanceMeters: fastestPace.distanceMeters,
        movingSeconds: fastestPace.movingSeconds,
        minimumQualifiedDistanceMeters: PACE_BEST_MINIMUM_DISTANCE_METERS[activityType],
      },
      paceQualificationDistanceMeters: PACE_BEST_MINIMUM_DISTANCE_METERS[activityType],
    };
  });
}

function calculateConsistencyFromNormalized(
  workouts: readonly NormalizedWorkout[],
  sevenDays: ActivityWindowSummary,
  twentyEightDays: ActivityWindowSummary,
  context: AnalyticsContext,
): ConsistencySummary {
  const workoutDays = [...new Set(workouts.map((workout) => workout.localDay.index))]
    .filter((dayIndex) => dayIndex <= context.today.index)
    .sort((left, right) => left - right);
  const daySet = new Set(workoutDays);
  const lastDayIndex = workoutDays.length ? workoutDays[workoutDays.length - 1] : null;

  let currentStreakDays = 0;
  let currentStreakEndIndex: number | null = null;
  if (daySet.has(context.today.index) || daySet.has(context.today.index - 1)) {
    currentStreakEndIndex = daySet.has(context.today.index) ? context.today.index : context.today.index - 1;
    while (daySet.has(currentStreakEndIndex - currentStreakDays)) currentStreakDays += 1;
  }

  let longestStreakDays = 0;
  let longestStreakStartIndex: number | null = null;
  let longestStreakEndIndex: number | null = null;
  let activeRunStart: number | null = null;
  let previousDay: number | null = null;

  for (const dayIndex of workoutDays) {
    if (previousDay === null || dayIndex !== previousDay + 1) {
      activeRunStart = dayIndex;
    }
    const activeRunDays = dayIndex - (activeRunStart ?? dayIndex) + 1;
    if (activeRunDays > longestStreakDays) {
      longestStreakDays = activeRunDays;
      longestStreakStartIndex = activeRunStart;
      longestStreakEndIndex = dayIndex;
    }
    previousDay = dayIndex;
  }

  return {
    currentStreakDays,
    currentStreakEndsOn: currentStreakEndIndex === null ? null : localDayFromIndex(currentStreakEndIndex),
    longestStreakDays,
    longestStreakStartsOn: longestStreakStartIndex === null ? null : localDayFromIndex(longestStreakStartIndex),
    longestStreakEndsOn: longestStreakEndIndex === null ? null : localDayFromIndex(longestStreakEndIndex),
    activeDaysLast7Days: sevenDays.activeDays,
    activeDaysLast28Days: twentyEightDays.activeDays,
    activityDayPercentageLast28Days: Math.round((twentyEightDays.activeDays / 28) * 100),
    completedSessionsLast28Days: twentyEightDays.workoutCount,
    averageSessionsPerWeekLast28Days: twentyEightDays.workoutCount / 4,
    lastActiveLocalDate: lastDayIndex === null ? null : localDayFromIndex(lastDayIndex),
  };
}

const SAFETY_NOTE = "This is training guidance from local GPS and moving-time history, not a medical, injury, recovery, or readiness assessment. Stop or reduce activity for pain, dizziness, chest symptoms, illness, or unusual fatigue, and seek professional advice when needed.";

function createCoachSuggestionFrom(
  twentyEightDays: ActivityWindowSummary,
  trainingLoad: TrainingLoadSummary,
  consistency: ConsistencySummary,
): LocalCoachSuggestion {
  const evidence = {
    activeDaysLast7Days: consistency.activeDaysLast7Days,
    activeDaysLast28Days: consistency.activeDaysLast28Days,
    currentStreakDays: consistency.currentStreakDays,
    sevenDayEstimatedEffortPoints: trainingLoad.sevenDays.estimatedEffortPoints,
    twentyEightDayEstimatedEffortPoints: trainingLoad.twentyEightDays.estimatedEffortPoints,
  };

  if (twentyEightDays.workoutCount === 0) {
    return {
      kind: "start_gently",
      title: "Start small and comfortable",
      recommendation: "If you feel well, choose a relaxed 10–20 minute walk or easy run, then leave time before the next session.",
      rationale: "There are no completed local activities in the past 28 days, so the app has no personal volume pattern to build on.",
      safetyNote: SAFETY_NOTE,
      evidence,
    };
  }

  const weeklyBaseline = trainingLoad.twentyEightDays.estimatedEffortPoints / 4;
  const hasMeaningfulBaseline = trainingLoad.twentyEightDays.estimatedSessionCount >= 2 && weeklyBaseline >= 10;
  const recentLoadIsElevated = hasMeaningfulBaseline &&
    trainingLoad.sevenDays.estimatedEffortPoints > weeklyBaseline * 1.3;
  if (recentLoadIsElevated) {
    return {
      kind: "reduce_or_rest",
      title: "Protect the next session",
      recommendation: "Consider rest or a short, conversational-effort walk. Avoid adding a hard session simply because a number says you can.",
      rationale: `Your 7-day GPS/effort estimate (${trainingLoad.sevenDays.estimatedEffortPoints}) is more than 30% above your recent 28-day weekly pattern (${Math.round(weeklyBaseline)}).`,
      safetyNote: SAFETY_NOTE,
      evidence,
    };
  }

  if (consistency.currentStreakDays >= 4 || consistency.activeDaysLast7Days >= 5) {
    return {
      kind: "keep_it_easy",
      title: "Keep the next effort easy",
      recommendation: "Choose an easy route, reduce the duration, or take a rest day before another demanding session.",
      rationale: `You have activity on ${consistency.activeDaysLast7Days} of the last 7 days with a current ${consistency.currentStreakDays}-day streak.`,
      safetyNote: SAFETY_NOTE,
      evidence,
    };
  }

  if (consistency.activeDaysLast28Days < 3) {
    return {
      kind: "build_consistency",
      title: "Build a repeatable rhythm",
      recommendation: "Aim for one or two easy, short sessions this week rather than making a large jump in distance or duration.",
      rationale: `Only ${consistency.activeDaysLast28Days} of the last 28 calendar days include a completed local activity.`,
      safetyNote: SAFETY_NOTE,
      evidence,
    };
  }

  return {
    kind: "steady_progress",
    title: "Repeat a comfortable session",
    recommendation: "If you feel well, repeat a familiar easy route and keep any distance or duration increase modest.",
    rationale: `Your local history shows ${consistency.activeDaysLast28Days} active days in the last 28 days without a large recent GPS/effort jump.`,
    safetyNote: SAFETY_NOTE,
    evidence,
  };
}

function calculateFromNormalized(
  normalized: readonly NormalizedWorkout[],
  ignoredWorkoutCount: number,
  context: AnalyticsContext,
): LocalAnalytics {
  const sevenDays = summarizeActivityWindowFromNormalized(normalized, 7, context);
  const twentyEightDays = summarizeActivityWindowFromNormalized(normalized, 28, context);
  const loadEntries = makeLoadEntries(normalized);
  const trainingLoad: TrainingLoadSummary = {
    label: GPS_EFFORT_LOAD_LABEL,
    method: GPS_EFFORT_LOAD_METHOD,
    sevenDays: summarizeLoadWindow(loadEntries, 7, context),
    twentyEightDays: summarizeLoadWindow(loadEntries, 28, context),
    limitation: "This conservative estimate uses only local moving time and GPS pace/speed. It does not use heart rate, HRV, sleep, recovery, power, elevation, weather, or VO2.",
  };
  const reportedExertion: ReportedExertionSummary = {
    label: "Self-reported exertion",
    sevenDays: summarizeReportedExertionWindow(normalized, 7, context),
    twentyEightDays: summarizeReportedExertionWindow(normalized, 28, context),
    limitation: "Optional 1–10 ratings are entered by the person after a workout. They are not heart-rate, recovery, readiness, injury-risk, or medical measurements.",
  };
  const consistency = calculateConsistencyFromNormalized(normalized, sevenDays, twentyEightDays, context);

  return {
    generatedAt: context.now.toISOString(),
    source: LOCAL_ANALYTICS_SOURCE,
    completedWorkoutCount: normalized.length,
    ignoredWorkoutCount,
    activity: { sevenDays, twentyEightDays },
    trainingLoad,
    reportedExertion,
    personalBests: calculatePersonalBestsFromNormalized(normalized),
    consistency,
    coachSuggestion: createCoachSuggestionFrom(twentyEightDays, trainingLoad, consistency),
    sessionLoadEstimates: loadEntries.map((entry) => entry.estimate),
    limitations: [
      "All analytics are calculated on this phone from completed local workouts; no server is required.",
      "GPS distance and pace can be affected by signal quality, pauses, terrain, and route conditions.",
      "Optional self-reported exertion stays separate from GPS/effort load and does not infer physiology, recovery, readiness, or injury risk.",
      "No HRV, sleep, readiness, recovery, calorie, VO2, or medical metric is inferred from these records.",
      "Personal bests are full-session GPS summaries, not certified race or segment results.",
    ],
  };
}

function routePaceIdentity(workout: LocalWorkout): Pick<LocalRoutePaceDetail, "workoutId" | "activityType"> {
  return {
    workoutId: typeof workout.workoutId === "string" && workout.workoutId.length > 0 ? workout.workoutId : null,
    activityType: isActivityType(workout.activityType) ? workout.activityType : null,
  };
}

function withholdRoutePaceDetail(
  workout: LocalWorkout,
  limitation: string,
  recordedCoordinatePointCount: number | null = 0,
  acceptedSegmentCount = 0,
  routeDistanceMeters: number | null = null,
  firstRecordedPointElapsedSeconds: number | null = null,
): LocalRoutePaceDetail {
  return {
    ...routePaceIdentity(workout),
    label: GPS_ROUTE_SPLIT_LABEL,
    method: GPS_ROUTE_SPLIT_METHOD,
    status: "withheld",
    recordedCoordinatePointCount,
    acceptedSegmentCount,
    routeDistanceMeters,
    firstRecordedPointElapsedSeconds,
    splits: [],
    partialSplit: null,
    limitation,
  };
}

/**
 * Calculate bounded, on-demand kilometre splits from a single locally stored
 * GPS trace.  The result never fills a hole in the trace with an estimate:
 * any pause, reacquisition, malformed point, long gap, or implausible segment
 * withholds this detail rather than presenting an invented pace.
 */
export function calculateLocalRoutePaceDetail(workout: LocalWorkout): LocalRoutePaceDetail {
  if (workout.status !== "completed") {
    return withholdRoutePaceDetail(
      workout,
      "No GPS split detail: only a completed local workout can be analysed.",
    );
  }

  const activityType = isActivityType(workout.activityType) ? workout.activityType : null;
  if (activityType === null) {
    return withholdRoutePaceDetail(
      workout,
      "No GPS split detail: this workout has an unsupported activity type.",
    );
  }

  const rawSamples: unknown = workout.samples;
  if (!Array.isArray(rawSamples)) {
    return withholdRoutePaceDetail(
      workout,
      "No GPS split detail: the locally stored route trace is malformed.",
    );
  }
  if (rawSamples.length > MAXIMUM_GPS_ROUTE_ANALYSIS_SAMPLES) {
    return withholdRoutePaceDetail(
      workout,
      `No GPS split detail: this trace has more than ${MAXIMUM_GPS_ROUTE_ANALYSIS_SAMPLES.toLocaleString("en-US")} samples, beyond the bounded on-device scan limit.`,
      null,
    );
  }

  const { points, hasMalformedCoordinateSample } = parseGpsTrack(rawSamples);
  const pointCount = points.length;
  const firstRecordedPointElapsedSeconds = points[0]?.elapsedSeconds ?? null;
  if (hasMalformedCoordinateSample) {
    return withholdRoutePaceDetail(
      workout,
      "No GPS split detail: the trace contains an invalid coordinate or elapsed time.",
      pointCount,
      0,
      null,
      firstRecordedPointElapsedSeconds,
    );
  }
  if (hasPauseOrRecordingInterruption(workout)) {
    return withholdRoutePaceDetail(
      workout,
      "No GPS split detail: a pause or recording interruption makes elapsed GPS timing different from active-recording pace.",
      pointCount,
      0,
      null,
      firstRecordedPointElapsedSeconds,
    );
  }
  if (pointCount < 2) {
    return withholdRoutePaceDetail(
      workout,
      "No GPS split detail: at least two recorded coordinate points are needed.",
      pointCount,
      0,
      null,
      firstRecordedPointElapsedSeconds,
    );
  }

  const maximumSegmentSpeed = maximumAcceptedRouteSegmentSpeed(activityType);
  let previous = points[0];
  let acceptedSegmentCount = 0;
  let routeDistanceMeters = 0;
  let nextSplitDistanceMeters = GPS_ROUTE_SPLIT_DISTANCE_METERS;
  let splitStartElapsedSeconds = previous.elapsedSeconds;
  let lastSplitDistanceMeters = 0;
  const splits: LocalRoutePaceSplit[] = [];

  for (let index = 1; index < points.length; index += 1) {
    const point = points[index];
    if (point.isGpsReacquisition) {
      return withholdRoutePaceDetail(
        workout,
        "No GPS split detail: GPS reacquired a new position, so the trace is not one continuous route.",
        pointCount,
        acceptedSegmentCount,
        null,
        firstRecordedPointElapsedSeconds,
      );
    }

    const elapsedGapSeconds = point.elapsedSeconds - previous.elapsedSeconds;
    if (elapsedGapSeconds <= 0) {
      return withholdRoutePaceDetail(
        workout,
        "No GPS split detail: route-point timestamps are not strictly increasing.",
        pointCount,
        acceptedSegmentCount,
        null,
        firstRecordedPointElapsedSeconds,
      );
    }
    if (elapsedGapSeconds > MAXIMUM_GPS_ROUTE_SPLIT_GAP_SECONDS) {
      return withholdRoutePaceDetail(
        workout,
        `No GPS split detail: the trace has a sampling gap longer than ${MAXIMUM_GPS_ROUTE_SPLIT_GAP_SECONDS} seconds.`,
        pointCount,
        acceptedSegmentCount,
        null,
        firstRecordedPointElapsedSeconds,
      );
    }

    const segmentDistanceMeters = routeDistanceBetween(previous, point);
    if (!Number.isFinite(segmentDistanceMeters)) {
      return withholdRoutePaceDetail(
        workout,
        "No GPS split detail: a route segment could not be calculated from its coordinates.",
        pointCount,
        acceptedSegmentCount,
        null,
        firstRecordedPointElapsedSeconds,
      );
    }
    if (segmentDistanceMeters / elapsedGapSeconds > maximumSegmentSpeed) {
      return withholdRoutePaceDetail(
        workout,
        "No GPS split detail: the trace contains an implausible GPS segment.",
        pointCount,
        acceptedSegmentCount,
        null,
        firstRecordedPointElapsedSeconds,
      );
    }

    const segmentStartDistanceMeters = routeDistanceMeters;
    const segmentEndDistanceMeters = routeDistanceMeters + segmentDistanceMeters;
    if (segmentDistanceMeters > 0) {
      acceptedSegmentCount += 1;
      while (nextSplitDistanceMeters <= segmentEndDistanceMeters + 0.000_001) {
        const fraction = clamp(
          (nextSplitDistanceMeters - segmentStartDistanceMeters) / segmentDistanceMeters,
          0,
          1,
        );
        const splitEndElapsedSeconds = previous.elapsedSeconds + elapsedGapSeconds * fraction;
        const splitElapsedSeconds = splitEndElapsedSeconds - splitStartElapsedSeconds;
        if (splitElapsedSeconds <= 0) {
          return withholdRoutePaceDetail(
            workout,
            "No GPS split detail: route timing cannot form a positive pace segment.",
            pointCount,
            acceptedSegmentCount,
            null,
            firstRecordedPointElapsedSeconds,
          );
        }
        splits.push({
          splitNumber: splits.length + 1,
          distanceMeters: GPS_ROUTE_SPLIT_DISTANCE_METERS,
          elapsedSeconds: splitElapsedSeconds,
          paceSecondsPerKilometre: splitElapsedSeconds,
          startElapsedSeconds: splitStartElapsedSeconds,
          endElapsedSeconds: splitEndElapsedSeconds,
          isPartial: false,
        });
        splitStartElapsedSeconds = splitEndElapsedSeconds;
        lastSplitDistanceMeters = nextSplitDistanceMeters;
        nextSplitDistanceMeters += GPS_ROUTE_SPLIT_DISTANCE_METERS;
      }
    }

    routeDistanceMeters = segmentEndDistanceMeters;
    previous = point;
  }

  if (routeDistanceMeters < MINIMUM_GPS_ROUTE_SPLIT_DISTANCE_METERS) {
    return withholdRoutePaceDetail(
      workout,
      `No GPS split detail: the continuous GPS trace needs at least ${MINIMUM_GPS_ROUTE_SPLIT_DISTANCE_METERS} m.`,
      pointCount,
      acceptedSegmentCount,
      routeDistanceMeters,
      firstRecordedPointElapsedSeconds,
    );
  }

  const partialDistanceMeters = Math.max(0, routeDistanceMeters - lastSplitDistanceMeters);
  const partialElapsedSeconds = previous.elapsedSeconds - splitStartElapsedSeconds;
  const partialSplit = partialDistanceMeters >= MINIMUM_PARTIAL_GPS_ROUTE_SPLIT_DISTANCE_METERS &&
    partialElapsedSeconds > 0
    ? {
      splitNumber: splits.length + 1,
      distanceMeters: partialDistanceMeters,
      elapsedSeconds: partialElapsedSeconds,
      paceSecondsPerKilometre: (partialElapsedSeconds * 1_000) / partialDistanceMeters,
      startElapsedSeconds: splitStartElapsedSeconds,
      endElapsedSeconds: previous.elapsedSeconds,
      isPartial: true,
    }
    : null;

  return {
    ...routePaceIdentity(workout),
    label: GPS_ROUTE_SPLIT_LABEL,
    method: GPS_ROUTE_SPLIT_METHOD,
    status: "available",
    recordedCoordinatePointCount: pointCount,
    acceptedSegmentCount,
    routeDistanceMeters,
    firstRecordedPointElapsedSeconds,
    splits,
    partialSplit,
    limitation: "Uses only continuous accepted GPS points recorded on this phone. Timing begins at the first GPS point; it does not fill signal gaps or model terrain, elevation, weather, or physiology.",
  };
}

/**
 * Produces the complete local-only analytics snapshot used by the mobile
 * dashboard. Pass a fixed `now` value when rendering or testing a snapshot.
 */
export function calculateLocalAnalytics(
  workouts: readonly WorkoutAnalyticsRecord[],
  options: LocalAnalyticsOptions = {},
): LocalAnalytics {
  const context = createContext(options);
  const { normalized, ignoredWorkoutCount } = normalizeWorkouts(workouts, context);
  return calculateFromNormalized(normalized, ignoredWorkoutCount, context);
}

/** An alias that reads naturally at call sites such as `analyzeLocalWorkouts(workouts)`. */
export const analyzeLocalWorkouts = calculateLocalAnalytics;

/** Calculate either the trailing seven- or twenty-eight-day activity summary alone. */
export function summarizeLocalActivity(
  workouts: readonly WorkoutAnalyticsRecord[],
  windowDays: ActivityWindowDays,
  options: LocalAnalyticsOptions = {},
): ActivityWindowSummary {
  const context = createContext(options);
  const { normalized } = normalizeWorkouts(workouts, context);
  return summarizeActivityWindowFromNormalized(normalized, windowDays, context);
}

/** Return the local-only estimate for every valid completed session. */
export function estimateLocalSessionLoads(
  workouts: readonly WorkoutAnalyticsRecord[],
  options: LocalAnalyticsOptions = {},
): SessionLoadEstimate[] {
  const context = createContext(options);
  const { normalized } = normalizeWorkouts(workouts, context);
  return makeLoadEntries(normalized).map((entry) => entry.estimate);
}

/** Return only the distance and conservative full-session pace bests. */
export function calculateLocalPersonalBests(
  workouts: readonly WorkoutAnalyticsRecord[],
  options: LocalAnalyticsOptions = {},
): PersonalBests {
  const context = createContext(options);
  const { normalized } = normalizeWorkouts(workouts, context);
  return calculatePersonalBestsFromNormalized(normalized);
}

/** Return consistency metrics without calculating a full dashboard snapshot. */
export function calculateLocalConsistency(
  workouts: readonly WorkoutAnalyticsRecord[],
  options: LocalAnalyticsOptions = {},
): ConsistencySummary {
  const context = createContext(options);
  const { normalized } = normalizeWorkouts(workouts, context);
  const sevenDays = summarizeActivityWindowFromNormalized(normalized, 7, context);
  const twentyEightDays = summarizeActivityWindowFromNormalized(normalized, 28, context);
  return calculateConsistencyFromNormalized(normalized, sevenDays, twentyEightDays, context);
}

/** Generate a safety-first coaching message from local workout records only. */
export function createLocalCoachSuggestion(
  workouts: readonly WorkoutAnalyticsRecord[],
  options: LocalAnalyticsOptions = {},
): LocalCoachSuggestion {
  return calculateLocalAnalytics(workouts, options).coachSuggestion;
}
