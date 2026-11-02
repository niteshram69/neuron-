import {
  calculateLocalAnalytics,
  calculateLocalPersonalBests,
  calculateLocalRoutePaceDetail,
} from "../src/domain/local-analytics";
import type { LocalWorkout, WorkoutActivityType } from "../src/types/workout";

type WorkoutFixture = Partial<LocalWorkout> & Pick<LocalWorkout, "workoutId" | "startedAt">;

function workout({ workoutId, startedAt, ...overrides }: WorkoutFixture): LocalWorkout {
  return {
    workoutId,
    batchId: `batch-${workoutId}`,
    source: "mobile",
    activityType: "running",
    trackingMode: "native",
    startedAt,
    endedAt: startedAt,
    durationSeconds: 600,
    movingSeconds: 600,
    pausedDurationSeconds: 0,
    nativeLastSequence: 0,
    distanceMeters: 2_000,
    samples: [],
    status: "completed",
    syncStatus: "pending",
    ...overrides,
  };
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function equal<T>(actual: T, expected: T, message: string): void {
  if (!Object.is(actual, expected)) {
    throw new Error(`${message}. Expected ${String(expected)}, received ${String(actual)}.`);
  }
}

function near(actual: number | null, expected: number, message: string): void {
  assert(actual !== null, `${message}. Expected a number, received null`);
  if (Math.abs(actual - expected) > 0.000_001) {
    throw new Error(`${message}. Expected ${expected}, received ${actual}.`);
  }
}

function session(
  workoutId: string,
  startedAt: string,
  movingSeconds: number,
  distanceMeters: number,
  activityType: WorkoutActivityType = "running",
): LocalWorkout {
  return workout({ workoutId, startedAt, movingSeconds, distanceMeters, activityType });
}

const METERS_PER_DEGREE_LATITUDE = (2 * Math.PI * 6_371_000) / 360;

function routePoint(elapsedSeconds: number, distanceMeters: number, isGpsReacquisition = false) {
  return {
    elapsedSeconds,
    latitude: distanceMeters / METERS_PER_DEGREE_LATITUDE,
    longitude: 0,
    ...(isGpsReacquisition ? { isGpsReacquisition: true } : {}),
  };
}

function steadyRouteTo(distanceMeters: number, paceSecondsPerKilometre = 300) {
  const metersPerSecond = 1_000 / paceSecondsPerKilometre;
  const points = [];
  for (let elapsedSeconds = 0; elapsedSeconds < (distanceMeters / metersPerSecond); elapsedSeconds += 25) {
    points.push(routePoint(elapsedSeconds, elapsedSeconds * metersPerSecond));
  }
  points.push(routePoint(distanceMeters / metersPerSecond, distanceMeters));
  return points;
}

const tests: Array<readonly [string, () => void]> = [
  ["uses fixed local dates and inclusive 7/28-day boundaries", () => {
    const analytics = calculateLocalAnalytics([
      session("today-run", "2026-03-28T08:00:00.000Z", 1_800, 5_000),
      session("seven-day-boundary-walk", "2026-03-22T08:00:00.000Z", 1_200, 2_000, "walking"),
      session("seven-days-outside-cycle", "2026-03-21T08:00:00.000Z", 3_600, 20_000, "cycling"),
      session("twenty-eight-day-boundary-run", "2026-03-01T08:00:00.000Z", 600, 1_000),
      session("twenty-eight-days-outside-run", "2026-02-28T08:00:00.000Z", 600, 1_000),
    ], {
      now: "2026-03-28T12:00:00.000Z",
      localUtcOffsetMinutes: 0,
    });

    const { sevenDays, twentyEightDays } = analytics.activity;
    equal(sevenDays.fromLocalDate, "2026-03-22", "7-day window starts inclusively");
    equal(sevenDays.toLocalDate, "2026-03-28", "7-day window ends on the supplied local date");
    equal(sevenDays.workoutCount, 2, "7-day total excludes the eighth local day");
    equal(sevenDays.activeDays, 2, "7-day total counts distinct local activity days");
    equal(sevenDays.movingSeconds, 3_000, "7-day total sums moving seconds");
    equal(sevenDays.distanceMeters, 7_000, "7-day total sums distance");
    near(sevenDays.averagePaceSecondsPerKilometre, 3_000_000 / 7_000, "7-day pace is weighted by distance");
    equal(sevenDays.byActivity.running.workoutCount, 1, "7-day running breakdown is deterministic");
    equal(sevenDays.byActivity.walking.workoutCount, 1, "7-day walking breakdown is deterministic");
    equal(sevenDays.byActivity.cycling.workoutCount, 0, "7-day cycling breakdown excludes old activity");

    equal(twentyEightDays.fromLocalDate, "2026-03-01", "28-day window starts inclusively");
    equal(twentyEightDays.toLocalDate, "2026-03-28", "28-day window ends on the supplied local date");
    equal(twentyEightDays.workoutCount, 4, "28-day total includes both boundaries only");
    equal(twentyEightDays.activeDays, 4, "28-day total counts distinct days");
    equal(twentyEightDays.movingSeconds, 7_200, "28-day total sums fixed workout data");
    equal(twentyEightDays.distanceMeters, 28_000, "28-day total sums fixed distances");
  }],
  ["groups timestamps by the explicit device timezone-day", () => {
    const analytics = calculateLocalAnalytics([
      session("before-india-day", "2026-03-22T18:29:00.000Z", 600, 2_000),
      session("first-india-day", "2026-03-22T18:31:00.000Z", 600, 2_000),
      session("india-today", "2026-03-28T18:31:00.000Z", 600, 2_000),
    ], {
      now: "2026-03-28T20:00:00.000Z",
      localUtcOffsetMinutes: 330,
    });

    const summary = analytics.activity.sevenDays;
    equal(summary.fromLocalDate, "2026-03-23", "UTC offset determines the 7-day start date");
    equal(summary.toLocalDate, "2026-03-29", "UTC offset determines the current local date");
    equal(summary.workoutCount, 2, "only timestamps within local-day boundaries count");
    equal(summary.activeDays, 2, "two India calendar days remain distinct");
    equal(analytics.consistency.lastActiveLocalDate, "2026-03-29", "consistency uses the same timezone-day");
    equal(
      analytics.sessionLoadEstimates.find((estimate) => estimate.workoutId === "first-india-day")?.localDate,
      "2026-03-23",
      "session load local date uses the supplied offset",
    );
  }],
  ["ignores incomplete, malformed, unsupported, empty, and future workouts", () => {
    const unsupported = {
      ...session("unsupported", "2026-03-26T08:00:00.000Z", 600, 2_000),
      activityType: "swimming",
    } as unknown as LocalWorkout;

    const analytics = calculateLocalAnalytics([
      session("valid", "2026-03-27T08:00:00.000Z", 600, 2_000),
      workout({ workoutId: "recording", startedAt: "2026-03-27T09:00:00.000Z", status: "recording" }),
      workout({ workoutId: "paused", startedAt: "2026-03-27T10:00:00.000Z", status: "paused" }),
      session("empty", "2026-03-27T11:00:00.000Z", 0, 0),
      session("future", "2026-03-29T08:00:00.000Z", 600, 2_000),
      workout({ workoutId: "bad-date", startedAt: "not-a-date" }),
      unsupported,
    ], {
      now: "2026-03-28T12:00:00.000Z",
      localUtcOffsetMinutes: 0,
    });

    equal(analytics.completedWorkoutCount, 1, "only the complete valid record is normalized");
    equal(analytics.ignoredWorkoutCount, 6, "invalid or incomplete records are counted as ignored");
    equal(analytics.activity.twentyEightDays.workoutCount, 1, "ignored records cannot influence totals");
    equal(analytics.consistency.lastActiveLocalDate, "2026-03-27", "ignored records cannot create a streak");
  }],
  ["summarizes explicit exertion ratings without inventing physiology", () => {
    const baseline = calculateLocalAnalytics([
      session("today", "2026-03-28T08:00:00.000Z", 600, 2_000),
      session("yesterday", "2026-03-27T08:00:00.000Z", 600, 2_000),
      session("month", "2026-03-05T08:00:00.000Z", 600, 2_000),
      session("invalid-rating", "2026-03-26T08:00:00.000Z", 600, 2_000),
    ], {
      now: "2026-03-28T12:00:00.000Z",
      localUtcOffsetMinutes: 0,
    });
    const analytics = calculateLocalAnalytics([
      session("today", "2026-03-28T08:00:00.000Z", 600, 2_000, "running"),
      session("yesterday", "2026-03-27T08:00:00.000Z", 600, 2_000, "running"),
      session("month", "2026-03-05T08:00:00.000Z", 600, 2_000, "running"),
      session("invalid-rating", "2026-03-26T08:00:00.000Z", 600, 2_000, "running"),
    ].map((entry) => {
      if (entry.workoutId === "today") return { ...entry, perceivedExertion: 2 };
      if (entry.workoutId === "yesterday") return { ...entry, perceivedExertion: 8 };
      if (entry.workoutId === "month") return { ...entry, perceivedExertion: 6 };
      return { ...entry, perceivedExertion: 11 };
    }), {
      now: "2026-03-28T12:00:00.000Z",
      localUtcOffsetMinutes: 0,
    });

    equal(analytics.reportedExertion.sevenDays.ratedSessionCount, 2, "only valid recent self-reports are counted");
    equal(analytics.reportedExertion.sevenDays.averageRating, 5, "recent ratings are averaged directly");
    equal(analytics.reportedExertion.sevenDays.latestRating, 2, "latest rating follows workout chronology");
    equal(analytics.reportedExertion.sevenDays.latestWorkoutId, "today", "latest rating retains its local workout identity");
    equal(analytics.reportedExertion.twentyEightDays.ratedSessionCount, 3, "the wider window includes the older direct report");
    equal(analytics.reportedExertion.twentyEightDays.averageRating, 5.3, "the wider direct-report average is rounded transparently");
    equal(
      analytics.trainingLoad.sevenDays.estimatedEffortPoints,
      baseline.trainingLoad.sevenDays.estimatedEffortPoints,
      "self-report never changes the separate GPS/effort estimate",
    );
    assert(analytics.reportedExertion.limitation.includes("not heart-rate"), "the non-physiological boundary stays visible");
  }],
  ["withholds GPS-effort load when evidence is too short, sparse, or implausible", () => {
    const analytics = calculateLocalAnalytics([
      session("short-duration", "2026-03-28T08:00:00.000Z", 240, 600),
      session("short-distance", "2026-03-27T08:00:00.000Z", 300, 399),
      session("implausible-speed", "2026-03-26T08:00:00.000Z", 600, 6_000),
      session("no-distance", "2026-03-25T08:00:00.000Z", 600, 0),
    ], {
      now: "2026-03-28T12:00:00.000Z",
      localUtcOffsetMinutes: 0,
    });

    equal(analytics.trainingLoad.sevenDays.estimatedEffortPoints, 0, "withheld sessions add no effort points");
    equal(analytics.trainingLoad.sevenDays.estimatedSessionCount, 0, "withheld sessions are not estimated");
    equal(analytics.trainingLoad.sevenDays.sessionsWithoutEstimate, 4, "each insufficient session is tracked");
    equal(analytics.sessionLoadEstimates.length, 4, "valid completed sessions are still transparently listed");
    for (const estimate of analytics.sessionLoadEstimates) {
      equal(estimate.effortPoints, null, `${estimate.workoutId} has no invented effort score`);
      equal(estimate.basis, "insufficient_gps_data", `${estimate.workoutId} reports why it was withheld`);
      equal(estimate.intensity, "unavailable", `${estimate.workoutId} does not receive a fabricated intensity`);
    }
  }],
  ["requires a plausible full-length session before awarding a pace best", () => {
    const bests = calculateLocalPersonalBests([
      session("short-fast", "2026-03-20T08:00:00.000Z", 160, 800),
      session("implausibly-fast", "2026-03-21T08:00:00.000Z", 60, 1_000),
      session("qualified", "2026-03-22T08:00:00.000Z", 300, 1_000),
      session("longest", "2026-03-23T08:00:00.000Z", 1_080, 3_000),
    ], {
      now: "2026-03-28T12:00:00.000Z",
      localUtcOffsetMinutes: 0,
    });

    const running = bests.running;
    assert(running.fastestQualifiedPace, "a qualifying running pace should be available");
    assert(running.longestDistance, "a longest distance should be available");
    equal(running.paceQualificationDistanceMeters, 1_000, "running pace qualification remains one kilometre");
    equal(running.fastestQualifiedPace.workoutId, "qualified", "short and implausible sessions cannot win a pace best");
    equal(running.fastestQualifiedPace.paceSecondsPerKilometre, 300, "qualified full-session pace is retained");
    equal(running.longestDistance.workoutId, "longest", "distance best remains independent from pace qualification");
  }],
  ["derives bounded continuous GPS kilometre splits without a server", () => {
    const detail = calculateLocalRoutePaceDetail(workout({
      workoutId: "continuous-route",
      startedAt: "2026-03-28T08:00:00.000Z",
      durationSeconds: 690,
      movingSeconds: 690,
      distanceMeters: 2_300,
      samples: steadyRouteTo(2_300),
    }));

    equal(detail.status, "available", "a continuous completed trace is eligible for local split detail");
    equal(detail.recordedCoordinatePointCount, 29, "only locally recorded route points are analysed");
    equal(detail.acceptedSegmentCount, 28, "each continuous route segment is retained");
    near(detail.routeDistanceMeters, 2_300, "route distance comes from the accepted GPS trace");
    equal(detail.splits.length, 2, "two completed kilometre splits are present");
    near(detail.splits[0]?.elapsedSeconds ?? null, 300, "first kilometre timing is interpolated from GPS points");
    near(detail.splits[1]?.paceSecondsPerKilometre ?? null, 300, "second kilometre retains a truthful GPS pace");
    assert(detail.partialSplit, "the recorded final partial should be exposed when it is long enough");
    equal(detail.partialSplit.isPartial, true, "the final non-kilometre segment is never presented as a full split");
    near(detail.partialSplit.distanceMeters, 300, "partial split distance remains GPS-derived");
    near(detail.partialSplit.paceSecondsPerKilometre, 300, "partial split pace is deterministic");
  }],
  ["withholds GPS splits rather than inventing pace across pauses or route breaks", () => {
    const paused = calculateLocalRoutePaceDetail(workout({
      workoutId: "paused-route",
      startedAt: "2026-03-28T08:00:00.000Z",
      durationSeconds: 660,
      movingSeconds: 600,
      pausedDurationSeconds: 60,
      distanceMeters: 2_000,
      samples: [routePoint(0, 0), routePoint(300, 1_000), routePoint(600, 2_000)],
    }));
    equal(paused.status, "withheld", "a pause prevents an elapsed GPS pace claim");
    equal(paused.splits.length, 0, "paused trace never receives synthetic splits");
    assert(paused.limitation.includes("pause or recording interruption"), "pause withholding is explained transparently");

    const reacquired = calculateLocalRoutePaceDetail(workout({
      workoutId: "reacquired-route",
      startedAt: "2026-03-28T08:00:00.000Z",
      durationSeconds: 600,
      movingSeconds: 600,
      distanceMeters: 2_000,
      samples: [routePoint(0, 0), routePoint(25, 80), routePoint(50, 160, true)],
    }));
    equal(reacquired.status, "withheld", "a GPS reacquisition never bridges a false pace segment");
    assert(reacquired.limitation.includes("reacquired"), "route-break withholding remains visible to the caller");

    const sparse = calculateLocalRoutePaceDetail(workout({
      workoutId: "sparse-route",
      startedAt: "2026-03-28T08:00:00.000Z",
      durationSeconds: 180,
      movingSeconds: 180,
      distanceMeters: 500,
      samples: [routePoint(0, 0), routePoint(180, 500)],
    }));
    equal(sparse.status, "withheld", "a long GPS sampling gap does not become a pace estimate");
    assert(sparse.limitation.includes("sampling gap"), "sparse route withholding identifies the evidence boundary");

    const canonicalOnly = calculateLocalRoutePaceDetail(workout({
      workoutId: "canonical-distance-without-trace",
      startedAt: "2026-03-28T08:00:00.000Z",
      durationSeconds: 60,
      movingSeconds: 60,
      distanceMeters: 5_000,
      samples: [routePoint(0, 0), routePoint(25, 200)],
    }));
    equal(canonicalOnly.status, "withheld", "a stored total cannot substitute for missing trace evidence");
    near(canonicalOnly.routeDistanceMeters, 200, "split analysis uses the actual recorded trace, not the larger workout total");
  }],
  ["recommends reducing or resting when recent conservative load is elevated", () => {
    const analytics = calculateLocalAnalytics([
      session("history-1", "2026-03-01T08:00:00.000Z", 600, 2_500),
      session("history-2", "2026-03-05T08:00:00.000Z", 600, 2_500),
      session("history-3", "2026-03-09T08:00:00.000Z", 600, 2_500),
      session("history-4", "2026-03-13T08:00:00.000Z", 600, 2_500),
      session("recent-1", "2026-03-27T08:00:00.000Z", 1_800, 7_500),
      session("recent-2", "2026-03-28T08:00:00.000Z", 1_800, 7_500),
    ], {
      now: "2026-03-28T12:00:00.000Z",
      localUtcOffsetMinutes: 0,
    });

    const { sevenDays, twentyEightDays } = analytics.trainingLoad;
    equal(analytics.coachSuggestion.kind, "reduce_or_rest", "elevated local effort selects the safety-first coach response");
    assert(sevenDays.estimatedSessionCount >= 2, "a meaningful recent load is present");
    assert(twentyEightDays.estimatedSessionCount >= 2, "a baseline is available before coaching");
    assert(
      sevenDays.estimatedEffortPoints > (twentyEightDays.estimatedEffortPoints / 4) * 1.3,
      "recent effort clears the documented elevated-load threshold",
    );
    assert(
      analytics.coachSuggestion.safetyNote.includes("not a medical"),
      "coach guidance retains its non-medical safety boundary",
    );
  }],
];

let failures = 0;
for (const [name, run] of tests) {
  try {
    run();
    console.log(`PASS ${name}`);
  } catch (error) {
    failures += 1;
    const detail = error instanceof Error ? error.message : String(error);
    console.error(`FAIL ${name}: ${detail}`);
  }
}

if (failures > 0) {
  throw new Error(`${failures} local analytics regression test${failures === 1 ? "" : "s"} failed.`);
}

console.log(`PASS ${tests.length} local analytics regression tests`);
