import { describe, expect, it } from 'vitest';
import { isSensitivePath, scanText } from '../scripts/check-secrets.mjs';

describe('Automated credential scanner (check-secrets.mjs)', () => {
  it('blocks non-example environment, private key, and credential files', () => {
    expect(isSensitivePath('.env')).toBe(true);
    expect(isSensitivePath('backend/.env')).toBe(true);
    expect(isSensitivePath('backend/.env.development')).toBe(true);
    expect(isSensitivePath('backend/.env.staging')).toBe(true);
    expect(isSensitivePath('backend/.env.production')).toBe(true);
    expect(isSensitivePath('backend/.env.production.local')).toBe(true);
    expect(isSensitivePath('certs/server.key')).toBe(true);
    expect(isSensitivePath('certs/tls.pem')).toBe(true);
    expect(isSensitivePath('backup.sql.enc')).toBe(true);
    expect(isSensitivePath('.env.example')).toBe(false);
    expect(isSensitivePath('backend/.env.example')).toBe(false);
    expect(isSensitivePath('.env.development.example')).toBe(false);
    expect(isSensitivePath('backend/.env.development.example')).toBe(false);
    expect(isSensitivePath('backend/.env.staging.example')).toBe(false);
    expect(isSensitivePath('backend/.env.production.example')).toBe(false);
  });

  it('flags exposed credential patterns without printing secret values in findings', () => {
    const fakeKeyHeader = '-----BEGIN RSA PRIVATE ' + 'KEY-----';
    const fakeNeonPassValue = ['P4ssW0rd', 'Value'].join('_');
    const fakeNeonUrl =
      'postgresql://' + `role_prod:${fakeNeonPassValue}@` + 'ep-prod-123.aws.neon.tech/neondb';
    const fakeNeonPass = 'npg_' + 'AbCdEf123456';
    const fakeAws = 'AKIA' + 'IOSFODNN7REAL990';
    const fakeGh = 'ghp_' + '1234567890abcdefghij1234';
    const fakeJwtAssign = 'JWT_SECRET=' + 'a1b2c3d4'.repeat(8);

    const sample = [
      fakeKeyHeader,
      `DATABASE_URL="${fakeNeonUrl}"`,
      `PW=${fakeNeonPass}`,
      `AWS_ACCESS_KEY_ID=${fakeAws}`,
      `TOKEN=${fakeGh}`,
      fakeJwtAssign,
    ].join('\n');

    const findings = scanText('src/accidental-leak.ts', sample);
    expect(findings).toHaveLength(6);
    const joined = findings.join('\n');
    expect(joined).toContain('[PRIVATE_KEY]');
    expect(joined).toContain('[CREDENTIAL_URL:ep-prod-123.aws.neon.tech]');
    expect(joined).toContain('[NEON_PASSWORD]');
    expect(joined).toContain('[AWS_ACCESS_KEY]');
    expect(joined).toContain('[GITHUB_TOKEN]');
    expect(joined).toContain('[SECRET_ASSIGNMENT]');
    // Output must never expose the secret value itself
    expect(joined).not.toContain('P4ssW0rd_Value');
    expect(joined).not.toContain(fakeNeonPass);
    expect(joined).not.toContain(fakeAws);
    expect(joined).not.toContain(fakeGh);
    expect(joined).not.toContain('a1b2c3d4');
  });

  it('allows documented placeholder templates and local test fixtures', () => {
    const templateSample = [
      'DATABASE_URL="postgresql://username:password@host/database?sslmode=require"',
      'JWT_SECRET="replace-with-a-generated-jwt-secret"',
    ].join('\n');
    expect(scanText('backend/.env.example', templateSample)).toEqual([]);
    expect(
      scanText(
        'backend/.env.production.example',
        'DATABASE_URL="postgresql://docmatrix_prod:replace-with-prod-password@db-prod.example.internal:5432/docmatrix_prod?sslmode=require"',
      ),
    ).toEqual([]);
    const leakedExampleUrl =
      'DATABASE_URL="postgresql://' +
      'role_prod:LeakedRealValue123@' +
      'ep-prod-123.aws.neon.tech/docmatrix_prod?sslmode=require"';
    expect(
      scanText(
        'backend/.env.production.example',
        leakedExampleUrl,
      ),
    ).toHaveLength(1);

    const ciSample = 'DATABASE_URL=postgresql://build:build@127.0.0.1:5432/build';
    expect(scanText('.github/workflows/security.yml', ciSample)).toEqual([]);
  });
});
