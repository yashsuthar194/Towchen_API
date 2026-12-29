import { Injectable, BadRequestException, NotFoundException } from '@nestjs/common';
import { PrismaService } from 'src/core/prisma/prisma.service';
import { VendorListDto, PaginatedVendorListResponseDto } from './dto/vendor-list.dto';
import { VendorListFilterDto } from './dto/vendor-list-filter.dto';
import { VendorDetailDto } from './dto/vendor-detail.dto';
import { SubServiceDto } from './dto/service.dto';
import { CreateVendorDto } from './dto/create-vendor.dto';
import { VendorRegistrationResponseDto } from './dto/vendor-registration-response.dto';
import { StorageService } from 'src/services/storage/storage.service';
import { UpdateVendorDto } from './dto/update-vendor.dto';
import { VendorAgreementDto } from './dto/vendor-agreement.dto';
import { Hash } from 'src/shared/helper/hash';
import { CallerService } from 'src/services/jwt/caller.service';
import { JwtService } from 'src/services/jwt/jwt.service';
import { UpsertVendorAddressDto } from './dto/upsert-vendor-address.dto';
import { LocationService } from '../location/location.service';
import { Prisma, SignatureType, Role, OrderStatus, LeadStatus, DispatchRoundStatus, ReviewUserType, LocationCategory, DriverStatus, VehicleStatus } from '@prisma/client';
import {
  buildPaginationMeta,
  normalizePagination,
  parseSearchNumericId,
} from 'src/core/utils/query-filter.util';
import {
  VendorDriverStatusCountsDto,
  VendorVehicleStatusCountsDto,
} from './dto/vendor-status-counts.dto';
import {
  VendorDashboardQueryDto,
  VendorDashboardResponseDto,
} from './dto/vendor-dashboard.dto';

/**
 * Allowed document types for individual document upload.
 *
 * Each type maps to a storage sub-folder and a specific database column on
 * either the `vendor` table or the related `vendor_bank_detail` table.
 */
type VendorDocumentType =
  | 'profile'
  | 'pan'
  | 'aadhar'
  | 'gst'
  | 'org'
  | 'passbook'
  | 'signature';

/**
 * Service responsible for vendor CRUD, agreement management,
 * and document uploads.
 *
 * - File uploads are decoupled from create/update.
 * - Agreement (representative info + optional signature file) has its own flow.
 */
@Injectable()
export class VendorService {
  constructor(
    private readonly _prismaService: PrismaService,
    private readonly _storageService: StorageService,
    private readonly _callerService: CallerService,
    private readonly _jwtService: JwtService,
    private readonly _locationService: LocationService,
  ) { }

  //#region Get
  /**
   * Retrieves a paginated, searchable list of active (non-deleted) vendors.
   */
  async getListAsync(
    filter: VendorListFilterDto = {},
  ): Promise<PaginatedVendorListResponseDto> {
    const { page, limit, skip } = normalizePagination(filter.page, filter.limit);

    const where: Prisma.vendorWhereInput = {
      is_deleted: false,
    };

    if (filter.search?.trim()) {
      const q = filter.search.trim();
      const numericId = parseSearchNumericId(q);
      const orConditions: Prisma.vendorWhereInput[] = [
        { formated_id: { contains: q, mode: 'insensitive' } },
        { vendor_name: { contains: q, mode: 'insensitive' } },
        { organization_name: { contains: q, mode: 'insensitive' } },
        { email: { contains: q, mode: 'insensitive' } },
        { mobile_number: { contains: q, mode: 'insensitive' } },
        { alternate_number: { contains: q, mode: 'insensitive' } },
        { gst_number: { contains: q, mode: 'insensitive' } },
        { pan_number: { contains: q, mode: 'insensitive' } },
        { vendor_location: { is: { city: { contains: q, mode: 'insensitive' } } } },
        { vendor_location: { is: { state: { contains: q, mode: 'insensitive' } } } },
        { vendor_location: { is: { pincode: { contains: q, mode: 'insensitive' } } } },
        { vendor_location: { is: { address: { contains: q, mode: 'insensitive' } } } },
      ];
      if (numericId) orConditions.push({ id: numericId });
      where.AND = [{ OR: orConditions }];
    }

    const [total, vendors] = await Promise.all([
      this._prismaService.vendor.count({ where }),
      this._prismaService.vendor.findMany({
        where,
        skip,
        take: limit,
        orderBy: { id: 'desc' },
        include: {
          vendor_location: true,
          services: {
            include: {
              sub_services: true,
            },
          },
        },
      }),
    ]);

    return {
      items: vendors as unknown as VendorListDto[],
      pagination: buildPaginationMeta(page, limit, total),
    };
  }

