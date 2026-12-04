import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { validateFrontendApiRouting } from '../src/config/apiRouting.mjs';
import { apiClient, resolveRuntimeApiBaseUrl } from '../src/services/apiClient';

describe('Production API routing & HTML fallback protection', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('keeps vercel.json SPA fallback scoped away from /api/* and validates clean HTTPS origin', () => {
    const vercelConfig = JSON.parse(
      readFileSync(resolve(process.cwd(), 'vercel.json'), 'utf8'),
    );

    const result = validateFrontendApiRouting({
      command: 'build',
      mode: 'production',
      env: {
        VITE_API_BASE_URL: 'https://api.docmatrix.example',
        ENFORCE_PRODUCTION_API_ORIGIN: 'true',
      },
      vercelConfig,
    });

    expect(result.apiBaseUrl).toBe('https://api.docmatrix.example');
    expect(result.warnings).toHaveLength(0);
  });

  it('rejects missing origin under strict production deploy when no /api/* reverse proxy exists', () => {
    const vercelConfig = JSON.parse(
      readFileSync(resolve(process.cwd(), 'vercel.json'), 'utf8'),
    );

    expect(() =>
      validateFrontendApiRouting({
        command: 'build',
        mode: 'production',
        env: { ENFORCE_PRODUCTION_API_ORIGIN: 'true' },
        vercelConfig,
      }),
    ).toThrow(/VITE_API_BASE_URL|reverse-proxy/);
  });

  it('accepts an explicit /api/:path* proxy rewrite even without VITE_API_BASE_URL', () => {
    const result = validateFrontendApiRouting({
      command: 'build',
      mode: 'production',
      env: { VERCEL: '1', VERCEL_ENV: 'production' },
      vercelConfig: {
        rewrites: [
          { source: '/api/:path*', destination: 'https://api.docmatrix.example/:path*' },
          { source: '/(.*)', destination: '/index.html' },
        ],
      },
    });

    expect(result.apiBaseUrl).toBe('/api');
    expect(result.hasApiProxyRewrite).toBe(true);
    expect(result.warnings).toHaveLength(0);
  });

  it('rejects catch-all SPA rewrites intercepting /api/*, embedded credentials, and insecure HTTP production origins', () => {
    expect(() =>
      validateFrontendApiRouting({
        command: 'build',
        mode: 'production',
        env: { VITE_API_BASE_URL: 'not-a-valid-url' },
      }),
    ).toThrow(/valid URL/);

    expect(() =>
      validateFrontendApiRouting({
        command: 'build',
        mode: 'production',
        env: { VITE_API_BASE_URL: 'https://user:secret@api.docmatrix.example' },
      }),
    ).toThrow(/URL credentials/);

    expect(() =>
      validateFrontendApiRouting({
        command: 'build',
        mode: 'production',
        env: { VITE_API_BASE_URL: 'http://api.docmatrix.example' },
      }),
    ).toThrow(/https:\/\//);

    expect(() =>
      validateFrontendApiRouting({
        command: 'build',
        mode: 'production',
        env: { VITE_API_BASE_URL: 'https://api.docmatrix.example' },
        vercelConfig: {
          rewrites: [{ source: '/(.*)', destination: '/index.html' }],
        },
      }),
    ).toThrow(/intercepts "\/api\/\*"/);

    const allowedPreview = validateFrontendApiRouting({
      command: 'build',
      mode: 'production',
      env: {
        VITE_API_BASE_URL: 'http://127.0.0.1:3000',
        VITE_ALLOW_LOCALHOST_API: 'true',
      },
    });
    expect(allowedPreview.apiBaseUrl).toBe('http://127.0.0.1:3000');
  });

  it('rejects runtime HTML SPA fallback responses on JSON API calls', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        headers: { get: (name: string) => (name.toLowerCase() === 'content-type' ? 'text/html; charset=utf-8' : null) },
        text: async () => '<!doctype html><html><body>SPA</body></html>',
        json: async () => {
          throw new SyntaxError('Unexpected token <');
        },
      }),
    );

    await expect(apiClient.get('/patients')).rejects.toThrow(/HTML instead of JSON/i);
  });

  it('blocks insecure HTTP VITE_API_BASE_URL at runtime in production or under an HTTPS page', () => {
    expect(() =>
      resolveRuntimeApiBaseUrl({ PROD: true, VITE_API_BASE_URL: 'http://api.docmatrix.example' }, 'https:'),
    ).toThrow(/https:\/\//);

    expect(() =>
      resolveRuntimeApiBaseUrl({ PROD: false, VITE_API_BASE_URL: 'http://api.docmatrix.example' }, 'https:'),
    ).toThrow(/https:\/\//);

    expect(
      resolveRuntimeApiBaseUrl({ PROD: true, VITE_API_BASE_URL: 'https://api.docmatrix.example/' }, 'https:'),
    ).toBe('https://api.docmatrix.example');

    expect(
      resolveRuntimeApiBaseUrl({ PROD: false }, 'http:'),
    ).toBe('http://localhost:3000');
  });
});
