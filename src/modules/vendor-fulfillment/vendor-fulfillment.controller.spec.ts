import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Test, TestingModule } from '@nestjs/testing';
import {
  LeadStatus,
  OrderActivityType,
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
import { SaveVendorFulfillmentDto } from '../order/dto/vendor-fulfillment.dto';
import { OrderActivityService } from '../order/order-activity.service';
import { OrderCreationService } from '../order/order-creation.service';
import { OrderNotificationService } from '../order/order-notification.service';
import { OrderService } from '../order/order.service';
import { WalletService } from '../wallet/wallet.service';
import { VendorFulfillmentController } from './vendor-fulfillment.controller';
import { VendorFulfillmentEntityType } from 'src/shared/helper/vendor-fulfillment.helper';

describe('VendorFulfillmentController (Unified Save API for Order & Lead)', () => {
  let moduleRef: TestingModule;
  let controller: VendorFulfillmentController;
  let prismaMock: any;
  let storageMock: any;
  let walletMock: any;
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
    pre_pickup_images: ['https://cdn.example.com/order/55/pre-old.jpg'],
    post_pickup_images: [],
    job_card_images: [],
    dropoff_images: [],
    damage_images: [],
    handover_images: [],
    physical_pickup_vcrf_image: 'https://cdn.example.com/order/55/vcrf-p.jpg',
    physical_dropoff_vcrf_image: null,
    pickup_evcrf: {
      id: 400,
      damages: [{ id: 88, image_url: 'https://cdn.example.com/order/55/dmg-old.jpg' }],
    },
    dropoff_evcrf: {
      id: 401,
      handover_image: 'https://cdn.example.com/order/55/ho-old.jpg',
    },
    voucher: { id: 12, user_id: 300 },
    driver: { id: 19, driver_name: 'Ramesh', password: 'secret' },
    locations: [],
  };

  const baseLead = {
    id: 21,
    formated_id: 'LED0000021',
    order_formated_id: 'LDO0000021',
    vendor_id: 7,
    driver_id: 15,
    vehicle_id: 4,
    customer_id: 50,
    status: LeadStatus.Booked,
    order_status: OrderStatus.InProgress,
    start_time: new Date('2026-12-23T09:00:00.000Z'),
    pickup_time: null,
    completion_time: null,
    completed_by_role: null,
    completed_by_id: null,
    remarks: null,
    pre_pickup_images: ['https://cdn.example.com/lead-order/21/pre-old.jpg'],
    post_pickup_images: [],
    job_card_images: [],
    dropoff_images: [],
    damage_images: [],
    handover_images: [],
    physical_pickup_vcrf_image: null,
    physical_dropoff_vcrf_image: 'https://cdn.example.com/lead-order/21/vcrf-drop.jpg',
    pickup_evcrf: null,
    dropoff_evcrf: null,
    driver: { id: 15, driver_name: 'Suresh', password: 'secret' },
  };

  const makeFile = (name: string) =>
    ({
      buffer: Buffer.from('img'),
      originalname: name,
      mimetype: 'image/jpeg',
      size: 3,
    }) as Express.Multer.File;

  beforeEach(async () => {
    process.env.R2_PUBLIC_URL = 'https://cdn.example.com';

    prismaMock = {
      order: {
        findUnique: jest.fn(),
        findFirst: jest.fn(),
        update: jest.fn(),
      },
      pickup_evcrf_damage: { deleteMany: jest.fn() },
      dropoff_evcrf: { update: jest.fn() },
      lead: {
        findUnique: jest.fn(),
        update: jest.fn(),
      },
      lead_pickup_evcrf_damage: { deleteMany: jest.fn() },
      lead_dropoff_evcrf: { update: jest.fn() },
      $transaction: jest.fn((cb) => cb(prismaMock)),
    };

    storageMock = {
      uploadFileAsync: jest
        .fn()
        .mockImplementation(({ folderPath, originalName }) =>
          Promise.resolve({
            url: `https://cdn.example.com/${folderPath}/${originalName}`,
          }),
        ),
      deleteFileAsync: jest.fn().mockResolvedValue(true),
    };

    walletMock = { updateWallet: jest.fn().mockResolvedValue(undefined) };
    activityMock = {
      logActivity: jest.fn().mockResolvedValue(undefined),
      logActivitySafe: jest.fn().mockResolvedValue(undefined),
    };

    moduleRef = await Test.createTestingModule({
      controllers: [VendorFulfillmentController],
      providers: [
        OrderService,
        LeadOrderService,
        { provide: PrismaService, useValue: prismaMock },
        { provide: CallerService, useValue: { getUserId: jest.fn(() => 7) } },
        { provide: WalletService, useValue: walletMock },
        { provide: OrderNotificationService, useValue: {} },
        { provide: OrderCreationService, useValue: {} },
        { provide: StorageService, useValue: storageMock },
        { provide: DispatchService, useValue: {} },
        { provide: OrderActivityService, useValue: activityMock },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(VendorGuard)
      .useValue({ canActivate: () => true })
      .compile();

    controller = moduleRef.get(VendorFulfillmentController);
  });

  afterEach(async () => {
    await moduleRef.close();
  });

  it('parses multipart string fields cleanly via ValidationPipe (booleans, deleted_urls JSON/array/blank)', async () => {
    const pipe = new ValidationPipe({ transform: true, whitelist: true });

    const parsed = (await pipe.transform(
      {
        start_time: '2026-12-23T10:00:00.000Z',
        pickup_time: '',
        drop_time: '2026-12-23T11:00:00.000Z',
        complete: 'false',
        deleted_urls: '["https://cdn.example.com/a.jpg","https://cdn.example.com/b.jpg"]',
        remarks: '  Draft save  ',
      },
      { type: 'body', metatype: SaveVendorFulfillmentDto },
    )) as SaveVendorFulfillmentDto;

    expect(parsed).toEqual({
      start_time: '2026-12-23T10:00:00.000Z',
      pickup_time: undefined,
      drop_time: '2026-12-23T11:00:00.000Z',
      complete: false,
      deleted_urls: [
        'https://cdn.example.com/a.jpg',
        'https://cdn.example.com/b.jpg',
      ],
      remarks: 'Draft save',
    });

    await expect(
      pipe.transform(
        { complete: 'not-a-bool' },
        { type: 'body', metatype: SaveVendorFulfillmentDto },
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('saves timestamps, multi-card uploads, cross-card deletions, and completes an Order in one request', async () => {
    prismaMock.order.findUnique.mockResolvedValue({ ...baseOrder });
    prismaMock.order.update.mockResolvedValue({
      ...baseOrder,
      status: OrderStatus.Completed,
    });
    prismaMock.order.findFirst.mockResolvedValue({
      ...baseOrder,
      status: OrderStatus.Completed,
      completed_by_role: Role.Vendor,
      completed_by_id: 7,
      pickup_time: new Date('2026-12-23T10:30:00.000Z'),
      completion_time: new Date('2026-12-23T11:45:00.000Z'),
      physical_pickup_vcrf_image: null,
      pre_pickup_images: [
        'https://cdn.example.com/order/55/vendor/pre-pickup/0/pre-new.jpg',
      ],
      job_card_images: [
        'https://cdn.example.com/order/55/vendor/job-card/0/jc-new.jpg',
      ],
      pickup_evcrf: { id: 400, damages: [] },
      dropoff_evcrf: { id: 401, handover_image: null },
      driver: { ...baseOrder.driver },
    });

    const res = await controller.saveFulfillment(
      { user: { id: 7 } },
      'order',
      55,
      {
        start_time: '2026-12-23T10:00:00.000Z',
        pickup_time: '2026-12-23T10:30:00.000Z',
        drop_time: '2026-12-23T11:45:00.000Z',
        remarks: 'All done in one save',
        deleted_urls: [
          'https://cdn.example.com/order/55/pre-old.jpg',
          'https://cdn.example.com/order/55/vcrf-p.jpg',
          'https://cdn.example.com/order/55/dmg-old.jpg',
          'https://cdn.example.com/order/55/ho-old.jpg',
        ],
      },
      {
        pre_pickup_images: [makeFile('pre-new.jpg')],
        job_card_images: [makeFile('jc-new.jpg')],
      },
    );

    expect(prismaMock.pickup_evcrf_damage.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: [88] } },
    });
    expect(prismaMock.dropoff_evcrf.update).toHaveBeenCalledWith({
      where: { id: 401 },
      data: { handover_image: null },
    });
    expect(prismaMock.order.update).toHaveBeenCalledWith({
      where: { id: 55 },
      data: expect.objectContaining({
        pre_pickup_images: [
          'https://cdn.example.com/order/55/vendor/pre-pickup/0/pre-new.jpg',
        ],
        job_card_images: [
          'https://cdn.example.com/order/55/vendor/job-card/0/jc-new.jpg',
        ],
        physical_pickup_vcrf_image: null,
        status: OrderStatus.Completed,
        completed_by_role: Role.Vendor,
        completed_by_id: 7,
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
        actorRole: Role.Vendor,
      }),
      prismaMock,
    );
    expect(storageMock.deleteFileAsync).toHaveBeenCalledTimes(4);
    expect(res.data?.entity_type).toBe(VendorFulfillmentEntityType.ORDER);
    expect(res.data?.completed).toBe(true);
    expect(res.data?.order?.is_completed_by_vendor).toBe(true);
    expect(res.data?.lead).toBeNull();
  });

  it('supports draft save (complete=false) and editing an already-Completed Order without double voucher credit', async () => {
    prismaMock.order.findUnique.mockResolvedValue({
      ...baseOrder,
      status: OrderStatus.Completed,
    });
    prismaMock.order.update.mockResolvedValue({
      ...baseOrder,
      status: OrderStatus.Completed,
    });
    prismaMock.order.findFirst.mockResolvedValue({
      ...baseOrder,
      status: OrderStatus.Completed,
      completed_by_role: Role.Driver,
      remarks: 'Updated post completion',
      driver: { ...baseOrder.driver },
    });

    const res = await controller.saveFulfillment(
      { user: { id: 7 } },
      'order',
      55,
      { remarks: 'Updated post completion' },
      {},
    );

    expect(walletMock.updateWallet).not.toHaveBeenCalled();
    expect(activityMock.logActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        activityType: OrderActivityType.OrderEdited,
        actorRole: Role.Vendor,
      }),
      prismaMock,
    );
    expect(res.data?.completed).toBe(true);
  });

  it('saves uploads, deletions, timestamps, and completes a booked Lead in one request', async () => {
    prismaMock.lead.findUnique
      .mockResolvedValueOnce({ ...baseLead })
      .mockResolvedValueOnce({
        ...baseLead,
        status: LeadStatus.Completed,
        order_status: OrderStatus.Completed,
        completed_by_role: Role.Vendor,
        completed_by_id: 7,
        physical_dropoff_vcrf_image: null,
        handover_images: [
          'https://cdn.example.com/lead-order/21/vendor/handover/0/ho.jpg',
        ],
        driver: { ...baseLead.driver },
      });
    prismaMock.lead.update.mockResolvedValue({});

    const res = await controller.saveFulfillment(
      { user: { id: 7 } },
      'lead',
      21,
      {
        pickup_time: '2026-12-23T09:30:00.000Z',
        drop_time: '2026-12-23T10:30:00.000Z',
        deleted_urls: ['https://cdn.example.com/lead-order/21/vcrf-drop.jpg'],
      },
      {
        handover_images: [makeFile('ho.jpg')],
      },
    );

    expect(prismaMock.lead.update).toHaveBeenCalledWith({
      where: { id: 21 },
      data: expect.objectContaining({
        physical_dropoff_vcrf_image: null,
        handover_images: [
          'https://cdn.example.com/lead-order/21/vendor/handover/0/ho.jpg',
        ],
        status: LeadStatus.Completed,
        order_status: OrderStatus.Completed,
        completed_by_role: Role.Vendor,
        completed_by_id: 7,
      }),
    });
    expect(res.data?.entity_type).toBe(VendorFulfillmentEntityType.LEAD);
    expect(res.data?.completed).toBe(true);
    expect(res.data?.lead?.is_completed_by_vendor).toBe(true);
    expect(res.data?.order).toBeNull();
  });

  it('cleans up newly uploaded R2 files if the DB transaction fails and rejects invalid entityType', async () => {
    await expect(
      controller.saveFulfillment({ user: { id: 7 } }, 'invoice', 1, {}),
    ).rejects.toThrow(BadRequestException);

    prismaMock.order.findUnique.mockResolvedValue({ ...baseOrder });
    prismaMock.$transaction.mockRejectedValueOnce(new Error('DB failure'));

    await expect(
      controller.saveFulfillment(
        { user: { id: 7 } },
        'order',
        55,
        { remarks: 'fail rollback' },
        { damage_images: [makeFile('dmg-new.jpg')] },
      ),
    ).rejects.toThrow('DB failure');

    expect(storageMock.deleteFileAsync).toHaveBeenCalledWith(
      'order/55/vendor/damage/0/dmg-new.jpg',
    );
  });

  it('registers Swagger/OpenAPI multipart schema cleanly for POST /vendor/fulfillment/{entityType}/{id}', async () => {
    const app = moduleRef.createNestApplication();
    await app.init();

    try {
      const swaggerConfig = new DocumentBuilder().setTitle('Test').build();
      const document = SwaggerModule.createDocument(app, swaggerConfig);

      const postOp =
        document.paths['/vendor/fulfillment/{entityType}/{id}']?.post;
      expect(postOp).toBeDefined();
      expect(postOp?.tags).toEqual(['Vendor - Fulfillment']);
      expect(
        document.paths['/vendor/order/{id}/images/{category}']?.put?.tags,
      ).toEqual(['Vendor - Fulfillment']);
      expect(
        document.paths['/vendor/lead/{id}/complete']?.post?.tags,
      ).toEqual(['Vendor - Fulfillment']);
      const multipartProps = (
        postOp?.requestBody as
          | {
              content?: Record<
                string,
                { schema?: { properties?: Record<string, unknown> } }
              >;
            }
          | undefined
      )?.content?.['multipart/form-data']?.schema?.properties;
      expect(Object.keys(multipartProps ?? {})).toEqual(
        expect.arrayContaining([
          'start_time',
          'pickup_time',
          'drop_time',
          'complete',
          'deleted_urls',
          'pre_pickup_images',
          'post_pickup_images',
          'job_card_images',
          'dropoff_images',
          'damage_images',
          'handover_images',
        ]),
      );
    } finally {
      await app.close();
    }
  });
});
