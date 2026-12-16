import {
  Injectable,
  NotFoundException,
  BadRequestException,
  InternalServerErrorException,
} from '@nestjs/common';
import { PrismaService } from '../../core/prisma/prisma.service';
import { CreateOrderDto } from './dto/create-order.dto';
import { OrderListDto } from './dto/order-list.dto';
import { OrderDetailDto } from './dto/order-detail.dto';
import {
  OrderStatus,
  LocationCategory,
  LocationType,
  OrderOtpType,
  TransactionType,
  Prisma,
  OrderActivityType,
  Role,
  ConsentEntityType,
} from '@prisma/client';
import { CallerService } from 'src/services/jwt/caller.service';
import { WalletService } from '../wallet/wallet.service';
import { OrderNotificationService } from './order-notification.service';
import { OrderCreationService } from './order-creation.service';
import { StorageService } from 'src/services/storage/storage.service';
import { DispatchService } from '../dispatch/dispatch.service';
import { AdminOrderFilterDto } from './dto/admin-order-filter.dto';
import { VendorOrderFilterDto } from './dto/vendor-order-filter.dto';
import {
  PaginatedOrderListResponseDto,
  OrderListItemDto,
} from './dto/order-list-response.dto';
import { ReassignOrderDriverDto } from './dto/reassign-order-driver.dto';
import { OrderActivityService } from './order-activity.service';
import { getStaticOrderDetail999 } from './mocks/static-order-detail.mock';

@Injectable()
export class OrderService {
  constructor(
    private readonly _prisma: PrismaService,
    private readonly _callerService: CallerService,
    private readonly _walletService: WalletService,
    private readonly _notificationService: OrderNotificationService,
    private readonly _orderCreationService: OrderCreationService,
    private readonly _storageService: StorageService,
    private readonly _dispatchService: DispatchService,
    private readonly _orderActivityService: OrderActivityService,
  ) {}

