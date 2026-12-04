import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';

/**
 * Restricts operational metrics endpoints (/health/metrics) to either:
 * 1) A request previously authenticated by a validated METRICS_BEARER_TOKEN, or
 * 2) A verified, full-scope DocMatrix Platform Administrator session.
 */
@Injectable()
export class MetricsAccessGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest();
    if (req?.metricsScraperAuthorized === true) {
      return true;
    }

    const user = req?.user;
    if (!user) {
      throw new UnauthorizedException('Authentication is required to access operational metrics.');
    }

    if (user.authScope === 'account-setup') {
      throw new ForbiddenException(
        'Complete email verification and two-step verification before accessing internal metrics.',
      );
    }

    if (user.isPlatformAdmin !== true) {
      throw new ForbiddenException(
        'Access to internal operational metrics is restricted to Platform Administrators.',
      );
    }

    return true;
  }
}
