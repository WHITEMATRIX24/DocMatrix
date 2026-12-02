# DocMatrix Production Readiness, Infrastructure Verification & Compliance Runbook

> **Important Scope Statement**: Passing repository build, unit, and local PostgreSQL suites does **not** prove live production infrastructure readiness or legal compliance. Release managers, infrastructure engineers, and qualified Indian legal/clinical counsel must complete and sign off every live environment verification table below prior to onboarding real clinics or patient data.

Related runbooks:
- Backup, restore, key escrow & rollback details: [BACKUP_RECOVERY_AND_ROLLBACK_RUNBOOK.md](../BACKUP_RECOVERY_AND_ROLLBACK_RUNBOOK.md)
- Privacy operations, DPDP matrix & CERT-In response details: [PRIVACY_DPDP_AND_INCIDENT_RUNBOOK.md](../PRIVACY_DPDP_AND_INCIDENT_RUNBOOK.md)

---

## 1. Pre-Release Build, Commit Traceability & Staging Smoke Gate

Execute all build and migration checks against a clean Linux environment and an isolated staging target sharing **no** credentials or databases with production:

1. **Exact Commit & Artifact Traceability**
   - Record the release Git commit SHA (`git rev-parse HEAD`) and container image digest in the sign-off table below.
   - Verify CI workflows [.github/workflows/security.yml](../../.github/workflows/security.yml) and [.github/workflows/recovery.yml](../../.github/workflows/recovery.yml) pass on the exact release commit.
2. **Backend & Frontend Build Verification**
   ```bash
   # Frontend typecheck, API routing validation, and bundle build
   npx tsc --noEmit
   ENFORCE_PRODUCTION_API_ORIGIN=true VITE_API_BASE_URL="https://api.your-domain" npm run build
   npm test

   # Backend Prisma generation, typecheck, lint, build & unit/DB tests
   npm --prefix backend run prisma:generate
   npx --prefix backend tsc --noEmit -p backend/tsconfig.json
   npm --prefix backend run lint
   npm --prefix backend run build
   npm --prefix backend run test:unit
   ```
3. **Database Schema Parity & Migration Gate (No `migrate reset` on Shared DBs)**
   ```bash
   cd backend
   npx prisma migrate deploy
   node --env-file=.env scripts/database-health.mjs --schema
   ```
   Confirm zero `unknownMissingSources`, zero `pending`, zero `checksumMismatches`, and zero `inventoryMismatches`.
4. **Automated Staging Release Gate**
   ```bash
   cd backend
   npm run test:staging
   ```
   Verifies live process `/health/live` + `/health/ready` (`200` -> dependency fault `503` -> `200`), sanitized security alerting delivery, rate-limiter resilience, and encrypted DB+object restore flow without mutating shared environments.

---

## 2. Production API Routing, Domain & HTTPS Topology

1. **Vercel / SPA Reverse-Proxy Contract** ([vercel.json](../../vercel.json), [src/config/apiRouting.mjs](../../src/config/apiRouting.mjs), [src/services/apiClient.ts](../../src/services/apiClient.ts))
   - [vercel.json](../../vercel.json) restricts the SPA rewrite to `"/((?!api/).*)"` so requests under `/api/*` never silently return `index.html`.
   - Production Vercel/strict builds fail at compile time unless either:
     - `VITE_API_BASE_URL` is an explicit `https://` origin without embedded URL credentials, **or**
     - An explicit `/api/:path*` backend reverse-proxy rewrite rule is configured ahead of the SPA fallback.
   - At runtime, [apiClient.ts](../../src/services/apiClient.ts) rejects non-blob API responses returning `Content-Type: text/html`.
2. **Verify Live Production Edge Behavior**
   - Confirm DNS + TLS termination (`HTTPS` only; HTTP redirects `301`/`308` to HTTPS).
   - Confirm `GET https://<frontend-domain>/api/health/live` either proxies cleanly to the backend (when using `/api/:path*` rewrite) or returns `404` JSON/edge error rather than `200 text/html`.
   - Confirm `CORS_ALLOWED_ORIGINS` contains only explicit HTTPS frontend origins (no wildcard `*`) and credentialed cookies/headers behave as expected behind the reverse proxy (`trust proxy`).

