import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  Logger,
  Optional,
} from '@nestjs/common';
import {
  ConsentAction,
  ConsentEntityType,
  ConsentRole,
  ConsentStatus,
  ConsentStep,
  ConsentType,
  OrderActivityType,
  Prisma,
  Role,
  VehicleStatus,
  DriverStatus,
  AvailabilityStatus,
  DealerPayoutRequestStatus,
  DealerPayoutStatus,
} from '@prisma/client';
import { PrismaService } from 'src/core/prisma/prisma.service';
import {
  formatAuditRemarks,
  getConsentAuditTitle,
} from 'src/core/utils/audit-log.util';
import { JwtPayload } from 'src/services/jwt/interfaces/jwt-payload.interface';
import { CreateOrderEditConsentDto } from './dto/create-order-edit-consent.dto';
import { CreateConsentDto } from './dto/create-consent.dto';
import { ConsentActionDto, ConsentRejectDto } from './dto/consent-action.dto';
import { ConsentQueryDto } from './dto/consent-query.dto';
import { ConsentActionDispatcherService } from './handlers/consent-action-dispatcher.service';
import { OrderActivityService } from '../order/order-activity.service';
import {
  buildPaginationMeta,
  normalizePagination,
  parseSearchNumericId,
} from 'src/core/utils/query-filter.util';

/**
 * Standard mapping of Parent Entities to their supported Consent Types and UI labels.
 */
export const ENTITY_CONSENT_TYPE_MAP: Record<
  ConsentEntityType,
  { type: ConsentType; label: string }[]
> = {
  [ConsentEntityType.Order]: [
    { type: ConsentType.NewOrder, label: 'New Order' },
    { type: ConsentType.ManualOrderAssign, label: 'Manual Order Assign Request' },
    { type: ConsentType.OrderEdit, label: 'Edit Request' },
    { type: ConsentType.OrderClosure, label: 'Closure Request' },
    { type: ConsentType.OrderFinance, label: 'Finance Request' },
  ],
  [ConsentEntityType.Vendor]: [
    { type: ConsentType.VendorRegistration, label: 'New Vendor Registration' },
    { type: ConsentType.VendorWalletSettlement, label: 'Payment Settlement (Vendor Wallet)' },
  ],
  [ConsentEntityType.Driver]: [
    { type: ConsentType.DriverRegistration, label: 'New Driver Registration' },
    { type: ConsentType.DriverActivation, label: 'Driver Activation Request' },
  ],
  [ConsentEntityType.Vehicle]: [
    { type: ConsentType.VehicleRegistration, label: 'New Vehicle Registration' },
    { type: ConsentType.VehicleActivation, label: 'Vehicle Activation Request' },
  ],
  [ConsentEntityType.Subscription]: [
    { type: ConsentType.SubscriptionPlanReview, label: 'Subscription Plan Review' },
  ],
  [ConsentEntityType.ManualPackage]: [
    { type: ConsentType.ManualPackagePlanReview, label: 'Manual Package Plan Review' },
  ],
  [ConsentEntityType.ServiceLocation]: [
    { type: ConsentType.ServiceLocation, label: 'New Service Location Request' },
  ],
  [ConsentEntityType.DealerPayout]: [
    { type: ConsentType.PayoutRequest, label: 'Dealer Payout Request' },
  ],
};

/**
 * Precomputed Set of active consent statuses for O(1) membership checks.
 */
const ACTIVE_CONSENT_STATUS_SET = new Set<ConsentStatus>([
  ConsentStatus.PendingApproval,
  ConsentStatus.PendingVerification,
  ConsentStatus.PendingFinalization,
]);

/**
 * Consent types that Vendors are permitted to initiate.
 */
const VENDOR_ALLOWED_CONSENT_TYPES = new Set<ConsentType>([
  ConsentType.OrderEdit,
  ConsentType.OrderClosure,
  ConsentType.DriverRegistration,
  ConsentType.DriverActivation,
  ConsentType.VehicleRegistration,
  ConsentType.VehicleActivation,
  ConsentType.VendorWalletSettlement,
]);

/**
 * Precomputed Map of all known consent types to their display labels for O(1) lookup.
 */
const GLOBAL_CONSENT_LABEL_MAP = new Map<ConsentType, string>();
for (const list of Object.values(ENTITY_CONSENT_TYPE_MAP)) {
  for (const item of list) {
    GLOBAL_CONSENT_LABEL_MAP.set(item.type, item.label);
  }
}

@Injectable()
export class ConsentService {
  private readonly logger = new Logger(ConsentService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly dispatcher: ConsentActionDispatcherService,
    @Optional() private readonly orderActivityService?: OrderActivityService,
  ) {}

