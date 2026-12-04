import { validateJwtSecret } from './jwt.config.js';
import {
  assertDatabaseEnvironmentIsolation,
  inspectDatabaseIsolation,
} from './database-env.config.js';
import { inspectCloudLeastPrivilege } from './cloud-privilege.config.js';
import { inspectAdminDebugSecurity } from './admin-debug-security.config.js';
import {
  TransportSecurityReport,
  validateTransportSecurityConfig,
} from './https-enforcement.config.js';
import { sanitizeEndpointForDisplay } from '../security/log-sanitizer.js';

export interface DatabasePoolConfig {
  configured: boolean;
  valid: boolean;
  sslMode: string | null;
  pgbouncer: boolean;
  connectionLimit: number | null;
  poolTimeoutSeconds: number | null;
  connectTimeoutSeconds: number | null;
  issues: string[];
}

export interface InfrastructureConfigReport {
  environment: string;
  database: DatabasePoolConfig;
  redis: {
    store: string;
    configured: boolean;
    valid: boolean;
    tls: boolean;
    endpoint: string;
    failClosed: boolean;
    issues: string[];
  };
  storage: {
    provider: 's3' | 'local';
    bucketConfigured: boolean;
    credentialsConfigured: boolean;
    encryption: string;
    kmsKeyConfigured: boolean;
    endpoint: string;
    issues: string[];
  };
  email: {
    appOriginConfigured: boolean;
    resetDeliveryConfigured: boolean;
    accountEmailConfigured: boolean;
    resetEndpoint: string;
    accountEndpoint: string;
    issues: string[];
  };
  scanner: {
    engine: string;
    required: boolean;
    clamAvConfigured: boolean;
    issues: string[];
  };
  audit: {
    webhookConfigured: boolean;
    apiKeyConfigured: boolean;
    endpoint: string;
    issues: string[];
  };
  alerting: {
    webhookConfigured: boolean;
    apiKeyConfigured: boolean;
    required: boolean;
    endpoint: string;
    dedupWindowSeconds: number;
    issues: string[];
  };
  backup: {
    encryptionKeyConfigured: boolean;
    independentKeyCustody: boolean;
    independentBucket: boolean;
    independentCredentials: boolean;
    escrowReferenceConfigured: boolean;
    offsiteEndpoint: string;
    issues: string[];
  };
  transport: TransportSecurityReport;
}

function parsePositiveIntParam(raw: string | null | undefined, label: string, issues: string[]): number | null {
  if (!raw || !raw.trim()) return null;
  const parsed = Number(raw.trim());
  if (!Number.isInteger(parsed) || parsed <= 0 || parsed > 1000) {
    issues.push(`${label} must be a positive integer between 1 and 1000.`);
    return null;
  }
  return parsed;
}

