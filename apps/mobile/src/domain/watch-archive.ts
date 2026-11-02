/** A bounded, source-preserving file interchange. It never creates a phone GPS workout. */
export const WATCH_ARCHIVE_MAX_BYTES = 16 * 1024 * 1024;
export const WATCH_ARCHIVE_MAX_SAMPLES = 100_000;
export const WATCH_METRIC_UNITS = {
  heart_rate_bpm: "bpm",
  cadence_spm: "steps/min",
  speed_mps: "m/s",
  stride_length_meters: "m",
  ground_contact_millis: "ms",
  vertical_oscillation_meters: "m",
  vertical_ratio: "ratio",
} as const;
export type WatchMetric = keyof typeof WATCH_METRIC_UNITS;
export type WatchArchiveSample = { atMs: number; sourceTimeMs: number; value: number; quality: "unclassified" };
export type WatchArchiveStream = { metric: WatchMetric; unit: string; samples: WatchArchiveSample[] };
export type WatchArchiveStage = { label: string; durationMillis: number | null; distanceMeters: number | null };
export type WatchArchiveExecution = {
  version: 1; state: "ended" | "checkpoint"; activeMillis: number; distanceMeters: number | null;
  stageIndex: number; autoLapDistanceMeters: number | null;
  plan: { revisionId: string; activity: "running" | "walking" | "cycling"; stages: WatchArchiveStage[] } | null;
  laps: { number: number; source: "manual" | "auto_distance"; activeMillis: number; distanceMeters: number | null; endActiveMillis: number; endDistanceMeters: number | null }[];
  events: { stageIndex: number; reason: "target" | "manual_skip"; activeMillis: number; distanceMeters: number | null }[];
};
type WatchArchiveBase = {
  format: "neuron.watch-archive";
  source: { deviceId: string; platform: "wear-os"; appId: string };
  session: {
    id: string; activity: "running" | "walking" | "cycling";
    state: "completed" | "interrupted" | "error";
    startedAtMs: number; endedAtMs: number; activeMillis: number;
    distanceMeters: number | null; steps: number | null;
    caloriesKcal: number | null; elevationMeters: number | null; gpsEnabled: boolean;
  };
  streams: WatchArchiveStream[];
};
export type WatchArchive = WatchArchiveBase & (
  { version: 1; execution?: never } | { version: 2; execution: WatchArchiveExecution | null }
);

