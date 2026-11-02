/**
 * The web workspace intentionally keeps this contract separate from the
 * server-only fetch client. That makes the untrusted JSON boundary testable
 * without exposing a server credential or importing a server-only module into
 * a client component.
 */
export const GOAL_KINDS = ["workout_count", "distance", "duration"] as const;
export const GOAL_TARGET_UNITS = ["workouts", "meters", "kilometers", "seconds", "minutes"] as const;
export const GOAL_STATUSES = ["active", "paused", "completed", "archived"] as const;

export type GoalKind = (typeof GOAL_KINDS)[number];
export type GoalTargetUnit = (typeof GOAL_TARGET_UNITS)[number];
export type GoalStatus = (typeof GOAL_STATUSES)[number];

export type GoalProgress = {
  value: number;
  unit: GoalTargetUnit;
  /** The only progress source exposed by the current API. */
  source: "account_workout_facts";
  included_workout_count: number;
};

/** Mirrors the FastAPI `GoalRead` response, not a client-side goal model. */
export type Goal = {
  id: string;
  kind: GoalKind;
  title: string;
  target_value: number;
  target_unit: GoalTargetUnit;
  activity_type: string | null;
  target_date: string | null;
  status: GoalStatus;
  created_at: string;
  updated_at: string;
  current_progress: GoalProgress | null;
};

const unitsByKind: Record<GoalKind, readonly GoalTargetUnit[]> = {
  workout_count: ["workouts"],
  distance: ["meters", "kilometers"],
  duration: ["seconds", "minutes"],
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function nonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim();
  return normalized.length > 0 ? normalized : null;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function isOneOf<T extends readonly string[]>(value: unknown, options: T): value is T[number] {
  return typeof value === "string" && (options as readonly string[]).includes(value);
}

function isValidTimestamp(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && Number.isFinite(Date.parse(value));
}

/**
 * A target date is deliberately date-only in the API. Validate the calendar
 * date rather than accepting a browser-local timestamp that could move the
 * target between days for different users.
 */
function isValidDateOnly(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(value);
  if (!match) return false;

  const [, year, month, day] = match;
  const date = new Date(`${value}T12:00:00.000Z`);
  return Number.isFinite(date.getTime()) &&
    date.getUTCFullYear() === Number(year) &&
    date.getUTCMonth() + 1 === Number(month) &&
    date.getUTCDate() === Number(day);
}

function parseProgress(value: unknown, targetUnit: GoalTargetUnit): GoalProgress | null {
  if (value === null) return null;
  if (!isRecord(value)) return null;

  const progressValue = finiteNumber(value.value);
  const includedWorkoutCount = value.included_workout_count;
  if (progressValue === null || progressValue < 0 || !isOneOf(value.unit, GOAL_TARGET_UNITS)) return null;
  if (value.unit !== targetUnit || value.source !== "account_workout_facts") return null;
  if (typeof includedWorkoutCount !== "number" ||
    !Number.isSafeInteger(includedWorkoutCount) ||
    includedWorkoutCount < 0) return null;

  return {
    value: progressValue,
    unit: value.unit,
    source: "account_workout_facts",
    included_workout_count: includedWorkoutCount,
  };
}

/**
 * Validate one `GoalRead` object at the trust boundary. Returning null rather
 * than repairing a malformed goal avoids presenting an invented target or a
 * progress value whose unit and provenance cannot be verified.
 */
export function parseGoal(value: unknown): Goal | null {
  if (!isRecord(value)) return null;

  const id = nonEmptyString(value.id);
  const title = nonEmptyString(value.title);
  const targetValue = finiteNumber(value.target_value);
  if (!id || !title || targetValue === null || targetValue <= 0 ||
    !isOneOf(value.kind, GOAL_KINDS) ||
    !isOneOf(value.target_unit, GOAL_TARGET_UNITS) ||
    !unitsByKind[value.kind].includes(value.target_unit) ||
    !isOneOf(value.status, GOAL_STATUSES) ||
    !isValidTimestamp(value.created_at) ||
    !isValidTimestamp(value.updated_at)) {
    return null;
  }

  const activityType = value.activity_type;
  const normalizedActivityType = activityType === null ? null : nonEmptyString(activityType);
  if (activityType !== null && normalizedActivityType === null) return null;
  if (value.target_date !== null && !isValidDateOnly(value.target_date)) return null;

  const progress = parseProgress(value.current_progress, value.target_unit);
  // `current_progress` may legitimately be null. Any other malformed value
  // must reject the complete response rather than becoming a misleading zero.
  if (value.current_progress !== null && progress === null) return null;

  return {
    id,
    kind: value.kind,
    title,
    target_value: targetValue,
    target_unit: value.target_unit,
    activity_type: normalizedActivityType,
    target_date: value.target_date,
    status: value.status,
    created_at: value.created_at,
    updated_at: value.updated_at,
    current_progress: progress,
  };
}

/**
 * The goal list is all-or-nothing. A successful HTTP response containing a
 * malformed item is not evidence that the account has no more goals, so the
 * caller treats it as unavailable instead of silently dropping it.
 */
export function parseGoalsPayload(value: unknown): Goal[] | null {
  if (!Array.isArray(value)) return null;

  const goals = value.map(parseGoal);
  return goals.every((goal): goal is Goal => goal !== null) ? goals : null;
}
