import type {
  ApiConnection,
  GoalApiResult,
  TrainingPlansApiResult,
  Workout,
  WorkoutApiResult,
  WorkoutSample,
} from "./neuron-api";
import type { Goal, GoalTargetUnit } from "./goals";
import type { TrainingPlanWithSessions } from "./training-plans";

export type WorkspaceSeed = {
  workouts: Workout[];
  connection: ApiConnection;
  usingDemoData: boolean;
  goals: Goal[];
  goalsConnection: ApiConnection;
  trainingPlans: TrainingPlanWithSessions[];
  trainingPlansConnection: ApiConnection;
};

export type RouteMarker = {
  x: number;
  y: number;
};

/**
 * Coordinates are projected only for the small SVG preview. The underlying
 * latitude and longitude are never replaced with a decorative route.
 */
export type RoutePreview = {
  /** One SVG polyline per uninterrupted GPS trace. */
  paths: readonly string[];
  start: RouteMarker;
  finish: RouteMarker;
  coordinateCount: number;
  /** Explicit GPS reacquisition boundaries retained from the source workout. */
  discontinuityCount: number;
};

export const FALLBACK_WORKOUT_TIME_ZONE = "UTC";

type DemoWorkoutInput = {
  id: string;
  offsetDays: number;
  activity: string;
  duration: number;
  distance: number | null;
  heartRate: number | null;
  route?: boolean;
};

function dateBefore(now: Date, offsetDays: number, hour = 6): string {
  const date = new Date(now);
  date.setDate(date.getDate() - offsetDays);
  date.setHours(hour, 30, 0, 0);
  return date.toISOString();
}

function addSeconds(isoDate: string, seconds: number): string {
  return new Date(Date.parse(isoDate) + seconds * 1_000).toISOString();
}

function makeRoute(heartRate: number | null): WorkoutSample[] {
  return [
    { elapsed_seconds: 0, heart_rate_bpm: heartRate ? heartRate - 12 : null, latitude: 12.9708, longitude: 77.5938, accuracy_meters: 5 },
    { elapsed_seconds: 360, heart_rate_bpm: heartRate ? heartRate - 5 : null, latitude: 12.9724, longitude: 77.5951, accuracy_meters: 5 },
    { elapsed_seconds: 720, heart_rate_bpm: heartRate, latitude: 12.9741, longitude: 77.5964, accuracy_meters: 6 },
    { elapsed_seconds: 1_080, heart_rate_bpm: heartRate ? heartRate + 3 : null, latitude: 12.9757, longitude: 77.5952, accuracy_meters: 6 },
    { elapsed_seconds: 1_440, heart_rate_bpm: heartRate ? heartRate + 1 : null, latitude: 12.9742, longitude: 77.5939, accuracy_meters: 5 },
    { elapsed_seconds: 1_800, heart_rate_bpm: heartRate ? heartRate - 4 : null, latitude: 12.9708, longitude: 77.5938, accuracy_meters: 5 },
  ];
}

/**
 * The sample dataset exists solely to make the workspace reviewable before a
 * device sync occurs. It is always called out in the interface as sample data.
 */
export function createDemoWorkouts(now = new Date()): Workout[] {
  const inputs: DemoWorkoutInput[] = [
    { id: "sample-run-today", offsetDays: 0, activity: "running", duration: 1_846, distance: 5_020, heartRate: 142, route: true },
    { id: "sample-walk-1", offsetDays: 1, activity: "walking", duration: 2_250, distance: 3_110, heartRate: 108 },
    { id: "sample-run-2", offsetDays: 3, activity: "running", duration: 2_610, distance: 6_040, heartRate: 148 },
    { id: "sample-cycle", offsetDays: 5, activity: "cycling", duration: 3_720, distance: 16_400, heartRate: 132 },
    { id: "sample-strength", offsetDays: 6, activity: "strength_training", duration: 2_400, distance: null, heartRate: null },
  ];

  return inputs.map((input) => {
    const startedAt = dateBefore(now, input.offsetDays);
    const samples = input.route ? makeRoute(input.heartRate) : [];
    return {
      id: input.id,
      device_id: "sample-android-device",
      source: "mobile",
      activity_type: input.activity,
      started_at: startedAt,
      ended_at: addSeconds(startedAt, input.duration),
      duration_seconds: input.duration,
      distance_meters: input.distance,
      timezone: "Asia/Kolkata",
      sample_count: samples.length,
      samples,
    };
  });
}