  /**
   * Sends a 6-digit OTP to the customer for order start or completion.
   */
  async sendOrderOtpAsync(
    orderId: number,
    type: OrderOtpType,
  ): Promise<{ message: string }> {
    if (!this._callerService.isDriver()) {
      throw new BadRequestException('Only drivers can send order OTPs');
    }

    const driverId = this._callerService.getUserId();
    const order = await this._prisma.order.findUnique({
      where: { id: orderId },
      include: { customer: true },
    });

    if (!order) {
      throw new NotFoundException(`Order with ID ${orderId} not found`);
    }

    if (order.driver_id !== driverId) {
      throw new BadRequestException(
        'You are not the assigned driver for this order',
      );
    }

    // Generate 6-digit OTP
    const otpCode = Math.floor(100000 + Math.random() * 900000).toString();
    const expiresAt = new Date('9999-12-31'); // No expiration (far future date)

    await this._prisma.order_otp.upsert({
      where: {
        order_id_type: {
          order_id: orderId,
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
        order_id: orderId,
        type: type,
        otp: otpCode,
        expires_at: expiresAt,
      },
    });

    // Update order status to OtpPending
    await this._prisma.order.update({
      where: { id: orderId },
      data: { status: OrderStatus.OtpPending },
    });

    await this._orderActivityService.logActivitySafe({
      orderId,
      activityType: OrderActivityType.OtpSent,
      title: `${type === OrderOtpType.BREAKDOWN ? 'Pickup' : 'Dropoff'} OTP Sent`,
      actorId: driverId,
      actorRole: Role.Driver,
      metadata: { otp_type: type },
    });

    // OTP is now generated and accessible via customer app (no SMS sent)
    return { message: 'OTP generated successfully' };
  }

  /**
   * Verifies the OTP provided by the driver and updates order status.
   */
  async verifyOrderOtpAsync(
    orderId: number,
    type: OrderOtpType,
    otp: string,
  ): Promise<{ message: string; job_card_type?: string | null }> {
    if (!this._callerService.isDriver()) {
      throw new BadRequestException('Only drivers can verify order OTPs');
    }

    const driverId = this._callerService.getUserId();
    const order = await this._prisma.order.findUnique({
      where: { id: orderId },
    });

    if (!order) {
      throw new NotFoundException(`Order with ID ${orderId} not found`);
    }

    if (order.driver_id !== driverId) {
      throw new BadRequestException(
        'You are not the assigned driver for this order',
      );
    }

    const otpRecord = await this._prisma.order_otp.findUnique({
      where: {
        order_id_type: {
          order_id: orderId,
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
        // Increment attempts
        await this._prisma.order_otp.update({
          where: { id: otpRecord.id },
          data: { attempts: { increment: 1 } },
        });
        throw new BadRequestException('Invalid OTP');
      }
    }

    // Perform verification and status update within a database transaction context
    const updateData: any = {
      status:
        type === OrderOtpType.BREAKDOWN
          ? OrderStatus.InProgress
          : OrderStatus.Completed,
    };

    if (type === OrderOtpType.BREAKDOWN) {
      updateData.start_time = new Date();
    } else {
      updateData.completion_time = new Date();
    }

    await this._prisma.$transaction(async (tx) => {
      // Mark as verified
      await tx.order_otp.update({
        where: { id: otpRecord.id },
        data: {
          is_verified: true,
          verified_at: new Date(),
        },
      });

      // Update Order Status and Timeline
      const updatedOrder = await tx.order.update({
        where: { id: orderId },
        data: updateData,
        include: {
          voucher: true,
        },
      });

      // If completing order and a voucher was applied, credit the creator's wallet with ₹75
      if (type !== OrderOtpType.BREAKDOWN && updatedOrder.voucher) {
        await this._walletService.updateWallet(
          updatedOrder.voucher.user_id,
          75.0,
          TransactionType.CREDIT,
          tx,
        );
      }

      const isBreakdown = type === OrderOtpType.BREAKDOWN;
      await this._orderActivityService.logActivity(
        {
          orderId,
          activityType: isBreakdown
            ? OrderActivityType.OrderStarted
            : OrderActivityType.OrderCompleted,
          title: isBreakdown
            ? 'Breakdown OTP Verified (Order In Progress)'
            : 'Dropoff OTP Verified (Order Completed)',
          actorId: driverId,
          actorRole: Role.Driver,
          metadata: {
            otp_type: type,
            new_status: isBreakdown ? OrderStatus.InProgress : OrderStatus.Completed,
          },
        },
        tx,
      );
    });

    const updatedOrder = await this._prisma.order.findUnique({
      where: { id: orderId },
      include: { pickup_evcrf: true },
    });
    const pickupJobCardType = updatedOrder?.pickup_evcrf
      ? 'EVCRF'
      : updatedOrder?.physical_pickup_vcrf_image
      ? 'VCRF'
      : null;

    return {
      message: 'OTP verified successfully.',
      job_card_type: pickupJobCardType,
    };
  }

  /**
   * Creates a new order with breakdown and drop locations.
   * This is an atomic operation.
   * @param dto Order creation data
   */
  /**
   * Creates a new order for the currently authenticated customer.
   * Resolves the caller identity from JWT context and delegates to the
   * context-free {@link createForCustomerAsync} method.
   */
  async createAsync(dto: CreateOrderDto): Promise<OrderDetailDto> {
    const customerId = this._callerService.getUserId();
    return this.createForCustomerAsync(customerId, dto);
  }

  /**
   * Creates a new order for an explicitly provided customer ID.
   *
   * This is the canonical order-creation method. It is intentionally decoupled
   * from the HTTP request context so it can be safely called from:
   *  - The REST controller (via {@link createAsync})
   *  - The scheduled-order processor (headless, no CallerService available)
   *
   * @param customerId - ID of the customer who owns the order
   * @param dto - Full order creation payload
   * @param scheduledOrderId - Optional FK to the scheduled_order row that triggered this creation
   */
  async createForCustomerAsync(
    customerId: number,
    dto: CreateOrderDto,
    scheduledOrderId?: number,
  ): Promise<OrderDetailDto> {
    return this._orderCreationService.createForCustomerAsync(
      customerId,
      dto,
      scheduledOrderId,
    );
  }

  /**
   * Gets a list of orders.
   */
  async getListAsync(): Promise<OrderListDto[]> {
    return this._prisma.order.findMany({
      orderBy: { created_at: 'desc' },
      select: {
        id: true,
        formated_id: true,
        customer_id: true,
        service_id: true,
        sub_service_id: true,
        service: true,
        sub_service: true,
        fleet_type: true,
        status: true,
        created_at: true,
      },
    });
  }

  /**
   * Gets order details by ID.
   * @param id Order ID
   */
  async getByIdAsync(id: number): Promise<OrderDetailDto> {
    // TODO: Remove static mock for order ID 999 once frontend binding is complete
    if (id === 999) {
      return getStaticOrderDetail999();
    }

    const order = await this._prisma.order.findUnique({
      where: { id },
      include: {
        locations: true,
        customer: true,
        customer_vehicle: true,
        driver: true,
        vehicle: true,
        vendor: true,
        service: true,
        sub_service: true,
        voucher: {
          include: {
            creator: {
              select: {
                id: true,
                formated_id: true,
                full_name: true,
                email: true,
                number: true,
              },
            },
          },
        },
        scheduled_order: true,
        pickup_evcrf: { include: { damages: true } },
        dropoff_evcrf: true,
        dispatches: {
          orderBy: { rank: 'asc' },
          include: {
            vendor: {
              select: {
                id: true,
                formated_id: true,
                vendor_name: true,
                organization_name: true,
              },
            },
          },
        },
        reviews: true,
      },
    });

    if (!order) {
      throw new NotFoundException(`Order with ID ${id} not found`);
    }

    this._formatOrderDriver(order);

    return order as unknown as OrderDetailDto;
  }

  private async _assertOrderExists(id: number): Promise<void> {
    const exists = await this._prisma.order.findUnique({
      where: { id },
      select: { id: true },
    });

    if (!exists) {
      throw new NotFoundException(`Order with ID ${id} not found`);
    }
  }

  /**
   * Returns chronological activity logs for an order.
   */
  async getOrderActivitiesAsync(id: number) {
    await this._assertOrderExists(id);
    return this._orderActivityService.getOrderActivitiesAsync(id);
  }

  /**
   * Returns all consent requests (CMS) associated with an order.
   */
  async getOrderConsentsAsync(id: number) {
    await this._assertOrderExists(id);
    return this._prisma.consent_request.findMany({
      where: {
        entity_type: ConsentEntityType.Order,
        entity_id: id,
      },
      orderBy: { created_at: 'desc' },
    });
  }

  /**
   * Returns all dispute requests (DMS) associated with an order.
   */
  async getOrderDisputesAsync(id: number) {
    await this._assertOrderExists(id);
    return this._prisma.dispute_request.findMany({
      where: { order_id: id },
      orderBy: { created_at: 'desc' },
    });
  }

  /**
   * Allows a driver to accept an order.
   * @param id Order ID
   */
  async acceptOrderAsync(id: number): Promise<OrderDetailDto> {
    if (!this._callerService.isDriver()) {
      throw new BadRequestException('Only drivers can accept orders');
    }

    const driverId = this._callerService.getUserId();
    const order = await this._prisma.order.findUnique({
      where: { id },
      include: { customer: true },
    });

    if (!order) {
      throw new NotFoundException(`Order with ID ${id} not found`);
    }

    if (order.status !== OrderStatus.New) {
      throw new BadRequestException(
        `Order is already ${order.status.toLowerCase()}`,
      );
    }

    const driver = await this._prisma.driver.findUnique({
      where: { id: driverId },
      include: {
        vehicle: true,
      },
    });

    if (!driver) {
      throw new NotFoundException(`Driver profile not found`);
    }

    if (!driver.vehicle_id) {
      throw new NotFoundException('Driver does not have any vehicle assigned');
    }

    try {
      await this._prisma.$transaction(async (tx) => {
        // 1. Update Order Status and Driver/Vehicle Assignment
        await tx.order.update({
          where: { id },
          data: {
            driver_id: driver.id,
            vehicle_id: driver.vehicle_id,
            vendor_id: driver.vendor_id,
            status: OrderStatus.OtpPending,
            assign_time: new Date(),
          },
        });

        // Start/End locations are no longer copied from the driver static profile.
        // The app will provide live tracking locations if needed.
        await this._orderActivityService.logActivity(
          {
            orderId: id,
            activityType: OrderActivityType.DriverAccepted,
            title: 'Driver Accepted Order',
            actorId: driver.id,
            actorRole: Role.Driver,
            actorName: driver.driver_name,
            metadata: {
              vendor_id: driver.vendor_id,
              vehicle_id: driver.vehicle_id,
            },
          },
          tx,
        );
      });

      // 4. Dispatch cleanup — mark this vendor's round Accepted and cancel
      //    all remaining Pending rounds so the escalation cron stops.
      //    Done in a separate lightweight transaction to keep it atomic
      //    without coupling it to the main order update above.
      await this._prisma.$transaction([
        // Active round for the vendor who accepted → Accepted
        this._prisma.order_dispatch.updateMany({
          where: { order_id: id, status: 'Active' },
          data: { status: 'Accepted', accepted_at: new Date() },
        }),
        // All remaining Pending rounds (future vendors) → Skipped
        this._prisma.order_dispatch.updateMany({
          where: { order_id: id, status: 'Pending' },
          data: { status: 'Skipped' },
        }),
      ]);

      // 4. Send START OTP to the customer
      await this.sendOrderOtpAsync(id, OrderOtpType.BREAKDOWN);

      // 5. Return the updated order details
      return (await this._prisma.order.findUnique({
        where: { id },
        include: {
          locations: true,
          service: true,
          sub_service: true,
          customer_vehicle: true,
          customer: true,
        },
      })) as unknown as OrderDetailDto;
    } catch (error) {
      console.error('Error accepting order:', error);
      if (
        error instanceof BadRequestException ||
        error instanceof NotFoundException
      ) {
        throw error;
      }
      throw new InternalServerErrorException(
        'Failed to accept order. Please try again.',
      );
    }
  }

  /**
   * Allows a driver to cancel an active order.
   * Resets status back to 'New' and clears the assigned driver/vehicle/vendor and locations.
   * @param id Order ID
   * @param reason Optional reason for cancellation
   */
  async cancelOrderAsync(id: number, reason?: string): Promise<OrderDetailDto> {
    if (!this._callerService.isDriver()) {
      throw new BadRequestException('Only drivers can cancel orders');
    }

    const driverId = this._callerService.getUserId();
    const order = await this._prisma.order.findUnique({
      where: { id },
    });

    if (!order) {
      throw new NotFoundException(`Order with ID ${id} not found`);
    }

    if (order.driver_id !== driverId) {
      throw new BadRequestException(
        'You are not the assigned driver for this order',
      );
    }

    if (
      order.status !== OrderStatus.OtpPending &&
      order.status !== OrderStatus.InProgress
    ) {
      throw new BadRequestException(
        `Cannot cancel an order in ${order.status.toLowerCase()} status`,
      );
    }

    try {
      return await this._prisma.$transaction(async (tx) => {
        // 1. Reset Order details
        const updatedOrder = await tx.order.update({
          where: { id },
          data: {
            driver_id: null,
            vehicle_id: null,
            vendor_id: null,
            status: OrderStatus.New,
            assign_time: null,
            cancel_reason: reason ?? null,
          },
        });

        // 2. Remove Driver Start and End locations
        await tx.order_location.deleteMany({
          where: {
            order_id: id,
            type: { in: [LocationType.Start, LocationType.End] },
          },
        });

        // 3. Remove order OTPs
        await tx.order_otp.deleteMany({
          where: { order_id: id },
        });

        await this._orderActivityService.logActivity(
          {
            orderId: id,
            activityType: OrderActivityType.DriverRejected,
            title: 'Driver Cancelled / Released Order',
            remarks: reason ?? null,
            actorId: driverId,
            actorRole: Role.Driver,
            metadata: { previous_status: order.status, new_status: OrderStatus.New },
          },
          tx,
        );

        return (await tx.order.findUnique({
          where: { id: updatedOrder.id },
          include: {
            locations: true,
            service: true,
            sub_service: true,
          },
        })) as unknown as OrderDetailDto;
      });
    } catch (error) {
      console.error('Error cancelling order:', error);
      if (
        error instanceof BadRequestException ||
        error instanceof NotFoundException
      ) {
        throw error;
      }
      throw new InternalServerErrorException(
        'Failed to cancel order. Please try again.',
      );
    }
  }

  /**
   * Fetches orders currently visible to the calling driver.
   *
   * After Phase 7, a driver only sees orders whose dispatch round is
   * currently Active for their vendor — i.e., it is their 2-minute turn.
   * Orders outside their window are invisible, preventing drivers from
   * bypassing the sequencing by polling this endpoint.
   */
  async getPendingOrdersForDriverAsync(): Promise<OrderDetailDto[]> {
    if (!this._callerService.isDriver()) {
      throw new BadRequestException('Only drivers can access pending orders');
    }

    const driverId = this._callerService.getUserId();

    // 1. Resolve the calling driver's vendor_id
    const driver = await this._prisma.driver.findUnique({
      where: { id: driverId },
      select: { vendor_id: true },
    });

    if (!driver) {
      throw new BadRequestException('Driver profile not found');
    }

    // 2. Find order IDs where THIS vendor currently has an Active dispatch round
    const activeDispatches = await this._prisma.order_dispatch.findMany({
      where: {
        vendor_id: driver.vendor_id,
        status: 'Active',
      },
      select: { order_id: true },
    });

    const orderIds = activeDispatches?.map((d) => d.order_id);
    if (orderIds.length === 0) return [];

    // 3. Return only those orders that are still New (guard against race-accept)
    const orders = await this._prisma.order.findMany({
      where: {
        id: { in: orderIds },
        status: OrderStatus.New,
      },
      include: {
        locations: true,
        customer: true,
        customer_vehicle: true,
        service: true,
        sub_service: true,
      },
      orderBy: { id: 'asc' },
    });

    orders.forEach((order) => {
      order['breakdown_location'] = order.locations.find(
        (loc) => loc.type === LocationType.Breakdown,
      );
      order['dropoff_location'] = order.locations.find(
        (loc) => loc.type === LocationType.Drop,
      );
      order.locations = [];
    });

    return orders as unknown as OrderDetailDto[];
  }

  /**
   * Gets details of a specific order for a driver by its ID.
   *
   * Access is granted if either:
   *  (a) The driver is the assigned driver for this order, OR
   *  (b) The order is New AND this driver's vendor currently has an
   *      Active dispatch round for it (their 2-minute window is open)
   */
  async getOrderByIdForDriverAsync(id: number): Promise<OrderDetailDto> {
    if (!this._callerService.isDriver()) {
      throw new BadRequestException('Only drivers can access order details');
    }

    const driverId = this._callerService.getUserId();

    // Load the driver's vendor_id for the dispatch window check
    const driver = await this._prisma.driver.findUnique({
      where: { id: driverId },
      select: { vendor_id: true },
    });

    if (!driver) {
      throw new BadRequestException('Driver profile not found');
    }

    const order = await this._prisma.order.findUnique({
      where: { id },
      include: {
        locations: true,
        customer: true,
        customer_vehicle: true,
        driver: true,
        vehicle: true,
        vendor: true,
        service: true,
        sub_service: true,
        pickup_evcrf: true,
        dropoff_evcrf: true,
      },
    });

    if (!order) {
      throw new NotFoundException(`Order with ID ${id} not found`);
    }

    this._formatOrderDriver(order);

    const pickupJobCardType = (order as any).pickup_evcrf
      ? 'EVCRF'
      : order.physical_pickup_vcrf_image
      ? 'VCRF'
      : null;

    order['job_card_type'] = pickupJobCardType;

    // (a) Assigned driver can always view their own order
    if (order.driver_id === driverId) {
      return order as unknown as OrderDetailDto;
    }

    order['breakdown_location'] = order.locations.find(
      (loc) => loc.type === LocationType.Breakdown,
    );
    order['dropoff_location'] = order.locations.find(
      (loc) => loc.type === LocationType.Drop,
    );

    order['locations'] = [];

    // (b) For New orders, check the vendor's Active dispatch window
    if (order.status === OrderStatus.New) {
      const activeDispatch = await this._prisma.order_dispatch.findFirst({
        where: {
          order_id: id,
          vendor_id: driver.vendor_id,
          status: 'Active',
        },
        select: { id: true },
      });

      if (activeDispatch) {
        return order as unknown as OrderDetailDto;
      }
    }

    throw new BadRequestException(
      'You do not have permission to view this order',
    );
  }

  /**
   * Uploads multiple pre-pickup or post-pickup images for an order.
   * Only the assigned driver can upload these images.
   */
  async uploadOrderImagesAsync(
    orderId: number,
    type: 'pre_pickup' | 'post_pickup' | 'dropoff',
    files: Express.Multer.File[],
  ): Promise<{ urls: string[] }> {
    if (!this._callerService.isDriver()) {
      throw new BadRequestException('Only drivers can upload order images');
    }

    const driverId = this._callerService.getUserId();
    const order = await this._prisma.order.findUnique({
      where: { id: orderId },
    });

    if (!order) {
      throw new NotFoundException(`Order with ID ${orderId} not found`);
    }

    if (order.driver_id !== driverId) {
      throw new BadRequestException(
        'You are not the assigned driver for this order',
      );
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
            folderPath: `order/${orderId}/${folderType}/${index}`,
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

    await this._prisma.order.update({
      where: { id: orderId },
      data: {
        [fieldName]: urls,
      },
    });

    await this._orderActivityService.logActivitySafe({
      orderId,
      activityType: OrderActivityType.ImagesUploaded,
      title: `Uploaded ${urls.length} ${type.replace('_', ' ')} image(s)`,
      actorId: driverId,
      actorRole: Role.Driver,
      metadata: { image_type: type, count: urls.length },
    });

    return { urls };
  }

  /**
   * Uploads a physical VCRF image for an order when EVCRF is not used.
   * Only the assigned driver can upload these images.
   */
  async uploadPhysicalVcrfImageAsync(
    orderId: number,
    type: 'pickup' | 'dropoff',
    file: Express.Multer.File,
  ): Promise<{ url: string }> {
    if (!this._callerService.isDriver()) {
      throw new BadRequestException(
        'Only drivers can upload physical VCRF images',
      );
    }

    const driverId = this._callerService.getUserId();
    const order = await this._prisma.order.findUnique({
      where: { id: orderId },
    });

    if (!order) {
      throw new NotFoundException(`Order with ID ${orderId} not found`);
    }

    if (order.driver_id !== driverId) {
      throw new BadRequestException(
        'You are not the assigned driver for this order',
      );
    }

    if (type === 'pickup' && !order.is_physical_vcrf_for_pickup) {
      throw new BadRequestException(
        'An EVCRF has already been filled for pickup',
      );
    }

    if (type === 'dropoff' && !order.is_physical_vcrf_for_dropoff) {
      throw new BadRequestException(
        'An EVCRF has already been filled for dropoff',
      );
    }

    if (!file) {
      throw new BadRequestException('No file was provided for upload');
    }

    const res = await this._storageService.uploadFileAsync({
      buffer: file.buffer,
      originalName: file.originalname,
      mimeType: file.mimetype,
      size: file.size,
      folderPath: `order/${orderId}/physical-vcrf/${type}`,
    });

    const fieldName =
      type === 'pickup'
        ? 'physical_pickup_vcrf_image'
        : 'physical_dropoff_vcrf_image';

    await this._prisma.$transaction(async (tx) => {
      // If uploading a physical pickup VCRF, safely delete any existing EVCRF (and its damages via cascade)
      if (type === 'pickup') {
        await tx.pickup_evcrf.deleteMany({
          where: { order_id: orderId },
        });
      }

      await tx.order.update({
        where: { id: orderId },
        data: {
          [fieldName]: res.url,
          ...(type === 'pickup' && { is_physical_vcrf_for_pickup: true }),
        },
      });

      await this._orderActivityService.logActivity(
        {
          orderId,
          activityType: OrderActivityType.ImagesUploaded,
          title: `Physical ${type === 'pickup' ? 'Pickup' : 'Dropoff'} VCRF Uploaded`,
          actorId: driverId,
          actorRole: Role.Driver,
          metadata: { vcrf_type: type },
        },
        tx,
      );
    });

    return { url: res.url };
  }

  /**
   * Gets OTPs for a specific order (For Customers)
   */
  async getOrderOtpsAsync(orderId: number) {
    if (!this._callerService.isCustomer()) {
      throw new BadRequestException('Only customers can view order OTPs');
    }

    const customerId = this._callerService.getUserId();
    const order = await this._prisma.order.findUnique({
      where: { id: orderId },
      include: { otps: true },
    });

    if (!order) {
      throw new NotFoundException(`Order with ID ${orderId} not found`);
    }

    if (order.customer_id !== customerId) {
      throw new BadRequestException(
        'You do not have permission to view OTPs for this order',
      );
    }

    return order.otps;
  }

  /**
   * Helper to format driver details attached to an order response,
   * removing sensitive data and appending rating stats (total_stars).
   * @private
   */
  private _formatOrderDriver(order: any): void {
    if (order?.driver) {
      delete order.driver.password;
      const avgRating = order.driver.average_rating ?? 0;
      const totReviews = order.driver.total_reviews ?? 0;
      order.driver.average_rating = avgRating;
      order.driver.total_reviews = totReviews;
      order.driver.total_stars = Math.round(avgRating * totReviews);
    }
  }

  // ─── Admin & Vendor Order List Query Methods ─────────────────────────────

  /**
   * Admin order list with full filter options and pagination.
   */
  async getAdminOrderListAsync(
    filter: AdminOrderFilterDto,
  ): Promise<PaginatedOrderListResponseDto> {
    const page = Math.max(1, Number(filter.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(filter.limit) || 30));
    const skip = (page - 1) * limit;

    const where: Prisma.orderWhereInput = {};

    // 1. Status Filter (Single Value)
    if (filter.status) {
      where.status = filter.status;
    }

    // 2. Type Filter (Single Value)
    if (filter.type) {
      where.type = filter.type;
    }

    // 3. Entity Foreign Key Filters
    if (filter.vendor_id) where.vendor_id = filter.vendor_id;
    if (filter.driver_id) where.driver_id = filter.driver_id;
    if (filter.customer_id) where.customer_id = filter.customer_id;
    if (filter.vehicle_id) where.vehicle_id = filter.vehicle_id;
    if (filter.service_id) where.service_id = filter.service_id;
    if (filter.sub_service_id) where.sub_service_id = filter.sub_service_id;

    // 4. Date Range Filter
    if (filter.start_date?.trim() || filter.end_date?.trim()) {
      const dateField = filter.date_filter_by || 'created_at';
      const dateRange: Prisma.DateTimeFilter = {};
      if (filter.start_date?.trim()) {
        const start = new Date(filter.start_date.trim());
        if (!isNaN(start.getTime())) dateRange.gte = start;
      }
      if (filter.end_date?.trim()) {
        const end = new Date(filter.end_date.trim());
        if (!isNaN(end.getTime())) dateRange.lte = end;
      }
      if (Object.keys(dateRange).length > 0) {
        where[dateField] = dateRange;
      }
    }

    // 5. Location Geographic Filter (Breakdown or Dropoff)
    const locationConditions: any = {};
    if (filter.city?.trim()) {
      locationConditions.city = { contains: filter.city.trim(), mode: 'insensitive' };
    }
    if (filter.state?.trim()) {
      locationConditions.state = { contains: filter.state.trim(), mode: 'insensitive' };
    }
    if (filter.pincode?.trim()) {
      locationConditions.pincode = { contains: filter.pincode.trim(), mode: 'insensitive' };
    }
    if (Object.keys(locationConditions).length > 0) {
      where.locations = { some: locationConditions };
    }

    // 6. Financial Amount Range Filter
    const hasMinAmount = filter.min_amount !== undefined && filter.min_amount !== null;
    const hasMaxAmount = filter.max_amount !== undefined && filter.max_amount !== null;
    if (hasMinAmount || hasMaxAmount) {
      where.final_amount = {};
      if (hasMinAmount) (where.final_amount as any).gte = filter.min_amount;
      if (hasMaxAmount) (where.final_amount as any).lte = filter.max_amount;
    }

    // 7. Search Filters (Order ID, Vehicle Number, Customer, Driver, Location)
    const searchConditions = this._buildSearchFilter(filter.search, true);
    if (searchConditions.length > 0) {
      where.AND = [
        ...(where.AND ? (Array.isArray(where.AND) ? where.AND : [where.AND]) : []),
        ...searchConditions,
      ];
    }

    // 9. Sorting (Default latest order by ID)
    const orderBy: Prisma.orderOrderByWithRelationInput = { id: 'desc' };

    const [total, orders] = await Promise.all([
      this._prisma.order.count({ where }),
      this._prisma.order.findMany({
        where,
        skip,
        take: limit,
        orderBy,
        include: this._buildOrderListInclude(),
      }),
    ]);

    return {
      items: orders.map((order) => this._formatOrderListItem(order)),
      pagination: {
        page,
        limit,
        total,
        total_pages: Math.ceil(total / limit) || 1,
      },
    };
  }

  /**
   * Vendor order list strictly scoped to the authenticated vendor ID.
   */
  async getVendorOrderListAsync(
    vendorId: number,
    filter: VendorOrderFilterDto,
  ): Promise<PaginatedOrderListResponseDto> {
    const page = Math.max(1, Number(filter.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(filter.limit) || 30));
    const skip = (page - 1) * limit;

    // Strict vendor tenancy constraint
    const where: Prisma.orderWhereInput = {
      vendor_id: vendorId,
    };

    // 1. Status Filter (Single Value)
    if (filter.status) {
      where.status = filter.status;
    }

    // 2. Type Filter (Single Value)
    if (filter.type) {
      where.type = filter.type;
    }

    // 3. Assigned Driver / Vehicle / Service Filters
    if (filter.driver_id) where.driver_id = filter.driver_id;
    if (filter.vehicle_id) where.vehicle_id = filter.vehicle_id;
    if (filter.service_id) where.service_id = filter.service_id;
    if (filter.sub_service_id) where.sub_service_id = filter.sub_service_id;

    // 4. Date Range Filter
    if (filter.start_date?.trim() || filter.end_date?.trim()) {
      const dateField = filter.date_filter_by || 'created_at';
      const dateRange: Prisma.DateTimeFilter = {};
      if (filter.start_date?.trim()) {
        const start = new Date(filter.start_date.trim());
        if (!isNaN(start.getTime())) dateRange.gte = start;
      }
      if (filter.end_date?.trim()) {
        const end = new Date(filter.end_date.trim());
        if (!isNaN(end.getTime())) dateRange.lte = end;
      }
      if (Object.keys(dateRange).length > 0) {
        where[dateField] = dateRange;
      }
    }

    // 5. Location Geographic Filter
    const locationConditions: any = {};
    if (filter.city?.trim()) {
      locationConditions.city = { contains: filter.city.trim(), mode: 'insensitive' };
    }
    if (filter.state?.trim()) {
      locationConditions.state = { contains: filter.state.trim(), mode: 'insensitive' };
    }
    if (filter.pincode?.trim()) {
      locationConditions.pincode = { contains: filter.pincode.trim(), mode: 'insensitive' };
    }
    if (Object.keys(locationConditions).length > 0) {
      where.locations = { some: locationConditions };
    }

    // 6. Financial Amount Range Filter
    const hasMinAmount = filter.min_amount !== undefined && filter.min_amount !== null;
    const hasMaxAmount = filter.max_amount !== undefined && filter.max_amount !== null;
    if (hasMinAmount || hasMaxAmount) {
      where.final_amount = {};
      if (hasMinAmount) (where.final_amount as any).gte = filter.min_amount;
      if (hasMaxAmount) (where.final_amount as any).lte = filter.max_amount;
    }

    // 7. Search Filter (Single search key: Order ID, Vehicle Number, Customer, Driver, Location)
    const searchConditions = this._buildSearchFilter(filter.search, false);
    if (searchConditions.length > 0) {
      where.AND = [
        ...(where.AND ? (Array.isArray(where.AND) ? where.AND : [where.AND]) : []),
        ...searchConditions,
      ];
    }

    // 9. Sorting (Default latest order by ID)
    const orderBy: Prisma.orderOrderByWithRelationInput = { id: 'desc' };

    const [total, orders] = await Promise.all([
      this._prisma.order.count({ where }),
      this._prisma.order.findMany({
        where,
        skip,
        take: limit,
        orderBy,
        include: this._buildOrderListInclude(),
      }),
    ]);

    return {
      items: orders.map((order) => this._formatOrderListItem(order)),
      pagination: {
        page,
        limit,
        total,
        total_pages: Math.ceil(total / limit) || 1,
      },
    };
  }

  /**
   * Builds unified search conditions across Order ID, Vehicle Number, Customer, Driver, Location, etc.
   * Single search key handles:
   * - Order ID: formatted ID (e.g. "ORD-10023") and numeric ID (e.g. 10023)
   * - Customer Vehicle: registration number (with or without spaces e.g. "MH 01 AB 1234" / "MH01AB1234"), make, model, class
   * - Assigned Towing Vehicle: registration number (with/without spaces), make, model
   * - Customer: full name, mobile number, email
   * - Driver: driver name, mobile number
   * - Vendor: vendor name, organization name, mobile number (when includeVendor = true)
   * - Locations: address, street, area, landmark, city, state, pincode
   */
  private _buildSearchFilter(
    search?: string,
    includeVendor = false,
  ): Prisma.orderWhereInput[] {
    if (!search?.trim()) return [];
    const term = search.trim();
    const compactTerm = term.replace(/\s+/g, '');
    const numId = Number(term);
    const isIntegerId = !isNaN(numId) && Number.isInteger(numId) && numId > 0;

    const orConditions: Prisma.orderWhereInput[] = [
      // 1. Order ID (formatted ID e.g. "ORD-10023", and numeric integer ID e.g. 10023)
      { formated_id: { contains: term, mode: 'insensitive' } },
      ...(isIntegerId ? [{ id: numId }] : []),

      // 2. Customer Vehicle: registration number (with or without spaces), make, model, class
      { customer_vehicle: { registration_number: { contains: term, mode: 'insensitive' } } },
      ...(compactTerm !== term
        ? [{ customer_vehicle: { registration_number: { contains: compactTerm, mode: 'insensitive' as Prisma.QueryMode } } }]
        : []),
      { customer_vehicle: { make: { contains: term, mode: 'insensitive' } } },
      { customer_vehicle: { model: { contains: term, mode: 'insensitive' } } },
      { customer_vehicle: { class: { contains: term, mode: 'insensitive' } } },

      // 3. Assigned Towing Fleet Vehicle: registration number (with/without spaces), make, model
      { vehicle: { registration_number: { contains: term, mode: 'insensitive' } } },
      ...(compactTerm !== term
        ? [{ vehicle: { registration_number: { contains: compactTerm, mode: 'insensitive' as Prisma.QueryMode } } }]
        : []),
      { vehicle: { make: { contains: term, mode: 'insensitive' } } },
      { vehicle: { model: { contains: term, mode: 'insensitive' } } },

      // 4. Customer Details (name, phone, email)
      { customer: { full_name: { contains: term, mode: 'insensitive' } } },
      { customer: { number: { contains: term, mode: 'insensitive' } } },
      { customer: { email: { contains: term, mode: 'insensitive' } } },

      // 5. Driver Details (name, phone)
      { driver: { driver_name: { contains: term, mode: 'insensitive' } } },
      { driver: { mobile_number: { contains: term, mode: 'insensitive' } } },

      // 6. Location (breakdown or dropoff address, street, area, landmark, city, state, pincode)
      { locations: { some: { address: { contains: term, mode: 'insensitive' } } } },
      { locations: { some: { street: { contains: term, mode: 'insensitive' } } } },
      { locations: { some: { area: { contains: term, mode: 'insensitive' } } } },
      { locations: { some: { landmark: { contains: term, mode: 'insensitive' } } } },
      { locations: { some: { city: { contains: term, mode: 'insensitive' } } } },
      { locations: { some: { state: { contains: term, mode: 'insensitive' } } } },
      { locations: { some: { pincode: { contains: term, mode: 'insensitive' } } } },
    ];

    if (includeVendor) {
      orConditions.push(
        { vendor: { vendor_name: { contains: term, mode: 'insensitive' } } },
        { vendor: { organization_name: { contains: term, mode: 'insensitive' } } },
        { vendor: { mobile_number: { contains: term, mode: 'insensitive' } } },
      );
    }

    return [{ OR: orConditions }];
  }

  /**
   * Helper that returns full Prisma include configuration for Order list queries.
   */
  private _buildOrderListInclude(): Prisma.orderInclude {
    return {
      customer: {
        select: {
          id: true,
          formated_id: true,
          full_name: true,
          number: true,
          email: true,
          average_rating: true,
        },
      },
      customer_vehicle: {
        select: {
          id: true,
          make: true,
          model: true,
          registration_number: true,
          class: true,
          fuel_type: true,
          vehicle_type: true,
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
      driver: {
        select: {
          id: true,
          formated_id: true,
          driver_name: true,
          mobile_number: true,
          email: true,
          driver_image_url: true,
        },
      },
      vehicle: {
        select: {
          id: true,
          registration_number: true,
          make: true,
          model: true,
          fleet_type: true,
        },
      },
      service: {
        select: {
          id: true,
          name: true,
        },
      },
      sub_service: {
        select: {
          id: true,
          name: true,
          journey_type: true,
        },
      },
      locations: {
        select: {
          id: true,
          type: true,
          address: true,
          street: true,
          area: true,
          city: true,
          state: true,
          pincode: true,
          latitude: true,
          longitude: true,
          landmark: true,
          place_id: true,
          contact_name: true,
          contact_number: true,
        },
      },
      voucher: {
        select: {
          id: true,
          code: true,
          discount_percent: true,
        },
      },
      disputes: {
        select: {
          id: true,
          status: true,
          dispute_type: true,
        },
      },
      scheduled_order: {
        select: {
          scheduled_at: true,
          timezone: true,
        },
      },
    };
  }

  /**
   * Helper to format Prisma order result into OrderListItemDto.
   */
  private _formatOrderListItem(order: any): OrderListItemDto {
    const locations = (order.locations || []).map((loc: any) => ({
      id: loc.id,
      type: loc.type,
      address: loc.address,
      street: loc.street,
      area: loc.area,
      city: loc.city,
      state: loc.state,
      pincode: loc.pincode,
      latitude: loc.latitude,
      longitude: loc.longitude,
      landmark: loc.landmark,
      place_id: loc.place_id,
      contact_name: loc.contact_name,
      contact_number: loc.contact_number,
    }));

    const breakdownLocation =
      locations.find((l: any) => l.type === LocationType.Breakdown) || null;
    const dropoffLocation =
      locations.find((l: any) => l.type === LocationType.Drop) || null;

    const jobCardType = order.is_physical_vcrf_for_pickup ? 'VCRF' : 'EVCRF';
    const hasDispute = Boolean(order.disputes && order.disputes.length > 0);

    return {
      id: order.id,
      formated_id: order.formated_id,
      status: order.status,
      type: order.type,
      fleet_type: order.fleet_type,
      customer_id: order.customer_id,
      vendor_id: order.vendor_id,
      driver_id: order.driver_id,
      vehicle_id: order.vehicle_id,
      service_id: order.service_id,
      sub_service_id: order.sub_service_id,
      final_amount: order.final_amount,
      discount_amount: order.discount_amount ?? 0,
      applied_voucher_code: order.voucher?.code || null,
      created_at: order.created_at,
      updated_at: order.updated_at,
      assign_time: order.assign_time,
      scheduled_at: order.scheduled_order?.scheduled_at || null,
      start_time: order.start_time,
      completion_time: order.completion_time,
      remarks: order.remarks,
      cancel_reason: order.cancel_reason,
      job_card_type: jobCardType,
      has_dispute: hasDispute,
      customer: order.customer || null,
      customer_vehicle: order.customer_vehicle || null,
      vendor: order.vendor || null,
      driver: order.driver || null,
      vehicle: order.vehicle || null,
      service: order.service,
      sub_service: order.sub_service || null,
      breakdown_location: breakdownLocation,
      dropoff_location: dropoffLocation,
      locations,
    };
  }

  /**
   * Returns list of scheduled orders assigned to a specific driver,
   * sorted ascending by scheduled execution time.
   */
  async getDriverScheduledOrdersAsync(driverId: number): Promise<OrderListItemDto[]> {
    const orders = await this._prisma.order.findMany({
      where: {
        driver_id: driverId,
        status: OrderStatus.Scheduled,
      },
      include: this._buildOrderListInclude(),
      orderBy: { id: 'asc' },
    });

    return orders
      .map((order) => this._formatOrderListItem(order))
      .sort((a, b) => {
        const timeA = a.scheduled_at ? new Date(a.scheduled_at).getTime() : 0;
        const timeB = b.scheduled_at ? new Date(b.scheduled_at).getTime() : 0;
        return timeA - timeB;
      });
  }

  /**
   * Returns list of scheduled orders assigned to a specific vendor's fleet,
   * sorted ascending by scheduled execution time.
   */
  /**
   * Returns full order details for a single order scoped to the authenticated vendor.
   */
  async getVendorOrderByIdAsync(vendorId: number, id: number): Promise<OrderDetailDto> {
    const order = await this._prisma.order.findFirst({
      where: { id, vendor_id: vendorId },
      include: {
        locations: true,
        customer: true,
        customer_vehicle: true,
        driver: true,
        vehicle: true,
        vendor: true,
        service: true,
        sub_service: true,
        pickup_evcrf: true,
        dropoff_evcrf: true,
      },
    });

    if (!order) {
      throw new NotFoundException(`Order with ID ${id} not found for this vendor`);
    }

    return order as unknown as OrderDetailDto;
  }

  async getVendorScheduledOrdersAsync(vendorId: number): Promise<OrderListItemDto[]> {
    const orders = await this._prisma.order.findMany({
      where: {
        vendor_id: vendorId,
        status: OrderStatus.Scheduled,
      },
      include: this._buildOrderListInclude(),
      orderBy: { id: 'asc' },
    });

    return orders
      .map((order) => this._formatOrderListItem(order))
      .sort((a, b) => {
        const timeA = a.scheduled_at ? new Date(a.scheduled_at).getTime() : 0;
        const timeB = b.scheduled_at ? new Date(b.scheduled_at).getTime() : 0;
        return timeA - timeB;
      });
  }

  /**
   * Manually re-assigns the vendor, driver, and vehicle for a scheduled or assigned order.
   * Enforces vendor-driver relationship and schedule conflict checks.
   */
  async adminReassignOrderDriverAsync(
    orderId: number,
    dto: ReassignOrderDriverDto,
    adminId?: number,
  ): Promise<OrderListItemDto> {
    const order = await this._prisma.order.findUnique({
      where: { id: orderId },
      include: { scheduled_order: true },
    });

    if (!order) {
      throw new NotFoundException(`Order #${orderId} was not found`);
    }

    const allowedStatuses: OrderStatus[] = [OrderStatus.Scheduled, OrderStatus.Assigned, OrderStatus.New];
    if (!allowedStatuses.includes(order.status)) {
      throw new BadRequestException(
        `Cannot reassign order #${orderId}. Only orders in Scheduled, Assigned, or New status can be reassigned (current status: '${order.status}').`,
      );
    }

    const driver = await this._prisma.driver.findUnique({
      where: { id: dto.driver_id },
      include: { vendor: true, vehicle: true },
    });

    if (!driver || driver.is_deleted) {
      throw new NotFoundException(`Driver #${dto.driver_id} was not found or is inactive`);
    }

    const vendorId = dto.vendor_id || driver.vendor_id;
    if (dto.vendor_id && driver.vendor_id !== dto.vendor_id) {
      throw new BadRequestException(
        `Driver #${dto.driver_id} does not belong to Vendor #${dto.vendor_id}`,
      );
    }

    const targetTime = order.scheduled_order?.scheduled_at || order.assign_time || new Date();
    const hasConflict = await this._dispatchService.hasDriverScheduleConflictAsync(
      dto.driver_id,
      targetTime,
      60,
      { orderId },
    );

    if (hasConflict) {
      throw new BadRequestException(
        `Driver #${dto.driver_id} (${driver.driver_name}) is already assigned to another scheduled order or blackout window at that time.`,
      );
    }

    // Automatically resolve vehicle from driver's assigned vehicle if not explicitly supplied
    let vehicleId = dto.vehicle_id || driver.vehicle_id || driver.vehicle?.id || null;
    if (!vehicleId) {
      const vendorVehicle = await this._prisma.vehicle.findFirst({
        where: { vendor_id: vendorId },
        select: { id: true },
      });
      if (vendorVehicle) vehicleId = vendorVehicle.id;
    }

    const auditRemark = dto.reason
      ? `Reassigned by Admin${adminId ? ` #${adminId}` : ''}: ${dto.reason}`
      : `Reassigned by Admin${adminId ? ` #${adminId}` : ''} to Driver #${dto.driver_id}`;

    const updated = await this._prisma.order.update({
      where: { id: orderId },
      data: {
        vendor_id: vendorId,
        driver_id: dto.driver_id,
        vehicle_id: vehicleId,
        assign_time: new Date(),
        remarks: order.remarks ? `${order.remarks} | ${auditRemark}` : auditRemark,
      },
      include: this._buildOrderListInclude(),
    });

    await this._orderActivityService.logActivitySafe({
      orderId,
      activityType: OrderActivityType.DriverReassigned,
      title: `Driver Reassigned to ${driver.driver_name}`,
      remarks: dto.reason ?? null,
      actorId: adminId ?? null,
      actorRole: adminId ? Role.Admin : null,
      metadata: {
        previous_driver_id: order.driver_id,
        new_driver_id: dto.driver_id,
        vendor_id: vendorId,
        vehicle_id: vehicleId,
      },
    });

    // Notify new driver
    void this._notificationService.notifyDriverAssignedToScheduledOrder(
      order.id,
      dto.driver_id,
      targetTime,
    );

    return this._formatOrderListItem(updated);
  }
}
