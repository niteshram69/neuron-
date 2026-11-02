import type { StructuredWorkout } from "./structured-workouts";
import type { LocalWorkoutSummary, WorkoutActivityType } from "../types/workout";

/**
 * Local, calendar-only planning primitives. A calendar entry is an explicit
 * intention chosen by the person; it is not a generated training prescription
 * and never infers fitness, recovery, injury risk, or readiness.
 */
export const TRAINING_CALENDAR_SOURCE = "on_device" as const;

export const TRAINING_CALENDAR_LIMITATION =
  "Calendar adherence reflects explicit local schedule choices and manually linked local workouts. It does not estimate fitness, recovery, readiness, injury risk, training load, or medical guidance." as const;

/** A timezone-free civil date, always written as YYYY-MM-DD. */
export type TrainingCalendarDate = string;

export const TRAINING_CALENDAR_ENTRY_SOURCES = [
  "local_authored",
  "local_template",
  "manual",
] as const;
export type TrainingCalendarEntrySource = (typeof TRAINING_CALENDAR_ENTRY_SOURCES)[number];

export const TRAINING_CALENDAR_ENTRY_STATUSES = [
  "scheduled",
  "completed",
  "completion_cleared",
  "skipped",
  "rescheduled",
] as const;
export type TrainingCalendarEntryStatus = (typeof TRAINING_CALENDAR_ENTRY_STATUSES)[number];

export type TrainingCalendarEntry = {
  entryId: string;
  title: string;
  activityType: WorkoutActivityType;
  /** Civil date selected by the person, rather than an implicit device timezone conversion. */
  scheduledFor: TrainingCalendarDate;
  source: TrainingCalendarEntrySource;
  /** Optional identity link to a local structured-workout definition. */
  structuredWorkoutId?: string;
  notes?: string;
  /**
   * `completion_cleared` is terminal: a former canonical completion link was
   * deliberately removed and must not be reconstructed from this journal.
   */
  status: TrainingCalendarEntryStatus;
  /** Present on a completed entry and explicitly selected by the caller. */
  completedWorkoutId?: string;
  completedAt?: string;
  /** Present on an explicitly skipped entry. */
  skippedAt?: string;
  skipReason?: string;
  /** Audit link from an older entry to its replacement. */
  rescheduledToEntryId?: string;
  rescheduledAt?: string;
  /** Audit link from a replacement entry to the entry it superseded. */
  rescheduledFromEntryId?: string;
};

export type TrainingCalendarEntryDraft = Omit<
  TrainingCalendarEntry,
  | "status"
  | "completedWorkoutId"
  | "completedAt"
  | "skippedAt"
  | "skipReason"
  | "rescheduledToEntryId"
  | "rescheduledAt"
  | "rescheduledFromEntryId"
>;

export type TrainingCalendarEntryValidationIssueCode =
  | "not_an_entry"
  | "missing_entry_id"
  | "invalid_title"
  | "invalid_activity_type"
  | "invalid_scheduled_date"
  | "invalid_source"
  | "invalid_structured_workout_id"
  | "invalid_notes"
  | "invalid_status"
  | "invalid_completed_workout_id"
  | "invalid_completed_at"
  | "invalid_skipped_at"
  | "invalid_skip_reason"
  | "invalid_rescheduled_to"
  | "invalid_rescheduled_at"
  | "invalid_rescheduled_from"
  | "unexpected_terminal_metadata"
  | "duplicate_entry_id"
  | "orphan_reschedule"
  | "reschedule_mismatch"
  | "reschedule_cycle"
  | "duplicate_completed_workout";

export type TrainingCalendarEntryValidationIssue = {
  code: TrainingCalendarEntryValidationIssueCode;
  message: string;
  entryId?: string;
};

export type TrainingCalendarMutationFailureReason =
  | "invalid_calendar"
  | "invalid_request"
  | "missing_entry"
  | "entry_not_scheduled"
  | "duplicate_entry_id"
  | "duplicate_completed_workout";

export type TrainingCalendarMutationSuccess = {
  ok: true;
  entries: readonly TrainingCalendarEntry[];
  changedEntryIds: readonly string[];
};

export type TrainingCalendarMutationFailure = {
  ok: false;
  reason: TrainingCalendarMutationFailureReason;
  message: string;
  validationIssues?: readonly TrainingCalendarEntryValidationIssue[];
};

export type TrainingCalendarMutationResult =
  | TrainingCalendarMutationSuccess
  | TrainingCalendarMutationFailure;

export type TrainingCalendarRescheduleRequest = {
  entryId: string;
  replacementEntryId: string;
  scheduledFor: TrainingCalendarDate;
  rescheduledAt: string;
};

