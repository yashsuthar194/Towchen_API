import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsInt, IsOptional, Min } from 'class-validator';
import { emptyToNumber } from 'src/core/utils/dto-transform.util';

export class PaginationQueryDto {
  @ApiPropertyOptional({
    example: 1,
    default: 1,
    description: 'Page number for pagination (starts at 1)',
  })
  @IsOptional()
  @Transform(emptyToNumber)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({
    example: 30,
    default: 30,
    description: 'Number of records per page (default 30, max 100)',
  })
  @IsOptional()
  @Transform(emptyToNumber)
  @IsInt()
  @Min(1)
  limit?: number = 30;
}

export class PaginationMetaDto {
  @ApiProperty({ example: 1 })
  page: number;

  @ApiProperty({ example: 30 })
  limit: number;

  @ApiProperty({ example: 45 })
  total: number;

  @ApiProperty({ example: 2 })
  total_pages: number;
}