export function parseDatabaseConfig(
  databaseUrl: string | undefined = process.env.DATABASE_URL,
  env: NodeJS.ProcessEnv = process.env,
): DatabasePoolConfig {
  const issues: string[] = [];
  if (!databaseUrl || !databaseUrl.trim()) {
    return {
      configured: false,
      valid: false,
      sslMode: null,
      pgbouncer: false,
      connectionLimit: null,
      poolTimeoutSeconds: null,
      connectTimeoutSeconds: null,
      issues: ['DATABASE_URL is not configured.'],
    };
  }

  try {
    const parsed = new URL(databaseUrl.trim());
    if (!['postgresql:', 'postgres:'].includes(parsed.protocol)) {
      issues.push('DATABASE_URL must use the postgresql:// or postgres:// scheme.');
    }
    if (!parsed.hostname) {
      issues.push('DATABASE_URL must specify a database host.');
    }

    const sslMode = parsed.searchParams.get('sslmode');
    const pgbouncer = parsed.searchParams.get('pgbouncer') === 'true';
    if (
      env.NODE_ENV === 'production' &&
      !['require', 'verify-ca', 'verify-full'].includes(sslMode || '')
    ) {
      issues.push('Production database TLS is required (sslmode=require|verify-ca|verify-full).');
    }
    if (
      env.NODE_ENV === 'production' &&
      parsed.hostname.toLowerCase().includes('-pooler.') &&
      !pgbouncer
    ) {
      issues.push('Neon pooled hosts (-pooler.) require pgbouncer=true in DATABASE_URL.');
    }

    const urlConnLimit = parsePositiveIntParam(
      parsed.searchParams.get('connection_limit'),
      'DATABASE_URL connection_limit',
      issues,
    );
    const envConnLimit = parsePositiveIntParam(
      env.DB_CONNECTION_LIMIT,
      'DB_CONNECTION_LIMIT',
      issues,
    );
    const connectionLimit = urlConnLimit ?? envConnLimit;

    const urlPoolTimeout = parsePositiveIntParam(
      parsed.searchParams.get('pool_timeout'),
      'DATABASE_URL pool_timeout',
      issues,
    );
    const envPoolTimeout = parsePositiveIntParam(
      env.DB_POOL_TIMEOUT_SECONDS,
      'DB_POOL_TIMEOUT_SECONDS',
      issues,
    );
    const poolTimeoutSeconds = urlPoolTimeout ?? envPoolTimeout;

    const urlConnectTimeout = parsePositiveIntParam(
      parsed.searchParams.get('connect_timeout'),
      'DATABASE_URL connect_timeout',
      issues,
    );
    const envConnectTimeout = parsePositiveIntParam(
      env.DB_CONNECT_TIMEOUT_SECONDS,
      'DB_CONNECT_TIMEOUT_SECONDS',
      issues,
    );
    const connectTimeoutSeconds = urlConnectTimeout ?? envConnectTimeout;

    if (env.NODE_ENV === 'production') {
      if (!connectionLimit) {
        issues.push('Production requires bounded DB_CONNECTION_LIMIT or DATABASE_URL connection_limit.');
      }
      if (!poolTimeoutSeconds) {
        issues.push('Production requires explicit DB_POOL_TIMEOUT_SECONDS or DATABASE_URL pool_timeout.');
      }
    }

    const isolation = inspectDatabaseIsolation(
      { ...env, DATABASE_URL: databaseUrl.trim() },
      { requireUrl: env.NODE_ENV === 'production' },
    );
    for (const issue of isolation.issues) {
      if (!issues.includes(issue)) {
        issues.push(issue);
      }
    }

    return {
      configured: true,
      valid: issues.length === 0,
      sslMode,
      pgbouncer,
      connectionLimit,
      poolTimeoutSeconds,
      connectTimeoutSeconds,
      issues,
    };
  } catch {
    return {
      configured: true,
      valid: false,
      sslMode: null,
      pgbouncer: false,
      connectionLimit: null,
      poolTimeoutSeconds: null,
      connectTimeoutSeconds: null,
      issues: ['DATABASE_URL is not a valid PostgreSQL connection URI.'],
    };
  }
}

function validateHttpsEndpoint(
  key: string,
  rawUrl: string | undefined,
  requiredInProd: boolean,
  isProduction: boolean,
  issues: string[],
) {
  const trimmed = rawUrl?.trim();
  if (!trimmed) {
    if (requiredInProd && isProduction) {
      issues.push(`${key} is required.`);
    }
    return;
  }

  try {
    const url = new URL(trimmed);
    if (url.username || url.password) {
      issues.push(`${key} must not contain embedded URL credentials.`);
    }
    if (isProduction && url.protocol !== 'https:') {
      issues.push(`${key} must use HTTPS without URL credentials.`);
    } else if (!['https:', 'http:'].includes(url.protocol)) {
      issues.push(`${key} must use an HTTP or HTTPS URL.`);
    }
  } catch {
    issues.push(`${key} is not a valid URL.`);
  }
}