export type TrainingCalendarCompletionRequest = {
  entryId: string;
  completedWorkoutId: string;
  completedAt: string;
};

export type TrainingCalendarSkipRequest = {
  entryId: string;
  skippedAt: string;
  skipReason?: string;
};

export type TrainingCalendarDay = {
  date: TrainingCalendarDate;
  /** Active and terminal entries assigned to the day, in stored order. */
  entries: readonly TrainingCalendarEntry[];
  scheduledEntries: readonly TrainingCalendarEntry[];
  completedEntries: readonly TrainingCalendarEntry[];
  /** Entries whose former canonical completion link was deliberately cleared. */
  clearedCompletionEntries: readonly TrainingCalendarEntry[];
  skippedEntries: readonly TrainingCalendarEntry[];
  /** Hidden by default so an old date does not look like a missed session. */
  rescheduledEntries: readonly TrainingCalendarEntry[];
};

export type TrainingCalendarAdherenceOptions = {
  /** Civil date through which planned entries are evaluated. Required for reproducibility. */
  through: TrainingCalendarDate;
  /** Optional local history used only to verify explicitly linked workout IDs. */
  workouts?: readonly Pick<LocalWorkoutSummary, "workoutId" | "status">[];
};

export type TrainingCalendarAdherence = {
  source: typeof TRAINING_CALENDAR_SOURCE;
  through: TrainingCalendarDate;
  dueIntentCount: number;
  completedIntentCount: number;
  skippedIntentCount: number;
  unresolvedDueIntentCount: number;
  overdueUnresolvedIntentCount: number;
  upcomingIntentCount: number;
  rescheduledEntryCount: number;
  /** Terminal completions whose linked canonical workout history was cleared. Excluded from intent counts. */
  clearedCompletionEntryCount: number;
  /** Completed divided by all due intentions, never a prediction or health score. */
  completionRate: number | null;
  verifiedCompletedIntentCount: number;
  unverifiedCompletedIntentCount: number;
  invalidEntryCount: number;
  validationIssues: readonly TrainingCalendarEntryValidationIssue[];
  limitation: typeof TRAINING_CALENDAR_LIMITATION;
};

type EntryRecord = Record<string, unknown>;

function isRecord(value: unknown): value is EntryRecord {
  return typeof value === "object" && value !== null;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isActivityType(value: unknown): value is WorkoutActivityType {
  return value === "running" || value === "walking" || value === "cycling";
}

function isEntrySource(value: unknown): value is TrainingCalendarEntrySource {
  return typeof value === "string" && (TRAINING_CALENDAR_ENTRY_SOURCES as readonly string[]).includes(value);
}

function isEntryStatus(value: unknown): value is TrainingCalendarEntryStatus {
  return typeof value === "string" && (TRAINING_CALENDAR_ENTRY_STATUSES as readonly string[]).includes(value);
}

/**
 * Parse an ISO 8601 instant without accepting host-local time or Date's
 * normalisation of impossible civil values. Calendar audit instants must name
 * an explicit UTC designator or numeric UTC offset.
 */
function parseInstant(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const millisecond = Number((match[7] ?? "").padEnd(3, "0"));
  const offset = match[8]!;

  if (year < 1 || year > 9_999 || month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month) ||
    hour > 23 || minute > 59 || second > 59) {
    return null;
  }

  let offsetMinutes = 0;
  if (offset !== "Z") {
    const offsetHours = Number(offset.slice(1, 3));
    const offsetRemainderMinutes = Number(offset.slice(4, 6));
    // ISO 8601 UTC offsets are bounded by 14 hours; 14:xx itself is not a
    // real offset unless the minute component is zero.
    if (offsetHours > 14 || offsetRemainderMinutes > 59 || (offsetHours === 14 && offsetRemainderMinutes !== 0)) {
      return null;
    }
    offsetMinutes = (offsetHours * 60 + offsetRemainderMinutes) * (offset[0] === "+" ? 1 : -1);
  }

  // Date.UTC applies a legacy 1900 offset to years 0–99, so set the full year
  // explicitly after constructing a neutral date. All civil components above
  // have already been checked, preventing Date from silently carrying values.
  const wallClock = new Date(0);
  wallClock.setUTCFullYear(year, month - 1, day);
  wallClock.setUTCHours(hour, minute, second, millisecond);
  const milliseconds = wallClock.getTime() - offsetMinutes * 60_000;
  return Number.isFinite(milliseconds) ? milliseconds : null;
}

function instantMillisecondsForCalendarConversion(instant: Date | string | number): number | null {
  if (instant instanceof Date) {
    const milliseconds = instant.getTime();
    return Number.isFinite(milliseconds) ? milliseconds : null;
  }
  if (typeof instant === "string") return parseInstant(instant);
  if (typeof instant !== "number" || !Number.isInteger(instant)) return null;
  return Number.isFinite(new Date(instant).getTime()) ? instant : null;
}

