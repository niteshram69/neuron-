import type { CoordinateSample } from "../types/workout";

/**
 * A deliberately small, bounded geometry for the local route sketch. This is
 * not a map or an exported route: it is just enough line data for a session
 * card. Keeping the output bounded protects scrolling performance for long
 * GPS recordings and large local histories.
 */
export type LocalRouteSketchSegment = {
  left: number;
  top: number;
  length: number;
  angle: number;
};

export const MAX_LOCAL_ROUTE_SKETCH_SEGMENTS = 120;

type ValidRoutePoint = {
  latitude: number;
  longitude: number;
  isGpsReacquisition: boolean;
};

function validCoordinate(value: unknown, minimum: number, maximum: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= minimum && value <= maximum;
}

function usableRoutePoints(samples: readonly CoordinateSample[]): ValidRoutePoint[] {
  const route: ValidRoutePoint[] = [];
  for (const sample of samples) {
    if (!validCoordinate(sample.latitude, -90, 90) || !validCoordinate(sample.longitude, -180, 180)) continue;
    route.push({
      latitude: sample.latitude,
      longitude: sample.longitude,
      isGpsReacquisition: sample.isGpsReacquisition === true,
    });
  }
  return route;
}

/** A reacquisition begins a separate trusted stroke, never a connector. */
function splitTrustedRouteComponents(route: readonly ValidRoutePoint[]): ValidRoutePoint[][] {
  const components: ValidRoutePoint[][] = [];
  let component: ValidRoutePoint[] = [];
  for (const point of route) {
    if (point.isGpsReacquisition && component.length) {
      components.push(component);
      component = [];
    }
    component.push(point);
  }
  if (component.length) components.push(component);
  return components.filter((candidate) => candidate.length >= 2);
}

function evenlyBoundedComponents(
  components: readonly ValidRoutePoint[][],
  limit: number,
): ValidRoutePoint[][] {
  if (components.length <= limit) return [...components];
  const selected: ValidRoutePoint[][] = [];
  for (let index = 0; index < limit; index += 1) {
    selected.push(components[Math.floor((index * components.length) / limit)]);
  }
  return selected;
}

function allocateSegmentBudgets(
  components: readonly ValidRoutePoint[][],
  limit: number,
): number[] {
  const sourceSegments = components.map((component) => component.length - 1);
  const total = sourceSegments.reduce((sum, count) => sum + count, 0);
  const budgets = sourceSegments.map((count) => Math.max(1, Math.min(count, Math.floor((count / total) * limit))));
  let used = budgets.reduce((sum, count) => sum + count, 0);
  while (used < limit) {
    let candidate = -1;
    for (let index = 0; index < budgets.length; index += 1) {
      if (budgets[index] < sourceSegments[index] &&
        (candidate < 0 || sourceSegments[index] - budgets[index] > sourceSegments[candidate] - budgets[candidate])) {
        candidate = index;
      }
    }
    if (candidate < 0) break;
    budgets[candidate] += 1;
    used += 1;
  }
  while (used > limit) {
    let candidate = -1;
    for (let index = 0; index < budgets.length; index += 1) {
      if (budgets[index] > 1 && (candidate < 0 || budgets[index] > budgets[candidate])) candidate = index;
    }
    if (candidate < 0) break;
    budgets[candidate] -= 1;
    used -= 1;
  }
  return budgets;
}

function selectedIndices(pointCount: number, segmentBudget: number): number[] {
  const sourceSegmentCount = pointCount - 1;
  const stride = Math.max(1, Math.ceil(sourceSegmentCount / segmentBudget));
  const selected = [0];
  for (let index = stride; index < pointCount - 1; index += stride) selected.push(index);
  if (selected.at(-1) !== pointCount - 1) selected.push(pointCount - 1);
  return selected;
}

/**
 * Draw a scaled, local-only route shape using no more than [maximumSegments]
 * native Views. A reacquisition is an explicit visual break even when points
 * on either side are downsampled, so the sketch never invents a long GPS
 * connector the recorder rejected.
 */
export function calculateLocalRouteSketchSegments(
  samples: readonly CoordinateSample[],
  width = 94,
  height = 58,
  maximumSegments = MAX_LOCAL_ROUTE_SKETCH_SEGMENTS,
): LocalRouteSketchSegment[] {
  const route = usableRoutePoints(samples);
  if (route.length < 2 || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return [];

  // A small preview cannot usefully render more sub-pixel lines than its
  // diagonal. This is below the public cap and keeps each retained stroke
  // visible, even on the compact session card.
  const visualSegmentLimit = Math.min(
    Math.max(1, Math.floor(maximumSegments)),
    Math.max(8, Math.floor(Math.hypot(width, height) * 0.75)),
  );
  const components = evenlyBoundedComponents(splitTrustedRouteComponents(route), visualSegmentLimit);
  if (!components.length) return [];
  const budgets = allocateSegmentBudgets(components, visualSegmentLimit);
  const columns = Math.max(1, Math.ceil(Math.sqrt((components.length * width) / height)));
  const rows = Math.ceil(components.length / columns);
  const outerPadding = Math.min(4, width / 8, height / 8);
  const cellWidth = (width - outerPadding * 2) / columns;
  const cellHeight = (height - outerPadding * 2) / rows;
  const innerPadding = Math.min(3, cellWidth / 4, cellHeight / 4);
  const segments: LocalRouteSketchSegment[] = [];

  components.forEach((component, componentIndex) => {
    let minLatitude = component[0].latitude;
    let maxLatitude = component[0].latitude;
    let minLongitude = component[0].longitude;
    let maxLongitude = component[0].longitude;
    for (const point of component.slice(1)) {
      minLatitude = Math.min(minLatitude, point.latitude);
      maxLatitude = Math.max(maxLatitude, point.latitude);
      minLongitude = Math.min(minLongitude, point.longitude);
      maxLongitude = Math.max(maxLongitude, point.longitude);
    }
    const latitudeSpan = Math.max(maxLatitude - minLatitude, 0.00001);
    const longitudeSpan = Math.max(maxLongitude - minLongitude, 0.00001);
    const column = componentIndex % columns;
    const row = Math.floor(componentIndex / columns);
    const cellLeft = outerPadding + column * cellWidth;
    const cellTop = outerPadding + row * cellHeight;
    const pointAt = (point: ValidRoutePoint) => ({
      x: cellLeft + innerPadding + ((point.longitude - minLongitude) / longitudeSpan) * (cellWidth - innerPadding * 2),
      y: cellTop + cellHeight - innerPadding - ((point.latitude - minLatitude) / latitudeSpan) * (cellHeight - innerPadding * 2),
    });

    const indices = selectedIndices(component.length, budgets[componentIndex]);
    for (let selected = 1; selected < indices.length; selected += 1) {
      const from = pointAt(component[indices[selected - 1]]);
      const to = pointAt(component[indices[selected]]);
      const deltaX = to.x - from.x;
      const deltaY = to.y - from.y;
      const length = Math.hypot(deltaX, deltaY);
      if (length < 0.5) continue;
      segments.push({
        left: from.x,
        top: from.y,
        length,
        angle: Math.atan2(deltaY, deltaX) * (180 / Math.PI),
      });
    }
  });
  return segments;
}
