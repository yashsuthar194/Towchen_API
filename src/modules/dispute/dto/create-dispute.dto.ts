import {
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Min,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { DisputeType } from '@prisma/client';

export class CreateDisputeDto {
  @ApiProperty({
    description: 'Numeric ID of the completed order being disputed',
    example: 1,
  })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @IsNotEmpty()
  order_id: number;

  @ApiProperty({
    enum: DisputeType,
    description: 'Classification of the dispute',
    example: DisputeType.TollDispute,
  })
  @IsEnum(DisputeType)
  @IsNotEmpty()
  dispute_type: DisputeType;

  @ApiProperty({
    description: 'Amount demanded by the vendor (e.g. ₹500 for toll)',
    example: 500.0,
  })
  @Type(() => Number)
  @IsNumber()
  @Min(0.01)
  claimed_amount: number;

  @ApiPropertyOptional({
    description: 'Detailed explanation or remarks from the vendor',
    example: 'Toll paid at Mumbai-Pune Expressway toll plaza during vehicle transit.',
  })
  @IsOptional()
  @IsString()
  description?: string;
}
