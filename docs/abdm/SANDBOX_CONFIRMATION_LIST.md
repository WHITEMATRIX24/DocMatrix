# ABDM sandbox: what to do first, and what to confirm

Nothing in this repo has talked to ABDM yet. Several pieces were written from
community guides, so each item below is a guess until a sandbox run proves it.
Work through this list during P0-1 and P1-1/P1-2, ticking each line with the
evidence (a Postman response or an official doc link). Never paste secrets,
real Aadhaar numbers or real patient data into this file.

## 1. Get access (P0-1, Shameer and Aavani together)

- [ ] Register on the ABDM sandbox and get a client ID and client secret.
- [ ] Put them in `backend/.env` only (never committed): `ABDM_CLIENT_ID`, `ABDM_CLIENT_SECRET`.
- [ ] Fill the other `ABDM_*` keys listed in `backend/.env.example` from the official sandbox docs.
- [ ] Keep `ABDM_ENABLED=false` until the checks below pass, then turn it on locally only.
- [ ] Use a throwaway local or Neon-branch database. Never the shared `neondb`.

## 2. Gateway and callbacks (P1-2, P0-4, P2-5)

| # | Question | Where it matters in code |
|---|---|---|
| G1 | Session (login) path and the JWKS path | `ABDM_SESSION_PATH`, `ABDM_JWKS_PATH` in config |
| G2 | Token issuer value in callback tokens | `ABDM_TOKEN_ISSUER`, `gateway-token.verifier.ts` |
| G3 | Real callback route paths (consent notify, discovery, link, data request, and so on) | `abdm-callback.controller.ts` (7 routes, TODO P1-2) |
| G4 | Does the gateway send extra headers we should check or echo? | `abdm-callback.guard.ts`, `gateway.client.ts` |
| G5 | Is the ABHA API a second host that accepts the same token? | `ABDM_ABHA_BASE_URL`, https-only host rule in `gateway.client.ts` |
| G6 | How a callback identifies the clinic (HIP ID in the body?) | needed before consent and care-context callbacks can be routed |
| G7 | Callback body shapes (consent notify first) | `consent/abdm-consent.service.ts` input mapping |
| G8 | Do the sandbox client ID and secret expire, and how long is the access token valid? | token refresh timing in `gateway.client.ts` |
| G9 | Does sandbox access have usage limits, test-data resets or an approval deadline? | planning only |

## 3. ABHA (P1-1)

| # | Question | Where it matters in code |
|---|---|---|
| A1 | Public certificate path, and the response shape (`publicKey`? nested?) | `abha/abha-public-key.provider.ts` |
| A2 | Is the key a bare key, a PEM or an X.509 certificate? | `abha/abha-crypto.ts` (certificate input is untested) |
| A3 | Padding: RSA-OAEP with SHA-1 (MGF1 SHA-1) accepted, and others rejected? | `encryptForAbha` |
| A4 | Aadhaar OTP request and enrol payloads, including the consent block, scope and timestamp fields | not written yet (P3-2) |
| A5 | What happens when the Aadhaar mobile and the entered mobile differ | not written yet (P3-2) |
| A6 | OTP retry and expiry rules, and whether resending is safe | gateway client retry rules |
| A7 | ABHA number format, and whether it may be stored in plain text | DESIGN.md Q1 |
| A8 | ABHA card download: binary response? | P3-6 |

## 4. Identifiers (P3-7)

| # | Question | Where it matters in code |
|---|---|---|
| I1 | HFR facility ID format | `update-abdm-facility.dto.ts`, `src/features/abdm/abdmIds.ts` |
| I2 | HIP ID format, and whether it is unique across clinics | same, plus uniqueness check in `abdm-facility.service.ts` |
| I3 | HPR ID format | `update-staff.dto.ts`, `abdmIds.ts` |
| I4 | Bridge ID: is it separate from the HIP ID? | facility settings |

If I1 to I3 turn out to have strict formats, tighten the regexes in both the
backend DTOs and `abdmIds.ts`. If HIP IDs must be unique, add a database
unique index (a schema change, so isolated database first).

## 5. FHIR (before any data push)

| # | Question | Where it matters in code |
|---|---|---|
| F1 | Run all three sample bundles through the HL7 FHIR Validator with the NRCeS package | `backend/src/abdm/fhir/*` |
| F2 | OPConsult section codes for Chief complaints (422843007) and Physical exam (425044008) | `opconsult-bundle.mapper.ts` |
| F3 | DiagnosticReport profile names (Lab and Imaging) and the section code | `diagnostic-report-bundle.mapper.ts` |
| F4 | Maximum payload size per push (we assumed 5 MB per attachment) | `MAX_ATTACHMENT_BYTES` |
| F5 | Which clinical-note fields may be shared (`historyNotes`, `materialsUsed`, `treatmentRecommendations`, `referralNotes`, `painSeverity`) | team decision |

## 6. Encryption of data transfers (P4-5)

| # | Question |
|---|---|
| E1 | Which curve form and key encoding does the gateway expect (see DESIGN.md Q6)? |
| E2 | Get the official Fidelius CLI or library and its test vectors; do not hand-roll this. |

## 7. After the sandbox works

- Replace each guessed value above, update the code comments that say "unconfirmed", and add tests using the real response shapes.
- Update `TASKS.md`, then continue with P3-2 (ABHA creation), P4-1 (care contexts) and P4-2.
