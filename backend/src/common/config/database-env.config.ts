import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

export type AppEnvironment = 'development' | 'staging' | 'test' | 'production';

const VALID_ENVIRONMENTS: readonly AppEnvironment[] = [
  'development',
  'staging',
  'test',
  'production',
];

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
const LOCAL_ONLY_HOSTS = new Set([
  'localhost',
  '127.0.0.1',
  '::1',
  '[::1]',
  '0.0.0.0',
  'host.docker.internal',
]);

const NON_PROD_IDENTIFIER_RE =
  /(^|[_\-.])(dev|development|staging|stage|test|testing|local|sandbox|batch_security|batch1_security)($|[_\-.])/i;
const PROD_IDENTIFIER_RE = /(^|[_\-.])(prod|production)($|[_\-.])/i;
const STAGING_IDENTIFIER_RE = /(^|[_\-.])(staging|stage)($|[_\-.])/i;
const DEV_TEST_IDENTIFIER_RE =
  /(^|[_\-.])(dev|development|test|testing|batch_security|batch1_security)($|[_\-.])/i;

export interface LoadedEnvironmentResult {
  environment: AppEnvironment;
  envFilesLoaded: string[];
  skippedEnvFiles: string[];
}

export interface ParsedDatabaseTarget {
  configured: boolean;
  validUrl: boolean;
  protocol: string | null;
  hostname: string | null;
  port: string | null;
  databaseName: string | null;
  schemaName: string | null;
  isLoopback: boolean;
  isLocalOnlyHost: boolean;
  safeTarget: string | null;
  usernameForChecks: string | null;
}

export interface DatabaseIsolationReport {
  environment: AppEnvironment;
  declaredDatabaseEnv: AppEnvironment | null;
  targetSafe: string | null;
  isLoopback: boolean;
  valid: boolean;
  issues: string[];
  warnings: string[];
}

function normalizeEnvironmentValue(raw: string, varName: string): AppEnvironment {
  const normalized = raw.trim().toLowerCase();
  if ((VALID_ENVIRONMENTS as readonly string[]).includes(normalized)) {
    return normalized as AppEnvironment;
  }
  throw new Error(
    `Invalid ${varName}="${raw}". Expected one of: ${VALID_ENVIRONMENTS.join(', ')}.`,
  );
}

/**
 * Resolves and cross-checks runtime environment across NODE_ENV and optional APP_ENV.
 * Ambiguous aliases (e.g. "prod", "dev") are rejected so misconfigurations fail closed.
 */
export function resolveRuntimeEnvironment(
  env: Record<string, string | undefined> = process.env,
): AppEnvironment {
  const rawNodeEnv = env.NODE_ENV?.trim();
  const nodeEnv: AppEnvironment = rawNodeEnv
    ? normalizeEnvironmentValue(rawNodeEnv, 'NODE_ENV')
    : 'development';

  const rawAppEnv = env.APP_ENV?.trim();
  if (rawAppEnv) {
    const appEnv = normalizeEnvironmentValue(rawAppEnv, 'APP_ENV');
    if (appEnv !== nodeEnv) {
      throw new Error(
        `Environment mismatch: APP_ENV="${appEnv}" does not match NODE_ENV="${nodeEnv}".`,
      );
    }
  }

  return nodeEnv;
}

/**
 * Parses .env file contents into key-value pairs without exposing secret values in logs.
 */
export function parseDotEnvContent(content: string): Record<string, string> {
  const parsed: Record<string, string> = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const line = trimmed.startsWith('export ') ? trimmed.slice(7).trim() : trimmed;
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) continue;

    const key = line.slice(0, eqIndex).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;

    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      const quote = value[0];
      value = value.slice(1, -1);
      if (quote === '"') {
        value = value
          .replace(/\\n/g, '\n')
          .replace(/\\r/g, '\r')
          .replace(/\\t/g, '\t')
          .replace(/\\"/g, '"')
          .replace(/\\\\/g, '\\');
      }
    } else {
      const commentIdx = value.indexOf(' #');
      if (commentIdx >= 0) {
        value = value.slice(0, commentIdx).trim();
      }
    }
    parsed[key] = value;
  }
  return parsed;
}

