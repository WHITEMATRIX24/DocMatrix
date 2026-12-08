# Security remediation status

This change implements the repository work from the eight-priority remediation plan. It does not certify every PDF checkbox or mark live infrastructure controls complete. The PDF is an audit reference; its release sign-off remains an operational decision.

## Implemented application controls

- Dental reports select only public practitioner identity fields instead of returning complete user records.
- Incorporated the existing odontogram reference-ownership fix. Added patient-and-clinic composite foreign keys for consent, prescription-note, and treatment-plan references. Migration preflights reject inconsistent legacy data without silently deleting or rewriting records.
- Consent updates protect workflow-signed states. Accepted/in-progress treatment plans cannot replace stages; edits lock the plan before checking its current status. Inventory idempotency keys are namespaced by clinic and actor, and items with remaining stock cannot be deleted.
- Both clinic and platform login forms accept authenticator/recovery codes. Recovery-code consumption uses optimistic concurrency over the recovery-hash list.
- All protected routes require an explicit backend access policy. Added missing clinic/subscription role policies, per-user limits for sensitive authentication, writes, reads, and expensive operations, and cross-IP verification-token attempt limits.
- Public registration and password recovery use encrypted, leased background requests, generic acknowledgements, and per-address cooldowns. Registration queues a password hash and does not issue a session. New password hashing consistently uses bcrypt cost 12; login performs dummy work for unknown accounts and compensates for existing lower-cost hashes.
- Price/discount overrides require tariff-management permission; front-desk/doctor invoices must use approved prices. Existing business tests that exercise manual prices now use an authorized billing-manager actor; separate tests prove front-desk overrides are rejected.
- Shared navigation validation protects login redirects, including restored-session deep links. Invoice and treatment-plan synchronization collects bounded pages without silently truncating records or crossing session changes. Demo role switching is limited to demo mode. Remaining clinical persistence paths use the existing private in-memory browser-storage adapters.
- Explicit JSON/form body limits, bounded pagination/line-item arrays, field lengths, and bounded extensible clinical JSON complement the existing strict validation pipeline.
- Production outbound security delivery validates public destinations, pins DNS answers, verifies HTTPS, and does not follow redirects. Public/private IP regression cases are covered.
- Server-error responses and logs hide exception stacks. Audit stdout uses event metadata rather than raw descriptions/names; production does not write plaintext local audit archives. Repeated 401/403/429 responses create durable spike-alert events for the configured collector.
- Production builds exclude source maps and TypeScript declarations; an artifact checker enforces this. Secret scanning includes database-URI credentials, and key-file exclusions cover common private-key formats. Documentation URI passwords are placeholders. The legacy HTTP diagnostic script has no fallback signing secret and is restricted to a local non-production database.

## Deployment and recovery controls prepared

- Restricted runtime-role SQL and a production startup check reject privileged/table-owner database principals. Prisma 6 TLS requires `sslmode=require&sslaccept=strict`; `pg` preflight/recovery clients use `verify-full`.
- Hardened container Compose configuration, dependency-update configuration, CodeQL analysis, broader CI checks, readiness checks, and read-only post-deployment smoke tooling.
- Recovery requires an existing separately escrowed encryption key. Offsite writes request server-side encryption. Separate document-recovery tooling encrypts objects and their manifest, performs download/decryption/checksum restoration checks, and never modifies source objects.
- An incident-response and deployment runbook documents containment, rotation, restoration, emergency access, and release evidence: `SECURITY_OPERATIONS.md`.

## Local verification

- Complete backend unit suite: **593 passed**, with database-dependent suites skipped in this unit-only run.
- PostgreSQL verification: **83 passed**: 70 core cases, seven focused appointment cases, and six document cases, each against a newly created localhost database. All 25 migrations applied; Prisma reported no schema drift. Runtime-role rehearsals proved that application reads/outbox updates work while DDL, audit tampering, and migration-history access are denied.
- Frontend verification covers **502 distinct cases**. An earlier complete run passed 497 before the final navigation/pagination additions. The final bulk run passed 493, encountered one lazy-page readiness timeout and failed to start one worker under load; a sequential rerun of both affected files passed all 14 cases after fixing the page-readiness wait. Those 14 include cases already green in the bulk run and are not added directly to 493.
- Additional affected backend regression runs: **106 passed**, followed by **72 passed** after the final read-budget/audit refinements.
- Integrated headless browser verification: **ten UI/API/database checks and ten HTTP/database clinic workflows passed**, including queued registration, safe refresh-session navigation, patient persistence, prescribing, billing, consent withdrawal, and export.
- Backend/frontend production builds, frontend type checking, backend lint (warnings remain), credential scanning, and production artifact checks passed.
- Frontend and backend `npm audit`: **0 known vulnerabilities** for the checked lockfiles.
- Consent migration rehearsal verifies fresh installation, upgrade, existing-layout adoption, retry, and refusal of an incompatible schema while preserving existing records. A history-only reconciliation attempt with unrelated pending migrations is deliberately rejected.

Further verification results are recorded in the ignored `.verification` directories; these may contain synthetic test records and must not be uploaded indiscriminately.

## Still requires deployment/provider evidence

1. Apply the new migrations to the deployment database after backup and legacy-reference preflight. No live application database was migrated by this task.
2. Provision the non-owner runtime login and actual cloud least-privilege policies. Rotate historically exposed credentials at the providers, update deployment secrets, then revoke old credentials. Source cleanup cannot prove rotation.
3. Configure and verify production Redis, malware scanning, HTTPS ingress, email delivery, audit collection/alert routing, and private/versioned encrypted storage. Verify development/production separation.
4. Configure hosted CI secrets and branch protection/review requirements; review actual hosted CodeQL/container-scan results. Local workflow files do not enable provider settings.
5. Run offsite database and document restoration with the deployed buckets and separately escrowed keys, and rehearse a complete isolated application restore. Assign recovery ownership and approved RPO/RTO.
6. Deploy the reviewed build, execute production smoke checks using authorized synthetic accounts, and obtain release-owner approval.

Inbound webhook authentication is not applicable until inbound webhook endpoints exist. Protect any future endpoint with provider-signature verification and replay protection before enabling it.
