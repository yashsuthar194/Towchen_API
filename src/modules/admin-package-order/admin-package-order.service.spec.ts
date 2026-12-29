import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException } from '@nestjs/common';
import {
  AdminPackageOrderService,
  hasCabService,
  hasHotelService,
} from './admin-package-order.service';
import { PrismaService } from 'src/core/prisma/prisma.service';
import { StorageService } from 'src/services/storage/storage.service';
import { DispatchService } from '../dispatch/dispatch.service';
import { MapsService } from 'src/services/maps/maps.service';
import { TrackingService } from '../live-tracking/tracking.service';
import {
  ClientType,
  DispatchType,
  FuelType,
  OrderStatus,
  OrderType,
  VehicleCurrentStatus,
} from '@prisma/client';

describe('AdminPackageOrderService - Unit Tests', () => {
  let service: AdminPackageOrderService;
  let prisma: any;

  const mockPrisma = {
    dealer_package_order: {
      findUnique: jest.fn(),
      updateMany: jest.fn(),
      update: jest.fn(),
    },
    sub_service: {
      findUnique: jest.fn(),
    },
    admin_package_order: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
    },
    $transaction: jest.fn((callback) => callback(mockPrisma)),
  };

  const mockStorageService = {
    uploadFileAsync: jest.fn(),
  };

  const mockDispatchService = {
    hasDriverScheduleConflictAsync: jest.fn().mockResolvedValue(false),
    autoAssignScheduledDriverAsync: jest.fn().mockResolvedValue({
      driverId: 10,
      vendorId: 5,
      vehicleId: 2,
      distanceKm: 3.5,
    }),
  };

  const mockMapsService = {
    resolveAddressByPlaceIdAsync: jest.fn().mockResolvedValue({
      latitude: 19.076,
      longitude: 72.877,
      address: 'Test Address',
    }),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AdminPackageOrderService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: StorageService, useValue: mockStorageService },
        { provide: DispatchService, useValue: mockDispatchService },
        { provide: MapsService, useValue: mockMapsService },
        {
          provide: TrackingService,
          useValue: {
            startPickupLegAsync: jest.fn().mockResolvedValue(null),
            handleDriverReassignedAsync: jest.fn().mockResolvedValue(undefined),
            cancelTargetTrackingAsync: jest.fn().mockResolvedValue(undefined),
          },
        },
      ],
    }).compile();

    service = module.get<AdminPackageOrderService>(AdminPackageOrderService);
    prisma = module.get<PrismaService>(PrismaService);
    jest.clearAllMocks();
  });

  describe('Extra Services Helpers', () => {
    it('should detect Cab correctly', () => {
      expect(hasCabService(['Cab'])).toBe(true);
      expect(hasCabService(['cab'])).toBe(true);
      expect(hasCabService([' CAB '])).toBe(true);
      expect(hasCabService(['Hotel Accomodation'])).toBe(false);
      expect(hasCabService([])).toBe(false);
      expect(hasCabService(undefined)).toBe(false);
    });

    it('should detect Hotel Accommodation correctly', () => {
      expect(hasHotelService(['Hotel Accomodation'])).toBe(true);
      expect(hasHotelService(['Hotel Accommodation'])).toBe(true);
      expect(hasHotelService(['hotel'])).toBe(true);
      expect(hasHotelService(['HOTEL ACCOMODATION'])).toBe(true);
      expect(hasHotelService(['Cab'])).toBe(false);
      expect(hasHotelService([])).toBe(false);
      expect(hasHotelService(undefined)).toBe(false);
    });
  });

  describe('createOrderAsync with Extra Services', () => {
    const futureDate = new Date();
    futureDate.setFullYear(futureDate.getFullYear() + 1);

    const basePackage = {
      id: 10,
      order_number: 'ORD-PKG-1001',
      formated_id: 'MBR0000001',
      status: 'Active',
      expiry_date: futureDate,
      incidents_allowed: 5,
      incidents_used: 1,
      cab_service_allowed: 3,
      cab_service_used: 0,
      hotel_accommodation_allowed: 2,
      hotel_accommodation_used: 0,
      dealer: { id: 1, name: 'Tata Motors', is_deleted: false },
    };

    const futureActivationTime = new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString();

    const baseDto = {
      order_type: OrderType.Package,
      sub_service_id: 1,
      activation_time: futureActivationTime,
      pickup_latitude: 19.076,
      pickup_longitude: 72.877,
      client_type: ClientType.Dealer,
      client_id: 1,
      dealer_id: 1,
      tp_membership_id: 10,
      dealer_package_order_id: 10,
      dealer_customer_id: 5,
      customer: 'Jainish Panchal',
      customer_name: 'Jainish Panchal',
      customer_number: '+919016616324',
      vehicle_make: 'Tata',
      vehicle_model: 'Altroz',
      vehicle_fuel_type: FuelType.Diesel,
      vehicle_registration_number: 'GJ01HA9667',
      vehicle_reg_number: 'GJ01HA9667',
      vehicle_chassis_number: 'MB28431SDSD45153',
      vehicle_current_status: VehicleCurrentStatus.AtHouse,
      vehicle_problem: 'Vehicle breakdown and tyre flat',
      extra_services: ['Cab', 'Hotel Accomodation'],
    } as any;

    it('should throw BadRequestException if Cab incidents are exhausted', async () => {
      mockPrisma.dealer_package_order.findUnique.mockResolvedValue({
        ...basePackage,
        cab_service_allowed: 3,
        cab_service_used: 3, // exhausted!
      });

      await expect(service.createOrderAsync(baseDto, [])).rejects.toThrow(
        BadRequestException,
      );
    });

    it('should throw BadRequestException if Hotel incidents are exhausted', async () => {
      mockPrisma.dealer_package_order.findUnique.mockResolvedValue({
        ...basePackage,
        hotel_accommodation_allowed: 2,
        hotel_accommodation_used: 2, // exhausted!
      });

      await expect(service.createOrderAsync(baseDto, [])).rejects.toThrow(
        BadRequestException,
      );
    });

    it('should atomically reserve service, cab, and hotel incidents when valid', async () => {
      mockPrisma.dealer_package_order.findUnique.mockResolvedValue(basePackage);
      mockPrisma.sub_service.findUnique.mockResolvedValue({
        id: 1,
        journey_type: 'ThreeWay',
      });
      mockPrisma.dealer_package_order.updateMany.mockResolvedValue({ count: 1 });
      mockPrisma.admin_package_order.findFirst.mockResolvedValue(null);
      mockPrisma.admin_package_order.findUnique.mockResolvedValue(null);
      mockPrisma.admin_package_order.create.mockResolvedValue({
        id: 1,
        formated_id: 'APO0000001',
        status: OrderStatus.Scheduled,
        dispatch_type: DispatchType.ScheduledLater,
        extra_services: ['Cab', 'Hotel Accomodation'],
      });

      const result = await service.createOrderAsync(baseDto, []);

      expect(mockPrisma.dealer_package_order.updateMany).toHaveBeenCalledWith({
        where: {
          id: 10,
          incidents_used: { lt: 5 },
          cab_service_used: { lt: 3 },
          hotel_accommodation_used: { lt: 2 },
        },
        data: {
          incidents_used: { increment: 1 },
          cab_service_used: { increment: 1 },
          hotel_accommodation_used: { increment: 1 },
        },
      });

      expect(result.id).toBe(1);
      expect(result.extra_services).toEqual(['Cab', 'Hotel Accomodation']);
    });

    it('should create order successfully when FlutterFlow payload variable names are provided', async () => {
      const flutterFlowDto: any = {
        order_type: OrderType.Package,
        sub_service_id: 1,
        activation_time: futureActivationTime,
        pickup_latitude: 19.076,
        pickup_longitude: 72.877,
        client_type: ClientType.Dealer,
        client_id: 1,
        tp_membership_id: 10,
        customer: 'Jainish Panchal',
        customer_number: '+919016616324',
        vehicle_make: 'Tata',
        vehicle_model: 'Altroz',
        vehicle_fuel_type: FuelType.Diesel,
        vehicle_registration_number: 'GJ01HA9667',
        vehicle_chassis_number: 'MB28431SDSD45153',
        vehicle_current_status: VehicleCurrentStatus.AtHouse,
        vehicle_problem: 'Vehicle breakdown and tyre flat',
        extra_services: ['Cab'],
      };

      mockPrisma.dealer_package_order.findUnique.mockResolvedValue(basePackage);
      mockPrisma.sub_service.findUnique.mockResolvedValue({
        id: 1,
        journey_type: 'ThreeWay',
      });
      mockPrisma.dealer_package_order.updateMany.mockResolvedValue({ count: 1 });
      mockPrisma.admin_package_order.findFirst.mockResolvedValue(null);
      mockPrisma.admin_package_order.findUnique.mockResolvedValue(null);
      mockPrisma.admin_package_order.create.mockResolvedValue({
        id: 2,
        formated_id: 'APO0000002',
        dealer_id: 1,
        dealer_package_order_id: 10,
        customer_name: 'Jainish Panchal',
        vehicle_reg_number: 'GJ01HA9667',
        remarks: 'Vehicle breakdown and tyre flat',
        status: OrderStatus.Scheduled,
        dispatch_type: DispatchType.ScheduledLater,
        extra_services: ['Cab'],
        images: [],
      });

      const result = await service.createOrderAsync(flutterFlowDto, []);

      expect(result.id).toBe(2);
      expect(result.client_id).toBe(1);
      expect(result.tp_membership_id).toBe(10);
      expect(result.customer).toBe('Jainish Panchal');
      expect(result.vehicle_registration_number).toBe('GJ01HA9667');
      expect(result.vehicle_problem).toBe('Vehicle breakdown and tyre flat');
    });

    it('should throw BadRequestException if activation_time is missing', async () => {
      mockPrisma.dealer_package_order.findUnique.mockResolvedValue(basePackage);
      const dtoWithoutActivation = { ...baseDto, activation_time: undefined };

      await expect(service.createOrderAsync(dtoWithoutActivation, [])).rejects.toThrow(
        BadRequestException,
      );
    });

    it('should throw BadRequestException if activation_time is less than 2 hours in future', async () => {
      mockPrisma.dealer_package_order.findUnique.mockResolvedValue(basePackage);
      const dtoNearActivation = {
        ...baseDto,
        activation_time: new Date(Date.now() + 30 * 60 * 1000).toISOString(), // 30 minutes in future
      };

      await expect(service.createOrderAsync(dtoNearActivation, [])).rejects.toThrow(
        'Scheduled activation_time must be at least 120 minutes (2 hours) in the future.',
      );
    });

    it('should throw BadRequestException if activation_time is beyond package expiry date', async () => {
      mockPrisma.dealer_package_order.findUnique.mockResolvedValue({
        ...basePackage,
        expiry_date: new Date(Date.now() + 4 * 60 * 60 * 1000), // expires in 4 hours
      });
      const dtoBeyondExpiry = {
        ...baseDto,
        activation_time: new Date(Date.now() + 5 * 60 * 60 * 1000).toISOString(), // 5 hours in future
      };

      await expect(service.createOrderAsync(dtoBeyondExpiry, [])).rejects.toThrow(
        /Cannot schedule order beyond package expiry date/,
      );
    });
  });

  describe('cancelOrderAsync with Extra Services', () => {
    it('should refund service, cab, and hotel incidents when order with extra services is cancelled', async () => {
      const order = {
        id: 1,
        formated_id: 'APO0000001',
        status: OrderStatus.New,
        dealer_package_order_id: 10,
        extra_services: ['Cab', 'Hotel Accomodation'],
        dealer_package_order: {
          id: 10,
          incidents_used: 2,
          cab_service_used: 1,
          hotel_accommodation_used: 1,
        },
      };

      mockPrisma.admin_package_order.findUnique.mockResolvedValue(order);
      mockPrisma.admin_package_order.update.mockResolvedValue({
        ...order,
        status: OrderStatus.Cancelled,
        cancel_reason: 'Customer cancelled',
      });
      mockPrisma.dealer_package_order.update.mockResolvedValue({});

      await service.cancelOrderAsync(1, 'Customer cancelled');

      expect(mockPrisma.dealer_package_order.update).toHaveBeenCalledWith({
        where: { id: 10 },
        data: {
          incidents_used: { decrement: 1 },
          cab_service_used: { decrement: 1 },
          hotel_accommodation_used: { decrement: 1 },
        },
      });
    });
  });
});