function resolveCandidateDirectories(cwd: string): string[] {
  const candidates = [cwd, resolve(cwd, 'backend'), resolve(cwd, '..')];
  const unique = Array.from(new Set(candidates.map((dir) => resolve(dir))));
  const backendDirs = unique.filter(
    (dir) =>
      existsSync(resolve(dir, 'prisma', 'schema.prisma')) ||
      existsSync(resolve(dir, 'prisma.config.ts')),
  );
  if (backendDirs.length > 0) {
    return backendDirs;
  }
  // When running from compiled backend/dist/, walk up one level if schema is at parent
  const parent = dirname(resolve(cwd));
  if (existsSync(resolve(parent, 'prisma', 'schema.prisma'))) {
    return [parent];
  }
  return [resolve(cwd)];
}

/**
 * Loads ONLY environment-appropriate .env files without overriding caller process env vars.
 * - production: NEVER loads any .env* files (must use hosting provider / secrets manager env vars).
 * - test: NEVER loads .env, .env.development*, .env.staging*, or .env.production*.
 * - staging: loads .env.staging.local then .env.staging (never .env / .env.development / .env.production).
 * - development: loads .env.development.local, .env.development, then fallback .env (only if not tagged non-dev).
 */
export function loadEnvironmentFiles(
  env: Record<string, string | undefined> = process.env,
  options: { cwd?: string; includeDevFallbackDotEnv?: boolean } = {},
): LoadedEnvironmentResult {
  const environment = resolveRuntimeEnvironment(env);
  const cwd = resolve(options.cwd || process.cwd());
  const searchDirs = resolveCandidateDirectories(cwd);
  const envFilesLoaded: string[] = [];
  const skippedEnvFiles: string[] = [];

  const forbiddenCandidates = [
    '.env.production.local',
    '.env.production',
    '.env.staging.local',
    '.env.staging',
    '.env.development.local',
    '.env.development',
    '.env',
  ];

  if (environment === 'production' || environment === 'test') {
    const allowedInTest =
      environment === 'test' && env.LOAD_TEST_ENV_FILE === 'true'
        ? ['.env.test.local', '.env.test']
        : [];
    const preExistingKeys = new Set(
      Object.entries(env)
        .filter(([, v]) => v !== undefined)
        .map(([k]) => k),
    );

    for (const dir of searchDirs) {
      for (const fileName of forbiddenCandidates) {
        const fullPath = resolve(dir, fileName);
        if (existsSync(fullPath)) {
          skippedEnvFiles.push(fullPath);
        }
      }
      for (const fileName of allowedInTest) {
        const fullPath = resolve(dir, fileName);
        if (!existsSync(fullPath)) continue;
        const parsed = parseDotEnvContent(readFileSync(fullPath, 'utf8'));
        assertFileEnvironmentMatchesRuntime(fullPath, parsed, environment);
        applyParsedEnv(env, parsed, preExistingKeys);
        envFilesLoaded.push(fullPath);
      }
    }

    return { environment, envFilesLoaded, skippedEnvFiles };
  }

  const allowedNames =
    environment === 'staging'
      ? ['.env.staging.local', '.env.staging']
      : options.includeDevFallbackDotEnv === false
        ? ['.env.development.local', '.env.development']
        : ['.env.development.local', '.env.development', '.env'];

  const preExistingKeys = new Set(
    Object.entries(env)
      .filter(([, v]) => v !== undefined)
      .map(([k]) => k),
  );

  for (const dir of searchDirs) {
    for (const fileName of forbiddenCandidates) {
      if (allowedNames.includes(fileName)) continue;
      const fullPath = resolve(dir, fileName);
      if (existsSync(fullPath)) {
        skippedEnvFiles.push(fullPath);
      }
    }

    for (const fileName of allowedNames) {
      const fullPath = resolve(dir, fileName);
      if (!existsSync(fullPath)) continue;
      const parsed = parseDotEnvContent(readFileSync(fullPath, 'utf8'));
      assertFileEnvironmentMatchesRuntime(fullPath, parsed, environment);
      applyParsedEnv(env, parsed, preExistingKeys);
      envFilesLoaded.push(fullPath);
    }
  }

  return { environment, envFilesLoaded, skippedEnvFiles };
}

