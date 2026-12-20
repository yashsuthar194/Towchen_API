import { IsNumber, IsOptional, IsString, Min } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';

export class DisputeActionDto {
  @ApiPropertyOptional({
    description: 'Optional resolved amount (supports numeric or numeric string values such as "666")',
    example: 350.0,
  })
  @IsOptional()
  @Transform(({ value }) => {
    if (typeof value === 'string') {
      const trimmed = value.trim();
      return trimmed === '' ? NaN : Number(trimmed);
    }
    return value;
  })
  @IsNumber()
  @Min(0)
  resolved_amount?: number;

  @ApiPropertyOptional({
    description: 'Remarks or justification for the approval / finalization action',
    example: 'Approved dispute based on verified receipt and route tracking.',
  })
  @IsOptional()
  @IsString()
  remarks?: string;
}
