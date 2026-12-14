import {
  IsNumber,
  IsOptional,
  IsString,
  Min,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';

export class ResolveDisputeDto {
  @ApiProperty({
    description:
      'Approved payable amount set by the Resolver Admin (0 for full rejection, partial, or full claimed amount).',
    example: 350.0,
  })
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  approved_amount: number;

  @ApiPropertyOptional({
    description: 'Resolver notes explaining approval, partial deduction, or rejection',
    example: '₹150 deducted for duplicate return-toll entry.',
  })
  @IsOptional()
  @IsString()
  remarks?: string;
}
