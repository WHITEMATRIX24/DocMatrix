import { PrismaService } from './prisma/prisma.service.js';
import { RateLimiterService } from './common/services/rate-limiter.service.js';
import { Test, TestingModule } from '@nestjs/testing';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';

describe('AppController', () => {
  let appController: AppController;
  let appService: AppService;

  beforeEach(async () => {
    const app: TestingModule = await Test.createTestingModule({
      controllers: [AppController],
      providers: [AppService, { provide: PrismaService, useValue: { $queryRaw: vi.fn().mockResolvedValue([{ value: 1 }]) } }, { provide: RateLimiterService, useValue: { consume: vi.fn().mockResolvedValue({ allowed: true }) } }],
    }).compile();

    appService = app.get<AppService>(AppService);
    appController = app.get<AppController>(AppController);
  });

  describe('root', () => {
    it('should return "Hello World!"', () => {
      expect(appController.getHello()).toBe('Hello World!');
    });
  });
});
