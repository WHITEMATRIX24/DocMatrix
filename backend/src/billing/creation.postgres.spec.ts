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
  const user = { id: 'synthetic-actor', role: 'ORGANIZATION_ADMIN' } as any;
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
    const invoice1 = await service.createAndIssueInvoice(clinic.id, user, {
      patientId: patient.id,
      items: [{ name: 'Procedure 1', quantity: 1, unitPrice: 1000 }],
    });
    const invoice2 = await service.createAndIssueInvoice(clinic.id, user, {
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

  it('prevents permanent deletion of drafts, voided invoices, expenses, and unlinked tariffs while retaining immutable change history', async () => {
    const accountantUser = await db.user.create({
      data: {
        clinicId: clinic.id,
        fullName: 'Audit Accountant',
        email: `${randomUUID()}@example.test`,
        passwordHash: 'no-login',
        role: 'ACCOUNTANT',
        emailVerifiedAt: new Date(),
        mfaEnabled: true,
      },
    });
    const accountant = {
      id: accountantUser.id,
      clinicId: clinic.id,
      email: accountantUser.email,
      fullName: accountantUser.fullName,
      role: 'ACCOUNTANT',
      isPlatformAdmin: false,
    } as any;

    // 1. Draft invoice delete transitions to VOID without removing row
    const draft = await service.createDraftInvoice(clinic.id, accountant, request());
    const voidedDraft = await service.deleteInvoice(clinic.id, accountant, draft.id, 'Draft no longer needed');
    expect(voidedDraft.status).toBe('VOID');
    expect(await db.invoice.findUnique({ where: { id: draft.id } })).not.toBeNull();
    await expect(service.deleteInvoice(clinic.id, accountant, draft.id)).rejects.toThrow(/cannot be permanently deleted/i);

    // 2. Unlinked tariff delete sets isActive = false instead of deleting row
    const tariff = await service.createTariff(
      clinic.id,
      { name: `Audit Tariff ${randomUUID().slice(0, 6)}`, category: 'General', standardFee: 1000 },
      accountant,
    );
    await service.updateTariff(
      clinic.id,
      tariff.id,
      { standardFee: 1500, reason: 'Fee schedule annual revision' },
      accountant,
    );
    await service.deleteTariff(clinic.id, tariff.id, accountant, 'Retired service');
    const persistedTariff = await db.serviceTariff.findUniqueOrThrow({ where: { id: tariff.id } });
    expect(persistedTariff.isActive).toBe(false);
    expect(persistedTariff.archiveReason).toBe('Retired service');

    // 3. Expense edit (1000 -> 1500) & void retain both historical values and block further edits
    const expense = await service.createExpense(clinic.id, accountant, {
      date: '2026-12-20',
      category: 'DENTAL_SUPPLIES',
      description: 'Lidocaine cartridges',
      amount: 1000,
    });
    const updatedExpense = await service.updateExpense(
      clinic.id,
      expense.id,
      { amount: 1500, reason: 'Supplier revised box rate' },
      accountant,
    );
    expect(Number(updatedExpense.amount)).toBe(1500);
    await service.voidExpense(clinic.id, accountant, expense.id, 'Duplicate supplier bill');
    const persistedExpense = await db.expense.findUniqueOrThrow({ where: { id: expense.id } });
    expect(persistedExpense.status).toBe('VOID');
    expect(persistedExpense.voidReason).toBe('Duplicate supplier bill');
    await expect(
      service.updateExpense(clinic.id, expense.id, { amount: 900, reason: 'Edit after void' }, accountant),
    ).rejects.toThrow(/Voided expenses cannot be edited/i);

    const expHistory = await service.getFinancialHistory(clinic.id, accountant, {
      entityType: 'EXPENSE',
      entityId: expense.id,
    });
    expect([...expHistory].reverse().map((h) => [h.action, h.previousValues?.amount ?? null, h.newValues?.amount ?? null, h.reason])).toEqual([
      ['CREATED', null, 1000, 'Expense recorded'],
      ['UPDATED', 1000, 1500, 'Supplier revised box rate'],
      ['VOIDED', 1500, 1500, 'Duplicate supplier bill'],
    ]);

    // DB trigger protects FinancialChangeHistory against modification/deletion
    await expect(
      db.financialChangeHistory.update({ where: { id: expHistory[0].id }, data: { reason: 'Tampered' } }),
    ).rejects.toThrow(/append only/i);
    await expect(
      db.financialChangeHistory.delete({ where: { id: expHistory[0].id } }),
    ).rejects.toThrow(/append only/i);
  });

});
