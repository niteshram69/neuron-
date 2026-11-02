import * as SQLite from "expo-sqlite";

import {
  normalizeActivityTag,
  requireActivityTagSet,
} from "../domain/activity-tags";
import type { ActivityTagSet } from "../domain/activity-tags";
import { normalizePerceivedExertion, requirePerceivedExertion } from "../domain/perceived-exertion";
import { LocalWorkout, LocalWorkoutSummary } from "../types/workout";
import { AppSessionDeletedWorkoutFence, SerialOperationGate } from "./serial-operation-gate";

type WorkoutRow = {
  workout_id: string;
  batch_id: string;
  activity_type: LocalWorkout["activityType"];
  tracking_mode: LocalWorkout["trackingMode"];
  started_at: string;
  ended_at: string | null;
  duration_seconds: number;
  moving_seconds: number;
  paused_at: string | null;
  paused_duration_seconds: number;
  native_last_sequence: number;
  native_paused_ms_applied: number | null;
  native_open_pause_started_at_ms: number | null;
  native_last_transition_at_ms: number | null;
  perceived_exertion: number | null;
  distance_meters: number;
  samples_json: string;
  status: LocalWorkout["status"];
  sync_status: LocalWorkout["syncStatus"];
  sync_sequence_number: number | null;
  last_sync_error: string | null;
};

type WorkoutSummaryRow = Omit<WorkoutRow, "samples_json">;

const WORKOUT_SUMMARY_COLUMNS = `
  workout_id, batch_id, activity_type, tracking_mode, started_at, ended_at,
  duration_seconds, moving_seconds, paused_at, paused_duration_seconds,
  native_last_sequence, native_paused_ms_applied, native_open_pause_started_at_ms,
  native_last_transition_at_ms,
  perceived_exertion,
  distance_meters, status, sync_status,
  sync_sequence_number, last_sync_error
`;

type CompletedWorkoutDeletionTargetRow = Pick<WorkoutRow, "workout_id" | "tracking_mode">;
type CompletedWorkoutIdRow = Pick<WorkoutRow, "workout_id">;
type WorkoutTagRow = {
  tag: unknown;
};

export type CompletedWorkoutDeletionTarget = {
  workoutId: string;
  trackingMode: LocalWorkout["trackingMode"];
};

export type CompletedWorkoutHistoryClearResult = {
  /** Exact number of completed records selected after earlier local writes settled. */
  selectedCount: number;
  /** Number of those selected records still completed when canonical deletion committed. */
  deletedCount: number;
  /** Exact IDs whose canonical deletion committed, for ordered native metadata cleanup. */
  deletedWorkoutIds: readonly string[];
};

/**
 * A write attempted after this UUID was explicitly removed on this app run.
 * Throwing is deliberate: silently resolving would let a caller advance its
 * native high-water mark even though its canonical save was discarded.
 */
export class WorkoutDeletedLocallyError extends Error {
  readonly workoutId: string;

  constructor(workoutId: string) {
    super("This workout was removed from this phone and cannot be written again during this app session.");
    this.name = "WorkoutDeletedLocallyError";
    this.workoutId = workoutId;
  }
}

/**
 * A route payload could not be decoded without guessing or discarding data.
 * Callers keep the underlying row untouched and present a recovery message
 * rather than silently replacing private route history with an empty trace.
 */
export class LocalWorkoutStorageError extends Error {
  readonly workoutId: string;

  constructor(workoutId: string) {
    super("A local workout route could not be read safely. The stored data was left unchanged.");
    this.name = "LocalWorkoutStorageError";
    this.workoutId = workoutId;
  }
}

/**
 * Local tag metadata is read separately from a workout's immutable route and
 * recorder state. A malformed tag row is retained rather than guessed,
 * normalized on read, or silently discarded.
 */
export class LocalWorkoutTagStorageError extends Error {
  readonly workoutId: string | null;

  constructor(message: string, workoutId: string | null = null) {
    super(message);
    this.name = "LocalWorkoutTagStorageError";
    this.workoutId = workoutId;
  }
}

