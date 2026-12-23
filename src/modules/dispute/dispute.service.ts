import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  Logger,
  Optional,
} from '@nestjs/common';
import { PrismaService } from 'src/core/prisma/prisma.service';
import { StorageService } from 'src/services/storage/storage.service';
import {
  DisputeType,
  DisputeStatus,
  DisputeStep,
  DisputeAction,
  DisputeRole,
  OrderStatus,
  Role,
  ConsentEntityType,
  ConsentType,
  OrderActivityType,
  Prisma,
} from '@prisma/client';
import {
  buildPaginationMeta,
  normalizePagination,
  parseSearchNumericId,
} from 'src/core/utils/query-filter.util';
import {
  formatAuditRemarks,
  getDisputeAuditTitle,
} from 'src/core/utils/audit-log.util';
import { CreateDisputeDto } from './dto/create-dispute.dto';
import { ResolveDisputeDto } from './dto/resolve-dispute.dto';
import { VerifyDisputeDto } from './dto/verify-dispute.dto';
import { DisputeActionDto } from './dto/dispute-action.dto';
import { RejectDisputeDto } from './dto/reject-dispute.dto';
import { DisputeQueryDto } from './dto/dispute-query.dto';
import { JwtPayload } from 'src/services/jwt/interfaces/jwt-payload.interface';
import { randomUUID } from 'crypto';
import { OrderActivityService } from '../order/order-activity.service';

@Injectable()
export class DisputeService {
  private readonly logger = new Logger(DisputeService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storageService: StorageService,
    @Optional() private readonly orderActivityService?: OrderActivityService,
  ) {}

  // ─────────────────────────────────────────────────────────────────────────
  // ROLE VERIFICATION HELPER (Matching CMS Pattern)
  // ─────────────────────────────────────────────────────────────────────────

