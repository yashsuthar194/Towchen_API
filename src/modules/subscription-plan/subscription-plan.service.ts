import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../core/prisma/prisma.service';
import { CreateSubscriptionPlanDto } from './dto/create-subscription-plan.dto';
import { UpdateSubscriptionPlanDto } from './dto/update-subscription-plan.dto';
import { SubscriptionPlanFilterDto } from './dto/subscription-plan-filter.dto';
import {
  buildDateRange,
  buildNumericRange,
  buildPaginationMeta,
  normalizePagination,
  parseSearchNumericId,
} from '../../core/utils/query-filter.util';

@Injectable()
export class SubscriptionPlanService {
  constructor(private readonly prisma: PrismaService) {}

  async createPlanAsync(dto: CreateSubscriptionPlanDto) {
    return this.prisma.subscription_plan.create({
      data: {
        name: dto.name,
        pricing: dto.pricing,
        plan_period_months: dto.plan_period_months,
        incidents: dto.incidents,
        distance_km: dto.distance_km,
        vehicle_type: dto.vehicle_type,
      },
    });
  }

  async findAllActiveAsync() {
    return this.prisma.subscription_plan.findMany({
      where: { is_active: true },
    });
  }

  async findAllAsync(filter: SubscriptionPlanFilterDto = {}) {
    const { page, limit, skip } = normalizePagination(filter.page, filter.limit);

    const where: Prisma.subscription_planWhereInput = {};
    if (filter.vehicle_type) where.vehicle_type = filter.vehicle_type;
    if (filter.is_active !== undefined) where.is_active = filter.is_active;
    if (filter.plan_period_months !== undefined) {
      where.plan_period_months = filter.plan_period_months;
    }

    const priceRange = buildNumericRange(filter.min_price, filter.max_price);
    if (priceRange) where.pricing = priceRange;

    const incidentsRange = buildNumericRange(filter.min_incidents, filter.max_incidents);
    if (incidentsRange) where.incidents = incidentsRange;

    const distanceRange = buildNumericRange(filter.min_distance_km, filter.max_distance_km);
    if (distanceRange) where.distance_km = distanceRange;

    const createdRange = buildDateRange(filter.start_date, filter.end_date);
    if (createdRange) where.created_at = createdRange;

    if (filter.search?.trim()) {
      const q = filter.search.trim();
      const numericId = parseSearchNumericId(q);
      const orConditions: Prisma.subscription_planWhereInput[] = [
        { name: { contains: q, mode: 'insensitive' } },
      ];
      if (numericId) orConditions.push({ id: numericId });
      where.AND = [{ OR: orConditions }];
    }

    const [total, items] = await Promise.all([
      this.prisma.subscription_plan.count({ where }),
      this.prisma.subscription_plan.findMany({
        where,
        skip,
        take: limit,
        orderBy: { id: 'desc' },
      }),
    ]);

    return {
      items,
      pagination: buildPaginationMeta(page, limit, total),
    };
  }

  async findOneAsync(id: number) {
    const plan = await this.prisma.subscription_plan.findUnique({
      where: { id },
    });
    if (!plan) {
      throw new NotFoundException(`Subscription plan with ID ${id} not found`);
    }
    return plan;
  }

  async updatePlanAsync(id: number, dto: UpdateSubscriptionPlanDto) {
    await this.findOneAsync(id); // Ensure it exists
    return this.prisma.subscription_plan.update({
      where: { id },
      data: {
        ...dto,
      },
    });
  }

  async deletePlanAsync(id: number) {
    await this.findOneAsync(id); // Ensure it exists
    return this.prisma.subscription_plan.delete({
      where: { id },
    });
  }
}
