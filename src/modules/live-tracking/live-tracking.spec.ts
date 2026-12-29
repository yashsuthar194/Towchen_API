import {
  BadRequestException,
  ForbiddenException,
  InternalServerErrorException,
} from '@nestjs/common';
import {
  JourneyType,
  LocationType,
  Role,
  TrackingPhase,
  TrackingTargetType,
} from '@prisma/client';
import { GoogleMapsService } from 'src/services/maps/providers/google-maps.service';
import { InMemoryTrackingStore } from './stores/in-memory-tracking.store';
import { TrackingTargetAdapter } from './adapters/tracking-target.adapter';
import { RouteService } from './route.service';
import { TrackingService } from './tracking.service';
import {
  decodeEncodedPolyline,
  estimateRemainingEtaSeconds,
  haversineMeters,
  isValidCoordinate,
  projectPointOntoPolyline,
} from './utils/geo.util';

// Standard Google sample polyline: (38.5,-120.2) -> (40.7,-120.95) -> (43.252,-126.453)
const SAMPLE_POLYLINE = '_p~iF~ps|U_ulLnnqC_mqNvxq`@';

describe('LiveTracking utilities', () => {
  it('validates coordinates and rejects (0,0) / out-of-range', () => {
    expect(isValidCoordinate(23.0225, 72.5714)).toBe(true);
    expect(isValidCoordinate(0, 0)).toBe(false);
    expect(isValidCoordinate(95, 72.5)).toBe(false);
    expect(isValidCoordinate(NaN, 72.5)).toBe(false);
  });

  it('decodes Google encoded polylines accurately', () => {
    const pts = decodeEncodedPolyline(SAMPLE_POLYLINE);
    expect(pts).toHaveLength(3);
    expect(pts[0].lat).toBeCloseTo(38.5, 4);
    expect(pts[0].lng).toBeCloseTo(-120.2, 4);
    expect(pts[2].lat).toBeCloseTo(43.252, 4);
    expect(pts[2].lng).toBeCloseTo(-126.453, 4);
  });

  it('computes projection distance and remaining distance along polyline', () => {
    const line = [
      { lat: 23.0, lng: 72.5 },
      { lat: 23.01, lng: 72.5 },
    ];
    const onRoute = projectPointOntoPolyline({ lat: 23.005, lng: 72.5 }, line);
    expect(onRoute).not.toBeNull();
    expect(onRoute!.closestDistanceMeters).toBeLessThan(5);
    expect(onRoute!.remainingDistanceMeters).toBeGreaterThan(500);
    expect(onRoute!.remainingDistanceMeters).toBeLessThan(600);

    const offRoute = projectPointOntoPolyline({ lat: 23.005, lng: 72.502 }, line);
    expect(offRoute!.closestDistanceMeters).toBeGreaterThan(150);
  });

  it('scales remaining ETA smoothly from route duration', () => {
    expect(estimateRemainingEtaSeconds(0, 1000, 120)).toBe(0);
    expect(estimateRemainingEtaSeconds(500, 1000, 120)).toBe(60);
    expect(estimateRemainingEtaSeconds(1000, 1000, 120)).toBe(120);
  });
});

