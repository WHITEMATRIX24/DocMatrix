import { describe, expect, it } from 'vitest';
import { describeAbdmConfig, loadAbdmConfig } from './abdm.config.js';

const valid = {
  ABDM_ENABLED: 'true',
  ABDM_BASE_URL: 'https://gateway.example.test/',
  ABDM_SESSION_PATH: '/session/path',
  ABDM_JWKS_PATH: '/certs',
  ABDM_ABHA_BASE_URL: 'https://abha.example.test',
  ABDM_CALLBACK_BASE_URL: 'https://tunnel.example.test',
  ABDM_CLIENT_ID: 'client-id-value',
  ABDM_CLIENT_SECRET: 'super-secret-value',
  ABDM_CM_ID: 'sbx',
} as NodeJS.ProcessEnv;

describe('loadAbdmConfig', () => {
  it('is disabled and needs no values when ABDM_ENABLED is unset', () => {
    expect(loadAbdmConfig({} as NodeJS.ProcessEnv).enabled).toBe(false);
  });

  it('is disabled for any value other than "true"', () => {
    expect(
      loadAbdmConfig({ ABDM_ENABLED: 'yes' } as NodeJS.ProcessEnv).enabled,
    ).toBe(false);
  });

  it('loads a valid config and strips trailing slashes', () => {
    const config = loadAbdmConfig(valid);
    expect(config.enabled).toBe(true);
    expect(config.baseUrl).toBe('https://gateway.example.test');
    expect(config.cmId).toBe('sbx');
  });

  it('defaults the CM id to sbx', () => {
    const env = { ...valid } as NodeJS.ProcessEnv;
    delete env.ABDM_CM_ID;
    expect(loadAbdmConfig(env).cmId).toBe('sbx');
  });

  it('lists every missing value when enabled', () => {
    expect(() =>
      loadAbdmConfig({ ABDM_ENABLED: 'true' } as NodeJS.ProcessEnv),
    ).toThrow(/ABDM_BASE_URL is required.*ABDM_CLIENT_SECRET is required/);
  });

  it('rejects non-https and credential-bearing URLs', () => {
    expect(() =>
      loadAbdmConfig({
        ...valid,
        ABDM_BASE_URL: 'http://gateway.example.test',
      } as NodeJS.ProcessEnv),
    ).toThrow(/ABDM_BASE_URL must use https/);
    expect(() =>
      loadAbdmConfig({
        ...valid,
        ABDM_CALLBACK_BASE_URL: 'https://user:pw@tunnel.example.test',
      } as NodeJS.ProcessEnv),
    ).toThrow(/must not embed credentials/);
  });

  it('rejects an unknown CM id', () => {
    expect(() =>
      loadAbdmConfig({ ...valid, ABDM_CM_ID: 'prod' } as NodeJS.ProcessEnv),
    ).toThrow(/ABDM_CM_ID must be one of/);
  });

  it('never leaks the secret in errors or the log-safe summary', () => {
    let message = '';
    try {
      loadAbdmConfig({
        ...valid,
        ABDM_BASE_URL: 'http://bad',
      } as NodeJS.ProcessEnv);
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).not.toContain('super-secret-value');
    const summary = JSON.stringify(describeAbdmConfig(loadAbdmConfig(valid)));
    expect(summary).not.toContain('super-secret-value');
    expect(summary).not.toContain('client-id-value');
  });
});