export function createWorkspaceSeed(
  result: WorkoutApiResult,
  goalResult: GoalApiResult,
  trainingPlanResult: TrainingPlansApiResult,
): WorkspaceSeed {
  if (result.connection.state === "connected") {
    return {
      workouts: result.workouts,
      connection: result.connection,
      usingDemoData: false,
      goals: goalResult.goals,
      goalsConnection: goalResult.connection,
      trainingPlans: trainingPlanResult.plans,
      trainingPlansConnection: trainingPlanResult.connection,
    };
  }

  return {
    workouts: createDemoWorkouts(),
    connection: result.connection,
    usingDemoData: true,
    goals: goalResult.goals,
    goalsConnection: goalResult.connection,
    trainingPlans: trainingPlanResult.plans,
    trainingPlansConnection: trainingPlanResult.connection,
  };
}

export function displayName(value: string): string {
  return value.replace(/_/g, " ").replace(/\b\w/g, (character) => character.toUpperCase());
}

export function formatDistance(meters: number | null, fractionDigits = 1): string {
  if (meters === null || meters <= 0) return "—";
  return `${(meters / 1_000).toFixed(fractionDigits)} km`;
}

export function formatDistanceNumber(meters: number | null, fractionDigits = 1): string {
  if (meters === null || meters <= 0) return "—";
  return (meters / 1_000).toFixed(fractionDigits);
}

function formatGoalNumber(value: number): string {
  return new Intl.NumberFormat("en-IN", {
    maximumFractionDigits: 2,
  }).format(value);
}

/** Format API-supplied facts in the unit the account goal actually uses. */
export function formatGoalValue(value: number, unit: GoalTargetUnit): string {
  const formatted = formatGoalNumber(value);
  switch (unit) {
    case "workouts": return `${formatted} ${value === 1 ? "workout" : "workouts"}`;
    case "meters": return `${formatted} m`;
    case "kilometers": return `${formatted} km`;
    case "seconds": return `${formatted} ${value === 1 ? "second" : "seconds"}`;
    case "minutes": return `${formatted} ${value === 1 ? "minute" : "minutes"}`;
  }
}

/**
 * This deliberately returns null when the API has no current progress. The UI
 * must not substitute a calculation from its visible activity list because
 * account scope and server retention rules may differ from that list.
 */
export function goalProgressPercent(goal: Goal): number | null {
  const progress = goal.current_progress;
  if (!progress || goal.target_value <= 0) return null;
  return Math.min(Math.max((progress.value / goal.target_value) * 100, 0), 100);
}

/** Render a date-only goal deadline in UTC so it never shifts calendar days. */
export function formatGoalTargetDate(value: string | null): string {
  if (value === null) return "No target date";
  const date = new Date(`${value}T12:00:00.000Z`);
  if (Number.isNaN(date.getTime())) return "Unknown target date";
  return new Intl.DateTimeFormat("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(date);
}

/**
 * Scheduled sessions are API timestamps rather than browser-local choices.
 * Render them in UTC until the account profile has an explicit display-zone
 * preference, so a browser setting cannot silently move the planned date.
 */
export function formatPlannedSessionTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Unknown time";
  return new Intl.DateTimeFormat("en-IN", {
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
    timeZone: "UTC",
    timeZoneName: "short",
  }).format(date);
}

export function formatDuration(totalSeconds: number): string {
  const hours = Math.floor(totalSeconds / 3_600);
  const minutes = Math.floor((totalSeconds % 3_600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return `${hours}h ${String(minutes).padStart(2, "0")}m`;
  if (minutes > 0) return `${minutes}m ${String(seconds).padStart(2, "0")}s`;
  return `${seconds}s`;
}

export function formatPace(durationSeconds: number, distanceMeters: number | null): string {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0 || distanceMeters === null || distanceMeters < 50) return "—";
  const secondsPerKilometre = Math.round(durationSeconds / (distanceMeters / 1_000));
  const minutes = Math.floor(secondsPerKilometre / 60);
  const seconds = secondsPerKilometre % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")} /km`;
}

function optionalSessionSeconds(value: number | null | undefined, durationSeconds: number): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > durationSeconds) return null;
  return value;
}

