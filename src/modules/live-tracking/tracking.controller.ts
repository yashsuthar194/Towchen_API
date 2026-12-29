import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { TrackingTargetType } from '@prisma/client';
import { JwtAuthGuard } from 'src/services/jwt/guards/jwt-auth.guard';
import { DriverGuard } from 'src/services/jwt/guards/driver.guard';
import { CallerService } from 'src/services/jwt/caller.service';
import { ResponseDto } from 'src/core/response/dto/response.dto';
import { NoLog } from '../log/decorators/no-log.decorator';
import { PingResult, TrackingService } from './tracking.service';
import {
  DriverLocationBatchDto,
  DriverLocationPingDto,
} from './dto/driver-location-ping.dto';
import { TrackingPointActionDto } from './dto/tracking-phase.dto';

@ApiTags('Live Tracking')
@ApiBearerAuth('JWT-auth')
@UseGuards(JwtAuthGuard)
@Controller('tracking')
export class TrackingController {
  constructor(
    private readonly trackingService: TrackingService,
    private readonly callerService: CallerService,
  ) {}

  @Post('location')
  @NoLog()
  @UseGuards(DriverGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Fallback single GPS ping upload (Driver only, @NoLog)',
    description: 'Use when WebSocket `/tracking` is temporarily unavailable.',
  })
  async uploadLocationFallback(@Body() dto: DriverLocationPingDto) {
    const driverId = this.callerService.getUserId();
    const result = await this.trackingService.handleDriverLocationPingAsync(driverId, dto);
    return ResponseDto.success('Location ping processed', result);
  }

  @Post('location/batch')
  @NoLog()
  @UseGuards(DriverGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Fallback batch GPS upload for offline-queued points (Driver only, @NoLog)',
    description: 'Flushes up to 100 queued GPS points after connectivity recovers.',
  })
  async uploadLocationBatchFallback(@Body() dto: DriverLocationBatchDto) {
    const driverId = this.callerService.getUserId();
    const results: PingResult[] = [];
    for (const point of dto.points) {
      results.push(await this.trackingService.handleDriverLocationPingAsync(driverId, point));
    }
    const accepted = results.filter((r) => r.accepted).length;
    return ResponseDto.success('Location batch processed', {
      total: results.length,
      accepted,
    });
  }

  @Post('fleet/active')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Get active on-duty driver live locations (Admin or Vendor only)',
  })
  async getActiveFleet() {
    const actor = {
      id: this.callerService.getUserId(),
      role: this.callerService.getUserType()!,
    };
    const drivers = await this.trackingService.getActiveFleetForUserAsync(actor);
    return ResponseDto.retrieved('Active fleet retrieved successfully', drivers);
  }

  @Get(':targetType/:targetId')
  @ApiOperation({
    summary: 'Get live tracking hydration snapshot (ownership-checked)',
  })
  @ApiParam({ name: 'targetType', enum: TrackingTargetType, example: 'ORDER' })
  @ApiParam({ name: 'targetId', example: 101 })
  async getSnapshot(
    @Param('targetType') rawTargetType: string,
    @Param('targetId', ParseIntPipe) targetId: number,
  ) {
    const targetType = this.parseTargetType(rawTargetType);
    const actor = {
      id: this.callerService.getUserId(),
      role: this.callerService.getUserType()!,
    };
    const snapshot = await this.trackingService.getSnapshotForUserAsync(
      actor,
      targetType,
      targetId,
    );
    return ResponseDto.retrieved('Tracking snapshot retrieved successfully', snapshot);
  }

  @Post(':targetType/:targetId/arrived')
  @UseGuards(DriverGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Confirm driver arrival at pickup or dropoff location (Driver only)',
  })
  @ApiParam({ name: 'targetType', enum: TrackingTargetType, example: 'ORDER' })
  @ApiParam({ name: 'targetId', example: 101 })
  async markArrived(
    @Param('targetType') rawTargetType: string,
    @Param('targetId', ParseIntPipe) targetId: number,
  ) {
    const targetType = this.parseTargetType(rawTargetType);
    const driverId = this.callerService.getUserId();
    const snapshot = await this.trackingService.markArrivedAsync(
      driverId,
      targetType,
      targetId,
    );
    return ResponseDto.updated('Arrival confirmed successfully', snapshot);
  }

  @Post(':targetType/:targetId/start-dropoff')
  @UseGuards(DriverGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Start Dropoff navigation leg for FourWay order (Driver only)',
    description:
      'Sets `order.pickup_time`, transitions `tracking_phase` to `EN_ROUTE_TO_DROP`, ' +
      'computes a fresh route to Drop location, and broadcasts to customer and driver.',
  })
  @ApiParam({ name: 'targetType', enum: TrackingTargetType, example: 'ORDER' })
  @ApiParam({ name: 'targetId', example: 101 })
  async startDropoff(
    @Param('targetType') rawTargetType: string,
    @Param('targetId', ParseIntPipe) targetId: number,
    @Body() dto?: TrackingPointActionDto,
  ) {
    const targetType = this.parseTargetType(rawTargetType);
    const driverId = this.callerService.getUserId();
    const origin =
      typeof dto?.lat === 'number' && typeof dto?.lng === 'number'
        ? { lat: dto.lat, lng: dto.lng }
        : undefined;
    const snapshot = await this.trackingService.startDropoffLegAsync(
      driverId,
      targetType,
      targetId,
      origin,
    );
    return ResponseDto.updated('Dropoff navigation started successfully', snapshot);
  }

  @Post(':targetType/:targetId/reroute')
  @UseGuards(DriverGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Force immediate route recompute (Driver only, 15s cooldown)',
  })
  @ApiParam({ name: 'targetType', enum: TrackingTargetType, example: 'ORDER' })
  @ApiParam({ name: 'targetId', example: 101 })
  async forceReroute(
    @Param('targetType') rawTargetType: string,
    @Param('targetId', ParseIntPipe) targetId: number,
    @Body() dto?: TrackingPointActionDto,
  ) {
    const targetType = this.parseTargetType(rawTargetType);
    const driverId = this.callerService.getUserId();
    const origin =
      typeof dto?.lat === 'number' && typeof dto?.lng === 'number'
        ? { lat: dto.lat, lng: dto.lng, heading: dto.heading }
        : undefined;
    const snapshot = await this.trackingService.forceRerouteAsync(
      driverId,
      targetType,
      targetId,
      origin,
    );
    return ResponseDto.updated('Route refreshed successfully', snapshot);
  }

  @Get(':targetType/:targetId/history')
  @ApiOperation({
    summary: 'Get breadcrumb GPS history for replay / KmDispute (Admin or owning Vendor)',
  })
  @ApiParam({ name: 'targetType', enum: TrackingTargetType, example: 'ORDER' })
  @ApiParam({ name: 'targetId', example: 101 })
  async getHistory(
    @Param('targetType') rawTargetType: string,
    @Param('targetId', ParseIntPipe) targetId: number,
  ) {
    const targetType = this.parseTargetType(rawTargetType);
    const actor = {
      id: this.callerService.getUserId(),
      role: this.callerService.getUserType()!,
    };
    const history = await this.trackingService.getHistoryForUserAsync(
      actor,
      targetType,
      targetId,
    );
    return ResponseDto.retrieved('Tracking history retrieved successfully', history);
  }

  @Get(':targetType/:targetId/summary')
  @ApiOperation({
    summary: 'Get GPS-driven km summary vs quoted km for DMS KmDispute (Admin or owning Vendor)',
  })
  @ApiParam({ name: 'targetType', enum: TrackingTargetType, example: 'ORDER' })
  @ApiParam({ name: 'targetId', example: 101 })
  async getDistanceSummary(
    @Param('targetType') rawTargetType: string,
    @Param('targetId', ParseIntPipe) targetId: number,
  ) {
    const targetType = this.parseTargetType(rawTargetType);
    const actor = {
      id: this.callerService.getUserId(),
      role: this.callerService.getUserType()!,
    };
    const summary = await this.trackingService.getDistanceSummaryForUserAsync(
      actor,
      targetType,
      targetId,
    );
    return ResponseDto.retrieved('Tracking distance summary retrieved successfully', summary);
  }

  private parseTargetType(raw: string): TrackingTargetType {
    const normalized = raw?.toUpperCase() as TrackingTargetType;
    if (!Object.values(TrackingTargetType).includes(normalized)) {
      throw new BadRequestException(
        `Invalid targetType "${raw}". Expected one of: ${Object.values(TrackingTargetType).join(', ')}`,
      );
    }
    return normalized;
  }
}