---

## 3. Managed Database (Neon / PostgreSQL) Verification

Verify every requirement enforced by [production-security.config.ts](../../backend/src/common/config/production-security.config.ts) and [database-health.mjs](../../backend/scripts/database-health.mjs):

| Control | Requirement | Live Verification Command / Evidence | Status |
| --- | --- | --- | --- |
| TLS Mode | `sslmode=verify-full` recommended in prod (`require`/`verify-ca`/`verify-full` enforced) | `psql "$DATABASE_URL" -c "\conninfo"` / preflight check | Pending Live Check |
| Region Residency | Hosted in India region aligned with privacy disclosures | Provider console screenshot + DPA | Pending Live Check |
| Least Privilege DB Role | Dedicated app role with `rolsuper=false` and `rolbypassrls=false` (never owner/superuser) | `SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user;` | Pending Live Check |
| Connection Pooling | Neon `-pooler.` hosts include `pgbouncer=true`; explicit `DB_CONNECTION_LIMIT` / `connection_limit` & `DB_POOL_TIMEOUT_SECONDS` / `pool_timeout` & `connect_timeout` | Inspect `report.database` + `security-preflight.mjs` | Pending Live Check |
| Failover & Pool Exhaustion | Verify bounded pool recovery under load without leaked idle-in-transaction locks | Staged k6 `VUS=100` / `500` run + `pg_stat_activity` inspection | Pending Live Check |

---

## 4. Object Storage (S3), KMS Encryption & Fail-Closed Malware Scanning

| Control | Requirement | Live Verification | Status |
| --- | --- | --- | --- |
| Private Bucket ACL | Primary `S3_BUCKET` has all 4 `PublicAccessBlock` flags `true` | `node --env-file=.env backend/scripts/security-preflight.mjs` | Pending Live Check |
| Encryption at Rest | `S3_ENCRYPTION=aws:kms` with explicit `S3_KMS_KEY_ID` (or `AES256` bucket default minimum) | `GetBucketEncryptionCommand` output / KMS key policy | Pending Live Check |
| Versioning & Lifecycle | Object versioning enabled on `S3_BUCKET`; incomplete multipart cleanup configured | `GetBucketVersioningCommand` & lifecycle rule export | Pending Live Check |
| Signed URL Lifetime | `S3_SIGNED_URL_TTL_SECONDS` strictly `60`–`3600` seconds | Preflight env validation + download header inspect | Pending Live Check |
| Scoped IAM & Separate Backup Vault | App IAM scoped only to clinical prefix; `BACKUP_S3_BUCKET` uses distinct `BACKUP_AWS_ACCESS_KEY_ID` + Object Lock (WORM) | `node --env-file=.env backend/scripts/verify-offsite-backup.mjs` | Pending Live Check |
| ClamAV Fail-Closed | `CLAMAV_HOST` reachable, `SCANNER_REQUIRED=true`; daemon down rejects uploads with HTTP `503` | Stop/block ClamAV in staging -> verify upload rejected & EICAR payload quarantined/blocked | Pending Live Check |
| Large Clinical Files | Upload & download multi-MB PDFs/radiographs under concurrency | k6 `reports_files` scenario + `verify-object-storage.mjs` | Pending Live Check |

---

## 5. Redis Rate Limiting, Email Delivery & Health / Alerting

