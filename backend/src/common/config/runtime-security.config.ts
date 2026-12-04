export interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  raw: string;
}

export interface RuntimeSecurityReport {
  environment: string;
  nodeVersion: string;
  recommendedNodeVersion: string;
  ltsLine: string | null;
  supported: boolean;
  patched: boolean;
  opensslVersion: string | null;
  valid: boolean;
  issues: string[];
  warnings: string[];
}

export const RECOMMENDED_NODE_VERSION = '24.23.0';
export const SUPPORTED_DOCKER_BASE_IMAGE = 'node:24.23.0-bookworm-slim';

// Minimum patched LTS releases incorporating Nov 2026 Node.js high-severity CVE fixes
// (CVE-2026-123863, CVE-2026-123864, CVE-2026-126051).
export const MINIMUM_PATCHED_NODE_VERSIONS: Record<number, string> = {
  22: '22.23.5',
  24: '24.22.3',
  26: '26.13.1',
};

export function parseSemver(version: string): ParsedSemver | null {
  const cleaned = version.trim().replace(/^v/i, '');
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(cleaned);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    raw: cleaned,
  };
}

export function compareSemver(left: string, right: string): number {
  const a = parseSemver(left);
  const b = parseSemver(right);
  if (!a || !b) {
    throw new Error(`Invalid semantic version comparison: "${left}" vs "${right}".`);
  }
  if (a.major !== b.major) return a.major > b.major ? 1 : -1;
  if (a.minor !== b.minor) return a.minor > b.minor ? 1 : -1;
  if (a.patch !== b.patch) return a.patch > b.patch ? 1 : -1;
  return 0;
}

export function inspectRuntimeSecurity(
  env: NodeJS.ProcessEnv = process.env,
  runtimeVersion: string = process.version,
  options: {
    opensslVersion?: string | null;
    strict?: boolean;
  } = {},
): RuntimeSecurityReport {
  const environment = (env.APP_ENV || env.NODE_ENV || 'development').trim().toLowerCase();
  const enforceStrict = options.strict ?? (environment === 'production' || env.REQUIRE_PATCHED_RUNTIME === 'true');
  const parsed = parseSemver(runtimeVersion);
  const opensslVersion =
    options.opensslVersion === undefined ? process.versions?.openssl || null : options.opensslVersion;

  const issues: string[] = [];
  const warnings: string[] = [];
  let supported = false;
  let patched = false;
  let ltsLine: string | null = null;

  if (!parsed) {
    issues.push(`Unrecognized Node.js version "${runtimeVersion}".`);
  } else if (parsed.major < 22) {
    issues.push(`Node.js v${parsed.raw} is end-of-life or unsupported; upgrade to Node.js ${RECOMMENDED_NODE_VERSION}.`);
  } else if (parsed.major % 2 !== 0) {
    const msg = `Node.js v${parsed.raw} is an odd-numbered non-LTS release line; use LTS Node.js ${RECOMMENDED_NODE_VERSION}.`;
    if (enforceStrict) issues.push(msg);
    else warnings.push(msg);
  } else {
    supported = true;
    ltsLine = `${parsed.major}.x LTS`;
    const minPatched = MINIMUM_PATCHED_NODE_VERSIONS[parsed.major];
    if (minPatched) {
      if (compareSemver(parsed.raw, minPatched) >= 0) {
        patched = true;
      } else {
        const msg = `Node.js v${parsed.raw} is missing security patches required on ${parsed.major}.x (minimum ${minPatched}, recommended ${RECOMMENDED_NODE_VERSION}).`;
        if (enforceStrict) issues.push(msg);
        else warnings.push(msg);
      }
    } else if (parsed.major > 26) {
      patched = true;
    }
  }

  if (opensslVersion) {
    const opensslMajor = Number(opensslVersion.split('.')[0]);
    if (!Number.isFinite(opensslMajor) || opensslMajor < 3) {
      issues.push(`OpenSSL ${opensslVersion} is below the required 3.x TLS baseline.`);
    }
  }

  return {
    environment,
    nodeVersion: parsed ? parsed.raw : runtimeVersion,
    recommendedNodeVersion: RECOMMENDED_NODE_VERSION,
    ltsLine,
    supported,
    patched,
    opensslVersion,
    valid: issues.length === 0,
    issues,
    warnings,
  };
}
