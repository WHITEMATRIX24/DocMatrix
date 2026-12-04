import { Controller, Get, Header, Inject, Query, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { Public } from '../common/decorators/public.decorator.js';
import { PlatformAdminOnly } from '../common/decorators/platform-admin.decorator.js';
import { AllowMetricsToken } from '../common/decorators/metrics-token.decorator.js';
import { RateLimit } from '../common/decorators/rate-limit.decorator.js';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard.js';
import { RolesGuard } from '../common/guards/roles.guard.js';
import { MetricsAccessGuard } from '../common/guards/metrics-access.guard.js';
import { HealthService } from './health.service.js';

@Controller()
export class HealthController {
  constructor(@Inject(HealthService) private readonly healthService: HealthService) {}

  @Public()
  @Get('health/live')
  @RateLimit({ limit: 300, ttlSeconds: 60 })
  @Header('Cache-Control', 'no-store')
  getLiveness() {
    return this.healthService.getLiveness();
  }

  @Public()
  @Get('livez')
  @RateLimit({ limit: 300, ttlSeconds: 60 })
  @Header('Cache-Control', 'no-store')
  getLivez() {
    return this.healthService.getLiveness();
  }

  @Public()
  @Get('health/ready')
  @RateLimit({ limit: 120, ttlSeconds: 60 })
  @Header('Cache-Control', 'no-store')
  async getReadiness(@Res({ passthrough: true }) res: Response) {
    const result = await this.healthService.getReadiness();
    res.status(result.httpStatus);
    return {
      status: result.status,
      timestamp: result.timestamp,
      checks: result.checks,
    };
  }

  @Public()
  @Get('readyz')
  @RateLimit({ limit: 120, ttlSeconds: 60 })
  @Header('Cache-Control', 'no-store')
  async getReadyz(@Res({ passthrough: true }) res: Response) {
    const result = await this.healthService.getReadiness();
    res.status(result.httpStatus);
    return {
      status: result.status,
      timestamp: result.timestamp,
      checks: result.checks,
    };
  }

  @Public()
  @Get('health')
  @RateLimit({ limit: 120, ttlSeconds: 60 })
  @Header('Cache-Control', 'no-store')
  async getHealth(@Res({ passthrough: true }) res: Response) {
    const result = await this.healthService.getReadiness();
    res.status(result.httpStatus);
    return {
      status: result.status,
      timestamp: result.timestamp,
      checks: result.checks,
    };
  }

  @UseGuards(JwtAuthGuard, RolesGuard, MetricsAccessGuard)
  @PlatformAdminOnly()
  @AllowMetricsToken()
  @Get('health/metrics')
  @RateLimit({ limit: 60, ttlSeconds: 60 })
  @Header('Cache-Control', 'no-store')
  getMetrics(
    @Query('format') format: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    if (format === 'prometheus') {
      res.setHeader('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
      return this.healthService.getPrometheusMetrics();
    }
    return this.healthService.getMetricsSnapshot();
  }
}
