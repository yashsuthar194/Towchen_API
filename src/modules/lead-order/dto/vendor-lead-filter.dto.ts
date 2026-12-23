import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsEnum, IsOptional, IsString } from 'class-validator';
import { PaginationQueryDto } from 'src/core/response/dto/pagination.dto';
import { emptyToUndefined } from 'src/core/utils/dto-transform.util';
import { OrderPaginationMetaDto } from '../../order/dto/order-list-response.dto';
import { LeadOrderDetailDto } from './lead-order-detail.dto';

export enum VendorLeadActiveTab {
  New = 'New',
  Booked = 'Booked',
  Assigned = 'Assigned',
  OtpPending = 'OtpPending',
  InProgress = 'InProgress',
  Completed = 'Completed',
  Closed = 'Closed',
  Cancelled = 'Cancelled',
}

const LEAD_TAB_ALIASES: Record<string, VendorLeadActiveTab> = {
  new: VendorLeadActiveTab.New,
  booked: VendorLeadActiveTab.Booked,
  assigned: VendorLeadActiveTab.Assigned,
  otppending: VendorLeadActiveTab.OtpPending,
  otp_pending: VendorLeadActiveTab.OtpPending,
  inprogress: VendorLeadActiveTab.InProgress,
  in_progress: VendorLeadActiveTab.InProgress,
  'in-progress': VendorLeadActiveTab.InProgress,
  'in progress': VendorLeadActiveTab.InProgress,
  completed: VendorLeadActiveTab.Completed,
  closed: VendorLeadActiveTab.Closed,
  cancelled: VendorLeadActiveTab.Cancelled,
  canceled: VendorLeadActiveTab.Cancelled,
};

export function normalizeVendorLeadActiveTab(value: unknown): unknown {
  const normalized = emptyToUndefined({ value });
  if (typeof normalized !== 'string') return normalized;
  return LEAD_TAB_ALIASES[normalized.toLowerCase()] ?? normalized;
}

export class VendorLeadListFilterDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    description:
      'Search key: searches Lead ID (e.g. "LED0000001", "LDO0000001", or numeric ID), customer name/phone, driver name/phone, vehicle reg, or start/end location',
    example: 'LED0000001',
  })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsString()
  search?: string;

  @ApiPropertyOptional({
    description:
      'Filter leads by active tab (`New`, `Booked`, `Assigned`, `OtpPending`, `InProgress`, `Completed`, `Closed`, `Cancelled`).',
    enum: VendorLeadActiveTab,
    example: VendorLeadActiveTab.Booked,
  })
  @IsOptional()
  @Transform(({ value }) => normalizeVendorLeadActiveTab(value))
  @IsEnum(VendorLeadActiveTab)
  active_tab?: VendorLeadActiveTab;
}

export class PaginatedVendorLeadListResponseDto {
  @ApiProperty({ type: [LeadOrderDetailDto] })
  items: LeadOrderDetailDto[];

  @ApiProperty({ type: OrderPaginationMetaDto })
  pagination: OrderPaginationMetaDto;
}