  private async verifyCallerDisputeRole(
    caller: JwtPayload,
    requiredRole: DisputeRole,
  ): Promise<void> {
    if (caller.type === Role.SuperAdmin) {
      return;
    }

    if (caller.type !== Role.Admin) {
      throw new ForbiddenException(
        `Action requires '${requiredRole}' role. Only Administrators can perform this action.`,
      );
    }

    const admin = await this.prisma.admin.findUnique({
      where: { id: caller.id },
      select: { id: true, is_deleted: true, dispute_roles: true, consent_roles: true },
    });

    if (!admin || admin.is_deleted) {
      throw new ForbiddenException('Admin account is inactive or not found.');
    }

    const hasDirectRole = admin.dispute_roles && admin.dispute_roles.includes(requiredRole);
    const hasConsentRoleFallback =
      admin.consent_roles && admin.consent_roles.includes(requiredRole as any);

    if (!hasDirectRole && !hasConsentRoleFallback) {
      throw new ForbiddenException(
        `Action requires '${requiredRole}' dispute role. Your current dispute roles: [${(admin.dispute_roles || []).join(', ') || 'None'}].`,
      );
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // STEP 1: CREATE DISPUTE (Vendor Only)
  // ─────────────────────────────────────────────────────────────────────────

  async createDispute(
    dto: CreateDisputeDto,
    caller: JwtPayload,
    files?: Express.Multer.File[],
  ) {
    // 1. Resolve vendor identity
    let vendorId: number;
    if (caller.type === Role.Vendor) {
      vendorId = caller.id;
    } else if (caller.type === Role.SuperAdmin || caller.type === Role.Admin) {
      // If admin creates on behalf of vendor, infer from order
      const targetOrder = await this.prisma.order.findUnique({
        where: { id: dto.order_id },
        select: { vendor_id: true },
      });
      if (!targetOrder?.vendor_id) {
        throw new BadRequestException('Target order does not have an assigned vendor.');
      }
      vendorId = targetOrder.vendor_id;
    } else {
      throw new ForbiddenException('Only vendors can submit dispute requests.');
    }

    // 2. Validate Order existence and ownership
    const order = await this.prisma.order.findUnique({
      where: { id: dto.order_id },
      select: {
        id: true,
        formated_id: true,
        vendor_id: true,
        status: true,
        completion_time: true,
      },
    });

    if (!order) {
      throw new NotFoundException(`Order #${dto.order_id} was not found.`);
    }

    if (caller.type === Role.Vendor && order.vendor_id !== vendorId) {
      throw new ForbiddenException(
        'You can only submit dispute requests for orders assigned to your vendor account.',
      );
    }

    // 3. Validate Order status is Completed
    if (order.status !== OrderStatus.Completed) {
      throw new BadRequestException(
        `Dispute can only be raised for orders with status 'Completed'. Current order status is '${order.status}'.`,
      );
    }

    // 4. CRITICAL INTERLOCKING RULE: Check if CMS OrderClosure already initiated
    const existingClosureConsent = await this.prisma.consent_request.findFirst({
      where: {
        entity_type: ConsentEntityType.Order,
        entity_id: order.id,
        consent_type: ConsentType.OrderClosure,
      },
      select: { id: true, status: true, created_at: true },
    });

    if (existingClosureConsent) {
      throw new BadRequestException(
        `Dispute window for Order #${order.id} (${order.formated_id}) is closed. Order closure request (#${existingClosureConsent.id}) has already been generated in CMS.`,
      );
    }

    // 5. Check if an active dispute of the same type is already pending
    const existingPendingDispute = await this.prisma.dispute_request.findFirst({
      where: {
        order_id: order.id,
        dispute_type: dto.dispute_type,
        status: {
          in: [
            DisputeStatus.PendingResolution,
            DisputeStatus.ReturnedToResolver,
            DisputeStatus.PendingVerification,
            DisputeStatus.PendingFinalization,
          ],
        },
      },
      select: { id: true, formated_id: true, status: true, current_step: true },
    });

    if (existingPendingDispute) {
      throw new BadRequestException(
        `An active ${dto.dispute_type} (${existingPendingDispute.formated_id || '#' + existingPendingDispute.id}) is already ${existingPendingDispute.status} at step ${existingPendingDispute.current_step} for this order.`,
      );
    }

    // 6. Handle file uploads to S3
    const proofUrls: string[] = dto.proof_urls ? [...dto.proof_urls] : [];
    if (files && files.length > 0) {
      const uploadTasks = files.map((file, index) =>
        this.storageService.uploadFileAsync({
          buffer: file.buffer,
          originalName: file.originalname,
          mimeType: file.mimetype,
          size: file.size,
          folderPath: `disputes/proofs/${randomUUID()}/${index}`,
        }),
      );
      const uploadedFiles = await Promise.all(uploadTasks);
      proofUrls.push(...uploadedFiles.map((f) => f.url));
    }

    if (proofUrls.length === 0) {
      throw new BadRequestException(
        'At least one proof document / receipt image is required to raise a dispute.',
      );
    }

    // 7. Atomic creation in Database Transaction
    return this.prisma.$transaction(async (tx) => {
      const createdDispute = await tx.dispute_request.create({
        data: {
          formated_id: '', // Populated by DB trigger (DSP0000001)
          order_id: order.id,
          vendor_id: vendorId,
          dispute_type: dto.dispute_type,
          claimed_amount: dto.claimed_amount,
          resolved_amount: null, // null until Resolver sets it at Step 2
          description: dto.description?.trim() || null,
          proof_urls: proofUrls,
          status: DisputeStatus.PendingResolution,
          current_step: DisputeStep.Resolution,
          created_by_id: caller.id,
        },
      });

      // Create Step 1 Audit Log
      await tx.dispute_audit_log.create({
        data: {
          dispute_request_id: createdDispute.id,
          step: DisputeStep.Resolution,
          action: DisputeAction.Submit,
          previous_status: DisputeStatus.PendingResolution,
          new_status: DisputeStatus.PendingResolution,
          performed_by_id: caller.id,
          performed_by_role: caller.type,
          actor_dispute_role: null,
          claimed_amount: dto.claimed_amount,
          resolved_amount: null,
          title: getDisputeAuditTitle(DisputeAction.Submit, DisputeStep.Resolution),
          remarks: formatAuditRemarks(
            DisputeAction.Submit,
            dto.description,
            'Dispute submitted by vendor.',
          ),
          metadata: {
            order_id: order.id,
            order_formated_id: order.formated_id,
            dispute_type: dto.dispute_type,
            proof_count: proofUrls.length,
          },
        },
      });

      this.logger.log(
        `Dispute #${createdDispute.id} (${createdDispute.formated_id}) created for Order #${order.id} by Vendor #${vendorId}. Type: ${dto.dispute_type}, Demanded: ₹${dto.claimed_amount}. CMS Auto-Creation is now paused.`,
      );

      await this.orderActivityService?.logActivitySafe(
        {
          orderId: order.id,
          activityType: OrderActivityType.DisputeRequested,
          title: `Dispute Raised (${createdDispute.formated_id || '#' + createdDispute.id}): ${dto.dispute_type}`,
          remarks: dto.description?.trim() || null,
          actorId: vendorId,
          actorRole: Role.Vendor,
          metadata: {
            dispute_id: createdDispute.id,
            dispute_type: dto.dispute_type,
            claimed_amount: dto.claimed_amount,
          },
        },
        tx,
      );

      return createdDispute;
    });
  }

  // ─────────────────────────────────────────────────────────────────────────
  // STEP 2: RESOLUTION (Role: Resolver)
  // ─────────────────────────────────────────────────────────────────────────

  async resolve(
    id: number,
    dto: ResolveDisputeDto,
    caller: JwtPayload,
    file?: Express.Multer.File,
  ) {
    await this.verifyCallerDisputeRole(caller, DisputeRole.Resolver);

    const dispute = await this.prisma.dispute_request.findUnique({
      where: { id },
      include: { order: true },
    });

    if (!dispute) {
      throw new NotFoundException(`Dispute #${id} was not found.`);
    }

    if (
      (dispute.status !== DisputeStatus.PendingResolution &&
        dispute.status !== DisputeStatus.ReturnedToResolver) ||
      dispute.current_step !== DisputeStep.Resolution
    ) {
      throw new BadRequestException(
        `Dispute #${id} cannot be resolved at current state (Status: ${dispute.status}, Step: ${dispute.current_step}). Expected: PendingResolution or ReturnedToResolver at step Resolution.`,
      );
    }

    const resolvedAmount = Number(dto.resolved_amount);
    if (resolvedAmount < 0 || resolvedAmount > dispute.claimed_amount) {
      throw new BadRequestException(
        `Resolved amount (₹${resolvedAmount}) must be between ₹0 and claimed amount (₹${dispute.claimed_amount}).`,
      );
    }

    const uploadedFileUrl = await this.uploadAuditFile(file);

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.dispute_request.update({
        where: { id },
        data: {
          status: DisputeStatus.PendingVerification,
          current_step: DisputeStep.Verification,
          resolved_amount: resolvedAmount,
        },
      });

      await tx.dispute_audit_log.create({
        data: {
          dispute_request_id: id,
          step: DisputeStep.Resolution,
          action: DisputeAction.Resolve,
          previous_status: dispute.status,
          new_status: DisputeStatus.PendingVerification,
          performed_by_id: caller.id,
          performed_by_role: caller.type,
          actor_dispute_role: DisputeRole.Resolver,
          claimed_amount: dispute.claimed_amount,
          resolved_amount: resolvedAmount,
          title: getDisputeAuditTitle(DisputeAction.Resolve, DisputeStep.Resolution),
          remarks: formatAuditRemarks(
            DisputeAction.Resolve,
            dto.remarks,
            `Dispute evaluated by Resolver. Resolved amount set to ₹${resolvedAmount} (claimed: ₹${dispute.claimed_amount}).`,
          ),
          file: uploadedFileUrl,
        },
      });

      this.logger.log(
        `Dispute #${id} (${dispute.formated_id}) resolved at Step 2 by Admin #${caller.id}. Resolved Amount: ₹${resolvedAmount}.`,
      );
      return updated;
    });
  }

