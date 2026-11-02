import * as FileSystem from "expo-file-system/legacy";
import * as Sharing from "expo-sharing";

import {
  createLocalGpxExport,
  LOCAL_GPX_EXPORT_LIMITATIONS,
  parseRecordedGpxStartEpochMilliseconds,
} from "../domain/gpx-export";
import type { LocalGpxExportLimitation, LocalGpxExportUnavailable } from "../domain/gpx-export";
import { redactRouteForSharing } from "../domain/route-privacy";
import type {
  CircularRoutePrivacyZone,
  RedactedRouteSegment,
  RoutePrivacyValidationIssue,
} from "../domain/route-privacy";
import type { CoordinateSample, LocalWorkout } from "../types/workout";

export type LocalGpxShareUnavailableReason =
  | LocalGpxExportUnavailable["reason"]
  | "sharing_unavailable"
  | "privacy_zones_invalid"
  | "all_points_redacted"
  | "cache_cleanup_failed";

export type LocalGpxShareOutcome =
  | {
    status: "shared";
    fileName: string;
    exportedPointCount: number;
    trackSegmentCount: number;
    limitations: readonly LocalGpxExportLimitation[];
  }
  | {
    status: "unavailable";
    reason: LocalGpxShareUnavailableReason;
    message: string;
    /** Zero when no GPX route was prepared; otherwise the route the device could have shared. */
    exportedPointCount: number;
    trackSegmentCount: number;
    limitations: readonly LocalGpxExportLimitation[];
    /** Present only when invalid privacy settings deliberately blocked an export. */
    validationIssues?: readonly RoutePrivacyValidationIssue[];
  };

const SHARING_UNAVAILABLE_MESSAGE =
  "This device cannot open a local file share sheet right now. No GPX copy was kept.";
const CACHE_CLEANUP_FAILED_MESSAGE =
  "Neuron could not confirm removal of its temporary GPX cache file. The share destination may have received a copy; close the share sheet and try again.";

type PrivacyPreparation =
  | { status: "export"; exportResult: ReturnType<typeof createLocalGpxExport> }
  | {
    status: "unavailable";
    reason: "privacy_zones_invalid" | "all_points_redacted";
    message: string;
    validationIssues?: readonly RoutePrivacyValidationIssue[];
  };

function isFiniteCoordinate(value: unknown, minimum: number, maximum: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= minimum && value <= maximum;
}

/**
 * A privacy export must not make an otherwise withheld timestamp reappear just
 * because an intervening point was redacted. This mirrors the existing GPX
 * source-order eligibility check and returns only a conservative subset.
 */
function timestampEligibleSourceIndexes(workout: LocalWorkout): ReadonlySet<number> {
  const startEpochMilliseconds = parseRecordedGpxStartEpochMilliseconds(workout.startedAt);
  const eligible = new Set<number>();
  if (startEpochMilliseconds === null || !Array.isArray(workout.samples)) return eligible;

  let previousTimestampMilliseconds: number | null = null;
  for (let sourceIndex = 0; sourceIndex < workout.samples.length; sourceIndex += 1) {
    const rawSample: unknown = workout.samples[sourceIndex];
    const sample = typeof rawSample === "object" && rawSample !== null
      ? rawSample as Partial<CoordinateSample>
      : null;
    if (sample === null ||
      !isFiniteCoordinate(sample.latitude, -90, 90) ||
      !isFiniteCoordinate(sample.longitude, -180, 180) ||
      typeof sample.elapsedSeconds !== "number" ||
      !Number.isFinite(sample.elapsedSeconds) ||
      sample.elapsedSeconds < 0) {
      continue;
    }

    const timestampMilliseconds = startEpochMilliseconds + sample.elapsedSeconds * 1_000;
    if (!Number.isFinite(timestampMilliseconds) ||
      !Number.isFinite(new Date(timestampMilliseconds).getTime()) ||
      (previousTimestampMilliseconds !== null && timestampMilliseconds < previousTimestampMilliseconds)) {
      continue;
    }
    eligible.add(sourceIndex);
    previousTimestampMilliseconds = timestampMilliseconds;
  }
  return eligible;
}

/**
 * Rebuild an export-only sample list from redaction source indexes. It never
 * makes a coordinate or GPX timestamp: every retained value comes from the
 * original local sample, while the redactor's explicit components are carried
 * into GPX using the existing recorder-break marker. An in-memory NaN only
 * suppresses source-order-ineligible times before the GPX builder sees them.
 */
function samplesForRedactedGpx(
  samples: readonly CoordinateSample[],
  segments: readonly RedactedRouteSegment[],
  timedSourceIndexes: ReadonlySet<number>,
): CoordinateSample[] {
  const redactedSamples: CoordinateSample[] = [];
  segments.forEach((segment, segmentIndex) => {
    segment.points.forEach((point, pointIndex) => {
      const source = samples[point.sourceIndex];
      const sample: CoordinateSample = {
        ...source,
        // These coordinates are verbatim redactor output for this source
        // index, not a boundary interpolation or a replacement coordinate.
        latitude: point.latitude,
        longitude: point.longitude,
      };
      if (segmentIndex > 0 && pointIndex === 0) {
        // GPX export recognises this marker and keeps independent redaction
        // components independent rather than redrawing a connector.
        sample.isGpsReacquisition = true;
      }
      if (!timedSourceIndexes.has(point.sourceIndex)) {
        // The GPX generator treats this as an unknown elapsed value and omits
        // its point time. The sentinel exists only in this export-only copy;
        // it is never persisted or emitted as a GPX coordinate/timestamp.
        sample.elapsedSeconds = Number.NaN;
      }
      redactedSamples.push(sample);
    });
  });
  return redactedSamples;
}

