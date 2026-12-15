# P0-1 walkthrough: get ABDM sandbox access

Owners: Shameer and Aavani together. Result: a working client ID and secret,
a bridge URL registered with the gateway, and the first rows ticked in
`SANDBOX_CONFIRMATION_LIST.md`.

Honesty note: the steps below come from ABDM developer-forum posts and a
community wrapper, not from the official portal. Screen names, URLs and API
versions may differ today. Where a step says VERIFY, check the official
sandbox documentation first and correct this file.

## Rules for the whole task
- Never paste the client secret, tokens or any real Aadhaar or patient data into
  chat, a commit, an issue or this repo. The secret lives only in `backend/.env`.
- Do not use the shared Neon database. Use the throwaway local database from
  `backend/scripts/isolated-db.mjs`.
- Keep `ABDM_ENABLED=false` until step 7.
- Nothing here touches `master`. Any doc edits go on `feat/abdm`, and pushing needs approval.

## Before you start (10 minutes)
1. Decide one person to own the account (the sandbox email, the secret). Use a
   shared organisation mailbox if the company has one, not a personal address.
2. Write down what you will say about DocMatrix: a dental clinic management
   application, planning to act as an HIP (shares prescriptions, consultation
   notes and diagnostic reports) and later maybe an HIU. Keep it short and true.
3. Have ready: organisation name, contact person and phone, company email,
   and a one-line description of the product.

## Steps

### 1. Open the official sandbox site (VERIFY the address)
Start from the NHA/ABDM sandbox page linked from abdm.gov.in. Do not use
links from forum posts or search ads. Bookmark the page you land on.

### 2. Register for sandbox access
- Submit the integration or sandbox access form with the organisation details above.
- Choose the role(s): HIP now. Ask about HIU only if the form requires one.
- Note the date you applied. Approval is not instant; forum posts report a wait
  and some reports of approval without the secret email arriving.

### 3. Receive client ID and secret
- They arrive by email after approval, and may also show in the sandbox dashboard.
- If approved but no secret arrives, the forum advice is to check the dashboard,
  then email the ABDM integration support address shown on the official site
  (include a screenshot of the dashboard, never the secret itself).
- Store them: open `backend/.env` locally and set `ABDM_CLIENT_ID` and
  `ABDM_CLIENT_SECRET`. Check `git status` shows no `.env` change.

### 4. Fill the rest of the config
- Copy missing keys from `backend/.env.example`: base URLs, session path, JWKS
  path, `ABDM_CM_ID` (forum posts say `sbx` for sandbox, VERIFY).
- Record every value you are unsure of in `SANDBOX_CONFIRMATION_LIST.md` (G1, G2, G5).

### 5. Prove the login works (Aavani, in Postman)
- Call the session endpoint with the client ID and secret. Forum posts show
  `/gateway/v0.5/sessions` but the path varies by version: VERIFY and record it as G1.
- Success is an access token. Check the token expiry and note it.
- Save the request in a Postman collection that uses variables for the ID and
  secret. Do not export the collection with real values.

### 6. Expose a callback address (P0-4, Shameer)
- Run the backend locally, then start a tunnel (cloudflared or ngrok) to its port.
- The gateway can only call HTTPS addresses it can reach. Use the tunnel URL as
  the bridge URL base.
- Register the bridge URL with the gateway (a PATCH to the bridges endpoint with
  the bearer token, per the forum posts). In sandbox the client ID acts as the
  bridge ID, and each client ID needs its own bridge URL. VERIFY, then record G3 and I4.
- Tunnel URLs change on restart, so you must re-register after each new tunnel.
  Prefer a named cloudflared tunnel so the URL stays stable.
- Confirm with the "get services" call (header `X-CM-ID: sbx`) that the bridge
  URL shows as set.

### 7. First local run with the gateway on
- In `backend/.env` set `ABDM_ENABLED=true` (local only), start the backend
  against the throwaway database.
- Watch the logs for the callback guard: a callback with a bad or missing token
  must be rejected. Record G2 (token issuer) and G4 (extra headers) from the first real call.

### 8. Close out
- Tick the items in `SANDBOX_CONFIRMATION_LIST.md` section 1 and G1, G2, G5 with
  evidence (a doc link or the Postman response with secrets removed).
- Update `docs/abdm/TASKS.md`: P0-1 Done, then P0-3 (create test ABHAs, Aavani)
  and P0-4 (tunnel, Shameer) can begin.
- Tell me the results and I will correct the code that was based on guesses
  (config defaults, route paths, token issuer) before any new feature work.

## Who does what
| Step | Shameer | Aavani |
|---|---|---|
| 1 to 3 registration | Applies, owns the mailbox | Reviews form wording |
| 4 config | Edits `.env` | Checks values |
| 5 login proof | Observes | Runs it in Postman |
| 6 tunnel and bridge | Runs it | Verifies in Postman |
| 7 first local run | Runs backend | Sends test callbacks |
| 8 close out | Updates tracker | Ticks the list |

## Common problems (from developer-forum reports)
- Approved but no secret: check the dashboard, then contact ABDM support.
- Invalid secret errors: check for trailing spaces, and that the ID and secret
  belong to the same sandbox application.
- Bridge URL rejected: it must be public HTTPS; a localhost address will not work.
- Facility not approved yet: sandbox facilities and HIP IDs may need creating or
  approval before link and discovery calls work (feeds I1 and I2).
