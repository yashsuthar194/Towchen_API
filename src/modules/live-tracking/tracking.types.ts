import { Role, TrackingPhase, TrackingTargetType } from '@prisma/client';
import { LatLngPoint, RouteStepDto } from 'src/services/maps/types/route-result.dto';

export const TRACKING_CONSTANTS = {
  /** Reject GPS fixes with accuracy worse than this (except very first fix on a session). */
  MAX_GPS_ACCURACY_METERS: 50,
  /** Reject physically impossible coordinate teleports between sequential pings. */
  MAX_IMPLIED_SPEED_KMH: 160,
  /** Ignore heading jitter when driver is stationary or creeping slowly. */
  MIN_SPEED_FOR_HEADING_MPS: 1.5,
  /** Moving speed threshold for periodic traffic ETA refresh. */
  MIN_SPEED_FOR_TRAFFIC_REFRESH_MPS: 1.4, // ~5 km/h
  /** Distance threshold from active polyline to consider driver off-route. */
  OFF_ROUTE_DISTANCE_METERS: 75,
  /** Consecutive off-route pings required before triggering a reroute. */
  OFF_ROUTE_CONSECUTIVE_PINGS: 2,
  /** Minimum cooldown between automatic off-route reroutes per session. */
  AUTO_REROUTE_COOLDOWN_MS: 20_000,
  /** Minimum cooldown for manual driver reroute requests. */
  MANUAL_REROUTE_COOLDOWN_MS: 15_000,
  /** Periodic traffic-aware ETA refresh while moving. */
  TRAFFIC_REFRESH_INTERVAL_MS: 60_000,
  /** Skip traffic refresh when driver is nearly at the destination. */
  SKIP_TRAFFIC_REFRESH_BELOW_METERS: 300,
  /** Geofence radius for suggesting arrival at pickup/drop. */
  ARRIVAL_GEOFENCE_METERS: 100,
  /** Continuous dwell time inside geofence before prompting arrival. */
  ARRIVAL_GEOFENCE_DWELL_MS: 15_000,
  /** Mark GPS feed stale if silent longer than this during active navigation. */
  STALE_GPS_AFTER_MS: 20_000,
  /** Breadcrumb DB flush cadence. */
  DB_FLUSH_INTERVAL_MS: 15_000,
  /** Minimum movement before buffering another breadcrumb during active leg. */
  BREADCRUMB_MIN_DISTANCE_METERS: 30,
  /** Fallback time-based breadcrumb interval even if stationary/slow. */
  BREADCRUMB_MAX_INTERVAL_MS: 20_000,
  /** Dispatch fallback TTL: consider live GPS fresh for 5 minutes. */
  FRESH_DRIVER_LOCATION_MS: 5 * 60 * 1000,
} as const;

export const ACTIVE_NAV_PHASES: ReadonlySet<TrackingPhase> = new Set([
  TrackingPhase.EN_ROUTE_TO_PICKUP,
  TrackingPhase.EN_ROUTE_TO_DROP,
]);

export const TERMINAL_TRACKING_PHASES: ReadonlySet<TrackingPhase> = new Set([
  TrackingPhase.COMPLETED,
  TrackingPhase.CANCELLED,
]);

export interface TrackingActor {
  id: number;
  role: Role;
}

export interface TrackingDriverSummary {
  id: number;
  name: string;
  mobileNumber: string;
  imageUrl?: string | null;
  averageRating: number;
  vehicle?: {
    id: number;
    make: string;
    model: string;
    registrationNumber: string;
  } | null;
}

export interface TrackingLocationPin {
  address: string | null;
  latitude: number;
  longitude: number;
  contactName?: string | null;
  contactNumber?: string | null;
}

export interface ResolvedTrackingTarget {
  targetType: TrackingTargetType;
  targetId: number;
  orderId: number | null;
  formattedId: string;
  customerId: number | null;
  dealerId: number | null;
  vendorId: number | null;
  driverId: number | null;
  isFourWay: boolean;
  status: string;
  pickup: TrackingLocationPin | null;
  drop: TrackingLocationPin | null;
  driver: TrackingDriverSummary | null;
}

