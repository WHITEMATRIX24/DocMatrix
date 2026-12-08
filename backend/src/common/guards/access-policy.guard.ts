import { CanActivate, ExecutionContext, ForbiddenException, Inject, Injectable, HttpException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { createHash } from 'node:crypto';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator.js';
import { ROLES_KEY } from '../decorators/roles.decorator.js';
import { PLATFORM_ADMIN_KEY } from '../decorators/platform-admin.decorator.js';
import { OPERATION_KEY, Operation, canPerform } from '../decorators/operation-permission.decorator.js';
import { BILLING_PERMISSIONS_KEY } from '../../billing/decorators/billing-permission.decorator.js';
import { hasBillingPermission, BillingPermission } from '../../billing/billing-permissions.policy.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { RateLimiterService } from '../services/rate-limiter.service.js';
import { assertClinicStatus } from '../clinic-status.policy.js';

/** Runs after JWT validation. Every non-public route declares its access policy, including new routes. */
@Injectable()
export class AccessPolicyGuard implements CanActivate {
  constructor(@Inject(Reflector) private readonly reflector: Reflector,
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RateLimiterService) private readonly limits: RateLimiterService) {}
  async canActivate(context: ExecutionContext) {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, targets)) return true;
    const req = context.switchToHttp().getRequest();
    const res = context.switchToHttp().getResponse();
    const user = req.user;
    if (!user) return false;
    // Explicit self-service allowlist; new auth routes still require a policy review.
    const self = /^\/auth\/(?:me|change-password|revoke-sessions|mfa\/(?:setup|confirm|step-up)|email\/request)$/.test(req.path);
    const platform = this.reflector.getAllAndOverride<boolean>(PLATFORM_ADMIN_KEY, targets);
    const roles = this.reflector.getAllAndOverride<string[]>(ROLES_KEY, targets);
    const operation = this.reflector.getAllAndOverride<Operation>(OPERATION_KEY, targets);
    const billing = this.reflector.getAllAndOverride<BillingPermission[]>(BILLING_PERMISSIONS_KEY, targets);
    if (!self) {
      if (platform) {
        if (!user.isPlatformAdmin) throw new ForbiddenException('Platform administrator access required.');
      } else {
        if (user.isPlatformAdmin || !user.clinicId) throw new ForbiddenException('Clinic staff access required.');
        if (!roles?.length && !operation && !billing?.length) throw new ForbiddenException('Endpoint access policy is missing.');
        if (roles?.length && !roles.includes(user.role)) throw new ForbiddenException('Role does not permit this operation.');
        if (operation && !canPerform(user, operation)) throw new ForbiddenException('Role does not permit this operation.');
        if (billing?.some(permission => !hasBillingPermission(user.role, permission))) throw new ForbiddenException('Billing permission required.');
        const clinic = await this.db.clinic.findUnique({ where: { id: user.clinicId }, select: { status: true } });
        assertClinicStatus(clinic?.status, user, !['GET', 'HEAD', 'OPTIONS'].includes(req.method));
      }
    }
    const sensitive = self && req.path !== '/auth/me';
    const expensive = /(?:export|reports|search)/.test(req.path);
    const write = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
    const limit = sensitive || expensive ? 5 : write ? 30 : this.limits.defaultLimit;
    const identity = createHash('sha256').update(JSON.stringify([user.clinicId, user.id])).digest('hex');
    const result = await this.limits.consume(`rl:user:${identity}:${sensitive ? 'auth' : expensive ? 'expensive' : write ? 'write' : 'read'}`, limit, 60);
    if (!result.allowed) {
      res.setHeader('Retry-After', String(result.retryAfterSeconds));
      throw new HttpException('Too many requests. Try again later.', 429);
    }
    return true;
  }
}
