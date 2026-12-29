import { Module } from '@nestjs/common';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { VendorModule } from './modules/vendor/vendor.module';
import { VendorBankDetailModule } from './modules/vendor-bank-detail/vendor-bank-detail.module';
import { TypedConfigModule } from './core/config/typed-config.module';
import { ResponseModule } from './core/response/response.module';
import { AuthModule } from './modules/auth/auth.module';
import { DriverModule } from './modules/driver/driver.module';
import { JwtModule } from './services/jwt/jwt.module';
import { VehicleModule } from './modules/vehicle/vehicle.module';
import { CustomerModule } from './modules/customer/customer.module';
import { DriverLocationModule } from './modules/driver-location/driver-location.module';
import { SharedModule } from './shared/shared.module';
import { LogModule } from './modules/log/log.module';
import { OrderModule } from './modules/order/order.module';
import { ServiceModule } from './modules/service/service.module';
import { LocationModule } from './modules/location/location.module';
import { CustomerAddressModule } from './modules/customer-address/customer-address.module';
import { DispatchModule } from './modules/dispatch/dispatch.module';
import { SubServiceConditionModule } from './modules/sub-service-condition/sub-service-condition.module';
import { WalletModule } from './modules/wallet/wallet.module';
import { VoucherModule } from './modules/voucher/voucher.module';
import { ScheduleModule } from '@nestjs/schedule';
import { VehicleClassMappingModule } from './modules/vehicle-class-mapping/vehicle-class-mapping.module';
import { EVCRFModule } from './modules/evcrf/evcrf.module';
import { ReviewModule } from './modules/review/review.module';
import { AdminModule } from './modules/admin/admin.module';
import { ServiceLocationModule } from './modules/service-location/service-location.module';
import { LeadModule } from './modules/lead/lead.module';
import { CustomerLeadModule } from './modules/customer-lead/customer-lead.module';
import { SubscriptionPlanModule } from './modules/subscription-plan/subscription-plan.module';
import { CustomerSubscriptionModule } from './modules/customer-subscription/customer-subscription.module';
import { LeadOrderModule } from './modules/lead-order/lead-order.module';
import { DealerModule } from './modules/dealer/dealer.module';
import { DealerPackagePlanModule } from './modules/dealer-package-plan/dealer-package-plan.module';
import { DealerPackageOrderModule } from './modules/dealer-package-order/dealer-package-order.module';
import { ConsentModule } from './modules/consent/consent.module';
import { ContactModule } from './modules/contact/contact.module';
import { AdminPackageOrderModule } from './modules/admin-package-order/admin-package-order.module';
import { DisputeModule } from './modules/dispute/dispute.module';
import { CashfreeModule } from './services/cashfree/cashfree.module';
import { RazorpayModule } from './services/razorpay/razorpay.module';
import { PaymentsModule } from './modules/payments/payments.module';
import { VendorFulfillmentModule } from './modules/vendor-fulfillment/vendor-fulfillment.module';
import { LiveTrackingModule } from './modules/live-tracking/live-tracking.module';
import { PushModule } from './services/push/push.module';
@Module({
  imports: [
    ScheduleModule.forRoot(), // Global scheduler — must be here, not in feature modules
    ResponseModule,
    TypedConfigModule,
    JwtModule,
    VendorModule,
    VendorBankDetailModule,
    AuthModule,
    DriverModule,
    VehicleModule,
    CustomerModule,
    DriverLocationModule,
    SharedModule,
    LogModule,
    OrderModule,
    ServiceModule,
    LocationModule,
    CustomerAddressModule,
    DispatchModule,
    SubServiceConditionModule,
    WalletModule,
    VoucherModule,
    VehicleClassMappingModule,
    EVCRFModule,
    ReviewModule,
    AdminModule,
    ServiceLocationModule,
    LeadModule,
    LeadOrderModule,
    CustomerLeadModule,
    SubscriptionPlanModule,
    CustomerSubscriptionModule,
    DealerModule,
    DealerPackagePlanModule,
    DealerPackageOrderModule,
    ConsentModule,
    ContactModule,
    AdminPackageOrderModule,
    DisputeModule,
    CashfreeModule,
    RazorpayModule,
    PaymentsModule,
    VendorFulfillmentModule,
    PushModule,
    LiveTrackingModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule { }
