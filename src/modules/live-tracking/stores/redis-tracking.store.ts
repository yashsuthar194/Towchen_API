import { Logger } from '@nestjs/common';
import { TrackingTargetType } from '@prisma/client';
import {
  BufferedTrackingPoint,
  DriverLiveHotState,
  TrackingSessionHotState,
  buildSessionKey,
} from '../tracking.types';
import { ITrackingStore } from './tracking-store.interface';
import { InMemoryTrackingStore } from './in-memory-tracking.store';

/**
 * Minimal Redis client contract satisfied by `ioredis` / `redis` without adding
 * a hard runtime dependency when running single-instance on Render.
 */
export interface IRedisClientLike {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, mode?: 'EX', ttlSeconds?: number): Promise<unknown>;
  del(...keys: string[]): Promise<unknown>;
  rpush(key: string, ...values: string[]): Promise<unknown>;
  lrange(key: string, start: number, stop: number): Promise<string[]>;
  sadd(key: string, ...members: string[]): Promise<unknown>;
  srem(key: string, ...members: string[]): Promise<unknown>;
  smembers(key: string): Promise<string[]>;
}

const KEY_PREFIX = 'towchen:trk:';
const SESSION_TTL_SECONDS = 6 * 60 * 60;
const DRIVER_TTL_SECONDS = 12 * 60 * 60;

/**
 * Hybrid Redis-backed TrackingStore ready for multi-instance horizontal scaling.
 *
 * Keeps synchronous O(1) reads/writes via an internal local mirror (so the hot
 * TrackingService path never awaits network hops per GPS tick) while mirroring
 * state asynchronously to Redis for cross-instance visibility & recovery.
 *
 * To activate in production:
 *   1. Install `ioredis` and `@socket.io/redis-adapter`
 *   2. Set `REDIS_URL` in environment
 *   3. Wire a connected client into `new RedisTrackingStore(redisClient)` in `LiveTrackingModule`
 *      and attach the Socket.IO Redis adapter in `main.ts`.
 */
export class RedisTrackingStore extends InMemoryTrackingStore implements ITrackingStore {
  private readonly logger = new Logger(RedisTrackingStore.name);

  constructor(private readonly redis: IRedisClientLike) {
    super();
  }

  override setSession(state: TrackingSessionHotState): void {
    super.setSession(state);
    const key = buildSessionKey(state.targetType, state.targetId);
    const serializable = {
      ...state,
      decodedPolyline: undefined, // re-derived from encodedPolyline on hydrate
    };
    void this.redis
      .set(`${KEY_PREFIX}session:${key}`, JSON.stringify(serializable), 'EX', SESSION_TTL_SECONDS)
      .then(() => this.redis.sadd(`${KEY_PREFIX}active_sessions`, key))
      .catch((err) => this.logger.warn(`Redis setSession failed: ${err?.message ?? err}`));
  }

  override deleteSession(targetType: TrackingTargetType, targetId: number): void {
    super.deleteSession(targetType, targetId);
    const key = buildSessionKey(targetType, targetId);
    void this.redis
      .del(`${KEY_PREFIX}session:${key}`)
      .then(() => this.redis.srem(`${KEY_PREFIX}active_sessions`, key))
      .catch((err) => this.logger.warn(`Redis deleteSession failed: ${err?.message ?? err}`));
  }

  override setDriverLocation(state: DriverLiveHotState): void {
    super.setDriverLocation(state);
    void this.redis
      .set(`${KEY_PREFIX}driver:${state.driverId}`, JSON.stringify(state), 'EX', DRIVER_TTL_SECONDS)
      .then(() => this.redis.sadd(`${KEY_PREFIX}active_drivers`, String(state.driverId)))
      .catch((err) => this.logger.warn(`Redis setDriverLocation failed: ${err?.message ?? err}`));
  }

  override enqueueBreadcrumb(point: BufferedTrackingPoint): void {
    super.enqueueBreadcrumb(point);
    void this.redis
      .rpush(
        `${KEY_PREFIX}breadcrumbs`,
        JSON.stringify({ ...point, recordedAt: point.recordedAt.toISOString() }),
      )
      .catch((err) => this.logger.warn(`Redis enqueueBreadcrumb failed: ${err?.message ?? err}`));
  }

  override drainBreadcrumbs(): BufferedTrackingPoint[] {
    const drained = super.drainBreadcrumbs();
    if (drained.length > 0) {
      void this.redis
        .del(`${KEY_PREFIX}breadcrumbs`)
        .catch((err) => this.logger.warn(`Redis drainBreadcrumbs failed: ${err?.message ?? err}`));
    }
    return drained;
  }

  /**
   * Fetches a shared session snapshot directly from Redis (used by another pod on cold cache miss).
   */
  async loadSharedSessionAsync(
    targetType: TrackingTargetType,
    targetId: number,
  ): Promise<Partial<TrackingSessionHotState> | null> {
    try {
      const raw = await this.redis.get(
        `${KEY_PREFIX}session:${buildSessionKey(targetType, targetId)}`,
      );
      return raw ? (JSON.parse(raw) as Partial<TrackingSessionHotState>) : null;
    } catch (err: any) {
      this.logger.warn(`Redis loadSharedSession failed: ${err?.message ?? err}`);
      return null;
    }
  }
}