1. **Orchestrator Health Probes** ([health.controller.ts](../../backend/src/health/health.controller.ts), [health.service.ts](../../backend/src/health/health.service.ts))
   - **Liveness** (`GET /health/live` or `/livez`):
     - Zero external DB/Redis/S3 calls; returns HTTP `200` `{ "status": "ok", "timestamp": "<iso>" }`.
     - Must **not** fail when Redis or PostgreSQL has temporary network jitter.
   - **Readiness** (`GET /health/ready` or `/readyz`):
     - Bounded per-check timeout capped at `2,500 ms` (`HEALTH_CHECK_TIMEOUT_MS` capped by `MAX_HEALTH_TIMEOUT_MS`).
     - Probes PostgreSQL (`SELECT 1`), Redis (`PING` if `REDIS_URL` or `RATE_LIMIT_STORE=redis`, else `"skipped"`), and Storage reachability without mutating or deleting patient objects.
     - Returns HTTP `200` `{ "status": "ready", "timestamp": "<iso>", "checks": { "database": "ok", "redis": "ok" | "skipped", "storage": "ok" } }` or HTTP `503` `{ "status": "not_ready", "timestamp": "<iso>", "checks": ... }`.
     - Zero secrets, database URLs, internal hostnames, or stack traces appear in responses.
   - **Rate-Limit Resilience**: `@Public()` with `@RateLimit(...)`; if Redis fails during an outage, `RateLimiterService` falls back for `rl:health:*` keys to an in-memory bounded limiter (`healthFallbackStore`) so orchestrators receive accurate `200`/`503` probes (still throttled against flood abuse), while API/auth endpoints remain fail-closed when `RATE_LIMIT_STORE=redis`.
2. **Production Redis & Email Prerequisites**
   - `RATE_LIMIT_STORE=redis`, TLS URL (`rediss://...`), `REDIS_TLS_REQUIRED=true`, and multi-instance enforcement test across `>= 2` backend replicas.
   - `PUBLIC_APP_URL`, `PASSWORD_RESET_DELIVERY_URL`/`KEY`, and `ACCOUNT_EMAIL_DELIVERY_URL`/`KEY` verified over HTTPS without embedded URL credentials; confirm live test delivery for password reset and invite emails without logging secrets or PHI.
3. **Production Alerting Verification & Routing**
   - Configure `ALERT_WEBHOOK_URL` (Slack/PagerDuty HTTPS endpoint), `ALERT_WEBHOOK_API_KEY`, `ALERTING_REQUIRED=true`, and `ALERT_DEDUP_WINDOW_SECONDS` (e.g. `300`).
   - Run read-only preflight + synthetic alert delivery check:
     ```bash
     cd backend
     node --env-file=.env scripts/security-preflight.mjs --api-url="https://api.your-domain" --verify-alert
     ```
   - Confirm alert arrives with sanitized payload (no raw secrets/URLs), duplicate bursts inside dedup window coalesce cleanly, and an accountable primary/secondary responder acknowledges receipt.

---

## 6. Staged Multi-Clinic Load & Capacity Plan (Section 7)

Repository harness files:
- Synthetic data seeder: [scripts/capacity/seed-load-data.mjs](../../scripts/capacity/seed-load-data.mjs)
- Multi-clinic k6 workload: [scripts/capacity/load-test.k6.js](../../scripts/capacity/load-test.k6.js)
- Isolated API Node benchmark: `npm --prefix backend run test:capacity` ([capacity-benchmark.mjs](../../backend/scripts/capacity-benchmark.mjs))

### Execution Protocol (Staging Only — Never Production)

1. **Seed Synthetic Clinics (Small + Large Histories)**:
   ```bash
   # Pass staging DB URL explicitly; NEVER point at live customer production DB
   DATABASE_URL="$STAGING_DATABASE_URL" node scripts/capacity/seed-load-data.mjs --allow-staging
   ```
   Generates two isolated clinics (default `SMALL_PATIENTS=25`, `LARGE_PATIENTS=250`) with appointments, clinical notes, prescriptions, inventory batches, and service tariffs, writing `scripts/capacity/.seed-manifest.json` (gitignored).
