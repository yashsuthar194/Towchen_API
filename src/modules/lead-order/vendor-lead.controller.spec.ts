import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { LeadStatus, OrderOtpType, OrderStatus, Role } from '@prisma/client';
import { PrismaService } from 'src/core/prisma/prisma.service';
import { CallerService } from 'src/services/jwt/caller.service';
import { TrackingService } from '../live-tracking/tracking.service';
import { JwtAuthGuard } from 'src/services/jwt/guards/jwt-auth.guard';
import { VendorGuard } from 'src/services/jwt/guards/vendor.guard';
import { StorageService } from 'src/services/storage/storage.service';
import { OrderService } from '../order/order.service';
import { VendorFulfillmentController } from '../vendor-fulfillment/vendor-fulfillment.controller';
import { VendorLeadActiveTab } from './dto/vendor-lead-filter.dto';
import { LeadOrderService } from './lead-order.service';
import { VendorLeadController } from './vendor-lead.controller';

describe('VendorLeadController & VendorFulfillmentController (Lead Fulfillment)', () => {
  let moduleRef: TestingModule;
  let vendorLeadController: VendorLeadController;
  let fulfillmentController: VendorFulfillmentController;
  let leadOrderService: LeadOrderService;
  let prismaMock: any;
  let storageMock: any;

  const bookedLead = {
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
    pre_pickup_images: [],
    post_pickup_images: [],
    job_card_images: [],
    dropoff_images: [],
    damage_images: [],
    handover_images: [],
    physical_pickup_vcrf_image: null,
    physical_dropoff_vcrf_image: 'https://cdn.example.com/lead-order/21/vcrf-drop.jpg',
    pickup_evcrf: null,
    dropoff_evcrf: {
      id: 77,
      handover_image: 'https://cdn.example.com/lead-order/21/ho-1.jpg',
    },
    driver: {
      id: 15,
      driver_name: 'Suresh',
      password: 'secret-driver-password',
    },
  };

  beforeEach(async () => {
    prismaMock = {
      lead: {
        count: jest.fn().mockResolvedValue(1),
        findMany: jest.fn().mockResolvedValue([{ ...bookedLead, driver: { ...bookedLead.driver } }]),
        findUnique: jest.fn(),
        update: jest.fn(),
      },
      lead_otp: {
        findUnique: jest.fn(),
        update: jest.fn(),
      },
      lead_pickup_evcrf_damage: {
        deleteMany: jest.fn(),
      },
      lead_dropoff_evcrf: {
        update: jest.fn(),
      },
      $transaction: jest.fn((cb) => cb(prismaMock)),
    };

    storageMock = {
      uploadFileAsync: jest.fn().mockResolvedValue({
        url: 'https://cdn.example.com/lead-order/21/vendor/job-card/0/jc.jpg',
      }),
      deleteFileAsync: jest.fn().mockResolvedValue(true),
    };

    moduleRef = await Test.createTestingModule({
      controllers: [VendorLeadController, VendorFulfillmentController],
      providers: [
        LeadOrderService,
        { provide: OrderService, useValue: {} },
        { provide: PrismaService, useValue: prismaMock },
        { provide: StorageService, useValue: storageMock },
        { provide: CallerService, useValue: { getUserId: jest.fn(() => 7) } },
        {
          provide: TrackingService,
          useValue: {
            startPickupLegAsync: jest.fn().mockResolvedValue(null),
            markPickupInspectionAsync: jest.fn().mockResolvedValue(undefined),
            completeTargetTrackingAsync: jest.fn().mockResolvedValue(undefined),
            cancelTargetTrackingAsync: jest.fn().mockResolvedValue(undefined),
          },
        },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(VendorGuard)
      .useValue({ canActivate: () => true })
      .compile();

    vendorLeadController = moduleRef.get(VendorLeadController);
    fulfillmentController = moduleRef.get(VendorFulfillmentController);
    leadOrderService = moduleRef.get(LeadOrderService);
  });

  afterEach(async () => {
    await moduleRef.close();
  });

  it('lists vendor leads scoped by vendor_id with active_tab and search', async () => {
    const res = await vendorLeadController.getLeadList(
      { user: { id: 7 } },
      {
        page: 1,
        limit: 10,
        active_tab: VendorLeadActiveTab.Completed,
        search: 'LED0000021',
      },
    );

    const countWhere = prismaMock.lead.count.mock.calls[0][0].where;
    expect(countWhere.vendor_id).toBe(7);
    expect(countWhere.AND).toHaveLength(2);
    expect(res.data?.items).toHaveLength(1);
    expect((res.data?.items[0].driver as any).password).toBeUndefined();
  });

  it('rejects unbooked New leads, foreign leads, and already Completed leads', async () => {
    prismaMock.lead.findUnique.mockResolvedValue(null);
    await expect(
      leadOrderService.completeLeadByVendorAsync(7, 21, {}),
    ).rejects.toThrow(NotFoundException);

    prismaMock.lead.findUnique.mockResolvedValue({
      ...bookedLead,
      vendor_id: 99,
    });
    await expect(
      leadOrderService.completeLeadByVendorAsync(7, 21, {}),
    ).rejects.toThrow(ForbiddenException);

    prismaMock.lead.findUnique.mockResolvedValue({
      ...bookedLead,
      status: LeadStatus.New,
      customer_id: null,
      order_status: null,
    });
    await expect(
      leadOrderService.completeLeadByVendorAsync(7, 21, {}),
    ).rejects.toThrow(BadRequestException);

    prismaMock.lead.findUnique.mockResolvedValue({
      ...bookedLead,
      status: LeadStatus.Completed,
      order_status: OrderStatus.Completed,
    });
    await expect(
      leadOrderService.completeLeadByVendorAsync(7, 21, {}),
    ).rejects.toThrow(BadRequestException);
  });

  it('uploads job_card image and deletes legacy physical_dropoff_vcrf_image', async () => {
    prismaMock.lead.findUnique
      .mockResolvedValueOnce({ ...bookedLead })
      .mockResolvedValueOnce({ ...bookedLead })
      .mockResolvedValueOnce({
        ...bookedLead,
        physical_dropoff_vcrf_image: null,
        job_card_images: [
          'https://cdn.example.com/lead-order/21/vendor/job-card/0/jc.jpg',
        ],
      });
    prismaMock.lead.update.mockResolvedValue({});

    const fakeFile = {
      buffer: Buffer.from('img'),
      originalname: 'jc.jpg',
      mimetype: 'image/jpeg',
      size: 3,
    } as Express.Multer.File;

    const uploadRes = await fulfillmentController.uploadLeadImages(
      { user: { id: 7 } },
      21,
      'job_card',
      [fakeFile],
    );
    expect(uploadRes.data?.urls).toEqual([
      'https://cdn.example.com/lead-order/21/vcrf-drop.jpg',
      'https://cdn.example.com/lead-order/21/vendor/job-card/0/jc.jpg',
    ]);

    const deleteRes = await fulfillmentController.deleteLeadImages(
      { user: { id: 7 } },
      21,
      'job_card',
      { url: 'https://cdn.example.com/lead-order/21/vcrf-drop.jpg' },
    );
    expect(prismaMock.lead.update).toHaveBeenLastCalledWith({
      where: { id: 21 },
      data: expect.objectContaining({
        physical_dropoff_vcrf_image: null,
      }),
    });
    expect(deleteRes.data?.removed_urls).toEqual([
      'https://cdn.example.com/lead-order/21/vcrf-drop.jpg',
    ]);
  });

  it('completes a booked lead on behalf of the driver with Vendor attribution', async () => {
    prismaMock.lead.findUnique
      .mockResolvedValueOnce({ ...bookedLead })
      .mockResolvedValueOnce({
        ...bookedLead,
        status: LeadStatus.Completed,
        order_status: OrderStatus.Completed,
        completed_by_role: Role.Vendor,
        completed_by_id: 7,
        pickup_time: new Date('2026-12-23T09:20:00.000Z'),
        completion_time: new Date('2026-12-23T10:15:00.000Z'),
        driver: { ...bookedLead.driver },
      });
    prismaMock.lead.update.mockResolvedValue({});

    const res = await fulfillmentController.completeLead({ user: { id: 7 } }, 21, {
      start_time: '2026-12-23T09:00:00.000Z',
      pickup_time: '2026-12-23T09:20:00.000Z',
      drop_time: '2026-12-23T10:15:00.000Z',
      remarks: 'Lead completed by vendor',
    });

    expect(prismaMock.lead.update).toHaveBeenCalledWith({
      where: { id: 21 },
      data: expect.objectContaining({
        status: LeadStatus.Completed,
        order_status: OrderStatus.Completed,
        completed_by_role: Role.Vendor,
        completed_by_id: 7,
        remarks: 'Lead completed by vendor',
      }),
    });
    expect(res.data?.is_completed_by_vendor).toBe(true);
    expect(res.data?.completed_by_role).toBe(Role.Vendor);
  });

  it('blocks driver lead OTP verification on Completed leads and records Driver attribution on DROP OTP', async () => {
    prismaMock.lead.findUnique.mockResolvedValue({
      ...bookedLead,
      status: LeadStatus.Completed,
      order_status: OrderStatus.Completed,
    });
    await expect(
      leadOrderService.verifyOrderOtpAsync(21, OrderOtpType.DROP, '000000', 15),
    ).rejects.toThrow(BadRequestException);

    prismaMock.lead.findUnique.mockResolvedValue({
      ...bookedLead,
      status: LeadStatus.Booked,
      order_status: OrderStatus.OtpPending,
    });
    prismaMock.lead_otp.findUnique.mockResolvedValue({
      id: 300,
      otp: '654321',
      is_verified: false,
      expires_at: new Date('9999-12-31'),
    });
    prismaMock.lead_otp.update.mockResolvedValue({});
    prismaMock.lead.update.mockResolvedValue({});

    await leadOrderService.verifyOrderOtpAsync(
      21,
      OrderOtpType.DROP,
      '654321',
      15,
    );

    expect(prismaMock.lead.update).toHaveBeenCalledWith({
      where: { id: 21 },
      data: expect.objectContaining({
        status: LeadStatus.Completed,
        order_status: OrderStatus.Completed,
        completed_by_role: Role.Driver,
        completed_by_id: 15,
      }),
    });
  });

  it('registers Swagger/OpenAPI schemas cleanly for all VendorLeadController endpoints', async () => {
    const app = moduleRef.createNestApplication();
    await app.init();

    try {
      const swaggerConfig = new DocumentBuilder().setTitle('Test').build();
      const document = SwaggerModule.createDocument(app, swaggerConfig);

      expect(document.paths['/vendor/lead/list']?.post?.tags).toEqual([
        'Vendor - Lead',
      ]);
      expect(document.paths['/vendor/lead/{id}']?.get?.tags).toEqual([
        'Vendor - Lead',
      ]);
      expect(
        document.paths['/vendor/lead/{id}/images/{category}']?.put?.tags,
      ).toEqual(['Vendor - Fulfillment']);
      expect(
        document.paths['/vendor/lead/{id}/images/{category}']?.delete?.tags,
      ).toEqual(['Vendor - Fulfillment']);
      expect(
        document.paths['/vendor/lead/{id}/timestamps']?.patch?.tags,
      ).toEqual(['Vendor - Fulfillment']);
      expect(document.paths['/vendor/lead/{id}/complete']?.post?.tags).toEqual([
        'Vendor - Fulfillment',
      ]);
    } finally {
      await app.close();
    }
  });
});
