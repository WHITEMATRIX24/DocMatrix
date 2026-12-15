import type { KeyObject } from 'node:crypto';
import type { IAbdmGatewayClient } from '../gateway/gateway.client.interface.js';
import { AbhaCryptoError, encryptForAbha, parseAbdmPublicKey } from './abha-crypto.js';

/** Relative to ABDM_ABHA_BASE_URL. UNCONFIRMED: check against the sandbox (TASKS P1-1). */
export const ABHA_CERTIFICATE_PATH = '/v3/profile/public/certificate';
const TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Fetches and caches ABDM's ABHA public key, and encrypts values with it.
 * The key rarely changes, so it is cached for a day; concurrent callers share one
 * fetch; a failed fetch is never cached. Call `refresh()` after an encryption
 * rejection that could mean the key rotated.
 */
export class AbhaPublicKeyProvider {
  private cached: { key: KeyObject; expiresAt: number } | null = null;
  private inflight: Promise<KeyObject> | null = null;

  constructor(
    private readonly client: IAbdmGatewayClient,
    private readonly abhaBaseUrl: string,
    private readonly now: () => number = Date.now,
  ) {}

  async getKey(): Promise<KeyObject> {
    if (this.cached && this.cached.expiresAt > this.now()) return this.cached.key;
    return this.refresh();
  }

  refresh(): Promise<KeyObject> {
    this.inflight ??= this.load().finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  async encrypt(plaintext: string): Promise<string> {
    return encryptForAbha(plaintext, await this.getKey());
  }

  private async load(): Promise<KeyObject> {
    const url = `${this.abhaBaseUrl.replace(/\/+$/, '')}${ABHA_CERTIFICATE_PATH}`;
    const result = await this.client.get(url, { clinicId: null });
    const raw = extractKey(result.body);
    const key = parseAbdmPublicKey(raw);
    this.cached = { key, expiresAt: this.now() + TTL_MS };
    return key;
  }
}

/** Response shape is unconfirmed: accept { publicKey } or { data: { publicKey } }, or a bare string. */
function extractKey(body: unknown): string {
  if (typeof body === 'string') return body;
  const b = body as { publicKey?: unknown; data?: { publicKey?: unknown } } | null;
  const value = b?.publicKey ?? b?.data?.publicKey;
  if (typeof value !== 'string') throw new AbhaCryptoError('The ABDM public key response had an unexpected shape.');
  return value;
}
