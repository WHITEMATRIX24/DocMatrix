import { BillingService } from '../billing/billing.service.js';
import { BillingCalculationService } from '../billing/billing-calculation.service.js';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { randomBytes, randomUUID } from 'node:crypto';
import { DentalReportsService } from '../reports/dental-reports.service.js';
import { ClinicalService } from '../clinical/clinical.service.js';
import { TreatmentPlansService } from '../treatment-plans/treatment-plans.service.js';
import { AccountRequestService } from '../auth/account-request.service.js';
import { MfaService } from '../auth/mfa.service.js';

const url = process.env.BATCH1_DATABASE_URL;
if (url) {
  const target = new URL(url);
  if (target.hostname !== '127.0.0.1' || target.port !== '55440' || target.username !== 'batch_security' || target.searchParams.get('schema') !== 'batch1_security') throw new Error('Disposable local PostgreSQL required.');
}
describe.skipIf(!url)('Audit fixes on PostgreSQL', () => {
  let db: PrismaClient, clinic: any, doctor: any, patient: any, other: any, appointment: any;
  beforeAll(async () => {
    db = new PrismaClient({ datasources: { db: { url } } });
    clinic = await db.clinic.create({ data: { name: 'Audit clinic', slug: randomUUID(), phone: '000', email: 'audit@example.test' } });
    doctor = await db.user.create({ data: { clinicId: clinic.id, role: 'DOCTOR', fullName: 'Synthetic Doctor', email: `${randomUUID()}@example.test`, passwordHash: 'synthetic-sensitive-hash', mfaSecret: 'synthetic-sensitive-mfa', mfaRecoveryHashes: ['synthetic-sensitive-recovery'] } });
    patient = await db.patient.create({ data: { clinicId: clinic.id, patientCode: 'AUDIT-A', firstName: 'Synthetic', lastName: 'A', mobile: '000' } });
    other = await db.patient.create({ data: { clinicId: clinic.id, patientCode: 'AUDIT-B', firstName: 'Synthetic', lastName: 'B', mobile: '000' } });
    appointment = await db.appointment.create({ data: { clinicId: clinic.id, patientId: patient.id, doctorId: doctor.id, startTime: new Date('2030-01-01'), endTime: new Date('2030-01-01T00:30:00Z'), durationMinutes: 30 } });
    await db.clinicalNote.create({ data: { clinicId: clinic.id, patientId: patient.id, doctorId: doctor.id, finalizedById: doctor.id, noteNumber: 'AUDIT-NOTE', chiefComplaint: 'Synthetic', primaryDiagnosis: 'Synthetic' } });
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
  afterAll(async () => { await db?.$disconnect(); });
  it('never exposes credential or MFA fields through patient reports', async () => {
    const response = await new DentalReportsService(db as any).getPatientClinicalData(clinic.id, patient.id);
    const json = JSON.stringify(response);
    for (const value of ['passwordHash', 'mfaSecret', 'mfaRecoveryHashes', 'synthetic-sensitive']) expect(json).not.toContain(value);
    expect(response.clinicalNotes[0].doctor).toEqual({ id: doctor.id, fullName: doctor.fullName });
    expect(response.appointments[0].doctor).toEqual({ id: doctor.id, fullName: doctor.fullName });
  });
  it('rejects another patient appointment in consent generation, and at the database boundary', async () => {
    await expect(new ClinicalService(db as any).generateConsentForProcedure(clinic.id, other.id, { procedureName: 'Extraction', appointmentId: appointment.id })).rejects.toThrow('not valid');
    await expect(db.patientConsent.create({ data: { clinicId: clinic.id, patientId: other.id, appointmentId: appointment.id, consentType: 'Extraction', status: 'PENDING_SIGNATURE', recordedBy: 'Synthetic' } })).rejects.toThrow();
  });
  it('rejects cross-patient clinical notes on treatment plans even with direct database access', async () => {
    const note = await db.clinicalNote.findFirstOrThrow({ where: { clinicId: clinic.id } });
    await expect(db.treatmentPlan.create({ data: { clinicId: clinic.id, patientId: other.id, doctorId: doctor.id, doctorName: doctor.fullName, planNumber: 'AUDIT-BAD', title: 'Synthetic', clinicalNoteId: note.id } })).rejects.toThrow();
  });
  it('preserves stages after patient acceptance', async () => {
    const plan = await db.treatmentPlan.create({ data: { clinicId: clinic.id, patientId: patient.id, doctorId: doctor.id, doctorName: doctor.fullName, planNumber: 'AUDIT-ACCEPTED', title: 'Synthetic', status: 'ACCEPTED' } });
    await expect(new TreatmentPlansService(db as any).updateTreatmentPlan(clinic.id, doctor, plan.id, { stages: [{ name: 'Replacement', stageNumber: 1, items: [{ procedureName: 'Scaling', category: 'Periodontics', unitFee: 500 }] }] })).rejects.toThrow();
    expect((await db.treatmentPlan.findUniqueOrThrow({ where: { id: plan.id } })).status).toBe('ACCEPTED');
  });
  it('permits approved prices while rejecting front-desk manual prices and discounts', async () => {
    const tariff = await db.serviceTariff.create({ data: { clinicId: clinic.id, name: 'Approved audit service', standardFee: 100 } });
    const billing = new BillingService(db as any, new BillingCalculationService());
    const actor = { ...doctor, role: 'RECEPTIONIST' };
    const item = { name: tariff.name, serviceTariffId: tariff.id, quantity: 1, unitPrice: 100 };
    await billing.createDraftInvoice(clinic.id, actor, { patientId: patient.id, items: [item] });
    await expect(billing.createDraftInvoice(clinic.id, actor, { patientId: patient.id, items: [{ ...item, unitPrice: 1 }] })).rejects.toThrow('approved tariff');
    await expect(billing.createDraftInvoice(clinic.id, actor, { patientId: patient.id, items: [{ ...item, discount: 100 }] })).rejects.toThrow('adjustments');
  });
  it('processes encrypted registration idempotently and delivers hashed reset tokens outside HTTP', async () => {
    vi.stubEnv('AUTH_ENCRYPTION_KEY', randomBytes(32).toString('hex'));
    vi.stubEnv('PUBLIC_APP_URL', 'https://app.example.test');
    vi.stubEnv('PASSWORD_RESET_DELIVERY_URL', 'https://delivery.example.test');
    vi.stubEnv('PASSWORD_RESET_DELIVERY_KEY', 'synthetic');
    const deliver = vi.fn().mockResolvedValue({ ok: true }); vi.stubGlobal('fetch', deliver);
    const limits: any = { consume: vi.fn().mockResolvedValue({ allowed: true }) };
    const requests = new AccountRequestService(db as any, new MfaService(db as any), limits);
    const email = `${randomUUID()}@example.test`;
    const details = { passwordHash: 'synthetic-precomputed-hash', fullName: 'Synthetic Owner', clinicName: 'Synthetic registration', mobile: '000' };
    await requests.enqueue('REGISTER', email, details); await requests.drain();
    await requests.enqueue('REGISTER', email, details); await requests.drain();
    expect(await db.user.count({ where: { email } })).toBe(1);
    expect(deliver).not.toHaveBeenCalled();
    await requests.enqueue('RESET', email);
    expect(deliver).not.toHaveBeenCalled();
    await requests.drain();
    const payload = JSON.parse(deliver.mock.calls[0][1].body);
    const token = new URLSearchParams(new URL(payload.resetUrl).hash.slice(1)).get('token')!;
    const user = await db.user.findUniqueOrThrow({ where: { email } });
    const reset = await db.passwordReset.findFirstOrThrow({ where: { userId: user.id } });
    expect(token).toHaveLength(64); expect(reset.tokenHash).not.toBe(token);
    expect(reset.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(1800000);
  });
});
