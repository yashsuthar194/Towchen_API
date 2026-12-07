import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from 'class-validator';
import { DealerPayoutRequestStatus } from '@prisma/client';

export class CreateDealerPayoutRequestDto {
  @ApiProperty({
    type: [Number],
    example: [1, 2, 3],
    description: 'Array of eligible dealer_package_order IDs to include in this payout request',
  })
  @IsArray()
  @ArrayMinSize(1, { message: 'At least one package order must be selected for payout.' })
  @Type(() => Number)
  @IsInt({ each: true })
  @Min(1, { each: true })
  package_order_ids: number[];

  @ApiPropertyOptional({
    example: 'Monthly payout request for May packages',
    description: 'Optional remarks from the dealer',
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  remarks?: string;
}

export class DealerPayoutQueryDto {
  @ApiPropertyOptional({ example: 1, default: 1 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @IsOptional()
  page?: number = 1;

  @ApiPropertyOptional({ example: 10, default: 10 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @IsOptional()
  limit?: number = 10;

  @ApiPropertyOptional({
    enum: DealerPayoutRequestStatus,
    description: 'Filter by payout request status',
  })
  @IsEnum(DealerPayoutRequestStatus)
  @IsOptional()
  status?: DealerPayoutRequestStatus;
}
