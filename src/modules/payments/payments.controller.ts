import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Logger,
  Param,
  Post,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import type { RawBodyRequest } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { PrismaService } from 'src/core/prisma/prisma.service';
import { ResponseDto } from 'src/core/response/dto/response.dto';
import { DealerPackageOrderService } from 'src/modules/dealer-package-order/dealer-package-order.service';
import { CallerService } from 'src/services/jwt/caller.service';
import { DealerGuard } from 'src/services/jwt/guards/dealer.guard';
import { JwtAuthGuard } from 'src/services/jwt/guards/jwt-auth.guard';
import { RazorpayService } from 'src/services/razorpay/razorpay.service';
import { VerifyRazorpayPaymentDto } from './dto/verify-razorpay-payment.dto';

@ApiTags('Payments')
@Controller('payments')
export class PaymentsController {
  private readonly logger = new Logger(PaymentsController.name);

  constructor(
    private readonly razorpayService: RazorpayService,
    private readonly dealerPackageOrderService: DealerPackageOrderService,
    private readonly prisma: PrismaService,
    private readonly callerService: CallerService,
  ) {}

  @Post('razorpay/verify')
  @ApiBearerAuth('JWT-auth')
  @UseGuards(JwtAuthGuard, DealerGuard)
  @ApiOperation({ summary: 'Verify Razorpay payment signature and activate dealer package order' })
  async verifyRazorpayPayment(@Body() dto: VerifyRazorpayPaymentDto) {
    const dealerId = this.callerService.getUserId();
    const order = await this.verifyAndFinalizePaymentAsync(dto, dealerId);

    return ResponseDto.updated(
      'Payment verified and package order finalized successfully',
      order as any,
    );
  }

  @Post('razorpay/webhook')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Razorpay webhook receiver for payment.captured, payment.failed, refund.processed' })
  async handleRazorpayWebhook(
    @Req() req: RawBodyRequest<Request>,
    @Headers('x-razorpay-signature') signature?: string,
    @Headers('x-razorpay-event-id') eventId?: string,
  ) {
    const rawBody = req.rawBody;
    if (!rawBody) {
      throw new BadRequestException('Raw request body is required for webhook verification.');
    }

    if (!signature || !this.razorpayService.verifyWebhookSignature(rawBody, signature)) {
      this.logger.warn('Rejected Razorpay webhook due to invalid signature.');
      throw new UnauthorizedException('Invalid webhook signature.');
    }

    const payload = req.body as any;
    const event = payload?.event as string | undefined;
    const paymentEntity = payload?.payload?.payment?.entity;
    const orderEntity = payload?.payload?.order?.entity;
    const refundEntity = payload?.payload?.refund?.entity;

    this.logger.log(`Received Razorpay webhook: ${event || 'unknown'} (eventId=${eventId || 'none'})`);

    if (event === 'payment.captured' || event === 'order.paid') {
      const razorpayOrderId = paymentEntity?.order_id || orderEntity?.id;
      const razorpayPaymentId = paymentEntity?.id;
      if (razorpayOrderId && razorpayPaymentId) {
        await this.dealerPackageOrderService.finalizePaymentAsync({
          razorpayOrderId,
          razorpayPaymentId,
          paymentMethod: paymentEntity?.method,
          webhookEventId: eventId,
          rawWebhookPayload: payload,
        });
      }
    } else if (event === 'payment.failed') {
      const razorpayOrderId = paymentEntity?.order_id;
      if (razorpayOrderId) {
        await this.dealerPackageOrderService.markPaymentFailedAsync({
          razorpayOrderId,
          razorpayPaymentId: paymentEntity?.id,
          failureCode: paymentEntity?.error_code,
          failureDescription: paymentEntity?.error_description,
          webhookEventId: eventId,
          rawWebhookPayload: payload,
        });
      }
    } else if (event === 'refund.processed') {
      const razorpayPaymentId = refundEntity?.payment_id || paymentEntity?.id;
      if (razorpayPaymentId) {
        await this.dealerPackageOrderService.markPaymentRefundedAsync({
          razorpayPaymentId,
          webhookEventId: eventId,
          rawWebhookPayload: payload,
        });
      }
    }

    return { received: true };
  }

