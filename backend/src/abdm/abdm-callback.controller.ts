import { Controller, HttpCode, HttpStatus, Post, UseGuards } from '@nestjs/common';
import { Public } from '../common/decorators/public.decorator.js';
import { AbdmCallbackGuard } from './gateway/abdm-callback.guard.js';

/**
 * Inbound ABDM gateway callbacks (skeleton).
 *
 * Every route only authenticates the caller and acknowledges with 202 Accepted.
 * Real handling is added per feature (Scan & Share in M1, discovery/linking/
 * consent/data transfer in M2). Request bodies can contain patient data, so
 * they are deliberately not logged here.
 *
 * TODO(P1-2): the route paths below follow docs/abdm/DESIGN.md section 2 and are
 * NOT yet confirmed against the ABDM sandbox documentation. Confirm each path
 * (and the URL registered with the gateway) before relying on it.
 *
 * @Public() only skips DocMatrix's own JWT guard; AbdmCallbackGuard is the
 * authentication for these routes.
 */
@Public()
@UseGuards(AbdmCallbackGuard)
@Controller('abdm/callbacks')
export class AbdmCallbackController {
  @Post('scan-share')
  @HttpCode(HttpStatus.ACCEPTED)
  scanShare(): Record<string, never> {
    return {};
  }

  @Post('care-contexts/discover')
  @HttpCode(HttpStatus.ACCEPTED)
  discover(): Record<string, never> {
    return {};
  }

  @Post('links/link/on-init')
  @HttpCode(HttpStatus.ACCEPTED)
  linkOnInit(): Record<string, never> {
    return {};
  }

  @Post('links/link/on-confirm')
  @HttpCode(HttpStatus.ACCEPTED)
  linkOnConfirm(): Record<string, never> {
    return {};
  }

  @Post('links/link/on-add-contexts')
  @HttpCode(HttpStatus.ACCEPTED)
  onAddContexts(): Record<string, never> {
    return {};
  }

  @Post('consents/hip/notify')
  @HttpCode(HttpStatus.ACCEPTED)
  consentNotify(): Record<string, never> {
    return {};
  }

  @Post('health-information/hip/request')
  @HttpCode(HttpStatus.ACCEPTED)
  healthInformationRequest(): Record<string, never> {
    return {};
  }
}