export interface DriverLiveHotState {
  driverId: number;
  lat: number;
  lng: number;
  heading: number | null;
  speedMps: number | null;
  accuracyM: number | null;
  isOnDuty: boolean;
  activeSessionKey: string | null;
  activeSessionId: number | null;
  recordedAtMs: number;
  updatedAtMs: number;
}

export interface TrackingSessionHotState {
  sessionId: number;
  targetType: TrackingTargetType;
  targetId: number;
  orderId: number | null;
  driverId: number | null;
  customerId: number | null;
  vendorId: number | null;
  phase: TrackingPhase;
  isFourWay: boolean;

  destLat: number | null;
  destLng: number | null;

  encodedPolyline: string | null;
  decodedPolyline: LatLngPoint[];
  routeDistanceM: number | null;
  routeDurationS: number | null;
  routeSteps: RouteStepDto[] | null;
  routeComputedAtMs: number | null;
  routeVersion: number;

  lastLat: number | null;
  lastLng: number | null;
  lastHeading: number | null;
  lastSpeedMps: number | null;
  lastAccuracyM: number | null;
  lastSeq: number;
  lastGpsAtMs: number | null;
  remainingDistanceM: number | null;
  etaSeconds: number | null;
  etaArrivalAtIso: string | null;
  staleNotified: boolean;

  // Ephemeral runtime tracking heuristics (not stored in DB)
  offRouteStreak: number;
  lastRouteAttemptMs: number | null;
  lastManualRerouteMs: number | null;
  inGeofenceSinceMs: number | null;
  arrivalPromptSentPhase: TrackingPhase | null;
  lastBreadcrumbLat: number | null;
  lastBreadcrumbLng: number | null;
  lastBreadcrumbAtMs: number | null;
  isRerouting: boolean;

  dirty: boolean;
}

export interface BufferedTrackingPoint {
  sessionId: number;
  phase: TrackingPhase;
  lat: number;
  lng: number;
  heading: number | null;
  speedMps: number | null;
  accuracyM: number | null;
  recordedAt: Date;
}

export interface TrackingRoutePayload {
  encodedPolyline: string;
  distanceM: number;
  durationS: number;
  steps?: RouteStepDto[] | null;
  version: number;
  computedAt: string | null;
}

export interface TrackingLocationBroadcast {
  sessionId?: number;
  driverId?: number | null;
  targetType: TrackingTargetType;
  targetId: number;
  phase: TrackingPhase;
  lat: number;
  lng: number;
  h: number | null;
  s: number | null;
  ts: number;
  seq: number;
  remainM: number | null;
  etaS: number | null;
  etaAt: string | null;
  gpsStatus: 'LIVE' | 'STALE';
}

export interface TrackingSnapshotDto {
  sessionId: number | null;
  targetType: TrackingTargetType;
  targetId: number;
  formattedId: string;
  phase: TrackingPhase;
  isFourWay: boolean;
  driver: TrackingDriverSummary | null;
  pickup: TrackingLocationPin | null;
  drop: TrackingLocationPin | null;
  route: TrackingRoutePayload | null;
  location: {
    lat: number;
    lng: number;
    heading: number | null;
    speedMps: number | null;
    accuracyM: number | null;
    seq: number;
    recordedAt: string | null;
    gpsStatus: 'LIVE' | 'STALE' | 'WAITING';
  } | null;
  eta: {
    remainingDistanceM: number | null;
    etaSeconds: number | null;
    etaArrivalAt: string | null;
  };
  serverTs: number;
}

export function buildSessionKey(
  targetType: TrackingTargetType,
  targetId: number,
): string {
  return `${targetType}:${targetId}`;
}

export function buildTrackingRoom(
  targetType: TrackingTargetType,
  targetId: number,
): string {
  return `track:${targetType}:${targetId}`;
}

export function buildDriverTrackRoom(driverId: number): string {
  return `driver:track:${driverId}`;
}

export function buildVendorFleetRoom(vendorId: number): string {
  return `vendor:fleet:${vendorId}`;
}

export const ADMIN_FLEET_ROOM = 'admin:fleet';
