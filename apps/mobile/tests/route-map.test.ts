import { calculateRouteMapGeometry } from "../src/domain/route-map";
import type { CoordinateSample } from "../src/types/workout";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function point(latitude: number, longitude: number, isGpsReacquisition = false): CoordinateSample {
  return { elapsedSeconds: 0, latitude, longitude, isGpsReacquisition };
}

function testNoRouteWithoutTwoValidPoints(): void {
  assert(calculateRouteMapGeometry([]) === null, "an empty route has no map");
  assert(calculateRouteMapGeometry([point(12.97, 77.59)]) === null, "one point has no map line");
  assert(
    calculateRouteMapGeometry([{ elapsedSeconds: 0 }, { elapsedSeconds: 1, latitude: 91, longitude: 0 }]) === null,
    "missing and out-of-range coordinates are ignored",
  );
}

function testReacquisitionStartsNewPolyline(): void {
  const geometry = calculateRouteMapGeometry([
    point(12.97, 77.59),
    point(12.971, 77.591),
    point(12.98, 77.6, true),
    point(12.981, 77.601),
  ]);
  assert(geometry, "a two-stroke route has geometry");
  assert(geometry.segments.length === 2, "a GPS reacquisition does not draw a false connector");
  assert(geometry.start.latitude === 12.97 && geometry.end.latitude === 12.981, "start and end are the recorded endpoints");
}

function testRegionCoversRouteWithMinimumZoom(): void {
  const geometry = calculateRouteMapGeometry([point(12.97, 77.59), point(12.9701, 77.5901)]);
  assert(geometry, "a short route has geometry");
  assert(geometry.region.latitudeDelta >= 0.004 && geometry.region.longitudeDelta >= 0.004, "a tiny route keeps a readable zoom");
  const wide = calculateRouteMapGeometry([point(12.9, 77.5), point(13.1, 77.7)]);
  assert(wide, "a wide route has geometry");
  assert(wide.region.latitudeDelta >= 0.2 && wide.region.longitudeDelta >= 0.2, "the region covers the full route");
}

function testThinningKeepsBoundariesAndEnd(): void {
  const samples: CoordinateSample[] = [];
  for (let index = 0; index < 10_000; index += 1) {
    samples.push(point(12.9 + index * 0.00001, 77.5, index === 5_001));
  }
  const geometry = calculateRouteMapGeometry(samples, 500);
  assert(geometry, "a long route has geometry");
  const drawn = geometry.segments.reduce((total, segment) => total + segment.length, 0);
  assert(drawn <= 520, `long routes are thinned (drew ${drawn})`);
  assert(geometry.segments.length === 2, "thinning never merges a reacquisition boundary");
  assert(geometry.end.latitude === samples[samples.length - 1].latitude, "the recorded end point is kept");
}

testNoRouteWithoutTwoValidPoints();
testReacquisitionStartsNewPolyline();
testRegionCoversRouteWithMinimumZoom();
testThinningKeepsBoundariesAndEnd();
console.log("4 route map geometry tests passed");
