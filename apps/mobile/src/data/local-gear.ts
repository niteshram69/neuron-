import * as SQLite from "expo-sqlite";
import { ensureWorkoutStoreReady } from "./workouts";
import { SerialOperationGate } from "./serial-operation-gate";
import { normalizeGearDraft } from "../domain/local-gear";
import type { GearDraft, GearKind, GearSummary } from "../domain/local-gear";
import { GEAR_ASSIGN_SQL, GEAR_PAGE_SQL, GEAR_SCHEMA_SQL, GEAR_WORKOUT_PAGE_SQL } from "../domain/local-gear-sql";

export type GearCursor = { createdAt: number; id: string };
export type GearWorkoutCursor = { startedAt: string; id: string };
export type GearWorkout = { id: string; startedAt: string; activity: string; distanceMeters: number | null; gearId: string | null; gearName: string | null };
const gate = new SerialOperationGate();
let opening: Promise<SQLite.SQLiteDatabase> | null = null;

async function database(): Promise<SQLite.SQLiteDatabase> {
  if (!opening) opening = (async () => {
    await ensureWorkoutStoreReady();
    const db = await SQLite.openDatabaseAsync("neuron.db", { useNewConnection: true });
    try {
      await db.execAsync("PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 1500;");
      await db.withExclusiveTransactionAsync(async (tx) => { await tx.execAsync(GEAR_SCHEMA_SQL); });
      return db;
    } catch (error) { await db.closeAsync(); throw error; }
  })().catch((error) => { opening = null; throw error; });
  return opening;
}

/** Totals always join current canonical workouts; no cached mileage can outlive a deletion. */
export function listGear(before: GearCursor | null = null): Promise<GearSummary[]> {
  return gate.run(async () => {
    const db = await database();
    const rows = await db.getAllAsync<{
      gear_id: string; name: string; kind: GearKind; prior_distance_meters: number; retired: number;
      created_at: number; assigned_count: number; recorded_meters: number; unknown_count: number;
    }>(GEAR_PAGE_SQL, before?.createdAt ?? null, before?.createdAt ?? null, before?.createdAt ?? null, before?.id ?? null);
    return rows.map((r) => {
      const gear = normalizeGearDraft({ id: r.gear_id, name: r.name, kind: r.kind, priorDistanceMeters: r.prior_distance_meters });
      if (!Number.isFinite(r.recorded_meters) || r.recorded_meters < 0) throw new Error("A gear distance summary could not be read safely.");
      return { ...gear, createdAt: r.created_at, retired: r.retired === 1, recordedDistanceMeters: r.recorded_meters,
        assignedWorkoutCount: r.assigned_count, unknownDistanceCount: r.unknown_count };
    });
  });
}

export function saveGear(input: GearDraft): Promise<void> {
  const gear = normalizeGearDraft(input);
  return gate.run(async () => {
    const db = await database();
    await db.withExclusiveTransactionAsync(async (tx) => {
      const existing = await tx.getFirstAsync<{ kind: GearKind }>("SELECT kind FROM local_gear WHERE gear_id = ?", gear.id);
      if (existing && existing.kind !== gear.kind) throw new Error("A gear type cannot be changed after creation.");
      await tx.runAsync(`INSERT INTO local_gear(gear_id, name, kind, prior_distance_meters, created_at) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(gear_id) DO UPDATE SET name = excluded.name, prior_distance_meters = excluded.prior_distance_meters`,
      gear.id, gear.name, gear.kind, gear.priorDistanceMeters, Date.now());
    });
  });
}

export function setGearRetired(id: string, retired: boolean): Promise<void> {
  return gate.run(async () => { const db = await database();
    const result = await db.runAsync("UPDATE local_gear SET retired = ? WHERE gear_id = ?", retired ? 1 : 0, id);
    if (!result.changes) throw new Error("This gear is no longer available.");
  });
}

/** Deletes metadata/assignments, never canonical workouts. The UI confirms first. */
export function deleteGear(id: string): Promise<void> {
  return gate.run(async () => { const db = await database();
    await db.withExclusiveTransactionAsync(async (tx) => {
      await tx.runAsync("DELETE FROM workout_gear_assignments WHERE gear_id = ?", id);
      await tx.runAsync("DELETE FROM local_gear WHERE gear_id = ?", id);
    });
  });
}

export function listGearWorkouts(kind: GearKind, before: GearWorkoutCursor | null = null): Promise<GearWorkout[]> {
  return gate.run(async () => {
    const db = await database();
    const rows = await db.getAllAsync<{ workout_id: string; started_at: string; activity_type: string; distance_meters: number | null; gear_id: string | null; gear_name: string | null }>(
      GEAR_WORKOUT_PAGE_SQL, kind, kind, before?.startedAt ?? null, before?.startedAt ?? null, before?.startedAt ?? null, before?.id ?? null);
    return rows.map((r) => ({ id: r.workout_id, startedAt: r.started_at, activity: r.activity_type,
      distanceMeters: Number.isFinite(r.distance_meters) && r.distance_meters! >= 0 && r.distance_meters! <= 1_000_000_000 ? r.distance_meters : null,
      gearId: r.gear_id, gearName: r.gear_name }));
  });
}

export function assignGear(workoutId: string, gearId: string): Promise<void> {
  return gate.run(async () => { const db = await database();
    try { await db.runAsync(GEAR_ASSIGN_SQL, workoutId, gearId, Date.now()); }
    catch { throw new Error("Assignment was not saved. Check that the workout is completed and the gear is active and compatible, then retry."); }
  });
}

export function removeGearAssignment(workoutId: string, gearId: string): Promise<void> {
  return gate.run(async () => { const db = await database();
    // A stale panel cannot remove a newer assignment to different gear.
    await db.runAsync("DELETE FROM workout_gear_assignments WHERE workout_id = ? AND gear_id = ?", workoutId, gearId);
  });
}
