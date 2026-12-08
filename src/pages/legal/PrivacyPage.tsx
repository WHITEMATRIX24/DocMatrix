import React from 'react'
import { Link } from 'react-router-dom'
import { ArrowLeft, ShieldCheck, FileText } from 'lucide-react'

export const PrivacyPage: React.FC = () => {
  return (
    <div style={{ minHeight: '100vh', background: 'var(--paper, #fbfbf9)', display: 'flex', flexDirection: 'column' }}>
      <div style={{ flex: 1, padding: '36px clamp(16px, 4vw, 36px)', maxWidth: '800px', margin: '0 auto', width: '100%' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '24px' }}>
          <Link
            to="/"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              padding: '6px 14px',
              borderRadius: '999px',
              border: '1px solid var(--line, #e9e9e5)',
              background: '#ffffff',
              fontSize: '12px',
              fontWeight: '700',
              color: 'var(--charcoal-dark, #111a1a)',
              textDecoration: 'none'
            }}
          >
            <ArrowLeft size={13} />
            <span>DocMatrix Home</span>
          </Link>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '13px', fontWeight: '800', color: 'var(--teal-primary, #008891)' }}>
            <ShieldCheck size={16} />
            <span>DocMatrix Privacy</span>
          </div>
        </div>

        {/* Draft Notice */}
        <div
          style={{
            background: '#fef3c7',
            border: '1px solid #fde68a',
            borderRadius: '12px',
            padding: '14px 18px',
            display: 'flex',
            alignItems: 'flex-start',
            gap: '12px',
            marginBottom: '24px'
          }}
          data-testid="draft-notice"
        >
          <FileText size={18} style={{ color: '#d97706', marginTop: '2px', flexShrink: 0 }} />
          <div>
            <div style={{ fontSize: '13px', fontWeight: '800', color: '#92400e', marginBottom: '2px' }}>
              DRAFT: final text to be supplied after legal review
            </div>
            <div style={{ fontSize: '12px', color: '#b45309', lineHeight: '1.5' }}>
              This document is a frontend draft specification for the DocMatrix multi-clinic practice management platform.
            </div>
          </div>
        </div>

        <div style={{ background: '#ffffff', borderRadius: '18px', border: '1px solid var(--line, #e9e9e5)', padding: '32px clamp(20px, 4vw, 40px)', boxShadow: '0 2px 12px rgba(0,0,0,0.02)' }}>
          <h1 style={{ fontSize: '24px', fontWeight: '800', color: 'var(--charcoal-title, #1a2626)', marginBottom: '8px' }}>
            Privacy Notice
          </h1>
          <p style={{ fontSize: '12px', color: 'var(--charcoal-muted, #6e7e7d)', marginBottom: '24px' }}>
            Draft Template ([COUNSEL REVIEW REQUIRED] Pending Indian Legal &amp; Clinical Sign-Off) • Implemented Controls Disclosure
          </p>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '20px', fontSize: '13.5px', color: 'var(--charcoal-body, #475554)', lineHeight: '1.65' }}>
            <section>
              <h2 style={{ fontSize: '16px', fontWeight: '750', color: 'var(--charcoal-title, #1a2626)', marginBottom: '6px' }}>
                1. Data Fiduciary vs. Processor Responsibilities &amp; Role-Based Access
              </h2>
              <p>
                Each treating dental clinic acts as the Data Fiduciary / Controller for its patients&apos; clinical, demographic, and billing records; DocMatrix acts strictly as a Data Processor under the clinic&apos;s written agreement. Record access is isolated per clinic tenant and governed by role-based access control (RBAC) — records are not limited exclusively to a single treating practitioner, and clinic-authorized staff roles (<code>ORGANIZATION_ADMIN</code>, <code>BRANCH_ADMIN</code>, <code>DOCTOR</code>, <code>NURSE</code>, <code>RECEPTIONIST</code>, <code>ACCOUNTANT</code>, <code>LAB_TECHNICIAN</code>, and <code>PHARMACIST</code>) hold scoped operational permissions configured by the clinic. Separate platform-operator accounts (<code>isPlatformAdmin</code>) are isolated from tenant clinical endpoints and do not access clinic patient records outside documented support or legal authorization.{' '}
                <strong>[COUNSEL REVIEW REQUIRED]</strong>: Final clinic Data Processing Agreement (DPA), authorized staff disclosure language, and cross-branch sharing disclosures.
              </p>
            </section>

            <section>
              <h2 style={{ fontSize: '16px', fontWeight: '750', color: 'var(--charcoal-title, #1a2626)', marginBottom: '6px' }}>
                2. Collected Records, Purpose &amp; Clinical vs. Personal-Data Consent
              </h2>
              <p>
                Categories processed include patient demographics and contact identifiers, odontograms/dental charts, clinical notes, prescriptions, appointments, uploaded radiographs or PDF documents, and billing/tax invoices for care delivery and clinic administration. Informed consent for dental/clinical procedures is separate from personal-data processing notices and any optional appointment or reminder communications.{' '}
                <strong>[COUNSEL REVIEW REQUIRED]</strong>: Exact itemized purpose schedule, itemized subprocessor list (hosting, database, object storage, email/messaging providers), and optional communication opt-in text.
              </p>
            </section>

            <section>
              <h2 style={{ fontSize: '16px', fontWeight: '750', color: 'var(--charcoal-title, #1a2626)', marginBottom: '6px' }}>
                3. Technical Safeguards, Audit Logging, Retention &amp; Legal Holds
              </h2>
              <p>
                Implemented application safeguards enforce authenticated JWT sessions, tenant/role guards, upload malware scanning support, application/security audit event logging (<code>AuditEvent</code> records with optional centralized SIEM and append-only log sinks), and AES-256-GCM database backup encryption tooling. Per-clinic retention settings track adult and minor schedules while automatically skipping records flagged with <code>legalHold</code> until cleared. Transport encryption, database TLS/pooling, object-storage KMS encryption, key escrow, and log retention depend on live deployment configuration.{' '}
                <strong>[COUNSEL REVIEW REQUIRED]</strong>: Statutory healthcare, medico-legal, and tax/GST retention schedules across applicable Indian states, plus verified disposal procedures.
              </p>
            </section>

            <section>
              <h2 style={{ fontSize: '16px', fontWeight: '750', color: 'var(--charcoal-title, #1a2626)', marginBottom: '6px' }}>
                4. Minor / Guardian Records, Data Rights &amp; Grievance Redressal
              </h2>
              <p>
                Clinic workflows require parent or lawful guardian authority before recording or disclosing minor patient data; verifiable guardian consent and age-gating procedures must follow approved clinic SOPs before commercial onboarding. Patients should direct access, correction, export, erasure, or nomination requests (subject to mandatory healthcare, accounting, and legal-hold retention) to their treating clinic.{' '}
                <strong>[COUNSEL REVIEW REQUIRED]</strong>: Verified Clinic Data Protection Contact details, published Platform Grievance Officer name/email/address, statutory turnaround SLAs, and CERT-In/DPDP breach notification escalation contacts.
              </p>
            </section>

            <section>
              <h2 style={{ fontSize: '16px', fontWeight: '750', color: 'var(--charcoal-title, #1a2626)', marginBottom: '6px' }}>
                5. Phased Regulatory Alignment &amp; External Standards Disclaimer
              </h2>
              <p>
                DocMatrix is clinic practice management software and does not represent or warrant ABDM (Ayushman Bharat Digital Mission) certification, HPR/HIP/HIU live exchange integration, or foreign framework certification (such as HIPAA) in this release. Applicability and operative dates under India&apos;s Digital Personal Data Protection (DPDP) Act, 2023, the DPDP Rules, 2025 (phased commencement), IT (SPDI) transition obligations, CERT-In directions, and dental/clinical recordkeeping rules must be confirmed by qualified Indian legal and clinical counsel prior to commercial launch.
              </p>
            </section>
          </div>
        </div>
      </div>
    </div>
  )
}

export default PrivacyPage
