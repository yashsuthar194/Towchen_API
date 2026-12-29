import { IsEnum, IsInt, IsNumber, IsOptional, Max, Min } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { TrackingTargetType } from '@prisma/client';

export class TrackingSubscribePayloadDto {
  @IsEnum(TrackingTargetType)
  targetType: TrackingTargetType;

  @IsInt()
  @Min(1)
  targetId: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  lastSeq?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  routeVersion?: number;
}

export class TrackingPointActionDto {
  @ApiPropertyOptional({ description: 'Optional current driver latitude for immediate route origin' })
  @IsOptional()
  @IsNumber()
  @Min(-90)
  @Max(90)
  lat?: number;

  @ApiPropertyOptional({ description: 'Optional current driver longitude for immediate route origin' })
  @IsOptional()
  @IsNumber()
  @Min(-180)
  @Max(180)
  lng?: number;

  @ApiPropertyOptional({ description: 'Optional current heading (0-360)' })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(360)
  heading?: number;
}
