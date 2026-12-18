# Branch Staff Management

## Scope: read this first

This release provides **branch-level staff management**. It does **not** isolate clinical or
financial records by branch. Patients, appointments, clinical records, prescriptions, billing,
inventory and reports remain visible across the whole clinic according to each user's role.
A Branch Admin can still work with any patient's records and invoices, including entering a
manual price on an invoice. The practitioner list is deliberately clinic-wide.

## Rules

| | Organization Admin | Branch Admin |
|---|---|---|
| Branches | Create, edit, activate, deactivate | See own branch |
| Staff visible | All, one branch, or unassigned | Own branch only |
| Staff managed | Everyone, including moves between branches | Non-admins of own branch; no moves |

- A Branch Admin without a branch is refused by every clinic endpoint (`403`), in single-branch
  clinics too. Sign-in and `GET /auth/me` still work. An Organization Admin assigns the branch.
- Staff changes are authorized against the actor's and target's current stored branch and role.
- Organization Admins are organization-wide and never have a branch.
- Each other staff member belongs to at most one branch.
- The primary branch cannot be deactivated. No branch can be deactivated while it has active staff.
- Changing a member's branch ends their sessions and is audit-logged.

**Organization-wide actions.** Once a clinic has more than one active branch, Branch Admins are
refused: data export, activity log, clinic profile and privacy settings, clinical configuration
changes, tariff changes, consent template changes, and subscription details. Single-branch
clinics keep their previous permissions.

## API (all under `/clinics/my-clinic`)

| Endpoint | Notes |
|---|---|
| `GET /branches` | Organization Admin: all. Branch Admin: own |
| `POST /branches` | `{ name, address?, city?, state?, postalCode?, phone? }` |
| `PATCH /branches/:id` | Same fields plus `isActive` |
| `GET /staff?branchId=<id>\|unassigned` | Omit `branchId` for everything in your scope |
| `POST /staff` | Optional `branchId`; defaults to own or primary branch |
| `PATCH /staff/:id` | Optional `branchId` |

Branch: `{ id, name, address, city, state, postalCode, phone, isPrimary, isActive, activeStaffCount }`.
Staff items also carry `branchId` and `branch: { id, name } | null`.
Login, refresh and `GET /auth/me` carry `branchId` and `multiBranch`.

Errors: `404` for a branch or staff member outside your scope, `403` for a forbidden action,
`400` for an inactive or disallowed branch, `409` for a duplicate name or a branch with active staff.

**Telling a missing branch apart.** Every refusal is `{ statusCode, message, error, timestamp, path }`.
When a Branch Admin is refused because no branch is assigned, the body also has
`code: "BRANCH_ASSIGNMENT_REQUIRED"` (status `403`). Other refusals, such as a restricted action
in a multi-branch clinic, a role limit or a suspended clinic, have no `code`: show their `message`.
Never treat a bare `403` as a missing assignment.

**Export** (`GET /export`, clinic scope). `records.branches` lists the clinic's branches (all fields,
including inactive ones). Each `records.staff` item now also has `branchId`, `null` for Organization
Admins and for staff without a branch. Single-patient exports are unchanged.

**Profile freshness.** `branchId` and `multiBranch` come from sign-in, refresh and `GET /auth/me`.
The client re-reads `/auth/me` on focus, every minute, and right after any `403`.

## Frontend requirements

- Never write branch-filtered staff results into the app-wide staff cache (`cacheClinicStaff`).
- Organization Admins get an "All Branches" option; Branch Admins see their branch, fixed.
- Do not send `branchId` for the Organization Admin role.
- Hide restricted items when `role === 'BRANCH_ADMIN' && multiBranch`. The API enforces this regardless.

## Deployment

Applying this to a shared database needs separate approval.

**On shared databases use `prisma migrate deploy` only. Never `prisma migrate dev`**, `db push` or
`migrate reset`: the shared database holds migrations that this branch does not, and those
commands can offer to reset it.

Run every step with the migration-owner connection, in this order:

1. **Backup.** Take a backup or database branch and confirm it can be restored.
2. **Migration.** `npx prisma migrate deploy`. Check `npx prisma migrate status` first and review
   what is pending. The migration creates a "Main Branch" per clinic and assigns all
   non-Organization-Admin staff to it. No other existing data changes.
