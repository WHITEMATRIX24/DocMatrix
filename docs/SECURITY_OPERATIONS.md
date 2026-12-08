# Security deployment and incident response

## Deployment sequence

1. Build and run the checks in `.github/workflows/security.yml`. Review CodeQL results. Require a human review and successful security checks in the hosting provider's branch protection settings; a repository file cannot enable that setting.
2. Take an encrypted database backup and verify restoration with `backend/scripts/release-recovery.mjs`. Supply an existing `BACKUP_ENCRYPTION_KEY` from separate escrow. The script no longer creates or stores an encryption key in `.env`.
3. Rehearse and deploy migrations with the migration-owner credential. New ownership migrations stop without changing records when legacy references are inconsistent. Investigate and correct those records through an authorized, audited process. Do not delete history to make migration pass.
4. Run `backend/ops/runtime-role.sql` as the migration owner. Provision a separate login inheriting `docmatrix_runtime`, with no owner-role membership, superuser, role creation, database creation, or RLS bypass. Put its credential in the deployment secrets manager as `DATABASE_URL`; use `sslmode=require&sslaccept=strict` for the Prisma 6 native connector. The `pg` recovery/preflight clients translate this to `sslmode=verify-full`. See the [Prisma 6 TLS configuration reference](https://docs.prisma.io/docs/orm/v6/overview/databases/postgresql#configuring-an-ssl-connection). Migration credentials must not be available to the application container. Re-run grants after migrations introduce tables.
5. Configure separate development and production databases, Redis instances, buckets, and secrets. Configure HTTPS ingress, trusted proxy CIDRs, explicit HTTPS CORS origins, Redis rate limiting, ClamAV, email delivery, and audit delivery. `AUTH_ENCRYPTION_KEY` is required for the encrypted account-request queue as well as MFA. Preserve it across replicas and restarts.
6. Give the application S3 principal access only to the upload bucket and required object prefixes. Enable all four Public Access Block flags, encryption, versioning, and appropriate retention. Give recovery a separate bucket and principal; use separate read-only source-document credentials in the recovery workflow.
7. Run the API using `backend/compose.production.yml` or equivalent host controls: non-root, read-only root filesystem, dropped capabilities, no new privileges, loopback-bound port, and an HTTPS ingress. The readiness endpoint is `/health/ready`.
8. Configure and test the audit collector. Alert on `SECURITY_SPIKE_ALERT` immediately; monitor collector delivery failures and account-queue processing failures. The API generates a spike event after more than 30 HTTP 401/403 responses or 20 HTTP 429 responses from one source prefix within five minutes, with a five-minute alert cooldown. Add collector-wide aggregate alerts to catch distributed attacks.
9. Run the read-only deployment preflight and `backend/scripts/post-deploy-smoke.mjs` with `SECURITY_SMOKE_API_URL` set to the explicit deployment API origin. Verify actual MFA login, password recovery, and role boundaries with authorized synthetic accounts. Obtain release-owner sign-off.

Do not mark provider settings, credential rotation, hosted CI, offsite restoration, collector delivery, or production smoke checks verified merely because their scripts exist.

Read-rate budgets use `THROTTLE_LIMIT` for both IP and authenticated-user buckets (100 per minute by default). Tune this deliberately for the deployment load; scripted browser verification supplies its own larger synthetic-test budget. Sensitive actions retain their smaller dedicated budgets.

## Account-request behavior

Clinic registration responds HTTP 202 with a generic acknowledgement and does not issue a session. The frontend redirects to login and tells the user to sign in shortly. Registration and password-recovery requests are encrypted in PostgreSQL and processed outside the HTTP response, regardless of account existence. Only password hashes are queued for registration. Requests have a one-minute per-address cooldown and a five-per-hour cap; throttled requests receive the same public acknowledgement.

The worker leases one job for 60 seconds, retries up to three times, and removes completed or expired jobs. Monitor repeated failures: a successful acknowledgement confirms request acceptance, not successful account creation or email delivery. Queue payloads expire after one day. Apply the queue migration before deploying the new API. During rollback, keep the previous application compatible with the existing schema and account records.

Administrators without MFA are restricted to account setup in production. Both login screens accept authenticator and recovery codes. Non-practitioner administrators cannot author treatment plans or verify informed consent. Receptionists and doctors must use approved tariff/treatment prices; manual prices and discounts require tariff-management permission.

## Credential exposure and containment

1. The incident commander records the incident time, affected service and credential identifiers, and an access-controlled evidence location. Do not copy secret values or patient records into tickets, chat, or CI logs.
2. Restrict the affected ingress, disable compromised accounts or integration principals, and revoke affected user sessions. Preserve audit events and provider logs. Stop active exploitation before making broad configuration changes.
3. Rotate exposed database, AWS, delivery, collector, and signing credentials at their respective providers. Deploy the replacements through the secrets manager, verify service health, and revoke old credentials. Use a coordinated overlap where supported to avoid leaving services with invalid credentials.
4. A JWT-key rotation invalidates existing access tokens. Revoke refresh sessions too when compromise is suspected. An MFA/account-encryption-key rotation requires a deliberate migration of encrypted MFA secrets and queued account payloads; replacing the key alone makes those values unreadable. Reset compromised MFA enrollment through a verified administrative process.
5. Check access during the exposure window, affected patients/tenants, unexpected exports, privilege changes, and new credentials. Follow the organization's applicable notification and record-retention requirements with the responsible privacy/legal owner.
6. Patch the cause, run regression and deployment checks, restore access gradually, and record the incident review and follow-up owner. Git-history cleanup does not revoke credentials and does not replace provider rotation.

## Recovery and emergency access

The recovery owner sets and approves RPO/RTO for the deployed service. A daily workflow alone is not evidence that its RPO is met. Alert on missed/failed runs and measure actual restore duration.

Database recovery: use the separately escrowed key and encrypted archive, verify its checksum, restore to an isolated PostgreSQL instance, compare table fingerprints, rehearse migrations, and verify audit/consent history. Restore clinical objects as well as database metadata before reopening patient-record access.

Document recovery: `backend/scripts/verify-document-recovery.mjs` reads referenced object bytes, stores AES-256-GCM archives and an encrypted manifest in the separate backup bucket, retrieves and decrypts them, and verifies restored checksums. It does not change source objects. The recovery workflow must have source-read and backup-write credentials configured before enabling it. The encrypted manifest maps archives to original object keys; protect both it and the recovery key. Perform a full isolated application restore in addition to the byte-roundtrip check before claiming end-to-end disaster recovery readiness.

Emergency access: retain a provider-controlled break-glass account with MFA and offline recovery material under two-person custody. Use time-limited provider access, record every use, and revoke emergency grants immediately afterward. Do not implement a hardcoded application bypass or shared default administrator password.
