/**
 * Pure route-redaction primitives for an explicit future share/export action.
 *
 * This module never changes the phone's canonical workout samples. A caller
 * must deliberately pass a copy of its route through `redactRouteForSharing`
 * before producing a GPX file, share preview, heatmap contribution, or remote
 * payload. The output carries independent segments; consumers must preserve
 * those segment boundaries and must never join the final point of one segment
 * to the first point of the next.
 */

const EARTH_RADIUS_METERS = 6_371_008.8;
const MINIMUM_ROUTE_PRIVACY_ZONE_RADIUS_METERS = 1;
const MAXIMUM_ROUTE_PRIVACY_ZONE_RADIUS_METERS = 50_000;
const MINIMUM_ROUTE_PRIVACY_SEGMENT_LENGTH_METERS = 1;
const MAXIMUM_ROUTE_PRIVACY_SEGMENT_LENGTH_METERS = 5_000;
const SEGMENT_GEOMETRY_SAFETY_MARGIN_METERS = 2;

/** A GPS coordinate shape shared by native, Expo, and imported route traces. */
export type RoutePrivacyPoint = {
  latitude?: number;
  longitude?: number;
  /** Begins a new trusted recorder component before this sample. */
  isGpsReacquisition?: boolean;
};

/** A validated coordinate used by the public geometry helpers. */
export type RoutePrivacyCoordinate = {
  latitude: number;
  longitude: number;
};

/**
 * A person-controlled circular area whose precise route coordinates must not
 * leave the device. `enabled` defaults to true; callers should keep IDs stable
 * so a future privacy-settings UI can edit a zone without changing its intent.
 */
export type CircularRoutePrivacyZone = {
  id: string;
  latitude: number;
  longitude: number;
  radiusMeters: number;
  enabled?: boolean;
};

/**
 * A safe public coordinate. `sourceIndex` lets an exporter recover non-route
 * metadata (for example elapsed time) from the original trace without ever
 * reusing its original latitude/longitude values.
 */
export type RedactedRoutePoint = {
  sourceIndex: number;
  latitude: number;
  longitude: number;
};

/**
 * A continuous, publishable route component. A one-point component is
 * intentional: it is safer than inventing a line across a removed point, a
 * privacy-zone boundary, a GPS reacquisition, or an untrusted sparse gap.
 */
export type RedactedRouteSegment = {
  points: readonly RedactedRoutePoint[];
};

export type RoutePrivacyOption = {
  /** Extra distance outside every zone to suppress for consumer GPS error. Defaults to 15m. */
  boundaryGuardMeters?: number;
  /**
   * A longer source-to-source jump begins a fresh public segment. Defaults to
   * 250m, which is deliberately conservative for a typical activity trace.
   */
  maximumSegmentLengthMeters?: number;
};

export const DEFAULT_ROUTE_PRIVACY_BOUNDARY_GUARD_METERS = 15;
export const DEFAULT_ROUTE_PRIVACY_MAXIMUM_SEGMENT_LENGTH_METERS = 250;

export type RoutePrivacyValidationIssueCode =
  | "zone_id"
  | "duplicate_zone_id"
  | "zone_latitude"
  | "zone_longitude"
  | "zone_radius"
  | "zone_enabled"
  | "boundary_guard"
  | "maximum_segment_length";

export type RoutePrivacyValidationIssue = {
  code: RoutePrivacyValidationIssueCode;
  /** Zone-array index when the issue belongs to a configured zone. */
  zoneIndex?: number;
};

export type RoutePrivacyRedactionDiagnostics = {
  inputPointCount: number;
  emittedPointCount: number;
  redactedPointCount: number;
  invalidPointCount: number;
  activeZoneCount: number;
  /** A safe-to-safe source edge would have crossed a redacted area. */
  privacyBoundaryBreakCount: number;
  /** The native recorder explicitly marked the new point as a GPS reacquisition. */
  gpsReacquisitionBreakCount: number;
  /** The next point was too distant to safely render as an uninterrupted line. */
  sparseGapBreakCount: number;
};

export type RoutePrivacyRedactionResult = {
  /** Invalid privacy configuration blocks publication rather than leaking a raw route. */
  status: "ready" | "blocked";
  segments: readonly RedactedRouteSegment[];
  diagnostics: RoutePrivacyRedactionDiagnostics;
  validationIssues: readonly RoutePrivacyValidationIssue[];
};

type ValidCoordinate = RoutePrivacyCoordinate;

