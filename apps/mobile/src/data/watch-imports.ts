import * as SQLite from "expo-sqlite";
import { SerialOperationGate } from "./serial-operation-gate";
import {
  prepareWatchArchive, decideWatchImport, parseWatchArchive, watchArchiveKey,
} from "../domain/watch-archive";
import type { WatchArchive, WatchImportDisposition } from "../domain/watch-archive";

export type ImportedWatchSummary = {
  key: string; session: WatchArchive["session"]; source: WatchArchive["source"];
  importedAtMs: number; sampleCount: number;
};

let databasePromise: Promise<SQLite.SQLiteDatabase> | null = null;
const gate = new SerialOperationGate();
async function database() {
  if (!databasePromise) {
    databasePromise = (async () => {
      const db = await SQLite.openDatabaseAsync("neuron-watch-imports.db");
      try {
        const version = await db.getFirstAsync<{ user_version: number }>("PRAGMA user_version");
        if ((version?.user_version ?? 0) > 2) throw new Error("Watch import storage is newer than this app. No data was changed.");
        await db.execAsync("PRAGMA journal_mode = WAL;");
        await db.withExclusiveTransactionAsync(async (tx) => {
          await tx.execAsync(`CREATE TABLE IF NOT EXISTS watch_imports (
            identity TEXT PRIMARY KEY NOT NULL, summary_json TEXT NOT NULL,
            canonical_json TEXT NOT NULL, imported_at INTEGER NOT NULL);
            CREATE TABLE IF NOT EXISTS watch_import_deletions (
            identity TEXT PRIMARY KEY NOT NULL, deleted_at INTEGER NOT NULL);
            CREATE INDEX IF NOT EXISTS watch_imports_page ON watch_imports(imported_at DESC, identity DESC);
            PRAGMA user_version = 2;`);
        });
        return db;
      } catch (error) { await db.closeAsync(); throw error; }
    })().catch((error) => { databasePromise = null; throw error; });
  }
  return databasePromise;
}

/** Validation happens before the transaction; rejected input can never partially enter history. */
export function importWatchArchive(archive: WatchArchive): Promise<WatchImportDisposition> {
  return gate.run(async () => {
    const { canonical, archive: checked } = prepareWatchArchive(archive);
    const identity = watchArchiveKey(checked);
    const db = await database();
    let outcome: WatchImportDisposition = "new";
    await db.withExclusiveTransactionAsync(async (tx) => {
      const existing = await tx.getFirstAsync<{ canonical_json: string }>("SELECT canonical_json FROM watch_imports WHERE identity = ?", identity);
      const deleted = await tx.getFirstAsync<{ identity: string }>("SELECT identity FROM watch_import_deletions WHERE identity = ?", identity);
      outcome = decideWatchImport(existing?.canonical_json ?? null, canonical, deleted !== null);
      if (outcome === "duplicate") return;
      if (outcome === "enriched") {
        // Only matching v1 sensor/session bytes may gain previously absent execution.
        // Original import time and summary remain unchanged; no activity is duplicated.
        await tx.runAsync("UPDATE watch_imports SET canonical_json = ? WHERE identity = ?", canonical, identity);
        return;
      }
      const summary: ImportedWatchSummary = {
        key: identity, session: checked.session, source: checked.source, importedAtMs: Date.now(),
        sampleCount: checked.streams.reduce((total, stream) => total + stream.samples.length, 0),
      };
      await tx.runAsync("INSERT INTO watch_imports(identity, summary_json, canonical_json, imported_at) VALUES (?, ?, ?, ?)",
        identity, JSON.stringify(summary), canonical, summary.importedAtMs);
    });
    return outcome;
  });
}

export type WatchImportCursor = { importedAtMs: number; key: string };
export function listImportedWatchActivities(before: WatchImportCursor | null = null): Promise<ImportedWatchSummary[]> {
  return gate.run(async () => {
    const db = await database();
    const rows = before
      ? await db.getAllAsync<{ summary_json: string }>("SELECT summary_json FROM watch_imports WHERE imported_at < ? OR (imported_at = ? AND identity < ?) ORDER BY imported_at DESC, identity DESC LIMIT 21", before.importedAtMs, before.importedAtMs, before.key)
      : await db.getAllAsync<{ summary_json: string }>("SELECT summary_json FROM watch_imports ORDER BY imported_at DESC, identity DESC LIMIT 21");
    return rows.map((row) => JSON.parse(row.summary_json) as ImportedWatchSummary);
  });
}

export function readImportedWatchActivity(key: string): Promise<WatchArchive | null> {
  return gate.run(async () => {
    const db = await database();
    const row = await db.getFirstAsync<{ canonical_json: string }>("SELECT canonical_json FROM watch_imports WHERE identity = ?", key);
    return row ? parseWatchArchive(row.canonical_json) : null;
  });
}

/** A durable ID-only deletion marker prevents old archives from restoring deleted health records. */
export function deleteImportedWatchActivity(key: string): Promise<void> {
  return gate.run(async () => {
    const db = await database();
    await db.withExclusiveTransactionAsync(async (tx) => {
      await tx.runAsync("INSERT OR IGNORE INTO watch_import_deletions(identity, deleted_at) VALUES (?, ?)", key, Date.now());
      await tx.runAsync("DELETE FROM watch_imports WHERE identity = ?", key);
    });
  });
}
