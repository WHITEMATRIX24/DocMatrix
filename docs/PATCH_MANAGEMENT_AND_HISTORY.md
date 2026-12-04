# DocMatrix Security Patch Management & History

## 1. Runtime & Container Support Policy

| Component | Enforced / Pinned Target | Support Status | Configuration Source |
| :--- | :--- | :--- | :--- |
| Node.js Runtime (LTS) | `24.23.0` (`24.x`) | Active/Maintenance LTS (EOL 2028-04-30) | [`.nvmrc`](../.nvmrc), [`package.json`](../package.json), [`backend/package.json`](../backend/package.json) |
| Backend Container Base | `node:24.23.0-bookworm-slim` | Debian 12 Bookworm Slim + `apt-get upgrade -y` | [`backend/Dockerfile`](../backend/Dockerfile) |
| Cryptographic Baseline | OpenSSL `>= 3.0.0` | Supported LTS TLS baseline | [`backend/src/common/config/runtime-security.config.ts`](../backend/src/common/config/runtime-security.config.ts) |
| GitHub Actions Runtime | Node 24 actions (`checkout@v6`, `setup-node@v6`, `gitleaks-action@v3`) | Node 20 deprecated runners removed | [`.github/workflows/security.yml`](../.github/workflows/security.yml), [`.github/workflows/recovery.yml`](../.github/workflows/recovery.yml), [`.github/workflows/security-updates.yml`](../.github/workflows/security-updates.yml) |

### Production Release Gate Enforcement

- [`backend/src/common/config/runtime-security.config.ts`](../backend/src/common/config/runtime-security.config.ts) defines `inspectRuntimeSecurity(...)` and enforces minimum patched LTS baselines against the November 2026 Node.js High-severity security releases (`CVE-2026-123863`, `CVE-2026-123864`, `CVE-2026-126051`):
  - `22.x LTS`: minimum `22.23.5`
  - `24.x LTS`: minimum `24.22.3` (recommended `24.23.0`)
  - `26.x LTS`: minimum `26.13.1`
  - Rejects end-of-life release lines (`< 22`), odd-numbered non-LTS releases in production, and OpenSSL `< 3.x`.
- [`backend/scripts/security-preflight.mjs`](../backend/scripts/security-preflight.mjs) executes this check at release gate time so unpatched runtimes cannot pass production deployment validation while emitting a non-blocking advisory warning in local development.

---

## 2. Automated Update Monitoring, Vulnerability Scanning & Schedule

| Mechanism | Cadence / Trigger | Scope Covered | Config |
| :--- | :--- | :--- | :--- |
| GitHub Dependabot (`npm`, `docker`, `github-actions`) | Weekly Mondays 03:00 IST + immediate security alert PRs | Root npm `/`, Backend npm `/backend`, Dockerfile `/backend`, GitHub Actions `/` (minor/patch grouped cleanly) | [`.github/dependabot.yml`](../.github/dependabot.yml) |
| Scheduled & Path-Triggered Security Updates Workflow | Weekly Mondays 03:15 UTC (`cron`), lockfile/Dockerfile/`.nvmrc` pushes & PRs, manual dispatch | Runtime patch verification (`REQUIRE_PATCHED_RUNTIME=true`), `npm audit --audit-level=low`, `npm outdated` summary, full frontend + backend unit/build verification, Trivy `fs` (`vuln,secret`), Trivy `config`, and container image scan | [`.github/workflows/security-updates.yml`](../.github/workflows/security-updates.yml) |
| CI Security Baseline Workflow | Push / PR on `main` / `master` | `npm audit --audit-level=low` (root & backend), `gitleaks/gitleaks-action@v3`, Docker build + `aquasecurity/trivy-action@v0.36.0` container scan (`HIGH,CRITICAL`, `exit-code: '1'`), hardened `docker run --cap-drop=ALL` | [`.github/workflows/security.yml`](../.github/workflows/security.yml) |
| Local Package Audit Shortcuts | On-demand pre-release | `npm run security:audit` & `npm --prefix backend run security:audit` | [`package.json`](../package.json), [`backend/package.json`](../backend/package.json) |