export function inspectInfrastructureConfig(
  env: NodeJS.ProcessEnv = process.env,
): InfrastructureConfigReport {
  const isProduction = env.NODE_ENV === 'production';
  const database = parseDatabaseConfig(env.DATABASE_URL, env);

  // Redis checks
  const redisIssues: string[] = [];
  const store = (env.RATE_LIMIT_STORE || (isProduction ? '' : 'memory')).toLowerCase().trim();
  const rawRedisUrl = env.REDIS_URL?.trim();
  let redisValid = true;
  let redisTls = false;
  if (isProduction && store !== 'redis') {
    redisIssues.push('Production requires RATE_LIMIT_STORE=redis.');
    redisValid = false;
  }
  if ((isProduction || store === 'redis') && !rawRedisUrl) {
    redisIssues.push('REDIS_URL is required when Redis rate-limiting is enabled.');
    redisValid = false;
  }
  if (rawRedisUrl) {
    try {
      const parsedRedis = new URL(rawRedisUrl);
      if (!['redis:', 'rediss:'].includes(parsedRedis.protocol) || !parsedRedis.hostname) {
        redisIssues.push('REDIS_URL must be a valid redis:// or rediss:// URL.');
        redisValid = false;
      }
      redisTls = parsedRedis.protocol === 'rediss:';
      if (env.REDIS_TLS_REQUIRED === 'true' && !redisTls) {
        redisIssues.push('REDIS_TLS_REQUIRED=true requires a rediss:// URL.');
        redisValid = false;
      } else if (isProduction && !redisTls && env.REDIS_ALLOW_PLAINTEXT !== 'true') {
        redisIssues.push('Production Redis requires TLS (rediss://) unless REDIS_ALLOW_PLAINTEXT=true is explicitly configured.');
        redisValid = false;
      }
    } catch {
      redisIssues.push('REDIS_URL is not a valid URL.');
      redisValid = false;
    }
  }

  // Storage checks
  const storageIssues: string[] = [];
  const hasS3Creds = Boolean(env.AWS_ACCESS_KEY_ID?.trim() && env.AWS_SECRET_ACCESS_KEY?.trim());
  const hasBucket = Boolean(env.S3_BUCKET?.trim());
  const s3Encryption = (env.S3_ENCRYPTION || 'AES256').trim();
  if (isProduction && (!hasBucket || !hasS3Creds)) {
    storageIssues.push('Production object storage requires S3_BUCKET, AWS_ACCESS_KEY_ID, and AWS_SECRET_ACCESS_KEY.');
  }
  if (!['AES256', 'aws:kms'].includes(s3Encryption)) {
    storageIssues.push('S3_ENCRYPTION must be AES256 or aws:kms.');
  }
  if (s3Encryption === 'aws:kms' && !env.S3_KMS_KEY_ID?.trim()) {
    storageIssues.push('S3_KMS_KEY_ID is required when S3_ENCRYPTION=aws:kms.');
  }
  if (env.S3_SIGNED_URL_TTL_SECONDS?.trim()) {
    const ttl = Number(env.S3_SIGNED_URL_TTL_SECONDS.trim());
    if (!Number.isInteger(ttl) || ttl < 60 || ttl > 3600) {
      storageIssues.push('S3_SIGNED_URL_TTL_SECONDS must be an integer between 60 and 3600.');
    }
  }
  validateHttpsEndpoint('AWS_ENDPOINT_URL_S3', env.AWS_ENDPOINT_URL_S3, false, isProduction, storageIssues);

  // Email delivery checks
  const emailIssues: string[] = [];
  validateHttpsEndpoint('PUBLIC_APP_URL', env.PUBLIC_APP_URL, true, isProduction, emailIssues);
  validateHttpsEndpoint('PASSWORD_RESET_DELIVERY_URL', env.PASSWORD_RESET_DELIVERY_URL, true, isProduction, emailIssues);
  if (isProduction && !env.PASSWORD_RESET_DELIVERY_KEY?.trim()) {
    emailIssues.push('PASSWORD_RESET_DELIVERY_KEY is required in production.');
  }
  if (env.PASSWORD_RESET_DELIVERY_URL?.trim() && !env.PASSWORD_RESET_DELIVERY_KEY?.trim()) {
    emailIssues.push('PASSWORD_RESET_DELIVERY_KEY is required when PASSWORD_RESET_DELIVERY_URL is set.');
  }
  if (env.ACCOUNT_EMAIL_DELIVERY_URL?.trim() || env.ACCOUNT_EMAIL_DELIVERY_KEY?.trim()) {
    validateHttpsEndpoint('ACCOUNT_EMAIL_DELIVERY_URL', env.ACCOUNT_EMAIL_DELIVERY_URL, true, true, emailIssues);
    if (!env.ACCOUNT_EMAIL_DELIVERY_KEY?.trim()) {
      emailIssues.push('ACCOUNT_EMAIL_DELIVERY_KEY is required when ACCOUNT_EMAIL_DELIVERY_URL is configured.');
    }
  }

  // Malware scanner checks
  const scannerIssues: string[] = [];
  const scannerRequired = env.SCANNER_REQUIRED === 'true' || isProduction;
  const clamAvConfigured = Boolean(env.CLAMAV_HOST?.trim());
  const engine = env.MALWARE_SCANNER === 'windows-defender' ? 'windows-defender' : clamAvConfigured ? 'clamav' : 'builtin-signature';
  if (isProduction && !clamAvConfigured) {
    scannerIssues.push('Production requires an external ClamAV scanner (CLAMAV_HOST).');
  }
  if (env.CLAMAV_PORT && (!/^\d+$/.test(env.CLAMAV_PORT) || Number(env.CLAMAV_PORT) < 1 || Number(env.CLAMAV_PORT) > 65535)) {
    scannerIssues.push('CLAMAV_PORT must be a valid TCP port (1-65535).');
  }

  // Audit collector checks
  const auditIssues: string[] = [];
  validateHttpsEndpoint('AUDIT_LOG_WEBHOOK_URL', env.AUDIT_LOG_WEBHOOK_URL, true, isProduction, auditIssues);
  if ((isProduction || env.AUDIT_LOG_WEBHOOK_URL?.trim()) && !env.AUDIT_LOG_API_KEY?.trim()) {
    auditIssues.push('AUDIT_LOG_API_KEY is required when AUDIT_LOG_WEBHOOK_URL is configured or in production.');
  }

  // Alerting checks
  const alertIssues: string[] = [];
  const alertingRequired = env.ALERTING_REQUIRED === 'true';
  validateHttpsEndpoint('ALERT_WEBHOOK_URL', env.ALERT_WEBHOOK_URL, alertingRequired, isProduction, alertIssues);
  if (env.ALERT_WEBHOOK_URL?.trim() && isProduction && !env.ALERT_WEBHOOK_API_KEY?.trim()) {
    alertIssues.push('ALERT_WEBHOOK_API_KEY is required for production alert webhook delivery.');
  }
  const dedupWindowSeconds = Math.max(10, parseInt(env.ALERT_DEDUP_WINDOW_SECONDS || '300', 10) || 300);

  // Backup and key escrow checks
  const backupIssues: string[] = [];
  const backupKey = env.BACKUP_ENCRYPTION_KEY?.trim() || '';
  const authKey = env.AUTH_ENCRYPTION_KEY?.trim() || '';
  const jwtSecret = env.JWT_SECRET?.trim() || '';
  if (backupKey && !/^[a-f0-9]{64}$/i.test(backupKey)) {
    backupIssues.push('BACKUP_ENCRYPTION_KEY must be 32 random bytes encoded as 64 hex characters.');
  }
  const independentKeyCustody =
    !backupKey ||
    (backupKey.toLowerCase() !== authKey.toLowerCase() && backupKey !== jwtSecret);
  if (!independentKeyCustody) {
    backupIssues.push('BACKUP_ENCRYPTION_KEY must be generated and escrowed independently of AUTH_ENCRYPTION_KEY and JWT_SECRET.');
  }
  const independentCredentials =
    !env.BACKUP_AWS_ACCESS_KEY_ID?.trim() ||
    !env.AWS_ACCESS_KEY_ID?.trim() ||
    env.BACKUP_AWS_ACCESS_KEY_ID.trim() !== env.AWS_ACCESS_KEY_ID.trim();
  if (!independentCredentials) {
    backupIssues.push('BACKUP_AWS_ACCESS_KEY_ID must use a separate dedicated backup identity.');
  }
  const independentBucket =
    !env.BACKUP_S3_BUCKET?.trim() ||
    !env.S3_BUCKET?.trim() ||
    env.BACKUP_S3_BUCKET.trim() !== env.S3_BUCKET.trim();
  if (!independentBucket) {
    backupIssues.push('BACKUP_S3_BUCKET must use an independent destination bucket.');
  }
  const backupRequired = env.BACKUP_REQUIRED === 'true';
  if (backupRequired && !backupKey) {
    backupIssues.push('BACKUP_ENCRYPTION_KEY is required when BACKUP_REQUIRED=true.');
  }
  if (backupRequired && !env.BACKUP_S3_BUCKET?.trim()) {
    backupIssues.push('BACKUP_S3_BUCKET is required when BACKUP_REQUIRED=true.');
  }
  if (backupRequired && (!env.BACKUP_AWS_ACCESS_KEY_ID?.trim() || !env.BACKUP_AWS_SECRET_ACCESS_KEY?.trim())) {
    backupIssues.push('Dedicated BACKUP_AWS_ACCESS_KEY_ID and BACKUP_AWS_SECRET_ACCESS_KEY are required when BACKUP_REQUIRED=true.');
  }
  if ((backupRequired || (isProduction && backupKey)) && !env.BACKUP_KEY_ESCROW_REF?.trim()) {
    backupIssues.push('BACKUP_KEY_ESCROW_REF must document independent off-host key custody.');
  }
  validateHttpsEndpoint('BACKUP_ENDPOINT_URL', env.BACKUP_ENDPOINT_URL, false, isProduction || Boolean(env.BACKUP_ENDPOINT_URL?.trim()), backupIssues);

  // Cloud, Storage & Service Credential Least-Privilege Checks
  const cloudPrivilege = inspectCloudLeastPrivilege(env);
  for (const issue of cloudPrivilege.issues) {
    if (issue.includes('BACKUP_') || issue.includes('bucket')) {
      if (!backupIssues.includes(issue) && !storageIssues.includes(issue)) {
        storageIssues.push(issue);
      }
    } else if (issue.includes('AUDIT_LOG_') || issue.includes('ALERT_WEBHOOK_')) {
      auditIssues.push(issue);
    } else if (issue.includes('S3_')) {
      if (!storageIssues.includes(issue)) {
        storageIssues.push(issue);
      }
    } else if (!backupIssues.includes(issue)) {
      backupIssues.push(issue);
    }
  }

  const transport = validateTransportSecurityConfig(env);

  const adminDebug = inspectAdminDebugSecurity(env);
  if (!adminDebug.valid) {
    transport.issues.push(...adminDebug.issues);
  }

  return {
    environment: env.NODE_ENV || 'development',
    database,
    redis: {
      store: store || 'memory',
      configured: Boolean(rawRedisUrl),
      valid: redisValid && redisIssues.length === 0,
      tls: redisTls,
      endpoint: sanitizeEndpointForDisplay(rawRedisUrl),
      failClosed: isProduction || env.RATE_LIMIT_FAIL_CLOSED === 'true',
      issues: redisIssues,
    },
    storage: {
      provider: hasS3Creds ? 's3' : 'local',
      bucketConfigured: hasBucket,
      credentialsConfigured: hasS3Creds,
      encryption: s3Encryption,
      kmsKeyConfigured: Boolean(env.S3_KMS_KEY_ID?.trim()),
      endpoint: env.AWS_ENDPOINT_URL_S3 ? sanitizeEndpointForDisplay(env.AWS_ENDPOINT_URL_S3) : 'aws-standard',
      issues: storageIssues,
    },
    email: {
      appOriginConfigured: Boolean(env.PUBLIC_APP_URL?.trim()),
      resetDeliveryConfigured: Boolean(env.PASSWORD_RESET_DELIVERY_URL?.trim() && env.PASSWORD_RESET_DELIVERY_KEY?.trim()),
      accountEmailConfigured: Boolean(
        (env.ACCOUNT_EMAIL_DELIVERY_URL?.trim() && env.ACCOUNT_EMAIL_DELIVERY_KEY?.trim()) ||
          (env.PASSWORD_RESET_DELIVERY_URL?.trim() && env.PASSWORD_RESET_DELIVERY_KEY?.trim()),
      ),
      resetEndpoint: sanitizeEndpointForDisplay(env.PASSWORD_RESET_DELIVERY_URL),
      accountEndpoint: sanitizeEndpointForDisplay(env.ACCOUNT_EMAIL_DELIVERY_URL || env.PASSWORD_RESET_DELIVERY_URL),
      issues: emailIssues,
    },
    scanner: {
      engine,
      required: scannerRequired,
      clamAvConfigured,
      issues: scannerIssues,
    },
    audit: {
      webhookConfigured: Boolean(env.AUDIT_LOG_WEBHOOK_URL?.trim()),
      apiKeyConfigured: Boolean(env.AUDIT_LOG_API_KEY?.trim()),
      endpoint: sanitizeEndpointForDisplay(env.AUDIT_LOG_WEBHOOK_URL),
      issues: auditIssues,
    },
    alerting: {
      webhookConfigured: Boolean(env.ALERT_WEBHOOK_URL?.trim()),
      apiKeyConfigured: Boolean(env.ALERT_WEBHOOK_API_KEY?.trim()),
      required: alertingRequired,
      endpoint: sanitizeEndpointForDisplay(env.ALERT_WEBHOOK_URL),
      dedupWindowSeconds,
      issues: alertIssues,
    },
    backup: {
      encryptionKeyConfigured: Boolean(backupKey),
      independentKeyCustody,
      independentBucket,
      independentCredentials,
      escrowReferenceConfigured: Boolean(env.BACKUP_KEY_ESCROW_REF?.trim()),
      offsiteEndpoint: sanitizeEndpointForDisplay(env.BACKUP_ENDPOINT_URL),
      issues: backupIssues,
    },
    transport,
  };
}

