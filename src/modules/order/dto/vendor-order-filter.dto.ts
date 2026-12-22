import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsEnum, IsOptional, IsString } from 'class-validator';
import { PaginationQueryDto } from 'src/core/response/dto/pagination.dto';
import { emptyToUndefined } from 'src/core/utils/dto-transform.util';

export enum VendorOrderActiveTab {
  New = 'New',
  Assigned = 'Assigned',
  InProgress = 'InProgress',
  Completed = 'Completed',
  Closed = 'Closed',
}

const ACTIVE_TAB_ALIASES: Record<string, VendorOrderActiveTab> = {
  new: VendorOrderActiveTab.New,
  assigned: VendorOrderActiveTab.Assigned,
  inprogress: VendorOrderActiveTab.InProgress,
  in_progress: VendorOrderActiveTab.InProgress,
  'in-progress': VendorOrderActiveTab.InProgress,
  'in progress': VendorOrderActiveTab.InProgress,
  completed: VendorOrderActiveTab.Completed,
  closed: VendorOrderActiveTab.Closed,
};

/** Normalizes active_tab string variants (e.g. "Inprogress") to canonical VendorOrderActiveTab values. */
export function normalizeVendorOrderActiveTab(value: unknown): unknown {
  const normalized = emptyToUndefined({ value });
  if (typeof normalized !== 'string') return normalized;
  return ACTIVE_TAB_ALIASES[normalized.toLowerCase()] ?? normalized;
}

export class VendorOrderFilterDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    description:
      'Search key: searches Order ID (e.g. "ORD-10023", 10023), Vehicle Number (e.g. "MH01AB1234" or "MH 01"), customer name/phone, driver, or location',
    example: 'ORD-10023',
  })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsString()
  search?: string;
}

export class VendorOrderListFilterDto extends VendorOrderFilterDto {
  @ApiPropertyOptional({
    description:
      'Filter orders by active tab (`New`, `Assigned`, `InProgress`, `Completed`, `Closed`). Also accepts `Inprogress` as an alias for `InProgress`.',
    enum: VendorOrderActiveTab,
    example: VendorOrderActiveTab.New,
  })
  @IsOptional()
  @Transform(({ value }) => normalizeVendorOrderActiveTab(value))
  @IsEnum(VendorOrderActiveTab)
  active_tab?: VendorOrderActiveTab;
}