type ResolvedRoutePrivacyOptions = {
  boundaryGuardMeters: number;
  maximumSegmentLengthMeters: number;
};

function isFiniteCoordinate(value: unknown, minimum: number, maximum: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= minimum && value <= maximum;
}

function isValidRoutePrivacyPoint(point: RoutePrivacyPoint): point is RoutePrivacyPoint & ValidCoordinate {
  return isFiniteCoordinate(point.latitude, -90, 90) && isFiniteCoordinate(point.longitude, -180, 180);
}

function degreesToRadians(value: number): number {
  return value * (Math.PI / 180);
}

/** Normalise to [-180, 180), including an antimeridian crossing. */
function longitudeDeltaDegrees(fromLongitude: number, toLongitude: number): number {
  const raw = toLongitude - fromLongitude;
  return ((raw + 540) % 360) - 180;
}

function centralAngleRadians(from: ValidCoordinate, to: ValidCoordinate): number {
  const fromLatitude = degreesToRadians(from.latitude);
  const toLatitude = degreesToRadians(to.latitude);
  const deltaLatitude = toLatitude - fromLatitude;
  const deltaLongitude = degreesToRadians(longitudeDeltaDegrees(from.longitude, to.longitude));
  const sinLatitude = Math.sin(deltaLatitude / 2);
  const sinLongitude = Math.sin(deltaLongitude / 2);
  const haversine =
    sinLatitude * sinLatitude +
    Math.cos(fromLatitude) * Math.cos(toLatitude) * sinLongitude * sinLongitude;
  return 2 * Math.atan2(Math.sqrt(Math.min(1, haversine)), Math.sqrt(Math.max(0, 1 - haversine)));
}

/** Great-circle distance, suitable for small GPS points as well as the antimeridian. */
export function routePrivacyDistanceMeters(from: RoutePrivacyCoordinate, to: RoutePrivacyCoordinate): number {
  return centralAngleRadians(from, to) * EARTH_RADIUS_METERS;
}

function initialBearingRadians(from: ValidCoordinate, to: ValidCoordinate): number {
  const fromLatitude = degreesToRadians(from.latitude);
  const toLatitude = degreesToRadians(to.latitude);
  const deltaLongitude = degreesToRadians(longitudeDeltaDegrees(from.longitude, to.longitude));
  const y = Math.sin(deltaLongitude) * Math.cos(toLatitude);
  const x =
    Math.cos(fromLatitude) * Math.sin(toLatitude) -
    Math.sin(fromLatitude) * Math.cos(toLatitude) * Math.cos(deltaLongitude);
  return Math.atan2(y, x);
}

/**
 * Distance from a point to the finite short great-circle segment joining two
 * GPS samples. The redactor caps source-edge length, so the normal short-route
 * case is used; this still avoids a planar-antimeridian mistake.
 */
function distanceToRouteSegmentMeters(
  point: ValidCoordinate,
  from: ValidCoordinate,
  to: ValidCoordinate,
): number {
  const sourceAngle = centralAngleRadians(from, to);
  if (sourceAngle < 1e-12) return routePrivacyDistanceMeters(point, from);

  const pointAngle = centralAngleRadians(from, point);
  if (pointAngle < 1e-12) return 0;

  const headingToPoint = initialBearingRadians(from, point);
  const sourceHeading = initialBearingRadians(from, to);
  const headingDelta = headingToPoint - sourceHeading;
  const crossTrackAngle = Math.asin(
    Math.max(-1, Math.min(1, Math.sin(pointAngle) * Math.sin(headingDelta))),
  );
  const alongTrackAngle = Math.atan2(
    Math.sin(pointAngle) * Math.cos(headingDelta),
    Math.cos(pointAngle),
  );

  if (alongTrackAngle >= 0 && alongTrackAngle <= sourceAngle) {
    return Math.abs(crossTrackAngle) * EARTH_RADIUS_METERS;
  }
  return Math.min(routePrivacyDistanceMeters(point, from), routePrivacyDistanceMeters(point, to));
}

