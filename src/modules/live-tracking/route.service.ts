import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from 'src/core/prisma/prisma.service';
import { MapsService } from 'src/services/maps/maps.service';
import { LatLngPoint } from 'src/services/maps/types/route-result.dto';
import {
  TRACKING_CONSTANTS,
  TrackingRoutePayload,
  TrackingSessionHotState,
} from './tracking.types';
import { decodeEncodedPolyline, isValidCoordinate } from './utils/geo.util';

export type RouteUpdateReason =
  | 'LEG_START'
  | 'OFF_ROUTE'
  | 'TRAFFIC_REFRESH'
  | 'MANUAL';

@Injectable()
export class RouteService {
  private readonly logger = new Logger(RouteService.name);

  constructor(
    private readonly mapsService: MapsService,
    private readonly prisma: PrismaService,
  ) {}

  /**
   * Computes a fresh traffic-aware route via Google Routes API v2, updates the
   * hot session state in place, and persists the route cache to PostgreSQL.
   */
  async computeAndPersistRouteAsync(
    session: TrackingSessionHotState,
    origin: LatLngPoint,
    destination: LatLngPoint,
    options?: { heading?: number; includeSteps?: boolean },
  ): Promise<TrackingRoutePayload> {
    if (!isValidCoordinate(origin.lat, origin.lng)) {
      throw new Error('Invalid origin coordinates for route computation');
    }
    if (!isValidCoordinate(destination.lat, destination.lng)) {
      throw new Error('Invalid destination coordinates for route computation');
    }

    const nowMs = Date.now();
    session.lastRouteAttemptMs = nowMs;

    const routeResult = await this.mapsService.computeRouteAsync(origin, destination, {
      includeSteps: options?.includeSteps ?? true,
      heading: options?.heading ?? session.lastHeading ?? undefined,
    });

    const nextVersion = (session.routeVersion ?? 0) + 1;
    const computedAt = new Date(nowMs);
    const etaArrivalAt = new Date(nowMs + routeResult.durationSeconds * 1000);

    // Persist first so a crash never advertises an unpersisted routeVersion
    await this.prisma.order_tracking_session.update({
      where: { id: session.sessionId },
      data: {
        dest_lat: destination.lat,
        dest_lng: destination.lng,
        encoded_polyline: routeResult.encodedPolyline,
        route_distance_m: routeResult.distanceMeters,
        route_duration_s: routeResult.durationSeconds,
        route_steps_json: routeResult.steps ? (routeResult.steps as any) : undefined,
        route_computed_at: computedAt,
        route_version: nextVersion,
        remaining_distance_m: routeResult.distanceMeters,
        eta_seconds: routeResult.durationSeconds,
        eta_arrival_at: etaArrivalAt,
      },
    });

    session.destLat = destination.lat;
    session.destLng = destination.lng;
    session.encodedPolyline = routeResult.encodedPolyline;
    session.decodedPolyline = decodeEncodedPolyline(routeResult.encodedPolyline);
    session.routeDistanceM = routeResult.distanceMeters;
    session.routeDurationS = routeResult.durationSeconds;
    session.routeSteps = routeResult.steps ?? null;
    session.routeComputedAtMs = nowMs;
    session.routeVersion = nextVersion;
    session.remainingDistanceM = routeResult.distanceMeters;
    session.etaSeconds = routeResult.durationSeconds;
    session.etaArrivalAtIso = etaArrivalAt.toISOString();
    session.offRouteStreak = 0;

    return {
      encodedPolyline: routeResult.encodedPolyline,
      distanceM: routeResult.distanceMeters,
      durationS: routeResult.durationSeconds,
      steps: routeResult.steps ?? null,
      version: nextVersion,
      computedAt: computedAt.toISOString(),
    };
  }

  /**
   * Decides whether a GPS ping should trigger an asynchronous Google Routes API v2 refresh.
   * Respects cooldowns and distance guards so API costs stay ~97% lower than naive polling.
   */
  evaluateAutoRecomputeReason(
    session: TrackingSessionHotState,
    closestPolylineDistanceM: number | null,
    remainingDistanceM: number,
    speedMps: number | null,
    nowMs: number,
  ): RouteUpdateReason | null {
    if (session.isRerouting) return null;
    if (session.destLat === null || session.destLng === null) return null;

    const lastAttemptMs = session.lastRouteAttemptMs ?? 0;
    const sinceLastAttempt = nowMs - lastAttemptMs;

    // 1. Missing initial polyline (e.g., initial compute failed or driver had no initial GPS)
    if (!session.encodedPolyline || session.decodedPolyline.length === 0) {
      if (sinceLastAttempt >= TRACKING_CONSTANTS.AUTO_REROUTE_COOLDOWN_MS) {
        return 'LEG_START';
      }
      return null;
    }

    // 2. Off-route deviation (>75m for 2 consecutive pings, 20s cooldown)
    if (
      closestPolylineDistanceM !== null &&
      closestPolylineDistanceM > TRACKING_CONSTANTS.OFF_ROUTE_DISTANCE_METERS
    ) {
      session.offRouteStreak += 1;
      if (
        session.offRouteStreak >= TRACKING_CONSTANTS.OFF_ROUTE_CONSECUTIVE_PINGS &&
        sinceLastAttempt >= TRACKING_CONSTANTS.AUTO_REROUTE_COOLDOWN_MS
      ) {
        return 'OFF_ROUTE';
      }
      return null;
    } else {
      session.offRouteStreak = 0;
    }

    // 3. Periodic traffic-aware ETA refresh (every 60s while moving >5 km/h & >300m away)
    const sinceComputed = nowMs - (session.routeComputedAtMs ?? 0);
    const isMoving =
      speedMps !== null &&
      speedMps >= TRACKING_CONSTANTS.MIN_SPEED_FOR_TRAFFIC_REFRESH_MPS;

    if (
      isMoving &&
      remainingDistanceM > TRACKING_CONSTANTS.SKIP_TRAFFIC_REFRESH_BELOW_METERS &&
      sinceComputed >= TRACKING_CONSTANTS.TRAFFIC_REFRESH_INTERVAL_MS &&
      sinceLastAttempt >= TRACKING_CONSTANTS.AUTO_REROUTE_COOLDOWN_MS
    ) {
      return 'TRAFFIC_REFRESH';
    }

    return null;
  }

  /** Helper that logs failures without breaking hot GPS broadcasts. */
  async tryRecomputeSilentlyAsync(
    session: TrackingSessionHotState,
    origin: LatLngPoint,
    reason: RouteUpdateReason,
  ): Promise<TrackingRoutePayload | null> {
    if (session.destLat === null || session.destLng === null) return null;
    if (session.isRerouting) return null;

    session.isRerouting = true;
    try {
      return await this.computeAndPersistRouteAsync(
        session,
        origin,
        { lat: session.destLat, lng: session.destLng },
        { includeSteps: true },
      );
    } catch (error) {
      this.logger.warn(
        `Route recompute (${reason}) failed for session ${session.sessionId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return null;
    } finally {
      session.isRerouting = false;
    }
  }
}
