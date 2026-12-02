import { Public } from './common/decorators/public.decorator.js';
import { SkipRateLimit } from './common/decorators/rate-limit.decorator.js';
import { Controller, Get } from '@nestjs/common';
import { AppService } from './app.service.js';

@Controller()
export class AppController {
  constructor(private readonly appService: AppService) {}

  @Public()
  @SkipRateLimit()
  @Get()
  getHello(): string {
    return this.appService.getHello();
  }
}
