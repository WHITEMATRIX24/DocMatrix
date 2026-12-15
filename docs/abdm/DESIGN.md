# DocMatrix × ABDM — Technical Design

> **Status:** Draft — Phase 1 (research)
> **Owners:** Shameer (foundation + M2), Aavani (M1 + settings)
> **Last updated:** 2026-12-15
> **Sandbox environment:** `https://dev.abdm.gov.in` / CM-ID `sbx`

This document is the agreed technical specification that both developers work from.
No code should be written until sections marked **MUST AGREE** are signed off by both owners.

---

## Table of contents

1. [Sandbox credentials and setup](#1-sandbox-credentials-and-setup)
2. [ABDM API surface we use](#2-abdm-api-surface-we-use)
3. [Database schema — MUST AGREE](#3-database-schema--must-agree)
4. [AbdmGatewayClient interface — MUST AGREE](#4-abdmgatewayclient-interface--must-agree)
5. [M1 — ABHA flows](#5-m1--abha-flows)
6. [M2 — HIP flows](#6-m2--hip-flows)
7. [FHIR record mapping](#7-fhir-record-mapping)
8. [Security requirements](#8-security-requirements)
9. [Environment variables](#9-environment-variables)
10. [Testing strategy](#10-testing-strategy)
11. [Open questions](#11-open-questions)
12. [Decisions log](#12-decisions-log)

---

## 1. Sandbox credentials and setup

| Item | Value | Who holds it |
|---|---|---|
| Sandbox base URL | `https://dev.abdm.gov.in` | — |
| ABHA enrolment base URL | `https://abhasbx.abdm.gov.in` | — |
| CM-ID (sandbox) | `sbx` | — |
| Client ID | _fill in after sandbox registration_ | Shameer |
| Bridge / callback base URL | _fill in after tunnel setup_ | Shameer |
| HFR facility ID (sandbox) | _fill in after HFR registration_ | Aavani |

> **Note:** Never commit credentials. Add them to `backend/.env` only (already in `.gitignore`).
> See [Section 9](#9-environment-variables) for the full `.env` key list.

**Registration steps:**
- [ ] Shameer — register at [sandbox.abdm.gov.in](https://sandbox.abdm.gov.in), request client ID/secret
- [ ] Aavani — register clinic in HFR sandbox, record facility ID
- [ ] Shameer — set up cloudflared/ngrok tunnel, record public callback URL
- [ ] Both — run Postman against sandbox, record every request/response shape in Section 2

---

## 2. ABDM API surface we use

> Fill in exact paths after Postman exploration. Use the sandbox documentation as source of truth.
> Do NOT hard-code paths in source; they go in `abdm.config.ts`.

### 2.1 Session (gateway)

| Step | Method + path | Notes |
|---|---|---|
| Get access token | `POST /v0.5/sessions` | _Confirm v3 path in sandbox docs_ |

**Response shape (fill in):**

```json
{
  "accessToken": "",
  "tokenType": "bearer",
  "expiresIn": 1800,
  "refreshToken": "",
  "refreshExpiresIn": 0
}
```

---

### 2.2 M1 — ABHA enrolment (Aavani owns)

| Step | Method + path | Notes |
|---|---|---|
| Fetch public key | `GET /v3/enrollment/enrolByAadhaar/getPublicKey` | RSA-OAEP encrypt Aadhaar before sending |
| Send Aadhaar OTP | `POST /v3/enrollment/enrolByAadhaar` | _Fill in after Postman_ |
| Confirm Aadhaar OTP | `POST /v3/enrollment/enrolByAadhaar/confirm` | Returns ABHA number + address |
| Suggest address | `POST /v3/enrollment/enrolByAadhaar/suggest` | Returns list of available ABHA addresses |
| Select address | `POST /v3/enrollment/enrolByAadhaar/select` | Finalises ABHA address |
| Verify by ABHA OTP | `POST /v3/enrollment/enrolByLoginMethodId` | For existing ABHA holders |
| Verify by mobile OTP | `POST /v3/enrollment/enrolByMobileOtp` | Alternative verify path |
| Get ABHA profile | `GET /v3/enrollment/profile` | Fetches card-ready details |
| Download ABHA card | `GET /v3/enrollment/pngCard` or `/pdfCard` | PNG or PDF |

**Callback (Scan & Share, server-to-server):**

| Event | POST path on DocMatrix | Notes |
|---|---|---|
| Patient profile share | `/api/abdm/callbacks/scan-share` | Gateway POSTs patient profile after QR scan |

---

### 2.3 M2 — HIP flows (Shameer owns)

| Step | Method + path | Notes |
|---|---|---|
| Register bridge URL | `POST /v0.5/bridges/addUpdateService` | One-time setup |
| Care context link | `POST /v0.5/links/link/add-contexts` | After creating a care context |
| Patient discovery | Callback: `POST /api/abdm/callbacks/care-contexts/discover` | Gateway-initiated |
| Link init | Callback: `POST /api/abdm/callbacks/links/link/on-init` | _Fill in_ |
| Link confirm | Callback: `POST /api/abdm/callbacks/links/link/on-confirm` | _Fill in_ |
| Consent notify | Callback: `POST /api/abdm/callbacks/consents/hip/notify` | Consent artefact arrives here |
| Health info request | Callback: `POST /api/abdm/callbacks/health-information/hip/request` | Data pull request |
| Health info transfer | `POST {dataPushUrl}` | DocMatrix pushes FHIR bundles to requester |
| Health info notify | `POST /v0.5/health-information/notify` | Tells gateway the push is done |

> All gateway-initiated calls are async. We reply `202 Accepted` immediately, then process.

---

## 3. Database schema — MUST AGREE

> **Team rule:** schema.prisma is owned by Shameer. Changes require the other person's review.
> All migrations run on the **isolated database** (`npm run test:db`), never on the shared Neon DB.

### 3.1 New models — APPROVED 2026-12-15, implemented in `20261215120000_abdm_foundation`

Implemented exactly as below except for these refinements made while writing the migration:

1. **Compound foreign keys.** Patient and ABHA-link references use `[patientId, clinicId]` / `[abhaLinkId, clinicId]` (the repo's existing tenant-isolation pattern), so a row can never point at another clinic's patient. Verified by `abdm.postgres.spec.ts`.
2. **One care context per source.** Added `@@unique([clinicId, sourceType, sourceId])` on `AbdmCareContext`.
3. **Column types.** Timestamps are `timestamptz(6)`. `PatientAbhaLink` uniqueness on the patient is declared as `[patientId, clinicId]` (Prisma requires the foreign-key order).
4. **Q1 (ABHA number encryption), provisional:** stored as plain text. A unique constraint on `[clinicId, abhaNumber]` needs a deterministic value, which application-level randomised encryption would break. It is an identifier, not an Aadhaar number (Aadhaar is never stored). Relies on database encryption at rest. Revisit if NHA or counsel requires more.

#### `PatientAbhaLink`

Stores a verified ABHA identity linked to a patient. One patient can have at most one ABHA link per clinic.

```
model PatientAbhaLink {
  id          String   @id @default(uuid())
  patientId   String
  clinicId    String
  abhaNumber  String   // 14-digit, stored encrypted at rest  (TBD — confirm key management)
  abhaAddress String   // e.g. name@abdm or name@sbx
  kycVerified Boolean  @default(false)
  verifiedAt  DateTime?
  createdAt   DateTime @default(now())
  updatedAt   DateTime @updatedAt

  patient Patient @relation(fields: [patientId], references: [id], onDelete: Cascade)
  clinic  Clinic  @relation(fields: [clinicId], references: [id], onDelete: Restrict)

  @@unique([clinicId, patientId])          // one ABHA per patient per clinic
  @@unique([clinicId, abhaNumber])         // prevent duplicate ABHA across patients
  @@index([clinicId, abhaAddress])
}
```

> **Open question:** should ABHA number be encrypted at the DB column level or at the application layer?
> See [Section 11](#11-open-questions) Q1.

---

#### `AbdmFacility`

HFR facility and bridge IDs for a clinic. Extends `Clinic` without widening it.

```
model AbdmFacility {
  id           String  @id @default(uuid())
  clinicId     String  @unique
  hfrFacilityId String
  hipId        String
  bridgeId     String?
  registeredAt DateTime?
  createdAt    DateTime @default(now())
  updatedAt    DateTime @updatedAt

  clinic Clinic @relation(fields: [clinicId], references: [id], onDelete: Restrict)
}
```

---

#### `AbdmCareContext`

Each DocMatrix clinical record (note, prescription, document) that is exposed via HIP.

```
model AbdmCareContext {
  id              String   @id @default(uuid())
  clinicId        String
  patientId       String
  abhaLinkId      String
  referenceNumber String   // unique within patient — e.g. "note-{noteId}" or "rx-{rxId}"
  display         String   // human label shown in ABHA app, e.g. "OP Visit 2026-12-15"
  hiType          String   // NRCeS HI type: OPConsultRecord | PrescriptionRecord | DiagnosticReportRecord
  sourceType      String   // "ClinicalNote" | "Prescription" | "PatientDocument"
  sourceId        String   // FK to the source record's id
  linkedAt        DateTime?
  createdAt       DateTime @default(now())
  updatedAt       DateTime @updatedAt

  clinic    Clinic         @relation(fields: [clinicId], references: [id], onDelete: Restrict)
  patient   Patient        @relation(fields: [patientId], references: [id], onDelete: Restrict)
  abhaLink  PatientAbhaLink @relation(fields: [abhaLinkId], references: [id], onDelete: Restrict)

  @@unique([clinicId, patientId, referenceNumber])
  @@index([clinicId, patientId])
}
```

---

#### `AbdmConsentArtefact`

Incoming consent artefact from the consent manager. Governs what we may share.

```
model AbdmConsentArtefact {
  id              String   @id @default(uuid())
  clinicId        String
  consentId       String   @unique   // ABDM-issued consent request ID
  consentDetail   Json               // full artefact from the gateway
  hiTypes         String[]           // allowed HI types
  dateRangeFrom   DateTime
  dateRangeTo     DateTime
  expiry          DateTime
  status          String   @default("GRANTED")  // GRANTED | REVOKED | EXPIRED
  createdAt       DateTime @default(now())
  updatedAt       DateTime @updatedAt

  clinic  Clinic @relation(fields: [clinicId], references: [id], onDelete: Restrict)

  @@index([clinicId, status, expiry])
}
```

---

#### `AbdmGatewayRequest`

Correlates outgoing requests and incoming callbacks by `REQUEST-ID`.

```
model AbdmGatewayRequest {
  id          String   @id @default(uuid())
  clinicId    String?
  requestId   String   @unique   // UUID we generated; sent as REQUEST-ID header
  operation   String             // e.g. "care-context.link", "data-push"
  status      String   @default("PENDING")  // PENDING | ACKNOWLEDGED | FAILED
  payload     Json?              // outgoing request body (no PII)
  response    Json?              // gateway callback body
  createdAt   DateTime @default(now())
  updatedAt   DateTime @updatedAt

  @@index([requestId])
}
```

---

### 3.2 Additions to existing models

```
// User — add HPR ID for practitioners who sign shared records
hprId  String?   // Healthcare Professionals Registry ID

// Prescription, ClinicalNote — add a flag for care-context creation
abdmCareContextId  String?   // null until linked
```

> **Decision:** only `User.hprId` was added. The `abdmCareContextId` columns on `Prescription` and `ClinicalNote` were dropped: `AbdmCareContext.sourceType/sourceId` already links back to the source record, and this leaves the finalised clinical tables untouched.

---

## 4. AbdmGatewayClient interface — MUST AGREE

> Aavani mocks this interface in her M1 service until Shameer's real implementation exists.
> Agree and freeze this before either of you writes service code.

```typescript
// backend/src/abdm/gateway/gateway.client.interface.ts

export interface AbdmRequestResult {
  requestId: string;   // the UUID we sent as REQUEST-ID
  status: number;      // HTTP status (202 = accepted, anything else = error)
  body: unknown;       // gateway response body, null on 202
}

/** Per-call context. clinicId is REQUIRED so no call can forget the tenant. */
export interface AbdmCallOptions {
  clinicId: string | null;   // clinic the call is made for; null only if it belongs to none
  requestId?: string;        // override the generated REQUEST-ID
}

export interface IAbdmGatewayClient {
  /**
   * Send an authenticated POST to the ABDM gateway.
   * Automatically handles token caching and standard headers.
   * Logs the request (operation, status, HTTP code, clinicId; never bodies)
   * to AbdmGatewayRequest, and does not send it if it cannot be logged.
   */
  post(url: string, payload: unknown, options: AbdmCallOptions): Promise<AbdmRequestResult>;

  /**
   * Send an authenticated GET.
   */
  get(url: string, options: AbdmCallOptions): Promise<AbdmRequestResult>;

  /**
   * Fetch or return a cached access token (exposed for testing only).
   */
  getAccessToken(): Promise<string>;
}
```

**Standard headers sent on every request (Shameer's implementation adds these):**

| Header | Value |
|---|---|
| `Authorization` | `Bearer {accessToken}` |
| `REQUEST-ID` | UUID (generated per call if not supplied) |
| `TIMESTAMP` | ISO UTC, e.g. `2026-12-15T10:30:00.000Z` |
| `X-CM-ID` | `sbx` (sandbox) / `abdm` (production) |
| `Content-Type` | `application/json` |

---

## 5. M1 — ABHA flows

> Owner: Aavani. File: `backend/src/abdm/abha/`

### 5.1 Create ABHA via Aadhaar OTP

```
Frontend (NewPatientPage)
  → POST /api/abdm/abha/enrol/aadhaar-otp        (sends encrypted Aadhaar)
      ← { txnId }
  → POST /api/abdm/abha/enrol/aadhaar-otp/confirm (sends txnId + OTP)
      ← { abhaNumber, abhaAddress }
  → POST /api/abdm/abha/enrol/address/suggest     (optional: pick custom address)
  → PATCH /api/patients/:id/abha-link             (Shameer's patients controller, links to patient)
```

### 5.2 Verify existing ABHA

```
Frontend (PatientProfilePage)
  → POST /api/abdm/abha/verify/mobile-otp   or   /verify/abha-otp
      ← { txnId }
  → POST /api/abdm/abha/verify/confirm
      ← { abhaNumber, abhaAddress, kycVerified }
  → PATCH /api/patients/:id/abha-link
```

### 5.3 Scan & Share

```
Patient scans clinic QR (HFR QR)
  → ABDM gateway POSTs patient profile to /api/abdm/callbacks/scan-share
      ← 202 (AbdmCallbackGuard validates gateway token)
  Backend queues the profile → Reception UI shows pending match
  Staff confirm → PATCH /api/patients/:id/abha-link
```

### 5.4 UI touch points

- `src/features/abdm/AbhaRegistrationStep.tsx` — step within NewPatientPage
- `src/features/abdm/AbhaBadge.tsx` — badge on PatientProfilePage
- `src/features/abdm/ScanShareQueue.tsx` — reception queue (new page or modal)
- `src/services/abdmApi.ts` — all ABDM frontend API calls

---

## 6. M2 — HIP flows

> Owner: Shameer. File: `backend/src/abdm/hip/`

### 6.1 Care context creation

Triggered when a clinical record is finalised (prescription, note, document upload).

```
ClinicalNote / Prescription finalised
  → HipService.createCareContext(sourceType, sourceId, patientId, clinicId)
      → creates AbdmCareContext record
      → AbdmGatewayClient.post(".../links/link/add-contexts", { careContexts })
      → store requestId in AbdmGatewayRequest (PENDING)
  Callback: POST /api/abdm/callbacks/links/link/on-add-contexts
      → update AbdmGatewayRequest to ACKNOWLEDGED
      → update AbdmCareContext.linkedAt
```

### 6.2 Patient discovery (gateway-initiated)

```
ABDM app → gateway → POST /api/abdm/callbacks/care-contexts/discover
  AbdmCallbackGuard validates token
  HipCallbacksController matches patient by name + mobile + DOB (fuzzy, within clinic)
  Replies to gateway: POST .../care-contexts/on-discover  with matched care contexts
```

### 6.3 Consent and data sharing

```
Consent artefact arrives: POST /api/abdm/callbacks/consents/hip/notify
  ConsentService stores AbdmConsentArtefact
  Replies 202, then notifies gateway it was received

Data request: POST /api/abdm/callbacks/health-information/hip/request
  ConsentService validates artefact (not revoked, not expired, hi-type allowed)
  DataTransferService builds FHIR bundles for allowed care contexts
  Encrypts with ECDH (Fidelius scheme, Curve25519 + AES-256-GCM)
  POST {dataPushUrl} (encrypted bundles)
  POST .../health-information/notify (gateway told push is done)
```

---

## 7. FHIR record mapping

> Owner: Shameer (builders), Aavani (review/test).
> Reference: NRCeS ABDM FHIR IG — https://nrces.in/ndhm/fhir/r4/index.html

| DocMatrix record | FHIR profile | Key fields |
|---|---|---|
| `Prescription` + items | `PrescriptionRecord` (Bundle) | Medication requests, prescriber HPR ID, date |
| `ClinicalNote` | `OPConsultRecord` (Bundle) | Chief complaint, diagnosis, odontogram summary |
| `PatientDocument` (X-ray, OPG, PDF report) | `DiagnosticReportRecord` or `HealthDocumentRecord` | Attachment (base64 or URL), report date |

**Rules:**
- Only finalised records with `status = FINALIZED` are shared
- Respect legal hold: skip any `PatientDocument` where `Patient.legalHold = true`
- Strip all clinic-internal fields (invoices, billing notes) before building the bundle
- Validate bundles against the NRCeS IG before push (use HL7 FHIR Validator in CI)
- **Status:** `backend/src/abdm/fhir/prescription-bundle.mapper.ts` builds the PrescriptionRecord document Bundle (Composition first, SNOMED 440545006, HPR and HFR identifiers only when configured, finalised prescriptions only). Shared builders are in `fhir-common.ts`; `opconsult-bundle.mapper.ts` builds the OPConsultRecord from a finalised `ClinicalNote` (chief complaint, examination, diagnoses, procedure, follow-up). OPConsult section codes for Chief complaints and Physical exam are unconfirmed, and `historyNotes`, `materialsUsed`, `treatmentRecommendations`, `referralNotes` and `painSeverity` are not mapped yet (team to decide). `diagnostic-report-bundle.mapper.ts` builds the DiagnosticReportRecord for one Radiology or Lab Report document with the file base64-attached (caller loads the bytes). It refuses legal-hold patients, archived documents, other categories, PDF/JPEG/PNG-only mismatches, empty files and files over 5 MB (the cap is an assumption to confirm in the sandbox). Document-level legal hold is not in this branch yet, so only the patient-level flag is checked. All three are drafts: prescription medicines are text only with no drug coding, and it has not been run through the HL7 validator, so profile conformance is unproven.

---

## 8. Security requirements

- **Never store Aadhaar numbers.** Encrypt before transit, discard after the OTP transaction.
- **Never log OTPs or token values** in audit logs or console output.
- **Callback guard:** `AbdmCallbackGuard` verifies the ABDM gateway's access token on every inbound callback. Reject replayed `REQUEST-ID` values (check `AbdmGatewayRequest` for duplicates).
- **Consent enforcement:** before sharing any record, check that the `AbdmConsentArtefact` is GRANTED, not expired, and covers the HI type and date range.
- **Data encryption:** follow the Fidelius reference implementation for ECDH + AES-GCM. Do not write your own crypto.
- **Audit log:** call `AuditLogService.recordRequest` for every ABHA lookup, link, consent receipt, and data push. Use the existing `AuditEvent` model.
- **clinicId on every query** (team rule — no exceptions).
- **DPDP Act 2023:** patients must be informed of the purpose before ABHA linking; records this in `PatientConsent` (existing model).

---

## 9. Environment variables

Add these to `backend/.env` (never commit).

```env
# ABDM sandbox credentials (replace with production values on go-live)
ABDM_CLIENT_ID=
ABDM_CLIENT_SECRET=
ABDM_BASE_URL=https://dev.abdm.gov.in
ABDM_ABHA_BASE_URL=https://abhasbx.abdm.gov.in
ABDM_CM_ID=sbx
ABDM_CALLBACK_BASE_URL=https://<your-tunnel>.trycloudflare.com
```

Add corresponding keys to `backend/.env.example` with blank values and a comment.

---

## 10. Testing strategy

| Layer | Tool | Responsibility |
|---|---|---|
| Unit — gateway client, crypto helpers | Vitest + `vi.fn()` stub for `fetch` | Shameer |
| Unit — ABHA service, FHIR mappers | Vitest + mock `IAbdmGatewayClient` | Aavani (M1), Shameer (M2/FHIR) |
| Integration — DB models | `abdm.postgres.spec.ts` via isolated Postgres | Both |
| E2E — sandbox | NHA M1/M2 test-case sheet, run manually against dev.abdm.gov.in | Aavani owns the sheet |
| Security — callback guard | Vitest: send requests with invalid/missing gateway token | Shameer |

**Add `abdm.postgres.spec.ts` to `backend/scripts/isolated-db.mjs`** when it exists.

---

## 11. Open questions

| # | Question | Owner | Answer |
|---|---|---|---|
| Q1 | Should ABHA number be encrypted at DB column level (application-layer AES) or rely on Neon at-rest encryption? | Both | _Provisional:_ plain text (see §3.1 point 4) |
| Q2 | Do we store the full FHIR bundle we sent, or only the care-context reference? | Shameer | _Pending_ |
| Q3 | Scan & Share: should the reception queue be a new page or a modal/widget on the appointments page? | Aavani | _Pending_ |
| Q4 | For HPR ID: is dentist self-registration enough for M2, or does NHA require HPR-verified practitioners for data push? | Both | _Pending_ |
| Q5 | ABHA address: allow custom address selection, or always use the first suggestion? | Aavani | _Pending_ |
| Q6 | Data-transfer encryption (P4-5): how do we implement the Fidelius ECDH scheme safely? Community guides agree on 32-byte nonces, XOR of both nonces, HKDF-SHA256 (salt = first 20 bytes) and AES-256-GCM (IV = last 12 bytes), but describe the curve inconsistently (Weierstrass-form Curve25519 with 65-byte uncompressed public keys versus standard X25519, which Node supports natively). Not implemented: it cannot be checked without the official Fidelius CLI test vectors or sandbox access, and wrong crypto that only round-trips against itself would be worse than none. Plan: use the official Fidelius reference (CLI or library) and its test vectors. | Shameer | _Pending_ |

---

## 12. Decisions log

| Date | Decision | Decided by |
|---|---|---|
| 2026-12-15 | Branch: `feat/abdm` created from `origin/master` in separate worktree `DocMatrix-abdm-int` | Shameer |
| 2026-12-15 | No schema changes on shared Neon DB; all ABDM migrations run on isolated DB | Team rule |
| 2026-12-15 | Build M1 + M2 (HIP); skip M3 (HIU) and UHI for now | Agreed in plan |
| _fill in_ | AbdmGatewayClient interface agreed | _Both_ |
| 2026-12-15 | Prisma models approved (with the refinements in §3.1); migration `20261215120000_abdm_foundation` created and tested on an isolated database | Shameer (approved), implemented by Claude |
| 2026-12-15 | `AbdmGatewayRequest` usage: outgoing calls stored under their REQUEST-ID; inbound callback ids stored as `inbound:<REQUEST-ID>` so the two can never collide; replayed callbacks get 409; no request/response bodies stored (only operation, status, HTTP code) | Shameer (approved), implemented by Claude |
| 2026-12-15 | Gateway client interface changed: `post/get` take a required `AbdmCallOptions { clinicId (string or null); requestId? }` instead of a bare `requestId`; the clinic is stored on each `AbdmGatewayRequest` row. Still awaiting Aavani sign-off on the whole interface (P1-4) | Shameer (requested), implemented by Claude |
| 2026-12-15 | P3-7 backend: clinic HFR/HIP/bridge IDs saved through new admin-only endpoints (own clinic only); dentist HPR ID added to the staff update; uniqueness checked in code, not yet by database constraints (see 13.3) | Shameer (requested), implemented by Claude |

---

## 13. Settings API for HFR / HIP / HPR IDs (task P3-7, backend done)

Backend and the two settings screens are implemented and tested.
All routes need a logged-in clinic administrator (`ORGANIZATION_ADMIN` or `BRANCH_ADMIN`) and always act on the
caller's own clinic. The clinic is never taken from the request: a body that contains `clinicId` is rejected with 400.
Saving works whether or not `ABDM_ENABLED` is true, so a clinic can prepare its IDs before go-live.

### 13.1 Clinic identifiers — `GET` / `PUT /clinics/my-clinic/abdm-facility`

`GET` returns (nothing saved yet → `configured: false` and nulls):

```json
{ "configured": true, "hfrFacilityId": "IN0410000183", "hipId": "my-clinic-hip",
  "bridgeId": null, "registeredAt": null }
```

`PUT` body (all text is trimmed; `bridgeId` optional, blank or null clears it):

```json
{ "hfrFacilityId": "IN0410000183", "hipId": "my-clinic-hip", "bridgeId": "optional" }
```

Returns the same shape as `GET`. Errors: `400` invalid characters/length, `403` not an administrator,
`409` "This HIP ID is already in use." (another clinic has it; compared ignoring case).
`registeredAt` is not editable here; it is cleared automatically when an identifier changes.

### 13.2 Dentist HPR ID — existing `PATCH /clinics/my-clinic/staff/:id`

Send `hprId` in the usual staff update body: a string sets it, `null` or blank clears it, omitting it leaves it
unchanged. The staff list (`GET /clinics/my-clinic/staff`) and the update response now include `hprId`.

| Rule | Behaviour |
|---|---|
| Allowed roles | `DOCTOR`, `ORGANIZATION_ADMIN`, `BRANCH_ADMIN`; other roles get `400` |
| Unique per clinic | another staff member of the same clinic with the same ID (ignoring case) → `409` |
| Role change | moving someone to a role that cannot hold an HPR ID clears it |
| Who can edit | same as other staff edits; a branch admin cannot edit administrator accounts |
| Audit | `STAFF_HPR_ID_CHANGED` with `{ staffId, cleared }`; the ID value itself is never logged |

### 13.3 Known limits (decide before go-live)

1. **Formats are not confirmed.** Only unsafe characters are rejected (HFR/HIP: letters, digits, `.` `_` `-`; HPR also
   allows `@`). Tighten the patterns once the real sandbox formats are known (Aavani's Postman results, task P1-1).
2. **Uniqueness is checked in application code, not by the database.** Two simultaneous saves could in theory both pass.
   Adding unique indexes on `AbdmFacility.hipId` and `User(clinicId, hprId)` needs a migration (Shameer owns the schema);
   recommended before callbacks start routing by HIP ID.
3. **The "HIP ID already in use" message tells a clinic that some other clinic has that ID.** Acceptable for an
   identifier that is meant to be public, but worth knowing.
4. **Frontend:** `AbdmFacilitySection` is rendered under the clinic profile form (hidden in demo sessions); the HPR ID field is in the staff edit dialog for DOCTOR, ORGANIZATION_ADMIN and BRANCH_ADMIN only. Client-side formats mirror the backend (`src/features/abdm/abdmIds.ts`) and are equally unconfirmed. The UI says plainly that DocMatrix is not yet connected to ABDM.
