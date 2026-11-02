import type { LocalWorkoutSummary, WorkoutActivityType } from "../types/workout";

export type CalendarTrendPeriod = "week" | "month";
export type CalendarTrend = { key: string; startsAtMs: number; endsAtMs: number; workoutCount: number; distanceMeters: number; activeSeconds: number };
export type CalendarTrends = { buckets: CalendarTrend[]; excludedRecordCount: number; calculationVersion: 1 };
type TrendRecord = Pick<LocalWorkoutSummary, "workoutId" | "source" | "activityType" | "startedAt" | "status" | "distanceMeters" | "movingSeconds">;

/** Linear metadata scan; outputs only 12 weeks or 6 calendar months. No GPS routes or physiological estimates. */
export function buildCalendarTrends(records: readonly TrendRecord[], period: CalendarTrendPeriod, activity: WorkoutActivityType,
  nowMs = Date.now(), offsetMinutes?: number): CalendarTrends {
  if (!Number.isFinite(new Date(nowMs).getTime()) || (offsetMinutes !== undefined && (!Number.isInteger(offsetMinutes) || Math.abs(offsetMinutes) > 840))) throw new Error("Invalid calendar time or offset.");
  const parts = (ms: number): [number, number, number, number] => {
    const d = new Date(ms + (offsetMinutes ?? 0) * 60_000);
    return offsetMinutes === undefined ? [d.getFullYear(), d.getMonth(), d.getDate(), d.getDay()] : [d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCDay()];
  };
  const epoch = (y: number, m: number, d: number) => offsetMinutes === undefined ? new Date(y, m, d).getTime() : Date.UTC(y, m, d) - offsetMinutes * 60_000;
  const key = (ms: number) => { const [y, m, d] = parts(ms); return `${y}-${String(m + 1).padStart(2, "0")}${period === "week" ? `-${String(d).padStart(2, "0")}` : ""}`; };
  const [year, month, day, weekday] = parts(nowMs);
  const monday = day - (weekday + 6) % 7;
  const count = period === "week" ? 12 : 6;
  const buckets: CalendarTrend[] = Array.from({ length: count }, (_, index) => {
    const delta = index - count + 1;
    const startsAtMs = period === "week" ? epoch(year, month, monday + delta * 7) : epoch(year, month + delta, 1);
    const endsAtMs = period === "week" ? epoch(year, month, monday + (delta + 1) * 7) : epoch(year, month + delta + 1, 1);
    return { key: key(startsAtMs), startsAtMs, endsAtMs, workoutCount: 0, distanceMeters: 0, activeSeconds: 0 };
  });
  const unique = new Map<string, { record: TrendRecord; started: number } | null>();
  let excludedRecordCount = 0;
  for (const record of records) {
    const started = Date.parse(record.startedAt);
    if (record.source !== "mobile" || record.status !== "completed" || !record.workoutId || !Number.isFinite(started) || started > nowMs ||
      !Number.isFinite(record.distanceMeters) || record.distanceMeters < 0 || record.distanceMeters > 1_000_000_000 ||
      !Number.isFinite(record.movingSeconds) || record.movingSeconds < 0 || record.movingSeconds > 31_536_000) { excludedRecordCount++; continue; }
    if (record.activityType !== activity) continue;
    if (unique.has(record.workoutId)) {
      const previous = unique.get(record.workoutId);
      if (!previous || previous.started !== started || previous.record.distanceMeters !== record.distanceMeters || previous.record.movingSeconds !== record.movingSeconds) {
        unique.set(record.workoutId, null); excludedRecordCount++;
      }
    } else unique.set(record.workoutId, { record, started });
  }
  for (const value of unique.values()) {
    if (!value) continue;
    const { record, started } = value;
    // The precomputed calendar boundaries handle DST/month lengths. Avoid
    // constructing several Date objects and fingerprints for every history row.
    let low = 0; let high = buckets.length - 1; let bucket: CalendarTrend | undefined;
    while (low <= high) {
      const middle = (low + high) >>> 1; const candidate = buckets[middle];
      if (started < candidate.startsAtMs) high = middle - 1;
      else if (started >= candidate.endsAtMs) low = middle + 1;
      else { bucket = candidate; break; }
    }
    if (!bucket) continue;
    bucket.workoutCount++;
    bucket.distanceMeters += record.distanceMeters;
    bucket.activeSeconds += record.movingSeconds;
  }
  return { buckets, excludedRecordCount, calculationVersion: 1 };
}
