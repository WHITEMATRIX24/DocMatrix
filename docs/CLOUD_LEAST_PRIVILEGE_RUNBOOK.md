# DocMatrix Cloud, Storage, and Hosting Least-Privilege Policy & Verification Runbook

> [!IMPORTANT]
> Enforce these provider policies across AWS/S3, Neon/PostgreSQL, GitHub Actions, Vercel, and the backend hosting platform before marking the **Least Privilege for Cloud, Storage, and Hosting Accounts** security checklist item complete.

---

## 1. Account & Service Identity Separation

DocMatrix must use separate service accounts and credentials per environment (`development`, `staging`, `production`) and per infrastructure function:

| Function / Service | Identity Variable(s) | Scope / Allowed Resource | Disallowed Capabilities |
| --- | --- | --- | --- |
| Primary Clinical Backend Object Storage | `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` | Primary `S3_BUCKET` prefix `clinics/*` ONLY (`PutObject`, `GetObject`, `DeleteObject`) | No `s3:*`, no bucket ACL/policy edits, no access to `BACKUP_S3_BUCKET`, no access across dev/staging/prod buckets |
| Offsite Encrypted Backup Writer | `BACKUP_AWS_ACCESS_KEY_ID` / `BACKUP_AWS_SECRET_ACCESS_KEY` | Dedicated `BACKUP_S3_BUCKET` prefix `operations/backups/*` ONLY (`PutObject`, `GetObject`, prefix `ListBucket`) | Zero `s3:DeleteObject`, `s3:DeleteObjectVersion`, or Object Lock / retention bypass permissions (preserves ransomware WORM immutability) |
| Production Application DB Runtime | `DATABASE_URL` (`docmatrix_app_prod`) | Application schema CRUD (`SELECT`, `INSERT`, `UPDATE`, `DELETE`, sequence `USAGE`) | `NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`, no DDL (`DROP`/`ALTER`), no `pg_read_all_data` / `pg_write_all_data` |
| Production DB Migration Role | CI / operator-only `DATABASE_URL` (`docmatrix_migrator_prod`) | Schema migrations via `npm run db:migrate:prod` (`_prisma_migrations`, schema DDL) | Never deployed in the runtime web container env |
| Read-Only DB Backup Extractor | Recovery CI `DATABASE_URL` (`docmatrix_backup_ro`) | `SELECT` under `REPEATABLE READ READ ONLY` in `.github/workflows/recovery.yml` | No `INSERT`, `UPDATE`, `DELETE`, or DDL privileges |
| Downstream Webhook & Delivery Keys | `PASSWORD_RESET_DELIVERY_KEY`, `AUDIT_LOG_API_KEY`, `ALERT_WEBHOOK_API_KEY`, `METRICS_BEARER_TOKEN` | Dedicated secret per receiver endpoint | Never reused across email, SIEM audit collector, alerting, metrics, JWT, or backup encryption |

---

## 2. AWS IAM & S3 Least-Privilege Policies

### 2.1 Primary Clinical Storage IAM Policy (`DocMatrixProdAppS3Policy`)
Replace `AWS_ACCOUNT_ID` and `docmatrix-prod-documents` with the production bucket ARN:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "ScopedClinicalObjectCRUD",
      "Effect": "Allow",
      "Action": [
        "s3:PutObject",
        "s3:GetObject",
        "s3:DeleteObject"
      ],
      "Resource": "arn:aws:s3:::docmatrix-prod-documents/clinics/*",
      "Condition": {
        "Bool": { "aws:SecureTransport": "true" }
      }
    },
    {
      "Sid": "DenyUnencryptedUploads",
      "Effect": "Deny",
      "Action": "s3:PutObject",
      "Resource": "arn:aws:s3:::docmatrix-prod-documents/*",
      "Condition": {
        "Null": { "s3:x-amz-server-side-encryption": "true" }
      }
    },
    {
      "Sid": "DenyAccessToBackupBucket",
      "Effect": "Deny",
      "Action": "s3:*",
      "Resource": [
        "arn:aws:s3:::docmatrix-prod-offsite-backups",
        "arn:aws:s3:::docmatrix-prod-offsite-backups/*"
      ]
    }
  ]
}
```

### 2.2 Dedicated Offsite Backup Writer IAM Policy (`DocMatrixProdBackupS3Policy`)
Attach only to the `BACKUP_AWS_ACCESS_KEY_ID` identity (prefer IAM OIDC Role assumption from GitHub Actions `recovery` environment over static keys):

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "ListBackupPrefix",
      "Effect": "Allow",
      "Action": "s3:ListBucket",
      "Resource": "arn:aws:s3:::docmatrix-prod-offsite-backups",
      "Condition": {
        "StringLike": { "s3:prefix": ["operations/backups/*"] },
        "Bool": { "aws:SecureTransport": "true" }
      }
    },
    {
      "Sid": "WriteAndVerifyEncryptedBackupsOnly",
      "Effect": "Allow",
      "Action": [
        "s3:PutObject",
        "s3:GetObject",
        "s3:GetBucketEncryption",
        "s3:GetBucketPublicAccessBlock",
        "s3:GetBucketVersioning",
        "s3:GetBucketObjectLockConfiguration"
      ],
      "Resource": [
        "arn:aws:s3:::docmatrix-prod-offsite-backups",
        "arn:aws:s3:::docmatrix-prod-offsite-backups/operations/backups/*"
      ],
      "Condition": {
        "Bool": { "aws:SecureTransport": "true" }
      }
    },
    {
      "Sid": "DenyDeleteOrLockTampering",
      "Effect": "Deny",
      "Action": [
        "s3:DeleteObject",
        "s3:DeleteObjectVersion",
        "s3:PutObjectRetention",
        "s3:PutObjectLegalHold",
        "s3:PutBucketObjectLockConfiguration",
        "s3:DeleteBucket"
      ],
      "Resource": [
        "arn:aws:s3:::docmatrix-prod-offsite-backups",
        "arn:aws:s3:::docmatrix-prod-offsite-backups/*"
      ]
    }
  ]
}
```

