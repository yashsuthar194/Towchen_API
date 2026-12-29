import { Inject, Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { PrismaService } from 'src/core/prisma/prisma.service';
import { ITrackingStore, TRACKING_STORE } from '../stores/tracking-store.interface';
import { TrackingGateway } from '../tracking.gateway';
import { ACTIVE_NAV_PHASES, TRACKING_CONSTANTS } from '../tracking.types';

/**
 * Periodically flushes buffered breadcrumbs and dirty hot snapshots to PostgreSQL,
 * keeping per-ping GPS ingestion completely off the DB hot path.
 * Also notifies subscribed customers if a driver's GPS signal becomes stale (>20s).
 */
@Injectable()
export class TrackingFlushService {
  private readonly logger = new Logger(TrackingFlushService.name);
  private isFlushing = false;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(TRACKING_STORE) private readonly store: ITrackingStore,
    private readonly gateway: TrackingGateway,
  ) {}

  @Interval(TRACKING_CONSTANTS.DB_FLUSH_INTERVAL_MS)
  async flushAndCheckStaleAsync(): Promise<void> {
    if (this.isFlushing) return;
    this.isFlushing = true;

    try {
      await Promise.all([
        this.flushBreadcrumbsAsync(),
        this.flushDirtyDriversAsync(),
        this.flushDirtySessionsAsync(),
      ]);
      this.notifyStaleSessions();
    } catch (error) {
      this.logger.error(
        `Tracking flush failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      this.isFlushing = false;
    }
  }

  private async flushBreadcrumbsAsync(): Promise<void> {
    const points = this.store.drainBreadcrumbs();
    if (points.length === 0) return;

    try {
      await this.prisma.order_tracking_point.createMany({
        data: points.map((p) => ({
          session_id: p.sessionId,
          phase: p.phase,
          lat: p.lat,
          lng: p.lng,
          heading: p.heading,
          speed_mps: p.speedMps,
          accuracy_m: p.accuracyM,
          recorded_at: p.recordedAt,
        })),
      });
    } catch (error) {
      this.logger.warn(
        `Failed to flush ${points.length} tracking breadcrumb(s): ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  private async flushDirtyDriversAsync(): Promise<void> {
    const drivers = this.store.drainDirtyDrivers();
    if (drivers.length === 0) return;

    await Promise.allSettled(
      drivers.map((d) =>
        this.prisma.driver_live_location.upsert({
          where: { driver_id: d.driverId },
          update: {
            lat: d.lat,
            lng: d.lng,
            heading: d.heading,
            speed_mps: d.speedMps,
            accuracy_m: d.accuracyM,
            is_on_duty: d.isOnDuty,
            active_session_id: d.activeSessionId,
            recorded_at: new Date(d.recordedAtMs),
          },
          create: {
            driver_id: d.driverId,
            lat: d.lat,
            lng: d.lng,
            heading: d.heading,
            speed_mps: d.speedMps,
            accuracy_m: d.accuracyM,
            is_on_duty: d.isOnDuty,
            active_session_id: d.activeSessionId,
            recorded_at: new Date(d.recordedAtMs),
          },
        }),
      ),
    );
  }

  private async flushDirtySessionsAsync(): Promise<void> {
    const sessions = this.store.drainDirtySessions();
    if (sessions.length === 0) return;

    await Promise.allSettled(
      sessions.map((s) =>
        this.prisma.order_tracking_session.update({
          where: { id: s.sessionId },
          data: {
            last_lat: s.lastLat,
            last_lng: s.lastLng,
            last_heading: s.lastHeading,
            last_speed_mps: s.lastSpeedMps,
            last_accuracy_m: s.lastAccuracyM,
            last_seq: s.lastSeq,
            last_gps_at: s.lastGpsAtMs ? new Date(s.lastGpsAtMs) : undefined,
            remaining_distance_m: s.remainingDistanceM,
            eta_seconds: s.etaSeconds,
            eta_arrival_at: s.etaArrivalAtIso ? new Date(s.etaArrivalAtIso) : undefined,
          },
        }),
      ),
    );
  }

  private notifyStaleSessions(): void {
    const nowMs = Date.now();
    for (const session of this.store.getAllActiveSessions()) {
      if (!ACTIVE_NAV_PHASES.has(session.phase)) continue;
      if (session.lastLat === null || session.lastLng === null || session.lastGpsAtMs === null) {
        continue;
      }
      if (session.staleNotified) continue;

      if (nowMs - session.lastGpsAtMs > TRACKING_CONSTANTS.STALE_GPS_AFTER_MS) {
        session.staleNotified = true;
        this.gateway.emitLocation(
          session.targetType,
          session.targetId,
          session.vendorId,
          {
            sessionId: session.sessionId,
            driverId: session.driverId,
            targetType: session.targetType,
            targetId: session.targetId,
            phase: session.phase,
            lat: session.lastLat,
            lng: session.lastLng,
            h: session.lastHeading !== null ? Math.round(session.lastHeading) : null,
            s: 0,
            ts: session.lastGpsAtMs,
            seq: session.lastSeq,
            remainM: session.remainingDistanceM,
            etaS: session.etaSeconds,
            etaAt: session.etaArrivalAtIso,
            gpsStatus: 'STALE',
          },
        );
      }
    }
  }
}
