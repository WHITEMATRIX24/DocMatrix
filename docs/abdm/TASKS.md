# ABDM Integration — Task Tracker

> Update this file in every PR. Mark status as: `Not started` | `In progress` | `In review` | `Done` | `Blocked`

| ID | Task | Owner | Phase | Depends on | Status |
|---|---|---|---|---|---|
| P0-1 | Register on ABDM sandbox, request client ID/secret | Both | 0 | — | Not started |
| P0-2 | Decide on branch (done: `feat/abdm` from `origin/master`) | Both | 0 | — | Done |
| P0-3 | Create test ABHAs in sandbox | Aavani | 0 | P0-1 | Not started |
| P0-4 | Set up cloudflared/ngrok tunnel for callbacks | Shameer | 0 | P0-1 | Not started |
| P1-1 | Run M1 APIs in Postman, record shapes in DESIGN.md §2.2 | Aavani | 1 | P0-1 | Not started |
| P1-2 | Run M2 HIP APIs in Postman, record shapes in DESIGN.md §2.3 | Shameer | 1 | P0-1, P0-4 | Not started |
| P1-3 | Agree Prisma models in DESIGN.md §3 (both review) | Both | 1 | P1-1, P1-2 | Done |
| P1-4 | Agree `AbdmGatewayClient` interface in DESIGN.md §4 | Both | 1 | P1-3 | Not started |
| P1-5 | Remove false "ABDM verified" UI claims (3 files) | Aavani | 1 | — | Done |
| P2-1 | `AbdmModule` skeleton + `abdm.config.ts` env validation | Shameer | 2 | P1-4 | Done |
| P2-2 | `AbdmGatewayClient` implementation: token cache, headers, retries | Shameer | 2 | P2-1 | Done |
| P2-3 | Prisma models + migration, run on isolated DB | Shameer | 2 | P1-3 | In review |
| P2-4 | `AbdmCallbackGuard` + callback controller skeleton | Shameer | 2 | P2-2 | In review |
| P2-5 | Register bridge/callback URL with ABDM gateway | Shameer | 2 | P2-4 | Not started |
| P2-6 | Add `.env` keys to `backend/.env.example` | Shameer | 2 | P2-1 | Done |
| P3-1 | ABHA public key fetch + RSA-OAEP encryption helper | Aavani (built by Shameer) | 3 | P2-2 (interface) | In review: helper and key provider done and tested locally; certificate path, response shape and OAEP-SHA-1 padding still to confirm in the sandbox (P1-1) |
| P3-2 | Create ABHA via Aadhaar OTP — backend + frontend step | Aavani | 3 | P3-1 | Not started |
| P3-3 | Verify existing ABHA via OTP — backend + frontend | Aavani | 3 | P3-1 | Not started |
| P3-4 | Link ABHA to patient (endpoint + badge on profile) | Aavani | 3 | P2-3, P3-2 | Not started |
| P3-5 | Scan & Share callback + reception queue UI | Aavani | 3 | P2-4 | Not started |
| P3-6 | ABHA card download (PNG/PDF) | Aavani | 3 | P3-4 | Not started |
| P3-7 | HFR facility ID + HPR ID fields in clinic/staff settings | Aavani | 3 | P2-3 | Backend and frontend built by Shameer; in review (Aavani to review the screens) |
| P4-1 | Care context creation on finalised note/prescription | Shameer | 4 | P3-4 | Not started |
| P4-2 | Patient discovery + link-confirm callbacks | Shameer | 4 | P4-1 | Not started |
| P4-3 | Consent artefact notify + storage + expiry | Shameer | 4 | P2-4 | In progress: storage, revoke, expiry and enforcement service done, plus an hourly job that expires due consents and deletes gateway log rows older than 30 days (never under 7); mapping the gateway notify body and replying to it wait for P1-2 |
| P4-4 | FHIR mappers: Prescription, OPConsult, DiagnosticReport | Shameer | 4 | P4-1 | In progress: Prescription, OPConsult and DiagnosticReport mappers all drafted; none run through the HL7 validator yet. Needs P4-1 to wire them in |
| P4-5 | ECDH (Fidelius) encryption + data push + notify | Shameer | 4 | P4-3, P4-4 | Not started |
| P4-6 | Linked-records tab on patient profile | Aavani | 4 | P4-1 | Not started |
| P5-1 | Unit + isolated-Postgres tests for all ABDM services | Both | 5 | P3, P4 | Not started |
| P5-2 | NHA M1/M2 test-case sheet — execute in sandbox | Aavani | 5 | P5-1 | Not started |
| P5-3 | Team dev report (files, models, migrations, test results) | Shameer | 5 | P5-2 | Not started |
| P5-4 | PR `feat/abdm → master` with team approval | Both | 5 | P5-3 | Not started |
| P6-1 | NHA sandbox functional review submission | Both | 6 | P5-4 | Not started |
| P6-2 | WASA (CERT-In) security audit | Both | 6 | P6-1 | Not started |
| P6-3 | Production credentials + go-live | Both | 6 | P6-2 | Not started |
