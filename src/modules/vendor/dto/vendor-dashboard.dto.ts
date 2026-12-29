import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsDateString, IsOptional } from 'class-validator';
import { emptyToUndefined } from 'src/core/utils/dto-transform.util';

/**
 * Optional date-range filter query parameters for the vendor dashboard.
 * Applies to transactional metrics (orders, manual orders, and leads) via `created_at`.
 */
export class VendorDashboardQueryDto {
  @ApiPropertyOptional({
    description:
      'Optional inclusive start date (ISO 8601 date or datetime, e.g. `2026-12-01` or `2026-12-01T00:00:00.000Z`). Filters orders, manual orders, and leads by `created_at`.',
    example: '2026-12-01',
  })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsDateString()
  start_date?: string;

  @ApiPropertyOptional({
    description:
      'Optional inclusive end date (ISO 8601 date or datetime, e.g. `2026-12-31` or `2026-12-31T23:59:59.999Z`). Date-only values include the full day until `23:59:59.999Z`.',
    example: '2026-12-31',
  })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsDateString()
  end_date?: string;
}

export class VendorDashboardOrdersDto {
  @ApiProperty({ description: 'Orders with status New', example: 100 })
  new_orders: number;

  @ApiProperty({ description: 'Orders with status Assigned', example: 100 })
  assigned_orders: number;

  @ApiProperty({ description: 'Orders with status InProgress', example: 100 })
  in_progress_orders: number;

  @ApiProperty({ description: 'Orders with status Completed', example: 100 })
  completed_orders: number;

  @ApiProperty({ description: 'Orders with status Closed', example: 100 })
  closed_orders: number;

  @ApiProperty({
    description: 'Manual package orders assigned to this vendor (`admin_package_order`)',
    example: 100,
  })
  manual_orders: number;
}

export class VendorDashboardLeadsDto {
  @ApiProperty({ description: 'Leads with status New', example: 100 })
  new_leads: number;

  @ApiProperty({ description: 'Leads with order_status Assigned', example: 100 })
  assigned_leads: number;

  @ApiProperty({ description: 'Leads with order_status InProgress', example: 100 })
  in_progress_leads: number;

  @ApiProperty({
    description: 'Leads with status Completed or order_status Completed',
    example: 100,
  })
  completed_leads: number;

  @ApiProperty({ description: 'Leads with order_status Closed', example: 100 })
  closed_leads: number;
}

export class VendorDashboardTeamManagementDto {
  @ApiProperty({
    description: 'Total active (non-deleted) drivers belonging to this vendor',
    example: 100,
  })
  my_team: number;
}

export class VendorDashboardVehicleManagementDto {
  @ApiProperty({
    description: 'Total active (non-deleted) vehicles belonging to this vendor',
    example: 100,
  })
  my_vehicles: number;
}

export class VendorDashboardRatingsDto {
  @ApiProperty({
    description:
      'Vendor rating computed as the mean of active rated drivers\' average_rating (0 when no rated drivers exist)',
    example: 4.5,
  })
  my_ratings: number;
}

/**
 * Response payload for `GET /vendor/dashboard`.
 */
export class VendorDashboardResponseDto {
  @ApiProperty({ type: VendorDashboardOrdersDto })
  orders: VendorDashboardOrdersDto;

  @ApiProperty({ type: VendorDashboardLeadsDto })
  leads: VendorDashboardLeadsDto;

  @ApiProperty({ type: VendorDashboardTeamManagementDto })
  team_management: VendorDashboardTeamManagementDto;

  @ApiProperty({ type: VendorDashboardVehicleManagementDto })
  vehicle_management: VendorDashboardVehicleManagementDto;

  @ApiProperty({ type: VendorDashboardRatingsDto })
  ratings: VendorDashboardRatingsDto;
}
