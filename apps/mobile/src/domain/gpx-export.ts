import type { CoordinateSample, LocalWorkout } from "../types/workout";

/**
 * A local, deterministic GPX 1.1 export.  This module deliberately has no
 * filesystem, share-sheet, native, or network dependency: a future UI can
 * decide where an owner writes or shares the returned portable file.
 *
 * Only the latitude/longitude points actually recorded in the local workout
 * are exported.  It intentionally does not create elevation, heart-rate,
 * cadence, power, map, or inferred-metric data.
 */
export const LOCAL_GPX_MIME_TYPE = "application/gpx+xml" as const;
export const LOCAL_GPX_FILE_EXTENSION = ".gpx" as const;

export const LOCAL_GPX_EXPORT_LIMITATIONS = Object.freeze([
  "Exports only latitude and longitude points recorded locally by this phone.",
  "Invalid coordinates are skipped and GPS reacquisitions or skipped coordinates begin a new track segment rather than drawing a false connector.",
  "A GPX timestamp is included only when the saved workout start and that point's elapsed time are both valid; missing or invalid times are left out.",
  "No elevation, heart rate, cadence, power, map data, or inferred health metrics are added to the GPX file.",
  "The exported GPX is a portable copy. Sharing or deleting it is controlled by the owner and does not change the local workout history.",
] as const);

export type LocalGpxExportLimitation = (typeof LOCAL_GPX_EXPORT_LIMITATIONS)[number];

export type LocalGpxExportReady = {
  status: "ready";
  fileName: string;
  mimeType: typeof LOCAL_GPX_MIME_TYPE;
  content: string;
  exportedPointCount: number;
  trackSegmentCount: number;
  skippedCoordinateSampleCount: number;
  timedPointCount: number;
  untimedPointCount: number;
  limitations: readonly LocalGpxExportLimitation[];
};

export type LocalGpxExportUnavailable = {
  status: "unavailable";
  reason: "workout_not_completed" | "no_valid_gps_points";
  fileName: string;
  mimeType: typeof LOCAL_GPX_MIME_TYPE;
  limitations: readonly LocalGpxExportLimitation[];
};

export type LocalGpxExport = LocalGpxExportReady | LocalGpxExportUnavailable;

type ExportPoint = {
  latitude: number;
  longitude: number;
  time: string | null;
};

type ExportTrace = {
  segments: ExportPoint[][];
  exportedPointCount: number;
  skippedCoordinateSampleCount: number;
  timedPointCount: number;
};

type ValidStartTime = {
  epochMilliseconds: number;
  isoTimestamp: string;
};

const RECORDED_INSTANT_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(Z|[+-](\d{2}):(\d{2}))$/;

function isValidCoordinate(value: unknown, minimum: number, maximum: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= minimum && value <= maximum;
}

