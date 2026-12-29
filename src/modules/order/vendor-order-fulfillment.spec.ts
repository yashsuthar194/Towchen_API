import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Test, TestingModule } from '@nestjs/testing';
import {
  OrderActivityType,
  OrderOtpType,
  OrderStatus,
  Role,
  TransactionType,
} from '@prisma/client';
import { PrismaService } from 'src/core/prisma/prisma.service';
import { CallerService } from 'src/services/jwt/caller.service';
import { JwtAuthGuard } from 'src/services/jwt/guards/jwt-auth.guard';
import { VendorGuard } from 'src/services/jwt/guards/vendor.guard';
import { StorageService } from 'src/services/storage/storage.service';
import { DispatchService } from '../dispatch/dispatch.service';
import { LeadOrderService } from '../lead-order/lead-order.service';
import { VendorFulfillmentController } from '../vendor-fulfillment/vendor-fulfillment.controller';
import { WalletService } from '../wallet/wallet.service';
import { OrderActivityService } from './order-activity.service';
import { TrackingService } from '../live-tracking/tracking.service';
import { OrderCreationService } from './order-creation.service';
import { OrderNotificationService } from './order-notification.service';
import { OrderService } from './order.service';
import { VendorOrderController } from './vendor-order.controller';

describe('VendorOrderController & VendorFulfillmentController (Order Fulfillment)', () => {
  let moduleRef: TestingModule;
  let vendorOrderController: VendorOrderController;
  let fulfillmentController: VendorFulfillmentController;
  let orderService: OrderService;
  let prismaMock: any;
  let storageMock: any;
  let walletMock: any;
  let callerMock: any;
  let activityMock: any;

  const baseOrder = {
    id: 55,
    formated_id: 'ORD0000055',
    vendor_id: 7,
    driver_id: 19,
    vehicle_id: 3,
    customer_id: 99,
    status: OrderStatus.InProgress,
    start_time: new Date('2026-12-23T10:00:00.000Z'),
    pickup_time: null,
    completion_time: null,
    completed_by_role: null,
    completed_by_id: null,
    remarks: null,
    pre_pickup_images: ['https://cdn.example.com/order/55/pre-1.jpg'],
    post_pickup_images: [],
    job_card_images: [],
    dropoff_images: [],
    damage_images: [],
    handover_images: [],
    physical_pickup_vcrf_image: 'https://cdn.example.com/order/55/vcrf-p.jpg',
    physical_dropoff_vcrf_image: null,
    pickup_evcrf: {
      id: 400,
      damages: [{ id: 88, image_url: 'https://cdn.example.com/order/55/dmg-1.jpg' }],
    },
    dropoff_evcrf: {
      id: 401,
      handover_image: 'https://cdn.example.com/order/55/ho-1.jpg',
    },
    voucher: null,
    driver: {
      id: 19,
      driver_name: 'Ramesh',
      password: 'hashed-secret-password',
      average_rating: 4.5,
      total_reviews: 2,
    },
    locations: [],
  };

  beforeEach(async () => {
    prismaMock = {
      order: {
        findUnique: jest.fn(),
        findFirst: jest.fn(),
        update: jest.fn(),
      },
      order_otp: {
        findUnique: jest.fn(),
        update: jest.fn(),
      },
      pickup_evcrf_damage: {
        deleteMany: jest.fn(),
      },
      dropoff_evcrf: {
        update: jest.fn(),
      },
      $transaction: jest.fn((cb) => cb(prismaMock)),
    };

    storageMock = {
      uploadFileAsync: jest.fn().mockResolvedValue({
        url: 'https://cdn.example.com/order/55/vendor/damage/0/uploaded.jpg',
      }),
      deleteFileAsync: jest.fn().mockResolvedValue(true),
    };

    walletMock = {
      updateWallet: jest.fn().mockResolvedValue(undefined),
    };

    callerMock = {
      getUserId: jest.fn(() => 7),
      isDriver: jest.fn(() => false),
    };

    activityMock = {
      logActivity: jest.fn().mockResolvedValue(undefined),
      logActivitySafe: jest.fn().mockResolvedValue(undefined),
    };

    moduleRef = await Test.createTestingModule({
      controllers: [VendorOrderController, VendorFulfillmentController],
      providers: [
        OrderService,
        { provide: LeadOrderService, useValue: {} },
        { provide: PrismaService, useValue: prismaMock },
        { provide: CallerService, useValue: callerMock },
        { provide: WalletService, useValue: walletMock },
        { provide: OrderNotificationService, useValue: {} },
        { provide: OrderCreationService, useValue: {} },
        { provide: StorageService, useValue: storageMock },
        { provide: DispatchService, useValue: {} },
        { provide: OrderActivityService, useValue: activityMock },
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
      .compile();

    vendorOrderController = moduleRef.get(VendorOrderController);
    fulfillmentController = moduleRef.get(VendorFulfillmentController);
    orderService = moduleRef.get(OrderService);
  });

  afterEach(async () => {
    await moduleRef.close();
  });

  it('strips driver password and aggregates job_card, damage, and handover images in GET /vendor/order/:id', async () => {
    prismaMock.order.findFirst.mockResolvedValue({
      ...baseOrder,
      driver: { ...baseOrder.driver },
    });

    const res = await vendorOrderController.getOrderById({ user: { id: 7 } }, 55);

    expect(res.data?.driver).toBeDefined();
    expect((res.data?.driver as any).password).toBeUndefined();
    expect(res.data?.job_card_images).toEqual([
      'https://cdn.example.com/order/55/vcrf-p.jpg',
    ]);
    expect(res.data?.damage_images).toEqual([
      'https://cdn.example.com/order/55/dmg-1.jpg',
    ]);
    expect(res.data?.handover_images).toEqual([
      'https://cdn.example.com/order/55/ho-1.jpg',
    ]);
    expect(res.data?.is_completed_by_vendor).toBe(false);
  });

  it('enforces vendor ownership and status guards before editing or completing', async () => {
    prismaMock.order.findUnique.mockResolvedValue(null);
    await expect(
      orderService.completeOrderByVendorAsync(7, 55, {}),
    ).rejects.toThrow(NotFoundException);

    prismaMock.order.findUnique.mockResolvedValue({
      ...baseOrder,
      vendor_id: 999,
    });
    await expect(
      orderService.completeOrderByVendorAsync(7, 55, {}),
    ).rejects.toThrow(ForbiddenException);

    prismaMock.order.findUnique.mockResolvedValue({
      ...baseOrder,
      status: OrderStatus.Completed,
    });
    await expect(
      orderService.completeOrderByVendorAsync(7, 55, {}),
    ).rejects.toThrow(BadRequestException);

    prismaMock.order.findUnique.mockResolvedValue({
      ...baseOrder,
      status: OrderStatus.Closed,
    });
    await expect(
      orderService.updateVendorOrderTimestampsAsync(7, 55, {
        remarks: 'Late update',
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('appends uploaded images for a category and logs vendor activity', async () => {
    prismaMock.order.findUnique.mockResolvedValue({ ...baseOrder });
    prismaMock.order.update.mockResolvedValue({});

    const fakeFile = {
      buffer: Buffer.from('img'),
      originalname: 'damage.jpg',
      mimetype: 'image/jpeg',
      size: 3,
    } as Express.Multer.File;

    const res = await fulfillmentController.uploadOrderImages(
      { user: { id: 7 } },
      55,
      'damage',
      [fakeFile],
    );

    expect(prismaMock.order.update).toHaveBeenCalledWith({
      where: { id: 55 },
      data: {
        damage_images: [
          'https://cdn.example.com/order/55/vendor/damage/0/uploaded.jpg',
        ],
      },
    });
    expect(res.data?.urls).toEqual([
      'https://cdn.example.com/order/55/vendor/damage/0/uploaded.jpg',
      'https://cdn.example.com/order/55/dmg-1.jpg',
    ]);
    expect(activityMock.logActivitySafe).toHaveBeenCalledWith(
      expect.objectContaining({
        orderId: 55,
        activityType: OrderActivityType.ImagesUploaded,
        actorId: 7,
        actorRole: Role.Vendor,
      }),
      prismaMock,
    );
  });

  it('deletes EVCRF damage image and physical VCRF image cleanly', async () => {
    prismaMock.order.findUnique
      .mockResolvedValueOnce({ ...baseOrder })
      .mockResolvedValueOnce({
        ...baseOrder,
        pickup_evcrf: { id: 400, damages: [] },
      });
    prismaMock.order.update.mockResolvedValue({});

    const res = await fulfillmentController.deleteOrderImages(
      { user: { id: 7 } },
      55,
      'damage',
      { url: 'https://cdn.example.com/order/55/dmg-1.jpg' },
    );

    expect(prismaMock.pickup_evcrf_damage.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: [88] } },
    });
    expect(res.data?.removed_urls).toEqual([
      'https://cdn.example.com/order/55/dmg-1.jpg',
    ]);
  });

  it('completes order on behalf of driver, records Vendor attribution, and credits ₹75 voucher once', async () => {
    const voucherOrder = {
      ...baseOrder,
      status: OrderStatus.OtpPending,
      voucher: { id: 12, user_id: 300 },
    };
    prismaMock.order.findUnique.mockResolvedValue(voucherOrder);
    prismaMock.order.update.mockResolvedValue({
      ...voucherOrder,
      status: OrderStatus.Completed,
      completed_by_role: Role.Vendor,
      completed_by_id: 7,
    });
    prismaMock.order.findFirst.mockResolvedValue({
      ...voucherOrder,
      status: OrderStatus.Completed,
      completed_by_role: Role.Vendor,
      completed_by_id: 7,
      pickup_time: new Date('2026-12-23T10:30:00.000Z'),
      completion_time: new Date('2026-12-23T11:30:00.000Z'),
      driver: { ...baseOrder.driver },
    });

    const res = await fulfillmentController.completeOrder({ user: { id: 7 } }, 55, {
      start_time: '2026-12-23T10:00:00.000Z',
      pickup_time: '2026-12-23T10:30:00.000Z',
      drop_time: '2026-12-23T11:30:00.000Z',
      remarks: 'Vendor completed after drop verification',
    });

    expect(prismaMock.order.update).toHaveBeenCalledWith({
      where: { id: 55 },
      data: expect.objectContaining({
        status: OrderStatus.Completed,
        completed_by_role: Role.Vendor,
        completed_by_id: 7,
        remarks: 'Vendor completed after drop verification',
      }),
      include: { voucher: true },
    });
    expect(walletMock.updateWallet).toHaveBeenCalledWith(
      300,
      75.0,
      TransactionType.CREDIT,
      prismaMock,
    );
    expect(activityMock.logActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        orderId: 55,
        activityType: OrderActivityType.OrderCompleted,
        actorId: 7,
        actorRole: Role.Vendor,
      }),
      prismaMock,
    );
    expect(res.data?.is_completed_by_vendor).toBe(true);
    expect(res.data?.completed_by_role).toBe(Role.Vendor);
  });

  it('rejects chronological timestamp violations', async () => {
    prismaMock.order.findUnique.mockResolvedValue({ ...baseOrder });

    await expect(
      fulfillmentController.completeOrder({ user: { id: 7 } }, 55, {
        start_time: '2026-12-23T12:00:00.000Z',
        drop_time: '2026-12-23T11:00:00.000Z',
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('blocks driver OTP verification if order is already Completed and records Driver attribution on DROP OTP', async () => {
    callerMock.isDriver.mockReturnValue(true);
    callerMock.getUserId.mockReturnValue(19);

    prismaMock.order.findUnique.mockResolvedValue({
      ...baseOrder,
      status: OrderStatus.Completed,
    });
    await expect(
      orderService.verifyOrderOtpAsync(55, OrderOtpType.DROP, '000000'),
    ).rejects.toThrow(BadRequestException);

    prismaMock.order.findUnique.mockResolvedValue({
      ...baseOrder,
      status: OrderStatus.OtpPending,
      voucher: null,
    });
    prismaMock.order_otp.findUnique.mockResolvedValue({
      id: 90,
      is_verified: false,
      otp: '123456',
      expires_at: new Date('9999-12-31'),
    });
    prismaMock.order_otp.update.mockResolvedValue({});
    prismaMock.order.update.mockResolvedValue({ ...baseOrder, voucher: null });

    await orderService.verifyOrderOtpAsync(55, OrderOtpType.DROP, '123456');

    expect(prismaMock.order.update).toHaveBeenCalledWith({
      where: { id: 55 },
      data: expect.objectContaining({
        status: OrderStatus.Completed,
        completed_by_role: Role.Driver,
        completed_by_id: 19,
      }),
      include: { voucher: true },
    });
  });

  it('registers Swagger/OpenAPI paths cleanly for all VendorOrderController fulfillment routes', async () => {
    const app = moduleRef.createNestApplication();
    await app.init();

    try {
      const swaggerConfig = new DocumentBuilder().setTitle('Test').build();
      const document = SwaggerModule.createDocument(app, swaggerConfig);

      expect(document.paths['/vendor/order/scheduled']?.get?.tags).toEqual([
        'Vendor - Order',
      ]);
      expect(document.paths['/vendor/order/list']?.post?.tags).toEqual([
        'Vendor - Order',
      ]);
      expect(document.paths['/vendor/order/{id}']?.get?.tags).toEqual([
        'Vendor - Order',
      ]);
      expect(
        document.paths['/vendor/order/{id}/images/{category}']?.put?.tags,
      ).toEqual(['Vendor - Fulfillment']);
      expect(
        document.paths['/vendor/order/{id}/images/{category}']?.delete?.tags,
      ).toEqual(['Vendor - Fulfillment']);
      expect(
        document.paths['/vendor/order/{id}/timestamps']?.patch?.tags,
      ).toEqual(['Vendor - Fulfillment']);
      expect(
        document.paths['/vendor/order/{id}/complete']?.post?.tags,
      ).toEqual(['Vendor - Fulfillment']);
    } finally {
      await app.close();
    }
  });
});
