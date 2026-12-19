import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsEnum, IsInt, IsOptional, IsString } from 'class-validator';
import { ConsentEntityType } from '@prisma/client';
import { PaginationQueryDto } from 'src/core/response/dto/pagination.dto';
import { emptyToUndefined } from 'src/core/utils/dto-transform.util';

export class ConsentQueryDto extends PaginationQueryDto {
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
