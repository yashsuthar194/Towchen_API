import { Module } from '@nestjs/common';
import { LeadOrderModule } from '../lead-order/lead-order.module';
import { OrderModule } from '../order/order.module';
import { VendorFulfillmentController } from './vendor-fulfillment.controller';

@Module({
  imports: [OrderModule, LeadOrderModule],
  controllers: [VendorFulfillmentController],
})
export class VendorFulfillmentModule {}