function validElapsedSeconds(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function daysInRecordedMonth(year: number, month: number): number {
  if (month === 2) {
    return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28;
  }
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

/**
 * Parse only a real, explicit recorded instant. Date.parse normalises values
 * such as February 30th, which would silently invent a different start time
 * for an otherwise corrupt local record. Both the ordinary and redacted GPX
 * paths use this helper so their timestamp eligibility cannot drift apart.
 */
export function parseRecordedGpxStartEpochMilliseconds(value: unknown): number | null {
  if (typeof value !== "string") return null;
  // A bare date or local-time string would make Date.parse depend on parser or
  // device timezone rules. Require the explicit instant format the recorder
  // persists, so export never guesses a timestamp.
  const match = RECORDED_INSTANT_PATTERN.exec(value);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const offsetHour = match[7] === "Z" ? 0 : Number(match[8]);
  const offsetMinute = match[7] === "Z" ? 0 : Number(match[9]);
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > daysInRecordedMonth(year, month) ||
    hour > 23 ||
    minute > 59 ||
    second > 59 ||
    offsetHour > 23 ||
    offsetMinute > 59
  ) {
    return null;
  }

  const epochMilliseconds = Date.parse(value);
  if (!Number.isFinite(epochMilliseconds)) return null;
  return Number.isFinite(new Date(epochMilliseconds).getTime()) ? epochMilliseconds : null;
}

function validStartTime(value: unknown): ValidStartTime | null {
  const epochMilliseconds = parseRecordedGpxStartEpochMilliseconds(value);
  if (epochMilliseconds === null) return null;
  const date = new Date(epochMilliseconds);
  return { epochMilliseconds, isoTimestamp: date.toISOString() };
}

function escapeXml(value: unknown): string {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** GPX decimal attributes cannot use exponential notation. */
function formatCoordinate(value: number): string {
  const rounded = Number(value.toFixed(7));
  return Object.is(rounded, -0) ? "0" : String(rounded);
}

function safeFileNameToken(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const token = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 56);
  return token || fallback;
}

function activityLabel(value: unknown): string {
  if (value === "running") return "running";
  if (value === "walking") return "walking";
  if (value === "cycling") return "cycling";
  return "workout";
}

function fileDateToken(startedAt: unknown): string {
  const start = validStartTime(startedAt);
  if (!start) return "undated";
  return start.isoTimestamp
    .replace(/[-:]/g, "")
    .replace(".000Z", "Z")
    .replace(/\.\d{3}Z$/, "Z");
}

/**
 * Produce a stable, filesystem-safe name without making a directory choice.
 * The owner-facing share/export UI can use it as the suggested local filename.
 */
export function createLocalGpxFileName(
  workout: Pick<LocalWorkout, "workoutId" | "activityType" | "startedAt">,
): string {
  const activity = safeFileNameToken(activityLabel(workout.activityType), "workout");
  const date = fileDateToken(workout.startedAt);
  const identifier = safeFileNameToken(workout.workoutId, "workout");
  return `neuron-${activity}-${date}-${identifier}${LOCAL_GPX_FILE_EXTENSION}`;
}

function timeForSample(
  start: ValidStartTime | null,
  elapsedSeconds: unknown,
  previousTimestampMilliseconds: number | null,
): { timestamp: string | null; timestampMilliseconds: number | null } {
  if (!start || !validElapsedSeconds(elapsedSeconds)) {
    return { timestamp: null, timestampMilliseconds: previousTimestampMilliseconds };
  }
  const pointTimestampMilliseconds = start.epochMilliseconds + elapsedSeconds * 1_000;
  if (!Number.isFinite(pointTimestampMilliseconds) ||
    (previousTimestampMilliseconds !== null && pointTimestampMilliseconds < previousTimestampMilliseconds)) {
    return { timestamp: null, timestampMilliseconds: previousTimestampMilliseconds };
  }
  const pointDate = new Date(pointTimestampMilliseconds);
  if (!Number.isFinite(pointDate.getTime())) {
    return { timestamp: null, timestampMilliseconds: previousTimestampMilliseconds };
  }
  return {
    timestamp: pointDate.toISOString(),
    timestampMilliseconds: pointTimestampMilliseconds,
  };
}

function finishSegment(segments: ExportPoint[][], segment: ExportPoint[]): ExportPoint[] {
  if (segment.length) segments.push(segment);
  return [];
}

function createExportTrace(samples: readonly unknown[], startedAt: unknown): ExportTrace {
  const start = validStartTime(startedAt);
  const segments: ExportPoint[][] = [];
  let currentSegment: ExportPoint[] = [];
  let skippedCoordinateSampleCount = 0;
  let timedPointCount = 0;
  let previousTimestampMilliseconds: number | null = null;

  for (const rawSample of samples) {
    const sample = typeof rawSample === "object" && rawSample !== null
      ? rawSample as Partial<CoordinateSample>
      : null;
    if (sample === null) {
      skippedCoordinateSampleCount += 1;
      currentSegment = finishSegment(segments, currentSegment);
      continue;
    }
    if (!isValidCoordinate(sample.latitude, -90, 90) || !isValidCoordinate(sample.longitude, -180, 180)) {
      skippedCoordinateSampleCount += 1;
      // Do not make a later valid point look continuously connected across an
      // invalid/missing local reading.
      currentSegment = finishSegment(segments, currentSegment);
      continue;
    }
    if (sample.isGpsReacquisition === true) {
      currentSegment = finishSegment(segments, currentSegment);
    }
    const pointTime = timeForSample(start, sample.elapsedSeconds, previousTimestampMilliseconds);
    if (pointTime.timestamp !== null) timedPointCount += 1;
    previousTimestampMilliseconds = pointTime.timestampMilliseconds;
    currentSegment.push({
      latitude: sample.latitude,
      longitude: sample.longitude,
      time: pointTime.timestamp,
    });
  }
  finishSegment(segments, currentSegment);

  return {
    segments,
    exportedPointCount: segments.reduce((count, segment) => count + segment.length, 0),
    skippedCoordinateSampleCount,
    timedPointCount,
  };
}

function gpxTrackPoint(point: ExportPoint): string {
  const lines = [
    `      <trkpt lat="${formatCoordinate(point.latitude)}" lon="${formatCoordinate(point.longitude)}">`,
  ];
  if (point.time !== null) lines.push(`        <time>${point.time}</time>`);
  lines.push("      </trkpt>");
  return lines.join("\n");
}

function gpxContent(
  workout: LocalWorkout,
  trace: ExportTrace,
): string {
  const start = validStartTime(workout.startedAt);
  const activity = activityLabel(workout.activityType);
  const workoutId = typeof workout.workoutId === "string" ? workout.workoutId : "local workout";
  const name = `Neuron ${activity} workout`;
  const description = [
    `Local Neuron GPS export for workout ${workoutId}.`,
    `Contains ${trace.exportedPointCount} recorded coordinate point${trace.exportedPointCount === 1 ? "" : "s"} in ${trace.segments.length} track segment${trace.segments.length === 1 ? "" : "s"}.`,
    "Only recorded latitude/longitude and eligible recorded timestamps are included; elevation, heart rate, and inferred metrics are omitted.",
  ].join(" ");
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<gpx version="1.1" creator="Neuron" xmlns="http://www.topografix.com/GPX/1/1">',
    "  <metadata>",
    `    <name>${escapeXml(name)}</name>`,
    `    <desc>${escapeXml(description)}</desc>`,
    ...(start ? [`    <time>${start.isoTimestamp}</time>`] : []),
    "  </metadata>",
    "  <trk>",
    `    <name>${escapeXml(name)}</name>`,
    `    <desc>${escapeXml("Recorded local GPS points only; route gaps remain separate track segments.")}</desc>`,
    `    <type>${escapeXml(activity)}</type>`,
  ];
  for (const segment of trace.segments) {
    lines.push("    <trkseg>");
    for (const point of segment) lines.push(gpxTrackPoint(point));
    lines.push("    </trkseg>");
  }
  lines.push("  </trk>", "</gpx>", "");
  return lines.join("\n");
}

