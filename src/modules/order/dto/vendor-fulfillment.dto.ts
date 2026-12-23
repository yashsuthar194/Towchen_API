import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsArray,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import { emptyToUndefined } from 'src/core/utils/dto-transform.util';
import {
  VendorFulfillmentEntityType,
  VendorFulfillmentImageCategory,
} from 'src/shared/helper/vendor-fulfillment.helper';
import { OrderDetailDto } from './order-detail.dto';
import { LeadOrderDetailDto } from '../../lead-order/dto/lead-order-detail.dto';

export class DeleteFulfillmentImagesDto {
  @ApiPropertyOptional({
    description: 'Single image URL to delete from the category',
    example: 'https://cdn.example.com/order/42/vendor/pre-pickup/0/photo.png',
  })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsString()
  url?: string;

  @ApiPropertyOptional({
    description: 'One or more image URLs to delete from the category',
    type: [String],
    example: ['https://cdn.example.com/order/42/vendor/pre-pickup/0/photo.png'],
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  urls?: string[];
}

export class UpdateVendorFulfillmentTimestampsDto {
  @ApiPropertyOptional({
    description: 'Start time in ISO 8601 format',
    example: '2026-12-23T10:00:00.000Z',
  })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsString()
  start_time?: string;

  @ApiPropertyOptional({
    description: 'Pickup time in ISO 8601 format',
    example: '2026-12-23T10:30:00.000Z',
  })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsString()
  pickup_time?: string;

  @ApiPropertyOptional({
    description: 'Drop / completion time in ISO 8601 format (saved as completion_time)',
    example: '2026-12-23T11:45:00.000Z',
  })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsString()
  drop_time?: string;

  @ApiPropertyOptional({
    description: 'Alias for drop_time in ISO 8601 format',
    example: '2026-12-23T11:45:00.000Z',
  })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsString()
  completion_time?: string;

  @ApiPropertyOptional({
    description: 'Optional vendor remarks for the update/completion',
    example: 'Completed by vendor on behalf of driver after customer drop confirmation.',
  })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsString()
  @MaxLength(2000)
  remarks?: string;
}

export class VendorCompleteFulfillmentDto extends UpdateVendorFulfillmentTimestampsDto {}

export class SaveVendorFulfillmentDto extends UpdateVendorFulfillmentTimestampsDto {}

export class VendorUnifiedFulfillmentResponseDto {
  @ApiProperty({ enum: VendorFulfillmentEntityType })
  entity_type: VendorFulfillmentEntityType;

  @ApiProperty({ example: 55 })
  id: number;

  @ApiProperty({ example: true })
  completed: boolean;

  @ApiPropertyOptional({ type: () => OrderDetailDto, nullable: true })
  order?: OrderDetailDto | null;

  @ApiPropertyOptional({ type: () => LeadOrderDetailDto, nullable: true })
  lead?: LeadOrderDetailDto | null;
}

export class VendorFulfillmentImageMutationResponseDto {
  @ApiProperty({ enum: VendorFulfillmentImageCategory })
  category: VendorFulfillmentImageCategory;

  @ApiProperty({
    description: 'Current aggregated list of image URLs in this category after the mutation',
    type: [String],
  })
  urls: string[];

  @ApiPropertyOptional({
    description: 'Newly uploaded URLs (present on upload)',
    type: [String],
  })
  added_urls?: string[];

  @ApiPropertyOptional({
    description: 'Removed URLs (present on delete)',
    type: [String],
  })
  removed_urls?: string[];
}
