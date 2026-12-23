import * as crypto from 'crypto';
import {
  Injectable,
  InternalServerErrorException,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  ConflictException,
  Logger,
} from '@nestjs/common';
import { PrismaService } from 'src/core/prisma/prisma.service';
import {
  formatAuditRemarks,
  getConsentAuditTitle,
} from 'src/core/utils/audit-log.util';
import { StorageService } from 'src/services/storage/storage.service';
import { RazorpayService } from 'src/services/razorpay/razorpay.service';
import { PackagePdfService } from './services/package-pdf.service';
import { CreateDealerPackageOrderDto, UploadInspectionDto } from './dto/create-dealer-package-order.dto';
import { UpdatePackageUsageDto } from './dto/update-package-usage.dto';
import { DealerPackageOrderQueryDto } from './dto/dealer-package-order-query.dto';
import {
  CreateDealerPayoutRequestDto,
  DealerPayoutQueryDto,
} from './dto/create-dealer-payout-request.dto';
import {
  CarSegment,
  ConsentAction,
  ConsentEntityType,
  ConsentRole,
  ConsentStatus,
  ConsentStep,
  ConsentType,
  DealerPackageStatus,
  DealerPayoutRequestStatus,
  DealerPayoutStatus,
  PackagePaymentStatus,
  PaymentTransactionStatus,
  Prisma,
  Role,
} from '@prisma/client';
import { resolveCarSegmentFromMake } from '../../shared/helper/vehicle-segment-helper';

export interface InspectionFiles {
  image_front?: Express.Multer.File;
  image_rear?: Express.Multer.File;
  image_left?: Express.Multer.File;
  image_right?: Express.Multer.File;
  odometer_image?: Express.Multer.File;
  chassis_image?: Express.Multer.File;
  rc_front_image?: Express.Multer.File;
  rc_back_image?: Express.Multer.File;
}

@Injectable()
export class DealerPackageOrderService {
  private readonly logger = new Logger(DealerPackageOrderService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storageService: StorageService,
    private readonly pdfService: PackagePdfService,
    private readonly razorpayService: RazorpayService,
  ) { }

  /**
   * Creates a new dealer package order with customer, vehicle, inspection uploads, and PDF certificate
   */
  async createOrderAsync(
    dealerId: number,
    dto: CreateDealerPackageOrderDto,
    files: Partial<InspectionFiles>,
  ) {
        // 0. Fail fast if Razorpay is not configured before uploading files to storage
    if (!this.razorpayService.isConfigured()) {
      throw new InternalServerErrorException(
        'Razorpay payment gateway is not configured on the server.',
      );
    }

    // 1. Check inspection images (optional for initial order creation)
    const hasAnyImage = Boolean(
      files?.image_front ||
      files?.image_rear ||
      files?.image_left ||
      files?.image_right ||
      files?.odometer_image ||
      files?.chassis_image ||
      files?.rc_front_image ||
      files?.rc_back_image
    );

    const hasAllImages = Boolean(
      files?.image_front &&
      files?.image_rear &&
      files?.image_left &&
      files?.image_right &&
      files?.odometer_image &&
      files?.chassis_image
    );

    // If dealer started uploading photos, all 6 mandatory photos must be provided
    if (hasAnyImage && !hasAllImages) {
      throw new BadRequestException(
        'If uploading inspection photos now, please provide all 6 mandatory inspection photos (front, rear, left, right, odometer, chassis), or leave all empty to allow customer upload.',
      );
    }

    // 2. Fetch authenticated dealer
    const dealer = await this.prisma.dealer.findFirst({
      where: { id: dealerId, is_deleted: false },
    });
    if (!dealer) {
      throw new NotFoundException('Dealer account not found.');
    }

    // 3. Fetch package plan
    const plan = await this.prisma.dealer_package_plan.findUnique({
      where: { id: Number(dto.package_plan_id) },
    });
    if (!plan || !plan.is_active) {
      throw new NotFoundException('Selected dealer package plan is invalid or inactive.');
    }

    // 4. Resolve price based on car segment (respect dealer selected segment, fallback to detected from make)
    const detectedSegment = resolveCarSegmentFromMake(dto.vehicle_make);
    const effectiveSegment = dto.car_segment || detectedSegment || CarSegment.Basic;

    let amount = plan.price_basic;
    if (effectiveSegment === CarSegment.Standard) {
      amount = plan.price_standard;
    } else if (effectiveSegment === CarSegment.Premium) {
      amount = plan.price_premium;
    }

    // 5. Calculate date boundaries
    const startDate = new Date(dto.package_plan_start_date);
    if (isNaN(startDate.getTime())) {
      throw new BadRequestException('Invalid package plan start date format.');
    }
    const expiryDate = new Date(startDate);
    expiryDate.setMonth(expiryDate.getMonth() + plan.plan_period_months);

        // 6. Upload inspection images to Cloudflare R2 / S3 (if provided)
    const uploadInspectionFile = async (file: Express.Multer.File | undefined, tag: string) => {
      if (!file) return null;
      const result = await this.storageService.uploadFileAsync({
        buffer: file.buffer,
        originalName: `${tag}_${Date.now()}_${file.originalname}`,
        mimeType: file.mimetype,
        size: file.size,
        folderPath: 'dealer/inspections',
      });
      return result.url;
    };

    const hasImages = Boolean(
      files?.image_front ||
      files?.image_rear ||
      files?.image_left ||
      files?.image_right ||
      files?.odometer_image ||
      files?.chassis_image
    );

    const uploadedByDealer = dto.uploaded_by_dealer !== undefined
      ? Boolean(dto.uploaded_by_dealer)
      : hasImages;

    const [
      frontUrl,
      rearUrl,
      leftUrl,
      rightUrl,
      odoUrl,
      chassisUrl,
      rcFrontUrl,
      rcBackUrl,
    ] = await Promise.all([
      uploadInspectionFile(files?.image_front, 'front'),
      uploadInspectionFile(files?.image_rear, 'rear'),
      uploadInspectionFile(files?.image_left, 'left'),
      uploadInspectionFile(files?.image_right, 'right'),
      uploadInspectionFile(files?.odometer_image, 'odo'),
      uploadInspectionFile(files?.chassis_image, 'chassis'),
      uploadInspectionFile(files?.rc_front_image, 'rc_front'),
      uploadInspectionFile(files?.rc_back_image, 'rc_back'),
    ]);

    // Parse geo-metadata if sent as string
    let vehicleMeta: any = null;
    let odoMeta: any = null;
    try {
      if (dto.vehicle_images_meta) {
        vehicleMeta = typeof dto.vehicle_images_meta === 'string'
          ? JSON.parse(dto.vehicle_images_meta)
          : dto.vehicle_images_meta;
      }
      if (dto.odometer_image_meta) {
        odoMeta = typeof dto.odometer_image_meta === 'string'
          ? JSON.parse(dto.odometer_image_meta)
          : dto.odometer_image_meta;
      }
    } catch {
      this.logger.warn('Failed to parse inspection geo metadata');
    }

    // 7. Transaction to persist customer, vehicle, and order
    const result = await this.prisma.$transaction(async (tx) => {
      // Create Customer
      const customer = await tx.dealer_customer.create({
        data: {
          dealer_id: dealer.id,
          customer_name: dto.customer_name,
          customer_number: dto.customer_number,
          alternative_number: dto.alternative_number ?? null,
          email_address: dto.email_address,
          building: dto.building ?? null,
          block: dto.block ?? null,
          road: dto.road ?? null,
          city: dto.city,
          state: dto.state,
          pincode: dto.pincode,
          gst_number: dto.gst_number ?? null,
        },
      });

      // Create Vehicle
      const vehicle = await tx.dealer_customer_vehicle.create({
        data: {
          dealer_customer_id: customer.id,
          vehicle_reg_number: dto.vehicle_reg_number.toUpperCase().trim(),
          vehicle_make: dto.vehicle_make,
          vehicle_model: dto.vehicle_model,
          vehicle_fuel_type: dto.vehicle_fuel_type,
          transmission_type: dto.transmission_type,
          registration_year: Number(dto.registration_year),
          chassis_number: dto.chassis_number.toUpperCase().trim(),
          current_odometer_reading: Number(dto.current_odometer_reading),
          car_segment: effectiveSegment,
          image_front: frontUrl,
          image_rear: rearUrl,
          image_left: leftUrl,
          image_right: rightUrl,
          vehicle_images_meta: vehicleMeta,
          odometer_image: odoUrl,
          odometer_image_meta: odoMeta,
          chassis_image: chassisUrl,
          rc_front_image: rcFrontUrl,
          rc_back_image: rcBackUrl,
          uploaded_by_dealer: uploadedByDealer,
        },
      });

      // Generate order number (DPKG + sequential padded string)
      const count = await tx.dealer_package_order.count();
      let orderNumber = `DPKG${String(count + 1).padStart(7, '0')}`;
      const existingOrder = await tx.dealer_package_order.findUnique({
        where: { order_number: orderNumber },
      });
      if (existingOrder) {
        const randomPart = Math.floor(1000 + Math.random() * 9000);
        orderNumber = `DPKG${String(count + 1).padStart(4, '0')}${randomPart}`;
      }

      // Generate Membership Formatted ID (MBR + sequential padded string)
      let formatedId = `MBR${String(count + 1).padStart(7, '0')}`;
      const existingMembership = await tx.dealer_package_order.findUnique({
        where: { formated_id: formatedId },
      });
      if (existingMembership) {
        const randomPart = Math.floor(1000 + Math.random() * 9000);
        formatedId = `MBR${String(count + 1).padStart(4, '0')}${randomPart}`;
      }

      // Calculate dealer payout
      const payoutPercentage = Number(dealer.payout_percentage || 0);
      const payoutAmount = Math.round(((amount * payoutPercentage) / 100) * 100) / 100;

      // Create Order
      const order = await tx.dealer_package_order.create({
        data: {
          formated_id: formatedId,
          order_number: orderNumber,
          dealer_id: dealer.id,
          dealer_customer_id: customer.id,
          vehicle_id: vehicle.id,
          package_plan_id: plan.id,
          plan_name: plan.name,
          car_segment: effectiveSegment,
          amount,
          payout_percentage: payoutPercentage,
          payout_amount: payoutAmount,
          plan_period_months: plan.plan_period_months,
          incidents_allowed: plan.incidents,
          incidents_used: 0,
          distance_km_allowed: plan.distance_km,
          hotel_accommodation_allowed: plan.hotel_accommodation,
          hotel_accommodation_used: 0,
          cab_service_allowed: plan.cab_service,
          cab_service_used: 0,
          start_date: startDate,
          expiry_date: expiryDate,
          status: DealerPackageStatus.PendingPayment,
          payment_status: PackagePaymentStatus.Pending,
        },
        include: {
          customer: true,
          vehicle: true,
        },
      });

      return { order, customer, vehicle };
    });

    // 8. Create Razorpay Order & payment transaction record (PDF is generated after payment succeeds)
    let rzpOrder;
    try {
      rzpOrder = await this.razorpayService.createOrderAsync({
        amountInr: amount,
        currency: 'INR',
        receipt: result.order.order_number,
        notes: {
          dealer_package_order_id: String(result.order.id),
          order_number: result.order.order_number,
          dealer_id: String(dealer.id),
        },
      });
    } catch (rzpErr) {
      // Clean up unpaid order if Razorpay order creation itself failed so dealer can retry cleanly
      try {
        await this.prisma.$transaction([
          this.prisma.dealer_package_order.delete({ where: { id: result.order.id } }),
          this.prisma.dealer_customer_vehicle.delete({ where: { id: result.vehicle.id } }),
          this.prisma.dealer_customer.delete({ where: { id: result.customer.id } }),
        ]);
      } catch (cleanupErr) {
        this.logger.error('Failed to rollback unpaid order after Razorpay error', cleanupErr);
      }
      throw rzpErr;
    }

    await this.prisma.dealer_package_payment.create({
      data: {
        dealer_package_order_id: result.order.id,
        dealer_id: dealer.id,
        gateway: 'razorpay',
        razorpay_order_id: rzpOrder.id,
        amount_paise: rzpOrder.amount,
        amount,
        currency: rzpOrder.currency,
        status: PaymentTransactionStatus.Created,
      },
    });

    return {
      ...result.order,
      razorpay: {
        keyId: this.razorpayService.getKeyId(),
        orderId: rzpOrder.id,
        amount: rzpOrder.amount,
        currency: rzpOrder.currency,
        name: 'Towchen',
        description: `${plan.name} (${effectiveSegment})`,
        prefill: {
          name: result.customer.customer_name,
          email: result.customer.email_address,
          contact: result.customer.customer_number,
        },
      },
    };
  }

