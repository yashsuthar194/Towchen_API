import { LatLngPoint } from 'src/services/maps/types/route-result.dto';

const EARTH_RADIUS_METERS = 6_371_000;
const DEG_TO_RAD = Math.PI / 180;

export function isValidCoordinate(lat: number, lng: number): boolean {
  return (
    typeof lat === 'number' &&
    typeof lng === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180 &&
    !(lat === 0 && lng === 0)
  );
}

/** Great-circle distance between two lat/lng points in meters. */
export function haversineMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
): number {
  const dLat = (lat2 - lat1) * DEG_TO_RAD;
  const dLng = (lng2 - lng1) * DEG_TO_RAD;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * DEG_TO_RAD) *
      Math.cos(lat2 * DEG_TO_RAD) *
      Math.sin(dLng / 2) ** 2;
  return EARTH_RADIUS_METERS * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Decodes a Google encoded polyline string (precision 1e-5) into lat/lng points.
 */
export function decodeEncodedPolyline(encoded: string): LatLngPoint[] {
  if (!encoded) return [];
  const points: LatLngPoint[] = [];
  let index = 0;
  let lat = 0;
  let lng = 0;

  while (index < encoded.length) {
    let shift = 0;
    let result = 0;
    let byte: number;

    do {
      if (index >= encoded.length) break;
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);

    const deltaLat = (result & 1) !== 0 ? ~(result >> 1) : result >> 1;
    lat += deltaLat;

    shift = 0;
    result = 0;

    do {
      if (index >= encoded.length) break;
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);

    const deltaLng = (result & 1) !== 0 ? ~(result >> 1) : result >> 1;
    lng += deltaLng;

    points.push({ lat: lat / 1e5, lng: lng / 1e5 });
  }

  return points;
}

export interface PolylineProjection {
  closestDistanceMeters: number;
  remainingDistanceMeters: number;
  segmentIndex: number;
}

/**
 * Projects a GPS point onto a decoded polyline using fast local equirectangular math.
 * Returns perpendicular distance to the nearest segment (for off-route checks) and
 * the remaining distance along the polyline from that point to the destination.
 */
export function projectPointOntoPolyline(
  point: LatLngPoint,
  polyline: LatLngPoint[],
): PolylineProjection | null {
  if (!polyline || polyline.length === 0) return null;
  if (polyline.length === 1) {
    const d = haversineMeters(point.lat, point.lng, polyline[0].lat, polyline[0].lng);
    return {
      closestDistanceMeters: d,
      remainingDistanceMeters: d,
      segmentIndex: 0,
    };
  }

  // Precompute suffix distances along polyline from vertex i to end
  const suffix = new Array<number>(polyline.length).fill(0);
  for (let i = polyline.length - 2; i >= 0; i--) {
    suffix[i] =
      suffix[i + 1] +
      haversineMeters(
        polyline[i].lat,
        polyline[i].lng,
        polyline[i + 1].lat,
        polyline[i + 1].lng,
      );
  }

  const cosLat = Math.cos(point.lat * DEG_TO_RAD);
  const metersPerDegLat = EARTH_RADIUS_METERS * DEG_TO_RAD;
  const metersPerDegLng = metersPerDegLat * cosLat;

  let bestDistSq = Infinity;
  let bestSegmentIndex = 0;
  let bestRemainingM = suffix[0];

  for (let i = 0; i < polyline.length - 1; i++) {
    const a = polyline[i];
    const b = polyline[i + 1];

    const ax = (a.lng - point.lng) * metersPerDegLng;
    const ay = (a.lat - point.lat) * metersPerDegLat;
    const bx = (b.lng - point.lng) * metersPerDegLng;
    const by = (b.lat - point.lat) * metersPerDegLat;

    const abx = bx - ax;
    const aby = by - ay;
    const abLenSq = abx * abx + aby * aby;

    let t = 0;
    if (abLenSq > 0) {
      t = -(ax * abx + ay * aby) / abLenSq;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
    }

    const px = ax + t * abx;
    const py = ay + t * aby;
    const distSq = px * px + py * py;

    if (distSq < bestDistSq) {
      bestDistSq = distSq;
      bestSegmentIndex = i;
      const segLen = Math.sqrt(abLenSq);
      bestRemainingM = (1 - t) * segLen + suffix[i + 1];
    }
  }

  return {
    closestDistanceMeters: Math.round(Math.sqrt(bestDistSq)),
    remainingDistanceMeters: Math.round(bestRemainingM),
    segmentIndex: bestSegmentIndex,
  };
}

/**
 * Estimates remaining ETA in seconds between periodic Google Routes API refreshes
 * by scaling the route's traffic-aware duration with remaining distance.
 */
export function estimateRemainingEtaSeconds(
  remainingMeters: number,
  routeDistanceMeters: number | null,
  routeDurationSeconds: number | null,
  currentSpeedMps?: number | null,
): number {
  if (remainingMeters <= 15) return 0;

  if (routeDistanceMeters && routeDistanceMeters > 0 && routeDurationSeconds && routeDurationSeconds > 0) {
    const ratio = Math.min(1.5, remainingMeters / routeDistanceMeters);
    return Math.max(10, Math.round(routeDurationSeconds * ratio));
  }

  // Fallback speed (~30 km/h city average) when route duration isn't cached yet
  const effectiveSpeedMps =
    currentSpeedMps && currentSpeedMps >= 3 && currentSpeedMps <= 35
      ? currentSpeedMps
      : 8.33;
  return Math.max(10, Math.round(remainingMeters / effectiveSpeedMps));
}
