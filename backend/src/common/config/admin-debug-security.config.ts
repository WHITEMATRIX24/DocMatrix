import { createHash, timingSafeEqual } from 'node:crypto';

export type AdminDebugEnvironment = 'development' | 'staging' | 'test' | 'production';

const VALID_ENVIRONMENTS = new Set(['development', 'staging', 'test', 'production']);

const FORBIDDEN_PROD_DEBUG_FLAGS = [
  'DEBUG_MODE',
  'NEST_DEBUG',
  'EXPOSE_DEBUG_ENDPOINTS',
  'ENABLE_DEBUG_ROUTES',
  'VERBOSE_ERRORS',
  'ALLOW_DEMO_AUTH',
] as const;

export interface AdminDebugSecurityReport {
  environment: AdminDebugEnvironment;
  swaggerEnabled: boolean;
  valid: boolean;
  issues: string[];
}

function resolveEnv(env: Record<string, string | undefined>): AdminDebugEnvironment {
  const raw = (env.APP_ENV?.trim() || env.NODE_ENV?.trim() || 'development').toLowerCase();
  return VALID_ENVIRONMENTS.has(raw) ? (raw as AdminDebugEnvironment) : 'development';
}

/**
 * Determines whether interactive Swagger UI / OpenAPI JSON endpoints may mount.
 * Unconditionally disabled in production, disabled by default in staging, enabled in dev/test.
 */
export function shouldEnableSwagger(
  env: Record<string, string | undefined> = process.env,
): boolean {
  const environment = resolveEnv(env);
  if (environment === 'production') {
    return false;
  }
  if (environment === 'staging') {
    return env.ENABLE_SWAGGER === 'true';
  }
  return env.ENABLE_SWAGGER !== 'false';
}

/**
 * Fixed-length SHA-256 constant-time secret token comparison to avoid length timing oracles.
 */
export function timingSafeTokenMatch(expected?: string, provided?: string): boolean {
  if (!expected || !provided) return false;
  const trimmedExpected = expected.trim();
  const trimmedProvided = provided.trim();
  if (!trimmedExpected || !trimmedProvided) return false;
  const expectedDigest = createHash('sha256').update(trimmedExpected, 'utf8').digest();
  const providedDigest = createHash('sha256').update(trimmedProvided, 'utf8').digest();
  return timingSafeEqual(expectedDigest, providedDigest);
}

/**
 * Validates that production deployments disable API docs, debug modes, Node debugger flags,
 * and weak/shared monitoring tokens without exposing credential values.
 */
export function inspectAdminDebugSecurity(
  env: Record<string, string | undefined> = process.env,
  execArgv: readonly string[] = process.execArgv,
): AdminDebugSecurityReport {
  const environment = resolveEnv(env);
  const issues: string[] = [];

  if (environment === 'production') {
    if (env.ENABLE_SWAGGER === 'true') {
      issues.push('ENABLE_SWAGGER=true is forbidden in production.');
    }

    for (const flag of FORBIDDEN_PROD_DEBUG_FLAGS) {
      if (env[flag]?.trim().toLowerCase() === 'true') {
        issues.push(`${flag}=true is forbidden in production.`);
      }
    }

    const nodeOptions = env.NODE_OPTIONS || '';
    const hasInspectorOption =
      /--inspect(?:-brk|-port)?(?:=|\s|$)/i.test(nodeOptions) ||
      execArgv.some((arg) => /^--inspect(?:-brk|-port)?(?:=|$)/i.test(arg));
    if (hasInspectorOption) {
      issues.push('Node.js inspector debugging (--inspect / --inspect-brk) is forbidden in production.');
    }
  }

  const metricsToken = env.METRICS_BEARER_TOKEN?.trim();
  if (metricsToken) {
    if (metricsToken.length < 32) {
      issues.push('METRICS_BEARER_TOKEN must be at least 32 characters.');
    }
    for (const otherVar of [
      'JWT_SECRET',
      'AUTH_ENCRYPTION_KEY',
      'BACKUP_ENCRYPTION_KEY',
      'AUDIT_LOG_API_KEY',
      'ALERT_WEBHOOK_API_KEY',
    ] as const) {
      const otherVal = env[otherVar]?.trim();
      if (otherVal && otherVal === metricsToken) {
        issues.push(`METRICS_BEARER_TOKEN must differ from ${otherVar}.`);
      }
    }
  }

  return {
    environment,
    swaggerEnabled: shouldEnableSwagger(env),
    valid: issues.length === 0,
    issues,
  };
}