3. **Runtime-role grant.** Run `backend/ops/runtime-role.sql`. Until then a restricted runtime login
   cannot read the new `Branch` table.
4. **Verification.** Both counts must be `0`, and the last query must return `t, t, t, f`:

   ```sql
   SELECT count(*) FROM "Clinic" c WHERE NOT EXISTS
     (SELECT 1 FROM "Branch" b WHERE b."clinicId" = c."id" AND b."isPrimary");
   SELECT count(*) FROM "User" WHERE "clinicId" IS NOT NULL AND NOT "isPlatformAdmin"
     AND "role" <> 'ORGANIZATION_ADMIN' AND "branchId" IS NULL;
   SELECT has_table_privilege('docmatrix_runtime', '"Branch"', 'SELECT'),
     has_table_privilege('docmatrix_runtime', '"Branch"', 'INSERT'),
     has_table_privilege('docmatrix_runtime', '"Branch"', 'UPDATE'),
     has_table_privilege('docmatrix_runtime', '"Branch"', 'DELETE');
   ```

5. **Application deployment.** Then repeat the second count: staff created by the old application
   after step 2 are unassigned. Assign them (`GET /staff?branchId=unassigned`). An unassigned
   Branch Admin is locked out until then.

### If the migration fails

The migration is atomic, so nothing is partially applied. It gives up after 5 seconds if it cannot
lock a table; retry at a quieter time. Prisma blocks further deploys until the failure is recorded:

```sh
npx prisma migrate resolve --rolled-back 20261217090000_branch_staff_management
npx prisma migrate deploy
```

## Deployment runbook (additions)

These sections extend the order above. Nothing here replaces it. Every command that touches a shared
database needs separate approval from the team.

### Database backup and restore

Take the backup immediately before step 2 and prove it can be restored before continuing.

- **Neon (preferred).** Create a database branch from the current production state and note its
  name and the time. A branch is a copy-on-write snapshot, so it is fast and does not lock the source.
  Restoring means pointing the application at that branch, or using Neon's restore-to-time feature for
  the main branch. Decide who may do this before the deployment starts.
- **Any PostgreSQL.** `pg_dump --format=custom --file=docmatrix-before-branch-staff.dump "<url>"`.
  Prove the restore on a scratch database: `createdb scratch` then
  `pg_restore --dbname=scratch docmatrix-before-branch-staff.dump`, and compare the row counts of
  `"Clinic"`, `"User"` and `"Patient"` with the source.
- Keep the backup until the post-deployment smoke tests pass and one full business day has gone by.
- Never put the connection string in a ticket, chat or commit.

### Migration-history verification (shared / Neon database)

The shared database holds migrations that this branch does not (for example the refunds and
legal-hold migrations). Check before deploying:

1. `npx prisma migrate status` with the migration-owner connection. This only reads.
2. Every migration listed as applied in the database must exist in `backend/prisma/migrations`
   on the branch being deployed. A database migration the code does not have means the branch is behind
   or built from the wrong base. **Stop and merge first.**
3. The only pending migration must be `20261217090000_branch_staff_management`
   (plus any older ones you expect). Anything else pending needs a separate review.
4. Never use `migrate dev`, `migrate reset` or `db push` here. If `migrate status` reports drift,
   stop and ask.

### Runtime-role permission verification

After `backend/ops/runtime-role.sql`, connect **as the runtime role** (not the owner) and check:

```sql
SELECT has_table_privilege(current_user, '"Branch"', 'SELECT'),
       has_table_privilege(current_user, '"Branch"', 'INSERT'),
       has_table_privilege(current_user, '"Branch"', 'UPDATE'),
       has_table_privilege(current_user, '"Branch"', 'DELETE');   -- expect t, t, t, f
SELECT count(*) FROM "Branch";                                     -- must not raise "permission denied"
```

Also confirm the application's `DATABASE_URL` uses the runtime role. The role name in the SQL
(`docmatrix_runtime`) must match the real one; edit a copy if it differs, not the committed file.
The backend start-up check (`scripts/branch-startup-check.mjs`) fails if a clinic has no primary
branch or a Branch Admin has no branch, so run it against the database before switching traffic.

### Migration failure recovery