describe('RouteService auto-recompute heuristics', () => {
  const makeSession = (overrides: any = {}) => ({
    sessionId: 1,
    targetType: TrackingTargetType.ORDER,
    targetId: 10,
    orderId: 10,
    driverId: 5,
    customerId: 9,
    vendorId: 2,
    phase: TrackingPhase.EN_ROUTE_TO_PICKUP,
    isFourWay: true,
    destLat: 23.03,
    destLng: 72.58,
    encodedPolyline: 'abc',
    decodedPolyline: [
      { lat: 23.02, lng: 72.57 },
      { lat: 23.03, lng: 72.58 },
    ],
    routeDistanceM: 1500,
    routeDurationS: 300,
    routeSteps: null,
    routeComputedAtMs: 1_000,
    routeVersion: 1,
    lastLat: 23.02,
    lastLng: 72.57,
    lastHeading: 0,
    lastSpeedMps: 10,
    lastAccuracyM: 5,
    lastSeq: 1,
    lastGpsAtMs: 1_000,
    remainingDistanceM: 1500,
    etaSeconds: 300,
    etaArrivalAtIso: null,
    staleNotified: false,
    offRouteStreak: 0,
    lastRouteAttemptMs: 1_000,
    lastManualRerouteMs: null,
    inGeofenceSinceMs: null,
    arrivalPromptSentPhase: null,
    lastBreadcrumbLat: null,
    lastBreadcrumbLng: null,
    lastBreadcrumbAtMs: null,
    isRerouting: false,
    dirty: false,
    ...overrides,
  });

  it('requires 2 consecutive off-route pings (>75m) and respects 20s cooldown', () => {
    const routeService = new RouteService({} as any, {} as any);
    const session = makeSession();

    expect(routeService.evaluateAutoRecomputeReason(session, 90, 1200, 10, 30_000)).toBeNull();
    expect(session.offRouteStreak).toBe(1);

    // Within 20s cooldown? Wait 30_000 - 1_000 = 29s >= 20s so second ping triggers OFF_ROUTE
    expect(routeService.evaluateAutoRecomputeReason(session, 95, 1200, 10, 32_000)).toBe('OFF_ROUTE');
  });

  it('triggers TRAFFIC_REFRESH after 60s when moving and >300m away, skips when close', () => {
    const routeService = new RouteService({} as any, {} as any);
    const session = makeSession({ routeComputedAtMs: 1_000, lastRouteAttemptMs: 1_000 });

    expect(routeService.evaluateAutoRecomputeReason(session, 10, 1000, 8, 50_000)).toBeNull();
    expect(routeService.evaluateAutoRecomputeReason(session, 10, 1000, 8, 65_000)).toBe(
      'TRAFFIC_REFRESH',
    );
    expect(routeService.evaluateAutoRecomputeReason(session, 10, 200, 8, 65_000)).toBeNull();
  });
});

