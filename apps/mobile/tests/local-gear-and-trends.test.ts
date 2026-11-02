import { gearSupportsActivity, normalizeGearDraft, parsePriorDistanceKm } from "../src/domain/local-gear";
import { buildCalendarTrends } from "../src/domain/calendar-trends";
import type { LocalWorkoutSummary } from "../src/types/workout";

function equal(actual: unknown, expected: unknown) { if (!Object.is(actual, expected)) throw new Error(`Expected ${String(expected)}, got ${String(actual)}`); }
function throws(fn: () => unknown) { try { fn(); } catch { return; } throw new Error("Expected rejection"); }
function record(id: string, startedAt: string, overrides: Partial<LocalWorkoutSummary> = {}): LocalWorkoutSummary {
  return { workoutId: id, batchId: `batch-${id}`, source: "mobile", activityType: "running", trackingMode: "native", startedAt,
    status: "completed", durationSeconds: 600, movingSeconds: 600, distanceMeters: 1_000, pausedDurationSeconds: 0, nativeLastSequence: 0, syncStatus: "pending", ...overrides };
}
const tests: Array<[string, () => void]> = [
  ["gear metadata and reported prior distance are explicit and bounded", () => {
    const gear = normalizeGearDraft({ id: "shoes-1", name: "  ASICS   road shoes  ", kind: "footwear", priorDistanceMeters: 12_500 });
    equal(gear.name, "ASICS road shoes"); equal(gear.priorDistanceMeters, 12_500);
    equal(parsePriorDistanceKm("12,345"), 12_345); equal(parsePriorDistanceKm(""), 0);
    for (const text of ["-1", "1e3", "2.1234", "Infinity", "1,000.3", "1000001"]) throws(() => parsePriorDistanceKm(text));
    for (const priorDistanceMeters of [-1, NaN, Infinity]) throws(() => normalizeGearDraft({ ...gear, priorDistanceMeters }));
    throws(() => normalizeGearDraft({ ...gear, name: "bad\nname" }));
  }],
  ["gear compatibility never calls walking cadence cycling use", () => {
    equal(gearSupportsActivity("footwear", "running"), true); equal(gearSupportsActivity("footwear", "walking"), true);
    equal(gearSupportsActivity("footwear", "cycling"), false); equal(gearSupportsActivity("bicycle", "cycling"), true);
    equal(gearSupportsActivity("bicycle", "running"), false);
  }],
  ["calendar months handle year boundaries and future sessions", () => {
    const result = buildCalendarTrends([
      record("a", "2025-12-31T23:59:59Z"), record("b", "2026-01-01T00:00:00Z"),
      record("future", "2026-01-20T00:00:00Z"), record("old", "2025-07-31T00:00:00Z"),
    ], "month", "running", Date.parse("2026-01-15T00:00:00Z"), 0);
    equal(result.buckets.length, 6); equal(result.buckets[0].key, "2025-08");
    equal(result.buckets[4].key, "2025-12"); equal(result.buckets[4].workoutCount, 1);
    equal(result.buckets[5].workoutCount, 1); equal(result.excludedRecordCount, 1);
  }],
  ["Monday weeks and India boundary use device-calendar dates", () => {
    const result = buildCalendarTrends([
      record("sunday", "2026-03-01T18:29:59Z"), record("monday", "2026-03-01T18:30:00Z"),
    ], "week", "running", Date.parse("2026-03-02T05:00:00Z"), 330);
    equal(result.buckets[11].key, "2026-03-02"); equal(result.buckets[11].workoutCount, 1);
    equal(result.buckets[10].key, "2026-02-23"); equal(result.buckets[10].workoutCount, 1);
  }],
  ["leap day is retained in the actual calendar month", () => {
    const result = buildCalendarTrends([record("leap", "2024-02-29T12:00:00Z")], "month", "running", Date.parse("2024-03-10T00:00:00Z"), 0);
    const february = result.buckets.find((b) => b.key === "2024-02")!;
    equal((february.endsAtMs - february.startsAtMs) / 86_400_000, 29); equal(february.workoutCount, 1);
  }],
  ["identical repeats count once; conflicting identities count neither", () => {
    const first = record("same", "2026-03-01T12:00:00Z");
    const conflict = record("conflict", "2026-03-01T12:00:00Z");
    const result = buildCalendarTrends([first, { ...first }, conflict, { ...conflict, distanceMeters: 2_000 }], "month", "running", Date.parse("2026-03-10T00:00:00Z"), 0);
    equal(result.buckets[5].workoutCount, 1); equal(result.buckets[5].distanceMeters, 1_000);
  }],
  ["incomplete, malformed and non-phone records never enter trends", () => {
    const start = "2026-03-01T12:00:00Z";
    const result = buildCalendarTrends([
      record("ok", start), record("paused", start, { status: "paused" }), record("negative", start, { distanceMeters: -1 }),
      record("nan", start, { movingSeconds: NaN }), record("watch", start, { source: "wear-os" as "mobile" }), record("date", "not-a-date"),
    ], "month", "running", Date.parse("2026-03-10T00:00:00Z"), 0);
    equal(result.buckets[5].workoutCount, 1); equal(result.buckets[5].activeSeconds, 600); equal(result.excludedRecordCount, 5);
  }],
  ["activity selection and deletion recalculate totals without prior gear use", () => {
    const start = "2026-03-01T12:00:00Z"; const now = Date.parse("2026-03-10T00:00:00Z");
    const run = record("run", start); const ride = record("ride", start, { activityType: "cycling", distanceMeters: 10_000 });
    equal(buildCalendarTrends([run, ride], "month", "running", now, 0).buckets[5].distanceMeters, 1_000);
    equal(buildCalendarTrends([ride], "month", "running", now, 0).buckets[5].distanceMeters, 0);
    equal(buildCalendarTrends([run, ride], "month", "cycling", now, 0).buckets[5].distanceMeters, 10_000);
  }],
  ["empty history returns fixed bounded zero buckets", () => {
    const result = buildCalendarTrends([], "week", "running", Date.parse("2026-03-10T00:00:00Z"), 0);
    equal(result.buckets.length, 12); equal(result.buckets.every((b) => b.workoutCount === 0 && b.distanceMeters === 0), true);
    throws(() => buildCalendarTrends([], "month", "running", NaN));
    throws(() => buildCalendarTrends([], "month", "running", Date.now(), 900));
  }],
];
for (const [name, test] of tests) { test(); console.log(`PASS ${name}`); }
console.log(`${tests.length} local gear/calendar trend tests passed`);