  // Backward-compatible alias for Step 2
  async approve(id: number, dto: ResolveDisputeDto, caller: JwtPayload) {
    return this.resolve(id, dto, caller);
  }

  // ─────────────────────────────────────────────────────────────────────────
  // STEP 3: VERIFICATION (Role: Verifier) — Independent Audit (Amounts Locked)
  // ─────────────────────────────────────────────────────────────────────────

  async verify(
    id: number,
    dto: DisputeActionDto,
    caller: JwtPayload,
    file?: Express.Multer.File,
  ) {
    await this.verifyCallerDisputeRole(caller, DisputeRole.Verifier);

    const dispute = await this.prisma.dispute_request.findUnique({
      where: { id },
      include: { order: true },
    });

    if (!dispute) {
      throw new NotFoundException(`Dispute #${id} was not found.`);
    }

    if (
      dispute.status !== DisputeStatus.PendingVerification ||
      dispute.current_step !== DisputeStep.Verification
    ) {
      throw new BadRequestException(
        `Dispute #${id} cannot be verified at current state (Status: ${dispute.status}, Step: ${dispute.current_step}). Expected: PendingVerification at step Verification.`,
      );
    }

    // Separation of duties: Verifier cannot be the admin who resolved at Step 2
    if (caller.type !== Role.SuperAdmin) {
      const step2Resolution = await this.prisma.dispute_audit_log.findFirst({
        where: {
          dispute_request_id: id,
          step: DisputeStep.Resolution,
          action: DisputeAction.Resolve,
          performed_by_id: caller.id,
        },
      });

      if (step2Resolution) {
        throw new ForbiddenException(
          'Separation of duties violation: The administrator who resolved Step 2 cannot verify Step 3 for the same dispute.',
        );
      }
    }

    const uploadedFileUrl = await this.uploadAuditFile(file);

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.dispute_request.update({
        where: { id },
        data: {
          status: DisputeStatus.PendingFinalization,
          current_step: DisputeStep.Finalization,
        },
      });

      await tx.dispute_audit_log.create({
        data: {
          dispute_request_id: id,
          step: DisputeStep.Verification,
          action: DisputeAction.Verify,
          previous_status: DisputeStatus.PendingVerification,
          new_status: DisputeStatus.PendingFinalization,
          performed_by_id: caller.id,
          performed_by_role: caller.type,
          actor_dispute_role: DisputeRole.Verifier,
          claimed_amount: dispute.claimed_amount,
          resolved_amount: dispute.resolved_amount,
          title: getDisputeAuditTitle(DisputeAction.Verify, DisputeStep.Verification),
          remarks: formatAuditRemarks(
            DisputeAction.Verify,
            dto.remarks,
            `Dispute verified at Step 3. Resolved amount ₹${dispute.resolved_amount ?? 0} cleared for finalization.`,
          ),
          file: uploadedFileUrl,
        },
      });

      this.logger.log(
        `Dispute #${id} (${dispute.formated_id}) verified at Step 3 by Admin #${caller.id}. Resolved Amount: ₹${dispute.resolved_amount}.`,
      );
      return updated;
    });
  }

  // ─────────────────────────────────────────────────────────────────────────
  // STEP 3 (BRANCH B): SEND BACK TO RESOLVER (Role: Verifier)
  // ─────────────────────────────────────────────────────────────────────────

  async sendBack(id: number, dto: RejectDisputeDto, caller: JwtPayload) {
    await this.verifyCallerDisputeRole(caller, DisputeRole.Verifier);

    const dispute = await this.prisma.dispute_request.findUnique({
      where: { id },
    });

    if (!dispute) {
      throw new NotFoundException(`Dispute #${id} was not found.`);
    }

    if (
      dispute.status !== DisputeStatus.PendingVerification ||
      dispute.current_step !== DisputeStep.Verification
    ) {
      throw new BadRequestException(
        `Dispute #${id} cannot be sent back at current state (Status: ${dispute.status}, Step: ${dispute.current_step}). Expected: PendingVerification at step Verification.`,
      );
    }

    if (caller.type !== Role.SuperAdmin) {
      const step2Resolution = await this.prisma.dispute_audit_log.findFirst({
        where: {
          dispute_request_id: id,
          step: DisputeStep.Resolution,
          action: DisputeAction.Resolve,
          performed_by_id: caller.id,
        },
      });

      if (step2Resolution) {
        throw new ForbiddenException(
          'Separation of duties violation: The administrator who resolved Step 2 cannot send back Step 3 for the same dispute.',
        );
      }
    }

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.dispute_request.update({
        where: { id },
        data: {
          status: DisputeStatus.ReturnedToResolver,
          current_step: DisputeStep.Resolution,
        },
      });

      await tx.dispute_audit_log.create({
        data: {
          dispute_request_id: id,
          step: DisputeStep.Verification,
          action: DisputeAction.SendBack,
          previous_status: DisputeStatus.PendingVerification,
          new_status: DisputeStatus.ReturnedToResolver,
          performed_by_id: caller.id,
          performed_by_role: caller.type,
          actor_dispute_role: DisputeRole.Verifier,
          claimed_amount: dispute.claimed_amount,
          resolved_amount: dispute.resolved_amount,
          title: getDisputeAuditTitle(DisputeAction.SendBack, DisputeStep.Verification),
          remarks: formatAuditRemarks(DisputeAction.SendBack, dto.remarks),
        },
      });

      this.logger.log(
        `Dispute #${id} (${dispute.formated_id}) sent back to Resolver by Admin #${caller.id}.`,
      );
      return updated;
    });
  }

  // ─────────────────────────────────────────────────────────────────────────
  // STEP 4: FINALIZATION (Role: Finalizer) -> Permission Granted
  // ─────────────────────────────────────────────────────────────────────────

  async finalize(
    id: number,
    dto: DisputeActionDto,
    caller: JwtPayload,
    file?: Express.Multer.File,
  ) {
    await this.verifyCallerDisputeRole(caller, DisputeRole.Finalizer);

    const dispute = await this.prisma.dispute_request.findUnique({
      where: { id },
      include: { order: true },
    });

    if (!dispute) {
      throw new NotFoundException(`Dispute #${id} was not found.`);
    }

    if (
      dispute.status !== DisputeStatus.PendingFinalization ||
      dispute.current_step !== DisputeStep.Finalization
    ) {
      throw new BadRequestException(
        `Dispute #${id} cannot be finalized at current state (Status: ${dispute.status}, Step: ${dispute.current_step}). Expected: PendingFinalization at step Finalization.`,
      );
    }

    // Separation of duties: Finalizer cannot be the admin who verified at Step 3
    if (caller.type !== Role.SuperAdmin) {
      const step3Verification = await this.prisma.dispute_audit_log.findFirst({
        where: {
          dispute_request_id: id,
          step: DisputeStep.Verification,
          action: DisputeAction.Verify,
          performed_by_id: caller.id,
        },
      });

      if (step3Verification) {
        throw new ForbiddenException(
          'Separation of duties violation: The administrator who verified Step 3 cannot finalize Step 4 for the same dispute.',
        );
      }
    }

    const uploadedFileUrl = await this.uploadAuditFile(file);

    return this.prisma.$transaction(async (tx) => {
      const now = new Date();
      const isZeroApproved = (dispute.resolved_amount ?? 0) === 0;

      const updated = await tx.dispute_request.update({
        where: { id },
        data: {
          status: DisputeStatus.PermissionGranted,
          current_step: DisputeStep.Completed,
          finalized_at: now,
        },
      });

      await tx.dispute_audit_log.create({
        data: {
          dispute_request_id: id,
          step: DisputeStep.Finalization,
          action: DisputeAction.Finalize,
          previous_status: DisputeStatus.PendingFinalization,
          new_status: DisputeStatus.PermissionGranted,
          performed_by_id: caller.id,
          performed_by_role: caller.type,
          actor_dispute_role: DisputeRole.Finalizer,
          claimed_amount: dispute.claimed_amount,
          resolved_amount: dispute.resolved_amount,
          title: getDisputeAuditTitle(DisputeAction.Finalize, DisputeStep.Finalization),
          remarks: formatAuditRemarks(
            DisputeAction.Finalize,
            dto.remarks,
            isZeroApproved
              ? 'Dispute finalized at Step 4 with ₹0 approved amount (No payment required).'
              : 'Dispute finalized at Step 4. Permission Granted. Final dispute amount resolved.',
          ),
          file: uploadedFileUrl,
        },
      });

      this.logger.log(
        `Dispute #${id} (${dispute.formated_id}) finalized at Step 4 by Admin #${caller.id}. Status: ${DisputeStatus.PermissionGranted}, Resolved Amount: ₹${dispute.resolved_amount}. 24-hour countdown for Order #${dispute.order_id} closure begins now.`,
      );
      await this.orderActivityService?.logActivitySafe(
        {
          orderId: dispute.order_id,
          activityType: OrderActivityType.DisputeUpdated,
          title: `Dispute Finalized (${dispute.formated_id}): Resolved ₹${dispute.resolved_amount}`,
          remarks: dto.remarks?.trim() || null,
          actorId: caller.id,
          actorRole: caller.type,
          metadata: {
            dispute_id: id,
            resolved_amount: dispute.resolved_amount,
            status: DisputeStatus.PermissionGranted,
          },
        },
        tx,
      );

      return updated;
    });
  }

  // ─────────────────────────────────────────────────────────────────────────
  // REJECTION / BACKTRACKING FLOW
  // ─────────────────────────────────────────────────────────────────────────

  async reject(id: number, dto: RejectDisputeDto, caller: JwtPayload) {
    const dispute = await this.prisma.dispute_request.findUnique({
      where: { id },
    });

    if (!dispute) {
      throw new NotFoundException(`Dispute #${id} was not found.`);
    }

    if (
      dispute.status === DisputeStatus.PermissionGranted ||
      dispute.status === DisputeStatus.Terminated ||
      dispute.current_step === DisputeStep.Completed
    ) {
      throw new BadRequestException(
        `Dispute #${id} is already in terminal state '${dispute.status}'. Cannot be rejected.`,
      );
    }

    if (dispute.current_step === DisputeStep.Resolution) {
      throw new BadRequestException(
        `Dispute #${id} is already at Resolution step. To reject the claimed amount, set resolved_amount to 0 and resolve it.`,
      );
    }

    // Verify caller role for the current step (Verification or Finalization)
    const requiredRole =
      dispute.current_step === DisputeStep.Verification
        ? DisputeRole.Verifier
        : DisputeRole.Finalizer;

    await this.verifyCallerDisputeRole(caller, requiredRole);

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.dispute_request.update({
        where: { id },
        data: {
          status: DisputeStatus.ReturnedToResolver,
          current_step: DisputeStep.Resolution,
        },
      });

      await tx.dispute_audit_log.create({
        data: {
          dispute_request_id: id,
          step: dispute.current_step,
          action: DisputeAction.Reject,
          previous_status: dispute.status,
          new_status: DisputeStatus.ReturnedToResolver,
          performed_by_id: caller.id,
          performed_by_role: caller.type,
          actor_dispute_role: requiredRole,
          claimed_amount: dispute.claimed_amount,
          resolved_amount: dispute.resolved_amount,
          title: getDisputeAuditTitle(DisputeAction.Reject, dispute.current_step),
          remarks: formatAuditRemarks(DisputeAction.Reject, dto.remarks),
        },
      });

      this.logger.log(
        `Dispute #${id} (${dispute.formated_id}) rejected at ${dispute.current_step} by Admin #${caller.id} and returned to Resolver. Reason: "${dto.remarks.trim()}".`,
      );
      await this.orderActivityService?.logActivitySafe(
        {
          orderId: dispute.order_id,
          activityType: OrderActivityType.DisputeUpdated,
          title: `Dispute Rejected & Returned (${dispute.formated_id})`,
          remarks: dto.remarks.trim(),
          actorId: caller.id,
          actorRole: caller.type,
          metadata: {
            dispute_id: id,
            status: DisputeStatus.ReturnedToResolver,
          },
        },
        tx,
      );

      return updated;
    });
  }

  // ─────────────────────────────────────────────────────────────────────────
  // READ / QUERY METHODS
  // ─────────────────────────────────────────────────────────────────────────

  async findAll(query: DisputeQueryDto, vendorId?: number) {
    const { page, limit, skip } = normalizePagination(query.page, query.limit);

    const where: Prisma.dispute_requestWhereInput = {};
    if (vendorId) where.vendor_id = vendorId;

    if (query.search?.trim()) {
      const q = query.search.trim();
      const numericId = parseSearchNumericId(q);
      const orConditions: Prisma.dispute_requestWhereInput[] = [
        { formated_id: { contains: q, mode: 'insensitive' } },
        { description: { contains: q, mode: 'insensitive' } },
        { order: { formated_id: { contains: q, mode: 'insensitive' } } },
        { vendor: { formated_id: { contains: q, mode: 'insensitive' } } },
        { vendor: { vendor_name: { contains: q, mode: 'insensitive' } } },
        { vendor: { organization_name: { contains: q, mode: 'insensitive' } } },
        { vendor: { mobile_number: { contains: q, mode: 'insensitive' } } },
      ];
      if (numericId) {
        orConditions.push({ id: numericId }, { order_id: numericId });
      }
      where.AND = [{ OR: orConditions }];
    }

    const [total, items] = await Promise.all([
      this.prisma.dispute_request.count({ where }),
      this.prisma.dispute_request.findMany({
        where,
        skip,
        take: limit,
        orderBy: { created_at: 'desc' },
        include: {
          order: {
            select: {
              id: true,
              formated_id: true,
              status: true,
              completion_time: true,
            },
          },
          vendor: {
            select: {
              id: true,
              formated_id: true,
              vendor_name: true,
              mobile_number: true,
            },
          },
        },
      }),
    ]);

    return {
      items,
      pagination: buildPaginationMeta(page, limit, total),
    };
  }

  async findById(id: number) {
    const dispute = await this.prisma.dispute_request.findUnique({
      where: { id },
      include: {
        order: {
          select: {
            id: true,
            formated_id: true,
            status: true,
            completion_time: true,
            fleet_type: true,
            created_at: true,
          },
        },
        vendor: {
          select: {
            id: true,
            formated_id: true,
            vendor_name: true,
            organization_name: true,
            mobile_number: true,
            email: true,
          },
        },
        audit_logs: {
          orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
        },
      },
    });

    if (!dispute) {
      throw new NotFoundException(`Dispute #${id} was not found.`);
    }

    const getLatestStepRemark = (step: DisputeStep): string | null => {
      const match = [...dispute.audit_logs]
        .reverse()
        .find((log) => log.step === step && log.action !== DisputeAction.Submit);
      return match?.remarks ?? null;
    };

    const latestRejectLog = [...dispute.audit_logs]
      .reverse()
      .find(
        (log) =>
          log.action === DisputeAction.Reject ||
          (log.action === DisputeAction.Finalize &&
            log.new_status === DisputeStatus.Terminated),
      );

    return {
      ...dispute,
      resolved_amount: dispute.resolved_amount ?? null,
      resolver_remarks: getLatestStepRemark(DisputeStep.Resolution),
      verifier_remarks: getLatestStepRemark(DisputeStep.Verification),
      finalizer_remarks: getLatestStepRemark(DisputeStep.Finalization),
      action: this.getNextAction(dispute.status),
      current_reject: latestRejectLog?.previous_status ?? null,
    };
  }

  /**
   * Uploads an optional audit log attachment to cloud storage.
   */
  private async uploadAuditFile(file?: Express.Multer.File): Promise<string | null> {
    if (!file?.buffer || file.buffer.length === 0) {
      return null;
    }
    const uploaded = await this.storageService.uploadFileAsync({
      buffer: file.buffer,
      originalName: file.originalname,
      mimeType: file.mimetype,
      size: file.size,
      folderPath: `disputes/audit-files/${randomUUID()}`,
    });
    return uploaded.url;
  }

  /**
   * Returns the next forward action for a given dispute status.
   */
  private getNextAction(status: DisputeStatus): DisputeAction | null {
    switch (status) {
      case DisputeStatus.PendingResolution:
      case DisputeStatus.ReturnedToResolver:
        return DisputeAction.Resolve;
      case DisputeStatus.PendingVerification:
        return DisputeAction.Verify;
      case DisputeStatus.PendingFinalization:
        return DisputeAction.Finalize;
      default:
        return null;
    }
  }

  async findByVendor(vendorId: number, query: DisputeQueryDto) {
    return this.findAll(query, vendorId);
  }

  async getAuditLogs(id: number) {
    const dispute = await this.prisma.dispute_request.findUnique({
      where: { id },
      select: { id: true, dispute_type: true, description: true },
    });

    if (!dispute) {
      throw new NotFoundException(`Dispute #${id} was not found.`);
    }

    const logs = await this.prisma.dispute_audit_log.findMany({
      where: { dispute_request_id: id },
      orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
    });

    const adminIds = [
      ...new Set(
        logs
          .filter((log) => log.performed_by_role !== 'Vendor')
          .map((log) => log.performed_by_id),
      ),
    ];

    const admins =
      adminIds.length > 0
        ? await this.prisma.admin.findMany({
            where: { id: { in: adminIds } },
            select: { id: true, name: true },
          })
        : [];
    const adminNameMap = new Map(admins.map((a) => [a.id, a.name]));

    return logs.map((log) => {
      const resolvedTitle = getDisputeAuditTitle(log.action, log.step);
      return {
        ...log,
        dispute_type: dispute.dispute_type,
        title: resolvedTitle,
        heading: resolvedTitle,
        performed_by_name:
          log.performed_by_role !== 'Vendor'
            ? (adminNameMap.get(log.performed_by_id) ?? null)
            : null,
        description: dispute.description ?? null,
      };
    });
  }
}
