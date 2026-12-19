import { Module } from '@nestjs/common';
import { PrismaModule } from 'src/core/prisma/prisma.module';
import { DealerPackageOrderModule } from 'src/modules/dealer-package-order/dealer-package-order.module';
import { JwtModule } from 'src/services/jwt/jwt.module';
import { PaymentsController } from './payments.controller';

@Module({
  imports: [PrismaModule, JwtModule, DealerPackageOrderModule],
  controllers: [PaymentsController],
})
export class PaymentsModule {}
