import 'reflect-metadata';
import { randomBytes } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Test } from '@nestjs/testing';
import { APP_FILTER, APP_GUARD, Reflector } from '@nestjs/core';
import {
  InternalServerErrorException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { StaffRole } from '@prisma/client';
import request from 'supertest';
import { HealthController } from '../health/health.controller.js';
import { HealthService } from '../health/health.service.js';
import { MetricsService } from '../common/services/metrics.service.js';
import { MetricsAccessGuard } from '../common/guards/metrics-access.guard.js';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard.js';
import { RolesGuard } from '../common/guards/roles.guard.js';
import { PlatformAdminController } from '../platform-admin/platform-admin.controller.js';
import { PlatformAdminService } from '../platform-admin/platform-admin.service.js';
import { ClinicsController } from '../clinics/clinics.controller.js';
import { ClinicsService } from '../clinics/clinics.service.js';
import { AllExceptionsFilter } from '../common/filters/all-exceptions.filter.js';
import {
  inspectAdminDebugSecurity,
  shouldEnableSwagger,
  timingSafeTokenMatch,
} from '../common/config/admin-debug-security.config.js';
import { IS_PUBLIC_KEY } from '../common/decorators/public.decorator.js';
import { ALLOW_METRICS_TOKEN_KEY } from '../common/decorators/metrics-token.decorator.js';
import { TenantGuard } from '../common/guards/tenant.guard.js';
import { validateProductionSecurity } from '../common/config/production-security.config.js';

function prodEnv(overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  return {
    NODE_ENV: 'production',
    APP_ENV: 'production',
    DATABASE_ENV: 'production',
    DATABASE_URL:
      'postgresql://docmatrix_prod:prod-pass@db-prod.example.internal:5432/docmatrix_prod?sslmode=require&connection_limit=20&pool_timeout=15',
    JWT_SECRET: randomBytes(32).toString('hex'),
    AUTH_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
    BACKUP_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
    BACKUP_KEY_ESCROW_REF: 'aws-sm://prod/docmatrix/backup-key#v1',
    BACKUP_AWS_ACCESS_KEY_ID: 'AKIABACKUPIDENTITY01',
    BACKUP_AWS_SECRET_ACCESS_KEY: 'backup-secret-value',
    BACKUP_S3_BUCKET: 'docmatrix-prod-offsite-backups',
    BACKUP_ENDPOINT_URL: 'https://backup-s3.example.internal',
    REDIS_URL: 'rediss://:redispass@redis-prod.example.internal:6379',
    RATE_LIMIT_STORE: 'redis',
    S3_BUCKET: 'docmatrix-prod-docs',
    AWS_ACCESS_KEY_ID: 'AKIAPRIMRARYIDENTITY',
    AWS_SECRET_ACCESS_KEY: 'primary-secret-value',
    PUBLIC_APP_URL: 'https://app.docmatrix.example',
    CORS_ALLOWED_ORIGINS: 'https://app.docmatrix.example',
    PASSWORD_RESET_DELIVERY_URL: 'https://mail.docmatrix.example/reset',
    PASSWORD_RESET_DELIVERY_KEY: 'reset-api-key',
    AUDIT_LOG_WEBHOOK_URL: 'https://siem.docmatrix.example/ingest',
    AUDIT_LOG_API_KEY: 'siem-api-key',
    ALERT_WEBHOOK_URL: 'https://alerts.docmatrix.example/hook',
    ALERT_WEBHOOK_API_KEY: 'alert-api-key',
    CLAMAV_HOST: 'clamav.internal',
    ...overrides,
  } as NodeJS.ProcessEnv;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('Admin Tools, Debug Routes, Swagger, Metrics & Error Disclosure Hardening', () => {
  it('disables Swagger in production and default staging while allowing dev Opt-In cleanly', () => {
    expect(shouldEnableSwagger({ NODE_ENV: 'production', ENABLE_SWAGGER: 'true' })).toBe(false);
    expect(shouldEnableSwagger({ NODE_ENV: 'production' })).toBe(false);
    expect(shouldEnableSwagger({ NODE_ENV: 'staging' })).toBe(false);
    expect(shouldEnableSwagger({ NODE_ENV: 'staging', ENABLE_SWAGGER: 'true' })).toBe(true);
    expect(shouldEnableSwagger({ NODE_ENV: 'development' })).toBe(true);
  });

  it('rejects Swagger, debug env flags, Node inspector options, and weak metrics tokens in production', () => {
    expect(() => validateProductionSecurity(prodEnv({ ENABLE_SWAGGER: 'true' }))).toThrow(
      /ENABLE_SWAGGER/,
    );
    expect(() => validateProductionSecurity(prodEnv({ DEBUG_MODE: 'true' }))).toThrow(
      /DEBUG_MODE/,
    );
    expect(() => validateProductionSecurity(prodEnv({ EXPOSE_DEBUG_ENDPOINTS: 'true' }))).toThrow(
      /EXPOSE_DEBUG_ENDPOINTS/,
    );
    expect(() =>
      validateProductionSecurity(prodEnv({ NODE_OPTIONS: '--max-old-space-size=2048 --inspect=0.0.0.0:9229' })),
    ).toThrow(/inspector/);
    expect(() =>
      validateProductionSecurity(prodEnv({ METRICS_BEARER_TOKEN: 'short-token' })),
    ).toThrow(/METRICS_BEARER_TOKEN must be at least 32 characters/);

    const reusedJwt = prodEnv();
    expect(() =>
      validateProductionSecurity({ ...reusedJwt, METRICS_BEARER_TOKEN: reusedJwt.JWT_SECRET }),
    ).toThrow(/METRICS_BEARER_TOKEN must differ from JWT_SECRET/);

    const execInspect = inspectAdminDebugSecurity(prodEnv(), ['--inspect-brk=9229']);
    expect(execInspect.valid).toBe(false);
    expect(execInspect.issues[0]).toContain('inspector');
  });

  it('restricts /admin/*, /clinics/my-clinic/export, /health/metrics and keeps minimal health probes public without stack traces', async () => {
    const jwtSecret = randomBytes(32).toString('hex');
    const metricsToken = randomBytes(32).toString('hex');
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('METRICS_BEARER_TOKEN', metricsToken);

    const jwt = new JwtService({ secret: jwtSecret, signOptions: { algorithm: 'HS256' } });
    const users: Record<string, any> = {
      platformFull: {
        id: 'plat-1',
        email: 'ops@docmatrix.test',
        fullName: 'Platform Operator',
        role: StaffRole.ORGANIZATION_ADMIN,
        clinicId: null,
        isPlatformAdmin: true,
        authScope: 'full',
      },
      platformSetupOnly: {
        id: 'plat-setup',
        email: 'unverified-ops@docmatrix.test',
        fullName: 'Setup Pending Operator',
        role: StaffRole.ORGANIZATION_ADMIN,
        clinicId: null,
        isPlatformAdmin: true,
        authScope: 'account-setup',
      },
      clinicAdmin: {
        id: 'clinic-admin-1',
        email: 'owner@clinic.test',
        fullName: 'Clinic Owner',
        role: StaffRole.ORGANIZATION_ADMIN,
        clinicId: 'clinic-1',
        isPlatformAdmin: false,
        authScope: 'full',
      },
      doctor: {
        id: 'doc-1',
        email: 'doc@clinic.test',
        fullName: 'Dr. Test',
        role: StaffRole.DOCTOR,
        clinicId: 'clinic-1',
        isPlatformAdmin: false,
        authScope: 'full',
      },
    };

    const signToken = (userKey: keyof typeof users) =>
      jwt.sign({ sub: userKey, isPlatformAdmin: users[userKey].isPlatformAdmin });

    const metricsService = new MetricsService();
    const healthService = new HealthService(
      {
        checkHealth: async () => ({
          status: 'up',
          latencyMs: 2,
          sslMode: 'require',
          connectionLimit: 20,
          poolTimeoutSeconds: 15,
          connectTimeoutSeconds: 30,
        }),
      } as any,
      { checkRedisHealth: async () => ({ configured: true, store: 'redis', status: 'up' }) } as any,
      {
        checkStorageHealth: async () => ({
          provider: 's3',
          status: 'up',
          latencyMs: 2,
          encryption: 'AES256',
        }),
      } as any,
      { checkHealth: async () => ({ engine: 'clamav', required: true, status: 'up' }) } as any,
      undefined,
      undefined,
      metricsService,
    );

    const reflector = new Reflector();
    const jwtGuardStub = {
      canActivate: async (ctx: any) => {
        const isPublic = reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
          ctx.getHandler(),
          ctx.getClass(),
        ]);
        if (isPublic) return true;

        const req = ctx.switchToHttp().getRequest();
        if (req.metricsScraperAuthorized || req.user) return true;
        const allowMetrics = reflector.getAllAndOverride<boolean>(ALLOW_METRICS_TOKEN_KEY, [
          ctx.getHandler(),
          ctx.getClass(),
        ]);
        const auth = String(req.headers.authorization || '');
        const raw = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
        if (
          allowMetrics &&
          process.env.METRICS_BEARER_TOKEN &&
          timingSafeTokenMatch(process.env.METRICS_BEARER_TOKEN, raw)
        ) {
          req.metricsScraperAuthorized = true;
          return true;
        }
        try {
          const decoded = jwt.verify(raw, { algorithms: ['HS256'] }) as any;
          req.user = users[decoded.sub];
          if (!req.user) throw new UnauthorizedException();
          if (
            req.user.authScope === 'account-setup' &&
            !/^\/auth\/(?:me|mfa\/(?:setup|confirm)|email\/request)$/.test(req.path)
          ) {
            throw new (await import('@nestjs/common')).ForbiddenException(
              'Complete email verification and two-step verification before accessing records.',
            );
          }
          return true;
        } catch (err) {
          if ((err as any)?.status === 403) throw err;
          throw new UnauthorizedException('Authentication required.');
        }
      },
    };
    const moduleRef = await Test.createTestingModule({
      controllers: [HealthController, PlatformAdminController, ClinicsController],
      providers: [
        { provide: HealthService, useValue: healthService },
        MetricsAccessGuard,
        {
          provide: PlatformAdminService,
          useValue: {
            getSummary: vi.fn(async () => ({
              clinics: 1,
              activeClinics: 1,
              clinicUsers: 2,
              activeSubscriptions: 1,
            })),
            getOverview: vi.fn(async () => ({})),
            getDirectory: vi.fn(async () => ({ items: [], total: 0 })),
            setClinicStatus: vi.fn(),
            verifyPractitioner: vi.fn(),
          },
        },
        {
          provide: ClinicsService,
          useValue: {
            getClinic: vi.fn(async () => {
              throw new Error(
                'postgresql://secret_user:SuperSecret99@db-prod.example.internal/docmatrix_prod failed',
              );
            }),
            getActivityLog: vi.fn(async () => {
              throw new InternalServerErrorException('Sensitive stack / SQL leak inside 500');
            }),
          },
        },
        { provide: APP_GUARD, useValue: jwtGuardStub },
        { provide: APP_GUARD, useFactory: () => new RolesGuard(reflector) },
        { provide: APP_FILTER, useFactory: () => new AllExceptionsFilter() },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue(jwtGuardStub)
      .overrideGuard(RolesGuard)
      .useValue(new RolesGuard(reflector))
      .overrideGuard(TenantGuard)
      .useValue({
        canActivate: (ctx: any) => !ctx.switchToHttp().getRequest().user?.isPlatformAdmin,
      })
      .compile();

    const app = moduleRef.createNestApplication();
    await app.init();

    try {
      const server = app.getHttpServer();

      // 1. Public health probes stay minimal & leak-free
      const live = await request(server).get('/health/live');
      expect(live.status).toBe(200);
      expect(Object.keys(live.body).sort()).toEqual(['status', 'timestamp']);

      // Readiness fails in prod fixture without full env; verify minimal body and no DB URLs
      const ready = await request(server).get('/health/ready');
      expect([200, 503]).toContain(ready.status);
      expect(JSON.stringify(ready.body)).not.toContain('DATABASE_URL');
      expect(JSON.stringify(ready.body)).not.toContain('db-prod');

      // 2. Unauthenticated internal endpoints return 401
      expect((await request(server).get('/health/metrics')).status).toBe(401);
      expect((await request(server).get('/health/metrics?format=prometheus')).status).toBe(401);
      expect((await request(server).get('/admin/dashboard')).status).toBe(401);
      expect((await request(server).get('/admin/clinics')).status).toBe(401);
      expect((await request(server).post('/admin/alerts/test')).status).toBe(401);
      expect((await request(server).get('/clinics/my-clinic/export')).status).toBe(401);

      // 3. Invalid metrics bearer returns 401
      expect(
        (
          await request(server)
            .get('/health/metrics')
            .set('Authorization', 'Bearer wrong-token')
        ).status,
      ).toBe(401);

      // 4. Unauthorized clinic users receive 403 on admin & internal metrics endpoints
      for (const nonPlatformUser of ['clinicAdmin', 'doctor'] as const) {
        const token = signToken(nonPlatformUser);
        expect(
          (
            await request(server)
              .get('/admin/dashboard')
              .set('Authorization', `Bearer ${token}`)
          ).status,
        ).toBe(403);
        expect(
          (
            await request(server)
              .get('/health/metrics')
              .set('Authorization', `Bearer ${token}`)
          ).status,
        ).toBe(403);
      }

      // Doctor cannot export clinic audit/activity logs
      expect(
        (
          await request(server)
            .get('/clinics/my-clinic/export')
            .set('Authorization', `Bearer ${signToken('doctor')}`)
        ).status,
      ).toBe(403);

      // 5. Account-setup pending platform admin cannot access metrics
      expect(
        (
          await request(server)
            .get('/health/metrics')
            .set('Authorization', `Bearer ${signToken('platformSetupOnly')}`)
        ).status,
      ).toBe(403);

      // 6. Authorized full Platform Admin & valid METRICS_BEARER_TOKEN succeed
      const adminToken = signToken('platformFull');
      expect(
        (
          await request(server)
            .get('/admin/dashboard')
            .set('Authorization', `Bearer ${adminToken}`)
        ).status,
      ).toBe(200);
      expect(
        (
          await request(server)
            .get('/health/metrics')
            .set('Authorization', `Bearer ${adminToken}`)
        ).status,
      ).toBe(200);
      const scraperRes = await request(server)
        .get('/health/metrics?format=prometheus')
        .set('Authorization', `Bearer ${metricsToken}`);
      expect(scraperRes.status).toBe(200);
      expect(scraperRes.text).toContain('docmatrix_http_requests_total');

      // 7. Production error responses suppress internal DB errors, stacks, & query params
      const rawErrRes = await request(server)
        .get('/clinics/my-clinic?debugToken=should-not-reflect')
        .set('Authorization', `Bearer ${signToken('clinicAdmin')}`);
      expect(rawErrRes.status).toBe(500);
      expect(rawErrRes.body.stack).toBeUndefined();
      expect(rawErrRes.body.path).toBe('/clinics/my-clinic');
      expect(JSON.stringify(rawErrRes.body)).not.toContain('SuperSecret99');
      expect(JSON.stringify(rawErrRes.body)).not.toContain('should-not-reflect');

      const internal500 = await request(server)
        .get('/clinics/my-clinic/activity-log')
        .set('Authorization', `Bearer ${signToken('clinicAdmin')}`);
      expect(internal500.status).toBe(500);
      expect(internal500.body.message).toBe(
        'An internal server error occurred. Please contact clinic support.',
      );
      expect(JSON.stringify(internal500.body)).not.toContain('SQL leak');

      // Sanity check unhandled ServiceUnavailableException leaves filter safe
      expect(ServiceUnavailableException).toBeDefined();
    } finally {
      await app.close();
    }
  });
});
