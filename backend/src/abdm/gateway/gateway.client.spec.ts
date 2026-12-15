import { describe, expect, it, vi } from 'vitest';
import type { AbdmConfig } from '../abdm.config.js';
import { AbdmGatewayClient, AbdmGatewayError } from './gateway.client.js';

const config: AbdmConfig = {
  enabled: true,
  baseUrl: 'https://gateway.example.test',
  sessionPath: '/session',
  jwksPath: '/certs',
  tokenIssuer: '',
  abhaBaseUrl: 'https://abha.example.test',
  cmId: 'sbx',
  clientId: 'client-id-value',
  clientSecret: 'super-secret-value',
  callbackBaseUrl: 'https://tunnel.example.test',
};

const CTX = { clinicId: 'clinic-1' };

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

const tokenResponse = (token = 'tok-1', expiresIn = 1800) =>
  json(200, { accessToken: token, expiresIn });

function make(
  responses: Array<Response | Error>,
  extra: { now?: () => number } = {},
) {
  const queue = [...responses];
  const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) => {
    const next = queue.shift();
    if (!next) throw new Error('unexpected fetch call');
    if (next instanceof Error) throw next;
    return next;
  });
  const sleep = vi.fn(async () => undefined);
  const client = new AbdmGatewayClient(config, {
    fetchImpl: fetchImpl as unknown as typeof fetch,
    sleep,
    ...extra,
  });
  return { client, fetchImpl, sleep };
}

const headersOf = (fetchImpl: ReturnType<typeof vi.fn>, call: number) =>
  (fetchImpl.mock.calls[call][1] as RequestInit).headers as Record<
    string,
    string
  >;

