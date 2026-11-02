import type { LocalGoalDefinition, LocalGoalMetric, LocalGoalWindow } from "./local-goals";
import type { WorkoutActivityType } from "../types/workout";

/**
 * A personal challenge is deliberately an adapter over a fixed local goal,
 * rather than a separate award, ranking, or social system. This keeps all
 * progress attributable to completed on-device workouts and makes deletion
 * immediately visible without an archive or server reconciliation path.
 */
export const LOCAL_PERSONAL_CHALLENGE_DURATION_DAYS = 28;
export const LOCAL_PERSONAL_CHALLENGE_ID_PREFIX = "neuron-challenge-v1";

export const LOCAL_PERSONAL_CHALLENGE_LIMITATION =
  "Personal challenges are private objectives chosen on this phone. Progress uses retained completed local workouts inside a fixed 28-day window; it is not shared competition, a forecast, a fitness or readiness score, coaching, or medical advice." as const;

export type LocalPersonalChallengeScope = "all" | "running";

export type LocalPersonalChallengePreset = Readonly<{
  id: "sessions" | "distance" | "active_time" | "running_distance";
  scope: LocalPersonalChallengeScope;
  metric: LocalGoalMetric;
  target: number;
  title: string;
  shortLabel: string;
  activityTypes?: readonly WorkoutActivityType[];
}>;

const PERSONAL_CHALLENGE_PRESET_LIST: readonly LocalPersonalChallengePreset[] = [
  Object.freeze({
    id: "sessions",
    scope: "all",
    metric: "workout_count",
    target: 12,
    title: "12 sessions in 28 days",
    shortLabel: "12 sessions",
  }),
  Object.freeze({
    id: "distance",
    scope: "all",
    metric: "distance_meters",
    target: 30_000,
    title: "30 km in 28 days",
    shortLabel: "30 km",
  }),
  Object.freeze({
    id: "active_time",
    scope: "all",
    metric: "moving_duration_seconds",
    target: 14_400,
    title: "240 active min in 28 days",
    shortLabel: "240 min",
  }),
  Object.freeze({
    id: "running_distance",
    scope: "running",
    metric: "distance_meters",
    target: 20_000,
    title: "20 km of running in 28 days",
    shortLabel: "20 km run",
    activityTypes: Object.freeze(["running"] as const),
  }),
];

/** A small original set of optional solo objectives; callers cannot create a hidden target taxonomy. */
export const LOCAL_PERSONAL_CHALLENGE_PRESETS = Object.freeze([...PERSONAL_CHALLENGE_PRESET_LIST]);

export type LocalPersonalChallengeNow = Date | string | number;

const CHALLENGE_ID = new RegExp(
  `^${LOCAL_PERSONAL_CHALLENGE_ID_PREFIX}-([1-9]\\d{11,15})-(workout_count|distance_meters|moving_duration_seconds)-(all|running)$`,
  "u",
);

type PersonalChallengeIdentity = {
  startsAtMs: number;
  metric: LocalGoalMetric;
  scope: LocalPersonalChallengeScope;
};

function resolveNow(value: LocalPersonalChallengeNow | undefined): Date {
  const resolved = value === undefined
    ? new Date()
    : value instanceof Date
      ? new Date(value.getTime())
      : new Date(value);
  if (!Number.isFinite(resolved.getTime())) {
    throw new RangeError("A personal challenge needs a valid local creation time.");
  }
  return resolved;
}

function personalChallengeIdentity(value: unknown): PersonalChallengeIdentity | null {
  if (typeof value !== "string") return null;
  const match = CHALLENGE_ID.exec(value);
  if (!match) return null;
  const [, startsAtRaw, metricRaw, scopeRaw] = match;
  const startsAtMs = Number(startsAtRaw);
  if (!Number.isSafeInteger(startsAtMs) || startsAtMs <= 0 || !Number.isFinite(new Date(startsAtMs).getTime())) return null;
  if (metricRaw !== "workout_count" && metricRaw !== "distance_meters" && metricRaw !== "moving_duration_seconds") return null;
  if (scopeRaw !== "all" && scopeRaw !== "running") return null;
  if (scopeRaw === "running" && metricRaw !== "distance_meters") return null;
  return { startsAtMs, metric: metricRaw, scope: scopeRaw };
}