function prepareGpxExport(
  workout: LocalWorkout,
  privacyZones: readonly CircularRoutePrivacyZone[],
): PrivacyPreparation {
  // This is deliberately a separate path from a configured privacy export:
  // existing callers that explicitly have no zones retain the exact current
  // GPX behavior, including its existing segmentation rules.
  if (privacyZones.length === 0) {
    return { status: "export", exportResult: createLocalGpxExport(workout) };
  }

  const redaction = redactRouteForSharing(workout.samples, privacyZones);
  if (redaction.status === "blocked") {
    return {
      status: "unavailable",
      reason: "privacy_zones_invalid",
      message: "GPX export is blocked until the configured privacy zones are corrected. No GPX copy was created.",
      validationIssues: redaction.validationIssues,
    };
  }

  // A supplied set of entirely disabled zones is an explicit no-zone choice.
  // Validation above still runs, so malformed disabled settings cannot be
  // silently treated as a request to export a raw route.
  if (redaction.diagnostics.activeZoneCount === 0) {
    return { status: "export", exportResult: createLocalGpxExport(workout) };
  }

  const exportResult = createLocalGpxExport({
    ...workout,
    samples: samplesForRedactedGpx(
      workout.samples,
      redaction.segments,
      timestampEligibleSourceIndexes(workout),
    ),
  });
  if (exportResult.status === "unavailable" &&
    exportResult.reason === "no_valid_gps_points" &&
    redaction.diagnostics.redactedPointCount > 0) {
    return {
      status: "unavailable",
      reason: "all_points_redacted",
      message: "All valid recorded GPS points fall inside active privacy zones, so no GPX route was exported.",
    };
  }
  return { status: "export", exportResult };
}

/**
 * Write one explicit owner-requested export to app cache, hand it to the OS
 * share sheet, then remove Neuron's temporary cache copy. A recipient chosen
 * by the owner may retain its own copy; that is outside this app's control.
 *
 * Passing no zones (the default) deliberately retains the existing full-route
 * export behavior. Passing zones validates and redacts them before any GPX
 * content or temporary file is made.
 */
export async function shareLocalGpxExport(
  workout: LocalWorkout,
  privacyZones: readonly CircularRoutePrivacyZone[] = [],
): Promise<LocalGpxShareOutcome> {
  const preparation = prepareGpxExport(workout, privacyZones);
  if (preparation.status === "unavailable") {
    return {
      status: "unavailable",
      reason: preparation.reason,
      message: preparation.message,
      exportedPointCount: 0,
      trackSegmentCount: 0,
      limitations: LOCAL_GPX_EXPORT_LIMITATIONS,
      ...(preparation.validationIssues ? { validationIssues: preparation.validationIssues } : {}),
    };
  }

  const exportResult = preparation.exportResult;
  if (exportResult.status === "unavailable") {
    return {
      status: "unavailable",
      reason: exportResult.reason,
      message: exportResult.reason === "workout_not_completed"
        ? "Finish this local workout before creating a GPX route copy."
        : "This workout has no valid recorded GPS points to export.",
      exportedPointCount: 0,
      trackSegmentCount: 0,
      limitations: exportResult.limitations,
    };
  }

  if (!await Sharing.isAvailableAsync()) {
    return {
      status: "unavailable",
      reason: "sharing_unavailable",
      message: SHARING_UNAVAILABLE_MESSAGE,
      exportedPointCount: exportResult.exportedPointCount,
      trackSegmentCount: exportResult.trackSegmentCount,
      limitations: exportResult.limitations,
    };
  }

  const cacheDirectory = FileSystem.cacheDirectory;
  if (!cacheDirectory) {
    throw new Error("Neuron could not prepare a private temporary GPX file on this device.");
  }

  const fileUri = `${cacheDirectory}${exportResult.fileName}`;
  let primaryOperationError: unknown = null;
  let primaryOperationFailed = false;
  try {
    await FileSystem.writeAsStringAsync(fileUri, exportResult.content, {
      encoding: FileSystem.EncodingType.UTF8,
    });
    await Sharing.shareAsync(fileUri, {
      dialogTitle: "Share Neuron GPS route",
      mimeType: exportResult.mimeType,
    });
  } catch (error) {
    primaryOperationError = error;
    primaryOperationFailed = true;
  }

  // The Android share target receives an OS-mediated copy/access grant. Do
  // not keep a second raw route file in Neuron's app cache after the sheet
  // returns, whether the owner shares it, dismisses it, or the write itself
  // rejects after creating a partial file.
  let cleanupFailed = false;
  try {
    await FileSystem.deleteAsync(fileUri, { idempotent: true });
  } catch {
    cleanupFailed = true;
  }

  if (cleanupFailed) {
    // Do not report a successful private export when deletion could not be
    // confirmed. The share sheet may already have handed a copy to a chosen
    // destination, but Neuron must never claim its cache copy was removed.
    return {
      status: "unavailable",
      reason: "cache_cleanup_failed",
      message: CACHE_CLEANUP_FAILED_MESSAGE,
      exportedPointCount: exportResult.exportedPointCount,
      trackSegmentCount: exportResult.trackSegmentCount,
      limitations: exportResult.limitations,
    };
  }

  if (primaryOperationFailed) {
    throw primaryOperationError;
  }

  return {
    status: "shared",
    fileName: exportResult.fileName,
    exportedPointCount: exportResult.exportedPointCount,
    trackSegmentCount: exportResult.trackSegmentCount,
    limitations: exportResult.limitations,
  };
}
