import { Test, TestingModule } from '@nestjs/testing';
import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import {
  DisputeType,
  DisputeStatus,
  DisputeStep,
  DisputeAction,
  DisputeRole,
  OrderStatus,
  Role,
} from '@prisma/client';
import { DisputeService } from './dispute.service';
import { PrismaService } from 'src/core/prisma/prisma.service';
import { StorageService } from 'src/services/storage/storage.service';
import { JwtPayload } from 'src/services/jwt/interfaces/jwt-payload.interface';

describe('DisputeService', () => {
  let service: DisputeService;
  let prisma: any;
  let storageService: any;

  const vendorCaller: JwtPayload = {
    id: 10,
    type: Role.Vendor,
    email: 'vendor@towchen.com',
  };

  const resolverAdmin: JwtPayload = {
    id: 201,
    type: Role.Admin,
    email: 'resolver@towchen.com',
  };

  const verifierAdmin: JwtPayload = {
    id: 202,
    type: Role.Admin,
    email: 'verifier@towchen.com',
  };

  const finalizerAdmin: JwtPayload = {
    id: 203,
    type: Role.Admin,
    email: 'finalizer@towchen.com',
  };

  const superAdminCaller: JwtPayload = {
    id: 1,
    type: Role.SuperAdmin,
    email: 'superadmin@towchen.com',
  };

  beforeEach(async () => {
    prisma = {
      order: {
        findUnique: jest.fn(),
      },
      admin: {
        findUnique: jest.fn(),
      },
      consent_request: {
        findFirst: jest.fn(),
      },
      dispute_request: {
        findUnique: jest.fn(),
        findFirst: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
        findMany: jest.fn(),
        count: jest.fn(),
      },
      dispute_audit_log: {
        create: jest.fn(),
        findFirst: jest.fn(),
        findMany: jest.fn(),
      },
      $transaction: jest.fn(async (cb) => cb(prisma)),
    };

    storageService = {
      uploadFileAsync: jest.fn().mockResolvedValue({
        url: 'https://s3.amazonaws.com/towchen-bucket/disputes/toll_proof.jpg',
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        DisputeService,
        { provide: PrismaService, useValue: prisma },
        { provide: StorageService, useValue: storageService },
      ],
    }).compile();

    service = module.get<DisputeService>(DisputeService);
  });

  describe('createDispute', () => {
    const validDto = {
      order_id: 100,
      dispute_type: DisputeType.TollDispute,
      claimed_amount: 500.0,
      description: 'Expressway toll charge',
    };

    const mockProofFile = {
      buffer: Buffer.from('proof-binary'),
      originalname: 'receipt.pdf',
      mimetype: 'application/pdf',
      size: 12,
    } as Express.Multer.File;

    it('should throw ForbiddenException if caller is not a Vendor or Admin', async () => {
      const driverCaller: JwtPayload = { id: 5, type: Role.Driver, email: 'd@t.com' };
      await expect(
        service.createDispute(validDto, driverCaller, mockProofFile),
      ).rejects.toThrow(
        ForbiddenException,
      );
    });

    it('should throw NotFoundException if order does not exist', async () => {
      prisma.order.findUnique.mockResolvedValue(null);
      await expect(
        service.createDispute(validDto, vendorCaller, mockProofFile),
      ).rejects.toThrow(
        NotFoundException,
      );
    });

    it('should throw ForbiddenException if vendor does not own the order', async () => {
      prisma.order.findUnique.mockResolvedValue({
        id: 100,
        formated_id: 'ORD0000100',
        vendor_id: 999, // Different vendor
        status: OrderStatus.Completed,
      });

      await expect(
        service.createDispute(validDto, vendorCaller, mockProofFile),
      ).rejects.toThrow(
        ForbiddenException,
      );
    });

    it('should throw BadRequestException if order is not Completed', async () => {
      prisma.order.findUnique.mockResolvedValue({
        id: 100,
        formated_id: 'ORD0000100',
        vendor_id: 10,
        status: OrderStatus.InProgress,
      });

      await expect(
        service.createDispute(validDto, vendorCaller, mockProofFile),
      ).rejects.toThrow(
        BadRequestException,
      );
    });

    it('should throw BadRequestException if CMS OrderClosure consent already initiated', async () => {
      prisma.order.findUnique.mockResolvedValue({
        id: 100,
        formated_id: 'ORD0000100',
        vendor_id: 10,
        status: OrderStatus.Completed,
      });

      prisma.consent_request.findFirst.mockResolvedValue({
        id: 77,
        status: 'PendingApproval',
      });

      await expect(
        service.createDispute(validDto, vendorCaller, mockProofFile),
      ).rejects.toThrow(
        /Dispute window for Order #100 .* is closed/,
      );
    });

    it('should throw BadRequestException if an active dispute of the same type is already pending', async () => {
      prisma.order.findUnique.mockResolvedValue({
        id: 100,
        formated_id: 'ORD0000100',
        vendor_id: 10,
        status: OrderStatus.Completed,
      });
      prisma.consent_request.findFirst.mockResolvedValue(null);

      prisma.dispute_request.findFirst.mockResolvedValue({
        id: 1,
        formated_id: 'DSP0000001',
        status: DisputeStatus.PendingResolution,
        current_step: DisputeStep.Resolution,
      });

      await expect(
        service.createDispute(validDto, vendorCaller, mockProofFile),
      ).rejects.toThrow(
        /already PendingResolution at step Resolution/,
      );
    });

    it('should throw BadRequestException if proof file is missing or empty', async () => {
      prisma.order.findUnique.mockResolvedValue({
        id: 100,
        formated_id: 'ORD0000100',
        vendor_id: 10,
        status: OrderStatus.Completed,
      });
      prisma.consent_request.findFirst.mockResolvedValue(null);
      prisma.dispute_request.findFirst.mockResolvedValue(null);

      await expect(
        service.createDispute(validDto, vendorCaller),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.createDispute(validDto, vendorCaller, {
          ...mockProofFile,
          buffer: Buffer.alloc(0),
          size: 0,
        }),
      ).rejects.toThrow(BadRequestException);

      expect(storageService.uploadFileAsync).not.toHaveBeenCalled();
    });

    it('should successfully create dispute with single uploaded proof file of any format', async () => {
      prisma.order.findUnique.mockResolvedValue({
        id: 100,
        formated_id: 'ORD0000100',
        vendor_id: 10,
        status: OrderStatus.Completed,
        completion_time: new Date(),
      });
      prisma.consent_request.findFirst.mockResolvedValue(null);
      prisma.dispute_request.findFirst.mockResolvedValue(null);

      prisma.dispute_request.create.mockResolvedValue({
        id: 42,
        formated_id: 'DSP0000042',
        order_id: 100,
        vendor_id: 10,
        dispute_type: DisputeType.TollDispute,
        claimed_amount: 500.0,
        resolved_amount: null,
        proof_urls: ['https://s3.amazonaws.com/towchen-bucket/disputes/toll_proof.jpg'],
        status: DisputeStatus.PendingResolution,
        current_step: DisputeStep.Resolution,
      });

      const spreadsheetFile = {
        buffer: Buffer.from('col1,col2\n1,500'),
        originalname: 'toll-report.csv',
        mimetype: 'text/csv',
        size: 15,
      } as Express.Multer.File;

      const result = await service.createDispute(validDto, vendorCaller, spreadsheetFile);

      expect(result.id).toBe(42);
      expect(result.formated_id).toBe('DSP0000042');
      expect(storageService.uploadFileAsync).toHaveBeenCalledTimes(1);
      expect(storageService.uploadFileAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          originalName: 'toll-report.csv',
          mimeType: 'text/csv',
          size: 15,
          folderPath: expect.stringMatching(/^disputes\/proofs\//),
        }),
      );
      expect(prisma.dispute_request.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            proof_urls: ['https://s3.amazonaws.com/towchen-bucket/disputes/toll_proof.jpg'],
          }),
        }),
      );
      expect(prisma.dispute_audit_log.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            dispute_request_id: 42,
            step: DisputeStep.Resolution,
            action: DisputeAction.Submit,
            claimed_amount: 500.0,
            metadata: expect.objectContaining({
              proof_count: 1,
            }),
          }),
        }),
      );
    });
  });

  describe('Step 2: resolve', () => {
    it('should advance dispute from PendingResolution to PendingVerification', async () => {
      prisma.admin.findUnique.mockResolvedValue({
        id: 201,
        is_deleted: false,
        dispute_roles: [DisputeRole.Resolver],
      });

      prisma.dispute_request.findUnique.mockResolvedValue({
        id: 1,
        formated_id: 'DSP0000001',
        status: DisputeStatus.PendingResolution,
        current_step: DisputeStep.Resolution,
        claimed_amount: 500.0,
        resolved_amount: 500.0,
      });

      prisma.dispute_request.update.mockResolvedValue({
        id: 1,
        status: DisputeStatus.PendingVerification,
        current_step: DisputeStep.Verification,
      });

      const result = await service.resolve(
        1,
        { resolved_amount: 500.0, remarks: 'Valid toll receipt' },
        resolverAdmin,
        {
          buffer: Buffer.from('proof'),
          originalname: 'resolution.pdf',
          mimetype: 'application/pdf',
          size: 5,
        } as Express.Multer.File,
      );
      expect(result.status).toBe(DisputeStatus.PendingVerification);
      expect(storageService.uploadFileAsync).toHaveBeenCalledTimes(1);
      expect(prisma.dispute_audit_log.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            action: DisputeAction.Resolve,
            step: DisputeStep.Resolution,
            previous_status: DisputeStatus.PendingResolution,
            new_status: DisputeStatus.PendingVerification,
            title: 'Dispute Resolution Resolved',
            remarks: 'Resolved: Valid toll receipt',
            file: 'https://s3.amazonaws.com/towchen-bucket/disputes/toll_proof.jpg',
          }),
        }),
      );
    });

    it('should resolve without uploading when optional file is omitted or empty', async () => {
      prisma.admin.findUnique.mockResolvedValue({
        id: 201,
        is_deleted: false,
        dispute_roles: [DisputeRole.Resolver],
      });

      prisma.dispute_request.findUnique.mockResolvedValue({
        id: 1,
        formated_id: 'DSP0000001',
        status: DisputeStatus.PendingResolution,
        current_step: DisputeStep.Resolution,
        claimed_amount: 500.0,
        resolved_amount: 500.0,
      });

      prisma.dispute_request.update.mockResolvedValue({
        id: 1,
        status: DisputeStatus.PendingVerification,
        current_step: DisputeStep.Verification,
      });

      const result = await service.resolve(
        1,
        { resolved_amount: 400.0 },
        resolverAdmin,
      );

      expect(result.status).toBe(DisputeStatus.PendingVerification);
      expect(storageService.uploadFileAsync).not.toHaveBeenCalled();
      expect(prisma.dispute_audit_log.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            action: DisputeAction.Resolve,
            file: null,
          }),
        }),
      );
    });
  });

  describe('Step 3: verify (with price adjustment)', () => {
    it('should allow admin to edit resolved_amount and advance to PendingFinalization', async () => {
      prisma.admin.findUnique.mockResolvedValue({
        id: 202,
        is_deleted: false,
        dispute_roles: [DisputeRole.Verifier],
      });

      prisma.dispute_request.findUnique.mockResolvedValue({
        id: 1,
        formated_id: 'DSP0000001',
        status: DisputeStatus.PendingVerification,
        current_step: DisputeStep.Verification,
        claimed_amount: 500.0,
        resolved_amount: 500.0,
      });

      // No prior resolution by verifier 202
      prisma.dispute_audit_log.findFirst.mockResolvedValue(null);

      prisma.dispute_request.update.mockResolvedValue({
        id: 1,
        status: DisputeStatus.PendingFinalization,
        current_step: DisputeStep.Finalization,
        resolved_amount: 350.0,
      });

      const result = await service.verify(
        1,
        { remarks: 'Verified toll receipt shows 350' },
        verifierAdmin,
        {
          buffer: Buffer.from('verify-proof'),
          originalname: 'verify.pdf',
          mimetype: 'application/pdf',
          size: 12,
        } as Express.Multer.File,
      );

      expect(result.resolved_amount).toBe(350.0);
      expect(storageService.uploadFileAsync).toHaveBeenCalledTimes(1);
      expect(prisma.dispute_audit_log.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            action: DisputeAction.Verify,
            step: DisputeStep.Verification,
            previous_status: DisputeStatus.PendingVerification,
            new_status: DisputeStatus.PendingFinalization,
            resolved_amount: 500.0,
            title: 'Dispute Verification Verified',
            remarks: 'Verified: Verified toll receipt shows 350',
            file: 'https://s3.amazonaws.com/towchen-bucket/disputes/toll_proof.jpg',
          }),
        }),
      );
    });

    it('should enforce separation of duties if Step 2 Resolver tries to verify Step 3', async () => {
      prisma.admin.findUnique.mockResolvedValue({
        id: 201,
        is_deleted: false,
        dispute_roles: [DisputeRole.Resolver, DisputeRole.Verifier],
      });

      prisma.dispute_request.findUnique.mockResolvedValue({
        id: 1,
        status: DisputeStatus.PendingVerification,
        current_step: DisputeStep.Verification,
      });

      // Admin 201 already resolved Step 2
      prisma.dispute_audit_log.findFirst.mockResolvedValue({
        id: 10,
        performed_by_id: 201,
        step: DisputeStep.Resolution,
        action: DisputeAction.Resolve,
      });

      await expect(
        service.verify(1, { remarks: 'Attempting self-verify' }, resolverAdmin),
      ).rejects.toThrow(/Separation of duties violation/);
    });
  });

  describe('Step 4: finalize', () => {
    it('should advance dispute to PermissionGranted and set finalized_at', async () => {
      prisma.admin.findUnique.mockResolvedValue({
        id: 203,
        is_deleted: false,
        dispute_roles: [DisputeRole.Finalizer],
      });

      prisma.dispute_request.findUnique.mockResolvedValue({
        id: 1,
        formated_id: 'DSP0000001',
        order_id: 100,
        status: DisputeStatus.PendingFinalization,
        current_step: DisputeStep.Finalization,
        claimed_amount: 500.0,
        resolved_amount: 350.0,
      });

      // No prior verification by finalizer 203
      prisma.dispute_audit_log.findFirst.mockResolvedValue(null);

      prisma.dispute_request.update.mockResolvedValue({
        id: 1,
        status: DisputeStatus.PermissionGranted,
        current_step: DisputeStep.Completed,
        finalized_at: new Date(),
      });

      const result = await service.finalize(
        1,
        { remarks: 'Settlement confirmed' },
        finalizerAdmin,
        {
          buffer: Buffer.from('final-proof'),
          originalname: 'final.pdf',
          mimetype: 'application/pdf',
          size: 11,
        } as Express.Multer.File,
      );
      expect(result.status).toBe(DisputeStatus.PermissionGranted);
      expect(result.current_step).toBe(DisputeStep.Completed);
      expect(storageService.uploadFileAsync).toHaveBeenCalledTimes(1);
      expect(prisma.dispute_request.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: DisputeStatus.PermissionGranted,
            current_step: DisputeStep.Completed,
          }),
        }),
      );
      expect(prisma.dispute_audit_log.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            action: DisputeAction.Finalize,
            step: DisputeStep.Finalization,
            previous_status: DisputeStatus.PendingFinalization,
            new_status: DisputeStatus.PermissionGranted,
            title: 'Dispute Finalization Finalized',
            remarks: 'Finalized: Settlement confirmed',
            file: 'https://s3.amazonaws.com/towchen-bucket/disputes/toll_proof.jpg',
          }),
        }),
      );
    });

    it('should enforce separation of duties if Step 3 Verifier tries to finalize Step 4', async () => {
      prisma.admin.findUnique.mockResolvedValue({
        id: 202,
        is_deleted: false,
        dispute_roles: [DisputeRole.Verifier, DisputeRole.Finalizer],
      });

      prisma.dispute_request.findUnique.mockResolvedValue({
        id: 1,
        status: DisputeStatus.PendingFinalization,
        current_step: DisputeStep.Finalization,
      });

      // Admin 202 verified Step 3
      prisma.dispute_audit_log.findFirst.mockResolvedValue({
        id: 15,
        performed_by_id: 202,
        step: DisputeStep.Verification,
        action: DisputeAction.Verify,
      });

      await expect(
        service.finalize(1, { remarks: 'Attempt finalization' }, verifierAdmin),
      ).rejects.toThrow(/Separation of duties violation/);
    });

    it('should complete with PermissionGranted even when resolved_amount is 0 (no payment required)', async () => {
      prisma.admin.findUnique.mockResolvedValue({
        id: 203,
        is_deleted: false,
        dispute_roles: [DisputeRole.Finalizer],
      });

      prisma.dispute_request.findUnique.mockResolvedValue({
        id: 1,
        formated_id: 'DSP0000001',
        order_id: 100,
        status: DisputeStatus.PendingFinalization,
        current_step: DisputeStep.Finalization,
        claimed_amount: 500.0,
        resolved_amount: 0,
      });

      prisma.dispute_audit_log.findFirst.mockResolvedValue(null);

      prisma.dispute_request.update.mockResolvedValue({
        id: 1,
        status: DisputeStatus.PermissionGranted,
        current_step: DisputeStep.Completed,
        finalized_at: new Date(),
      });

      const result = await service.finalize(1, {}, finalizerAdmin);
      expect(result.status).toBe(DisputeStatus.PermissionGranted);
      expect(result.current_step).toBe(DisputeStep.Completed);
      expect(prisma.dispute_audit_log.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            action: DisputeAction.Finalize,
            new_status: DisputeStatus.PermissionGranted,
            remarks: 'Finalized: Dispute finalized at Step 4 with ₹0 approved amount (No payment required).',
          }),
        }),
      );
    });
  });

  describe('reject', () => {
    it('should return dispute to Resolution (ReturnedToResolver) when rejected at Finalization', async () => {
      prisma.admin.findUnique.mockResolvedValue({
        id: 203,
        is_deleted: false,
        dispute_roles: [DisputeRole.Finalizer],
      });

      prisma.dispute_request.findUnique.mockResolvedValue({
        id: 1,
        formated_id: 'DSP0000001',
        order_id: 100,
        status: DisputeStatus.PendingFinalization,
        current_step: DisputeStep.Finalization,
      });

      prisma.dispute_request.update.mockResolvedValue({
        id: 1,
        status: DisputeStatus.ReturnedToResolver,
        current_step: DisputeStep.Resolution,
      });

      const result = await service.reject(
        1,
        { remarks: 'Set resolved amount to 0' },
        finalizerAdmin,
      );

      expect(result.status).toBe(DisputeStatus.ReturnedToResolver);
      expect(result.current_step).toBe(DisputeStep.Resolution);
      expect(prisma.dispute_request.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: DisputeStatus.ReturnedToResolver,
            current_step: DisputeStep.Resolution,
          }),
        }),
      );
      expect(prisma.dispute_audit_log.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            step: DisputeStep.Finalization,
            action: DisputeAction.Reject,
            previous_status: DisputeStatus.PendingFinalization,
            new_status: DisputeStatus.ReturnedToResolver,
            title: 'Dispute Finalization Rejected',
            remarks: 'Rejected: Set resolved amount to 0',
          }),
        }),
      );
    });

    it('should throw BadRequestException when trying to reject at Resolution step', async () => {
      prisma.dispute_request.findUnique.mockResolvedValue({
        id: 1,
        formated_id: 'DSP0000001',
        status: DisputeStatus.PendingResolution,
        current_step: DisputeStep.Resolution,
      });

      await expect(
        service.reject(1, { remarks: 'Fake receipt' }, resolverAdmin),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('findById', () => {
    it.each([
      [DisputeStatus.PendingResolution, DisputeAction.Resolve],
      [DisputeStatus.ReturnedToResolver, DisputeAction.Resolve],
      [DisputeStatus.PendingVerification, DisputeAction.Verify],
      [DisputeStatus.PendingFinalization, DisputeAction.Finalize],
      [DisputeStatus.PermissionGranted, null],
      [DisputeStatus.Terminated, null],
    ])(
      'should return action %s for status %s at top-level data',
      async (status, expectedAction) => {
        prisma.dispute_request.findUnique.mockResolvedValue({
          id: 5,
          formated_id: 'DSP0000005',
          status,
          resolved_amount: 400,
          audit_logs: [
            { step: DisputeStep.Resolution, action: DisputeAction.Submit, remarks: 'Submitted: Submitted' },
            { step: DisputeStep.Resolution, action: DisputeAction.Resolve, remarks: 'Resolved: Resolve Dispute' },
            { step: DisputeStep.Verification, action: DisputeAction.Verify, remarks: 'Verified: Verification Done' },
            { step: DisputeStep.Finalization, action: DisputeAction.Finalize, remarks: 'Finalized: Finalize Done' },
          ],
        });

        const result = await service.findById(5);

        expect(result.action).toBe(expectedAction);
        expect(result.current_reject).toBeNull();
        expect(result.resolver_remarks).toBe('Resolved: Resolve Dispute');
        expect(result.verifier_remarks).toBe('Verified: Verification Done');
        expect(result.finalizer_remarks).toBe('Finalized: Finalize Done');
      },
    );

    it('should return current_reject as the previous_status of the latest rejection', async () => {
      prisma.dispute_request.findUnique.mockResolvedValue({
        id: 6,
        formated_id: 'DSP0000006',
        status: DisputeStatus.ReturnedToResolver,
        current_step: DisputeStep.Resolution,
        resolved_amount: 350,
        audit_logs: [
          { step: DisputeStep.Resolution, action: DisputeAction.Submit, previous_status: DisputeStatus.PendingResolution, new_status: DisputeStatus.PendingResolution, remarks: 'Submitted: Toll' },
          { step: DisputeStep.Resolution, action: DisputeAction.Resolve, previous_status: DisputeStatus.PendingResolution, new_status: DisputeStatus.PendingVerification, remarks: 'Resolved: 350' },
          { step: DisputeStep.Verification, action: DisputeAction.Verify, previous_status: DisputeStatus.PendingVerification, new_status: DisputeStatus.PendingFinalization, remarks: 'Verified: OK' },
          { step: DisputeStep.Finalization, action: DisputeAction.Reject, previous_status: DisputeStatus.PendingFinalization, new_status: DisputeStatus.ReturnedToResolver, remarks: 'Rejected: Recheck' },
        ],
      });

      const result = await service.findById(6);

      expect(result.action).toBe(DisputeAction.Resolve);
      expect(result.current_reject).toBe(DisputeStatus.PendingFinalization);
      expect(result.finalizer_remarks).toBe('Rejected: Recheck');
    });

    it('should throw NotFoundException when dispute does not exist', async () => {
      prisma.dispute_request.findUnique.mockResolvedValue(null);

      await expect(service.findById(999)).rejects.toThrow(NotFoundException);
    });
  });
});