### 2.3 Private Bucket Hardening (Apply to BOTH Primary & Backup Buckets)
1. Enable **Block All Public Access** (`BlockPublicAcls=true`, `IgnorePublicAcls=true`, `BlockPublicPolicy=true`, `RestrictPublicBuckets=true`).
2. Set **Object Ownership** to `BucketOwnerEnforced` (ACLs disabled).
3. Enable **Bucket Versioning**, **Default Encryption** (SSE-S3 or SSE-KMS), and **Object Lock (Governance/Compliance)** on `BACKUP_S3_BUCKET`.
4. Attach a bucket policy denying all non-HTTPS (`aws:SecureTransport == false`) and denying any `s3:*` without `aws:PrincipalArn` matching approved DocMatrix roles.

---

## 3. PostgreSQL / Neon Role Separation SQL Template

Execute as Neon database owner when initializing production or staging databases:

```sql
-- 1. Least-privilege runtime application role (NOSUPERUSER, NOBYPASSRLS, no DDL)
CREATE ROLE docmatrix_app_prod WITH LOGIN PASSWORD '<STRONG_CSPRNG_PASSWORD>'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;

REVOKE ALL ON SCHEMA public FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC;

GRANT USAGE ON SCHEMA public TO docmatrix_app_prod;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO docmatrix_app_prod;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO docmatrix_app_prod;

-- Prevent runtime container from altering migration history or deleting immutable audit/consent triggers
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE "_prisma_migrations" FROM docmatrix_app_prod;

-- 2. Read-only recovery role for nightly encrypted snapshot job
CREATE ROLE docmatrix_backup_ro WITH LOGIN PASSWORD '<SEPARATE_BACKUP_ROLE_PASSWORD>'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;

GRANT USAGE ON SCHEMA public TO docmatrix_backup_ro;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO docmatrix_backup_ro;
```

---

## 4. CI/CD, Hosting & MFA Governance

1. **GitHub Actions & Repository Permissions**:
   - Workflows run with minimal `permissions: contents: read`.
   - [.github/workflows/recovery.yml](file:///C:/Users/aavan/Documents/GitHub/DocMatrix/.github/workflows/recovery.yml) scopes DB, AWS, and backup secrets exclusively to the `scheduled-recovery.mjs` step (never job-wide during `apt-get`, `npm ci`, or `prisma generate`).
   - Require **GitHub Environment protection rules** with mandatory reviewer approvals for `production` and `recovery` environments, and migrate static IAM keys to AWS IAM OIDC federation (`aws-actions/configure-aws-credentials`) where supported.
2. **Vercel & Backend Hosting RBAC**:
   - Limit Owner/Billing/Production-Env-Edit privileges to named security leads only; assign `Developer` / read-only preview permissions for routine frontend PRs.
   - Keep separate projects/environments for `preview/staging` vs `production` so preview builds never read production hosting variables.
3. **Mandatory Hardware/TOTP MFA & Break-Glass Ownership**:
   - Enforce MFA on all privileged cloud accounts (AWS Root + IAM Admins, Neon Org Owners, GitHub Organization Owners/Maintainers, Vercel Owners, Backend PaaS Owners).
   - Store one break-glass emergency owner credential per cloud account offline in organizational key escrow, disabled for daily use, with alerting on console/root sign-ins.
   - Quarterly access-log review owner: Security Lead — revoke stale IAM keys (>90 days), unused PATs, and departed contributor memberships.

---

## 5. Provider Verification Commands

Run before signing off production least privilege:

```bash
cd backend
NODE_ENV=production APP_ENV=production DATABASE_ENV=production \
  node scripts/security-preflight.mjs --verify-least-privilege --api-url="https://api.your-domain"
```

Verify output passes:
- `database least-privilege role (no superuser, bypassrls, createrole, createdb, replication, pg_*_all_data)`
- `s3 bucket public access blocked`
- `s3 bucket policy non-public (IsPublic=false)`
- `s3 bucket ACL excludes public groups (AllUsers/AuthenticatedUsers)`
- `backup bucket public access blocked` and `backup bucket Object Lock enabled`
- `least privilege negative probe: primary app identity denied read on backup bucket` (`AccessDenied (expected)`)
