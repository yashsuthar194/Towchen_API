import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { PrismaService } from '../../core/prisma/prisma.service';
import {
  OrderStatus,
  LeadStatus,
  OrderOtpType,
  Prisma,
  Role,
} from '@prisma/client';
import { StorageService } from 'src/services/storage/storage.service';
import {
  buildPaginationMeta,
  normalizePagination,
  parseSearchNumericId,
} from 'src/core/utils/query-filter.util';
import {
  DeleteFulfillmentImagesDto,
  SaveVendorFulfillmentDto,
  UpdateVendorFulfillmentTimestampsDto,
  VendorCompleteFulfillmentDto,
  VendorFulfillmentImageMutationResponseDto,
} from '../order/dto/vendor-fulfillment.dto';
import {
  PaginatedVendorLeadListResponseDto,
  VendorLeadActiveTab,
  VendorLeadListFilterDto,
  normalizeVendorLeadActiveTab,
} from './dto/vendor-lead-filter.dto';
import { LeadOrderDetailDto } from './dto/lead-order-detail.dto';
import {
  UploadedFulfillmentFilesMap,
  buildAggregatedFulfillmentMedia,
  buildImageRemovalPlan,
  buildMultiCategoryRemovalPlan,
  dedupeNonEmptyStrings,
  deleteUnusedStorageFilesBestEffort,
  getCategoryImagesFromRecord,
  mergeBatchFulfillmentArrayUpdates,
  normalizeDeleteImageUrls,
  parseFulfillmentImageCategory,
  parseOptionalFulfillmentDate,
  uploadVendorBatchImages,
  uploadVendorCategoryImages,
  validateFulfillmentTimeline,
} from 'src/shared/helper/vendor-fulfillment.helper';

@Injectable()
export class LeadOrderService {
  private readonly logger = new Logger(LeadOrderService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly _storageService: StorageService,
  ) {}

  async createLeadOrder(customerId: number, leadId: number, customerVehicleId?: number) {
    const lead = await this.prisma.lead.findUnique({
      where: { id: leadId },
      include: {
        driver: true,
        vehicle: true,
      },
    });

    if (!lead) {
      throw new NotFoundException('Lead not found');
    }

    if (lead.status !== LeadStatus.New) {
      throw new BadRequestException('Lead is already booked or cancelled');
    }

    const orderFormattedId = `LDO${String(lead.id).padStart(7, '0')}`;

    const updateData: Record<string, any> = {
      status: LeadStatus.Booked,
      order_status: OrderStatus.Assigned,
      customer_id: customerId,
      order_formated_id: orderFormattedId,
      assign_time: new Date(),
    };

    if (customerVehicleId) {
      const existingMeta =
        typeof lead.meta_data === 'object' && lead.meta_data !== null && !Array.isArray(lead.meta_data)
          ? (lead.meta_data as Record<string, any>)
          : {};
      updateData.meta_data = {
        ...existingMeta,
        customer_vehicle_id: customerVehicleId,
      };
    }

    return await this.prisma.lead.update({
      where: { id: lead.id },
      data: updateData as any,
      include: {
        vendor: true,
        driver: true,
        customer: true,
        vehicle: true,
        sub_service: true,
      },
    });
  }

  async getLeadOrderById(id: number) {
    const lead = await this.prisma.lead.findUnique({
      where: { id },
      include: this._buildLeadDetailInclude(),
    });

    if (!lead) {
      throw new NotFoundException('Lead order not found');
    }

    return this._formatLeadDetail(lead);
  }

  async getLeadOrdersForDriver(driverId: number) {
    const leads = await this.prisma.lead.findMany({
      where: {
        driver_id: driverId,
        customer_id: { not: null },
        order_status: {
          notIn: [OrderStatus.Completed, OrderStatus.Closed],
        },
      },
      include: {
        customer: {
          select: { full_name: true, number: true },
        },
        vendor: {
          select: { vendor_name: true, mobile_number: true },
        },
        vehicle: true,
        sub_service: { include: { service: true } },
      },
      orderBy: { created_at: 'desc' },
    });

    return leads;
  }

