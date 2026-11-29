import { Injectable, Logger } from '@nestjs/common';
import { OrderActivityType, Prisma, Role } from '@prisma/client';
import { PrismaService } from 'src/core/prisma/prisma.service';

export interface LogOrderActivityParams {
  orderId: number;
  activityType: OrderActivityType;
  title: string;
  remarks?: string | null;
  actorId?: number | null;
  actorRole?: Role | null;
  actorName?: string | null;
  metadata?: Record<string, any> | null;
}

/**
 * Centralized service for recording and querying human-readable order lifecycle activities.
 */
@Injectable()
export class OrderActivityService {
  private readonly logger = new Logger(OrderActivityService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Inserts an activity log entry, optionally participating in an active Prisma transaction.
   * Resolves `actorName` automatically when `actorId` and `actorRole` are provided without a name.
   */
  async logActivity(
    params: LogOrderActivityParams,
    tx?: Prisma.TransactionClient,
  ): Promise<void> {
    const db = tx ?? this.prisma;
    const actorName =
      params.actorName ??
      (params.actorId && params.actorRole
        ? await this.resolveActorName(params.actorId, params.actorRole, db)
        : null);

    await db.order_activity_log.create({
      data: {
        order_id: params.orderId,
        activity_type: params.activityType,
        title: params.title,
        remarks: params.remarks ?? null,
        actor_id: params.actorId ?? null,
        actor_role: params.actorRole ?? null,
        actor_name: actorName,
        metadata: (params.metadata as Prisma.InputJsonValue) ?? Prisma.JsonNull,
      },
    });
  }

  /**
   * Best-effort activity logger that never aborts the caller flow if logging fails.
   */
  async logActivitySafe(
    params: LogOrderActivityParams,
    tx?: Prisma.TransactionClient,
  ): Promise<void> {
    try {
      await this.logActivity(params, tx);
    } catch (error) {
      this.logger.warn(
        `Failed to record order activity '${params.activityType}' for order #${params.orderId}: ${(error as Error).message}`,
      );
    }
  }

  /**
   * Fetches chronological activity logs for an order (newest first).
   */
  async getOrderActivitiesAsync(orderId: number) {
    return this.prisma.order_activity_log.findMany({
      where: { order_id: orderId },
      orderBy: { created_at: 'desc' },
    });
  }

  private async resolveActorName(
    actorId: number,
    actorRole: Role,
    db: Prisma.TransactionClient | PrismaService,
  ): Promise<string | null> {
    switch (actorRole) {
      case Role.Admin:
      case Role.SuperAdmin: {
        const admin = await db.admin.findUnique({
          where: { id: actorId },
          select: { name: true },
        });
        return admin?.name ?? null;
      }
      case Role.Vendor: {
        const vendor = await db.vendor.findUnique({
          where: { id: actorId },
          select: { vendor_name: true, organization_name: true },
        });
        return vendor?.vendor_name || vendor?.organization_name || null;
      }
      case Role.Driver: {
        const driver = await db.driver.findUnique({
          where: { id: actorId },
          select: { driver_name: true },
        });
        return driver?.driver_name ?? null;
      }
      case Role.Customer: {
        const customer = await db.customer.findUnique({
          where: { id: actorId },
          select: { full_name: true },
        });
        return customer?.full_name ?? null;
      }
      case Role.Dealer: {
        const dealer = await db.dealer.findUnique({
          where: { id: actorId },
          select: { email: true },
        });
        return dealer?.email ?? null;
      }
      default:
        return null;
    }
  }
}
