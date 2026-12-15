import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsArray, ValidateNested } from 'class-validator';
import { IncludedRoadsideServiceDto } from './create-dealer-package-plan.dto';

export class UpdateIncludedServicesDto {
  @ApiProperty({
    type: [IncludedRoadsideServiceDto],
    description: 'Full list of included roadside services for this plan',
  })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => IncludedRoadsideServiceDto)
  included_services: IncludedRoadsideServiceDto[];
}
