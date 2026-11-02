import {
  TRAINING_CALENDAR_LIMITATION,
  addTrainingCalendarDays,
  clearTrainingCalendarCompletedWorkoutId,
  clearTrainingCalendarCompletedWorkoutIds,
  compareTrainingCalendarDates,
  completeTrainingCalendarEntry,
  createTrainingCalendarEntry,
  evaluateTrainingCalendarAdherence,
  getTrainingCalendarDay,
  isStructuredWorkoutReferenced,
  isTrainingCalendarDate,
  rescheduleTrainingCalendarEntry,
  scheduleStructuredWorkout,
  skipTrainingCalendarEntry,
  trainingCalendarDateFromInstant,
  trainingCalendarIsoWeekday,
  validateTrainingCalendarEntries,
} from "../src/domain/training-calendar";
import type { TrainingCalendarEntry, TrainingCalendarMutationResult } from "../src/domain/training-calendar";
import type { StructuredWorkout } from "../src/domain/structured-workouts";
import type { LocalWorkoutSummary } from "../src/types/workout";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function equal<T>(actual: T, expected: T, message: string): void {
  if (!Object.is(actual, expected)) {
    throw new Error(`${message}. Expected ${String(expected)}, received ${String(actual)}.`);
  }
}

function throws(action: () => void, message: string): void {
  try {
    action();
  } catch {
    return;
  }
  throw new Error(message);
}

function successfulEntries(result: TrainingCalendarMutationResult): readonly TrainingCalendarEntry[] {
  if (!result.ok) throw new Error(`Expected successful calendar mutation, received ${result.message}`);
  return result.entries;
}

const easyRun: StructuredWorkout = {
  id: "easy-run",
  title: "Easy local run",
  activityType: "running",
  source: "local_authored",
  stages: [{
    id: "easy-stage",
    kind: "warmup",
    title: "Easy time",
    completionRule: "duration",
    targetDurationSeconds: 1_800,
  }],
};

const baseEntry = createTrainingCalendarEntry({
  entryId: "monday-run",
  title: "Easy local run",
  activityType: "running",
  scheduledFor: "2026-03-02",
  source: "manual",
  notes: "Keep this intentionally easy.",
});

