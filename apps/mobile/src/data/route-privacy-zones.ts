import * as SQLite from "expo-sqlite";

import {
  CircularRoutePrivacyZone,
  RoutePrivacyValidationIssue,
  validateCircularRoutePrivacyZones,
} from "../domain/route-privacy";
import { SerialOperationGate } from "./serial-operation-gate";

type RoutePrivacyZoneRow = {
  zone_id: unknown;
  latitude: unknown;
  longitude: unknown;
  radius_meters: unknown;
  enabled: unknown;
};

/**
 * A persisted zone could not be opened, read, or written safely. Reading a
 * malformed row throws this error rather than quietly omitting its zone: an
 * omitted zone could disclose route data that its owner intended to redact.
 */
export class RoutePrivacyZoneStorageError extends Error {
  readonly zoneId: string | null;

  constructor(message: string, zoneId: string | null = null) {
    super(message);
    this.name = "RoutePrivacyZoneStorageError";
    this.zoneId = zoneId;
  }
}

/** A caller supplied a zone that failed the same guard used by the redactor. */
export class InvalidCircularRoutePrivacyZoneError extends Error {
  readonly issues: readonly RoutePrivacyValidationIssue[];

  constructor(issues: readonly RoutePrivacyValidationIssue[]) {
    super("The route privacy zone is not valid and was not saved.");
    this.name = "InvalidCircularRoutePrivacyZoneError";
    this.issues = issues;
  }
}

let database: SQLite.SQLiteDatabase | null = null;
let databasePromise: Promise<SQLite.SQLiteDatabase> | null = null;
const routePrivacyZoneMutationGate = new SerialOperationGate();

