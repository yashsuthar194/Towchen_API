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
  Prisma,
  VehicleStatus,
  consent_request,
} from '@prisma/client';
import { IConsentActionHandler } from './consent-action-handler.interface';

@Injectable()
export class VehicleActivationConsentHandler implements IConsentActionHandler {
  readonly consentType = ConsentType.VehicleActivation;
  private readonly logger = new Logger(VehicleActivationConsentHandler.name);

  async execute(
    consent: consent_request,
    tx: Prisma.TransactionClient,
  ): Promise<void> {
    if (!consent.entity_id) {
      throw new BadRequestException(
        `Cannot execute VehicleActivation consent without entity_id. Consent ID: ${consent.id}`,
      );
    }

    const vehicle = await tx.vehicle.findUnique({
      where: { id: consent.entity_id },
      select: {
        id: true,
        registration_number: true,
        status: true,
        is_deleted: true,
      },
    });

    if (!vehicle || vehicle.is_deleted) {
      throw new NotFoundException(
        `Target Vehicle #${consent.entity_id} was not found or has been deleted while applying approved consent.`,
      );
    }

    if (vehicle.status === VehicleStatus.Available) {
      this.logger.warn(
        `Vehicle #${vehicle.id} (${vehicle.registration_number}) is already in 'Available' status. Skipping redundant activation.`,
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

    await tx.vehicle.update({
      where: { id: consent.entity_id },
      data: {
        status: VehicleStatus.Available,
        availability_status: AvailabilityStatus.Available,
        ...(finalizerLog?.performed_by_id
          ? { approved_by: finalizerLog.performed_by_id }
          : {}),
      },
    });

    this.logger.log(
      `VehicleActivation Consent #${consent.id} finalized: Vehicle #${vehicle.id} (${vehicle.registration_number}) approved and set to 'Available'.`,
    );
  }
}
