import { Injectable } from '@nestjs/common';
import { TrackingTargetType } from '@prisma/client';
import { ITrackingStore } from './tracking-store.interface';
import {
  BufferedTrackingPoint,
  DriverLiveHotState,
  TrackingSessionHotState,
  buildSessionKey,
} from '../tracking.types';

/** Safety cap to bound RAM usage if Postgres becomes temporarily unreachable. */
const MAX_BREADCRUMB_BUFFER_SIZE = 10_000;

@Injectable()
export class InMemoryTrackingStore implements ITrackingStore {
  private readonly sessionsByKey = new Map<string, TrackingSessionHotState>();
  private readonly sessionKeyById = new Map<number, string>();
  private readonly driverLocations = new Map<number, DriverLiveHotState>();
  private readonly driverActiveSessionKey = new Map<number, string>();

  private breadcrumbBuffer: BufferedTrackingPoint[] = [];
  private readonly dirtyDriverIds = new Set<number>();
  private readonly dirtySessionIds = new Set<number>();

  getSession(
    targetType: TrackingTargetType,
    targetId: number,
  ): TrackingSessionHotState | null {
    return this.sessionsByKey.get(buildSessionKey(targetType, targetId)) ?? null;
  }

  getSessionById(sessionId: number): TrackingSessionHotState | null {
    const key = this.sessionKeyById.get(sessionId);
    if (!key) return null;
    return this.sessionsByKey.get(key) ?? null;
  }

  setSession(state: TrackingSessionHotState): void {
    const key = buildSessionKey(state.targetType, state.targetId);
    this.sessionsByKey.set(key, state);
    this.sessionKeyById.set(state.sessionId, key);
  }

  deleteSession(targetType: TrackingTargetType, targetId: number): void {
    const key = buildSessionKey(targetType, targetId);
    const existing = this.sessionsByKey.get(key);
    if (existing) {
      this.sessionKeyById.delete(existing.sessionId);
      this.dirtySessionIds.delete(existing.sessionId);
      if (
        existing.driverId !== null &&
        this.driverActiveSessionKey.get(existing.driverId) === key
      ) {
        this.driverActiveSessionKey.delete(existing.driverId);
      }
    }
    this.sessionsByKey.delete(key);
  }

  getAllActiveSessions(): TrackingSessionHotState[] {
    return Array.from(this.sessionsByKey.values());
  }

  getDriverLocation(driverId: number): DriverLiveHotState | null {
    return this.driverLocations.get(driverId) ?? null;
  }

  setDriverLocation(state: DriverLiveHotState): void {
    this.driverLocations.set(state.driverId, state);
  }

  getAllDriverLocations(): DriverLiveHotState[] {
    return Array.from(this.driverLocations.values());
  }

  setDriverActiveSession(
    driverId: number,
    targetType: TrackingTargetType,
    targetId: number,
  ): void {
    const key = buildSessionKey(targetType, targetId);
    this.driverActiveSessionKey.set(driverId, key);
    const driver = this.driverLocations.get(driverId);
    const session = this.sessionsByKey.get(key);
    if (driver) {
      driver.activeSessionKey = key;
      driver.activeSessionId = session?.sessionId ?? null;
    }
  }

  clearDriverActiveSession(driverId: number): void {
    this.driverActiveSessionKey.delete(driverId);
    const driver = this.driverLocations.get(driverId);
    if (driver) {
      driver.activeSessionKey = null;
      driver.activeSessionId = null;
    }
  }

  getDriverActiveSession(driverId: number): TrackingSessionHotState | null {
    const key = this.driverActiveSessionKey.get(driverId);
    if (!key) return null;
    return this.sessionsByKey.get(key) ?? null;
  }

  enqueueBreadcrumb(point: BufferedTrackingPoint): void {
    if (this.breadcrumbBuffer.length >= MAX_BREADCRUMB_BUFFER_SIZE) {
      this.breadcrumbBuffer.shift();
    }
    this.breadcrumbBuffer.push(point);
  }

  drainBreadcrumbs(): BufferedTrackingPoint[] {
    if (this.breadcrumbBuffer.length === 0) return [];
    const drained = this.breadcrumbBuffer;
    this.breadcrumbBuffer = [];
    return drained;
  }

  markDriverDirty(driverId: number): void {
    this.dirtyDriverIds.add(driverId);
  }

  drainDirtyDrivers(): DriverLiveHotState[] {
    if (this.dirtyDriverIds.size === 0) return [];
    const result: DriverLiveHotState[] = [];
    for (const driverId of this.dirtyDriverIds) {
      const state = this.driverLocations.get(driverId);
      if (state) result.push({ ...state });
    }
    this.dirtyDriverIds.clear();
    return result;
  }

  markSessionDirty(sessionId: number): void {
    this.dirtySessionIds.add(sessionId);
  }

  drainDirtySessions(): TrackingSessionHotState[] {
    if (this.dirtySessionIds.size === 0) return [];
    const result: TrackingSessionHotState[] = [];
    for (const sessionId of this.dirtySessionIds) {
      const session = this.getSessionById(sessionId);
      if (session) {
        session.dirty = false;
        result.push({ ...session });
      }
    }
    this.dirtySessionIds.clear();
    return result;
  }
}
