import {
  STRUCTURED_TEMPLATE_OUTLINE_KINDS,
  createLocalStructuredWorkoutOutline,
} from "../src/domain/structured-workout-outline-templates";
import { isValidStructuredWorkout } from "../src/domain/structured-workouts";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function equal<T>(actual: T, expected: T, message: string): void {
  if (!Object.is(actual, expected)) {
    throw new Error(`${message}. Expected ${String(expected)}, received ${String(actual)}.`);
  }
}

function throws(action: () => void, expectedType: typeof Error, message: string): void {
  try {
    action();
  } catch (error) {
    assert(error instanceof expectedType, `${message}: unexpected error type`);
    return;
  }
  throw new Error(`${message}: expected an error`);
}

function assertManualUntargetedStages(
  workout: ReturnType<typeof createLocalStructuredWorkoutOutline>,
): void {
  for (const stage of workout.stages) {
    equal(stage.completionRule, "manual", `${stage.id} is manual`);
    assert(!("targetDurationSeconds" in stage), `${stage.id} has no duration target`);
    assert(!("targetDistanceMeters" in stage), `${stage.id} has no distance target`);
    assert(!("paceTarget" in stage), `${stage.id} has no pace target`);
    assert(!("perceivedExertionTarget" in stage), `${stage.id} has no effort target`);
  }
}

const tests: Array<readonly [string, () => void]> = [
  ["exports a small explicit set of outline choices", () => {
    equal(STRUCTURED_TEMPLATE_OUTLINE_KINDS.length, 2, "outline catalog remains intentionally small");
    equal(STRUCTURED_TEMPLATE_OUTLINE_KINDS[0], "simple", "simple outline stays available");
    equal(STRUCTURED_TEMPLATE_OUTLINE_KINDS[1], "intervals", "interval outline stays available");
  }],
  ["builds a valid neutral simple local outline", () => {
    const workout = createLocalStructuredWorkoutOutline({
      id: "owner-simple-1",
      activityType: "running",
      outlineKind: "simple",
    });
    equal(workout.id, "owner-simple-1", "caller-owned id is retained exactly");
    equal(workout.title, "Run — open session", "simple outline has original neutral wording");
    equal(workout.source, "local_template", "outline provenance remains local");
    equal(workout.stages.length, 1, "simple outline has one explicit manual stage");
    equal(workout.stages[0]?.title, "Open session", "stage wording remains neutral");
    assert(isValidStructuredWorkout(workout), "factory result passes canonical validation");
    assertManualUntargetedStages(workout);
  }],
  ["builds manual flexible blocks for every supported activity", () => {
    const walking = createLocalStructuredWorkoutOutline({
      id: "owner-walk-1",
      activityType: "walking",
      outlineKind: "intervals",
    });
    const cycling = createLocalStructuredWorkoutOutline({
      id: "owner-ride-1",
      activityType: "cycling",
      outlineKind: "intervals",
    });
    equal(walking.title, "Walk — flexible blocks", "walking title stays activity-specific and neutral");
    equal(cycling.title, "Ride — flexible blocks", "cycling title stays activity-specific and neutral");
    equal(walking.stages.length, 5, "blocks are visible instead of silently repeated");
    equal(walking.stages[1]?.title, "First focus block", "first block name is original");
    equal(walking.stages[3]?.title, "Second focus block", "second block name is original");
    assert(isValidStructuredWorkout(walking), "walking outline is valid");
    assert(isValidStructuredWorkout(cycling), "cycling outline is valid");
    assertManualUntargetedStages(walking);
    assertManualUntargetedStages(cycling);
  }],
  ["strictly rejects malformed or ambiguous template requests", () => {
    const factory = createLocalStructuredWorkoutOutline as (input: unknown) => unknown;
    throws(() => factory({ id: " ", activityType: "running", outlineKind: "simple" }), RangeError, "blank id is rejected");
    throws(() => factory({ id: " trailing ", activityType: "running", outlineKind: "simple" }), RangeError, "rewritten-looking id is rejected");
    throws(() => factory({ id: "one", activityType: "swimming", outlineKind: "simple" }), RangeError, "unsupported activity is rejected");
    throws(() => factory({ id: "one", activityType: "running", outlineKind: "race-plan" }), RangeError, "unsupported outline is rejected");
    throws(() => factory({ id: "one", activityType: "running", outlineKind: "simple", extra: true }), RangeError, "unexpected input is rejected");
    throws(() => factory(["one", "running", "simple"]), TypeError, "array input is rejected");
  }],
];

let failures = 0;
for (const [name, test] of tests) {
  try {
    test();
    console.log(`PASS ${name}`);
  } catch (error) {
    failures += 1;
    const message = error instanceof Error ? error.message : String(error);
    console.error(`FAIL ${name}: ${message}`);
  }
}

if (failures > 0) {
  throw new Error(`${failures} structured workout outline template regression test${failures === 1 ? "" : "s"} failed.`);
}

console.log(`${tests.length} structured workout outline template tests passed`);
