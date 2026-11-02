import { isValidStructuredWorkout } from "./structured-workouts";
import type { StructuredWorkout, StructuredWorkoutStage } from "./structured-workouts";
import type { WorkoutActivityType } from "../types/workout";

/**
 * Small, local-only starting outlines. They intentionally contain no pace,
 * effort, duration, or distance instruction: the person advances every stage
 * manually and may adapt the outline to their own circumstances.
 */
export const STRUCTURED_TEMPLATE_OUTLINE_KINDS = ["simple", "intervals"] as const;
export type StructuredTemplateOutlineKind = (typeof STRUCTURED_TEMPLATE_OUTLINE_KINDS)[number];

export type LocalStructuredWorkoutOutlineRequest = {
  /** Caller-owned stable identity; it is never generated or rewritten here. */
  id: string;
  activityType: WorkoutActivityType;
  outlineKind: StructuredTemplateOutlineKind;
};

type ActivityLabel = "Run" | "Walk" | "Ride";

const ACTIVITY_LABELS: Readonly<Record<WorkoutActivityType, ActivityLabel>> = {
  running: "Run",
  walking: "Walk",
  cycling: "Ride",
};

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isActivityType(value: unknown): value is WorkoutActivityType {
  return value === "running" || value === "walking" || value === "cycling";
}

function isOutlineKind(value: unknown): value is StructuredTemplateOutlineKind {
  return typeof value === "string" && (STRUCTURED_TEMPLATE_OUTLINE_KINDS as readonly string[]).includes(value);
}

function isStrictStableId(value: unknown): value is string {
  return typeof value === "string" &&
    value.length > 0 &&
    value.length <= 160 &&
    value.trim() === value &&
    !/[\u0000-\u001F\u007F]/.test(value);
}

function validateRequest(input: unknown): asserts input is LocalStructuredWorkoutOutlineRequest {
  if (!isPlainRecord(input)) {
    throw new TypeError("A structured workout outline requires an object request.");
  }

  const expectedKeys = ["id", "activityType", "outlineKind"];
  const actualKeys = Object.keys(input);
  if (actualKeys.length !== expectedKeys.length || actualKeys.some((key) => !expectedKeys.includes(key))) {
    throw new RangeError("A structured workout outline request may contain only id, activityType, and outlineKind.");
  }

  if (!Object.prototype.hasOwnProperty.call(input, "id") || !isStrictStableId(input.id)) {
    throw new RangeError("A structured workout outline requires a stable, non-empty id without surrounding whitespace.");
  }
  if (!Object.prototype.hasOwnProperty.call(input, "activityType") || !isActivityType(input.activityType)) {
    throw new RangeError("A structured workout outline activityType must be running, walking, or cycling.");
  }
  if (!Object.prototype.hasOwnProperty.call(input, "outlineKind") || !isOutlineKind(input.outlineKind)) {
    throw new RangeError("A structured workout outline kind must be simple or intervals.");
  }
}

function manualStage(id: string, kind: StructuredWorkoutStage["kind"], title: string): StructuredWorkoutStage {
  return { id, kind, title, completionRule: "manual" };
}

function simpleStages(): readonly StructuredWorkoutStage[] {
  return [manualStage("outline-open-session", "work", "Open session")];
}

function intervalStages(): readonly StructuredWorkoutStage[] {
  return [
    manualStage("outline-settle", "warmup", "Settle in"),
    manualStage("outline-focus-one", "work", "First focus block"),
    manualStage("outline-reset", "recovery", "Reset"),
    manualStage("outline-focus-two", "work", "Second focus block"),
    manualStage("outline-close", "cooldown", "Close out"),
  ];
}

/**
 * Produces a neutral, reusable local outline rather than a coaching
 * prescription. Every returned stage is manual and deliberately has no
 * numeric or physiological target. The current interface does not yet expose
 * template editing or a runtime stage player.
 */
export function createLocalStructuredWorkoutOutline(
  input: LocalStructuredWorkoutOutlineRequest,
): StructuredWorkout {
  validateRequest(input);

  const label = ACTIVITY_LABELS[input.activityType];
  const workout: StructuredWorkout = input.outlineKind === "simple"
    ? {
      id: input.id,
      title: `${label} — open session`,
      activityType: input.activityType,
      source: "local_template",
      stages: simpleStages(),
    }
    : {
      id: input.id,
      title: `${label} — flexible blocks`,
      activityType: input.activityType,
      source: "local_template",
      stages: intervalStages(),
    };

  // Keep this factory coupled to the canonical validator so a future edit
  // cannot quietly turn a template into an invalid or target-bearing plan.
  if (!isValidStructuredWorkout(workout)) {
    throw new Error("The built-in structured workout outline is invalid.");
  }
  return workout;
}
