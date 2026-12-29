import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayDisconnect,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { Inject, Injectable, Logger, forwardRef } from '@nestjs/common';
import { Server, Socket } from 'socket.io';
import { Role, TrackingPhase, TrackingTargetType } from '@prisma/client';
import { JwtService } from 'src/services/jwt/jwt.service';
import { TrackingService } from './tracking.service';
import {
  ADMIN_FLEET_ROOM,
  TrackingActor,
  TrackingLocationBroadcast,
  TrackingRoutePayload,
  TrackingSnapshotDto,
  buildDriverTrackRoom,
  buildTrackingRoom,
  buildVendorFleetRoom,
} from './tracking.types';
import { DriverDutyDto, DriverLocationPingDto } from './dto/driver-location-ping.dto';
import { TrackingSubscribePayloadDto } from './dto/tracking-phase.dto';
import { RouteUpdateReason } from './route.service';

const ALLOWED_SOCKET_ROLES: ReadonlySet<Role> = new Set([
  Role.Driver,
  Role.Customer,
  Role.Dealer,
  Role.Vendor,
  Role.Admin,
  Role.SuperAdmin,
]);

/**
 * Dedicated WebSocket gateway for real-time live navigation & customer tracking.
 *
 * Namespace : /tracking (keeps existing /orders dispatch namespace untouched)
 * Auth      : Bearer JWT in socket.handshake.auth.token
 * Rooms     :
 *   - track:{targetType}:{targetId}  (joined ONLY after ownership verification)
 *   - driver:track:{driverId}        (driver control channel)
 *   - vendor:fleet:{vendorId}        (vendor fleet live map)
 *   - admin:fleet                    (admin fleet live map)
 */
@Injectable()
@WebSocketGateway({
  namespace: '/tracking',
  cors: { origin: '*' },
  pingInterval: 15_000,
  pingTimeout: 10_000,
})
export class TrackingGateway implements OnGatewayConnection, OnGatewayDisconnect {
  @WebSocketServer() server: Server;

  private readonly logger = new Logger(TrackingGateway.name);

  constructor(
    private readonly jwtService: JwtService,
    @Inject(forwardRef(() => TrackingService))
    private readonly trackingService: TrackingService,
  ) {}

