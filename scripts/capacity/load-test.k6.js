import http from 'k6/http';
import { check, group, sleep } from 'k6';
import { Counter } from 'k6/metrics';
import { SharedArray } from 'k6/data';

// Section 7 Staged Multi-Clinic Capacity Verification Suite
// Run after seeding via: node scripts/capacity/seed-load-data.mjs --allow-staging
// Example:
//   VUS=10 DURATION=30m k6 run -e BASE_URL=https://staging-api.your-domain scripts/capacity/load-test.k6.js
//   VUS=50 DURATION=30m k6 run -e BASE_URL=https://staging-api.your-domain scripts/capacity/load-test.k6.js
//   VUS=100 DURATION=60m k6 run -e BASE_URL=https://staging-api.your-domain scripts/capacity/load-test.k6.js
//   VUS=500 DURATION=60m k6 run -e BASE_URL=https://staging-api.your-domain scripts/capacity/load-test.k6.js

const BASE_URL = (__ENV.BASE_URL || 'http://127.0.0.1:3000').replace(/\/+$/, '');
const TARGET_VUS = Math.max(1, parseInt(__ENV.VUS || '10', 10) || 10);
const SUSTAIN_DURATION = __ENV.DURATION || '30m';
const RAMP_DURATION = __ENV.RAMP_DURATION || '1m';
const MANIFEST_FILE = __ENV.SEED_MANIFEST || './.seed-manifest.json';

const manifestData = new SharedArray('seedManifest', () => {
  return [JSON.parse(open(MANIFEST_FILE))];
});

export const crossTenantLeaks = new Counter('cross_tenant_leaks');
export const duplicateBillingAnomalies = new Counter('duplicate_billing_anomalies');

export const options = {
  stages: [
    { duration: RAMP_DURATION, target: TARGET_VUS },
    { duration: SUSTAIN_DURATION, target: TARGET_VUS },
    { duration: '30s', target: 0 },
  ],
  thresholds: {
    'http_req_duration{kind:interactive}': ['p(95)<750'],
    'http_req_failed{kind:interactive}': ['rate<0.01'],
    'http_req_failed{kind:reports_files}': ['rate<0.01'],
    cross_tenant_leaks: ['count==0'],
    duplicate_billing_anomalies: ['count==0'],
  },
};

const SAMPLE_PDF = '%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [] /Count 0 >> endobj\nxref\n0 3\n0000000000 65535 f \ntrailer << /Size 3 /Root 1 0 R >>\nstartxref\n0\n%%EOF\n';

export function setup() {
  const manifest = manifestData[0];
  if (!manifest?.clinics || manifest.clinics.length < 2) {
    throw new Error('Seed manifest must contain at least 2 clinics (small & large). Run seed-load-data.mjs first.');
  }

  const sessions = manifest.clinics.map((clinic) => {
    const loginRes = http.post(
      `${BASE_URL}/auth/login`,
      JSON.stringify({ email: clinic.email, password: clinic.password }),
      { headers: { 'Content-Type': 'application/json' }, tags: { kind: 'setup' } },
    );
    const body = loginRes.json();
    if (loginRes.status !== 200 || !body?.token) {
      throw new Error(`Capacity setup login failed for ${clinic.label}: HTTP ${loginRes.status}`);
    }
    return {
      ...clinic,
      token: body.token,
    };
  });

  return { sessions };
}

function authHeaders(token, extra = {}) {
  return {
    Authorization: `Bearer ${token}`,
    Accept: 'application/json',
    ...extra,
  };
}

