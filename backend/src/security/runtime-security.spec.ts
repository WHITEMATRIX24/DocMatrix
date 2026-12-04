import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  MINIMUM_PATCHED_NODE_VERSIONS,
  RECOMMENDED_NODE_VERSION,
  SUPPORTED_DOCKER_BASE_IMAGE,
  compareSemver,
  inspectRuntimeSecurity,
  parseSemver,
} from '../common/config/runtime-security.config.js';

const REPO_ROOT = resolve(process.cwd(), '..');

describe('Runtime, OS & Infrastructure Security Policy', () => {
  it('parses and compares semantic versions deterministically', () => {
    expect(parseSemver('v24.23.0')).toEqual({
      major: 24,
      minor: 23,
      patch: 0,
      raw: '24.23.0',
    });
    expect(parseSemver('24.22.3')?.raw).toBe('24.22.3');
    expect(parseSemver('latest')).toBeNull();

    expect(compareSemver('24.23.0', '24.22.3')).toBe(1);
    expect(compareSemver('24.22.3', '24.22.3')).toBe(0);
    expect(compareSemver('22.23.2', '22.23.5')).toBe(-1);
  });

  it('rejects end-of-life Node.js runtimes across all environments', () => {
    for (const eol of ['v18.20.4', 'v20.19.0']) {
      const report = inspectRuntimeSecurity({ NODE_ENV: 'development' }, eol, {
        opensslVersion: '3.0.15',
      });
      expect(report.valid).toBe(false);
      expect(report.supported).toBe(false);
      expect(report.issues[0]).toContain('end-of-life');
    }
  });

  it('rejects unpatched Node.js releases missing Nov 2026 CVE fixes in production', () => {
    const unpatched22 = inspectRuntimeSecurity({ NODE_ENV: 'production' }, 'v22.23.2', {
      opensslVersion: '3.0.15',
    });
    expect(unpatched22.valid).toBe(false);
    expect(unpatched22.patched).toBe(false);
    expect(unpatched22.issues[0]).toContain(MINIMUM_PATCHED_NODE_VERSIONS[22]);

    const unpatched24 = inspectRuntimeSecurity({ NODE_ENV: 'production' }, 'v24.22.1', {
      opensslVersion: '3.5.0',
    });
    expect(unpatched24.valid).toBe(false);
    expect(unpatched24.patched).toBe(false);
    expect(unpatched24.issues[0]).toContain(MINIMUM_PATCHED_NODE_VERSIONS[24]);
  });

  it('warns instead of blocking local dev on minor behind-patch Node 24 while rejecting odd non-LTS in production', () => {
    const localDev = inspectRuntimeSecurity({ NODE_ENV: 'development' }, 'v24.22.1', {
      opensslVersion: '3.5.0',
    });
    expect(localDev.valid).toBe(true);
    expect(localDev.patched).toBe(false);
    expect(localDev.warnings.length).toBeGreaterThan(0);

    const oddProd = inspectRuntimeSecurity({ NODE_ENV: 'production' }, 'v25.2.0', {
      opensslVersion: '3.5.0',
    });
    expect(oddProd.valid).toBe(false);
    expect(oddProd.supported).toBe(false);
  });

  it('accepts security-patched LTS releases with OpenSSL 3.x and rejects OpenSSL 1.x', () => {
    for (const patched of ['v22.23.5', 'v24.22.3', 'v24.23.0', 'v26.13.1']) {
      const report = inspectRuntimeSecurity({ NODE_ENV: 'production' }, patched, {
        opensslVersion: '3.5.0',
      });
      expect(report.valid).toBe(true);
      expect(report.supported).toBe(true);
      expect(report.patched).toBe(true);
      expect(report.issues).toEqual([]);
    }

    const oldOpenSsl = inspectRuntimeSecurity({ NODE_ENV: 'production' }, 'v24.23.0', {
      opensslVersion: '1.1.1w',
    });
    expect(oldOpenSsl.valid).toBe(false);
    expect(oldOpenSsl.issues[0]).toContain('OpenSSL');
  });

  it('pins patched Node.js 24 LTS across .nvmrc, package.json engines, Dockerfile, Dependabot, and CI workflows', () => {
    const nvmrc = readFileSync(resolve(REPO_ROOT, '.nvmrc'), 'utf8').trim();
    expect(compareSemver(nvmrc, MINIMUM_PATCHED_NODE_VERSIONS[24])).toBeGreaterThanOrEqual(0);
    expect(nvmrc).toBe(RECOMMENDED_NODE_VERSION);

    const rootPkg = JSON.parse(readFileSync(resolve(REPO_ROOT, 'package.json'), 'utf8'));
    const backendPkg = JSON.parse(readFileSync(resolve(REPO_ROOT, 'backend', 'package.json'), 'utf8'));
    expect(rootPkg.engines?.node).toBe('24.x');
    expect(backendPkg.engines?.node).toBe('24.x');
    expect(rootPkg.scripts?.['security:audit']).toContain('npm audit');
    expect(backendPkg.scripts?.['security:audit']).toContain('npm audit');

    const dockerfile = readFileSync(resolve(REPO_ROOT, 'backend', 'Dockerfile'), 'utf8');
    const fromLines = dockerfile
      .split(/\r?\n/)
      .filter((line) => line.trim().startsWith('FROM '));
    expect(fromLines.length).toBe(2);
    for (const line of fromLines) {
      expect(line).toContain(SUPPORTED_DOCKER_BASE_IMAGE);
      expect(line).not.toContain('22.23.2');
    }
    expect(dockerfile).toContain('apt-get upgrade -y');
    expect(dockerfile).toContain('USER node');

    expect(existsSync(resolve(REPO_ROOT, '.github', 'dependabot.yml'))).toBe(true);
    const dependabot = readFileSync(resolve(REPO_ROOT, '.github', 'dependabot.yml'), 'utf8');
    expect(dependabot).toContain('package-ecosystem: "npm"');
    expect(dependabot).toContain('directory: "/"');
    expect(dependabot).toContain('directory: "/backend"');
    expect(dependabot).toContain('package-ecosystem: "docker"');
    expect(dependabot).toContain('package-ecosystem: "github-actions"');

    const securityWorkflow = readFileSync(
      resolve(REPO_ROOT, '.github', 'workflows', 'security.yml'),
      'utf8',
    );
    const recoveryWorkflow = readFileSync(
      resolve(REPO_ROOT, '.github', 'workflows', 'recovery.yml'),
      'utf8',
    );
    const updatesWorkflow = readFileSync(
      resolve(REPO_ROOT, '.github', 'workflows', 'security-updates.yml'),
      'utf8',
    );
    for (const wf of [securityWorkflow, recoveryWorkflow, updatesWorkflow]) {
      expect(wf).not.toContain('actions/checkout@v4');
      expect(wf).not.toContain('actions/setup-node@v4');
      expect(wf).not.toContain('gitleaks/gitleaks-action@v2');
      expect(wf).toContain("node-version-file: '.nvmrc'");
    }
    expect(updatesWorkflow).toContain('cron:');
    expect(updatesWorkflow).toContain("scan-type: 'fs'");
    expect(updatesWorkflow).toContain("scan-type: 'config'");
    expect(updatesWorkflow).toContain("scan-type: 'image'");
    expect(updatesWorkflow).toContain('aquasecurity/trivy-action@v0.36.0');
  });
});
