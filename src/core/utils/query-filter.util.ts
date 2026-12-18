import { Prisma } from '@prisma/client';

/** Normalizes page & limit with default limit 30 and max 100. */
export function normalizePagination(pageInput?: number, limitInput?: number) {
  const page = Math.max(1, Number(pageInput) || 1);
  const limit = Math.min(100, Math.max(1, Number(limitInput) || 30));
  const skip = (page - 1) * limit;
  return { page, limit, skip };
}

/** Builds standard pagination metadata matching POST /admin/order/list. */
export function buildPaginationMeta(page: number, limit: number, total: number) {
  return {
    page,
    limit,
    total,
    total_pages: Math.ceil(total / limit) || 1,
  };
}

/** Builds a Prisma DateTimeFilter from optional ISO start_date / end_date strings. */
export function buildDateRange(
  startDate?: string,
  endDate?: string,
): Prisma.DateTimeFilter | undefined {
  const range: Prisma.DateTimeFilter = {};
  if (startDate?.trim()) {
    const start = new Date(startDate.trim());
    if (!isNaN(start.getTime())) range.gte = start;
  }
  if (endDate?.trim()) {
    const end = new Date(endDate.trim());
    if (!isNaN(end.getTime())) range.lte = end;
  }
  return Object.keys(range).length > 0 ? range : undefined;
}

/** Builds a Prisma Float/Int range filter from optional min/max bounds. */
export function buildNumericRange(
  min?: number,
  max?: number,
): { gte?: number; lte?: number } | undefined {
  const range: { gte?: number; lte?: number } = {};
  if (min !== undefined && min !== null && !Number.isNaN(min)) range.gte = min;
  if (max !== undefined && max !== null && !Number.isNaN(max)) range.lte = max;
  return Object.keys(range).length > 0 ? range : undefined;
}

/** Extracts a positive integer if the search term is purely numeric (or ends in digits after prefix). */
export function parseSearchNumericId(search: string): number | null {
  const trimmed = search.trim();
  if (/^\d+$/.test(trimmed)) {
    const n = Number(trimmed);
    return Number.isSafeInteger(n) && n > 0 ? n : null;
  }
  return null;
}
