const SENSITIVE_KEY_PATTERNS = [
  'password',
  'passwd',
  'token',
  'refreshtoken',
  'secret',
  'authorization',
  'creditcard',
  'cvv',
  'ssn',
  'aadhaar',
  'nationalid',
  'pan',
  'apikey',
  'api_key',
  'encryptionkey',
  'privatekey',
  'connectionstring',
  'database_url',
  'databaseurl',
  'redis_url',
  'redisurl',
  'webhook_key',
  'delivery_key',
  'accesskey',
];

const URL_CREDENTIALS_REGEX =
  /\b((?:https?|postgres(?:ql)?|rediss?|amqp|mongodb(?:\+srv)?|smtp):\/\/)([^\s/@]*:[^\s/@]*|[^:\s/@]+)@/gi;
const BEARER_OR_BASIC_REGEX = /\b(Bearer|Basic)\s+[A-Za-z0-9\-._~+/]+=*/gi;
const JWT_REGEX = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const AWS_ACCESS_KEY_REGEX = /\bAKIA[A-Z0-9]{16}\b/g;
const INLINE_SECRET_REGEX =
  /\b(password|secret|token|api[_-]?key|encryption[_-]?key|access[_-]?key)\s*([:=])\s*([^\s,;'"`]{6,})/gi;

/**
 * Scrubs credentials, inline connection strings, bearer headers, and tokens
 * from arbitrary strings before logging or external diagnostics.
 */
export function sanitizeSecretString(input: string): string {
  if (!input || typeof input !== 'string') return '';
  return input
    .replace(URL_CREDENTIALS_REGEX, '$1[REDACTED]@')
    .replace(BEARER_OR_BASIC_REGEX, '$1 [REDACTED]')
    .replace(JWT_REGEX, '[REDACTED_JWT]')
    .replace(AWS_ACCESS_KEY_REGEX, '[REDACTED_KEY]')
    .replace(INLINE_SECRET_REGEX, '$1$2[REDACTED]');
}

/**
 * Formats an endpoint URL for logs/diagnostics with credentials and query
 * parameters stripped so API tokens in query strings or userinfo never leak.
 */
export function sanitizeEndpointForDisplay(rawUrl?: string | null): string {
  if (!rawUrl || !rawUrl.trim()) return 'unconfigured';
  try {
    const parsed = new URL(rawUrl.trim());
    const portPart = parsed.port ? `:${parsed.port}` : '';
    const pathname = parsed.pathname === '/' ? '' : parsed.pathname;
    return `${parsed.protocol}//${parsed.hostname}${portPart}${pathname}`;
  } catch {
    return 'invalid-url';
  }
}

/**
 * Recursively sanitizes metadata objects and arrays for structured logging,
 * SIEM forwarding, and operational alerts.
 */
export function sanitizeMetadataValue(
  value: unknown,
  seen: WeakSet<object> = new WeakSet(),
  depth = 0,
): unknown {
  if (value === null || value === undefined) return value;
  if (depth > 8) return '[MAX_DEPTH]';

  if (typeof value === 'string') {
    if (value.startsWith('eyJ') && value.length > 30) {
      return '[REDACTED_JWT]';
    }
    return sanitizeSecretString(value);
  }

  if (typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }

  if (value instanceof Date) {
    return value.toISOString();
  }

  if (value instanceof Error) {
    return {
      name: value.name,
      message: sanitizeSecretString(value.message || ''),
    };
  }

  if (typeof value === 'bigint' || typeof value === 'symbol') {
    return value.toString();
  }

  if (typeof value !== 'object') {
    return '[Function]';
  }

  if (seen.has(value)) {
    return '[CIRCULAR]';
  }
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => sanitizeMetadataValue(item, seen, depth + 1));
  }

  const sanitized: Record<string, unknown> = {};
  for (const [key, entryValue] of Object.entries(value)) {
    const lowerKey = key.toLowerCase();
    if (typeof entryValue === 'string' && entryValue.startsWith('eyJ') && entryValue.length > 30) {
      sanitized[key] = '[REDACTED_JWT]';
    } else if (SENSITIVE_KEY_PATTERNS.some((pattern) => lowerKey.includes(pattern))) {
      sanitized[key] = '[REDACTED]';
    } else {
      sanitized[key] = sanitizeMetadataValue(entryValue, seen, depth + 1);
    }
  }
  return sanitized;
}
