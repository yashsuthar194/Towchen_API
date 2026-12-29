import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  JourneyType,
  LocationType,
  Role,
  TrackingTargetType,
} from '@prisma/client';
import { PrismaService } from 'src/core/prisma/prisma.service';
import {
  ResolvedTrackingTarget,
  TrackingActor,
  TrackingLocationPin,
} from '../tracking.types';
import { isValidCoordinate } from '../utils/geo.util';

/**
 * Unified adapter resolving pickup/drop coordinates, ownership, and driver summary
 * for all 3 Towchen order models:
 *   - ORDER          (in-app immediate & scheduled orders)
 *   - LEAD           (vendor-posted pre-routed leads booked by customers)
 *   - PACKAGE_ORDER  (dealer/admin scheduled package orders)
 */
@Injectable()
export class TrackingTargetAdapter {
  constructor(private readonly prisma: PrismaService) {}

  async resolveTargetAsync(
    targetType: TrackingTargetType,
    targetId: number,
  ): Promise<ResolvedTrackingTarget> {
    switch (targetType) {
      case TrackingTargetType.ORDER:
        return this.resolveOrderAsync(targetId);
      case TrackingTargetType.LEAD:
        return this.resolveLeadAsync(targetId);
      case TrackingTargetType.PACKAGE_ORDER:
        return this.resolvePackageOrderAsync(targetId);
      default:
        throw new BadRequestException(`Unsupported target type "${targetType}"`);
    }
  }

