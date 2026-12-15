import { randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import type { AbdmConfig } from '../abdm.config.js';
import type { AbdmOutboundStatus, IAbdmRequestLog } from './gateway-request.log.js';
import type {
  AbdmCallOptions,
  AbdmRequestResult,
  IAbdmGatewayClient,
} from './gateway.client.interface.js';

export class AbdmGatewayError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'AbdmGatewayError';
  }
}

export interface GatewayClientOptions {
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  timeoutMs?: number;
  maxRetries?: number;
  /** Persists each outgoing call (see AbdmGatewayRequestLog). Optional for tests. */
  requestLog?: IAbdmRequestLog;
}

const RETRYABLE_STATUS = new Set([429, 502, 503, 504]);

function outboundStatus(httpStatus: number): AbdmOutboundStatus {
  if (httpStatus === 202) return 'PENDING'; // answer arrives on a callback
  if (httpStatus >= 200 && httpStatus < 300) return 'ACKNOWLEDGED';
  return 'FAILED';
}
/** Refresh the token this long before it really expires. */
const EXPIRY_SKEW_MS = 60_000;

/**
 * Authenticated client for the ABDM gateway.
 *
 * - Caches the session token and refreshes it shortly before expiry; concurrent
 *   callers share one in-flight token request.
 * - Adds Authorization, REQUEST-ID, TIMESTAMP and X-CM-ID headers.
 * - Re-authenticates once on 401; retries 429/502/503/504 with backoff.
 * - Never logs or includes credentials or tokens in errors.
 * - With a requestLog, records every call as PENDING before sending it (one row
 *   per REQUEST-ID, shared by retries; the call is NOT sent if it cannot be
 *   recorded) and stores the outcome: 202 stays PENDING until the callback
 *   arrives, other 2xx becomes ACKNOWLEDGED, anything else FAILED.
 *   Request and response bodies are never stored.
 */
export class AbdmGatewayClient implements IAbdmGatewayClient {
  private token?: { value: string; expiresAt: number };
  private inFlight?: Promise<string>;
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly requestLog?: IAbdmRequestLog;
  private readonly logger = new Logger('AbdmGatewayClient');

