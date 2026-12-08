# DocMatrix Backup, Disaster Recovery, Key Escrow, and Release Rollback Runbook

## 1. Encryption and Independent Key Escrow Policy

- **Envelope Algorithm**: All database backups (`DMXB1` for `pg_dump` custom format, `DMXB2` for logical PostgreSQL snapshot) and clinical object storage archives (`DMXO1`) use **AES-256-GCM** with a 96-bit CSPRNG IV per artifact, 128-bit authentication tag, and magic-header AAD authentication.
- **Key Separation**:
  - `BACKUP_ENCRYPTION_KEY` (64 hexadecimal chars / 32 random bytes) **MUST** be distinct from `AUTH_ENCRYPTION_KEY` (TOTP encryption) and `JWT_SECRET`.
  - Never persist `BACKUP_ENCRYPTION_KEY` inside `backend/.env` beside `DATABASE_URL` in production.
- **Independent Key Custody / Escrow**:
  1. Generate `BACKUP_ENCRYPTION_KEY` inside an external secret manager / KMS / offline hardware escrow vault (not on the application host).
  2. Set `BACKUP_KEY_ESCROW_REF` (e.g., `aws-sm://prod/docmatrix/backup-key#v1` or vault reference ID) — never store raw key material in Git or `proof.json`.
  3. Grant **offsite backup write** (`BACKUP_AWS_ACCESS_KEY_ID`) put-object/read-verify permissions **only** to `BACKUP_S3_BUCKET` (separate IAM identity and separate bucket from primary `S3_BUCKET`). Enable Bucket Versioning + Object Lock (WORM retention) on `BACKUP_S3_BUCKET`.

## 2. Database Backup & Verification Procedure

### Encrypted Local + Disposable Restore Rehearsal (Read-Only Source)
```bash
cd backend
# Ensure BACKUP_ENCRYPTION_KEY and BACKUP_KEY_ESCROW_REF are injected from vault (not stored in .env)
node --env-file=.env scripts/release-recovery.mjs
```
Expected evidence in `backend/.verification/release-<timestamp>/proof.json`:
- `"sharedDatabaseChanged": false`
- `"restoreVerified": true` (every table row count and row-level MD5 digest matches source DB)
- `"migrationRehearsalVerified": true` (`prisma migrate diff --exit-code` confirms 0 schema drift)
- Plaintext scratch dumps (`database.dump`, `recovered.dump`, `restore-schema.sql`) are deleted in `finally`; only `.aesgcm` archive and secret-free `proof.json` remain.

### Scheduled Offsite Database + Object Storage Job
```bash
cd backend
node scripts/scheduled-recovery.mjs --with-objects
```
Runs automatically nightly via [.github/workflows/recovery.yml](../.github/workflows/recovery.yml) (`02:00 UTC`), verifying:
1. Encrypted DB backup -> disposable cluster restore -> checksum & migration parity
2. Offsite S3 upload (`operations/backups/<timestamp>/database.*.aesgcm`) + download + AES-256-GCM decrypt + SHA-256 checksum check + bucket encryption/public-access-block/versioning/Object-Lock inspection
3. Encrypted object storage backup -> offsite upload -> decrypt & checksum verification + active `PatientDocument.fileKey` linkage validation

## 3. Object Storage Backup & Restoration

### Encrypted Backup of Clinical Document Objects
```bash
cd backend
node --env-file=.env scripts/backup-object-storage.mjs backup --upload-offsite --verify-db-links
```

### Restore & Integrity Verification (Disposable Directory First)
```bash
cd backend
node scripts/backup-object-storage.mjs restore \
  --s3-prefix="operations/backups/<timestamp>/objects" \
  --target-dir=".verification/restored-objects-check"
```
To restore directly into a target S3 bucket during disaster recovery (after validating the disposable directory):
```bash
node scripts/backup-object-storage.mjs restore \
  --s3-prefix="operations/backups/<timestamp>/objects" \
  --target-bucket="<recovery-bucket>" \
  --confirm-target-overwrite
```

## 4. Full Disaster Recovery & Disposable Drill

- **Target Recovery Objectives (Launch Acceptance Gate)**:
  - **RPO (Recovery Point Objective)**: <= 24 hours via automated daily `02:00 UTC` encrypted snapshots (`recovery.yml`), or <= 15 minutes when managed PostgreSQL PITR is enabled on production Neon/PostgreSQL.
  - **RTO (Recovery Time Objective)**: <= 60 minutes end-to-end (DB restore + object storage restore + migration parity + `/health/ready` green probe).
  - **Evidence Requirement**: Each quarterly / pre-launch timed live drill against real staging/escrow infrastructure must record wall-clock start/finish timestamps, operator owner, restored DB & object checksum parity, and `/health/ready` HTTP `200`.

Test restoring both DB + Object Storage together in an isolated disposable PostgreSQL instance:
```bash
cd backend
node scripts/restore-recovery.mjs \
  --archive=".verification/release-<timestamp>/database.snapshot.aesgcm" \
  --proof=".verification/release-<timestamp>/proof.json" \
  --object-archive=".verification/objects-<timestamp>" \
  --object-target-dir=".verification/restored-objects-drill"
```
To recover from offsite S3 directly to a designated staging/recovery DB (requires explicit overwrite guard):
```bash
node scripts/restore-recovery.mjs \
  --db-s3-key="operations/backups/<timestamp>/database.dump.aesgcm" \
  --target-database-url="postgresql://..." \
  --confirm-target-overwrite
```

## 5. Production Release Rollback Procedure

### Scenario A: Application-Only Regression (No Irreversible DB Migration)
1. **Traffic Drain & Halt Deployment**: Roll back service revision / Docker container image to the previous verified immutable image digest (`docmatrix-backend:<prev-sha>`).
2. **Verify Liveness & Readiness**:
   - Confirm `GET /health/live` returns HTTP `200` (`status: "ok"`).
   - Confirm `GET /health/ready` returns HTTP `200` (`status: "ready"`) covering PostgreSQL, Redis, S3, ClamAV, Email config, and Alerting.
3. **Run Read-Only Gate Checks**:
   ```bash
   cd backend
   node --env-file=.env scripts/database-health.mjs
   node --env-file=.env scripts/security-preflight.mjs --api-url="https://api.your-domain"
   ```

### Scenario B: Database Schema / Data Regression Requiring Rollback
1. **Do NOT use destructive `prisma migrate reset` or rewrite `_prisma_migrations` checksums on shared databases.**
2. **Place API in maintenance / read-only posture** (`ClinicStatus` or LB drain) to prevent split writes during restore.
3. **Restore pre-release encrypted snapshot** verified prior to the release window:
   - Prefer cloud PITR to exact pre-deploy timestamp **or** restore the pre-release `.aesgcm` archive into a clean target cluster/database via `scripts/restore-recovery.mjs --confirm-target-overwrite`, followed by `scripts/backup-object-storage.mjs restore` for any deleted/mutated document objects.
4. **Verify Post-Rollback Integrity**:
   ```bash
   cd backend
   node --env-file=.env scripts/database-health.mjs
   node --env-file=.env scripts/security-preflight.mjs --verify-alert
   ```
5. **Re-deploy previous application artifact** matching the restored migration state and verify `GET /health/ready` returns HTTP `200` before re-enabling ingress traffic.
