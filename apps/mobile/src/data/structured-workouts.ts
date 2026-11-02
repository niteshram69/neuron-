import * as SQLite from "expo-sqlite";

import {
  isValidStructuredWorkout,
  StructuredWorkout,
} from "../domain/structured-workouts";
import { SerialOperationGate } from "./serial-operation-gate";

type StructuredWorkoutTemplateRow = {
  workout_id: string;
  title: string;
  activity_type: StructuredWorkout["activityType"];
  source: StructuredWorkout["source"];
  workout_json: string;
};

/**
 * A persisted template was present but could not be decoded or did not match
 * its indexed metadata. It is deliberately retained so its owner can decide
 * how to handle it; this module never silently repairs or deletes it.
 */
export class StructuredWorkoutTemplateStorageError extends Error {
  readonly workoutId: string | null;

  constructor(message: string, workoutId: string | null = null) {
    super(message);
    this.name = "StructuredWorkoutTemplateStorageError";
    this.workoutId = workoutId;
  }
}

/** Input was rejected before any local SQLite mutation was attempted. */
export class InvalidStructuredWorkoutTemplateError extends Error {
  readonly workoutId: string | null;

  constructor(message: string, workoutId: string | null = null) {
    super(message);
    this.name = "InvalidStructuredWorkoutTemplateError";
    this.workoutId = workoutId;
  }
}

let database: SQLite.SQLiteDatabase | null = null;
let databasePromise: Promise<SQLite.SQLiteDatabase> | null = null;
const structuredWorkoutTemplateMutationGate = new SerialOperationGate();

async function getDatabase(): Promise<SQLite.SQLiteDatabase> {
  if (database) return database;

  if (!databasePromise) {
    databasePromise = (async () => {
      const openedDatabase = await SQLite.openDatabaseAsync("neuron.db");
      await openedDatabase.execAsync(`
        PRAGMA journal_mode = WAL;
        CREATE TABLE IF NOT EXISTS structured_workout_templates (
          workout_id TEXT PRIMARY KEY NOT NULL,
          title TEXT NOT NULL,
          activity_type TEXT NOT NULL CHECK(activity_type IN ('running', 'walking', 'cycling')),
          source TEXT NOT NULL CHECK(source IN ('local_authored', 'local_template')),
          workout_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_structured_workout_templates_updated
          ON structured_workout_templates(updated_at DESC, workout_id ASC);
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

function invalidTemplate(message: string, value: unknown): InvalidStructuredWorkoutTemplateError {
  const workoutId = typeof value === "object" && value !== null && "id" in value &&
    typeof (value as { id?: unknown }).id === "string"
    ? (value as { id: string }).id
    : null;
  return new InvalidStructuredWorkoutTemplateError(message, workoutId);
}

/**
 * Convert the author-provided object into the exact JSON that will be stored.
 * Re-validating that decoded copy prevents lossy JSON conversion from quietly
 * changing a template between validation and persistence.
 */
function encodeTemplate(value: StructuredWorkout): { template: StructuredWorkout; json: string } {
  if (!isValidStructuredWorkout(value)) {
    throw invalidTemplate("A structured workout template is incomplete or invalid.", value);
  }

  let json: string;
  try {
    json = JSON.stringify(value);
  } catch {
    throw invalidTemplate("A structured workout template cannot be saved as local data.", value);
  }

  if (typeof json !== "string") {
    throw invalidTemplate("A structured workout template cannot be saved as local data.", value);
  }

  let decoded: unknown;
  try {
    decoded = JSON.parse(json);
  } catch {
    throw invalidTemplate("A structured workout template could not be encoded safely.", value);
  }

  if (!isValidStructuredWorkout(decoded)) {
    throw invalidTemplate("A structured workout template changed during local encoding.", value);
  }

  return { template: decoded, json };
}

function decodeStoredTemplate(row: StructuredWorkoutTemplateRow): StructuredWorkout {
  const workoutId = typeof row.workout_id === "string" && row.workout_id.trim()
    ? row.workout_id
    : null;
  if (!workoutId || typeof row.workout_json !== "string") {
    throw new StructuredWorkoutTemplateStorageError(
      "A local structured workout template could not be read safely.",
      workoutId,
    );
  }

  let decoded: unknown;
  try {
    decoded = JSON.parse(row.workout_json);
  } catch {
    throw new StructuredWorkoutTemplateStorageError(
      "A local structured workout template contains unreadable data.",
      workoutId,
    );
  }

  if (!isValidStructuredWorkout(decoded)) {
    throw new StructuredWorkoutTemplateStorageError(
      "A local structured workout template is invalid and was left unchanged.",
      workoutId,
    );
  }

  if (
    decoded.id !== row.workout_id ||
    decoded.title !== row.title ||
    decoded.activityType !== row.activity_type ||
    decoded.source !== row.source
  ) {
    throw new StructuredWorkoutTemplateStorageError(
      "A local structured workout template does not match its stored metadata and was left unchanged.",
      workoutId,
    );
  }

  return decoded;
}

/**
 * List reusable local templates held only in the phone's SQLite database.
 * Reading a malformed row fails closed and never deletes it.
 */
export async function listStructuredWorkoutTemplates(): Promise<StructuredWorkout[]> {
  const db = await getDatabase();
  const rows = await db.getAllAsync<StructuredWorkoutTemplateRow>(
    `SELECT workout_id, title, activity_type, source, workout_json
     FROM structured_workout_templates
     ORDER BY updated_at DESC, workout_id ASC`,
  );
  return rows.map(decodeStoredTemplate);
}

/**
 * Create or replace one reusable local workout template. This only persists
 * its authored stages; it cannot start, pause, or finish GPS recording.
 */
export async function saveStructuredWorkoutTemplate(template: StructuredWorkout): Promise<StructuredWorkout> {
  const encoded = encodeTemplate(template);
  await structuredWorkoutTemplateMutationGate.run(async () => {
    const db = await getDatabase();
    const now = new Date().toISOString();
    await db.runAsync(
      `INSERT INTO structured_workout_templates (
        workout_id, title, activity_type, source, workout_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(workout_id) DO UPDATE SET
        title = excluded.title,
        activity_type = excluded.activity_type,
        source = excluded.source,
        workout_json = excluded.workout_json,
        updated_at = excluded.updated_at`,
      encoded.template.id,
      encoded.template.title,
      encoded.template.activityType,
      encoded.template.source,
      encoded.json,
      now,
      now,
    );
  });
  return encoded.template;
}

/** Permanently remove one local template after the caller obtains confirmation. */
export async function deleteStructuredWorkoutTemplate(workoutId: string): Promise<boolean> {
  const normalizedWorkoutId = workoutId.trim();
  if (!normalizedWorkoutId) return false;
  return structuredWorkoutTemplateMutationGate.run(async () => {
    const db = await getDatabase();
    const result = await db.runAsync(
      "DELETE FROM structured_workout_templates WHERE workout_id = ?",
      normalizedWorkoutId,
    );
    return result.changes > 0;
  });
}
