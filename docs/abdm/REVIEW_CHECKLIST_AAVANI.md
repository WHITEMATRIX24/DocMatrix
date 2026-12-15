# ABDM backend foundation — review checklist for Aavani

> **Reviewer:** Aavani  **Author:** Shameer (code written with Claude)
> **Branch:** `feat/abdm` (8 commits ahead of `origin/master`, latest `3344943`)
> **Covers tasks:** P1-4 (agree the gateway interface), P2-1 to P2-4 (module, client, schema, callback guard)
> **Time needed:** about 2 hours for the full review; 45 minutes for just Part A.

You are not being asked to approve everything line by line. You are the owner of M1 (ABHA), so the most
important question is: **"Can I build M1 on top of this, or is something missing?"** Parts A and B matter most.
Write answers in the "Your answer" column, and record any decision in `DESIGN.md` section 12.

---

## 0. Before you start

**Rules for this review**
- Review only. Do not commit to `master`, and do not push anything without Shameer's approval.
- Do your own changes on a separate branch from `feat/abdm`, or send comments to Shameer. Do not edit
  `feat/abdm` directly.
- Never put real credentials in any file you commit. `backend/.env` is ignored by git; keep it that way.

**Getting the code.** `feat/abdm` is currently **only on Shameer's machine** (it has not been pushed).
Pick one:

1. *Shameer approves a push* → `git fetch origin` then
   `git worktree add ../DocMatrix-abdm-review origin/feat/abdm`
2. *Until then* → review in Shameer's folder `DocMatrix-abdm-int` (screen share or a copy), or ask for the
   diff: `git diff origin/master..feat/abdm` (about 2,500 lines across 23 files; roughly half is tests and docs).

**Running the checks** (from the `backend` folder, after `npm install`):

| Check | Command | Expect |
|---|---|---|
| Build | `npm run build` | no errors |
| Types incl. tests | `npx tsc --noEmit -p tsconfig.json` | 0 errors |
| ABDM unit tests | `npx vitest run src/abdm` | 45 pass, 9 skipped |
| All unit tests | `npm run test:unit` | all pass |
| Real-database tests | `npm run test:db` | 12 files / 84 tests pass, "No difference detected" |

`npm run test:db` starts a throwaway PostgreSQL on your own computer and deletes it afterwards. It never
touches the shared Neon database. **Never run `prisma db push` or `prisma migrate` against Neon.**

---

## Part A — Gateway client interface (task P1-4) — most important

Files: `backend/src/abdm/gateway/gateway.client.interface.ts`, `gateway.client.ts`.

Your M1 code will call `post(url, payload, { clinicId, requestId? })` and `get(url, { clinicId, requestId? })`.
Read the interface, then try to write (on paper) the call for "send Aadhaar OTP" and "fetch ABHA profile".

| # | Question | Why it matters | Your answer |
|---|---|---|---|
| A1 | Is `clinicId: string \| null` as a **required** option fine for every M1 call? When would you pass `null`? | Forces every call to state its clinic (team rule). | |
| A2 | **Hosts.** ABHA enrolment APIs live on a different host (`ABDM_ABHA_BASE_URL`) from the gateway (`ABDM_BASE_URL`). The client only resolves relative paths against the gateway host. Is passing the full https URL good enough, or do you want an option like `host: 'gateway' \| 'abha'`? | Easy to call the wrong host by accident. | |
| A3 | **Extra headers.** The client sets `Authorization`, `REQUEST-ID`, `TIMESTAMP`, `X-CM-ID` and nothing else. Do the V3 ABHA calls you ran in Postman need extra headers (for example a per-user `X-token` / `T-token`)? If yes, we need a `headers` option. | **Likely gap.** M1 profile calls probably need it. Confirm in Postman. | |
| A4 | Does any M1 call need a **GET with query parameters**, a non-JSON body, or a binary response (the ABHA card PNG/PDF)? The client always sends/returns JSON. | The card download would not work as it is. | |
| A5 | Does any M1 call need `Authorization` to be something other than the gateway session token? | The client hard-wires the gateway token. | |
| A6 | Is the result shape OK? `{ requestId, status, body }`, with `body: null` on 202 (answer comes later by callback). | Your service must handle "202 now, result later". | |
| A7 | Retries: the client retries 429/502/503/504 and network errors twice, and re-logs in once on 401. Is retrying a **POST** safe for OTP calls (could it send two OTPs)? | A retry after a lost response might trigger a second SMS/OTP. | |
| A8 | The client **refuses to send** if the request cannot be saved to the database. Acceptable? | Safe but means a database outage blocks ABDM calls. | |

**Decision for P1-4:** ☐ Approved as is  ☐ Approved after changes (list them): ______________________

---

## Part B — Database schema (DESIGN.md §3, migration `20261215120000_abdm_foundation`)

Files: `backend/prisma/schema.prisma` (search for `PatientAbhaLink`), the migration folder, DESIGN.md §3.

The overall shape was approved by Shameer on 2026-12-15, but you own M1, so check it fits.