### Patch SLA & Rollback Workflow

1. **Triage & SLA**:
   - **Critical / Active Exploit CVEs**: Patch and deploy within 24 hours after CI + staging gate pass.
   - **High Severity**: Patch within 7 days.
   - **Medium / Low / Routine Minor-Patch**: Applied weekly via Dependabot Monday PR batch.
   - **Major Releases**: Evaluated separately in isolated feature branches for breaking API, Prisma schema, or React/build-chain changes.
2. **Promotion Flow**:
   - Local / Dependabot branch -> GitHub Actions (`security.yml` + `security-updates.yml`) -> Staging release gate (`npm --prefix backend run test:staging` + `security:audit` + `test:db`) -> Production deployment (`security-preflight.mjs`).
3. **Rollback Procedure**:
   - Code/dependency regressions: revert the Dependabot/update commit and re-install deterministic lockfile state via `npm ci --ignore-scripts --include=optional`.
   - Container regressions: redeploy the previous verified immutable image digest from registry history (never roll forward with an unpatched base tag).

---

## 3. Patch History Log

### 2026-12-04 — Runtime LTS Upgrade, CI Action Hardening, Dependency Patch Cycle & Automation Rollout

- **Runtime & Container Upgrades**:
  - `backend/Dockerfile`: `node:22.23.2-bookworm-slim` -> `node:24.23.0-bookworm-slim` (both `build` and runtime stages). Addresses Nov 2026 Node.js High CVEs (`CVE-2026-123863`, `CVE-2026-123864`, `CVE-2026-126051`) and moves from 22.x Maintenance LTS to 24.x LTS (EOL 2028-04-30).
  - `.nvmrc`: Created and pinned to `24.23.0`.
  - `package.json` & `backend/package.json`: Added `"engines": { "node": "24.x", "npm": ">=10.0.0" }` and `"security:audit": "npm audit --audit-level=low"`.
- **GitHub Actions Upgrades & Automation**:
  - `.github/workflows/security.yml` & `.github/workflows/recovery.yml`: Upgraded `actions/checkout@v4` -> `actions/checkout@v6`, `actions/setup-node@v4` -> `actions/setup-node@v6` (`node-version-file: '.nvmrc'`), and `gitleaks/gitleaks-action@v2` -> `gitleaks/gitleaks-action@v3` (eliminating Node 20 runner usage).
  - `.github/dependabot.yml`: Added automated weekly update checks for `/` (`npm`), `/backend` (`npm`), `/backend` (`docker`), and `/` (`github-actions`).
  - `.github/workflows/security-updates.yml`: Added weekly cron + PR verification covering runtime patch enforcement, `npm audit`, Trivy `fs`/`config`/`image` (`CRITICAL,HIGH`), and full test suites.
- **Root (`package.json` / `package-lock.json`) Package Updates**:
  - `@tailwindcss/postcss`: `4.3.3` -> `4.3.5`
  - `tailwindcss`: `4.3.3` -> `4.3.5`
  - `postcss`: `8.5.32` -> `8.5.34`
  - `@types/react`: `19.3.0` -> `19.3.3`
- **Backend (`backend/package.json` / `backend/package-lock.json`) Package Updates**:
  - `@aws-sdk/client-s3`: `3.1165.0` -> `3.1184.0`
  - `@aws-sdk/s3-request-presigner`: `3.1165.0` -> `3.1184.0`
  - `@nestjs/common`, `@nestjs/core`, `@nestjs/platform-express`, `@nestjs/testing`: `12.3.2` -> `12.6.3`
  - `@nestjs/jwt`: `12.0.3` -> `12.0.5`
  - `@nestjs/passport`: `12.0.0` -> `12.0.2`
  - `@nestjs/schematics`: `12.0.13` -> `12.0.17`
  - `@types/node`: `24.19.2` -> `24.19.4`
  - `@types/passport-jwt`: `4.0.1` -> `4.0.2`
  - `ioredis`: `6.0.0` -> `6.1.1`
  - `oxlint`: `1.90.0` -> `1.96.0`
  - `oxlint-tsgolint`: `7.0.2005` -> `7.0.2009`
  - `prettier`: `3.9.10` -> `3.10.2`
  - `supertest`: `7.3.1` -> `7.3.2`
