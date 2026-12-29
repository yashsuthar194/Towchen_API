import { TrackingTargetType } from '@prisma/client';
import {
  BufferedTrackingPoint,
  DriverLiveHotState,
  TrackingSessionHotState,
} from '../tracking.types';

export const TRACKING_STORE = Symbol('TRACKING_STORE');

/**
 * Abstraction for hot live-tracking state.
 * Default implementation is InMemoryTrackingStore (optimal for single Render instance).
 * Replace with a RedisTrackingStore when horizontally scaling to multiple pods.
 */
export interface ITrackingStore {
  getSession(targetType: TrackingTargetType, targetId: number): TrackingSessionHotState | null;
  getSessionById(sessionId: number): TrackingSessionHotState | null;
  setSession(state: TrackingSessionHotState): void;
  deleteSession(targetType: TrackingTargetType, targetId: number): void;
  getAllActiveSessions(): TrackingSessionHotState[];

  getDriverLocation(driverId: number): DriverLiveHotState | null;
  setDriverLocation(state: DriverLiveHotState): void;
  getAllDriverLocations(): DriverLiveHotState[];

  setDriverActiveSession(driverId: number, targetType: TrackingTargetType, targetId: number): void;
  clearDriverActiveSession(driverId: number): void;
  getDriverActiveSession(driverId: number): TrackingSessionHotState | null;

  enqueueBreadcrumb(point: BufferedTrackingPoint): void;
  drainBreadcrumbs(): BufferedTrackingPoint[];

  markDriverDirty(driverId: number): void;
  drainDirtyDrivers(): DriverLiveHotState[];

  markSessionDirty(sessionId: number): void;
  drainDirtySessions(): TrackingSessionHotState[];
}