  /**
   * Retrieves the full details of a specific vendor by their numeric ID.
   *
   * In addition to the base profile, this method fetches:
   * - Active driver count and their ratings (to compute vendor_rating)
   * - Completed and running order counts
   * - Active vehicle list and fleet count
   *
   * @param id - The vendor's unique numeric ID
   * @returns The vendor's complete profile with aggregated stats
   * @throws {NotFoundException} If no active vendor with the given ID exists
   */
  async getByIdAsync(id: number): Promise<VendorDetailDto> {
    // Run the base profile fetch and all aggregate queries in parallel
    const [
      vendor,
      drivers,
      vehicles,
      completedOrdersCount,
      runningOrdersCount,
      totalOrdersCount,
      allSubServices,
    ] = await Promise.all([
        // Base profile
        this._prismaService.vendor.findFirst({
          where: { id, is_deleted: false },
          include: {
            bank_detail: true,
            vendor_location: true,
            services: { include: { sub_services: true } },
          },
        }),

        // Active drivers — only need id + average_rating for computing vendor rating
        this._prismaService.driver.findMany({
          where: { vendor_id: id, is_deleted: false },
          select: { id: true, average_rating: true },
        }),

        // Active vehicles — includes fleet_location and assigned drivers
        this._prismaService.vehicle.findMany({
          where: { vendor_id: id, is_deleted: false },
          select: {
            id: true,
            registration_number: true,
            make: true,
            model: true,
            vehicle_class: true,
            fleet_type: true,
            fleet_location: true,
            status: true,
            availability_status: true,
            vehicle_validity: true,
            insurance_validity: true,
            vehical_image_url: true,
            drivers: {
              where: { is_deleted: false },
              select: { id: true, driver_name: true, mobile_number: true },
            },
          },
        }),

        // Completed / Closed orders count
        this._prismaService.order.count({
          where: {
            vendor_id: id,
            status: { in: ['Completed', 'Closed'] },
          },
        }),

        // Running orders count (Assigned | OtpPending | InProgress)
        this._prismaService.order.count({
          where: {
            vendor_id: id,
            status: { in: ['Assigned', 'OtpPending', 'InProgress'] },
          },
        }),

        // All orders ever linked to this vendor
        this._prismaService.order.count({
          where: { vendor_id: id },
        }),

        // Sub-services — needed to resolve fleet_type (ID → name)
        this._prismaService.sub_service.findMany({
          select: { id: true, name: true },
        }),
      ]);

    if (!vendor) {
      throw new NotFoundException(`Vendor with ID ${id} not found`);
    }

    // Compute vendor rating as the mean of drivers' average_rating
    const ratedDrivers = drivers.filter((d) => d.average_rating > 0);
    const vendor_rating =
      ratedDrivers.length > 0
        ? ratedDrivers.reduce((sum, d) => sum + d.average_rating, 0) /
          ratedDrivers.length
        : 0;

    // Enrich each vehicle: resolve fleet_type_name and extract first assigned driver
    const enrichedVehicles = vehicles.map((v) => {
      const subService = allSubServices.find((ss) => ss.id === v.fleet_type);
      const { drivers: vehicleDrivers, ...vehicleRest } = v as any;
      return {
        ...vehicleRest,
        fleet_type_name: subService?.name ?? null,
        driver: vehicleDrivers && vehicleDrivers.length > 0 ? vehicleDrivers[0] : null,
      };
    });

    return {
      ...(vendor as any),
      driver_count: drivers.length,
      completed_orders_count: completedOrdersCount,
      running_orders_count: runningOrdersCount,
      total_orders: totalOrdersCount,
      vendor_rating: Math.round(vendor_rating * 100) / 100, // round to 2 dp
      fleet_count: vehicles.length,
      vehicles: enrichedVehicles,
    } as unknown as VendorDetailDto;
  }

  /**
   * Retrieves the profile of the currently authenticated vendor.
   *
   * Uses CallerService to extract the vendor ID from the JWT token,
   * then delegates to `getByIdAsync`.
   *
   * @returns The authenticated vendor's complete profile
   * @throws {UnauthorizedException} If no auth token is present
   * @throws {NotFoundException} If the vendor record no longer exists
   */
  async getMyProfileAsync(): Promise<VendorDetailDto> {
    const userId = this._callerService.getUserId();
    return this.getByIdAsync(userId);
  }

