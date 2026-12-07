import { Module } from '@nestjs/common';
import { PrismaModule } from 'src/core/prisma/prisma.module';
import { JwtModule } from 'src/services/jwt/jwt.module';
import { ConsentController } from './consent.controller';
import { ConsentService } from './consent.service';
import { ConsentActionDispatcherService } from './handlers/consent-action-dispatcher.service';
import { OrderEditConsentHandler } from './handlers/order-edit-consent.handler';
import { OrderClosureConsentHandler } from './handlers/order-closure-consent.handler';
import { VehicleActivationConsentHandler } from './handlers/vehicle-activation-consent.handler';
import { DriverActivationConsentHandler } from './handlers/driver-activation-consent.handler';
import { PayoutRequestConsentHandler } from './handlers/payout-request-consent.handler';
import { ConsentRoleGuard } from './guards/consent-role.guard';
import { OrderActivityModule } from '../order/order-activity.module';

@Module({
  imports: [PrismaModule, JwtModule, OrderActivityModule],
  controllers: [ConsentController],
  providers: [
    ConsentService,
    ConsentActionDispatcherService,
    OrderEditConsentHandler,
    OrderClosureConsentHandler,
    VehicleActivationConsentHandler,
    DriverActivationConsentHandler,
    PayoutRequestConsentHandler,
    ConsentRoleGuard,
  ],
  exports: [ConsentService, ConsentActionDispatcherService],
})
export class ConsentModule {}
