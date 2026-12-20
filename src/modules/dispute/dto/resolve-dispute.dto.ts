import {
  IsNumber,
  IsOptional,
  IsString,
  Min,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';

export class ResolveDisputeDto {
  @ApiProperty({
    description:
      'Approved payable amount set by the Resolver Admin (0 for full rejection, partial, or full claimed amount).',
    example: 350.0,
  })
  @Transform(({ value }) => {
    if (typeof value === 'string') {
      const trimmed = value.trim();
      return trimmed === '' ? NaN : Number(trimmed);
    }
    return value;
  })
  @IsNumber()
  @Min(0)
  resolved_amount: number;

  @ApiPropertyOptional({
    description: 'Resolver notes explaining approval, partial deduction, or rejection',
    example: '₹150 deducted for duplicate return-toll entry.',
  })
  @IsOptional()
  @IsString()
  remarks?: string;
}
