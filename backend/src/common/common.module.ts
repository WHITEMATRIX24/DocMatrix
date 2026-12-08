import { SecurityAlertService } from './services/security-alert.service.js';
import { RetentionService } from './services/retention.service.js';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { SecurityAuditInterceptor } from './interceptors/security-audit.interceptor.js';
import { Global, Module } from '@nestjs/common';
import { APP_GUARD, APP_FILTER } from '@nestjs/core';
import { RateLimiterService } from './services/rate-limiter.service.js';
import { AuditLogService } from './services/audit-log.service.js';
import { AlertingService } from './services/alerting.service.js';
import { MetricsService } from './services/metrics.service.js';
import { RateLimitGuard } from './guards/rate-limit.guard.js';
import { AllExceptionsFilter } from './filters/all-exceptions.filter.js';

@Global()
@Module({
  providers: [
    AlertingService,
    MetricsService,
    RateLimiterService,
    SecurityAlertService,
    RetentionService,
    AuditLogService,
    { provide: APP_INTERCEPTOR, useClass: SecurityAuditInterceptor },
    {
      provide: APP_GUARD,
      useClass: RateLimitGuard,
    },
    {
      provide: APP_FILTER,
      useClass: AllExceptionsFilter,
    },
  ],
  exports: [AlertingService, MetricsService, RateLimiterService, AuditLogService],
})
export class CommonModule {}

