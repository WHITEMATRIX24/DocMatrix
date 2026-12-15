import { Module } from '@nestjs/common';
import { ABDM_CONFIG, loadAbdmConfig } from './abdm.config.js';
import type { AbdmConfig } from './abdm.config.js';
import { AbdmCallbackController } from './abdm-callback.controller.js';
import { AbdmCallbackGuard } from './gateway/abdm-callback.guard.js';
import { AbdmGatewayClient } from './gateway/gateway.client.js';
import { ABDM_GATEWAY_CLIENT } from './gateway/gateway.client.interface.js';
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
  controllers: [AbdmCallbackController],
  providers: [
    {
      provide: ABDM_CONFIG,
      useFactory: () => loadAbdmConfig(),
    },
    {
      provide: ABDM_GATEWAY_CLIENT,
      useFactory: (config: AbdmConfig) => new AbdmGatewayClient(config),
      inject: [ABDM_CONFIG],
    },
    {
      provide: ABDM_TOKEN_VERIFIER,
      useFactory: (config: AbdmConfig) => new AbdmGatewayTokenVerifier(config),
      inject: [ABDM_CONFIG],
    },
    AbdmCallbackGuard,
  ],
  exports: [ABDM_CONFIG, ABDM_GATEWAY_CLIENT],
})
export class AbdmModule {}
