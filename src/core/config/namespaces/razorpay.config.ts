import { IsOptional, IsString } from 'class-validator';
import { ConfigNamespace } from '../helper/config.decorator';
import { createConfigLoader } from '../helper/config.loader';

/**
 * Configuration for Razorpay Payment Gateway.
 *
 * @remarks
 * Environment variables:
 * - RAZORPAY_KEY_ID: Razorpay API Key ID (e.g. rzp_test_...)
 * - RAZORPAY_KEY_SECRET: Razorpay API Key Secret
 * - RAZORPAY_WEBHOOK_SECRET: Secret configured in Razorpay Dashboard for webhook HMAC verification
 */
@ConfigNamespace('razorpay')
export class RazorpayConfig {
  @IsString({ message: 'RAZORPAY_KEY_ID must be a string' })
  @IsOptional()
  RAZORPAY_KEY_ID?: string;

  @IsString({ message: 'RAZORPAY_KEY_SECRET must be a string' })
  @IsOptional()
  RAZORPAY_KEY_SECRET?: string;

  @IsString({ message: 'RAZORPAY_WEBHOOK_SECRET must be a string' })
  @IsOptional()
  RAZORPAY_WEBHOOK_SECRET?: string;

  get keyId(): string {
    return (this.RAZORPAY_KEY_ID || '').trim();
  }

  get keySecret(): string {
    return (this.RAZORPAY_KEY_SECRET || '').trim();
  }

  get webhookSecret(): string {
    return (this.RAZORPAY_WEBHOOK_SECRET || '').trim();
  }
}

export const razorpayConfig = createConfigLoader(RazorpayConfig);
