import { Injectable, BadRequestException } from '@nestjs/common';
import { PrismaService } from 'src/core/prisma/prisma.service';
import { MapsService } from 'src/services/maps/maps.service';
import {
  AvailabilityStatus,
  DispatchType,
  DriverStatus,
  LocationCategory,
  OrderStatus,
  driver,
  location,
} from '@prisma/client';
import { Utility } from 'src/shared/helper/utility';
import { ServiceArrivalEstimateDto } from '../location/dto/order-estimate-response.dto';

/** Maximum number of driver locations sent to the Distance Matrix API in one batch. */
const PROXIMITY_PRE_FILTER_LIMIT = 10;

// ─── Vendor Proximity Ranking ────────────────────────────────────────────────

/**
 * Result entry returned by rankVendorsByProximityAsync.
 * Represents one vendor's best position in the dispatch queue.
 */
export interface VendorRankEntry {
  /** Vendor to notify at this rank */
  vendorId: number;
  /** The specific driver whose start_location placed this vendor in this rank */
  closestDriverId: number;
  /** Straight-line distance (km) from that driver's start_location to the breakdown */
  distanceKm: number;
}

@Injectable()
export class DispatchService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly mapsService: MapsService,
  ) {}

  /**
   * Finds the arrival estimate (distance and time) for the nearest available driver
   * providing a specific service.
   *
   * @param serviceId - The ID of the service to find drivers for
   * @param destinationLat - Latitude of the breakdown point
   * @param destinationLng - Longitude of the breakdown point
   * @returns Estimate details or null if no available driver is found
   */
  async getNearestServiceArrivalEstimate(
    serviceId: number,
    destinationLat: number,
    destinationLng: number,
  ): Promise<ServiceArrivalEstimateDto | null> {
    const drivers = await this.getAvailableDriversByServiceId(serviceId);
    if (drivers.length === 0) return null;

    return this.calculateArrivalEstimateForDrivers(drivers, destinationLat, destinationLng);
  }

  /**
   * Fetches all available drivers (with a registered start location) for a specific service.
   */
  async getAvailableDriversByServiceId(serviceId: number) {
    return this.prisma.driver.findMany({
      where: {
        is_deleted: false,
        availability_status: AvailabilityStatus.Available,
        vendor: {
          service_ids: { has: serviceId },
        },
        serviceLocation: {
          isNot: null,
        },
      },
      include: {
        serviceLocation: true,
      },
    });
  }

  /**
   * Fetches all available drivers grouped by multiple service IDs.
   * Optimized for batch processing of estimates.
   */
  async getAvailableDriversByServiceIds(serviceIds: number[]) {
    const drivers = await this.prisma.driver.findMany({
      where: {
        is_deleted: false,
        availability_status: AvailabilityStatus.Available,
        vendor: {
          service_ids: { hasSome: serviceIds },
        },
        serviceLocation: {
          isNot: null,
        },
      },
      include: {
        serviceLocation: true,
        vendor: { select: { service_ids: true } },
      },
    });

    const driversByService = new Map<number, (driver & { serviceLocation: location | null })[]>();

    for (const driver of drivers) {
      for (const serviceId of driver.vendor.service_ids) {
        if (!serviceIds.includes(serviceId)) continue;
        const list = driversByService.get(serviceId) ?? [];
        list.push(driver);
        driversByService.set(serviceId, list);
      }
    }

    return driversByService;
  }

  /**
   * Core logic to find the best ETA from a list of candidate drivers using a two-phase filter:
   * Phase 1: Haversine distance (fast, in-process)
   * Phase 2: Google Distance Matrix (accurate, road-aware)
   */
  async calculateArrivalEstimateForDrivers(
    drivers: (driver & { serviceLocation: location | null })[],
    destLat: number,
    destLng: number,
  ): Promise<ServiceArrivalEstimateDto | null> {
    // Phase 1: Pre-filter using straight-line distance
    const candidates = drivers
      .filter((d) => d.serviceLocation)
      .map((d) => ({
        driver: d,
        linearDistance: Utility.calculateHaversineDistanceKm(
          d.serviceLocation!.latitude,
          d.serviceLocation!.longitude,
          destLat,
          destLng,
        ),
      }))
      .sort((a, b) => {
        const diff = a.linearDistance - b.linearDistance;
        if (diff !== 0) return diff;
        // Tie-breaker: Highest average rating first
        return (b.driver.average_rating || 0) - (a.driver.average_rating || 0);
      })
      .slice(0, PROXIMITY_PRE_FILTER_LIMIT);

    if (candidates.length === 0) return null;

    // Phase 2: Batch road distance/time lookup
    const origins = candidates.map((c) => ({
      lat: c.driver.serviceLocation!.latitude,
      lng: c.driver.serviceLocation!.longitude,
    }));

    const matrixResults = await this.mapsService.getDistanceMatrixByCoordinatesAsync(
      origins,
      destLat,
      destLng,
    );

    let bestResult: ServiceArrivalEstimateDto | null = null;
    let minSeconds = Infinity;

    for (let i = 0; i < matrixResults.length; i++) {
      const result = matrixResults[i];
      if (result.status !== 'OK' || !result.travel_time || !result.distance) continue;

      const seconds = result.traffic_aware_duration?.raw_value ?? result.travel_time.raw_value;
      if (seconds < minSeconds) {
        minSeconds = seconds;
        bestResult = {
          distance: result.distance,
          eta: result.travel_time,
          traffic_aware_eta: result.traffic_aware_duration ?? undefined,
          vendor_id: candidates[i].driver.vendor_id,
          driver_id: candidates[i].driver.id,
        };
      }
    }

    return bestResult;
  }

  // ─── Dispatch Ranking ───────────────────────────────────────────────────────

  /**
   * Ranks all vendors by how close their nearest available driver is to the
   * given breakdown location.
   *
   * Algorithm:
   *   1. Fetch all Available drivers whose sub_service_id matches the order
   *      and who have a start_location registered.
   *   2. Compute the Haversine distance for each driver.
   *   3. Group by vendor — keep the minimum-distance driver per vendor.
   *   4. Sort vendors ascending by that minimum distance.
   *
   * Uses Haversine only (no Google Distance Matrix) to avoid API costs at
   * order-creation time. The Distance Matrix is reserved for the customer-
   * facing ETA estimate endpoint.
   *
   * @param breakdownLat  Latitude of the customer's breakdown location
   * @param breakdownLng  Longitude of the customer's breakdown location
   * @param subServiceId  Filters drivers to only those handling this sub-service
   * @returns Array sorted ascending by distance (closest vendor first)
   */
  async rankVendorsByProximityAsync(
    breakdownLat: number,
    breakdownLng: number,
    subServiceId: number,
  ): Promise<VendorRankEntry[]> {
    // 1. Fetch all eligible Available drivers with a registered service_location
    const drivers = await this.prisma.driver.findMany({
      where: {
        is_deleted: false,
        sub_service_id: subServiceId,
        status: DriverStatus.Available,
        availability_status: AvailabilityStatus.Available,
        serviceLocation: {
          isNot: null,
        },
      },
      select: {
        id: true,
        vendor_id: true,
        average_rating: true,
        serviceLocation: {
          select: { latitude: true, longitude: true },
        },
      },
    });

    if (drivers.length === 0) return [];

    // 1b. Exclude drivers within the on-demand blackout window of an upcoming scheduled order (next 60 minutes)
    const now = new Date();
    const blackoutCutoff = new Date(now.getTime() + 60 * 60 * 1000);

    const [upcomingScheduledOrders, upcomingScheduledPackageOrders] = await Promise.all([
      this.prisma.order.findMany({
        where: {
          driver_id: { not: null },
          status: { in: [OrderStatus.Scheduled, OrderStatus.Assigned] },
          scheduled_order: {
            scheduled_at: {
              gte: now,
              lte: blackoutCutoff,
            },
          },
        },
        select: { driver_id: true },
      }),
      this.prisma.admin_package_order.findMany({
        where: {
          driver_id: { not: null },
          status: { in: [OrderStatus.Scheduled, OrderStatus.Assigned] },
          dispatch_type: DispatchType.ScheduledLater,
          activation_time: {
            gte: now,
            lte: blackoutCutoff,
          },
        },
        select: { driver_id: true },
      }),
    ]);

    const blackoutDriverIds = new Set<number>([
      ...upcomingScheduledOrders.map((o) => o.driver_id!),
      ...upcomingScheduledPackageOrders.map((o) => o.driver_id!),
    ]);

    const availableDrivers = drivers.filter(
      (d) => !blackoutDriverIds.has(d.id) && d.serviceLocation !== null,
    );

    if (availableDrivers.length === 0) return [];

    // 2. Calculate distance using fresh live GPS (opt-in via USE_LIVE_LOCATION_DISPATCH=true),
    //    always falling back to shared driver.serviceLocation if missing or stale.
    const useLiveLocation = process.env.USE_LIVE_LOCATION_DISPATCH === 'true';
    const liveLocationByDriver = new Map<number, { lat: number; lng: number }>();

    if (useLiveLocation) {
      const freshCutoff = new Date(now.getTime() - 5 * 60 * 1000);
      const liveRows = await this.prisma.driver_live_location.findMany({
        where: {
          driver_id: { in: availableDrivers.map((d) => d.id) },
          is_on_duty: true,
          updated_at: { gte: freshCutoff },
        },
        select: { driver_id: true, lat: true, lng: true },
      });
      for (const row of liveRows) {
        liveLocationByDriver.set(row.driver_id, { lat: row.lat, lng: row.lng });
      }
    }

    const withDistance = availableDrivers.map((d) => {
      const origin = liveLocationByDriver.get(d.id) ?? {
        lat: d.serviceLocation!.latitude,
        lng: d.serviceLocation!.longitude,
      };
      return {
        driver: d,
        driverId: d.id,
        vendorId: d.vendor_id,
        distanceKm: Utility.calculateHaversineDistanceKm(
          origin.lat,
          origin.lng,
          breakdownLat,
          breakdownLng,
        ),
      };
    });

    // 3. Group by vendor — keep only the minimum-distance driver per vendor (tie-break by rating)
    const vendorMap = new Map<number, VendorRankEntry & { rating: number }>();

    for (const entry of withDistance) {
      const existing = vendorMap.get(entry.vendorId);
      const isBetter =
        !existing ||
        entry.distanceKm < existing.distanceKm ||
        (entry.distanceKm === existing.distanceKm &&
          (entry.driver.average_rating || 0) > existing.rating);

      if (isBetter) {
        vendorMap.set(entry.vendorId, {
          vendorId: entry.vendorId,
          closestDriverId: entry.driverId,
          distanceKm: entry.distanceKm,
          rating: entry.driver.average_rating || 0,
        });
      }
    }

    // 4. Sort ascending — closest vendor first, then tie-break by rating
    return Array.from(vendorMap.values()).sort((a, b) => {
      const diff = a.distanceKm - b.distanceKm;
      if (diff !== 0) return diff;
      return b.rating - a.rating;
    });
  }

  // ─── Scheduled Order Conflict Checking & Auto-Assignment ───────────────────

  /**
   * Checks whether a driver has an overlapping blackout window with existing scheduled
   * or active orders (both customer orders and admin package orders).
   *
   * Blackout window: [targetActivation - bufferMinutes, targetActivation + bufferMinutes]
   */
  async hasDriverScheduleConflictAsync(
    driverId: number,
    targetActivationTime: Date,
    bufferMinutes = 60,
    excludeOrderId?: { orderId?: number; adminPackageOrderId?: number },
  ): Promise<boolean> {
    const windowStart = new Date(targetActivationTime.getTime() - bufferMinutes * 60 * 1000);
    const windowEnd = new Date(targetActivationTime.getTime() + bufferMinutes * 60 * 1000);

    // 1. Check customer orders for scheduled or active conflicts
    const conflictOrder = await this.prisma.order.findFirst({
      where: {
        driver_id: driverId,
        status: { in: [OrderStatus.Scheduled, OrderStatus.Assigned] },
        ...(excludeOrderId?.orderId ? { id: { not: excludeOrderId.orderId } } : {}),
        scheduled_order: {
          scheduled_at: {
            gte: windowStart,
            lte: windowEnd,
          },
        },
      },
      select: { id: true },
    });

    if (conflictOrder) return true;

    // 2. Check admin package orders for scheduled or active conflicts
    const conflictPackage = await this.prisma.admin_package_order.findFirst({
      where: {
        driver_id: driverId,
        status: { in: [OrderStatus.Scheduled, OrderStatus.Assigned] },
        dispatch_type: DispatchType.ScheduledLater,
        activation_time: {
          gte: windowStart,
          lte: windowEnd,
        },
        ...(excludeOrderId?.adminPackageOrderId
          ? { id: { not: excludeOrderId.adminPackageOrderId } }
          : {}),
      },
      select: { id: true },
    });

    if (conflictPackage) return true;

    return false;
  }

  /**
   * System Auto-Assignment Engine for Scheduled Orders.
   *
   * Finds the closest available driver matching the requested sub_service,
   * ensures no blackout conflicts exist at the scheduled activation time,
   * and returns the assigned driver, vendor, and vehicle IDs.
   */
  async autoAssignScheduledDriverAsync(params: {
    breakdownLat: number;
    breakdownLng: number;
    subServiceId: number;
    scheduledAt: Date;
    bufferMinutes?: number;
  }): Promise<{
    driverId: number;
    vendorId: number;
    vehicleId: number | null;
    distanceKm: number;
  }> {
    const bufferMinutes = params.bufferMinutes ?? 60;

    // 1. Fetch available drivers for this sub_service with a registered location
    const drivers = await this.prisma.driver.findMany({
      where: {
        is_deleted: false,
        sub_service_id: params.subServiceId,
        status: DriverStatus.Available,
        availability_status: AvailabilityStatus.Available,
        serviceLocation: {
          isNot: null,
        },
      },
      include: {
        serviceLocation: true,
        vehicle: { select: { id: true } },
        vendor: { select: { id: true, is_deleted: true } },
      },
    });

    if (drivers.length === 0) {
      throw new BadRequestException(
        'No available drivers found in the system for the requested service.',
      );
    }

    // 2. Filter out drivers with deleted vendors or invalid locations
    const activeDrivers = drivers.filter(
      (d) => d.vendor && !d.vendor.is_deleted && d.serviceLocation !== null,
    );

    // 3. Filter out drivers with blackout window conflicts
    const eligibleDrivers: typeof activeDrivers = [];
    for (const d of activeDrivers) {
      const hasConflict = await this.hasDriverScheduleConflictAsync(
        d.id,
        params.scheduledAt,
        bufferMinutes,
      );
      if (!hasConflict) {
        eligibleDrivers.push(d);
      }
    }

    if (eligibleDrivers.length === 0) {
      throw new BadRequestException(
        'All nearby drivers are currently booked for other scheduled orders around this time. Please select a different time or area.',
      );
    }

    // 4. Calculate distance from driver's serviceLocation to breakdown point
    const withDistance = eligibleDrivers.map((d) => {
      const distanceKm = Utility.calculateHaversineDistanceKm(
        d.serviceLocation!.latitude,
        d.serviceLocation!.longitude,
        params.breakdownLat,
        params.breakdownLng,
      );
      return {
        driverId: d.id,
        vendorId: d.vendor_id,
        vehicleId: d.vehicle_id || d.vehicle?.id || null,
        distanceKm,
        rating: d.average_rating || 0,
      };
    });

    // 5. Sort ascending by distance, tie-break by rating descending
    withDistance.sort((a, b) => {
      const diff = a.distanceKm - b.distanceKm;
      if (diff !== 0) return diff;
      return b.rating - a.rating;
    });

    const bestCandidate = withDistance[0];

    // If driver does not have a vehicle_id assigned, attempt to find an active vehicle under their vendor
    if (!bestCandidate.vehicleId) {
      const vendorVehicle = await this.prisma.vehicle.findFirst({
        where: { vendor_id: bestCandidate.vendorId },
        select: { id: true },
      });
      if (vendorVehicle) {
        bestCandidate.vehicleId = vendorVehicle.id;
      }
    }

    return {
      driverId: bestCandidate.driverId,
      vendorId: bestCandidate.vendorId,
      vehicleId: bestCandidate.vehicleId,
      distanceKm: bestCandidate.distanceKm,
    };
  }
}
