import 'reflect-metadata';
import { BadRequestException, ForbiddenException, NotFoundException, ValidationPipe } from '@nestjs/common';
import {
  AddOdontogramTreatmentDto,
  SavePeriodontalEntryDto,
  UpdateOdontogramTreatmentDto,
} from './dto/odontogram.dto.js';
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
  let consents: any[];
  let clinicGovernancePolicies: any;

  const patients = [
    { id: 'pat-a-uuid', clinicId: 'clinic-1', patientCode: 'PAT-A', firstName: 'Aarav', lastName: 'Menon' },
    { id: 'pat-b-uuid', clinicId: 'clinic-1', patientCode: 'PAT-B', firstName: 'Meera', lastName: 'Nair' },
    { id: 'pat-other-clinic', clinicId: 'clinic-2', patientCode: 'PAT-A', firstName: 'Other', lastName: 'Clinic' },
  ];

  const appointments = [
    { id: 'appt-1', clinicId: 'clinic-1', patientId: 'pat-a-uuid' },
    { id: 'appt-pat-b', clinicId: 'clinic-1', patientId: 'pat-b-uuid' },
    { id: 'appt-other-clinic', clinicId: 'clinic-2', patientId: 'pat-other-clinic' },
  ];

  const invoices = [
    { id: 'INV-1', invoiceNumber: 'INV-1', clinicId: 'clinic-1', patientId: 'pat-a-uuid', status: 'ISSUED' },
    { id: 'INV-101', invoiceNumber: 'INV-101', clinicId: 'clinic-1', patientId: 'pat-a-uuid', status: 'ISSUED' },
    { id: 'INV-102', invoiceNumber: 'INV-102', clinicId: 'clinic-1', patientId: 'pat-a-uuid', status: 'ISSUED' },
    { id: 'INV-PAT-B', invoiceNumber: 'INV-PAT-B', clinicId: 'clinic-1', patientId: 'pat-b-uuid', status: 'ISSUED' },
    { id: 'INV-VOID', invoiceNumber: 'INV-VOID', clinicId: 'clinic-1', patientId: 'pat-a-uuid', status: 'VOID' },
  ];

  const treatmentPlans = [
    { id: 'plan-a', clinicId: 'clinic-1', patientId: 'pat-a-uuid' },
    { id: 'plan-pat-b', clinicId: 'clinic-1', patientId: 'pat-b-uuid' },
  ];

  beforeEach(() => {
    odontograms = [];
    conditions = [];
    treatments = [];
    histories = [];
    periodontals = [];
    consents = [];
    clinicGovernancePolicies = {};

    mockPrisma = {
      clinic: {
        findUnique: vi.fn(async () => ({ clinicalConfig: { governancePolicies: clinicGovernancePolicies } })),
      },
      appointment: {
        findFirst: vi.fn(async ({ where }: any) =>
          appointments.find((a) => a.id === where.id && a.clinicId === where.clinicId && a.patientId === where.patientId) || null,
        ),
      },
      treatmentPlan: {
        findFirst: vi.fn(async ({ where }: any) =>
          treatmentPlans.find((tp) => tp.id === where.id && tp.clinicId === where.clinicId && tp.patientId === where.patientId) || null,
        ),
      },
      invoice: {
        findFirst: vi.fn(async ({ where }: any) =>
          invoices.find(
            (inv) =>
              inv.clinicId === where.clinicId &&
              inv.patientId === where.patientId &&
              inv.status !== 'VOID' &&
              where.OR?.some((o: any) => (o.id && inv.id === o.id) || (o.invoiceNumber && inv.invoiceNumber === o.invoiceNumber)),
          ) || null,
        ),
      },
      patientConsent: {
        findFirst: vi.fn(async ({ where }: any) =>
          consents.find(
            (c) =>
              c.clinicId === where.clinicId &&
              c.patientId === where.patientId &&
              ['Signed', 'PATIENT_SIGNED', 'DENTIST_VERIFIED', 'COMPLETED'].includes(c.status) &&
              !c.revokedAt &&
              !c.cancelledAt &&
              Boolean(c.evidenceHash) &&
              Boolean(c.signatureData || c.patientSignature || c.guardianSignature),
          ) || null,
        ),
      },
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

  it('A04: rejects cross-patient, cross-clinic, and void linked appointment/plan/invoice IDs', async () => {
    await expect(
      service.addTreatment('clinic-1', 'PAT-A', {
        toothNumber: 36,
        procedureName: 'Filling',
        appointmentId: 'appt-pat-b',
      }),
    ).rejects.toThrow(NotFoundException);

    await expect(
      service.addTreatment('clinic-1', 'PAT-A', {
        toothNumber: 36,
        procedureName: 'Filling',
        treatmentPlanId: 'plan-pat-b',
      }),
    ).rejects.toThrow(NotFoundException);

    const trt = await service.addTreatment('clinic-1', 'PAT-A', {
      toothNumber: 36,
      procedureName: 'Composite Dental Restoration (Filling)',
      appointmentId: 'appt-1',
    });
    await service.updateTreatment('clinic-1', 'PAT-A', trt.id, { treatmentStatus: 'COMPLETED' });

    await expect(
      service.updateTreatment('clinic-1', 'PAT-A', trt.id, { invoiceId: 'INV-PAT-B' }),
    ).rejects.toThrow(NotFoundException);
    await expect(
      service.updateTreatment('clinic-1', 'PAT-A', trt.id, { invoiceId: 'INV-VOID' }),
    ).rejects.toThrow(NotFoundException);
    await expect(
      service.updateTreatment('clinic-1', 'PAT-A', trt.id, { appointmentId: 'appt-other-clinic' }),
    ).rejects.toThrow(NotFoundException);
  });

  it('A05: enforces surgeryConsentPolicy on surgical tooth treatment transitions', async () => {
    const extraction = await service.addTreatment('clinic-1', 'PAT-A', {
      toothNumber: 48,
      procedureName: 'Surgical Wisdom Tooth Extraction',
      category: 'Oral Surgery',
    });

    await expect(
      service.updateTreatment('clinic-1', 'PAT-A', extraction.id, { treatmentStatus: 'IN_PROGRESS' }),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      service.updateTreatment('clinic-1', 'PAT-A', extraction.id, { treatmentStatus: 'COMPLETED' }),
    ).rejects.toThrow(ForbiddenException);

    consents.push({
      id: 'con-surg-1',
      clinicId: 'clinic-1',
      patientId: 'pat-a-uuid',
      procedureName: 'Surgical Wisdom Tooth Extraction',
      consentType: 'Surgical Wisdom Tooth Extraction',
      status: 'COMPLETED',
      evidenceHash: 'sha256-proof',
      patientSignature: 'sig-data',
      revokedAt: null,
      cancelledAt: null,
    });

    const completed = await service.updateTreatment('clinic-1', 'PAT-A', extraction.id, {
      treatmentStatus: 'COMPLETED',
    });
    expect(completed.treatmentStatus).toBe('COMPLETED');
  });

  it('A15: avoids duplicate active COMPLETED conditions across completed treatment transitions', async () => {
    const t1 = await service.addTreatment('clinic-1', 'PAT-A', {
      toothNumber: 26,
      surfaces: ['O'],
      procedureName: 'Composite Dental Restoration (Filling)',
    });
    await service.updateTreatment('clinic-1', 'PAT-A', t1.id, { treatmentStatus: 'COMPLETED' });

    const t2 = await service.addTreatment('clinic-1', 'PAT-A', {
      toothNumber: 26,
      surfaces: ['O'],
      procedureName: 'Composite Filling Polish & Finalization',
    });
    await service.updateTreatment('clinic-1', 'PAT-A', t2.id, {
      treatmentStatus: 'COMPLETED',
      resultingConditionCode: 'FILLING',
    });

    const details = await service.getToothDetails('clinic-1', 'PAT-A', 26);
    const completedFillings = details.conditions.filter(
      (c: any) => c.conditionCode === 'FILLING' && c.clinicalState === 'COMPLETED' && c.status === 'ACTIVE',
    );
    expect(completedFillings).toHaveLength(1);
  });

  it('A17: enforces strict ISO dates and numeric site-specific periodontal DTO validation', async () => {
    const pipe = new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true });

    await expect(
      pipe.transform(
        { toothNumber: 36, procedureName: 'Crown', plannedDate: 'not-a-date' },
        { type: 'body', metatype: AddOdontogramTreatmentDto },
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      pipe.transform(
        { completedDate: '31/12/2026' },
        { type: 'body', metatype: UpdateOdontogramTreatmentDto },
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      pipe.transform(
        { toothNumber: 36, pocketDepths: { evilKey: 3 } },
        { type: 'body', metatype: SavePeriodontalEntryDto },
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      pipe.transform(
        { toothNumber: 36, pocketDepths: { mb: 25 } },
        { type: 'body', metatype: SavePeriodontalEntryDto },
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      pipe.transform(
        { toothNumber: 36, gingivalMargins: { mb: -20 } },
        { type: 'body', metatype: SavePeriodontalEntryDto },
      ),
    ).rejects.toThrow(BadRequestException);

    const valid = await pipe.transform(
      {
        toothNumber: 36,
        pocketDepths: { mb: 3, b: 2, db: 4, ml: 3, l: 2, dl: 3 },
        gingivalMargins: { mb: -1, b: 0, db: 1 },
        cal: { mb: 4, b: 2, db: 5 },
      },
      { type: 'body', metatype: SavePeriodontalEntryDto },
    );
    expect(valid.pocketDepths.mb).toBe(3);

    // Additional Task 2C invalid periodontal DTO checks
    for (const badBody of [
      { toothNumber: 36 },
      { toothNumber: 36, pocketDepths: {} },
      { toothNumber: 36, pocketDepths: { mb: -1 } },
      { toothNumber: 36, pocketDepths: { mb: 'abc' } },
      { toothNumber: 36, pocketDepths: { mb: 3 }, gingivalMargins: { mb: 18 } },
      { toothNumber: 36, pocketDepths: { mb: 3 }, mobility: 4 },
      { toothNumber: 36, pocketDepths: { mb: 3 }, recession: -2 },
      { toothNumber: -36, pocketDepths: { mb: 3 } },
    ]) {
      await expect(
        pipe.transform(badBody, { type: 'body', metatype: SavePeriodontalEntryDto }),
      ).rejects.toThrow(BadRequestException);
    }
  });

  it('Task 2C: reuses existing active COMPLETED condition when updating a planned condition to COMPLETED', async () => {
    const existingCompleted = await service.addCondition('clinic-1', 'PAT-A', {
      toothNumber: 16,
      conditionCode: 'FILLING',
      surfaces: ['M', 'O'],
      clinicalState: 'COMPLETED',
      notes: 'Original completed',
    });
    const plannedSibling = await service.addCondition('clinic-1', 'PAT-A', {
      toothNumber: 16,
      conditionCode: 'FILLING',
      surfaces: ['O', 'M'],
      clinicalState: 'PLANNED',
    });

    const merged = await service.updateCondition('clinic-1', 'PAT-A', plannedSibling.id, {
      clinicalState: 'COMPLETED',
      notes: 'Merged completion',
    });
    expect(merged.id).toBe(existingCompleted.id);
    expect(merged.notes).toBe('Merged completion');

    const details = await service.getToothDetails('clinic-1', 'PAT-A', 16);
    const activeCompleted = details.conditions.filter(
      (c: any) => c.conditionCode === 'FILLING' && c.clinicalState === 'COMPLETED' && c.status === 'ACTIVE',
    );
    expect(activeCompleted).toHaveLength(1);
  });
});
