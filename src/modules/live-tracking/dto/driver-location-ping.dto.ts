import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsNumber,
  IsOptional,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { TrackingTargetType } from '@prisma/client';

export class DriverLocationPingDto {
  @ApiPropertyOptional({ enum: TrackingTargetType, default: TrackingTargetType.ORDER })
  @IsOptional()
  @IsEnum(TrackingTargetType)
  targetType?: TrackingTargetType;

  @ApiPropertyOptional({ example: 101 })
  @IsOptional()
  @IsInt()
  @Min(1)
  targetId?: number;

  @ApiProperty({ example: 23.0225 })
  @IsNumber()
  @Min(-90)
  @Max(90)
  lat: number;

  @ApiProperty({ example: 72.5714 })
  @IsNumber()
  @Min(-180)
  @Max(180)
  lng: number;

  @ApiPropertyOptional({ description: 'Bearing in degrees (0-360)', example: 185 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(360)
  h?: number;

  @ApiPropertyOptional({ description: 'Speed in meters/second', example: 11.4 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(100)
  s?: number;

  @ApiPropertyOptional({ description: 'Horizontal accuracy in meters', example: 8.5 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(5000)
  a?: number;

  @ApiProperty({ description: 'Device GPS timestamp in epoch milliseconds', example: 1798498100000 })
  @IsNumber()
  @Min(0)
  ts: number;

  @ApiProperty({ description: 'Strictly increasing sequence number per tracking session', example: 42 })
  @IsInt()
  @Min(0)
  seq: number;
}

export class DriverLocationBatchDto {
  @ApiProperty({ type: [DriverLocationPingDto] })
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => DriverLocationPingDto)
  points: DriverLocationPingDto[];
}

export class DriverDutyDto {
  @ApiProperty({ example: true })
  @IsBoolean()
  isOnDuty: boolean;

  @ApiPropertyOptional({ example: 23.0225 })
  @IsOptional()
  @IsNumber()
  @Min(-90)
  @Max(90)
  lat?: number;

  @ApiPropertyOptional({ example: 72.5714 })
  @IsOptional()
  @IsNumber()
  @Min(-180)
  @Max(180)
  lng?: number;
}
