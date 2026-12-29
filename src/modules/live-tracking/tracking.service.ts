import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  forwardRef,
} from '@nestjs/common';
import {
  Role,
  TrackingPhase,
  TrackingTargetType,
  order_tracking_session,
} from '@prisma/client';
import { PrismaService } from 'src/core/prisma/prisma.service';
import { PushNotificationService } from 'src/services/push/push.service';
import { LatLngPoint } from 'src/services/maps/types/route-result.dto';
import {
  ACTIVE_NAV_PHASES,
  TERMINAL_TRACKING_PHASES,
  TRACKING_CONSTANTS,
  TrackingActor,
  TrackingLocationBroadcast,
  TrackingSessionHotState,
  TrackingSnapshotDto,
} from './tracking.types';
import { ITrackingStore, TRACKING_STORE } from './stores/tracking-store.interface';
import { TrackingTargetAdapter } from './adapters/tracking-target.adapter';
import { RouteService } from './route.service';
import { TrackingGateway } from './tracking.gateway';
import {
  DriverDutyDto,
  DriverLocationPingDto,
} from './dto/driver-location-ping.dto';
import {
  decodeEncodedPolyline,
  estimateRemainingEtaSeconds,
  haversineMeters,
  isValidCoordinate,
  projectPointOntoPolyline,
} from './utils/geo.util';

export interface PingResult {
  accepted: boolean;
  reason?: string;
}

@Injectable()
export class TrackingService {
  private readonly logger = new Logger(TrackingService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(TRACKING_STORE) private readonly store: ITrackingStore,
    private readonly targetAdapter: TrackingTargetAdapter,
    private readonly routeService: RouteService,
    @Inject(forwardRef(() => TrackingGateway))
    private readonly gateway: TrackingGateway,
    @Optional()
    private readonly pushService?: PushNotificationService,
  ) {}

  // ─── Lifecycle Entry Points (called by OrderCreationService / OrderService) ──

