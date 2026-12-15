import { createPublicKey, verify, type KeyObject } from 'node:crypto';
import type { AbdmConfig } from '../abdm.config.js';

export const ABDM_TOKEN_VERIFIER = Symbol('ABDM_TOKEN_VERIFIER');

export interface AbdmTokenClaims {
  exp: number;
  iss?: string;
  [claim: string]: unknown;
}

export interface TokenVerifierOptions {
  fetchImpl?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
}

const CLOCK_SKEW_SECONDS = 30;
const JWKS_TTL_MS = 60 * 60 * 1000;
/** Do not refetch the key set more often than this, even for unknown key ids. */
const JWKS_MIN_REFETCH_MS = 60 * 1000;

function decodeJson(part: string): Record<string, unknown> {
  const value: unknown = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('not an object');
  }
  return value as Record<string, unknown>;
}

/**
 * Verifies bearer tokens that the ABDM gateway attaches to its callbacks.
 *
 * Only RS256 is accepted (never "none" or HMAC). The signature is checked
 * against the gateway's published public keys (JWKS), cached for an hour and
 * refreshed at most once a minute when an unknown key id appears.
 * Every failure throws a generic Error: callers must not echo details to clients.
 */
export class AbdmGatewayTokenVerifier {
  private keys = new Map<string, KeyObject>();
  private fetchedAt = 0;
  private inFlight?: Promise<void>;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly timeoutMs: number;

  constructor(
    private readonly config: AbdmConfig,
    options: TokenVerifierOptions = {},
  ) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? Date.now;
    this.timeoutMs = options.timeoutMs ?? 10_000;
  }

  async verify(token: string): Promise<AbdmTokenClaims> {
    const parts = token.split('.');
    if (parts.length !== 3 || parts.some((p) => !p)) {
      throw new Error('malformed token');
    }
    const [headerPart, payloadPart, signaturePart] = parts;

    const header = decodeJson(headerPart);
    if (header.alg !== 'RS256' || typeof header.kid !== 'string') {
      throw new Error('unsupported algorithm or missing key id');
    }

    const key = await this.keyFor(header.kid);
    const signatureOk = verify(
      'RSA-SHA256',
      Buffer.from(`${headerPart}.${payloadPart}`),
      key,
      Buffer.from(signaturePart, 'base64url'),
    );
    if (!signatureOk) throw new Error('bad signature');

    const claims = decodeJson(payloadPart) as AbdmTokenClaims;
    const nowSeconds = Math.floor(this.now() / 1000);
    if (typeof claims.exp !== 'number' || claims.exp + CLOCK_SKEW_SECONDS < nowSeconds) {
      throw new Error('token expired or missing exp');
    }
    if (typeof claims.nbf === 'number' && claims.nbf - CLOCK_SKEW_SECONDS > nowSeconds) {
      throw new Error('token not yet valid');
    }
    if (this.config.tokenIssuer && claims.iss !== this.config.tokenIssuer) {
      throw new Error('unexpected issuer');
    }
    return claims;
  }

  private async keyFor(kid: string): Promise<KeyObject> {
    const fresh = this.now() - this.fetchedAt < JWKS_TTL_MS;
    const cached = this.keys.get(kid);
    if (cached && fresh) return cached;

    const canRefetch = this.now() - this.fetchedAt >= JWKS_MIN_REFETCH_MS;
    if (!cached || !fresh) {
      if (canRefetch || !this.fetchedAt) await this.refresh();
    }
    const key = this.keys.get(kid);
    if (!key) throw new Error('unknown key id');
    return key;
  }

  private refresh(): Promise<void> {
    this.inFlight ??= this.loadKeys().finally(() => {
      this.inFlight = undefined;
    });
    return this.inFlight;
  }

  private async loadKeys(): Promise<void> {
    const url = new URL(this.config.jwksPath, this.config.baseUrl + '/');
    if (url.protocol !== 'https:') throw new Error('jwks must use https');
    const response = await this.fetchImpl(url.toString(), {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!response.ok) throw new Error(`jwks fetch failed (${response.status})`);
    const body = (await response.json()) as { keys?: unknown };
    if (!Array.isArray(body.keys)) throw new Error('jwks malformed');

    const next = new Map<string, KeyObject>();
    for (const jwk of body.keys as Array<Record<string, unknown>>) {
      if (jwk?.kty !== 'RSA' || typeof jwk.kid !== 'string') continue;
      try {
        next.set(jwk.kid, createPublicKey({ key: jwk as never, format: 'jwk' }));
      } catch {
        // skip keys we cannot parse
      }
    }
    this.keys = next;
    this.fetchedAt = this.now();
  }
}