type VerifiedWorkoutTiming = {
  durationSeconds: number;
  movingSeconds: number | null;
  pausedSeconds: number | null;
};

function verifiedWorkoutTiming(workout: Workout): VerifiedWorkoutTiming {
  const durationSeconds = Number.isFinite(workout.duration_seconds) && workout.duration_seconds >= 0
    ? workout.duration_seconds
    : 0;
  const movingSeconds = optionalSessionSeconds(workout.moving_seconds, durationSeconds);
  const pausedSeconds = optionalSessionSeconds(workout.paused_duration_seconds, durationSeconds);
  if (movingSeconds !== null && pausedSeconds !== null && movingSeconds + pausedSeconds > durationSeconds) {
    return { durationSeconds, movingSeconds: null, pausedSeconds: null };
  }
  return { durationSeconds, movingSeconds, pausedSeconds };
}

/**
 * Select the duration appropriate for pace and the transparent duration-load
 * proxy. Newer workouts provide active/moving time directly, or enough pause
 * time to derive it. Legacy uploads retain their wall-duration behavior.
 */
export function workoutMovingSeconds(workout: Workout): number {
  const { durationSeconds, movingSeconds, pausedSeconds } = verifiedWorkoutTiming(workout);
  if (movingSeconds !== null) return movingSeconds;
  return pausedSeconds === null ? durationSeconds : durationSeconds - pausedSeconds;
}

/** Whether the pace/load duration is active time rather than a legacy fallback. */
export function hasRecordedMovingTime(workout: Workout): boolean {
  const { movingSeconds, pausedSeconds } = verifiedWorkoutTiming(workout);
  return movingSeconds !== null || pausedSeconds !== null;
}

export function workoutPaceTimeLabel(workout: Workout): "moving time" | "elapsed time" {
  return hasRecordedMovingTime(workout) ? "moving time" : "elapsed time";
}

export function paceSecondsPerKilometre(workout: Workout): number | null {
  const durationSeconds = workoutMovingSeconds(workout);
  if (durationSeconds <= 0 || workout.distance_meters === null || workout.distance_meters < 50) return null;
  return durationSeconds / (workout.distance_meters / 1_000);
}

export function formatWorkoutPace(workout: Workout): string {
  return formatPace(workoutMovingSeconds(workout), workout.distance_meters);
}

export function averageHeartRate(samples: WorkoutSample[]): number | null {
  const readings = samples
    .map((sample) => sample.heart_rate_bpm)
    .filter((reading): reading is number => reading !== null);
  if (readings.length === 0) return null;
  return Math.round(readings.reduce((sum, reading) => sum + reading, 0) / readings.length);
}

/**
 * A workout's timezone is part of the activity record, rather than a browser
 * preference. Fall back to UTC if a legacy or malformed record has no usable
 * IANA zone so the same record does not move dates across devices.
 */
export function resolveWorkoutTimeZone(timeZone: string | null | undefined): string {
  const candidate = timeZone?.trim();
  if (!candidate) return FALLBACK_WORKOUT_TIME_ZONE;

  try {
    new Intl.DateTimeFormat("en-IN", { timeZone: candidate }).format();
    return candidate;
  } catch {
    return FALLBACK_WORKOUT_TIME_ZONE;
  }
}

export function formatActivityDate(value: string, timeZone?: string | null): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Unknown date";
  return new Intl.DateTimeFormat("en-IN", {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: resolveWorkoutTimeZone(timeZone),
  }).format(date);
}

export function formatTime(value: string, timeZone?: string | null): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("en-IN", {
    hour: "numeric",
    minute: "2-digit",
    timeZone: resolveWorkoutTimeZone(timeZone),
  }).format(date);
}

/**
 * A stable calendar-day key for charts and activity grouping. Calculating it
 * in the workout's recorded timezone prevents the browser's timezone from
 * moving a late-night session into a different day.
 */