function zoneIssues(zone: unknown, zoneIndex: number): RoutePrivacyValidationIssue[] {
  if (typeof zone !== "object" || zone === null || Array.isArray(zone)) {
    return [{ code: "zone_id", zoneIndex }];
  }
  const candidate = zone as Record<string, unknown>;
  const issues: RoutePrivacyValidationIssue[] = [];
  if (typeof candidate.id !== "string" || !candidate.id.trim()) issues.push({ code: "zone_id", zoneIndex });
  if (!isFiniteCoordinate(candidate.latitude, -90, 90)) issues.push({ code: "zone_latitude", zoneIndex });
  if (!isFiniteCoordinate(candidate.longitude, -180, 180)) issues.push({ code: "zone_longitude", zoneIndex });
  if (
    typeof candidate.radiusMeters !== "number" ||
    !Number.isFinite(candidate.radiusMeters) ||
    candidate.radiusMeters < MINIMUM_ROUTE_PRIVACY_ZONE_RADIUS_METERS ||
    candidate.radiusMeters > MAXIMUM_ROUTE_PRIVACY_ZONE_RADIUS_METERS
  ) {
    issues.push({ code: "zone_radius", zoneIndex });
  }
  if (candidate.enabled !== undefined && typeof candidate.enabled !== "boolean") {
    issues.push({ code: "zone_enabled", zoneIndex });
  }
  return issues;
}

function isZoneExplicitlyDisabled(zone: unknown): boolean {
  return (
    typeof zone === "object" &&
    zone !== null &&
    !Array.isArray(zone) &&
    (zone as Record<string, unknown>).enabled === false
  );
}

/**
 * Validate a complete zone set before persisting it. The export redactor also
 * calls this guard and blocks if any zone is malformed, preferring a failed
 * share over accidental disclosure of a raw route.
 */
export function validateCircularRoutePrivacyZones(
  zones: readonly unknown[],
): readonly RoutePrivacyValidationIssue[] {
  const issues: RoutePrivacyValidationIssue[] = [];
  const seenIds = new Set<string>();
  zones.forEach((zone, zoneIndex) => {
    const zoneValidation = zoneIssues(zone, zoneIndex);
    issues.push(...zoneValidation);
    if (typeof zone === "object" && zone !== null && !Array.isArray(zone)) {
      const id = (zone as Record<string, unknown>).id;
      if (typeof id === "string" && id.trim()) {
        const normalizedId = id.trim();
        if (seenIds.has(normalizedId)) issues.push({ code: "duplicate_zone_id", zoneIndex });
        seenIds.add(normalizedId);
      }
    }
  });
  return issues;
}

function resolveOptions(options: RoutePrivacyOption | undefined): {
  value?: ResolvedRoutePrivacyOptions;
  issues: RoutePrivacyValidationIssue[];
} {
  const boundaryGuardMeters = options?.boundaryGuardMeters ?? DEFAULT_ROUTE_PRIVACY_BOUNDARY_GUARD_METERS;
  const maximumSegmentLengthMeters =
    options?.maximumSegmentLengthMeters ?? DEFAULT_ROUTE_PRIVACY_MAXIMUM_SEGMENT_LENGTH_METERS;
  const issues: RoutePrivacyValidationIssue[] = [];
  if (typeof boundaryGuardMeters !== "number" || !Number.isFinite(boundaryGuardMeters) || boundaryGuardMeters < 0) {
    issues.push({ code: "boundary_guard" });
  }
  if (
    typeof maximumSegmentLengthMeters !== "number" ||
    !Number.isFinite(maximumSegmentLengthMeters) ||
    maximumSegmentLengthMeters < MINIMUM_ROUTE_PRIVACY_SEGMENT_LENGTH_METERS ||
    maximumSegmentLengthMeters > MAXIMUM_ROUTE_PRIVACY_SEGMENT_LENGTH_METERS
  ) {
    issues.push({ code: "maximum_segment_length" });
  }
  return issues.length
    ? { issues }
    : { value: { boundaryGuardMeters, maximumSegmentLengthMeters }, issues };
}

function isWithinZone(
  point: ValidCoordinate,
  zone: CircularRoutePrivacyZone,
  boundaryGuardMeters: number,
): boolean {
  return routePrivacyDistanceMeters(point, zone) <= zone.radiusMeters + boundaryGuardMeters;
}

/**
 * Test a point against a valid zone. Invalid values return false here; callers
 * that are about to share must use `redactRouteForSharing`, which blocks on
 * invalid configuration instead of treating it as a safe route.
 */
export function isRoutePointWithinCircularPrivacyZone(
  point: RoutePrivacyPoint,
  zone: CircularRoutePrivacyZone,
  boundaryGuardMeters = 0,
): boolean {
  if (
    !isValidRoutePrivacyPoint(point) ||
    zoneIssues(zone, 0).length > 0 ||
    !Number.isFinite(boundaryGuardMeters) ||
    boundaryGuardMeters < 0
  ) {
    return false;
  }
  return isWithinZone(point, zone, boundaryGuardMeters);
}

