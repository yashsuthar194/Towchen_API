import { Global, Module } from '@nestjs/common';
import { PUSH_PROVIDER } from './interfaces/push.interface';
import { FcmHttpV1Service } from './providers/fcm-http-v1.service';
import { PushNotificationService } from './push.service';

@Global()
@Module({
  providers: [
    {
      provide: PUSH_PROVIDER,
      useClass: FcmHttpV1Service,
    },
    PushNotificationService,
  ],
  exports: [PushNotificationService, PUSH_PROVIDER],
})
export class PushModule {}
