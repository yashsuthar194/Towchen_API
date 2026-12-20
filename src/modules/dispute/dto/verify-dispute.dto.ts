import {
  IsNumber,
  IsOptional,
  IsString,
  Min,
} from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';

export class VerifyDisputeDto {
  @ApiPropertyOptional({
    description:
      'Adjusted or verified amount approved by the Administrator. If omitted, retains current value or demanded amount.',
    example: 350.0,
  })
  @IsOptional()
  @Transform(({ value }) => {
    if (typeof value === 'string') {
      const trimmed = value.trim();
      return trimmed === '' ? NaN : Number(trimmed);
    }
    return value;
  })
  @IsNumber()
  @Min(0)
  resolved_amount?: number;

  @ApiPropertyOptional({
    description: 'Verification notes or justification for amount adjustment',
    example: 'Toll slip verified. Actual payable toll is ₹350, adjusted down from ₹500 demanded.',
  })
  @IsOptional()
  @IsString()
  remarks?: string;
}