function assertFileEnvironmentMatchesRuntime(
  filePath: string,
  parsed: Record<string, string>,
  expectedEnv: AppEnvironment,
): void {
  const fileNodeEnv = parsed.NODE_ENV?.trim().toLowerCase();
  if (fileNodeEnv && fileNodeEnv !== expectedEnv) {
    throw new Error(
      `Refusing to load "${filePath}": file declares NODE_ENV="${fileNodeEnv}" in "${expectedEnv}" runtime.`,
    );
  }
  const fileAppEnv = parsed.APP_ENV?.trim().toLowerCase();
  if (fileAppEnv && fileAppEnv !== expectedEnv) {
    throw new Error(
      `Refusing to load "${filePath}": file declares APP_ENV="${fileAppEnv}" in "${expectedEnv}" runtime.`,
    );
  }
  const fileDbEnv = parsed.DATABASE_ENV?.trim().toLowerCase();
  if (fileDbEnv && fileDbEnv !== expectedEnv) {
    throw new Error(
      `Refusing to load "${filePath}": file declares DATABASE_ENV="${fileDbEnv}" in "${expectedEnv}" runtime.`,
    );
  }
}

function applyParsedEnv(
  target: Record<string, string | undefined>,
  parsed: Record<string, string>,
  protectedKeys: Set<string>,
): void {
  for (const [key, value] of Object.entries(parsed)) {
    if (protectedKeys.has(key)) continue;
    if (target[key] === undefined) {
      target[key] = value;
    }
  }
}

export function parseSafeDatabaseTarget(rawUrl?: string): ParsedDatabaseTarget {
  if (!rawUrl || !rawUrl.trim()) {
    return {
      configured: false,
      validUrl: false,
      protocol: null,
      hostname: null,
      port: null,
      databaseName: null,
      schemaName: null,
      isLoopback: false,
      isLocalOnlyHost: false,
      safeTarget: null,
      usernameForChecks: null,
    };
  }

  try {
    const parsed = new URL(rawUrl.trim());
    const hostname = parsed.hostname.toLowerCase();
    const databaseName = parsed.pathname.replace(/^\/+/, '') || null;
    const schemaName = parsed.searchParams.get('schema')?.trim() || null;
    const isLoopback = LOOPBACK_HOSTS.has(hostname);
    const isLocalOnlyHost =
      LOCAL_ONLY_HOSTS.has(hostname) || hostname.endsWith('.local');
    const safeTarget = `${parsed.protocol}//${hostname}${parsed.port ? `:${parsed.port}` : ''}/${databaseName || ''}${schemaName ? `?schema=${schemaName}` : ''}`;

    return {
      configured: true,
      validUrl: ['postgresql:', 'postgres:'].includes(parsed.protocol) && Boolean(hostname),
      protocol: parsed.protocol,
      hostname: hostname || null,
      port: parsed.port || '5432',
      databaseName,
      schemaName,
      isLoopback,
      isLocalOnlyHost,
      safeTarget,
      usernameForChecks: parsed.username ? decodeURIComponent(parsed.username) : null,
    };
  } catch {
    return {
      configured: true,
      validUrl: false,
      protocol: null,
      hostname: null,
      port: null,
      databaseName: null,
      schemaName: null,
      isLoopback: false,
      isLocalOnlyHost: false,
      safeTarget: 'invalid-database-url',
      usernameForChecks: null,
    };
  }
}

function parseCsvHosts(raw?: string): string[] {
  if (!raw || !raw.trim()) return [];
  return raw
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
}

function sameDatabaseTarget(a: ParsedDatabaseTarget, b: ParsedDatabaseTarget): boolean {
  if (!a.validUrl || !b.validUrl) return false;
  return (
    a.hostname === b.hostname &&
    a.port === b.port &&
    (a.databaseName || 'postgres') === (b.databaseName || 'postgres') &&
    (a.schemaName || 'public') === (b.schemaName || 'public')
  );
}

