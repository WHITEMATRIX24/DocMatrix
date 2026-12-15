/**
 * ABDM (Ayushman Bharat Digital Mission) configuration.
 *
 * - The integration is OFF unless ABDM_ENABLED=true, so the app boots normally
 *   without credentials.
 * - When enabled, every required value is validated at startup (fail fast).
 * - Secret values are never included in error messages or in describeAbdmConfig().
 * - No endpoint URLs are hard-coded: confirm them in the ABDM sandbox
 *   documentation and set them in backend/.env.
 */

export type AbdmCmId = 'sbx' | 'abdm';

export interface AbdmConfig {
  enabled: boolean;
  /** Gateway base URL, e.g. the sandbox gateway host. */
  baseUrl: string;
  /** Path (relative to baseUrl) of the session-token endpoint. Confirm in the sandbox docs. */
  sessionPath: string;
  /** Path (relative to baseUrl) of the gateway's public-key set (JWKS) used to verify callbacks. */
  jwksPath: string;
  /** Expected "iss" claim on callback tokens; empty means the issuer is not checked. */
  tokenIssuer: string;
  /** ABHA enrolment/profile API base URL (separate host from the gateway). */
  abhaBaseUrl: string;
  /** X-CM-ID header value: 'sbx' for sandbox, 'abdm' for production. */
  cmId: AbdmCmId;
  clientId: string;
  clientSecret: string;
  /** Public HTTPS base URL that ABDM calls back (tunnel in development). */
  callbackBaseUrl: string;
}

export const ABDM_CONFIG = Symbol('ABDM_CONFIG');

const VALID_CM_IDS: readonly string[] = ['sbx', 'abdm'];

const DISABLED_CONFIG: AbdmConfig = Object.freeze({
  enabled: false,
  baseUrl: '',
  sessionPath: '',
  jwksPath: '',
  tokenIssuer: '',
  abhaBaseUrl: '',
  cmId: 'sbx',
  clientId: '',
  clientSecret: '',
  callbackBaseUrl: '',
});

function read(env: NodeJS.ProcessEnv, key: string): string {
  return (env[key] ?? '').trim();
}

function requireHttpsUrl(
  env: NodeJS.ProcessEnv,
  key: string,
  problems: string[],
): string {
  const value = read(env, key);
  if (!value) {
    problems.push(`${key} is required`);
    return '';
  }
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:') {
      problems.push(`${key} must use https`);
    }
    if (url.username || url.password) {
      problems.push(`${key} must not embed credentials`);
    }
  } catch {
    problems.push(`${key} is not a valid URL`);
    return '';
  }
  return value.replace(/\/+$/, '');
}

/**
 * Builds the ABDM configuration from environment variables.
 * Throws an Error listing every problem (never the secret values) when
 * ABDM_ENABLED=true and the configuration is incomplete or unsafe.
 */
export function loadAbdmConfig(
  env: NodeJS.ProcessEnv = process.env,
): AbdmConfig {
  if (read(env, 'ABDM_ENABLED').toLowerCase() !== 'true') {
    return DISABLED_CONFIG;
  }

  const problems: string[] = [];

  const baseUrl = requireHttpsUrl(env, 'ABDM_BASE_URL', problems);
  const abhaBaseUrl = requireHttpsUrl(env, 'ABDM_ABHA_BASE_URL', problems);
  const callbackBaseUrl = requireHttpsUrl(
    env,
    'ABDM_CALLBACK_BASE_URL',
    problems,
  );

  const sessionPath = read(env, 'ABDM_SESSION_PATH');
  if (!sessionPath.startsWith('/')) {
    problems.push('ABDM_SESSION_PATH is required and must start with /');
  }

  const jwksPath = read(env, 'ABDM_JWKS_PATH');
  if (!jwksPath.startsWith('/')) {
    problems.push('ABDM_JWKS_PATH is required and must start with /');
  }
  const tokenIssuer = read(env, 'ABDM_TOKEN_ISSUER');

  const clientId = read(env, 'ABDM_CLIENT_ID');
  if (!clientId) problems.push('ABDM_CLIENT_ID is required');

  const clientSecret = read(env, 'ABDM_CLIENT_SECRET');
  if (!clientSecret) problems.push('ABDM_CLIENT_SECRET is required');

  const cmId = read(env, 'ABDM_CM_ID') || 'sbx';
  if (!VALID_CM_IDS.includes(cmId)) {
    problems.push(`ABDM_CM_ID must be one of: ${VALID_CM_IDS.join(', ')}`);
  }

  if (problems.length > 0) {
    throw new Error(
      `ABDM Configuration Fatal Error: ${problems.join('; ')}. ` +
        'Set the values in backend/.env or unset ABDM_ENABLED.',
    );
  }

  return Object.freeze({
    enabled: true,
    baseUrl,
    sessionPath,
    jwksPath,
    tokenIssuer,
    abhaBaseUrl,
    cmId: cmId as AbdmCmId,
    clientId,
    clientSecret,
    callbackBaseUrl,
  });
}

/** Log-safe summary of the configuration: no client ID or secret. */
export function describeAbdmConfig(
  config: AbdmConfig,
): Record<string, string | boolean> {
  return {
    enabled: config.enabled,
    cmId: config.cmId,
    baseUrl: config.baseUrl,
    abhaBaseUrl: config.abhaBaseUrl,
    callbackBaseUrl: config.callbackBaseUrl,
    credentialsConfigured: Boolean(config.clientId && config.clientSecret),
  };
}