2. **Traffic Mix Verified by `load-test.k6.js`**:
   - **40%** Patient search, profile lookup & cross-tenant isolation probe (`cross_tenant_leaks` must equal `0`)
   - **25%** Appointments calendar & conflict-safe booking
   - **15%** Clinical notes, prescriptions & odontogram updates (`PUT /patients/:id/tooth-chart`)
   - **10%** Idempotent invoice issue/replay, payment recording (`duplicate_billing_anomalies` must equal `0`) & stock adjustment
   - **10%** Dental summary reports & patient PDF document upload/download
3. **Run All Four Progressive Concurrency Gates in Staging**:
   ```bash
   # 1. Baseline warmup & query/pool baseline (10 VUs, 30m)
   k6 run -e BASE_URL="$STAGING_API_URL" -e VUS=10 -e DURATION=30m scripts/capacity/load-test.k6.js

   # 2. Mid-load contention & file upload check (50 VUs, 30m)
   k6 run -e BASE_URL="$STAGING_API_URL" -e VUS=50 -e DURATION=30m scripts/capacity/load-test.k6.js

   # 3. Sustained peak contention & billing/stock idempotency soak (100 VUs, 60m)
   k6 run -e BASE_URL="$STAGING_API_URL" -e VUS=100 -e DURATION=60m scripts/capacity/load-test.k6.js

   # 4. Stress & scaling ceiling gate (500 VUs, 60m — run only after lower gates pass)
   k6 run -e BASE_URL="$STAGING_API_URL" -e VUS=500 -e DURATION=60m scripts/capacity/load-test.k6.js
   ```
4. **Hard Pass Thresholds & Evidence Table**:
   - Interactive API `http_req_duration{kind:interactive}` **`p(95) < 750ms`** (also record `p(50)` and `p(99)`)
   - Error rate `http_req_failed{kind:interactive}` **`< 1%`** (`rate < 0.01`) and `http_req_failed{kind:reports_files}` **`< 1%`**
   - Hard zero tolerance: **`cross_tenant_leaks == 0`**, **`duplicate_billing_anomalies == 0`**, zero negative inventory or clinical/RBAC state violations

| Tier | Target Duration | Interactive p50 / p95 / p99 (ms) | Interactive Error % | Reports/Files Error % | Cross-Tenant Leaks | Billing/Stock Anomalies | CPU / RSS / DB Pool Peak | Status |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `VUS=10` | 30m | Pending | Pending | Pending | Pending (`0` req) | Pending (`0` req) | Pending | Not Run in Staging |
| `VUS=50` | 30m | Pending | Pending | Pending | Pending (`0` req) | Pending (`0` req) | Pending | Not Run in Staging |
| `VUS=100` | 60m | Pending | Pending | Pending | Pending (`0` req) | Pending (`0` req) | Pending | Not Run in Staging |
| `VUS=500` | 60m | Pending | Pending | Pending | Pending (`0` req) | Pending (`0` req) | Pending | Not Run in Staging |

---

## 7. Timed Joint Database + Object Storage Recovery Drill & Key Escrow

Target Objectives:
- **RPO**: `<= 24h` (daily encrypted snapshot via [.github/workflows/recovery.yml](../../.github/workflows/recovery.yml)) or `<= 15m` with managed PostgreSQL PITR enabled.
- **RTO**: `<= 60m` full joint recovery (PostgreSQL restore + clinical S3 objects restore + migration checksum parity + `/health/ready` HTTP `200`).

### Execution Steps (Disposable / Clean Recovery Target)

1. Confirm `BACKUP_ENCRYPTION_KEY` is retrieved from external key escrow (`BACKUP_KEY_ESCROW_REF`), distinct from `JWT_SECRET` and `AUTH_ENCRYPTION_KEY`.
2. Verify immutable/offsite policy & key escrow:
   ```bash
   cd backend
   node --env-file=.env scripts/verify-offsite-backup.mjs
   ```
3. Run encrypted DB + Object backup against staging:
   ```bash
   cd backend
   node --env-file=.env scripts/scheduled-recovery.mjs --with-objects
   ```
