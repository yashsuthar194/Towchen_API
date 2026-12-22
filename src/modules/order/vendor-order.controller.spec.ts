import { ValidationPipe } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Test, TestingModule } from '@nestjs/testing';
import { OrderStatus, OrderType } from '@prisma/client';
import { PrismaService } from 'src/core/prisma/prisma.service';
import { CallerService } from 'src/services/jwt/caller.service';
import { JwtAuthGuard } from 'src/services/jwt/guards/jwt-auth.guard';
import { VendorGuard } from 'src/services/jwt/guards/vendor.guard';
import { AdminGuard } from 'src/services/jwt/guards/admin.guard';
import { StorageService } from 'src/services/storage/storage.service';
import { DispatchService } from '../dispatch/dispatch.service';
import { WalletService } from '../wallet/wallet.service';
import { AdminOrderController } from './admin-order.controller';
import { VendorOrderSearchDto } from './dto/vendor-order-search.dto';
import { OrderActivityService } from './order-activity.service';
import { OrderController } from './order.controller';
import { OrderCreationService } from './order-creation.service';
import { OrderNotificationService } from './order-notification.service';
import { OrderService } from './order.service';
import { VendorOrderController } from './vendor-order.controller';

type FindManyArgs = {
  where: {
    vendor_id?: number;
    AND?: Array<{ OR: Array<Record<string, unknown>> }>;
    status?: unknown;
    locations?: unknown;
  };
  skip?: number;
  take?: number;
  orderBy: Record<string, string>;
};

