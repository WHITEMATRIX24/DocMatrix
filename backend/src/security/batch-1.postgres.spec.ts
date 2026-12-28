import { ClinicalService } from '../clinical/clinical.service.js';
import { PatientsService } from '../patients/patients.service.js';
import { AppointmentsService } from '../appointments/appointments.service.js';
import { PasswordRecoveryService } from '../auth/password-recovery.service.js';
import { ClinicExportService } from '../clinics/clinic-export.service.js';
import { PlatformAdminService } from '../platform-admin/platform-admin.service.js';
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient, Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { BillingService } from '../billing/billing.service.js';
import { BillingCalculationService } from '../billing/billing-calculation.service.js';
import { InventoryService } from '../inventory/inventory.service.js';
import { ClinicalNotesService } from '../clinical-notes/clinical-notes.service.js';
import { PrescriptionsService } from '../prescriptions/prescriptions.service.js';
import { SubscriptionsService } from '../subscriptions/subscriptions.service.js';

const url = process.env.BATCH1_DATABASE_URL;
if (url) {
  const parsed = new URL(url);
  if (
    parsed.hostname !== '127.0.0.1' ||
    !['55439', '55440'].includes(parsed.port) ||
    parsed.username !== 'batch_security' ||
    parsed.pathname !== '/postgres' ||
    parsed.searchParams.get('schema') !== 'batch1_security'
  ) {
    throw new Error(
      'Batch 1 integration tests require the dedicated disposable localhost cluster.',
    );
  }
}

