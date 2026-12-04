export type CloudEnvironment = 'development' | 'staging' | 'test' | 'production';

const VALID_ENVS: readonly CloudEnvironment[] = [
  'development',
  'staging',
  'test',
  'production',
];

const NON_PROD_BUCKET_TOKEN_RE =
  /(^|[_\-.])(dev|development|staging|stage|test|testing|local|sandbox)($|[_\-.])/i;
const PROD_BUCKET_TOKEN_RE = /(^|[_\-.])(prod|production)($|[_\-.])/i;

export interface CloudLeastPrivilegeReport {
  environment: CloudEnvironment;
  valid: boolean;
  separateServiceAccounts: boolean;
  separateBuckets: boolean;
  environmentScopedBuckets: boolean;
  secretCustodySeparated: boolean;
  signedUrlTtlBounded: boolean;
  noPublicBucketOverride: boolean;
  issues: string[];
  warnings: string[];
}

function resolveEnvLabel(
  env: Record<string, string | undefined>,
  explicit?: CloudEnvironment,
): CloudEnvironment {
  if (explicit && (VALID_ENVS as readonly string[]).includes(explicit)) {
    return explicit;
  }
  const raw = (env.APP_ENV?.trim() || env.NODE_ENV?.trim() || 'development').toLowerCase();
  if ((VALID_ENVS as readonly string[]).includes(raw)) {
    return raw as CloudEnvironment;
  }
  return 'development';
}

function normalizeSecret(raw?: string): string | null {
  const trimmed = raw?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : null;
}

/**
 * Audits cloud object-storage, IAM identity separation, bucket environment isolation,
 * integration API credential separation, and public-exposure flags without disclosing
 * secret values or credential identifiers in any output string.
 */
