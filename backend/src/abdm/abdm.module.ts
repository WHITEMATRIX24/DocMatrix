import { Module } from '@nestjs/common';
import { ABDM_CONFIG, loadAbdmConfig } from './abdm.config.js';
import type { AbdmConfig } from './abdm.config.js';
import { AbdmCallbackController } from './abdm-callback.controller.js';
import { AbdmCallbackGuard } from './gateway/abdm-callback.guard.js';
import { AbdmFacilityController } from './facility/abdm-facility.controller.js';
import { AbdmFacilityService } from './facility/abdm-facility.service.js';
import { AbdmMaintenanceService } from './abdm-maintenance.service.js';
import { AbdmConsentService } from './consent/abdm-consent.service.js';
import { AbdmGatewayClient } from './gateway/gateway.client.js';
import { AbhaPublicKeyProvider } from './abha/abha-public-key.provider.js';
import { ABDM_GATEWAY_CLIENT, type IAbdmGatewayClient } from './gateway/gateway.client.interface.js';
import {
  ABDM_REQUEST_LOG,
  AbdmGatewayRequestLog,
  type IAbdmRequestLog,
} from './gateway/gateway-request.log.js';
import {
  ABDM_TOKEN_VERIFIER,
  AbdmGatewayTokenVerifier,
} from './gateway/gateway-token.verifier.js';

/**
 * ABDM integration module (skeleton).
 *
 * Provides the validated configuration, the gateway client and the callback
 * guard/controller. ABHA (M1) and HIP (M2) providers are added in later phases;
 * see docs/abdm/TASKS.md. With ABDM_ENABLED unset the callback routes answer 404.
 */
@Module({
  controllers: [AbdmCallbackController, AbdmFacilityController],
  providers: [
    {
      provide: ABDM_CONFIG,
      useFactory: () => loadAbdmConfig(),
    },
    { provide: ABDM_REQUEST_LOG, useClass: AbdmGatewayRequestLog },
    {
      provide: ABDM_GATEWAY_CLIENT,
      useFactory: (config: AbdmConfig, requestLog: IAbdmRequestLog) =>
        new AbdmGatewayClient(config, { requestLog }),
      inject: [ABDM_CONFIG, ABDM_REQUEST_LOG],
    },
    {
      provide: ABDM_TOKEN_VERIFIER,
      useFactory: (config: AbdmConfig) => new AbdmGatewayTokenVerifier(config),
      inject: [ABDM_CONFIG],
    },
    AbdmCallbackGuard,
    AbdmFacilityService,
    AbdmConsentService,
    AbdmMaintenanceService,
    {
      provide: AbhaPublicKeyProvider,
      useFactory: (config: AbdmConfig, client: IAbdmGatewayClient) => new AbhaPublicKeyProvider(client, config.abhaBaseUrl),
      inject: [ABDM_CONFIG, ABDM_GATEWAY_CLIENT],
    },
  ],
  exports: [ABDM_CONFIG, ABDM_GATEWAY_CLIENT, AbhaPublicKeyProvider],
})
export class AbdmModule {}
