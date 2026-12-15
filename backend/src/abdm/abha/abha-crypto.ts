import { constants, createPublicKey, publicEncrypt, type KeyObject } from 'node:crypto';

/**
 * Encrypts sensitive ABHA inputs (Aadhaar number, mobile number, OTP, password)
 * for ABDM's ABHA v3 APIs: RSA-OAEP with SHA-1 (MGF1-SHA-1), base64 output.
 *
 * The padding rule comes from several community guides and a sandbox-tested
 * project, not from an official ABDM page: confirm it in the sandbox (TASKS P1-1).
 * Pure functions only; nothing here logs or stores plaintext.
 */
export class AbhaCryptoError extends Error {}

const MIN_RSA_BITS = 2048;

/**
 * Accepts what ABDM might return for its public key: a PEM public key, a PEM
 * certificate, or the bare base64 body of either (with or without line breaks).
 */
export function parseAbdmPublicKey(raw: string): KeyObject {
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (!text) throw new AbhaCryptoError('The ABDM public key is empty.');

  const candidates: string[] = [];
  if (text.includes('-----BEGIN')) {
    candidates.push(text);
  } else {
    const body = text.replace(/\s+/g, '');
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(body)) throw new AbhaCryptoError('The ABDM public key is not valid base64 or PEM.');
    const wrapped = body.match(/.{1,64}/g)!.join('\n');
    candidates.push(`-----BEGIN PUBLIC KEY-----\n${wrapped}\n-----END PUBLIC KEY-----`);
    candidates.push(`-----BEGIN CERTIFICATE-----\n${wrapped}\n-----END CERTIFICATE-----`);
  }

  let key: KeyObject | undefined;
  for (const pem of candidates) {
    try {
      key = createPublicKey(pem); // also accepts a certificate PEM
      break;
    } catch {
      /* try the next form */
    }
  }
  if (!key) throw new AbhaCryptoError('The ABDM public key could not be read.');
  if (key.asymmetricKeyType !== 'rsa') throw new AbhaCryptoError('The ABDM public key is not an RSA key.');
  const bits = key.asymmetricKeyDetails?.modulusLength ?? 0;
  if (bits < MIN_RSA_BITS) throw new AbhaCryptoError('The ABDM public key is too weak.');
  return key;
}

export function encryptForAbha(plaintext: string, key: KeyObject): string {
  if (typeof plaintext !== 'string' || plaintext.length === 0) {
    throw new AbhaCryptoError('There is nothing to encrypt.');
  }
  return publicEncrypt(
    { key, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha1' },
    Buffer.from(plaintext, 'utf8'),
  ).toString('base64');
}
