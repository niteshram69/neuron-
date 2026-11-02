import {
  calculateLocalRouteSketchSegments,
  MAX_LOCAL_ROUTE_SKETCH_SEGMENTS,
} from "../src/domain/local-route-sketch";
import type { CoordinateSample } from "../src/types/workout";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function equal<T>(actual: T, expected: T, message: string): void {
  if (!Object.is(actual, expected)) {
    throw new Error(`${message}. Expected ${String(expected)}, received ${String(actual)}.`);
  }
}

function point(latitude: number, longitude: number, isGpsReacquisition = false): CoordinateSample {
  return { elapsedSeconds: 0, latitude, longitude, isGpsReacquisition };
}

function testReacquisitionBreaksTheSketch(): void {
  const segments = calculateLocalRouteSketchSegments([
    point(12.0, 77.0),
    point(12.001, 77.001),
    point(13.0, 78.0, true),
    point(13.001, 78.001),
  ]);
  equal(segments.length, 2, "a GPS reacquisition does not draw a false connector");
}

function testLargeTraceIsBounded(): void {
  const samples = Array.from({ length: 10_001 }, (_, index) =>
    point(12 + index / 1_000_000, 77 + index / 1_000_000),
  );
  const segments = calculateLocalRouteSketchSegments(samples);
  assert(segments.length <= MAX_LOCAL_ROUTE_SKETCH_SEGMENTS, "route preview never creates an unbounded View list");
  assert(segments.length > 0, "route preview retains a visible local shape after downsampling");
  assert(segments.every((segment) =>
    Number.isFinite(segment.left) && Number.isFinite(segment.top) &&
    Number.isFinite(segment.length) && Number.isFinite(segment.angle),
  ), "route preview rejects malformed geometry");
}

function testInvalidCoordinatesAreIgnored(): void {
  const segments = calculateLocalRouteSketchSegments([
    point(12, 77),
    { elapsedSeconds: 1, latitude: Number.NaN, longitude: 77 },
    point(12.001, 77.001),
  ]);
  equal(segments.length, 1, "invalid coordinates do not poison the local route sketch");
}

function main(): void {
  testReacquisitionBreaksTheSketch();
  testLargeTraceIsBounded();
  testInvalidCoordinatesAreIgnored();
  console.log("3 local route sketch tests passed");
}

main();