describe('Vendor order list (search-only)', () => {
  let moduleRef: TestingModule;
  let controller: VendorOrderController;
  let orderService: OrderService;
  let prismaMock: {
    order: {
      count: jest.Mock<Promise<number>, [Record<string, unknown>]>;
      findMany: jest.Mock<Promise<unknown[]>, [FindManyArgs]>;
    };
  };

  beforeEach(async () => {
    prismaMock = {
      order: {
        count: jest
          .fn<Promise<number>, [Record<string, unknown>]>()
          .mockResolvedValue(1),
        findMany: jest
          .fn<Promise<unknown[]>, [FindManyArgs]>()
          .mockResolvedValue([
            {
              id: 101,
              formated_id: 'ORD0000101',
              status: OrderStatus.Assigned,
              type: OrderType.Standard,
              fleet_type: 2,
              customer_id: 11,
              vendor_id: 7,
              driver_id: 12,
              vehicle_id: 8,
              service_id: 1,
              sub_service_id: 2,
              final_amount: 1500,
              discount_amount: 0,
              voucher: null,
              created_at: new Date('2026-12-01T10:00:00.000Z'),
              updated_at: new Date('2026-12-01T10:05:00.000Z'),
              assign_time: null,
              scheduled_order: null,
              start_time: null,
              completion_time: null,
              remarks: null,
              cancel_reason: null,
              is_physical_vcrf_for_pickup: false,
              disputes: [],
              customer: null,
              customer_vehicle: null,
              vendor: null,
              driver: null,
              vehicle: null,
              service: { id: 1, name: 'Towing' },
              sub_service: null,
              locations: [],
            },
          ]),
      },
    };

    moduleRef = await Test.createTestingModule({
      controllers: [VendorOrderController, OrderController, AdminOrderController],
      providers: [
        OrderService,
        { provide: PrismaService, useValue: prismaMock },
        { provide: CallerService, useValue: { getUserId: jest.fn(() => 7) } },
        { provide: WalletService, useValue: {} },
        { provide: OrderNotificationService, useValue: {} },
        { provide: OrderCreationService, useValue: {} },
        { provide: StorageService, useValue: {} },
        { provide: DispatchService, useValue: {} },
        { provide: OrderActivityService, useValue: {} },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(VendorGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(AdminGuard)
      .useValue({ canActivate: () => true })
      .compile();

    controller = moduleRef.get<VendorOrderController>(VendorOrderController);
    orderService = moduleRef.get<OrderService>(OrderService);
  });

  afterEach(async () => {
    await moduleRef.close();
  });

  it('exposes only search in OpenAPI schema for POST /vendor/order/list while keeping page and limit on other list endpoints', async () => {
    const app = moduleRef.createNestApplication();
    await app.init();

    try {
      const swaggerConfig = new DocumentBuilder().setTitle('Test').build();
      const document = SwaggerModule.createDocument(app, swaggerConfig);

      const vendorListRef =
        (
          document.paths['/vendor/order/list']?.post?.requestBody as
            | { content?: Record<string, { schema?: { $ref?: string } }> }
            | undefined
        )?.content?.['application/json']?.schema?.$ref ?? '';
      const vendorListSchemaName = vendorListRef.split('/').pop() ?? '';
      const vendorListProps = Object.keys(
        (
          document.components?.schemas?.[vendorListSchemaName] as
            | { properties?: Record<string, unknown> }
            | undefined
        )?.properties ?? {},
      );

      expect(vendorListProps).toEqual(['search']);

      const orderVendorListRef =
        (
          document.paths['/order/vendor/list']?.post?.requestBody as
            | { content?: Record<string, { schema?: { $ref?: string } }> }
            | undefined
        )?.content?.['application/json']?.schema?.$ref ?? '';
      const orderVendorListSchemaName =
        orderVendorListRef.split('/').pop() ?? '';
      const orderVendorListProps = Object.keys(
        (
          document.components?.schemas?.[orderVendorListSchemaName] as
            | { properties?: Record<string, unknown> }
            | undefined
        )?.properties ?? {},
      );

      expect(orderVendorListProps).toEqual(
        expect.arrayContaining(['page', 'limit', 'search']),
      );
    } finally {
      await app.close();
    }
  });

  it('keeps only search on VendorOrderSearchDto and strips page, limit, and legacy filters', async () => {
    const pipe = new ValidationPipe({ transform: true, whitelist: true });

    const transformed = (await pipe.transform(
      {
        page: '2',
        limit: '15',
        search: '  ORD-101  ',
        status: OrderStatus.New,
        type: OrderType.Standard,
        driver_id: 12,
        vehicle_id: 8,
        city: 'Mumbai',
      },
      { type: 'body', metatype: VendorOrderSearchDto },
    )) as VendorOrderSearchDto;

    expect(transformed).toEqual({
      search: 'ORD-101',
    });
  });

  it('normalizes blank search to undefined on VendorOrderSearchDto', async () => {
    const pipe = new ValidationPipe({ transform: true, whitelist: true });

    const transformed = (await pipe.transform(
      { search: '   ' },
      { type: 'body', metatype: VendorOrderSearchDto },
    )) as VendorOrderSearchDto;

    expect(transformed).toEqual({
      search: undefined,
    });
  });

  it('queries all matching vendor orders without skip/take, scoped to vendorId using only search', async () => {
    const req = { user: { id: 7 } };
    const result = await controller.getOrderList(req, {
      search: 'MH 01',
    });

    expect(prismaMock.order.count).not.toHaveBeenCalled();
    expect(prismaMock.order.findMany).toHaveBeenCalledTimes(1);
    const findArgs = prismaMock.order.findMany.mock.calls[0][0];

    expect(findArgs.where.vendor_id).toBe(7);
    expect(findArgs.where.status).toBeUndefined();
    expect(findArgs.where.locations).toBeUndefined();
    expect(findArgs.skip).toBeUndefined();
    expect(findArgs.take).toBeUndefined();
    expect(findArgs.orderBy).toEqual({ id: 'desc' });
    expect(findArgs.where.AND).toHaveLength(1);

    const orList = findArgs.where.AND![0].OR;
    expect(orList.some((cond) => 'vendor' in cond)).toBe(false);
    expect(
      orList.some(
        (cond) =>
          'customer_vehicle' in cond &&
          JSON.stringify(cond.customer_vehicle).includes('MH01'),
      ),
    ).toBe(true);

    expect(result.is_success).toBe(true);
    expect(result.data?.items).toHaveLength(1);
    expect(result.data?.pagination).toEqual({
      page: 1,
      limit: 1,
      total: 1,
      total_pages: 1,
    });
  });

  it('omits search AND clause when search is not provided on search-only endpoint', async () => {
    await orderService.getVendorOrderSearchListAsync(7, {});

    const findArgs = prismaMock.order.findMany.mock.calls[0][0];
    expect(findArgs.where).toEqual({ vendor_id: 7 });
    expect(findArgs.skip).toBeUndefined();
    expect(findArgs.take).toBeUndefined();
  });

  it('retains pagination for getVendorOrderListAsync used by POST /order/vendor/list', async () => {
    await orderService.getVendorOrderListAsync(7, { page: 2, limit: 10 });

    expect(prismaMock.order.count).toHaveBeenCalledTimes(1);
    expect(prismaMock.order.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { vendor_id: 7 },
        skip: 10,
        take: 10,
        orderBy: { id: 'desc' },
      }),
    );
  });
});