function requireValue(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(`Invalid watch archive: ${message}`);
}
function object(value: unknown, keys: readonly string[], path: string): Record<string, unknown> {
  requireValue(value !== null && typeof value === "object" && !Array.isArray(value), `${path} must be an object.`);
  const result = value as Record<string, unknown>;
  requireValue(Object.keys(result).length === keys.length && keys.every((key) => Object.hasOwn(result, key)), `${path} has missing or unsupported fields.`);
  return result;
}
function identifier(value: unknown, path: string): string {
  requireValue(typeof value === "string" && /^[A-Za-z0-9._:-]{1,128}$/.test(value), `${path} must be a stable identifier.`);
  return value;
}
function number(value: unknown, path: string, integer = false, max = Number.MAX_SAFE_INTEGER): number {
  requireValue(typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= max && (!integer || Number.isSafeInteger(value)), `${path} must be a finite nonnegative ${integer ? "integer" : "number"}.`);
  return value;
}
function nullableNumber(value: unknown, path: string, integer = false): number | null {
  return value === null ? null : number(value, path, integer);
}
function boundedText(value: unknown, path: string, limit: number): string {
  requireValue(typeof value === "string" && value.trim().length > 0 && value.length <= limit, `${path} needs 1–${limit} characters.`);
  return value;
}
function parseExecution(input: unknown, session: WatchArchiveBase["session"]): WatchArchiveExecution | null {
  if (input === null) return null;
  const e = object(input, ["version", "state", "activeMillis", "distanceMeters", "stageIndex", "autoLapDistanceMeters", "plan", "laps", "events"], "execution");
  requireValue(e.version === 1 && (e.state === "ended" || e.state === "checkpoint"), "unsupported execution state/version.");
  const activeMillis = number(e.activeMillis, "execution activeMillis", true, session.activeMillis);
  let plan: WatchArchiveExecution["plan"] = null;
  if (e.plan !== null) {
    const p = object(e.plan, ["revisionId", "activity", "stages"], "plan");
    requireValue(p.activity === session.activity, "plan activity does not match the workout.");
    requireValue(Array.isArray(p.stages) && p.stages.length >= 1 && p.stages.length <= 128, "plan needs 1–128 stages.");
    const stages = p.stages.map((inputStage): WatchArchiveStage => {
      const stage = object(inputStage, ["label", "durationMillis", "distanceMeters"], "stage");
      const durationMillis = nullableNumber(stage.durationMillis, "stage duration", true);
      const distanceMeters = nullableNumber(stage.distanceMeters, "stage distance");
      requireValue((durationMillis === null) !== (distanceMeters === null), "stage needs one time or distance target.");
      requireValue(durationMillis === null || (durationMillis >= 1000 && durationMillis <= 21_600_000), "stage duration is out of bounds.");
      requireValue(distanceMeters === null || (distanceMeters >= 1 && distanceMeters <= 100_000), "stage distance is out of bounds.");
      return { label: boundedText(stage.label, "stage label", 64), durationMillis, distanceMeters };
    });
    requireValue(stages.reduce((sum, stage) => sum + (stage.durationMillis ?? 0), 0) <= 86_400_000, "timed stages exceed 24 hours.");
    plan = { revisionId: boundedText(p.revisionId, "plan revision", 100), activity: session.activity, stages };
  }
  const stageIndex = number(e.stageIndex, "stage index", true, plan?.stages.length ?? 0);
  const autoLapDistanceMeters = nullableNumber(e.autoLapDistanceMeters, "auto-lap distance");
  requireValue(autoLapDistanceMeters === null || (autoLapDistanceMeters >= 1 && autoLapDistanceMeters <= 100_000), "auto-lap distance is out of bounds.");
  requireValue(Array.isArray(e.laps) && e.laps.length <= 1000, "too many laps.");
  let lastLapTime = 0;
  const laps = e.laps.map((inputLap, index): WatchArchiveExecution["laps"][number] => {
    const lap = object(inputLap, ["number", "source", "activeMillis", "distanceMeters", "endActiveMillis", "endDistanceMeters"], "lap");
    requireValue(lap.number === index + 1 && (lap.source === "manual" || lap.source === "auto_distance"), "invalid lap order/source.");
    const endActiveMillis = number(lap.endActiveMillis, "lap end", true, activeMillis);
    const lapMillis = number(lap.activeMillis, "lap duration", true);
    requireValue(endActiveMillis > lastLapTime && lapMillis === endActiveMillis - lastLapTime, "lap timing is inconsistent.");
    lastLapTime = endActiveMillis;
    return { number: index + 1, source: lap.source, activeMillis: lapMillis, distanceMeters: nullableNumber(lap.distanceMeters, "lap distance"), endActiveMillis, endDistanceMeters: nullableNumber(lap.endDistanceMeters, "lap end distance") };
  });
  requireValue(Array.isArray(e.events) && e.events.length === stageIndex, "stage event count does not match the checkpoint.");
  let lastEventTime = 0;
  const events = e.events.map((inputEvent, index): WatchArchiveExecution["events"][number] => {
    const event = object(inputEvent, ["stageIndex", "reason", "activeMillis", "distanceMeters"], "stage event");
    requireValue(event.stageIndex === index && (event.reason === "target" || event.reason === "manual_skip"), "invalid stage event order/reason.");
    const time = number(event.activeMillis, "stage event time", true, activeMillis);
    requireValue(time >= lastEventTime, "stage event time regressed."); lastEventTime = time;
    return { stageIndex: index, reason: event.reason, activeMillis: time, distanceMeters: nullableNumber(event.distanceMeters, "stage event distance") };
  });
  return { version: 1, state: e.state, activeMillis, distanceMeters: nullableNumber(e.distanceMeters, "execution distance"), stageIndex, autoLapDistanceMeters, plan, laps, events };
}
function utf8Length(text: string): number {
  let length = 0;
  for (const character of text) {
    const code = character.codePointAt(0)!;
    length += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
    if (length > WATCH_ARCHIVE_MAX_BYTES) return length;
  }
  return length;
}
function requireBoundedNesting(text: string) {
  let depth = 0, quoted = false, escaped = false;
  for (const character of text) {
    if (quoted) {
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === '"') quoted = false;
    } else if (character === '"') quoted = true;
    else if (character === "{" || character === "[") {
      depth += 1;
      requireValue(depth <= 12, "document nesting exceeds the supported archive structure.");
    } else if (character === "}" || character === "]") depth -= 1;
  }
}

