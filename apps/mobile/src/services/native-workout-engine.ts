import { EmitterSubscription, NativeEventEmitter, NativeModules, Platform } from "react-native";
import type { PhoneWorkoutPlan, PhoneWorkoutExecution } from "../domain/phone-workout-player";

export type NativeWorkoutPhase = "idle" | "recording" | "paused" | "recovery_required";

export type NativeWorkoutStatus = {
  sessionId: string | null;
  phase: NativeWorkoutPhase;
  persistedPhase: Exclude<NativeWorkoutPhase, "recovery_required">;
  startedAtMs: number | null;
  updatedAtMs: number | null;
  /** Timestamp of the newest point already durable in native SQLite. */
  lastRecordedAtMs?: number | null;
  /** Native state-transition boundary; never synthesized by JS reconciliation. */
  transitionAtMs?: number | null;
  /** Durable compare-and-set generation for native notification/service actions. */
  transitionGeneration?: number | null;
  /** Set until Android has actually admitted the foreground recorder. */
  awaitingServiceStartAtMs?: number | null;
  /**
   * Durable sum of completed native pause/recovery intervals for the active
   * session. It is monotonic until the next workout begins.
   */
  accumulatedPausedMs?: number | null;
  /** Start of the currently open native pause/recovery interval, if any. */
  pauseStartedAtMs?: number | null;
  /** Native-provided upper bound for active time once recording is no longer live. */
  activeUntilMs?: number | null;
  intervalMs: number;
  minDistanceMeters: number;
  isActive: boolean;
  recoveryRequired: boolean;
  lastError: string | null;
  bufferedLocationCount: number;
  accepted?: boolean;
  locationPermissionGranted?: boolean;
  locationServicesEnabled?: boolean;
  notificationPermissionGranted?: boolean;
  serviceRunning?: boolean;
  /** Durable terminal handoff, retained across reload until another workout begins. */
  stoppedSessionId?: string | null;
  stoppedAtMs?: number | null;
  /** Terminal copy of accumulatedPausedMs for final reconciliation after reload. */
  stoppedAccumulatedPausedMs?: number | null;
};

export type NativeWorkoutLocation = {
  sessionId: string;
  sequence: number;
  timestampMs: number;
  latitude: number;
  longitude: number;
  accuracyMeters: number | null;
  altitudeMeters: number | null;
  speedMps: number | null;
  bearingDegrees: number | null;
  provider: string | null;
};

type NativeWorkoutEngineModule = {
  start(options: { sessionId: string; intervalMs?: number; minDistanceMeters?: number; planJson?: string }): Promise<NativeWorkoutStatus>;
  getExecution(sessionId: string): Promise<string | null>;
  prepareExecution(sessionId: string, planJson: string): Promise<boolean>;
  playerAction(sessionId: string, stageIndex: number, lapCount: number, action: "skip" | "lap"): Promise<boolean>;
  clearExecution(sessionId: string): Promise<number>;
  pause(): Promise<NativeWorkoutStatus>;
  resume(): Promise<NativeWorkoutStatus>;
  stop(): Promise<NativeWorkoutStatus>;
  getStatus(): Promise<NativeWorkoutStatus>;
  readBufferedLocations(sessionId: string, afterSequence: number, limit: number): Promise<NativeWorkoutLocation[]>;
  clearBufferedLocations(sessionId: string): Promise<number>;
  /** Only after the matching canonical completed workout was deleted. */
  clearTerminalHandoff(sessionId: string): Promise<boolean>;
  addListener(eventName: string): void;
  removeListeners(count: number): void;
};

const STATE_EVENT = "NeuronWorkoutEngineStateChanged";
const LOCATION_EVENT = "NeuronWorkoutEngineLocation";

function getModule(): NativeWorkoutEngineModule | null {
  if (Platform.OS !== "android") return null;
  const module = NativeModules.NeuronWorkoutEngine as NativeWorkoutEngineModule | undefined;
  return module ?? null;
}

function requireModule(): NativeWorkoutEngineModule {
  const module = getModule();
  if (!module) {
    throw new Error("Native workout recording is unavailable in this build. Rebuild the Android app to enable it.");
  }
  return module;
}

export function isNativeWorkoutEngineAvailable(): boolean {
  return getModule() !== null;
}

export function isNativeWorkoutPlayerAvailable(): boolean {
  const module = getModule();
  return typeof module?.getExecution === "function" && typeof module?.playerAction === "function" && typeof module?.prepareExecution === "function";
}

export function getNativeWorkoutStatus(): Promise<NativeWorkoutStatus> | null {
  return getModule()?.getStatus() ?? null;
}

export function startNativeWorkout(sessionId: string, plan?: PhoneWorkoutPlan): Promise<NativeWorkoutStatus> {
  if (plan && !isNativeWorkoutPlayerAvailable()) throw new Error("Rebuild Android to enable native workout outlines.");
  return requireModule().start({ sessionId, intervalMs: 5_000, minDistanceMeters: 5,
    ...(plan ? { planJson: JSON.stringify(plan) } : {}) });
}

export async function getNativeWorkoutExecution(sessionId: string): Promise<PhoneWorkoutExecution | null> {
  const raw = await requireModule().getExecution(sessionId);
  return raw ? JSON.parse(raw) as PhoneWorkoutExecution : null;
}
export function prepareNativeWorkoutExecution(sessionId: string, plan: PhoneWorkoutPlan): Promise<boolean> {
  return requireModule().prepareExecution(sessionId, JSON.stringify(plan));
}
export function nativeWorkoutPlayerAction(execution: PhoneWorkoutExecution, action: "skip" | "lap"): Promise<boolean> {
  return requireModule().playerAction(execution.sessionId, execution.stageIndex, execution.laps.length, action);
}
export function clearNativeWorkoutExecution(sessionId: string): Promise<number> {
  return requireModule().clearExecution(sessionId);
}

export function pauseNativeWorkout(): Promise<NativeWorkoutStatus> {
  return requireModule().pause();
}

export function resumeNativeWorkout(): Promise<NativeWorkoutStatus> {
  return requireModule().resume();
}

export function stopNativeWorkout(): Promise<NativeWorkoutStatus> {
  return requireModule().stop();
}

export function readNativeWorkoutLocations(
  sessionId: string,
  afterSequence: number,
  limit = 2_000,
): Promise<NativeWorkoutLocation[]> {
  return requireModule().readBufferedLocations(sessionId, afterSequence, limit);
}

export function clearNativeWorkoutLocations(sessionId: string): Promise<number> {
  return requireModule().clearBufferedLocations(sessionId);
}

/**
 * Clears a native terminal Stop handoff only after canonical deletion of the
 * same completed workout commits. Non-matching IDs are deliberately no-ops.
 */
export function clearNativeWorkoutTerminalHandoff(sessionId: string): Promise<boolean> {
  return requireModule().clearTerminalHandoff(sessionId);
}

function emitterFor(module: NativeWorkoutEngineModule): NativeEventEmitter {
  return new NativeEventEmitter(module);
}

export function subscribeToNativeWorkoutState(
  listener: (status: NativeWorkoutStatus) => void,
): EmitterSubscription | null {
  const module = getModule();
  return module ? emitterFor(module).addListener(STATE_EVENT, listener) : null;
}

export function subscribeToNativeWorkoutLocations(
  listener: (location: NativeWorkoutLocation) => void,
): EmitterSubscription | null {
  const module = getModule();
  return module ? emitterFor(module).addListener(LOCATION_EVENT, listener) : null;
}
