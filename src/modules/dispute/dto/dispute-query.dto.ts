import { IsOptional, IsString } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { PaginationQueryDto } from 'src/core/response/dto/pagination.dto';
import { emptyToUndefined } from 'src/core/utils/dto-transform.util';

export class DisputeQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    description: 'Search across dispute ID, formated_id, description, order ID, or vendor name/phone',
    example: 'DSP0000001',
  })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsString()
  search?: string;
}
