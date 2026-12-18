import {
  IsEnum,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Min,
} from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { DisputeStatus, DisputeStep, DisputeType } from '@prisma/client';
import {
  emptyToNumber,
  emptyToUndefined,
} from 'src/core/utils/dto-transform.util';

export enum DisputeDateFilterField {
  CREATED_AT = 'created_at',
  FINALIZED_AT = 'finalized_at',
  TERMINATED_AT = 'terminated_at',
}

export class DisputeQueryDto {
  @ApiPropertyOptional({ description: 'Page number (default: 1)', default: 1, example: 1 })
  @IsOptional()
  @Transform(emptyToNumber)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ description: 'Number of items per page (default: 30, max: 100)', default: 30, example: 30 })
  @IsOptional()
  @Transform(emptyToNumber)
  @IsInt()
  @Min(1)
  limit?: number = 30;

  @ApiPropertyOptional({
    enum: DisputeStatus,
    description: 'Filter by current status (PendingResolution, PendingVerification, etc.)',
  })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsEnum(DisputeStatus)
  status?: DisputeStatus;

  @ApiPropertyOptional({
    enum: DisputeStep,
    description: 'Filter by current workflow step (Resolution, Verification, Finalization)',
  })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsEnum(DisputeStep)
  current_step?: DisputeStep;

  @ApiPropertyOptional({
    enum: DisputeType,
    description: 'Filter by dispute type (TollDispute, KmDispute, etc.)',
  })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsEnum(DisputeType)
  dispute_type?: DisputeType;

  @ApiPropertyOptional({ description: 'Filter by Order ID', example: 42 })
  @IsOptional()
  @Transform(emptyToNumber)
  @IsInt()
  order_id?: number;

  @ApiPropertyOptional({ description: 'Filter by Vendor ID (Admin only)', example: 5 })
  @IsOptional()
  @Transform(emptyToNumber)
  @IsInt()
  vendor_id?: number;

  @ApiPropertyOptional({ description: 'Filter by creator ID', example: 5 })
  @IsOptional()
  @Transform(emptyToNumber)
  @IsInt()
  created_by_id?: number;

  @ApiPropertyOptional({ description: 'Minimum claimed amount', example: 100 })
  @IsOptional()
  @Transform(emptyToNumber)
  @IsNumber()
  min_claimed_amount?: number;

  @ApiPropertyOptional({ description: 'Maximum claimed amount', example: 2000 })
  @IsOptional()
  @Transform(emptyToNumber)
  @IsNumber()
  max_claimed_amount?: number;

  @ApiPropertyOptional({ description: 'Minimum resolved amount', example: 100 })
  @IsOptional()
  @Transform(emptyToNumber)
  @IsNumber()
  min_resolved_amount?: number;

  @ApiPropertyOptional({ description: 'Maximum resolved amount', example: 2000 })
  @IsOptional()
  @Transform(emptyToNumber)
  @IsNumber()
  max_resolved_amount?: number;

  @ApiPropertyOptional({
    enum: DisputeDateFilterField,
    default: DisputeDateFilterField.CREATED_AT,
    description: 'Field to apply date range filter against',
  })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsEnum(DisputeDateFilterField)
  date_filter_by?: DisputeDateFilterField = DisputeDateFilterField.CREATED_AT;

  @ApiPropertyOptional({ description: 'Start date in ISO format', example: '2026-01-01T00:00:00.000Z' })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsString()
  start_date?: string;

  @ApiPropertyOptional({ description: 'End date in ISO format', example: '2026-12-31T23:59:59.999Z' })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsString()
  end_date?: string;

  @ApiPropertyOptional({
    description: 'Search across dispute ID, formated_id, description, order ID, or vendor name/phone',
    example: 'DSP0000001',
  })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsString()
  search?: string;
}
