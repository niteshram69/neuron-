import { normalizePerceivedExertion } from "./perceived-exertion";
import type { WorkoutActivityType } from "../types/workout";

/**
 * Local, original structured-workout primitives. These describe a person's
 * chosen workout; they are not a physiological prescription, recovery score,
 * or copied third-party coaching content.
 */
export const STRUCTURED_STAGE_KINDS = ["warmup", "work", "recovery", "cooldown"] as const;
export type StructuredStageKind = (typeof STRUCTURED_STAGE_KINDS)[number];

export const STRUCTURED_COMPLETION_RULES = ["manual", "duration", "distance", "either"] as const;
export type StructuredCompletionRule = (typeof STRUCTURED_COMPLETION_RULES)[number];

export type PaceTarget = {
  /** Faster bound, expressed as seconds per kilometre. */
  fastestSecondsPerKilometre: number;
  /** Slower bound, expressed as seconds per kilometre. */
  slowestSecondsPerKilometre: number;
};

export type StructuredWorkoutStage = {
  id: string;
  kind: StructuredStageKind;
  title: string;
  completionRule: StructuredCompletionRule;
  targetDurationSeconds?: number;
  targetDistanceMeters?: number;
  /** Optional pace band; it is a display cue, never an assertion of ability. */
  paceTarget?: PaceTarget;
  /** Optional direct 1–10 effort cue chosen by the person or plan author. */
  perceivedExertionTarget?: number;
  notes?: string;
};

export type StructuredWorkout = {
  id: string;
  title: string;
  activityType: WorkoutActivityType;
  stages: readonly StructuredWorkoutStage[];
  /** Explicit provenance keeps authored plans distinct from inferred coaching. */
  source: "local_authored" | "local_template";
};

export type StructuredStageObservation = {
  elapsedSeconds: number;
  distanceMeters: number;
};

export type StructuredStageProgress = {
  completionFraction: number | null;
  isComplete: boolean;
  completedBy: "manual" | "duration" | "distance" | "either" | null;
  remainingDurationSeconds: number | null;
  remainingDistanceMeters: number | null;
};

export type StructuredWorkoutRuntime = {
  workoutId: string;
  activeStageIndex: number;
  completedStageIds: readonly string[];
  isFinished: boolean;
};

