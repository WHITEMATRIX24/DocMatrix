import { firstValueFrom, isObservable } from 'rxjs';
import { ForbiddenException } from '@nestjs/common';
import { ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthGuard } from '@nestjs/passport';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator.js';
import { ALLOW_METRICS_TOKEN_KEY } from '../decorators/metrics-token.decorator.js';
import { timingSafeTokenMatch } from '../config/admin-debug-security.config.js';

@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {
  constructor(private reflector?: Reflector) {
    super();
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const reflector = this.reflector ?? new Reflector();
    const isPublic = reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    const req = context.switchToHttp().getRequest();
    const allowMetricsToken = reflector.getAllAndOverride<boolean>(ALLOW_METRICS_TOKEN_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (allowMetricsToken) {
      const configuredToken = process.env.METRICS_BEARER_TOKEN?.trim();
      const authHeader =
        typeof req?.headers?.authorization === 'string' ? req.headers.authorization : '';
      const providedToken = authHeader.startsWith('Bearer ')
        ? authHeader.slice(7).trim()
        : '';
      if (
        configuredToken &&
        configuredToken.length >= 32 &&
        providedToken &&
        timingSafeTokenMatch(configuredToken, providedToken)
      ) {
        req.metricsScraperAuthorized = true;
        return true;
      }
    }

    const existing = req.user;
    const result = existing ? true : super.canActivate(context);
    const allowed = await (isObservable(result) ? firstValueFrom(result) : result);
    if (req.user?.authScope === 'account-setup' && !/^\/auth\/(?:me|mfa\/(?:setup|confirm)|email\/request)$/.test(req.path)) {
      throw new ForbiddenException('Complete email verification and two-step verification before accessing records.');
    }
    return allowed;
  }
}

