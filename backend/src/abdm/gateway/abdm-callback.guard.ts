import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import { ABDM_CONFIG, type AbdmConfig } from '../abdm.config.js';
import {
  ABDM_TOKEN_VERIFIER,
  type AbdmGatewayTokenVerifier,
  type AbdmTokenClaims,
} from './gateway-token.verifier.js';

export interface AbdmCallbackContext {
  requestId: string;
  claims: AbdmTokenClaims;
}

export type AbdmCallbackRequest = Request & { abdm?: AbdmCallbackContext };

const REQUEST_ID_PATTERN = /^[0-9a-fA-F-]{8,64}$/;

/**
 * Protects server-to-server callbacks from the ABDM gateway.
 *
 * - 404 when the integration is disabled, so the routes look absent.
 * - 401 (generic message) unless the bearer token is a valid, unexpired RS256
 *   token signed by the ABDM gateway, and a REQUEST-ID header is present.
 * - On success, attaches { requestId, claims } to request.abdm.
 *
 * Not yet done: rejecting replayed REQUEST-IDs. That needs the
 * AbdmGatewayRequest table (task P2-3); token expiry limits replay until then.
 */
@Injectable()
export class AbdmCallbackGuard implements CanActivate {
  constructor(
    @Inject(ABDM_CONFIG) private readonly config: AbdmConfig,
    @Inject(ABDM_TOKEN_VERIFIER)
    private readonly verifier: AbdmGatewayTokenVerifier,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (!this.config.enabled) throw new NotFoundException();

    const req = context.switchToHttp().getRequest<AbdmCallbackRequest>();
    const authorization = req.headers.authorization;
    const requestId = req.headers['request-id'];

    if (
      typeof authorization !== 'string' ||
      !/^Bearer\s+\S+$/i.test(authorization) ||
      typeof requestId !== 'string' ||
      !REQUEST_ID_PATTERN.test(requestId)
    ) {
      throw new UnauthorizedException('Invalid ABDM callback credentials');
    }

    try {
      const claims = await this.verifier.verify(authorization.split(/\s+/)[1]);
      req.abdm = { requestId, claims };
      return true;
    } catch {
      throw new UnauthorizedException('Invalid ABDM callback credentials');
    }
  }
}
