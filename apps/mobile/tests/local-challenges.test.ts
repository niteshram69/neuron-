import {
  LOCAL_PERSONAL_CHALLENGE_DURATION_DAYS,
  LOCAL_PERSONAL_CHALLENGE_ID_PREFIX,
  LOCAL_PERSONAL_CHALLENGE_LIMITATION,
  LOCAL_PERSONAL_CHALLENGE_PRESETS,
  createLocalPersonalChallengeWindow,
  isLocalPersonalChallenge,
  isLocalPersonalChallengeId,
  localPersonalChallengeFromPreset,
} from "../src/domain/local-challenges";
import { evaluateLocalGoal } from "../src/domain/local-goals";
import type { LocalWorkout, LocalWorkoutSummary } from "../src/types/workout";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function equal<T>(actual: T, expected: T, message: string): void {
  if (!Object.is(actual, expected)) {
    throw new Error(`${message}. Expected ${String(expected)}, received ${String(actual)}.`);
  }
}

function preset(id: (typeof LOCAL_PERSONAL_CHALLENGE_PRESETS)[number]["id"]) {
  const found = LOCAL_PERSONAL_CHALLENGE_PRESETS.find((candidate) => candidate.id === id);
  assert(found, `missing ${id} personal challenge preset`);
  return found;
}

function workout(
  workoutId: string,
  startedAt: string,
  distanceMeters: number,
  activityType: LocalWorkout["activityType"] = "running",
): LocalWorkoutSummary {
  return {
    workoutId,
    batchId: `batch-${workoutId}`,
    source: "mobile",
    activityType,
    trackingMode: "native",
    startedAt,
    endedAt: startedAt,
    durationSeconds: 1_800,
    movingSeconds: 1_800,
    pausedDurationSeconds: 0,
    nativeLastSequence: 0,
    distanceMeters,
    status: "completed",
    syncStatus: "pending",
  };
}

const tests: Array<readonly [string, () => void]> = [
  ["creates an exact 28-local-civil-day window across a month boundary", () => {
    const now = new Date(2028, 1, 20, 14, 42, 0, 0);
    const window = createLocalPersonalChallengeWindow(now);
    const expectedStart = new Date(2028, 1, 20, 0, 0, 0, 0);
    const expectedEnd = new Date(2028, 2, 18, 23, 59, 59, 999);
    equal(window.startsAt, expectedStart.toISOString(), "window starts at the current local civil day");
    equal(window.endsAt, expectedEnd.toISOString(), "28 inclusive calendar days do not assume fixed 24-hour days");
    equal(LOCAL_PERSONAL_CHALLENGE_DURATION_DAYS, 28, "the disclosed window length stays stable");
  }],
  ["creates an idempotent, versioned normal local goal from a known preset", () => {
    const now = new Date(2026, 11, 20, 9, 0, 0, 0);
    const first = localPersonalChallengeFromPreset(preset("distance"), now);
    const repeat = localPersonalChallengeFromPreset(preset("distance"), now);
    const laterWindow = localPersonalChallengeFromPreset(preset("distance"), new Date(2026, 11, 21, 9, 0, 0, 0));
    const startMs = new Date(first.window.startsAt).getTime();
    equal(first.goalId, `${LOCAL_PERSONAL_CHALLENGE_ID_PREFIX}-${startMs}-distance_meters-all`, "identity carries the exact persisted window start, metric, and scope");
    equal(first.goalId, repeat.goalId, "choosing the same preset again updates rather than duplicates the current challenge");
    assert(first.goalId !== laterWindow.goalId, "a different exact window start cannot overwrite an earlier fixed challenge");
    equal(first.title, "30 km in 28 days", "display copy comes from the owned preset rather than inferred performance");
    assert(isLocalPersonalChallenge(first), "a created goal is recognizable as a personal challenge");
    assert(!isLocalPersonalChallenge({ ...first, window: { ...first.window, startsAt: new Date(startMs + 1).toISOString() } }), "a matching-looking identifier cannot relabel a goal with a different persisted window");
    assert(!isLocalPersonalChallenge({ ...first, metric: "workout_count" }), "a matching-looking identity cannot relabel a goal with a different metric");
  }],
  ["recognizes only strict supported versioned identities", () => {
    const startMs = new Date(2026, 1, 28, 0, 0, 0, 0).getTime();
    assert(isLocalPersonalChallengeId(`${LOCAL_PERSONAL_CHALLENGE_ID_PREFIX}-${startMs}-workout_count-all`), "a valid all-activity identity is recognized");
    assert(isLocalPersonalChallengeId(`${LOCAL_PERSONAL_CHALLENGE_ID_PREFIX}-${startMs}-distance_meters-running`), "a valid scoped distance identity is recognized");
    assert(!isLocalPersonalChallengeId(`${LOCAL_PERSONAL_CHALLENGE_ID_PREFIX}-0-distance_meters-all`), "an absent exact start instant is rejected");
    assert(!isLocalPersonalChallengeId(`${LOCAL_PERSONAL_CHALLENGE_ID_PREFIX}-${startMs}-workout_count-running`), "running scope cannot mislabel an unsupported metric");
    assert(!isLocalPersonalChallengeId(`neuron-challenge-v2-${startMs}-distance_meters-all`), "unknown schema versions are not silently adopted");
    assert(!isLocalPersonalChallengeId(`${LOCAL_PERSONAL_CHALLENGE_ID_PREFIX}-${startMs}-distance_meters-team`), "shared/team identity is outside the local feature boundary");
  }],
  ["uses the regular goal evaluator, including activity filtering and history-sensitive progress", () => {
    const now = new Date(2026, 5, 1, 9, 0, 0, 0);
    const challenge = localPersonalChallengeFromPreset(preset("running_distance"), now);
    const run = workout("run", new Date(2026, 5, 3, 8).toISOString(), 14_000, "running");
    const walk = workout("walk", new Date(2026, 5, 4, 8).toISOString(), 10_000, "walking");
    const withHistory = evaluateLocalGoal(challenge, [run, walk], { now: new Date(2026, 5, 5, 12) });
    const afterHistoryClear = evaluateLocalGoal(challenge, [walk], { now: new Date(2026, 5, 5, 12) });
    equal(withHistory.completedValue, 14_000, "only completed running distance advances the scoped local objective");
    equal(withHistory.diagnostics.excludedActivityWorkoutCount, 1, "other activity types remain visible exclusions");
    equal(afterHistoryClear.completedValue, 0, "removing a retained workout immediately changes derived progress rather than preserving an award");
    equal(afterHistoryClear.outcome, "in_progress", "history removal does not invent a completion state");
  }],
  ["states the private, non-competitive and non-physiological boundary", () => {
    assert(LOCAL_PERSONAL_CHALLENGE_LIMITATION.includes("private"), "local-only provenance remains visible");
    assert(LOCAL_PERSONAL_CHALLENGE_LIMITATION.includes("shared competition"), "the feature does not imply a social leaderboard");
    assert(LOCAL_PERSONAL_CHALLENGE_LIMITATION.includes("forecast"), "progress is not presented as a prediction");
    assert(LOCAL_PERSONAL_CHALLENGE_LIMITATION.includes("readiness"), "the feature does not imply a physiological score");
    assert(LOCAL_PERSONAL_CHALLENGE_LIMITATION.includes("medical advice"), "the feature retains a health-safety boundary");
  }],
];

for (const [name, run] of tests) {
  run();
  console.log(`PASS ${name}`);
}

console.log(`${tests.length} local personal challenge tests passed`);
