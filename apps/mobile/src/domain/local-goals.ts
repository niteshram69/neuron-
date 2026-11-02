import type { LocalWorkoutSummary, WorkoutActivityType } from "../types/workout";

/**
 * Local goals are deliberately a pure, on-device calculation. A goal has an
 * explicit fixed time window and only completed workout summaries can advance
 * it. There is no projected completion date, physiological interpretation, or
 * server-owned state hidden behind these values.
 */

export const LOCAL_GOAL_PROGRESS_SOURCE = "on_device" as const;

export const LOCAL_GOAL_PROGRESS_LIMITATION =
  "Progress counts only completed local workout summaries in the goal's explicit time window. It does not predict performance or measure heart rate, recovery, readiness, injury risk, or physiology." as const;

export type LocalGoalMetric =
  | "workout_count"
  | "distance_meters"
  | "moving_duration_seconds";

export type LocalGoalMetricUnit = "sessions" | "meters" | "seconds";

/**
 * Both bounds are instants and inclusive. A completed workout counts based on
 * its `startedAt` instant, which is the timestamp available in a lightweight
 * local summary. This avoids guessing when a cross-boundary workout ended.
 */
export type LocalGoalWindow = {
  startsAt: string;
  endsAt: string;
};

/**
 * A fixed local goal definition. `activityTypes` omitted means running,
 * walking, and cycling all count; a supplied list narrows that set.
 */
export type LocalGoalDefinition = {
  goalId: string;
  metric: LocalGoalMetric;
  target: number;
  window: LocalGoalWindow;
  activityTypes?: readonly WorkoutActivityType[];
  /** Optional UI copy; calculations never derive meaning from this field. */
  title?: string;
};

export type LocalGoalOutcome = "invalid" | "not_started" | "in_progress" | "achieved" | "missed";

/**
 * Goal results keep their original outcome semantics:
 *
 * - `achieved` wins permanently once the target was met in its own window,
 *   including when someone reviews the goal after its deadline.
 * - `missed` is only returned after the deadline for a target that was never
 *   met.
 * - `in_progress` is descriptive, not an on-track prediction.
 */
export const LOCAL_GOAL_OUTCOME_SEMANTICS: Readonly<Record<LocalGoalOutcome, string>> = Object.freeze({
  invalid: "The goal definition cannot be evaluated and is never treated as a missed goal.",
  not_started: "The goal window has not started yet, so no progress is credited before it begins.",
  in_progress: "The goal window is open and the explicit target has not been met yet; this is not a prediction.",
  achieved: "The target was met by completed local workouts inside the original goal window.",
  missed: "The original goal window ended before its explicit target was met.",
});

export type LocalGoalValidationIssueCode =
  | "missing_goal_id"
  | "unsupported_metric"
  | "invalid_target"
  | "invalid_window"
  | "reversed_window"
  | "invalid_activity_types";

export type LocalGoalValidationIssue = {
  code: LocalGoalValidationIssueCode;
  message: string;
};

export type LocalGoalProgressDiagnostics = {
  inputWorkoutCount: number;
  eligibleWorkoutCount: number;
  countedWorkoutCount: number;
  zeroValueWorkoutCount: number;
  excludedIncompleteWorkoutCount: number;
  excludedFutureWorkoutCount: number;
  excludedOutsideWindowWorkoutCount: number;
  excludedActivityWorkoutCount: number;
  invalidWorkoutCount: number;
  duplicateWorkoutIdCount: number;
};

export type LocalGoalProgress = {
  definition: LocalGoalDefinition;
  source: typeof LOCAL_GOAL_PROGRESS_SOURCE;
  metric: LocalGoalMetric | null;
  unit: LocalGoalMetricUnit | null;
  targetValue: number | null;
  completedValue: number;
  remainingValue: number | null;
  /** Uncapped ratio; values above 1 transparently show over-completion. */
  completionRatio: number | null;
  /** `null` unless local workout chronology shows when the target was reached. */
  achievedAt: string | null;
  outcome: LocalGoalOutcome;
  countedWorkoutIds: readonly string[];
  diagnostics: LocalGoalProgressDiagnostics;
  validationIssues: readonly LocalGoalValidationIssue[];
  limitation: typeof LOCAL_GOAL_PROGRESS_LIMITATION;
};