describe('AbdmGatewayClient', () => {
  it('refuses to run when the integration is disabled', async () => {
    const client = new AbdmGatewayClient({ ...config, enabled: false });
    await expect(client.post('/x', {}, CTX)).rejects.toThrow(/disabled/);
  });

  it('fetches a token, sends standard headers and returns the result', async () => {
    const { client, fetchImpl } = make([tokenResponse(), json(200, { ok: 1 })]);
    const result = await client.post('/things', { a: 1 }, { ...CTX, requestId: 'req-1' });

    expect(result).toEqual({ requestId: 'req-1', status: 200, body: { ok: 1 } });
    expect(fetchImpl.mock.calls[0][0]).toBe('https://gateway.example.test/session');
    expect(fetchImpl.mock.calls[1][0]).toBe('https://gateway.example.test/things');
    const h = headersOf(fetchImpl, 1);
    expect(h.Authorization).toBe('Bearer tok-1');
    expect(h['REQUEST-ID']).toBe('req-1');
    expect(h['X-CM-ID']).toBe('sbx');
    expect(h.TIMESTAMP).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z$/);
  });

  it('caches the token across calls and shares one in-flight token request', async () => {
    const { client, fetchImpl } = make([
      tokenResponse(),
      json(200, {}),
      json(200, {}),
      json(200, {}),
    ]);
    await Promise.all([client.post('/a', {}, CTX), client.post('/b', {}, CTX), client.get('/c', CTX)]);
    const sessionCalls = fetchImpl.mock.calls.filter((c) =>
      String(c[0]).endsWith('/session'),
    );
    expect(sessionCalls).toHaveLength(1);
  });

  it('refreshes the token shortly before it expires', async () => {
    let t = 1_000_000;
    const { client, fetchImpl } = make(
      [tokenResponse('tok-1', 100), json(200, {}), tokenResponse('tok-2', 100), json(200, {})],
      { now: () => t },
    );
    await client.post('/a', {}, CTX);
    t += 50_000; // 50s later, inside the 60s skew window
    await client.post('/b', {}, CTX);
    expect(headersOf(fetchImpl, 3).Authorization).toBe('Bearer tok-2');
  });

  it('re-authenticates once on 401', async () => {
    const { client, fetchImpl } = make([
      tokenResponse('old'),
      json(401, {}),
      tokenResponse('new'),
      json(200, { ok: true }),
    ]);
    const result = await client.post('/a', {}, CTX);
    expect(result.status).toBe(200);
    expect(headersOf(fetchImpl, 3).Authorization).toBe('Bearer new');
  });

  it('returns a second 401 instead of looping', async () => {
    const { client } = make([
      tokenResponse(),
      json(401, {}),
      tokenResponse(),
      json(401, {}),
    ]);
    expect((await client.post('/a', {}, CTX)).status).toBe(401);
  });

  it('retries 503 with backoff then succeeds', async () => {
    const { client, sleep } = make([
      tokenResponse(),
      json(503, {}),
      json(503, {}),
      json(200, { ok: true }),
    ]);
    expect((await client.post('/a', {}, CTX)).status).toBe(200);
    expect(sleep).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenNthCalledWith(1, 500);
    expect(sleep).toHaveBeenNthCalledWith(2, 1000);
  });

  it('gives up after max retries on network errors without leaking secrets', async () => {
    const { client } = make([
      tokenResponse(),
      new Error('boom super-secret-value'),
      new Error('boom'),
      new Error('boom'),
    ]);
    const error = await client.post('/a', {}, CTX).catch((e: Error) => e);
    expect(error).toBeInstanceOf(AbdmGatewayError);
    expect((error as Error).message).not.toContain('super-secret-value');
  });

  it('returns a null body for 202 Accepted', async () => {
    const { client } = make([tokenResponse(), new Response(null, { status: 202 })]);
    expect(await client.post('/a', {}, { ...CTX, requestId: 'r' })).toEqual({
      requestId: 'r',
      status: 202,
      body: null,
    });
  });

  it('fails clearly on a failed or malformed session response', async () => {
    await expect(make([json(500, {})]).client.getAccessToken()).rejects.toThrow(
      /status 500/,
    );
    await expect(
      make([json(200, { accessToken: 'x' })]).client.getAccessToken(),
    ).rejects.toThrow(/malformed/);
  });

  describe('with a request log', () => {
    function withLog(responses: Array<Response | Error>) {
      const log = {
        recordOutbound: vi.fn(async () => undefined),
        markOutbound: vi.fn(async () => undefined),
        claimInbound: vi.fn(),
      };
      const queue = [...responses];
      const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) => {
        const next = queue.shift();
        if (!next) throw new Error('unexpected fetch call');
        if (next instanceof Error) throw next;
        return next;
      });
      const client = new AbdmGatewayClient(config, {
        fetchImpl: fetchImpl as unknown as typeof fetch,
        sleep: async () => undefined,
        requestLog: log,
      });
      return { client, log, fetchImpl };
    }

    it('records the call once before sending, even across retries, and marks 202 as PENDING', async () => {
      const { client, log } = withLog([
        tokenResponse(),
        json(503, {}),
        new Response(null, { status: 202 }),
      ]);
      await client.post('/links/add', { secret: 'patient data' }, { ...CTX, requestId: 'req-1' });
      expect(log.recordOutbound).toHaveBeenCalledTimes(1);
      expect(log.recordOutbound).toHaveBeenCalledWith('req-1', 'POST /links/add', 'clinic-1');
      expect(log.markOutbound).toHaveBeenCalledWith('req-1', 'PENDING', 202);
      // bodies are never passed to the log
      expect(JSON.stringify(log.recordOutbound.mock.calls)).not.toContain('patient data');
    });

    it('marks other 2xx as ACKNOWLEDGED and errors as FAILED', async () => {
      const a = withLog([tokenResponse(), json(200, {})]);
      await a.client.get('/x', { ...CTX, requestId: 'r1' });
      expect(a.log.markOutbound).toHaveBeenCalledWith('r1', 'ACKNOWLEDGED', 200);

      const b = withLog([tokenResponse(), json(400, {})]);
      await b.client.get('/x', { ...CTX, requestId: 'r2' });
      expect(b.log.markOutbound).toHaveBeenCalledWith('r2', 'FAILED', 400);

      const c = withLog([tokenResponse(), new Error('net'), new Error('net'), new Error('net')]);
      await expect(c.client.get('/x', { ...CTX, requestId: 'r3' })).rejects.toBeInstanceOf(AbdmGatewayError);
      expect(c.log.markOutbound).toHaveBeenCalledWith('r3', 'FAILED', null);
    });

    it('does not send when the call cannot be recorded (e.g. duplicate REQUEST-ID)', async () => {
      const { client, log, fetchImpl } = withLog([tokenResponse(), json(200, {})]);
      log.recordOutbound.mockRejectedValueOnce(Object.assign(new Error('dup'), { code: 'P2002' }));
      await expect(client.post('/x', {}, { ...CTX, requestId: 'dup' })).rejects.toThrow(/not sent/);
      expect(fetchImpl).not.toHaveBeenCalled();
    });

    it('passes the clinic of each call to the log, and accepts an explicit null', async () => {
      const a = withLog([tokenResponse(), json(200, {})]);
      await a.client.get('/x', { clinicId: 'clinic-9', requestId: 'c9' });
      expect(a.log.recordOutbound).toHaveBeenCalledWith('c9', 'GET /x', 'clinic-9');

      const b = withLog([tokenResponse(), json(200, {})]);
      await b.client.get('/x', { clinicId: null, requestId: 'c0' });
      expect(b.log.recordOutbound).toHaveBeenCalledWith('c0', 'GET /x', null);
    });

    it('refuses a call that does not state a clinicId, without sending or recording it', async () => {
      const { client, log, fetchImpl } = withLog([tokenResponse(), json(200, {})]);
      const untyped = client as unknown as { get(url: string, o?: unknown): Promise<unknown> };
      await expect(untyped.get('/x')).rejects.toThrow(/clinicId/);
      await expect(untyped.get('/x', {})).rejects.toThrow(/clinicId/);
      expect(log.recordOutbound).not.toHaveBeenCalled();
      expect(fetchImpl).not.toHaveBeenCalled();
    });

    it('still returns the result when updating the log fails', async () => {
      const { client, log } = withLog([tokenResponse(), json(200, { ok: 1 })]);
      log.markOutbound.mockRejectedValueOnce(new Error('db down'));
      await expect(client.get('/x', { ...CTX, requestId: 'r' })).resolves.toMatchObject({ status: 200 });
    });
  });

  it('rejects non-https absolute URLs', async () => {
    const { client, fetchImpl } = make([]);
    await expect(client.get('http://evil.example.test/x', CTX)).rejects.toThrow(/https/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