function rowZoneId(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Treat the persisted configuration as untrusted. The domain validator is the
 * privacy boundary, so storage accepts exactly the same values after trimming
 * an owner-facing identifier; it does not infer defaults for corrupt fields.
 */
function normalizedZone(input: CircularRoutePrivacyZone): CircularRoutePrivacyZone {
  const raw: unknown = input;
  const candidate = isRecord(raw) ? raw : {};
  const normalized: unknown = {
    id: typeof candidate.id === "string" ? candidate.id.trim() : candidate.id,
    latitude: candidate.latitude,
    longitude: candidate.longitude,
    radiusMeters: candidate.radiusMeters,
    ...(candidate.enabled === undefined ? {} : { enabled: candidate.enabled }),
  };
  const issues = validateCircularRoutePrivacyZones([normalized]);
  if (issues.length) throw new InvalidCircularRoutePrivacyZoneError(issues);
  return normalized as CircularRoutePrivacyZone;
}

function enabledFromRow(value: unknown, zoneId: string | null): boolean | undefined {
  if (value === null || value === undefined) return undefined;
  if (value === 0) return false;
  if (value === 1) return true;
  throw new RoutePrivacyZoneStorageError(
    "A route privacy zone could not be read safely. It was left unchanged.",
    zoneId,
  );
}

function zoneFromRow(row: RoutePrivacyZoneRow): CircularRoutePrivacyZone {
  const zoneId = rowZoneId(row.zone_id);
  const candidate: unknown = {
    id: zoneId ?? row.zone_id,
    latitude: row.latitude,
    longitude: row.longitude,
    radiusMeters: row.radius_meters,
    ...(row.enabled === null || row.enabled === undefined
      ? {}
      : { enabled: enabledFromRow(row.enabled, zoneId) }),
  };
  const issues = validateCircularRoutePrivacyZones([candidate]);
  if (issues.length) {
    throw new RoutePrivacyZoneStorageError(
      "A route privacy zone could not be read safely. It was left unchanged.",
      zoneId,
    );
  }
  return candidate as CircularRoutePrivacyZone;
}

function asStorageError(error: unknown, message: string, zoneId: string | null = null): RoutePrivacyZoneStorageError {
  if (error instanceof RoutePrivacyZoneStorageError) return error;
  return new RoutePrivacyZoneStorageError(message, zoneId);
}

async function getDatabase(): Promise<SQLite.SQLiteDatabase> {
  if (database) return database;

  if (!databasePromise) {
    databasePromise = (async () => {
      try {
        const openedDatabase = await SQLite.openDatabaseAsync("neuron.db");
        await openedDatabase.execAsync(`
          PRAGMA journal_mode = WAL;
          CREATE TABLE IF NOT EXISTS route_privacy_zones (
            zone_id TEXT PRIMARY KEY NOT NULL,
            latitude REAL NOT NULL,
            longitude REAL NOT NULL,
            radius_meters REAL NOT NULL,
            enabled INTEGER CHECK(enabled IS NULL OR enabled IN (0, 1)),
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );
          CREATE INDEX IF NOT EXISTS idx_route_privacy_zones_created_at
            ON route_privacy_zones(created_at, zone_id);
        `);
        database = openedDatabase;
        return openedDatabase;
      } catch (error) {
        throw asStorageError(error, "Route privacy zones could not be opened on this phone.");
      }
    })();
  }

  const opening = databasePromise;
  try {
    return await opening;
  } catch (error) {
    // A failed open must remain retryable and may never publish a partial handle.
    if (databasePromise === opening) databasePromise = null;
    throw asStorageError(error, "Route privacy zones could not be opened on this phone.");
  }
}

async function existingZoneRow(
  db: SQLite.SQLiteDatabase,
  zoneId: string,
): Promise<RoutePrivacyZoneRow | null> {
  const rows = await db.getAllAsync<RoutePrivacyZoneRow>(
    `SELECT zone_id, latitude, longitude, radius_meters, enabled
     FROM route_privacy_zones
     WHERE zone_id = ?`,
    zoneId,
  );
  if (rows.length > 1) {
    throw new RoutePrivacyZoneStorageError("A route privacy zone could not be read safely.", zoneId);
  }
  return rows[0] ?? null;
}

/**
 * List every locally configured circular zone in owner-created order.
 *
 * This fails closed when even one row is malformed; callers that produce a
 * share/export must not fall back to an incomplete collection of zones.
 */
export async function listCircularRoutePrivacyZones(): Promise<CircularRoutePrivacyZone[]> {
  try {
    const db = await getDatabase();
    const rows = await db.getAllAsync<RoutePrivacyZoneRow>(
      `SELECT zone_id, latitude, longitude, radius_meters, enabled
       FROM route_privacy_zones
       ORDER BY created_at ASC, zone_id ASC`,
    );
    return rows.map(zoneFromRow);
  } catch (error) {
    throw asStorageError(error, "Route privacy zones could not be read safely.");
  }
}

/**
 * Create or deliberately edit exactly one circular zone. Before updating an
 * existing identifier, its stored representation is validated so a normal
 * save cannot silently repair or overwrite corrupted privacy configuration.
 */
export async function saveCircularRoutePrivacyZone(
  input: CircularRoutePrivacyZone,
): Promise<CircularRoutePrivacyZone> {
  const zone = normalizedZone(input);
  await routePrivacyZoneMutationGate.run(async () => {
    try {
      const db = await getDatabase();
      const existing = await existingZoneRow(db, zone.id);
      if (existing) zoneFromRow(existing);

      const now = new Date().toISOString();
      await db.runAsync(
        `INSERT INTO route_privacy_zones (
          zone_id, latitude, longitude, radius_meters, enabled, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(zone_id) DO UPDATE SET
          latitude = excluded.latitude,
          longitude = excluded.longitude,
          radius_meters = excluded.radius_meters,
          enabled = excluded.enabled,
          updated_at = excluded.updated_at`,
        zone.id,
        zone.latitude,
        zone.longitude,
        zone.radiusMeters,
        zone.enabled === undefined ? null : zone.enabled ? 1 : 0,
        now,
        now,
      );
    } catch (error) {
      throw asStorageError(error, "A route privacy zone could not be saved safely.", zone.id);
    }
  });
  return zone;
}

/**
 * Permanently remove one exact local zone after the caller has obtained an
 * explicit confirmation. This is intentionally the only operation that can
 * remove a malformed row; it never happens as a side effect of listing or
 * saving a different zone.
 */
export async function deleteCircularRoutePrivacyZone(zoneId: string): Promise<boolean> {
  const normalizedZoneId = typeof zoneId === "string" ? zoneId.trim() : "";
  if (!normalizedZoneId) return false;
  return routePrivacyZoneMutationGate.run(async () => {
    try {
      const db = await getDatabase();
      const result = await db.runAsync("DELETE FROM route_privacy_zones WHERE zone_id = ?", normalizedZoneId);
      return result.changes > 0;
    } catch (error) {
      throw asStorageError(error, "A route privacy zone could not be removed safely.", normalizedZoneId);
    }
  });
}
