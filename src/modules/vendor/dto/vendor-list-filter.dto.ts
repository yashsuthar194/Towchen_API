import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Min,
} from 'class-validator';
import { OrganizationType, VendorStatus } from '@prisma/client';
import {
  emptyToBoolean,
  emptyToNumber,
  emptyToUndefined,
} from 'src/core/utils/dto-transform.util';

export class VendorListFilterDto {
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

  @ApiPropertyOptional({ enum: VendorStatus, description: 'Filter by vendor status' })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsEnum(VendorStatus)
  status?: VendorStatus;

  @ApiPropertyOptional({ enum: OrganizationType, description: 'Filter by organization type' })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsEnum(OrganizationType)
  organization_type?: OrganizationType;

  @ApiPropertyOptional({ description: 'Filter by GST registration flag', example: true })
  @IsOptional()
  @Transform(emptyToBoolean)
  @IsBoolean()
  is_gst_vendor?: boolean;

  @ApiPropertyOptional({ description: 'Filter by email verification status', example: true })
  @IsOptional()
  @Transform(emptyToBoolean)
  @IsBoolean()
  is_email_verified?: boolean;

  @ApiPropertyOptional({ description: 'Filter by mobile verification status', example: true })
  @IsOptional()
  @Transform(emptyToBoolean)
  @IsBoolean()
  is_number_verified?: boolean;

  @ApiPropertyOptional({ description: 'Filter by agreement submission status', example: true })
  @IsOptional()
  @Transform(emptyToBoolean)
  @IsBoolean()
  agreement_status?: boolean;

  @ApiPropertyOptional({ description: 'Filter by approving Admin ID', example: 1 })
  @IsOptional()
  @Transform(emptyToNumber)
  @IsInt()
  approved_by?: number;

  @ApiPropertyOptional({ description: 'Filter vendors offering a specific Service ID', example: 1 })
  @IsOptional()
  @Transform(emptyToNumber)
  @IsInt()
  service_id?: number;

  @ApiPropertyOptional({ description: 'Filter by vendor city', example: 'Ahmedabad' })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsString()
  city?: string;

  @ApiPropertyOptional({ description: 'Filter by vendor state', example: 'Gujarat' })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsString()
  state?: string;

  @ApiPropertyOptional({ description: 'Filter by vendor pincode', example: '380015' })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsString()
  pincode?: string;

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

  @ApiPropertyOptional({
    description:
      'Search across formated_id, numeric id, vendor_name, organization_name, email, mobile_number, gst_number, pan_number, or location',
    example: 'VND0000005',
  })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsString()
  search?: string;
}
