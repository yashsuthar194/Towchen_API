import { Test, TestingModule } from '@nestjs/testing';
import { ForbiddenException } from '@nestjs/common';
import {
  JourneyType,
  LocationType,
  Role,
  TrackingPhase,
  TrackingTargetType,
} from '@prisma/client';
import { TrackingTargetAdapter } from './adapters/tracking-target.adapter';
import { RedisTrackingStore, IRedisClientLike } from './stores/redis-tracking.store';
import { FcmHttpV1Service } from 'src/services/push/providers/fcm-http-v1.service';
import { PushNotificationService } from 'src/services/push/push.service';
import { TrackingService } from './tracking.service';
import { InMemoryTrackingStore } from './stores/in-memory-tracking.store';
import { RouteService } from './route.service';
import { DispatchService } from '../dispatch/dispatch.service';

describe('Phase 3: Multi-Target Adapter (LEAD & PACKAGE_ORDER)', () => {
  it('resolves LEAD coordinates from JSON start_location_data / end_location_data', async () => {
    const prisma: any = {
      lead: {
        findUnique: jest.fn().mockResolvedValue({
          id: 77,
          formated_id: 'LD0000077',
          order_formated_id: 'LDO0000077',
          customer_id: 12,
          vendor_id: 4,
          driver_id: 9,
          status: 'Booked',
          order_status: 'OtpPending',
          start_location: 'Ahmedabad',
          end_location: 'Surat',
          start_location_data: { latitude: 23.0225, longitude: 72.5714, address: 'Ahmedabad Start' },
          end_location_data: { latitude: 21.1702, longitude: 72.8311, address: 'Surat End' },
          locations: [],
          sub_service: { journey_type: JourneyType.FourWay },
          customer: { full_name: 'Raj', number: '9876543210' },
          driver: { id: 9, driver_name: 'Ravi', mobile_number: '9999999999', average_rating: 4.5 },
          vehicle: { id: 2, make: 'Tata', model: 'Flatbed', registration_number: 'GJ01ZZ9999' },
        }),
      },
    };

    const adapter = new TrackingTargetAdapter(prisma);
    const target = await adapter.resolveTargetAsync(TrackingTargetType.LEAD, 77);

    expect(target.targetType).toBe(TrackingTargetType.LEAD);
    expect(target.pickup?.latitude).toBeCloseTo(23.0225, 4);
    expect(target.drop?.latitude).toBeCloseTo(21.1702, 4);
    expect(target.isFourWay).toBe(true);
    expect(() => adapter.assertCanView({ id: 12, role: Role.Customer }, target)).not.toThrow();
    expect(() => adapter.assertCanView({ id: 99, role: Role.Customer }, target)).toThrow(ForbiddenException);
  });

  it('resolves PACKAGE_ORDER flat coordinates and authorizes owning Dealer', async () => {
    const prisma: any = {
      admin_package_order: {
        findUnique: jest.fn().mockResolvedValue({
          id: 33,
          formated_id: 'PKG0000033',
          dealer_id: 5,
          vendor_id: 4,
          driver_id: 9,
          status: 'Assigned',
          pickup_location_address: 'Pickup Dealer Yard',
          pickup_latitude: 23.04,
          pickup_longitude: 72.58,
          drop_location_address: 'Service Center',
          drop_latitude: 23.09,
          drop_longitude: 72.62,
          customer_name: 'Amit',
          customer_number: '9876500000',
          sub_service: { journey_type: JourneyType.FourWay },
          driver: { id: 9, driver_name: 'Ravi', mobile_number: '9999999999', average_rating: 4.7 },
          assigned_vehicle: { id: 2, make: 'Tata', model: 'Flatbed', registration_number: 'GJ01ZZ9999' },
        }),
      },
    };

    const adapter = new TrackingTargetAdapter(prisma);
    const target = await adapter.resolveTargetAsync(TrackingTargetType.PACKAGE_ORDER, 33);

    expect(target.dealerId).toBe(5);
    expect(target.pickup?.latitude).toBeCloseTo(23.04, 4);
    expect(target.drop?.latitude).toBeCloseTo(23.09, 4);
    expect(() => adapter.assertCanView({ id: 5, role: Role.Dealer }, target)).not.toThrow();
    expect(() => adapter.assertCanView({ id: 6, role: Role.Dealer }, target)).toThrow(ForbiddenException);
  });
});