  async handleConnection(socket: Socket): Promise<void> {
    try {
      const raw = socket.handshake.auth?.token as string | undefined;
      const token = raw?.replace(/^Bearer\s+/i, '').trim();

      if (!token) {
        this.logger.warn(`Tracking WS rejected: no token (socketId=${socket.id})`);
        socket.disconnect();
        return;
      }

      const payload = await this.jwtService.verifyToken(token);
      if (!ALLOWED_SOCKET_ROLES.has(payload.type)) {
        this.logger.warn(
          `Tracking WS rejected: unsupported role=${payload.type} (socketId=${socket.id})`,
        );
        socket.disconnect();
        return;
      }

      const actor: TrackingActor = { id: payload.id, role: payload.type };
      socket.data.actor = actor;

      // Auto-join personal/fleet rooms based on verified role
      if (actor.role === Role.Driver) {
        await socket.join(buildDriverTrackRoom(actor.id));
      } else if (actor.role === Role.Vendor) {
        await socket.join(buildVendorFleetRoom(actor.id));
      } else if (actor.role === Role.Admin || actor.role === Role.SuperAdmin) {
        await socket.join(ADMIN_FLEET_ROOM);
      }

      this.logger.log(
        `Tracking WS connected: ${actor.role}#${actor.id} (socketId=${socket.id})`,
      );
    } catch (error) {
      this.logger.warn(
        `Tracking WS auth failed (socketId=${socket.id}): ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      socket.disconnect();
    }
  }

  handleDisconnect(socket: Socket): void {
    const actor = socket.data?.actor as TrackingActor | undefined;
    this.logger.log(
      `Tracking WS disconnected: ${actor ? `${actor.role}#${actor.id}` : 'unknown'} (socketId=${socket.id})`,
    );
  }

  // ─── Inbound Events ────────────────────────────────────────────────────────

  @SubscribeMessage('tracking:subscribe')
  async handleSubscribe(
    @ConnectedSocket() socket: Socket,
    @MessageBody() payload: TrackingSubscribePayloadDto,
  ) {
    const actor = socket.data?.actor as TrackingActor | undefined;
    if (!actor) return { ok: false, error: 'Unauthorized' };

    try {
      const targetType = payload?.targetType ?? TrackingTargetType.ORDER;
      const targetId = Number(payload?.targetId);
      if (!Number.isInteger(targetId) || targetId <= 0) {
        return { ok: false, error: 'Invalid targetId' };
      }

      const snapshot = await this.trackingService.getSnapshotForUserAsync(
        actor,
        targetType,
        targetId,
      );

      await socket.join(buildTrackingRoom(targetType, targetId));

      const clientSeq = payload?.lastSeq ?? -1;
      const clientRouteVersion = payload?.routeVersion ?? -1;
      const serverSeq = snapshot.location?.seq ?? 0;
      const serverRouteVersion = snapshot.route?.version ?? 0;

      const needsSync =
        clientSeq !== serverSeq || clientRouteVersion !== serverRouteVersion;

      return {
        ok: true,
        needsSync,
        snapshot,
      };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : 'Subscription failed',
      };
    }
  }

  @SubscribeMessage('tracking:unsubscribe')
  async handleUnsubscribe(
    @ConnectedSocket() socket: Socket,
    @MessageBody() payload: { targetType?: TrackingTargetType; targetId?: number },
  ) {
    const targetType = payload?.targetType ?? TrackingTargetType.ORDER;
    const targetId = Number(payload?.targetId);
    if (Number.isInteger(targetId) && targetId > 0) {
      await socket.leave(buildTrackingRoom(targetType, targetId));
    }
    return { ok: true };
  }

  @SubscribeMessage('driver:duty')
  async handleDriverDuty(
    @ConnectedSocket() socket: Socket,
    @MessageBody() dto: DriverDutyDto,
  ) {
    const actor = socket.data?.actor as TrackingActor | undefined;
    if (!actor || actor.role !== Role.Driver) {
      return { ok: false, error: 'Only drivers can update duty status' };
    }

    try {
      const result = await this.trackingService.handleDriverDutyAsync(actor.id, dto);
      return { ok: true, ...result };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : 'Failed to update duty status',
      };
    }
  }

  @SubscribeMessage('driver:location')
  async handleDriverLocation(
    @ConnectedSocket() socket: Socket,
    @MessageBody() ping: DriverLocationPingDto,
  ) {
    const actor = socket.data?.actor as TrackingActor | undefined;
    if (!actor || actor.role !== Role.Driver) {
      return { ok: false, error: 'Only drivers can send location updates' };
    }

    const result = await this.trackingService.handleDriverLocationPingAsync(actor.id, ping);
    return { ok: result.accepted, reason: result.reason };
  }

  // ─── Outbound Broadcasts ───────────────────────────────────────────────────

  emitSessionStarted(
    targetType: TrackingTargetType,
    targetId: number,
    driverId: number | null,
    snapshot: TrackingSnapshotDto,
  ): void {
    if (!this.server) return;
    this.server
      .to(buildTrackingRoom(targetType, targetId))
      .emit('tracking:session_started', snapshot);

    if (driverId) {
      this.server
        .to(buildDriverTrackRoom(driverId))
        .emit('tracking:session_started', snapshot);
    }
  }

  /**
   * Uses volatile.emit so stalled/slow customer sockets never buffer in memory on Render.
   */
  emitLocation(
    targetType: TrackingTargetType,
    targetId: number,
    vendorId: number | null,
    payload: TrackingLocationBroadcast,
  ): void {
    if (!this.server) return;
    this.server
      .to(buildTrackingRoom(targetType, targetId))
      .volatile.emit('tracking:location', payload);

    // Lightweight fleet feed for Admin / Vendor live maps
    this.server.to(ADMIN_FLEET_ROOM).volatile.emit('fleet:location', payload);
    if (vendorId) {
      this.server
        .to(buildVendorFleetRoom(vendorId))
        .volatile.emit('fleet:location', payload);
    }
  }

  emitRouteUpdated(
    targetType: TrackingTargetType,
    targetId: number,
    driverId: number | null,
    phase: TrackingPhase,
    route: TrackingRoutePayload,
    reason: RouteUpdateReason,
  ): void {
    if (!this.server) return;
    const payload = {
      targetType,
      targetId,
      phase,
      routeVersion: route.version,
      polyline: route.encodedPolyline,
      distanceM: route.distanceM,
      durationS: route.durationS,
      steps: route.steps ?? null,
      etaAt: new Date(Date.now() + route.durationS * 1000).toISOString(),
      reason,
    };

    this.server
      .to(buildTrackingRoom(targetType, targetId))
      .emit('tracking:route_updated', payload);

    if (driverId) {
      this.server
        .to(buildDriverTrackRoom(driverId))
        .emit('tracking:route_updated', payload);
    }
  }

  emitPhaseChanged(
    targetType: TrackingTargetType,
    targetId: number,
    driverId: number | null,
    phase: TrackingPhase,
    previousPhase: TrackingPhase,
    message?: string,
  ): void {
    if (!this.server) return;
    const payload = {
      targetType,
      targetId,
      phase,
      previousPhase,
      at: new Date().toISOString(),
      message,
    };

    this.server
      .to(buildTrackingRoom(targetType, targetId))
      .emit('tracking:phase_changed', payload);

    if (driverId) {
      this.server
        .to(buildDriverTrackRoom(driverId))
        .emit('tracking:phase_changed', payload);
    }
  }

  emitArrivalPromptToDriver(
    driverId: number,
    targetType: TrackingTargetType,
    targetId: number,
    phase: TrackingPhase,
    distanceMeters: number,
  ): void {
    if (!this.server) return;
    this.server.to(buildDriverTrackRoom(driverId)).emit('tracking:arrival_prompt', {
      targetType,
      targetId,
      phase,
      distanceMeters: Math.round(distanceMeters),
    });
  }

  emitDriverUnassigned(
    targetType: TrackingTargetType,
    targetId: number,
    previousDriverId: number | null,
    reason?: string,
  ): void {
    if (!this.server) return;
    const payload = {
      targetType,
      targetId,
      phase: TrackingPhase.SEARCHING_DRIVER,
      reason: reason ?? null,
    };

    this.server
      .to(buildTrackingRoom(targetType, targetId))
      .emit('tracking:driver_unassigned', payload);

    if (previousDriverId) {
      this.server
        .to(buildDriverTrackRoom(previousDriverId))
        .emit('tracking:driver_unassigned', payload);
    }
  }

  emitDriverReassigned(
    targetType: TrackingTargetType,
    targetId: number,
    previousDriverId: number | null,
    newDriverId: number,
    snapshot: TrackingSnapshotDto,
  ): void {
    if (!this.server) return;
    this.server
      .to(buildTrackingRoom(targetType, targetId))
      .emit('tracking:driver_reassigned', snapshot);

    if (previousDriverId && previousDriverId !== newDriverId) {
      this.server
        .to(buildDriverTrackRoom(previousDriverId))
        .emit('tracking:driver_unassigned', {
          targetType,
          targetId,
          phase: TrackingPhase.SEARCHING_DRIVER,
          reason: 'Order reassigned to another driver',
        });
    }

    this.server
      .to(buildDriverTrackRoom(newDriverId))
      .emit('tracking:session_started', snapshot);
  }
}