let database: SQLite.SQLiteDatabase | null = null;
let databasePromise: Promise<SQLite.SQLiteDatabase> | null = null;
const workoutMutationGate = new SerialOperationGate();
const deletedWorkoutFence = new AppSessionDeletedWorkoutFence();

type WorkoutTransaction = Pick<SQLite.SQLiteDatabase, "getAllAsync" | "runAsync">;
const SQLITE_LOCK_RETRY_DELAYS_MS = [20, 80] as const;

type TableColumn = { name: string };

async function migrateLegacyWorkoutTable(db: SQLite.SQLiteDatabase): Promise<void> {
  const columns = await db.getAllAsync<TableColumn>("PRAGMA table_info(workouts)");
  const columnNames = new Set(columns.map((column) => column.name));
  const hasLifecycleColumns = columnNames.has("activity_type") &&
    columnNames.has("moving_seconds") &&
    columnNames.has("paused_at");
  if (hasLifecycleColumns) {
    if (!columnNames.has("native_last_sequence")) {
      await db.execAsync("ALTER TABLE workouts ADD COLUMN native_last_sequence INTEGER NOT NULL DEFAULT -1;");
    }
    if (!columnNames.has("tracking_mode")) {
      await db.execAsync("ALTER TABLE workouts ADD COLUMN tracking_mode TEXT NOT NULL DEFAULT 'expo';");
    }
    if (!columnNames.has("sync_sequence_number")) {
      await db.execAsync("ALTER TABLE workouts ADD COLUMN sync_sequence_number INTEGER;");
    }
    if (!columnNames.has("native_paused_ms_applied")) {
      await db.execAsync("ALTER TABLE workouts ADD COLUMN native_paused_ms_applied INTEGER;");
    }
    if (!columnNames.has("native_open_pause_started_at_ms")) {
      await db.execAsync("ALTER TABLE workouts ADD COLUMN native_open_pause_started_at_ms INTEGER;");
    }
    if (!columnNames.has("native_last_transition_at_ms")) {
      await db.execAsync("ALTER TABLE workouts ADD COLUMN native_last_transition_at_ms INTEGER;");
    }
    if (!columnNames.has("perceived_exertion")) {
      await db.execAsync("ALTER TABLE workouts ADD COLUMN perceived_exertion INTEGER;");
    }
    return;
  }

  // SQLite cannot expand the legacy status CHECK constraint to include `paused`.
  // This runs before the initialization promise publishes `database`, so no
  // other query can share this handle while the migration transaction runs.
  // Copying through a short transaction preserves recordings already on device.
  await db.execAsync(`
    BEGIN IMMEDIATE;
    CREATE TABLE workouts_next (
      workout_id TEXT PRIMARY KEY NOT NULL,
      batch_id TEXT NOT NULL,
      activity_type TEXT NOT NULL DEFAULT 'running' CHECK(activity_type IN ('running', 'walking', 'cycling')),
      tracking_mode TEXT NOT NULL DEFAULT 'expo' CHECK(tracking_mode IN ('native', 'expo')),
      started_at TEXT NOT NULL,
      ended_at TEXT,
      duration_seconds INTEGER NOT NULL,
      moving_seconds INTEGER NOT NULL DEFAULT 0,
      paused_at TEXT,
      paused_duration_seconds INTEGER NOT NULL DEFAULT 0,
      native_last_sequence INTEGER NOT NULL DEFAULT -1,
      native_paused_ms_applied INTEGER,
      native_open_pause_started_at_ms INTEGER,
      native_last_transition_at_ms INTEGER,
      perceived_exertion INTEGER,
      distance_meters REAL NOT NULL,
      samples_json TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('recording', 'paused', 'completed')),
      sync_status TEXT NOT NULL CHECK(sync_status IN ('pending', 'synced')),
      sync_sequence_number INTEGER,
      last_sync_error TEXT,
      updated_at TEXT NOT NULL
    );
    INSERT INTO workouts_next (
      workout_id, batch_id, activity_type, tracking_mode, started_at, ended_at, duration_seconds,
      moving_seconds, paused_at, paused_duration_seconds, native_last_sequence,
      native_paused_ms_applied, native_open_pause_started_at_ms, native_last_transition_at_ms,
      perceived_exertion,
      distance_meters, samples_json,
      status, sync_status, sync_sequence_number, last_sync_error, updated_at
    )
    SELECT workout_id, batch_id, 'running', 'expo', started_at, ended_at, duration_seconds,
      duration_seconds, NULL, 0, -1, NULL, NULL, NULL, NULL, distance_meters, samples_json,
      status, sync_status, NULL, last_sync_error, updated_at
    FROM workouts;
    DROP TABLE workouts;
    ALTER TABLE workouts_next RENAME TO workouts;
    CREATE INDEX IF NOT EXISTS idx_workouts_status ON workouts(status, sync_status, started_at DESC);
    COMMIT;
  `);
}

