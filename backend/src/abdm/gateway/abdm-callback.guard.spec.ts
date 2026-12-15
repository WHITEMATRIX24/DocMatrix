import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import {
  ConflictException,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AbdmConfig } from '../abdm.config.js';
import { AbdmCallbackGuard } from './abdm-callback.guard.js';
import { AbdmGatewayTokenVerifier } from './gateway-token.verifier.js';

const config: AbdmConfig = {
  enabled: true,
  baseUrl: 'https://gateway.example.test',
  sessionPath: '/session',
  jwksPath: '/certs',
  tokenIssuer: '',
  abhaBaseUrl: 'https://abha.example.test',
  cmId: 'sbx',
  clientId: 'id',
  clientSecret: 'secret',
  callbackBaseUrl: 'https://tunnel.example.test',
};

const NOW = 1_800_000_000_000;
const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');

function makeKey(kid: string) {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid, use: 'sig', alg: 'RS256' };
  return { privateKey, jwk };
}

function token(
  privateKey: KeyObject,
  opts: { kid?: string; alg?: string; claims?: Record<string, unknown> } = {},
) {
  const header = { alg: opts.alg ?? 'RS256', typ: 'JWT', kid: opts.kid ?? 'k1' };
  const payload = { exp: NOW / 1000 + 600, ...opts.claims };
  const data = `${b64(header)}.${b64(payload)}`;
  const sig = sign('RSA-SHA256', Buffer.from(data), privateKey).toString('base64url');
  return `${data}.${sig}`;
}

