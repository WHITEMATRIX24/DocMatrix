/**
 * Contract for the ABDM gateway client (see docs/abdm/DESIGN.md section 4).
 *
 * DRAFT: the real implementation is not written yet. M1 code (ABHA) should
 * depend on this interface and mock it in tests until the implementation lands.
 * Do not change it without both owners agreeing.
 */

export interface AbdmRequestResult {
  /** UUID sent as the REQUEST-ID header; correlates the later callback. */
  requestId: string;
  /** HTTP status. 202 means accepted: the answer arrives on a callback. */
  status: number;
  /** Gateway response body; null on 202. */
  body: unknown;
}

/** Per-call context. `clinicId` is required so no call can forget the tenant. */
export interface AbdmCallOptions {
  /**
   * The clinic this call is made for; stored on the request log for tenant
   * isolation. Use null only for calls that belong to no clinic.
   */
  clinicId: string | null;
  /** Override the generated REQUEST-ID (e.g. to correlate a known callback). */
  requestId?: string;
}

export interface IAbdmGatewayClient {
  post(
    url: string,
    payload: unknown,
    options: AbdmCallOptions,
  ): Promise<AbdmRequestResult>;

  get(url: string, options: AbdmCallOptions): Promise<AbdmRequestResult>;

  /** Cached gateway access token (exposed for testing). */
  getAccessToken(): Promise<string>;
}

export const ABDM_GATEWAY_CLIENT = Symbol('ABDM_GATEWAY_CLIENT');
