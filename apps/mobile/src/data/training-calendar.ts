import * as SQLite from "expo-sqlite";

import {
  TrainingCalendarEntry,
  TrainingCalendarEntryValidationIssue,
  validateTrainingCalendarEntries,
} from "../domain/training-calendar";
import { SerialOperationGate } from "./serial-operation-gate";

const CALENDAR_JOURNAL_KEY = "owner_calendar";
const CALENDAR_JOURNAL_SCHEMA_VERSION = 1;

type TrainingCalendarJournalRow = {
  journal_key: string;
  schema_version: number;
  entries_json: string;
};

/**
 * A synchronous full-journal transform. The callback receives a detached,
 * validated snapshot and must return the complete next journal, not a patch.
 */
export type TrainingCalendarEntriesMutation = (
  entries: readonly TrainingCalendarEntry[],
) => readonly TrainingCalendarEntry[];

/**
 * A calendar journal that cannot be decoded or passes no integrity check is
 * deliberately left untouched. Callers can surface recovery guidance without
 * silently dropping an owner's planned-workout history.
 */
export class TrainingCalendarStorageError extends Error {
  readonly journalKey: string | null;

  constructor(message: string, journalKey: string | null = null) {
    super(message);
    this.name = "TrainingCalendarStorageError";
    this.journalKey = journalKey;
  }
}

/** Input was rejected before any local SQLite mutation was attempted. */
export class InvalidTrainingCalendarEntriesError extends Error {
  readonly issues: readonly TrainingCalendarEntryValidationIssue[];

  constructor(issues: readonly TrainingCalendarEntryValidationIssue[]) {
    super(issues.map((issue) => issue.message).join(" "));
    this.name = "InvalidTrainingCalendarEntriesError";
    this.issues = issues;
  }
}

let database: SQLite.SQLiteDatabase | null = null;
let databasePromise: Promise<SQLite.SQLiteDatabase> | null = null;
const trainingCalendarMutationGate = new SerialOperationGate();

function cloneEntries(entries: readonly TrainingCalendarEntry[]): TrainingCalendarEntry[] {
  // Every entry field is scalar. A shallow copy deliberately detaches caller
  // objects while preserving domain-owned values exactly as validated.
  return entries.map((entry) => ({ ...entry }));
}

function validatedEntries(entries: readonly TrainingCalendarEntry[]): TrainingCalendarEntry[] {
  const issues = validateTrainingCalendarEntries(entries);
  if (issues.length > 0) throw new InvalidTrainingCalendarEntriesError(issues);
  return cloneEntries(entries);
}