  constructor(
    private readonly config: AbdmConfig,
    options: GatewayClientOptions = {},
  ) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.sleep =
      options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.now = options.now ?? Date.now;
    this.timeoutMs = options.timeoutMs ?? 15_000;
    this.maxRetries = options.maxRetries ?? 2;
    this.requestLog = options.requestLog;
  }

  async getAccessToken(): Promise<string> {
    this.assertEnabled();
    if (this.token && this.now() < this.token.expiresAt - EXPIRY_SKEW_MS) {
      return this.token.value;
    }
    this.inFlight ??= this.fetchToken().finally(() => {
      this.inFlight = undefined;
    });
    return this.inFlight;
  }

  post(
    url: string,
    payload: unknown,
    options: AbdmCallOptions,
  ): Promise<AbdmRequestResult> {
    return this.send('POST', url, options, payload);
  }

  get(url: string, options: AbdmCallOptions): Promise<AbdmRequestResult> {
    return this.send('GET', url, options);
  }

  private assertEnabled(): void {
    if (!this.config.enabled) {
      throw new AbdmGatewayError(
        'ABDM integration is disabled (ABDM_ENABLED is not true)',
      );
    }
  }

  private headers(requestId: string, token?: string): Record<string, string> {
    return {
      'Content-Type': 'application/json',
      'REQUEST-ID': requestId,
      TIMESTAMP: new Date(this.now()).toISOString(),
      'X-CM-ID': this.config.cmId,
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    };
  }

  /** Resolves a path against the gateway base URL; only https is allowed. */
  private resolve(pathOrUrl: string): string {
    let url: URL;
    try {
      url = new URL(pathOrUrl, this.config.baseUrl + '/');
    } catch {
      throw new AbdmGatewayError('Invalid ABDM request URL');
    }
    if (url.protocol !== 'https:') {
      throw new AbdmGatewayError('ABDM requests must use https');
    }
    return url.toString();
  }

  private async fetchToken(): Promise<string> {
    const response = await this.fetchImpl(
      this.resolve(this.config.sessionPath),
      {
        method: 'POST',
        headers: this.headers(randomUUID()),
        body: JSON.stringify({
          clientId: this.config.clientId,
          clientSecret: this.config.clientSecret,
          grantType: 'client_credentials',
        }),
        signal: AbortSignal.timeout(this.timeoutMs),
      },
    );
    if (!response.ok) {
      throw new AbdmGatewayError(
        `ABDM session request failed with status ${response.status}`,
        response.status,
      );
    }
    const body = (await response.json().catch(() => null)) as {
      accessToken?: unknown;
      expiresIn?: unknown;
    } | null;
    const expiresIn = Number(body?.expiresIn);
    if (
      typeof body?.accessToken !== 'string' ||
      !body.accessToken ||
      !Number.isFinite(expiresIn) ||
      expiresIn <= 0
    ) {
      throw new AbdmGatewayError('ABDM session response was malformed');
    }
    this.token = {
      value: body.accessToken,
      expiresAt: this.now() + expiresIn * 1000,
    };
    return this.token.value;
  }

  private async send(
    method: 'GET' | 'POST',
    pathOrUrl: string,
    options: AbdmCallOptions,
    payload?: unknown,
  ): Promise<AbdmRequestResult> {
    this.assertEnabled();
    if (options?.clinicId === undefined) {
      // Guards plain-JS or `any` callers; the type already requires it.
      throw new AbdmGatewayError('ABDM calls must state a clinicId (or null)');
    }
    const requestId = options.requestId ?? randomUUID();
    const url = this.resolve(pathOrUrl);

    if (this.requestLog) {
      const operation = `${method} ${new URL(url).pathname}`;
      try {
        await this.requestLog.recordOutbound(requestId, operation, options.clinicId);
      } catch {
        // Without a record the callback could not be correlated: do not send.
        throw new AbdmGatewayError(
          'ABDM request could not be recorded (duplicate REQUEST-ID or storage failure); not sent',
        );
      }
    }

    try {
      const result = await this.exchange(method, url, requestId, payload);
      await this.markOutbound(requestId, outboundStatus(result.status), result.status);
      return result;
    } catch (error) {
      await this.markOutbound(requestId, 'FAILED', null);
      throw error;
    }
  }

  /** Records the outcome; a logging failure never hides the call's own result. */
  private async markOutbound(
    requestId: string,
    status: AbdmOutboundStatus,
    httpStatus: number | null,
  ): Promise<void> {
    if (!this.requestLog) return;
    try {
      await this.requestLog.markOutbound(requestId, status, httpStatus);
    } catch {
      this.logger.warn(`Could not update ABDM request log for ${requestId}`);
    }
  }

  /** Sends one logical request, with re-authentication and retries. */
  private async exchange(
    method: 'GET' | 'POST',
    url: string,
    requestId: string,
    payload?: unknown,
  ): Promise<AbdmRequestResult> {
    let reauthenticated = false;

    for (let attempt = 0; ; attempt++) {
      const token = await this.getAccessToken();
      let response: Response;
      try {
        response = await this.fetchImpl(url, {
          method,
          headers: this.headers(requestId, token),
          body: method === 'POST' ? JSON.stringify(payload ?? {}) : undefined,
          signal: AbortSignal.timeout(this.timeoutMs),
        });
      } catch {
        if (attempt < this.maxRetries) {
          await this.sleep(this.backoff(attempt));
          continue;
        }
        throw new AbdmGatewayError('ABDM gateway request failed (network)');
      }

      if (response.status === 401 && !reauthenticated) {
        reauthenticated = true;
        this.token = undefined;
        continue;
      }
      if (RETRYABLE_STATUS.has(response.status) && attempt < this.maxRetries) {
        await this.sleep(this.backoff(attempt));
        continue;
      }

      const body =
        response.status === 202 || response.status === 204
          ? null
          : await response.json().catch(() => null);
      return { requestId, status: response.status, body };
    }
  }

  private backoff(attempt: number): number {
    return 500 * 2 ** attempt;
  }
}
