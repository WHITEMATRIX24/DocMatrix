import { Module } from '@nestjs/common';
import { HealthController } from './health.controller.js';
import { HealthService } from './health.service.js';
import { StorageModule } from '../storage/storage.module.js';
import { MetricsAccessGuard } from '../common/guards/metrics-access.guard.js';

@Module({
  imports: [StorageModule],
  controllers: [HealthController],
  providers: [HealthService, MetricsAccessGuard],
  exports: [HealthService],
})
export class HealthModule {}