describe('Phase 3: RedisTrackingStore', () => {
  it('mirrors session writes and deletes to Redis client while preserving O(1) sync reads', async () => {
    const mem = new Map<string, string>();
    const fakeRedis: IRedisClientLike = {
      get: jest.fn(async (k) => mem.get(k) ?? null),
      set: jest.fn(async (k, v) => {
        mem.set(k, v);
      }),
      del: jest.fn(async (...keys) => {
        keys.forEach((k) => mem.delete(k));
      }),
      rpush: jest.fn().mockResolvedValue(1),
      lrange: jest.fn().mockResolvedValue([]),
      sadd: jest.fn().mockResolvedValue(1),
      srem: jest.fn().mockResolvedValue(1),
      smembers: jest.fn().mockResolvedValue([]),
    };

    const store = new RedisTrackingStore(fakeRedis);
    store.setSession({
      sessionId: 1,
      targetType: TrackingTargetType.ORDER,
      targetId: 101,
      orderId: 101,
      driverId: 9,
      customerId: 12,
      vendorId: 4,
      phase: TrackingPhase.EN_ROUTE_TO_PICKUP,
      isFourWay: true,
      destLat: 23.02,
      destLng: 72.57,
      encodedPolyline: null,
      decodedPolyline: [],
      routeDistanceM: null,
      routeDurationS: null,
      routeSteps: null,
      routeComputedAtMs: null,
      routeVersion: 0,
      lastLat: null,
      lastLng: null,
      lastHeading: null,
      lastSpeedMps: null,
      lastAccuracyM: null,
      lastSeq: 0,
      lastGpsAtMs: null,
      remainingDistanceM: null,
      etaSeconds: null,
      etaArrivalAtIso: null,
      staleNotified: false,
      offRouteStreak: 0,
      lastRouteAttemptMs: null,
      lastManualRerouteMs: null,
      inGeofenceSinceMs: null,
      arrivalPromptSentPhase: null,
      lastBreadcrumbLat: null,
      lastBreadcrumbLng: null,
      lastBreadcrumbAtMs: null,
      isRerouting: false,
      dirty: false,
    });

    expect(store.getSession(TrackingTargetType.ORDER, 101)?.sessionId).toBe(1);
    await new Promise((r) => setImmediate(r));
    expect(fakeRedis.set).toHaveBeenCalled();

    store.deleteSession(TrackingTargetType.ORDER, 101);
    expect(store.getSession(TrackingTargetType.ORDER, 101)).toBeNull();
    await new Promise((r) => setImmediate(r));
    expect(fakeRedis.del).toHaveBeenCalled();
  });
});

describe('Phase 3: PushNotificationService (Dormant Safe)', () => {
  const origProject = process.env.FCM_PROJECT_ID;
  const origToken = process.env.FCM_ACCESS_TOKEN;

  afterEach(() => {
    process.env.FCM_PROJECT_ID = origProject;
    process.env.FCM_ACCESS_TOKEN = origToken;
    jest.restoreAllMocks();
  });

  it('safely no-ops when FCM env vars are unset', async () => {
    delete process.env.FCM_PROJECT_ID;
    delete process.env.FCM_ACCESS_TOKEN;
    const provider = new FcmHttpV1Service();
    const push = new PushNotificationService(provider);

    expect(push.isConfigured()).toBe(false);
    await expect(
      push.sendToTopicAsync('order_ORDER_101', { title: 'Test', body: 'Hello' }),
    ).resolves.toEqual({ sent: false, reason: 'push_not_configured' });
  });
});

