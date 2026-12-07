import {
  Injectable,
  NotFoundException,
  BadRequestException,
  Logger,
} from '@nestjs/common';
import {
  ConsentType,
  DealerPayoutRequestStatus,
  DealerPayoutStatus,
  Prisma,
  consent_request,
} from '@prisma/client';
import { IConsentActionHandler } from './consent-action-handler.interface';

@Injectable()
export class PayoutRequestConsentHandler implements IConsentActionHandler {
  readonly consentType = ConsentType.PayoutRequest;
  private readonly logger = new Logger(PayoutRequestConsentHandler.name);

  async execute(
    consent: consent_request,
    tx: Prisma.TransactionClient,
  ): Promise<void> {
    if (!consent.entity_id) {
      throw new BadRequestException(
        `Cannot execute PayoutRequest consent without entity_id. Consent ID: ${consent.id}`,
      );
    }

    const payoutRequest = await tx.dealer_payout_request.findUnique({
      where: { id: consent.entity_id },
      select: {
        id: true,
        dealer_id: true,
        total_amount: true,
        package_count: true,
        status: true,
      },
    });

    if (!payoutRequest) {
      throw new NotFoundException(
        `Dealer payout request #${consent.entity_id} was not found while applying approved consent #${consent.id}.`,
      );
    }

    if (payoutRequest.status === DealerPayoutRequestStatus.Paid) {
      this.logger.warn(
        `Dealer payout request #${payoutRequest.id} is already in 'Paid' status. Skipping redundant update.`,
      );
      return;
    }

    if (payoutRequest.status === DealerPayoutRequestStatus.Rejected) {
      throw new BadRequestException(
        `Cannot finalize PayoutRequest #${payoutRequest.id} because it is already rejected.`,
      );
    }

    const now = new Date();

    await tx.dealer_payout_request.update({
      where: { id: payoutRequest.id },
      data: {
        status: DealerPayoutRequestStatus.Paid,
        paid_at: now,
      },
    });

    await tx.dealer_package_order.updateMany({
      where: {
        payout_request_id: payoutRequest.id,
        payout_status: DealerPayoutStatus.PayoutPending,
      },
      data: {
        payout_status: DealerPayoutStatus.Paid,
      },
    });

    this.logger.log(
      `PayoutRequest Consent #${consent.id} finalized: PayoutRequest #${payoutRequest.id} for Dealer #${payoutRequest.dealer_id} (${payoutRequest.package_count} packages, ₹${payoutRequest.total_amount}) marked as 'Paid'.`,
    );
  }
}
