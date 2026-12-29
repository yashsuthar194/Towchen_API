import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Test, TestingModule } from '@nestjs/testing';
import { LeadStatus, OrderStatus } from '@prisma/client';
import { PrismaService } from 'src/core/prisma/prisma.service';
import { CallerService } from 'src/services/jwt/caller.service';
import { AdminGuard } from 'src/services/jwt/guards/admin.guard';
import { JwtAuthGuard } from 'src/services/jwt/guards/jwt-auth.guard';
import { VendorGuard } from 'src/services/jwt/guards/vendor.guard';
import { JwtService } from 'src/services/jwt/jwt.service';
import { StorageService } from 'src/services/storage/storage.service';
import { LocationService } from '../location/location.service';
import { VendorDashboardQueryDto } from './dto/vendor-dashboard.dto';
import { VendorController } from './vendor.controller';
import { VendorService } from './vendor.service';

describe('Vendor Dashboard API (GET /vendor/dashboard)', () => {
  let moduleRef: TestingModule;
  let controller: VendorController;
  let prismaMock: {
    order: { groupBy: jest.Mock };
    admin_package_order: { count: jest.Mock };
    lead: { groupBy: jest.Mock };
    driver: { findMany: jest.Mock };
    vehicle: { count: jest.Mock };
  };
  let callerServiceMock: { getUserId: jest.Mock };

  beforeEach(async () => {
    prismaMock = {
      order: {
        groupBy: jest.fn().mockResolvedValue([
          { status: OrderStatus.New, _count: { _all: 4 } },
          { status: OrderStatus.Assigned, _count: { _all: 7 } },
          { status: OrderStatus.InProgress, _count: { _all: 5 } },
          { status: OrderStatus.Completed, _count: { _all: 12 } },
          { status: OrderStatus.Closed, _count: { _all: 30 } },
        ]),
      },
      admin_package_order: {
        count: jest.fn().mockResolvedValue(9),
      },
      lead: {
        groupBy: jest.fn().mockResolvedValue([
          { status: LeadStatus.New, order_status: null, _count: { _all: 3 } },
          {
            status: LeadStatus.Booked,
            order_status: OrderStatus.Assigned,
            _count: { _all: 6 },
          },
          {
            status: LeadStatus.Booked,
            order_status: OrderStatus.InProgress,
            _count: { _all: 2 },
          },
          {
            status: LeadStatus.Completed,
            order_status: OrderStatus.Completed,
            _count: { _all: 8 },
          },
          // Mirrors closed leads that retain LeadStatus.Completed, matching POST /vendor/lead/list
          {
            status: LeadStatus.Completed,
            order_status: OrderStatus.Closed,
            _count: { _all: 11 },
          },
          {
            status: LeadStatus.Cancelled,
            order_status: null,
            _count: { _all: 1 },
          },
        ]),
      },
      driver: {
        findMany: jest.fn().mockResolvedValue([
          { average_rating: 4.0 },
          { average_rating: 5.0 },
          { average_rating: 0 }, // unrated driver excluded from rating mean
        ]),
      },
      vehicle: {
        count: jest.fn().mockResolvedValue(14),
      },
    };

    callerServiceMock = {
      getUserId: jest.fn(() => 42),
    };

    moduleRef = await Test.createTestingModule({
      controllers: [VendorController],
      providers: [
        VendorService,
        { provide: PrismaService, useValue: prismaMock },
        { provide: CallerService, useValue: callerServiceMock },
        { provide: StorageService, useValue: {} },
        { provide: JwtService, useValue: {} },
        { provide: LocationService, useValue: {} },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(VendorGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(AdminGuard)
      .useValue({ canActivate: () => true })
      .compile();

    controller = moduleRef.get<VendorController>(VendorController);
  });

  afterEach(async () => {
    await moduleRef.close();
  });

  it('returns all dashboard sections and metrics matching the dashboard cards', async () => {
    const response = await controller.getDashboard({});

    expect(response.is_success).toBe(true);
    expect(response.status).toBe(200);
    expect(response.data).toEqual({
      orders: {
        new_orders: 4,
        assigned_orders: 7,
        in_progress_orders: 5,
        completed_orders: 12,
        closed_orders: 30,
        manual_orders: 9,
      },
      leads: {
        new_leads: 3,
        assigned_leads: 6,
        in_progress_leads: 2,
        completed_leads: 19,
        closed_leads: 11,
      },
      team_management: {
        my_team: 3,
      },
      vehicle_management: {
        my_vehicles: 14,
      },
      ratings: {
        my_ratings: 4.5,
      },
    });

    expect(prismaMock.order.groupBy).toHaveBeenCalledWith({
      by: ['status'],
      where: {
        vendor_id: 42,
        status: {
          in: [
            OrderStatus.New,
            OrderStatus.Assigned,
            OrderStatus.InProgress,
            OrderStatus.Completed,
            OrderStatus.Closed,
          ],
        },
      },
      _count: { _all: true },
    });
    expect(prismaMock.admin_package_order.count).toHaveBeenCalledWith({
      where: { vendor_id: 42 },
    });
    expect(prismaMock.lead.groupBy).toHaveBeenCalledWith({
      by: ['status', 'order_status'],
      where: { vendor_id: 42 },
      _count: { _all: true },
    });
    expect(prismaMock.driver.findMany).toHaveBeenCalledWith({
      where: { vendor_id: 42, is_deleted: false },
      select: { average_rating: true },
    });
    expect(prismaMock.vehicle.count).toHaveBeenCalledWith({
      where: { vendor_id: 42, is_deleted: false },
    });
  });

  it('defaults missing statuses to 0 and returns my_ratings = 0 when no rated drivers exist', async () => {
    prismaMock.order.groupBy.mockResolvedValue([]);
    prismaMock.admin_package_order.count.mockResolvedValue(0);
    prismaMock.lead.groupBy.mockResolvedValue([]);
    prismaMock.driver.findMany.mockResolvedValue([{ average_rating: 0 }]);
    prismaMock.vehicle.count.mockResolvedValue(0);

    const response = await controller.getDashboard({});

    expect(response.data).toEqual({
      orders: {
        new_orders: 0,
        assigned_orders: 0,
        in_progress_orders: 0,
        completed_orders: 0,
        closed_orders: 0,
        manual_orders: 0,
      },
      leads: {
        new_leads: 0,
        assigned_leads: 0,
        in_progress_leads: 0,
        completed_leads: 0,
        closed_leads: 0,
      },
      team_management: { my_team: 1 },
      vehicle_management: { my_vehicles: 0 },
      ratings: { my_ratings: 0 },
    });
  });

  it('applies start_date and date-only end_date filters to orders, manual orders, and leads only', async () => {
    await controller.getDashboard({
      start_date: '2026-12-01',
      end_date: '2026-12-31',
    });

    const expectedCreatedAt = {
      gte: new Date('2026-12-01T00:00:00.000Z'),
      lte: new Date('2026-12-31T23:59:59.999Z'),
    };

    expect(prismaMock.order.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          vendor_id: 42,
          created_at: expectedCreatedAt,
        }),
      }),
    );
    expect(prismaMock.admin_package_order.count).toHaveBeenCalledWith({
      where: {
        vendor_id: 42,
        created_at: expectedCreatedAt,
      },
    });
    expect(prismaMock.lead.groupBy).toHaveBeenCalledWith({
      by: ['status', 'order_status'],
      where: {
        vendor_id: 42,
        created_at: expectedCreatedAt,
      },
      _count: { _all: true },
    });
    expect(prismaMock.driver.findMany).toHaveBeenCalledWith({
      where: { vendor_id: 42, is_deleted: false },
      select: { average_rating: true },
    });
    expect(prismaMock.vehicle.count).toHaveBeenCalledWith({
      where: { vendor_id: 42, is_deleted: false },
    });
  });

  it('throws BadRequestException when start_date is after end_date', async () => {
    await expect(
      controller.getDashboard({
        start_date: '2026-12-31',
        end_date: '2026-12-01',
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('validates VendorDashboardQueryDto and normalizes blank query strings', async () => {
    const pipe = new ValidationPipe({ transform: true, whitelist: true });

    const valid = (await pipe.transform(
      { start_date: '   ', end_date: '2026-12-31' },
      { type: 'query', metatype: VendorDashboardQueryDto },
    )) as VendorDashboardQueryDto;

    expect(valid).toEqual({
      start_date: undefined,
      end_date: '2026-12-31',
    });

    await expect(
      pipe.transform(
        { start_date: 'not-a-date' },
        { type: 'query', metatype: VendorDashboardQueryDto },
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('registers GET /vendor/dashboard in OpenAPI schema with optional date filters', async () => {
    const app = moduleRef.createNestApplication();
    await app.init();

    try {
      const swaggerConfig = new DocumentBuilder().setTitle('Test').build();
      const document = SwaggerModule.createDocument(app, swaggerConfig);

      const operation = document.paths['/vendor/dashboard']?.get;
      expect(operation).toBeDefined();

      const paramNames = (operation?.parameters ?? []).map(
        (p) => (p as { name: string }).name,
      );
      expect(paramNames).toEqual(
        expect.arrayContaining(['start_date', 'end_date']),
      );
    } finally {
      await app.close();
    }
  });
});
