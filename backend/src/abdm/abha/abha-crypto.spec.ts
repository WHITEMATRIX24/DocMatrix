import { beforeAll, describe, expect, it, vi } from 'vitest';
import { constants, generateKeyPairSync, privateDecrypt, type KeyObject } from 'node:crypto';
import { AbhaCryptoError, encryptForAbha, parseAbdmPublicKey } from './abha-crypto.js';
import { ABHA_CERTIFICATE_PATH, AbhaPublicKeyProvider } from './abha-public-key.provider.js';
import type { IAbdmGatewayClient } from '../gateway/gateway.client.interface.js';

let pub: KeyObject;
let priv: KeyObject;
let pubPem: string;
const decrypt = (b64: string, key = priv) =>
  privateDecrypt({ key, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha1' }, Buffer.from(b64, 'base64')).toString('utf8');

beforeAll(() => {
  const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
  pub = pair.publicKey;
  priv = pair.privateKey;
  pubPem = pub.export({ type: 'spki', format: 'pem' }).toString();
});

describe('encryptForAbha', () => {
  it('produces base64 that only the private key opens, using OAEP with SHA-1', () => {
    const out = encryptForAbha('123456', pub);
    expect(out).toMatch(/^[A-Za-z0-9+/]+=*$/);
    expect(decrypt(out)).toBe('123456');
    // A different padding hash must not decrypt it.
    expect(() => privateDecrypt({ key: priv, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, Buffer.from(out, 'base64'))).toThrow();
  });

  it('is randomised: the same input encrypts differently each time', () => {
    expect(encryptForAbha('123456', pub)).not.toBe(encryptForAbha('123456', pub));
  });

  it('refuses empty input', () => {
    expect(() => encryptForAbha('', pub)).toThrow(AbhaCryptoError);
  });
});

describe('parseAbdmPublicKey', () => {
  it('accepts a PEM public key and a bare base64 body with or without line breaks', () => {
    const body = pubPem.replace(/-----[A-Z ]+-----/g, '').replace(/\s+/g, '');
    for (const input of [pubPem, body, body.match(/.{1,40}/g)!.join('\n')]) {
      expect(decrypt(encryptForAbha('x', parseAbdmPublicKey(input)))).toBe('x');
    }
  });

  it('rejects garbage, empty, non-RSA and too-small keys without echoing the input', () => {
    for (const bad of ['', '   ', 'not a key!!', '-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----']) {
      expect(() => parseAbdmPublicKey(bad)).toThrow(AbhaCryptoError);
    }
    const ec = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).publicKey.export({ type: 'spki', format: 'pem' }).toString();
    expect(() => parseAbdmPublicKey(ec)).toThrow(/not an RSA key/);
    const small = generateKeyPairSync('rsa', { modulusLength: 1024 }).publicKey.export({ type: 'spki', format: 'pem' }).toString();
    expect(() => parseAbdmPublicKey(small)).toThrow(/too weak/);
    try { parseAbdmPublicKey('secret-looking-garbage'); } catch (e) { expect(String(e)).not.toContain('secret-looking-garbage'); }
  });
});

describe('AbhaPublicKeyProvider', () => {
  const clientReturning = (body: unknown) => {
    const get = vi.fn(async () => ({ requestId: 'r', status: 200, body }));
    return { client: { get, post: vi.fn(), getAccessToken: vi.fn() } as unknown as IAbdmGatewayClient, get };
  };

  it('fetches once for the ABHA host with no clinic, caches, and shares concurrent fetches', async () => {
    const { client, get } = clientReturning({ publicKey: pubPem });
    const p = new AbhaPublicKeyProvider(client, 'https://abha.example.test/abha/api/');
    const [a, b] = await Promise.all([p.encrypt('1'), p.encrypt('2')]);
    expect(decrypt(a)).toBe('1');
    expect(decrypt(b)).toBe('2');
    await p.encrypt('3');
    expect(get).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledWith(`https://abha.example.test/abha/api${ABHA_CERTIFICATE_PATH}`, { clinicId: null });
  });

  it('refetches after the cache expires and on refresh()', async () => {
    const { client, get } = clientReturning({ data: { publicKey: pubPem } });
    let t = 1_000;
    const p = new AbhaPublicKeyProvider(client, 'https://abha.example.test', () => t);
    await p.getKey();
    t += 23 * 3600_000; await p.getKey();
    expect(get).toHaveBeenCalledTimes(1);
    t += 2 * 3600_000; await p.getKey();
    expect(get).toHaveBeenCalledTimes(2);
    await p.refresh();
    expect(get).toHaveBeenCalledTimes(3);
  });

  it('never caches a failure and reports an unexpected response shape', async () => {
    const { client, get } = clientReturning({ nope: true });
    const p = new AbhaPublicKeyProvider(client, 'https://abha.example.test');
    await expect(p.getKey()).rejects.toThrow(/unexpected shape/);
    await expect(p.getKey()).rejects.toThrow(/unexpected shape/);
    expect(get).toHaveBeenCalledTimes(2);
  });
});
