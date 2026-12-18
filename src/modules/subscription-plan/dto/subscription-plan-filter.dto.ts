import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Min,
} from 'class-validator';
import { VehicleType } from '@prisma/client';
import {
  emptyToBoolean,
  emptyToNumber,
  emptyToUndefined,
} from 'src/core/utils/dto-transform.util';

export class SubscriptionPlanFilterDto {
  @ApiPropertyOptional({ example: 1, default: 1, description: 'Page number for pagination' })
  @IsOptional()
  @Transform(emptyToNumber)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ example: 30, default: 30, description: 'Number of records per page (max 100)' })
  @IsOptional()
  @Transform(emptyToNumber)
  @IsInt()
  @Min(1)
  limit?: number = 30;

  @ApiPropertyOptional({ enum: VehicleType, description: 'Filter by vehicle type' })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsEnum(VehicleType)
  vehicle_type?: VehicleType;

  @ApiPropertyOptional({ description: 'Filter by active flag', example: true })
  @IsOptional()
  @Transform(emptyToBoolean)
  @IsBoolean()
  is_active?: boolean;

  @ApiPropertyOptional({ description: 'Filter by plan duration in months', example: 12 })
  @IsOptional()
  @Transform(emptyToNumber)
  @IsInt()
  plan_period_months?: number;

  @ApiPropertyOptional({ description: 'Minimum plan price', example: 500 })
  @IsOptional()
  @Transform(emptyToNumber)
  @IsNumber()
  min_price?: number;

  @ApiPropertyOptional({ description: 'Maximum plan price', example: 5000 })
  @IsOptional()
  @Transform(emptyToNumber)
  @IsNumber()
  max_price?: number;

  @ApiPropertyOptional({ description: 'Minimum incidents included', example: 1 })
  @IsOptional()
  @Transform(emptyToNumber)
  @IsInt()
  min_incidents?: number;

  @ApiPropertyOptional({ description: 'Maximum incidents included', example: 5 })
  @IsOptional()
  @Transform(emptyToNumber)
  @IsInt()
  max_incidents?: number;

  @ApiPropertyOptional({ description: 'Minimum towing distance (km)', example: 25 })
  @IsOptional()
  @Transform(emptyToNumber)
  @IsNumber()
  min_distance_km?: number;

  @ApiPropertyOptional({ description: 'Maximum towing distance (km)', example: 100 })
  @IsOptional()
  @Transform(emptyToNumber)
  @IsNumber()
  max_distance_km?: number;

  @ApiPropertyOptional({ description: 'Start created_at date in ISO format', example: '2026-01-01T00:00:00.000Z' })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsString()
  start_date?: string;

  @ApiPropertyOptional({ description: 'End created_at date in ISO format', example: '2026-12-31T23:59:59.999Z' })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsString()
  end_date?: string;

  @ApiPropertyOptional({ description: 'Search by plan ID or plan name', example: 'Gold' })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsString()
  search?: string;
}