4. Perform timed restore into a clean disposable DB + temporary object bucket/directory (`restore-recovery.mjs` + `backup-object-storage.mjs restore`):
   ```bash
   cd backend
   node scripts/restore-recovery.mjs \
     --archive=".verification/<dir>/database.snapshot.aesgcm" \
     --proof=".verification/<dir>/proof.json" \
     --object-archive=".verification/<dir>/objects" \
     --object-target-dir=".verification/drill-restored-objects"
   ```
5. Record measured wall-clock RPO/RTO:

| Drill Date (UTC) | Operator Owner | Backup Key Escrow Ref Verified | Offsite WORM / Object Lock Verified | Start Timestamp | Ready Timestamp | Measured RTO (min) | Measured RPO | Parity Proof (`restoreVerified` & Object SHA Match) | Sign-Off |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Pending Pre-Launch Drill | Assign Owner | Pending | Pending | Pending | Pending | Pending (`<= 60m`) | Pending (`<= 24h` / PITR `<= 15m`) | Pending | Pending |

---

## 8. Indian Legal, DPDP & CERT-In Compliance Checklist (Counsel Sign-Off Required)

> **Notice**: Technical controls in DocMatrix do **not** self-certify compliance. India's Digital Personal Data Protection (DPDP) Act, 2023 and DPDP Rules, 2025 have phased commencement timelines; legal counsel must verify exact operative dates as of the launch date.

| Compliance Control | Technical Support in Repo | Required Legal / Operational Action | Sign-Off Status |
| --- | --- | --- | --- |
| **Role Accuracy & RBAC Disclosure** | Clinic roles (`ORGANIZATION_ADMIN`, `BRANCH_ADMIN`, `DOCTOR`, `NURSE`, `RECEPTIONIST`, `ACCOUNTANT`, `LAB_TECHNICIAN`, `PHARMACIST`) + separate `isPlatformAdmin` isolation | Review [PrivacyPage.tsx](../../src/pages/legal/PrivacyPage.tsx) and [TermsPage.tsx](../../src/pages/legal/TermsPage.tsx); remove/update all `[COUNSEL REVIEW REQUIRED]` placeholders | Pending Counsel Sign-Off |
| **Clinic Data Fiduciary vs. Platform Processor** | Tenant-isolated schema & clinic-level export/retention configuration | Execute Data Processing Agreements (DPAs) + subprocessor annexures with onboarding clinics | Pending Counsel Sign-Off |
| **Phased DPDP Act 2023 & DPDP Rules 2025 Obligations** | Intake consent separation, export/update endpoints, grievance placeholder | Confirm currently operative sections/rules (notice, consent manager, verifiable guardian consent for children, retention/erasure timelines, breach notice) | Pending Counsel Sign-Off |
| **CERT-In 6-Hour Reporting & 180-Day Log Retention** | `AuditEvent` table + `AUDIT_LOG_WEBHOOK_URL` SIEM sink + `AlertingService` | Configure immutable 180-day rolling log retention **in India** in SIEM/log host; designate Incident Commander & rehearse 6-hour CERT-In filing workflow | Pending Ops & Legal Sign-Off |
| **IT (SPDI) Rules Transition & Dental/State Laws** | Clinical vs personal-data consent separation, `legalHold` protection in `RetentionService` | Verify medical/dental record retention durations across operating states, prescription signature compliance, and GST invoice archiving | Pending Legal & Clinical Sign-Off |
| **Grievance Officer & Data Rights SLAs** | Draft UI disclosure sections on `/privacy` | Publish real Grievance Officer name, Indian postal address, email, and SLA in [PrivacyPage.tsx](../../src/pages/legal/PrivacyPage.tsx) | Pending Counsel Sign-Off |
| **External Certifications & ABDM Scope** | Non-certification disclaimer present in `/privacy` and `/terms` | Confirm marketing/sales collateral makes **zero** claims of ABDM certification, HPR/HIP/HIU live exchange, or HIPAA compliance unless separately audited | Pending Release Sign-Off |