describe('TrackingService', () => {
  const buildMocks = (orderOverride: any = {}) => {
    const store = new InMemoryTrackingStore();
    const baseOrder = {
      id: 101,
      formated_id: 'ORD0000101',
      customer_id: 99,
      vendor_id: 7,
      driver_id: 19,
      status: 'OtpPending',
      sub_service: { journey_type: JourneyType.FourWay },
      driver: {
        id: 19,
        driver_name: 'Ramesh',
        mobile_number: '9999999999',
        driver_image_url: null,
        average_rating: 4.8,
      },
      vehicle: {
        id: 3,
        make: 'Tata',
        model: 'Flatbed',
        registration_number: 'GJ01AB1234',
      },
      locations: [
        {
          type: LocationType.Breakdown,
          address: 'Pickup Rd',
          latitude: 23.025,
          longitude: 72.575,
          contact_name: 'Cust',
          contact_number: '8888888888',
        },
        {
          type: LocationType.Drop,
          address: 'Drop Rd',
          latitude: 23.065,
          longitude: 72.605,
          contact_name: 'Workshop',
          contact_number: '7777777777',
        },
      ],
      ...orderOverride,
    };

    const prisma: any = {
      order: {
        findUnique: jest.fn().mockResolvedValue(baseOrder),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      order_tracking_session: {
        upsert: jest.fn().mockImplementation(async ({ create, update }: any) => ({
          id: 50,
          target_type: TrackingTargetType.ORDER,
          target_id: 101,
          order_id: 101,
          driver_id: update?.driver_id ?? create?.driver_id ?? 19,
          customer_id: 99,
          vendor_id: 7,
          phase: update?.phase ?? create?.phase ?? TrackingPhase.EN_ROUTE_TO_PICKUP,
          is_four_way: baseOrder.sub_service.journey_type === JourneyType.FourWay,
          dest_lat: update?.dest_lat ?? create?.dest_lat ?? 23.025,
          dest_lng: update?.dest_lng ?? create?.dest_lng ?? 72.575,
          encoded_polyline: null,
          route_distance_m: null,
          route_duration_s: null,
          route_steps_json: null,
          route_computed_at: null,
          route_version: 0,
          last_lat: null,
          last_lng: null,
          last_heading: null,
          last_speed_mps: null,
          last_accuracy_m: null,
          last_seq: 0,
          last_gps_at: null,
          remaining_distance_m: null,
          eta_seconds: null,
          eta_arrival_at: null,
          created_at: new Date(),
          updated_at: new Date(),
        })),
        findUnique: jest.fn().mockResolvedValue(null),
        update: jest.fn().mockResolvedValue({}),
      },
      driver_live_location: {
        findUnique: jest.fn().mockResolvedValue(null),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      driver: {
        findUnique: jest.fn().mockResolvedValue({
          serviceLocation: { latitude: 23.01, longitude: 72.56 },
        }),
      },
      $transaction: jest.fn().mockImplementation(async (fn: any) => fn(prisma)),
    };

    const maps: any = {
      computeRouteAsync: jest.fn().mockResolvedValue({
        encodedPolyline: SAMPLE_POLYLINE,
        distanceMeters: 2400,
        durationSeconds: 420,
        steps: [{ instruction: 'Head north', distanceMeters: 500, durationSeconds: 80 }],
      }),
    };

    const gateway: any = {
      emitSessionStarted: jest.fn(),
      emitLocation: jest.fn(),
      emitRouteUpdated: jest.fn(),
      emitPhaseChanged: jest.fn(),
      emitArrivalPromptToDriver: jest.fn(),
      emitDriverUnassigned: jest.fn(),
      emitDriverReassigned: jest.fn(),
    };

    const adapter = new TrackingTargetAdapter(prisma);
    const routeService = new RouteService(maps, prisma);
    const service = new TrackingService(prisma, store, adapter, routeService, gateway);

    return { service, store, prisma, maps, gateway };
  };

  it('uses shared driver.serviceLocation READ-ONLY as initial origin when no live GPS exists', async () => {
    const { service, maps, gateway } = buildMocks();

    const snapshot = await service.startPickupLegForOrderAsync(101, 19);

    expect(snapshot?.phase).toBe(TrackingPhase.EN_ROUTE_TO_PICKUP);
    expect(maps.computeRouteAsync).toHaveBeenCalledWith(
      { lat: 23.01, lng: 72.56 },
      { lat: 23.025, lng: 72.575 },
      expect.any(Object),
    );
    expect(gateway.emitSessionStarted).toHaveBeenCalledTimes(1);
  });

  it('filters noisy/stale/teleport pings and emits arrival prompt after 15s in geofence', async () => {
    const { service, gateway } = buildMocks();
    await service.startPickupLegForOrderAsync(101, 19);

    const t0 = Date.now();
    // First fix accepted even with coarse accuracy
    const p1 = await service.handleDriverLocationPingAsync(19, {
      lat: 23.0251,
      lng: 72.5751,
      h: 90,
      s: 0.4,
      a: 60,
      ts: t0,
      seq: 1,
    });
    expect(p1.accepted).toBe(true);
    expect(gateway.emitLocation).toHaveBeenCalledTimes(1);

    // Subsequent low accuracy rejected
    const lowAcc = await service.handleDriverLocationPingAsync(19, {
      lat: 23.0251,
      lng: 72.5751,
      h: 90,
      s: 5,
      a: 80,
      ts: t0 + 3000,
      seq: 2,
    });
    expect(lowAcc).toEqual({ accepted: false, reason: 'low_accuracy' });

    // Out-of-order seq rejected
    const staleSeq = await service.handleDriverLocationPingAsync(19, {
      lat: 23.0251,
      lng: 72.5751,
      h: 90,
      s: 5,
      a: 10,
      ts: t0 + 4000,
      seq: 1,
    });
    expect(staleSeq).toEqual({ accepted: false, reason: 'stale_seq' });

    // Teleport spike rejected (~11 km in 2s)
    const teleport = await service.handleDriverLocationPingAsync(19, {
      lat: 23.1251,
      lng: 72.5751,
      h: 0,
      s: 10,
      a: 5,
      ts: t0 + 2000,
      seq: 2,
    });
    expect(teleport).toEqual({ accepted: false, reason: 'teleport_spike' });

    // Dwell >= 15s inside 100m geofence triggers arrival prompt once
    jest.spyOn(Date, 'now').mockReturnValue(t0 + 16_000);
    const p2 = await service.handleDriverLocationPingAsync(19, {
      lat: 23.025,
      lng: 72.575,
      h: 120,
      s: 0.2,
      a: 8,
      ts: t0 + 16_000,
      seq: 2,
    });
    expect(p2.accepted).toBe(true);
    expect(gateway.emitArrivalPromptToDriver).toHaveBeenCalledTimes(1);
    jest.restoreAllMocks();
  });

  it('enforces ownership on tracking snapshot access', async () => {
    const { service } = buildMocks();
    await service.startPickupLegForOrderAsync(101, 19);

    await expect(
      service.getSnapshotForUserAsync({ id: 99, role: Role.Customer }, TrackingTargetType.ORDER, 101),
    ).resolves.toBeDefined();

    await expect(
      service.getSnapshotForUserAsync({ id: 999, role: Role.Customer }, TrackingTargetType.ORDER, 101),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      service.getSnapshotForUserAsync({ id: 123, role: Role.Driver }, TrackingTargetType.ORDER, 101),
    ).rejects.toThrow(ForbiddenException);
  });

  it('sets pickup_time and computes Drop route on startDropoffLegAsync; rejects ThreeWay', async () => {
    const { service, prisma, maps, gateway } = buildMocks();
    await service.startPickupLegForOrderAsync(101, 19);

    const snap = await service.startDropoffLegAsync(19, TrackingTargetType.ORDER, 101, {
      lat: 23.025,
      lng: 72.575,
    });
    expect(snap.phase).toBe(TrackingPhase.EN_ROUTE_TO_DROP);
    expect(prisma.order.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 101, pickup_time: null },
      }),
    );
    expect(maps.computeRouteAsync).toHaveBeenLastCalledWith(
      { lat: 23.025, lng: 72.575 },
      { lat: 23.065, lng: 72.605 },
      expect.any(Object),
    );
    expect(gateway.emitRouteUpdated).toHaveBeenCalled();

    const threeWay = buildMocks({
      sub_service: { journey_type: JourneyType.ThreeWay },
      locations: [
        {
          type: LocationType.Breakdown,
          address: 'Pickup Rd',
          latitude: 23.025,
          longitude: 72.575,
        },
      ],
    });
    await threeWay.service.startPickupLegForOrderAsync(101, 19);
    await expect(
      threeWay.service.startDropoffLegAsync(19, TrackingTargetType.ORDER, 101),
    ).rejects.toThrow(BadRequestException);
  });

  it('resets session to SEARCHING_DRIVER and emits unassigned when driver cancels', async () => {
    const { service, store, gateway } = buildMocks();
    await service.startPickupLegForOrderAsync(101, 19);

    await service.handleDriverCancelledOrderAsync(101, 'Truck breakdown');

    expect(store.getDriverActiveSession(19)).toBeNull();
    expect(gateway.emitDriverUnassigned).toHaveBeenCalledWith(
      TrackingTargetType.ORDER,
      101,
      19,
      'Truck breakdown',
    );
  });
});

