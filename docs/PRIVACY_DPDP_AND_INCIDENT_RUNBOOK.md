# DocMatrix Privacy Operations, Indian DPDP Alignment, and CERT-In Incident Response Runbook

> **Important Legal Notice**: Technical primitives in this repository (RBAC, audit logs, clinic legal holds, retention archiving, and patient record exports) do **not** constitute legal certification under India's Digital Personal Data Protection (DPDP) Act / 2025 Rules, ABDM, or healthcare regulations. Final legal copy, clinic contracts, and statutory applicability require sign-off from qualified Indian legal counsel before onboarding live clinical customers.

---

## 1. Clinic-Controller (Data Fiduciary) vs. Platform (Processor) Matrix

| Responsibility Area | Treating Clinic (Data Fiduciary) | DocMatrix Platform (Processor) | Code / System Control |
| --- | --- | --- | --- |
| Patient intake notice & consent collection | Publishes clinic-approved privacy notice and obtains verifiable guardian consent for minors | Hosts notice copy on `/privacy` and records patient consent documents/audit events | [PrivacyPage.tsx](../src/pages/legal/PrivacyPage.tsx), Consent templates & `AuditEvent` |
| Procedure consent vs. personal-data notice | Collects distinct clinical procedure consent separately from personal-data processing notice | Keeps informed-consent documents separated from personal-data privacy notice | Clinical `ConsentDocument` workflow |
| Least-privilege staff authorization | Assigns appropriate staff roles (`ORGANIZATION_ADMIN`, `DOCTOR`, `NURSE`, `RECEPTIONIST`, `ACCOUNTANT`, etc.) | Enforces strict server-side `TenantGuard` and `@RequireOperation(...)` permissions | Auth & RBAC guards |
| Access, correction & data export rights | Receives and verifies patient/guardian requests | Provides tenant-scoped record export (`GET /clinics/export`) and correction APIs | Clinic export & patient update endpoints |
| Legal hold & statutory retention | Configures clinic adult/minor retention periods (`retentionAdult`, `retentionMinor`) and marks `legalHold` on active disputes/medico-legal cases | Executes fail-safe archival batches respecting `legalHold: true` without deleting active evidence | [retention.service.ts](../backend/src/common/services/retention.service.ts) |

---

## 2. Subprocessor Register & Pre-Launch Contract Checklist

Complete the operator entity, region, security addendum, and DPA link for each active subprocessor prior to production go-live:

| Role | Environment Config | Required Contractual / Operational Evidence | Pre-Launch Owner |
| --- | --- | --- | --- |
| Managed PostgreSQL | `DATABASE_URL` | India residency verification, signed DPA, `sslmode=verify-full`, least-privilege DB role (`!rolsuper && !rolbypassrls`), PgBouncer pooling test | Infra / Legal |
| Managed Redis | `REDIS_URL` | India/same-region VPC, `rediss://` TLS, quota alert thresholds, DPA | Infra / Legal |
| Primary Clinical Object Storage | `S3_BUCKET` | Private bucket (`BlockPublicAcls` 4/4 true), SSE-KMS/AES256, versioning, lifecycle policy, signed DPA | Infra / Legal |
| Offsite Encrypted Backup Vault | `BACKUP_S3_BUCKET`, `BACKUP_KEY_ESCROW_REF` | Separate AWS/IAM account, Object Lock (WORM), off-host KMS key escrow | Security / Ops |
| Transactional Email Delivery | `PASSWORD_RESET_DELIVERY_URL`, `ACCOUNT_EMAIL_DELIVERY_URL` | HTTPS webhook auth, zero-PHI reset template verification, DPA | Infra / Legal |
| Centralized Audit Collector (SIEM) | `AUDIT_LOG_WEBHOOK_URL` | Immutable log retention >= 180 days (or stricter legal threshold), restricted reader ACL | Security / Ops |
| Incident Alerting Receiver | `ALERT_WEBHOOK_URL` | Live Slack/PagerDuty endpoint, on-call rotation & escalation SLA | Security / Ops |

---

## 3. Child / Guardian Records & Data Subject Rights / Grievance Workflow

1. **Minor Patients (Age < 18)**:
   - Receptionists / clinicians must record guardian identity & emergency contact details during intake (`emergencyName`, `emergencyPhone`, `relationship`) and verify lawful guardian signature before procedure consent.
   - `RetentionService` preserves pediatric records until both the minor retention window (`retentionMinor`, default 25 years) **and** adult post-last-visit window (`retentionAdult`, default 7 years) elapse, and skips any record with `legalHold: true`.
2. **Grievance & Rights Escalation Workflow**:
   - **Intake**: Patient submits access/correction/erasure or grievance request to the Clinic Administrator or platform Grievance Officer (`grievance@docmatrix.example` placeholder — replace with verified counsel-approved contact before launch).
   - **Verification & Legal Hold Check**: Clinic Admin verifies patient/guardian identity and checks if any active medico-legal `legalHold` blocks deletion/archival.
   - **Fulfillment / Audit**: Record updates, exports, or archival actions generate immutable `AuditEvent` entries linked to the acting administrator.

---

## 4. Cyber Incident Response & CERT-In 6-Hour Reporting Procedure

1. **Detection & Containment (T+0 to T+30 min)**:
   - Alerts arrive via `ALERT_WEBHOOK_URL` (`HTTP_5XX_SPIKE`, `AUTH_ABUSE_SPIKE`, `REFRESH_TOKEN_REUSE_DETECTED`, `MALWARE_UPLOAD_DETECTED`, `AUDIT_COLLECTOR_FAILURE`).
   - Accountable on-call incident commander acknowledges the alert, revokes compromised sessions (`UserSession` revocation / JWT rotation), enables `legalHold` on affected clinics if tampering is suspected, and preserves SIEM audit logs + `storage/security-alerts/` fallback logs.
2. **Evidence Preservation (Rolling Log Retention)**:
   - Never truncate or overwrite SIEM logs, PostgreSQL WAL/snapshots, or `backend/.verification/` forensic proofs during an active incident.
3. **Statutory & Customer Notification (CERT-In 6-Hour Window Where Applicable)**:
   - Assess whether the event triggers CERT-In cyber incident reporting obligations (unauthorised access to health/personal data, ransomware/malware, DoS/service disruption, credential compromise, data exfiltration).
   - Where applicable, submit the initial incident report to **CERT-In within 6 hours** of noticing/notification per counsel-confirmed Indian incident procedures, and notify affected Data Fiduciary clinics and regulators per executed contracts and DPDP rules.
4. **Rehearsal & Sign-Off Log (Must Be Executed Prior to Launch)**:

| Drill Date | Scenario Rehearsed | Incident Owner | Alert Delivery Time | Containment & CERT-In Assessment Complete | Sign-Off Status |
| --- | --- | --- | --- | --- | --- |
| Pending Launch Drill | Refresh token reuse / S3 credential rotation + DB restoration | Assign Owner | Measure in Staging | Record Evidence | Not Completed |
