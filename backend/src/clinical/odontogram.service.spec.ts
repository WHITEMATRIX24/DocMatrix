import { BadRequestException, NotFoundException } from '@nestjs/common';
import { OdontogramService } from './odontogram.service.js';
import {
  ALL_FDI_TEETH,
  DENTAL_CONDITION_CATALOG,
  PERMANENT_FDI_TEETH,
  PRIMARY_FDI_TEETH,
  getValidSurfacesForTooth,
} from './odontogram.catalog.js';

describe('Patient-Specific Dental Tooth Chart (OdontogramService)', () => {
  let service: OdontogramService;
  let mockPrisma: any;
  let odontograms: any[];
  let conditions: any[];
  let treatments: any[];
  let histories: any[];
  let periodontals: any[];

  const patients = [
    { id: 'pat-a-uuid', clinicId: 'clinic-1', patientCode: 'PAT-A', firstName: 'Aarav', lastName: 'Menon' },
    { id: 'pat-b-uuid', clinicId: 'clinic-1', patientCode: 'PAT-B', firstName: 'Meera', lastName: 'Nair' },
    { id: 'pat-other-clinic', clinicId: 'clinic-2', patientCode: 'PAT-A', firstName: 'Other', lastName: 'Clinic' },
  ];

  beforeEach(() => {
    odontograms = [];
    conditions = [];
    treatments = [];
    histories = [];
    periodontals = [];

    mockPrisma = {
      appointment: {
        findFirst: vi.fn(async ({ where }: any) => where.id === 'appt-1' && where.clinicId === 'clinic-1' && where.patientId === 'pat-a-uuid' ? { id: where.id } : null),
      },
      invoice: {
        findFirst: vi.fn(async ({ where }: any) => ['INV-101', 'INV-102'].includes(where.id) && where.clinicId === 'clinic-1' && where.patientId === 'pat-a-uuid' ? { id: where.id } : null),
      },
      treatmentPlan: { findFirst: vi.fn(async () => null) },
      patient: {
        findFirst: vi.fn(async ({ where }: any) => {
          return (
            patients.find(
              (p) =>
                p.clinicId === where.clinicId &&
                where.OR?.some((cond: any) => (cond.id && p.id === cond.id) || (cond.patientCode && p.patientCode === cond.patientCode)),
            ) || null
          );
        }),
      },
      patientOdontogram: {
        findUnique: vi.fn(async ({ where }: any) => {
          const key = where.clinicId_patientId;
          const found = odontograms.find((o) => o.clinicId === key.clinicId && o.patientId === key.patientId);
          if (!found) return null;
          return {
            ...found,
            conditions: conditions.filter((c) => c.odontogramId === found.id),
            treatments: treatments.filter((t) => t.odontogramId === found.id),
            histories: histories.filter((h) => h.odontogramId === found.id),
            periodontal: periodontals.filter((p) => p.odontogramId === found.id),
          };
        }),
        create: vi.fn(async ({ data }: any) => {
          const rec = {
            id: `odo-${odontograms.length + 1}`,
            ...data,
            lastExaminedAt: data.lastExaminedAt || null,
            notes: data.notes || null,
            createdAt: new Date(),
            updatedAt: new Date(),
          };
          odontograms.push(rec);
          return rec;
        }),
        update: vi.fn(async ({ where, data }: any) => {
          const idx = odontograms.findIndex((o) => o.id === where.id);
          odontograms[idx] = { ...odontograms[idx], ...data, updatedAt: new Date() };
          return odontograms[idx];
        }),
      },
      odontogramCondition: {
        findMany: vi.fn(async ({ where }: any) =>
          conditions.filter(
            (c) =>
              c.clinicId === where.clinicId &&
              (!where.odontogramId || c.odontogramId === where.odontogramId) &&
              (!where.toothNumber || c.toothNumber === where.toothNumber),
          ),
        ),
        findFirst: vi.fn(async ({ where }: any) =>
          conditions.find((c) => c.id === where.id && c.clinicId === where.clinicId && c.patientId === where.patientId) || null,
        ),
        create: vi.fn(async ({ data }: any) => {
          const rec = {
            id: `cond-${conditions.length + 1}`,
            ...data,
            diagnosedAt: data.diagnosedAt || new Date(),
            createdAt: new Date(),
            updatedAt: new Date(),
          };
          conditions.push(rec);
          return rec;
        }),
        update: vi.fn(async ({ where, data }: any) => {
          const idx = conditions.findIndex((c) => c.id === where.id);
          conditions[idx] = { ...conditions[idx], ...data, updatedAt: new Date() };
          return conditions[idx];
        }),
      },
      odontogramTreatment: {
        findMany: vi.fn(async ({ where }: any) =>
          treatments.filter(
            (t) =>
              t.clinicId === where.clinicId &&
              (!where.patientId || t.patientId === where.patientId) &&
              (!where.odontogramId || t.odontogramId === where.odontogramId) &&
              (!where.toothNumber || t.toothNumber === where.toothNumber),
          ),
        ),
        findFirst: vi.fn(async ({ where }: any) =>
          treatments.find((t) => t.id === where.id && t.clinicId === where.clinicId && t.patientId === where.patientId) || null,
        ),
        create: vi.fn(async ({ data }: any) => {
          const rec = {
            id: `trt-${treatments.length + 1}`,
            ...data,
            createdAt: new Date(),
            updatedAt: new Date(),
          };
          treatments.push(rec);
          return rec;
        }),
        update: vi.fn(async ({ where, data }: any) => {
          const idx = treatments.findIndex((t) => t.id === where.id);
          treatments[idx] = { ...treatments[idx], ...data, updatedAt: new Date() };
          return treatments[idx];
        }),
      },
      odontogramHistory: {
        findMany: vi.fn(async ({ where }: any) =>
          histories.filter(
            (h) =>
              h.clinicId === where.clinicId &&
              (!where.patientId || h.patientId === where.patientId) &&
              (!where.toothNumber || h.toothNumber === where.toothNumber),
          ),
        ),
        create: vi.fn(async ({ data }: any) => {
          const rec = { id: `hist-${histories.length + 1}`, ...data, changedAt: new Date() };
          histories.push(rec);
          return rec;
        }),
      },
      periodontalEntry: {
        findMany: vi.fn(async ({ where }: any) =>
          periodontals.filter((p) => p.clinicId === where.clinicId && p.odontogramId === where.odontogramId),
        ),
        create: vi.fn(async ({ data }: any) => {
          const rec = { id: `perio-${periodontals.length + 1}`, ...data, recordedAt: new Date() };
          periodontals.push(rec);
          return rec;
        }),
      },
      $queryRaw: vi.fn(async () => []),
      $transaction: vi.fn(async (work: any) => work(mockPrisma)),
    };

    service = new OdontogramService(mockPrisma);
  });

  it('defines 32 permanent FDI teeth, 20 primary FDI teeth, 23 conditions, and distinct anterior/posterior surfaces', () => {
    expect(PERMANENT_FDI_TEETH).toHaveLength(32);
    expect(PRIMARY_FDI_TEETH).toHaveLength(20);
    expect(ALL_FDI_TEETH).toHaveLength(52);
    expect(DENTAL_CONDITION_CATALOG.length).toBeGreaterThanOrEqual(23);
    expect(getValidSurfacesForTooth(36)).toContain('O');
    expect(getValidSurfacesForTooth(36)).not.toContain('I');
    expect(getValidSurfacesForTooth(11)).toContain('I');
    expect(getValidSurfacesForTooth(11)).not.toContain('O');
  });

  it('maintains strict patient isolation and tenant isolation', async () => {
    await service.addCondition(
      'clinic-1',
      'PAT-A',
      { toothNumber: 36, conditionCode: 'CARIES', surfaces: ['O'], notes: 'Occlusal pit caries' },
      { id: 'doc-1', fullName: 'Dr. Arun' } as any,
    );

    const chartA = await service.getOdontogram('clinic-1', 'PAT-A');
    const chartB = await service.getOdontogram('clinic-1', 'PAT-B');

    expect(chartA.conditions).toHaveLength(1);
    expect(chartA.conditions[0].toothNumber).toBe(36);
    expect(chartA.conditions[0].surfaces).toEqual(['O']);
    expect(chartB.isEmpty).toBe(true);
    expect(chartB.conditions).toHaveLength(0);

    // Cross-tenant isolation
    await expect(service.getOdontogram('clinic-3', 'PAT-A')).rejects.toThrow(NotFoundException);
  });

  it('validates surface codes per tooth type and supports multiple conditions on one tooth', async () => {
    // Posterior tooth 36 rejects incisal 'I'
    await expect(
      service.addCondition('clinic-1', 'PAT-A', { toothNumber: 36, conditionCode: 'CARIES', surfaces: ['I'] }),
    ).rejects.toThrow(BadRequestException);

    // Anterior tooth 11 accepts 'I' and 'F'
    const c1 = await service.addCondition('clinic-1', 'PAT-A', {
      toothNumber: 11,
      conditionCode: 'FRACTURED',
      surfaces: ['I'],
    });
    const c2 = await service.addCondition('clinic-1', 'PAT-A', {
      toothNumber: 11,
      conditionCode: 'FILLING',
      surfaces: ['M', 'F'],
    });

    const tooth = await service.getToothDetails('clinic-1', 'PAT-A', 11);
    expect(tooth.conditions).toHaveLength(2);
    expect(c1.id).not.toBe(c2.id);
  });

  it('keeps planned treatments separate from completed procedures, preserves original diagnosis on completion, and prevents duplicate billing', async () => {
    await service.addCondition('clinic-1', 'PAT-A', {
      toothNumber: 36,
      conditionCode: 'CARIES',
      surfaces: ['O'],
      clinicalState: 'EXISTING',
    });

    const planned = await service.addTreatment(
      'clinic-1',
      'PAT-A',
      {
        toothNumber: 36,
        surfaces: ['O'],
        procedureName: 'Composite Dental Restoration (Filling)',
        estimatedCost: 1500,
        appointmentId: 'appt-1',
      },
      { id: 'doc-1', fullName: 'Dr. Arun' } as any,
    );
    expect(planned.treatmentStatus).toBe('PLANNED');

    // Cannot bill a planned treatment
    await expect(
      service.updateTreatment('clinic-1', 'PAT-A', planned.id, { invoiceId: 'INV-1' }),
    ).rejects.toThrow(BadRequestException);

    // Explicitly complete treatment
    const completed = await service.updateTreatment(
      'clinic-1',
      'PAT-A',
      planned.id,
      { treatmentStatus: 'COMPLETED' },
      { id: 'doc-1', fullName: 'Dr. Arun' } as any,
    );
    expect(completed.treatmentStatus).toBe('COMPLETED');
    expect(completed.completedDate).toBeTruthy();

    // Original caries diagnosis is preserved AND completed restoration added to chart
    const tooth36 = await service.getToothDetails('clinic-1', 'PAT-A', 36);
    expect(tooth36.conditions.some((c: any) => c.conditionCode === 'CARIES')).toBe(true);
    expect(tooth36.conditions.some((c: any) => c.conditionCode === 'FILLING' && c.clinicalState === 'COMPLETED')).toBe(true);

    // Completed treatment cannot be silently cancelled
    await expect(
      service.updateTreatment('clinic-1', 'PAT-A', planned.id, { treatmentStatus: 'CANCELLED' }),
    ).rejects.toThrow(BadRequestException);

    // Link invoice once; reject duplicate billing with another invoice
    const billed = await service.updateTreatment('clinic-1', 'PAT-A', planned.id, { invoiceId: 'INV-101' });
    expect(billed.invoiceId).toBe('INV-101');
    await expect(
      service.updateTreatment('clinic-1', 'PAT-A', planned.id, { invoiceId: 'INV-102' }),
    ).rejects.toThrow(BadRequestException);

    // Audit history persisted
    const hist = await service.getHistory('clinic-1', 'PAT-A', 36);
    expect(hist.length).toBeGreaterThanOrEqual(4);
  });

  it('stores periodontal measurements separately from tooth surface conditions', async () => {
    const perio = await service.savePeriodontalEntry(
      'clinic-1',
      'PAT-A',
      {
        toothNumber: 36,
        pocketDepths: { mb: 4, b: 3, db: 5, ml: 3, l: 3, dl: 4 },
        bleedingOnProbing: true,
        mobility: 1,
        furcation: 1,
        plaque: true,
        calculus: false,
      },
      { id: 'doc-1', fullName: 'Dr. Arun' } as any,
    );
    expect(perio.bleedingOnProbing).toBe(true);
    const chart = await service.getOdontogram('clinic-1', 'PAT-A');
    expect(chart.periodontal).toHaveLength(1);
    expect(chart.conditions).toHaveLength(0);
  });
});
