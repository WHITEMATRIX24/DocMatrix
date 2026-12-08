import 'reflect-metadata';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { randomBytes } from 'node:crypto';
import { ServiceUnavailableException } from '@nestjs/common';
import { HealthController } from './health.controller.js';
import { HealthService } from './health.service.js';
import { AlertingService } from '../common/services/alerting.service.js';
import { MetricsService } from '../common/services/metrics.service.js';
import { AllExceptionsFilter } from '../common/filters/all-exceptions.filter.js';
import { sanitizeMetadataValue, sanitizeSecretString } from '../common/security/log-sanitizer.js';
import {
  inspectInfrastructureConfig,
  validateProductionSecurity,
} from '../common/config/production-security.config.js';
import { RATE_LIMIT_CONFIG_KEY } from '../common/decorators/rate-limit.decorator.js';
import { IS_PUBLIC_KEY } from '../common/decorators/public.decorator.js';
import { PLATFORM_ADMIN_KEY } from '../common/decorators/platform-admin.decorator.js';
import { RateLimiterService } from '../common/services/rate-limiter.service.js';
import { RedisRateLimitStore } from '../common/services/redis-rate-limit.store.js';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function validProdEnv(overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  const jwtSecret = randomBytes(32).toString('hex');
  const authKey = randomBytes(32).toString('hex');
  const backupKey = randomBytes(32).toString('hex');
  return {
    NODE_ENV: 'production',
    DATABASE_URL: 'postgresql://appuser:s3cr3t@db.example.internal:5432/docmatrix?sslmode=require&connection_limit=20&pool_timeout=15',
    JWT_SECRET: jwtSecret,
    AUTH_ENCRYPTION_KEY: authKey,
    BACKUP_ENCRYPTION_KEY: backupKey,
    BACKUP_KEY_ESCROW_REF: 'aws-sm://prod/docmatrix/backup-key#v1',
    BACKUP_AWS_ACCESS_KEY_ID: 'TESTBACKUPKEYID0001',
    BACKUP_AWS_SECRET_ACCESS_KEY: 'backup-secret-value',
    BACKUP_S3_BUCKET: 'docmatrix-offsite-backups',
    BACKUP_ENDPOINT_URL: 'https://backup-s3.example.internal',
    REDIS_URL: 'rediss://:redispass@redis.example.internal:6379',
    RATE_LIMIT_STORE: 'redis',
    S3_BUCKET: 'docmatrix-prod-docs',
    AWS_ACCESS_KEY_ID: 'TESTPRIMARYKEYID001',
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

describe('Production Release Gate Controls', () => {
  describe('1. Readiness and Liveness Isolation & Dependency Checks', () => {
    it('marks HealthController probe routes @Public with @RateLimit and restricts /health/metrics to platform admins', () => {
      expect(Reflect.getMetadata(IS_PUBLIC_KEY, HealthController)).toBeUndefined();
      for (const method of ['getLiveness', 'getLivez', 'getReadiness', 'getReadyz', 'getHealth'] as const) {
        const handler = Object.getOwnPropertyDescriptor(HealthController.prototype, method)?.value;
        expect(Reflect.getMetadata(IS_PUBLIC_KEY, handler)).toBe(true);
      }
      const metricsHandler = Object.getOwnPropertyDescriptor(HealthController.prototype, 'getMetrics')?.value;
      expect(Reflect.getMetadata(IS_PUBLIC_KEY, metricsHandler)).toBeUndefined();
      expect(Reflect.getMetadata(PLATFORM_ADMIN_KEY, metricsHandler)).toBe(true);
      const liveLimit = Reflect.getMetadata(
        RATE_LIMIT_CONFIG_KEY,
        Object.getOwnPropertyDescriptor(HealthController.prototype, 'getLiveness')?.value,
      );
      const readyLimit = Reflect.getMetadata(
        RATE_LIMIT_CONFIG_KEY,
        Object.getOwnPropertyDescriptor(HealthController.prototype, 'getReadiness')?.value,
      );
      expect(liveLimit?.limit).toBeGreaterThan(0);
      expect(liveLimit?.ttlSeconds).toBeGreaterThan(0);
      expect(readyLimit?.limit).toBeGreaterThan(0);
      expect(readyLimit?.ttlSeconds).toBeGreaterThan(0);
    });

    it('keeps liveness healthy and scrubs internal hostnames/secrets when dependencies fail', async () => {
      vi.stubEnv('REDIS_URL', 'rediss://:redis-pass@redis.internal:6379');
      const brokenPrisma: any = {
        checkHealth: vi.fn(async () => ({
          status: 'down',
          latencyMs: 5,
          sslMode: 'require',
          connectionLimit: 20,
          poolTimeoutSeconds: 15,
          connectTimeoutSeconds: 30,
          error: 'FATAL: postgresql://admin:supersecret@db.internal/docmatrix failed',
        })),
      };
      const brokenLimiter: any = {
        checkRedisHealth: vi.fn(async () => ({
          configured: true,
          store: 'redis',
          status: 'down',
          latencyMs: 3,
          error: 'ECONNREFUSED redis.internal:6379',
        })),
      };
      const brokenStorage: any = {
        checkStorageHealth: vi.fn(async () => ({
          provider: 's3',
          status: 'down',
          latencyMs: 4,
          encryption: 'AES256',
          error: 'Timeout contacting s3.internal',
        })),
      };
      const brokenScanner: any = {
        checkHealth: vi.fn(async () => ({
          engine: 'clamav',
          required: true,
          status: 'down',
          latencyMs: 2,
          error: 'ClamAV unreachable',
        })),
      };

      const health = new HealthService(brokenPrisma, brokenLimiter, brokenStorage, brokenScanner);
      const live = health.getLiveness();
      expect(live).toEqual({
        status: 'ok',
        timestamp: expect.any(String),
      });
      expect(brokenPrisma.checkHealth).not.toHaveBeenCalled();

      const ready = await health.getReadiness();
      expect(ready.httpStatus).toBe(503);
      expect(ready.status).toBe('not_ready');
      expect(ready.checks).toEqual({
        database: 'error',
        redis: 'error',
        storage: 'error',
        scanner: 'error',
      });

      const resMock: any = { status: vi.fn(), setHeader: vi.fn() };
      const controller = new HealthController(health);
      const controllerPayload = await controller.getReadiness(resMock);
      expect(resMock.status).toHaveBeenCalledWith(503);
      expect(controllerPayload).toEqual({
        status: 'not_ready',
        timestamp: expect.any(String),
        checks: {
          database: 'error',
          redis: 'error',
          storage: 'error',
          scanner: 'error',
        },
      });

      const serialized = JSON.stringify({ ready, controllerPayload });
      expect(serialized).not.toContain('supersecret');
      expect(serialized).not.toContain('db.internal');
      expect(serialized).not.toContain('redis.internal');
      expect(serialized).not.toContain('postgresql://');
      expect(serialized).not.toContain('ECONNREFUSED');
    });

    it('enforces strict <= 2,500ms timeout bound per readiness dependency probe', async () => {
      vi.useFakeTimers();
      try {
        // Attempt to exceed ceiling with 99,999ms env value; MAX_HEALTH_TIMEOUT_MS (2,500ms) must still cap it.
        vi.stubEnv('HEALTH_CHECK_TIMEOUT_MS', '99999');
        vi.stubEnv('REDIS_URL', 'rediss://:pass@redis.internal:6379');
        vi.stubEnv('RATE_LIMIT_STORE', 'redis');

        const hangingPromise = new Promise<any>(() => {});
        const health = new HealthService(
          { checkHealth: vi.fn(() => hangingPromise) } as any,
          { checkRedisHealth: vi.fn(() => hangingPromise) } as any,
          { checkStorageHealth: vi.fn(() => hangingPromise) } as any,
        );

        const readyPromise = health.getReadiness();
        await vi.advanceTimersByTimeAsync(2505);
        const ready = await readyPromise;

        expect(ready.httpStatus).toBe(503);
        expect(ready.status).toBe('not_ready');
        expect(ready.checks).toEqual({
          database: 'error',
          redis: 'error',
          storage: 'error',
          scanner: 'skipped',
        });
      } finally {
        vi.useRealTimers();
      }
    });

    it('keeps /health/* probes throttled via local fallback when Redis fails, while non-health production routes fail closed', async () => {
      vi.stubEnv('NODE_ENV', 'test');
      const limiter = new RateLimiterService();
      (limiter as any).isMultiInstanceProduction = true;
      (limiter as any).store = {
        increment: vi.fn().mockRejectedValue(new Error('rediss://:secret@redis.internal:6379 ECONNREFUSED')),
        destroy: vi.fn(async () => {}),
      };

      try {
        const firstLive = await limiter.consume('rl:health:live:127.0.0.1', 2, 60);
        const secondLive = await limiter.consume('rl:health:live:127.0.0.1', 2, 60);
        const thirdLive = await limiter.consume('rl:health:live:127.0.0.1', 2, 60);
        expect(firstLive.allowed).toBe(true);
        expect(secondLive.allowed).toBe(true);
        expect(thirdLive.allowed).toBe(false);
        expect(thirdLive.retryAfterSeconds).toBeGreaterThanOrEqual(1);

        const readyProbe = await limiter.consume('rl:health:ready:127.0.0.1', 5, 60);
        expect(readyProbe.allowed).toBe(true);

        vi.stubEnv('RATE_LIMIT_FAIL_CLOSED', 'true');
        await expect(limiter.consume('rl:auth:127.0.0.1', 5, 60)).rejects.toBeInstanceOf(
          ServiceUnavailableException,
        );
      } finally {
        await limiter.onModuleDestroy();
      }
    });

    it('returns HTTP 200 readiness when DB & local storage pass in non-production dev mode', async () => {
      vi.stubEnv('NODE_ENV', 'test');
      vi.stubEnv('REDIS_URL', '');
      vi.stubEnv('RATE_LIMIT_STORE', 'memory');
      vi.stubEnv('SCANNER_REQUIRED', 'false');

      const metrics = new MetricsService();
      metrics.onModuleInit();
      metrics.requestStarted();
      metrics.requestFinished(200, 12.4);
      metrics.requestStarted();
      metrics.requestFinished(503, 45.2);

      const health = new HealthService(
        { checkHealth: async () => ({ status: 'up', latencyMs: 1, sslMode: null, connectionLimit: null, poolTimeoutSeconds: null, connectTimeoutSeconds: null }) } as any,
        { checkRedisHealth: async () => ({ configured: false, store: 'memory', status: 'skipped' }) } as any,
        { checkStorageHealth: async () => ({ provider: 'local', status: 'up', latencyMs: 1, encryption: 'local-filesystem' }) } as any,
        { checkHealth: async () => ({ engine: 'builtin-signature', required: false, status: 'skipped' }) } as any,
        undefined,
        undefined,
        metrics,
      );

      const resMock: any = { status: vi.fn(), setHeader: vi.fn() };
      const controller = new HealthController(health);
      const payload = await controller.getReadiness(resMock);
      expect(resMock.status).toHaveBeenCalledWith(200);
      expect(payload).toEqual({
        status: 'ready',
        timestamp: expect.any(String),
        checks: {
          database: 'ok',
          redis: 'skipped',
          storage: 'ok',
          scanner: 'skipped',
        },
      });

      const jsonMetrics = controller.getMetrics(undefined, resMock) as any;
      expect(jsonMetrics.http.totalRequests).toBe(2);
      expect(jsonMetrics.http.status2xx).toBe(1);
      expect(jsonMetrics.http.status5xx).toBe(1);
      expect(jsonMetrics.http.errorRatePercent).toBe(50);

      const promText = controller.getMetrics('prometheus', resMock);
      expect(typeof promText).toBe('string');
      expect(promText).toContain('docmatrix_http_requests_total 2');
      metrics.onModuleDestroy();
    });

    it('coalesces concurrent readiness probes without firing redundant DB queries', async () => {
      const checkHealth = vi.fn(async () => {
        await new Promise((r) => setTimeout(r, 25));
        return { status: 'up', latencyMs: 25, sslMode: 'require', connectionLimit: 20, poolTimeoutSeconds: 15, connectTimeoutSeconds: 30 };
      });
      const health = new HealthService(
        { checkHealth } as any,
        { checkRedisHealth: async () => ({ configured: false, store: 'memory', status: 'skipped' }) } as any,
        { checkStorageHealth: async () => ({ provider: 'local', status: 'up', latencyMs: 1, encryption: 'local-filesystem' }) } as any,
        { checkHealth: async () => ({ engine: 'builtin-signature', required: false, status: 'skipped' }) } as any,
      );

      const [r1, r2, r3] = await Promise.all([
        health.getReadiness(),
        health.getReadiness(),
        health.getReadiness(),
      ]);
      expect(checkHealth).toHaveBeenCalledTimes(1);
      expect(r1.status === 'ready' && r2.status === 'ready' && r3.status === 'ready').toBe(true);
    });
  });

  describe('2. Production Alerting Delivery, Deduplication & Failure Safety', () => {
    it('delivers sanitized alerts with Bearer auth & Idempotency-Key and deduplicates repeats', async () => {
      vi.stubEnv('ALERT_WEBHOOK_URL', 'https://alerts.example.test/webhook');
      vi.stubEnv('ALERT_WEBHOOK_API_KEY', 'secret-webhook-token');
      vi.stubEnv('ALERT_DEDUP_WINDOW_SECONDS', '120');

      const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 202 });
      vi.stubGlobal('fetch', fetchMock);

      const alerting = new AlertingService();
      const first = await alerting.dispatchAlert({
        rule: 'DEPENDENCY_DOWN',
        severity: 'critical',
        title: 'Database connection lost',
        summary: 'Failed connecting to postgresql://dbadmin:supersecret@db.internal:5432/prod',
        fingerprint: 'dep_down:database',
        metadata: { databaseUrl: 'postgresql://dbadmin:supersecret@db.internal/prod', apiKey: 'raw-key' },
      });

      expect(first.delivered).toBe(true);
      expect(first.statusCode).toBe(202);
      expect(first.attempts).toBe(1);

      const sentBody = JSON.parse(fetchMock.mock.calls[0][1].body);
      expect(fetchMock.mock.calls[0][1].redirect).toBe('error');
      expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer secret-webhook-token');
      expect(sentBody.summary).not.toContain('supersecret');
      expect(sentBody.metadata.databaseUrl).toBe('[REDACTED]');
      expect(sentBody.metadata.apiKey).toBe('[REDACTED]');

      // Immediate duplicate within cooldown is suppressed
      const second = await alerting.dispatchAlert({
        rule: 'DEPENDENCY_DOWN',
        severity: 'critical',
        title: 'Database connection lost',
        summary: 'Still down',
        fingerprint: 'dep_down:database',
      });
      expect(second.deduped).toBe(true);
      expect(second.suppressedCount).toBe(1);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      await alerting.onModuleDestroy();
    });

    it('retries transient 5xx alert webhook failures and falls back safely without crashing', async () => {
      vi.stubEnv('ALERT_WEBHOOK_URL', 'https://alerts.example.test/webhook');
      vi.stubEnv('ALERT_MAX_RETRIES', '2');

      const fetchMock = vi.fn().mockResolvedValue({ ok: false, status: 503 });
      vi.stubGlobal('fetch', fetchMock);

      const alerting = new AlertingService();
      const res = await alerting.dispatchAlert({
        rule: 'BACKUP_VERIFICATION_FAILED',
        severity: 'critical',
        title: 'Backup failed',
        summary: 'Synthetic retry verification',
        bypassDedup: true,
      });

      expect(res.delivered).toBe(false);
      expect(res.attempts).toBe(3);
      expect(res.fallbackRecorded).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(3);
      await alerting.onModuleDestroy();
    });

    it('detects 401/403 and 429 spikes cleanly without alert flooding', async () => {
      vi.stubEnv('ALERT_WEBHOOK_URL', 'https://alerts.example.test/webhook');
      vi.stubEnv('ALERT_AUTH_DENIAL_THRESHOLD', '3');
      vi.stubEnv('ALERT_RATE_LIMIT_THRESHOLD', '2');
      const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });
      vi.stubGlobal('fetch', fetchMock);

      const alerting = new AlertingService();
      alerting.recordHttpStatus(401, { method: 'POST', route: '/auth/login', ip: '198.51.100.1' });
      alerting.recordHttpStatus(403, { method: 'GET', route: '/admin/users', ip: '198.51.100.1' });
      alerting.recordHttpStatus(401, { method: 'POST', route: '/auth/login', ip: '198.51.100.1' });
      alerting.recordHttpStatus(401, { method: 'POST', route: '/auth/login', ip: '198.51.100.1' });

      alerting.recordHttpStatus(429, { method: 'POST', route: '/auth/login', ip: '198.51.100.1' });
      alerting.recordHttpStatus(429, { method: 'POST', route: '/auth/login', ip: '198.51.100.1' });
      alerting.recordHttpStatus(429, { method: 'POST', route: '/auth/login', ip: '198.51.100.1' });

      await alerting.onModuleDestroy();
      const rules = fetchMock.mock.calls.map((c) => JSON.parse(c[1].body).rule);
      expect(rules).toContain('AUTH_ABUSE_SPIKE');
      expect(rules).toContain('RATE_LIMIT_SPIKE');
      // Dedup keeps each rule to 1 emission despite exceeding threshold twice.
      expect(rules.filter((r) => r === 'AUTH_ABUSE_SPIKE')).toHaveLength(1);
      expect(rules.filter((r) => r === 'RATE_LIMIT_SPIKE')).toHaveLength(1);
    });
  });

  describe('3. Configuration Validation, Backup Key Separation & Secret Redaction', () => {
    it('accepts hardened production configuration and rejects reused keys/buckets/URL credentials', () => {
      const env = validProdEnv();
      expect(() => validateProductionSecurity(env)).not.toThrow();

      const sharedKeyEnv = { ...env, BACKUP_ENCRYPTION_KEY: env.AUTH_ENCRYPTION_KEY };
      expect(() => validateProductionSecurity(sharedKeyEnv)).toThrow(/differ from AUTH_ENCRYPTION_KEY|independent/);

      const sharedBucketEnv = { ...env, BACKUP_S3_BUCKET: env.S3_BUCKET };
      expect(() => validateProductionSecurity(sharedBucketEnv)).toThrow(/independent destination bucket/);

      const urlCredEnv = { ...env, PASSWORD_RESET_DELIVERY_URL: 'https://user:pass@mail.docmatrix.example/reset' };
      expect(() => validateProductionSecurity(urlCredEnv)).toThrow(/URL credentials/);

      const badPoolEnv = { ...env, DB_CONNECTION_LIMIT: '0' };
      expect(() => validateProductionSecurity(badPoolEnv)).toThrow(/DB_CONNECTION_LIMIT|connection_limit/);

      const neonPoolerMissingPgBouncer = {
        ...env,
        DATABASE_URL: 'postgresql://app:pass@ep-cool-123-pooler.ap-south-1.aws.neon.tech/neondb?sslmode=require&connection_limit=20&pool_timeout=15',
      };
      expect(() => validateProductionSecurity(neonPoolerMissingPgBouncer)).toThrow(/pgbouncer=true/);

      const insecureRedisEnv = { ...env, REDIS_URL: 'redis://:redispass@redis.example.internal:6379' };
      expect(() => validateProductionSecurity(insecureRedisEnv)).toThrow(/rediss:\/\//);

      const missingEscrowEnv = { ...env, BACKUP_KEY_ESCROW_REF: '' };
      expect(() => validateProductionSecurity(missingEscrowEnv)).toThrow(/BACKUP_KEY_ESCROW_REF/);
    });

    it('scrubs URL credentials, JWTs, AWS keys, and array entries in metadata and exception logs', () => {
      const syntheticAwsKey = 'AKIA' + 'IOSFODNN7EXAMPLE';
      const scrubbed = sanitizeSecretString(
        `connect failed postgresql://neon_admin:SuperSecret99@ep-host.neon.tech/db Authorization: Bearer my-token ${syntheticAwsKey}`,
      );
      expect(scrubbed).not.toContain('SuperSecret99');
      expect(scrubbed).not.toContain('my-token');
      expect(scrubbed).not.toContain(syntheticAwsKey);

      const sanitized = sanitizeMetadataValue({
        tokens: ['raw-token-should-redact'],
        entries: ['Bearer abcdefgh123', { secretValue: 'topsecret', safeNote: 'ok' }],
      }) as any;
      expect(sanitized.tokens).toBe('[REDACTED]');
      expect(Array.isArray(sanitized.entries)).toBe(true);
      expect(sanitized.entries[0]).toBe('Bearer [REDACTED]');
      expect(sanitized.entries[1].secretValue).toBe('[REDACTED]');
      expect(sanitized.entries[1].safeNote).toBe('ok');

      const filter = new AllExceptionsFilter();
      const errSpy = vi.spyOn((filter as any).logger, 'error').mockImplementation(() => {});
      const mockHost: any = {
        switchToHttp: () => ({
          getRequest: () => ({ url: '/test', method: 'GET', ip: '127.0.0.1', headers: {} }),
          getResponse: () => ({ status: () => ({ json: () => {} }) }),
        }),
      };
      filter.catch(new Error('Failed rediss://:secretRedisPass@redis.internal:6379'), mockHost);
      const loggedText = JSON.stringify(errSpy.mock.calls);
      expect(loggedText).not.toContain('secretRedisPass');
    });

    it('reports complete secret-free infrastructure telemetry in inspectInfrastructureConfig', () => {
      const env = validProdEnv();
      const report = inspectInfrastructureConfig(env);
      expect(report.database.connectionLimit).toBe(20);
      expect(report.database.poolTimeoutSeconds).toBe(15);
      expect(report.backup.independentKeyCustody).toBe(true);
      expect(report.backup.independentBucket).toBe(true);
      expect(report.backup.independentCredentials).toBe(true);
      expect(JSON.stringify(report)).not.toContain(env.JWT_SECRET!);
      expect(JSON.stringify(report)).not.toContain(env.BACKUP_ENCRYPTION_KEY!);
      expect(JSON.stringify(report)).not.toContain('s3cr3t');
    });
  });

  describe('4. Fail-Closed Email & Storage Guards', () => {
    it('fails closed when production S3 endpoint has insecure HTTP or embedded credentials', async () => {
      vi.stubEnv('NODE_ENV', 'production');
      vi.stubEnv('S3_BUCKET', 'prod-bucket');
      vi.stubEnv('AWS_ENDPOINT_URL_S3', 'http://user:pass@storage.internal');
      const { S3StorageProvider } = await import('../storage/s3-storage.provider.js');
      expect(() => new S3StorageProvider()).toThrow(/URL credentials/);
    });

    it('rejects missing REDIS_URL in RateLimiterService production mode cleanly', async () => {
      vi.stubEnv('NODE_ENV', 'production');
      vi.stubEnv('RATE_LIMIT_STORE', 'redis');
      vi.stubEnv('REDIS_URL', '');
      const { RateLimiterService } = await import('../common/services/rate-limiter.service.js');
      expect(() => new RateLimiterService()).toThrow(/Production requires/);
    });

    it('keeps non-prod ServiceUnavailableException handling clear on email failure without throwing uncaught', async () => {
      vi.stubEnv('PASSWORD_RESET_DELIVERY_URL', 'https://user:pass@mail.example.test/reset');
      vi.stubEnv('PASSWORD_RESET_DELIVERY_KEY', 'key');
      vi.stubEnv('PUBLIC_APP_URL', 'https://app.example.test');
      const { PasswordRecoveryService } = await import('../auth/password-recovery.service.js');
      const svc = new PasswordRecoveryService({} as any);
      await expect(svc.request('a@example.test')).rejects.toBeInstanceOf(ServiceUnavailableException);
    });
  });

  describe('5. Redis Lockout Fail-Closed, RATE_LIMIT_FAIL_CLOSED, Metrics Auth, Exception Sanitization, and Offsite Backup Env', () => {
    it('fails closed in RedisRateLimitStore.get and RateLimiterService.isLoginLocked on Redis error/timeout, and recovers when Redis returns', async () => {
      vi.stubEnv('NODE_ENV', 'test');
      const store = new RedisRateLimitStore('redis://127.0.0.1:6379');
      // Prevent real socket loop during test
      (store as any).client = {
        status: 'ready',
        pipeline: vi.fn(() => ({
          get: vi.fn(),
          ttl: vi.fn(),
          exec: vi.fn().mockRejectedValue(new Error('rediss://:pass@redis.internal:6379 ETIMEDOUT')),
        })),
        quit: vi.fn(async () => 'OK'),
        disconnect: vi.fn(),
      };
      (store as any).connected = true;

      await expect(store.get('bf:acc:user@example.test')).rejects.toThrow(/ETIMEDOUT/);
      await expect(store.get('bf:acc:user@example.test')).rejects.not.toThrow(/pass/);

      const limiter = new RateLimiterService();
      limiter.setStore(store);
      try {
        await expect(limiter.isLoginLocked('203.0.113.10', 'user@example.test')).rejects.toBeInstanceOf(
          ServiceUnavailableException,
        );
        await expect(limiter.recordFailedLogin('203.0.113.10', 'user@example.test')).rejects.toBeInstanceOf(
          ServiceUnavailableException,
        );

        // Simulate Redis recovery
        (store as any).client.pipeline = vi.fn(() => ({
          get: vi.fn(),
          ttl: vi.fn(),
          exec: vi.fn().mockResolvedValue([
            [null, '5'],
            [null, 120],
          ]),
        }));
        const locked = await limiter.isLoginLocked('203.0.113.10', 'user@example.test');
        expect(locked.locked).toBe(true);
        expect(locked.retryAfterSeconds).toBe(120);
      } finally {
        await limiter.onModuleDestroy();
      }
    });

    it('enforces RATE_LIMIT_FAIL_CLOSED=true outside production and never disables fail-closed in production', async () => {
      const limiter = new RateLimiterService();
      (limiter as any).store = {
        name: 'redis',
        increment: vi.fn().mockRejectedValue(new Error('Connection is closed')),
        destroy: vi.fn(async () => {}),
      };
      try {
        vi.stubEnv('NODE_ENV', 'staging');
        vi.stubEnv('RATE_LIMIT_FAIL_CLOSED', 'true');
        await expect(limiter.consume('rl:auth:127.0.0.1', 5, 60)).rejects.toBeInstanceOf(
          ServiceUnavailableException,
        );

        vi.stubEnv('RATE_LIMIT_FAIL_CLOSED', 'false');
        const fallback = await limiter.consume('rl:auth:127.0.0.1', 5, 60);
        expect(fallback.allowed).toBe(true);

        // Production cannot be weakened via RATE_LIMIT_FAIL_CLOSED=false
        vi.stubEnv('NODE_ENV', 'production');
        vi.stubEnv('RATE_LIMIT_FAIL_CLOSED', 'false');
        await expect(limiter.consume('rl:auth:127.0.0.1', 5, 60)).rejects.toBeInstanceOf(
          ServiceUnavailableException,
        );
      } finally {
        await limiter.onModuleDestroy();
      }
    });

    it('restricts /health/metrics to authenticated platform admins via RolesGuard while keeping probes @Public', async () => {
      const { Reflector } = await import('@nestjs/core');
      const { RolesGuard } = await import('../common/guards/roles.guard.js');
      const reflector = new Reflector();
      const guard = new RolesGuard(reflector);
      const handler = Object.getOwnPropertyDescriptor(HealthController.prototype, 'getMetrics')?.value;

      const makeCtx = (user: any) =>
        ({
          getHandler: () => handler,
          getClass: () => HealthController,
          switchToHttp: () => ({
            getRequest: () => ({ user }),
          }),
        }) as any;

      expect(guard.canActivate(makeCtx(undefined))).toBe(false);
      expect(() => guard.canActivate(makeCtx({ id: 'u1', role: 'ORGANIZATION_ADMIN', isPlatformAdmin: false }))).toThrow(
        /Platform Administrator/,
      );
      expect(guard.canActivate(makeCtx({ id: 'pa1', role: 'PLATFORM_ADMIN', isPlatformAdmin: true }))).toBe(true);
    });

    it('sanitizes secret-like values in HttpException string and array messages without altering status codes', () => {
      const filter = new AllExceptionsFilter();
      const status = vi.fn().mockReturnThis();
      const json = vi.fn();
      const host: any = {
        switchToHttp: () => ({
          getResponse: () => ({ status, json }),
          getRequest: () => ({ method: 'GET', path: '/test', ip: '127.0.0.1' }),
        }),
      };

      const { BadRequestException } = require('@nestjs/common');
      const err = new BadRequestException([
        'Invalid DSN postgresql://admin:TopSecret123@db.internal:5432/prod',
        'Bearer secret-jwt-token-value',
      ]);
      filter.catch(err, host);

      expect(status).toHaveBeenCalledWith(400);
      const body = json.mock.calls[0][0];
      expect(JSON.stringify(body)).not.toContain('TopSecret123');
      expect(JSON.stringify(body)).not.toContain('secret-jwt-token-value');
      expect(body.message[0]).toContain('[REDACTED]');
    });

    it('requires BACKUP_* variables and rejects primary AWS_* / S3_BUCKET conflicts in verify-offsite-backup.mjs', async () => {
      const verifyScriptPath = '../../scripts/verify-offsite-backup.mjs';
      const { resolveOffsiteBackupConfig } = (await import(verifyScriptPath)) as {
        resolveOffsiteBackupConfig: (env: Record<string, string | undefined>) => {
          accessKeyId: string;
          secretAccessKey: string;
          bucket: string;
          endpoint?: string;
          region: string;
        };
      };

      expect(() =>
        resolveOffsiteBackupConfig({
          AWS_ACCESS_KEY_ID: 'primary-key',
          AWS_SECRET_ACCESS_KEY: 'primary-secret',
          S3_BUCKET: 'primary-bucket',
        }),
      ).toThrow(/BACKUP_AWS_ACCESS_KEY_ID/);

      expect(() =>
        resolveOffsiteBackupConfig({
          AWS_ACCESS_KEY_ID: 'shared-key',
          BACKUP_AWS_ACCESS_KEY_ID: 'shared-key',
          BACKUP_AWS_SECRET_ACCESS_KEY: 'backup-secret',
          BACKUP_S3_BUCKET: 'backup-bucket',
        }),
      ).toThrow(/distinct from primary AWS_ACCESS_KEY_ID/);

      expect(() =>
        resolveOffsiteBackupConfig({
          S3_BUCKET: 'shared-bucket',
          BACKUP_AWS_ACCESS_KEY_ID: 'backup-key',
          BACKUP_AWS_SECRET_ACCESS_KEY: 'backup-secret',
          BACKUP_S3_BUCKET: 'shared-bucket',
        }),
      ).toThrow(/distinct from primary S3_BUCKET/);

      const resolved = resolveOffsiteBackupConfig({
        AWS_ACCESS_KEY_ID: 'primary-key',
        S3_BUCKET: 'primary-bucket',
        BACKUP_AWS_ACCESS_KEY_ID: 'backup-key',
        BACKUP_AWS_SECRET_ACCESS_KEY: 'backup-secret',
        BACKUP_S3_BUCKET: 'backup-bucket',
        BACKUP_ENDPOINT_URL: 'https://backup-s3.example.internal',
        BACKUP_AWS_REGION: 'ap-south-1',
      });
      expect(resolved).toEqual({
        accessKeyId: 'backup-key',
        secretAccessKey: 'backup-secret',
        bucket: 'backup-bucket',
        endpoint: 'https://backup-s3.example.internal',
        region: 'ap-south-1',
      });
    });
  });
});
