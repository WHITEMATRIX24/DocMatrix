import { Module } from '@nestjs/common';
import { ABDM_CONFIG, loadAbdmConfig } from './abdm.config.js';
import type { AbdmConfig } from './abdm.config.js';
import { AbdmGatewayClient } from './gateway/gateway.client.js';
import { ABDM_GATEWAY_CLIENT } from './gateway/gateway.client.interface.js';

/**
 * ABDM integration module (skeleton).
 *
 * Currently provides only the validated configuration. Gateway client, ABHA (M1)
 * and HIP (M2) providers are added in later phases; see docs/abdm/TASKS.md.
 * With ABDM_ENABLED unset this module is inert.
 */
@Module({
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
  ],
  exports: [ABDM_CONFIG, ABDM_GATEWAY_CLIENT],
})
export class AbdmModule {}