export function parseWatchArchive(text: string): WatchArchive {
  requireValue(typeof text === "string" && text.length <= WATCH_ARCHIVE_MAX_BYTES && utf8Length(text) <= WATCH_ARCHIVE_MAX_BYTES, "file exceeds 16 MiB.");
  requireBoundedNesting(text);
  let decoded: unknown;
  try { decoded = JSON.parse(text); } catch { throw new Error("Invalid watch archive: file is not JSON."); }
  const hasExecution = decoded !== null && typeof decoded === "object" && (decoded as Record<string, unknown>).version === 2;
  const root = object(decoded, ["format", "version", "source", "session", "streams", ...(hasExecution ? ["execution"] : [])], "archive");
  requireValue(root.format === "neuron.watch-archive" && (root.version === 1 || root.version === 2), "unsupported format/version.");
  const source = object(root.source, ["deviceId", "platform", "appId"], "source");
  requireValue(source.platform === "wear-os", "source platform is unsupported.");
  const s = object(root.session, ["id", "activity", "state", "startedAtMs", "endedAtMs", "activeMillis", "distanceMeters", "steps", "caloriesKcal", "elevationMeters", "gpsEnabled"], "session");
  requireValue(s.activity === "running" || s.activity === "walking" || s.activity === "cycling", "activity is unsupported.");
  requireValue(s.state === "completed" || s.state === "interrupted" || s.state === "error", "only ended sessions can be imported.");
  requireValue(typeof s.gpsEnabled === "boolean", "gpsEnabled must be a boolean.");
  requireValue(Array.isArray(root.streams) && root.streams.length <= Object.keys(WATCH_METRIC_UNITS).length, "streams are missing or exceed the supported limit.");
  const seen = new Set<string>();
  let sampleCount = 0;
  const streams = root.streams.map((input, index): WatchArchiveStream => {
    const stream = object(input, ["metric", "unit", "samples"], `stream ${index}`);
    requireValue(typeof stream.metric === "string" && Object.hasOwn(WATCH_METRIC_UNITS, stream.metric), "unknown metric.");
    const metric = stream.metric as WatchMetric;
    requireValue(!seen.has(metric), "duplicate metric stream.");
    seen.add(metric);
    requireValue(stream.unit === WATCH_METRIC_UNITS[metric], `incorrect unit for ${metric}.`);
    requireValue(Array.isArray(stream.samples), "samples must be an array.");
    sampleCount += stream.samples.length;
    requireValue(sampleCount <= WATCH_ARCHIVE_MAX_SAMPLES, "more than 100,000 samples; a partial archive is not accepted.");
    let previous = -1;
    const samples = stream.samples.map((inputSample): WatchArchiveSample => {
      const sample = object(inputSample, ["atMs", "sourceTimeMs", "value", "quality"], "sample");
      const sourceTimeMs = number(sample.sourceTimeMs, "sourceTimeMs", true);
      requireValue(sourceTimeMs > previous, "sample identities must increase within each stream.");
      previous = sourceTimeMs;
      requireValue(sample.quality === "unclassified", "unsupported quality classification.");
      return {
        atMs: number(sample.atMs, "atMs", true, 8_640_000_000_000_000), sourceTimeMs,
        value: number(sample.value, "sample value"), quality: "unclassified",
      };
    });
    return { metric, unit: WATCH_METRIC_UNITS[metric], samples };
  }).sort((a, b) => a.metric.localeCompare(b.metric));
  const base: WatchArchiveBase = {
    format: "neuron.watch-archive",
    source: { deviceId: identifier(source.deviceId, "deviceId"), platform: "wear-os", appId: identifier(source.appId, "appId") },
    session: {
      id: identifier(s.id, "session id"), activity: s.activity, state: s.state,
      startedAtMs: number(s.startedAtMs, "startedAtMs", true, 8_640_000_000_000_000),
      endedAtMs: number(s.endedAtMs, "endedAtMs", true, 8_640_000_000_000_000),
      activeMillis: number(s.activeMillis, "activeMillis", true),
      distanceMeters: nullableNumber(s.distanceMeters, "distanceMeters"), steps: nullableNumber(s.steps, "steps", true),
      caloriesKcal: nullableNumber(s.caloriesKcal, "caloriesKcal"), elevationMeters: nullableNumber(s.elevationMeters, "elevationMeters"), gpsEnabled: s.gpsEnabled,
    }, streams,
  };
  // Keep v1 property order stable: existing installs already store these canonical bytes.
  return root.version === 1
    ? { format: base.format, version: 1, source: base.source, session: base.session, streams: base.streams }
    : { format: base.format, version: 2, source: base.source, session: base.session, streams: base.streams, execution: parseExecution(root.execution, base.session) };
}

