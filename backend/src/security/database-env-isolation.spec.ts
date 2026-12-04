import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import {
  assertDatabaseEnvironmentIsolation,
  inspectDatabaseIsolation,
  loadEnvironmentFiles,
  parseDotEnvContent,
  resolveRuntimeEnvironment,
} from '../common/config/database-env.config.js';
import { validateProductionSecurity } from '../common/config/production-security.config.js';

function prodEnv(overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  return {
    NODE_ENV: 'production',
    APP_ENV: 'production',
    DATABASE_ENV: 'production',
    DATABASE_URL:
      'postgresql://docmatrix_prod:prod-pass-value@db-prod.example.internal:5432/docmatrix_prod?sslmode=require&connection_limit=20&pool_timeout=15',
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

const tempDirs: string[] = [];
function makeEnvDir(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'docmatrix-env-test-'));
  tempDirs.push(dir);
  for (const [name, body] of Object.entries(files)) {
    writeFileSync(join(dir, name), body, 'utf8');
  }
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('Database & Credential Environment Separation', () => {
  it('resolves NODE_ENV and rejects APP_ENV conflicts or ambiguous aliases', () => {
    expect(resolveRuntimeEnvironment({})).toBe('development');
    expect(resolveRuntimeEnvironment({ NODE_ENV: 'staging', APP_ENV: 'staging' })).toBe('staging');
    expect(() =>
      resolveRuntimeEnvironment({ NODE_ENV: 'production', APP_ENV: 'development' }),
    ).toThrow(/APP_ENV="development" does not match NODE_ENV="production"/);
    expect(() => resolveRuntimeEnvironment({ NODE_ENV: 'prod' })).toThrow(/Invalid NODE_ENV/);
  });

  it('parses dotenv files safely without mutating caller env values', () => {
    const parsed = parseDotEnvContent(`
      # comment
      export DATABASE_ENV="development"
      PLAIN_KEY=hello-world # inline comment
      SINGLE_Q='kept#literal'
    `);
    expect(parsed.DATABASE_ENV).toBe('development');
    expect(parsed.PLAIN_KEY).toBe('hello-world');
    expect(parsed.SINGLE_Q).toBe('kept#literal');
  });

  it('never loads .env* files in production or test mode', () => {
    const dir = makeEnvDir({
      '.env': 'JWT_SECRET=from-dot-env\nDATABASE_ENV=development\n',
      '.env.development': 'DATABASE_URL=postgresql://dev:pw@localhost:5432/docmatrix_dev\n',
      '.env.production': 'JWT_SECRET=from-dot-env-production\n',
    });

    const prodRuntime: Record<string, string | undefined> = { NODE_ENV: 'production' };
    const prodRes = loadEnvironmentFiles(prodRuntime, { cwd: dir });
    expect(prodRes.envFilesLoaded).toEqual([]);
    expect(prodRes.skippedEnvFiles).toHaveLength(3);
    expect(prodRuntime.JWT_SECRET).toBeUndefined();

    const testRuntime: Record<string, string | undefined> = { NODE_ENV: 'test' };
    const testRes = loadEnvironmentFiles(testRuntime, { cwd: dir });
    expect(testRes.envFilesLoaded).toEqual([]);
    expect(testRuntime.JWT_SECRET).toBeUndefined();
  });

  it('loads environment-specific files in precedence order and refuses cross-env tagged .env files', () => {
    const devDir = makeEnvDir({
      '.env': 'DATABASE_ENV=development\nDATABASE_URL=postgresql://fallback:pw@localhost:5432/fallback_dev\nDEV_EXTRA=from-dot-env\n',
      '.env.development': 'DATABASE_ENV=development\nDATABASE_URL=postgresql://dev:pw@localhost:5432/docmatrix_dev\n',
      '.env.development.local': 'OVERRIDE_ONLY=from-local\n',
      '.env.production': 'DATABASE_ENV=production\nSECRET_PROD=do-not-load\n',
    });

    const runtime: Record<string, string | undefined> = {
      NODE_ENV: 'development',
      CALLER_VAR: 'from-process',
    };
    const loaded = loadEnvironmentFiles(runtime, { cwd: devDir });
    expect(loaded.envFilesLoaded.some((p) => p.endsWith('.env.development'))).toBe(true);
    expect(runtime.OVERRIDE_ONLY).toBe('from-local');
    expect(runtime.DATABASE_URL).toBe('postgresql://dev:pw@localhost:5432/docmatrix_dev');
    expect(runtime.DEV_EXTRA).toBe('from-dot-env');
    expect(runtime.CALLER_VAR).toBe('from-process');
    expect(runtime.SECRET_PROD).toBeUndefined();

    const leakedTagDir = makeEnvDir({
      '.env': 'DATABASE_ENV=production\nDATABASE_URL=postgresql://p:pw@db.internal:5432/docmatrix_prod\n',
    });
    expect(() =>
      loadEnvironmentFiles({ NODE_ENV: 'development' }, { cwd: leakedTagDir }),
    ).toThrow(/declares DATABASE_ENV="production"/);
  });

  it('rejects dev/staging/test databases, loopback hosts, and host collisions in production', () => {
    expect(() => validateProductionSecurity(prodEnv())).not.toThrow();

    expect(() =>
      validateProductionSecurity(
        prodEnv({
          DATABASE_URL:
            'postgresql://docmatrix_prod:secret@localhost:5432/docmatrix?sslmode=require&connection_limit=20&pool_timeout=15',
        }),
      ),
    ).toThrow(/local\/development host/);

    expect(() =>
      validateProductionSecurity(
        prodEnv({
          DATABASE_URL:
            'postgresql://docmatrix_prod:VerySecretPw99@db-prod.example.internal:5432/docmatrix_dev?sslmode=require&connection_limit=20&pool_timeout=15',
        }),
      ),
    ).toThrow(/non-production environment identifier/);

    try {
      assertDatabaseEnvironmentIsolation(
        prodEnv({
          DATABASE_URL:
            'postgresql://dev_secret_role:SuperSecretPass99@db-prod.example.internal:5432/docmatrix?sslmode=require',
        }),
      );
      expect.unreachable('Expected non-prod credential role rejection');
    } catch (err) {
      const msg = (err as Error).message;
      expect(msg).toContain('non-production environment identifier');
      // Never print credential role or password in isolation errors
      expect(msg).not.toContain('SuperSecretPass99');
      expect(msg).not.toContain('dev_secret_role');
    }

    expect(() =>
      validateProductionSecurity(
        prodEnv({
          DATABASE_ENV: 'staging',
        }),
      ),
    ).toThrow(/DATABASE_ENV="staging" cannot be used in "production"/);

    expect(() =>
      validateProductionSecurity(
        prodEnv({
          DEV_DATABASE_URL:
            'postgresql://other:pw@db-prod.example.internal:5432/docmatrix_prod',
        }),
      ),
    ).toThrow(/same database target as DEV_DATABASE_URL/);

    expect(() =>
      validateProductionSecurity(
        prodEnv({
          DATABASE_ALLOWED_HOSTS: 'only-approved-prod.example.internal',
        }),
      ),
    ).toThrow(/not listed in DATABASE_ALLOWED_HOSTS/);
  });

  it('prevents development, staging, and test from connecting to production or unexpected DBs', () => {
    expect(() =>
      assertDatabaseEnvironmentIsolation({
        NODE_ENV: 'development',
        DATABASE_ENV: 'development',
        DATABASE_URL: 'postgresql://docmatrix_dev:pw@localhost:5432/docmatrix_dev',
      }),
    ).not.toThrow();

    expect(() =>
      assertDatabaseEnvironmentIsolation({
        NODE_ENV: 'development',
        DATABASE_URL: 'postgresql://docmatrix_prod:pw@db-prod.example.internal:5432/docmatrix_prod',
      }),
    ).toThrow(/indicates production/);

    expect(() =>
      assertDatabaseEnvironmentIsolation({
        NODE_ENV: 'development',
        PRODUCTION_DATABASE_HOST: 'shared-host.example.internal',
        DATABASE_URL: 'postgresql://app:pw@shared-host.example.internal:5432/docmatrix',
      }),
    ).toThrow(/explicitly forbidden in "development"/);

    expect(() =>
      assertDatabaseEnvironmentIsolation({
        NODE_ENV: 'development',
        REQUIRE_LOCAL_DEV_DB: 'true',
        DATABASE_ENV: 'development',
        DATABASE_URL: 'postgresql://dev:pw@dev-branch.example.internal:5432/docmatrix_dev',
      }),
    ).toThrow(/REQUIRE_LOCAL_DEV_DB=true/);

    const remoteDevWarning = inspectDatabaseIsolation({
      NODE_ENV: 'development',
      DATABASE_URL: 'postgresql://user:pw@remote-branch.example.internal:5432/docmatrix_dev',
    });
    expect(remoteDevWarning.valid).toBe(true);
    expect(remoteDevWarning.warnings[0]).toContain('without explicit DATABASE_ENV=development');
    expect(remoteDevWarning.warnings[0]).not.toContain('pw');

    expect(() =>
      assertDatabaseEnvironmentIsolation({
        NODE_ENV: 'test',
        DATABASE_URL: 'postgresql://app:pw@remote-host.example.internal:5432/testdb',
      }),
    ).toThrow(/refuses non-local database host/);

    expect(() =>
      assertDatabaseEnvironmentIsolation({
        NODE_ENV: 'staging',
        DATABASE_ENV: 'staging',
        DATABASE_URL: 'postgresql://batch_security:pw@127.0.0.1:55445/postgres?schema=public',
      }),
    ).not.toThrow();
  });
});