/**
 * Build a local GPX file payload for a completed workout. It never writes to
 * disk or shares data itself; a caller must explicitly let the owner choose a
 * local destination or share target.
 */
export function createLocalGpxExport(workout: LocalWorkout): LocalGpxExport {
  const fileName = createLocalGpxFileName(workout);
  if (workout.status !== "completed") {
    return {
      status: "unavailable",
      reason: "workout_not_completed",
      fileName,
      mimeType: LOCAL_GPX_MIME_TYPE,
      limitations: LOCAL_GPX_EXPORT_LIMITATIONS,
    };
  }

  const trace = createExportTrace(Array.isArray(workout.samples) ? workout.samples : [], workout.startedAt);
  if (!trace.exportedPointCount) {
    return {
      status: "unavailable",
      reason: "no_valid_gps_points",
      fileName,
      mimeType: LOCAL_GPX_MIME_TYPE,
      limitations: LOCAL_GPX_EXPORT_LIMITATIONS,
    };
  }

  return {
    status: "ready",
    fileName,
    mimeType: LOCAL_GPX_MIME_TYPE,
    content: gpxContent(workout, trace),
    exportedPointCount: trace.exportedPointCount,
    trackSegmentCount: trace.segments.length,
    skippedCoordinateSampleCount: trace.skippedCoordinateSampleCount,
    timedPointCount: trace.timedPointCount,
    untimedPointCount: trace.exportedPointCount - trace.timedPointCount,
    limitations: LOCAL_GPX_EXPORT_LIMITATIONS,
  };
}