function isFinitePositive(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function finiteNonNegative(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
}

function nonEmpty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isStageKind(value: unknown): value is StructuredStageKind {
  return typeof value === "string" && (STRUCTURED_STAGE_KINDS as readonly string[]).includes(value);
}

function isCompletionRule(value: unknown): value is StructuredCompletionRule {
  return typeof value === "string" && (STRUCTURED_COMPLETION_RULES as readonly string[]).includes(value);
}

function hasValidPaceTarget(value: PaceTarget | undefined): boolean {
  return value === undefined || (
    isFinitePositive(value.fastestSecondsPerKilometre) &&
    isFinitePositive(value.slowestSecondsPerKilometre) &&
    value.fastestSecondsPerKilometre <= value.slowestSecondsPerKilometre
  );
}

/**
 * Validates a plan before it is saved or sent to a future native player. A
 * malformed plan is rejected rather than guessed into a different workout.
 */
export function isValidStructuredWorkout(value: unknown): value is StructuredWorkout {
  if (typeof value !== "object" || value === null) return false;
  const workout = value as Partial<StructuredWorkout>;
  if (!nonEmpty(workout.id) || !nonEmpty(workout.title) ||
    (workout.activityType !== "running" && workout.activityType !== "walking" && workout.activityType !== "cycling") ||
    (workout.source !== "local_authored" && workout.source !== "local_template") ||
    !Array.isArray(workout.stages) || workout.stages.length === 0) {
    return false;
  }

  const stageIds = new Set<string>();
  return workout.stages.every((stage) => {
    if (!stage || !nonEmpty(stage.id) || stageIds.has(stage.id) || !isStageKind(stage.kind) ||
      !nonEmpty(stage.title) || !isCompletionRule(stage.completionRule) || !hasValidPaceTarget(stage.paceTarget)) {
      return false;
    }
    stageIds.add(stage.id);
    const durationValid = stage.targetDurationSeconds === undefined || isFinitePositive(stage.targetDurationSeconds);
    const distanceValid = stage.targetDistanceMeters === undefined || isFinitePositive(stage.targetDistanceMeters);
    const perceivedEffortValid = stage.perceivedExertionTarget === undefined ||
      normalizePerceivedExertion(stage.perceivedExertionTarget) !== undefined;
    if (!durationValid || !distanceValid || !perceivedEffortValid) return false;
    if (stage.completionRule === "duration") return stage.targetDurationSeconds !== undefined;
    if (stage.completionRule === "distance") return stage.targetDistanceMeters !== undefined;
    if (stage.completionRule === "either") {
      return stage.targetDurationSeconds !== undefined || stage.targetDistanceMeters !== undefined;
    }
    return true;
  });
}

function boundedFraction(value: number, target: number | undefined): number | null {
  if (!isFinitePositive(target)) return null;
  return Math.min(1, Math.max(0, value / target));
}

/**
 * Calculates progress from observed facts only. A manual stage never silently
 * completes, and a duration/distance stage does not alter the underlying GPS
 * workout timing or distance.
 */
export function calculateStructuredStageProgress(
  stage: StructuredWorkoutStage,
  observation: StructuredStageObservation,
): StructuredStageProgress {
  const elapsedSeconds = finiteNonNegative(observation.elapsedSeconds);
  const distanceMeters = finiteNonNegative(observation.distanceMeters);
  const durationFraction = boundedFraction(elapsedSeconds, stage.targetDurationSeconds);
  const distanceFraction = boundedFraction(distanceMeters, stage.targetDistanceMeters);
  const durationComplete = durationFraction === 1;
  const distanceComplete = distanceFraction === 1;
  const remainingDurationSeconds = stage.targetDurationSeconds === undefined
    ? null
    : Math.max(0, Math.ceil(stage.targetDurationSeconds - elapsedSeconds));
  const remainingDistanceMeters = stage.targetDistanceMeters === undefined
    ? null
    : Math.max(0, stage.targetDistanceMeters - distanceMeters);

  if (stage.completionRule === "manual") {
    return {
      completionFraction: null,
      isComplete: false,
      completedBy: null,
      remainingDurationSeconds,
      remainingDistanceMeters,
    };
  }

  if (stage.completionRule === "duration") {
    return {
      completionFraction: durationFraction,
      isComplete: durationComplete,
      completedBy: durationComplete ? "duration" : null,
      remainingDurationSeconds,
      remainingDistanceMeters,
    };
  }

  if (stage.completionRule === "distance") {
    return {
      completionFraction: distanceFraction,
      isComplete: distanceComplete,
      completedBy: distanceComplete ? "distance" : null,
      remainingDurationSeconds,
      remainingDistanceMeters,
    };
  }

  const candidates = [durationFraction, distanceFraction].filter((value): value is number => value !== null);
  const completionFraction = candidates.length ? Math.max(...candidates) : null;
  return {
    completionFraction,
    isComplete: durationComplete || distanceComplete,
    completedBy: durationComplete || distanceComplete ? "either" : null,
    remainingDurationSeconds,
    remainingDistanceMeters,
  };
}

/** Start at the first stage; progression always remains explicit and inspectable. */
export function createStructuredWorkoutRuntime(workout: StructuredWorkout): StructuredWorkoutRuntime {
  if (!isValidStructuredWorkout(workout)) {
    throw new RangeError("A structured workout needs valid, uniquely identified stages.");
  }
  return {
    workoutId: workout.id,
    activeStageIndex: 0,
    completedStageIds: [],
    isFinished: false,
  };
}

/**
 * Advance exactly one stage after an explicit participant action or verified
 * stage completion. The caller controls audio/vibration and persistence; this
 * pure transition cannot start, pause, or finish a GPS recorder.
 */
export function advanceStructuredWorkout(
  workout: StructuredWorkout,
  runtime: StructuredWorkoutRuntime,
  reason: "manual" | "target_reached",
  observation?: StructuredStageObservation,
): StructuredWorkoutRuntime {
  if (!isValidStructuredWorkout(workout)) throw new RangeError("Cannot advance an invalid structured workout.");
  if (runtime.workoutId !== workout.id) throw new RangeError("Runtime belongs to a different structured workout.");
  if (runtime.isFinished) return runtime;
  const currentStage = workout.stages[runtime.activeStageIndex];
  if (!currentStage) throw new RangeError("Structured workout runtime has no active stage.");

  if (reason === "target_reached") {
    if (!observation || !calculateStructuredStageProgress(currentStage, observation).isComplete) {
      return runtime;
    }
  }

  const completedStageIds = runtime.completedStageIds.includes(currentStage.id)
    ? runtime.completedStageIds
    : [...runtime.completedStageIds, currentStage.id];
  const nextStageIndex = runtime.activeStageIndex + 1;
  return {
    workoutId: workout.id,
    activeStageIndex: Math.min(nextStageIndex, workout.stages.length),
    completedStageIds,
    isFinished: nextStageIndex >= workout.stages.length,
  };
}

/** Human-readable pace cue without claiming that the target is appropriate for every person. */
export function formatPaceTarget(target: PaceTarget | undefined): string | null {
  if (!target || !hasValidPaceTarget(target)) return null;
  const format = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, "0")} /km`;
  return target.fastestSecondsPerKilometre === target.slowestSecondsPerKilometre
    ? format(target.fastestSecondsPerKilometre)
    : `${format(target.fastestSecondsPerKilometre)}–${format(target.slowestSecondsPerKilometre)}`;
}