| # | Question | Your answer |
|---|---|---|
| B1 | **ABHA number format.** ABHA numbers appear as `91-1234-5678-9012` (with dashes) and as 14 digits. Which do we store? We need one normalised form or the "same ABHA twice" check (unique per clinic) will miss duplicates. | |
| B2 | Is `PatientAbhaLink` enough for M1? It stores number, address, `kycVerified`, `verifiedAt`. Do you need to keep anything from the ABHA profile (name, gender, date of birth, mobile, address) to compare with the DocMatrix patient, or is comparing at link time enough? (Storing less is better for privacy.) | |
| B3 | **One ABHA per patient, one patient per ABHA number (per clinic).** Right? What about a child using a parent's ABHA, or two patients sharing a mobile number (the app already allows shared mobiles)? | |
| B4 | Is plain-text storage of the ABHA number acceptable (open question Q1)? It is an identifier, not Aadhaar, and Aadhaar is never stored. | |
| B5 | `User.hprId` is a single nullable text column. Is that enough for the dentist's HPR ID, and should it be shown or edited in Staff Management (task P3-7)? | |
| B6 | Does anything in M1 need a table that is not here (for example storing a pending OTP transaction ID between "send OTP" and "confirm OTP")? Note: do **not** store OTPs. A transaction ID kept in the database or Redis for a few minutes may be needed. | |

**Mechanical checks (should all be true):**
- ☐ The migration only **adds** things (5 tables + `User.hprId`); no `DROP`, no changes to existing columns.
- ☐ Every ABDM table has `clinicId`; patient references use `[patientId, clinicId]` compound keys.
- ☐ `schema.prisma` and the migration are in the same commit (`229e4ed`).

**Decision:** ☐ Approved  ☐ Changes needed (list): ______________________

---

## Part C — Callback guard and routes

Files: `backend/src/abdm/gateway/abdm-callback.guard.ts`, `gateway-token.verifier.ts`,
`backend/src/abdm/abdm-callback.controller.ts`.

Background: ABDM calls **us** back with results. The guard decides whether such a call is really from ABDM.

| # | Question | Your answer |
|---|---|---|
| C1 | The guard checks the gateway's digital signature on the token (RS256, against ABDM's published public keys), expiry, and rejects a repeated `REQUEST-ID` with 409. Does anything in the Scan & Share flow you tested look different (different token type, no `REQUEST-ID`)? | |
| C2 | **Route paths are not confirmed.** The 7 paths in the controller come from DESIGN.md and may not match what ABDM actually calls. In Postman/sandbox, what URL does ABDM call for Scan & Share (`scan-share`)? Please record the real path in DESIGN.md §2.2. | |
| C3 | What does the Scan & Share callback body look like (fields)? We will need this to write the handler. | |
| C4 | If ABDM re-sends a callback with the **same** `REQUEST-ID` (for example after a timeout), our guard answers 409. Does the sandbox do that? | |
| C5 | Callbacks carry no clinic. For Scan & Share, how do we find the clinic (via the facility/HIP ID in the payload, matched to `AbdmFacility`)? | |

**Mechanical checks:**
- ☐ With `ABDM_ENABLED` unset, the callback routes answer **404** (they do not exist).
- ☐ The callback bodies and tokens are never logged. Search `logger.` and `console.` in `src/abdm` (ignoring
  `*.spec.ts`): there should be exactly one hit, a warning in `gateway.client.ts` that prints only a request ID.
- ☐ Unauthenticated callbacks never write to the database (test: "never writes to the log for unauthenticated calls").

---

## Part D — Configuration and security (quick pass)

Files: `backend/src/abdm/abdm.config.ts`, `backend/.env.example`.

- ☐ `ABDM_ENABLED=false` by default; the app starts normally without ABDM credentials.
- ☐ When enabled, a missing value stops startup with a clear message that never prints the secret.
- ☐ URLs must be `https`; nothing is hard-coded to an ABDM address.
- ☐ `.env.example` has only empty values, no real credentials. `git grep -i "secret"` shows nothing real.
- ☐ Errors returned to the caller are generic ("Invalid ABDM callback credentials") and reveal nothing.
- ☐ Request logs store only operation, status, HTTP code and clinic; **never** request bodies (they can
  contain patient data).

**Anything that worries you about patient privacy or Aadhaar handling?** ______________________

---

## Part E — What is deliberately NOT done yet (so you don't report it as a bug)

- No real call to ABDM has been made. All tests use fakes. The first real call needs sandbox credentials (P0-1).
- Route paths and the session/JWKS paths are unconfirmed (`ABDM_SESSION_PATH`, `ABDM_JWKS_PATH` are left blank).
- Callback routes only acknowledge with 202; they do not process anything yet.
- No frontend work, no ABHA services, no FHIR/consent code (those are your M1 and Shameer's M2 phases).
- The `AbdmGatewayRequest` table grows forever (no cleanup job yet).
- The branch has not been pushed, and nothing has been merged to `master`.

---

## Sign-off

| Part | Reviewer decision | Comments / changes requested | Date |
|---|---|---|---|
| A. Gateway interface (P1-4) | ☐ Approve ☐ Changes | | |
| B. Schema | ☐ Approve ☐ Changes | | |
| C. Callback guard | ☐ Approve ☐ Changes | | |
| D. Config & security | ☐ Approve ☐ Changes | | |

**When you finish:**
1. Add one line per decision to `DESIGN.md` section 12 (and answer the open questions in section 11).
2. If you approve Part A, set task **P1-4** to *Done* in `docs/abdm/TASKS.md`; otherwise list the needed changes.
3. Tell Shameer. Any change you request goes into a new commit on `feat/abdm`, not into `master`.
