/**
 * Small, platform-neutral reconciliation helpers for Android's durable pause
 * ledger. The native recorder owns milliseconds; the canonical workout stores
 * display/analytics pause time in whole seconds plus a millisecond watermark.
 *
 * A missing watermark is deliberately treated as legacy data: baseline to the
 * native total without adding it a second time to an old canonical record.
 * Newly created native workouts initialize the watermark at zero, so a full
 * notification Pause -> Resume cycle that happens while JavaScript is absent
 * is still applied on the next reconciliation.
 */
export type NativePauseLedgerCheckpoint = {
  accumulatedPausedMs?: number | null;
  stoppedAccumulatedPausedMs?: number | null;
};

export type CanonicalPauseLedger = {
  pausedDurationSeconds: number;
  nativePausedMsApplied?: number;
};

export type AppliedNativePauseLedger = CanonicalPauseLedger & {
  /** Native whole pause seconds newly added to canonical analytics. */
  addedPausedSeconds: number;
  /** True only for records created before the canonical watermark existed. */
  initializedLegacyWatermark: boolean;
};

function nonNegativeInteger(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : null;
}

function wholeSeconds(milliseconds: number): number {
  return Math.floor(Math.max(0, milliseconds) / 1_000);
}

/** Returns the active or terminal cumulative closed-pause total, if supplied by native code. */
export function nativeClosedPauseMilliseconds(
  checkpoint: NativePauseLedgerCheckpoint,
  terminal: boolean,
): number | null {
  return nonNegativeInteger(terminal
    ? checkpoint.stoppedAccumulatedPausedMs
    : checkpoint.accumulatedPausedMs);
}

/**
 * Advances a canonical pause total exactly once. Flooring each cumulative
 * value before subtraction avoids double-counting sub-second carry across
 * repeated status events.
 */
export function applyNativeClosedPauseLedger(
  canonical: CanonicalPauseLedger,
  nativeClosedPauseMs: number | null,
): AppliedNativePauseLedger {
  const pausedDurationSeconds = Math.max(0, Math.floor(canonical.pausedDurationSeconds));
  if (nativeClosedPauseMs === null) {
    return {
      pausedDurationSeconds,
      nativePausedMsApplied: canonical.nativePausedMsApplied,
      addedPausedSeconds: 0,
      initializedLegacyWatermark: false,
    };
  }

  const applied = nonNegativeInteger(canonical.nativePausedMsApplied);
  if (applied === null) {
    return {
      pausedDurationSeconds,
      nativePausedMsApplied: nativeClosedPauseMs,
      addedPausedSeconds: 0,
      initializedLegacyWatermark: true,
    };
  }

  const nextApplied = Math.max(applied, nativeClosedPauseMs);
  const addedPausedSeconds = Math.max(0, wholeSeconds(nextApplied) - wholeSeconds(applied));
  return {
    pausedDurationSeconds: pausedDurationSeconds + addedPausedSeconds,
    nativePausedMsApplied: nextApplied,
    addedPausedSeconds,
    initializedLegacyWatermark: false,
  };
}
