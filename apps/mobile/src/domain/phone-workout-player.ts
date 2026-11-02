import type { StructuredWorkout } from "./structured-workouts";
import { isValidStructuredWorkout } from "./structured-workouts";

export type PhoneWorkoutStage = { id: string; title: string; rule: "manual" | "duration" | "distance" | "either"; durationMs: number | null; distanceMeters: number | null };
export type PhoneWorkoutPlan = { version: 1; revisionId: string; outlineId: string; title: string; activity: StructuredWorkout["activityType"]; stages: PhoneWorkoutStage[] };
export type PhoneWorkoutExecution = {
  version: 1; sessionId: string; startedAtMs: number; plan: PhoneWorkoutPlan | null;
  stageIndex: number; stageStartActiveMs: number; stageStartMeasuredMeters: number;
  lastActiveMs: number; measuredMeters: number; stageDistanceContinuous: boolean;
  paused: boolean; ended: boolean; warning: string | null; lastFix: unknown | null;
  laps: { number: number; activeMs: number; distanceMeters: number | null; endActiveMs: number; endMeasuredMeters: number }[];
  events: { stageIndex: number; reason: string; activeMs: number }[];
};
export type StageTargetDraft = { rule: "manual" | "duration" | "distance"; value: string };

/** Copy an owner's choices into a fresh immutable execution revision; never rewrite the saved outline. */
export function createPhoneWorkoutPlan(outline: StructuredWorkout, revisionId: string,
  drafts: Record<string, StageTargetDraft>): PhoneWorkoutPlan {
  if (!isValidStructuredWorkout(outline) || !revisionId.trim() || revisionId.length > 160 || outline.id.length > 160 || outline.title.length > 160 || outline.stages.length < 1 || outline.stages.length > 128) {
    throw new Error("Choose an outline with 1–128 stages and short names.");
  }
  const stages = outline.stages.map((s): PhoneWorkoutStage => {
    const draft = drafts[s.id] ?? { rule: "manual", value: "" };
    if (draft.rule !== "manual" && draft.rule !== "duration" && draft.rule !== "distance") throw new Error("Choose a supported stage target.");
    const amount = draft.rule === "manual" ? null : Number(draft.value.trim());
    const max = draft.rule === "duration" ? 21_600 : 100_000;
    if (amount !== null && (!/^\d+$/.test(draft.value.trim()) || !Number.isInteger(amount) || amount < 1 || amount > max)) {
      throw new Error(`${s.title}: enter a whole number from 1 to ${max.toLocaleString()} ${draft.rule === "duration" ? "seconds" : "metres"}.`);
    }
    if (!s.id || s.id.length > 160 || !s.title.trim() || s.title.length > 160) throw new Error("Stage IDs and names must be 1–160 characters.");
    return { id: s.id, title: s.title, rule: draft.rule,
      durationMs: draft.rule === "duration" ? amount! * 1000 : null,
      distanceMeters: draft.rule === "distance" ? amount : null };
  });
  if (new Set(stages.map((s) => s.id)).size !== stages.length || stages.reduce((sum, s) => sum + (s.durationMs ?? 0), 0) > 86_400_000) {
    throw new Error("Stage identities must be unique and timed targets cannot exceed 24 hours.");
  }
  return { version: 1, revisionId, outlineId: outline.id, title: outline.title, activity: outline.activityType, stages };
}

export function phonePlayerDuration(ms: number): string {
  const seconds = Math.floor(Math.max(0, ms) / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}
export function phoneStageTarget(stage: PhoneWorkoutStage): string {
  if (stage.rule === "manual") return "Manual advance";
  if (stage.rule === "duration") return `${phonePlayerDuration(stage.durationMs ?? 0)} time`;
  if (stage.rule === "distance") return `${stage.distanceMeters ?? "—"} m distance`;
  return "Time or distance";
}
