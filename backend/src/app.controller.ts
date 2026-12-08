import { PrismaService } from './prisma/prisma.service.js';
import { RateLimiterService } from './common/services/rate-limiter.service.js';
import { Public } from './common/decorators/public.decorator.js';
import { SkipRateLimit } from './common/decorators/rate-limit.decorator.js';
import { Controller, Get, Inject } from '@nestjs/common';
import { AppService } from './app.service.js';

@Controller()
export class AppController {
  constructor(@Inject(AppService) private readonly appService: AppService, @Inject(PrismaService) private readonly db: PrismaService, @Inject(RateLimiterService) private readonly limits: RateLimiterService) {}

  @Public()
  @Get('health/ready')
  async ready() {
    await this.db.$queryRaw`SELECT 1`;
    await this.limits.consume('health:ready', 1000000, 60);
    return { status: 'ready' };
  }

  @Public()
  @SkipRateLimit()
  @Get()
  getHello(): string {
    return this.appService.getHello();
  }
}
