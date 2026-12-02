# Consent schema reconciliation

These two migrations reproduce the consent workflow and retain metadata found
by a read-only Neon schema inspection on 2 December 2026:

- `20261201130000_consent_workflow`: templates, signatures, procedure links,
  indexes, foreign keys and the unsigned default.
- `20261202090000_consent_provenance`: approval, anesthesia and document source
  metadata already in Neon, now also represented in Prisma. Approval is not inferred.

Both add missing objects and preserve matching existing ones. Catalog checks
reject conflicting column types, nullability, defaults, timestamp precision,
constraints or indexes rather than silently accepting an incompatible layout.
They never rewrite consent records or infer signatures from legacy statuses.
Only the default for future unspecified consent statuses becomes
`PENDING_SIGNATURE`; legacy statuses and their evidence remain unchanged.

These names have not been applied in the inspected Neon history. The earlier
local-only workflow migration was revised before deployment. If another
installation applied that earlier checksum, reconcile it separately through
an approved forward change rather than replacing its applied migration file.

From `backend`, install dependencies, generate Prisma and run:

```sh
npm run test:db:consent
npm run test:db
```

The consent runner uses only new disposable localhost databases. It tests a
fresh install, legacy upgrade with preserved records/revisions, adoption of
independently captured Neon metadata with synthetic records, and rejection of
an incompatible layout. Successful paths require zero full Prisma schema diff
and real consent workflow tests. No path uses `db push`.
`test/fixtures/consent-neon-layout.json` contains schema metadata only, without
patient records or credentials.

For an existing database that already matches the complete updated schema,
use Prisma's supported hotfix reconciliation to record existing changes without
executing DDL or copying patient records:

```sh
npm run db:reconcile:consent                 # read-only checks plus metadata evidence
npm run db:reconcile:consent -- --apply      # record the two verified migrations only
```

The script verifies TLS for Neon, checks existing migration checksums and
pending names, checks exact consent catalog definitions, and requires zero full
Prisma schema diff before writing. It saves migration metadata (excluding error
logs) under ignored `.verification/consent-history-*`, never reads patient rows,
and calls only `prisma migrate resolve --applied` for these two names. It checks
that prior migration rows remain unchanged and verifies zero schema diff again.
Repeated execution is a no-op once both matching checksums are recorded.
This is not suitable if any intended schema change is missing or mismatched.

For a fresh or genuinely older database, deploy through `prisma migrate deploy`
with an appropriate backup and release plan. Do not insert history manually or
mark unmatched migrations applied. See the official Prisma 6 hotfix workflow:
https://www.prisma.io/docs/orm/v6/prisma-migrate/workflows/patching-and-hotfixing

Both migrations are transactional, with a 10-second lock timeout and two-minute
statement timeout. Plan for table locks in the deployment window. Do not drop
clinical tables to undo migration history. No live patient data is required for
schema testing. The normal database regression runner includes the new tests.
