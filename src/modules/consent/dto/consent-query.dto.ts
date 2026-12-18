import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsEnum, IsInt, IsOptional, IsString, Max, Min } from 'class-validator';
import {
  ConsentEntityType,
  ConsentStatus,
  ConsentStep,
  ConsentType,
  Role,
} from '@prisma/client';
import {
  emptyToNumber,
  emptyToUndefined,
} from 'src/core/utils/dto-transform.util';

export enum ConsentDateFilterField {
  CREATED_AT = 'created_at',
  FINALIZED_AT = 'finalized_at',
  TERMINATED_AT = 'terminated_at',
}

export class ConsentQueryDto {
  @ApiPropertyOptional({
    description: 'Page number for pagination (starts at 1)',
    default: 1,
    example: 1,
  })
  @IsOptional()
  @Transform(emptyToNumber)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({
    description: 'Number of records per page (default 30, max 100)',
    default: 30,
    example: 30,
  })
  @IsOptional()
  @Transform(emptyToNumber)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 30;

  @ApiPropertyOptional({
    enum: ConsentStatus,
    description: 'Filter by current consent status',
    example: ConsentStatus.PendingApproval,
  })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsEnum(ConsentStatus)
  status?: ConsentStatus;

  @ApiPropertyOptional({
    enum: ConsentStep,
    description: 'Filter by current active step in the workflow',
    example: ConsentStep.Approval,
  })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsEnum(ConsentStep)
  current_step?: ConsentStep;

  @ApiPropertyOptional({
    enum: ConsentEntityType,
    description: 'Filter by entity type (Order, Vendor, Driver, Vehicle, Subscription, ManualPackage, ServiceLocation)',
    example: ConsentEntityType.Order,
  })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsEnum(ConsentEntityType)
  entity_type?: ConsentEntityType;

  @ApiPropertyOptional({
    enum: ConsentType,
    description: 'Filter by consent type (OrderEdit, OrderClosure, NewOrder, etc.)',
    example: ConsentType.OrderEdit,
  })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsEnum(ConsentType)
  consent_type?: ConsentType;

  @ApiPropertyOptional({
    description: 'Filter by related entity numeric ID (e.g. order_id)',
    example: 42,
  })
  @IsOptional()
  @Transform(emptyToNumber)
  @IsInt()
  entity_id?: number;

  @ApiPropertyOptional({
    description: 'Filter by creator ID',
    example: 2,
  })
  @IsOptional()
  @Transform(emptyToNumber)
  @IsInt()
  created_by_id?: number;

  @ApiPropertyOptional({
    enum: Role,
    description: 'Filter by creator role (Admin, SuperAdmin, Vendor, etc.)',
  })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsEnum(Role)
  created_by_role?: Role;

  @ApiPropertyOptional({
    enum: ConsentDateFilterField,
    default: ConsentDateFilterField.CREATED_AT,
    description: 'Field to apply date range filter against',
  })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsEnum(ConsentDateFilterField)
  date_filter_by?: ConsentDateFilterField = ConsentDateFilterField.CREATED_AT;

  @ApiPropertyOptional({
    description: 'Start date in ISO format',
    example: '2026-01-01T00:00:00.000Z',
  })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsString()
  start_date?: string;

  @ApiPropertyOptional({
    description: 'End date in ISO format',
    example: '2026-12-31T23:59:59.999Z',
  })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsString()
  end_date?: string;

  @ApiPropertyOptional({
    description: 'Search across consent ID, formated_id, title, description, or entity_id',
    example: 'CNS0000001',
  })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsString()
  search?: string;
}

export class GroupedConsentDto {
  @ApiPropertyOptional({
    enum: ConsentEntityType,
    description: 'Target parent entity type (Order, Vendor, Driver, Vehicle, Subscription, ManualPackage, ServiceLocation)',
    example: ConsentEntityType.Order,
  })
  @IsOptional()
  @IsEnum(ConsentEntityType)
  entity_type?: ConsentEntityType;

  @ApiPropertyOptional({
    description: 'Target parent entity numeric ID (e.g. order_id, vendor_id)',
    example: 42,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  entity_id?: number;
}
