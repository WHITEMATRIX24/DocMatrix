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

export interface IAbdmGatewayClient {
  post(
    url: string,
    payload: unknown,
    requestId?: string,
  ): Promise<AbdmRequestResult>;

  get(url: string, requestId?: string): Promise<AbdmRequestResult>;

  /** Cached gateway access token (exposed for testing). */
  getAccessToken(): Promise<string>;
}

export const ABDM_GATEWAY_CLIENT = Symbol('ABDM_GATEWAY_CLIENT');
