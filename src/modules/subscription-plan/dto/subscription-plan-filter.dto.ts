import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsOptional, IsString } from 'class-validator';
import { PaginationQueryDto } from '../../../core/response/dto/pagination.dto';
import { emptyToUndefined } from '../../../core/utils/dto-transform.util';

export class SubscriptionPlanFilterDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    description: 'Search by plan ID or plan name',
    example: 'Gold',
  })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsString()
  search?: string;
}
