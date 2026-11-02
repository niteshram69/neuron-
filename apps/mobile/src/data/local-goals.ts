import * as SQLite from "expo-sqlite";

import {
  LocalGoalDefinition,
  LocalGoalValidationIssue,
  validateLocalGoalDefinition,
} from "../domain/local-goals";
import { WorkoutActivityType } from "../types/workout";
import { SerialOperationGate } from "./serial-operation-gate";

type LocalGoalRow = {
  goal_id: string;
  metric: LocalGoalDefinition["metric"];
  target: number;
  starts_at: string;
  ends_at: string;
  activity_types_json: string | null;
  title: string | null;
};

const LOCAL_GOAL_TITLE_MAX_LENGTH = 120;

/**
 * A malformed persisted goal is never silently repaired or discarded. The UI
 * can keep the rest of the phone app usable and explain that a local goal
 * needs attention without mutating the owner’s data.
 */
export class LocalGoalStorageError extends Error {
  readonly goalId: string | null;

  constructor(message: string, goalId: string | null = null) {
    super(message);
    this.name = "LocalGoalStorageError";
    this.goalId = goalId;
  }
}

/** Input was rejected before any local SQLite mutation was attempted. */
export class InvalidLocalGoalDefinitionError extends Error {
  readonly issues: readonly LocalGoalValidationIssue[];

  constructor(issues: readonly LocalGoalValidationIssue[]) {
    super(issues.map((issue) => issue.message).join(" "));
    this.name = "InvalidLocalGoalDefinitionError";
    this.issues = issues;
  }
}

let database: SQLite.SQLiteDatabase | null = null;
let databasePromise: Promise<SQLite.SQLiteDatabase> | null = null;
const localGoalMutationGate = new SerialOperationGate();

function isActivityType(value: unknown): value is WorkoutActivityType {
  return value === "running" || value === "walking" || value === "cycling";
}

function normalizeTitle(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const title = value.trim();
  if (!title) return undefined;
  if (title.length > LOCAL_GOAL_TITLE_MAX_LENGTH) {
    throw new LocalGoalStorageError(
      `A local goal title must be ${LOCAL_GOAL_TITLE_MAX_LENGTH} characters or fewer.`,
    );
  }
  return title;
}

function normalizedDefinition(definition: LocalGoalDefinition): LocalGoalDefinition {
  const normalized: LocalGoalDefinition = {
    ...definition,
    goalId: definition.goalId.trim(),
    activityTypes: definition.activityTypes ? [...definition.activityTypes] : undefined,
    title: normalizeTitle(definition.title),
  };
  const issues = validateLocalGoalDefinition(normalized);
  if (issues.length) throw new InvalidLocalGoalDefinitionError(issues);
  return normalized;
}

async function getDatabase(): Promise<SQLite.SQLiteDatabase> {
  if (database) return database;

  if (!databasePromise) {
    databasePromise = (async () => {
      const openedDatabase = await SQLite.openDatabaseAsync("neuron.db");
      await openedDatabase.execAsync(`
        PRAGMA journal_mode = WAL;
        CREATE TABLE IF NOT EXISTS local_goals (
          goal_id TEXT PRIMARY KEY NOT NULL,
          metric TEXT NOT NULL CHECK(metric IN ('workout_count', 'distance_meters', 'moving_duration_seconds')),
          target REAL NOT NULL,
          starts_at TEXT NOT NULL,
          ends_at TEXT NOT NULL,
          activity_types_json TEXT,
          title TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_local_goals_window ON local_goals(starts_at, ends_at);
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

function parseActivityTypes(row: LocalGoalRow): readonly WorkoutActivityType[] | undefined {
  if (row.activity_types_json === null) return undefined;

  try {
    const parsed: unknown = JSON.parse(row.activity_types_json);
    if (!Array.isArray(parsed) || !parsed.length || !parsed.every(isActivityType)) {
      throw new Error("invalid activity types");
    }
    if (new Set(parsed).size !== parsed.length) throw new Error("duplicate activity types");
    return parsed;
  } catch {
    throw new LocalGoalStorageError("A local goal activity filter could not be read safely.", row.goal_id || null);
  }
}

function asDefinition(row: LocalGoalRow): LocalGoalDefinition {
  const definition: LocalGoalDefinition = {
    goalId: row.goal_id,
    metric: row.metric,
    target: row.target,
    window: { startsAt: row.starts_at, endsAt: row.ends_at },
    activityTypes: parseActivityTypes(row),
    title: row.title ?? undefined,
  };
  const issues = validateLocalGoalDefinition(definition);
  if (issues.length) {
    throw new LocalGoalStorageError("A local goal definition could not be read safely.", row.goal_id || null);
  }
  return definition;
}

/** Read only the local goal definitions; progress remains a pure workout-derived calculation. */
export async function listLocalGoalDefinitions(): Promise<LocalGoalDefinition[]> {
  const db = await getDatabase();
  const rows = await db.getAllAsync<LocalGoalRow>(
    `SELECT goal_id, metric, target, starts_at, ends_at, activity_types_json, title
     FROM local_goals
     ORDER BY ends_at ASC, created_at ASC`,
  );
  return rows.map(asDefinition);
}

/**
 * Create or replace one owner-authored goal. This never derives a target from
 * health or performance data and writes no workout data.
 */
export async function saveLocalGoalDefinition(definition: LocalGoalDefinition): Promise<LocalGoalDefinition> {
  const goal = normalizedDefinition(definition);
  await localGoalMutationGate.run(async () => {
    const db = await getDatabase();
    const now = new Date().toISOString();
    await db.runAsync(
      `INSERT INTO local_goals (
        goal_id, metric, target, starts_at, ends_at, activity_types_json, title, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(goal_id) DO UPDATE SET
        metric = excluded.metric,
        target = excluded.target,
        starts_at = excluded.starts_at,
        ends_at = excluded.ends_at,
        activity_types_json = excluded.activity_types_json,
        title = excluded.title,
        updated_at = excluded.updated_at`,
      goal.goalId,
      goal.metric,
      goal.target,
      goal.window.startsAt,
      goal.window.endsAt,
      goal.activityTypes ? JSON.stringify(goal.activityTypes) : null,
      goal.title ?? null,
      now,
      now,
    );
  });
  return goal;
}

/** Permanently remove one local-only goal definition after the caller obtains confirmation. */
export async function deleteLocalGoalDefinition(goalId: string): Promise<boolean> {
  const normalizedGoalId = goalId.trim();
  if (!normalizedGoalId) return false;
  return localGoalMutationGate.run(async () => {
    const db = await getDatabase();
    const result = await db.runAsync("DELETE FROM local_goals WHERE goal_id = ?", normalizedGoalId);
    return result.changes > 0;
  });
}