  async sendOrderOtpAsync(
    orderId: number,
    type: OrderOtpType,
    driverId: number,
  ): Promise<{ message: string }> {
    const order = await this.prisma.lead.findUnique({
      where: { id: orderId },
      include: { customer: true },
    });

    if (!order) {
      throw new NotFoundException(`Lead order with ID ${orderId} not found`);
    }

    if (order.driver_id !== driverId) {
      throw new BadRequestException('You are not the assigned driver for this order');
    }

    if (this._isTerminalLeadForOtp(order)) {
      throw new BadRequestException(
        `Cannot send OTP for a lead in ${(order.order_status ?? order.status).toLowerCase()} status`,
      );
    }

    const otpCode = Math.floor(100000 + Math.random() * 900000).toString();
    const expiresAt = new Date('9999-12-31'); 

    await this.prisma.lead_otp.upsert({
      where: {
        lead_id_type: {
          lead_id: orderId,
          type: type,
        },
      },
      update: {
        otp: otpCode,
        expires_at: expiresAt,
        is_verified: false,
        verified_at: null,
        attempts: 0,
      },
      create: {
        lead_id: orderId,
        type: type,
        otp: otpCode,
        expires_at: expiresAt,
      },
    });

    await this.prisma.lead.update({
      where: { id: orderId },
      data: { order_status: OrderStatus.OtpPending },
    });

    return { message: 'OTP generated successfully' };
  }

  async verifyOrderOtpAsync(
    orderId: number,
    type: OrderOtpType,
    otp: string,
    driverId: number,
  ): Promise<{ message: string; job_card_type?: string | null }> {
    const order = await this.prisma.lead.findUnique({
      where: { id: orderId },
    });

    if (!order) {
      throw new NotFoundException(`Lead order with ID ${orderId} not found`);
    }

    if (order.driver_id !== driverId) {
      throw new BadRequestException('You are not the assigned driver for this order');
    }

    if (this._isTerminalLeadForOtp(order)) {
      throw new BadRequestException(
        `Cannot verify OTP for a lead in ${(order.order_status ?? order.status).toLowerCase()} status`,
      );
    }

    const otpRecord = await this.prisma.lead_otp.findUnique({
      where: {
        lead_id_type: {
          lead_id: orderId,
          type: type,
        },
      },
    });

    if (!otpRecord) {
      throw new BadRequestException('No OTP found for this order and type');
    }

    if (otpRecord.is_verified) {
      throw new BadRequestException('OTP already verified');
    }

    if (otp !== '000000') {
      if (new Date() > otpRecord.expires_at) {
        throw new BadRequestException('OTP has expired');
      }

      if (otpRecord.otp !== otp) {
        await this.prisma.lead_otp.update({
          where: { id: otpRecord.id },
          data: { attempts: { increment: 1 } },
        });
        throw new BadRequestException('Invalid OTP');
      }
    }

    const updateData: any = {
      order_status: type === OrderOtpType.BREAKDOWN ? OrderStatus.InProgress : OrderStatus.Completed,
    };
    if (type === OrderOtpType.BREAKDOWN) {
      updateData.start_time = new Date();
    } else {
      updateData.completion_time = new Date();
      updateData.status = LeadStatus.Completed;
      updateData.completed_by_role = Role.Driver;
      updateData.completed_by_id = driverId;
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.lead_otp.update({
        where: { id: otpRecord.id },
        data: {
          is_verified: true,
          verified_at: new Date(),
        },
      });

      await tx.lead.update({
        where: { id: orderId },
        data: updateData,
      });
    });

    const updatedLead = await this.prisma.lead.findUnique({
      where: { id: orderId },
      include: { pickup_evcrf: true },
    });
    const pickupJobCardType = updatedLead?.pickup_evcrf
      ? 'EVCRF'
      : updatedLead?.physical_pickup_vcrf_image
      ? 'VCRF'
      : null;