describe('Phase 3: DMS KmDispute Distance Summary', () => {
  it('computes actualPickupKm, actualDropKm, and variance vs quotedKm', async () => {
    const prisma: any = {
      order: {
        findUnique: jest.fn().mockImplementation(async ({ select }: any) => {
          if (select?.meta_data) {
            return { meta_data: { sub_service: { total_calculated_distance_int: 2.0 } } };
          }
          return {
            id: 101,
            formated_id: 'ORD0000101',
            customer_id: 99,
            vendor_id: 7,
            driver_id: 19,
            status: 'Completed',
            sub_service: { journey_type: JourneyType.FourWay },
            driver: null,
            vehicle: null,
            locations: [{ type: LocationType.Breakdown, latitude: 23.0, longitude: 72.5 }],
          };
        }),
      },
      order_tracking_session: {
        findUnique: jest.fn().mockResolvedValue({
          id: 50,
          phase: TrackingPhase.COMPLETED,
          en_route_pickup_at: new Date('2026-12-29T00:00:00Z'),
          arrived_pickup_at: new Date('2026-12-29T00:05:00Z'),
          en_route_drop_at: new Date('2026-12-29T00:10:00Z'),
          arrived_drop_at: new Date('2026-12-29T00:20:00Z'),
          completed_at: new Date('2026-12-29T00:25:00Z'),
          points: [
            { lat: 23.0, lng: 72.5, phase: TrackingPhase.EN_ROUTE_TO_PICKUP, recorded_at: new Date() },
            { lat: 23.009, lng: 72.5, phase: TrackingPhase.EN_ROUTE_TO_PICKUP, recorded_at: new Date() }, // ~1.0 km
            { lat: 23.009, lng: 72.5, phase: TrackingPhase.EN_ROUTE_TO_DROP, recorded_at: new Date() },
            { lat: 23.018, lng: 72.5, phase: TrackingPhase.EN_ROUTE_TO_DROP, recorded_at: new Date() }, // ~1.0 km
            { lat: 23.027, lng: 72.5, phase: TrackingPhase.EN_ROUTE_TO_DROP, recorded_at: new Date() }, // ~1.0 km
          ],
        }),
      },
    };

    const svc = new TrackingService(
      prisma,
      new InMemoryTrackingStore(),
      new TrackingTargetAdapter(prisma),
      new RouteService({} as any, prisma),
      {} as any,
    );

    const summary = await svc.getDistanceSummaryForUserAsync(
      { id: 1, role: Role.Admin },
      TrackingTargetType.ORDER,
      101,
    );

    expect(summary.actualPickupKm).toBeCloseTo(1.0, 1);
    expect(summary.actualDropKm).toBeCloseTo(2.0, 1);
    expect(summary.actualTotalKm).toBeCloseTo(3.0, 1);
    expect(summary.quotedKm).toBe(2.0);
    expect(summary.varianceKm).toBeCloseTo(1.0, 1);
  });
});

describe('Phase 3: Live-Location-Aware Dispatch (Opt-In Flag)', () => {
  const origFlag = process.env.USE_LIVE_LOCATION_DISPATCH;

  afterEach(() => {
    process.env.USE_LIVE_LOCATION_DISPATCH = origFlag;
  });

  it('prefers fresh driver_live_location when USE_LIVE_LOCATION_DISPATCH=true', async () => {
    process.env.USE_LIVE_LOCATION_DISPATCH = 'true';
    const prisma: any = {
      driver: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 1,
            vendor_id: 10,
            average_rating: 4,
            serviceLocation: { latitude: 23.5, longitude: 72.5 }, // far static pin
          },
          {
            id: 2,
            vendor_id: 20,
            average_rating: 4,
            serviceLocation: { latitude: 23.02, longitude: 72.52 }, // closer static pin
          },
        ]),
      },
      order: { findMany: jest.fn().mockResolvedValue([]) },
      admin_package_order: { findMany: jest.fn().mockResolvedValue([]) },
      driver_live_location: {
        findMany: jest.fn().mockResolvedValue([
          { driver_id: 1, lat: 23.001, lng: 72.501 }, // driver 1 is actually right next to breakdown!
        ]),
      },
    };

    const dispatch = new DispatchService(prisma, {} as any);
    const ranked = await dispatch.rankVendorsByProximityAsync(23.0, 72.5, 1);

    expect(ranked[0].vendorId).toBe(10);
    expect(ranked[0].closestDriverId).toBe(1);
    expect(ranked[0].distanceKm).toBeLessThan(1);
  });

  it('uses static serviceLocation when USE_LIVE_LOCATION_DISPATCH is unset/false', async () => {
    delete process.env.USE_LIVE_LOCATION_DISPATCH;
    const prisma: any = {
      driver: {
        findMany: jest.fn().mockResolvedValue([
          { id: 1, vendor_id: 10, average_rating: 4, serviceLocation: { latitude: 23.5, longitude: 72.5 } },
          { id: 2, vendor_id: 20, average_rating: 4, serviceLocation: { latitude: 23.02, longitude: 72.52 } },
        ]),
      },
      order: { findMany: jest.fn().mockResolvedValue([]) },
      admin_package_order: { findMany: jest.fn().mockResolvedValue([]) },
      driver_live_location: { findMany: jest.fn() },
    };

    const dispatch = new DispatchService(prisma, {} as any);
    const ranked = await dispatch.rankVendorsByProximityAsync(23.0, 72.5, 1);

    expect(prisma.driver_live_location.findMany).not.toHaveBeenCalled();
    expect(ranked[0].vendorId).toBe(20);
  });
});