async function getDatabase(): Promise<SQLite.SQLiteDatabase> {
  if (database) return database;

  if (!databasePromise) {
    databasePromise = (async () => {
      const openedDatabase = await SQLite.openDatabaseAsync("neuron.db");
      await openedDatabase.execAsync(`
        PRAGMA journal_mode = WAL;
        CREATE TABLE IF NOT EXISTS training_calendar_journal (
          journal_key TEXT PRIMARY KEY NOT NULL CHECK(journal_key = '${CALENDAR_JOURNAL_KEY}'),
          schema_version INTEGER NOT NULL,
          entries_json TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);
      database = openedDatabase;
      return openedDatabase;
    })();
  }

  const opening = databasePromise;
  try {
    return await opening;
  } catch (error) {
    // A failed open must remain retryable and cannot publish a partial handle.
    if (databasePromise === opening) databasePromise = null;
    throw error;
  }
}

function parseJournalEntries(row: TrainingCalendarJournalRow): TrainingCalendarEntry[] {
  if (row.journal_key !== CALENDAR_JOURNAL_KEY) {
    throw new TrainingCalendarStorageError("A local training calendar journal could not be identified safely.", row.journal_key || null);
  }
  if (row.schema_version !== CALENDAR_JOURNAL_SCHEMA_VERSION) {
    throw new TrainingCalendarStorageError("This local training calendar journal uses an unsupported schema.", row.journal_key);
  }

  try {
    const parsed: unknown = JSON.parse(row.entries_json);
    if (!Array.isArray(parsed)) throw new Error("calendar journal is not an array");
    const issues = validateTrainingCalendarEntries(parsed);
    if (issues.length > 0) throw new InvalidTrainingCalendarEntriesError(issues);
    return cloneEntries(parsed as TrainingCalendarEntry[]);
  } catch (error) {
    if (error instanceof TrainingCalendarStorageError) throw error;
    throw new TrainingCalendarStorageError(
      "A local training calendar could not be read safely. The stored journal was left unchanged.",
      row.journal_key || null,
    );
  }
}

async function readJournalEntries(db: SQLite.SQLiteDatabase): Promise<TrainingCalendarEntry[]> {
  const row = await db.getFirstAsync<TrainingCalendarJournalRow>(
    `SELECT journal_key, schema_version, entries_json
     FROM training_calendar_journal
     WHERE journal_key = ?
     LIMIT 1`,
    CALENDAR_JOURNAL_KEY,
  );
  return row === null ? [] : parseJournalEntries(row);
}

async function writeJournalEntries(
  db: SQLite.SQLiteDatabase,
  entries: readonly TrainingCalendarEntry[],
): Promise<void> {
  await db.runAsync(
    `INSERT INTO training_calendar_journal (
      journal_key, schema_version, entries_json, updated_at
    ) VALUES (?, ?, ?, ?)
    ON CONFLICT(journal_key) DO UPDATE SET
      schema_version = excluded.schema_version,
      entries_json = excluded.entries_json,
      updated_at = excluded.updated_at`,
    CALENDAR_JOURNAL_KEY,
    CALENDAR_JOURNAL_SCHEMA_VERSION,
    JSON.stringify(entries),
    new Date().toISOString(),
  );
}

/** Read the complete, local-only calendar journal in its stored order. */
export async function listTrainingCalendarEntries(): Promise<TrainingCalendarEntry[]> {
  const db = await getDatabase();
  return readJournalEntries(db);
}

/**
 * Atomically replace the whole local calendar journal after validating every
 * cross-entry link. This is intended for domain mutations that deliberately
 * produce a complete new calendar state, such as a reschedule pair. For a
 * change derived from the current stored journal, use
 * `mutateTrainingCalendarEntries` so its read and write share the gate.
 */
export async function replaceTrainingCalendarEntries(
  entries: readonly TrainingCalendarEntry[],
): Promise<TrainingCalendarEntry[]> {
  const calendar = validatedEntries(entries);
  await trainingCalendarMutationGate.run(async () => {
    const db = await getDatabase();
    await writeJournalEntries(db, calendar);
  });
  return cloneEntries(calendar);
}

/**
 * Atomically transform the current local calendar journal.
 *
 * The journal is read and validated only after this mutation reaches the
 * calendar FIFO gate. The synchronous callback receives its own detached
 * snapshot, and must return the complete next journal. A malformed stored
 * journal, a thrown callback, a non-array callback result, or invalid returned
 * entries prevents the write entirely.
 */
export async function mutateTrainingCalendarEntries(
  mutation: TrainingCalendarEntriesMutation,
): Promise<TrainingCalendarEntry[]> {
  if (typeof mutation !== "function") {
    throw new TypeError("A training calendar mutation must be a synchronous function.");
  }

  return trainingCalendarMutationGate.run(async () => {
    const db = await getDatabase();
    // `readJournalEntries` rejects malformed persisted data. Re-validating and
    // cloning here makes the callback's snapshot independently detached even
    // if the reader's implementation changes in the future.
    const snapshot = validatedEntries(await readJournalEntries(db));
    const proposedEntries = mutation(snapshot);
    if (!Array.isArray(proposedEntries)) {
      throw new InvalidTrainingCalendarEntriesError([{
        code: "not_an_entry",
        message: "A training calendar mutation must return a complete array of entries.",
      }]);
    }

    // Clone during validation before the first post-callback await, so a
    // callback cannot later mutate the array it returned while SQLite writes.
    const calendar = validatedEntries(proposedEntries);
    await writeJournalEntries(db, calendar);
    return cloneEntries(calendar);
  });
}

/**
 * Insert or replace one entry while preserving the rest of the owner-authored
 * journal. The combined journal is validated before it can be committed.
 */
export async function saveTrainingCalendarEntry(
  entry: TrainingCalendarEntry,
): Promise<TrainingCalendarEntry[]> {
  const validatedEntry = validatedEntries([entry])[0]!;
  return trainingCalendarMutationGate.run(async () => {
    const db = await getDatabase();
    const existing = await readJournalEntries(db);
    const replacementIndex = existing.findIndex((candidate) => candidate.entryId === validatedEntry.entryId);
    const next = replacementIndex === -1
      ? [...existing, validatedEntry]
      : existing.map((candidate, index) => index === replacementIndex ? validatedEntry : candidate);
    const calendar = validatedEntries(next);
    await writeJournalEntries(db, calendar);
    return cloneEntries(calendar);
  });
}

/** Alias for callers that persist a complete calendar snapshot as a save. */
export async function saveTrainingCalendarEntries(
  entries: readonly TrainingCalendarEntry[],
): Promise<TrainingCalendarEntry[]> {
  return replaceTrainingCalendarEntries(entries);
}