  /**
   * Retrieves all active sub-services linked to the services associated
   * with the currently authenticated vendor.
   *
   * @returns An array of sub-services
   */
  async getMySubServicesAsync(): Promise<SubServiceDto[]> {
    const vendorId = this._callerService.getUserId();
    const vendor = await this._prismaService.vendor.findFirst({
      where: {
        id: vendorId,
        is_deleted: false,
      },
      include: {
        services: {
          where: { is_active: true },
          include: {
            sub_services: {
              where: { is_active: true },
            },
          },
        },
      },
    });

    if (!vendor) {
      throw new NotFoundException(`Vendor with ID ${vendorId} not found`);
    }

    // Extract all sub-services from all linked services and flatten them into a single list
    const subServices = vendor.services.flatMap((s) => s.sub_services);

    return subServices as unknown as SubServiceDto[];
  }
  //#endregion

  //#region Add
  /**
   * Creates a new vendor account and returns JWT tokens.
   *
   * This is a pure data operation — no file handling.
   * Agreement and documents must be submitted separately after registration.
   *
   * @param dto - Vendor registration data (includes password + confirm_password)
   * @returns The newly created vendor's profile along with JWT tokens
   * @throws {BadRequestException} If passwords don't match or validation fails
   */
  async createAsync(
    dto: CreateVendorDto,
  ): Promise<VendorRegistrationResponseDto> {
    await this.validateDuplicateVendorAsync(dto.mobile_number, dto.email);
    


    const vendor = await this.createVendorRecord(dto);

    const vendorDetail = await this.getByIdAsync(vendor.id);

    // Generate JWT tokens so the vendor can authenticate immediately
    const tokens = await this._jwtService.generateTokens({
      id: vendor.id,
      email: vendor.email,
      type: Role.Vendor,
      is_email_verified: vendor.is_email_verified,
      is_number_verified: vendor.is_number_verified,
    });

    return {
      vendor: vendorDetail,
      access_token: tokens.access_token,
      refresh_token: tokens.refresh_token,
    };
  }

  /**
   * Creates the initial vendor and bank detail records in a single
   * Prisma transaction. File URL columns are initialised to empty strings
   * and filled later via the document upload endpoints.
   *
   * @param dto - Vendor creation data
   * @returns The raw vendor record (minimal, before enrichment)
   */
  private async createVendorRecord(dto: CreateVendorDto) {
    const vendorData = CreateVendorDto.toVendorData(dto);

    if (!dto.service_ids || dto.service_ids.length === 0) {
      throw new BadRequestException('service_ids cannot be empty');
    }

    vendorData.password = await Hash.hashAsync(dto.password);

    const bankDetail = CreateVendorDto.toBankDetail(dto);

    return this._prismaService.vendor.create({
      data: {
        ...vendorData,
        pan_number: '',
        formated_id: '',
        status: 'Pending',
        // Document URLs — filled via PUT /vendor/document/* endpoints
        vendor_profile_image_url: '',
        pan_card_url: '',
        aadhar_card_url: '',
        gst_certificate_url: '',
        organization_certificate_url: '',
        signature_url: '',
        // Agreement defaults — set via PUT /vendor/agreement
        agreement_status: false,
        representative_name: '',
        representative_designation: '',
        signature_type: SignatureType.Upload,
        services: {
          connect: dto.service_ids.map((id) => ({ id })),
        },
        bank_detail: {
          create: {
            ...bankDetail,
            passbook_or_cancel_check_url: '',
          },
        },
      },
    });
  }

  /**
   * Compensating action: removes the vendor and its bank detail record
   * when something fails after the initial database insert.
   *
   * @param vendorId - ID of the vendor to clean up
   */
  private async rollbackVendorCreation(vendorId: number): Promise<void> {
    await this._prismaService.vendor_bank_detail.delete({
      where: { vendor_id: vendorId },
    });
    await this._prismaService.vendor.delete({ where: { id: vendorId } });
  }

  // ────────────────────────────────────────────────────────
  //  Agreement
  // ────────────────────────────────────────────────────────

