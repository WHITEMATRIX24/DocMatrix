import type { Request, Response, NextFunction } from 'express';
import { sanitizeEndpointForDisplay } from '../security/log-sanitizer.js';

export interface HstsOptions {
  maxAge: number;
  includeSubDomains: boolean;
  preload: boolean;
}

export interface TransportSecurityReport {
  enforced: boolean;
  trustProxySetting: boolean | number | string | string[];
  hstsMaxAgeSeconds: number | null;
  hstsIncludeSubDomains: boolean;
  hstsPreload: boolean;
  publicApiEndpoint: string;
  cookieSameSite: 'lax' | 'strict' | 'none';
  cookieSecure: boolean;
  tlsVerificationDisabled: boolean;
  issues: string[];
}

const VALID_HOST_HEADER_RE = /^[a-z0-9.-]+(?::\d{1,5})?$/i;
const LOOPBACK_REMOTE_ADDRS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const INTERNAL_HEALTH_PATHS = new Set(['/health/live', '/health/ready']);
const MIN_PROD_HSTS_MAX_AGE = 31536000;

/**
 * Resolves Express's `trust proxy` configuration fail-safely without ever
 * permitting unrestricted wildcard (`trust proxy: true`) header spoofing.
 */
export function resolveTrustProxySetting(
  rawTrustedProxies: string | undefined = process.env.TRUSTED_PROXIES,
  nodeEnv: string | undefined = process.env.NODE_ENV,
): boolean | number | string | string[] {
  const trimmed = rawTrustedProxies?.trim();
  if (!trimmed) {
    return nodeEnv === 'production' ? false : 'loopback';
  }
  const lower = trimmed.toLowerCase();
  if (lower === 'false' || lower === '0') {
    return false;
  }
  if (lower === 'true') {
    return 'loopback';
  }
  if (/^\d+$/.test(trimmed)) {
    const hops = Number(trimmed);
    return Number.isInteger(hops) && hops > 0 ? hops : false;
  }
  if (trimmed.includes(',')) {
    const entries = trimmed
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean);
    return entries.length > 0 ? entries : false;
  }
  return trimmed;
}

/**
 * Resolves HSTS policy options. Never emits HSTS outside production so local
 * development and staging HTTP drills remain functional.
 */
export function resolveHstsOptions(env: NodeJS.ProcessEnv = process.env): HstsOptions | false {
  if (env.NODE_ENV !== 'production') {
    return false;
  }
  const rawMaxAge = env.HSTS_MAX_AGE_SECONDS?.trim();
  const parsedMaxAge = rawMaxAge ? Number(rawMaxAge) : MIN_PROD_HSTS_MAX_AGE;
  const maxAge =
    Number.isInteger(parsedMaxAge) && parsedMaxAge >= MIN_PROD_HSTS_MAX_AGE
      ? parsedMaxAge
      : MIN_PROD_HSTS_MAX_AGE;
  return {
    maxAge,
    includeSubDomains: env.HSTS_INCLUDE_SUBDOMAINS !== 'false',
    // Preload stays opt-in until every subdomain is verified on HTTPS.
    preload: env.HSTS_PRELOAD === 'true',
  };
}

export function formatHstsHeader(options: HstsOptions): string {
  const parts = [`max-age=${options.maxAge}`];
  if (options.includeSubDomains) parts.push('includeSubDomains');
  if (options.preload) parts.push('preload');
  return parts.join('; ');
}

function parseOptionalHttpsUrl(raw: string | undefined, name: string, isProd: boolean, issues: string[]): URL | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.username || parsed.password) {
      issues.push(`${name} must not contain embedded URL credentials.`);
      return null;
    }
    if (isProd && parsed.protocol !== 'https:') {
      issues.push(`${name} must use HTTPS without URL credentials.`);
      return null;
    }
    return parsed;
  } catch {
    issues.push(`${name} is not a valid URL.`);
    return null;
  }
}

