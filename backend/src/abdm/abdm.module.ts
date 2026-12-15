import { Module } from '@nestjs/common';
import { ABDM_CONFIG, loadAbdmConfig } from './abdm.config.js';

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
  ],
  exports: [ABDM_CONFIG],
})
export class AbdmModule {}
