import {
  isRoutePointWithinCircularPrivacyZone,
  redactRouteForSharing,
  validateCircularRoutePrivacyZones,
  type CircularRoutePrivacyZone,
  type RoutePrivacyPoint,
} from "../src/domain/route-privacy";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function equal<T>(actual: T, expected: T, message: string): void {
  if (!Object.is(actual, expected)) {
    throw new Error(`${message}. Expected ${String(expected)}, received ${String(actual)}.`);
  }
}

function point(latitude: number, longitude: number, isGpsReacquisition = false): RoutePrivacyPoint {
  return { latitude, longitude, isGpsReacquisition };
}

function sourceIndexComponents(result: ReturnType<typeof redactRouteForSharing>): number[][] {
  return result.segments.map((segment) => segment.points.map((candidate) => candidate.sourceIndex));
}

const home: CircularRoutePrivacyZone = {
  id: "home",
  latitude: 0,
  longitude: 0,
  radiusMeters: 100,
};

function testPointsInsideAZoneAreRemovedAndNeverReconnected(): void {
  const result = redactRouteForSharing(
    [point(0, -0.003), point(0, 0), point(0, 0.003), point(0, 0.0037)],
    [home],
  );

  equal(result.status, "ready", "a valid privacy configuration is share-ready");
  equal(result.diagnostics.redactedPointCount, 1, "the point inside the privacy zone is removed");
  const components = sourceIndexComponents(result);
  equal(components.length, 2, "redaction creates separate route components");
  equal(components[0].join(","), "0", "the component before a redacted point remains separate");
  equal(components[1].join(","), "2,3", "the component after a redacted point starts fresh");
  assert(
    !components.some((component) => component.includes(0) && component.includes(2)),
    "a renderer cannot receive a line across the redacted home point",
  );
}

function testAnUnsampledZoneCrossingStillBreaksTheLine(): void {
  const result = redactRouteForSharing(
    [point(0, -0.002), point(0, 0.002)],
    [home],
    { boundaryGuardMeters: 0, maximumSegmentLengthMeters: 1_000 },
  );

  equal(result.status, "ready", "a line-crossing check is evaluated for valid points outside a zone");
  equal(result.diagnostics.redactedPointCount, 0, "neither endpoint is inside the privacy zone");
  equal(result.diagnostics.privacyBoundaryBreakCount, 1, "the direct source edge is withheld at the zone boundary");
  equal(sourceIndexComponents(result).length, 2, "outside endpoints remain in distinct components");
  assert(
    result.segments.every((segment) => segment.points.length === 1),
    "no segment is allowed to draw through an unsampled privacy zone",
  );
}

function testDefaultGuardSuppressesUncertainBoundaryPoints(): void {
  const result = redactRouteForSharing(
    [point(0, -0.003), point(0, 0.00095), point(0, 0.003)],
    [home],
  );

  equal(result.diagnostics.redactedPointCount, 1, "the default GPS guard expands the 100m privacy radius");
  assert(
    !result.segments.flatMap((segment) => segment.points).some((candidate) => candidate.sourceIndex === 1),
    "a point near the zone boundary is not exposed without an explicit smaller guard",
  );
}

function testRecorderBoundariesAndSparseJumpsArePreservedAsBreaks(): void {
  const reacquired = redactRouteForSharing(
    [point(12, 77), point(12, 77.0005), point(12, 77.001, true), point(12, 77.0015)],
    [],
  );
  equal(reacquired.diagnostics.gpsReacquisitionBreakCount, 1, "a native GPS reacquisition starts a new component");
  equal(sourceIndexComponents(reacquired).map((component) => component.join(",")).join("|"), "0,1|2,3", "reacquisition is never rendered as a connector");

  const sparse = redactRouteForSharing([point(0, 0), point(0, 0.01)], []);
  equal(sparse.diagnostics.sparseGapBreakCount, 1, "a long source jump is treated as untrusted");
  equal(sourceIndexComponents(sparse).length, 2, "an untrusted gap cannot become a route line");
}

function testMalformedInputCoordinatesAlsoCannotBridgeARoute(): void {
  const malformed = { latitude: Number.NaN, longitude: 77 } as RoutePrivacyPoint;
  const result = redactRouteForSharing([point(12, 77), malformed, point(12, 77.0005)], []);
  equal(result.diagnostics.invalidPointCount, 1, "malformed coordinates are withheld");
  equal(sourceIndexComponents(result).map((component) => component.join(",")).join("|"), "0|2", "invalid data forms a hard route break");
}

function testInvalidPrivacyConfigurationBlocksPublication(): void {
  const invalid = { ...home, radiusMeters: -5 } as CircularRoutePrivacyZone;
  const result = redactRouteForSharing([point(0, -0.002), point(0, 0.002)], [invalid]);
  equal(result.status, "blocked", "invalid privacy settings fail closed instead of exposing a raw route");
  equal(result.segments.length, 0, "a blocked share result contains no route coordinates");
  assert(
    result.validationIssues.some((issue) => issue.code === "zone_radius"),
    "the caller receives a precise repairable privacy validation issue",
  );

  const duplicated = validateCircularRoutePrivacyZones([home, { ...home }]);
  assert(duplicated.some((issue) => issue.code === "duplicate_zone_id"), "zone IDs must remain unambiguous");
}

function testAntimeridianContainmentIsCorrect(): void {
  const datelineZone: CircularRoutePrivacyZone = {
    id: "dateline-home",
    latitude: 0,
    longitude: 179.9998,
    radiusMeters: 100,
  };
  assert(
    isRoutePointWithinCircularPrivacyZone(point(0, -179.9998), datelineZone),
    "a circular zone remains protective across the antimeridian",
  );
}

function testAntimeridianZoneCrossingAlsoBreaksTheLine(): void {
  const datelineZone: CircularRoutePrivacyZone = {
    id: "dateline-crossing",
    latitude: 0,
    longitude: 179.9998,
    radiusMeters: 60,
  };
  const result = redactRouteForSharing(
    [point(0, 179.998), point(0, -179.998)],
    [datelineZone],
    { boundaryGuardMeters: 0, maximumSegmentLengthMeters: 1_000 },
  );

  equal(result.status, "ready", "a valid antimeridian privacy zone is share-ready");
  equal(result.diagnostics.redactedPointCount, 0, "the two recorded endpoints remain outside the zone");
  equal(result.diagnostics.privacyBoundaryBreakCount, 1, "the short dateline route edge cannot cross a hidden zone");
  equal(sourceIndexComponents(result).map((component) => component.join(",")).join("|"), "0|1", "no connector crosses the dateline privacy circle");
}

function main(): void {
  testPointsInsideAZoneAreRemovedAndNeverReconnected();
  testAnUnsampledZoneCrossingStillBreaksTheLine();
  testDefaultGuardSuppressesUncertainBoundaryPoints();
  testRecorderBoundariesAndSparseJumpsArePreservedAsBreaks();
  testMalformedInputCoordinatesAlsoCannotBridgeARoute();
  testInvalidPrivacyConfigurationBlocksPublication();
  testAntimeridianContainmentIsCorrect();
  testAntimeridianZoneCrossingAlsoBreaksTheLine();
  console.log("8 route privacy tests passed");
}

main();