describe('GoogleMapsService (no mock fallback + Routes API v2)', () => {
  const configMock: any = {
    maps: {
      placesApiKey: 'test-places-key',
      geocodeApiKey: 'test-geocode-key',
      routesApiKey: 'test-routes-key',
    },
  };

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('throws InternalServerErrorException on Routes API v2 failure (no mock data)', async () => {
    jest.spyOn(global, 'fetch' as any).mockResolvedValue({
      ok: false,
      status: 403,
      statusText: 'Forbidden',
      json: async () => ({ error: { message: 'Routes API not enabled' } }),
    });

    const svc = new GoogleMapsService(configMock);
    await expect(
      svc.computeRouteAsync({ lat: 23.02, lng: 72.57 }, { lat: 23.05, lng: 72.6 }),
    ).rejects.toThrow(InternalServerErrorException);
  });

  it('parses Google Routes API v2 response including polyline, distance, duration, and steps', async () => {
    jest.spyOn(global, 'fetch' as any).mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        routes: [
          {
            distanceMeters: 4230,
            duration: '615s',
            polyline: { encodedPolyline: SAMPLE_POLYLINE },
            legs: [
              {
                steps: [
                  {
                    distanceMeters: 300,
                    staticDuration: '45s',
                    navigationInstruction: {
                      maneuver: 'TURN_RIGHT',
                      instructions: 'Turn right onto SG Highway',
                    },
                    startLocation: { latLng: { latitude: 23.02, longitude: 72.57 } },
                    endLocation: { latLng: { latitude: 23.023, longitude: 72.571 } },
                  },
                ],
              },
            ],
          },
        ],
      }),
    });

    const svc = new GoogleMapsService(configMock);
    const result = await svc.computeRouteAsync(
      { lat: 23.02, lng: 72.57 },
      { lat: 23.05, lng: 72.6 },
      { includeSteps: true, heading: 90 },
    );

    expect(result.encodedPolyline).toBe(SAMPLE_POLYLINE);
    expect(result.distanceMeters).toBe(4230);
    expect(result.durationSeconds).toBe(615);
    expect(result.steps?.[0].instruction).toBe('Turn right onto SG Highway');
    expect(result.steps?.[0].maneuver).toBe('TURN_RIGHT');
  });

  it('throws InternalServerErrorException on placeAutocomplete failure instead of Mumbai mock', async () => {
    const svc = new GoogleMapsService(configMock);
    jest.spyOn((svc as any).client, 'placeAutocomplete').mockRejectedValue(
      new Error('REQUEST_DENIED'),
    );

    await expect(svc.searchPredictionsAsync('Ahmedabad')).rejects.toThrow(
      InternalServerErrorException,
    );
  });
});