async function getDatabase(): Promise<SQLite.SQLiteDatabase> {
  if (database) return database;

  if (!databasePromise) {
    databasePromise = (async () => {
      const openedDatabase = await SQLite.openDatabaseAsync("neuron.db");
      await openedDatabase.execAsync(`
        PRAGMA journal_mode = WAL;
        PRAGMA foreign_keys = ON;
        CREATE TABLE IF NOT EXISTS workouts (
          workout_id TEXT PRIMARY KEY NOT NULL,
          batch_id TEXT NOT NULL,
          activity_type TEXT NOT NULL DEFAULT 'running' CHECK(activity_type IN ('running', 'walking', 'cycling')),
          tracking_mode TEXT NOT NULL DEFAULT 'expo' CHECK(tracking_mode IN ('native', 'expo')),
          started_at TEXT NOT NULL,
          ended_at TEXT,
          duration_seconds INTEGER NOT NULL,
          moving_seconds INTEGER NOT NULL DEFAULT 0,
          paused_at TEXT,
          paused_duration_seconds INTEGER NOT NULL DEFAULT 0,
          native_last_sequence INTEGER NOT NULL DEFAULT -1,
          native_paused_ms_applied INTEGER,
          native_open_pause_started_at_ms INTEGER,
          native_last_transition_at_ms INTEGER,
          perceived_exertion INTEGER,
          distance_meters REAL NOT NULL,
          samples_json TEXT NOT NULL,
          status TEXT NOT NULL CHECK(status IN ('recording', 'paused', 'completed')),
          sync_status TEXT NOT NULL CHECK(sync_status IN ('pending', 'synced')),
          sync_sequence_number INTEGER,
          last_sync_error TEXT,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_workouts_status ON workouts(status, sync_status, started_at DESC);
      `);
      await migrateLegacyWorkoutTable(openedDatabase);
      await openedDatabase.execAsync(`
        CREATE TABLE IF NOT EXISTS workout_tags (
          workout_id TEXT NOT NULL,
          tag TEXT NOT NULL CHECK(length(tag) BETWEEN 1 AND 32),
          created_at TEXT NOT NULL,
          PRIMARY KEY (workout_id, tag),
          FOREIGN KEY (workout_id) REFERENCES workouts(workout_id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_workout_tags_tag ON workout_tags(tag, workout_id);
      `);
      database = openedDatabase;
      return openedDatabase;
    })();
  }

  const opening = databasePromise;
  try {
    return await opening;
  } catch (error) {
    // A failed open/migration must be retryable; never expose a partially
    // initialized shared handle to a later reader or writer.
    if (databasePromise === opening) databasePromise = null;
    throw error;
  }
}

function asWorkoutSummary(row: WorkoutSummaryRow): LocalWorkoutSummary {
  return {
    workoutId: row.workout_id,
    batchId: row.batch_id,
    source: "mobile",
    activityType: row.activity_type,
    trackingMode: row.tracking_mode,
    startedAt: row.started_at,
    endedAt: row.ended_at ?? undefined,
    durationSeconds: row.duration_seconds,
    movingSeconds: row.moving_seconds,
    pausedAt: row.paused_at ?? undefined,
    pausedDurationSeconds: row.paused_duration_seconds,
    nativeLastSequence: row.native_last_sequence,
    nativePausedMsApplied: row.native_paused_ms_applied ?? undefined,
    nativeOpenPauseStartedAtMs: row.native_open_pause_started_at_ms ?? undefined,
    nativeLastTransitionAtMs: row.native_last_transition_at_ms ?? undefined,
    perceivedExertion: normalizePerceivedExertion(row.perceived_exertion),
    distanceMeters: row.distance_meters,
    status: row.status,
    syncStatus: row.sync_status,
    syncSequenceNumber: row.sync_sequence_number ?? undefined,
    lastSyncError: row.last_sync_error ?? undefined,
  };
}

