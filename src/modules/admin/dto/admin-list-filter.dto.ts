import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsEnum, IsInt, IsOptional, IsString, Min } from 'class-validator';
import { ConsentRole, DisputeRole, Role } from '@prisma/client';
import {
  emptyToNumber,
  emptyToUndefined,
} from 'src/core/utils/dto-transform.util';

export class AdminListFilterDto {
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

  @ApiPropertyOptional({ enum: Role, description: 'Filter by admin role' })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsEnum(Role)
  role?: Role;

  @ApiPropertyOptional({ enum: ConsentRole, description: 'Filter by assigned CMS consent role' })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsEnum(ConsentRole)
  consent_role?: ConsentRole;

  @ApiPropertyOptional({ enum: DisputeRole, description: 'Filter by assigned DMS dispute role' })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsEnum(DisputeRole)
  dispute_role?: DisputeRole;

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

  @ApiPropertyOptional({ description: 'Search by admin ID, name, or email', example: 'admin@towchen.in' })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsString()
  search?: string;
}
