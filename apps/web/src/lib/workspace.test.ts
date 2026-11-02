import { strict as assert } from "node:assert";
import { test } from "node:test";
import { parseGoal, parseGoalsPayload } from "./goals";
import {
  parsePlannedSession,
  parsePlannedSessionsPayload,
  parseTrainingPlan,
  parseTrainingPlansPayload,
} from "./training-plans";
import type {
  GoalApiResult,
  TrainingPlansApiResult,
  WorkoutApiResult,
} from "./neuron-api";
import { parseWorkoutPayload, type Workout, type WorkoutSample } from "./workout-contract";
import {
  FALLBACK_WORKOUT_TIME_ZONE,
  createWorkspaceSeed,
  durationLoad,
  formatActivityDate,
  formatGoalTargetDate,
  formatGoalValue,
  formatWorkoutPace,
  formatPlannedSessionTime,
  formatTime,
  goalProgressPercent,
  getRoutePreview,
  hasRecordedMovingTime,
  paceSecondsPerKilometre,
  resolveWorkoutTimeZone,
  workoutMovingSeconds,
  workoutCalendarDateKey,
  workoutPaceTimeLabel,
} from "./workspace";

function sample(latitude: number | null, longitude: number | null, isGpsReacquisition = false): WorkoutSample {
  return {
    elapsed_seconds: 0,
    heart_rate_bpm: null,
    latitude,
    longitude,
    accuracy_meters: null,
    ...(isGpsReacquisition ? { is_gps_reacquisition: true } : {}),
  };
}

function workout(overrides: Partial<Workout> = {}): Workout {
  return {
    id: "workout-1",
    device_id: "device-1",
    source: "mobile",
    activity_type: "running",
    started_at: "2026-10-13T06:00:00.000Z",
    ended_at: "2026-10-13T06:20:00.000Z",
    duration_seconds: 1_200,
    distance_meters: 3_000,
    timezone: "UTC",
    sample_count: 0,
    samples: [],
    ...overrides,
  };
}

function apiGoal(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "goal-distance-1",
    kind: "distance",
    title: "Move 20 km",
    target_value: 20,
    target_unit: "kilometers",
    activity_type: "running",
    target_date: "2026-11-02",
    status: "active",
    created_at: "2026-10-01T08:00:00.000Z",
    updated_at: "2026-10-08T08:00:00.000Z",
    current_progress: {
      value: 5.25,
      unit: "kilometers",
      source: "account_workout_facts",
      included_workout_count: 3,
    },
    ...overrides,
  };
}

function apiPlan(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "plan-5k-1",
    goal_id: "goal-distance-1",
    title: "Gentle 5K build",
    status: "active",
    start_date: "2026-10-12",
    end_date: "2026-11-08",
    created_at: "2026-10-10T08:00:00.000Z",
    updated_at: "2026-10-11T08:00:00.000Z",
    ...overrides,
  };
}

function apiPlannedSession(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "planned-session-1",
    plan_id: "plan-5k-1",
    scheduled_at: "2026-10-13T06:30:00.000Z",
    activity_type: "running",
    target_duration_seconds: 1_800,
    target_distance_meters: 4_000,
    effort_label: "easy",
    notes: "Keep the effort conversational.",
    status: "planned",
    created_at: "2026-10-10T08:00:00.000Z",
    updated_at: "2026-10-10T08:00:00.000Z",
    ...overrides,
  };
}

test("route previews are absent until two geographically valid coordinates exist", () => {
  assert.equal(getRoutePreview([]), null);
  assert.equal(getRoutePreview([sample(12.9716, 77.5946)]), null);
  assert.equal(getRoutePreview([
    sample(12.9716, 77.5946),
    sample(95, 77.6),
    sample(null, null),
  ]), null);
});

test("route preview markers come from the first and final recorded coordinates", () => {
  const route = getRoutePreview([
    sample(10, 10),
    sample(20, 20),
    sample(15, 30),
    sample(100, 40),
  ]);

  assert.ok(route);
  assert.equal(route.coordinateCount, 3);
  assert.deepEqual(route.start, { x: 22, y: 160 });
  assert.deepEqual(route.finish, { x: 212, y: 101 });
  assert.deepEqual(route.paths, ["22,160 117,42 212,101"]);
  assert.equal(route.discontinuityCount, 0);
});

test("GPS reacquisition lineage splits the preview into unconnected route paths", () => {
  const route = getRoutePreview([
    sample(10, 10),
    sample(20, 20),
    sample(10, 30, true),
    sample(20, 40),
  ]);

  assert.ok(route);
  assert.deepEqual(route.paths, ["22,160 85.3,42", "148.7,160 212,42"]);
  assert.equal(route.discontinuityCount, 1);
  assert.deepEqual(route.start, { x: 22, y: 160 });
  assert.deepEqual(route.finish, { x: 212, y: 42 });

  const entirelySeparated = getRoutePreview([
    sample(10, 10),
    sample(20, 20, true),
  ]);
  assert.ok(entirelySeparated);
  assert.deepEqual(entirelySeparated.paths, []);
  assert.equal(entirelySeparated.discontinuityCount, 1);
});