  /**
   * Helper to verify if an admin has a specific ConsentRole.
   * SuperAdmin has full bypass authority across all steps.
   */
  private async verifyCallerConsentRole(
    caller: JwtPayload,
    requiredRole: ConsentRole,
  ): Promise<void> {
    if (caller.type === Role.SuperAdmin) {
      return;
    }

    if (caller.type !== Role.Admin) {
      throw new ForbiddenException(
        `Insufficient permissions. Only Administrators with '${requiredRole}' role can perform this action.`,
      );
    }

    const admin = await this.prisma.admin.findUnique({
      where: { id: caller.id },
      select: { id: true, is_deleted: true, consent_roles: true },
    });

    if (!admin || admin.is_deleted) {
      throw new ForbiddenException('Admin account is inactive or not found.');
    }

    if (!admin.consent_roles.includes(requiredRole)) {
      throw new ForbiddenException(
        `Action requires '${requiredRole}' consent role. Your assigned consent roles: [${admin.consent_roles.join(', ') || 'None'}].`,
      );
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // STEP 1: Create Consent Request (Universal endpoint & specialized helper)
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * Universal creation method for all 12 consent types across Orders, Vendors,
   * Drivers, Vehicles, Subscriptions, Packages, and Locations.
   */
  async createConsent(dto: CreateConsentDto, caller: JwtPayload) {
    // 1. Verify that consent_type belongs to entity_type
    const allowedTypes =
      ENTITY_CONSENT_TYPE_MAP[dto.entity_type]?.map((item) => item.type) || [];
    if (!allowedTypes.includes(dto.consent_type)) {
      throw new BadRequestException(
        `Consent type '${dto.consent_type}' is not valid for entity '${dto.entity_type}'. Allowed types: [${allowedTypes.join(', ')}].`,
      );
    }

    // 1b. Restrict consent types and payload references when initiated by a Vendor
    if (caller.type === Role.Vendor) {
      if (!VENDOR_ALLOWED_CONSENT_TYPES.has(dto.consent_type)) {
        throw new ForbiddenException(
          `Vendors are not permitted to create '${dto.consent_type}' consent requests. Allowed types: [${Array.from(VENDOR_ALLOWED_CONSENT_TYPES).join(', ')}].`,
        );
      }

      if (dto.consent_type === ConsentType.OrderEdit) {
        await this.validateVendorOrderEditChanges(
          (dto.proposed_payload || {}) as CreateOrderEditConsentDto['changes'],
          caller.id,
        );
      }
    }

    // 2. Validate entity_id for types operating on existing records
    const typesRequiringEntityId = new Set<ConsentType>([
      ConsentType.OrderEdit,
      ConsentType.OrderClosure,
      ConsentType.ManualOrderAssign,
      ConsentType.OrderFinance,
      ConsentType.VendorWalletSettlement,
      ConsentType.VehicleActivation,
      ConsentType.DriverActivation,
      ConsentType.PayoutRequest,
    ]);

    if (typesRequiringEntityId.has(dto.consent_type) && !dto.entity_id) {
      throw new BadRequestException(
        `Field 'entity_id' is required for consent type '${dto.consent_type}'.`,
      );
    }

    // 3. Verify proposed_payload is non-empty (auto-populate default payload for VehicleActivation if empty)
    let proposedPayload: Record<string, any> = dto.proposed_payload || {};
    const hasDefinedChanges = Object.values(proposedPayload).some(
      (val) => val !== undefined && val !== null,
    );

    if (!hasDefinedChanges) {
      if (dto.consent_type === ConsentType.VehicleActivation) {
        proposedPayload = {
          status: VehicleStatus.Available,
          availability_status: AvailabilityStatus.Available,
        };
      } else if (dto.consent_type === ConsentType.DriverActivation) {
        proposedPayload = {
          status: DriverStatus.Available,
          availability_status: AvailabilityStatus.Available,
        };
      } else {
        throw new BadRequestException(
          'At least one valid field modification must be provided in proposed_payload.',
        );
      }
    }

    let originalPayload: Record<string, any> | null = null;

    // 4. If entity_id is provided, validate target existence and prevent active duplicates
    if (dto.entity_id) {
      const existingActiveConsent = await this.prisma.consent_request.findFirst({
        where: {
          entity_type: dto.entity_type,
          entity_id: dto.entity_id,
          consent_type: dto.consent_type,
          status: {
            in: [
              ConsentStatus.PendingApproval,
              ConsentStatus.PendingVerification,
              ConsentStatus.PendingFinalization,
            ],
          },
        },
        select: { id: true, status: true, current_step: true },
      });

      if (existingActiveConsent) {
        throw new BadRequestException(
          `An active '${dto.consent_type}' consent request (#${existingActiveConsent.id} - ${existingActiveConsent.status} at step ${existingActiveConsent.current_step}) is already pending for ${dto.entity_type} #${dto.entity_id}. Please complete or terminate it before creating a new one.`,
        );
      }

      // Snapshot original entity state based on entity_type
      if (dto.entity_type === ConsentEntityType.Order) {
        const order = await this.prisma.order.findUnique({
          where: { id: dto.entity_id },
        });

        if (!order) {
          throw new NotFoundException(`Order with ID ${dto.entity_id} was not found.`);
        }

        if (caller.type === Role.Vendor && order.vendor_id !== caller.id) {
          throw new ForbiddenException(
            'You can only request consent for orders assigned to your vendor account.',
          );
        }

        originalPayload = {
          status: order.status,
          remarks: order.remarks,
          cancel_reason: order.cancel_reason,
          discount_amount: order.discount_amount,
          final_amount: order.final_amount,
          driver_id: order.driver_id,
          vehicle_id: order.vehicle_id,
          vendor_id: order.vendor_id,
          service_id: order.service_id,
          sub_service_id: order.sub_service_id,
          fleet_type: order.fleet_type,
          is_physical_vcrf_for_pickup: order.is_physical_vcrf_for_pickup,
          is_physical_vcrf_for_dropoff: order.is_physical_vcrf_for_dropoff,
        };
      } else if (dto.entity_type === ConsentEntityType.Vendor) {
        const vendor = await this.prisma.vendor.findUnique({
          where: { id: dto.entity_id },
        });

        if (!vendor) {
          throw new NotFoundException(`Vendor with ID ${dto.entity_id} was not found.`);
        }

        if (caller.type === Role.Vendor && vendor.id !== caller.id) {
          throw new ForbiddenException(
            'You can only request consent for your own vendor account.',
          );
        }

        originalPayload = {
          organization_name: vendor.organization_name,
          mobile_number: vendor.mobile_number,
          email: vendor.email,
          status: vendor.status,
          is_deleted: vendor.is_deleted,
        };
      } else if (dto.entity_type === ConsentEntityType.Driver) {
        const driver = await this.prisma.driver.findUnique({
          where: { id: dto.entity_id },
        });

        if (!driver) {
          throw new NotFoundException(`Driver with ID ${dto.entity_id} was not found.`);
        }

        if (caller.type === Role.Vendor && driver.vendor_id !== caller.id) {
          throw new ForbiddenException(
            'You can only request consent for drivers belonging to your vendor account.',
          );
        }

        if (dto.consent_type === ConsentType.DriverActivation) {
          if (driver.is_deleted) {
            throw new BadRequestException(
              `Cannot request activation for deleted Driver #${dto.entity_id}.`,
            );
          }
          if (driver.status === DriverStatus.Available) {
            throw new BadRequestException(
              `Driver #${dto.entity_id} is already approved and available.`,
            );
          }
        }

        originalPayload = {
          driver_name: driver.driver_name,
          mobile_number: driver.mobile_number,
          status: driver.status,
          is_deleted: driver.is_deleted,
        };
      } else if (dto.entity_type === ConsentEntityType.Vehicle) {
        const vehicle = await this.prisma.vehicle.findUnique({
          where: { id: dto.entity_id },
        });

        if (!vehicle) {
          throw new NotFoundException(`Vehicle with ID ${dto.entity_id} was not found.`);
        }

        if (caller.type === Role.Vendor && vehicle.vendor_id !== caller.id) {
          throw new ForbiddenException(
            'You can only request consent for vehicles belonging to your vendor account.',
          );
        }

        if (dto.consent_type === ConsentType.VehicleActivation) {
          if (vehicle.is_deleted) {
            throw new BadRequestException(
              `Cannot request activation for deleted Vehicle #${dto.entity_id}.`,
            );
          }
          if (vehicle.status === VehicleStatus.Available) {
            throw new BadRequestException(
              `Vehicle #${dto.entity_id} is already approved and available.`,
            );
          }
        }

        originalPayload = {
          registration_number: vehicle.registration_number,
          status: vehicle.status,
          is_deleted: vehicle.is_deleted,
        };
      } else if (dto.entity_type === ConsentEntityType.Subscription) {
        const plan = await this.prisma.subscription_plan.findUnique({
          where: { id: dto.entity_id },
        });

        if (!plan) {
          throw new NotFoundException(
            `Subscription plan with ID ${dto.entity_id} was not found.`,
          );
        }

        originalPayload = {
          name: plan.name,
          pricing: plan.pricing,
          plan_period_months: plan.plan_period_months,
          incidents: plan.incidents,
          distance_km: plan.distance_km,
          vehicle_type: plan.vehicle_type,
          is_active: plan.is_active,
        };
      } else if (dto.entity_type === ConsentEntityType.ManualPackage) {
        const pkg = await this.prisma.dealer_package_plan.findUnique({
          where: { id: dto.entity_id },
        });

        if (!pkg) {
          throw new NotFoundException(
            `Dealer package plan with ID ${dto.entity_id} was not found.`,
          );
        }

        originalPayload = {
          name: pkg.name,
          plan_period_months: pkg.plan_period_months,
          incidents: pkg.incidents,
          distance_km: pkg.distance_km,
          price_basic: pkg.price_basic,
          price_standard: pkg.price_standard,
          price_premium: pkg.price_premium,
          is_active: pkg.is_active,
        };
      } else if (dto.entity_type === ConsentEntityType.ServiceLocation) {
        const loc = await this.prisma.location.findUnique({
          where: { id: dto.entity_id },
        });

        if (!loc) {
          throw new NotFoundException(`Location with ID ${dto.entity_id} was not found.`);
        }

        originalPayload = {
          city: loc.city,
          state: loc.state,
          area: loc.area,
          address: loc.address,
          latitude: loc.latitude,
          longitude: loc.longitude,
        };
      } else if (dto.entity_type === ConsentEntityType.DealerPayout) {
        const payoutReq = await this.prisma.dealer_payout_request.findUnique({
          where: { id: dto.entity_id },
        });

        if (!payoutReq) {
          throw new NotFoundException(
            `Dealer payout request with ID ${dto.entity_id} was not found.`,
          );
        }

        if (payoutReq.status !== DealerPayoutRequestStatus.Pending) {
          throw new BadRequestException(
            `Dealer payout request #${dto.entity_id} is in '${payoutReq.status}' status and cannot have a new consent request created.`,
          );
        }

        originalPayload = {
          dealer_id: payoutReq.dealer_id,
          total_amount: payoutReq.total_amount,
          package_count: payoutReq.package_count,
          status: payoutReq.status,
        };
      }
    }

    return this.prisma.$transaction(async (tx) => {
      const consent = await tx.consent_request.create({
        data: {
          entity_type: dto.entity_type,
          entity_id: dto.entity_id || null,
          consent_type: dto.consent_type,
          title: dto.title.trim(),
          description: dto.description?.trim() || null,
          proposed_payload: proposedPayload as any,
          original_payload: (originalPayload as Prisma.InputJsonValue) ?? Prisma.JsonNull,
          status: ConsentStatus.PendingApproval,
          current_step: ConsentStep.Approval,
          created_by_id: caller.id,
          created_by_role: caller.type,
        },
      });

      await tx.consent_audit_log.create({
        data: {
          consent_request_id: consent.id,
          step: ConsentStep.Approval,
          action: ConsentAction.Submit,
          previous_status: ConsentStatus.PendingApproval,
          new_status: ConsentStatus.PendingApproval,
          performed_by_id: caller.id,
          performed_by_role: caller.type,
          actor_consent_role: ConsentRole.Approver,
          title: getConsentAuditTitle(ConsentAction.Submit, ConsentStep.Approval),
          remarks: formatAuditRemarks(
            ConsentAction.Submit,
            `Consent request created and submitted for ${dto.consent_type} (Step 2 Approval).`,
          ),
        },
      });

      if (dto.entity_type === ConsentEntityType.Order && dto.entity_id) {
        await this.orderActivityService?.logActivitySafe(
          {
            orderId: dto.entity_id,
            activityType: OrderActivityType.ConsentRequested,
            title: `Consent Requested: ${dto.consent_type}`,
            remarks: dto.title.trim(),
            actorId: caller.id,
            actorRole: caller.type,
            metadata: {
              consent_id: consent.id,
              consent_type: dto.consent_type,
            },
          },
          tx,
        );
      }

      return consent;
    });
  }

  /**
   * Helper method for order edit consent creation.
   */
  async createOrderEditConsent(
    dto: CreateOrderEditConsentDto,
    caller: JwtPayload,
  ) {
    return this.createConsent(
      {
        entity_type: ConsentEntityType.Order,
        entity_id: dto.order_id,
        consent_type: ConsentType.OrderEdit,
        title: dto.title,
        description: dto.description,
        proposed_payload: dto.changes,
      },
      caller,
    );
  }

  /**
   * Ensures a vendor only proposes order-edit references belonging to their own vendor account.
   */
  private async validateVendorOrderEditChanges(
    changes: CreateOrderEditConsentDto['changes'],
    vendorId: number,
  ): Promise<void> {
    if (changes.vendor_id !== undefined && changes.vendor_id !== vendorId) {
      throw new ForbiddenException(
        'Vendors cannot reassign an order to another vendor.',
      );
    }

    if (changes.driver_id) {
      const driver = await this.prisma.driver.findUnique({
        where: { id: changes.driver_id },
        select: { id: true, vendor_id: true, is_deleted: true },
      });

      if (!driver || driver.is_deleted) {
        throw new BadRequestException(
          `Assigned driver #${changes.driver_id} does not exist or has been deleted.`,
        );
      }

      if (driver.vendor_id !== vendorId) {
        throw new ForbiddenException(
          `Driver #${changes.driver_id} does not belong to your vendor account.`,
        );
      }
    }

    if (changes.vehicle_id) {
      const vehicle = await this.prisma.vehicle.findUnique({
        where: { id: changes.vehicle_id },
        select: { id: true, vendor_id: true, is_deleted: true },
      });

      if (!vehicle || vehicle.is_deleted) {
        throw new BadRequestException(
          `Assigned vehicle #${changes.vehicle_id} does not exist or has been deleted.`,
        );
      }

      if (vehicle.vendor_id !== vendorId) {
        throw new ForbiddenException(
          `Vehicle #${changes.vehicle_id} does not belong to your vendor account.`,
        );
      }
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // STEP 2: Consent Approval (Role: Approver)
  // ─────────────────────────────────────────────────────────────────────────

  async approve(id: number, dto: ConsentActionDto, caller: JwtPayload) {
    const consent = await this.prisma.consent_request.findUnique({
      where: { id },
    });

    if (!consent) {
      throw new NotFoundException(`Consent request with ID ${id} was not found.`);
    }

    if (
      consent.status !== ConsentStatus.PendingApproval ||
      consent.current_step !== ConsentStep.Approval
    ) {
      throw new BadRequestException(
        `Consent cannot be approved. It is currently in status '${consent.status}' and step '${consent.current_step}'.`,
      );
    }

    // Edge Case: Prevent creator from self-approving (unless SuperAdmin)
    if (
      consent.created_by_id === caller.id &&
      consent.created_by_role === caller.type &&
      caller.type !== Role.SuperAdmin
    ) {
      throw new ForbiddenException(
        'Self-approval is forbidden. Another administrator must approve this consent request.',
      );
    }

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.consent_request.update({
        where: { id },
        data: {
          status: ConsentStatus.PendingVerification,
          current_step: ConsentStep.Verification,
        },
      });

      await tx.consent_audit_log.create({
        data: {
          consent_request_id: id,
          step: ConsentStep.Approval,
          action: ConsentAction.Approve,
          previous_status: ConsentStatus.PendingApproval,
          new_status: ConsentStatus.PendingVerification,
          performed_by_id: caller.id,
          performed_by_role: caller.type,
          actor_consent_role: ConsentRole.Approver,
          title: getConsentAuditTitle(ConsentAction.Approve, ConsentStep.Approval),
          remarks: formatAuditRemarks(
            ConsentAction.Approve,
            dto.remarks,
            'Consent approved at Step 2. Advanced to Step 3 (Verification).',
          ),
        },
      });

      return updated;
    });
  }

  // ─────────────────────────────────────────────────────────────────────────
  // STEP 3: Consent Verification (Role: Verifier)
  // ─────────────────────────────────────────────────────────────────────────

  async verify(id: number, dto: ConsentActionDto, caller: JwtPayload) {
    const consent = await this.prisma.consent_request.findUnique({
      where: { id },
    });

    if (!consent) {
      throw new NotFoundException(`Consent request with ID ${id} was not found.`);
    }

    if (
      consent.status !== ConsentStatus.PendingVerification ||
      consent.current_step !== ConsentStep.Verification
    ) {
      throw new BadRequestException(
        `Consent cannot be verified. It is currently in status '${consent.status}' and step '${consent.current_step}'.`,
      );
    }

    // Edge Case: Prevent creator from self-verifying (unless SuperAdmin)
    if (
      consent.created_by_id === caller.id &&
      consent.created_by_role === caller.type &&
      caller.type !== Role.SuperAdmin
    ) {
      throw new ForbiddenException(
        'Self-verification is forbidden. Another administrator must verify this consent request.',
      );
    }

    // Edge Case: Separation of duties - approver who approved Step 2 cannot verify Step 3
    if (caller.type !== Role.SuperAdmin) {
      const step2Approval = await this.prisma.consent_audit_log.findFirst({
        where: {
          consent_request_id: id,
          step: ConsentStep.Approval,
          action: ConsentAction.Approve,
          performed_by_id: caller.id,
        },
        orderBy: { created_at: 'desc' },
      });

      if (step2Approval) {
        throw new ForbiddenException(
          'Separation of duties violation: The administrator who approved Step 2 cannot verify Step 3 for the same request.',
        );
      }
    }

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.consent_request.update({
        where: { id },
        data: {
          status: ConsentStatus.PendingFinalization,
          current_step: ConsentStep.Finalization,
        },
      });

      await tx.consent_audit_log.create({
        data: {
          consent_request_id: id,
          step: ConsentStep.Verification,
          action: ConsentAction.Verify,
          previous_status: ConsentStatus.PendingVerification,
          new_status: ConsentStatus.PendingFinalization,
          performed_by_id: caller.id,
          performed_by_role: caller.type,
          actor_consent_role: ConsentRole.Verifier,
          title: getConsentAuditTitle(ConsentAction.Verify, ConsentStep.Verification),
          remarks: formatAuditRemarks(
            ConsentAction.Verify,
            dto.remarks,
            'Consent verified at Step 3. Advanced to Step 4 (Finalization).',
          ),
        },
      });

      return updated;
    });
  }