  /**
   * Retries payment for an existing unpaid dealer package order without duplicating order/customer/vehicle.
   */
  async retryPaymentAsync(orderId: number, dealerId: number) {
    const order = await this.prisma.dealer_package_order.findUnique({
      where: { id: orderId },
      include: {
        customer: true,
        vehicle: true,
        payments: {
          orderBy: { id: 'desc' },
        },
      },
    });

    if (!order) {
      throw new NotFoundException(`Dealer package order #${orderId} not found.`);
    }
    if (order.dealer_id !== dealerId) {
      throw new ForbiddenException('You do not have permission to pay for this package order.');
    }
    if (order.payment_status === PackagePaymentStatus.Completed) {
      throw new BadRequestException('Payment for this package order is already completed.');
    }
    if (
      order.status === DealerPackageStatus.Cancelled ||
      order.status === DealerPackageStatus.Expired
    ) {
      throw new BadRequestException(`Cannot pay for an order with status '${order.status}'.`);
    }

    const expectedPaise = Math.round(Number(order.amount) * 100);
    const reusablePayment = order.payments.find(
      (p) =>
        p.status === PaymentTransactionStatus.Created && p.amount_paise === expectedPaise,
    );

    let rzpOrderId: string;
    let rzpAmount: number;
    let rzpCurrency: string;

    if (reusablePayment) {
      rzpOrderId = reusablePayment.razorpay_order_id;
      rzpAmount = reusablePayment.amount_paise;
      rzpCurrency = reusablePayment.currency;
    } else {
      const attempt = order.payments.length + 1;
      const rzpOrder = await this.razorpayService.createOrderAsync({
        amountInr: order.amount,
        currency: 'INR',
        receipt: `${order.order_number}_R${attempt}`,
        notes: {
          dealer_package_order_id: String(order.id),
          order_number: order.order_number,
          dealer_id: String(order.dealer_id),
        },
      });

      await this.prisma.dealer_package_payment.create({
        data: {
          dealer_package_order_id: order.id,
          dealer_id: order.dealer_id,
          gateway: 'razorpay',
          razorpay_order_id: rzpOrder.id,
          amount_paise: rzpOrder.amount,
          amount: order.amount,
          currency: rzpOrder.currency,
          status: PaymentTransactionStatus.Created,
        },
      });

      rzpOrderId = rzpOrder.id;
      rzpAmount = rzpOrder.amount;
      rzpCurrency = rzpOrder.currency;
    }

    return {
      ...order,
      razorpay: {
        keyId: this.razorpayService.getKeyId(),
        orderId: rzpOrderId,
        amount: rzpAmount,
        currency: rzpCurrency,
        name: 'Towchen',
        description: `${order.plan_name} (${order.car_segment})`,
        prefill: {
          name: order.customer.customer_name,
          email: order.customer.email_address,
          contact: order.customer.customer_number,
        },
      },
    };
  }

  /**
   * Generates a shareable public payment link for an unpaid dealer package order.
   */
  async generatePaymentLinkAsync(
    orderId: number,
    dealerId: number,
    clientOrigin?: string,
  ) {
    const order = await this.prisma.dealer_package_order.findUnique({
      where: { id: orderId },
      include: {
        customer: { select: { customer_name: true, customer_number: true } },
        vehicle: { select: { vehicle_reg_number: true, vehicle_make: true, vehicle_model: true } },
      },
    });

    if (!order) {
      throw new NotFoundException(`Dealer package order #${orderId} not found.`);
    }
    if (order.dealer_id !== dealerId) {
      throw new ForbiddenException('You do not have permission to share a payment link for this order.');
    }
    if (order.payment_status === PackagePaymentStatus.Completed) {
      throw new BadRequestException('Payment for this package order is already completed.');
    }
    if (
      order.status === DealerPackageStatus.Cancelled ||
      order.status === DealerPackageStatus.Expired
    ) {
      throw new BadRequestException(`Cannot generate payment link for an order with status '${order.status}'.`);
    }

    const { token, expiresAt } = this.razorpayService.createPaymentLinkToken({
      orderId: order.id,
      dealerId: order.dealer_id,
      expiresInHours: 48,
    });

    const frontendUrl = (clientOrigin || process.env.FRONTEND_URL || 'https://nextow.in').replace(/\/+$/, '');
    const paymentUrl = `${frontendUrl}/pay/${token}`;

    return {
      token,
      url: paymentUrl,
      expires_at: expiresAt,
      order_id: order.id,
      order_number: order.order_number,
      amount: order.amount,
      plan_name: order.plan_name,
      customer: order.customer,
      vehicle: order.vehicle,
    };
  }

  /**
   * Public endpoint helper: returns safe package & amount summary for a shareable payment link.
   */
  async getPublicPaymentDetailsAsync(token: string) {
    const { orderId, dealerId, exp } = this.razorpayService.verifyPaymentLinkToken(token);

    const order = await this.prisma.dealer_package_order.findFirst({
      where: { id: orderId, dealer_id: dealerId },
      select: {
        id: true,
        order_number: true,
        plan_name: true,
        car_segment: true,
        amount: true,
        plan_period_months: true,
        status: true,
        payment_status: true,
        package_pdf_url: true,
        created_at: true,
        dealer: {
          select: {
            name: true,
            formated_id: true,
          },
        },
        customer: {
          select: {
            customer_name: true,
            customer_number: true,
            email_address: true,
          },
        },
        vehicle: {
          select: {
            vehicle_reg_number: true,
            vehicle_make: true,
            vehicle_model: true,
          },
        },
      },
    });

    if (!order) {
      throw new NotFoundException('Package order for this payment link was not found.');
    }

    const alreadyPaid = order.payment_status === PackagePaymentStatus.Completed;
    const isUnavailable =
      order.status === DealerPackageStatus.Cancelled ||
      order.status === DealerPackageStatus.Expired;

    return {
      alreadyPaid,
      isUnavailable,
      expires_at: new Date(exp),
      order,
    };
  }

  /**
   * Public endpoint helper: creates or reuses a Razorpay order for a valid shareable payment link.
   */
  async initiatePublicPaymentAsync(token: string) {
    const { orderId, dealerId } = this.razorpayService.verifyPaymentLinkToken(token);
    return this.retryPaymentAsync(orderId, dealerId);
  }

