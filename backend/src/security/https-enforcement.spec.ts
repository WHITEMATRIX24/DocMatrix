import 'reflect-metadata';
import express from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { randomBytes } from 'node:crypto';
import {
  createProductionHttpsMiddleware,
  formatHstsHeader,
  resolveHstsOptions,
  resolveTrustProxySetting,
} from '../common/config/https-enforcement.config.js';
import { getAllowedOrigins } from '../common/config/cors.config.js';
import { getRefreshCookieOptions } from '../common/config/jwt.config.js';
import { validateProductionSecurity } from '../common/config/production-security.config.js';

function createTestServer(env: NodeJS.ProcessEnv) {
  const app = express();
  app.set('trust proxy', resolveTrustProxySetting(env.TRUSTED_PROXIES, env.NODE_ENV));
  app.use(createProductionHttpsMiddleware(env));

  const hsts = resolveHstsOptions(env);
  if (hsts) {
    const header = formatHstsHeader(hsts);
    app.use((req, res, next) => {
      if (req.secure) res.setHeader('Strict-Transport-Security', header);
      next();
    });
  }

  app.get('/health/live', (_req, res) => res.json({ status: 'ok' }));
  app.get('/patients', (_req, res) => res.json([{ id: 'synthetic-patient' }]));
  app.post('/auth/login', (_req, res) => res.json({ ok: true }));
  return app;
}

function minimalProdEnv(overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  return {
    NODE_ENV: 'production',
    DATABASE_URL: 'postgresql://appuser:s3cr3t@db.example.internal:5432/docmatrix?sslmode=require&connection_limit=20&pool_timeout=15',
    JWT_SECRET: randomBytes(32).toString('hex'),
    AUTH_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
    REDIS_URL: 'rediss://:redispass@redis.example.internal:6379',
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
    CLAMAV_HOST: 'clamav.example.internal',
    ...overrides,
  };
}

afterEach(() => vi.unstubAllEnvs());