  /**
   * Submits or updates the vendor's agreement.
   *
   * Updates the four agreement fields on the vendor record and
   * optionally uploads a signature file. If `signature_type` is `Upload`
   * but no file is provided, a descriptive error is thrown.
   *
   * The vendor ID is obtained from the JWT via CallerService.
   *
   * @param dto - Agreement data (representative info, signature type, acceptance status)
   * @param signature - Optional signature document file
   * @returns The updated vendor profile
   * @throws {BadRequestException} If `signature_type` is `Upload` and no file is attached
   */
  async submitAgreementAsync(
    dto: VendorAgreementDto,
    signature?: Express.Multer.File,
  ): Promise<VendorDetailDto> {
    const vendorId = this._callerService.getUserId();

    // Validate: if signature_type is Upload, a file must be provided
    if (dto.signature_type === SignatureType.Upload && !signature) {
      throw new BadRequestException(
        'Signature file is required when signature_type is "Upload". ' +
        'Attach it as the "signature" field in multipart/form-data.',
      );
    }

    // Upload signature file if provided
    let signatureUrl: string | undefined;
    if (signature) {
      const result = await this.uploadFileAsync(
        signature,
        `vendor/${vendorId}/documents/signature`,
      );
      signatureUrl = result.url;
    }

    // Update agreement fields (and signature URL if uploaded)
    await this._prismaService.vendor.update({
      where: { id: vendorId },
      data: {
        representative_name: dto.representative_name,
        representative_designation: dto.representative_designation,
        signature_type: dto.signature_type,
        agreement_status: dto.agreement_status,
        ...(signatureUrl && { signature_url: signatureUrl }),
      },
    });

    return this.getByIdAsync(vendorId);
  }
  //#endregion

  //#region Update
  /**
   * Updates a vendor's profile and bank details with a plain JSON payload.
   *
   * Does NOT handle file uploads. Document changes are made through
   * the individual `PUT /vendor/document/*` endpoints.
   *
   * @param dto - Updated vendor profile data
   * @param id - The vendor's unique numeric ID
   * @returns The updated vendor profile
   * @throws {NotFoundException} If no vendor with the given ID exists
   * @throws {BadRequestException} If validation fails
   */
  async updateAsync(
    dto: UpdateVendorDto,
    id: number,
  ): Promise<VendorDetailDto> {
    await this.validateDuplicateVendorAsync(dto.mobile_number, dto.email, id);

    if (!dto.service_ids || dto.service_ids.length === 0) {
      throw new BadRequestException('service_ids cannot be empty');
    }

    const vendorData = UpdateVendorDto.toVendorData(dto);
    const bankDetail = UpdateVendorDto.toBankDetail(dto);

    const vendor = await this._prismaService.vendor.update({
      data: {
        ...vendorData,
        services: {
          set: dto.service_ids.map((id) => ({ id })),
        },
        bank_detail: {
          update: {
            ...bankDetail,
          },
        },
      },
      where: { id },
      include: {
        bank_detail: true,
        services: {
          include: {
            sub_services: true,
          },
        },
      },
    });

    return vendor as unknown as VendorDetailDto;
  }
  //#endregion

  //#region Approve
  /**
   * Approves a vendor by updating their status to 'Approved' and recording the approver's ID.
   *
   * @param id - The vendor's unique numeric ID
   * @param adminId - The admin ID who approved the vendor
   * @returns The updated vendor profile
   * @throws {NotFoundException} If no vendor with the given ID exists
   * @throws {BadRequestException} If vendor is already approved
   */
  async approveAsync(id: number, adminId: number): Promise<VendorDetailDto> {
    const vendor = await this._prismaService.vendor.findUnique({
      where: { id },
    });

    if (!vendor || vendor.is_deleted) {
      throw new NotFoundException(`Vendor with ID ${id} not found`);
    }

    if (vendor.status === 'Approved') {
      throw new BadRequestException('Vendor is already approved');
    }

    await this._prismaService.vendor.update({
      where: { id },
      data: {
        status: 'Approved',
        approved_by: adminId,
      },
    });

    return this.getByIdAsync(id);
  }
  //#endregion

  //#region Delete
  /**
   * Soft-deletes a vendor by setting `is_deleted = true`.
   *
   * @param id - The vendor's unique numeric ID
   * @throws {NotFoundException} If no vendor with the given ID exists
   */
  async deleteAsync(id: number) {
    await this._prismaService.vendor.findUniqueOrThrow({
      where: { id },
    });
    await this._prismaService.vendor.update({
      where: { id },
      data: {
        is_deleted: true,
      },
    });
  }