function targetContainsToken(
  target: ParsedDatabaseTarget,
  pattern: RegExp,
): { matched: boolean; where: string | null } {
  const checks: Array<[string, string | null]> = [
    ['host', target.hostname],
    ['database name', target.databaseName],
    ['schema parameter', target.schemaName],
    // Never include username value in messages
    ['database credential role', target.usernameForChecks],
  ];
  for (const [label, value] of checks) {
    if (value && pattern.test(value)) {
      return { matched: true, where: label };
    }
  }
  return { matched: false, where: null };
}

/**
 * Validates strict separation between development, staging, test, and production
 * database configurations and credentials without ever logging secrets or passwords.
 */
export function inspectDatabaseIsolation(
  env: Record<string, string | undefined> = process.env,
  options: { requireUrl?: boolean } = {},
): DatabaseIsolationReport {
  const issues: string[] = [];
  const warnings: string[] = [];

  let environment: AppEnvironment = 'development';
  try {
    environment = resolveRuntimeEnvironment(env);
  } catch (err) {
    issues.push(err instanceof Error ? err.message : 'Invalid runtime environment configuration.');
  }

  let declaredDatabaseEnv: AppEnvironment | null = null;
  const rawDbEnv = env.DATABASE_ENV?.trim();
  if (rawDbEnv) {
    try {
      declaredDatabaseEnv = normalizeEnvironmentValue(rawDbEnv, 'DATABASE_ENV');
      if (declaredDatabaseEnv !== environment) {
        issues.push(
          `Database environment mismatch: DATABASE_ENV="${declaredDatabaseEnv}" cannot be used in "${environment}" mode.`,
        );
      }
    } catch (err) {
      issues.push(err instanceof Error ? err.message : 'Invalid DATABASE_ENV value.');
    }
  }

  const primary = parseSafeDatabaseTarget(env.DATABASE_URL);
  const requireUrl = options.requireUrl ?? environment === 'production';

  if (!primary.configured) {
    if (requireUrl) {
      issues.push(`DATABASE_URL is missing in "${environment}" environment.`);
    }
    return {
      environment,
      declaredDatabaseEnv,
      targetSafe: null,
      isLoopback: false,
      valid: issues.length === 0,
      issues,
      warnings,
    };
  }

  if (!primary.validUrl) {
    issues.push('DATABASE_URL must be a valid postgresql:// or postgres:// URL with a hostname.');
    return {
      environment,
      declaredDatabaseEnv,
      targetSafe: primary.safeTarget,
      isLoopback: false,
      valid: false,
      issues,
      warnings,
    };
  }

  // Optional allowlist / denylist controls (never print disallowed or actual creds)
  const allowedHosts = parseCsvHosts(env.DATABASE_ALLOWED_HOSTS);
  if (allowedHosts.length > 0 && primary.hostname && !allowedHosts.includes(primary.hostname)) {
    issues.push(
      `Database host "${primary.hostname}" is not listed in DATABASE_ALLOWED_HOSTS for "${environment}".`,
    );
  }

  const disallowedHosts = new Set([
    ...parseCsvHosts(env.DISALLOWED_DATABASE_HOSTS),
    ...(environment !== 'production' ? parseCsvHosts(env.PRODUCTION_DATABASE_HOST) : []),
    ...(environment === 'production' ? parseCsvHosts(env.DEV_DATABASE_HOST) : []),
    ...(environment === 'production' ? parseCsvHosts(env.STAGING_DATABASE_HOST) : []),
  ]);
  if (primary.hostname && disallowedHosts.has(primary.hostname)) {
    issues.push(
      `Database host "${primary.hostname}" is explicitly forbidden in "${environment}" mode.`,
    );
  }

  const peerUrlChecks: Array<[string, string | undefined]> =
    environment === 'production'
      ? [
          ['DEV_DATABASE_URL', env.DEV_DATABASE_URL],
          ['STAGING_DATABASE_URL', env.STAGING_DATABASE_URL],
          ['TEST_DATABASE_URL', env.TEST_DATABASE_URL],
          ['BATCH1_DATABASE_URL', env.BATCH1_DATABASE_URL],
        ]
      : environment === 'staging'
        ? [
            ['PRODUCTION_DATABASE_URL', env.PRODUCTION_DATABASE_URL],
            ['DEV_DATABASE_URL', env.DEV_DATABASE_URL],
            ['TEST_DATABASE_URL', env.TEST_DATABASE_URL],
          ]
        : [
            ['PRODUCTION_DATABASE_URL', env.PRODUCTION_DATABASE_URL],
            ['STAGING_DATABASE_URL', env.STAGING_DATABASE_URL],
          ];

  for (const [peerName, peerRaw] of peerUrlChecks) {
    if (!peerRaw?.trim()) continue;
    const peerTarget = parseSafeDatabaseTarget(peerRaw);
    if (sameDatabaseTarget(primary, peerTarget)) {
      issues.push(
        `Cross-environment collision: DATABASE_URL points to the same database target as ${peerName}.`,
      );
    }
  }

  if (environment === 'production') {
    if (primary.isLocalOnlyHost) {
      issues.push(
        `Production database cannot point to a local/development host (${primary.safeTarget}).`,
      );
    }
    const nonProdHit = targetContainsToken(primary, NON_PROD_IDENTIFIER_RE);
    if (nonProdHit.matched) {
      issues.push(
        `Production database ${nonProdHit.where} contains a non-production environment identifier.`,
      );
    }
  } else if (environment === 'development') {
    const prodHit = targetContainsToken(primary, PROD_IDENTIFIER_RE);
    if (prodHit.matched) {
      issues.push(
        `Development environment refuses database whose ${prodHit.where} indicates production.`,
      );
    }
    const stagingHit = targetContainsToken(primary, STAGING_IDENTIFIER_RE);
    if (stagingHit.matched) {
      issues.push(
        `Development environment refuses database whose ${stagingHit.where} indicates staging.`,
      );
    }
    if (!primary.isLoopback) {
      if (env.REQUIRE_LOCAL_DEV_DB === 'true') {
        issues.push(
          `REQUIRE_LOCAL_DEV_DB=true rejects non-local database host (${primary.safeTarget}) in development.`,
        );
      } else if (declaredDatabaseEnv !== 'development') {
        warnings.push(
          `Development mode is targeting a remote database without explicit DATABASE_ENV=development (${primary.safeTarget}). Verify this is an isolated development database branch and never production.`,
        );
      }
    }
  } else if (environment === 'staging') {
    const prodHit = targetContainsToken(primary, PROD_IDENTIFIER_RE);
    if (prodHit.matched) {
      issues.push(
        `Staging environment refuses database whose ${prodHit.where} indicates production.`,
      );
    }
    if (!primary.isLoopback) {
      const devHit = targetContainsToken(primary, DEV_TEST_IDENTIFIER_RE);
      if (devHit.matched) {
        issues.push(
          `Remote staging database ${devHit.where} contains a development/test identifier.`,
        );
      }
    }
  } else if (environment === 'test') {
    const prodOrStageHit = targetContainsToken(
      primary,
      /(^|[_\-.])(prod|production|staging|stage)($|[_\-.])/i,
    );
    if (prodOrStageHit.matched) {
      issues.push(
        `Test environment refuses database whose ${prodOrStageHit.where} indicates staging or production.`,
      );
    }
    if (!primary.isLoopback && env.TEST_ALLOW_REMOTE_DB !== 'true') {
      issues.push(
        `Test environment refuses non-local database host (${primary.safeTarget}). Use an isolated localhost test database.`,
      );
    }
  }

  return {
    environment,
    declaredDatabaseEnv,
    targetSafe: primary.safeTarget,
    isLoopback: primary.isLoopback,
    valid: issues.length === 0,
    issues,
    warnings,
  };
}

export function assertDatabaseEnvironmentIsolation(
  env: Record<string, string | undefined> = process.env,
  options: { requireUrl?: boolean } = {},
): DatabaseIsolationReport {
  const report = inspectDatabaseIsolation(env, options);
  if (!report.valid) {
    throw new Error(`Database environment isolation error: ${report.issues.join(' | ')}`);
  }
  return report;
}