test("optional sync timing drives pace and load while legacy records retain elapsed fallback", () => {
  const moving = workout({
    moving_seconds: 900,
    paused_duration_seconds: 300,
  });
  const pausedOnly = workout({ paused_duration_seconds: 300 });
  const legacy = workout();
  const inconsistent = workout({
    moving_seconds: 900,
    paused_duration_seconds: 400,
  });

  assert.equal(workoutMovingSeconds(moving), 900);
  assert.equal(workoutMovingSeconds(pausedOnly), 900);
  assert.equal(workoutMovingSeconds(legacy), 1_200);
  assert.equal(workoutMovingSeconds(inconsistent), 1_200);
  assert.equal(hasRecordedMovingTime(moving), true);
  assert.equal(hasRecordedMovingTime(pausedOnly), true);
  assert.equal(hasRecordedMovingTime(legacy), false);
  assert.equal(hasRecordedMovingTime(inconsistent), false);
  assert.equal(workoutPaceTimeLabel(moving), "moving time");
  assert.equal(workoutPaceTimeLabel(legacy), "elapsed time");
  assert.equal(formatWorkoutPace(moving), "5:00 /km");
  assert.equal(formatWorkoutPace(legacy), "6:40 /km");
  assert.equal(paceSecondsPerKilometre(moving), 300);
  assert.equal(durationLoad(moving), 18);
  assert.equal(durationLoad(legacy), 24);
});

test("workout payload parser accepts new timing and lineage without rejecting legacy records", () => {
  const payload = {
    id: "workout-sync-1",
    device_id: "device-1",
    source: "mobile",
    activity_type: "running",
    started_at: "2026-10-13T06:00:00.000Z",
    ended_at: "2026-10-13T06:20:00.000Z",
    duration_seconds: 1_200,
    moving_seconds: 900,
    paused_duration_seconds: 300,
    distance_meters: 3_000,
    timezone: "UTC",
    sample_count: 1,
    samples: [{
      elapsed_seconds: 900,
      heart_rate_bpm: 145,
      latitude: 12.9716,
      longitude: 77.5946,
      accuracy_meters: 5,
      is_gps_reacquisition: true,
    }],
  };

  const parsed = parseWorkoutPayload(payload);
  assert.ok(parsed);
  assert.equal(parsed.moving_seconds, 900);
  assert.equal(parsed.paused_duration_seconds, 300);
  assert.equal(parsed.samples[0]?.is_gps_reacquisition, true);

  const { moving_seconds: _movingSeconds, paused_duration_seconds: _pausedSeconds, ...legacyPayload } = payload;
  const legacy = parseWorkoutPayload({
    ...legacyPayload,
    id: "workout-legacy-1",
    samples: [{
      elapsed_seconds: 0,
      heart_rate_bpm: null,
      latitude: null,
      longitude: null,
      accuracy_meters: null,
    }],
  });
  assert.ok(legacy);
  assert.equal(legacy.moving_seconds, null);
  assert.equal(legacy.paused_duration_seconds, null);
  assert.equal(legacy.samples[0]?.is_gps_reacquisition, false);

  const inconsistent = parseWorkoutPayload({
    ...payload,
    id: "workout-inconsistent-1",
    moving_seconds: 900,
    paused_duration_seconds: 400,
  });
  assert.ok(inconsistent);
  assert.equal(inconsistent.moving_seconds, null);
  assert.equal(inconsistent.paused_duration_seconds, null);
});

test("workout date and time formatting follow the recorded IANA timezone", () => {
  const instant = "2025-01-01T01:30:00.000Z";
  const losAngelesDate = new Intl.DateTimeFormat("en-IN", {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: "America/Los_Angeles",
  }).format(new Date(instant));
  const losAngelesTime = new Intl.DateTimeFormat("en-IN", {
    hour: "numeric",
    minute: "2-digit",
    timeZone: "America/Los_Angeles",
  }).format(new Date(instant));

  assert.equal(formatActivityDate(instant, "America/Los_Angeles"), losAngelesDate);
  assert.equal(formatTime(instant, "America/Los_Angeles"), losAngelesTime);
  assert.notEqual(
    formatActivityDate(instant, "America/Los_Angeles"),
    formatActivityDate(instant, "Asia/Kolkata"),
  );
});