- **Post-Patch Verification (2026-12-04)**:
  - `npm run security:audit` & `npm --prefix backend run security:audit`: `0 vulnerabilities` across all severity levels (`critical` through `low`).
  - Frontend: `security:check-secrets` (684 files), `tsc --noEmit`, Vitest (`69` files, `499` tests), `vite build` passed.
  - Backend: `tsc --noEmit`, `oxlint` (`0` warnings, `0` errors across 261 files), `nest build`, `test:unit` (`55` passed / `5` Postgres-specific skipped, `640` tests passed including 6 new tests in `runtime-security.spec.ts`), `test:db` (`8` files, `68` tests passed across 23 migrations), and `test:staging` (`17/17` staging gate checks passed).

### 4. Known Deferred Upgrades & Remaining Infrastructure Actions

- **Deferred Breaking / Semver-Major Upgrades (`0` reported CVEs)**:
  - Root: `react` / `react-dom` (`18.3.1 -> 19.3.1`), `react-i18next` (`15.7.4 -> 18.0.3`), `i18next` (`26.7.2 -> 27.2.10`), `typescript` (`5.9.3 -> 7.0.2`), `vitest` (`4.1.12 -> 5.1.2`), `jsdom` (`30.1.3 -> 31.0.1`), `lucide-react` (`0.453.0 -> 1.87.0`), `@testing-library/jest-dom` (`7.0.1 -> 8.0.0`).
  - Exact-pinned root minor/patch releases deferred from `package.json`: `@playwright/test` (`1.65.1 -> 1.65.2`), `@testing-library/dom` (`10.4.1 -> 10.4.2`), `@types/three` (`0.186.0 -> 0.187.0`), `@vitejs/plugin-react` (`6.3.0 -> 6.3.1`), `react-router-dom` (`7.18.6 -> 7.18.7`), `vite` (`8.3.8 -> 8.4.1`).
  - Backend: `@prisma/client` (`6.19.3 -> 7.10.1`), `prisma` (`6.19.3 -> 8.0.0-rc.39`), `typescript` (`6.0.3 -> 7.0.2`), `vitest` / `@vitest/coverage-v8` (`4.1.12 -> 5.1.2`), `embedded-postgres` (`18.6.0-beta.19 -> 19.0.0-beta.20`), `vite-tsconfig-paths` (`5.1.4 -> 6.1.1`), `@types/node` (`24.19.4 -> 26.6.11`, intentionally kept on `24.x` to match Node 24 LTS).
- **Pending Live Environment Verification (Cannot Be Verified Offline from Local Workstation)**:
  1. Upgrade local developer workstation Node.js from `v24.22.1` to `v24.23.0` (Windows `nodejs.org` MSI / `winget upgrade OpenJS.NodeJS.LTS`).
  2. Build and run Trivy container/FS/config scans via CI runner or Docker host (`docker CLI` is not installed locally), confirming Debian `bookworm-slim` + `node:24.23.0` reports `0` CRITICAL/HIGH CVEs.
  3. Confirm hosted production platforms (Vercel frontend project settings + backend PaaS/container host + managed Postgres/Redis hosts) have rebuilt onto Node `24.x` (`>= 24.22.3` / `24.23.0`) and supported managed DB/OS patch levels, verified by running `backend/scripts/security-preflight.mjs` in CI/production release gate.
