import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Test, TestingModule } from '@nestjs/testing';
import { OrderStatus, OrderType } from '@prisma/client';
import { PrismaService } from 'src/core/prisma/prisma.service';
import { CallerService } from 'src/services/jwt/caller.service';
import { AdminGuard } from 'src/services/jwt/guards/admin.guard';
import { JwtAuthGuard } from 'src/services/jwt/guards/jwt-auth.guard';
import { VendorGuard } from 'src/services/jwt/guards/vendor.guard';
import { StorageService } from 'src/services/storage/storage.service';
import { DispatchService } from '../dispatch/dispatch.service';
import { WalletService } from '../wallet/wallet.service';
import { AdminOrderController } from './admin-order.controller';
import {
  VendorOrderActiveTab,
  VendorOrderFilterDto,
  VendorOrderListFilterDto,
} from './dto/vendor-order-filter.dto';
import { OrderActivityService } from './order-activity.service';
import { TrackingService } from '../live-tracking/tracking.service';
import { OrderController } from './order.controller';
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

describe('Vendor order list (page, limit, search, and active_tab)', () => {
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
        {
          provide: TrackingService,
          useValue: {
            completeOrderTrackingAsync: jest.fn().mockResolvedValue(undefined),
            startPickupLegForOrderAsync: jest.fn().mockResolvedValue(null),
            markPickupInspectionForOrderAsync: jest.fn().mockResolvedValue(undefined),
            handleDriverCancelledOrderAsync: jest.fn().mockResolvedValue(undefined),
            handleDriverReassignedOrderAsync: jest.fn().mockResolvedValue(undefined),
          },
        },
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

  const getRequestBodyProperties = (
    document: ReturnType<typeof SwaggerModule.createDocument>,
    path: string,
  ) => {
    const schemaRef =
      (
        document.paths[path]?.post?.requestBody as
          | { content?: Record<string, { schema?: { $ref?: string } }> }
          | undefined
      )?.content?.['application/json']?.schema?.$ref ?? '';
    const schemaName = schemaRef.split('/').pop() ?? '';
    return (
      (
        document.components?.schemas?.[schemaName] as
          | { properties?: Record<string, { enum?: string[] }> }
          | undefined
      )?.properties ?? {}
    );
  };

  it('exposes page, limit, search, and active_tab only in POST /vendor/order/list OpenAPI schema', async () => {
    const app = moduleRef.createNestApplication();
    await app.init();

    try {
      const swaggerConfig = new DocumentBuilder().setTitle('Test').build();
      const document = SwaggerModule.createDocument(app, swaggerConfig);

      const vendorListProperties = getRequestBodyProperties(
        document,
        '/vendor/order/list',
      );
      expect(Object.keys(vendorListProperties)).toEqual(
        expect.arrayContaining(['page', 'limit', 'search', 'active_tab']),
      );
      expect(Object.keys(vendorListProperties)).toHaveLength(4);
      expect(vendorListProperties.active_tab?.enum).toEqual([
        'New',
        'Assigned',
        'InProgress',
        'Completed',
        'Closed',
      ]);

      const orderVendorListProps = Object.keys(
        getRequestBodyProperties(document, '/order/vendor/list'),
      );
      expect(orderVendorListProps).not.toContain('active_tab');

      const adminListProps = Object.keys(
        getRequestBodyProperties(document, '/admin/order/list'),
      );
      expect(adminListProps).not.toContain('active_tab');
    } finally {
      await app.close();
    }
  });

  it('keeps only page, limit, search, and active_tab on VendorOrderListFilterDto', async () => {
    const pipe = new ValidationPipe({ transform: true, whitelist: true });

    const transformed = (await pipe.transform(
      {
        page: '2',
        limit: '15',
        search: '  ORD-101  ',
        active_tab: 'Inprogress',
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
      { type: 'body', metatype: VendorOrderListFilterDto },
    )) as VendorOrderListFilterDto;

    expect(transformed).toEqual({
      page: 2,
      limit: 15,
      search: 'ORD-101',
      active_tab: VendorOrderActiveTab.InProgress,
    });
  });

  it('normalizes blank search and active_tab to undefined on VendorOrderListFilterDto', async () => {
    const pipe = new ValidationPipe({ transform: true, whitelist: true });

    const transformed = (await pipe.transform(
      { search: '   ', active_tab: '   ' },
      { type: 'body', metatype: VendorOrderListFilterDto },
    )) as VendorOrderListFilterDto;

    expect(transformed).toEqual({
      page: 1,
      limit: 30,
      search: undefined,
      active_tab: undefined,
    });
  });

  it('rejects invalid active_tab values on VendorOrderListFilterDto and strips active_tab on VendorOrderFilterDto', async () => {
    const pipe = new ValidationPipe({ transform: true, whitelist: true });

    await expect(
      pipe.transform(
        { active_tab: 'Cancelled' },
        { type: 'body', metatype: VendorOrderListFilterDto },
      ),
    ).rejects.toThrow(BadRequestException);

    const legacyTransformed = (await pipe.transform(
      { page: 1, limit: 10, search: 'ORD-1', active_tab: 'New' },
      { type: 'body', metatype: VendorOrderFilterDto },
    )) as Record<string, unknown>;

    expect(legacyTransformed).toEqual({
      page: 1,
      limit: 10,
      search: 'ORD-1',
    });
  });

  it.each([
    ['New', OrderStatus.New],
    ['Assigned', OrderStatus.Assigned],
    ['InProgress', OrderStatus.InProgress],
    ['Inprogress', OrderStatus.InProgress],
    ['Completed', OrderStatus.Completed],
    ['Closed', OrderStatus.Closed],
  ])(
    'filters vendor orders by active_tab "%s" -> OrderStatus.%s scoped to vendorId',
    async (tabInput, expectedStatus) => {
      const req = { user: { id: 7 } };
      await controller.getOrderList(req, {
        page: 1,
        limit: 10,
        active_tab: tabInput as VendorOrderActiveTab,
      });

      const countArgs = prismaMock.order.count.mock.calls[0][0];
      expect(countArgs.where).toEqual({
        vendor_id: 7,
        status: expectedStatus,
      });
    },
  );

  it('combines active_tab with search and pagination strictly scoped to vendorId', async () => {
    const req = { user: { id: 7 } };
    const result = await controller.getOrderList(req, {
      page: 1,
      limit: 10,
      search: 'MH 01',
      active_tab: VendorOrderActiveTab.Completed,
      status: OrderStatus.New,
      city: 'Mumbai',
    } as VendorOrderListFilterDto);

    expect(prismaMock.order.count).toHaveBeenCalledTimes(1);
    const countArgs = prismaMock.order.count.mock.calls[0][0];

    expect(countArgs.where.vendor_id).toBe(7);
    expect(countArgs.where.status).toBe(OrderStatus.Completed);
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

  it('omits status and search AND clause when active_tab and search are not provided', async () => {
    await orderService.getVendorOrderListAsync(7, {});

    const countArgs = prismaMock.order.count.mock.calls[0][0];
    expect(countArgs.where).toEqual({ vendor_id: 7 });
  });

  it('returns booking_type as "current" for regular orders and "scheduled" for scheduled orders', async () => {
    const currentResult = await controller.getOrderList(
      { user: { id: 7 } },
      { page: 1, limit: 10 },
    );
    expect(currentResult.data?.items[0].booking_type).toBe('current');

    prismaMock.order.findMany.mockResolvedValueOnce([
      {
        id: 102,
        formated_id: 'ORD0000102',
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
        scheduled_order_id: 55,
        scheduled_order: {
          scheduled_at: new Date('2026-12-02T10:00:00.000Z'),
          timezone: 'Asia/Kolkata',
        },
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
    ]);

    const scheduledResult = await controller.getOrderList(
      { user: { id: 7 } },
      { page: 1, limit: 10 },
    );
    expect(scheduledResult.data?.items[0].booking_type).toBe('scheduled');
  });
});
