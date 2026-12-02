import { describe, expect, it, vi } from 'vitest';
import { RetentionService } from './retention.service.js';

describe('RetentionService clinical activity tracking (A08)', () => {
  const basePatient = {
    id: 'pat-1',
    clinicId: 'clinic-1',
    dateOfBirth: new Date('1980-01-01T00:00:00Z'),
    createdAt: new Date('2010-01-01T00:00:00Z'),
    updatedAt: new Date('2012-01-01T00:00:00Z'),
    isActive: true,
    legalHold: false,
    clinic: { extendedSettings: { retentionAdult: '7', retentionMinor: '25' } },
    appointments: [],
    clinicalNotes: [],
    prescriptions: [],
    treatmentPlans: [],
    patientOdontograms: [],
    odontogramHistories: [],
    periodontalEntries: [],
    documents: [],
  };

  const makeService = (rows: any[]) => {
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const createAudit = vi.fn().mockResolvedValue({});
    const db: any = {
      patient: { findMany: vi.fn().mockResolvedValue(rows) },
      $transaction: vi.fn(async (cb: any) =>
        cb({
          patient: { updateMany },
          auditEvent: { create: createAudit },
        }),
      ),
    };
    const svc = new RetentionService(db, {} as any);
    return { svc, db, updateMany, createAudit };
  };

  it('retains patients with recent odontogram, periodontal, or document activity', async () => {
    const recent = new Date();
    recent.setUTCFullYear(recent.getUTCFullYear() - 2);

    for (const patch of [
      { patientOdontograms: [{ updatedAt: recent, lastExaminedAt: recent }] },
      { odontogramHistories: [{ changedAt: recent }] },
      { periodontalEntries: [{ recordedAt: recent }] },
      { documents: [{ updatedAt: recent, createdAt: recent }] },
    ]) {
      const { svc, updateMany } = makeService([{ ...basePatient, ...patch }]);
      await svc.runBatch();
      expect(updateMany).not.toHaveBeenCalled();
    }
  });

  it('archives inactive patients without legal hold when all clinical activity exceeds retention period', async () => {
    const stale = new Date('2015-01-01T00:00:00Z');
    const { svc, updateMany, createAudit } = makeService([
      {
        ...basePatient,
        appointments: [{ startTime: stale }],
        documents: [{ updatedAt: stale, createdAt: stale }],
      },
    ]);
    await svc.runBatch();
    expect(updateMany).toHaveBeenCalledTimes(1);
    expect(createAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ action: 'RETENTION_ARCHIVED' }),
      }),
    );
  });
});