The migration has no explicit BEGIN/COMMIT: Prisma runs it as one transaction, so a failure leaves
nothing partly applied. See "If the migration fails" above for the `migrate resolve --rolled-back`
and re-deploy commands. A lock timeout (5 seconds) means retry at a quieter time. Any other error:
keep the message, do not retry blindly, and restore from the backup only if `migrate status` shows the
migration as applied but the verification queries fail.

### Backend-first deployment sequence

1. Backup (and restore test).
2. `migrate status`, then `migrate deploy`.
3. Runtime-role grant and the verification queries.
4. Deploy the **backend**. The old frontend keeps working against it: the new endpoints are additive and
   the existing responses only gained fields (`multiBranch`, `branches`, `clinicName`, `code`).
5. Check `GET /health/ready` and the start-up check, then smoke-test the API (below).
6. Deploy the **frontend** with the API configuration below.
7. Assign branches to any Branch Admin created after step 2 (`GET /staff?branchId=unassigned`).
8. Run the smoke tests again through the browser.

Do not deploy the frontend first: it calls branch endpoints that do not exist on the old backend.

### Frontend API configuration

The frontend builds API URLs from `VITE_API_BASE_URL`. If it is not set at **build time**, a production
build calls the same-origin prefix `/api` and a development build calls `http://localhost:3000`.

- Either set `VITE_API_BASE_URL` to the public backend URL when building, **or**
- configure the host to forward `/api/*` to the backend. The backend has no `/api` global prefix, so the rewrite must strip it (`/api/auth/login` becomes `/auth/login`).

It is baked in at build time, so changing it needs a rebuild. After deploying, open the browser network tab
on the login page and confirm requests go to the backend, not to the static host (which would
answer with `index.html` or a 404). Backend CORS must allow the frontend origin.

### Post-deployment smoke tests

Use a real test clinic with at least two branches, not production patients' data.

1. Organization Admin signs in: the branch dropdown lists "All Branches", each branch and "Unassigned".
2. Filter by one branch, then by Unassigned: the lists change and staff counts add up.
3. Create a staff member in a chosen branch, edit them, move them to another branch.
4. Branch Admin signs in: the branch is fixed, and org-wide menus are hidden when the clinic has more than
   one active branch.
5. As Branch Admin, try to open or edit staff of another branch: expect 404. Try to move staff: 403.
6. Deactivate the primary branch (expect 400) and a branch with active staff (expect 409).
7. A Branch Admin with no branch gets 403 with code `BRANCH_ASSIGNMENT_REQUIRED`.
8. Export the clinic data: it contains `branches` and `staff.branchId`.
9. Existing modules (patients, appointments, billing) still load.
10. Run the two verification counts from step 4 again: both must be `0`.

### Rollback considerations

- The migration is additive (new table, new nullable column, constraints, backfill). The previous
  application version ignores the new table and column, so **rolling the application back is safe and
  does not need a database rollback.**
- Rolling the database back is not automatic. There is no down migration. Use the backup only for real
  data damage, and expect to lose everything written after the backup was taken.
- If the backend is rolled back, roll the frontend back too; the new frontend needs the branch endpoints.
- While the backend is rolled back, staff created by the old code have no branch. Assign them
  after the next deployment (step 7).
- To turn off a failed deployment quickly, route traffic back to the previous release first, investigate
  second.

### Monitoring for HTTP 500 errors

The exception filter logs every unhandled error with its stack trace and returns a generic 500.

- Watch the application log for `ERROR` lines and the rate of 500 responses for at least the first hour
  and again after one business day. Pay attention to `POST /clinics/my-clinic/staff`, `PATCH`/`DELETE`
  on `/clinics/my-clinic/staff/:id` and the `/clinics/my-clinic/branches` routes.
- Alert on any sustained 500 rate above the pre-deployment baseline, or on any 500 from those routes.
- 403 with `BRANCH_ASSIGNMENT_REQUIRED` is expected for unassigned Branch Admins. A rising count means
  step 7 has not been done.
- For every 500, record the time, route, the log stack trace and the database error (if any) before
  restarting anything: restarts lose the evidence.
- Known open item: one unexplained 500 on `POST /clinics/my-clinic/staff` was seen once during local testing
  on a developer-run server whose log was not kept. It has not recurred in later runs. Keep the server
  log of any future test run.