export function inspectCloudLeastPrivilege(
  env: Record<string, string | undefined> = process.env,
  explicitEnv?: CloudEnvironment,
): CloudLeastPrivilegeReport {
  const environment = resolveEnvLabel(env, explicitEnv);
  const isProd = environment === 'production';
  const issues: string[] = [];
  const warnings: string[] = [];

  const primaryBucket = normalizeSecret(env.S3_BUCKET);
  const backupBucket = normalizeSecret(env.BACKUP_S3_BUCKET);
  const primaryKeyId = normalizeSecret(env.AWS_ACCESS_KEY_ID);
  const primarySecret = normalizeSecret(env.AWS_SECRET_ACCESS_KEY);
  const backupKeyId = normalizeSecret(env.BACKUP_AWS_ACCESS_KEY_ID);
  const backupSecret = normalizeSecret(env.BACKUP_AWS_SECRET_ACCESS_KEY);

  // 1. Dedicated IAM identities & credentials per service function
  let separateServiceAccounts = true;
  if (primaryKeyId && backupKeyId && primaryKeyId === backupKeyId) {
    separateServiceAccounts = false;
    issues.push('BACKUP_AWS_ACCESS_KEY_ID must use a separate dedicated backup identity.');
  }
  if (primarySecret && backupSecret && primarySecret === backupSecret) {
    separateServiceAccounts = false;
    issues.push(
      'BACKUP_AWS_SECRET_ACCESS_KEY must not reuse AWS_SECRET_ACCESS_KEY across identities.',
    );
  }

  // Cross-environment IAM credential checks (when operator supplies reference guard vars)
  if (isProd) {
    for (const nonProdKeyVar of ['DEV_AWS_ACCESS_KEY_ID', 'STAGING_AWS_ACCESS_KEY_ID'] as const) {
      const nonProdKey = normalizeSecret(env[nonProdKeyVar]);
      if (!nonProdKey) continue;
      if (primaryKeyId === nonProdKey || backupKeyId === nonProdKey) {
        separateServiceAccounts = false;
        issues.push(
          `Production IAM access key must not match ${nonProdKeyVar} from a non-production environment.`,
        );
      }
    }
  } else {
    const prodKey = normalizeSecret(env.PRODUCTION_AWS_ACCESS_KEY_ID);
    if (prodKey && (primaryKeyId === prodKey || backupKeyId === prodKey)) {
      separateServiceAccounts = false;
      issues.push(
        `Non-production "${environment}" environment must not use PRODUCTION_AWS_ACCESS_KEY_ID.`,
      );
    }
  }

  // 2. Separate primary clinical object bucket vs backup archive bucket
  let separateBuckets = true;
  if (primaryBucket && backupBucket && primaryBucket === backupBucket) {
    separateBuckets = false;
    issues.push('BACKUP_S3_BUCKET must use an independent destination bucket.');
  }

  // 3. Bucket environment naming & cross-environment isolation
  let environmentScopedBuckets = true;
  for (const [varName, bucketName] of [
    ['S3_BUCKET', primaryBucket],
    ['BACKUP_S3_BUCKET', backupBucket],
  ] as const) {
    if (!bucketName) continue;
    if (isProd) {
      if (varName === 'S3_BUCKET' && bucketName === 'uploads') {
        environmentScopedBuckets = false;
        issues.push(
          'Production S3_BUCKET cannot use the generic default "uploads" bucket name.',
        );
      }
      if (NON_PROD_BUCKET_TOKEN_RE.test(bucketName)) {
        environmentScopedBuckets = false;
        issues.push(
          `Production ${varName} ("${bucketName}") contains a non-production environment identifier.`,
        );
      }
      for (const peerBucketVar of [
        'DEV_S3_BUCKET',
        'STAGING_S3_BUCKET',
        'DEV_BACKUP_S3_BUCKET',
        'STAGING_BACKUP_S3_BUCKET',
      ] as const) {
        const peerBucket = normalizeSecret(env[peerBucketVar]);
        if (peerBucket && peerBucket === bucketName) {
          environmentScopedBuckets = false;
          issues.push(
            `Cross-environment storage collision: ${varName} matches ${peerBucketVar}.`,
          );
        }
      }
    } else {
      if (PROD_BUCKET_TOKEN_RE.test(bucketName)) {
        environmentScopedBuckets = false;
        issues.push(
          `Non-production "${environment}" ${varName} ("${bucketName}") indicates a production bucket.`,
        );
      }
      for (const prodBucketVar of [
        'PRODUCTION_S3_BUCKET',
        'PRODUCTION_BACKUP_S3_BUCKET',
      ] as const) {
        const prodBucket = normalizeSecret(env[prodBucketVar]);
        if (prodBucket && prodBucket === bucketName) {
          environmentScopedBuckets = false;
          issues.push(
            `Cross-environment storage collision: ${varName} in "${environment}" matches ${prodBucketVar}.`,
          );
        }
      }
    }
  }

  // 4. Independent secret & integration API credential custody (never reuse secrets across services)
  let secretCustodySeparated = true;
  const distinctSecretPairs: Array<[string, string]> = [
    ['JWT_SECRET', 'AUTH_ENCRYPTION_KEY'],
    ['JWT_SECRET', 'BACKUP_ENCRYPTION_KEY'],
    ['AUTH_ENCRYPTION_KEY', 'BACKUP_ENCRYPTION_KEY'],
    ['JWT_SECRET', 'AUDIT_LOG_API_KEY'],
    ['JWT_SECRET', 'PASSWORD_RESET_DELIVERY_KEY'],
    ['JWT_SECRET', 'ALERT_WEBHOOK_API_KEY'],
    ['AUTH_ENCRYPTION_KEY', 'AUDIT_LOG_API_KEY'],
    ['BACKUP_ENCRYPTION_KEY', 'AUDIT_LOG_API_KEY'],
    ['PASSWORD_RESET_DELIVERY_KEY', 'AUDIT_LOG_API_KEY'],
    ['PASSWORD_RESET_DELIVERY_KEY', 'ALERT_WEBHOOK_API_KEY'],
    ['AUDIT_LOG_API_KEY', 'ALERT_WEBHOOK_API_KEY'],
    ['AWS_SECRET_ACCESS_KEY', 'AUDIT_LOG_API_KEY'],
    ['AWS_SECRET_ACCESS_KEY', 'PASSWORD_RESET_DELIVERY_KEY'],
  ];

  for (const [keyA, keyB] of distinctSecretPairs) {
    const valA = normalizeSecret(env[keyA]);
    const valB = normalizeSecret(env[keyB]);
    if (valA && valB && valA.toLowerCase() === valB.toLowerCase()) {
      secretCustodySeparated = false;
      issues.push(
        `Credential separation violation: ${keyA} and ${keyB} share the same secret value.`,
      );
    }
  }

  // 5. Public bucket & unsafe ACL guardrails
  let noPublicBucketOverride = true;
  const publicFlag = env.S3_PUBLIC_READ?.trim().toLowerCase();
  const allowPublicBucket = env.ALLOW_PUBLIC_S3_BUCKET?.trim().toLowerCase();
  const rawAcl = env.S3_ACL?.trim().toLowerCase();
  if (
    publicFlag === 'true' ||
    allowPublicBucket === 'true' ||
    rawAcl === 'public-read' ||
    rawAcl === 'public-read-write'
  ) {
    noPublicBucketOverride = false;
    issues.push(
      'Public S3 bucket/object ACL flags (S3_PUBLIC_READ, ALLOW_PUBLIC_S3_BUCKET, public-read) are forbidden for clinical documents.',
    );
  }

  // 6. Presigned download URL expiration bounds
  let signedUrlTtlBounded = true;
  if (env.S3_SIGNED_URL_TTL_SECONDS?.trim()) {
    const ttl = Number(env.S3_SIGNED_URL_TTL_SECONDS.trim());
    if (!Number.isInteger(ttl) || ttl < 60 || ttl > 3600) {
      signedUrlTtlBounded = false;
      issues.push('S3_SIGNED_URL_TTL_SECONDS must be an integer between 60 and 3600.');
    } else if (isProd && ttl > 900) {
      warnings.push(
        `S3_SIGNED_URL_TTL_SECONDS=${ttl} exceeds recommended 900s (15m) clinical download window.`,
      );
    }
  }

  return {
    environment,
    valid: issues.length === 0,
    separateServiceAccounts,
    separateBuckets,
    environmentScopedBuckets,
    secretCustodySeparated,
    signedUrlTtlBounded,
    noPublicBucketOverride,
    issues,
    warnings,
  };
}