test("invalid or missing workout timezones use a deterministic UTC fallback", () => {
  const instant = "2025-01-01T01:30:00.000Z";

  assert.equal(resolveWorkoutTimeZone("Invalid/Timezone"), FALLBACK_WORKOUT_TIME_ZONE);
  assert.equal(resolveWorkoutTimeZone(""), FALLBACK_WORKOUT_TIME_ZONE);
  assert.equal(formatTime(instant, "Invalid/Timezone"), formatTime(instant, "UTC"));
});

test("workout calendar-day grouping follows the activity timezone", () => {
  const instant = "2025-01-01T01:30:00.000Z";

  assert.equal(workoutCalendarDateKey(instant, "America/Los_Angeles"), "2024-12-31");
  assert.equal(workoutCalendarDateKey(instant, "Asia/Kolkata"), "2025-01-01");
  assert.equal(workoutCalendarDateKey(instant, "Invalid/Timezone"), "2025-01-01");
});

test("goal responses preserve only unit-compatible factual progress", () => {
  const goal = parseGoal(apiGoal());

  assert.ok(goal);
  assert.equal(goal.current_progress?.source, "account_workout_facts");
  assert.equal(goal.current_progress?.included_workout_count, 3);
  assert.equal(formatGoalValue(goal.current_progress?.value ?? 0, goal.target_unit), "5.25 km");
  assert.equal(formatGoalValue(goal.target_value, goal.target_unit), "20 km");
  assert.equal(goalProgressPercent(goal), 26.25);
  assert.equal(
    formatGoalTargetDate(goal.target_date),
    new Intl.DateTimeFormat("en-IN", {
      day: "numeric",
      month: "short",
      year: "numeric",
      timeZone: "UTC",
    }).format(new Date("2026-11-02T12:00:00.000Z")),
  );
});

test("malformed goal records never become a misleading empty account", () => {
  assert.equal(parseGoal(apiGoal({ target_unit: "minutes" })), null);
  assert.equal(parseGoal(apiGoal({ target_date: "2026-02-30" })), null);
  assert.equal(parseGoal(apiGoal({
    current_progress: {
      value: 5,
      unit: "kilometers",
      source: "client_estimate",
      included_workout_count: 3,
    },
  })), null);
  assert.equal(parseGoalsPayload([apiGoal(), apiGoal({ id: "bad", status: "invented" })]), null);
  assert.deepEqual(parseGoalsPayload([]), []);
});

test("training plans and nested sessions preserve only bounded account-authored facts", () => {
  const plan = parseTrainingPlan(apiPlan());
  const plannedSession = parsePlannedSession(apiPlannedSession(), "plan-5k-1");

  assert.ok(plan);
  assert.equal(plan.status, "active");
  assert.ok(plannedSession);
  assert.equal(plannedSession.target_duration_seconds, 1_800);
  assert.equal(plannedSession.target_distance_meters, 4_000);
  assert.equal(
    formatPlannedSessionTime(plannedSession.scheduled_at),
    new Intl.DateTimeFormat("en-IN", {
      day: "numeric",
      month: "short",
      hour: "numeric",
      minute: "2-digit",
      timeZone: "UTC",
      timeZoneName: "short",
    }).format(new Date("2026-10-13T06:30:00.000Z")),
  );
  assert.deepEqual(parseTrainingPlansPayload([apiPlan()]), [plan]);
  assert.deepEqual(parsePlannedSessionsPayload([apiPlannedSession()], plan.id), [plannedSession]);
});

test("malformed plans or cross-plan sessions never become a synthetic calendar", () => {
  assert.equal(parseTrainingPlan(apiPlan({ end_date: "2026-10-11" })), null);
  assert.equal(parsePlannedSession(apiPlannedSession({ target_duration_seconds: null, target_distance_meters: null })), null);
  assert.equal(parsePlannedSession(apiPlannedSession({ plan_id: "another-plan" }), "plan-5k-1"), null);
  assert.equal(parseTrainingPlansPayload([apiPlan(), apiPlan({ id: "bad", status: "unknown" })]), null);
  assert.equal(parsePlannedSessionsPayload([apiPlannedSession({ plan_id: "another-plan" })], "plan-5k-1"), null);
});

test("sample activity review never synthesizes saved goals", () => {
  const connection = {
    state: "configuration" as const,
    message: "No authenticated request was made.",
    checkedAt: "2026-10-09T00:00:00.000Z",
  };
  const workoutResult: WorkoutApiResult = { workouts: [], connection };
  const goalResult: GoalApiResult = { goals: [], connection };
  const trainingPlanResult: TrainingPlansApiResult = { plans: [], connection };

  const seed = createWorkspaceSeed(workoutResult, goalResult, trainingPlanResult);

  assert.equal(seed.usingDemoData, true);
  assert.ok(seed.workouts.length > 0);
  assert.deepEqual(seed.goals, []);
  assert.equal(seed.goalsConnection.state, "configuration");
  assert.deepEqual(seed.trainingPlans, []);
  assert.equal(seed.trainingPlansConnection.state, "configuration");
});
