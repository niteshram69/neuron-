import { canonicalWatchArchive, decideWatchImport, parseWatchArchive, prepareWatchArchive, sampleWatchStream, summarizeWatchStream, watchArchiveKey, WATCH_ARCHIVE_MAX_BYTES, WATCH_ARCHIVE_MAX_SAMPLES } from "../src/domain/watch-archive";

declare const process: { env: Record<string, string | undefined> };
function assert(ok: unknown, message: string): asserts ok { if (!ok) throw new Error(message); }
const fixture = process.env.NEURON_WATCH_ARCHIVE_FIXTURE;
assert(fixture, "Shared watch archive fixture must be supplied by the test runner.");
function archive() { return parseWatchArchive(fixture!); }
function archiveV2() {
  const input = process.env.NEURON_WATCH_ARCHIVE_V2_FIXTURE;
  assert(input, "Shared v2 fixture is required.");
  const result = parseWatchArchive(input);
  assert(result.version === 2 && result.execution !== null, "v2 fixture has execution");
  return result;
}
function rejects(operation: () => unknown, label: string) {
  let rejected = false; try { operation(); } catch { rejected = true; }
  assert(rejected, label);
}
const tests: [string, () => void][] = [
  ["shared fixture retains source, nulls and backwards wall clock without inventing GPS", () => {
    const a = archive();
    assert(a.source.deviceId === "fixture-device-01", "source retained");
    assert(a.session.elevationMeters === null, "unknown preserved");
    const hr = a.streams.find((s) => s.metric === "heart_rate_bpm")!;
    assert(hr.samples[1].atMs < hr.samples[0].atMs, "wall shift retained");
    assert(!("latitude" in a.session), "no invented GPS");
  }],
  ["canonical order makes reordered object fields and streams idempotent", () => {
    const a = archive();
    const reversed = { streams: [...a.streams].reverse(), session: a.session, source: a.source, version: a.version, format: a.format };
    assert(canonicalWatchArchive(parseWatchArchive(JSON.stringify(reversed))) === canonicalWatchArchive(a), "canonical equality");
    assert(decideWatchImport(canonicalWatchArchive(a), canonicalWatchArchive(a), false) === "duplicate", "duplicate policy");
  }],
  ["source identity prevents timestamp-only activity merging", () => {
    const first = archive(); const second = archive(); second.source.deviceId = "different-watch";
    assert(watchArchiveKey(first) !== watchArchiveKey(second), "distinct source identity");
  }],
  ["conflicting content and deletion markers cannot overwrite or resurrect records", () => {
    const a = archive(); const changed = archive(); changed.session.steps = 999;
    rejects(() => decideWatchImport(canonicalWatchArchive(a), canonicalWatchArchive(changed), false), "conflict rejected");
    rejects(() => decideWatchImport(null, canonicalWatchArchive(a), true), "deleted blocked");
    assert(decideWatchImport(null, canonicalWatchArchive(a), false) === "new", "new allowed");
  }],
  ["unsupported version, metric, units, quality and extra fields fail closed", () => {
    const mutations: ((a: any) => void)[] = [a => a.version = 99, a => a.streams[0].metric = "vo2max", a => a.streams[0].unit = "meters", a => a.streams[0].samples[0].quality = "perfect", a => a.session.route = []];
    for (const mutate of mutations) { const a = archive(); mutate(a); rejects(() => parseWatchArchive(JSON.stringify(a)), "unsupported payload rejected"); }
  }],
  ["active sessions, malformed JSON, negative counters and fractional clocks rejected", () => {
    for (const mutate of [(a: any) => a.session.state = "active", (a: any) => a.session.steps = -1, (a: any) => a.session.startedAtMs = 1.25]) {
      const a = archive(); mutate(a); rejects(() => parseWatchArchive(JSON.stringify(a)), "invalid terminal summary");
    }
    rejects(() => parseWatchArchive("{"), "invalid JSON");
    rejects(() => parseWatchArchive("[".repeat(100) + "0" + "]".repeat(100)), "deep nesting rejected before JSON allocation");
    rejects(() => parseWatchArchive(fixture!.replace('"value": 100', '"value": 1e999')), "nonfinite numeric rejected");
  }],
  ["duplicate streams and repeated or reversed sensor identities are rejected", () => {
    const a = archive(); a.streams.push(a.streams[0]); rejects(() => canonicalWatchArchive(a), "duplicate metric");
    const b = archive(); const hr = b.streams.find((s) => s.metric === "heart_rate_bpm")!;
    hr.samples[1].sourceTimeMs = hr.samples[0].sourceTimeMs;
    rejects(() => canonicalWatchArchive(b), "duplicate monotonic ID");
  }],
  ["nonfinite runtime summaries cannot silently turn into null during canonicalization", () => {
    const a = archive(); a.session.distanceMeters = Number.NaN;
    rejects(() => canonicalWatchArchive(a), "NaN summary rejected");
    a.session.distanceMeters = Number.POSITIVE_INFINITY;
    rejects(() => canonicalWatchArchive(a), "infinite summary rejected");
  }],
  ["sample and byte limits reject whole archives instead of silently truncating", () => {
    const a = archive(); a.streams = [{ ...a.streams[0], samples: Array.from({ length: WATCH_ARCHIVE_MAX_SAMPLES + 1 }, (_, i) => ({ atMs: i, sourceTimeMs: i, value: 100, quality: "unclassified" as const })) }];
    rejects(() => parseWatchArchive(JSON.stringify(a)), "sample cap");
    rejects(() => parseWatchArchive(" ".repeat(WATCH_ARCHIVE_MAX_BYTES + 1)), "byte cap");
  }],
  ["sample stats expose gaps without turning absent data into time coverage", () => {
    const hr = archive().streams.find((s) => s.metric === "heart_rate_bpm")!;
    const summary = summarizeWatchStream(hr)!;
    assert(summary.sampleMean === 110 && summary.min === 100 && summary.max === 120, "sample stats");
    assert(summary.largestGapMs === 3000 && summary.count === 3, "gaps retained");
    assert(summarizeWatchStream({ ...hr, samples: [] }) === null, "empty stays unknown");
  }],
  ["v1 canonical bytes remain compatible with already imported archives", () => {
    const a = archive();
    const legacy = JSON.stringify({ format: a.format, version: 1, source: a.source, session: a.session, streams: a.streams });
    assert(canonicalWatchArchive(a) === legacy, "legacy canonical property order retained");
    const prepared = prepareWatchArchive(a);
    assert(prepared.canonical === legacy && prepared.archive.session.id === a.session.id, "single-validation storage preparation");
  }],
  ["v2 retains immutable targets, observed boundaries and unknown lap distance", () => {
    const a = archiveV2(), e = a.execution!;
    assert(e.state === "ended" && e.stageIndex === 1, "execution retained");
    assert(e.laps[0].distanceMeters === null && e.laps[1].distanceMeters === 55, "unknown lap remains unknown");
    assert(e.plan!.stages[1].durationMillis === null && e.plan!.stages[1].distanceMeters === 100, "target units retained");
    assert(e.events[0].activeMillis === 10000 && e.events[0].reason === "target", "observed stage boundary retained");
  }],
  ["identical v1 records can gain execution without replacing sensor data or resurrecting deletion", () => {
    const old = canonicalWatchArchive(archive()), next = canonicalWatchArchive(archiveV2());
    assert(decideWatchImport(old, next, false) === "enriched", "explicit import enriches matching base");
    assert(decideWatchImport(next, old, false) === "duplicate", "older archives cannot strip execution");
    rejects(() => decideWatchImport(old, next, true), "enrichment cannot bypass deletion");
    const altered = archiveV2(); altered.session.steps = 61;
    rejects(() => decideWatchImport(old, canonicalWatchArchive(altered), false), "base conflict cannot upgrade");
    const changed = archiveV2(); changed.execution!.laps[0].distanceMeters = 25;
    rejects(() => decideWatchImport(next, canonicalWatchArchive(changed), false), "execution is immutable");
  }],
  ["checkpoint state never implies a final execution and missing execution remains explicit", () => {
    const a = archiveV2(); a.execution!.state = "checkpoint";
    assert(parseWatchArchive(canonicalWatchArchive(a)).version === 2, "checkpoint accepted explicitly");
    a.execution = null;
    assert(decideWatchImport(canonicalWatchArchive(archive()), canonicalWatchArchive(a), false) === "duplicate", "empty metadata not an upgrade");
    assert(decideWatchImport(canonicalWatchArchive(a), canonicalWatchArchive(archiveV2()), false) === "enriched", "absent checkpoint can gain matching metadata");
    assert(decideWatchImport(canonicalWatchArchive(archiveV2()), canonicalWatchArchive(a), false) === "duplicate", "empty checkpoint cannot strip stored execution");
  }],
  ["execution rejects inconsistent time, stage, lap, units and activity", () => {
    const mutations: ((a: any) => void)[] = [
      a => a.execution.activeMillis = 30001,
      a => a.execution.plan.activity = "cycling",
      a => a.execution.plan.stages[0].distanceMeters = 200,
      a => a.execution.plan.stages[0].durationMillis = 0,
      a => a.execution.stageIndex = 2,
      a => a.execution.events[0].stageIndex = 1,
      a => a.execution.events[0].activeMillis = 30001,
      a => a.execution.laps[1].number = 1,
      a => a.execution.laps[1].activeMillis = 19999,
      a => a.execution.laps[1].source = "estimated",
      a => a.execution.laps[1].endDistanceMeters = -1,
      a => a.execution.autoLapDistanceMeters = 0,
      a => a.execution.route = [],
    ];
    for (const mutate of mutations) { const a = archiveV2(); mutate(a); rejects(() => canonicalWatchArchive(a), "invalid execution rejected"); }
  }],
  ["plot selection is bounded, preserves endpoints and has stable source identities", () => {
    const stream = archive().streams[0];
    stream.samples = Array.from({ length: 100000 }, (_, i) => ({ atMs: i, sourceTimeMs: i * 3, value: i % 100, quality: "unclassified" as const }));
    const points = sampleWatchStream(stream);
    assert(points.length === 80 && points[0] === stream.samples[0] && points[79] === stream.samples[99999], "bounded original points including endpoints");
    assert(new Set(points.map(p => p.sourceTimeMs)).size === 80, "no duplicate identities");
    assert(sampleWatchStream({ ...stream, samples: [] }).length === 0, "empty preview");
    rejects(() => sampleWatchStream(stream, 1), "invalid plot cap");
  }],
];
for (const [name, test] of tests) { test(); }
// Keep output concise and consistent with the existing standalone test runner.
console.log(`Watch archive: ${tests.length} tests passed.`);