function parseWorkoutSamples(row: WorkoutRow): LocalWorkout["samples"] {
  try {
    const parsed: unknown = JSON.parse(row.samples_json);
    if (!Array.isArray(parsed)) throw new Error("Route payload is not an array");
    return parsed as LocalWorkout["samples"];
  } catch {
    throw new LocalWorkoutStorageError(row.workout_id);
  }
}

function asWorkout(row: WorkoutRow): LocalWorkout {
  return { ...asWorkoutSummary(row), samples: parseWorkoutSamples(row) };
}

export async function saveWorkout(workout: LocalWorkout): Promise<void> {
  await workoutMutationGate.run(async () => {
    if (deletedWorkoutFence.has(workout.workoutId)) {
      throw new WorkoutDeletedLocallyError(workout.workoutId);
    }

    const db = await getDatabase();
    // Undefined means this caller did not intend to alter a completed
    // workout's direct self-report. The dedicated setter is the only route
    // that can clear it, so late recorder/sync snapshots cannot erase a newer
    // rating through this generic upsert.
    const perceivedExertion = workout.perceivedExertion === undefined
      ? null
      : requirePerceivedExertion(workout.perceivedExertion);
    await db.runAsync(
      `INSERT INTO workouts (
        workout_id, batch_id, activity_type, tracking_mode, started_at, ended_at, duration_seconds,
        moving_seconds, paused_at, paused_duration_seconds, native_last_sequence,
        native_paused_ms_applied, native_open_pause_started_at_ms, native_last_transition_at_ms,
        perceived_exertion,
        distance_meters, samples_json,
        status, sync_status, sync_sequence_number, last_sync_error, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(workout_id) DO UPDATE SET
        activity_type = excluded.activity_type,
        tracking_mode = excluded.tracking_mode,
        ended_at = excluded.ended_at,
        duration_seconds = excluded.duration_seconds,
        moving_seconds = excluded.moving_seconds,
        paused_at = excluded.paused_at,
        paused_duration_seconds = excluded.paused_duration_seconds,
        native_last_sequence = excluded.native_last_sequence,
        native_paused_ms_applied = excluded.native_paused_ms_applied,
        native_open_pause_started_at_ms = excluded.native_open_pause_started_at_ms,
        native_last_transition_at_ms = excluded.native_last_transition_at_ms,
        perceived_exertion = COALESCE(excluded.perceived_exertion, perceived_exertion),
        distance_meters = excluded.distance_meters,
        samples_json = excluded.samples_json,
        status = excluded.status,
        sync_status = excluded.sync_status,
        sync_sequence_number = excluded.sync_sequence_number,
        last_sync_error = excluded.last_sync_error,
        updated_at = excluded.updated_at`,
      workout.workoutId,
      workout.batchId,
      workout.activityType,
      workout.trackingMode,
      workout.startedAt,
      workout.endedAt ?? null,
      workout.durationSeconds,
      workout.movingSeconds,
      workout.pausedAt ?? null,
      workout.pausedDurationSeconds,
      workout.nativeLastSequence,
      workout.nativePausedMsApplied ?? null,
      workout.nativeOpenPauseStartedAtMs ?? null,
      workout.nativeLastTransitionAtMs ?? null,
      perceivedExertion,
      workout.distanceMeters,
      JSON.stringify(workout.samples),
      workout.status,
      workout.syncStatus,
      workout.syncSequenceNumber ?? null,
      workout.lastSyncError ?? null,
      new Date().toISOString(),
    );
  });
}

