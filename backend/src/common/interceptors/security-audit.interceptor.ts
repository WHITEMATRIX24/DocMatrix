import { CallHandler, ExecutionContext, Injectable, Logger, NestInterceptor } from '@nestjs/common';
import { catchError, concatMap, defer, from, Observable, throwError } from 'rxjs';
import { AuditLogService } from '../services/audit-log.service.js';

@Injectable()
export class SecurityAuditInterceptor implements NestInterceptor {
  private readonly logger = new Logger(SecurityAuditInterceptor.name);
  constructor(private readonly audit: AuditLogService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = context.switchToHttp().getRequest();
    const record = async (outcome: 'SUCCESS' | 'FAILURE', action = 'API_COMPLETED') => {
      if (!req.user) return;
      await this.audit.recordRequest({
        clinicId: req.user.clinicId,
        module: 'Security',
        action,
        actorId: req.user.id,
        actorName: req.user.fullName,
        actorRole: req.user.role,
        description: `${req.method} ${req.route?.path || 'protected endpoint'}`,
        outcome,
        ipAddress: req.ip || req.socket?.remoteAddress,
        userAgent: req.headers?.['user-agent'],
        metadata: { method: req.method, route: req.route?.path, resourceIds: req.params },
      });
    };
    const complete = async (outcome: 'SUCCESS' | 'FAILURE') => {
      try {
        await record(outcome);
      } catch (err) {
        this.logger.warn(
          `${outcome === 'FAILURE' ? 'Failure' : 'Post-mutation'} completion audit failed silently: ${err instanceof Error ? err.message : 'unknown error'}`,
        );
      }
    };

    // Keep the initial durable audit fail-closed, without replacing the outcome
    // of an already-executed handler when completion logging is unavailable.
    return defer(() => record('SUCCESS', 'API_STARTED')).pipe(
      concatMap(() =>
        defer(() => next.handle()).pipe(
          concatMap((value) => from(complete('SUCCESS').then(() => value))),
          catchError((error) =>
            from(complete('FAILURE')).pipe(concatMap(() => throwError(() => error))),
          ),
        ),
      ),
    );
  }
}