function setup(cfg: AbdmConfig = config) {
  const key = makeKey('k1');
  const fetchImpl = vi.fn(
    async () =>
      new Response(JSON.stringify({ keys: [key.jwk] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
  );
  const verifier = new AbdmGatewayTokenVerifier(cfg, {
    fetchImpl: fetchImpl as unknown as typeof fetch,
    now: () => NOW,
  });
  const seen = new Set<string>();
  const log = {
    recordOutbound: vi.fn(),
    markOutbound: vi.fn(),
    claimInbound: vi.fn(async (id: string) => (seen.has(id) ? false : (seen.add(id), true))),
  };
  const guard = new AbdmCallbackGuard(cfg, verifier, log);
  return { key, fetchImpl, guard, log };
}

const ctx = (headers: Record<string, string>) => {
  const req: Record<string, unknown> = { headers };
  return {
    req,
    context: { switchToHttp: () => ({ getRequest: () => req }) } as never,
  };
};

const ok = { 'request-id': '2f1c9a52-8d5e-4b8a-9a43-5c7a1f0d1e11' };

describe('AbdmCallbackGuard', () => {
  let s: ReturnType<typeof setup>;
  beforeEach(() => {
    s = setup();
  });

  it('answers 404 when the integration is disabled', async () => {
    const { guard } = setup({ ...config, enabled: false });
    await expect(guard.canActivate(ctx({}).context)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('accepts a valid token and attaches the request context', async () => {
    const { req, context } = ctx({
      ...ok,
      authorization: `Bearer ${token(s.key.privateKey, { claims: { iss: 'x' } })}`,
    });
    await expect(s.guard.canActivate(context)).resolves.toBe(true);
    expect((req.abdm as { requestId: string }).requestId).toBe(ok['request-id']);
  });

  it('rejects missing Authorization or REQUEST-ID', async () => {
    const t = token(s.key.privateKey);
    const cases: Array<Record<string, string>> = [{}, ok, { authorization: `Bearer ${t}` }, { ...ok, authorization: t }];
    for (const headers of cases) {
      await expect(s.guard.canActivate(ctx(headers).context)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
    }
  });

  it('rejects a token signed by a different key', async () => {
    const other = makeKey('k1');
    await expect(
      s.guard.canActivate(
        ctx({ ...ok, authorization: `Bearer ${token(other.privateKey)}` }).context,
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('rejects an expired token', async () => {
    const expired = token(s.key.privateKey, { claims: { exp: NOW / 1000 - 3600 } });
    await expect(
      s.guard.canActivate(ctx({ ...ok, authorization: `Bearer ${expired}` }).context),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('rejects a token without exp', async () => {
    const noExp = token(s.key.privateKey, { claims: { exp: undefined } });
    await expect(
      s.guard.canActivate(ctx({ ...ok, authorization: `Bearer ${noExp}` }).context),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('rejects alg none and HS256 tokens', async () => {
    const none = `${b64({ alg: 'none', kid: 'k1' })}.${b64({ exp: NOW / 1000 + 600 })}.x`;
    const hs = token(s.key.privateKey, { alg: 'HS256' });
    for (const t of [none, hs]) {
      await expect(
        s.guard.canActivate(ctx({ ...ok, authorization: `Bearer ${t}` }).context),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    }
  });

  it('rejects an unknown key id and does not refetch keys more than once a minute', async () => {
    const t = token(s.key.privateKey, { kid: 'unknown' });
    const auth = { ...ok, authorization: `Bearer ${t}` };
    await expect(s.guard.canActivate(ctx(auth).context)).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(s.guard.canActivate(ctx(auth).context)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(s.fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('caches keys across valid requests', async () => {
    const authorization = `Bearer ${token(s.key.privateKey)}`;
    // distinct REQUEST-IDs: a repeated id is now rejected as a replay
    await s.guard.canActivate(ctx({ 'request-id': '11111111-1111-4111-8111-111111111111', authorization }).context);
    await s.guard.canActivate(ctx({ 'request-id': '22222222-2222-4222-8222-222222222222', authorization }).context);
    expect(s.fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('enforces the issuer when configured', async () => {
    const { key, guard } = setup({ ...config, tokenIssuer: 'https://issuer.example.test' });
    const good = token(key.privateKey, { claims: { iss: 'https://issuer.example.test' } });
    const bad = token(key.privateKey, { claims: { iss: 'https://evil.example.test' } });
    await expect(
      guard.canActivate(ctx({ ...ok, authorization: `Bearer ${good}` }).context),
    ).resolves.toBe(true);
    await expect(
      guard.canActivate(ctx({ ...ok, authorization: `Bearer ${bad}` }).context),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('rejects a replayed REQUEST-ID with 409', async () => {
    const auth = { ...ok, authorization: `Bearer ${token(s.key.privateKey)}` };
    await expect(s.guard.canActivate(ctx(auth).context)).resolves.toBe(true);
    await expect(s.guard.canActivate(ctx(auth).context)).rejects.toBeInstanceOf(ConflictException);
  });

  it('records the callback with its method and path', async () => {
    const { context, req } = ctx({ ...ok, authorization: `Bearer ${token(s.key.privateKey)}` });
    Object.assign(req, { method: 'POST', path: '/abdm/callbacks/scan-share' });
    await s.guard.canActivate(context);
    expect(s.log.claimInbound).toHaveBeenCalledWith(ok['request-id'], 'POST /abdm/callbacks/scan-share');
  });

  it('never writes to the log for unauthenticated calls', async () => {
    const other = makeKey('k1');
    await s.guard
      .canActivate(ctx({ ...ok, authorization: `Bearer ${token(other.privateKey)}` }).context)
      .catch(() => undefined);
    await s.guard.canActivate(ctx(ok).context).catch(() => undefined);
    expect(s.log.claimInbound).not.toHaveBeenCalled();
  });

  it('answers 503 when the callback cannot be recorded', async () => {
    s.log.claimInbound.mockRejectedValueOnce(new Error('db down'));
    await expect(
      s.guard.canActivate(ctx({ ...ok, authorization: `Bearer ${token(s.key.privateKey)}` }).context),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('uses one generic message so failures reveal nothing', async () => {
    const error = await s.guard
      .canActivate(ctx({ ...ok, authorization: 'Bearer a.b.c' }).context)
      .catch((e: Error) => e);
    expect((error as Error).message).toBe('Invalid ABDM callback credentials');
  });
});
