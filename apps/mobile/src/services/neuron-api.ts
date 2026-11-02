import * as Crypto from "expo-crypto";
import Storage from "expo-sqlite/kv-store";
import { Platform } from "react-native";

import { getPendingWorkouts, markWorkoutSyncError, markWorkoutSynced, saveWorkout } from "../data/workouts";
import { createCompanionIngestionWorkout } from "../domain/companion-sync-contract";
import { LocalWorkout } from "../types/workout";

/**
 * This module is deliberately dormant in the standalone product. A future
 * account/session layer must supply a short-lived bearer token in memory after
 * explicit consent; no anonymous device owner, public build-time token, or
 * default server URL is used here.
 */
const SERVER_DEVICE_ID_KEY_PREFIX = "neuron.sync.device-id.v2";
const SERVER_SEQUENCE_KEY_PREFIX = "neuron.sync.next-sequence.v1";
const CONTROL_CHARACTERS = /[\u0000-\u001F\u007F]/u;

export type AuthenticatedSyncSession = {
  /** Absolute HTTPS API URL for a hosted companion; loopback HTTP is allowed only for local development. */
  apiUrl: string;
  /** Raw bearer value, kept in memory and never persisted by this module. */
  accessToken: string;
  /** Stable, non-secret account namespace supplied by the authenticated session layer. */
  accountKey: string;
};

export type PendingWorkoutSyncResult = {
  synced: number;
  pending: number;
  /** A user-safe explanation when no opt-in authenticated session exists. */
  message?: string;
};

type RegisteredDevice = { id: string };

let activeSyncSession: AuthenticatedSyncSession | null = null;

function requireNonEmpty(value: string, field: string): string {
  const trimmed = value.trim();
  if (!trimmed) throw new Error(`${field} is required for companion sync.`);
  return trimmed;
}

function normalizeApiUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(requireNonEmpty(rawUrl, "Companion API URL"));
  } catch {
    throw new Error("Companion API URL must be an absolute HTTP(S) URL.");
  }

  const isLoopback = parsed.hostname === "localhost" ||
    parsed.hostname === "127.0.0.1" ||
    parsed.hostname === "[::1]";
  if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || parsed.username || parsed.password) {
    throw new Error("Companion API URL must be an absolute HTTP(S) URL without embedded credentials.");
  }
  if (!isLoopback && parsed.protocol !== "https:") {
    throw new Error("Hosted companion sync requires an HTTPS API URL.");
  }
  return parsed.toString().replace(/\/$/, "");
}

/**
 * Called only by a future explicit sign-in/consent flow. Supplying a session
 * does not start sync automatically; the user must still choose Sync in the
 * app. The token stays in JS memory and is cleared on sign-out.
 */
export function configureAuthenticatedSyncSession(session: AuthenticatedSyncSession): void {
  const accessToken = requireNonEmpty(session.accessToken, "Companion access token");
  const accountKey = requireNonEmpty(session.accountKey, "Companion account key");
  if (CONTROL_CHARACTERS.test(accessToken) || CONTROL_CHARACTERS.test(accountKey)) {
    throw new Error("Companion session contains invalid control characters.");
  }

  activeSyncSession = {
    apiUrl: normalizeApiUrl(session.apiUrl),
    accessToken,
    accountKey,
  };
}

/** Clear the in-memory credential when the optional companion account signs out. */
export function clearAuthenticatedSyncSession(): void {
  activeSyncSession = null;
}

export function hasAuthenticatedSyncSession(): boolean {
  return activeSyncSession !== null;
}

async function requireJson<T>(response: Response): Promise<T> {
  const body = await response.text();
  if (!response.ok) {
    throw new Error(`Server returned ${response.status}: ${body.slice(0, 180)}`);
  }
  return JSON.parse(body) as T;
}

function authorizationHeaders(session: AuthenticatedSyncSession): Record<string, string> {
  return {
    Accept: "application/json",
    Authorization: `Bearer ${session.accessToken}`,
  };
}

async function sessionNamespace(session: AuthenticatedSyncSession): Promise<string> {
  // A hash avoids placing an account identifier directly in a local KV key.
  return Crypto.digestStringAsync(
    Crypto.CryptoDigestAlgorithm.SHA256,
    `${session.apiUrl}\u0000${session.accountKey}`,
  );
}