  /**
   * Idempotently finalizes a dealer package order payment (used by both /verify and Razorpay webhook).
   */
  async finalizePaymentAsync(params: {
    razorpayOrderId: string;
    razorpayPaymentId: string;
    razorpaySignature?: string;
    paymentMethod?: string;
    webhookEventId?: string;
    rawWebhookPayload?: unknown;
    expectedDealerId?: number;
  }) {
    if (params.webhookEventId) {
      const existingEvent = await this.prisma.dealer_package_payment.findUnique({
        where: { webhook_event_id: params.webhookEventId },
        include: { package_order: { include: { customer: true, vehicle: true } } },
      });
      if (existingEvent) {
        return { order: existingEvent.package_order, alreadyProcessed: true };
      }
    }

    const paymentRecord = await this.prisma.dealer_package_payment.findUnique({
      where: { razorpay_order_id: params.razorpayOrderId },
      include: {
        package_order: {
          include: {
            customer: true,
            vehicle: true,
          },
        },
      },
    });

    if (!paymentRecord || !paymentRecord.package_order) {
      throw new NotFoundException(
        `Payment record for Razorpay order '${params.razorpayOrderId}' was not found.`,
      );
    }

    const order = paymentRecord.package_order;

    if (params.expectedDealerId && order.dealer_id !== params.expectedDealerId) {
      throw new ForbiddenException('You do not have permission to verify this payment.');
    }

    const vehicle = order.vehicle;
    const hasAllImages = Boolean(
      vehicle?.image_front &&
        vehicle?.image_rear &&
        vehicle?.image_left &&
        vehicle?.image_right &&
        vehicle?.odometer_image &&
        vehicle?.chassis_image,
    );
    const targetStatus = hasAllImages
      ? DealerPackageStatus.Active
      : DealerPackageStatus.PendingInspection;

    const { transitionedCount } = await this.prisma.$transaction(async (tx) => {
      const orderUpdate = await tx.dealer_package_order.updateMany({
        where: {
          id: order.id,
          payment_status: { not: PackagePaymentStatus.Completed },
        },
        data: {
          payment_status: PackagePaymentStatus.Completed,
          status: targetStatus,
        },
      });

      await tx.dealer_package_payment.updateMany({
        where: {
          id: paymentRecord.id,
          status: { not: PaymentTransactionStatus.Captured },
        },
        data: {
          status: PaymentTransactionStatus.Captured,
          razorpay_payment_id: params.razorpayPaymentId,
          ...(params.razorpaySignature ? { razorpay_signature: params.razorpaySignature } : {}),
          ...(params.paymentMethod ? { payment_method: params.paymentMethod } : {}),
          ...(params.webhookEventId ? { webhook_event_id: params.webhookEventId } : {}),
          ...(params.rawWebhookPayload !== undefined
            ? { raw_webhook_payload: params.rawWebhookPayload as Prisma.InputJsonValue }
            : {}),
          paid_at: new Date(),
        },
      });

      return { transitionedCount: orderUpdate.count };
    });

    // Generate PDF certificate once payment is Completed (or if missing)
    let finalOrder: any;
    if (transitionedCount === 1 || !order.package_pdf_url) {
      finalOrder = await this.generateAndSaveCertificatePdfAsync(order.id);
    } else {
      finalOrder = await this.prisma.dealer_package_order.findUnique({
        where: { id: order.id },
        include: { customer: true, vehicle: true },
      });
    }

    return {
      order: finalOrder,
      alreadyProcessed: transitionedCount === 0,
    };
  }

  /**
   * Marks a payment attempt as failed (from Razorpay webhook payment.failed).
   */
  async markPaymentFailedAsync(params: {
    razorpayOrderId: string;
    razorpayPaymentId?: string;
    failureCode?: string;
    failureDescription?: string;
    webhookEventId?: string;
    rawWebhookPayload?: unknown;
  }) {
    const paymentRecord = await this.prisma.dealer_package_payment.findUnique({
      where: { razorpay_order_id: params.razorpayOrderId },
    });

    if (!paymentRecord) {
      this.logger.warn(`Webhook payment.failed for unknown razorpay_order_id: ${params.razorpayOrderId}`);
      return { handled: false };
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.dealer_package_payment.updateMany({
        where: {
          id: paymentRecord.id,
          status: { not: PaymentTransactionStatus.Captured },
        },
        data: {
          status: PaymentTransactionStatus.Failed,
          ...(params.razorpayPaymentId ? { razorpay_payment_id: params.razorpayPaymentId } : {}),
          ...(params.failureCode ? { failure_code: params.failureCode } : {}),
          ...(params.failureDescription ? { failure_description: params.failureDescription } : {}),
          ...(params.webhookEventId ? { webhook_event_id: params.webhookEventId } : {}),
          ...(params.rawWebhookPayload !== undefined
            ? { raw_webhook_payload: params.rawWebhookPayload as Prisma.InputJsonValue }
            : {}),
        },
      });

      await tx.dealer_package_order.updateMany({
        where: {
          id: paymentRecord.dealer_package_order_id,
          payment_status: { not: PackagePaymentStatus.Completed },
        },
        data: {
          payment_status: PackagePaymentStatus.Failed,
        },
      });
    });