export function canonicalWatchArchive(archive: WatchArchive): string {
  return prepareWatchArchive(archive).canonical;
}
/** Validate once and reuse both the checked object and canonical bytes at the storage boundary. */
export function prepareWatchArchive(archive: WatchArchive): { archive: WatchArchive; canonical: string } {
  const encoded = JSON.stringify(archive, (_key, value: unknown) => {
    if (typeof value === "number" && !Number.isFinite(value)) throw new Error("Invalid watch archive: nonfinite numbers cannot be converted to unknown values.");
    return value;
  });
  const checked = parseWatchArchive(encoded);
  return { archive: checked, canonical: JSON.stringify(checked) };
}
export function watchArchiveKey(archive: WatchArchive): string {
  // JSON encoding avoids ambiguous concatenation of arbitrary source identifiers.
  return JSON.stringify([archive.source.platform, archive.source.appId, archive.source.deviceId, archive.session.id]);
}
export type WatchImportDisposition = "new" | "duplicate" | "enriched";
export function decideWatchImport(existingCanonical: string | null, incomingCanonical: string, deleted: boolean): WatchImportDisposition {
  if (deleted) throw new Error("This imported activity was deleted on this phone. Its deletion marker prevents re-import.");
  if (existingCanonical === null) return "new";
  if (existingCanonical === incomingCanonical) return "duplicate";
  const existing = parseWatchArchive(existingCanonical), incoming = parseWatchArchive(incomingCanonical);
  const base = (archive: WatchArchive) => {
    const { version: _version, execution: _execution, ...rest } = archive;
    return JSON.stringify(rest);
  };
  if (base(existing) === base(incoming)) {
    if (incoming.version === 2 && (existing.version === 1 || existing.execution === null)) return incoming.execution === null ? "duplicate" : "enriched";
    if (existing.version === 2 && incoming.version === 1) return "duplicate";
    if (existing.version === 2 && incoming.version === 2 && incoming.execution === null) return "duplicate";
  }
  throw new Error("A different archive already uses this source and session ID. The existing activity was kept unchanged.");
}

export function summarizeWatchStream(stream: WatchArchiveStream) {
  if (stream.samples.length === 0) return null;
  let min = Infinity, max = -Infinity, mean = 0, largestGapMs = 0;
  stream.samples.forEach((sample, index) => {
    min = Math.min(min, sample.value); max = Math.max(max, sample.value);
    mean += (sample.value - mean) / (index + 1);
    if (index > 0) largestGapMs = Math.max(largestGapMs, sample.sourceTimeMs - stream.samples[index - 1].sourceTimeMs);
  });
  return { min, max, sampleMean: mean, count: stream.samples.length, largestGapMs };
}

/** O(limit) preview selection; source timestamps and endpoints remain unchanged. */
export function sampleWatchStream(stream: WatchArchiveStream, limit = 80): WatchArchiveSample[] {
  requireValue(Number.isInteger(limit) && limit >= 2 && limit <= 200, "plot limit must be 2–200.");
  const count = Math.min(limit, stream.samples.length);
  if (count <= 1) return stream.samples.slice();
  return Array.from({ length: count }, (_, index) => stream.samples[Math.floor(index * (stream.samples.length - 1) / (count - 1))]);
}