/**
 * Persist an optional self-reported exertion value only for an already
 * completed local workout. It shares the same mutation gate as recorder and
 * privacy writes, so a late rating cannot recreate a history record that was
 * explicitly removed in this app session. The standalone sync protocol has no
 * mutable-record transport yet, so this intentionally changes only the local
 * canonical record.
 */
export async function setCompletedWorkoutPerceivedExertion(
  workoutId: string,
  perceivedExertion: number | null,
): Promise<boolean> {
  const normalizedWorkoutId = workoutId.trim();
  if (!normalizedWorkoutId || deletedWorkoutFence.has(normalizedWorkoutId)) return false;
  const persistedRating = perceivedExertion === null
    ? null
    : requirePerceivedExertion(perceivedExertion);

  return workoutMutationGate.run(async () => {
    if (deletedWorkoutFence.has(normalizedWorkoutId)) return false;
    const db = await getDatabase();
    await db.runAsync(
      `UPDATE workouts
       SET perceived_exertion = ?, updated_at = ?
       WHERE workout_id = ? AND status = 'completed'`,
      persistedRating,
      new Date().toISOString(),
      normalizedWorkoutId,
    );
    const updated = await db.getFirstAsync<CompletedWorkoutIdRow>(
      "SELECT workout_id FROM workouts WHERE workout_id = ? AND status = 'completed' LIMIT 1",
      normalizedWorkoutId,
    );
    return updated !== null;
  });
}

function normalizedWorkoutId(value: string): string {
  return typeof value === "string" ? value.trim() : "";
}

function completedWorkoutTagSetFromRows(
  rows: readonly WorkoutTagRow[],
  workoutId: string,
): ActivityTagSet {
  const storedTags: string[] = [];
  for (const row of rows) {
    if (typeof row.tag !== "string" || normalizeActivityTag(row.tag) !== row.tag) {
      throw new LocalWorkoutTagStorageError(
        "Local activity tags could not be read safely. They were left unchanged.",
        workoutId,
      );
    }
    storedTags.push(row.tag);
  }

  try {
    // This also rejects canonical duplicates and a persisted collection larger
    // than the owner-facing limit. The storage row must already be canonical;
    // callers never receive a silently repaired representation.
    return requireActivityTagSet(storedTags);
  } catch {
    throw new LocalWorkoutTagStorageError(
      "Local activity tags could not be read safely. They were left unchanged.",
      workoutId,
    );
  }
}

async function completedWorkoutExists(
  db: Pick<SQLite.SQLiteDatabase, "getAllAsync">,
  workoutId: string,
): Promise<boolean> {
  const rows = await db.getAllAsync<CompletedWorkoutIdRow>(
    "SELECT workout_id FROM workouts WHERE workout_id = ? AND status = 'completed' LIMIT 1",
    workoutId,
  );
  return rows.length === 1 && rows[0]?.workout_id === workoutId;
}

/**
 * Read owner-authored tags only when the exact canonical workout still exists
 * as completed. `null` distinguishes an unavailable, deleted, or active
 * workout from a completed workout that deliberately has an empty tag set.
 *
 * Tags are separate local metadata: they are never included in a recorder
 * snapshot, analytics input, GPX export, or optional companion payload.
 */
export async function listCompletedWorkoutTags(workoutId: string): Promise<ActivityTagSet | null> {
  const normalizedId = normalizedWorkoutId(workoutId);
  if (!normalizedId || deletedWorkoutFence.has(normalizedId)) return null;

  return workoutMutationGate.run(async () => {
    if (deletedWorkoutFence.has(normalizedId)) return null;
    const db = await getDatabase();
    if (!await completedWorkoutExists(db, normalizedId)) return null;
    try {
      const rows = await db.getAllAsync<WorkoutTagRow>(
        "SELECT tag FROM workout_tags WHERE workout_id = ? ORDER BY tag ASC",
        normalizedId,
      );
      return completedWorkoutTagSetFromRows(rows, normalizedId);
    } catch (error) {
      if (error instanceof LocalWorkoutTagStorageError) throw error;
      throw new LocalWorkoutTagStorageError(
        "Local activity tags could not be read safely. They were left unchanged.",
        normalizedId,
      );
    }
  });
}