    return { handled: true };
  }

  /**
   * Marks a payment & order as refunded (from Razorpay webhook refund.processed).
   */
  async markPaymentRefundedAsync(params: {
    razorpayPaymentId: string;
    webhookEventId?: string;
    rawWebhookPayload?: unknown;
  }) {
    const paymentRecord = await this.prisma.dealer_package_payment.findUnique({
      where: { razorpay_payment_id: params.razorpayPaymentId },
    });

    if (!paymentRecord) {
      this.logger.warn(`Webhook refund.processed for unknown payment_id: ${params.razorpayPaymentId}`);
      return { handled: false };
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.dealer_package_payment.update({
        where: { id: paymentRecord.id },
        data: {
          status: PaymentTransactionStatus.Refunded,
          ...(params.webhookEventId ? { webhook_event_id: params.webhookEventId } : {}),
          ...(params.rawWebhookPayload !== undefined
            ? { raw_webhook_payload: params.rawWebhookPayload as Prisma.InputJsonValue }
            : {}),
        },
      });

      await tx.dealer_package_order.update({
        where: { id: paymentRecord.dealer_package_order_id },
        data: {
          payment_status: PackagePaymentStatus.Refunded,
          status: DealerPackageStatus.Cancelled,
        },
      });
    });

    return { handled: true };
  }

  /**
   * Generates and uploads the Package Certificate PDF for an order and persists package_pdf_url.
   */
  private async generateAndSaveCertificatePdfAsync(orderId: number) {
    const order = await this.prisma.dealer_package_order.findUnique({
      where: { id: orderId },
      include: {
        dealer: true,
        customer: true,
        vehicle: true,
        package_plan: true,
      },
    });

    if (!order) {
      throw new NotFoundException(`Dealer package order #${orderId} not found.`);
    }

    try {
      const fullAddress = [
        order.customer.building,
        order.customer.block,
        order.customer.road,
        order.customer.city,
        order.customer.state,
        order.customer.pincode,
      ]
        .filter(Boolean)
        .join(', ');

      const pdfBuffer = await this.pdfService.generateCertificatePdfAsync({
        orderNumber: order.order_number,
        planName: order.plan_name,
        carSegment: order.car_segment,
        amount: order.amount,
        planPeriodMonths: order.plan_period_months,
        incidentsAllowed: order.incidents_allowed,
        distanceKmAllowed: order.distance_km_allowed,
        hotelAccommodationAllowed: order.hotel_accommodation_allowed,
        cabServiceAllowed: order.cab_service_allowed,
        startDate: order.start_date,
        expiryDate: order.expiry_date,
        paymentStatus: order.payment_status,
        status: order.status,
        dealer: {
          formatedId: order.dealer.formated_id,
          name: order.dealer.name,
          number: order.dealer.number,
          email: order.dealer.email,
          residentialAddress: order.dealer.residential_address,
        },
        customer: {
          customerName: order.customer.customer_name,
          customerNumber: order.customer.customer_number,
          alternativeNumber: order.customer.alternative_number,
          emailAddress: order.customer.email_address,
          residentialAddress: fullAddress,
          gstNumber: order.customer.gst_number,
        },
        vehicle: {
          regNumber: order.vehicle.vehicle_reg_number,
          make: order.vehicle.vehicle_make,
          model: order.vehicle.vehicle_model,
          fuelType: order.vehicle.vehicle_fuel_type,
          transmissionType: order.vehicle.transmission_type,
          registrationYear: order.vehicle.registration_year,
          chassisNumber: order.vehicle.chassis_number,
          odometerReading: order.vehicle.current_odometer_reading,
          carSegment: order.vehicle.car_segment,
          images: {
            front: order.vehicle.image_front,
            rear: order.vehicle.image_rear,
            left: order.vehicle.image_left,
            right: order.vehicle.image_right,
            odometer: order.vehicle.odometer_image,
            chassis: order.vehicle.chassis_image,
            rcFront: order.vehicle.rc_front_image,
            rcBack: order.vehicle.rc_back_image,
          },
        },
      });

      const uploadedPdf = await this.storageService.uploadFileAsync({
        buffer: pdfBuffer,
        originalName: `${order.order_number}.pdf`,
        mimeType: 'application/pdf',
        size: pdfBuffer.length,
        folderPath: 'dealer/package_certificates',
      });

      return await this.prisma.dealer_package_order.update({
        where: { id: order.id },
        data: { package_pdf_url: uploadedPdf.url },
        include: {
          customer: true,
          vehicle: true,
        },
      });
    } catch (pdfErr) {
      this.logger.error('Failed to generate or upload PDF certificate', pdfErr);
      return order;
    }
  }

  /**
   * Computes whether a package order is eligible for dealer payout.
   */
  private isPackagePayoutAvailable(order: {
    status: DealerPackageStatus;
    payment_status: PackagePaymentStatus;
    payout_status: DealerPayoutStatus;
    payout_amount: number;
  }): boolean {
    return (
      order.status === DealerPackageStatus.Active &&
      order.payment_status === PackagePaymentStatus.Completed &&
      order.payout_status === DealerPayoutStatus.Unpaid &&
      Number(order.payout_amount) > 0
    );
  }

  /**
   * Aggregated wallet & dashboard KPI summary for the logged-in dealer
   */
  async getDealerSummaryAsync(dealerId: number) {
    const startOfMonth = new Date();
    startOfMonth.setDate(1);
    startOfMonth.setHours(0, 0, 0, 0);

    const [
      totalPackages,
      activePackages,
      pendingInspectionCount,
      availableAgg,
      pendingAgg,
      paidAgg,
      monthAgg,
    ] = await Promise.all([
      this.prisma.dealer_package_order.count({
        where: { dealer_id: dealerId },
      }),
      this.prisma.dealer_package_order.count({
        where: { dealer_id: dealerId, status: DealerPackageStatus.Active },
      }),
      this.prisma.dealer_package_order.count({
        where: {
          dealer_id: dealerId,
          status: DealerPackageStatus.PendingInspection,
        },
      }),
      this.prisma.dealer_package_order.aggregate({
        where: {
          dealer_id: dealerId,
          status: DealerPackageStatus.Active,
          payment_status: PackagePaymentStatus.Completed,
          payout_status: DealerPayoutStatus.Unpaid,
          payout_amount: { gt: 0 },
        },
        _sum: { payout_amount: true },
        _count: { id: true },
      }),
      this.prisma.dealer_package_order.aggregate({
        where: {
          dealer_id: dealerId,
          payout_status: DealerPayoutStatus.PayoutPending,
        },
        _sum: { payout_amount: true },
        _count: { id: true },
      }),
      this.prisma.dealer_package_order.aggregate({
        where: {
          dealer_id: dealerId,
          payout_status: DealerPayoutStatus.Paid,
        },
        _sum: { payout_amount: true },
        _count: { id: true },
      }),
      this.prisma.dealer_package_order.aggregate({
        where: {
          dealer_id: dealerId,
          status: DealerPackageStatus.Active,
          payment_status: PackagePaymentStatus.Completed,
          created_at: { gte: startOfMonth },
        },
        _sum: { payout_amount: true },
      }),
    ]);

    const availableBalance = Number(
      (Number(availableAgg._sum.payout_amount) || 0).toFixed(2),
    );
    const pendingPayouts = Number(
      (Number(pendingAgg._sum.payout_amount) || 0).toFixed(2),
    );
    const totalWithdrawn = Number(
      (Number(paidAgg._sum.payout_amount) || 0).toFixed(2),
    );
    const lifetimeEarned = Number(
      (availableBalance + pendingPayouts + totalWithdrawn).toFixed(2),
    );
    const thisMonthCommissions = Number(
      (Number(monthAgg._sum.payout_amount) || 0).toFixed(2),
    );

    return {
      totalPackages,
      activePackages,
      pendingInspectionCount,
      availableBalance,
      availableCount: availableAgg._count.id,
      pendingPayouts,
      pendingCount: pendingAgg._count.id,
      totalWithdrawn,
      paidCount: paidAgg._count.id,
      lifetimeEarned,
      thisMonthCommissions,
    };
  }

  /**
   * Retrieves paginated packages for the logged-in dealer
   */
  async findAllByDealerAsync(dealerId: number, query: DealerPackageOrderQueryDto) {
    const page = Number(query.page) || 1;
    const limit = Number(query.limit) || 10;
    const skip = (page - 1) * limit;

    const where: Prisma.dealer_package_orderWhereInput = {
      dealer_id: dealerId,
    };

    if (query.status) where.status = query.status;
    if (query.payment_status) where.payment_status = query.payment_status;
    if (query.payout_status) where.payout_status = query.payout_status;

    if (query.search?.trim()) {
      const term = query.search.trim();
      where.OR = [
        { order_number: { contains: term, mode: 'insensitive' } },
        { customer: { customer_name: { contains: term, mode: 'insensitive' } } },
        { customer: { customer_number: { contains: term, mode: 'insensitive' } } },
        { vehicle: { vehicle_reg_number: { contains: term, mode: 'insensitive' } } },
      ];
    }

    const [total, items] = await Promise.all([
      this.prisma.dealer_package_order.count({ where }),
      this.prisma.dealer_package_order.findMany({
        where,
        skip,
        take: limit,
        orderBy: { id: 'desc' },
        include: {
          customer: true,
          vehicle: true,
        },
      }),
    ]);

    return {
      items: items.map((item) => ({
        ...item,
        isPayoutAvailable: this.isPackagePayoutAvailable(item),
      })),
      pagination: {
        page,
        limit,
        total,
        total_pages: Math.ceil(total / limit) || 1,
      },
    };
  }

  /**
   * Retrieves single package details for dealer or admin
   */
  async findOneAsync(id: number, dealerId?: number) {
    const order = await this.prisma.dealer_package_order.findUnique({
      where: { id },
      include: {
        customer: true,
        vehicle: true,
        dealer: {
          select: {
            id: true,
            formated_id: true,
            name: true,
            number: true,
            email: true,
            payout_percentage: true,
          },
        },
      },
    });

    if (!order) {
      throw new NotFoundException(`Dealer package order with ID ${id} not found.`);
    }

    if (dealerId && order.dealer_id !== dealerId) {
      throw new ForbiddenException('Access denied to this package order.');
    }

    return {
      ...order,
      isPayoutAvailable: this.isPackagePayoutAvailable(order),
    };
  }

  /**
   * Retrieves all packages across all dealers (Admin view)
   */
  async findAllAdminAsync(query: DealerPackageOrderQueryDto) {
    const page = Number(query.page) || 1;
    const limit = Number(query.limit) || 10;
    const skip = (page - 1) * limit;

    const where: Prisma.dealer_package_orderWhereInput = {};

    if (query.status) where.status = query.status;
    if (query.payment_status) where.payment_status = query.payment_status;
    if (query.payout_status) where.payout_status = query.payout_status;

    if (query.search?.trim()) {
      const term = query.search.trim();
      where.OR = [
        { order_number: { contains: term, mode: 'insensitive' } },
        { customer: { customer_name: { contains: term, mode: 'insensitive' } } },
        { customer: { customer_number: { contains: term, mode: 'insensitive' } } },
        { vehicle: { vehicle_reg_number: { contains: term, mode: 'insensitive' } } },
        { dealer: { name: { contains: term, mode: 'insensitive' } } },
        { dealer: { formated_id: { contains: term, mode: 'insensitive' } } },
      ];
    }

    const [total, items] = await Promise.all([
      this.prisma.dealer_package_order.count({ where }),
      this.prisma.dealer_package_order.findMany({
        where,
        skip,
        take: limit,
        orderBy: { id: 'desc' },
        include: {
          customer: true,
          vehicle: true,
          dealer: {
            select: {
              id: true,
              formated_id: true,
              name: true,
              number: true,
              email: true,
            },
          },
        },
      }),
    ]);

    return {
      items: items.map((item) => ({
        ...item,
        isPayoutAvailable: this.isPackagePayoutAvailable(item),
      })),
      pagination: {
        page,
        limit,
        total,
        total_pages: Math.ceil(total / limit) || 1,
      },
    };
  }

  /**
   * Admin manual update of package usage (hotel stays, cab rides, incidents, notes)
   */
  async updateUsageAsync(id: number, dto: UpdatePackageUsageDto) {
    const order = await this.prisma.dealer_package_order.findUnique({
      where: { id },
    });
    if (!order) {
      throw new NotFoundException(`Dealer package order with ID ${id} not found.`);
    }

    const updateData: Prisma.dealer_package_orderUpdateInput = {};

    if (dto.incidents_used !== undefined) updateData.incidents_used = dto.incidents_used;
    if (dto.hotel_accommodation_used !== undefined) {
      updateData.hotel_accommodation_used = dto.hotel_accommodation_used;
    }
    if (dto.cab_service_used !== undefined) updateData.cab_service_used = dto.cab_service_used;
    if (dto.admin_notes !== undefined) updateData.admin_notes = dto.admin_notes;
    if (dto.status !== undefined) updateData.status = dto.status;
    if (dto.payment_status !== undefined) updateData.payment_status = dto.payment_status;

    const updated = await this.prisma.dealer_package_order.update({
      where: { id },
      data: updateData,
      include: {
        customer: true,
        vehicle: true,
      },
    });

    return updated;
  }

  /**
   * Retrieves active customer package contracts under a specific dealer
   */
  async findContractsByDealerAsync(dealerId: number) {
    const packages = await this.prisma.dealer_package_order.findMany({
      where: {
        dealer_id: dealerId,
        status: 'Active',
      },
      orderBy: { id: 'desc' },
      include: {
        customer: {
          select: {
            id: true,
            customer_name: true,
            customer_number: true,
            alternative_number: true,
          },
        },
        vehicle: {
          select: {
            id: true,
            vehicle_reg_number: true,
            vehicle_make: true,
            vehicle_model: true,
            variant: true,
            vehicle_fuel_type: true,
            body_type: true,
            chassis_number: true,
          },
        },
      },
    });

    const now = new Date();

    return packages.map((pkg) => {
      const isExpired = now > new Date(pkg.expiry_date);
      const isExhausted = pkg.incidents_used >= pkg.incidents_allowed;
      const isActive = pkg.status === 'Active';
      const canCreateOrder = isActive && !isExpired && !isExhausted;

      const availableService = Math.max(0, pkg.incidents_allowed - pkg.incidents_used);
      const availableCab = Math.max(0, pkg.cab_service_allowed - pkg.cab_service_used);
      const availableHotel = Math.max(0, pkg.hotel_accommodation_allowed - pkg.hotel_accommodation_used);

      return {
        id: pkg.id,
        tp_membership_id: pkg.id,
        package_order_id: pkg.id,
        formated_id: pkg.formated_id || pkg.order_number,
        membership_id: pkg.id,
        membership_code: pkg.formated_id || pkg.order_number,
        order_number: pkg.order_number,
        client_id: pkg.dealer_id,
        dealer_id: pkg.dealer_id,
        customer_id: pkg.customer?.id,
        customer: pkg.customer?.customer_name,
        customer_name: pkg.customer?.customer_name,
        customer_number: pkg.customer?.customer_number,
        customer_alternate_number: pkg.customer?.alternative_number,
        vehicle_id: pkg.vehicle?.id,
        vehicle_reg_number: pkg.vehicle?.vehicle_reg_number,
        vehicle_registration_number: pkg.vehicle?.vehicle_reg_number,
        vehicle_name: `${pkg.vehicle?.vehicle_make || ''} ${pkg.vehicle?.vehicle_model || ''}`.trim(),
        vehicle_make: pkg.vehicle?.vehicle_make,
        vehicle_model: pkg.vehicle?.vehicle_model,
        vehicle_variant: pkg.vehicle?.variant,
        vehicle_fuel_type: pkg.vehicle?.vehicle_fuel_type,
        vehicle_body_type: pkg.vehicle?.body_type,
        vehicle_chassis_number: pkg.vehicle?.chassis_number,
        plan_name: pkg.plan_name,

        // Service Incidents
        available_incidents: availableService,
        incidents_remaining: availableService,
        available_service_incidents: availableService,
        incidents_allowed: pkg.incidents_allowed,
        incidents_used: pkg.incidents_used,

        // Cab Incidents
        cab_service_allowed: pkg.cab_service_allowed,
        cab_service_used: pkg.cab_service_used,
        available_cab_incidents: availableCab,
        cab_remaining: availableCab,

        // Hotel Accommodation Incidents
        hotel_accommodation_allowed: pkg.hotel_accommodation_allowed,
        hotel_accommodation_used: pkg.hotel_accommodation_used,
        available_hotel_incidents: availableHotel,
        available_hotel_accomodation_incidents: availableHotel,
        available_hotel_accommodation_incidents: availableHotel,
        hotel_remaining: availableHotel,

        can_create_order: canCreateOrder,
        cannot_create_reason: !isActive
          ? `Package is ${pkg.status}`
          : isExpired
            ? `Package expired on ${pkg.expiry_date.toISOString().split('T')[0]}`
            : isExhausted
              ? `All ${pkg.incidents_allowed} package incidents have been used`
              : null,
        status: pkg.status,
        expiry_date: pkg.expiry_date,
      };
    });
  }

  /**
   * Retrieves complete prefill information (customer, vehicle, membership, locations)
   * for an admin creating a new order against a package contract.
   * Returns can_create_order: false with reasons if exhausted/expired so the UI can populate fields and disable submit.
   */
  async getPrefillDetailsAsync(packageOrderId: number) {
    const pkg = await this.prisma.dealer_package_order.findUnique({
      where: { id: packageOrderId },
      include: {
        customer: true,
        vehicle: true,
        dealer: {
          select: {
            id: true,
            name: true,
            formated_id: true,
            number: true,
            email: true,
          },
        },
      },
    });

    if (!pkg) {
      throw new NotFoundException(`Package order #${packageOrderId} not found.`);
    }

    // ─── can_create_order Validations ─────────────────────────────────────────
    const now = new Date();
    const isExpired = now > new Date(pkg.expiry_date);
    const isExhausted = pkg.incidents_used >= pkg.incidents_allowed;
    const isActive = pkg.status === 'Active';
    const canCreateOrder = isActive && !isExpired && !isExhausted;

    let cannotCreateReason: string | null = null;
    if (!isActive) {
      cannotCreateReason = `Package #${pkg.id} status is '${pkg.status}'. Only Active packages can be serviced.`;
    } else if (isExpired) {
      cannotCreateReason = `Package #${pkg.id} expired on ${pkg.expiry_date.toISOString().split('T')[0]}.`;
    } else if (isExhausted) {
      cannotCreateReason = `All ${pkg.incidents_allowed} package service incidents have already been used for Membership #${pkg.formated_id || pkg.order_number}.`;
    }

    const availableService = Math.max(0, pkg.incidents_allowed - pkg.incidents_used);
    const availableCab = Math.max(0, pkg.cab_service_allowed - pkg.cab_service_used);
    const availableHotel = Math.max(0, pkg.hotel_accommodation_allowed - pkg.hotel_accommodation_used);

    const packageData = {
      id: pkg.id,
      tp_membership_id: pkg.id,
      package_order_id: pkg.id,
      membership_id: pkg.id,
      membership_code: pkg.formated_id || pkg.order_number,
      formated_id: pkg.formated_id || pkg.order_number,
      order_number: pkg.order_number,
      plan_name: pkg.plan_name,
      car_segment: pkg.car_segment,
      start_date: pkg.start_date,
      expiry_date: pkg.expiry_date,
      status: pkg.status,

      // Service Incidents
      incidents_allowed: pkg.incidents_allowed,
      incidents_used: pkg.incidents_used,
      incidents_remaining: availableService,
      available_incidents: availableService,
      available_service_incidents: availableService,

      // Cab Incidents
      cab_service_allowed: pkg.cab_service_allowed,
      cab_service_used: pkg.cab_service_used,
      available_cab_incidents: availableCab,
      cab_remaining: availableCab,

      // Hotel Accommodation Incidents
      hotel_accommodation_allowed: pkg.hotel_accommodation_allowed,
      hotel_accommodation_used: pkg.hotel_accommodation_used,
      available_hotel_incidents: availableHotel,
      available_hotel_accomodation_incidents: availableHotel,
      available_hotel_accommodation_incidents: availableHotel,
      hotel_remaining: availableHotel,

      can_create_order: canCreateOrder,
      cannot_create_reason: cannotCreateReason,
    };

    return {
      client_id: pkg.dealer?.id,
      dealer_id: pkg.dealer?.id,
      tp_membership_id: pkg.id,
      membership_id: pkg.id,
      formated_id: pkg.formated_id || pkg.order_number,
      customer: {
        id: pkg.customer?.id,
        customer_id: pkg.customer?.id,
        name: pkg.customer?.customer_name,
        customer: pkg.customer?.customer_name,
        customer_name: pkg.customer?.customer_name,
        number: pkg.customer?.customer_number,
        customer_number: pkg.customer?.customer_number,
        alternate_number: pkg.customer?.alternative_number,
        customer_alternate_number: pkg.customer?.alternative_number,
        email_address: pkg.customer?.email_address,
        building: pkg.customer?.building,
        block: pkg.customer?.block,
        road: pkg.customer?.road,
        city: pkg.customer?.city,
        state: pkg.customer?.state,
        pincode: pkg.customer?.pincode,
        gst_number: pkg.customer?.gst_number,
      },
      customer_name: pkg.customer?.customer_name,
      customer_number: pkg.customer?.customer_number,
      customer_alternate_number: pkg.customer?.alternative_number,
      vehicle_id: pkg.vehicle?.id,
      vehicle_make: pkg.vehicle?.vehicle_make,
      vehicle_model: pkg.vehicle?.vehicle_model,
      vehicle_variant: pkg.vehicle?.variant,
      vehicle_fuel_type: pkg.vehicle?.vehicle_fuel_type,
      vehicle_body_type: pkg.vehicle?.body_type,
      vehicle_registration_number: pkg.vehicle?.vehicle_reg_number,
      vehicle_reg_number: pkg.vehicle?.vehicle_reg_number,
      vehicle_chassis_number: pkg.vehicle?.chassis_number,
      vehicle_current_status: 'AtHouse',
      dealer: {
        id: pkg.dealer?.id,
        client_id: pkg.dealer?.id,
        name: pkg.dealer?.name,
        formated_id: pkg.dealer?.formated_id,
        number: pkg.dealer?.number,
        email: pkg.dealer?.email,
      },
      package: packageData,
      contract: packageData, // backwards-compatible alias
      vehicle: {
        id: pkg.vehicle?.id,
        vehicle_id: pkg.vehicle?.id,
        make: pkg.vehicle?.vehicle_make,
        vehicle_make: pkg.vehicle?.vehicle_make,
        model: pkg.vehicle?.vehicle_model,
        vehicle_model: pkg.vehicle?.vehicle_model,
        variant: pkg.vehicle?.variant,
        vehicle_variant: pkg.vehicle?.variant,
        fuel_type: pkg.vehicle?.vehicle_fuel_type,
        vehicle_fuel_type: pkg.vehicle?.vehicle_fuel_type,
        body_type: pkg.vehicle?.body_type,
        vehicle_body_type: pkg.vehicle?.body_type,
        reg_number: pkg.vehicle?.vehicle_reg_number,
        vehicle_reg_number: pkg.vehicle?.vehicle_reg_number,
        vehicle_registration_number: pkg.vehicle?.vehicle_reg_number,
        chassis_number: pkg.vehicle?.chassis_number,
        vehicle_chassis_number: pkg.vehicle?.chassis_number,
        current_status: 'AtHouse',
        vehicle_current_status: 'AtHouse',
        car_segment: pkg.vehicle?.car_segment,
        registration_year: pkg.vehicle?.registration_year,
        transmission_type: pkg.vehicle?.transmission_type,
      },
      // Convenience read-only counts at root level matching UI
      available_service_incidents: availableService,
      available_cab_incidents: availableCab,
      available_hotel_incidents: availableHotel,
      available_hotel_accomodation_incidents: availableHotel,
      available_hotel_accommodation_incidents: availableHotel,
    };
  }

  /**
   * Uploads inspection images for an existing package order (by Dealer or Customer), activating coverage
   */
  async uploadInspectionImagesAsync(
    orderId: number,
    dto: UploadInspectionDto,
    files: Partial<InspectionFiles>,
    dealerId?: number,
  ) {
    const requiredFiles: (keyof InspectionFiles)[] = [
      'image_front',
      'image_rear',
      'image_left',
      'image_right',
      'odometer_image',
      'chassis_image',
    ];

    for (const field of requiredFiles) {
      if (!files[field]) {
        throw new BadRequestException(`Inspection file '${field}' is required to activate coverage.`);
      }
    }

    const order = await this.prisma.dealer_package_order.findUnique({
      where: { id: orderId },
      include: {
        dealer: true,
        customer: true,
        vehicle: true,
        package_plan: true,
      },
    });

    if (!order) {
      throw new NotFoundException(`Dealer package order #${orderId} was not found.`);
    }

    if (dealerId && order.dealer_id !== dealerId) {
      throw new ForbiddenException('You do not have permission to update this package order.');
    }

    if (
      order.status === DealerPackageStatus.PendingPayment ||
      order.payment_status === PackagePaymentStatus.Pending ||
      order.payment_status === PackagePaymentStatus.Failed
    ) {
      throw new BadRequestException(
        'Package payment must be completed before uploading inspection photos.',
      );
    }

    const uploadFile = async (file: Express.Multer.File | undefined, tag: string) => {
      if (!file) return null;
      const result = await this.storageService.uploadFileAsync({
        buffer: file.buffer,
        originalName: `${tag}_${Date.now()}_${file.originalname}`,
        mimeType: file.mimetype,
        size: file.size,
        folderPath: 'dealer/inspections',
      });
      return result.url;
    };

    const [
      frontUrl,
      rearUrl,
      leftUrl,
      rightUrl,
      odoUrl,
      chassisUrl,
      rcFrontUrl,
      rcBackUrl,
    ] = await Promise.all([
      uploadFile(files.image_front, 'front'),
      uploadFile(files.image_rear, 'rear'),
      uploadFile(files.image_left, 'left'),
      uploadFile(files.image_right, 'right'),
      uploadFile(files.odometer_image, 'odo'),
      uploadFile(files.chassis_image, 'chassis'),
      uploadFile(files.rc_front_image, 'rc_front'),
      uploadFile(files.rc_back_image, 'rc_back'),
    ]);

    let vehicleMeta: any = null;
    let odoMeta: any = null;
    try {
      if (dto.vehicle_images_meta) {
        vehicleMeta = typeof dto.vehicle_images_meta === 'string'
          ? JSON.parse(dto.vehicle_images_meta)
          : dto.vehicle_images_meta;
      }
      if (dto.odometer_image_meta) {
        odoMeta = typeof dto.odometer_image_meta === 'string'
          ? JSON.parse(dto.odometer_image_meta)
          : dto.odometer_image_meta;
      }
    } catch {
      this.logger.warn('Failed to parse inspection geo metadata');
    }

    const uploadedByDealer = dto.uploaded_by_dealer !== undefined
      ? Boolean(dto.uploaded_by_dealer)
      : (dealerId !== undefined ? true : false);

    // Update vehicle and order in transaction
    const updatedOrder = await this.prisma.$transaction(async (tx) => {
      await tx.dealer_customer_vehicle.update({
        where: { id: order.vehicle_id },
        data: {
          image_front: frontUrl,
          image_rear: rearUrl,
          image_left: leftUrl,
          image_right: rightUrl,
          vehicle_images_meta: vehicleMeta,
          odometer_image: odoUrl,
          odometer_image_meta: odoMeta,
          chassis_image: chassisUrl,
          ...(rcFrontUrl ? { rc_front_image: rcFrontUrl } : {}),
          ...(rcBackUrl ? { rc_back_image: rcBackUrl } : {}),
          uploaded_by_dealer: uploadedByDealer,
        },
      });

      return tx.dealer_package_order.update({
        where: { id: orderId },
        data: {
          status: DealerPackageStatus.Active,
        },
        include: {
          customer: true,
          vehicle: true,
          package_plan: true,
          dealer: true,
        },
      });
    });

    // Generate or regenerate certificate PDF with Active status
    try {
      const fullAddress = [
        updatedOrder.customer.building,
        updatedOrder.customer.block,
        updatedOrder.customer.road,
        updatedOrder.customer.city,
        updatedOrder.customer.state,
        updatedOrder.customer.pincode,
      ]
        .filter(Boolean)
        .join(', ');

      const pdfBuffer = await this.pdfService.generateCertificatePdfAsync({
        orderNumber: updatedOrder.order_number,
        planName: updatedOrder.plan_name,
        carSegment: updatedOrder.car_segment,
        amount: updatedOrder.amount,
        planPeriodMonths: updatedOrder.plan_period_months,
        incidentsAllowed: updatedOrder.incidents_allowed,
        distanceKmAllowed: updatedOrder.distance_km_allowed,
        hotelAccommodationAllowed: updatedOrder.hotel_accommodation_allowed,
        cabServiceAllowed: updatedOrder.cab_service_allowed,
        startDate: updatedOrder.start_date,
        expiryDate: updatedOrder.expiry_date,
        paymentStatus: updatedOrder.payment_status,
        status: updatedOrder.status,
        dealer: {
          formatedId: updatedOrder.dealer.formated_id,
          name: updatedOrder.dealer.name,
          number: updatedOrder.dealer.number,
          email: updatedOrder.dealer.email,
          residentialAddress: updatedOrder.dealer.residential_address,
        },
        customer: {
          customerName: updatedOrder.customer.customer_name,
          customerNumber: updatedOrder.customer.customer_number,
          alternativeNumber: updatedOrder.customer.alternative_number,
          emailAddress: updatedOrder.customer.email_address,
          residentialAddress: fullAddress,
          gstNumber: updatedOrder.customer.gst_number,
        },
        vehicle: {
          regNumber: updatedOrder.vehicle.vehicle_reg_number,
          make: updatedOrder.vehicle.vehicle_make,
          model: updatedOrder.vehicle.vehicle_model,
          fuelType: updatedOrder.vehicle.vehicle_fuel_type,
          transmissionType: updatedOrder.vehicle.transmission_type,
          registrationYear: updatedOrder.vehicle.registration_year,
          chassisNumber: updatedOrder.vehicle.chassis_number,
          odometerReading: updatedOrder.vehicle.current_odometer_reading,
          carSegment: updatedOrder.vehicle.car_segment,
          images: {
            front: updatedOrder.vehicle.image_front,
            rear: updatedOrder.vehicle.image_rear,
            left: updatedOrder.vehicle.image_left,
            right: updatedOrder.vehicle.image_right,
            odometer: updatedOrder.vehicle.odometer_image,
            chassis: updatedOrder.vehicle.chassis_image,
            rcFront: updatedOrder.vehicle.rc_front_image,
            rcBack: updatedOrder.vehicle.rc_back_image,
          },
        },
      });

      const uploadedPdf = await this.storageService.uploadFileAsync({
        buffer: pdfBuffer,
        originalName: `${updatedOrder.order_number}_certificate.pdf`,
        mimeType: 'application/pdf',
        size: pdfBuffer.length,
        folderPath: 'dealer/certificates',
      });

      return await this.prisma.dealer_package_order.update({
        where: { id: orderId },
        data: { package_pdf_url: uploadedPdf.url },
        include: {
          customer: true,
          vehicle: true,
        },
      });
    } catch (pdfErr) {
      this.logger.error('Failed to generate PDF after inspection upload', pdfErr);
      return updatedOrder;
    }
  }


  /**
   * Generates a new secure encrypted customer inspection link and saves it in dealer_package_inspection_link table.
   * Automatically expires/revokes any previous unsubmitted links for this order.
   */
  async createInspectionLinkAsync(orderId: number, dealerId?: number, clientOrigin?: string) {
    const order = await this.prisma.dealer_package_order.findFirst({
      where: {
        id: orderId,
        ...(dealerId ? { dealer_id: dealerId } : {}),
      },
      include: {
        customer: true,
        vehicle: true,
      },
    });

    if (!order) {
      throw new NotFoundException('Dealer package order not found.');
    }

    if (
      order.status === DealerPackageStatus.PendingPayment ||
      order.payment_status === PackagePaymentStatus.Pending ||
      order.payment_status === PackagePaymentStatus.Failed
    ) {
      throw new BadRequestException(
        'Package payment must be completed before generating a customer inspection link.',
      );
    }

    // Expire/revoke any previous unsubmitted links for this package order
    await (this.prisma as any).dealer_package_inspection_link.updateMany({
      where: {
        package_order_id: order.id,
        is_submitted: false,
        is_revoked: false,
      },
      data: {
        is_revoked: true,
        revoked_at: new Date(),
      },
    });

    // Short, secure URL-safe token (insp_ + 20 hex chars = 25 chars total)
    const token = `insp_${crypto.randomBytes(10).toString('hex')}`;
    const expiresAt = new Date(Date.now() + 48 * 60 * 60 * 1000); // 48 hours validity

    const newLink = await (this.prisma as any).dealer_package_inspection_link.create({
      data: {
        token,
        package_order_id: order.id,
        dealer_id: order.dealer_id,
        expires_at: expiresAt,
        is_submitted: false,
        is_revoked: false,
      },
    });

    const frontendUrl = clientOrigin || process.env.FRONTEND_URL || 'https://nextow.in';
    const inspectUrl = `${frontendUrl}/inspect/${newLink.token}`;

    return {
      id: newLink.id,
      token: newLink.token,
      url: inspectUrl,
      order_id: order.id,
      order_number: order.order_number,
      customer_name: order.customer?.customer_name,
      customer_phone: order.customer?.customer_number,
      expires_at: newLink.expires_at,
      is_submitted: newLink.is_submitted,
      is_revoked: newLink.is_revoked,
      is_active: true,
      remaining_label: '2 days remain',
      created_at: newLink.created_at,
    };
  }

  /**
   * Closes / revokes an inspection link immediately so it can no longer be accessed
   */
  async closeInspectionLinkAsync(orderId: number, linkId: number, dealerId?: number) {
    const order = await this.prisma.dealer_package_order.findFirst({
      where: {
        id: orderId,
        ...(dealerId ? { dealer_id: dealerId } : {}),
      },
    });

    if (!order) {
      throw new NotFoundException('Dealer package order not found.');
    }

    if (
      order.status === DealerPackageStatus.PendingPayment ||
      order.payment_status === PackagePaymentStatus.Pending ||
      order.payment_status === PackagePaymentStatus.Failed
    ) {
      throw new BadRequestException(
        'Package payment must be completed before generating a customer inspection link.',
      );
    }

    const link = await (this.prisma as any).dealer_package_inspection_link.findFirst({
      where: {
        id: linkId,
        package_order_id: order.id,
      },
    });

    if (!link) {
      throw new NotFoundException('Inspection link not found.');
    }

    const updated = await (this.prisma as any).dealer_package_inspection_link.update({
      where: { id: link.id },
      data: {
        is_revoked: true,
        revoked_at: new Date(),
      },
    });

    return {
      id: updated.id,
      token: updated.token,
      is_revoked: updated.is_revoked,
      revoked_at: updated.revoked_at,
      message: 'Inspection link has been closed and can no longer be accessed.',
    };
  }

  /**
   * Retrieves all generated inspection links for an order history
   */
  async getAllInspectionLinksAsync(orderId: number, dealerId?: number, clientOrigin?: string) {
    const order = await this.prisma.dealer_package_order.findFirst({
      where: {
        id: orderId,
        ...(dealerId ? { dealer_id: dealerId } : {}),
      },
    });

    if (!order) {
      throw new NotFoundException('Dealer package order not found.');
    }

    if (
      order.status === DealerPackageStatus.PendingPayment ||
      order.payment_status === PackagePaymentStatus.Pending ||
      order.payment_status === PackagePaymentStatus.Failed
    ) {
      throw new BadRequestException(
        'Package payment must be completed before generating a customer inspection link.',
      );
    }

    const links = await (this.prisma as any).dealer_package_inspection_link.findMany({
      where: {
        package_order_id: order.id,
      },
      orderBy: { created_at: 'desc' },
    });

    const frontendUrl = clientOrigin || process.env.FRONTEND_URL || 'https://nextow.in';
    const now = Date.now();

    return links.map((l: any) => {
      const expiryTime = new Date(l.expires_at).getTime();
      const isExpired = now > expiryTime;
      const diffMs = expiryTime - now;

      let remainingLabel = '';
      if (l.is_submitted) {
        remainingLabel = 'Submitted';
      } else if (l.is_revoked) {
        remainingLabel = 'Closed by Dealer';
      } else if (isExpired) {
        remainingLabel = 'Expired';
      } else {
        const hours = Math.floor(diffMs / (1000 * 60 * 60));
        const days = Math.floor(hours / 24);
        const remHours = hours % 24;
        if (days > 0) {
          remainingLabel = `${days}d ${remHours}h remain`;
        } else {
          remainingLabel = `${hours}h remain`;
        }
      }

      const isActive = !l.is_submitted && !l.is_revoked && !isExpired;

      return {
        id: l.id,
        token: l.token,
        url: `${frontendUrl}/inspect/${l.token}`,
        expires_at: l.expires_at,
        is_submitted: Boolean(l.is_submitted),
        submitted_at: l.submitted_at,
        is_revoked: Boolean(l.is_revoked),
        revoked_at: l.revoked_at,
        is_expired: isExpired,
        is_active: isActive,
        remaining_label: remainingLabel,
        created_at: l.created_at,
      };
    });
  }

  /**
   * Retrieves the latest inspection link for a package order
   */
  async getLatestInspectionLinkAsync(orderId: number, dealerId?: number, clientOrigin?: string) {
    const order = await this.prisma.dealer_package_order.findFirst({
      where: {
        id: orderId,
        ...(dealerId ? { dealer_id: dealerId } : {}),
      },
    });

    if (!order) {
      throw new NotFoundException('Dealer package order not found.');
    }

    if (
      order.status === DealerPackageStatus.PendingPayment ||
      order.payment_status === PackagePaymentStatus.Pending ||
      order.payment_status === PackagePaymentStatus.Failed
    ) {
      throw new BadRequestException(
        'Package payment must be completed before generating a customer inspection link.',
      );
    }

    const latestLink = await (this.prisma as any).dealer_package_inspection_link.findFirst({
      where: {
        package_order_id: order.id,
      },
      orderBy: { created_at: 'desc' },
    });

    if (!latestLink) {
      return null;
    }

    const frontendUrl = clientOrigin || process.env.FRONTEND_URL || 'https://nextow.in';
    const now = Date.now();
    const expiryTime = new Date(latestLink.expires_at).getTime();
    const isExpired = now > expiryTime;
    const diffMs = expiryTime - now;

    let remainingLabel = '';
    if (latestLink.is_submitted) {
      remainingLabel = 'Submitted';
    } else if (latestLink.is_revoked) {
      remainingLabel = 'Closed by Dealer';
    } else if (isExpired) {
      remainingLabel = 'Expired';
    } else {
      const hours = Math.floor(diffMs / (1000 * 60 * 60));
      const days = Math.floor(hours / 24);
      const remHours = hours % 24;
      if (days > 0) {
        remainingLabel = `${days}d ${remHours}h remain`;
      } else {
        remainingLabel = `${hours}h remain`;
      }
    }

    const isActive = !latestLink.is_submitted && !latestLink.is_revoked && !isExpired;

    return {
      id: latestLink.id,
      token: latestLink.token,
      url: `${frontendUrl}/inspect/${latestLink.token}`,
      order_id: order.id,
      order_number: order.order_number,
      expires_at: latestLink.expires_at,
      is_submitted: Boolean(latestLink.is_submitted),
      submitted_at: latestLink.submitted_at,
      is_revoked: Boolean(latestLink.is_revoked),
      revoked_at: latestLink.revoked_at,
      is_expired: isExpired,
      is_active: isActive,
      remaining_label: remainingLabel,
      created_at: latestLink.created_at,
    };
  }

  /**
   * Public retrieval of order inspection details for customer self-capture
   * Supports both encrypted link token and order number
   */
  async getPublicInspectionDetailsAsync(orderIdentifier: string) {
    const trimmed = (orderIdentifier || '').trim();

    // 1. Check if orderIdentifier matches an encrypted token in dealer_package_inspection_link
    const link = await (this.prisma as any).dealer_package_inspection_link.findUnique({
      where: { token: trimmed },
      include: {
        package_order: {
          include: {
            customer: true,
            vehicle: true,
            package_plan: true,
          },
        },
      },
    });

    let order: any = null;
    let linkMeta: any = null;

    if (link) {
      order = link.package_order;
      const isExpired = new Date() > new Date(link.expires_at);
      linkMeta = {
        token: link.token,
        expires_at: link.expires_at,
        is_submitted: Boolean(link.is_submitted),
        submitted_at: link.submitted_at,
        is_revoked: Boolean(link.is_revoked),
        revoked_at: link.revoked_at,
        is_expired: isExpired,
      };
    } else {
      // Fallback: check directly by order number / formatted id / id
      const isNum = /^\d+$/.test(trimmed);
      const orConditions: any[] = [
        { order_number: { equals: trimmed, mode: 'insensitive' } },
        { formated_id: { equals: trimmed, mode: 'insensitive' } },
      ];
      if (isNum) {
        orConditions.push({ id: parseInt(trimmed, 10) });
      }

      order = await this.prisma.dealer_package_order.findFirst({
        where: { OR: orConditions },
        include: {
          customer: true,
          vehicle: true,
          package_plan: true,
        },
      });
    }

    if (!order) {
      throw new NotFoundException(`Vehicle inspection link or order '${trimmed}' was not found.`);
    }

    const hasPhotos = Boolean(
      order.vehicle?.image_front &&
      order.vehicle?.image_rear &&
      order.vehicle?.image_left &&
      order.vehicle?.image_right &&
      order.vehicle?.odometer_image &&
      order.vehicle?.chassis_image
    );

    return {
      id: order.id,
      order_number: order.order_number,
      customer_name: order.customer?.customer_name || 'Customer',
      customer_phone: order.customer?.customer_number || '',
      customer_email: order.customer?.email_address || '',
      vehicle_reg_number: order.vehicle?.vehicle_reg_number || 'N/A',
      vehicle_make: order.vehicle?.vehicle_make || '',
      vehicle_model: order.vehicle?.vehicle_model || '',
      vehicle_year: order.vehicle?.registration_year,
      plan_name: order.plan_name,
      status: order.status,
      is_completed: order.status === DealerPackageStatus.Active || hasPhotos,
      uploaded_by_dealer: order.vehicle?.uploaded_by_dealer ?? null,
      package_pdf_url: order.package_pdf_url,
      link_meta: linkMeta,
      existing_photos: hasPhotos
        ? {
            front: order.vehicle?.image_front,
            rear: order.vehicle?.image_rear,
            left: order.vehicle?.image_left,
            right: order.vehicle?.image_right,
            odometer: order.vehicle?.odometer_image,
            chassis: order.vehicle?.chassis_image,
            rc_front: order.vehicle?.rc_front_image,
            rc_back: order.vehicle?.rc_back_image,
          }
        : null,
    };
  }

  /**
   * Public customer upload of inspection photos (marks uploaded_by_dealer = false)
   * Tracks link submission and expiration
   */
  async uploadCustomerInspectionAsync(
    orderIdentifier: string,
    dto: UploadInspectionDto,
    files: Partial<InspectionFiles>,
  ) {
    const trimmed = (orderIdentifier || '').trim();

    // 1. Check if orderIdentifier is an encrypted token
    const link = await (this.prisma as any).dealer_package_inspection_link.findUnique({
      where: { token: trimmed },
      include: { package_order: true },
    });

    let orderId: number;

    if (link) {
      if (link.is_revoked) {
        throw new BadRequestException(
          'This vehicle inspection link has been closed and can no longer be used.',
        );
      }
      if (link.is_submitted) {
        throw new BadRequestException(
          'This vehicle inspection link has already been used and submitted.',
        );
      }
      if (new Date() > new Date(link.expires_at)) {
        throw new BadRequestException(
          'This vehicle inspection link has expired. Please contact your dealer for a new link.',
        );
      }
      orderId = link.package_order_id;
    } else {
      // Fallback
      const isNum = /^\d+$/.test(trimmed);
      const orConditions: any[] = [
        { order_number: { equals: trimmed, mode: 'insensitive' } },
        { formated_id: { equals: trimmed, mode: 'insensitive' } },
      ];
      if (isNum) {
        orConditions.push({ id: parseInt(trimmed, 10) });
      }

      const order = await this.prisma.dealer_package_order.findFirst({
        where: { OR: orConditions },
      });

      if (!order) {
        throw new NotFoundException(`Package order '${trimmed}' was not found.`);
      }
      orderId = order.id;
    }

    dto.uploaded_by_dealer = false;

    const result = await this.uploadInspectionImagesAsync(orderId, dto, files, undefined);

    // If an encrypted link was used, mark it as submitted
    if (link) {
      await (this.prisma as any).dealer_package_inspection_link.update({
        where: { id: link.id },
        data: {
          is_submitted: true,
          submitted_at: new Date(),
        },
      });
    }

    return result;
  }

  // =========================================================================
  // DEALER PAYOUT REQUESTS (BATCHED CONSENT FLOW)
  // =========================================================================

  /**
   * Creates a batched dealer_payout_request and a corresponding PayoutRequest consent_request.
   * Atomically locks eligible package orders from Unpaid -> PayoutPending.
   */
  async requestPayoutAsync(dealerId: number, dto: CreateDealerPayoutRequestDto) {
    const uniqueIds = Array.from(new Set(dto.package_order_ids.map(Number)));
    if (uniqueIds.length === 0) {
      throw new BadRequestException('At least one package order must be selected for payout.');
    }

    const dealer = await this.prisma.dealer.findFirst({
      where: { id: dealerId, is_deleted: false },
      select: { id: true, formated_id: true, name: true },
    });

    if (!dealer) {
      throw new NotFoundException('Dealer account not found.');
    }

    return this.prisma.$transaction(async (tx) => {
      const orders = await tx.dealer_package_order.findMany({
        where: {
          id: { in: uniqueIds },
          dealer_id: dealerId,
        },
        select: {
          id: true,
          order_number: true,
          plan_name: true,
          amount: true,
          payout_percentage: true,
          payout_amount: true,
          status: true,
          payment_status: true,
          payout_status: true,
        },
      });

      if (orders.length !== uniqueIds.length) {
        const foundIds = new Set(orders.map((o) => o.id));
        const missingIds = uniqueIds.filter((id) => !foundIds.has(id));
        throw new NotFoundException(
          `Package order(s) not found or do not belong to your dealer account: [${missingIds.join(', ')}].`,
        );
      }

      const invalidStatus = orders.filter((o) => o.status !== DealerPackageStatus.Active);
      if (invalidStatus.length > 0) {
        throw new BadRequestException(
          `Only Active packages are eligible for payout. Ineligible packages: [${invalidStatus.map((o) => `${o.order_number} (${o.status})`).join(', ')}].`,
        );
      }

      const unpaidPackages = orders.filter(
        (o) => o.payment_status !== PackagePaymentStatus.Completed,
      );
      if (unpaidPackages.length > 0) {
        throw new BadRequestException(
          `Package payment must be Completed before requesting payout. Pending payment: [${unpaidPackages.map((o) => `${o.order_number} (${o.payment_status})`).join(', ')}].`,
        );
      }

      const alreadyRequested = orders.filter(
        (o) => o.payout_status !== DealerPayoutStatus.Unpaid,
      );
      if (alreadyRequested.length > 0) {
        throw new ConflictException(
          `One or more selected packages already have a pending or completed payout: [${alreadyRequested.map((o) => `${o.order_number} (${o.payout_status})`).join(', ')}].`,
        );
      }

      const totalAmount = Number(
        orders.reduce((sum, o) => sum + Number(o.payout_amount || 0), 0).toFixed(2),
      );

      if (totalAmount <= 0) {
        throw new BadRequestException(
          'Total payout amount for the selected packages must be greater than 0.',
        );
      }

      const payoutRequest = await tx.dealer_payout_request.create({
        data: {
          dealer_id: dealerId,
          total_amount: totalAmount,
          package_count: orders.length,
          status: DealerPayoutRequestStatus.Pending,
          remarks: dto.remarks?.trim() || null,
        },
      });

      const locked = await tx.dealer_package_order.updateMany({
        where: {
          id: { in: uniqueIds },
          dealer_id: dealerId,
          status: DealerPackageStatus.Active,
          payment_status: PackagePaymentStatus.Completed,
          payout_status: DealerPayoutStatus.Unpaid,
        },
        data: {
          payout_status: DealerPayoutStatus.PayoutPending,
          payout_request_id: payoutRequest.id,
        },
      });

      if (locked.count !== uniqueIds.length) {
        throw new ConflictException(
          'One or more selected packages were already claimed by another payout request. Please refresh and try again.',
        );
      }

      const proposedPayload = {
        payout_request_id: payoutRequest.id,
        dealer_id: dealer.id,
        dealer_formated_id: dealer.formated_id,
        dealer_name: dealer.name,
        total_amount: totalAmount,
        package_count: orders.length,
        package_order_ids: uniqueIds,
        packages: orders.map((o) => ({
          id: o.id,
          order_number: o.order_number,
          plan_name: o.plan_name,
          amount: o.amount,
          payout_percentage: o.payout_percentage,
          payout_amount: o.payout_amount,
        })),
      };

      const consent = await tx.consent_request.create({
        data: {
          entity_type: ConsentEntityType.DealerPayout,
          entity_id: payoutRequest.id,
          consent_type: ConsentType.PayoutRequest,
          title: `Dealer Payout Request - ${dealer.name} (${orders.length} package${orders.length > 1 ? 's' : ''})`,
          description:
            dto.remarks?.trim() ||
            `Payout request of ₹${totalAmount} across ${orders.length} active package(s) for dealer ${dealer.name} (${dealer.formated_id}).`,
          proposed_payload: proposedPayload as unknown as Prisma.InputJsonValue,
          original_payload: {
            payout_status: DealerPayoutStatus.Unpaid,
            package_order_ids: uniqueIds,
          } as unknown as Prisma.InputJsonValue,
          status: ConsentStatus.PendingApproval,
          current_step: ConsentStep.Approval,
          created_by_id: dealerId,
          created_by_role: Role.Dealer,
        },
      });

      await tx.consent_audit_log.create({
        data: {
          consent_request_id: consent.id,
          step: ConsentStep.Approval,
          action: ConsentAction.Submit,
          previous_status: ConsentStatus.PendingApproval,
          new_status: ConsentStatus.PendingApproval,
          performed_by_id: dealerId,
          performed_by_role: Role.Dealer,
          actor_consent_role: ConsentRole.Approver,
          title: getConsentAuditTitle(ConsentAction.Submit, ConsentStep.Approval),
          remarks: formatAuditRemarks(
            ConsentAction.Submit,
            `Dealer payout request #${payoutRequest.id} submitted for ${orders.length} package(s) totaling ₹${totalAmount}.`,
          ),
        },
      });

      const updatedPayoutRequest = await tx.dealer_payout_request.update({
        where: { id: payoutRequest.id },
        data: { consent_request_id: consent.id },
        include: {
          package_orders: {
            select: {
              id: true,
              order_number: true,
              plan_name: true,
              amount: true,
              payout_amount: true,
              payout_status: true,
            },
          },
        },
      });

      return {
        payout_request: updatedPayoutRequest,
        consent_request: consent,
      };
    });
  }

  /**
   * Lists paginated payout requests for a specific dealer.
   */
  async findDealerPayoutsAsync(dealerId: number, query: DealerPayoutQueryDto) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 10));
    const skip = (page - 1) * limit;

    const where: Prisma.dealer_payout_requestWhereInput = {
      dealer_id: dealerId,
    };
    if (query.status) {
      where.status = query.status;
    }

    const [total, items] = await Promise.all([
      this.prisma.dealer_payout_request.count({ where }),
      this.prisma.dealer_payout_request.findMany({
        where,
        skip,
        take: limit,
        orderBy: { created_at: 'desc' },
        include: {
          package_orders: {
            select: {
              id: true,
              order_number: true,
              plan_name: true,
              amount: true,
              payout_amount: true,
              payout_status: true,
            },
          },
        },
      }),
    ]);

    return {
      items,
      pagination: {
        page,
        limit,
        total,
        total_pages: Math.ceil(total / limit) || 1,
      },
    };
  }

  /**
   * Lists paginated payout requests across all dealers (Admin view).
   */
  async findAllPayoutsAdminAsync(query: DealerPayoutQueryDto) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 10));
    const skip = (page - 1) * limit;

    const where: Prisma.dealer_payout_requestWhereInput = {};
    if (query.status) {
      where.status = query.status;
    }

    const [total, items] = await Promise.all([
      this.prisma.dealer_payout_request.count({ where }),
      this.prisma.dealer_payout_request.findMany({
        where,
        skip,
        take: limit,
        orderBy: { created_at: 'desc' },
        include: {
          dealer: {
            select: {
              id: true,
              formated_id: true,
              name: true,
              number: true,
            },
          },
          package_orders: {
            select: {
              id: true,
              order_number: true,
              plan_name: true,
              amount: true,
              payout_amount: true,
              payout_status: true,
            },
          },
        },
      }),
    ]);

    return {
      items,
      pagination: {
        page,
        limit,
        total,
        total_pages: Math.ceil(total / limit) || 1,
      },
    };
  }
}
