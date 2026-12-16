# P0-1 application draft (review before submitting)

Fill the bracketed fields yourselves. Do not put secrets or personal ID numbers
in this file. Copy the final text into the official form, and check every field
name against what the form actually asks.

## Organisation
- Organisation name: [company name]
- Product name: DocMatrix
- Contact person and role: [name, role]
- Contact email and phone: [company email, phone]
- Website: [url, if any]

## Product description (short)
DocMatrix is a dental clinic management application for clinics in India. It
manages patients, appointments, treatment plans, prescriptions, consultation
notes, diagnostic documents and billing.

## Role we are applying for
- Health Information Provider (HIP): clinics share prescriptions, consultation
  notes and diagnostic reports after patient consent.
- ABHA creation and linking at the clinic: yes, planned.
- Health Information User (HIU): not in the first release. [confirm]

## What we plan to test in the sandbox
1. Create and verify ABHA numbers with test data.
2. Register a test facility and link care contexts.
3. Receive and verify consent requests and callbacks through a bridge URL.
4. Send FHIR bundles (Prescription, OP Consultation, Diagnostic Report).

## Questions to ask in the same application or support email
- Does sandbox access (client ID and secret) expire, and is there a usage limit?
- How long is the access token valid?
- Which sandbox base URLs and API versions are current?
- Can we register more than one bridge URL, for example one for each developer?
