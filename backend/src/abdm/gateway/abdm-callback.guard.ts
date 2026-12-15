import {
  CanActivate,
  ConflictException,
  ExecutionContext,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ABDM_REQUEST_LOG, type IAbdmRequestLog } from './gateway-request.log.js';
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
 * - Only after the token is verified, claims the REQUEST-ID in
 *   AbdmGatewayRequest: 409 if it was already seen (replay), 503 if it cannot
 *   be recorded. Unauthenticated calls never write to the database.
 * - On success, attaches { requestId, claims } to request.abdm.
 */
@Injectable()
export class AbdmCallbackGuard implements CanActivate {
  constructor(
    @Inject(ABDM_CONFIG) private readonly config: AbdmConfig,
    @Inject(ABDM_TOKEN_VERIFIER)
    private readonly verifier: AbdmGatewayTokenVerifier,
    @Inject(ABDM_REQUEST_LOG) private readonly requestLog: IAbdmRequestLog,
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

    let claims: AbdmTokenClaims;
    try {
      claims = await this.verifier.verify(authorization.split(/\s+/)[1]);
    } catch {
      throw new UnauthorizedException('Invalid ABDM callback credentials');
    }

    let firstTime: boolean;
    try {
      firstTime = await this.requestLog.claimInbound(
        requestId,
        `${req.method} ${req.path}`,
      );
    } catch {
      throw new ServiceUnavailableException('ABDM callback could not be recorded');
    }
    if (!firstTime) throw new ConflictException('Duplicate ABDM callback');

    req.abdm = { requestId, claims };
    return true;
  }
}
