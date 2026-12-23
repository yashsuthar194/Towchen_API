import * as crypto from 'crypto';
import {
  BadGatewayException,
  BadRequestException,
  Injectable,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import { TypedConfigService } from 'src/core/config/typed-config.service';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const Razorpay = require('razorpay');

export interface RazorpayOrderResult {
  id: string;
  amount: number;
  currency: string;
  receipt: string;
  status: string;
}

export interface RazorpayPaymentDetails {
  id: string;
  order_id?: string;
  amount?: number;
  currency?: string;
  status?: string;
  method?: string;
  error_code?: string | null;
  error_description?: string | null;
}

@Injectable()
export class RazorpayService {
  private readonly logger = new Logger(RazorpayService.name);
  private readonly keyId: string;
  private readonly keySecret: string;
  private readonly webhookSecret: string;
  private readonly client: any;

  constructor(private readonly configService: TypedConfigService) {
    this.keyId = this.configService.razorpay.keyId;
    this.keySecret = this.configService.razorpay.keySecret;
    this.webhookSecret = this.configService.razorpay.webhookSecret;

    if (this.keyId && this.keySecret) {
      this.client = new Razorpay({
        key_id: this.keyId,
        key_secret: this.keySecret,
      });
      this.logger.log(
        `RazorpayService initialized (mode: ${this.keyId.startsWith('rzp_live_') ? 'LIVE' : 'TEST'})`,
      );
    } else {
      this.logger.warn(
        'RazorpayService initialized WITHOUT credentials (RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET missing)',
      );
    }
  }

  isConfigured(): boolean {
    return Boolean(this.client && this.keyId && this.keySecret);
  }

  getKeyId(): string {
    return this.keyId;
  }

  private ensureClient(): any {
    if (!this.isConfigured()) {
      throw new InternalServerErrorException(
        'Razorpay payment gateway is not configured on the server.',
      );
    }
    return this.client;
  }

  /**
   * Creates a Razorpay order. Converts INR amount safely to integer paise.
   */
  async createOrderAsync(params: {
    amountInr: number;
    currency?: string;
    receipt: string;
    notes?: Record<string, string>;
  }): Promise<RazorpayOrderResult> {
    const client = this.ensureClient();
    const amountPaise = Math.round(Number(params.amountInr) * 100);

    if (!Number.isFinite(amountPaise) || amountPaise <= 0) {
      throw new BadRequestException('Order payable amount must be greater than zero.');
    }

    try {
      const order = await client.orders.create({
        amount: amountPaise,
        currency: params.currency || 'INR',
        receipt: params.receipt.slice(0, 40),
        partial_payment: false,
        notes: params.notes || {},
      });

      return {
        id: order.id,
        amount: Number(order.amount),
        currency: order.currency || 'INR',
        receipt: order.receipt || params.receipt,
        status: order.status || 'created',
      };
    } catch (error: any) {
      const description =
        error?.error?.description || error?.message || 'Failed to create Razorpay order';
      this.logger.error(`Razorpay orders.create failed: ${description}`, error);
      throw new BadGatewayException(`Payment gateway error: ${description}`);
    }
  }

  /**
   * Verifies Razorpay Checkout callback signature: HMAC-SHA256(order_id + "|" + payment_id, key_secret)
   */
  verifyCheckoutSignature(params: {
    razorpayOrderId: string;
    razorpayPaymentId: string;
    razorpaySignature: string;
  }): boolean {
    if (!this.keySecret) {
      this.logger.error('Cannot verify Razorpay checkout signature: RAZORPAY_KEY_SECRET is empty.');
      return false;
    }

    const { razorpayOrderId, razorpayPaymentId, razorpaySignature } = params;
    if (!razorpayOrderId || !razorpayPaymentId || !razorpaySignature) {
      return false;
    }

    const expectedSignature = crypto
      .createHmac('sha256', this.keySecret)
      .update(`${razorpayOrderId}|${razorpayPaymentId}`)
      .digest('hex');

    return this.safeCompareHex(expectedSignature, razorpaySignature);
  }

  /**
   * Verifies Razorpay Webhook X-Razorpay-Signature against the exact raw request body.
   */
  verifyWebhookSignature(rawBody: Buffer | string, signature: string): boolean {
    if (!this.webhookSecret) {
      this.logger.error('Cannot verify Razorpay webhook: RAZORPAY_WEBHOOK_SECRET is not configured.');
      return false;
    }
    if (!rawBody || !signature) {
      return false;
    }

    const expectedSignature = crypto
      .createHmac('sha256', this.webhookSecret)
      .update(rawBody)
      .digest('hex');

    return this.safeCompareHex(expectedSignature, signature);
  }

  /**
   * Fetches payment details from Razorpay API (method, status, etc.)
   */
  async fetchPaymentAsync(razorpayPaymentId: string): Promise<RazorpayPaymentDetails | null> {
    if (!this.isConfigured() || !razorpayPaymentId) return null;
    try {
      const payment = await this.client.payments.fetch(razorpayPaymentId);
      return payment as RazorpayPaymentDetails;
    } catch (error: any) {
      this.logger.warn(
        `Unable to fetch Razorpay payment ${razorpayPaymentId}: ${error?.message || error}`,
      );
      return null;
    }
  }

  /**
   * Generates a signed, expiring URL-safe token for sharing a public payment link.
   */
  createPaymentLinkToken(params: {
    orderId: number;
    dealerId: number;
    expiresInHours?: number;
  }): { token: string; expiresAt: Date } {
    const secret = this.keySecret || this.configService.jwt.secret;
    if (!secret) {
      throw new InternalServerErrorException('Signing secret is not configured.');
    }

    const ttlMs = (params.expiresInHours ?? 48) * 60 * 60 * 1000;
    const exp = Date.now() + ttlMs;
    const payload = Buffer.from(
      JSON.stringify({ o: params.orderId, d: params.dealerId, exp }),
      'utf8',
    ).toString('base64url');

    const sig = crypto
      .createHmac('sha256', secret)
      .update(payload)
      .digest('base64url');

    return {
      token: `pay_${payload}.${sig}`,
      expiresAt: new Date(exp),
    };
  }

  /**
   * Verifies a signed payment link token and returns its orderId, dealerId, and expiry.
   */
  verifyPaymentLinkToken(token: string): {
    orderId: number;
    dealerId: number;
    exp: number;
  } {
    const secret = this.keySecret || this.configService.jwt.secret;
    if (!secret || !token || !token.startsWith('pay_')) {
      throw new BadRequestException('Invalid payment link.');
    }

    const raw = token.slice(4);
    const dotIndex = raw.indexOf('.');
    if (dotIndex <= 0) {
      throw new BadRequestException('Invalid payment link format.');
    }

    const payloadPart = raw.slice(0, dotIndex);
    const sigPart = raw.slice(dotIndex + 1);

    const expectedSig = crypto
      .createHmac('sha256', secret)
      .update(payloadPart)
      .digest('base64url');

    if (!this.safeCompareHex(expectedSig, sigPart)) {
      throw new BadRequestException('Invalid or tampered payment link.');
    }

    let parsed: { o?: number; d?: number; exp?: number };
    try {
      parsed = JSON.parse(Buffer.from(payloadPart, 'base64url').toString('utf8'));
    } catch {
      throw new BadRequestException('Invalid payment link payload.');
    }

    if (!parsed.o || !parsed.d || !parsed.exp) {
      throw new BadRequestException('Malformed payment link payload.');
    }
    if (Date.now() > parsed.exp) {
      throw new BadRequestException(
        'This payment link has expired. Please request a new link from your dealer.',
      );
    }

    return {
      orderId: Number(parsed.o),
      dealerId: Number(parsed.d),
      exp: Number(parsed.exp),
    };
  }

  private safeCompareHex(expected: string, actual: string): boolean {
    const expectedBuf = Buffer.from(expected, 'utf8');
    const actualBuf = Buffer.from(actual.trim(), 'utf8');
    if (expectedBuf.length !== actualBuf.length) {
      return false;
    }
    return crypto.timingSafeEqual(expectedBuf, actualBuf);
  }
}
