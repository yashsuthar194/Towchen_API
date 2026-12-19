import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsOptional, IsString } from 'class-validator';
import { PaginationQueryDto } from 'src/core/response/dto/pagination.dto';
import { emptyToUndefined } from 'src/core/utils/dto-transform.util';

export class ServiceLocationFilterDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    description:
      'Search across ID, location name, address, area, city, state, pincode, landmark, or place_id',
    example: 'Naroda',
  })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsString()
  search?: string;
}
