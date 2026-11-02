import {
  LOCAL_GOAL_OUTCOME_SEMANTICS,
  LOCAL_GOAL_PROGRESS_LIMITATION,
  evaluateLocalGoal,
  evaluateLocalGoals,
  localGoalMetricLabel,
  localGoalMetricUnit,
  localGoalMetricValue,
  validateLocalGoalDefinition,
} from "../src/domain/local-goals";
import type { LocalGoalDefinition } from "../src/domain/local-goals";
import type { LocalWorkout, LocalWorkoutSummary } from "../src/types/workout";

type WorkoutFixture = Partial<LocalWorkout> & Pick<LocalWorkout, "workoutId" | "startedAt">;

function workout({ workoutId, startedAt, ...overrides }: WorkoutFixture): LocalWorkoutSummary {
  const fullWorkout: LocalWorkout = {
    workoutId,
    batchId: `batch-${workoutId}`,
    source: "mobile",
    activityType: "running",
    trackingMode: "native",
    startedAt,
    endedAt: startedAt,
    durationSeconds: 1_800,
    movingSeconds: 1_800,
    pausedDurationSeconds: 0,
    nativeLastSequence: 0,
    distanceMeters: 5_000,
    samples: [],
    status: "completed",
    syncStatus: "pending",
    ...overrides,
  };
  const { samples: _samples, ...summary } = fullWorkout;
  return summary;
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function equal<T>(actual: T, expected: T, message: string): void {
  if (!Object.is(actual, expected)) {
    throw new Error(`${message}. Expected ${String(expected)}, received ${String(actual)}.`);
  }
}

const MARCH_GOAL_WINDOW = {
  startsAt: "2026-03-01T00:00:00.000Z",
  endsAt: "2026-03-31T23:59:59.999Z",
};

const tests: Array<readonly [string, () => void]> = [
  ["calculates count, distance, and active-duration goals only from completed local summaries", () => {
    const workouts = [
      workout({ workoutId: "run-one", startedAt: "2026-03-02T08:00:00.000Z", distanceMeters: 4_000, movingSeconds: 1_500 }),
      workout({ workoutId: "walk-two", startedAt: "2026-03-05T08:00:00.000Z", activityType: "walking", distanceMeters: 2_000, movingSeconds: 1_200 }),
      workout({ workoutId: "ride-three", startedAt: "2026-03-07T08:00:00.000Z", activityType: "cycling", distanceMeters: 12_000, movingSeconds: 2_100 }),
      workout({ workoutId: "paused", startedAt: "2026-03-08T08:00:00.000Z", status: "paused", distanceMeters: 99_000 }),
      workout({ workoutId: "april", startedAt: "2026-04-01T08:00:00.000Z", distanceMeters: 99_000 }),
    ];

    const countGoal: LocalGoalDefinition = {
      goalId: "march-sessions",
      metric: "workout_count",
      target: 3,
      window: MARCH_GOAL_WINDOW,
    };
    const distanceGoal: LocalGoalDefinition = {
      goalId: "march-running-distance",
      metric: "distance_meters",
      target: 5_000,
      window: MARCH_GOAL_WINDOW,
      activityTypes: ["running"],
    };
    const durationGoal: LocalGoalDefinition = {
      goalId: "march-active-time",
      metric: "moving_duration_seconds",
      target: 4_800,
      window: MARCH_GOAL_WINDOW,
    };

    const [countProgress, distanceProgress, durationProgress] = evaluateLocalGoals(
      [countGoal, distanceGoal, durationGoal],
      workouts,
      { now: "2026-03-20T12:00:00.000Z" },
    );

    equal(countProgress.completedValue, 3, "count target credits each completed in-window session once");
    equal(countProgress.outcome, "achieved", "count target becomes achieved at its explicit target");
    equal(countProgress.achievedAt, "2026-03-07T08:00:00.000Z", "achievement time follows workout chronology");
    equal(countProgress.diagnostics.excludedIncompleteWorkoutCount, 1, "paused sessions cannot advance a goal");
    equal(countProgress.diagnostics.excludedFutureWorkoutCount, 1, "future summaries cannot advance a goal");

    equal(distanceProgress.completedValue, 4_000, "activity-scoped distance excludes other activities");
    equal(distanceProgress.remainingValue, 1_000, "distance remaining is explicit in source units");
    equal(distanceProgress.outcome, "in_progress", "an open unmet fixed target remains in progress");
    equal(distanceProgress.diagnostics.excludedActivityWorkoutCount, 2, "non-running completed sessions are transparent exclusions");

    equal(durationProgress.completedValue, 4_800, "active-duration goal uses moving seconds rather than wall duration");
    equal(durationProgress.unit, "seconds", "duration unit is unambiguous for the UI");
    equal(durationProgress.outcome, "achieved", "duration target receives the original task outcome");
    equal(durationProgress.completionRatio, 1, "ratio is exact at target");
  }],
  ["preserves fixed-window achievement semantics after a deadline and never predicts progress", () => {
    const goal: LocalGoalDefinition = {
      goalId: "old-five-k",
      metric: "distance_meters",
      target: 5_000,
      window: {
        startsAt: "2026-02-01T00:00:00.000Z",
        endsAt: "2026-02-28T23:59:59.999Z",
      },
    };
    const achieved = evaluateLocalGoal(goal, [
      workout({ workoutId: "feb-a", startedAt: "2026-02-05T08:00:00.000Z", distanceMeters: 3_000 }),
      workout({ workoutId: "feb-b", startedAt: "2026-02-09T08:00:00.000Z", distanceMeters: 3_000 }),
    ], { now: "2026-04-01T00:00:00.000Z" });
    const missed = evaluateLocalGoal(goal, [
      workout({ workoutId: "feb-short", startedAt: "2026-02-05T08:00:00.000Z", distanceMeters: 4_000 }),
    ], { now: "2026-04-01T00:00:00.000Z" });
    const notStarted = evaluateLocalGoal({
      ...goal,
      goalId: "future-goal",
      window: {
        startsAt: "2026-05-01T00:00:00.000Z",
        endsAt: "2026-05-31T23:59:59.999Z",
      },
    }, [], { now: "2026-04-01T00:00:00.000Z" });

    equal(achieved.outcome, "achieved", "a target met in the original window stays achieved after its deadline");
    equal(achieved.completedValue, 6_000, "raw completion retains over-completion instead of capping data");
    equal(achieved.completionRatio, 1.2, "ratio remains uncapped for an honest UI");
    equal(missed.outcome, "missed", "an expired target not met in its own window is missed");
    equal(notStarted.outcome, "not_started", "workouts are not credited before a fixed window begins");
    assert(
      LOCAL_GOAL_OUTCOME_SEMANTICS.in_progress.includes("not a prediction"),
      "the domain keeps in-progress distinct from an invented forecast",
    );
    assert(
      achieved.limitation.includes("recovery") && achieved.limitation.includes("physiology"),
      "the goal limitation makes non-physiological boundaries explicit",
    );
  }],
  ["handles zero values, duplicate identities, malformed records, and invalid definitions transparently", () => {
    const goal: LocalGoalDefinition = {
      goalId: "careful-distance",
      metric: "distance_meters",
      target: 1_000,
      window: MARCH_GOAL_WINDOW,
    };
    const malformed = workout({ workoutId: "bad-distance", startedAt: "2026-03-04T08:00:00.000Z", distanceMeters: -1 });
    const duplicate = workout({ workoutId: "duplicate", startedAt: "2026-03-03T08:00:00.000Z", distanceMeters: 10_000 });
    const progress = evaluateLocalGoal(goal, [
      workout({ workoutId: "zero", startedAt: "2026-03-02T08:00:00.000Z", distanceMeters: 0 }),
      duplicate,
      { ...duplicate, distanceMeters: 10_000 },
      malformed,
      workout({ workoutId: "valid", startedAt: "2026-03-05T08:00:00.000Z", distanceMeters: 1_000 }),
    ], { now: "2026-03-20T00:00:00.000Z" });

    equal(progress.completedValue, 1_000, "only unique, valid positive data advances a distance goal");
    equal(progress.diagnostics.eligibleWorkoutCount, 2, "zero-value but well-formed summaries remain auditable eligible records");
    equal(progress.diagnostics.zeroValueWorkoutCount, 1, "zero distance is not silently turned into progress");
    equal(progress.diagnostics.duplicateWorkoutIdCount, 2, "every duplicate identity is excluded rather than double counted");
    equal(progress.diagnostics.invalidWorkoutCount, 1, "negative metric values are visible malformed input");
    equal(progress.countedWorkoutIds.length, 1, "only positive contributors appear in the credited trace");
    equal(progress.countedWorkoutIds[0], "valid", "the credited trace identifies the contributing workout");

    const invalidDefinition = {
      ...goal,
      goalId: "",
      metric: "distance_kilometers",
      target: 0,
    } as unknown as LocalGoalDefinition;
    const issues = validateLocalGoalDefinition(invalidDefinition);
    const invalidProgress = evaluateLocalGoal(invalidDefinition, [], { now: "2026-03-20T00:00:00.000Z" });
    equal(issues.length, 2, "invalid goal input returns specific local validation issues");
    equal(invalidProgress.outcome, "invalid", "invalid definitions are never misreported as a missed outcome");
    equal(invalidProgress.completedValue, 0, "invalid definitions do not invent progress");
  }],
  ["exposes source-unit helpers without converting goal data into health claims", () => {
    equal(localGoalMetricUnit("workout_count"), "sessions", "count goals expose session units");
    equal(localGoalMetricLabel("distance_meters"), "Distance", "metric label stays presentation-neutral");
    equal(
      localGoalMetricValue(workout({ workoutId: "metric", startedAt: "2026-03-02T08:00:00.000Z", movingSeconds: 90 }), "moving_duration_seconds"),
      90,
      "raw moving seconds are retained without a physiological conversion",
    );
    equal(LOCAL_GOAL_PROGRESS_LIMITATION.includes("heart rate"), true, "public limitation remains available to any UI");
  }],
];

for (const [name, run] of tests) {
  run();
  console.log(`passed: ${name}`);
}

console.log(`${tests.length} local goal contract tests passed`);
