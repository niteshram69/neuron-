/**
 * Client-safe contract for the account-authored training-plan endpoints.
 *
 * This deliberately contains no fetches or credentials. The server-only API
 * client imports it to validate untrusted JSON before the values cross into a
 * browser component. Plans and planned sessions are factual, user-authored
 * calendar data; they are not generated coaching or inferred compliance.
 */
export const TRAINING_PLAN_STATUSES = ["draft", "active", "paused", "completed", "archived"] as const;
export const PLANNED_SESSION_STATUSES = ["planned", "completed", "skipped"] as const;

export type TrainingPlanStatus = (typeof TRAINING_PLAN_STATUSES)[number];
export type PlannedSessionStatus = (typeof PLANNED_SESSION_STATUSES)[number];

export type TrainingPlan = {
  id: string;
  goal_id: string | null;
  title: string;
  status: TrainingPlanStatus;
  /** Date-only values are rendered as UTC calendar dates so they cannot shift. */
  start_date: string;
  end_date: string;
  created_at: string;
  updated_at: string;
};

export type PlannedSession = {
  id: string;
  plan_id: string;
  /** The API requires a timezone-aware instant. */
  scheduled_at: string;
  activity_type: string;
  target_duration_seconds: number | null;
  target_distance_meters: number | null;
  effort_label: string;
  notes: string | null;
  status: PlannedSessionStatus;
  created_at: string;
  updated_at: string;
};

export type TrainingPlanWithSessions = TrainingPlan & {
  sessions: PlannedSession[];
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

/** Validate a strict YYYY-MM-DD value rather than accepting a shifted timestamp. */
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

function nullablePositiveInteger(value: unknown): number | null | undefined {
  if (value === null) return null;
  const candidate = finiteNumber(value);
  return candidate !== null && Number.isSafeInteger(candidate) && candidate > 0 ? candidate : undefined;
}

function nullablePositiveNumber(value: unknown): number | null | undefined {
  if (value === null) return null;
  const candidate = finiteNumber(value);
  return candidate !== null && candidate > 0 ? candidate : undefined;
}

/**
 * Validate a plan list item. A malformed record is rejected rather than
 * quietly becoming an empty account or a different date range.
 */
export function parseTrainingPlan(value: unknown): TrainingPlan | null {
  if (!isRecord(value)) return null;

  const id = nonEmptyString(value.id);
  const title = nonEmptyString(value.title);
  const goalId = value.goal_id === null ? null : nonEmptyString(value.goal_id);
  if (!id || !title ||
    (value.goal_id !== null && goalId === null) ||
    !isOneOf(value.status, TRAINING_PLAN_STATUSES) ||
    !isValidDateOnly(value.start_date) ||
    !isValidDateOnly(value.end_date) ||
    value.start_date > value.end_date ||
    !isValidTimestamp(value.created_at) ||
    !isValidTimestamp(value.updated_at)) {
    return null;
  }

  return {
    id,
    goal_id: goalId,
    title,
    status: value.status,
    start_date: value.start_date,
    end_date: value.end_date,
    created_at: value.created_at,
    updated_at: value.updated_at,
  };
}

/**
 * Validate a planned-session record against its parent plan ID. Target fields
 * preserve `null` exactly, and at least one explicit target is required.
 */
export function parsePlannedSession(value: unknown, expectedPlanId?: string): PlannedSession | null {
  if (!isRecord(value)) return null;

  const id = nonEmptyString(value.id);
  const planId = nonEmptyString(value.plan_id);
  const activityType = nonEmptyString(value.activity_type);
  const effortLabel = nonEmptyString(value.effort_label);
  const notes = value.notes === null ? null : nonEmptyString(value.notes);
  const targetDuration = nullablePositiveInteger(value.target_duration_seconds);
  const targetDistance = nullablePositiveNumber(value.target_distance_meters);
  if (!id || !planId || !activityType || !effortLabel ||
    (expectedPlanId !== undefined && planId !== expectedPlanId) ||
    (value.notes !== null && notes === null) ||
    targetDuration === undefined ||
    targetDistance === undefined ||
    (targetDuration === null && targetDistance === null) ||
    !isOneOf(value.status, PLANNED_SESSION_STATUSES) ||
    !isValidTimestamp(value.scheduled_at) ||
    !isValidTimestamp(value.created_at) ||
    !isValidTimestamp(value.updated_at)) {
    return null;
  }

  return {
    id,
    plan_id: planId,
    scheduled_at: value.scheduled_at,
    activity_type: activityType,
    target_duration_seconds: targetDuration,
    target_distance_meters: targetDistance,
    effort_label: effortLabel,
    notes,
    status: value.status,
    created_at: value.created_at,
    updated_at: value.updated_at,
  };
}

/** Keep successful list responses all-or-nothing at the trust boundary. */
export function parseTrainingPlansPayload(value: unknown): TrainingPlan[] | null {
  if (!Array.isArray(value)) return null;
  const plans = value.map(parseTrainingPlan);
  return plans.every((plan): plan is TrainingPlan => plan !== null) ? plans : null;
}

/** Keep a plan's scheduled-session list all-or-nothing and parent-scoped. */
export function parsePlannedSessionsPayload(value: unknown, planId: string): PlannedSession[] | null {
  if (!Array.isArray(value)) return null;
  const sessions = value.map((session) => parsePlannedSession(session, planId));
  return sessions.every((session): session is PlannedSession => session !== null) ? sessions : null;
}
