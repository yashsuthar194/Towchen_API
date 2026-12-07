import { BadRequestException, NotFoundException } from '@nestjs/common';
import {
  ConsentType,
  DealerPayoutRequestStatus,
  DealerPayoutStatus,
} from '@prisma/client';
import { PayoutRequestConsentHandler } from './payout-request-consent.handler';

describe('PayoutRequestConsentHandler', () => {
  let handler: PayoutRequestConsentHandler;
  let tx: any;

  beforeEach(() => {
    handler = new PayoutRequestConsentHandler();
    tx = {
      dealer_payout_request: {
        findUnique: jest.fn(),
        update: jest.fn(),
      },
      dealer_package_order: {
        updateMany: jest.fn(),
      },
    };
  });

  it('should have consentType PayoutRequest', () => {
    expect(handler.consentType).toBe(ConsentType.PayoutRequest);
  });

  it('should throw BadRequestException if entity_id is missing', async () => {
    await expect(
      handler.execute({ id: 1, entity_id: null } as any, tx),
    ).rejects.toThrow(BadRequestException);
  });

  it('should throw NotFoundException if payout request does not exist', async () => {
    tx.dealer_payout_request.findUnique.mockResolvedValue(null);

    await expect(
      handler.execute({ id: 1, entity_id: 99 } as any, tx),
    ).rejects.toThrow(NotFoundException);
  });

  it('should skip update if payout request is already Paid', async () => {
    tx.dealer_payout_request.findUnique.mockResolvedValue({
      id: 10,
      dealer_id: 2,
      total_amount: 1500,
      package_count: 3,
      status: DealerPayoutRequestStatus.Paid,
    });

    await handler.execute({ id: 1, entity_id: 10 } as any, tx);

    expect(tx.dealer_payout_request.update).not.toHaveBeenCalled();
    expect(tx.dealer_package_order.updateMany).not.toHaveBeenCalled();
  });

  it('should throw BadRequestException if payout request is already Rejected', async () => {
    tx.dealer_payout_request.findUnique.mockResolvedValue({
      id: 10,
      dealer_id: 2,
      total_amount: 1500,
      package_count: 3,
      status: DealerPayoutRequestStatus.Rejected,
    });

    await expect(
      handler.execute({ id: 1, entity_id: 10 } as any, tx),
    ).rejects.toThrow(BadRequestException);
  });

  it('should mark payout request and linked package orders as Paid', async () => {
    tx.dealer_payout_request.findUnique.mockResolvedValue({
      id: 10,
      dealer_id: 2,
      total_amount: 1500,
      package_count: 3,
      status: DealerPayoutRequestStatus.Pending,
    });
    tx.dealer_payout_request.update.mockResolvedValue({});
    tx.dealer_package_order.updateMany.mockResolvedValue({ count: 3 });

    await handler.execute({ id: 5, entity_id: 10 } as any, tx);

    expect(tx.dealer_payout_request.update).toHaveBeenCalledWith({
      where: { id: 10 },
      data: {
        status: DealerPayoutRequestStatus.Paid,
        paid_at: expect.any(Date),
      },
    });
    expect(tx.dealer_package_order.updateMany).toHaveBeenCalledWith({
      where: {
        payout_request_id: 10,
        payout_status: DealerPayoutStatus.PayoutPending,
      },
      data: {
        payout_status: DealerPayoutStatus.Paid,
      },
    });
  });
});