describe('Production HTTPS, Reverse Proxy, HSTS, and Cookie Enforcement', () => {
  it('redirects production GET requests over HTTP to canonical HTTPS without emitting HSTS on HTTP', async () => {
    const app = createTestServer({
      NODE_ENV: 'production',
      TRUSTED_PROXIES: 'loopback',
      PUBLIC_API_URL: 'https://api.docmatrix.example',
    });

    const res = await request(app)
      .get('/patients?page=2')
      .set('Host', 'attacker.invalid')
      .set('X-Forwarded-Proto', 'http');

    expect(res.status).toBe(308);
    expect(res.headers.location).toBe('https://api.docmatrix.example/patients?page=2');
    expect(res.headers['strict-transport-security']).toBeUndefined();
  });

  it('rejects production state-changing HTTP requests with 426 Upgrade Required', async () => {
    const app = createTestServer({
      NODE_ENV: 'production',
      TRUSTED_PROXIES: 'loopback',
      PUBLIC_API_URL: 'https://api.docmatrix.example',
    });

    const res = await request(app)
      .post('/auth/login')
      .set('X-Forwarded-Proto', 'http')
      .send({ email: 'a@example.test', password: 'test' });

    expect(res.status).toBe(426);
    expect(res.headers.upgrade).toContain('TLS');
  });

  it('ignores spoofed X-Forwarded-Proto: https headers when TRUSTED_PROXIES is unset (production default)', async () => {
    const app = createTestServer({
      NODE_ENV: 'production',
      PUBLIC_API_URL: 'https://api.docmatrix.example',
    });

    const res = await request(app)
      .get('/patients')
      .set('X-Forwarded-Proto', 'https');

    expect(res.status).toBe(308);
    expect(res.headers.location).toBe('https://api.docmatrix.example/patients');
  });

  it('allows HTTPS requests from a trusted reverse proxy and sets Strict-Transport-Security', async () => {
    const app = createTestServer({
      NODE_ENV: 'production',
      TRUSTED_PROXIES: 'loopback',
      PUBLIC_API_URL: 'https://api.docmatrix.example',
    });

    const res = await request(app)
      .get('/patients')
      .set('X-Forwarded-Proto', 'https');

    expect(res.status).toBe(200);
    expect(res.headers['strict-transport-security']).toBe('max-age=31536000; includeSubDomains');
  });

  it('keeps direct container loopback health probes working without forcing external HTTP health exposure', async () => {
    const app = createTestServer({
      NODE_ENV: 'production',
      TRUSTED_PROXIES: 'loopback',
      PUBLIC_API_URL: 'https://api.docmatrix.example',
    });

    const directProbe = await request(app).get('/health/live');
    expect(directProbe.status).toBe(200);
    expect(directProbe.headers['strict-transport-security']).toBeUndefined();

    const proxiedHttpProbe = await request(app)
      .get('/health/live')
      .set('X-Forwarded-Proto', 'http');
    expect(proxiedHttpProbe.status).toBe(308);
  });

  it('rejects untrusted or malformed Host headers on HTTP requests when PUBLIC_API_URL is unset', async () => {
    const app = createTestServer({
      NODE_ENV: 'production',
      TRUSTED_PROXIES: 'loopback',
      ALLOWED_API_HOSTS: 'api.docmatrix.example',
    });

    const res = await request(app)
      .get('/patients')
      .set('Host', 'evil.attacker.example')
      .set('X-Forwarded-Proto', 'http');

    expect(res.status).toBe(400);
  });

  it('preserves normal HTTP functionality in development and staging without forcing HTTPS redirects or HSTS', async () => {
    for (const nodeEnv of ['development', 'staging']) {
      const app = createTestServer({ NODE_ENV: nodeEnv });
      const getRes = await request(app).get('/patients');
      const postRes = await request(app).post('/auth/login').send({});
      expect(getRes.status).toBe(200);
      expect(postRes.status).toBe(200);
      expect(getRes.headers['strict-transport-security']).toBeUndefined();
    }
  });

  it('normalizes trusted proxy settings cleanly and never returns wildcard true', () => {
    expect(resolveTrustProxySetting(undefined, 'production')).toBe(false);
    expect(resolveTrustProxySetting('true', 'production')).toBe('loopback');
    expect(resolveTrustProxySetting('loopback, 10.0.0.0/8', 'production')).toEqual(['loopback', '10.0.0.0/8']);
    expect(resolveTrustProxySetting('2', 'production')).toBe(2);
  });

  it('enforces HttpOnly and Secure refresh cookies in production and keeps dev cookies functional', () => {
    expect(getRefreshCookieOptions('production', {})).toMatchObject({
      httpOnly: true,
      secure: true,
      sameSite: 'none',
      path: '/auth',
    });
    expect(getRefreshCookieOptions('production', { COOKIE_SAME_SITE: 'lax' })).toMatchObject({
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
    });
    expect(getRefreshCookieOptions('development', {})).toMatchObject({
      httpOnly: true,
      secure: false,
      sameSite: 'lax',
    });
  });

  it('filters insecure HTTP CORS origins in production and rejects disabled TLS validation or HTTP PUBLIC_API_URL', () => {
    expect(
      getAllowedOrigins('http://insecure.example, https://app.docmatrix.example', 'production'),
    ).toEqual(['https://app.docmatrix.example']);

    expect(() =>
      validateProductionSecurity(minimalProdEnv({ NODE_TLS_REJECT_UNAUTHORIZED: '0' })),
    ).toThrow(/NODE_TLS_REJECT_UNAUTHORIZED/);

    expect(() =>
      validateProductionSecurity(minimalProdEnv({ ENFORCE_HTTPS: 'false' })),
    ).toThrow(/ENFORCE_HTTPS/);

    expect(() =>
      validateProductionSecurity(minimalProdEnv({ PUBLIC_API_URL: 'http://api.docmatrix.example' })),
    ).toThrow(/PUBLIC_API_URL/);
  });
});
