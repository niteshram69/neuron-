import type { CoordinateSample } from "../types/workout";

/**
 * Pure geometry for drawing a saved local route on an interactive map in the
 * optional maps edition. It never changes or uploads the stored workout.
 */
export type RouteMapCoordinate = { latitude: number; longitude: number };

export type RouteMapRegion = {
  latitude: number;
  longitude: number;
  latitudeDelta: number;
  longitudeDelta: number;
};

export type RouteMapGeometry = {
  /** Polylines; a GPS reacquisition starts a new one so no false connector is drawn. */
  segments: RouteMapCoordinate[][];
  start: RouteMapCoordinate;
  end: RouteMapCoordinate;
  region: RouteMapRegion;
};

/** Upper bound on drawn vertices so long recordings stay responsive. */
export const MAX_ROUTE_MAP_POINTS = 2000;
const MINIMUM_REGION_DELTA = 0.004;
const REGION_PADDING_FACTOR = 1.3;

function validCoordinate(value: unknown, minimum: number, maximum: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= minimum && value <= maximum;
}

type MapPoint = RouteMapCoordinate & { breaksBefore: boolean };

function usablePoints(samples: readonly CoordinateSample[]): MapPoint[] {
  const points: MapPoint[] = [];
  for (const sample of samples) {
    if (!validCoordinate(sample.latitude, -90, 90) || !validCoordinate(sample.longitude, -180, 180)) continue;
    points.push({ latitude: sample.latitude, longitude: sample.longitude, breaksBefore: sample.isGpsReacquisition === true });
  }
  return points;
}

/**
 * Keep every segment boundary and the final point, and evenly thin the rest.
 * A segment boundary is never dropped, so thinning can never join two strokes.
 */
function boundPoints(points: readonly MapPoint[], limit: number): MapPoint[] {
  if (points.length <= limit) return [...points];
  const stride = Math.ceil(points.length / limit);
  return points.filter((point, index) => point.breaksBefore || index % stride === 0 || index === points.length - 1);
}

export function calculateRouteMapGeometry(
  samples: readonly CoordinateSample[],
  maximumPoints = MAX_ROUTE_MAP_POINTS,
): RouteMapGeometry | null {
  const points = boundPoints(usablePoints(samples), Math.max(2, maximumPoints));
  if (points.length < 2) return null;

  const segments: RouteMapCoordinate[][] = [];
  let current: RouteMapCoordinate[] = [];
  for (const point of points) {
    if (point.breaksBefore && current.length) {
      segments.push(current);
      current = [];
    }
    current.push({ latitude: point.latitude, longitude: point.longitude });
  }
  if (current.length) segments.push(current);
  const drawable = segments.filter((segment) => segment.length >= 2);
  if (!drawable.length) return null;

  let minimumLatitude = Infinity;
  let maximumLatitude = -Infinity;
  let minimumLongitude = Infinity;
  let maximumLongitude = -Infinity;
  for (const point of points) {
    minimumLatitude = Math.min(minimumLatitude, point.latitude);
    maximumLatitude = Math.max(maximumLatitude, point.latitude);
    minimumLongitude = Math.min(minimumLongitude, point.longitude);
    maximumLongitude = Math.max(maximumLongitude, point.longitude);
  }

  const first = points[0];
  const last = points[points.length - 1];
  return {
    segments: drawable,
    start: { latitude: first.latitude, longitude: first.longitude },
    end: { latitude: last.latitude, longitude: last.longitude },
    region: {
      latitude: (minimumLatitude + maximumLatitude) / 2,
      longitude: (minimumLongitude + maximumLongitude) / 2,
      latitudeDelta: Math.max(MINIMUM_REGION_DELTA, (maximumLatitude - minimumLatitude) * REGION_PADDING_FACTOR),
      longitudeDelta: Math.max(MINIMUM_REGION_DELTA, (maximumLongitude - minimumLongitude) * REGION_PADDING_FACTOR),
    },
  };
}