describe.skipIf(!url)('Batch 1: real disposable PostgreSQL integrity', () => {
  let db: PrismaClient;
  let clinic: any,
    foreignClinic: any,
    patient: any,
    foreignPatient: any,
    doctor: any;
  let actor: any;
  const billing = (client: any = db) =>
    new BillingService(client, new BillingCalculationService());
  const slowReads = () =>
    db.$extends({
      query: {
        $allModels: {
          async findFirst({ args, query }) {
            const row = await query(args);
            await delay(120);
            return row;
          },
          async findMany({ args, query }) {
            const rows = await query(args);
            await delay(120);
            return rows;
          },
        },
      },
    });

  beforeAll(async () => {
    db = new PrismaClient({ datasources: { db: { url: url! } } });
    await db.$connect();
    const namespace = await db.$queryRaw<
      { name: string }[]
    >`SELECT current_schema() AS name`;
    expect(namespace[0].name).toBe('batch1_security');
    clinic = await db.clinic.create({
      data: {
        name: 'Synthetic A',
        slug: randomUUID(),
        phone: '000',
        email: 'a@example.test',
        status: 'ACTIVE',
      },
    });
    foreignClinic = await db.clinic.create({
      data: {
        name: 'Synthetic B',
        slug: randomUUID(),
        phone: '000',
        email: 'b@example.test',
        status: 'ACTIVE',
      },
    });
    doctor = await db.user.create({
      data: {
        clinicId: clinic.id,
        email: `${randomUUID()}@example.test`,
        fullName: 'Synthetic Doctor',
        passwordHash: 'synthetic-not-a-login-hash',
        role: 'DOCTOR',
      },
    });
    actor = { ...doctor, isPlatformAdmin: false };
    patient = await db.patient.create({
      data: {
        clinicId: clinic.id,
        patientCode: randomUUID(),
        firstName: 'Synthetic',
        lastName: 'A',
        dateOfBirth: new Date('2000-01-01'),
        mobile: '000',
      },
    });
    foreignPatient = await db.patient.create({
      data: {
        clinicId: foreignClinic.id,
        patientCode: randomUUID(),
        firstName: 'Synthetic',
        lastName: 'B',
        dateOfBirth: new Date('2000-01-01'),
        mobile: '000',
      },
    });
  }, 30000);
  afterAll(async () => {
    await db?.$disconnect();
  });

  it('persists attributed tooth-chart history and rejects invalid teeth without changing stock', async () => {
    const clinical = new ClinicalService(db as any);
    await clinical.saveToothCondition(clinic.id, patient.id, { toothNumber: 46, condition: 'Caries', notes: 'Synthetic first observation' }, actor);
    await clinical.saveToothCondition(clinic.id, patient.id, { toothNumber: 46, condition: 'Restored', notes: 'Synthetic second observation' }, actor);
    const history = await clinical.getToothChartHistory(clinic.id, patient.id);
    expect(history).toHaveLength(2);
    expect(history[0].actorName).toBe(actor.fullName);
    const latest = history[0].metadata as any;
    expect(latest.changes[0]).toMatchObject({ toothNumber: 46, before: { condition: 'Caries' }, after: { condition: 'Restored' } });
    await expect(clinical.getToothChartHistory(foreignClinic.id, patient.id)).rejects.toThrow();
    await expect(clinical.saveToothCondition(clinic.id, patient.id, { toothNumber: 19, condition: 'Healthy' }, actor)).rejects.toThrow('valid FDI');
  });

  it('rejects patient code/internal-ID collisions instead of choosing a patient', async () => {
    const collision = await db.patient.create({data:{clinicId:clinic.id,patientCode:patient.id,firstName:'Synthetic',lastName:'Collision',mobile:'000',dateOfBirth:new Date('2000-01-01')}});
    try {
      await expect(new PatientsService(db as any).getPatient(clinic.id,patient.id)).rejects.toThrow('Ambiguous');
      await expect(new ClinicalService(db as any).resolvePatient(clinic.id,patient.id)).rejects.toThrow('Ambiguous');
    } finally { await db.patient.delete({where:{id:collision.id}}); }
  });

  it('allocates distinct patient codes under simultaneous clinic registrations', async () => {
    const service = new PatientsService(db as any);
    const patients = await Promise.all(Array.from({ length: 6 }, (_, n) => service.createPatient(clinic.id, {
      firstName: 'Synthetic', lastName: `Concurrent ${n}`, mobile: '000', dateOfBirth: '2000-01-01',
    })));
    expect(new Set(patients.map(p => p.patientCode)).size).toBe(6);
  }, 30000);

  const invoice = async (status: 'DRAFT' | 'ISSUED' = 'DRAFT') =>
    db.invoice.create({
      data: {
        clinicId: clinic.id,
        patientId: patient.id,
        invoiceNumber: randomUUID(),
        description: 'Original',
        status,
        subtotal: 100,
        totalAmount: 100,
        balance: 100,
        items: {
          create: [
            {
              name: 'Consultation',
              quantity: 1,
              unitPrice: 100,
              taxableAmount: 100,
              totalAmount: 100,
            },
          ],
        },
      },
    });
  const stock = async () => {
    const item = await db.inventoryItem.create({
      data: {
        clinicId: clinic.id,
        sku: randomUUID(),
        name: 'Synthetic material',
        category: 'Test',
        unit: 'unit',
        totalStock: 10,
      },
    });
    const batch = await db.inventoryBatch.create({
      data: {
        clinicId: clinic.id,
        itemId: item.id,
        batchNumber: randomUUID(),
        expiryDate: '2030-01-01',
        quantity: 10,
      },
    });
    return { item, batch };
  };

  it('#2 rejects foreign appointment links on update and legacy detail retrieval', async () => {
    const appointment = await db.appointment.create({
      data: {
        clinicId: foreignClinic.id,
        patientId: foreignPatient.id,
        startTime: new Date(),
        endTime: new Date(Date.now() + 60000),
        durationMinutes: 1,
      },
    });
    const draft = await invoice();
    await expect(
      billing().updateDraftInvoice(clinic.id, actor, draft.id, {
        appointmentId: appointment.id,
      }),
    ).rejects.toThrow();
    // Simulate a pre-existing corrupt link without changing any production data.
    await db.invoice.update({
      where: { id: draft.id },
      data: { appointmentId: appointment.id },
    });
    await expect(
      billing().getInvoiceById(clinic.id, draft.id),
    ).rejects.toThrow();
  });

  it('#6/#8 preserves authorized platform provisioning and clinic recovery', async () => {
    const plan = await db.plan.create({ data: { name: 'Synthetic Plan', slug: randomUUID(), basePrice: 100 } });
    const recoveryClinic = await db.clinic.create({ data: { name: 'Synthetic suspended clinic', slug: randomUUID(), email: 'recovery@example.test', phone: '000', status: 'SUSPENDED' } });
    const subscription = await new SubscriptionsService(db as any).assignSubscription({ clinicId: recoveryClinic.id, planId: plan.id, lockedPrice: 50 }, { ...actor, isPlatformAdmin: true });
    expect(Number(subscription.lockedPrice)).toBe(50);
    expect((await db.clinic.findUniqueOrThrow({ where: { id: recoveryClinic.id } })).status).toBe('ACTIVE');
  });

  it('#13 concurrent deductions cannot oversell or lose stock updates', async () => {
    const { item, batch } = await stock();
    const service = new InventoryService(slowReads() as any);
    const deduct = () =>
      service.confirmDeduction(
        clinic.id,
        {
          operationId: randomUUID(),
          patientName: 'ignored',
          doctorName: 'ignored',
          procedureName: 'Synthetic',
          confirmedBy: 'spoofed',
          materials: [
            {
              itemId: item.id,
              name: item.name,
              unit: item.unit,
              batchNumber: batch.batchNumber,
              confirmedQty: 6,
              wastageQty: 0,
            },
          ],
        },
        actor,
      );
    const results = await Promise.allSettled([deduct(), deduct()]);
    expect(
      results.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);
    expect(
      (await db.inventoryItem.findUniqueOrThrow({ where: { id: item.id } }))
        .totalStock,
    ).toBe(4);
    expect(
      (await db.inventoryBatch.findUniqueOrThrow({ where: { id: batch.id } }))
        .quantity,
    ).toBe(4);
    const audits = await db.inventoryAudit.findMany({
      where: { clinicId: clinic.id, materials: { not: Prisma.JsonNull } },
    });
    expect(
      audits.filter((audit) =>
        JSON.stringify(audit.materials).includes(item.id),
      ),
    ).toHaveLength(1);
  });

  it('#12 stores the authenticated actor, not client-supplied attribution', async () => {
    const { item, batch } = await stock();
    const result = await new InventoryService(db as any).confirmDeduction(
      clinic.id,
      {
        operationId: randomUUID(),
        patientName: 'spoofed',
        doctorName: 'spoofed',
        procedureName: 'Synthetic',
        confirmedBy: 'spoofed',
        materials: [
          {
            itemId: item.id,
            name: item.name,
            unit: item.unit,
            batchNumber: batch.batchNumber,
            confirmedQty: 1,
          },
        ],
      },
      actor,
    );
    expect(result.confirmedBy).toBe(actor.id);
    expect(result.doctorName).toBe(doctor.fullName);
  });

  it('#13 concurrent receipts preserve batch and item totals', async () => {
    const { item, batch } = await stock();
    const service = new InventoryService(slowReads() as any);
    const receive = () =>
      service.receiveBatch(clinic.id, {
        itemId: item.id,
        batchNumber: batch.batchNumber,
        expiryDate: batch.expiryDate,
        quantity: 3,
      });
    await Promise.all([receive(), receive()]);
    expect(
      (await db.inventoryItem.findUniqueOrThrow({ where: { id: item.id } }))
        .totalStock,
    ).toBe(16);
    expect(
      (await db.inventoryBatch.findUniqueOrThrow({ where: { id: batch.id } }))
        .quantity,
    ).toBe(16);
  });

  it('#14 serializes invoice voiding and payment collection', async () => {
    const row = await invoice('ISSUED');
    const service = billing(slowReads());
    const results = await Promise.allSettled([
      service.voidInvoice(clinic.id, actor, row.id, {
        reason: 'Synthetic cancellation',
      }),
      service.recordPayment(clinic.id, actor, row.id, {
        amount: 100,
        mode: 'CASH',
        idempotencyKey: randomUUID(),
      }),
    ]);
    expect(
      results.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);
    const final = await db.invoice.findUniqueOrThrow({ where: { id: row.id } });
    expect(final.status === 'VOID' && Number(final.paidAmount) > 0).toBe(false);
  });

  it('#13 preserves concurrent stock adjustments', async () => {
    const { item, batch } = await stock();
    const service = new InventoryService(slowReads() as any);
    await Promise.all([
      service.adjustStock(clinic.id, { itemId: item.id, batchNumber: batch.batchNumber, adjustmentAmount: 2 }),
      service.adjustStock(clinic.id, { itemId: item.id, batchNumber: batch.batchNumber, adjustmentAmount: 3 }),
    ]);
    expect((await db.inventoryItem.findUniqueOrThrow({ where: { id: item.id } })).totalStock).toBe(15);
    expect((await db.inventoryBatch.findUniqueOrThrow({ where: { id: batch.id } })).quantity).toBe(15);
  });

  it('#14 preserves payment idempotency and refund locking', async () => {
    const row = await invoice('ISSUED');
    const service = billing();
    const key = randomUUID();
    const payment = await service.recordPayment(clinic.id, actor, row.id, { amount: 40, mode: 'CASH', idempotencyKey: key });
    const replay = await service.recordPayment(clinic.id, actor, row.id, { amount: 40, mode: 'CASH', idempotencyKey: key });
    expect(replay.id).toBe(payment.id);
    await service.refundPayment(clinic.id, actor, payment.id, { amount: 40, reason: 'Synthetic refund' });
    const final = await db.invoice.findUniqueOrThrow({ where: { id: row.id } });
    expect(Number(final.paidAmount)).toBe(0);
    expect(Number(final.balance)).toBe(100);
  });

  it('#14 issues a draft only once under simultaneous requests', async () => {
    const row = await invoice();
    const service = billing(slowReads());
    const results = await Promise.allSettled([
      service.issueDraftInvoice(clinic.id, actor, row.id),
      service.issueDraftInvoice(clinic.id, actor, row.id),
    ]);
    expect(
      results.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);
  });

  it('#14 cannot commit a stale draft edit after issuance', async () => {
    const row = await invoice();
    let locked!: () => void;
    const ready = new Promise<void>((resolve) => {
      locked = resolve;
    });
    const issuing = db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Invoice" WHERE "id" = ${row.id} FOR UPDATE`;
      await tx.invoice.update({
        where: { id: row.id },
        data: { status: 'ISSUED' },
      });
      locked();
      await delay(250);
    });
    await ready;
    const edit = billing().updateDraftInvoice(clinic.id, actor, row.id, {
      description: 'Stale edit',
    });
    await issuing;
    await expect(edit).rejects.toThrow();
    expect(
      (await db.invoice.findUniqueOrThrow({ where: { id: row.id } }))
        .description,
    ).toBe('Original');
  });

  it('#14 reserves a treatment item exactly once across simultaneous invoices', async () => {
    const plan = await db.treatmentPlan.create({
      data: {
        clinicId: clinic.id,
        patientId: patient.id,
        doctorId: doctor.id,
        doctorName: doctor.fullName,
        planNumber: randomUUID(),
        title: 'Synthetic',
        status: 'ACCEPTED',
        stages: {
          create: [
            {
              stageNumber: 1,
              name: 'Stage',
              items: {
                create: [
                  {
                    procedureName: 'Procedure',
                    category: 'Test',
                    quantity: 1,
                    unitFee: 100,
                    netFee: 100,
                  },
                ],
              },
            },
          ],
        },
      },
    });
    const service = billing(slowReads());
    const create = () =>
      service.createInvoiceFromTreatmentPlan(clinic.id, actor, {
        treatmentPlanId: plan.id,
        issueImmediately: true,
      });
    const results = await Promise.allSettled([create(), create()]);
    expect(
      results.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);
    expect(
      await db.invoice.count({
        where: { treatmentPlanId: plan.id, status: { not: 'VOID' } },
      }),
    ).toBe(1);
  });

  it.each(['ClinicalNote', 'Prescription'] as const)(
    '#15 cannot edit %s after concurrent finalization',
    async (table) => {
      const row =
        table === 'ClinicalNote'
          ? await db.clinicalNote.create({
              data: {
                clinicId: clinic.id,
                patientId: patient.id,
                doctorId: doctor.id,
                noteNumber: randomUUID(),
                chiefComplaint: 'Synthetic',
                primaryDiagnosis: 'Original',
              },
            })
          : await db.prescription.create({
              data: {
                clinicId: clinic.id,
                patientId: patient.id,
                doctorId: doctor.id,
                prescriptionNumber: randomUUID(),
                diagnosis: 'Original',
              },
            });
      let locked!: () => void;
      const ready = new Promise<void>((resolve) => {
        locked = resolve;
      });
      const finalizing = db.$transaction(async (tx) => {
        await tx.$queryRaw(
          Prisma.sql`SELECT "id" FROM ${Prisma.raw(`"${table}"`)} WHERE "id" = ${row.id} FOR UPDATE`,
        );
        if (table === 'ClinicalNote')
          await tx.clinicalNote.update({
            where: { id: row.id },
            data: { status: 'FINALIZED' },
          });
        else
          await tx.prescription.update({
            where: { id: row.id },
            data: { status: 'FINALIZED' },
          });
        locked();
        await delay(250);
      });
      await ready;
      const edit =
        table === 'ClinicalNote'
          ? new ClinicalNotesService(db as any).updateClinicalNote(
              clinic.id,
              actor,
              row.id,
              { primaryDiagnosis: 'Stale' },
            )
          : new PrescriptionsService(db as any).updatePrescription(
              clinic.id,
              actor,
              row.id,
              { diagnosis: 'Stale' },
            );
      await finalizing;
      await expect(edit).rejects.toThrow();
      const final =
        table === 'ClinicalNote'
          ? await db.clinicalNote.findUniqueOrThrow({ where: { id: row.id } })
          : await db.prescription.findUniqueOrThrow({ where: { id: row.id } });
      expect((final as any).primaryDiagnosis ?? (final as any).diagnosis).toBe(
        'Original',
      );
    },
  );
  it('serializes simultaneous bookings of the same doctor and chair in clinic local time', async () => {
    const service = new AppointmentsService(db as any);
    const book = () => service.createAppointment(clinic.id, { patientId: patient.id, doctorId: doctor.id, chair: 'Integrity chair', date: '2026-11-23', time: '10:30' });
    const results = await Promise.allSettled([book(), book()]);
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    const appointment = await db.appointment.findFirstOrThrow({ where: { clinicId: clinic.id, operatoryChair: 'Integrity chair' } });
    expect(appointment.startTime.toISOString()).toBe('2026-11-23T05:00:00.000Z');
  });

  it('permits a password reset token to change credentials only once under contention', async () => {
    const user = await db.user.create({ data: { clinicId: clinic.id, email: `${randomUUID()}@example.test`, fullName: 'Synthetic recovery', passwordHash: 'not-a-login-hash', role: 'RECEPTIONIST' } });
    const token = 'b'.repeat(64);
    await db.passwordReset.create({ data: { userId: user.id, tokenHash: createHash('sha256').update(token).digest('hex'), expiresAt: new Date(Date.now() + 60000) } });
    const service = new PasswordRecoveryService(db as any);
    const results = await Promise.allSettled([service.complete(token, 'Synthetic-password-one'), service.complete(token, 'Synthetic-password-two')]);
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect(await db.passwordReset.count({ where: { userId: user.id, consumedAt: null } })).toBe(0);
  });

  it('exports only the exact clinic patient and refuses a foreign-clinic patient', async () => {
    const exporter = new ClinicExportService(db as any, {} as any);
    const result = await exporter.export(clinic.id, patient.id);
    expect(result.records.patients.map(p => p.id)).toEqual([patient.id]);
    expect(result.records).not.toHaveProperty('staff');
    await expect(exporter.export(clinic.id, foreignPatient.id)).rejects.toThrow('Patient not found');
  });

  it('writes platform access changes and their evidence atomically', async () => {
    const service = new PlatformAdminService(db as any);
    await service.setClinicStatus(foreignClinic.id, 'SUSPENDED', 'Synthetic access review', { id: doctor.id, fullName: 'Synthetic platform actor', role: 'PLATFORM_ADMIN' });
    expect((await db.clinic.findUniqueOrThrow({ where: { id: foreignClinic.id } })).status).toBe('SUSPENDED');
    expect(await db.auditEvent.count({ where: { clinicId: foreignClinic.id, action: 'CLINIC_STATUS_CHANGED' } })).toBe(1);
  });

  it('creates opening stock and its batch atomically without doubling the total', async () => {
    const item = await new InventoryService(db as any).createItem(clinic.id, { sku: randomUUID(), name: 'Synthetic opening material', category: 'Test', unit: 'unit', totalStock: 0, initialBatch: { batchNumber: randomUUID(), expiryDate: '2030-01-01', quantity: 12 } });
    const batches = await db.inventoryBatch.findMany({ where: { clinicId: clinic.id, itemId: item.id } });
    expect(item.totalStock).toBe(12);
    expect(batches.reduce((sum, b) => sum + b.quantity, 0)).toBe(12);
  });

  it('records immutable stock movements for opening, receipts, adjustments, batch edits, and deductions even after item deletion', async () => {
    const inv = new InventoryService(db as any);
    const pharmacistActor = {
      id: actor.id,
      email: 'pharmacist@synthetic.test',
      fullName: 'Synthetic Pharmacist',
      role: 'PHARMACIST',
      clinicId: clinic.id,
      isPlatformAdmin: false,
      isPrimaryContact: false,
    };
    const batchNo = `LOT-${randomUUID().slice(0, 8).toUpperCase()}`;
    const item = await inv.createItem(
      clinic.id,
      {
        sku: `SKU-${randomUUID().slice(0, 8).toUpperCase()}`,
        name: 'Trackable Amoxicillin Box',
        category: 'Pharmacy',
        unit: 'boxes',
        reason: 'Initial supplier opening stock',
        initialBatch: { batchNumber: batchNo, expiryDate: '2030-06-01', quantity: 10 },
      },
      pharmacistActor as any,
    );

    await inv.receiveBatch(
      clinic.id,
      { itemId: item.id, batchNumber: batchNo, expiryDate: '2030-06-01', quantity: 50, reason: 'PO-901 pharmacy delivery' },
      pharmacistActor as any,
    );

    await inv.adjustStock(
      clinic.id,
      { itemId: item.id, batchNumber: batchNo, adjustmentAmount: 10, reason: 'Manual shelf recount surplus' },
      pharmacistActor as any,
    );

    await inv.updateBatch(
      clinic.id,
      { itemId: item.id, batchNumber: batchNo, expiryDate: '2030-09-01', quantity: 65, reason: 'Damaged blister pack reconciliation' },
      pharmacistActor as any,
    );

    await inv.confirmDeduction(
      clinic.id,
      {
        operationId: `deduct-${randomUUID()}`,
        patientId: patient.id,
        patientName: `${patient.firstName} ${patient.lastName}`,
        doctorId: doctor.id,
        doctorName: doctor.fullName,
        procedureName: 'Root Canal Therapy',
        confirmedBy: doctor.fullName,
        notes: 'Used in chairside procedure',
        materials: [{ itemId: item.id, name: item.name, unit: 'boxes', confirmedQty: 5, wastageQty: 0, batchNumber: batchNo }],
      },
      pharmacistActor as any,
    );

    // Reduce remaining 60 to 0 and delete item; movement ledger must survive permanently
    await inv.adjustStock(
      clinic.id,
      { itemId: item.id, batchNumber: batchNo, adjustmentAmount: -60, reason: 'Transferred out before discontinuation' },
      pharmacistActor as any,
    );
    await inv.deleteItem(clinic.id, item.id);

    const movements = await inv.getStockMovements(clinic.id, { itemId: item.id });
    expect(movements).toHaveLength(6);
    expect([...movements].reverse().map((m) => [m.movementType, m.previousQty, m.quantityDelta, m.newQty, m.reason, m.actorName])).toEqual([
      ['OPENING', 0, 10, 10, 'Initial supplier opening stock', 'Synthetic Pharmacist'],
      ['RECEIPT', 10, 50, 60, 'PO-901 pharmacy delivery', 'Synthetic Pharmacist'],
      ['ADJUSTMENT', 60, 10, 70, 'Manual shelf recount surplus', 'Synthetic Pharmacist'],
      ['BATCH_EDIT', 70, -5, 65, 'Damaged blister pack reconciliation', 'Synthetic Pharmacist'],
      ['DEDUCTION', 65, -5, 60, 'Used in chairside procedure', 'Synthetic Pharmacist'],
      ['ADJUSTMENT', 60, -60, 0, 'Transferred out before discontinuation', 'Synthetic Pharmacist'],
    ]);

    // DB trigger prevents mutating or deleting historical movements
    await expect(
      db.inventoryMovement.update({ where: { id: movements[0].id }, data: { reason: 'Tampered' } }),
    ).rejects.toThrow(/append only/i);
    await expect(
      db.inventoryMovement.delete({ where: { id: movements[0].id } }),
    ).rejects.toThrow(/append only/i);
  });

  it('blocks deducting expired batches by default and audits authorized pharmacist/admin overrides', async () => {
    const inv = new InventoryService(db as any);
    const pharmacistActor = {
      id: actor.id,
      email: 'pharmacist@synthetic.test',
      fullName: 'Chief Pharmacist',
      role: 'PHARMACIST',
      clinicId: clinic.id,
      isPlatformAdmin: false,
      isPrimaryContact: false,
    };
    const doctorActor = {
      id: doctor.id,
      email: doctor.email,
      fullName: doctor.fullName,
      role: 'DOCTOR',
      clinicId: clinic.id,
      isPlatformAdmin: false,
      isPrimaryContact: false,
    };
    const expBatchNo = `EXP-${randomUUID().slice(0, 8).toUpperCase()}`;
    const item = await inv.createItem(
      clinic.id,
      {
        sku: `SKU-EXP-${randomUUID().slice(0, 8).toUpperCase()}`,
        name: 'Expired Lignocaine Cartridge',
        category: 'Anesthetics',
        unit: 'cartridges',
        initialBatch: { batchNumber: expBatchNo, expiryDate: '2020-01-01', quantity: 10 },
      },
      pharmacistActor as any,
    );

    await expect(
      inv.confirmDeduction(
        clinic.id,
        {
          operationId: `exp-block-${randomUUID()}`,
          patientId: patient.id,
          patientName: `${patient.firstName} ${patient.lastName}`,
          doctorId: doctor.id,
          doctorName: doctor.fullName,
          procedureName: 'Extraction',
          confirmedBy: doctor.fullName,
          materials: [{ itemId: item.id, name: item.name, unit: 'cartridges', confirmedQty: 2, wastageQty: 0, batchNumber: expBatchNo }],
        },
        doctorActor as any,
      ),
    ).rejects.toThrow(/expired on 2020-01-01/i);

    await expect(
      inv.confirmDeduction(
        clinic.id,
        {
          operationId: `exp-doc-override-${randomUUID()}`,
          patientId: patient.id,
          patientName: `${patient.firstName} ${patient.lastName}`,
          doctorId: doctor.id,
          doctorName: doctor.fullName,
          procedureName: 'Extraction',
          confirmedBy: doctor.fullName,
          allowExpiredOverride: true,
          expiredOverrideReason: 'Attempted unauthorized override',
          materials: [{ itemId: item.id, name: item.name, unit: 'cartridges', confirmedQty: 2, wastageQty: 0, batchNumber: expBatchNo }],
        },
        doctorActor as any,
      ),
    ).rejects.toThrow(/Only authorized pharmacists or clinic administrators/i);

    // Unchanged stock
    expect((await db.inventoryItem.findUniqueOrThrow({ where: { id: item.id } })).totalStock).toBe(10);

    // Authorized pharmacist override with reason succeeds and records metadata in movement history
    await inv.confirmDeduction(
      clinic.id,
      {
        operationId: `exp-pharm-override-${randomUUID()}`,
        patientId: patient.id,
        patientName: `${patient.firstName} ${patient.lastName}`,
        doctorId: doctor.id,
        doctorName: doctor.fullName,
        procedureName: 'Emergency Extraction',
        confirmedBy: 'Chief Pharmacist',
        allowExpiredOverride: true,
        expiredOverrideReason: 'Manufacturer stability extension letter on file',
        materials: [{ itemId: item.id, name: item.name, unit: 'cartridges', confirmedQty: 2, wastageQty: 0, batchNumber: expBatchNo }],
      },
      pharmacistActor as any,
    );

    expect((await db.inventoryItem.findUniqueOrThrow({ where: { id: item.id } })).totalStock).toBe(8);
    const movements = await inv.getStockMovements(clinic.id, { itemId: item.id, movementType: 'DEDUCTION' });
    expect(movements).toHaveLength(1);
    expect(movements[0].reason).toContain('Manufacturer stability extension letter on file');
    expect((movements[0].metadata as any)?.expiredBatchOverride).toBe(true);
  });

  it('splits deductions across requested batch first and then FEFO unexpired batches, returning per-batch counts', async () => {
    const clinic = await db.clinic.create({
      data: { name: 'FEFO clinic', slug: randomUUID(), email: 'fefo@example.test', phone: '000' },
    });
    const patient = await db.patient.create({
      data: {
        clinicId: clinic.id,
        patientCode: `FEFO-${randomUUID().slice(0, 6)}`,
        dateOfBirth: new Date('1994-05-05'),
        firstName: 'FEFO',
        lastName: 'Patient',
        mobile: '000',
      },
    });
    const doctor = await db.user.create({
      data: {
        clinicId: clinic.id,
        fullName: 'Dr. FEFO',
        email: `${randomUUID()}@example.test`,
        passwordHash: 'no-login',
        role: 'DOCTOR',
        emailVerifiedAt: new Date(),
        mfaEnabled: true,
      },
    });

    const inv = new InventoryService(db as any);
    const item = await inv.createItem(
      clinic.id,
      {
        sku: `FEFO-SKU-${randomUUID().slice(0, 6).toUpperCase()}`,
        name: 'Composite Carpules',
        category: 'Restorative',
        unit: 'units',
        reason: 'Opening Batch A',
        initialBatch: { batchNumber: 'BATCH-A', expiryDate: '2028-06-01', quantity: 10 },
      },
      doctor as any,
    );
    await inv.receiveBatch(
      clinic.id,
      { itemId: item.id, batchNumber: 'BATCH-EXP', expiryDate: '2020-01-01', quantity: 15, reason: 'Old expired stock' },
      doctor as any,
    );
    await inv.receiveBatch(
      clinic.id,
      { itemId: item.id, batchNumber: 'BATCH-C', expiryDate: '2029-12-01', quantity: 25, reason: 'Later expiry stock' },
      doctor as any,
    );
    await inv.receiveBatch(
      clinic.id,
      { itemId: item.id, batchNumber: 'BATCH-B', expiryDate: '2027-08-01', quantity: 20, reason: 'Earliest unexpired FEFO stock' },
      doctor as any,
    );

    const opKey = `fefo-split-${randomUUID()}`;
    const result: any = await inv.confirmDeduction(
      clinic.id,
      {
        operationId: opKey,
        patientId: patient.id,
        patientName: 'FEFO Patient',
        doctorId: doctor.id,
        doctorName: doctor.fullName,
        procedureName: 'Class II Restoration',
        confirmedBy: doctor.fullName,
        materials: [
          {
            itemId: item.id,
            name: item.name,
            unit: 'units',
            confirmedQty: 12,
            wastageQty: 3,
            batchNumber: 'BATCH-A',
          },
        ],
      },
      doctor as any,
    );

    expect(result.batchDeductions).toEqual([
      expect.objectContaining({
        itemId: item.id,
        batchNumber: 'BATCH-A',
        deductedQty: 10,
        confirmedQty: 10,
        wastageQty: 0,
        previousBatchQty: 10,
        newBatchQty: 0,
      }),
      expect.objectContaining({
        itemId: item.id,
        batchNumber: 'BATCH-B',
        deductedQty: 5,
        confirmedQty: 2,
        wastageQty: 3,
        previousBatchQty: 20,
        newBatchQty: 15,
      }),
    ]);

    const refreshedBatches = await db.inventoryBatch.findMany({
      where: { clinicId: clinic.id, itemId: item.id },
      orderBy: { batchNumber: 'asc' },
    });
    expect(refreshedBatches.map((b) => [b.batchNumber, b.quantity])).toEqual([
      ['BATCH-A', 0],
      ['BATCH-B', 15],
      ['BATCH-C', 25],
      ['BATCH-EXP', 15],
    ]);
    expect((await db.inventoryItem.findUniqueOrThrow({ where: { id: item.id } })).totalStock).toBe(55);

    const replay: any = await inv.confirmDeduction(
      clinic.id,
      {
        operationId: opKey,
        patientId: patient.id,
        patientName: 'FEFO Patient',
        doctorId: doctor.id,
        doctorName: doctor.fullName,
        procedureName: 'Class II Restoration',
        confirmedBy: doctor.fullName,
        materials: [
          { itemId: item.id, name: item.name, unit: 'units', confirmedQty: 12, wastageQty: 3, batchNumber: 'BATCH-A' },
        ],
      },
      doctor as any,
    );
    expect(replay.isDuplicate).toBe(true);
    expect(replay.batchDeductions).toHaveLength(2);
    expect(replay.batchDeductions.map((d: any) => [d.batchNumber, d.deductedQty])).toEqual([
      ['BATCH-A', 10],
      ['BATCH-B', 5],
    ]);

    const deductionMovements = await inv.getStockMovements(clinic.id, { itemId: item.id, movementType: 'DEDUCTION' });
    expect(deductionMovements).toHaveLength(2);
    expect(
      deductionMovements
        .map((m) => [m.batchNumber, m.previousQty, m.quantityDelta, m.newQty])
        .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    ).toEqual([
      ['BATCH-A', 10, -10, 0],
      ['BATCH-B', 20, -5, 15],
    ]);
  });

  it('normalizes SKUs and enforces per-clinic unique SKU constraint at PostgreSQL level', async () => {
    const clinicA = await db.clinic.create({
      data: { name: 'SKU Clinic A', slug: randomUUID(), email: 'skua@example.test', phone: '000' },
    });
    const clinicB = await db.clinic.create({
      data: { name: 'SKU Clinic B', slug: randomUUID(), email: 'skub@example.test', phone: '000' },
    });
    const inv = new InventoryService(db as any);

    const createdA = await inv.createItem(clinicA.id, {
      sku: '  med 001  ',
      name: 'Paracetamol',
      category: 'Pharmacy',
      unit: 'boxes',
    });
    expect(createdA.sku).toBe('MED001');

    // Duplicate within Clinic A (differing only in casing/spaces) is rejected with Conflict
    await expect(
      inv.createItem(clinicA.id, {
        sku: 'med001',
        name: 'Another item',
        category: 'Pharmacy',
        unit: 'boxes',
      }),
    ).rejects.toThrow(/SKU "MED001" already exists/i);

    // Direct PostgreSQL insert normalizing to the same SKU fails with P2002
    await expect(
      db.inventoryItem.create({
        data: {
          clinicId: clinicA.id,
          sku: '  med 001  ',
          name: 'Raw SQL Bypass Attempt',
          category: 'Pharmacy',
          unit: 'boxes',
        },
      }),
    ).rejects.toMatchObject({ code: 'P2002' });

    // Direct PostgreSQL insert auto-normalizes lowercase/spaced SKUs and rejects blank SKUs
    const rawNormalized = await db.inventoryItem.create({
      data: {
        clinicId: clinicA.id,
        sku: ' med 002 ',
        name: 'Raw SQL Normalized Item',
        category: 'Pharmacy',
        unit: 'boxes',
      },
    });
    expect(rawNormalized.sku).toBe('MED002');

    await expect(
      db.inventoryItem.create({
        data: {
          clinicId: clinicA.id,
          sku: '   ',
          name: 'Blank SKU Attempt',
          category: 'Pharmacy',
          unit: 'boxes',
        },
      }),
    ).rejects.toThrow();

    // Another clinic CAN still use the exact same SKU independently
    const createdB = await inv.createItem(clinicB.id, {
      sku: 'MED001',
      name: 'Paracetamol Clinic B',
      category: 'Pharmacy',
      unit: 'boxes',
    });
    expect(createdB.sku).toBe('MED001');
    expect(createdB.clinicId).toBe(clinicB.id);
  });

  it('migration safely normalizes SKUs, deletes unused duplicates, preserves stock-bearing duplicates, and enforces unique constraint', async () => {
    const { Client } = await import('pg' as string);
    const { readFile } = await import('node:fs/promises');
    const migrationSql = await readFile(
      'prisma/migrations/20261228120000_inventory_unique_sku/migration.sql',
      'utf8',
    );

    const client = new Client({ connectionString: process.env.BATCH1_DATABASE_URL });
    await client.connect();
    try {
      await client.query('DROP SCHEMA IF EXISTS sku_migration_rehearsal CASCADE');
      await client.query('CREATE SCHEMA sku_migration_rehearsal');
      await client.query('SET search_path TO sku_migration_rehearsal');
      await client.query(`
        CREATE TABLE "InventoryItem" (
          "id" TEXT PRIMARY KEY,
          "clinicId" TEXT NOT NULL,
          "sku" TEXT NOT NULL,
          "name" TEXT NOT NULL,
          "category" TEXT NOT NULL,
          "unit" TEXT NOT NULL,
          "totalStock" INTEGER NOT NULL DEFAULT 0,
          "reorderLevel" INTEGER NOT NULL DEFAULT 10,
          "costPerUnit" DOUBLE PRECISION NOT NULL DEFAULT 0,
          "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
          "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        CREATE INDEX "InventoryItem_clinicId_sku_idx" ON "InventoryItem"("clinicId", "sku");
        CREATE TABLE "InventoryBatch" (
          "id" TEXT PRIMARY KEY,
          "clinicId" TEXT NOT NULL,
          "itemId" TEXT NOT NULL
        );
        CREATE TABLE "InventoryMovement" (
          "id" TEXT PRIMARY KEY,
          "clinicId" TEXT NOT NULL,
          "itemId" TEXT NOT NULL
        );
      `);

      await client.query(`
        INSERT INTO "InventoryItem" ("id", "clinicId", "sku", "name", "category", "unit", "totalStock") VALUES
          ('item-winner', 'clinic-1', '  med 001  ', 'Paracetamol', 'Pharmacy', 'boxes', 50),
          ('item-empty-dup', 'clinic-1', 'med001', 'Paracetamol Copy', 'Pharmacy', 'boxes', 0),
          ('item-stock-dup', 'clinic-1', 'MED 001', 'Other Item Same SKU', 'Pharmacy', 'boxes', 20),
          ('item-clinic-2', 'clinic-2', '  med001 ', 'Clinic 2 Paracetamol', 'Pharmacy', 'boxes', 10);
        INSERT INTO "InventoryBatch" ("id", "clinicId", "itemId") VALUES
          ('b1', 'clinic-1', 'item-winner'),
          ('b2', 'clinic-1', 'item-stock-dup');
      `);

      await client.query(migrationSql);

      const remaining = (
        await client.query('SELECT "id", "clinicId", "sku", "totalStock" FROM "InventoryItem" ORDER BY "clinicId", "id"')
      ).rows;
      expect(remaining).toEqual([
        { id: 'item-stock-dup', clinicId: 'clinic-1', sku: 'MED001-DUP-1', totalStock: 20 },
        { id: 'item-winner', clinicId: 'clinic-1', sku: 'MED001', totalStock: 50 },
        { id: 'item-clinic-2', clinicId: 'clinic-2', sku: 'MED001', totalStock: 10 },
      ]);
    } finally {
      await client.query('SET search_path TO public');
      await client.query('DROP SCHEMA IF EXISTS sku_migration_rehearsal CASCADE');
      await client.end();
    }
  });

});
