import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { BillingService } from './billing.service.js';
import { BillingCalculationService } from './billing-calculation.service.js';

const url = process.env.BATCH1_DATABASE_URL;
if (url) {
  const target = new URL(url);
  if (target.hostname !== '127.0.0.1' || target.port !== '55440' || target.username !== 'batch_security' || target.searchParams.get('schema') !== 'batch1_security') throw new Error('Disposable local database required.');
}
describe.skipIf(!url)('Invoice creation integrity on PostgreSQL', () => {
  let db: PrismaClient, service: BillingService, clinic: any, patient: any, otherPatient: any;
  const user = { id: 'synthetic-actor', role: 'RECEPTIONIST' } as any;
  beforeAll(async () => {
    db = new PrismaClient({ datasources: { db: { url } } });
    clinic = await db.clinic.create({ data: { name: 'Synthetic billing clinic', slug: randomUUID(), email: 'test@example.test', phone: '000' } });
    patient = await db.patient.create({ data: { clinicId: clinic.id, patientCode: 'BILLING-A', dateOfBirth: new Date('2000-01-01'), firstName: 'Synthetic', lastName: 'A', mobile: '000' } });
    otherPatient = await db.patient.create({ data: { clinicId: clinic.id, patientCode: 'BILLING-B', dateOfBirth: new Date('2000-01-01'), firstName: 'Synthetic', lastName: 'B', mobile: '001' } });
    service = new BillingService(db as any, new BillingCalculationService());
  });
  afterAll(async () => { await db?.$disconnect(); });
  async function visit(patientId = patient.id, clinicId = clinic.id) {
    return db.appointment.create({ data: { clinicId, patientId, startTime: new Date('2030-01-07T04:30:00Z'), endTime: new Date('2030-01-07T05:00:00Z'), durationMinutes: 30, status: 'SCHEDULED' } });
  }
  const request = () => ({ patientId: patient.id, description: 'Review', items: [{ name: 'Review', quantity: 1, unitPrice: 500 }] });
  it('creates separate invoices for two distinct visits with identical descriptions', async () => {
    const a = await visit(), b = await visit();
    const one = await service.createAndIssueInvoice(clinic.id, user, { ...request(), appointmentId: a.id });
    const two = await service.createAndIssueInvoice(clinic.id, user, { ...request(), appointmentId: b.id });
    expect(one.id).not.toBe(two.id); expect(two.appointmentId).toBe(b.id);
  });
  it('serializes simultaneous creation for the same appointment', async () => {
    const appointment = await visit(); const dto = { ...request(), appointmentId: appointment.id };
    const [one, two] = await Promise.all([service.createAndIssueInvoice(clinic.id, user, dto), service.createAndIssueInvoice(clinic.id, user, dto)]);
    expect(one.id).toBe(two.id);
    expect(await db.invoice.count({ where: { clinicId: clinic.id, appointmentId: appointment.id } })).toBe(1);
  });
  it('A07: creates/appends when billing a second distinct procedure on the same appointment', async () => {
    const appointment = await visit();
    const firstIssued = await service.createAndIssueInvoice(clinic.id, user, {
      patientId: patient.id,
      appointmentId: appointment.id,
      items: [{ name: 'Composite Filling Tooth #36', quantity: 1, unitPrice: 1500 }],
    });
    const secondIssued = await service.createAndIssueInvoice(clinic.id, user, {
      patientId: patient.id,
      appointmentId: appointment.id,
      items: [{ name: 'Crown Preparation Tooth #46', quantity: 1, unitPrice: 6000 }],
    });
    expect(secondIssued.id).not.toBe(firstIssued.id);
    expect(Number(secondIssued.totalAmount)).toBe(6000);
    expect(await db.invoice.count({ where: { clinicId: clinic.id, appointmentId: appointment.id } })).toBe(2);

    const draftAppt = await visit();
    const firstDraft = await service.createDraftInvoice(clinic.id, user, {
      patientId: patient.id,
      appointmentId: draftAppt.id,
      items: [{ name: 'Scaling', quantity: 1, unitPrice: 1000 }],
    });
    const updatedDraft = await service.createDraftInvoice(clinic.id, user, {
      patientId: patient.id,
      appointmentId: draftAppt.id,
      items: [{ name: 'Fluoride Application', quantity: 1, unitPrice: 500 }],
    });
    expect(updatedDraft.id).toBe(firstDraft.id);
    expect(updatedDraft.items).toHaveLength(2);
    expect(Number(updatedDraft.totalAmount)).toBe(1500);
  });
  it('A16: binds payment idempotencyKey to (invoiceId, amount, mode) and rejects mismatched replays', async () => {
    const actor = await db.user.create({
      data: {
        clinicId: clinic.id,
        fullName: 'Billing Reception',
        email: `${randomUUID()}@example.test`,
        passwordHash: 'no-login',
        role: 'RECEPTIONIST',
        emailVerifiedAt: new Date(),
        mfaEnabled: true,
      },
    });
    const invoice1 = await service.createAndIssueInvoice(clinic.id, actor as any, {
      patientId: patient.id,
      items: [{ name: 'Procedure 1', quantity: 1, unitPrice: 1000 }],
    });
    const invoice2 = await service.createAndIssueInvoice(clinic.id, actor as any, {
      patientId: patient.id,
      items: [{ name: 'Procedure 2', quantity: 1, unitPrice: 1000 }],
    });
    const key = randomUUID();
    const paid = await service.recordPayment(clinic.id, actor as any, invoice1.id, {
      amount: 400,
      mode: 'UPI',
      idempotencyKey: key,
    });
    const exactReplay = await service.recordPayment(clinic.id, actor as any, invoice1.id, {
      amount: 400,
      mode: 'UPI',
      idempotencyKey: key,
    });
    expect(exactReplay.id).toBe(paid.id);
    await expect(
      service.recordPayment(clinic.id, actor as any, invoice1.id, { amount: 450, mode: 'UPI', idempotencyKey: key }),
    ).rejects.toThrow(/different invoice, amount, or mode/i);
    await expect(
      service.recordPayment(clinic.id, actor as any, invoice1.id, { amount: 400, mode: 'CASH', idempotencyKey: key }),
    ).rejects.toThrow(/different invoice, amount, or mode/i);
    await expect(
      service.recordPayment(clinic.id, actor as any, invoice2.id, { amount: 400, mode: 'UPI', idempotencyKey: key }),
    ).rejects.toThrow(/different invoice, amount, or mode/i);
  });
  it('replays concurrent unlinked requests sharing an explicit creation key', async () => {
    const creationKey = randomUUID(); const dto = { ...request(), creationKey };
    const [one, two] = await Promise.all([service.createDraftInvoice(clinic.id, user, dto), service.createDraftInvoice(clinic.id, user, dto)]);
    expect(one.id).toBe(two.id);
    expect(await db.invoice.count({ where: { clinicId: clinic.id, creationKey } })).toBe(1);
    await expect(service.createDraftInvoice(clinic.id, user, { ...dto, items: [{ name: 'Review', quantity: 1, unitPrice: 900 }] })).rejects.toThrow('different request');
  });
  it('rejects another patient appointment before creating a draft', async () => {
    const appointment = await visit(otherPatient.id);
    await expect(service.createDraftInvoice(clinic.id, user, { ...request(), appointmentId: appointment.id })).rejects.toThrow('appointment');
    expect(await db.invoice.count({ where: { appointmentId: appointment.id } })).toBe(0);
  });
  it('rejects another clinic appointment before creating a draft', async () => {
    const other = await db.clinic.create({ data: { name: 'Other synthetic clinic', slug: randomUUID(), email: 'other@example.test', phone: '000' } });
    const foreignPatient = await db.patient.create({ data: { clinicId: other.id, patientCode: 'FOREIGN', dateOfBirth: new Date('2000-01-01'), firstName: 'Synthetic', lastName: 'Foreign', mobile: '000' } });
    const appointment = await visit(foreignPatient.id, other.id);
    await expect(service.createDraftInvoice(clinic.id, user, { ...request(), appointmentId: appointment.id })).rejects.toThrow('appointment');
    expect(await db.invoice.count({ where: { appointmentId: appointment.id } })).toBe(0);
  });
  it('stores reported age without an invented birth date', async () => {
    const { PatientsService } = await import('../patients/patients.service.js');
    const result = await new PatientsService(db as any).createPatient(clinic.id, { firstName: 'Synthetic', lastName: 'Age-only', mobile: '002', age: 42 });
    expect(result).toMatchObject({ dateOfBirth: null, age: '42' });
    const saved = await db.patient.findFirstOrThrow({ where: { id: result.id } });
    expect(saved).toMatchObject({ dateOfBirth: null, age: 42 });
  });
  it('creates distinct unlinked services with identical descriptions and different operation keys', async () => {
    const one = await service.createAndIssueInvoice(clinic.id, user, { ...request(), creationKey: randomUUID() });
    const two = await service.createAndIssueInvoice(clinic.id, user, { ...request(), creationKey: randomUUID() });
    expect(one.id).not.toBe(two.id);
  });
  it('replays an issued invoice key once and rejects reuse for changed line items', async () => {
    const creationKey = randomUUID(); const dto = { ...request(), creationKey };
    const [one, two] = await Promise.all([service.createAndIssueInvoice(clinic.id, user, dto), service.createAndIssueInvoice(clinic.id, user, dto)]);
    expect(one.id).toBe(two.id);
    expect(await db.invoice.count({ where: { clinicId: clinic.id, creationKey } })).toBe(1);
    await expect(service.createAndIssueInvoice(clinic.id, user, { ...dto, items: [{ name: 'Review extended', quantity: 1, unitPrice: 900 }] })).rejects.toThrow('different request');
  });
});