export function validateProductionSecurity(env = process.env) {
  if (env.NODE_ENV !== 'production') return;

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
  ];
  const missing = required.filter((key) => !env[key]?.trim());
  if (missing.length) {
    throw new Error(`Production security configuration missing: ${missing.join(', ')}`);
  }

  // Enforce strong, non-placeholder JWT secret without exposing its value.
  validateJwtSecret(env.JWT_SECRET);

  if (!/^[a-f0-9]{64}$/i.test(env.AUTH_ENCRYPTION_KEY!)) {
    throw new Error('AUTH_ENCRYPTION_KEY must be 32 random bytes encoded as hex.');
  }

  for (const key of ['PUBLIC_APP_URL', 'PASSWORD_RESET_DELIVERY_URL', 'AUDIT_LOG_WEBHOOK_URL']) {
    const url = new URL(env[key]!);
    if (url.protocol !== 'https:' || url.username || url.password) {
      throw new Error(`${key} must use HTTPS without URL credentials.`);
    }
  }

  const database = new URL(env.DATABASE_URL!);
  if (!['require', 'verify-ca', 'verify-full'].includes(database.searchParams.get('sslmode') || '')) {
    throw new Error('Production database TLS is required.');
  }

  assertDatabaseEnvironmentIsolation(env, { requireUrl: true });

  if (env.RATE_LIMIT_STORE !== 'redis') {
    throw new Error('Production requires a shared Redis rate-limit store.');
  }

  if (
    !env.CORS_ALLOWED_ORIGINS ||
    env.CORS_ALLOWED_ORIGINS.split(',').some((origin) => new URL(origin.trim()).protocol !== 'https:')
  ) {
    throw new Error('Production requires explicit HTTPS frontend origins.');
  }

  if (!env.CLAMAV_HOST) {
    throw new Error('Production requires an external ClamAV scanner.');
  }

  const report = inspectInfrastructureConfig(env);
  const fatalIssues = [
    ...report.database.issues,
    ...report.redis.issues,
    ...report.storage.issues,
    ...report.email.issues,
    ...report.scanner.issues,
    ...report.audit.issues,
    ...report.alerting.issues,
    ...report.backup.issues,
    ...report.transport.issues,
  ];
  if (fatalIssues.length > 0) {
    throw new Error(`Production infrastructure security validation failed: ${fatalIssues.join(' | ')}`);
  }
}
