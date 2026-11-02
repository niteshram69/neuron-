/**
 * Decides whether a native-buffer row may advance canonical sequence state.
 *
 * Native GPS rows are ordered and retained until canonical SQLite accepts
 * them. When JavaScript still has an old pause checkpoint, a row after that
 * pause may belong to a native Resume not yet reconciled locally. It must stay
 * buffered (and block later rows) rather than letting a later sequence skip
 * it permanently.
 */
export type NativeDrainCheckpoint = {
  status: "recording" | "paused" | "completed";
  nativeLastSequence: number;
  pausedAtMs: number | null;
};

export type NativeDrainPoint = {
  sequence: number;
  timestampMs: number;
};

export type NativeDrainDecision = "append" | "already_consumed" | "defer";

export function decideNativeDrainPoint(
  checkpoint: NativeDrainCheckpoint,
  point: NativeDrainPoint,
): NativeDrainDecision {
  if (point.sequence <= checkpoint.nativeLastSequence) return "already_consumed";
  if (checkpoint.status === "recording") return "append";
  if (
    checkpoint.status === "paused" &&
    checkpoint.pausedAtMs !== null &&
    Number.isFinite(checkpoint.pausedAtMs) &&
    point.timestampMs <= checkpoint.pausedAtMs
  ) {
    // A final pre-pause native row is safe to copy while the canonical record
    // remains paused; it cannot cause the next Resume to skip its route data.
    return "append";
  }
  return "defer";
}
