import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsOptional, IsString } from 'class-validator';
import { PaginationQueryDto } from 'src/core/response/dto/pagination.dto';
import { emptyToUndefined } from 'src/core/utils/dto-transform.util';

export class VendorListFilterDto extends PaginationQueryDto {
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