  /**
   * Soft-deletes the currently authenticated vendor's own account.
   *
   * The vendor ID is extracted from the JWT token via CallerService,
   * so no ID parameter is required. Delegates to `deleteAsync` internally.
   *
   * @throws {UnauthorizedException} If no valid JWT token is present
   * @throws {NotFoundException} If the vendor record no longer exists
   */
  async deleteMyAccountAsync(): Promise<void> {
    const vendorId = this._callerService.getUserId();
    await this.deleteAsync(vendorId);
  }
  //#endregion

  //#region Document Upload
  /**
   * Uploads (or replaces) a single vendor document.
   *
   * The vendor ID is obtained from the JWT token via CallerService.
   * The file is uploaded to a type-specific storage folder and the
   * corresponding URL column in the database is updated.
   *
   * For the "passbook" type, the URL is stored on the related
   * `vendor_bank_detail` record rather than on the vendor record itself.
   *
   * @param documentType - Which document to upload (profile, pan, aadhar, gst, org, passbook)
   * @param file - The uploaded file
   * @returns An object containing the public URL of the uploaded file
   * @throws {UnauthorizedException} If the caller is not authenticated
   * @throws {BadRequestException} If the vendor has no bank detail record (passbook only)
   */
  async uploadDocumentAsync(
    documentType: VendorDocumentType,
    file: Express.Multer.File,
  ): Promise<{ url: string }> {
    const vendorId = this._callerService.getUserId();

    // For the passbook upload, verify that a bank detail record exists
    if (documentType === 'passbook') {
      const bankDetail =
        await this._prismaService.vendor_bank_detail.findUnique({
          where: { vendor_id: vendorId },
        });
      if (!bankDetail) {
        throw new BadRequestException(
          'Cannot upload passbook: no bank detail record found for this vendor. ' +
          'Ensure the vendor was created with bank details.',
        );
      }
    }

    const folderPath = `vendor/${vendorId}/documents/${documentType}`;
    const result = await this.uploadFileAsync(file, folderPath);

    const updateData = this.buildDocumentUpdateData(documentType, result.url);
    await this._prismaService.vendor.update({
      where: { id: vendorId },
      data: updateData,
    });

    return { url: result.url };
  }

  /**
   * Maps a document type to the Prisma update payload that sets
   * the correct URL column.
   *
   * @param type - The document type identifier
   * @param url - The uploaded file's public URL
   * @returns A Prisma-compatible update data object
   */
  private buildDocumentUpdateData(
    type: VendorDocumentType,
    url: string,
  ): Record<string, any> {
    const mapping: Record<VendorDocumentType, Record<string, any>> = {
      profile: { vendor_profile_image_url: url },
      pan: { pan_card_url: url },
      aadhar: { aadhar_card_url: url },
      gst: { gst_certificate_url: url },
      org: { organization_certificate_url: url },
      passbook: {
        bank_detail: { update: { passbook_or_cancel_check_url: url } },
      },
      signature: { signature_url: url },
    };

    return mapping[type];
  }

  /**
   * Uploads a single file to the configured cloud storage.
   *
   * @param file - The Multer file object (may be a single file or an array from interceptors)
   * @param folderPath - The destination folder path in the storage bucket
   * @returns The upload result containing at least the public URL
   */
  private async uploadFileAsync(
    file: Express.Multer.File | Express.Multer.File[],
    folderPath: string,
  ) {
    // FileInterceptor may return an array in edge cases; normalise to a single file
    const singleFile = Array.isArray(file) ? file[0] : file;
    return this._storageService.uploadFileAsync({
      buffer: singleFile.buffer,
      originalName: singleFile.originalname,
      mimeType: singleFile.mimetype,
      size: singleFile.size,
      folderPath,
    });
  }
  //#endregion

