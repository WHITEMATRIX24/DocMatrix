import { randomBytes } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { inspectCloudLeastPrivilege } from '../common/config/cloud-privilege.config.js';
import { validateProductionSecurity } from '../common/config/production-security.config.js';
import { S3StorageProvider } from '../storage/s3-storage.provider.js';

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
});

describe('Cloud, Storage, and Service Account Least Privilege', () => {
  it('accepts properly separated service identities, buckets, and API credentials in production', () => {
    const env = prodEnv();
    const report = inspectCloudLeastPrivilege(env, 'production');
    expect(report.valid).toBe(true);
    expect(report.separateServiceAccounts).toBe(true);
    expect(report.separateBuckets).toBe(true);
    expect(report.environmentScopedBuckets).toBe(true);
    expect(report.secretCustodySeparated).toBe(true);
    expect(report.noPublicBucketOverride).toBe(true);
    expect(() => validateProductionSecurity(env)).not.toThrow();
  });

  it('rejects shared primary and backup IAM secrets or cross-environment IAM keys', () => {
    expect(() =>
      validateProductionSecurity(
        prodEnv({ BACKUP_AWS_SECRET_ACCESS_KEY: 'primary-secret-value' }),
      ),
    ).toThrow(/BACKUP_AWS_SECRET_ACCESS_KEY must not reuse AWS_SECRET_ACCESS_KEY/);

    const devCrossKey = inspectCloudLeastPrivilege(
      prodEnv({ DEV_AWS_ACCESS_KEY_ID: 'AKIAPRIMRARYIDENTITY' }),
      'production',
    );
    expect(devCrossKey.valid).toBe(false);
    expect(devCrossKey.separateServiceAccounts).toBe(false);

    const nonProdUsingProdKey = inspectCloudLeastPrivilege(
      {
        NODE_ENV: 'development',
        PRODUCTION_AWS_ACCESS_KEY_ID: 'AKIAPRODRUNTIME0001',
        AWS_ACCESS_KEY_ID: 'AKIAPRODRUNTIME0001',
      },
      'development',
    );
    expect(nonProdUsingProdKey.valid).toBe(false);
    expect(nonProdUsingProdKey.issues.join(' ')).toContain('PRODUCTION_AWS_ACCESS_KEY_ID');
  });

  it('blocks environment-mismatched S3 buckets and generic default bucket names', () => {
    expect(() =>
      validateProductionSecurity(prodEnv({ S3_BUCKET: 'uploads' })),
    ).toThrow(/generic default "uploads"/);

    expect(() =>
      validateProductionSecurity(prodEnv({ S3_BUCKET: 'docmatrix-dev-docs' })),
    ).toThrow(/non-production environment identifier/);

    expect(() =>
      validateProductionSecurity(prodEnv({ BACKUP_S3_BUCKET: 'docmatrix-staging-backups' })),
    ).toThrow(/non-production environment identifier/);

    const devProdBucket = inspectCloudLeastPrivilege(
      {
        NODE_ENV: 'development',
        S3_BUCKET: 'docmatrix-prod-docs',
      },
      'development',
    );
    expect(devProdBucket.valid).toBe(false);
    expect(devProdBucket.environmentScopedBuckets).toBe(false);
  });

  it('rejects reused service secrets across email, audit, alerting, and auth boundaries without printing values', () => {
    const sharedSecretEnv = prodEnv({ AUDIT_LOG_API_KEY: 'reset-api-key' });
    try {
      validateProductionSecurity(sharedSecretEnv);
      expect.unreachable('Expected shared service credential rejection');
    } catch (err) {
      const msg = (err as Error).message;
      expect(msg).toContain('PASSWORD_RESET_DELIVERY_KEY and AUDIT_LOG_API_KEY');
      expect(msg).not.toContain('reset-api-key');
    }

    const baseProd = prodEnv();
    expect(() =>
      validateProductionSecurity({
        ...baseProd,
        ALERT_WEBHOOK_API_KEY: baseProd.JWT_SECRET,
      }),
    ).toThrow(/JWT_SECRET/);
  });

  it('blocks public bucket/ACL overrides in config and S3StorageProvider startup', () => {
    expect(() =>
      validateProductionSecurity(prodEnv({ S3_PUBLIC_READ: 'true' })),
    ).toThrow(/Public S3 bucket\/object ACL flags/);

    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('S3_BUCKET', 'docmatrix-prod-docs');
    vi.stubEnv('S3_PUBLIC_READ', 'true');
    expect(() => new S3StorageProvider()).toThrow(/S3 storage least-privilege/);

    vi.stubEnv('S3_PUBLIC_READ', 'false');
    vi.stubEnv('S3_BUCKET', 'uploads');
    expect(() => new S3StorageProvider()).toThrow(/generic default "uploads"/);
  });
});
