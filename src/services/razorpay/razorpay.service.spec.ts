import * as crypto from 'crypto';
import { RazorpayService } from './razorpay.service';
import { TypedConfigService } from 'src/core/config/typed-config.service';

describe('RazorpayService', () => {
  const keyId = 'rzp_test_unit_key';
  const keySecret = 'unit_test_secret_123';
  const webhookSecret = 'unit_webhook_secret_456';

  let service: RazorpayService;

  beforeEach(() => {
    const mockConfigService = {
      razorpay: {
        keyId,
        keySecret,
        webhookSecret,
      },
    } as unknown as TypedConfigService;

    service = new RazorpayService(mockConfigService);
  });

  it('should report configured when keyId and keySecret are present', () => {
    expect(service.isConfigured()).toBe(true);
    expect(service.getKeyId()).toBe(keyId);
  });

  it('should verify valid Razorpay checkout signature', () => {
    const orderId = 'order_Test123';
    const paymentId = 'pay_Test456';
    const signature = crypto
      .createHmac('sha256', keySecret)
      .update(`${orderId}|${paymentId}`)
      .digest('hex');

    expect(
      service.verifyCheckoutSignature({
        razorpayOrderId: orderId,
        razorpayPaymentId: paymentId,
        razorpaySignature: signature,
      }),
    ).toBe(true);
  });

  it('should reject tampered Razorpay checkout signature', () => {
    expect(
      service.verifyCheckoutSignature({
        razorpayOrderId: 'order_Test123',
        razorpayPaymentId: 'pay_Test456',
        razorpaySignature: 'invalid_signature_hex',
      }),
    ).toBe(false);
  });

  it('should verify valid Razorpay webhook signature against rawBody', () => {
    const rawBody = Buffer.from(JSON.stringify({ event: 'payment.captured' }), 'utf8');
    const signature = crypto
      .createHmac('sha256', webhookSecret)
      .update(rawBody)
      .digest('hex');

    expect(service.verifyWebhookSignature(rawBody, signature)).toBe(true);
  });

  it('should reject invalid Razorpay webhook signature', () => {
    const rawBody = Buffer.from(JSON.stringify({ event: 'payment.captured' }), 'utf8');
    expect(service.verifyWebhookSignature(rawBody, 'deadbeef')).toBe(false);
  });
});