  /**
   * Upserts the vendor's physical office address by resolving a Google place_id.
   */
  async upsertAddressAsync(vendorId: number, dto: UpsertVendorAddressDto): Promise<void> {
    const resolvedAddress = await this._locationService.resolveAddressAsync({ place_id: dto.place_id });

    await this._prismaService.vendor_location.upsert({
      where: { vendor_id: vendorId },
      update: {
        address: resolvedAddress.address,
        street: resolvedAddress.street,
        area: resolvedAddress.area,
        city: resolvedAddress.city,
        state: resolvedAddress.state,
        pincode: resolvedAddress.pincode,
        country: resolvedAddress.country,
        latitude: resolvedAddress.latitude,
        longitude: resolvedAddress.longitude,
        place_id: resolvedAddress.place_id,
        landmark: dto.landmark,
      },
      create: {
        vendor_id: vendorId,
        address: resolvedAddress.address,
        street: resolvedAddress.street,
        area: resolvedAddress.area,
        city: resolvedAddress.city,
        state: resolvedAddress.state,
        pincode: resolvedAddress.pincode,
        country: resolvedAddress.country,
        latitude: resolvedAddress.latitude,
        longitude: resolvedAddress.longitude,
        place_id: resolvedAddress.place_id,
        landmark: dto.landmark,
      },
    });
  }

  /**
   * Returns counts of all non-deleted drivers belonging to the authenticated vendor,
   * broken down by `DriverStatus` plus `total`.
   */
  async getMyDriverStatusCountsAsync(): Promise<VendorDriverStatusCountsDto> {
    const vendorId = this._callerService.getUserId();
    const groups = await this._prismaService.driver.groupBy({
      by: ['status'],
      where: {
        vendor_id: vendorId,
        is_deleted: false,
      },
      _count: {
        _all: true,
      },
    });

    return this.buildStatusCounts(Object.values(DriverStatus), groups);
  }

  /**
   * Returns counts of all non-deleted vehicles belonging to the authenticated vendor,
   * broken down by `VehicleStatus` plus `total`.
   */
  async getMyVehicleStatusCountsAsync(): Promise<VendorVehicleStatusCountsDto> {
    const vendorId = this._callerService.getUserId();
    const groups = await this._prismaService.vehicle.groupBy({
      by: ['status'],
      where: {
        vendor_id: vendorId,
        is_deleted: false,
      },
      _count: {
        _all: true,
      },
    });

    return this.buildStatusCounts(Object.values(VehicleStatus), groups);
  }

  /**
   * Returns dashboard KPI counts and rating summary strictly scoped to the
   * authenticated vendor. Optional `start_date`/`end_date` filters apply to
   * transactional records (orders, manual orders, and leads) via `created_at`.
   */
  async getMyDashboardAsync(
    query: VendorDashboardQueryDto = {},
  ): Promise<VendorDashboardResponseDto> {
    const vendorId = this._callerService.getUserId();
    const dateRange = this.buildDashboardDateRange(
      query.start_date,
      query.end_date,
    );

    const createdAtFilter = dateRange ? { created_at: dateRange } : {};
    const dashboardOrderStatuses: OrderStatus[] = [
      OrderStatus.New,
      OrderStatus.Assigned,
      OrderStatus.InProgress,
      OrderStatus.Completed,
      OrderStatus.Closed,
    ];

    const [orderGroups, manualOrdersCount, leadGroups, drivers, vehiclesCount] =
      await Promise.all([
        this._prismaService.order.groupBy({
          by: ['status'],
          where: {
            vendor_id: vendorId,
            status: { in: dashboardOrderStatuses },
            ...createdAtFilter,
          },
          _count: {
            _all: true,
          },
        }),
        this._prismaService.admin_package_order.count({
          where: {
            vendor_id: vendorId,
            ...createdAtFilter,
          },
        }),
        this._prismaService.lead.groupBy({
          by: ['status', 'order_status'],
          where: {
            vendor_id: vendorId,
            ...createdAtFilter,
          },
          _count: {
            _all: true,
          },
        }),
        this._prismaService.driver.findMany({
          where: {
            vendor_id: vendorId,
            is_deleted: false,
          },
          select: {
            average_rating: true,
          },
        }),
        this._prismaService.vehicle.count({
          where: {
            vendor_id: vendorId,
            is_deleted: false,
          },
        }),
      ]);

    const orderCounts: Record<OrderStatus, number> = {
      [OrderStatus.New]: 0,
      [OrderStatus.Assigned]: 0,
      [OrderStatus.OtpPending]: 0,
      [OrderStatus.InProgress]: 0,
      [OrderStatus.Completed]: 0,
      [OrderStatus.Closed]: 0,
      [OrderStatus.Scheduled]: 0,
      [OrderStatus.Cancelled]: 0,
    };
    for (const group of orderGroups) {
      orderCounts[group.status] = group._count._all;
    }

    let newLeads = 0;
    let assignedLeads = 0;
    let inProgressLeads = 0;
    let completedLeads = 0;
    let closedLeads = 0;

    for (const group of leadGroups) {
      const count = group._count._all;
      if (group.status === LeadStatus.New) {
        newLeads += count;
      }
      if (group.order_status === OrderStatus.Assigned) {
        assignedLeads += count;
      }
      if (group.order_status === OrderStatus.InProgress) {
        inProgressLeads += count;
      }
      if (
        group.status === LeadStatus.Completed ||
        group.order_status === OrderStatus.Completed
      ) {
        completedLeads += count;
      }
      if (group.order_status === OrderStatus.Closed) {
        closedLeads += count;
      }
    }

    const ratedDrivers = drivers.filter((d) => d.average_rating > 0);
    const averageRating =
      ratedDrivers.length > 0
        ? Math.round(
            (ratedDrivers.reduce((sum, d) => sum + d.average_rating, 0) /
              ratedDrivers.length) *
              100,
          ) / 100
        : 0;

    return {
      orders: {
        new_orders: orderCounts[OrderStatus.New],
        assigned_orders: orderCounts[OrderStatus.Assigned],
        in_progress_orders: orderCounts[OrderStatus.InProgress],
        completed_orders: orderCounts[OrderStatus.Completed],
        closed_orders: orderCounts[OrderStatus.Closed],
        manual_orders: manualOrdersCount,
      },
      leads: {
        new_leads: newLeads,
        assigned_leads: assignedLeads,
        in_progress_leads: inProgressLeads,
        completed_leads: completedLeads,
        closed_leads: closedLeads,
      },
      team_management: {
        my_team: drivers.length,
      },
      vehicle_management: {
        my_vehicles: vehiclesCount,
      },
      ratings: {
        my_ratings: averageRating,
      },
    };
  }

