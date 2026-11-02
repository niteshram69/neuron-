export type GearKind = "footwear" | "bicycle";
export type GearDraft = { id: string; name: string; kind: GearKind; priorDistanceMeters: number };
export type GearSummary = GearDraft & {
  createdAt: number; retired: boolean; recordedDistanceMeters: number;
  assignedWorkoutCount: number; unknownDistanceCount: number;
};

export function normalizeGearDraft(input: GearDraft): GearDraft {
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(input.id)) throw new Error("Invalid gear identity.");
  if (typeof input.name !== "string" || /[\u0000-\u001f\u007f]/u.test(input.name)) throw new Error("Enter a gear name without control characters.");
  const name = input.name.trim().replace(/\s+/gu, " ");
  if (!name || name.length > 60) throw new Error("Use a gear name from 1 to 60 characters.");
  if (input.kind !== "footwear" && input.kind !== "bicycle") throw new Error("Choose footwear or a bicycle.");
  if (!Number.isFinite(input.priorDistanceMeters) || input.priorDistanceMeters < 0 || input.priorDistanceMeters > 1_000_000_000) {
    throw new Error("Prior distance must be between 0 and 1,000,000 km.");
  }
  return { id: input.id, name, kind: input.kind, priorDistanceMeters: input.priorDistanceMeters };
}

export function parsePriorDistanceKm(text: string): number {
  const cleaned = text.trim();
  if (!cleaned) return 0;
  if (!/^\d+(?:[.,]\d{1,3})?$/u.test(cleaned)) throw new Error("Enter prior kilometres as a nonnegative number with up to 3 decimal places.");
  const metres = Number(cleaned.replace(",", ".")) * 1_000;
  if (!Number.isFinite(metres) || metres > 1_000_000_000) throw new Error("Prior distance exceeds 1,000,000 km.");
  return metres;
}

export function gearSupportsActivity(kind: GearKind, activity: string): boolean {
  return kind === "footwear" ? activity === "running" || activity === "walking" : activity === "cycling";
}
