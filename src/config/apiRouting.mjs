/**
 * Build-time and deployment verification for DocMatrix frontend API routing.
 * Ensures /api requests never silently fall back to serving SPA index.html
 * and production builds never accept insecure HTTP or credential-bearing origins.
 */
export function validateFrontendApiRouting({
  command = 'build',
  mode = 'production',
  env = process.env,
  vercelConfig = null,
} = {}) {
  const warnings = [];
  const rawBaseUrl = env?.VITE_API_BASE_URL?.trim() || '';
  const isProdBuild = command === 'build' && mode === 'production';

  if (rawBaseUrl) {
    let parsed;
    try {
      parsed = new URL(rawBaseUrl);
    } catch {
      throw new Error(`Invalid VITE_API_BASE_URL "${rawBaseUrl}": must be a valid URL.`);
    }
    if (parsed.username || parsed.password) {
      throw new Error('VITE_API_BASE_URL must not contain embedded URL credentials.');
    }
    const isLoopback = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
    if (isProdBuild && parsed.protocol !== 'https:' && !(isLoopback && env?.VITE_ALLOW_LOCALHOST_API === 'true')) {
      throw new Error('Production VITE_API_BASE_URL must use https:// (set VITE_ALLOW_LOCALHOST_API=true only for local preview tests).');
    }
  }

  let hasApiProxyRewrite = false;
  if (vercelConfig && Array.isArray(vercelConfig.rewrites)) {
    const spaFallbackIndex = vercelConfig.rewrites.findIndex(
      (r) => r?.source === '/(.*)' && (r?.destination === '/' || r?.destination === '/index.html'),
    );
    const apiProxyIndex = vercelConfig.rewrites.findIndex(
      (r) => typeof r?.source === 'string' && r.source.startsWith('/api') && r?.destination && r.destination !== '/' && r.destination !== '/index.html',
    );
    hasApiProxyRewrite = apiProxyIndex !== -1 && (spaFallbackIndex === -1 || apiProxyIndex < spaFallbackIndex);

    if (spaFallbackIndex !== -1 && !hasApiProxyRewrite) {
      throw new Error('vercel.json catch-all rewrite "/(.*)" intercepts "/api/*"; exclude "/api/" (e.g. "/((?!api/).*)") or define an explicit /api/:path* proxy rewrite before it.');
    }
  }

  if (isProdBuild && !rawBaseUrl && !hasApiProxyRewrite) {
    const strictDeploy =
      env?.VERCEL === '1' ||
      env?.VERCEL_ENV === 'production' ||
      env?.ENFORCE_PRODUCTION_API_ORIGIN === 'true';
    const message =
      'Production frontend build has no VITE_API_BASE_URL and no explicit /api/* reverse-proxy rewrite in vercel.json. Set VITE_API_BASE_URL=https://api.<domain> or configure a backend /api/:path* rewrite.';
    if (strictDeploy) {
      throw new Error(message);
    }
    warnings.push(message);
  }

  return {
    apiBaseUrl: rawBaseUrl || (isProdBuild ? '/api' : 'http://localhost:3000'),
    hasApiProxyRewrite,
    warnings,
  };
}