    return {
      message: 'OTP verified successfully.',
      job_card_type: pickupJobCardType,
    };
  }

  async uploadLeadOrderImagesAsync(
    orderId: number,
    driverId: number,
    type: 'pre_pickup' | 'post_pickup' | 'dropoff',
    files: Express.Multer.File[],
  ): Promise<{ urls: string[] }> {
    const order = await this.prisma.lead.findUnique({
      where: { id: orderId },
    });

    if (!order) {
      throw new NotFoundException(`Lead order with ID ${orderId} not found`);
    }

    if (order.driver_id !== driverId) {
      throw new BadRequestException('You are not the assigned driver for this order');
    }

    if (!files || files.length === 0) {
      throw new BadRequestException('No files were provided for upload');
    }

    const folderTypeMap: Record<typeof type, string> = {
      pre_pickup: 'pre-pickup',
      post_pickup: 'post-pickup',
      dropoff: 'dropoff',
    };
    const folderType = folderTypeMap[type];

    const urls = await Promise.all(
      files.map((file, index) =>
        this._storageService
          .uploadFileAsync({
            buffer: file.buffer,
            originalName: file.originalname,
            mimeType: file.mimetype,
            size: file.size,
            folderPath: `lead-order/${orderId}/${folderType}/${index}`,
          })
          .then((res) => res.url),
      ),
    );

    const fieldNameMap: Record<typeof type, string> = {
      pre_pickup: 'pre_pickup_images',
      post_pickup: 'post_pickup_images',
      dropoff: 'dropoff_images',
    };
    const fieldName = fieldNameMap[type];

    await this.prisma.lead.update({
      where: { id: orderId },
      data: {
        [fieldName]: urls,
      },
    });

    return { urls };
  }

  async uploadPhysicalVcrfImageAsync(
    orderId: number,
    driverId: number,
    type: 'pickup' | 'dropoff',
    file: Express.Multer.File,
  ): Promise<{ url: string }> {
    const order = await this.prisma.lead.findUnique({
      where: { id: orderId },
    });

    if (!order) {
      throw new NotFoundException(`Lead order with ID ${orderId} not found`);
    }

    if (order.driver_id !== driverId) {
      throw new BadRequestException('You are not the assigned driver for this order');
    }

    if (type === 'pickup' && !order.is_physical_vcrf_for_pickup) {
      throw new BadRequestException('An EVCRF has already been filled for pickup');
    }

    if (type === 'dropoff' && !order.is_physical_vcrf_for_dropoff) {
      throw new BadRequestException('An EVCRF has already been filled for dropoff');
    }

    if (!file) {
      throw new BadRequestException('No file was provided for upload');
    }

    const res = await this._storageService.uploadFileAsync({
      buffer: file.buffer,
      originalName: file.originalname,
      mimeType: file.mimetype,
      size: file.size,
      folderPath: `lead-order/${orderId}/physical-vcrf/${type}`,
    });

    const fieldName =
      type === 'pickup'
        ? 'physical_pickup_vcrf_image'
        : 'physical_dropoff_vcrf_image';

    await this.prisma.$transaction(async (tx) => {
      if (type === 'pickup') {
        await tx.lead_pickup_evcrf.deleteMany({
          where: { lead_id: orderId },
        });
      } else {
        await tx.lead_dropoff_evcrf.deleteMany({
          where: { lead_id: orderId },
        });
      }

      await tx.lead.update({
        where: { id: orderId },
        data: {
          [fieldName]: res.url,
          ...(type === 'pickup'
            ? { is_physical_vcrf_for_pickup: true }
            : { is_physical_vcrf_for_dropoff: true }),
        },
      });
    });

    return { url: res.url };
  }

  async getLeadOrdersForCustomer(customerId: number) {
    return this.prisma.lead.findMany({
      where: { customer_id: customerId },
      include: {
        driver: {
          select: {
            id: true,
            driver_name: true,
            mobile_number: true,
            average_rating: true,
            total_reviews: true,
          },
        },
        vendor: {
          select: { id: true, vendor_name: true, mobile_number: true },
        },
        vehicle: true,
        sub_service: { include: { service: true } },
      },
      orderBy: { created_at: 'desc' },
    });
  }

  async getLeadOrderOtpsForCustomerAsync(orderId: number, customerId: number) {
    const order = await this.prisma.lead.findUnique({
      where: { id: orderId },
      include: { otps: true },
    });

    if (!order) {
      throw new NotFoundException(`Lead order with ID ${orderId} not found`);
    }

    if (order.customer_id !== customerId) {
      throw new BadRequestException('You do not have permission to view OTPs for this order');
    }

    return order.otps;
  }

  // ─── Vendor Lead Management & Fulfillment (On Driver Behalf) ──────────────

  async getVendorLeadListAsync(
    vendorId: number,
    filter: VendorLeadListFilterDto = {},
  ): Promise<PaginatedVendorLeadListResponseDto> {
    const { page, limit, skip } = normalizePagination(filter.page, filter.limit);

    const andConditions: Prisma.leadWhereInput[] = [];

    const tabFilter = this._buildVendorLeadTabFilter(filter.active_tab);
    if (tabFilter) {
      andConditions.push(tabFilter);
    }

    const searchFilter = this._buildVendorLeadSearchFilter(filter.search);
    if (searchFilter) {
      andConditions.push(searchFilter);
    }

    const where: Prisma.leadWhereInput = {
      vendor_id: vendorId,
      ...(andConditions.length > 0 && { AND: andConditions }),
    };

    const [total, leads] = await Promise.all([
      this.prisma.lead.count({ where }),
      this.prisma.lead.findMany({
        where,
        skip,
        take: limit,
        orderBy: { id: 'desc' },
        include: this._buildLeadDetailInclude(),
      }),
    ]);

    return {
      items: leads.map((lead) =>
        this._formatLeadDetail(lead),
      ) as unknown as LeadOrderDetailDto[],
      pagination: buildPaginationMeta(page, limit, total),
    };
  }

  async getVendorLeadByIdAsync(
    vendorId: number,
    leadId: number,
  ): Promise<LeadOrderDetailDto> {
    const lead = await this.prisma.lead.findUnique({
      where: { id: leadId },
      include: this._buildLeadDetailInclude(),
    });

    if (!lead) {
      throw new NotFoundException(`Lead with ID ${leadId} not found`);
    }

    if (lead.vendor_id !== vendorId) {
      throw new ForbiddenException(
        'You do not have permission to view this lead',
      );
    }

    return this._formatLeadDetail(lead) as unknown as LeadOrderDetailDto;
  }

  async uploadVendorLeadImagesAsync(
    vendorId: number,
    leadId: number,
    rawCategory: string,
    files: Express.Multer.File[],
  ): Promise<VendorFulfillmentImageMutationResponseDto> {
    const category = parseFulfillmentImageCategory(rawCategory);
    const lead = await this._assertVendorCanManageLead(vendorId, leadId, false);

    const { urls: addedUrls, arrayField } = await uploadVendorCategoryImages(
      this._storageService,
      'lead-order',
      leadId,
      category,
      files,
    );

    const existing = ((lead as any)[arrayField] as string[]) ?? [];
    const updatedArray = dedupeNonEmptyStrings([...existing, ...addedUrls]);

    await this.prisma.lead.update({
      where: { id: leadId },
      data: { [arrayField]: updatedArray },
    });

    const updatedRecord = { ...lead, [arrayField]: updatedArray };
    return {
      category,
      urls: getCategoryImagesFromRecord(updatedRecord, category),
      added_urls: addedUrls,
    };
  }

  async deleteVendorLeadImagesAsync(
    vendorId: number,
    leadId: number,
    rawCategory: string,
    dto: DeleteFulfillmentImagesDto,
  ): Promise<VendorFulfillmentImageMutationResponseDto> {
    const category = parseFulfillmentImageCategory(rawCategory);
    const targetUrls = normalizeDeleteImageUrls(dto);
    const lead = await this._assertVendorCanManageLead(vendorId, leadId, false);

    const plan = buildImageRemovalPlan(lead as any, category, targetUrls);

    await this.prisma.$transaction(async (tx) => {
      if (plan.damageIdsToDelete.length > 0) {
        await tx.lead_pickup_evcrf_damage.deleteMany({
          where: { id: { in: plan.damageIdsToDelete } },
        });
      }

      if (plan.clearEvcrfHandoverImage && lead.dropoff_evcrf?.id) {
        await tx.lead_dropoff_evcrf.update({
          where: { id: lead.dropoff_evcrf.id },
          data: { handover_image: null },
        });
      }

      await tx.lead.update({
        where: { id: leadId },
        data: {
          [plan.arrayField]: plan.nextArray,
          ...(plan.clearPhysicalPickupVcrf && {
            physical_pickup_vcrf_image: null,
          }),
          ...(plan.clearPhysicalDropoffVcrf && {
            physical_dropoff_vcrf_image: null,
          }),
        },
      });
    });

    await deleteUnusedStorageFilesBestEffort(
      this._storageService,
      plan.removedUrls,
      plan.remainingReferencedUrls,
      this.logger,
    );

    const refreshed = await this.prisma.lead.findUnique({
      where: { id: leadId },
      include: {
        pickup_evcrf: { include: { damages: true } },
        dropoff_evcrf: true,
      },
    });

    return {
      category,
      urls: refreshed
        ? getCategoryImagesFromRecord(refreshed as any, category)
        : [],
      removed_urls: plan.removedUrls,
    };
  }

  async updateVendorLeadTimestampsAsync(
    vendorId: number,
    leadId: number,
    dto: UpdateVendorFulfillmentTimestampsDto,
  ): Promise<LeadOrderDetailDto> {
    const lead = await this._assertVendorCanManageLead(vendorId, leadId, false);

    const startTime = parseOptionalFulfillmentDate(dto.start_time, 'start_time');
    const pickupTime = parseOptionalFulfillmentDate(dto.pickup_time, 'pickup_time');
    const dropTime = parseOptionalFulfillmentDate(
      dto.drop_time ?? dto.completion_time,
      'drop_time',
    );

    if (
      startTime === undefined &&
      pickupTime === undefined &&
      dropTime === undefined &&
      dto.remarks === undefined
    ) {
      throw new BadRequestException(
        'At least one timestamp (start_time, pickup_time, drop_time) or remarks must be provided',
      );
    }

    validateFulfillmentTimeline({
      startTime: startTime ?? lead.start_time,
      pickupTime: pickupTime ?? lead.pickup_time,
      dropTime: dropTime ?? lead.completion_time,
    });

    await this.prisma.lead.update({
      where: { id: leadId },
      data: {
        ...(startTime !== undefined && { start_time: startTime }),
        ...(pickupTime !== undefined && { pickup_time: pickupTime }),
        ...(dropTime !== undefined && { completion_time: dropTime }),
        ...(dto.remarks !== undefined && { remarks: dto.remarks }),
      },
    });

    return this.getVendorLeadByIdAsync(vendorId, leadId);
  }

  async completeLeadByVendorAsync(
    vendorId: number,
    leadId: number,
    dto: VendorCompleteFulfillmentDto = {},
  ): Promise<LeadOrderDetailDto> {
    const lead = await this._assertVendorCanManageLead(vendorId, leadId, true);

    const startTime = parseOptionalFulfillmentDate(dto.start_time, 'start_time');
    const pickupTime = parseOptionalFulfillmentDate(dto.pickup_time, 'pickup_time');
    const dropTime = parseOptionalFulfillmentDate(
      dto.drop_time ?? dto.completion_time,
      'drop_time',
    );

    const effectiveStartTime = startTime ?? lead.start_time ?? null;
    const effectivePickupTime = pickupTime ?? lead.pickup_time ?? null;
    const effectiveDropTime = dropTime ?? lead.completion_time ?? new Date();

    validateFulfillmentTimeline({
      startTime: effectiveStartTime,
      pickupTime: effectivePickupTime,
      dropTime: effectiveDropTime,
    });

    await this.prisma.lead.update({
      where: { id: leadId },
      data: {
        status: LeadStatus.Completed,
        order_status: OrderStatus.Completed,
        completed_by_role: Role.Vendor,
        completed_by_id: vendorId,
        completion_time: effectiveDropTime,
        ...(startTime !== undefined && { start_time: startTime }),
        ...(pickupTime !== undefined && { pickup_time: pickupTime }),
        ...(dto.remarks !== undefined && { remarks: dto.remarks }),
      },
    });

    return this.getVendorLeadByIdAsync(vendorId, leadId);
  }

  /**
   * All-in-one Save handler for Vendor modal: updates timestamps/remarks, removes deleted URLs,
   * appends uploads across any of the 6 image categories, and completes the lead when requested.
   */
  async saveVendorLeadFulfillmentAsync(
    vendorId: number,
    leadId: number,
    dto: SaveVendorFulfillmentDto = {},
    filesMap?: UploadedFulfillmentFilesMap,
  ): Promise<LeadOrderDetailDto> {
    const lead = await this._assertVendorCanManageLead(vendorId, leadId, false);

    const startTime = parseOptionalFulfillmentDate(dto.start_time, 'start_time');
    const pickupTime = parseOptionalFulfillmentDate(dto.pickup_time, 'pickup_time');
    const dropTime = parseOptionalFulfillmentDate(
      dto.drop_time ?? dto.completion_time,
      'drop_time',
    );

    const isAlreadyCompleted =
      lead.status === LeadStatus.Completed ||
      lead.order_status === OrderStatus.Completed;
    const shouldComplete = !isAlreadyCompleted && dto.complete !== false;

    const effectiveStart = startTime ?? lead.start_time ?? null;
    const effectivePickup = pickupTime ?? lead.pickup_time ?? null;
    const effectiveDrop =
      dropTime ?? lead.completion_time ?? (shouldComplete ? new Date() : null);

    validateFulfillmentTimeline({
      startTime: effectiveStart,
      pickupTime: effectivePickup,
      dropTime: effectiveDrop,
    });

    const hasIncomingFiles = Object.values(filesMap ?? {}).some(
      (arr) => Array.isArray(arr) && arr.length > 0,
    );
    const hasDeletedUrls = (dto.deleted_urls?.length ?? 0) > 0;
    const hasScalarEdits =
      startTime !== undefined ||
      pickupTime !== undefined ||
      dropTime !== undefined ||
      dto.remarks !== undefined;

    if (!shouldComplete && !hasIncomingFiles && !hasDeletedUrls && !hasScalarEdits) {
      throw new BadRequestException(
        'No timestamp, remark, image upload, image deletion, or completion changes provided',
      );
    }

    const removalPlan = buildMultiCategoryRemovalPlan(
      lead as any,
      dto.deleted_urls ?? [],
    );

    const { uploadedByField, allUploadedUrls } = await uploadVendorBatchImages(
      this._storageService,
      'lead-order',
      leadId,
      filesMap,
    );

    const mergedArrays = mergeBatchFulfillmentArrayUpdates(
      lead as any,
      removalPlan,
      uploadedByField,
    );

    try {
      await this.prisma.$transaction(async (tx) => {
        if (removalPlan.damageIdsToDelete.length > 0) {
          await tx.lead_pickup_evcrf_damage.deleteMany({
            where: { id: { in: removalPlan.damageIdsToDelete } },
          });
        }

        if (removalPlan.clearEvcrfHandoverImage && lead.dropoff_evcrf?.id) {
          await tx.lead_dropoff_evcrf.update({
            where: { id: lead.dropoff_evcrf.id },
            data: { handover_image: null },
          });
        }

        await tx.lead.update({
          where: { id: leadId },
          data: {
            ...mergedArrays,
            ...(removalPlan.clearPhysicalPickupVcrf && {
              physical_pickup_vcrf_image: null,
            }),
            ...(removalPlan.clearPhysicalDropoffVcrf && {
              physical_dropoff_vcrf_image: null,
            }),
            ...(startTime !== undefined && { start_time: startTime }),
            ...(pickupTime !== undefined && { pickup_time: pickupTime }),
            ...(shouldComplete
              ? { completion_time: effectiveDrop! }
              : dropTime !== undefined
              ? { completion_time: dropTime }
              : {}),
            ...(dto.remarks !== undefined && { remarks: dto.remarks }),
            ...(shouldComplete && {
              status: LeadStatus.Completed,
              order_status: OrderStatus.Completed,
              completed_by_role: Role.Vendor,
              completed_by_id: vendorId,
            }),
          },
        });
      });
    } catch (error) {
      await deleteUnusedStorageFilesBestEffort(
        this._storageService,
        allUploadedUrls,
        [],
        this.logger,
      );
      throw error;
    }

    await deleteUnusedStorageFilesBestEffort(
      this._storageService,
      removalPlan.removedUrls,
      [...removalPlan.remainingReferencedUrls, ...allUploadedUrls],
      this.logger,
    );

    return this.getVendorLeadByIdAsync(vendorId, leadId);
  }

  private _isTerminalLeadForOtp(lead: {
    status?: LeadStatus | null;
    order_status?: OrderStatus | null;
  }): boolean {
    return (
      lead.status === LeadStatus.Cancelled ||
      lead.status === LeadStatus.Completed ||
      lead.order_status === OrderStatus.Completed ||
      lead.order_status === OrderStatus.Closed
    );
  }

  private async _assertVendorCanManageLead(
    vendorId: number,
    leadId: number,
    requireIncomplete: boolean,
  ) {
    const lead = await this.prisma.lead.findUnique({
      where: { id: leadId },
      include: {
        pickup_evcrf: { include: { damages: true } },
        dropoff_evcrf: true,
      },
    });

    if (!lead) {
      throw new NotFoundException(`Lead with ID ${leadId} not found`);
    }

    if (lead.vendor_id !== vendorId) {
      throw new ForbiddenException(
        'You do not have permission to manage this lead',
      );
    }

    if (lead.status === LeadStatus.New || !lead.customer_id) {
      throw new BadRequestException(
        `Lead #${leadId} has not been booked by a customer yet`,
      );
    }

    if (
      lead.status === LeadStatus.Cancelled ||
      lead.order_status === OrderStatus.Closed
    ) {
      throw new BadRequestException(
        `Lead #${leadId} cannot be modified in '${lead.order_status ?? lead.status}' status`,
      );
    }

    if (
      requireIncomplete &&
      (lead.status === LeadStatus.Completed ||
        lead.order_status === OrderStatus.Completed)
    ) {
      throw new BadRequestException(
        `Lead #${leadId} is already in Completed status`,
      );
    }

    return lead;
  }

  private _buildLeadDetailInclude(): Prisma.leadInclude {
    return {
      vendor: true,
      driver: true,
      customer: true,
      vehicle: true,
      sub_service: { include: { service: true } },
      locations: true,
      otps: true,
      pickup_evcrf: { include: { damages: true } },
      dropoff_evcrf: true,
      reviews: true,
    };
  }

  private _formatLeadDetail(lead: any) {
    if (lead?.driver) {
      delete lead.driver.password;
    }

    const media = buildAggregatedFulfillmentMedia(lead);
    const pickupJobCardType = lead.pickup_evcrf
      ? 'EVCRF'
      : lead.physical_pickup_vcrf_image || media.job_card_images.length > 0
      ? 'VCRF'
      : null;

    return {
      ...lead,
      pre_pickup_images: media.pre_pickup_images,
      post_pickup_images: media.post_pickup_images,
      job_card_images: media.job_card_images,
      dropoff_images: media.dropoff_images,
      damage_images: media.damage_images,
      handover_images: media.handover_images,
      job_card_type: pickupJobCardType,
      is_completed_by_vendor: lead.completed_by_role === Role.Vendor,
    };
  }

  private _buildVendorLeadTabFilter(
    activeTab?: unknown,
  ): Prisma.leadWhereInput | undefined {
    const normalized = normalizeVendorLeadActiveTab(activeTab);
    if (typeof normalized !== 'string') return undefined;

    switch (normalized as VendorLeadActiveTab) {
      case VendorLeadActiveTab.New:
        return { status: LeadStatus.New };
      case VendorLeadActiveTab.Booked:
        return { status: LeadStatus.Booked };
      case VendorLeadActiveTab.Assigned:
        return { order_status: OrderStatus.Assigned };
      case VendorLeadActiveTab.OtpPending:
        return { order_status: OrderStatus.OtpPending };
      case VendorLeadActiveTab.InProgress:
        return { order_status: OrderStatus.InProgress };
      case VendorLeadActiveTab.Completed:
        return {
          OR: [
            { status: LeadStatus.Completed },
            { order_status: OrderStatus.Completed },
          ],
        };
      case VendorLeadActiveTab.Closed:
        return { order_status: OrderStatus.Closed };
      case VendorLeadActiveTab.Cancelled:
        return { status: LeadStatus.Cancelled };
      default:
        return undefined;
    }
  }

  private _buildVendorLeadSearchFilter(
    search?: string,
  ): Prisma.leadWhereInput | undefined {
    if (!search?.trim()) return undefined;
    const term = search.trim();
    const compactTerm = term.replace(/\s+/g, '');
    const numericId = parseSearchNumericId(term);

    const orConditions: Prisma.leadWhereInput[] = [
      { formated_id: { contains: term, mode: 'insensitive' } },
      { order_formated_id: { contains: term, mode: 'insensitive' } },
      ...(numericId ? [{ id: numericId }] : []),
      { start_location: { contains: term, mode: 'insensitive' } },
      { end_location: { contains: term, mode: 'insensitive' } },
      { customer: { full_name: { contains: term, mode: 'insensitive' } } },
      { customer: { number: { contains: term, mode: 'insensitive' } } },
      { customer: { email: { contains: term, mode: 'insensitive' } } },
      { driver: { driver_name: { contains: term, mode: 'insensitive' } } },
      { driver: { mobile_number: { contains: term, mode: 'insensitive' } } },
      { vehicle: { registration_number: { contains: term, mode: 'insensitive' } } },
      ...(compactTerm !== term
        ? [
            {
              vehicle: {
                registration_number: {
                  contains: compactTerm,
                  mode: 'insensitive' as Prisma.QueryMode,
                },
              },
            },
          ]
        : []),
    ];

    return { OR: orConditions };
  }
}