  /**
   * Initializes a SEARCHING_DRIVER tracking session when a new order is created.
   * Safe to invoke fire-and-forget outside DB transactions.
   */
  async createSearchingSessionForOrderAsync(
    orderId: number,
    customerId: number,
    isFourWay: boolean,
  ): Promise<void> {
    try {
      const dbRow = await this.prisma.order_tracking_session.upsert({
        where: {
          target_type_target_id: {
            target_type: TrackingTargetType.ORDER,
            target_id: orderId,
          },
        },
        update: {},
        create: {
          target_type: TrackingTargetType.ORDER,
          target_id: orderId,
          order_id: orderId,
          customer_id: customerId,
          phase: TrackingPhase.SEARCHING_DRIVER,
          is_four_way: isFourWay,
        },
      });

      this.store.setSession(this.hydrateHotState(dbRow));
    } catch (error) {
      this.logger.warn(
        `Failed to init searching tracking session for order #${orderId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  /**
   * Starts the pickup navigation leg (`EN_ROUTE_TO_PICKUP`) when a driver accepts
   * an order or a scheduled order activates.
   *
   * Origin coordinate priority (NEVER mutates shared ServiceArea location row!):
   *   1. Driver's fresh live GPS from RAM (`store.getDriverLocation`)
   *   2. Driver's fresh persisted `driver_live_location` snapshot (< 5 min)
   *   3. Driver's assigned `serviceLocation` (the ServiceArea pin created with the driver)
   */
  async startPickupLegForOrderAsync(
    orderId: number,
    driverId: number,
    explicitOrigin?: LatLngPoint,
  ): Promise<TrackingSnapshotDto | null> {
    return this.startPickupLegAsync(
      TrackingTargetType.ORDER,
      orderId,
      driverId,
      explicitOrigin,
    );
  }

  async startPickupLegAsync(
    targetType: TrackingTargetType,
    targetId: number,
    driverId: number,
    explicitOrigin?: LatLngPoint,
  ): Promise<TrackingSnapshotDto | null> {
    try {
      const target = await this.targetAdapter.resolveTargetAsync(
        targetType,
        targetId,
      );
      const now = new Date();

      const dbRow = await this.prisma.order_tracking_session.upsert({
        where: {
          target_type_target_id: {
            target_type: targetType,
            target_id: targetId,
          },
        },
        update: {
          order_id: target.orderId,
          driver_id: driverId,
          customer_id: target.customerId,
          vendor_id: target.vendorId,
          is_four_way: target.isFourWay,
          phase: TrackingPhase.EN_ROUTE_TO_PICKUP,
          dest_lat: target.pickup?.latitude ?? null,
          dest_lng: target.pickup?.longitude ?? null,
          encoded_polyline: null,
          route_distance_m: null,
          route_duration_s: null,
          route_steps_json: undefined,
          route_computed_at: null,
          en_route_pickup_at: now,
          arrived_pickup_at: null,
          en_route_drop_at: null,
          arrived_drop_at: null,
          completed_at: null,
        },
        create: {
          target_type: targetType,
          target_id: targetId,
          order_id: target.orderId,
          driver_id: driverId,
          customer_id: target.customerId,
          vendor_id: target.vendorId,
          is_four_way: target.isFourWay,
          phase: TrackingPhase.EN_ROUTE_TO_PICKUP,
          dest_lat: target.pickup?.latitude ?? null,
          dest_lng: target.pickup?.longitude ?? null,
          en_route_pickup_at: now,
        },
      });

      const session = this.hydrateHotState(dbRow);
      this.store.setSession(session);
      this.store.setDriverActiveSession(driverId, targetType, targetId);

      const origin =
        (explicitOrigin && isValidCoordinate(explicitOrigin.lat, explicitOrigin.lng)
          ? explicitOrigin
          : null) ?? (await this.resolveDriverInitialOriginAsync(driverId));

      if (origin && target.pickup) {
        session.lastLat = session.lastLat ?? origin.lat;
        session.lastLng = session.lastLng ?? origin.lng;
        await this.routeService.tryRecomputeSilentlyAsync(
          session,
          origin,
          'LEG_START',
        );
      }

      const snapshot = this.buildSnapshot(target, session);
      this.gateway.emitSessionStarted(targetType, targetId, driverId, snapshot);
      this.emitMilestonePush(
        targetType,
        targetId,
        'Driver Assigned',
        `${target.driver?.name ?? 'Your driver'} is on the way to pickup`,
        TrackingPhase.EN_ROUTE_TO_PICKUP,
      );
      return snapshot;
    } catch (error) {
      this.logger.warn(
        `Failed to start pickup leg for ${targetType}#${targetId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return null;
    }
  }

  /**
   * Transitions to PICKUP_INSPECTION after BREAKDOWN OTP verification.
   * GPS stays throttled on device while driver completes pre-pick, EVCRF, and post-pick photos.
   */
  async markPickupInspectionForOrderAsync(orderId: number): Promise<void> {
    return this.markPickupInspectionAsync(TrackingTargetType.ORDER, orderId);
  }

  async markPickupInspectionAsync(
    targetType: TrackingTargetType,
    targetId: number,
  ): Promise<void> {
    try {
      const session = await this.getOrLoadSessionAsync(targetType, targetId);
      if (!session || TERMINAL_TRACKING_PHASES.has(session.phase)) return;

      const previousPhase = session.phase;
      const now = new Date();
      session.phase = TrackingPhase.PICKUP_INSPECTION;
      session.offRouteStreak = 0;
      session.inGeofenceSinceMs = null;

      await this.prisma.order_tracking_session.update({
        where: { id: session.sessionId },
        data: {
          phase: TrackingPhase.PICKUP_INSPECTION,
          arrived_pickup_at: now,
        },
      });

      this.gateway.emitPhaseChanged(
        targetType,
        targetId,
        session.driverId,
        TrackingPhase.PICKUP_INSPECTION,
        previousPhase,
        'Pickup OTP verified — completing vehicle inspection',
      );
    } catch (error) {
      this.logger.warn(
        `Failed to mark PICKUP_INSPECTION for ${targetType}#${targetId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  /**
   * Transitions to COMPLETED, flushes buffered breadcrumbs, broadcasts completion,
   * and evicts hot RAM state.
   */
  async completeOrderTrackingAsync(orderId: number): Promise<void> {
    return this.completeTargetTrackingAsync(TrackingTargetType.ORDER, orderId);
  }

  async completeTargetTrackingAsync(
    targetType: TrackingTargetType,
    targetId: number,
  ): Promise<void> {
    try {
      const session = await this.getOrLoadSessionAsync(targetType, targetId);
      if (!session) return;

      const previousPhase = session.phase;
      const driverId = session.driverId;
      const now = new Date();

      await this.prisma.order_tracking_session.update({
        where: { id: session.sessionId },
        data: {
          phase: TrackingPhase.COMPLETED,
          completed_at: now,
          last_lat: session.lastLat,
          last_lng: session.lastLng,
          last_heading: session.lastHeading,
          last_speed_mps: session.lastSpeedMps,
          last_seq: session.lastSeq,
          last_gps_at: session.lastGpsAtMs ? new Date(session.lastGpsAtMs) : undefined,
          remaining_distance_m: 0,
          eta_seconds: 0,
        },
      });

      if (driverId) {
        this.store.clearDriverActiveSession(driverId);
      }
      this.store.deleteSession(targetType, targetId);

      this.gateway.emitPhaseChanged(
        targetType,
        targetId,
        driverId,
        TrackingPhase.COMPLETED,
        previousPhase,
        'Order completed',
      );
      this.emitMilestonePush(
        targetType,
        targetId,
        'Trip Completed',
        'Your vehicle service has been completed',
        TrackingPhase.COMPLETED,
      );
    } catch (error) {
      this.logger.warn(
        `Failed to complete tracking for ${targetType}#${targetId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  async cancelTargetTrackingAsync(
    targetType: TrackingTargetType,
    targetId: number,
    reason?: string,
  ): Promise<void> {
    try {
      const session = await this.getOrLoadSessionAsync(targetType, targetId);
      if (!session) return;
      const previousPhase = session.phase;
      const driverId = session.driverId;

      await this.prisma.order_tracking_session.update({
        where: { id: session.sessionId },
        data: {
          phase: TrackingPhase.CANCELLED,
          completed_at: new Date(),
        },
      });

      if (driverId) {
        this.store.clearDriverActiveSession(driverId);
      }
      this.store.deleteSession(targetType, targetId);

      this.gateway.emitPhaseChanged(
        targetType,
        targetId,
        driverId,
        TrackingPhase.CANCELLED,
        previousPhase,
        reason || 'Order cancelled',
      );
    } catch (error) {
      this.logger.warn(
        `Failed to cancel tracking for ${targetType}#${targetId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  /**
   * Called when an assigned driver cancels/releases an order back to New.
   * Immediately stops live truck rendering on the customer UI.
   */
  async handleDriverCancelledOrderAsync(
    orderId: number,
    reason?: string,
  ): Promise<void> {
    try {
      const session = await this.getOrLoadSessionAsync(
        TrackingTargetType.ORDER,
        orderId,
      );
      const previousDriverId = session?.driverId ?? null;

      const dbRow = await this.prisma.order_tracking_session.upsert({
        where: {
          target_type_target_id: {
            target_type: TrackingTargetType.ORDER,
            target_id: orderId,
          },
        },
        update: {
          driver_id: null,
          vendor_id: null,
          phase: TrackingPhase.SEARCHING_DRIVER,
          dest_lat: null,
          dest_lng: null,
          encoded_polyline: null,
          route_distance_m: null,
          route_duration_s: null,
          route_steps_json: undefined,
          route_computed_at: null,
          remaining_distance_m: null,
          eta_seconds: null,
          eta_arrival_at: null,
          last_lat: null,
          last_lng: null,
          last_heading: null,
          last_speed_mps: null,
          last_seq: 0,
          last_gps_at: null,
        },
        create: {
          target_type: TrackingTargetType.ORDER,
          target_id: orderId,
          order_id: orderId,
          phase: TrackingPhase.SEARCHING_DRIVER,
        },
      });

      if (previousDriverId) {
        this.store.clearDriverActiveSession(previousDriverId);
      }
      this.store.setSession(this.hydrateHotState(dbRow));

      this.gateway.emitDriverUnassigned(
        TrackingTargetType.ORDER,
        orderId,
        previousDriverId,
        reason,
      );
    } catch (error) {
      this.logger.warn(
        `Failed to reset tracking after driver cancel for order #${orderId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  /**
   * Called when an Admin reassigns an order to a different driver/vendor.
   */
  async handleDriverReassignedOrderAsync(
    orderId: number,
    previousDriverId: number | null,
    newDriverId: number,
  ): Promise<void> {
    return this.handleDriverReassignedAsync(
      TrackingTargetType.ORDER,
      orderId,
      previousDriverId,
      newDriverId,
    );
  }

  async handleDriverReassignedAsync(
    targetType: TrackingTargetType,
    targetId: number,
    previousDriverId: number | null,
    newDriverId: number,
  ): Promise<void> {
    try {
      if (previousDriverId && previousDriverId !== newDriverId) {
        this.store.clearDriverActiveSession(previousDriverId);
      }

      const snapshot = await this.startPickupLegAsync(
        targetType,
        targetId,
        newDriverId,
      );
      if (snapshot) {
        this.gateway.emitDriverReassigned(
          targetType,
          targetId,
          previousDriverId,
          newDriverId,
          snapshot,
        );
      }
    } catch (error) {
      this.logger.warn(
        `Failed to handle driver reassignment tracking for ${targetType}#${targetId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  // ─── Driver Real-Time Actions (WS + REST) ─────────────────────────────────

  async handleDriverDutyAsync(
    driverId: number,
    dto: DriverDutyDto,
  ): Promise<{ isOnDuty: boolean }> {
    const existing = this.store.getDriverLocation(driverId);
    const nowMs = Date.now();

    if (
      typeof dto.lat === 'number' &&
      typeof dto.lng === 'number' &&
      isValidCoordinate(dto.lat, dto.lng)
    ) {
      this.store.setDriverLocation({
        driverId,
        lat: dto.lat,
        lng: dto.lng,
        heading: existing?.heading ?? null,
        speedMps: 0,
        accuracyM: null,
        isOnDuty: dto.isOnDuty,
        activeSessionKey: existing?.activeSessionKey ?? null,
        activeSessionId: existing?.activeSessionId ?? null,
        recordedAtMs: nowMs,
        updatedAtMs: nowMs,
      });
      this.store.markDriverDirty(driverId);
    } else if (existing) {
      existing.isOnDuty = dto.isOnDuty;
      existing.updatedAtMs = nowMs;
      this.store.markDriverDirty(driverId);
    }

    await this.prisma.driver_live_location.updateMany({
      where: { driver_id: driverId },
      data: { is_on_duty: dto.isOnDuty },
    });

    return { isOnDuty: dto.isOnDuty };
  }

  /**
   * Hot path for GPS pings. Zero DB queries in steady state!
   * Updates RAM state, filters noise/teleports, projects onto polyline, broadcasts
   * via volatile Socket.IO emit, checks arrival geofence, and triggers rate-limited
   * background route refreshes.
   */
  async handleDriverLocationPingAsync(
    driverId: number,
    ping: DriverLocationPingDto,
  ): Promise<PingResult> {
    if (!isValidCoordinate(ping.lat, ping.lng)) {
      return { accepted: false, reason: 'invalid_coordinates' };
    }

    const nowMs = Date.now();
    const recordedAtMs =
      typeof ping.ts === 'number' && ping.ts > 0 && ping.ts <= nowMs + 60_000
        ? ping.ts
        : nowMs;

    // Resolve active session from RAM first; lazy-load only on cold start
    let session = this.store.getDriverActiveSession(driverId);
    if (!session && ping.targetId) {
      const targetType = ping.targetType ?? TrackingTargetType.ORDER;
      const loaded = await this.getOrLoadSessionAsync(targetType, ping.targetId);
      if (loaded && loaded.driverId === driverId && !TERMINAL_TRACKING_PHASES.has(loaded.phase)) {
        session = loaded;
        this.store.setDriverActiveSession(driverId, targetType, ping.targetId);
      }
    }

    // Reject noisy GPS fixes (except very first real GPS fix on a session —
    // fallback serviceLocation pre-populates lastLat/lastLng without setting lastGpsAtMs)
    const isFirstSessionFix = session !== null && session.lastGpsAtMs === null;
    if (
      !isFirstSessionFix &&
      typeof ping.a === 'number' &&
      ping.a > TRACKING_CONSTANTS.MAX_GPS_ACCURACY_METERS
    ) {
      return { accepted: false, reason: 'low_accuracy' };
    }

    const speedMps =
      typeof ping.s === 'number' && Number.isFinite(ping.s) && ping.s >= 0
        ? ping.s
        : null;

    // Suppress compass jitter when driver is stationary or creeping slowly
    const prevDriverLoc = this.store.getDriverLocation(driverId);
    const heading =
      speedMps !== null && speedMps < TRACKING_CONSTANTS.MIN_SPEED_FOR_HEADING_MPS
        ? (prevDriverLoc?.heading ?? session?.lastHeading ?? null)
        : typeof ping.h === 'number' && Number.isFinite(ping.h)
        ? ((ping.h % 360) + 360) % 360
        : (prevDriverLoc?.heading ?? null);

    // Reject physically impossible teleports
    const refLat = session?.lastLat ?? prevDriverLoc?.lat ?? null;
    const refLng = session?.lastLng ?? prevDriverLoc?.lng ?? null;
    const refTs = session?.lastGpsAtMs ?? prevDriverLoc?.recordedAtMs ?? null;
    if (refLat !== null && refLng !== null && refTs !== null) {
      const dtSec = (recordedAtMs - refTs) / 1000;
      if (dtSec >= 1 && dtSec <= 120) {
        const jumpMeters = haversineMeters(refLat, refLng, ping.lat, ping.lng);
        const impliedKmh = (jumpMeters / dtSec) * 3.6;
        if (impliedKmh > TRACKING_CONSTANTS.MAX_IMPLIED_SPEED_KMH) {
          return { accepted: false, reason: 'teleport_spike' };
        }
      }
    }

    // Always keep latest driver live position fresh in hot cache
    this.store.setDriverLocation({
      driverId,
      lat: ping.lat,
      lng: ping.lng,
      heading,
      speedMps,
      accuracyM: ping.a ?? null,
      isOnDuty: prevDriverLoc?.isOnDuty ?? true,
      activeSessionKey: session
        ? `${session.targetType}:${session.targetId}`
        : null,
      activeSessionId: session?.sessionId ?? null,
      recordedAtMs,
      updatedAtMs: nowMs,
    });
    this.store.markDriverDirty(driverId);

    if (!session || TERMINAL_TRACKING_PHASES.has(session.phase)) {
      return { accepted: true, reason: 'driver_updated_no_active_session' };
    }

    if (session.driverId !== driverId) {
      return { accepted: false, reason: 'not_assigned_driver' };
    }

    // Ignore out-of-order / duplicate sequence packets
    if (ping.seq > 0 && session.lastSeq > 0 && ping.seq <= session.lastSeq) {
      return { accepted: false, reason: 'stale_seq' };
    }

    // Update session hot state
    session.lastLat = ping.lat;
    session.lastLng = ping.lng;
    session.lastHeading = heading;
    session.lastSpeedMps = speedMps;
    session.lastAccuracyM = ping.a ?? null;
    if (ping.seq > 0) session.lastSeq = ping.seq;
    session.lastGpsAtMs = recordedAtMs;
    session.staleNotified = false;
    session.dirty = true;
    this.store.markSessionDirty(session.sessionId);

    // Distance & ETA projection along cached polyline (zero external API call!)
    let closestPolylineDistanceM: number | null = null;
    let remainingMeters: number | null = session.remainingDistanceM;
    let etaSeconds: number | null = session.etaSeconds;
    let etaArrivalAtIso: string | null = session.etaArrivalAtIso;

    if (ACTIVE_NAV_PHASES.has(session.phase)) {
      const projection = projectPointOntoPolyline(
        { lat: ping.lat, lng: ping.lng },
        session.decodedPolyline,
      );

      if (projection) {
        closestPolylineDistanceM = projection.closestDistanceMeters;
        remainingMeters = projection.remainingDistanceMeters;
      } else if (session.destLat !== null && session.destLng !== null) {
        remainingMeters = Math.round(
          haversineMeters(ping.lat, ping.lng, session.destLat, session.destLng),
        );
      }

      if (remainingMeters !== null) {
        etaSeconds = estimateRemainingEtaSeconds(
          remainingMeters,
          session.routeDistanceM,
          session.routeDurationS,
          speedMps,
        );
        etaArrivalAtIso = new Date(nowMs + etaSeconds * 1000).toISOString();
      }

      session.remainingDistanceM = remainingMeters;
      session.etaSeconds = etaSeconds;
      session.etaArrivalAtIso = etaArrivalAtIso;
    }

    // Broadcast compact payload immediately (volatile so slow clients don't backpressure RAM)
    const broadcast: TrackingLocationBroadcast = {
      sessionId: session.sessionId,
      driverId: session.driverId,
      targetType: session.targetType,
      targetId: session.targetId,
      phase: session.phase,
      lat: ping.lat,
      lng: ping.lng,
      h: heading !== null ? Math.round(heading) : null,
      s: speedMps !== null ? Number(speedMps.toFixed(1)) : null,
      ts: recordedAtMs,
      seq: session.lastSeq,
      remainM: remainingMeters,
      etaS: etaSeconds,
      etaAt: etaArrivalAtIso,
      gpsStatus: 'LIVE',
    };

    this.gateway.emitLocation(
      session.targetType,
      session.targetId,
      session.vendorId,
      broadcast,
    );

    // Downsampled breadcrumb buffering (for replay & DMS KmDispute)
    this.maybeBufferBreadcrumb(session, ping.lat, ping.lng, heading, speedMps, ping.a ?? null, recordedAtMs);

    // Check arrival geofence & prompt driver (never silently auto-advances)
    if (ACTIVE_NAV_PHASES.has(session.phase) && session.destLat !== null && session.destLng !== null) {
      const distToDest = haversineMeters(
        ping.lat,
        ping.lng,
        session.destLat,
        session.destLng,
      );
      if (distToDest <= TRACKING_CONSTANTS.ARRIVAL_GEOFENCE_METERS) {
        if (session.inGeofenceSinceMs === null) {
          session.inGeofenceSinceMs = nowMs;
        } else if (
          nowMs - session.inGeofenceSinceMs >=
            TRACKING_CONSTANTS.ARRIVAL_GEOFENCE_DWELL_MS &&
          session.arrivalPromptSentPhase !== session.phase
        ) {
          session.arrivalPromptSentPhase = session.phase;
          this.gateway.emitArrivalPromptToDriver(
            driverId,
            session.targetType,
            session.targetId,
            session.phase,
            distToDest,
          );
        }
      } else {
        session.inGeofenceSinceMs = null;
      }

      // Trigger background route refresh if missing polyline, off-route, or traffic refresh due
      const rerouteReason = this.routeService.evaluateAutoRecomputeReason(
        session,
        closestPolylineDistanceM,
        remainingMeters ?? distToDest,
        speedMps,
        nowMs,
      );

      if (rerouteReason) {
        const targetSession = session;
        void this.routeService
          .tryRecomputeSilentlyAsync(
            targetSession,
            { lat: ping.lat, lng: ping.lng },
            rerouteReason,
          )
          .then((route) => {
            if (route) {
              this.gateway.emitRouteUpdated(
                targetSession.targetType,
                targetSession.targetId,
                targetSession.driverId,
                targetSession.phase,
                route,
                rerouteReason,
              );
            }
          });
      }
    }

    return { accepted: true };
  }

  /**
   * Manually confirms arrival at Pickup (`EN_ROUTE_TO_PICKUP -> ARRIVED_AT_PICKUP`)
   * or Dropoff (`EN_ROUTE_TO_DROP -> ARRIVED_AT_DROP`).
   */
  async markArrivedAsync(
    driverId: number,
    targetType: TrackingTargetType,
    targetId: number,
  ): Promise<TrackingSnapshotDto> {
    const target = await this.targetAdapter.resolveTargetAsync(targetType, targetId);
    if (target.driverId !== driverId) {
      throw new ForbiddenException('You are not the assigned driver for this order');
    }

    const session = await this.getOrLoadSessionAsync(targetType, targetId);
    if (!session) {
      throw new NotFoundException('Tracking session not found');
    }

    let nextPhase: TrackingPhase;
    const now = new Date();
    const dbUpdate: Record<string, any> = {
      remaining_distance_m: 0,
      eta_seconds: 0,
    };

    if (session.phase === TrackingPhase.EN_ROUTE_TO_PICKUP) {
      nextPhase = TrackingPhase.ARRIVED_AT_PICKUP;
      dbUpdate.phase = nextPhase;
      dbUpdate.arrived_pickup_at = now;
    } else if (session.phase === TrackingPhase.EN_ROUTE_TO_DROP) {
      nextPhase = TrackingPhase.ARRIVED_AT_DROP;
      dbUpdate.phase = nextPhase;
      dbUpdate.arrived_drop_at = now;
    } else if (
      session.phase === TrackingPhase.ARRIVED_AT_PICKUP ||
      session.phase === TrackingPhase.ARRIVED_AT_DROP
    ) {
      return this.buildSnapshot(target, session);
    } else {
      throw new BadRequestException(
        `Cannot mark arrived while tracking phase is ${session.phase}`,
      );
    }

    const previousPhase = session.phase;
    session.phase = nextPhase;
    session.remainingDistanceM = 0;
    session.etaSeconds = 0;
    session.offRouteStreak = 0;
    session.inGeofenceSinceMs = null;

    await this.prisma.order_tracking_session.update({
      where: { id: session.sessionId },
      data: dbUpdate,
    });

    this.gateway.emitPhaseChanged(
      targetType,
      targetId,
      driverId,
      nextPhase,
      previousPhase,
      nextPhase === TrackingPhase.ARRIVED_AT_PICKUP
        ? 'Driver has arrived at pickup location'
        : 'Driver has arrived at dropoff location',
    );
    this.emitMilestonePush(
      targetType,
      targetId,
      nextPhase === TrackingPhase.ARRIVED_AT_PICKUP
        ? 'Driver Arrived at Pickup'
        : 'Driver Arrived at Dropoff',
      nextPhase === TrackingPhase.ARRIVED_AT_PICKUP
        ? 'Please share your Pickup OTP with the driver'
        : 'Please inspect your vehicle and share your Dropoff OTP',
      nextPhase,
    );

    return this.buildSnapshot(target, session);
  }

  /**
   * Starts the Dropoff navigation leg (`PICKUP_INSPECTION -> EN_ROUTE_TO_DROP`) for FourWay orders.
   * Also populates `order.pickup_time` (previously only set by vendor fulfillment override).
   */
  async startDropoffLegAsync(
    driverId: number,
    targetType: TrackingTargetType,
    targetId: number,
    explicitOrigin?: LatLngPoint,
  ): Promise<TrackingSnapshotDto> {
    const target = await this.targetAdapter.resolveTargetAsync(targetType, targetId);
    if (target.driverId !== driverId) {
      throw new ForbiddenException('You are not the assigned driver for this order');
    }

    if (!target.isFourWay || !target.drop) {
      throw new BadRequestException(
        'Dropoff navigation is only available for FourWay orders with a drop location',
      );
    }

    const session = await this.getOrLoadSessionAsync(targetType, targetId);
    if (!session) {
      throw new NotFoundException('Tracking session not found');
    }

    if (TERMINAL_TRACKING_PHASES.has(session.phase)) {
      throw new BadRequestException(
        `Cannot start dropoff navigation in ${session.phase} phase`,
      );
    }

    if (session.phase === TrackingPhase.EN_ROUTE_TO_DROP) {
      return this.buildSnapshot(target, session);
    }

    const previousPhase = session.phase;
    const now = new Date();

    session.phase = TrackingPhase.EN_ROUTE_TO_DROP;
    session.destLat = target.drop.latitude;
    session.destLng = target.drop.longitude;
    session.encodedPolyline = null;
    session.decodedPolyline = [];
    session.offRouteStreak = 0;
    session.inGeofenceSinceMs = null;
    session.arrivalPromptSentPhase = null;

    await this.prisma.$transaction(async (tx) => {
      await tx.order_tracking_session.update({
        where: { id: session.sessionId },
        data: {
          phase: TrackingPhase.EN_ROUTE_TO_DROP,
          dest_lat: target.drop!.latitude,
          dest_lng: target.drop!.longitude,
          en_route_drop_at: now,
          encoded_polyline: null,
          route_distance_m: null,
          route_duration_s: null,
          route_steps_json: undefined,
          route_computed_at: null,
        },
      });

      if (targetType === TrackingTargetType.ORDER && target.orderId) {
        await tx.order.updateMany({
          where: { id: target.orderId, pickup_time: null },
          data: { pickup_time: now },
        });
      } else if (targetType === TrackingTargetType.LEAD) {
        await tx.lead.updateMany({
          where: { id: targetId, pickup_time: null },
          data: { pickup_time: now },
        });
      }
    });

    this.store.setDriverActiveSession(driverId, targetType, targetId);

    const origin =
      (explicitOrigin && isValidCoordinate(explicitOrigin.lat, explicitOrigin.lng)
        ? explicitOrigin
        : null) ??
      (session.lastLat !== null && session.lastLng !== null
        ? { lat: session.lastLat, lng: session.lastLng }
        : null) ??
      (await this.resolveDriverInitialOriginAsync(driverId)) ??
      (target.pickup
        ? { lat: target.pickup.latitude, lng: target.pickup.longitude }
        : null);

    let route = null as Awaited<ReturnType<RouteService['tryRecomputeSilentlyAsync']>>;
    if (origin && target.drop) {
      route = await this.routeService.tryRecomputeSilentlyAsync(
        session,
        origin,
        'LEG_START',
      );
    }

    this.gateway.emitPhaseChanged(
      targetType,
      targetId,
      driverId,
      TrackingPhase.EN_ROUTE_TO_DROP,
      previousPhase,
      'Vehicle loaded — heading to dropoff location',
    );
    this.emitMilestonePush(
      targetType,
      targetId,
      'Heading to Dropoff',
      'Your vehicle is loaded and on the way to the dropoff location',
      TrackingPhase.EN_ROUTE_TO_DROP,
    );

    if (route) {
      this.gateway.emitRouteUpdated(
        targetType,
        targetId,
        driverId,
        TrackingPhase.EN_ROUTE_TO_DROP,
        route,
        'LEG_START',
      );
    }

    return this.buildSnapshot(target, session);
  }

  /**
   * Driver-requested manual route refresh (cooldown: 15s).
   */
  async forceRerouteAsync(
    driverId: number,
    targetType: TrackingTargetType,
    targetId: number,
    explicitOrigin?: LatLngPoint & { heading?: number },
  ): Promise<TrackingSnapshotDto> {
    const target = await this.targetAdapter.resolveTargetAsync(targetType, targetId);
    if (target.driverId !== driverId) {
      throw new ForbiddenException('You are not the assigned driver for this order');
    }

    const session = await this.getOrLoadSessionAsync(targetType, targetId);
    if (!session || !ACTIVE_NAV_PHASES.has(session.phase)) {
      throw new BadRequestException('No active navigation leg to reroute');
    }

    const nowMs = Date.now();
    if (
      session.lastManualRerouteMs !== null &&
      nowMs - session.lastManualRerouteMs < TRACKING_CONSTANTS.MANUAL_REROUTE_COOLDOWN_MS
    ) {
      throw new BadRequestException(
        'Please wait a few seconds before requesting another route refresh',
      );
    }

    const origin =
      (explicitOrigin && isValidCoordinate(explicitOrigin.lat, explicitOrigin.lng)
        ? { lat: explicitOrigin.lat, lng: explicitOrigin.lng }
        : null) ??
      (session.lastLat !== null && session.lastLng !== null
        ? { lat: session.lastLat, lng: session.lastLng }
        : null) ??
      (await this.resolveDriverInitialOriginAsync(driverId));

    if (!origin || session.destLat === null || session.destLng === null) {
      throw new BadRequestException('Driver origin or destination coordinates unavailable');
    }

    session.lastManualRerouteMs = nowMs;
    const route = await this.routeService.computeAndPersistRouteAsync(
      session,
      origin,
      { lat: session.destLat, lng: session.destLng },
      { includeSteps: true, heading: explicitOrigin?.heading },
    );

    this.gateway.emitRouteUpdated(
      targetType,
      targetId,
      driverId,
      session.phase,
      route,
      'MANUAL',
    );

    return this.buildSnapshot(target, session);
  }

  // ─── Read APIs (Strict Ownership Enforced) ─────────────────────────────────

  async getSnapshotForUserAsync(
    actor: TrackingActor,
    targetType: TrackingTargetType,
    targetId: number,
  ): Promise<TrackingSnapshotDto> {
    const target = await this.targetAdapter.resolveTargetAsync(targetType, targetId);
    this.targetAdapter.assertCanView(actor, target);

    const session = await this.getOrLoadSessionAsync(targetType, targetId);
    return this.buildSnapshot(target, session);
  }

  async getHistoryForUserAsync(
    actor: TrackingActor,
    targetType: TrackingTargetType,
    targetId: number,
  ) {
    const target = await this.targetAdapter.resolveTargetAsync(targetType, targetId);
    this.targetAdapter.assertCanViewHistory(actor, target);

    const session = await this.prisma.order_tracking_session.findUnique({
      where: {
        target_type_target_id: {
          target_type: targetType,
          target_id: targetId,
        },
      },
      include: {
        points: {
          orderBy: { recorded_at: 'asc' },
          take: 5000,
        },
      },
    });

    if (!session) {
      return { sessionId: null, phase: TrackingPhase.SEARCHING_DRIVER, points: [] };
    }

    return {
      sessionId: session.id,
      phase: session.phase,
      points: session.points.map((p) => ({
        lat: p.lat,
        lng: p.lng,
        heading: p.heading,
        speedMps: p.speed_mps,
        phase: p.phase,
        recordedAt: p.recorded_at.toISOString(),
      })),
    };
  }

  async getActiveFleetForUserAsync(actor: TrackingActor) {
    const isAdmin = actor.role === Role.Admin || actor.role === Role.SuperAdmin;
    if (!isAdmin && actor.role !== Role.Vendor) {
      throw new ForbiddenException('Only admins or vendors can view fleet locations');
    }

    const driverRows = await this.prisma.driver_live_location.findMany({
      where: isAdmin
        ? { is_on_duty: true }
        : { is_on_duty: true, driver: { vendor_id: actor.id } },
      include: {
        driver: {
          select: {
            id: true,
            driver_name: true,
            mobile_number: true,
            vendor_id: true,
            vehicle: { select: { id: true, registration_number: true, make: true, model: true } },
          },
        },
      },
      orderBy: { updated_at: 'desc' },
    });

    return driverRows.map((row) => {
      const hot = this.store.getDriverLocation(row.driver_id);
      return {
        driverId: row.driver_id,
        driverName: row.driver.driver_name,
        mobileNumber: row.driver.mobile_number,
        vendorId: row.driver.vendor_id,
        vehicle: row.driver.vehicle,
        lat: hot?.lat ?? row.lat,
        lng: hot?.lng ?? row.lng,
        heading: hot?.heading ?? row.heading,
        speedMps: hot?.speedMps ?? row.speed_mps,
        isOnDuty: hot?.isOnDuty ?? row.is_on_duty,
        activeSessionId: hot?.activeSessionId ?? row.active_session_id,
        recordedAt: new Date(hot?.recordedAtMs ?? row.recorded_at.getTime()).toISOString(),
      };
    });
  }

  // ─── Internal Helpers ──────────────────────────────────────────────────────

  /**
   * Computes actual GPS-driven kilometers from stored breadcrumb points and compares
   * against quoted km (for DMS KmDispute audit verification).
   */
  async getDistanceSummaryForUserAsync(
    actor: TrackingActor,
    targetType: TrackingTargetType,
    targetId: number,
  ) {
    const target = await this.targetAdapter.resolveTargetAsync(targetType, targetId);
    this.targetAdapter.assertCanViewHistory(actor, target);

    const session = await this.prisma.order_tracking_session.findUnique({
      where: {
        target_type_target_id: {
          target_type: targetType,
          target_id: targetId,
        },
      },
      include: {
        points: {
          orderBy: { recorded_at: 'asc' },
          select: { lat: true, lng: true, phase: true, recorded_at: true },
        },
      },
    });

    let quotedKm: number | null = null;
    if (targetType === TrackingTargetType.ORDER && target.orderId) {
      const order = await this.prisma.order.findUnique({
        where: { id: target.orderId },
        select: { meta_data: true },
      });
      const subMeta = (order?.meta_data as any)?.sub_service;
      const rawQuoted =
        subMeta?.total_calculated_distance_int ?? subMeta?.calculated_distance_int;
      const parsed = Number(rawQuoted);
      if (Number.isFinite(parsed) && parsed > 0) quotedKm = parsed;
    }

    if (!session) {
      return {
        sessionId: null,
        targetType,
        targetId,
        phase: TrackingPhase.SEARCHING_DRIVER,
        pointCount: 0,
        actualPickupKm: 0,
        actualDropKm: 0,
        actualTotalKm: 0,
        quotedKm,
        varianceKm: quotedKm !== null ? Number((-quotedKm).toFixed(2)) : null,
      };
    }

    let pickupMeters = 0;
    let dropMeters = 0;
    const pts = session.points;

    for (let i = 1; i < pts.length; i++) {
      const prev = pts[i - 1];
      const curr = pts[i];
      if (!isValidCoordinate(prev.lat, prev.lng) || !isValidCoordinate(curr.lat, curr.lng)) {
        continue;
      }
      const d = haversineMeters(prev.lat, prev.lng, curr.lat, curr.lng);
      // Skip obvious GPS gaps/jumps > 2 km between consecutive breadcrumbs
      if (d > 2_000) continue;
      if (curr.phase === TrackingPhase.EN_ROUTE_TO_DROP || curr.phase === TrackingPhase.ARRIVED_AT_DROP) {
        dropMeters += d;
      } else if (
        curr.phase === TrackingPhase.EN_ROUTE_TO_PICKUP ||
        curr.phase === TrackingPhase.ARRIVED_AT_PICKUP
      ) {
        pickupMeters += d;
      }
    }

    const actualPickupKm = Number((pickupMeters / 1000).toFixed(2));
    const actualDropKm = Number((dropMeters / 1000).toFixed(2));
    const actualTotalKm = Number(((pickupMeters + dropMeters) / 1000).toFixed(2));

    return {
      sessionId: session.id,
      targetType,
      targetId,
      phase: session.phase,
      pointCount: pts.length,
      actualPickupKm,
      actualDropKm,
      actualTotalKm,
      quotedKm,
      varianceKm:
        quotedKm !== null ? Number((actualTotalKm - quotedKm).toFixed(2)) : null,
      enRoutePickupAt: session.en_route_pickup_at,
      arrivedPickupAt: session.arrived_pickup_at,
      enRouteDropAt: session.en_route_drop_at,
      arrivedDropAt: session.arrived_drop_at,
      completedAt: session.completed_at,
    };
  }

  private emitMilestonePush(
    targetType: TrackingTargetType,
    targetId: number,
    title: string,
    body: string,
    phase: TrackingPhase,
  ): void {
    if (!this.pushService?.isConfigured()) return;
    const topic = `order_${targetType}_${targetId}`;
    void this.pushService.sendToTopicAsync(topic, {
      title,
      body,
      data: {
        targetType,
        targetId: String(targetId),
        phase,
      },
    });
  }

  private async getOrLoadSessionAsync(
    targetType: TrackingTargetType,
    targetId: number,
  ): Promise<TrackingSessionHotState | null> {
    const cached = this.store.getSession(targetType, targetId);
    if (cached) return cached;

    const dbRow = await this.prisma.order_tracking_session.findUnique({
      where: {
        target_type_target_id: {
          target_type: targetType,
          target_id: targetId,
        },
      },
    });
    if (!dbRow) return null;

    const hot = this.hydrateHotState(dbRow);
    this.store.setSession(hot);
    if (hot.driverId && !TERMINAL_TRACKING_PHASES.has(hot.phase)) {
      this.store.setDriverActiveSession(hot.driverId, targetType, targetId);
    }
    return hot;
  }

  /**
   * Resolves driver's initial origin coordinate (read-only on shared ServiceArea location!).
   */
  private async resolveDriverInitialOriginAsync(
    driverId: number,
  ): Promise<LatLngPoint | null> {
    const nowMs = Date.now();
    const hot = this.store.getDriverLocation(driverId);
    if (
      hot &&
      isValidCoordinate(hot.lat, hot.lng) &&
      nowMs - hot.recordedAtMs <= TRACKING_CONSTANTS.FRESH_DRIVER_LOCATION_MS
    ) {
      return { lat: hot.lat, lng: hot.lng };
    }

    const dbLive = await this.prisma.driver_live_location.findUnique({
      where: { driver_id: driverId },
    });
    if (
      dbLive &&
      isValidCoordinate(dbLive.lat, dbLive.lng) &&
      nowMs - dbLive.recorded_at.getTime() <= TRACKING_CONSTANTS.FRESH_DRIVER_LOCATION_MS
    ) {
      return { lat: dbLive.lat, lng: dbLive.lng };
    }

    // Fallback: shared ServiceArea pin assigned when creating the driver (READ ONLY!)
    const driver = await this.prisma.driver.findUnique({
      where: { id: driverId },
      select: {
        serviceLocation: {
          select: { latitude: true, longitude: true },
        },
      },
    });

    if (
      driver?.serviceLocation &&
      isValidCoordinate(
        driver.serviceLocation.latitude,
        driver.serviceLocation.longitude,
      )
    ) {
      return {
        lat: driver.serviceLocation.latitude,
        lng: driver.serviceLocation.longitude,
      };
    }

    return null;
  }

  private maybeBufferBreadcrumb(
    session: TrackingSessionHotState,
    lat: number,
    lng: number,
    heading: number | null,
    speedMps: number | null,
    accuracyM: number | null,
    recordedAtMs: number,
  ): void {
    const shouldBuffer =
      session.lastBreadcrumbLat === null ||
      session.lastBreadcrumbLng === null ||
      session.lastBreadcrumbAtMs === null ||
      haversineMeters(
        session.lastBreadcrumbLat,
        session.lastBreadcrumbLng,
        lat,
        lng,
      ) >= TRACKING_CONSTANTS.BREADCRUMB_MIN_DISTANCE_METERS ||
      recordedAtMs - session.lastBreadcrumbAtMs >=
        TRACKING_CONSTANTS.BREADCRUMB_MAX_INTERVAL_MS;

    if (!shouldBuffer) return;

    session.lastBreadcrumbLat = lat;
    session.lastBreadcrumbLng = lng;
    session.lastBreadcrumbAtMs = recordedAtMs;

    this.store.enqueueBreadcrumb({
      sessionId: session.sessionId,
      phase: session.phase,
      lat,
      lng,
      heading,
      speedMps,
      accuracyM,
      recordedAt: new Date(recordedAtMs),
    });
  }

  private hydrateHotState(row: order_tracking_session): TrackingSessionHotState {
    const encodedPolyline = row.encoded_polyline ?? null;
    return {
      sessionId: row.id,
      targetType: row.target_type,
      targetId: row.target_id,
      orderId: row.order_id,
      driverId: row.driver_id,
      customerId: row.customer_id,
      vendorId: row.vendor_id,
      phase: row.phase,
      isFourWay: row.is_four_way,
      destLat: row.dest_lat,
      destLng: row.dest_lng,
      encodedPolyline,
      decodedPolyline: encodedPolyline ? decodeEncodedPolyline(encodedPolyline) : [],
      routeDistanceM: row.route_distance_m,
      routeDurationS: row.route_duration_s,
      routeSteps: Array.isArray(row.route_steps_json) ? (row.route_steps_json as any) : null,
      routeComputedAtMs: row.route_computed_at ? row.route_computed_at.getTime() : null,
      routeVersion: row.route_version ?? 0,
      lastLat: row.last_lat,
      lastLng: row.last_lng,
      lastHeading: row.last_heading,
      lastSpeedMps: row.last_speed_mps,
      lastAccuracyM: row.last_accuracy_m,
      lastSeq: row.last_seq ?? 0,
      lastGpsAtMs: row.last_gps_at ? row.last_gps_at.getTime() : null,
      remainingDistanceM: row.remaining_distance_m,
      etaSeconds: row.eta_seconds,
      etaArrivalAtIso: row.eta_arrival_at ? row.eta_arrival_at.toISOString() : null,
      staleNotified: false,
      offRouteStreak: 0,
      lastRouteAttemptMs: row.route_computed_at ? row.route_computed_at.getTime() : null,
      lastManualRerouteMs: null,
      inGeofenceSinceMs: null,
      arrivalPromptSentPhase: null,
      lastBreadcrumbLat: row.last_lat,
      lastBreadcrumbLng: row.last_lng,
      lastBreadcrumbAtMs: row.last_gps_at ? row.last_gps_at.getTime() : null,
      isRerouting: false,
      dirty: false,
    };
  }

  private buildSnapshot(
    target: Awaited<ReturnType<TrackingTargetAdapter['resolveTargetAsync']>>,
    session: TrackingSessionHotState | null,
  ): TrackingSnapshotDto {
    const nowMs = Date.now();
    const gpsStatus: 'LIVE' | 'STALE' | 'WAITING' =
      session?.lastGpsAtMs == null
        ? 'WAITING'
        : nowMs - session.lastGpsAtMs > TRACKING_CONSTANTS.STALE_GPS_AFTER_MS
        ? 'STALE'
        : 'LIVE';

    return {
      sessionId: session?.sessionId ?? null,
      targetType: target.targetType,
      targetId: target.targetId,
      formattedId: target.formattedId,
      phase: session?.phase ?? TrackingPhase.SEARCHING_DRIVER,
      isFourWay: target.isFourWay,
      driver: target.driver,
      pickup: target.pickup,
      drop: target.drop,
      route:
        session?.encodedPolyline != null
          ? {
              encodedPolyline: session.encodedPolyline,
              distanceM: session.routeDistanceM ?? 0,
              durationS: session.routeDurationS ?? 0,
              steps: session.routeSteps ?? null,
              version: session.routeVersion,
              computedAt: session.routeComputedAtMs
                ? new Date(session.routeComputedAtMs).toISOString()
                : null,
            }
          : null,
      location:
        session && session.lastLat !== null && session.lastLng !== null
          ? {
              lat: session.lastLat,
              lng: session.lastLng,
              heading: session.lastHeading,
              speedMps: session.lastSpeedMps,
              accuracyM: session.lastAccuracyM,
              seq: session.lastSeq,
              recordedAt: session.lastGpsAtMs
                ? new Date(session.lastGpsAtMs).toISOString()
                : null,
              gpsStatus,
            }
          : null,
      eta: {
        remainingDistanceM: session?.remainingDistanceM ?? null,
        etaSeconds: session?.etaSeconds ?? null,
        etaArrivalAt: session?.etaArrivalAtIso ?? null,
      },
      serverTs: nowMs,
    };
  }
}