const tests: Array<readonly [string, () => void]> = [
  ["uses strict timezone-free civil dates and explicit offset conversion", () => {
    assert(isTrainingCalendarDate("2026-02-28"), "a real calendar date is accepted");
    assert(isTrainingCalendarDate("2024-02-29"), "a leap-day date is accepted");
    assert(!isTrainingCalendarDate("2026-02-29"), "an impossible date is rejected instead of normalized");
    equal(addTrainingCalendarDays("2026-02-28", 1), "2026-03-01", "day arithmetic crosses month boundaries deterministically");
    equal(trainingCalendarIsoWeekday("2026-03-02"), 1, "weekday uses ISO Monday = 1");
    equal(compareTrainingCalendarDates("2026-03-02", "2026-03-03"), -1, "calendar comparison has no host timezone dependency");
    equal(
      trainingCalendarDateFromInstant("2026-03-01T20:30:00.000Z", 330),
      "2026-03-02",
      "callers choose the device-local offset explicitly",
    );
  }],
  ["rejects timezone-less and normalised calendar audit instants", () => {
    const invalidInstants = [
      "2026-03-02T08:00:00",
      "2026-02-30T08:00:00.000Z",
      "2026-03-02T24:00:00.000Z",
      "2026-03-02T08:00:00.000+14:30",
      "2026-03-02T08:00:00.000+05",
    ];

    for (const completedAt of invalidInstants) {
      const issues = validateTrainingCalendarEntries([{
        ...baseEntry,
        status: "completed",
        completedWorkoutId: `history-${completedAt}`,
        completedAt,
      }]);
      assert(
        issues.some((item) => item.code === "invalid_completed_at"),
        `invalid calendar audit instant is rejected: ${completedAt}`,
      );
    }

    throws(
      () => trainingCalendarDateFromInstant("2026-03-02T08:00:00", 0),
      "calendar date conversion rejects a timezone-less string",
    );
    throws(
      () => trainingCalendarDateFromInstant("2026-02-30T08:00:00.000Z", 0),
      "calendar date conversion rejects a Date-normalised impossible date",
    );
    const conversionWithoutOffset = trainingCalendarDateFromInstant as unknown as (instant: Date | string | number) => string;
    throws(
      () => conversionWithoutOffset("2026-03-02T08:00:00.000Z"),
      "calendar date conversion requires a caller to choose an offset",
    );
  }],
  ["schedules local structured-workout identities without deriving a plan", () => {
    const entry = scheduleStructuredWorkout("tuesday-structured", "2026-03-03", easyRun, "Own pace; stage cues are optional.");
    equal(entry.title, easyRun.title, "structured identity preserves a local title");
    equal(entry.structuredWorkoutId, easyRun.id, "entry stores an explicit structured-workout ID");
    equal(entry.status, "scheduled", "a newly scheduled entry remains an intention");
    equal(entry.source, "local_authored", "source provenance stays local");
  }],
  ["retains structured-workout identity through all calendar history states", () => {
    const scheduled = scheduleStructuredWorkout("structured-scheduled", "2026-03-03", easyRun);
    assert(isStructuredWorkoutReferenced([scheduled], easyRun.id), "a scheduled plan protects its structured identity");

    const skipped = successfulEntries(skipTrainingCalendarEntry([scheduled], {
      entryId: scheduled.entryId,
      skippedAt: "2026-03-03T08:00:00.000Z",
    }));
    assert(isStructuredWorkoutReferenced(skipped, easyRun.id), "a skipped plan retains its structured identity");

    const completed = successfulEntries(completeTrainingCalendarEntry([scheduled], {
      entryId: scheduled.entryId,
      completedWorkoutId: "structured-history-workout",
      completedAt: "2026-03-03T08:00:00.000Z",
    }));
    assert(isStructuredWorkoutReferenced(completed, easyRun.id), "a completed plan retains its structured identity");

    const completionCleared = successfulEntries(clearTrainingCalendarCompletedWorkoutId(completed, "structured-history-workout"));
    assert(isStructuredWorkoutReferenced(completionCleared, easyRun.id), "completion-cleared history retains its structured identity");

    const rescheduled = successfulEntries(rescheduleTrainingCalendarEntry([scheduled], {
      entryId: scheduled.entryId,
      replacementEntryId: "structured-rescheduled",
      scheduledFor: "2026-03-04",
      rescheduledAt: "2026-03-02T08:00:00.000Z",
    }));
    assert(isStructuredWorkoutReferenced(rescheduled, easyRun.id), "reschedule audit history retains its structured identity");
    assert(!isStructuredWorkoutReferenced(rescheduled, "other-template"), "unreferenced templates remain removable");
  }],
  ["reschedules with an auditable successor instead of rewriting the original plan", () => {
    const result = rescheduleTrainingCalendarEntry([baseEntry], {
      entryId: "monday-run",
      replacementEntryId: "wednesday-run",
      scheduledFor: "2026-03-04",
      rescheduledAt: "2026-03-01T08:00:00.000Z",
    });
    const entries = successfulEntries(result);
    equal(entries.length, 2, "reschedule preserves the historical entry and creates exactly one successor");
    const historical = entries.find((entry) => entry.entryId === "monday-run")!;
    const replacement = entries.find((entry) => entry.entryId === "wednesday-run")!;
    equal(historical.status, "rescheduled", "original entry is explicitly historical");
    equal(historical.rescheduledToEntryId, replacement.entryId, "old entry links to its successor");
    equal(replacement.rescheduledFromEntryId, historical.entryId, "successor links back to old entry");
    equal(replacement.scheduledFor, "2026-03-04", "the requested civil day is preserved");

    const dayWithoutHistory = getTrainingCalendarDay(entries, "2026-03-02");
    equal(dayWithoutHistory.entries.length, 0, "rescheduled history is hidden by default to avoid false misses");
    const dayWithHistory = getTrainingCalendarDay(entries, "2026-03-02", { includeRescheduled: true });
    equal(dayWithHistory.rescheduledEntries.length, 1, "history can be inspected intentionally");
  }],
  ["requires explicit completion and prevents one local workout from completing two planned entries", () => {
    const second = createTrainingCalendarEntry({
      entryId: "friday-run",
      title: "Friday local run",
      activityType: "running",
      scheduledFor: "2026-03-06",
      source: "manual",
    });
    const completedResult = completeTrainingCalendarEntry([baseEntry, second], {
      entryId: "monday-run",
      completedWorkoutId: "workout-one",
      completedAt: "2026-03-02T07:45:00.000Z",
    });
    const completedEntries = successfulEntries(completedResult);
    const completed = completedEntries.find((entry) => entry.entryId === "monday-run")!;
    equal(completed.status, "completed", "a caller explicitly records completion");
    equal(completed.completedWorkoutId, "workout-one", "the exact local workout identity is retained");

    const duplicate = completeTrainingCalendarEntry(completedEntries, {
      entryId: "friday-run",
      completedWorkoutId: "workout-one",
      completedAt: "2026-03-06T07:45:00.000Z",
    });
    assert(!duplicate.ok, "one completed local workout cannot satisfy two planned sessions");
    if (!duplicate.ok) equal(duplicate.reason, "duplicate_completed_workout", "duplicate association has a dedicated failure reason");
  }],
  ["clears explicit canonical completion history without inventing a skip or live intention", () => {
    const moved = successfulEntries(rescheduleTrainingCalendarEntry([baseEntry], {
      entryId: "monday-run",
      replacementEntryId: "wednesday-run",
      scheduledFor: "2026-03-04",
      rescheduledAt: "2026-03-01T08:00:00.000Z",
    }));
    const friday = createTrainingCalendarEntry({
      entryId: "friday-run",
      title: "Friday local run",
      activityType: "running",
      scheduledFor: "2026-03-06",
      source: "manual",
    });
    const saturday = createTrainingCalendarEntry({
      entryId: "saturday-ride",
      title: "Saturday local ride",
      activityType: "cycling",
      scheduledFor: "2026-03-07",
      source: "manual",
    });
    const unresolved = createTrainingCalendarEntry({
      entryId: "thursday-walk",
      title: "Thursday local walk",
      activityType: "walking",
      scheduledFor: "2026-03-05",
      source: "manual",
    });
    const completedMoved = successfulEntries(completeTrainingCalendarEntry([...moved, friday, saturday, unresolved], {
      entryId: "wednesday-run",
      completedWorkoutId: "history-a",
      completedAt: "2026-03-04T08:00:00.000Z",
    }));
    const completedFriday = successfulEntries(completeTrainingCalendarEntry(completedMoved, {
      entryId: "friday-run",
      completedWorkoutId: "history-b",
      completedAt: "2026-03-06T08:00:00.000Z",
    }));
    const completedEntries = successfulEntries(completeTrainingCalendarEntry(completedFriday, {
      entryId: "saturday-ride",
      completedWorkoutId: "history-c",
      completedAt: "2026-03-07T08:00:00.000Z",
    }));

    const clearedOneResult = clearTrainingCalendarCompletedWorkoutId(completedEntries, "history-a");
    const clearedOne = successfulEntries(clearedOneResult);
    const clearedReplacement = clearedOne.find((entry) => entry.entryId === "wednesday-run")!;
    equal(clearedReplacement.status, "completion_cleared", "cleared history has an explicit terminal state");
    equal(clearedReplacement.completedWorkoutId, undefined, "the cleared canonical workout ID is removed");
    equal(clearedReplacement.completedAt, undefined, "the cleared completion instant is removed");
    assert(clearedReplacement.status !== "scheduled" && clearedReplacement.status !== "skipped", "cleared history is not recast as a live or skipped intent");
    equal(clearedReplacement.rescheduledFromEntryId, "monday-run", "clearing preserves a valid replacement audit link");
    equal(validateTrainingCalendarEntries(clearedOne).length, 0, "the cleared replacement keeps the reschedule journal valid");

    const clearedManyResult = clearTrainingCalendarCompletedWorkoutIds(clearedOne, ["history-b", "history-c"]);
    const clearedEntries = successfulEntries(clearedManyResult);
    equal(clearedManyResult.ok ? clearedManyResult.changedEntryIds.length : -1, 2, "the multi-ID helper changes only the two explicitly named completions");
    equal(clearedEntries.filter((entry) => entry.status === "completion_cleared").length, 3, "each explicitly linked completion is cleared");
    equal(clearedEntries.find((entry) => entry.entryId === "thursday-walk")!.status, "scheduled", "unrelated entries remain unchanged");

    const noMatch = clearTrainingCalendarCompletedWorkoutIds(clearedEntries, ["not-linked"]);
    assert(noMatch.ok, "clearing an already-absent canonical ID is a safe no-op");
    if (noMatch.ok) equal(noMatch.changedEntryIds.length, 0, "a no-op clear reports no changed calendar entries");
    const rejectedRequest = clearTrainingCalendarCompletedWorkoutIds(clearedEntries, ["history-b", "history-b"]);
    assert(!rejectedRequest.ok, "duplicate clear IDs are rejected rather than normalized silently");
    if (!rejectedRequest.ok) equal(rejectedRequest.reason, "invalid_request", "invalid clear input has a dedicated mutation failure");

    const day = getTrainingCalendarDay(clearedEntries, "2026-03-04");
    equal(day.clearedCompletionEntries.length, 1, "day views expose cleared terminal history distinctly");
    const adherence = evaluateTrainingCalendarAdherence(clearedEntries, {
      through: "2026-03-07",
      workouts: [
        { workoutId: "history-a", status: "completed" },
        { workoutId: "history-b", status: "completed" },
        { workoutId: "history-c", status: "completed" },
      ],
    });
    equal(adherence.rescheduledEntryCount, 1, "reschedule history remains distinct after its replacement is cleared");
    equal(adherence.clearedCompletionEntryCount, 3, "adherence reports deliberately cleared completion history distinctly");
    equal(adherence.dueIntentCount, 1, "cleared completion history is excluded from due adherence intent counts");
    equal(adherence.completedIntentCount, 0, "cleared completion history does not count as current completion");
    equal(adherence.completionRate, 0, "cleared history does not inflate the direct completion fraction");
    equal(adherence.verifiedCompletedIntentCount, 0, "cleared IDs are not re-verified from later history evidence");
    equal(adherence.unresolvedDueIntentCount, 1, "only the unrelated still-scheduled entry remains unresolved");

    const malformedClearedEntry: TrainingCalendarEntry = {
      ...baseEntry,
      status: "completion_cleared",
      completedWorkoutId: "stale-history",
      completedAt: "2026-03-02T08:00:00.000Z",
    };
    const malformedIssues = validateTrainingCalendarEntries([malformedClearedEntry]);
    assert(malformedIssues.some((item) => item.code === "unexpected_terminal_metadata"), "cleared entries cannot retain a canonical completion link");
  }],
  ["derives transparent adherence and does not count a rescheduled historical entry as missed", () => {
    const moved = successfulEntries(rescheduleTrainingCalendarEntry([baseEntry], {
      entryId: "monday-run",
      replacementEntryId: "wednesday-run",
      scheduledFor: "2026-03-04",
      rescheduledAt: "2026-03-01T08:00:00.000Z",
    }));
    const completedMoved = completeTrainingCalendarEntry(moved, {
      entryId: "wednesday-run",
      completedWorkoutId: "workout-wed",
      completedAt: "2026-03-04T08:00:00.000Z",
    });
    const completedEntries = successfulEntries(completedMoved);
    const skippedResult = skipTrainingCalendarEntry([...completedEntries, createTrainingCalendarEntry({
      entryId: "thursday-walk",
      title: "Short local walk",
      activityType: "walking",
      scheduledFor: "2026-03-05",
      source: "manual",
    }), createTrainingCalendarEntry({
      entryId: "friday-ride",
      title: "Future local ride",
      activityType: "cycling",
      scheduledFor: "2026-03-06",
      source: "manual",
    })], {
      entryId: "thursday-walk",
      skippedAt: "2026-03-05T07:00:00.000Z",
      skipReason: "Personal schedule changed.",
    });
    const entries = successfulEntries(skippedResult);
    const adherence = evaluateTrainingCalendarAdherence(entries, {
      through: "2026-03-05",
      workouts: [{ workoutId: "workout-wed", status: "completed" }],
    });
    equal(adherence.rescheduledEntryCount, 1, "historical reschedule remains visible but outside live intent counts");
    equal(adherence.dueIntentCount, 2, "only replacement and skipped day are due");
    equal(adherence.completedIntentCount, 1, "completed replacement counts once");
    equal(adherence.skippedIntentCount, 1, "explicit skipped intent remains transparent");
    equal(adherence.unresolvedDueIntentCount, 0, "no invented missed state remains after an explicit resolution");
    equal(adherence.upcomingIntentCount, 1, "future entries remain separate from due adherence");
    equal(adherence.completionRate, 0.5, "completion rate is a direct calendar fraction, not a health score");
    equal(adherence.verifiedCompletedIntentCount, 1, "optional local history verifies an explicit link");
    assert(adherence.limitation.includes("recovery") && adherence.limitation.includes("medical"), "public limitation stays attached to derived adherence");
  }],
  ["detects malformed reschedule journals rather than repairing them silently", () => {
    const malformed: TrainingCalendarEntry[] = [{
      ...baseEntry,
      status: "rescheduled",
      rescheduledToEntryId: "missing-replacement",
      rescheduledAt: "2026-03-01T08:00:00.000Z",
    }];
    const issues = validateTrainingCalendarEntries(malformed);
    assert(issues.some((item) => item.code === "orphan_reschedule"), "orphan audit links are reported explicitly");
    const rejectedMutation = skipTrainingCalendarEntry(malformed, {
      entryId: "monday-run",
      skippedAt: "2026-03-02T08:00:00.000Z",
    });
    assert(!rejectedMutation.ok, "operations reject an inconsistent journal instead of mutating it");
    if (!rejectedMutation.ok) equal(rejectedMutation.reason, "invalid_calendar", "journal failure is distinguishable from user action failure");
    assert(TRAINING_CALENDAR_LIMITATION.includes("readiness"), "the calendar's non-physiology boundary is exported");
  }],
  ["excludes malformed runtime records from adherence instead of throwing or crediting them", () => {
    const malformedEntries: unknown[] = [
      null,
      {},
      {
        ...baseEntry,
        entryId: "invalid-date",
        scheduledFor: "2026-02-30",
      },
      baseEntry,
    ];
    const adherence = evaluateTrainingCalendarAdherence(
      malformedEntries as TrainingCalendarEntry[],
      { through: "2026-03-02" },
    );
    equal(adherence.invalidEntryCount, 3, "each malformed runtime record is excluded and counted");
    equal(adherence.dueIntentCount, 1, "only the valid local entry contributes to adherence");
    equal(adherence.unresolvedDueIntentCount, 1, "the valid scheduled entry remains transparent");
    assert(adherence.validationIssues.length >= 3, "raw validation issues remain available for recovery UI");

    const nonArrayAdherence = evaluateTrainingCalendarAdherence(
      null as unknown as TrainingCalendarEntry[],
      { through: "2026-03-02" },
    );
    equal(nonArrayAdherence.invalidEntryCount, 1, "a malformed journal container is reported safely");
    equal(nonArrayAdherence.dueIntentCount, 0, "a malformed journal container cannot create an adherence claim");

    const completed = successfulEntries(completeTrainingCalendarEntry([baseEntry], {
      entryId: baseEntry.entryId,
      completedWorkoutId: "history-with-malformed-evidence",
      completedAt: "2026-03-02T08:00:00.000Z",
    }));
    const malformedEvidence = evaluateTrainingCalendarAdherence(completed, {
      through: "2026-03-02",
      workouts: [null] as unknown as readonly Pick<LocalWorkoutSummary, "workoutId" | "status">[],
    });
    equal(malformedEvidence.verifiedCompletedIntentCount, 0, "malformed supplied history cannot verify a completion");
    equal(malformedEvidence.unverifiedCompletedIntentCount, 1, "malformed supplied history is surfaced as unverified");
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
  throw new Error(`${failures} training calendar regression test${failures === 1 ? "" : "s"} failed.`);
}

console.log(`${tests.length} training calendar tests passed`);
