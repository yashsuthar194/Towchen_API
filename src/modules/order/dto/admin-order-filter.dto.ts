import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsOptional, IsString } from 'class-validator';
import { PaginationQueryDto } from 'src/core/response/dto/pagination.dto';
import { emptyToUndefined } from 'src/core/utils/dto-transform.util';

export class AdminOrderFilterDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    description:
      'Search key: searches Order ID (e.g. "ORD-10023", 10023), Vehicle Number (e.g. "MH01AB1234" or "MH 01"), customer name/phone, driver, vendor, or location',
    example: 'ORD-10023',
  })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsString()
  search?: string;
}