  private async resolveOrderAsync(orderId: number): Promise<ResolvedTrackingTarget> {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: {
        locations: {
          where: { type: { in: [LocationType.Breakdown, LocationType.Drop] } },
        },
        sub_service: { select: { journey_type: true } },
        driver: {
          select: {
            id: true,
            driver_name: true,
            mobile_number: true,
            driver_image_url: true,
            average_rating: true,
          },
        },
        vehicle: {
          select: {
            id: true,
            make: true,
            model: true,
            registration_number: true,
          },
        },
      },
    });

    if (!order) {
      throw new NotFoundException(`Order #${orderId} not found`);
    }

    const breakdown = order.locations.find((l) => l.type === LocationType.Breakdown);
    const drop = order.locations.find((l) => l.type === LocationType.Drop);

    const pickupPin: TrackingLocationPin | null = breakdown
      ? {
          address: breakdown.address ?? null,
          latitude: breakdown.latitude,
          longitude: breakdown.longitude,
          contactName: breakdown.contact_name ?? null,
          contactNumber: breakdown.contact_number ?? null,
        }
      : null;

    const dropPin: TrackingLocationPin | null = drop
      ? {
          address: drop.address ?? null,
          latitude: drop.latitude,
          longitude: drop.longitude,
          contactName: drop.contact_name ?? null,
          contactNumber: drop.contact_number ?? null,
        }
      : null;

    const isFourWay = order.sub_service
      ? order.sub_service.journey_type === JourneyType.FourWay
      : Boolean(dropPin);

    return {
      targetType: TrackingTargetType.ORDER,
      targetId: order.id,
      orderId: order.id,
      formattedId: order.formated_id,
      customerId: order.customer_id,
      dealerId: null,
      vendorId: order.vendor_id,
      driverId: order.driver_id,
      isFourWay,
      status: order.status,
      pickup: pickupPin,
      drop: dropPin,
      driver: order.driver
        ? {
            id: order.driver.id,
            name: order.driver.driver_name,
            mobileNumber: order.driver.mobile_number,
            imageUrl: order.driver.driver_image_url,
            averageRating: order.driver.average_rating ?? 0,
            vehicle: order.vehicle
              ? {
                  id: order.vehicle.id,
                  make: order.vehicle.make,
                  model: order.vehicle.model,
                  registrationNumber: order.vehicle.registration_number,
                }
              : null,
          }
        : null,
    };
  }

  private async resolveLeadAsync(leadId: number): Promise<ResolvedTrackingTarget> {
    const lead = await this.prisma.lead.findUnique({
      where: { id: leadId },
      include: {
        locations: true,
        sub_service: { select: { journey_type: true } },
        customer: { select: { full_name: true, number: true } },
        driver: {
          select: {
            id: true,
            driver_name: true,
            mobile_number: true,
            driver_image_url: true,
            average_rating: true,
          },
        },
        vehicle: {
          select: {
            id: true,
            make: true,
            model: true,
            registration_number: true,
          },
        },
      },
    });

    if (!lead) {
      throw new NotFoundException(`Lead #${leadId} not found`);
    }

    const startJson = (lead.start_location_data ?? null) as Record<string, any> | null;
    const endJson = (lead.end_location_data ?? null) as Record<string, any> | null;
    const breakdownRow = lead.locations.find((l) => l.type === LocationType.Breakdown);
    const dropRow = lead.locations.find((l) => l.type === LocationType.Drop);

    const pickupPin = this.parseJsonOrRowPin(
      startJson,
      breakdownRow,
      lead.start_location,
      lead.customer?.full_name ?? null,
      lead.customer?.number ?? null,
    );
    const dropPin = this.parseJsonOrRowPin(
      endJson,
      dropRow,
      lead.end_location,
      null,
      null,
    );

    const isFourWay = lead.sub_service
      ? lead.sub_service.journey_type === JourneyType.FourWay
      : Boolean(dropPin);

    return {
      targetType: TrackingTargetType.LEAD,
      targetId: lead.id,
      orderId: null,
      formattedId: lead.order_formated_id || lead.formated_id,
      customerId: lead.customer_id ?? null,
      dealerId: null,
      vendorId: lead.vendor_id,
      driverId: lead.driver_id,
      isFourWay,
      status: lead.order_status ?? lead.status,
      pickup: pickupPin,
      drop: dropPin,
      driver: lead.driver
        ? {
            id: lead.driver.id,
            name: lead.driver.driver_name,
            mobileNumber: lead.driver.mobile_number,
            imageUrl: lead.driver.driver_image_url,
            averageRating: lead.driver.average_rating ?? 0,
            vehicle: lead.vehicle
              ? {
                  id: lead.vehicle.id,
                  make: lead.vehicle.make,
                  model: lead.vehicle.model,
                  registrationNumber: lead.vehicle.registration_number,
                }
              : null,
          }
        : null,
    };
  }

  private async resolvePackageOrderAsync(
    packageOrderId: number,
  ): Promise<ResolvedTrackingTarget> {
    const pkgOrder = await this.prisma.admin_package_order.findUnique({
      where: { id: packageOrderId },
      include: {
        sub_service: { select: { journey_type: true } },
        driver: {
          select: {
            id: true,
            driver_name: true,
            mobile_number: true,
            driver_image_url: true,
            average_rating: true,
          },
        },
        assigned_vehicle: {
          select: {
            id: true,
            make: true,
            model: true,
            registration_number: true,
          },
        },
      },
    });

    if (!pkgOrder) {
      throw new NotFoundException(`Admin package order #${packageOrderId} not found`);
    }

    const pickupPin: TrackingLocationPin | null =
      pkgOrder.pickup_latitude !== null &&
      pkgOrder.pickup_longitude !== null &&
      isValidCoordinate(pkgOrder.pickup_latitude, pkgOrder.pickup_longitude)
        ? {
            address: pkgOrder.pickup_location_address ?? null,
            latitude: pkgOrder.pickup_latitude,
            longitude: pkgOrder.pickup_longitude,
            contactName: pkgOrder.customer_name,
            contactNumber: pkgOrder.customer_number,
          }
        : null;

    const dropPin: TrackingLocationPin | null =
      pkgOrder.drop_latitude !== null &&
      pkgOrder.drop_longitude !== null &&
      isValidCoordinate(pkgOrder.drop_latitude, pkgOrder.drop_longitude)
        ? {
            address: pkgOrder.drop_location_address ?? null,
            latitude: pkgOrder.drop_latitude,
            longitude: pkgOrder.drop_longitude,
            contactName: pkgOrder.customer_name,
            contactNumber: pkgOrder.customer_number,
          }
        : null;

    const isFourWay = pkgOrder.sub_service
      ? pkgOrder.sub_service.journey_type === JourneyType.FourWay
      : Boolean(dropPin);

    return {
      targetType: TrackingTargetType.PACKAGE_ORDER,
      targetId: pkgOrder.id,
      orderId: null,
      formattedId: pkgOrder.formated_id,
      customerId: null,
      dealerId: pkgOrder.dealer_id,
      vendorId: pkgOrder.vendor_id,
      driverId: pkgOrder.driver_id,
      isFourWay,
      status: pkgOrder.status,
      pickup: pickupPin,
      drop: dropPin,
      driver: pkgOrder.driver
        ? {
            id: pkgOrder.driver.id,
            name: pkgOrder.driver.driver_name,
            mobileNumber: pkgOrder.driver.mobile_number,
            imageUrl: pkgOrder.driver.driver_image_url,
            averageRating: pkgOrder.driver.average_rating ?? 0,
            vehicle: pkgOrder.assigned_vehicle
              ? {
                  id: pkgOrder.assigned_vehicle.id,
                  make: pkgOrder.assigned_vehicle.make,
                  model: pkgOrder.assigned_vehicle.model,
                  registrationNumber: pkgOrder.assigned_vehicle.registration_number,
                }
              : null,
          }
        : null,
    };
  }

  private parseJsonOrRowPin(
    json: Record<string, any> | null,
    row: { address?: string | null; latitude: number; longitude: number; contact_name?: string | null; contact_number?: string | null } | undefined,
    fallbackAddress: string | null,
    fallbackContactName: string | null,
    fallbackContactNumber: string | null,
  ): TrackingLocationPin | null {
    const jsonLat = Number(json?.latitude ?? json?.lat);
    const jsonLng = Number(json?.longitude ?? json?.lng);
    if (isValidCoordinate(jsonLat, jsonLng)) {
      return {
        address: (json?.address as string) || fallbackAddress,
        latitude: jsonLat,
        longitude: jsonLng,
        contactName: fallbackContactName,
        contactNumber: fallbackContactNumber,
      };
    }

    if (row && isValidCoordinate(row.latitude, row.longitude)) {
      return {
        address: row.address ?? fallbackAddress,
        latitude: row.latitude,
        longitude: row.longitude,
        contactName: row.contact_name ?? fallbackContactName,
        contactNumber: row.contact_number ?? fallbackContactNumber,
      };
    }

    return null;
  }

  /**
   * Enforces strict ownership checks for both REST endpoints and WebSocket room joins.
   */
  assertCanView(actor: TrackingActor, target: ResolvedTrackingTarget): void {
    if (actor.role === Role.Admin || actor.role === Role.SuperAdmin) return;
    if (actor.role === Role.Customer && target.customerId === actor.id) return;
    if (actor.role === Role.Dealer && target.dealerId === actor.id) return;
    if (actor.role === Role.Driver && target.driverId === actor.id) return;
    if (actor.role === Role.Vendor && target.vendorId === actor.id) return;

    throw new ForbiddenException(
      'You do not have permission to access live tracking for this order',
    );
  }

  assertCanViewHistory(actor: TrackingActor, target: ResolvedTrackingTarget): void {
    if (actor.role === Role.Admin || actor.role === Role.SuperAdmin) return;
    if (actor.role === Role.Vendor && target.vendorId === actor.id) return;

    throw new ForbiddenException(
      'Only admins or the owning vendor can access route history',
    );
  }
}
