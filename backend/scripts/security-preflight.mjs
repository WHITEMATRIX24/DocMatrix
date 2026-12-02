// Read-only production release-gate preflight check.
// Never prints credentials, clinical records, tokens, or credential-bearing URLs.
import {
  GetBucketEncryptionCommand,
  GetBucketVersioningCommand,
  GetPublicAccessBlockCommand,
  HeadBucketCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { PrismaClient } from '@prisma/client';
import { Redis } from 'ioredis';
import * as net from 'node:net';
import {
  safeEndpoint,
  sanitizeSecretText,
  sendRecoveryAlert,
  validateBackupKey,
} from './backup-lib.mjs';

const args = process.argv.slice(2);
const verifyAlert = args.includes('--verify-alert');
const apiUrlArg = args.find((a) => a.startsWith('--api-url='))?.slice('--api-url='.length) || process.env.API_BASE_URL;

const required = [
  'DATABASE_URL',
  'JWT_SECRET',
  'AUTH_ENCRYPTION_KEY',
  'REDIS_URL',
  'S3_BUCKET',
  'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY',
  'PUBLIC_APP_URL',
  'PASSWORD_RESET_DELIVERY_URL',
  'PASSWORD_RESET_DELIVERY_KEY',
  'AUDIT_LOG_WEBHOOK_URL',
  'AUDIT_LOG_API_KEY',
  'CLAMAV_HOST',
];
const checks = required.map((key) => ({ check: `env:${key}`, passed: Boolean(process.env[key]?.trim()) }));

// 1. Validate URLs & production invariants without exposing URL secrets
for (const key of ['PUBLIC_APP_URL', 'PASSWORD_RESET_DELIVERY_URL', 'AUDIT_LOG_WEBHOOK_URL', 'ACCOUNT_EMAIL_DELIVERY_URL', 'ALERT_WEBHOOK_URL']) {
  const raw = process.env[key]?.trim();
  if (!raw) continue;
  try {
    const parsed = new URL(raw);
    const ok = parsed.protocol === 'https:' && !parsed.username && !parsed.password;
    checks.push({ check: `${key} HTTPS without credentials`, passed: ok, detail: safeEndpoint(raw) });
  } catch {
    checks.push({ check: `${key} HTTPS without credentials`, passed: false });
  }
}

// 2. Database connectivity + TLS + pool limits check (SELECT 1 read-only)
if (process.env.DATABASE_URL?.trim()) {
  try {
    const dbUrl = new URL(process.env.DATABASE_URL.trim());
    const sslMode = dbUrl.searchParams.get('sslmode') || '';
    checks.push({
      check: 'database TLS sslmode',
      passed: ['require', 'verify-ca', 'verify-full'].includes(sslMode),
      detail: sslMode || 'unset',
    });
    const connLimit = dbUrl.searchParams.get('connection_limit') || process.env.DB_CONNECTION_LIMIT;
    checks.push({
      check: 'database connection_limit configured',
      passed: Boolean(connLimit && Number(connLimit) > 0),
      detail: connLimit || 'default',
    });
  } catch {
    checks.push({ check: 'database URL valid', passed: false });
  }

  const db = new PrismaClient();
  try {
    await db.$queryRaw`SELECT 1`;
    checks.push({ check: 'database connectivity (SELECT 1)', passed: true });

    try {
      const dbUrl = new URL(process.env.DATABASE_URL.trim());
      if (dbUrl.hostname.toLowerCase().includes('-pooler.')) {
        checks.push({
          check: 'neon pooler pgbouncer=true parameter',
          passed: dbUrl.searchParams.get('pgbouncer') === 'true',
        });
      }
      const roleRows = await db.$queryRaw`
        SELECT current_user AS "role", r.rolsuper AS "isSuper", r.rolbypassrls AS "bypassRls"
        FROM pg_roles r WHERE r.rolname = current_user
      `;
      const roleInfo = Array.isArray(roleRows) ? roleRows[0] : null;
      if (roleInfo) {
        const isRemoteDb = !['127.0.0.1', 'localhost', '::1'].includes(dbUrl.hostname);
        const leastPrivOk = !isRemoteDb || (!roleInfo.isSuper && !roleInfo.bypassRls);
        checks.push({
          check: 'database least-privilege role (non-superuser, non-bypassrls)',
          passed: leastPrivOk,
          detail: `isSuper=${Boolean(roleInfo.isSuper)}, bypassRls=${Boolean(roleInfo.bypassRls)}`,
        });
      }
    } catch {
      checks.push({ check: 'database role privilege inspection', passed: false });
    }
  } catch (err) {
    checks.push({
      check: 'database connectivity (SELECT 1)',
      passed: false,
      detail: sanitizeSecretText(err?.code || err?.message || 'failed'),
    });
  } finally {
    await db.$disconnect().catch(() => {});
  }
}

// 3. Redis connectivity check (PING)
if (process.env.REDIS_URL?.trim()) {
  checks.push({
    check: 'RATE_LIMIT_STORE=redis',
    passed: process.env.RATE_LIMIT_STORE?.toLowerCase() === 'redis',
  });
  let redis;
  try {
    redis = new Redis(process.env.REDIS_URL.trim(), {
      connectTimeout: 4000,
      maxRetriesPerRequest: 1,
      lazyConnect: true,
    });
    await redis.connect();
    const pong = await redis.ping();
    checks.push({ check: 'redis PING connectivity', passed: pong === 'PONG' });
  } catch (err) {
    checks.push({
      check: 'redis PING connectivity',
      passed: false,
      detail: sanitizeSecretText(err?.message || 'Redis unreachable'),
    });
  } finally {
    await redis?.quit().catch(() => redis?.disconnect());
  }
}

// 4. ClamAV daemon live PING (zPING\0)
if (process.env.CLAMAV_HOST?.trim()) {
  const host = process.env.CLAMAV_HOST.trim();
  const port = Number(process.env.CLAMAV_PORT || 3310);
  const clamOk = await new Promise((done) => {
    const sock = new net.Socket();
    let buf = '';
    const finish = (ok) => {
      clearTimeout(timer);
      sock.destroy();
      done(ok);
    };
    const timer = setTimeout(() => finish(false), 3000);
    sock.on('error', () => finish(false));
    sock.on('timeout', () => finish(false));
    sock.on('data', (d) => {
      buf += d.toString('utf8');
      if (buf.includes('PONG')) finish(true);
    });
    sock.on('connect', () => sock.write('zPING\0'));
    try {
      sock.connect(port, host);
    } catch {
      finish(false);
    }
  });
  checks.push({ check: 'clamav PING connectivity', passed: clamOk });
}

// 5. Frontend HTTPS & Security Headers check
if (process.env.PUBLIC_APP_URL?.trim()) {
  try {
    const response = await fetch(process.env.PUBLIC_APP_URL, { signal: AbortSignal.timeout(10000), redirect: 'error' });
    for (const header of ['content-security-policy', 'x-content-type-options', 'strict-transport-security', 'referrer-policy']) {
      checks.push({ check: `frontend header ${header}`, passed: Boolean(response.headers.get(header)) });
    }
    checks.push({ check: 'frontend HTTPS', passed: new URL(process.env.PUBLIC_APP_URL).protocol === 'https:' });
  } catch {
    checks.push({ check: 'frontend reachable without redirect', passed: false });
  }
}

// 6. Primary S3 connectivity, encryption, public access block & versioning
if (process.env.S3_BUCKET && process.env.AWS_ACCESS_KEY_ID) {
  const client = new S3Client({
    endpoint: process.env.AWS_ENDPOINT_URL_S3 || undefined,
    region: process.env.AWS_REGION || 'ap-southeast-1',
    credentials: {
      accessKeyId: process.env.AWS_ACCESS_KEY_ID,
      secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY || '',
    },
    forcePathStyle: true,
  });
  try {
    await client.send(new HeadBucketCommand({ Bucket: process.env.S3_BUCKET }));
    checks.push({ check: 's3 bucket reachable (HeadBucket)', passed: true });
    const encryption = await client.send(new GetBucketEncryptionCommand({ Bucket: process.env.S3_BUCKET }));
    checks.push({ check: 's3 bucket default encryption', passed: Boolean(encryption.ServerSideEncryptionConfiguration?.Rules?.length) });
    const access = await client.send(new GetPublicAccessBlockCommand({ Bucket: process.env.S3_BUCKET }));
    const pubVals = Object.values(access.PublicAccessBlockConfiguration || {});
    checks.push({ check: 's3 bucket public access blocked', passed: pubVals.length === 4 && pubVals.every(Boolean) });
    const versioning = await client.send(new GetBucketVersioningCommand({ Bucket: process.env.S3_BUCKET }));
    checks.push({ check: 's3 bucket versioning', passed: versioning.Status === 'Enabled' });
  } catch (err) {
    checks.push({ check: 's3 bucket controls accessible and verified', passed: false, detail: err?.name || 'Error' });
  } finally {
    client.destroy();
  }
}

// 7. Backup & Key Escrow independence checks
if (process.env.BACKUP_ENCRYPTION_KEY || process.env.BACKUP_S3_BUCKET || process.env.BACKUP_AWS_ACCESS_KEY_ID) {
  try {
    const keyState = validateBackupKey(process.env, { allowEphemeralTestKey: false });
    checks.push({ check: 'backup encryption key valid and independent', passed: true, detail: keyState.keyFingerprint });
    checks.push({ check: 'backup key escrow reference present', passed: keyState.escrowReferenceConfigured });
  } catch (err) {
    checks.push({ check: 'backup encryption key valid and independent', passed: false, detail: err.message });
  }
  checks.push({
    check: 'backup IAM identity separate from primary S3',
    passed: Boolean(
      process.env.BACKUP_AWS_ACCESS_KEY_ID &&
        process.env.BACKUP_AWS_ACCESS_KEY_ID !== process.env.AWS_ACCESS_KEY_ID,
    ),
  });
  checks.push({
    check: 'backup bucket separate from primary S3',
    passed: Boolean(
      process.env.BACKUP_S3_BUCKET &&
        process.env.BACKUP_S3_BUCKET !== process.env.S3_BUCKET,
    ),
  });
}

// 8. Optional live Alert delivery test & live API /health/live + /health/ready verification
if (verifyAlert) {
  const alertRes = await sendRecoveryAlert({
    rule: 'TEST_ALERT',
    severity: 'info',
    title: 'DocMatrix preflight alert verification',
    summary: 'Synthetic production preflight alert delivery verification.',
    metadata: { source: 'security-preflight' },
  });
  checks.push({ check: 'alert webhook live delivery verified', passed: alertRes.sent, detail: alertRes.reason || `HTTP ${alertRes.statusCode}` });
}

if (apiUrlArg) {
  const base = apiUrlArg.replace(/\/+$/, '');
  for (const probe of ['/health/live', '/health/ready']) {
    try {
      const resp = await fetch(`${base}${probe}`, { signal: AbortSignal.timeout(5000), redirect: 'error' });
      checks.push({ check: `api probe ${probe}`, passed: resp.status === 200, detail: `HTTP ${resp.status}` });
    } catch (err) {
      checks.push({ check: `api probe ${probe}`, passed: false, detail: sanitizeSecretText(err?.message || 'unreachable') });
    }
  }

  if (process.env.PUBLIC_APP_URL?.trim()) {
    try {
      const appOrigin = new URL(process.env.PUBLIC_APP_URL.trim()).origin;
      const allowedCors = await fetch(`${base}/health/ready`, {
        method: 'OPTIONS',
        headers: { Origin: appOrigin, 'Access-Control-Request-Method': 'GET' },
        signal: AbortSignal.timeout(5000),
      });
      checks.push({
        check: 'edge CORS allows PUBLIC_APP_URL origin',
        passed: allowedCors.headers.get('access-control-allow-origin') === appOrigin,
      });

      const untrustedCors = await fetch(`${base}/health/ready`, {
        method: 'OPTIONS',
        headers: { Origin: 'https://untrusted-origin-check.example', 'Access-Control-Request-Method': 'GET' },
        signal: AbortSignal.timeout(5000),
      });
      const reflected = untrustedCors.headers.get('access-control-allow-origin');
      checks.push({
        check: 'edge CORS rejects untrusted origins',
        passed: !reflected || (reflected !== '*' && reflected !== 'https://untrusted-origin-check.example'),
      });
    } catch (err) {
      checks.push({ check: 'edge CORS origin verification', passed: false, detail: sanitizeSecretText(err?.message || 'failed') });
    }
  }
}

console.log(JSON.stringify({ checkedAt: new Date().toISOString(), readOnly: !verifyAlert, checks }, null, 2));
if (checks.some((check) => !check.passed)) process.exitCode = 1;
