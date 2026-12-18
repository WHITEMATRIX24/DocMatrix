import { Inject, Optional } from '@nestjs/common';
import { AuditLogService } from '../services/audit-log.service.js';
import { AlertingService } from '../services/alerting.service.js';
import { sanitizeSecretString } from '../security/log-sanitizer.js';
import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Request, Response } from 'express';

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  constructor(
    @Optional() @Inject(AuditLogService) private readonly audit?: AuditLogService,
    @Optional() @Inject(AlertingService) private readonly alerting?: AlertingService,
  ) {}
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let message: any = 'An internal server error occurred. Please contact clinic support.';
    let errorName = 'Internal Server Error';
    let code: string | undefined;

    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const res = exception.getResponse();
      if (typeof res === 'object' && res !== null) {
        const rawMessage = (res as any).message || exception.message;
        message = Array.isArray(rawMessage)
          ? rawMessage.map((item) => (typeof item === 'string' ? sanitizeSecretString(item) : item))
          : typeof rawMessage === 'string'
            ? sanitizeSecretString(rawMessage)
            : rawMessage;
        // Optional machine-readable reason, set only by code that opts in (see error-codes.ts).
        if (typeof (res as any).code === 'string' && /^[A-Z][A-Z0-9_]{2,60}$/.test((res as any).code)) code = (res as any).code;
        const rawError = (res as any).error || exception.name;
        errorName = typeof rawError === 'string' ? sanitizeSecretString(rawError) : rawError;
      } else {
        message = typeof res === 'string' ? sanitizeSecretString(res) : res;
        errorName = sanitizeSecretString(exception.name);
      }
    } else if (
      typeof exception === 'object' &&
      exception !== null &&
      'code' in exception
    ) {
      // Prisma error mapping without revealing internal database schema
      const prismaCode = (exception as any).code;
      if (prismaCode === 'P2002') {
        status = HttpStatus.CONFLICT;
        message = 'A record with this identifier already exists.';
        errorName = 'Conflict';
      } else if (prismaCode === 'P2025') {
        status = HttpStatus.NOT_FOUND;
        message = 'The requested resource was not found.';
        errorName = 'Not Found';
      } else {
        status = HttpStatus.INTERNAL_SERVER_ERROR;
        message = 'A database error occurred. The requested operation could not be completed.';
        errorName = 'Database Error';
      }
    }

    const safePath = request.path || request.url || '/';
    const routePath = (request as any).route?.path || safePath;
    const clientIp = request.ip || request.socket?.remoteAddress;

    if (status >= 500) {
      const serializedMessage = sanitizeSecretString(
        typeof message === 'string' ? message : JSON.stringify(message),
      );
      const sanitizedStack =
        exception instanceof Error && exception.stack
          ? sanitizeSecretString(exception.stack)
          : undefined;
      this.logger.error(
        `[${request.method}] ${safePath} Status: ${status} - ${serializedMessage} (Client IP: ${clientIp})`,
        sanitizedStack,
      );
    } else if (status === 401 || status === 403 || status === 429) {
      this.logger.warn(
        `[${request.method}] ${safePath} Status: ${status} - ${status === 401 ? 'Authentication required or session invalid' : status === 403 ? 'Access forbidden' : 'Rate limit exceeded'} (Client IP: ${clientIp})`,
      );
    }

    this.alerting?.recordHttpStatus(status, {
      method: request.method,
      route: routePath,
      ip: clientIp,
    });

    if ([401, 403, 429].includes(status)) {
      this.audit?.recordEvent({
        clinicId: (request as any).user?.clinicId,
        module: 'Security',
        action: 'ACCESS_DENIED',
        actorId: (request as any).user?.id,
        actorName: (request as any).user?.fullName,
        actorRole: (request as any).user?.role,
        description: `${request.method} ${(request as any).route?.path || 'restricted endpoint'}`,
        outcome: 'BLOCKED',
        severity: 'warn',
        ipAddress: clientIp,
        userAgent: request.headers?.['user-agent'],
      });
    }

    if (response && typeof response.status === 'function') {
      response.status(status).json({
        statusCode: status,
        message,
        error: errorName,
        ...(code && { code }),
        timestamp: new Date().toISOString(),
        path: safePath,
      });
    }
  }
}

