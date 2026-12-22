import { ValidationPipe } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Test, TestingModule } from '@nestjs/testing';
import { OrderStatus, OrderType } from '@prisma/client';
import { PrismaService } from 'src/core/prisma/prisma.service';
import { CallerService } from 'src/services/jwt/caller.service';
import { JwtAuthGuard } from 'src/services/jwt/guards/jwt-auth.guard';
import { VendorGuard } from 'src/services/jwt/guards/vendor.guard';
import { StorageService } from 'src/services/storage/storage.service';
import { DispatchService } from '../dispatch/dispatch.service';
import { WalletService } from '../wallet/wallet.service';
import { VendorOrderFilterDto } from './dto/vendor-order-filter.dto';
import { OrderActivityService } from './order-activity.service';
import { OrderCreationService } from './order-creation.service';
import { OrderNotificationService } from './order-notification.service';
import { OrderService } from './order.service';
import { VendorOrderController } from './vendor-order.controller';

type CountArgs = {
  where: {
    vendor_id: number;
    AND?: Array<{ OR: Array<Record<string, unknown>> }>;
    status?: unknown;
    locations?: unknown;
  };
};

describe('Vendor order list (page, limit, and search)', () => {
  let moduleRef: TestingModule;
  let controller: VendorOrderController;
  let orderService: OrderService;
  let prismaMock: {
    order: {
      count: jest.Mock<Promise<number>, [CountArgs]>;
      findMany: jest.Mock<Promise<unknown[]>, [Record<string, unknown>]>;
    };
  };

  beforeEach(async () => {
    prismaMock = {
      order: {
        count: jest.fn<Promise<number>, [CountArgs]>().mockResolvedValue(1),
        findMany: jest
          .fn<Promise<unknown[]>, [Record<string, unknown>]>()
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
      controllers: [VendorOrderController],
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
      .compile();

    controller = moduleRef.get<VendorOrderController>(VendorOrderController);
    orderService = moduleRef.get<OrderService>(OrderService);
  });

  afterEach(async () => {
    await moduleRef.close();
  });

  it('exposes page, limit, and search in OpenAPI schema for POST /vendor/order/list', async () => {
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

      expect(vendorListProps).toEqual(
        expect.arrayContaining(['page', 'limit', 'search']),
      );
      expect(vendorListProps).toHaveLength(3);
    } finally {
      await app.close();
    }
  });

  it('keeps only page, limit, and search on VendorOrderFilterDto', async () => {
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
        service_id: 1,
        sub_service_id: 2,
        date_filter_by: 'created_at',
        start_date: '2026-01-01',
        end_date: '2026-12-31',
        city: 'Mumbai',
        state: 'Maharashtra',
        pincode: '400001',
        min_amount: 500,
        max_amount: 5000,
      },
      { type: 'body', metatype: VendorOrderFilterDto },
    )) as VendorOrderFilterDto;

    expect(transformed).toEqual({
      page: 2,
      limit: 15,
      search: 'ORD-101',
    });
  });

  it('normalizes blank search to undefined on VendorOrderFilterDto', async () => {
    const pipe = new ValidationPipe({ transform: true, whitelist: true });

    const transformed = (await pipe.transform(
      { search: '   ' },
      { type: 'body', metatype: VendorOrderFilterDto },
    )) as VendorOrderFilterDto;

    expect(transformed).toEqual({
      page: 1,
      limit: 30,
      search: undefined,
    });
  });

  it('queries vendor orders strictly scoped to vendorId using only search and pagination', async () => {
    const req = { user: { id: 7 } };
    const result = await controller.getOrderList(req, {
      page: 1,
      limit: 10,
      search: 'MH 01',
      status: OrderStatus.Completed,
      city: 'Mumbai',
    } as VendorOrderFilterDto);

    expect(prismaMock.order.count).toHaveBeenCalledTimes(1);
    const countArgs = prismaMock.order.count.mock.calls[0][0];

    expect(countArgs.where.vendor_id).toBe(7);
    expect(countArgs.where.status).toBeUndefined();
    expect(countArgs.where.locations).toBeUndefined();
    expect(countArgs.where.AND).toHaveLength(1);
    const orList = countArgs.where.AND![0].OR;
    expect(orList.some((cond) => 'vendor' in cond)).toBe(false);
    expect(
      orList.some(
        (cond) =>
          'customer_vehicle' in cond &&
          JSON.stringify(cond.customer_vehicle).includes('MH01'),
      ),
    ).toBe(true);

    expect(prismaMock.order.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: countArgs.where,
        skip: 0,
        take: 10,
        orderBy: { id: 'desc' },
      }),
    );

    expect(result.is_success).toBe(true);
    expect(result.data?.items).toHaveLength(1);
    expect(result.data?.pagination).toEqual({
      page: 1,
      limit: 10,
      total: 1,
      total_pages: 1,
    });
  });

  it('omits search AND clause when search is not provided', async () => {
    await orderService.getVendorOrderListAsync(7, {});

    const countArgs = prismaMock.order.count.mock.calls[0][0];
    expect(countArgs.where).toEqual({ vendor_id: 7 });
  });
});
