import { BadRequestException, ConflictException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import {
  ConsentEntityType,
  ConsentStatus,
  ConsentStep,
  ConsentType,
  DealerPackageStatus,
  DealerPayoutRequestStatus,
  DealerPayoutStatus,
  PackagePaymentStatus,
  Role,
} from '@prisma/client';
import { DealerPackageOrderService } from './dealer-package-order.service';
import { PrismaService } from 'src/core/prisma/prisma.service';
import { PackagePdfService } from './services/package-pdf.service';
import { StorageService } from 'src/services/storage/storage.service';
import { RazorpayService } from 'src/services/razorpay/razorpay.service';

describe('DealerPackageOrderService - Contracts & Prefill Tests', () => {
  let service: DealerPackageOrderService;

  const mockPrisma: any = {
    dealer: {
      findFirst: jest.fn(),
    },
    dealer_package_order: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
      count: jest.fn(),
      updateMany: jest.fn(),
    },
    dealer_payout_request: {
      create: jest.fn(),
      update: jest.fn(),
    },
    consent_request: {
      create: jest.fn(),
    },
    consent_audit_log: {
      create: jest.fn(),
    },
    $transaction: jest.fn(async (cb) => cb(mockPrisma)),
  };

  const mockPdf = { generateCertificatePdfAsync: jest.fn() };
  const mockStorage = { uploadFileAsync: jest.fn() };
  const mockRazorpay = {
    isConfigured: jest.fn(() => true),
    getKeyId: jest.fn(() => 'rzp_test_mock'),
    createOrderAsync: jest.fn(),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        DealerPackageOrderService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: PackagePdfService, useValue: mockPdf },
        { provide: StorageService, useValue: mockStorage },
        { provide: RazorpayService, useValue: mockRazorpay },
      ],
    }).compile();

    service = module.get<DealerPackageOrderService>(DealerPackageOrderService);
    jest.clearAllMocks();
  });

  describe('findContractsByDealerAsync', () => {
    it('should return active customer contracts with service, cab, and hotel incidents', async () => {
      const futureDate = new Date();
      futureDate.setFullYear(futureDate.getFullYear() + 1);

      mockPrisma.dealer_package_order.findMany.mockResolvedValue([
        {
          id: 10,
          formated_id: 'MBR0000001',
          order_number: 'ORD-PKG-1001',
          plan_name: 'Gold RSA Plan',
          status: 'Active',
          expiry_date: futureDate,
          incidents_allowed: 5,
          incidents_used: 2,
          cab_service_allowed: 3,
          cab_service_used: 1,
          hotel_accommodation_allowed: 2,
          hotel_accommodation_used: 0,
          customer: {
            id: 5,
            customer_name: 'Jainish Panchal',
            customer_number: '+919016616324',
          },
          vehicle: {
            id: 8,
            vehicle_reg_number: 'GJ01HA9667',
            vehicle_make: 'Tata',
            vehicle_model: 'Altroz',
          },
        },
      ]);

      const contracts = await service.findContractsByDealerAsync(1);

      expect(contracts).toHaveLength(1);
      const c = contracts[0];
      expect(c.id).toBe(10);
      expect(c.formated_id).toBe('MBR0000001');
      expect(c.order_number).toBe('ORD-PKG-1001');
      expect(c.plan_name).toBe('Gold RSA Plan');
      expect(c.customer_name).toBe('Jainish Panchal');
      expect(c.customer_number).toBe('+919016616324');
      expect(c.vehicle_reg_number).toBe('GJ01HA9667');
      expect(c.available_service_incidents).toBe(3);
      expect(c.available_cab_incidents).toBe(2);
      expect(c.available_hotel_incidents).toBe(2);
      expect(c.can_create_order).toBe(true);
    });
  });

  describe('getPrefillDetailsAsync', () => {
    it('should return complete prefill data including cab and hotel counts', async () => {
      const futureDate = new Date();
      futureDate.setFullYear(futureDate.getFullYear() + 1);

      mockPrisma.dealer_package_order.findUnique.mockResolvedValue({
        id: 10,
        formated_id: 'MBR0000001',
        order_number: 'ORD-PKG-1001',
        plan_name: 'Gold RSA Plan',
        car_segment: 'Hatchback',
        status: 'Active',
        expiry_date: futureDate,
        start_date: new Date(),
        incidents_allowed: 5,
        incidents_used: 2,
        cab_service_allowed: 3,
        cab_service_used: 0,
        hotel_accommodation_allowed: 3,
        hotel_accommodation_used: 0,
        dealer: {
          id: 1,
          name: 'Tata Motors Dealership',
          formated_id: 'DLR0000001',
          number: '+919876543210',
          email: 'dealer@tatamotors.com',
        },
        customer: {
          id: 5,
          customer_name: 'Jainish Panchal',
          customer_number: '+919016616324',
          alternative_number: '+919825000000',
        },
        vehicle: {
          id: 8,
          vehicle_make: 'Tata',
          vehicle_model: 'Altroz',
          variant: 'Dark Smart AT',
          vehicle_fuel_type: 'Diesel',
          body_type: 'Hatchback',
          vehicle_reg_number: 'GJ01HA9667',
          chassis_number: 'MB28431SDSD45153',
        },
      });

      const details = await service.getPrefillDetailsAsync(10);

      expect(details.dealer.id).toBe(1);
      expect(details.package.id).toBe(10);
      expect(details.package.available_service_incidents).toBe(3);
      expect(details.package.available_cab_incidents).toBe(3);
      expect(details.package.available_hotel_incidents).toBe(3);
      expect(details.package.can_create_order).toBe(true);

      // Customer fields
      expect(details.customer.id).toBe(5);
      expect(details.customer.name).toBe('Jainish Panchal');
      expect(details.customer.number).toBe('+919016616324');
      expect(details.customer.alternate_number).toBe('+919825000000');

      // Vehicle fields
      expect(details.vehicle.id).toBe(8);
      expect(details.vehicle.make).toBe('Tata');
      expect(details.vehicle.model).toBe('Altroz');
      expect(details.vehicle.variant).toBe('Dark Smart AT');
      expect(details.vehicle.fuel_type).toBe('Diesel');
      expect(details.vehicle.reg_number).toBe('GJ01HA9667');
      expect(details.vehicle.chassis_number).toBe('MB28431SDSD45153');

      // Top level convenience counts matching UI
      expect(details.available_service_incidents).toBe(3);
      expect(details.available_cab_incidents).toBe(3);
      expect(details.available_hotel_incidents).toBe(3);
    });

    it('should return can_create_order: false with reason when service incidents are exhausted (without throwing 400)', async () => {
      const futureDate = new Date();
      futureDate.setFullYear(futureDate.getFullYear() + 1);

      mockPrisma.dealer_package_order.findUnique.mockResolvedValue({
        id: 10,
        formated_id: 'MBR0000001',
        order_number: 'ORD-PKG-1001',
        plan_name: 'Gold RSA Plan',
        status: 'Active',
        expiry_date: futureDate,
        incidents_allowed: 5,
        incidents_used: 5, // All used!
        cab_service_allowed: 3,
        cab_service_used: 0,
        hotel_accommodation_allowed: 3,
        hotel_accommodation_used: 0,
        dealer: { id: 1, name: 'Tata' },
        customer: { id: 5, customer_name: 'Jainish' },
        vehicle: { id: 8, vehicle_reg_number: 'GJ01HA9667' },
      });

      const details = await service.getPrefillDetailsAsync(10);

      expect(details.package.can_create_order).toBe(false);
      expect(details.package.cannot_create_reason).toContain('All 5 package service incidents have already been used');
      expect(details.package.available_service_incidents).toBe(0);
    });
  });

  describe('requestPayoutAsync', () => {
    it('should reject non-Active packages', async () => {
      mockPrisma.dealer.findFirst.mockResolvedValue({ id: 1, formated_id: 'DLR001', name: 'Test Dealer' });
      mockPrisma.dealer_package_order.findMany.mockResolvedValue([
        {
          id: 11,
          order_number: 'ORD-11',
          status: DealerPackageStatus.PendingInspection,
          payment_status: PackagePaymentStatus.Completed,
          payout_status: DealerPayoutStatus.Unpaid,
          payout_amount: 500,
        },
      ]);

      await expect(
        service.requestPayoutAsync(1, { package_order_ids: [11] }),
      ).rejects.toThrow(BadRequestException);
    });

    it('should reject packages whose payment_status is not Completed', async () => {
      mockPrisma.dealer.findFirst.mockResolvedValue({ id: 1, formated_id: 'DLR001', name: 'Test Dealer' });
      mockPrisma.dealer_package_order.findMany.mockResolvedValue([
        {
          id: 11,
          order_number: 'ORD-11',
          status: DealerPackageStatus.Active,
          payment_status: PackagePaymentStatus.PendingInternalSettlement,
          payout_status: DealerPayoutStatus.Unpaid,
          payout_amount: 500,
        },
      ]);

      await expect(
        service.requestPayoutAsync(1, { package_order_ids: [11] }),
      ).rejects.toThrow(BadRequestException);
    });

    it('should throw ConflictException if any package already has PayoutPending or Paid', async () => {
      mockPrisma.dealer.findFirst.mockResolvedValue({ id: 1, formated_id: 'DLR001', name: 'Test Dealer' });
      mockPrisma.dealer_package_order.findMany.mockResolvedValue([
        {
          id: 11,
          order_number: 'ORD-11',
          status: DealerPackageStatus.Active,
          payment_status: PackagePaymentStatus.Completed,
          payout_status: DealerPayoutStatus.PayoutPending,
          payout_amount: 500,
        },
      ]);

      await expect(
        service.requestPayoutAsync(1, { package_order_ids: [11] }),
      ).rejects.toThrow(ConflictException);
    });

    it('should lock eligible packages, sum payout_amount, and create PayoutRequest consent', async () => {
      mockPrisma.dealer.findFirst.mockResolvedValue({ id: 1, formated_id: 'DLR001', name: 'Test Dealer' });
      mockPrisma.dealer_package_order.findMany.mockResolvedValue([
        {
          id: 11,
          order_number: 'ORD-11',
          plan_name: 'Gold',
          amount: 2000,
          payout_percentage: 15,
          payout_amount: 300,
          status: DealerPackageStatus.Active,
          payment_status: PackagePaymentStatus.Completed,
          payout_status: DealerPayoutStatus.Unpaid,
        },
        {
          id: 12,
          order_number: 'ORD-12',
          plan_name: 'Silver',
          amount: 1000,
          payout_percentage: 15,
          payout_amount: 150,
          status: DealerPackageStatus.Active,
          payment_status: PackagePaymentStatus.Completed,
          payout_status: DealerPayoutStatus.Unpaid,
        },
      ]);
      mockPrisma.dealer_payout_request.create.mockResolvedValue({ id: 50, total_amount: 450, package_count: 2 });
      mockPrisma.dealer_package_order.updateMany.mockResolvedValue({ count: 2 });
      mockPrisma.consent_request.create.mockResolvedValue({
        id: 90,
        entity_type: ConsentEntityType.DealerPayout,
        entity_id: 50,
        consent_type: ConsentType.PayoutRequest,
        status: ConsentStatus.PendingApproval,
        current_step: ConsentStep.Approval,
        created_by_role: Role.Dealer,
      });
      mockPrisma.dealer_payout_request.update.mockResolvedValue({
        id: 50,
        total_amount: 450,
        package_count: 2,
        status: DealerPayoutRequestStatus.Pending,
        consent_request_id: 90,
      });

      const res = await service.requestPayoutAsync(1, {
        package_order_ids: [11, 12],
        remarks: 'Batch payout',
      });

      expect(mockPrisma.dealer_payout_request.create).toHaveBeenCalledWith({
        data: {
          dealer_id: 1,
          total_amount: 450,
          package_count: 2,
          status: DealerPayoutRequestStatus.Pending,
          remarks: 'Batch payout',
        },
      });
      expect(mockPrisma.dealer_package_order.updateMany).toHaveBeenCalledWith({
        where: {
          id: { in: [11, 12] },
          dealer_id: 1,
          status: DealerPackageStatus.Active,
          payment_status: PackagePaymentStatus.Completed,
          payout_status: DealerPayoutStatus.Unpaid,
        },
        data: {
          payout_status: DealerPayoutStatus.PayoutPending,
          payout_request_id: 50,
        },
      });
      expect(res.consent_request.consent_type).toBe(ConsentType.PayoutRequest);
      expect(res.payout_request.consent_request_id).toBe(90);
    });
  });

  describe('findAllByDealerAsync - isPayoutAvailable flag', () => {
    it('should map isPayoutAvailable accurately based on status, payment_status, payout_status, and payout_amount', async () => {
      mockPrisma.dealer_package_order.count.mockResolvedValue(3);
      mockPrisma.dealer_package_order.findMany.mockResolvedValue([
        {
          id: 1,
          status: DealerPackageStatus.Active,
          payment_status: PackagePaymentStatus.Completed,
          payout_status: DealerPayoutStatus.Unpaid,
          payout_amount: 300,
        },
        {
          id: 2,
          status: DealerPackageStatus.Active,
          payment_status: PackagePaymentStatus.Completed,
          payout_status: DealerPayoutStatus.PayoutPending,
          payout_amount: 300,
        },
        {
          id: 3,
          status: DealerPackageStatus.PendingInspection,
          payment_status: PackagePaymentStatus.Completed,
          payout_status: DealerPayoutStatus.Unpaid,
          payout_amount: 300,
        },
      ]);

      const result = await service.findAllByDealerAsync(1, {});

      expect(result.items[0].isPayoutAvailable).toBe(true);
      expect(result.items[1].isPayoutAvailable).toBe(false);
      expect(result.items[2].isPayoutAvailable).toBe(false);
    });
  });
});