function knownPreset(value: LocalPersonalChallengePreset): LocalPersonalChallengePreset {
  const preset = PERSONAL_CHALLENGE_PRESET_LIST.find((candidate) => candidate.id === value.id);
  if (!preset) {
    throw new RangeError("Personal challenges must use one of Neuron's local preset definitions.");
  }
  return preset;
}

function scopeForPreset(preset: LocalPersonalChallengePreset): LocalPersonalChallengeScope {
  return preset.scope;
}

/**
 * Returns exact, persisted instant bounds for 28 inclusive local civil days.
 * Calendar `setDate` keeps the window truthful through DST transitions rather
 * than assuming every day lasts exactly 24 hours.
 */
export function createLocalPersonalChallengeWindow(
  now: LocalPersonalChallengeNow = new Date(),
): LocalGoalWindow {
  const start = resolveNow(now);
  start.setHours(0, 0, 0, 0);
  const end = new Date(start);
  end.setDate(end.getDate() + LOCAL_PERSONAL_CHALLENGE_DURATION_DAYS - 1);
  end.setHours(23, 59, 59, 999);
  return { startsAt: start.toISOString(), endsAt: end.toISOString() };
}

/**
 * Builds one idempotent exact-window challenge. Its ID contains the persisted
 * window-start instant rather than only a local date, so a device timezone
 * change can never overwrite a previously fixed challenge window. The target
 * remains omitted so a revised preset replaces the same exact-window choice.
 */
export function localPersonalChallengeFromPreset(
  input: LocalPersonalChallengePreset,
  now: LocalPersonalChallengeNow = new Date(),
): LocalGoalDefinition {
  const preset = knownPreset(input);
  const resolvedNow = resolveNow(now);
  const window = createLocalPersonalChallengeWindow(resolvedNow);
  const startsAtMs = new Date(window.startsAt).getTime();
  if (!Number.isSafeInteger(startsAtMs) || startsAtMs <= 0) {
    throw new RangeError("A personal challenge needs a safe persisted start instant.");
  }
  const scope = scopeForPreset(preset);
  return {
    goalId: `${LOCAL_PERSONAL_CHALLENGE_ID_PREFIX}-${startsAtMs}-${preset.metric}-${scope}`,
    metric: preset.metric,
    target: preset.target,
    window,
    activityTypes: preset.activityTypes,
    title: preset.title,
  };
}

/** Recognizes only the versioned personal-challenge IDs this adapter creates. */
export function isLocalPersonalChallengeId(value: unknown): value is string {
  return personalChallengeIdentity(value) !== null;
}

/**
 * Classifies a persisted goal by its strict versioned identity and exact stored
 * start instant, not mutable display copy. A malformed/imported identifier can
 * therefore never relabel an unrelated local goal as a challenge.
 */
export function isLocalPersonalChallenge(value: unknown): boolean {
  if (typeof value !== "object" || value === null || !("goalId" in value) || !("window" in value)) return false;
  const record = value as { goalId?: unknown; metric?: unknown; activityTypes?: unknown; window?: unknown };
  const identity = personalChallengeIdentity(record.goalId);
  if (!identity || typeof record.window !== "object" || record.window === null || !("startsAt" in record.window)) return false;
  const startsAt = (record.window as { startsAt?: unknown }).startsAt;
  if (typeof startsAt !== "string" || new Date(startsAt).getTime() !== identity.startsAtMs || record.metric !== identity.metric) return false;
  if (identity.scope === "all") return record.activityTypes === undefined;
  return Array.isArray(record.activityTypes) && record.activityTypes.length === 1 && record.activityTypes[0] === "running";
}