/**
 * Replace the full set of owner-authored tags for one completed workout.
 * Validation completes before SQLite changes, and the delete/insert sequence
 * is isolated in the same canonical mutation queue as recording and history
 * deletion. `null` means the workout is absent, was removed locally, or is
 * still recording/paused; an empty immutable set means tags were cleared.
 */
export async function replaceCompletedWorkoutTags(
  workoutId: string,
  tags: unknown,
): Promise<ActivityTagSet | null> {
  const normalizedId = normalizedWorkoutId(workoutId);
  if (!normalizedId || deletedWorkoutFence.has(normalizedId)) return null;
  // Keep invalid owner input distinct from unavailable local storage. This
  // throws before a mutation is queued, so no valid subset can be persisted.
  const normalizedTags = requireActivityTagSet(tags);

  return workoutMutationGate.run(async () => {
    if (deletedWorkoutFence.has(normalizedId)) return null;
    const db = await getDatabase();
    try {
      return await runExclusiveWithLockRetry(db, async (transaction) => {
        if (!await completedWorkoutExists(transaction, normalizedId)) return null;

        await transaction.runAsync("DELETE FROM workout_tags WHERE workout_id = ?", normalizedId);
        const createdAt = new Date().toISOString();
        for (const tag of normalizedTags) {
          await transaction.runAsync(
            "INSERT INTO workout_tags (workout_id, tag, created_at) VALUES (?, ?, ?)",
            normalizedId,
            tag,
            createdAt,
          );
        }
        return normalizedTags;
      });
    } catch (error) {
      if (error instanceof LocalWorkoutTagStorageError) throw error;
      throw new LocalWorkoutTagStorageError(
        "Local activity tags could not be saved safely. They were left unchanged.",
        normalizedId,
      );
    }
  });
}

export async function getRecordingWorkout(): Promise<LocalWorkout | null> {
  const db = await getDatabase();
  const row = await db.getFirstAsync<WorkoutRow>(
    "SELECT * FROM workouts WHERE status IN ('recording', 'paused') ORDER BY started_at DESC LIMIT 1",
  );
  return row ? asWorkout(row) : null;
}

/** Initialize the canonical schema for small local metadata stores without reading routes or history. */
export async function ensureWorkoutStoreReady(): Promise<void> {
  await getDatabase();
}

export async function listWorkouts(): Promise<LocalWorkout[]> {
  const db = await getDatabase();
  const rows = await db.getAllAsync<WorkoutRow>("SELECT * FROM workouts ORDER BY started_at DESC");
  return rows.map(asWorkout);
}

/**
 * Dashboard/history list path. It deliberately omits `samples_json`, so a
 * large route archive or one malformed completed trace cannot block local
 * summaries, cards, or launch. Use [getWorkoutById] only after opening one
 * session detail.
 */
export async function listWorkoutSummaries(): Promise<LocalWorkoutSummary[]> {
  const db = await getDatabase();
  const rows = await db.getAllAsync<WorkoutSummaryRow>(
    `SELECT ${WORKOUT_SUMMARY_COLUMNS} FROM workouts ORDER BY started_at DESC`,
  );
  return rows.map(asWorkoutSummary);
}

/** Reads one full route only on explicit local-detail selection. */
export async function getWorkoutById(workoutId: string): Promise<LocalWorkout | null> {
  if (!workoutId.trim()) return null;
  const db = await getDatabase();
  const row = await db.getFirstAsync<WorkoutRow>("SELECT * FROM workouts WHERE workout_id = ? LIMIT 1", workoutId);
  return row ? asWorkout(row) : null;
}

/**
 * Snapshot the exact completed records selected for a local-history removal.
 *
 * The caller must clear any redundant native safety buffer for native targets
 * before deleting these canonical records. Returning just the identity and
 * tracking mode avoids parsing all route JSON merely to prepare a deletion.
 */
export async function listCompletedWorkoutDeletionTargets(): Promise<CompletedWorkoutDeletionTarget[]> {
  const db = await getDatabase();
  return listCompletedWorkoutDeletionTargetsFrom(db);
}