export default function (data) {
  const sessions = data.sessions;
  const clinicIdx = (__VU + __ITER) % sessions.length;
  const clinic = sessions[clinicIdx];
  const foreignClinic = sessions[(clinicIdx + 1) % sessions.length];
  const patientId = clinic.samplePatientIds[(__VU * 7 + __ITER) % clinic.samplePatientIds.length];
  const foreignPatientId = foreignClinic.samplePatientIds[0];

  const bucket = Math.random();

  if (bucket < 0.40) {
    // 40%: Patient search, profile lookup, and history reads
    group('40% Patient search & history', () => {
      const listRes = http.get(`${BASE_URL}/patients?search=Synthetic`, {
        headers: authHeaders(clinic.token),
        tags: { kind: 'interactive', workflow: 'patient_search' },
      });
      check(listRes, { 'patients list 200': (r) => r.status === 200 });

      const profileRes = http.get(`${BASE_URL}/patients/${patientId}`, {
        headers: authHeaders(clinic.token),
        tags: { kind: 'interactive', workflow: 'patient_profile' },
      });
      check(profileRes, { 'patient profile 200': (r) => r.status === 200 });

      const historyRes = http.get(`${BASE_URL}/patients/${patientId}/medical-history-log`, {
        headers: authHeaders(clinic.token),
        tags: { kind: 'interactive', workflow: 'patient_history' },
      });
      check(historyRes, { 'medical history 200': (r) => r.status === 200 });

      // Cross-tenant isolation verification: Clinic A token MUST NOT read Clinic B patient
      const crossRes = http.get(`${BASE_URL}/patients/${foreignPatientId}`, {
        headers: authHeaders(clinic.token),
        tags: { kind: 'security_probe', workflow: 'cross_tenant_check' },
      });
      if (crossRes.status === 200) {
        crossTenantLeaks.add(1);
      }
      check(crossRes, { 'cross-tenant blocked': (r) => r.status === 403 || r.status === 404 });
    });
  } else if (bucket < 0.65) {
    // 25%: Appointment calendar reads, slot checks, and booking writes
    group('25% Appointments calendar & bookings', () => {
      const calRes = http.get(`${BASE_URL}/appointments`, {
        headers: authHeaders(clinic.token),
        tags: { kind: 'interactive', workflow: 'calendar_read' },
      });
      check(calRes, { 'appointments list 200': (r) => r.status === 200 });

      const queueRes = http.get(`${BASE_URL}/appointments/queue`, {
        headers: authHeaders(clinic.token),
        tags: { kind: 'interactive', workflow: 'queue_read' },
      });
      check(queueRes, { 'queue 200': (r) => r.status === 200 });

      // Deterministic collision-spread synthetic booking slot in future year
      const dayOffset = ((__VU * 31 + __ITER) % 27) + 1;
      const month = String(((__VU + __ITER) % 12) + 1).padStart(2, '0');
      const day = String(dayOffset).padStart(2, '0');
      const hour = String(9 + ((__VU + __ITER) % 8)).padStart(2, '0');
      const minute = ((__ITER % 2) * 30).toString().padStart(2, '0');

      const bookRes = http.post(
        `${BASE_URL}/appointments`,
        JSON.stringify({
          patientId,
          doctorId: clinic.doctorId,
          date: `2031-${month}-${day}`,
          time: `${hour}:${minute}`,
          durationMinutes: 30,
          chair: `Chair ${(__VU % 8) + 1}`,
          visitType: 'Checkup',
        }),
        {
          headers: authHeaders(clinic.token, { 'Content-Type': 'application/json' }),
          tags: { kind: 'interactive', workflow: 'appointment_book' },
        },
      );
      check(bookRes, {
        'booking succeeded or slot conflict handled without 5xx': (r) => r.status === 201 || r.status === 409,
      });
    });
  } else if (bucket < 0.80) {
    // 15%: Clinical notes, prescriptions, and odontogram updates
    group('15% Clinical notes, prescriptions & odontogram', () => {
      const notesRes = http.get(`${BASE_URL}/clinical-notes?patientId=${patientId}`, {
        headers: authHeaders(clinic.token),
        tags: { kind: 'interactive', workflow: 'clinical_notes_read' },
      });
      check(notesRes, { 'clinical notes read 200': (r) => r.status === 200 });

      const noteCreate = http.post(
        `${BASE_URL}/clinical-notes`,
        JSON.stringify({
          patientId,
          chiefComplaint: `Capacity check VU=${__VU} iter=${__ITER}`,
          primaryDiagnosis: 'Dentin hypersensitivity',
        }),
        {
          headers: authHeaders(clinic.token, { 'Content-Type': 'application/json' }),
          tags: { kind: 'interactive', workflow: 'clinical_note_write' },
        },
      );
      check(noteCreate, { 'clinical note created 201': (r) => r.status === 201 });

      const rxCreate = http.post(
        `${BASE_URL}/prescriptions`,
        JSON.stringify({
          patientId,
          diagnosis: 'Synthetic capacity gingivitis',
          items: [
            {
              medicineName: 'Chlorhexidine Mouthwash',
              dosage: '10 ml',
              route: 'Oral',
              frequency: 'BID',
              duration: '5 days',
            },
          ],
        }),
        {
          headers: authHeaders(clinic.token, { 'Content-Type': 'application/json' }),
          tags: { kind: 'interactive', workflow: 'prescription_write' },
        },
      );
      check(rxCreate, { 'prescription created 201': (r) => r.status === 201 });

      const toothRes = http.put(
        `${BASE_URL}/patients/${patientId}/tooth-chart`,
        JSON.stringify({
          toothNumber: 16,
          condition: 'Healthy',
          notes: 'Synthetic odontogram update',
        }),
        {
          headers: authHeaders(clinic.token, { 'Content-Type': 'application/json' }),
          tags: { kind: 'interactive', workflow: 'odontogram_update' },
        },
      );
      check(toothRes, { 'odontogram updated 200': (r) => r.status === 200 });
    });
  } else if (bucket < 0.90) {
    // 10%: Billing invoice generation (with idempotency check), payments, and inventory adjustments
    group('10% Billing & inventory transactions', () => {
      const creationKey = `k6-${clinic.clinicId.slice(0, 8)}-${__VU}-${__ITER}`;
      const invPayload = JSON.stringify({
        patientId,
        creationKey,
        description: 'Synthetic Consultation Capacity Charge',
        items: [
          {
            serviceTariffId: clinic.tariffId,
            name: 'Synthetic Consultation',
            quantity: 1,
            unitPrice: 500,
            gstRate: 0,
          },
        ],
      });

      const invRes1 = http.post(`${BASE_URL}/billing/invoices/issue`, invPayload, {
        headers: authHeaders(clinic.token, { 'Content-Type': 'application/json' }),
        tags: { kind: 'interactive', workflow: 'invoice_issue' },
      });
      const invRes2 = http.post(`${BASE_URL}/billing/invoices/issue`, invPayload, {
        headers: authHeaders(clinic.token, { 'Content-Type': 'application/json' }),
        tags: { kind: 'interactive', workflow: 'invoice_replay' },
      });

      const inv1 = invRes1.status < 300 ? invRes1.json() : null;
      const inv2 = invRes2.status < 300 ? invRes2.json() : null;
      if (inv1?.id && inv2?.id && inv1.id !== inv2.id) {
        duplicateBillingAnomalies.add(1);
      }
      check(invRes1, { 'invoice issued 201': (r) => r.status === 201 || r.status === 200 });
      check(invRes2, { 'idempotent replay matches': () => Boolean(inv1?.id && inv1.id === inv2?.id) });

      if (inv1?.id) {
        const payRes = http.post(
          `${BASE_URL}/billing/invoices/${inv1.id}/payments`,
          JSON.stringify({
            amount: 500,
            mode: 'UPI',
            idempotencyKey: `pay-${creationKey}`,
          }),
          {
            headers: authHeaders(clinic.token, { 'Content-Type': 'application/json' }),
            tags: { kind: 'interactive', workflow: 'invoice_payment' },
          },
        );
        check(payRes, { 'payment recorded': (r) => r.status === 201 || r.status === 200 });
      }

      const invAdjRes = http.post(
        `${BASE_URL}/inventory/adjust`,
        JSON.stringify({
          itemId: clinic.inventoryItemId,
          batchNumber: clinic.batchNumber,
          adjustmentAmount: 1,
          reason: 'Synthetic k6 stock verification cycle',
        }),
        {
          headers: authHeaders(clinic.token, { 'Content-Type': 'application/json' }),
          tags: { kind: 'interactive', workflow: 'inventory_adjust' },
        },
      );
      check(invAdjRes, { 'inventory adjusted': (r) => r.status === 201 || r.status === 200 });
    });
  } else {
    // 10%: Dental reports and patient file uploads/downloads
    group('10% Dental reports & patient documents', () => {
      const reportRes = http.get(`${BASE_URL}/reports/dental/patient/${patientId}`, {
        headers: authHeaders(clinic.token),
        tags: { kind: 'reports_files', workflow: 'dental_report' },
      });
      check(reportRes, { 'dental report 200': (r) => r.status === 200 });

      const uploadRes = http.post(
        `${BASE_URL}/patients/${patientId}/documents`,
        {
          title: `Capacity Check PDF ${__VU}-${__ITER}`,
          category: 'Lab Report',
          file: http.file(SAMPLE_PDF, 'capacity-scan.pdf', 'application/pdf'),
        },
        {
          headers: { Authorization: `Bearer ${clinic.token}`, Accept: 'application/json' },
          tags: { kind: 'reports_files', workflow: 'document_upload' },
        },
      );
      const uploaded = uploadRes.status < 300 ? uploadRes.json() : null;
      check(uploadRes, { 'document uploaded 201': (r) => r.status === 201 || r.status === 200 });

      if (uploaded?.id) {
        const dlRes = http.get(`${BASE_URL}/patients/${patientId}/documents/${uploaded.id}/download`, {
          headers: authHeaders(clinic.token),
          tags: { kind: 'reports_files', workflow: 'document_download' },
        });
        check(dlRes, { 'document downloaded 200': (r) => r.status === 200 });
      }
    });
  }

  sleep(0.5);
}