  // ─────────────────────────────────────────────────────────────────────────
  // STEP 4: Consent Finalization (Role: Finalizer) -> PERMISSION GRANTED
  // ─────────────────────────────────────────────────────────────────────────

  async finalize(id: number, dto: ConsentActionDto, caller: JwtPayload) {
    const consent = await this.prisma.consent_request.findUnique({
      where: { id },
    });

    if (!consent) {
      throw new NotFoundException(`Consent request with ID ${id} was not found.`);
    }

    if (
      consent.status !== ConsentStatus.PendingFinalization ||
      consent.current_step !== ConsentStep.Finalization
    ) {
      throw new BadRequestException(
        `Consent cannot be finalized. It is currently in status '${consent.status}' and step '${consent.current_step}'.`,
      );
    }

    // Edge Case: Prevent creator from self-finalizing (unless SuperAdmin)
    if (
      consent.created_by_id === caller.id &&
      consent.created_by_role === caller.type &&
      caller.type !== Role.SuperAdmin
    ) {
      throw new ForbiddenException(
        'Self-finalization is forbidden. Another administrator must finalize this consent request.',
      );
    }

    // Edge Case: Separation of duties - verifier who verified Step 3 cannot finalize Step 4
    if (caller.type !== Role.SuperAdmin) {
      const step3Verification = await this.prisma.consent_audit_log.findFirst({
        where: {
          consent_request_id: id,
          step: ConsentStep.Verification,
          action: ConsentAction.Verify,
          performed_by_id: caller.id,
        },
        orderBy: { created_at: 'desc' },
      });

      if (step3Verification) {
        throw new ForbiddenException(
          'Separation of duties violation: The administrator who verified Step 3 cannot finalize Step 4 for the same request.',
        );
      }
    }

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.consent_request.update({
        where: { id },
        data: {
          status: ConsentStatus.PermissionGranted,
          current_step: ConsentStep.Completed,
          finalized_at: new Date(),
        },
      });

      await tx.consent_audit_log.create({
        data: {
          consent_request_id: id,
          step: ConsentStep.Finalization,
          action: ConsentAction.Finalize,
          previous_status: ConsentStatus.PendingFinalization,
          new_status: ConsentStatus.PermissionGranted,
          performed_by_id: caller.id,
          performed_by_role: caller.type,
          actor_consent_role: ConsentRole.Finalizer,
          title: getConsentAuditTitle(ConsentAction.Finalize, ConsentStep.Finalization),
          remarks: formatAuditRemarks(
            ConsentAction.Finalize,
            dto.remarks,
            'Consent finalized at Step 4. Permission Granted. Executing changes.',
          ),
        },
      });

      // Execute committed action via handler dispatcher inside the same transaction
      await this.dispatcher.dispatch(updated, tx);

      return updated;
    });
  }

  // ─────────────────────────────────────────────────────────────────────────
  // REJECTION FLOW (Multi-Level Backtracking / Termination)
  // ─────────────────────────────────────────────────────────────────────────

  async reject(id: number, dto: ConsentRejectDto, caller: JwtPayload) {
    const trimmedReason = dto.reason?.trim();
    if (!trimmedReason) {
      throw new BadRequestException('A valid rejection reason must be provided.');
    }

    const consent = await this.prisma.consent_request.findUnique({
      where: { id },
    });

    if (!consent) {
      throw new NotFoundException(`Consent request with ID ${id} was not found.`);
    }

    if (
      consent.status === ConsentStatus.PermissionGranted ||
      consent.status === ConsentStatus.Terminated
    ) {
      throw new BadRequestException(
        `Cannot reject a consent in terminal status '${consent.status}'.`,
      );
    }

    // Edge Case: Validate that the caller has the role corresponding to the current step
    let requiredRole: ConsentRole;
    let newStatus: ConsentStatus;
    let nextStep: ConsentStep;
    let actorRole: ConsentRole;

    if (consent.current_step === ConsentStep.Approval) {
      requiredRole = ConsentRole.Approver;
      // Step 2 Rejection: Whole consent process terminates
      newStatus = ConsentStatus.Terminated;
      nextStep = ConsentStep.Terminated;
      actorRole = ConsentRole.Approver;
    } else if (consent.current_step === ConsentStep.Verification) {
      requiredRole = ConsentRole.Verifier;
      // Step 3 Rejection: Moves back to Step 2 (Approval)
      newStatus = ConsentStatus.PendingApproval;
      nextStep = ConsentStep.Approval;
      actorRole = ConsentRole.Verifier;
    } else if (consent.current_step === ConsentStep.Finalization) {
      requiredRole = ConsentRole.Finalizer;
      // Step 4 Rejection: Moves back to Step 3 (Verification)
      newStatus = ConsentStatus.PendingVerification;
      nextStep = ConsentStep.Verification;
      actorRole = ConsentRole.Finalizer;
    } else {
      throw new BadRequestException(`Unrecognized consent step '${consent.current_step}'.`);
    }

    // Verify role permissions for this step
    await this.verifyCallerConsentRole(caller, requiredRole);

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.consent_request.update({
        where: { id },
        data: {
          status: newStatus,
          current_step: nextStep,
          terminated_at: newStatus === ConsentStatus.Terminated ? new Date() : null,
        },
      });

      await tx.consent_audit_log.create({
        data: {
          consent_request_id: id,
          step: consent.current_step,
          action: ConsentAction.Reject,
          previous_status: consent.status,
          new_status: newStatus,
          performed_by_id: caller.id,
          performed_by_role: caller.type,
          actor_consent_role: actorRole,
          title: getConsentAuditTitle(ConsentAction.Reject, consent.current_step),
          remarks: formatAuditRemarks(ConsentAction.Reject, trimmedReason),
        },
      });

      if (
        consent.consent_type === ConsentType.PayoutRequest &&
        newStatus === ConsentStatus.Terminated &&
        consent.entity_id
      ) {
        await tx.dealer_payout_request.update({
          where: { id: consent.entity_id },
          data: {
            status: DealerPayoutRequestStatus.Rejected,
            rejected_at: new Date(),
          },
        });

        await tx.dealer_package_order.updateMany({
          where: {
            payout_request_id: consent.entity_id,
            payout_status: DealerPayoutStatus.PayoutPending,
          },
          data: {
            payout_status: DealerPayoutStatus.Unpaid,
            payout_request_id: null,
          },
        });
      }

      if (consent.entity_type === ConsentEntityType.Order && consent.entity_id) {
        await this.orderActivityService?.logActivitySafe(
          {
            orderId: consent.entity_id,
            activityType: OrderActivityType.ConsentUpdated,
            title: `Consent ${newStatus === ConsentStatus.Terminated ? 'Terminated' : 'Rejected'}: ${consent.consent_type}`,
            remarks: trimmedReason,
            actorId: caller.id,
            actorRole: caller.type,
            metadata: {
              consent_id: consent.id,
              consent_type: consent.consent_type,
              new_status: newStatus,
            },
          },
          tx,
        );
      }

      return updated;
    });
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Querying & Auditing
  // ─────────────────────────────────────────────────────────────────────────

  async findAll(query: ConsentQueryDto) {
    const { page, limit, skip } = normalizePagination(query.page, query.limit);

    const where: Prisma.consent_requestWhereInput = {};

    if (query.search?.trim()) {
      const q = query.search.trim();
      const numericId = parseSearchNumericId(q);
      const orConditions: Prisma.consent_requestWhereInput[] = [
        { formated_id: { contains: q, mode: 'insensitive' } },
        { title: { contains: q, mode: 'insensitive' } },
        { description: { contains: q, mode: 'insensitive' } },
      ];
      if (numericId) {
        orConditions.push({ id: numericId }, { entity_id: numericId });
      }
      where.AND = [{ OR: orConditions }];
    }

    const [items, total] = await Promise.all([
      this.prisma.consent_request.findMany({
        where,
        skip,
        take: limit,
        orderBy: { created_at: 'desc' },
        include: {
          audit_logs: {
            orderBy: { created_at: 'desc' },
            take: 1, // Include latest log in summary
          },
        },
      }),
      this.prisma.consent_request.count({ where }),
    ]);

    const adminIds = Array.from(
      new Set(
        items
          .map((item) => item.audit_logs?.[0])
          .filter(
            (log) =>
              log &&
              (log.performed_by_role === Role.Admin ||
                log.performed_by_role === Role.SuperAdmin),
          )
          .map((log) => log.performed_by_id),
      ),
    );

    const adminNameMap = await this.getAdminNameMap(adminIds);

    const enrichedItems = items.map((item) => {
      const latestLog = item.audit_logs?.[0];
      const isAdminLog =
        latestLog &&
        (latestLog.performed_by_role === Role.Admin ||
          latestLog.performed_by_role === Role.SuperAdmin);
      return {
        ...item,
        last_actioned_admin_name: isAdminLog
          ? adminNameMap.get(latestLog.performed_by_id) ?? null
          : null,
      };
    });

    return {
      items: enrichedItems,
      pagination: buildPaginationMeta(page, limit, total),
    };
  }

  async findById(id: number) {
    const consent = await this.prisma.consent_request.findUnique({
      where: { id },
    });

    if (!consent) {
      throw new NotFoundException(`Consent request with ID ${id} was not found.`);
    }

    const [latestAdminLog, latestRejectLog] = await Promise.all([
      this.prisma.consent_audit_log.findFirst({
        where: {
          consent_request_id: id,
          performed_by_role: { in: [Role.Admin, Role.SuperAdmin] },
        },
        orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
        select: { performed_by_id: true },
      }),
      this.prisma.consent_audit_log.findFirst({
        where: {
          consent_request_id: id,
          action: ConsentAction.Reject,
        },
        orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
        select: { previous_status: true },
      }),
    ]);

    let lastActionedAdminName: string | null = null;
    if (latestAdminLog) {
      const admin = await this.prisma.admin.findUnique({
        where: { id: latestAdminLog.performed_by_id },
        select: { name: true },
      });
      lastActionedAdminName = admin?.name ?? null;
    }

    return {
      ...consent,
      action: this.getNextAction(consent.status),
      current_reject: latestRejectLog?.previous_status ?? null,
      last_actioned_admin_name: lastActionedAdminName,
    };
  }

  /**
   * Returns the next forward action for a given consent status.
   */
  private getNextAction(status: ConsentStatus): ConsentAction | null {
    switch (status) {
      case ConsentStatus.PendingApproval:
        return ConsentAction.Approve;
      case ConsentStatus.PendingVerification:
        return ConsentAction.Verify;
      case ConsentStatus.PendingFinalization:
        return ConsentAction.Finalize;
      default:
        return null;
    }
  }

  async getAuditLogs(id: number) {
    const consent = await this.prisma.consent_request.findUnique({
      where: { id },
      select: { id: true },
    });

    if (!consent) {
      throw new NotFoundException(`Consent request with ID ${id} was not found.`);
    }

    const logs = await this.prisma.consent_audit_log.findMany({
      where: { consent_request_id: id },
      orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
    });

    const adminIds = Array.from(
      new Set(
        logs
          .filter(
            (l) =>
              l.performed_by_role === Role.Admin ||
              l.performed_by_role === Role.SuperAdmin,
          )
          .map((l) => l.performed_by_id),
      ),
    );
    const vendorIds = Array.from(
      new Set(
        logs
          .filter((l) => l.performed_by_role === Role.Vendor)
          .map((l) => l.performed_by_id),
      ),
    );
    const dealerIds = Array.from(
      new Set(
        logs
          .filter((l) => l.performed_by_role === Role.Dealer)
          .map((l) => l.performed_by_id),
      ),
    );

    const [adminNameMap, vendorNameMap, dealerNameMap] = await Promise.all([
      this.getAdminNameMap(adminIds),
      this.getVendorNameMap(vendorIds),
      this.getDealerNameMap(dealerIds),
    ]);

    return logs.map((log) => {
      let performedByName: string | null = null;
      if (
        log.performed_by_role === Role.Admin ||
        log.performed_by_role === Role.SuperAdmin
      ) {
        performedByName = adminNameMap.get(log.performed_by_id) ?? null;
      } else if (log.performed_by_role === Role.Vendor) {
        performedByName = vendorNameMap.get(log.performed_by_id) ?? null;
      } else if (log.performed_by_role === Role.Dealer) {
        performedByName = dealerNameMap.get(log.performed_by_id) ?? null;
      }
      return {
        ...log,
        title: getConsentAuditTitle(log.action, log.step),
        performed_by_name: performedByName,
      };
    });
  }

  private async getAdminNameMap(ids: number[]): Promise<Map<number, string>> {
    const map = new Map<number, string>();
    if (ids.length === 0) return map;

    const admins = await this.prisma.admin.findMany({
      where: { id: { in: ids } },
      select: { id: true, name: true },
    });

    for (const admin of admins) {
      map.set(admin.id, admin.name);
    }
    return map;
  }

  private async getVendorNameMap(ids: number[]): Promise<Map<number, string>> {
    const map = new Map<number, string>();
    if (ids.length === 0) return map;

    const vendors = await this.prisma.vendor.findMany({
      where: { id: { in: ids } },
      select: { id: true, vendor_name: true, organization_name: true },
    });

    for (const vendor of vendors) {
      map.set(vendor.id, vendor.vendor_name || vendor.organization_name);
    }
    return map;
  }

  private async getDealerNameMap(ids: number[]): Promise<Map<number, string>> {
    const map = new Map<number, string>();
    if (ids.length === 0) return map;

    const dealers = await this.prisma.dealer.findMany({
      where: { id: { in: ids } },
      select: { id: true, name: true },
    });

    for (const dealer of dealers) {
      map.set(dealer.id, dealer.name);
    }
    return map;
  }

  /**
   * Fetches all ongoing and past consents grouped by consent_type.
   * Only groups that actually have created records are returned.
   * If no consents exist for the filter, groups is an empty array [].
   */
  async findGrouped(entityType?: ConsentEntityType, entityId?: number) {
    const where: Prisma.consent_requestWhereInput = {};
    if (entityType) where.entity_type = entityType;
    if (entityId !== undefined && entityId !== null) where.entity_id = Number(entityId);

    // Memory safeguard: if no filters are provided, cap at 100 to prevent unbounded memory growth
    const take = !entityType && (entityId === undefined || entityId === null) ? 100 : undefined;

    const allConsents = await this.prisma.consent_request.findMany({
      where,
      take,
      orderBy: { created_at: 'desc' },
      include: {
        audit_logs: {
          orderBy: { created_at: 'desc' },
          take: 1,
        },
      },
    });

    if (allConsents.length === 0) {
      return {
        entity_type: entityType || null,
        entity_id: entityId !== undefined && entityId !== null ? Number(entityId) : null,
        total_consents: 0,
        groups: [],
      };
    }

    // Group only created consents by consent_type in a single pass
    const groupsMap = new Map<
      ConsentType,
      {
        consent_type: ConsentType;
        label: string;
        total_count: number;
        has_active: boolean;
        active_consent: (typeof allConsents)[0] | null;
        items: typeof allConsents;
      }
    >();

    for (let i = 0; i < allConsents.length; i++) {
      const c = allConsents[i];
      let group = groupsMap.get(c.consent_type);

      if (!group) {
        group = {
          consent_type: c.consent_type,
          label: GLOBAL_CONSENT_LABEL_MAP.get(c.consent_type) || c.consent_type,
          total_count: 0,
          has_active: false,
          active_consent: null,
          items: [],
        };
        groupsMap.set(c.consent_type, group);
      }

      group.items.push(c);
      group.total_count++;

      if (!group.active_consent && ACTIVE_CONSENT_STATUS_SET.has(c.status)) {
        group.active_consent = c;
        group.has_active = true;
      }
    }

    return {
      entity_type: entityType || null,
      entity_id: entityId !== undefined && entityId !== null ? Number(entityId) : null,
      total_consents: allConsents.length,
      groups: Array.from(groupsMap.values()),
    };
  }

  /**
   * Backwards compatible alias for findGrouped
   */
  async findGroupedByEntity(entityType: ConsentEntityType, entityId: number) {
    return this.findGrouped(entityType, entityId);
  }
}
