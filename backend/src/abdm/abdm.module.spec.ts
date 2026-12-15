import { Global, Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { describe, expect, it } from 'vitest';
import { AuditLogService } from '../common/services/audit-log.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AbdmModule } from './abdm.module.js';
import { ABDM_CONFIG } from './abdm.config.js';
import { ABDM_GATEWAY_CLIENT } from './gateway/gateway.client.interface.js';
import { AbdmGatewayClient } from './gateway/gateway.client.js';
import { AbdmCallbackGuard } from './gateway/abdm-callback.guard.js';
import { AbdmFacilityService } from './facility/abdm-facility.service.js';

/** Stand-ins for the app's global PrismaModule and CommonModule: no database, no audit sink. */
@Global()
@Module({
  providers: [{ provide: PrismaService, useValue: {} }, { provide: AuditLogService, useValue: {} }],
  exports: [PrismaService, AuditLogService],
})
class FakePrismaModule {}

describe('AbdmModule dependency wiring', () => {
  it('compiles with ABDM disabled and exposes the client and guard', async () => {
    const previous = process.env.ABDM_ENABLED;
    delete process.env.ABDM_ENABLED;
    try {
      const moduleRef = await Test.createTestingModule({
        imports: [FakePrismaModule, AbdmModule],
      }).compile();
      expect(moduleRef.get(ABDM_CONFIG).enabled).toBe(false);
      expect(moduleRef.get(ABDM_GATEWAY_CLIENT)).toBeInstanceOf(AbdmGatewayClient);
      expect(moduleRef.get(AbdmCallbackGuard)).toBeInstanceOf(AbdmCallbackGuard);
      expect(moduleRef.get(AbdmFacilityService)).toBeInstanceOf(AbdmFacilityService);
      await moduleRef.close();
    } finally {
      if (previous !== undefined) process.env.ABDM_ENABLED = previous;
    }
  });
});