export function workoutCalendarDateKey(value: string, timeZone?: string | null): string | null {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;

  const parts = new Intl.DateTimeFormat("en-US", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    timeZone: resolveWorkoutTimeZone(timeZone),
  }).formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((candidate) => candidate.type === type)?.value;
  const year = part("year");
  const month = part("month");
  const day = part("day");

  return year && month && day ? `${year}-${month}-${day}` : null;
}

type RecordedRouteCoordinate = {
  latitude: number;
  longitude: number;
  isGpsReacquisition: boolean;
};

function isValidRouteCoordinate(sample: WorkoutSample): sample is WorkoutSample & { latitude: number; longitude: number } {
  return typeof sample.latitude === "number" &&
    Number.isFinite(sample.latitude) &&
    sample.latitude >= -90 &&
    sample.latitude <= 90 &&
    typeof sample.longitude === "number" &&
    Number.isFinite(sample.longitude) &&
    sample.longitude >= -180 &&
    sample.longitude <= 180;
}

function recordedRouteCoordinates(samples: WorkoutSample[]): RecordedRouteCoordinate[] {
  return samples
    .filter(isValidRouteCoordinate)
    .map(({ latitude, longitude, is_gps_reacquisition }) => ({
      latitude,
      longitude,
      isGpsReacquisition: is_gps_reacquisition === true,
    }));
}

/**
 * Creates a preview only from recorded, geographically valid coordinates.
 * Reacquisition markers split SVG polylines before the marked coordinate so a
 * rejected GPS jump never becomes an invented connector in the web preview.
 */
export function getRoutePreview(samples: WorkoutSample[]): RoutePreview | null {
  const coordinates = recordedRouteCoordinates(samples);

  if (coordinates.length < 2) return null;

  const latitudes = coordinates.map(({ latitude }) => latitude);
  const longitudes = coordinates.map(({ longitude }) => longitude);
  const minLatitude = Math.min(...latitudes);
  const maxLatitude = Math.max(...latitudes);
  const minLongitude = Math.min(...longitudes);
  const maxLongitude = Math.max(...longitudes);

  const projectCoordinate = ({ latitude, longitude }: RecordedRouteCoordinate): RouteMarker => {
    const x = 22 + ((longitude - minLongitude) / (maxLongitude - minLongitude || 1)) * 190;
    const y = 160 - ((latitude - minLatitude) / (maxLatitude - minLatitude || 1)) * 118;
    return { x: Number(x.toFixed(1)), y: Number(y.toFixed(1)) };
  };
  const projectedCoordinates = coordinates.map(projectCoordinate);
  const start = projectedCoordinates[0];
  const finish = projectedCoordinates[projectedCoordinates.length - 1];

  const routeComponents: RecordedRouteCoordinate[][] = [];
  let component: RecordedRouteCoordinate[] = [];
  let discontinuityCount = 0;
  for (const coordinate of coordinates) {
    if (coordinate.isGpsReacquisition && component.length > 0) {
      routeComponents.push(component);
      component = [];
      discontinuityCount += 1;
    }
    component.push(coordinate);
  }
  if (component.length > 0) routeComponents.push(component);

  return {
    // A component with one point intentionally has no line. Its marker still
    // participates in the bounds and start/finish evidence above.
    paths: routeComponents
      .filter((candidate) => candidate.length >= 2)
      .map((candidate) => candidate.map(projectCoordinate).map(({ x, y }) => `${x},${y}`).join(" ")),
    start,
    finish,
    coordinateCount: projectedCoordinates.length,
    discontinuityCount,
  };
}

export function totalDistance(workouts: Workout[]): number {
  return workouts.reduce((total, workout) => total + (workout.distance_meters ?? 0), 0);
}

export function totalDuration(workouts: Workout[]): number {
  return workouts.reduce((total, workout) => total + workout.duration_seconds, 0);
}

/** A transparent, non-physiological workload proxy until the V1 model exists. */
export function durationLoad(workout: Workout): number {
  const intensity = workout.activity_type === "running" ? 1.18 : workout.activity_type === "cycling" ? 1 : 0.8;
  return Math.round((workoutMovingSeconds(workout) / 60) * intensity);
}