function calendarDateParts(value: TrainingCalendarDate): readonly [number, number, number] {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) throw new RangeError("Training calendar date must use YYYY-MM-DD.");
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function daysInMonth(year: number, month: number): number {
  if (month === 2) return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28;
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

function entryIdForIssue(value: unknown): string | undefined {
  return isRecord(value) && isNonEmptyString(value.entryId) ? value.entryId.trim() : undefined;
}

function issue(
  code: TrainingCalendarEntryValidationIssueCode,
  message: string,
  value?: unknown,
): TrainingCalendarEntryValidationIssue {
  const entryId = entryIdForIssue(value);
  return entryId === undefined ? { code, message } : { code, message, entryId };
}

/** Strictly validate a civil date without letting Date silently normalise it. */
export function isTrainingCalendarDate(value: unknown): value is TrainingCalendarDate {
  if (typeof value !== "string") return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  return year >= 1 && year <= 9_999 && month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(year, month);
}

/** Compare civil dates without relying on the host device's timezone. */
export function compareTrainingCalendarDates(left: TrainingCalendarDate, right: TrainingCalendarDate): number {
  if (!isTrainingCalendarDate(left) || !isTrainingCalendarDate(right)) {
    throw new RangeError("Training calendar date comparison requires valid YYYY-MM-DD dates.");
  }
  return left === right ? 0 : left < right ? -1 : 1;
}

/** Move a civil date by a whole number of days using UTC only for calendar arithmetic. */
export function addTrainingCalendarDays(date: TrainingCalendarDate, days: number): TrainingCalendarDate {
  if (!isTrainingCalendarDate(date) || !Number.isInteger(days)) {
    throw new RangeError("Adding calendar days requires a valid date and a whole-day offset.");
  }
  const [year, month, day] = calendarDateParts(date);
  const result = new Date(Date.UTC(year, month - 1, day + days));
  const resultYear = result.getUTCFullYear();
  if (resultYear < 1 || resultYear > 9_999) throw new RangeError("Calendar date is outside the supported range.");
  return `${String(resultYear).padStart(4, "0")}-${String(result.getUTCMonth() + 1).padStart(2, "0")}-${String(result.getUTCDate()).padStart(2, "0")}`;
}

/** ISO weekday: Monday is 1 and Sunday is 7. */
export function trainingCalendarIsoWeekday(date: TrainingCalendarDate): 1 | 2 | 3 | 4 | 5 | 6 | 7 {
  if (!isTrainingCalendarDate(date)) throw new RangeError("Weekday lookup requires a valid training calendar date.");
  const [year, month, day] = calendarDateParts(date);
  const nativeDay = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return (nativeDay === 0 ? 7 : nativeDay) as 1 | 2 | 3 | 4 | 5 | 6 | 7;
}

/**
 * Convert a timestamp only when a caller deliberately supplies its local UTC
 * offset. Calendar entries themselves remain civil dates so travel cannot
 * silently move them between days.
 */
export function trainingCalendarDateFromInstant(
  instant: Date | string | number,
  utcOffsetMinutes: number,
): TrainingCalendarDate {
  const milliseconds = instantMillisecondsForCalendarConversion(instant);
  if (milliseconds === null || !Number.isFinite(milliseconds) || !Number.isInteger(utcOffsetMinutes) || Math.abs(utcOffsetMinutes) > 14 * 60) {
    throw new RangeError("Calendar conversion requires a valid instant and UTC offset within 14 hours.");
  }
  const adjusted = new Date(milliseconds + utcOffsetMinutes * 60_000);
  const year = adjusted.getUTCFullYear();
  if (year < 1 || year > 9_999) throw new RangeError("Calendar date is outside the supported range.");
  return `${String(year).padStart(4, "0")}-${String(adjusted.getUTCMonth() + 1).padStart(2, "0")}-${String(adjusted.getUTCDate()).padStart(2, "0")}`;
}

/** Validate a single persisted entry without modifying or guessing its meaning. */
export function validateTrainingCalendarEntry(value: unknown): readonly TrainingCalendarEntryValidationIssue[] {
  if (!isRecord(value)) return [issue("not_an_entry", "A training calendar entry must be an object.")];
  const issues: TrainingCalendarEntryValidationIssue[] = [];
  if (!isNonEmptyString(value.entryId)) issues.push(issue("missing_entry_id", "A training calendar entry requires a non-empty entryId.", value));
  if (!isNonEmptyString(value.title)) issues.push(issue("invalid_title", "A training calendar entry requires a non-empty title.", value));
  if (!isActivityType(value.activityType)) issues.push(issue("invalid_activity_type", "Entry activityType must be running, walking, or cycling.", value));
  if (!isTrainingCalendarDate(value.scheduledFor)) issues.push(issue("invalid_scheduled_date", "scheduledFor must be a valid YYYY-MM-DD civil date.", value));
  if (!isEntrySource(value.source)) issues.push(issue("invalid_source", "Entry source must be local_authored, local_template, or manual.", value));
  if (value.structuredWorkoutId !== undefined && !isNonEmptyString(value.structuredWorkoutId)) {
    issues.push(issue("invalid_structured_workout_id", "structuredWorkoutId must be omitted or a non-empty string.", value));
  }
  if (value.notes !== undefined && typeof value.notes !== "string") {
    issues.push(issue("invalid_notes", "notes must be omitted or a string.", value));
  }
  if (!isEntryStatus(value.status)) {
    issues.push(issue("invalid_status", "Entry status must be scheduled, completed, completion_cleared, skipped, or rescheduled.", value));
    return issues;
  }

  const hasCompletionMetadata = value.completedWorkoutId !== undefined || value.completedAt !== undefined;
  const hasSkipMetadata = value.skippedAt !== undefined || value.skipReason !== undefined;
  const hasRescheduleTargetMetadata = value.rescheduledToEntryId !== undefined || value.rescheduledAt !== undefined;
  if (value.rescheduledFromEntryId !== undefined && (!isNonEmptyString(value.rescheduledFromEntryId) || value.rescheduledFromEntryId === value.entryId)) {
    issues.push(issue("invalid_rescheduled_from", "rescheduledFromEntryId must be a different non-empty entry ID when supplied.", value));
  }

  if (value.status === "scheduled") {
    if (hasCompletionMetadata || hasSkipMetadata || hasRescheduleTargetMetadata) {
      issues.push(issue("unexpected_terminal_metadata", "A scheduled entry cannot contain completion, skip, or replacement metadata.", value));
    }
    return issues;
  }

  if (value.status === "completed") {
    if (!isNonEmptyString(value.completedWorkoutId)) {
      issues.push(issue("invalid_completed_workout_id", "A completed entry requires a non-empty completedWorkoutId.", value));
    }
    if (parseInstant(value.completedAt) === null) {
      issues.push(issue("invalid_completed_at", "A completed entry requires a valid ISO completedAt instant.", value));
    }
    if (hasSkipMetadata || hasRescheduleTargetMetadata) {
      issues.push(issue("unexpected_terminal_metadata", "A completed entry cannot contain skip or replacement metadata.", value));
    }
    return issues;
  }

  if (value.status === "completion_cleared") {
    if (hasCompletionMetadata || hasSkipMetadata || hasRescheduleTargetMetadata) {
      issues.push(issue(
        "unexpected_terminal_metadata",
        "A completion-cleared entry cannot retain completion, skip, or replacement metadata.",
        value,
      ));
    }
    return issues;
  }

  if (value.status === "skipped") {
    if (parseInstant(value.skippedAt) === null) {
      issues.push(issue("invalid_skipped_at", "A skipped entry requires a valid ISO skippedAt instant.", value));
    }
    if (value.skipReason !== undefined && !isNonEmptyString(value.skipReason)) {
      issues.push(issue("invalid_skip_reason", "skipReason must be omitted or a non-empty string.", value));
    }
    if (hasCompletionMetadata || hasRescheduleTargetMetadata) {
      issues.push(issue("unexpected_terminal_metadata", "A skipped entry cannot contain completion or replacement metadata.", value));
    }
    return issues;
  }

  if (!isNonEmptyString(value.rescheduledToEntryId) || value.rescheduledToEntryId === value.entryId) {
    issues.push(issue("invalid_rescheduled_to", "A rescheduled entry requires a different non-empty rescheduledToEntryId.", value));
  }
  if (parseInstant(value.rescheduledAt) === null) {
    issues.push(issue("invalid_rescheduled_at", "A rescheduled entry requires a valid ISO rescheduledAt instant.", value));
  }
  if (hasCompletionMetadata || hasSkipMetadata) {
    issues.push(issue("unexpected_terminal_metadata", "A rescheduled entry cannot contain completion or skip metadata.", value));
  }
  return issues;
}

/**
 * Validate cross-entry audit links. A replacement chain must be bidirectional
 * and acyclic, while a completed local workout may be linked exactly once.
 */
export function validateTrainingCalendarEntries(entries: unknown): readonly TrainingCalendarEntryValidationIssue[] {
  if (!Array.isArray(entries)) {
    return [issue("not_an_entry", "Training calendar entries must be an array.")];
  }
  const issues: TrainingCalendarEntryValidationIssue[] = [];
  const byId = new Map<string, TrainingCalendarEntry>();
  const completedWorkoutIds = new Map<string, string>();

  for (const rawEntry of entries) {
    issues.push(...validateTrainingCalendarEntry(rawEntry));
    if (!isRecord(rawEntry) || !isNonEmptyString(rawEntry.entryId)) continue;
    const entryId = rawEntry.entryId.trim();
    if (byId.has(entryId)) {
      issues.push({ code: "duplicate_entry_id", message: "Calendar entry IDs must be unique.", entryId });
      continue;
    }
    byId.set(entryId, rawEntry as unknown as TrainingCalendarEntry);
  }

  for (const entry of byId.values()) {
    if (entry.status === "completed" && isNonEmptyString(entry.completedWorkoutId)) {
      const linkedEntryId = completedWorkoutIds.get(entry.completedWorkoutId);
      if (linkedEntryId !== undefined) {
        issues.push({
          code: "duplicate_completed_workout",
          message: `Completed workout ${entry.completedWorkoutId} is already linked to ${linkedEntryId}.`,
          entryId: entry.entryId,
        });
      } else {
        completedWorkoutIds.set(entry.completedWorkoutId, entry.entryId);
      }
    }

    if (entry.status === "rescheduled" && isNonEmptyString(entry.rescheduledToEntryId)) {
      const replacement = byId.get(entry.rescheduledToEntryId);
      if (!replacement) {
        issues.push({ code: "orphan_reschedule", message: "A rescheduled entry must point to an existing replacement entry.", entryId: entry.entryId });
      } else if (replacement.rescheduledFromEntryId !== entry.entryId) {
        issues.push({ code: "reschedule_mismatch", message: "Replacement entry must point back to the rescheduled entry.", entryId: entry.entryId });
      }
    }

    if (isNonEmptyString(entry.rescheduledFromEntryId)) {
      const previous = byId.get(entry.rescheduledFromEntryId);
      if (!previous) {
        issues.push({ code: "orphan_reschedule", message: "A replacement entry must point back to an existing rescheduled entry.", entryId: entry.entryId });
      } else if (previous.status !== "rescheduled" || previous.rescheduledToEntryId !== entry.entryId) {
        issues.push({ code: "reschedule_mismatch", message: "rescheduledFromEntryId must reference an entry that names this replacement.", entryId: entry.entryId });
      }
    }
  }

  for (const entry of byId.values()) {
    const seen = new Set<string>();
    let current: TrainingCalendarEntry | undefined = entry;
    while (current?.status === "rescheduled" && isNonEmptyString(current.rescheduledToEntryId)) {
      if (seen.has(current.entryId)) {
        issues.push({ code: "reschedule_cycle", message: "Reschedule links cannot form a cycle.", entryId: entry.entryId });
        break;
      }
      seen.add(current.entryId);
      current = byId.get(current.rescheduledToEntryId);
    }
  }

  return issues;
}

/** Construct one explicit local schedule entry; no ID or date is guessed. */
export function createTrainingCalendarEntry(draft: TrainingCalendarEntryDraft): TrainingCalendarEntry {
  const entry: TrainingCalendarEntry = { ...draft, status: "scheduled" };
  const issues = validateTrainingCalendarEntry(entry);
  if (issues.length > 0) throw new RangeError(issues.map((item) => item.message).join(" "));
  return entry;
}

/**
 * Associate a local structured-workout definition with one exact calendar day.
 * The association preserves identity and title only; it does not turn plan
 * stages, pace cues, or effort cues into a health or performance claim.
 */
export function scheduleStructuredWorkout(
  entryId: string,
  scheduledFor: TrainingCalendarDate,
  workout: Pick<StructuredWorkout, "id" | "title" | "activityType" | "source">,
  notes?: string,
): TrainingCalendarEntry {
  return createTrainingCalendarEntry({
    entryId,
    title: workout.title,
    activityType: workout.activityType,
    scheduledFor,
    source: workout.source,
    structuredWorkoutId: workout.id,
    notes,
  });
}

/**
 * Whether an exact structured-workout identity is retained anywhere in the
 * local calendar journal, including completed, skipped, rescheduled, and
 * completion-cleared history. Callers use this before removal so a plan does
 * not lose the identity of its original stage layout. This is a domain-level
 * guard, not a database foreign-key constraint.
 */
export function isStructuredWorkoutReferenced(
  entries: readonly Pick<TrainingCalendarEntry, "structuredWorkoutId">[],
  workoutId: string,
): boolean {
  if (!isNonEmptyString(workoutId)) {
    throw new RangeError("A structured workout reference check requires a non-empty workout ID.");
  }
  return entries.some((entry) => entry.structuredWorkoutId === workoutId);
}

function invalidCalendarFailure(entries: readonly TrainingCalendarEntry[]): TrainingCalendarMutationFailure | null {
  const validationIssues = validateTrainingCalendarEntries(entries);
  return validationIssues.length === 0
    ? null
    : {
      ok: false,
      reason: "invalid_calendar",
      message: "Calendar changes require a valid, internally consistent local calendar.",
      validationIssues,
    };
}

function failure(reason: TrainingCalendarMutationFailureReason, message: string): TrainingCalendarMutationFailure {
  return { ok: false, reason, message };
}

function replaceEntry(
  entries: readonly TrainingCalendarEntry[],
  entryId: string,
  replacement: TrainingCalendarEntry,
): readonly TrainingCalendarEntry[] {
  return entries.map((entry) => entry.entryId === entryId ? replacement : entry);
}

function blankTerminalFields(entry: TrainingCalendarEntry): Omit<TrainingCalendarEntry, "status" | "completedWorkoutId" | "completedAt" | "skippedAt" | "skipReason" | "rescheduledToEntryId" | "rescheduledAt"> {
  const {
    status: _status,
    completedWorkoutId: _completedWorkoutId,
    completedAt: _completedAt,
    skippedAt: _skippedAt,
    skipReason: _skipReason,
    rescheduledToEntryId: _rescheduledToEntryId,
    rescheduledAt: _rescheduledAt,
    ...base
  } = entry;
  return base;
}

/**
 * Replace one still-scheduled entry with a linked successor. The historical
 * entry remains in the journal as `rescheduled`, so rescheduling cannot make
 * a past planned session look missed or silently rewrite the original date.
 */
export function rescheduleTrainingCalendarEntry(
  entries: readonly TrainingCalendarEntry[],
  request: TrainingCalendarRescheduleRequest,
): TrainingCalendarMutationResult {
  const calendarFailure = invalidCalendarFailure(entries);
  if (calendarFailure) return calendarFailure;
  if (!isNonEmptyString(request.entryId) || !isNonEmptyString(request.replacementEntryId) ||
    request.entryId === request.replacementEntryId || !isTrainingCalendarDate(request.scheduledFor) ||
    parseInstant(request.rescheduledAt) === null) {
    return failure("invalid_request", "Rescheduling requires different non-empty entry IDs, a valid civil date, and a valid ISO instant.");
  }
  if (entries.some((entry) => entry.entryId === request.replacementEntryId)) {
    return failure("duplicate_entry_id", "The replacementEntryId is already used by another calendar entry.");
  }
  const current = entries.find((entry) => entry.entryId === request.entryId);
  if (!current) return failure("missing_entry", "The calendar entry to reschedule does not exist.");
  if (current.status !== "scheduled") return failure("entry_not_scheduled", "Only a still-scheduled entry can be rescheduled.");

  const base = blankTerminalFields(current);
  const historical: TrainingCalendarEntry = {
    ...base,
    status: "rescheduled",
    rescheduledToEntryId: request.replacementEntryId,
    rescheduledAt: request.rescheduledAt,
  };
  const replacement: TrainingCalendarEntry = {
    ...base,
    entryId: request.replacementEntryId,
    scheduledFor: request.scheduledFor,
    status: "scheduled",
    rescheduledFromEntryId: current.entryId,
  };
  return {
    ok: true,
    entries: [...replaceEntry(entries, current.entryId, historical), replacement],
    changedEntryIds: [current.entryId, replacement.entryId],
  };
}

/** Explicitly link one scheduled intent to one local workout record. */
export function completeTrainingCalendarEntry(
  entries: readonly TrainingCalendarEntry[],
  request: TrainingCalendarCompletionRequest,
): TrainingCalendarMutationResult {
  const calendarFailure = invalidCalendarFailure(entries);
  if (calendarFailure) return calendarFailure;
  if (!isNonEmptyString(request.entryId) || !isNonEmptyString(request.completedWorkoutId) || parseInstant(request.completedAt) === null) {
    return failure("invalid_request", "Completion requires non-empty entry and workout IDs plus a valid ISO completion instant.");
  }
  const current = entries.find((entry) => entry.entryId === request.entryId);
  if (!current) return failure("missing_entry", "The calendar entry to complete does not exist.");
  if (current.status !== "scheduled") return failure("entry_not_scheduled", "Only a still-scheduled entry can be marked complete.");
  if (entries.some((entry) => entry.status === "completed" && entry.completedWorkoutId === request.completedWorkoutId)) {
    return failure("duplicate_completed_workout", "A local workout can be linked to only one planned calendar entry.");
  }

  const completed: TrainingCalendarEntry = {
    ...blankTerminalFields(current),
    status: "completed",
    completedWorkoutId: request.completedWorkoutId,
    completedAt: request.completedAt,
  };
  return { ok: true, entries: replaceEntry(entries, current.entryId, completed), changedEntryIds: [current.entryId] };
}

/**
 * Clear one explicit canonical workout link after that workout history was
 * deliberately removed. The calendar entry remains terminal rather than being
 * recast as a skip or a live scheduled intention.
 */
export function clearTrainingCalendarCompletedWorkoutId(
  entries: readonly TrainingCalendarEntry[],
  completedWorkoutId: string,
): TrainingCalendarMutationResult {
  return clearTrainingCalendarCompletedWorkoutIds(entries, [completedWorkoutId]);
}

/**
 * Clear explicit canonical workout links without inferring replacements. This
 * is a pure, idempotent journal transition: IDs not currently linked to a
 * completed entry leave the valid calendar unchanged.
 */
export function clearTrainingCalendarCompletedWorkoutIds(
  entries: readonly TrainingCalendarEntry[],
  completedWorkoutIds: readonly string[],
): TrainingCalendarMutationResult {
  const calendarFailure = invalidCalendarFailure(entries);
  if (calendarFailure) return calendarFailure;
  if (!Array.isArray(completedWorkoutIds) || completedWorkoutIds.length === 0 ||
    completedWorkoutIds.some((completedWorkoutId) => !isNonEmptyString(completedWorkoutId)) ||
    new Set(completedWorkoutIds).size !== completedWorkoutIds.length) {
    return failure(
      "invalid_request",
      "Clearing completion history requires one or more unique non-empty completed workout IDs.",
    );
  }

  const idsToClear = new Set(completedWorkoutIds);
  const changedEntryIds: string[] = [];
  const updatedEntries = entries.map((entry) => {
    if (entry.status !== "completed" || !idsToClear.has(entry.completedWorkoutId!)) return entry;
    changedEntryIds.push(entry.entryId);
    return {
      ...blankTerminalFields(entry),
      status: "completion_cleared" as const,
    };
  });
  return { ok: true, entries: updatedEntries, changedEntryIds };
}

/** Record an intentional skip; overdue/missed state is otherwise derived, never written as a guess. */
export function skipTrainingCalendarEntry(
  entries: readonly TrainingCalendarEntry[],
  request: TrainingCalendarSkipRequest,
): TrainingCalendarMutationResult {
  const calendarFailure = invalidCalendarFailure(entries);
  if (calendarFailure) return calendarFailure;
  if (!isNonEmptyString(request.entryId) || parseInstant(request.skippedAt) === null ||
    (request.skipReason !== undefined && !isNonEmptyString(request.skipReason))) {
    return failure("invalid_request", "Skipping requires an entry ID, a valid ISO instant, and an optional non-empty reason.");
  }
  const current = entries.find((entry) => entry.entryId === request.entryId);
  if (!current) return failure("missing_entry", "The calendar entry to skip does not exist.");
  if (current.status !== "scheduled") return failure("entry_not_scheduled", "Only a still-scheduled entry can be skipped.");
  const skipped: TrainingCalendarEntry = {
    ...blankTerminalFields(current),
    status: "skipped",
    skippedAt: request.skippedAt,
    ...(request.skipReason === undefined ? {} : { skipReason: request.skipReason }),
  };
  return { ok: true, entries: replaceEntry(entries, current.entryId, skipped), changedEntryIds: [current.entryId] };
}

/** Return one date's entries with reschedule history opt-in rather than hidden mutation. */
export function getTrainingCalendarDay(
  entries: readonly TrainingCalendarEntry[],
  date: TrainingCalendarDate,
  options: { includeRescheduled?: boolean } = {},
): TrainingCalendarDay {
  if (!isTrainingCalendarDate(date)) throw new RangeError("Calendar day lookup requires a valid YYYY-MM-DD date.");
  const entriesForDate = entries.filter((entry) => entry.scheduledFor === date && (options.includeRescheduled || entry.status !== "rescheduled"));
  return {
    date,
    entries: entriesForDate,
    scheduledEntries: entriesForDate.filter((entry) => entry.status === "scheduled"),
    completedEntries: entriesForDate.filter((entry) => entry.status === "completed"),
    clearedCompletionEntries: entriesForDate.filter((entry) => entry.status === "completion_cleared"),
    skippedEntries: entriesForDate.filter((entry) => entry.status === "skipped"),
    rescheduledEntries: options.includeRescheduled ? entriesForDate.filter((entry) => entry.status === "rescheduled") : [],
  };
}

function completedWorkoutEvidence(
  workouts: readonly Pick<LocalWorkoutSummary, "workoutId" | "status">[] | undefined,
): ReadonlyMap<string, "valid" | "invalid_or_duplicate"> | null {
  if (!workouts) return null;
  const evidence = new Map<string, "valid" | "invalid_or_duplicate">();
  // Runtime values can originate in a local store despite the static type.
  // Treat malformed supplied history as unavailable evidence rather than
  // crediting a completion from it.
  if (!Array.isArray(workouts)) return evidence;
  for (const workout of workouts) {
    if (!isRecord(workout) || !isNonEmptyString(workout.workoutId)) continue;
    const workoutId = workout.workoutId.trim();
    const existing = evidence.get(workoutId);
    if (existing !== undefined) {
      evidence.set(workoutId, "invalid_or_duplicate");
    } else {
      evidence.set(workoutId, workout.status === "completed" ? "valid" : "invalid_or_duplicate");
    }
  }
  return evidence;
}

/**
 * Calculate transparent plan completion from calendar facts. Rescheduled
 * history and deliberately cleared completion history are excluded from both
 * numerator and denominator; only a still-live intent represents adherence.
 */
export function evaluateTrainingCalendarAdherence(
  entries: readonly TrainingCalendarEntry[],
  options: TrainingCalendarAdherenceOptions,
): TrainingCalendarAdherence {
  if (!isTrainingCalendarDate(options.through)) {
    throw new RangeError("Training calendar adherence requires a valid through date.");
  }
  const validationIssues = validateTrainingCalendarEntries(entries);
  const rawEntries: readonly unknown[] = Array.isArray(entries) ? entries : [];
  const invalidEntryIds = new Set(validationIssues.map((entry) => entry.entryId).filter((entryId): entryId is string => entryId !== undefined));
  const invalidEntryIndexes = new Set<number>();
  for (let index = 0; index < rawEntries.length; index += 1) {
    const rawEntry = rawEntries[index];
    if (!isRecord(rawEntry) || !isNonEmptyString(rawEntry.entryId) || validateTrainingCalendarEntry(rawEntry).length > 0) {
      invalidEntryIndexes.add(index);
      continue;
    }
    // Cross-entry failures (duplicates, broken reschedule links, and cycles)
    // are reported by entry ID. Apply them to every matching raw record so a
    // malformed journal cannot be counted toward adherence.
    if (invalidEntryIds.has(rawEntry.entryId.trim())) invalidEntryIndexes.add(index);
  }
  const evidence = completedWorkoutEvidence(options.workouts);
  let dueIntentCount = 0;
  let completedIntentCount = 0;
  let skippedIntentCount = 0;
  let unresolvedDueIntentCount = 0;
  let overdueUnresolvedIntentCount = 0;
  let upcomingIntentCount = 0;
  let rescheduledEntryCount = 0;
  let clearedCompletionEntryCount = 0;
  let verifiedCompletedIntentCount = 0;
  let unverifiedCompletedIntentCount = 0;

  for (let index = 0; index < rawEntries.length; index += 1) {
    if (invalidEntryIndexes.has(index)) continue;
    // Entries that reach this point passed both their local and cross-entry
    // validation. The cast prevents malformed runtime records from being read
    // before those checks have excluded them.
    const entry = rawEntries[index] as TrainingCalendarEntry;
    if (entry.status === "rescheduled") {
      rescheduledEntryCount += 1;
      continue;
    }
    if (entry.status === "completion_cleared") {
      clearedCompletionEntryCount += 1;
      continue;
    }
    const dateComparison = compareTrainingCalendarDates(entry.scheduledFor, options.through);
    if (dateComparison > 0) {
      upcomingIntentCount += 1;
      continue;
    }
    dueIntentCount += 1;
    if (entry.status === "completed") {
      completedIntentCount += 1;
      if (evidence === null || evidence.get(entry.completedWorkoutId!) === "valid") {
        verifiedCompletedIntentCount += 1;
      } else {
        unverifiedCompletedIntentCount += 1;
      }
    } else if (entry.status === "skipped") {
      skippedIntentCount += 1;
    } else {
      unresolvedDueIntentCount += 1;
      if (dateComparison < 0) overdueUnresolvedIntentCount += 1;
    }
  }

  return {
    source: TRAINING_CALENDAR_SOURCE,
    through: options.through,
    dueIntentCount,
    completedIntentCount,
    skippedIntentCount,
    unresolvedDueIntentCount,
    overdueUnresolvedIntentCount,
    upcomingIntentCount,
    rescheduledEntryCount,
    clearedCompletionEntryCount,
    completionRate: dueIntentCount === 0 ? null : completedIntentCount / dueIntentCount,
    verifiedCompletedIntentCount,
    unverifiedCompletedIntentCount,
    invalidEntryCount: Array.isArray(entries) ? invalidEntryIndexes.size : 1,
    validationIssues,
    limitation: TRAINING_CALENDAR_LIMITATION,
  };
}
