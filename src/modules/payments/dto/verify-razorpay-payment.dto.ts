import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString } from 'class-validator';

export class VerifyRazorpayPaymentDto {
  @ApiProperty({ example: 'order_P1234567890abc', description: 'Razorpay order ID' })
  @IsString()
  @IsNotEmpty({ message: 'razorpay_order_id is required' })
  razorpay_order_id: string;

  @ApiProperty({ example: 'pay_P1234567890xyz', description: 'Razorpay payment ID' })
  @IsString()
  @IsNotEmpty({ message: 'razorpay_payment_id is required' })
  razorpay_payment_id: string;

  @ApiProperty({ description: 'HMAC-SHA256 signature from Razorpay Checkout' })
  @IsString()
  @IsNotEmpty({ message: 'razorpay_signature is required' })
  razorpay_signature: string;
}