async function listCompletedWorkoutDeletionTargetsFrom(
  db: Pick<SQLite.SQLiteDatabase, "getAllAsync">,
): Promise<CompletedWorkoutDeletionTarget[]> {
  const rows = await db.getAllAsync<CompletedWorkoutDeletionTargetRow>(
    "SELECT workout_id, tracking_mode FROM workouts WHERE status = 'completed' ORDER BY started_at DESC",
  );
  return rows
    .filter((row) => row.workout_id.length > 0 && (row.tracking_mode === "native" || row.tracking_mode === "expo"))
    .map((row) => ({ workoutId: row.workout_id, trackingMode: row.tracking_mode }));
}

/**
 * Remove only already-completed canonical IDs chosen by an earlier local
 * deletion snapshot. It intentionally cannot delete a workout that completes
 * after that snapshot, so native-buffer cleanup cannot be skipped for a newer
 * session. Prefer [clearCompletedWorkoutsAfterSafetyBufferCleanup] for the
 * full snapshot + native-buffer cleanup + canonical-delete operation.
 *
 * An active/paused record is deliberately excluded: its native foreground
 * buffer may still be needed for recovery, and a privacy action must never
 * turn an in-progress recording into data loss. This is local storage only;
 * an optional future companion sync needs its own explicit remote-deletion
 * protocol rather than treating this as a cloud request.
 */
export async function deleteCompletedWorkoutsByIds(workoutIds: readonly string[]): Promise<number> {
  const ids = [...new Set(workoutIds.filter((workoutId) => typeof workoutId === "string" && workoutId.length > 0))];
  if (!ids.length) return 0;

  return workoutMutationGate.run(async () => {
    const deletion = await deleteCompletedWorkoutsByIdsFromDatabase(await getDatabase(), ids);
    deletedWorkoutFence.remember(deletion.deletedWorkoutIds);
    return deletion.deletedCount;
  });
}

/**
 * Atomically orders the complete local-history privacy operation with every
 * canonical workout save in this JavaScript process.
 *
 * The function first waits for earlier saves in the shared mutation queue,
 * snapshots the exact completed IDs, clears each matching native raw buffer,
 * then uses a separate exclusive SQLite transaction to remove only those IDs.
 * New saves wait behind this work. If a stale queued UPSERT later targets an
 * ID that was actually removed, [WorkoutDeletedLocallyError] prevents it from
 * silently recreating the local workout or advancing a caller's high-water
 * mark. The fence is process-only and stores no route or workout payload.
 */
export async function clearCompletedWorkoutsAfterSafetyBufferCleanup(
  clearNativeSafetyBuffer: ((workoutId: string) => Promise<void>) | null,
): Promise<CompletedWorkoutHistoryClearResult> {
  return workoutMutationGate.run(async () => {
    const db = await getDatabase();
    const targets = await listCompletedWorkoutDeletionTargetsFrom(db);
    if (!targets.length) {
      return { selectedCount: 0, deletedCount: 0, deletedWorkoutIds: [] };
    }
    const nativeTargets = targets.filter((target) => target.trackingMode === "native");
    if (nativeTargets.length && !clearNativeSafetyBuffer) {
      throw new Error("Native workout storage is unavailable, so completed history cannot be cleared safely on this build.");
    }

    // Hold the canonical-write gate until every raw native copy is gone. If a
    // buffer clear fails, no canonical row has been deleted and the person can
    // retry without a route disappearing from both local stores.
    for (const target of nativeTargets) {
      await clearNativeSafetyBuffer!(target.workoutId);
    }

    const deletion = await deleteCompletedWorkoutsByIdsFromDatabase(
      db,
      targets.map((target) => target.workoutId),
    );
    deletedWorkoutFence.remember(deletion.deletedWorkoutIds);
    return {
      selectedCount: targets.length,
      deletedCount: deletion.deletedCount,
      deletedWorkoutIds: deletion.deletedWorkoutIds,
    };
  });
}

type CompletedWorkoutDeletion = {
  deletedCount: number;
  deletedWorkoutIds: string[];
};