export type LocalGoalEvaluationOptions = {
  /** Defaults to the device's current time. Supply a value for reproducible results. */
  now?: Date | string | number;
};

type CandidateWorkout = {
  workoutId: string;
  startedAtMs: number;
  contribution: number;
};

type MutableDiagnostics = {
  -readonly [Key in keyof LocalGoalProgressDiagnostics]: number;
};

const SUPPORTED_ACTIVITY_TYPES: readonly WorkoutActivityType[] = ["running", "walking", "cycling"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isActivityType(value: unknown): value is WorkoutActivityType {
  return value === "running" || value === "walking" || value === "cycling";
}

function isGoalMetric(value: unknown): value is LocalGoalMetric {
  return value === "workout_count" || value === "distance_meters" || value === "moving_duration_seconds";
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function parseInstant(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const milliseconds = Date.parse(value);
  return Number.isFinite(milliseconds) ? milliseconds : null;
}

function metricUnit(metric: LocalGoalMetric): LocalGoalMetricUnit {
  switch (metric) {
    case "workout_count":
      return "sessions";
    case "distance_meters":
      return "meters";
    case "moving_duration_seconds":
      return "seconds";
  }
}

function validTarget(metric: LocalGoalMetric, value: unknown): boolean {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return false;
  return metric !== "workout_count" || Number.isInteger(value);
}

function emptyDiagnostics(inputWorkoutCount: number): MutableDiagnostics {
  return {
    inputWorkoutCount,
    eligibleWorkoutCount: 0,
    countedWorkoutCount: 0,
    zeroValueWorkoutCount: 0,
    excludedIncompleteWorkoutCount: 0,
    excludedFutureWorkoutCount: 0,
    excludedOutsideWindowWorkoutCount: 0,
    excludedActivityWorkoutCount: 0,
    invalidWorkoutCount: 0,
    duplicateWorkoutIdCount: 0,
  };
}

function cloneDiagnostics(diagnostics: MutableDiagnostics): LocalGoalProgressDiagnostics {
  return { ...diagnostics };
}

function parseEvaluationNow(value: LocalGoalEvaluationOptions["now"]): number {
  const now = value === undefined ? Date.now() : value instanceof Date ? value.getTime() : new Date(value).getTime();
  if (!Number.isFinite(now)) {
    throw new RangeError("Local goal evaluation requires a valid `now` instant.");
  }
  return now;
}

function duplicateWorkoutIds(workouts: readonly LocalWorkoutSummary[]): ReadonlySet<string> {
  const occurrences = new Map<string, number>();
  for (const rawWorkout of workouts) {
    const workout = rawWorkout as unknown;
    if (!isRecord(workout) || !isNonEmptyString(workout.workoutId)) continue;
    const workoutId = workout.workoutId.trim();
    occurrences.set(workoutId, (occurrences.get(workoutId) ?? 0) + 1);
  }
  return new Set([...occurrences].filter(([, count]) => count > 1).map(([workoutId]) => workoutId));
}

/** Returns the raw metric contribution for one summary, or `null` when malformed. */
export function localGoalMetricValue(
  workout: Pick<LocalWorkoutSummary, "distanceMeters" | "movingSeconds">,
  metric: LocalGoalMetric,
): number | null {
  if (metric === "workout_count") return 1;

  const value = metric === "distance_meters" ? workout.distanceMeters : workout.movingSeconds;
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

export function localGoalMetricUnit(metric: LocalGoalMetric): LocalGoalMetricUnit {
  return metricUnit(metric);
}

export function localGoalMetricLabel(metric: LocalGoalMetric): string {
  switch (metric) {
    case "workout_count":
      return "Completed sessions";
    case "distance_meters":
      return "Distance";
    case "moving_duration_seconds":
      return "Active duration";
  }
}

/**
 * Validate a definition without modifying it. Callers can present these exact
 * issues in a local editor before ever saving a goal.
 */
export function validateLocalGoalDefinition(goal: unknown): readonly LocalGoalValidationIssue[] {
  if (!isRecord(goal)) {
    return [{ code: "missing_goal_id", message: "A local goal must be an object with a non-empty goalId." }];
  }

  const issues: LocalGoalValidationIssue[] = [];
  if (!isNonEmptyString(goal.goalId)) {
    issues.push({ code: "missing_goal_id", message: "A local goal requires a non-empty goalId." });
  }

  if (!isGoalMetric(goal.metric)) {
    issues.push({ code: "unsupported_metric", message: "Goal metric must be workout_count, distance_meters, or moving_duration_seconds." });
  } else if (!validTarget(goal.metric, goal.target)) {
    issues.push({
      code: "invalid_target",
      message: goal.metric === "workout_count"
        ? "A session-count goal target must be a positive whole number."
        : "A distance or active-duration goal target must be a positive finite number.",
    });
  }

  const window = isRecord(goal.window) ? goal.window : null;
  const startsAtMs = window ? parseInstant(window.startsAt) : null;
  const endsAtMs = window ? parseInstant(window.endsAt) : null;
  if (startsAtMs === null || endsAtMs === null) {
    issues.push({ code: "invalid_window", message: "Goal window requires valid startsAt and endsAt instants." });
  } else if (endsAtMs < startsAtMs) {
    issues.push({ code: "reversed_window", message: "Goal window endsAt must be on or after startsAt." });
  }

  if (goal.activityTypes !== undefined) {
    if (!Array.isArray(goal.activityTypes) || goal.activityTypes.length === 0) {
      issues.push({ code: "invalid_activity_types", message: "activityTypes must be omitted or contain one or more supported activities." });
    } else {
      const uniqueActivities = new Set<string>();
      let hasInvalidActivity = false;
      for (const activityType of goal.activityTypes) {
        if (!isActivityType(activityType) || uniqueActivities.has(activityType)) {
          hasInvalidActivity = true;
          break;
        }
        uniqueActivities.add(activityType);
      }
      if (hasInvalidActivity) {
        issues.push({
          code: "invalid_activity_types",
          message: "activityTypes may contain each supported activity at most once.",
        });
      }
    }
  }

  return issues;
}

function invalidProgress(
  definition: LocalGoalDefinition,
  diagnostics: MutableDiagnostics,
  validationIssues: readonly LocalGoalValidationIssue[],
): LocalGoalProgress {
  return {
    definition,
    source: LOCAL_GOAL_PROGRESS_SOURCE,
    metric: null,
    unit: null,
    targetValue: null,
    completedValue: 0,
    remainingValue: null,
    completionRatio: null,
    achievedAt: null,
    outcome: "invalid",
    countedWorkoutIds: [],
    diagnostics: cloneDiagnostics(diagnostics),
    validationIssues,
    limitation: LOCAL_GOAL_PROGRESS_LIMITATION,
  };
}

function compareCandidates(left: CandidateWorkout, right: CandidateWorkout): number {
  if (left.startedAtMs !== right.startedAtMs) return left.startedAtMs - right.startedAtMs;
  return left.workoutId.localeCompare(right.workoutId);
}

/**
 * Evaluate one fixed local goal from canonical workout summaries. The function
 * is intentionally side-effect free, making it safe for both the recorder UI
 * and a future offline sync conflict resolver.
 */
export function evaluateLocalGoal(
  definition: LocalGoalDefinition,
  workouts: readonly LocalWorkoutSummary[],
  options: LocalGoalEvaluationOptions = {},
): LocalGoalProgress {
  const diagnostics = emptyDiagnostics(workouts.length);
  const validationIssues = validateLocalGoalDefinition(definition);
  if (validationIssues.length > 0) return invalidProgress(definition, diagnostics, validationIssues);

  // Validation above establishes this shape without silently rewriting a goal.
  const metric = definition.metric;
  const target = definition.target;
  const startsAtMs = parseInstant(definition.window.startsAt)!;
  const endsAtMs = parseInstant(definition.window.endsAt)!;
  const nowMs = parseEvaluationNow(options.now);
  const allowedActivities = new Set<WorkoutActivityType>(definition.activityTypes ?? SUPPORTED_ACTIVITY_TYPES);
  const duplicateIds = duplicateWorkoutIds(workouts);
  const candidates: CandidateWorkout[] = [];

  for (const rawWorkout of workouts) {
    const workout = rawWorkout as unknown;
    if (!isRecord(workout) || !isNonEmptyString(workout.workoutId)) {
      diagnostics.invalidWorkoutCount += 1;
      continue;
    }

    const workoutId = workout.workoutId.trim();
    if (duplicateIds.has(workoutId)) {
      diagnostics.duplicateWorkoutIdCount += 1;
      continue;
    }
    if (workout.status !== "completed") {
      diagnostics.excludedIncompleteWorkoutCount += 1;
      continue;
    }
    if (!isActivityType(workout.activityType)) {
      diagnostics.invalidWorkoutCount += 1;
      continue;
    }

    const startedAtMs = parseInstant(workout.startedAt);
    if (startedAtMs === null) {
      diagnostics.invalidWorkoutCount += 1;
      continue;
    }
    if (startedAtMs > nowMs) {
      diagnostics.excludedFutureWorkoutCount += 1;
      continue;
    }
    if (startedAtMs < startsAtMs || startedAtMs > endsAtMs) {
      diagnostics.excludedOutsideWindowWorkoutCount += 1;
      continue;
    }
    if (!allowedActivities.has(workout.activityType)) {
      diagnostics.excludedActivityWorkoutCount += 1;
      continue;
    }

    const contribution = localGoalMetricValue(
      workout as Pick<LocalWorkoutSummary, "distanceMeters" | "movingSeconds">,
      metric,
    );
    if (contribution === null) {
      diagnostics.invalidWorkoutCount += 1;
      continue;
    }

    diagnostics.eligibleWorkoutCount += 1;
    if (contribution === 0) {
      diagnostics.zeroValueWorkoutCount += 1;
      continue;
    }
    candidates.push({ workoutId, startedAtMs, contribution });
  }

  candidates.sort(compareCandidates);
  let completedValue = 0;
  let achievedAt: string | null = null;
  for (const candidate of candidates) {
    completedValue += candidate.contribution;
    if (achievedAt === null && completedValue >= target) {
      achievedAt = new Date(candidate.startedAtMs).toISOString();
    }
  }
  diagnostics.countedWorkoutCount = candidates.length;

  const outcome: LocalGoalOutcome = achievedAt !== null
    ? "achieved"
    : nowMs < startsAtMs
      ? "not_started"
      : nowMs > endsAtMs
        ? "missed"
        : "in_progress";

  return {
    definition,
    source: LOCAL_GOAL_PROGRESS_SOURCE,
    metric,
    unit: metricUnit(metric),
    targetValue: target,
    completedValue,
    remainingValue: Math.max(0, target - completedValue),
    completionRatio: completedValue / target,
    achievedAt,
    outcome,
    countedWorkoutIds: candidates.map((candidate) => candidate.workoutId),
    diagnostics: cloneDiagnostics(diagnostics),
    validationIssues: [],
    limitation: LOCAL_GOAL_PROGRESS_LIMITATION,
  };
}

/** Evaluate a list independently, preserving the caller's goal order. */
export function evaluateLocalGoals(
  definitions: readonly LocalGoalDefinition[],
  workouts: readonly LocalWorkoutSummary[],
  options: LocalGoalEvaluationOptions = {},
): readonly LocalGoalProgress[] {
  return definitions.map((definition) => evaluateLocalGoal(definition, workouts, options));
}
