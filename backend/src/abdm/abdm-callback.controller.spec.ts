import { generateKeyPairSync, sign } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ABDM_CONFIG, type AbdmConfig } from './abdm.config.js';
import { AbdmCallbackController } from './abdm-callback.controller.js';
import { AbdmCallbackGuard } from './gateway/abdm-callback.guard.js';
import {
  ABDM_TOKEN_VERIFIER,
  AbdmGatewayTokenVerifier,
} from './gateway/gateway-token.verifier.js';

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

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1' };
const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');

function bearer() {
  const data = `${b64({ alg: 'RS256', kid: 'k1' })}.${b64({ exp: Math.floor(Date.now() / 1000) + 600 })}`;
  return `Bearer ${data}.${sign('RSA-SHA256', Buffer.from(data), privateKey).toString('base64url')}`;
}

async function boot(cfg: AbdmConfig): Promise<INestApplication> {
  const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ keys: [jwk] })));
  const moduleRef = await Test.createTestingModule({
    controllers: [AbdmCallbackController],
    providers: [
      { provide: ABDM_CONFIG, useValue: cfg },
      {
        provide: ABDM_TOKEN_VERIFIER,
        useValue: new AbdmGatewayTokenVerifier(cfg, {
          fetchImpl: fetchImpl as unknown as typeof fetch,
        }),
      },
      AbdmCallbackGuard,
    ],
  }).compile();
  const app = moduleRef.createNestApplication();
  await app.init();
  return app;
}

describe('AbdmCallbackController (HTTP wiring)', () => {
  let app: INestApplication | undefined;
  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  it('returns 404 for every callback route when ABDM is disabled', async () => {
    app = await boot({ ...config, enabled: false });
    await request(app.getHttpServer()).post('/abdm/callbacks/scan-share').expect(404);
  });

  it('returns 401 without credentials, without needing a DocMatrix login', async () => {
    app = await boot(config);
    await request(app.getHttpServer()).post('/abdm/callbacks/scan-share').expect(401);
  });

  it('returns 202 with an empty JSON body for an authentic gateway call', async () => {
    app = await boot(config);
    const res = await request(app.getHttpServer())
      .post('/abdm/callbacks/consents/hip/notify')
      .set('Authorization', bearer())
      .set('REQUEST-ID', '2f1c9a52-8d5e-4b8a-9a43-5c7a1f0d1e11')
      .send({ anything: 'ignored' })
      .expect(202);
    expect(res.body).toEqual({});
  });
});
