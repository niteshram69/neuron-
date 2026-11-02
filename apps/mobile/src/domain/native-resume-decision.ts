/** Native checkpoint fields relevant to retrying a locally paused workout. */
export type NativeResumeCheckpoint = {
  sessionId?: string | null;
  stoppedSessionId?: string | null;
  /** The wire phase is deliberately duplicated here to keep this helper platform-neutral. */
  phase?: "idle" | "recording" | "paused" | "recovery_required" | null;
  recoveryRequired?: boolean | null;
};

export type NativeResumeDecision = "start" | "resume" | "terminal" | "conflict";

/**
 * A canonical record may be paused before Android ever began its service
 * (permission/notification denial), in which case a visible Resume starts the
 * matching native session. A retained terminal handoff is different: reopening
 * that UUID would blend a new route into a stopped workout, so it must Finish.
 */
export function decideNativeResume(
  workoutId: string,
  checkpoint: NativeResumeCheckpoint | null | undefined,
): NativeResumeDecision {
  if (checkpoint?.stoppedSessionId === workoutId) return "terminal";
  if (checkpoint?.sessionId === workoutId) return "resume";
  if (checkpoint?.sessionId) return "conflict";
  return "start";
}

/**
 * A failed native Start can leave a matching checkpoint paused before the
 * JavaScript UI has persisted its own fallback pause. Reconcile that native
 * boundary before asking Android to Resume: otherwise the closed native
 * ledger interval would be measured from a later JS clock and silently
 * under-count the unavailable period.
 */
export function needsNativePauseReconciliationBeforeResume(
  workoutId: string,
  checkpoint: NativeResumeCheckpoint | null | undefined,
): boolean {
  if (checkpoint?.sessionId !== workoutId) return false;
  return checkpoint.phase === "paused" ||
    checkpoint.phase === "recovery_required" ||
    checkpoint.recoveryRequired === true;
}
