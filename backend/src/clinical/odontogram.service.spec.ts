import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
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
  let clinics: any[];
  let consents: any[];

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
    clinics = [{ id: 'clinic-1', clinicalConfig: {} }, { id: 'clinic-2', clinicalConfig: {} }];
    consents = [];

    mockPrisma = {
      clinic: {
        findUnique: vi.fn(async ({ where }: any) => clinics.find((c) => c.id === where.id) || null),
      },
      patientConsent: {
        findFirst: vi.fn(async ({ where }: any) => {
          return (
            consents.find((c) => {
              if (c.clinicId !== where.clinicId || c.patientId !== where.patientId) return false;
              if (where.status?.in && !where.status.in.includes(c.status)) return false;
              if (where.revokedAt === null && c.revokedAt !== null) return false;
              if (where.cancelledAt === null && c.cancelledAt !== null) return false;
              if (where.evidenceHash?.not === null && !c.evidenceHash) return false;
              if (where.AND && !c.signatureData && !c.patientSignature && !c.guardianSignature) return false;
              if (where.OR) {
                const matchesOr = where.OR.some((clause: any) => {
                  if (clause.consentType?.equals) {
                    return (c.consentType || '').toLowerCase() === clause.consentType.equals.toLowerCase();
                  }
                  if (clause.procedureName?.equals) {
                    return (c.procedureName || '').toLowerCase() === clause.procedureName.equals.toLowerCase();
                  }
                  if (clause.consentText?.contains) {
                    return (c.consentText || '').toLowerCase().includes(clause.consentText.contains.toLowerCase());
                  }
                  return false;
                });
                if (!matchesOr) return false;
              }
              return true;
            }) || null
          );
        }),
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
      appointment: {
        findFirst: vi.fn(async ({ where }: any) => {
          const records = [
            { id: 'appt-1', clinicId: 'clinic-1', patientId: 'pat-a-uuid' },
            { id: 'appt-pat-b', clinicId: 'clinic-1', patientId: 'pat-b-uuid' },
            { id: 'appt-c2', clinicId: 'clinic-2', patientId: 'pat-other-clinic' },
          ];
          return records.find((r) => r.id === where.id && r.clinicId === where.clinicId && r.patientId === where.patientId) || null;
        }),
      },
      treatmentPlan: {
        findFirst: vi.fn(async ({ where }: any) => {
          const records = [
            { id: 'plan-1', clinicId: 'clinic-1', patientId: 'pat-a-uuid' },
            { id: 'plan-pat-b', clinicId: 'clinic-1', patientId: 'pat-b-uuid' },
            { id: 'plan-c2', clinicId: 'clinic-2', patientId: 'pat-other-clinic' },
          ];
          return records.find((r) => r.id === where.id && r.clinicId === where.clinicId && r.patientId === where.patientId) || null;
        }),
      },
      invoice: {
        findFirst: vi.fn(async ({ where }: any) => {
          const records = [
            { id: 'INV-1', clinicId: 'clinic-1', patientId: 'pat-a-uuid' },
            { id: 'INV-101', clinicId: 'clinic-1', patientId: 'pat-a-uuid' },
            { id: 'INV-102', clinicId: 'clinic-1', patientId: 'pat-a-uuid' },
            { id: 'INV-pat-b', clinicId: 'clinic-1', patientId: 'pat-b-uuid' },
            { id: 'INV-c2', clinicId: 'clinic-2', patientId: 'pat-other-clinic' },
          ];
          return records.find((r) => r.id === where.id && r.clinicId === where.clinicId && r.patientId === where.patientId) || null;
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

  describe('A05: Surgical consent enforcement on Odontogram treatment transitions', () => {
    it.each([
      ['Extraction', 'Surgical'],
      ['Implant Placement', 'Prosthetic'],
      ['Odontectomy', 'Surgical'],
      ['Apicoectomy', 'Endodontic'],
      ['Gingivectomy', 'Periodontal'],
    ])('blocks %s from entering IN_PROGRESS or COMPLETED without signed consent', async (procedureName, category) => {
      const trt = await service.addTreatment('clinic-1', 'PAT-A', {
        toothNumber: 46,
        surfaces: ['WHOLE'],
        procedureName,
        category,
        estimatedCost: 2500,
      });

      await expect(
        service.updateTreatment('clinic-1', 'PAT-A', trt.id, { treatmentStatus: 'IN_PROGRESS' }),
      ).rejects.toThrow(ForbiddenException);

      await expect(
        service.updateTreatment('clinic-1', 'PAT-A', trt.id, { treatmentStatus: 'COMPLETED' }),
      ).rejects.toThrow(ForbiddenException);
    });

    it('rejects revoked, cancelled, or foreign-patient/foreign-clinic consents', async () => {
      const trt = await service.addTreatment('clinic-1', 'PAT-A', {
        toothNumber: 46,
        surfaces: ['WHOLE'],
        procedureName: 'Tooth Extraction',
        category: 'Surgery',
        estimatedCost: 1200,
      });

      // Revoked consent
      consents.push({
        clinicId: 'clinic-1',
        patientId: 'pat-a-uuid',
        status: 'COMPLETED',
        revokedAt: new Date(),
        cancelledAt: null,
        procedureName: 'Tooth Extraction',
        evidenceHash: 'hash-1',
        patientSignature: 'sig-1',
      });
      await expect(
        service.updateTreatment('clinic-1', 'PAT-A', trt.id, { treatmentStatus: 'IN_PROGRESS' }),
      ).rejects.toThrow(ForbiddenException);

      // Cancelled consent
      consents.length = 0;
      consents.push({
        clinicId: 'clinic-1',
        patientId: 'pat-a-uuid',
        status: 'COMPLETED',
        revokedAt: null,
        cancelledAt: new Date(),
        procedureName: 'Tooth Extraction',
        evidenceHash: 'hash-1',
        patientSignature: 'sig-1',
      });
      await expect(
        service.updateTreatment('clinic-1', 'PAT-A', trt.id, { treatmentStatus: 'COMPLETED' }),
      ).rejects.toThrow(ForbiddenException);

      // Consent belonging to another patient or clinic
      consents.length = 0;
      consents.push(
        {
          clinicId: 'clinic-1',
          patientId: 'pat-b-uuid',
          status: 'COMPLETED',
          revokedAt: null,
          cancelledAt: null,
          procedureName: 'Tooth Extraction',
          evidenceHash: 'hash-2',
          patientSignature: 'sig-2',
        },
        {
          clinicId: 'clinic-2',
          patientId: 'pat-a-uuid',
          status: 'COMPLETED',
          revokedAt: null,
          cancelledAt: null,
          procedureName: 'Tooth Extraction',
          evidenceHash: 'hash-3',
          patientSignature: 'sig-3',
        },
      );
      await expect(
        service.updateTreatment('clinic-1', 'PAT-A', trt.id, { treatmentStatus: 'IN_PROGRESS' }),
      ).rejects.toThrow(ForbiddenException);
    });

    it('allows IN_PROGRESS and COMPLETED transitions when valid signed consent with evidence exists', async () => {
      const trt = await service.addTreatment('clinic-1', 'PAT-A', {
        toothNumber: 46,
        surfaces: ['WHOLE'],
        procedureName: 'Dental Implant',
        category: 'Surgery',
        estimatedCost: 25000,
      });

      consents.push({
        clinicId: 'clinic-1',
        patientId: 'pat-a-uuid',
        status: 'PATIENT_SIGNED',
        revokedAt: null,
        cancelledAt: null,
        procedureName: 'Dental Implant',
        evidenceHash: 'sha256-evidence',
        patientSignature: 'data:image/png;base64,sig',
      });

      const inProgress = await service.updateTreatment('clinic-1', 'PAT-A', trt.id, {
        treatmentStatus: 'IN_PROGRESS',
      });
      expect(inProgress.treatmentStatus).toBe('IN_PROGRESS');

      const completed = await service.updateTreatment('clinic-1', 'PAT-A', trt.id, {
        treatmentStatus: 'COMPLETED',
      });
      expect(completed.treatmentStatus).toBe('COMPLETED');
    });

    it('does not block non-surgical treatments and respects mandatoryConsentForSurgery: false', async () => {
      const filling = await service.addTreatment('clinic-1', 'PAT-A', {
        toothNumber: 36,
        surfaces: ['O'],
        procedureName: 'Composite Dental Restoration (Filling)',
        category: 'Restorative',
        estimatedCost: 1500,
      });
      const updatedFilling = await service.updateTreatment('clinic-1', 'PAT-A', filling.id, {
        treatmentStatus: 'IN_PROGRESS',
      });
      expect(updatedFilling.treatmentStatus).toBe('IN_PROGRESS');

      // Opt-out policy in clinic config
      clinics[0].clinicalConfig = { governancePolicies: { mandatoryConsentForSurgery: false } };
      const extraction = await service.addTreatment('clinic-1', 'PAT-A', {
        toothNumber: 48,
        surfaces: ['WHOLE'],
        procedureName: 'Surgical Extraction',
        category: 'Surgery',
        estimatedCost: 3000,
      });
      const completedExtraction = await service.updateTreatment('clinic-1', 'PAT-A', extraction.id, {
        treatmentStatus: 'COMPLETED',
      });
      expect(completedExtraction.treatmentStatus).toBe('COMPLETED');
    });
  });

  describe('A04 foreign reference & clinic/patient ownership validation', () => {
    it('rejects missing, foreign-clinic, and foreign-patient appointmentId in addCondition and updateCondition', async () => {
      for (const badAppt of ['appt-missing', 'appt-c2', 'appt-pat-b']) {
        await expect(
          service.addCondition('clinic-1', 'PAT-A', {
            toothNumber: 36,
            surfaces: ['O'],
            conditionCode: 'CARIES',
            appointmentId: badAppt,
          }),
        ).rejects.toThrow(NotFoundException);
      }

      const validCond = await service.addCondition('clinic-1', 'PAT-A', {
        toothNumber: 36,
        surfaces: ['O'],
        conditionCode: 'CARIES',
        appointmentId: 'appt-1',
      });
      expect(validCond.appointmentId).toBe('appt-1');

      for (const badAppt of ['appt-missing', 'appt-c2', 'appt-pat-b']) {
        await expect(
          service.updateCondition('clinic-1', 'PAT-A', validCond.id, {
            notes: 'Updated',
            appointmentId: badAppt,
          }),
        ).rejects.toThrow(NotFoundException);
      }

      const updatedCond = await service.updateCondition('clinic-1', 'PAT-A', validCond.id, {
        notes: 'Updated with valid appt',
        appointmentId: 'appt-1',
      });
      expect(updatedCond.notes).toBe('Updated with valid appt');
    });

    it('rejects missing, foreign-clinic, and foreign-patient references in addTreatment and updateTreatment', async () => {
      for (const badAppt of ['appt-missing', 'appt-c2', 'appt-pat-b']) {
        await expect(
          service.addTreatment('clinic-1', 'PAT-A', {
            toothNumber: 36,
            surfaces: ['O'],
            procedureName: 'Composite Dental Restoration (Filling)',
            appointmentId: badAppt,
          }),
        ).rejects.toThrow(NotFoundException);
      }

      for (const badPlan of ['plan-missing', 'plan-c2', 'plan-pat-b']) {
        await expect(
          service.addTreatment('clinic-1', 'PAT-A', {
            toothNumber: 36,
            surfaces: ['O'],
            procedureName: 'Composite Dental Restoration (Filling)',
            treatmentPlanId: badPlan,
          }),
        ).rejects.toThrow(NotFoundException);
      }

      const planned = await service.addTreatment('clinic-1', 'PAT-A', {
        toothNumber: 36,
        surfaces: ['O'],
        procedureName: 'Composite Dental Restoration (Filling)',
        appointmentId: 'appt-1',
        treatmentPlanId: 'plan-1',
      });
      expect(planned.appointmentId).toBe('appt-1');
      expect(planned.treatmentPlanId).toBe('plan-1');

      await service.updateTreatment('clinic-1', 'PAT-A', planned.id, {
        treatmentStatus: 'COMPLETED',
      });

      for (const badAppt of ['appt-missing', 'appt-c2', 'appt-pat-b']) {
        await expect(
          service.updateTreatment('clinic-1', 'PAT-A', planned.id, {
            appointmentId: badAppt,
          }),
        ).rejects.toThrow(NotFoundException);
      }

      for (const badInv of ['INV-missing', 'INV-c2', 'INV-pat-b']) {
        await expect(
          service.updateTreatment('clinic-1', 'PAT-A', planned.id, {
            invoiceId: badInv,
          }),
        ).rejects.toThrow(NotFoundException);
      }

      const linked = await service.updateTreatment('clinic-1', 'PAT-A', planned.id, {
        appointmentId: 'appt-1',
        invoiceId: 'INV-101',
      });
      expect(linked.appointmentId).toBe('appt-1');
      expect(linked.invoiceId).toBe('INV-101');
    });
  });
});
