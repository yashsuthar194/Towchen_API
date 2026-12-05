import {
  Injectable,
  NotFoundException,
  BadRequestException,
  Logger,
} from '@nestjs/common';
import {
  AvailabilityStatus,
  ConsentAction,
  ConsentStep,
  ConsentType,
  DriverStatus,
  Prisma,
  consent_request,
} from '@prisma/client';
import { IConsentActionHandler } from './consent-action-handler.interface';

@Injectable()
export class DriverActivationConsentHandler implements IConsentActionHandler {
  readonly consentType = ConsentType.DriverActivation;
  private readonly logger = new Logger(DriverActivationConsentHandler.name);

  async execute(
    consent: consent_request,
    tx: Prisma.TransactionClient,
  ): Promise<void> {
    if (!consent.entity_id) {
      throw new BadRequestException(
        `Cannot execute DriverActivation consent without entity_id. Consent ID: ${consent.id}`,
      );
    }

    const driver = await tx.driver.findUnique({
      where: { id: consent.entity_id },
      select: {
        id: true,
        formated_id: true,
        driver_name: true,
        status: true,
        is_deleted: true,
      },
    });

    if (!driver || driver.is_deleted) {
      throw new NotFoundException(
        `Target Driver #${consent.entity_id} was not found or has been deleted while applying approved consent.`,
      );
    }

    if (driver.status === DriverStatus.Available) {
      this.logger.warn(
        `Driver #${driver.id} (${driver.formated_id}) is already in 'Available' status. Skipping redundant activation.`,
      );
      return;
    }

    const finalizerLog = await tx.consent_audit_log.findFirst({
      where: {
        consent_request_id: consent.id,
        step: ConsentStep.Finalization,
        action: ConsentAction.Finalize,
      },
      orderBy: { created_at: 'desc' },
      select: { performed_by_id: true },
    });

    await tx.driver.update({
      where: { id: consent.entity_id },
      data: {
        status: DriverStatus.Available,
        availability_status: AvailabilityStatus.Available,
        ...(finalizerLog?.performed_by_id
          ? { approved_by: finalizerLog.performed_by_id }
          : {}),
      },
    });

    this.logger.log(
      `DriverActivation Consent #${consent.id} finalized: Driver #${driver.id} (${driver.formated_id} - ${driver.driver_name}) approved and set to 'Available'.`,
    );
  }
}
