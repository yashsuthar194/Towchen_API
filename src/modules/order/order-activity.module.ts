import { Module } from '@nestjs/common';
import { PrismaModule } from 'src/core/prisma/prisma.module';
import { OrderActivityService } from './order-activity.service';

@Module({
  imports: [PrismaModule],
  providers: [OrderActivityService],
  exports: [OrderActivityService],
})
export class OrderActivityModule {}
