import { Controller, Get, Header, Inject, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Public } from '../common/decorators/public.decorator.js';
import { RateLimit } from '../common/decorators/rate-limit.decorator.js';
import { HealthService } from './health.service.js';

@Public()
@Controller()
export class HealthController {
  constructor(@Inject(HealthService) private readonly healthService: HealthService) {}

  @Get('health/live')
  @RateLimit({ limit: 300, ttlSeconds: 60 })
  @Header('Cache-Control', 'no-store')
  getLiveness() {
    return this.healthService.getLiveness();
  }

  @Get('livez')
  @RateLimit({ limit: 300, ttlSeconds: 60 })
  @Header('Cache-Control', 'no-store')
  getLivez() {
    return this.healthService.getLiveness();
  }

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

  @Get('health/metrics')
  @RateLimit({ limit: 120, ttlSeconds: 60 })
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