async function getOrRegisterDevice(
  session: AuthenticatedSyncSession,
  namespace: string,
): Promise<string> {
  const deviceStorageKey = `${SERVER_DEVICE_ID_KEY_PREFIX}.${namespace}`;
  const existing = await Storage.getItem(deviceStorageKey);
  if (existing) return existing;

  const response = await fetch(`${session.apiUrl}/v1/devices`, {
    method: "POST",
    headers: {
      ...authorizationHeaders(session),
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      source: "mobile",
      platform: Platform.OS,
      manufacturer: "Neuron",
      model: Platform.Version.toString(),
      capabilities: { gps: true, offline_storage: true },
    }),
  });
  const device = await requireJson<RegisteredDevice>(response);
  if (!device.id) throw new Error("Companion server did not return a device ID.");
  await Storage.setItem(deviceStorageKey, device.id);
  return device.id;
}

function isUsableSequence(value: number | undefined): value is number {
  return value !== undefined && Number.isSafeInteger(value) && value >= 0;
}

async function reserveStableSequence(
  workout: LocalWorkout,
  namespace: string,
  deviceId: string,
): Promise<LocalWorkout> {
  if (isUsableSequence(workout.syncSequenceNumber)) return workout;

  const counterKey = `${SERVER_SEQUENCE_KEY_PREFIX}.${namespace}.${deviceId}`;
  const storedCounter = await Storage.getItem(counterKey);
  const parsedCounter = storedCounter === null ? -1 : Number(storedCounter);
  const current = Number.isSafeInteger(parsedCounter) && parsedCounter >= -1 ? parsedCounter : -1;
  if (current >= Number.MAX_SAFE_INTEGER - 1) {
    throw new Error("Companion sync sequence is exhausted; reconnect the device before uploading.");
  }

  const next = current + 1;
  // Persist the counter first: a crash can leave a harmless gap, but cannot
  // reuse a sequence number assigned to a prior batch.
  await Storage.setItem(counterKey, String(next));
  const sequenced = { ...workout, syncSequenceNumber: next };
  // The stable sequence is saved before network I/O, so an idempotent retry
  // sends exactly the same device sequence after app restart.
  await saveWorkout(sequenced);
  return sequenced;
}

async function recordSyncError(workout: LocalWorkout, reason: string): Promise<void> {
  try {
    await markWorkoutSyncError(workout, reason);
  } catch {
    // The original local workout remains pending if recording a human-readable
    // error also fails; never turn a local persistence problem into data loss.
  }
}

/**
 * Uploads only after a separate opt-in sign-in flow installed an authenticated
 * in-memory session. Standalone builds call this only behind their sync feature
 * flag; without a session, it makes no network request and leaves every local
 * workout pending on the phone.
 */
export async function syncPendingWorkouts(): Promise<PendingWorkoutSyncResult> {
  const pendingWorkouts = await getPendingWorkouts();
  if (!pendingWorkouts.length) return { synced: 0, pending: 0 };

  const session = activeSyncSession;
  if (!session) {
    return {
      synced: 0,
      pending: pendingWorkouts.length,
      message: "Companion sync needs an explicitly connected account. Your workouts remain private on this phone.",
    };
  }

  let deviceId: string;
  let namespace: string;
  try {
    namespace = await sessionNamespace(session);
    deviceId = await getOrRegisterDevice(session, namespace);
  } catch (error) {
    const reason = error instanceof Error ? error.message : "Unable to register companion device";
    await Promise.all(pendingWorkouts.map((workout) => recordSyncError(workout, reason)));
    return { synced: 0, pending: pendingWorkouts.length, message: reason };
  }

  let synced = 0;
  for (const originalWorkout of pendingWorkouts) {
    let workout = originalWorkout;
    try {
      workout = await reserveStableSequence(workout, namespace, deviceId);
      const response = await fetch(`${session.apiUrl}/v1/ingestion/batches`, {
        method: "POST",
        headers: {
          ...authorizationHeaders(session),
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          batch_id: workout.batchId,
          device_id: deviceId,
          sequence_number: workout.syncSequenceNumber,
          workouts: [createCompanionIngestionWorkout(
            workout,
            deviceId,
            Intl.DateTimeFormat().resolvedOptions().timeZone ?? "UTC",
          )],
        }),
      });
      await requireJson(response);
      await markWorkoutSynced(workout);
      synced += 1;
    } catch (error) {
      const reason = error instanceof Error ? error.message : "Companion upload failed";
      await recordSyncError(workout, reason);
    }
  }

  return { synced, pending: pendingWorkouts.length - synced };
}
