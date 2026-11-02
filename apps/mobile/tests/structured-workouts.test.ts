import {
  advanceStructuredWorkout,
  calculateStructuredStageProgress,
  createStructuredWorkoutRuntime,
  formatPaceTarget,
  isValidStructuredWorkout,
} from "../src/domain/structured-workouts";
import type { StructuredWorkout } from "../src/domain/structured-workouts";

function equal<T>(actual: T, expected: T, message: string): void {
  if (!Object.is(actual, expected)) {
    throw new Error(`${message}. Expected ${String(expected)}, received ${String(actual)}.`);
  }
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

const workout: StructuredWorkout = {
  id: "local-intervals",
  title: "Short interval session",
  activityType: "running",
  source: "local_authored",
  stages: [
    {
      id: "warmup",
      kind: "warmup",
      title: "Easy warm-up",
      completionRule: "duration",
      targetDurationSeconds: 600,
      perceivedExertionTarget: 3,
    },
    {
      id: "repeat",
      kind: "work",
      title: "Steady repeat",
      completionRule: "either",
      targetDurationSeconds: 180,
      targetDistanceMeters: 800,
      paceTarget: { fastestSecondsPerKilometre: 270, slowestSecondsPerKilometre: 300 },
      perceivedExertionTarget: 7,
    },
    {
      id: "cooldown",
      kind: "cooldown",
      title: "Easy cooldown",
      completionRule: "manual",
      notes: "Finish when comfortable.",
    },
  ],
};

const tests: Array<readonly [string, () => void]> = [
  ["validates explicit original structured-workout plans", () => {
    assert(isValidStructuredWorkout(workout), "the complete local plan is accepted");
    assert(!isValidStructuredWorkout({ ...workout, stages: [] }), "an empty plan is rejected");
    assert(!isValidStructuredWorkout({
      ...workout,
      stages: [{ ...workout.stages[0], completionRule: "duration", targetDurationSeconds: undefined }],
    }), "a timed stage needs an explicit duration");
    assert(!isValidStructuredWorkout({
      ...workout,
      stages: [{ ...workout.stages[0], perceivedExertionTarget: 12 }],
    }), "invalid perceived-effort targets are rejected");
  }],
  ["calculates only the selected stage target and never completes manual stages", () => {
    const warmup = calculateStructuredStageProgress(workout.stages[0], { elapsedSeconds: 300, distanceMeters: 900 });
    equal(warmup.completionFraction, 0.5, "duration stage reports deterministic progress");
    equal(warmup.remainingDurationSeconds, 300, "duration remaining is explicit");
    equal(warmup.isComplete, false, "duration stage stays active before its target");

    const repeat = calculateStructuredStageProgress(workout.stages[1], { elapsedSeconds: 90, distanceMeters: 800 });
    equal(repeat.completionFraction, 1, "either stage completes at the first reached target");
    equal(repeat.completedBy, "either", "either stage retains its declared completion semantics");
    equal(repeat.isComplete, true, "distance target can complete an either stage");

    const cooldown = calculateStructuredStageProgress(workout.stages[2], { elapsedSeconds: 9_999, distanceMeters: 9_999 });
    equal(cooldown.completionFraction, null, "manual stage has no invented completion fraction");
    equal(cooldown.isComplete, false, "manual stage never auto-completes");
  }],
  ["advances one transparent stage at a time", () => {
    const initial = createStructuredWorkoutRuntime(workout);
    equal(initial.activeStageIndex, 0, "runtime begins at the first stage");

    const noAdvance = advanceStructuredWorkout(workout, initial, "target_reached", { elapsedSeconds: 599, distanceMeters: 0 });
    equal(noAdvance.activeStageIndex, 0, "unreached target never advances a stage");

    const afterWarmup = advanceStructuredWorkout(workout, initial, "target_reached", { elapsedSeconds: 600, distanceMeters: 0 });
    equal(afterWarmup.activeStageIndex, 1, "verified warmup target advances once");
    equal(afterWarmup.completedStageIds.length, 1, "completed-stage record is preserved");

    const afterRepeat = advanceStructuredWorkout(workout, afterWarmup, "manual");
    equal(afterRepeat.activeStageIndex, 2, "a participant may explicitly move to the next stage");
    const finished = advanceStructuredWorkout(workout, afterRepeat, "manual");
    equal(finished.isFinished, true, "finishing the final manual stage is explicit");
    equal(finished.completedStageIds.length, 3, "all completed stages retain identity");
  }],
  ["formats pace cues without claiming a prediction", () => {
    equal(formatPaceTarget(workout.stages[1].paceTarget), "4:30 /km–5:00 /km", "pace band stays readable");
    equal(formatPaceTarget(undefined), null, "missing cue stays unavailable");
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
  throw new Error(`${failures} structured workout regression test${failures === 1 ? "" : "s"} failed.`);
}

console.log(`${tests.length} structured workout tests passed`);