function sourceEdgeTouchesZone(
  from: ValidCoordinate,
  to: ValidCoordinate,
  zones: readonly CircularRoutePrivacyZone[],
  boundaryGuardMeters: number,
): boolean {
  return zones.some((zone) =>
    distanceToRouteSegmentMeters(zone, from, to) <=
      zone.radiusMeters + boundaryGuardMeters + SEGMENT_GEOMETRY_SAFETY_MARGIN_METERS,
  );
}

function emptyDiagnostics(inputPointCount: number, activeZoneCount: number): RoutePrivacyRedactionDiagnostics {
  return {
    inputPointCount,
    emittedPointCount: 0,
    redactedPointCount: 0,
    invalidPointCount: 0,
    activeZoneCount,
    privacyBoundaryBreakCount: 0,
    gpsReacquisitionBreakCount: 0,
    sparseGapBreakCount: 0,
  };
}

/**
 * Produce explicitly separated safe route components for an export/share
 * boundary. It removes points within an enabled zone plus its guard, and
 * starts a new component whenever a line could cross a zone, the recorder
 * reports a GPS reacquisition, an input coordinate is invalid, or the source
 * edge is too sparse. It deliberately retains singleton components so no
 * consumer can accidentally reconnect them behind this module's back.
 */
export function redactRouteForSharing(
  samples: readonly RoutePrivacyPoint[],
  zones: readonly CircularRoutePrivacyZone[],
  options?: RoutePrivacyOption,
): RoutePrivacyRedactionResult {
  const optionResolution = resolveOptions(options);
  const validationIssues = [
    ...validateCircularRoutePrivacyZones(zones),
    ...optionResolution.issues,
  ];
  const activeZoneCount = zones.filter((zone) => !isZoneExplicitlyDisabled(zone)).length;
  const blockedDiagnostics = emptyDiagnostics(samples.length, activeZoneCount);
  if (validationIssues.length) {
    return {
      status: "blocked",
      segments: [],
      diagnostics: blockedDiagnostics,
      validationIssues,
    };
  }

  const resolvedOptions = optionResolution.value;
  // Validation above guarantees a resolved value; preserve an explicit safe
  // fallback in case this module is called through untyped JavaScript.
  if (!resolvedOptions) {
    return {
      status: "blocked",
      segments: [],
      diagnostics: blockedDiagnostics,
      validationIssues: [{ code: "boundary_guard" }],
    };
  }

  const activeZones = zones.filter((zone) => zone.enabled !== false);
  const diagnostics = emptyDiagnostics(samples.length, activeZones.length);
  const segments: RedactedRouteSegment[] = [];
  let current: RedactedRoutePoint[] = [];

  const commitCurrentSegment = (): void => {
    if (!current.length) return;
    segments.push({ points: current });
    current = [];
  };

  samples.forEach((sample, sourceIndex) => {
    if (!isValidRoutePrivacyPoint(sample)) {
      diagnostics.invalidPointCount += 1;
      commitCurrentSegment();
      return;
    }

    const outputPoint: RedactedRoutePoint = {
      sourceIndex,
      latitude: sample.latitude,
      longitude: sample.longitude,
    };
    if (activeZones.some((zone) => isWithinZone(sample, zone, resolvedOptions.boundaryGuardMeters))) {
      diagnostics.redactedPointCount += 1;
      commitCurrentSegment();
      return;
    }

    const previous = current.at(-1);
    if (!previous) {
      current.push(outputPoint);
      return;
    }

    if (sample.isGpsReacquisition === true) {
      diagnostics.gpsReacquisitionBreakCount += 1;
      commitCurrentSegment();
      current.push(outputPoint);
      return;
    }

    const sourceEdgeDistance = routePrivacyDistanceMeters(previous, outputPoint);
    if (sourceEdgeDistance > resolvedOptions.maximumSegmentLengthMeters) {
      diagnostics.sparseGapBreakCount += 1;
      commitCurrentSegment();
      current.push(outputPoint);
      return;
    }

    if (sourceEdgeTouchesZone(previous, outputPoint, activeZones, resolvedOptions.boundaryGuardMeters)) {
      diagnostics.privacyBoundaryBreakCount += 1;
      commitCurrentSegment();
      current.push(outputPoint);
      return;
    }

    current.push(outputPoint);
  });
  commitCurrentSegment();
  diagnostics.emittedPointCount = segments.reduce((count, segment) => count + segment.points.length, 0);

  return {
    status: "ready",
    segments,
    diagnostics,
    validationIssues: [],
  };
}