  //#region Private Function
  private buildDashboardDateRange(
    startDate?: string,
    endDate?: string,
  ): Prisma.DateTimeFilter | undefined {
    const range: Prisma.DateTimeFilter = {};
    let parsedStart: Date | undefined;
    let parsedEnd: Date | undefined;

    if (startDate?.trim()) {
      const trimmed = startDate.trim();
      const iso = /^\d{4}-\d{2}-\d{2}$/.test(trimmed)
        ? `${trimmed}T00:00:00.000Z`
        : trimmed;
      parsedStart = new Date(iso);
      if (isNaN(parsedStart.getTime())) {
        throw new BadRequestException('Invalid start_date value');
      }
      range.gte = parsedStart;
    }

    if (endDate?.trim()) {
      const trimmed = endDate.trim();
      const iso = /^\d{4}-\d{2}-\d{2}$/.test(trimmed)
        ? `${trimmed}T23:59:59.999Z`
        : trimmed;
      parsedEnd = new Date(iso);
      if (isNaN(parsedEnd.getTime())) {
        throw new BadRequestException('Invalid end_date value');
      }
      range.lte = parsedEnd;
    }

    if (parsedStart && parsedEnd && parsedStart > parsedEnd) {
      throw new BadRequestException('start_date cannot be greater than end_date');
    }

    return Object.keys(range).length > 0 ? range : undefined;
  }
  private buildStatusCounts<T extends string>(
    statuses: readonly T[],
    groups: Array<{ status: T; _count: { _all: number } }>,
  ): Record<T | 'total', number> {
    const counts = { total: 0 } as Record<T | 'total', number>;
    for (const status of statuses) {
      counts[status] = 0;
    }
    for (const group of groups) {
      counts[group.status] = group._count._all;
      counts.total += group._count._all;
    }
    return counts;
  }
  /**
   * Validate duplicate vendor
   * @param mobileNumber 
   * @param email 
   * @param id 
   */
  private async validateDuplicateVendorAsync(
    mobileNumber: string,
    email: string,
    id?: number,
  ) {
    const existingVendor = await this._prismaService.vendor.findFirst({
      where: {
        OR: [{ mobile_number: mobileNumber }, { email: email }],
        ...(id && { id: { not: id } }),
      },
    });
    if (existingVendor && existingVendor.email === email) {
      throw new BadRequestException(
        'Vendor with this email already exists',
      );
    }
    if (existingVendor && existingVendor.mobile_number === mobileNumber) {
      throw new BadRequestException(
        'Vendor with this mobile number already exists',
      );
    }
  }
  //#endregion
}
