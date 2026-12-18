import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsInt, IsOptional, IsString, Min } from 'class-validator';
import {
  emptyToNumber,
  emptyToUndefined,
} from 'src/core/utils/dto-transform.util';

export class ServiceLocationFilterDto {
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

  @ApiPropertyOptional({ description: 'Filter by city', example: 'Ahmedabad' })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsString()
  city?: string;

  @ApiPropertyOptional({ description: 'Filter by state', example: 'Gujarat' })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsString()
  state?: string;

  @ApiPropertyOptional({ description: 'Filter by pincode', example: '382330' })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsString()
  pincode?: string;

  @ApiPropertyOptional({ description: 'Filter by country', example: 'India' })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsString()
  country?: string;

  @ApiPropertyOptional({ description: 'Filter locations that have pricing configured for a Sub-Service ID', example: 2 })
  @IsOptional()
  @Transform(emptyToNumber)
  @IsInt()
  sub_service_id?: number;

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
    description: 'Search across ID, location name, address, area, city, state, pincode, landmark, or place_id',
    example: 'Naroda',
  })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsString()
  search?: string;
}
