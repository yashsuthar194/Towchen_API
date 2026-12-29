import { Module } from '@nestjs/common';
import { PrismaModule } from 'src/core/prisma/prisma.module';
import { MapsModule } from 'src/services/maps/maps.module';
import { TrackingController } from './tracking.controller';
import { TrackingGateway } from './tracking.gateway';
import { TrackingService } from './tracking.service';
import { RouteService } from './route.service';
import { TrackingTargetAdapter } from './adapters/tracking-target.adapter';
import { TRACKING_STORE } from './stores/tracking-store.interface';
import { InMemoryTrackingStore } from './stores/in-memory-tracking.store';
import { TrackingFlushService } from './jobs/tracking-flush.service';

@Module({
  imports: [PrismaModule, MapsModule],
  controllers: [TrackingController],
  providers: [
    {
      provide: TRACKING_STORE,
      useClass: InMemoryTrackingStore,
    },
    TrackingTargetAdapter,
    RouteService,
    TrackingGateway,
    TrackingService,
    TrackingFlushService,
  ],
  exports: [TrackingService, RouteService, TrackingGateway, TRACKING_STORE],
})
export class LiveTrackingModule {}