export function validateTransportSecurityConfig(env: NodeJS.ProcessEnv = process.env): TransportSecurityReport {
  const isProd = env.NODE_ENV === 'production';
  const issues: string[] = [];
  const tlsVerificationDisabled = env.NODE_TLS_REJECT_UNAUTHORIZED === '0';
  if (isProd && tlsVerificationDisabled) {
    issues.push('NODE_TLS_REJECT_UNAUTHORIZED=0 is prohibited in production.');
  }
  if (isProd && env.ENFORCE_HTTPS === 'false') {
    issues.push('ENFORCE_HTTPS=false is prohibited in production.');
  }

  const publicApiUrl = parseOptionalHttpsUrl(env.PUBLIC_API_URL, 'PUBLIC_API_URL', isProd, issues);

  const rawMaxAge = env.HSTS_MAX_AGE_SECONDS?.trim();
  if (rawMaxAge) {
    const parsedMaxAge = Number(rawMaxAge);
    if (!Number.isInteger(parsedMaxAge) || parsedMaxAge < (isProd ? MIN_PROD_HSTS_MAX_AGE : 0)) {
      issues.push(`HSTS_MAX_AGE_SECONDS must be an integer >= ${MIN_PROD_HSTS_MAX_AGE} in production.`);
    }
  }

  const rawSameSite = env.COOKIE_SAME_SITE?.trim().toLowerCase();
  let cookieSameSite: 'lax' | 'strict' | 'none' = isProd ? 'none' : 'lax';
  if (rawSameSite) {
    if (rawSameSite === 'lax' || rawSameSite === 'strict' || rawSameSite === 'none') {
      cookieSameSite = rawSameSite;
    } else {
      issues.push('COOKIE_SAME_SITE must be one of lax, strict, or none.');
    }
  }
  const cookieSecure = isProd || cookieSameSite === 'none' || env.COOKIE_SECURE === 'true';

  const hsts = resolveHstsOptions(env);
  return {
    enforced: isProd,
    trustProxySetting: resolveTrustProxySetting(env.TRUSTED_PROXIES, env.NODE_ENV),
    hstsMaxAgeSeconds: hsts ? hsts.maxAge : null,
    hstsIncludeSubDomains: hsts ? hsts.includeSubDomains : false,
    hstsPreload: hsts ? hsts.preload : false,
    publicApiEndpoint: publicApiUrl ? sanitizeEndpointForDisplay(publicApiUrl.toString()) : 'request-host',
    cookieSameSite,
    cookieSecure,
    tlsVerificationDisabled,
    issues,
  };
}

/**
 * Allows direct container-local loopback health checks (such as Docker HEALTHCHECK
 * hitting 127.0.0.1 without TLS) while still blocking/redirecting external or
 * reverse-proxied plain HTTP health requests.
 */
export function isInternalLoopbackHealthCheck(req: Request): boolean {
  const rawPath = (req.path || req.originalUrl || req.url || '').split('?')[0];
  if (!INTERNAL_HEALTH_PATHS.has(rawPath)) {
    return false;
  }
  const remoteAddr = req.socket?.remoteAddress || '';
  if (!LOOPBACK_REMOTE_ADDRS.has(remoteAddr)) {
    return false;
  }
  // If a reverse proxy added X-Forwarded-Proto: http, treat it as an external HTTP request.
  const fwdProto = String(req.headers?.['x-forwarded-proto'] || '').trim().toLowerCase();
  if (fwdProto === 'http') {
    return false;
  }
  return true;
}

function resolveSafeRedirectHost(req: Request, env: NodeJS.ProcessEnv): string | null {
  const rawCanonical = env.PUBLIC_API_URL?.trim();
  if (rawCanonical) {
    try {
      const parsed = new URL(rawCanonical);
      if (parsed.protocol === 'https:' && !parsed.username && !parsed.password && parsed.host) {
        return parsed.host;
      }
    } catch {
      return null;
    }
  }

  const rawAllowedHosts = env.ALLOWED_API_HOSTS?.trim();
  const rawHostHeader = String(req.headers?.host || '').trim();
  if (!rawHostHeader || !VALID_HOST_HEADER_RE.test(rawHostHeader)) {
    return null;
  }
  if (rawAllowedHosts) {
    const allowed = new Set(
      rawAllowedHosts
        .split(',')
        .map((h) => h.trim().toLowerCase())
        .filter(Boolean),
    );
    const bareHost = rawHostHeader.split(':')[0].toLowerCase();
    if (!allowed.has(rawHostHeader.toLowerCase()) && !allowed.has(bareHost)) {
      return null;
    }
  }
  return rawHostHeader;
}

/**
 * Enforces HTTPS in production (direct TLS or via a trusted reverse proxy).
 * - Redirects safe idempotent GET/HEAD requests with 308 Permanent Redirect.
 * - Rejects non-GET/HEAD requests with 426 Upgrade Required so plaintext credentials
 *   and request payloads are never replayed or downgraded.
 * - Preserves local development, staging drills, and direct internal loopback probes.
 */
export function createProductionHttpsMiddleware(env: NodeJS.ProcessEnv = process.env) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (env.NODE_ENV !== 'production') {
      return next();
    }

    if (req.secure || isInternalLoopbackHealthCheck(req)) {
      return next();
    }

    res.setHeader('Cache-Control', 'no-store');
    const safeHost = resolveSafeRedirectHost(req, env);
    if (!safeHost) {
      return res.status(400).json({
        statusCode: 400,
        message: 'Invalid or untrusted Host header for HTTPS redirect.',
      });
    }

    const method = (req.method || 'GET').toUpperCase();
    if (method === 'GET' || method === 'HEAD') {
      const requestPath = req.originalUrl || req.url || '/';
      const normalizedPath = requestPath.startsWith('/') ? requestPath : `/${requestPath}`;
      return res.redirect(308, `https://${safeHost}${normalizedPath}`);
    }

    res.setHeader('Upgrade', 'TLS/1.2');
    return res.status(426).json({
      statusCode: 426,
      message: 'HTTPS is required for all production API requests.',
    });
  };
}