  @Get('history')
  @ApiBearerAuth('JWT-auth')
  @UseGuards(JwtAuthGuard, DealerGuard)
  @ApiOperation({ summary: 'Get Razorpay payment transaction history for the logged-in dealer' })
  async getDealerPaymentHistory() {
    const dealerId = this.callerService.getUserId();
    const transactions = await this.prisma.dealer_package_payment.findMany({
      where: { dealer_id: dealerId },
      orderBy: { id: 'desc' },
      take: 50,
      include: {
        package_order: {
          select: {
            id: true,
            order_number: true,
            plan_name: true,
            car_segment: true,
            status: true,
            payment_status: true,
          },
        },
      },
    });

    return ResponseDto.retrieved(
      'Dealer payment history retrieved successfully',
      transactions as any,
    );
  }

  // =========================================================================
  // PUBLIC SHAREABLE PAYMENT LINK ENDPOINTS (NO DEALER JWT REQUIRED)
  // =========================================================================

  @Get('public/link/:token')
  @ApiOperation({ summary: 'Public endpoint: Retrieve order summary for a shared payment link' })
  async getPublicPaymentLink(@Param('token') token: string) {
    const details = await this.dealerPackageOrderService.getPublicPaymentDetailsAsync(token);
    return ResponseDto.retrieved('Payment link details retrieved successfully', details as any);
  }

  @Post('public/link/:token/initiate')
  @ApiOperation({ summary: 'Public endpoint: Initiate direct Razorpay checkout for a shared payment link' })
  async initiatePublicPayment(@Param('token') token: string) {
    const result = await this.dealerPackageOrderService.initiatePublicPaymentAsync(token);
    return ResponseDto.retrieved('Razorpay checkout order ready', result as any);
  }

  @Post('public/link/:token/verify')
  @ApiOperation({ summary: 'Public endpoint: Verify Razorpay payment for a shared payment link' })
  async verifyPublicPayment(
    @Param('token') token: string,
    @Body() dto: VerifyRazorpayPaymentDto,
  ) {
    const { dealerId } = this.razorpayService.verifyPaymentLinkToken(token);
    const order = await this.verifyAndFinalizePaymentAsync(dto, dealerId);

    return ResponseDto.updated(
      'Payment verified and package order finalized successfully',
      order as any,
    );
  }

  private async verifyAndFinalizePaymentAsync(
    dto: VerifyRazorpayPaymentDto,
    expectedDealerId: number,
  ) {
    const isValid = this.razorpayService.verifyCheckoutSignature({
      razorpayOrderId: dto.razorpay_order_id,
      razorpayPaymentId: dto.razorpay_payment_id,
      razorpaySignature: dto.razorpay_signature,
    });

    if (!isValid) {
      throw new BadRequestException('Invalid Razorpay payment signature.');
    }

    const paymentDetails = await this.razorpayService.fetchPaymentAsync(dto.razorpay_payment_id);
    if (paymentDetails) {
      if (paymentDetails.order_id && paymentDetails.order_id !== dto.razorpay_order_id) {
        throw new BadRequestException('Razorpay payment does not belong to this order.');
      }
      if (paymentDetails.status === 'failed') {
        throw new BadRequestException(
          paymentDetails.error_description || 'Payment failed at the payment gateway.',
        );
      }
    }

    const result = await this.dealerPackageOrderService.finalizePaymentAsync({
      razorpayOrderId: dto.razorpay_order_id,
      razorpayPaymentId: dto.razorpay_payment_id,
      razorpaySignature: dto.razorpay_signature,
      paymentMethod: paymentDetails?.method,
      expectedDealerId,
    });

    return result.order;
  }
}