async function deleteCompletedWorkoutsByIdsFromDatabase(
  db: SQLite.SQLiteDatabase,
  workoutIds: readonly string[],
): Promise<CompletedWorkoutDeletion> {
  // Stay well below SQLite's default bind-variable limit while keeping one
  // isolated transaction. `withExclusiveTransactionAsync` creates its own
  // connection, so unrelated async queries cannot accidentally run inside the
  // transaction as they can with a shared-handle BEGIN/COMMIT sequence.
  return runExclusiveWithLockRetry(db, async (transaction) => {
    const idsPerStatement = 250;
    const deletedWorkoutIds: string[] = [];
    let deletedCount = 0;
    for (let offset = 0; offset < workoutIds.length; offset += idsPerStatement) {
      const batch = workoutIds.slice(offset, offset + idsPerStatement);
      const placeholders = batch.map(() => "?").join(", ");
      const rows = await transaction.getAllAsync<CompletedWorkoutIdRow>(
        `SELECT workout_id FROM workouts WHERE status = 'completed' AND workout_id IN (${placeholders})`,
        ...batch,
      );
      // Keep activity-tag deletion in the same exclusive transaction as its
      // canonical parent. Use only the IDs still completed in *this*
      // transaction: a stale caller may include an ID whose lifecycle changed,
      // and that row's metadata must remain untouched. The FK is a second line
      // of defence, but this explicit operation preserves local-erasure
      // semantics even if a future SQLite connection loses its FK pragma.
      const completedIds = rows.map((row) => row.workout_id);
      if (completedIds.length) {
        const completedPlaceholders = completedIds.map(() => "?").join(", ");
        await transaction.runAsync(
          `DELETE FROM workout_tags WHERE workout_id IN (${completedPlaceholders})`,
          ...completedIds,
        );
      }
      const result = await transaction.runAsync(
        `DELETE FROM workouts WHERE status = 'completed' AND workout_id IN (${placeholders})`,
        ...batch,
      );
      if (result.changes !== rows.length) {
        // An exclusive transaction should make this impossible. Treat a
        // mismatch as an integrity fault so the transaction rolls back rather
        // than fencing an ID whose canonical row may still exist.
        throw new Error("Completed workout deletion changed unexpectedly; no local history was removed.");
      }
      deletedCount += result.changes;
      deletedWorkoutIds.push(...rows.map((row) => row.workout_id));
    }
    return { deletedCount, deletedWorkoutIds };
  });
}

async function runExclusiveWithLockRetry<T>(
  db: SQLite.SQLiteDatabase,
  operation: (transaction: WorkoutTransaction) => Promise<T>,
): Promise<T> {
  for (let attempt = 0; attempt <= SQLITE_LOCK_RETRY_DELAYS_MS.length; attempt += 1) {
    try {
      let result!: T;
      await db.withExclusiveTransactionAsync(async (transaction) => {
        result = await operation(transaction);
      });
      return result;
    } catch (error) {
      const retryDelay = SQLITE_LOCK_RETRY_DELAYS_MS[attempt];
      if (retryDelay === undefined || !isRetryableDatabaseLock(error)) throw error;
      await new Promise<void>((resolve) => setTimeout(resolve, retryDelay));
    }
  }
  throw new Error("Unreachable SQLite lock retry state");
}

function isRetryableDatabaseLock(error: unknown): boolean {
  const detail = error instanceof Error ? error.message : String(error);
  return /SQLITE_(BUSY|LOCKED)|database is (busy|locked)/iu.test(detail);
}

export async function getPendingWorkouts(): Promise<LocalWorkout[]> {
  const db = await getDatabase();
  const rows = await db.getAllAsync<WorkoutRow>(
    "SELECT * FROM workouts WHERE status = 'completed' AND sync_status = 'pending' ORDER BY started_at ASC",
  );
  return rows.map(asWorkout);
}

export async function markWorkoutSynced(workout: LocalWorkout): Promise<void> {
  await saveWorkout({ ...workout, syncStatus: "synced", lastSyncError: undefined });
}

export async function markWorkoutSyncError(workout: LocalWorkout, reason: string): Promise<void> {
  await saveWorkout({ ...workout, syncStatus: "pending", lastSyncError: reason.slice(0, 500) });
}
