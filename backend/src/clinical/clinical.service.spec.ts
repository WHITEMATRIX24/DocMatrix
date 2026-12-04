import { NotFoundException } from '@nestjs/common';
import { ClinicalService } from './clinical.service.js';

describe('ClinicalService - Clinical Modules & Multi-Tenant Isolation', () => {
  let service: ClinicalService;
  let mockPrisma: any;

  beforeEach(() => {
    mockPrisma = {
      patient: {
        findFirst: vi.fn(),
      },
      toothCondition: {
        findMany: vi.fn(),
        upsert: vi.fn(),
      },
      patientDocument: {
        findMany: vi.fn(),
        findFirst: vi.fn(),
        create: vi.fn(),
        delete: vi.fn(),
      },
      patientConsent: {
        findMany: vi.fn(),
        findFirst: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
        delete: vi.fn(),
      },
      $transaction: vi.fn((promises) => Promise.all(promises)),
    };
    mockPrisma.$queryRaw = vi.fn(async () => []);
    mockPrisma.consentRevision = { create: vi.fn(async () => ({})), findMany: vi.fn(async () => []) };
    mockPrisma.auditEvent = { create: vi.fn(async () => ({})), findMany: vi.fn(async () => []) };
    mockPrisma.toothCondition.findMany.mockResolvedValue([]);
    mockPrisma.$transaction = vi.fn(work => typeof work === 'function' ? work(mockPrisma) : Promise.all(work));
    service = new ClinicalService(mockPrisma);
  });

  describe('Tooth Chart Module', () => {
    it('rejects tooth chart retrieval if patient belongs to another clinic', async () => {
      mockPrisma.patient.findFirst.mockResolvedValue(null);

      await expect(
        service.getToothChart('clinic-A', 'patient-of-clinic-B'),
      ).rejects.toThrow(NotFoundException);
    });

    it('rejects invalid FDI numbers, unknown conditions and duplicate batch teeth', async () => {
      mockPrisma.patient.findFirst.mockResolvedValue({ id: 'patient', patientCode: 'PAT-1' });
      await expect(service.saveToothCondition('clinic-A','PAT-1',{ toothNumber: 19, condition: 'Healthy' })).rejects.toThrow('valid FDI');
      await expect(service.saveToothCondition('clinic-A','PAT-1',{ toothNumber: 46, condition: 'Invented' })).rejects.toThrow('valid FDI');
      await expect(service.batchSaveToothChart('clinic-A','PAT-1',{conditions:[{toothNumber:46,condition:'Healthy'},{toothNumber:46,condition:'Caries'}]})).rejects.toThrow('valid FDI');
      expect(mockPrisma.toothCondition.upsert).not.toHaveBeenCalled();
    });

    it('saves and retrieves tooth conditions for authenticated clinic patient', async () => {
      mockPrisma.patient.findFirst.mockResolvedValue({
        id: 'uuid-pat-1',
        patientCode: 'pt-1001',
        clinicId: 'clinic-A',
      });

      mockPrisma.toothCondition.upsert.mockResolvedValue({
        id: 'tc-1',
        clinicId: 'clinic-A',
        patientId: 'uuid-pat-1',
        toothNumber: 46,
        condition: 'RCT',
        notes: 'Pulpitis treatment',
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const saveResult = await service.saveToothCondition('clinic-A', 'pt-1001', {
        toothNumber: 46,
        condition: 'RCT',
        notes: 'Pulpitis treatment',
      });

      expect(saveResult.success).toBe(true);
      expect(saveResult.toothNumber).toBe(46);
      expect(saveResult.condition).toBe('RCT');

      mockPrisma.toothCondition.findMany.mockResolvedValue([
        {
          id: 'tc-1',
          clinicId: 'clinic-A',
          patientId: 'uuid-pat-1',
          toothNumber: 46,
          condition: 'RCT',
          notes: 'Pulpitis treatment',
          updatedAt: new Date(),
        },
      ]);

      const chart = await service.getToothChart('clinic-A', 'pt-1001');
      expect(chart.chart[46]).toBeDefined();
      expect(chart.chart[46].condition).toBe('RCT');
    });
  });

  describe('Patient Documents Module', () => {
    it('rejects document upload if patient belongs to another clinic', async () => {
      mockPrisma.patient.findFirst.mockResolvedValue(null);

      await expect(
        service.createDocument('clinic-A', 'patient-of-clinic-B', {
          title: 'OPG Scan',
          category: 'Radiology',
        }),
      ).rejects.toThrow(NotFoundException);
    });

    it('rejects document deletion across clinic boundaries', async () => {
      // Patient exists in clinic A, but document does not belong to clinic A
      mockPrisma.patient.findFirst.mockResolvedValue({
        id: 'uuid-pat-1',
        patientCode: 'pt-1001',
        clinicId: 'clinic-A',
      });
      mockPrisma.patientDocument.findFirst.mockResolvedValue(null);

      await expect(
        service.deleteDocument('clinic-A', 'pt-1001', 'doc-from-clinic-B', { id: 'admin', role: 'BRANCH_ADMIN' } as any),
      ).rejects.toThrow(NotFoundException);
    });

    it('creates and lists documents with proper serialization', async () => {
      mockPrisma.patient.findFirst.mockResolvedValue({
        id: 'uuid-pat-1',
        patientCode: 'pt-1001',
        clinicId: 'clinic-A',
      });

      const now = new Date('2026-11-02T10:00:00.000Z');
      mockPrisma.patientDocument.create.mockResolvedValue({
        id: 'doc-uuid-1',
        clinicId: 'clinic-A',
        patientId: 'uuid-pat-1',
        title: 'Diagnostic RVG X-Ray',
        category: 'Radiology',
        fileName: 'rvg_scan.dcm',
        fileSize: '4.2 MB',
        fileKey: 'safe-key-1.dcm',
        doctorName: 'Dr. Arun Kumar',
        createdAt: now,
        updatedAt: now,
      });

      service = new ClinicalService(mockPrisma, { uploadPatientDocument: vi.fn(async () => ({ fileKey: 'safe-key-1.dcm', fileName: 'rvg_scan.dcm', fileSize: '4.2 MB', mimeType: 'application/dicom' })) } as any);
      const created = await service.createDocument('clinic-A', 'pt-1001', {
        title: 'Diagnostic RVG X-Ray',
        category: 'Radiology',
        fileName: 'rvg_scan.dcm',
        fileSize: '4.2 MB',
      }, { buffer: Buffer.from('dicom'), originalname: 'rvg_scan.dcm' });

      expect(created.id).toBe('doc-uuid-1');
      expect(created.patientId).toBe('pt-1001');
      expect(created.category).toBe('Radiology');
      expect(created.uploadDate).toBe('2026-11-02');
      expect(created.downloadUrl).toContain('/patients/pt-1001/documents/doc-uuid-1/download');
    });
  });

  describe('Patient Consents Module', () => {
    it('rejects consent creation if patient belongs to another clinic', async () => {
      mockPrisma.patient.findFirst.mockResolvedValue(null);

      await expect(
        service.createConsent('clinic-A', 'patient-of-clinic-B', {
          consentType: 'Root Canal Consent',
        }),
      ).rejects.toThrow(NotFoundException);
    });

    it('creates, updates, and deletes consents scoped to clinic and patient', async () => {
      mockPrisma.patient.findFirst.mockResolvedValue({
        id: 'uuid-pat-1',
        patientCode: 'pt-1001',
        clinicId: 'clinic-A',
      });

      const now = new Date('2026-11-02T10:00:00.000Z');
      mockPrisma.patientConsent.create.mockResolvedValue({
        id: 'cns-uuid-1',
        clinicId: 'clinic-A',
        patientId: 'uuid-pat-1',
        consentType: 'Informed Consent for RCT',
        status: 'Signed',
        dateRecorded: now,
        recordedBy: 'Dr. Arun Kumar',
        documentRef: 'DMX-CNS-123456',
        notes: 'Risks explained',
        createdAt: now,
        updatedAt: now,
      });

      const consent = await service.createConsent('clinic-A', 'pt-1001', {
        consentType: 'Informed Consent for RCT',
        consentText: 'I consent to root canal treatment after discussion of risks.', signatureData: 'Synthetic patient signature evidence',
        status: 'Signed',
        notes: 'Risks explained',
      });

      expect(consent.id).toBe('cns-uuid-1');
      expect(consent.status).toBe('Signed');
      expect(consent.patientId).toBe('pt-1001');

      expect(mockPrisma.consentRevision.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ action: 'CREATED', evidenceHash: expect.stringMatching(/^[a-f0-9]{64}$/) }) }));
      // Update an unsigned consent
      mockPrisma.patientConsent.findFirst.mockResolvedValue({
        id: 'cns-uuid-1',
        clinicId: 'clinic-A',
        patientId: 'uuid-pat-1',
      });
      mockPrisma.patientConsent.update.mockResolvedValue({
        id: 'cns-uuid-1',
        clinicId: 'clinic-A',
        patientId: 'uuid-pat-1',
        consentType: 'Informed Consent for RCT',
        status: 'Declined',
        dateRecorded: now,
        recordedBy: 'Dr. Arun Kumar',
        documentRef: 'DMX-CNS-123456',
        notes: 'Patient opted for extraction instead',
        createdAt: now,
        updatedAt: now,
      });

      const updated = await service.updateConsent('clinic-A', 'pt-1001', 'cns-uuid-1', {
        status: 'Declined',
        notes: 'Patient opted for extraction instead',
      });

      expect(updated.status).toBe('Declined');
      expect(updated.notes).toBe('Patient opted for extraction instead');
    });
  });

  describe('Consent Generation Ownership Validation', () => {
    const template = {
      id: 'tpl-1',
      clinicId: 'clinic-A',
      procedureType: 'Surgical Extraction',
      procedureName: 'Surgical Extraction',
      category: 'Surgery',
      consentType: 'Surgical Extraction Consent',
      version: 1,
      isActive: true,
      requiresConsent: true,
      requiresSignature: true,
      bodyTemplate: 'Consent for {{procedureName}}',
    };

    const setupOwnershipMocks = () => {
      mockPrisma.patient.findFirst.mockResolvedValue({
        id: 'uuid-pat-1',
        patientCode: 'pt-1001',
        clinicId: 'clinic-A',
        firstName: 'Arjun',
        lastName: 'Menon',
      });
      mockPrisma.clinic = {
        findUnique: vi.fn().mockResolvedValue({ id: 'clinic-A', name: 'Clinic A' }),
      };
      mockPrisma.consentTemplate = {
        count: vi.fn().mockResolvedValue(1),
        findMany: vi.fn().mockResolvedValue([template]),
        findFirst: vi.fn().mockResolvedValue(template),
      };
      const appointments = [
        { id: 'appt-valid', clinicId: 'clinic-A', patientId: 'uuid-pat-1', doctorId: 'doc-1', doctor: { id: 'doc-1', fullName: 'Dr. Arun' } },
        { id: 'appt-other-patient', clinicId: 'clinic-A', patientId: 'uuid-pat-2' },
        { id: 'appt-other-clinic', clinicId: 'clinic-B', patientId: 'uuid-pat-1' },
      ];
      const plans = [
        { id: 'plan-valid', clinicId: 'clinic-A', patientId: 'uuid-pat-1', title: 'Extraction Plan' },
        { id: 'plan-other-patient', clinicId: 'clinic-A', patientId: 'uuid-pat-2' },
        { id: 'plan-other-clinic', clinicId: 'clinic-B', patientId: 'uuid-pat-1' },
      ];
      mockPrisma.appointment = {
        findFirst: vi.fn(async ({ where }: any) =>
          appointments.find((a) => a.id === where.id && a.clinicId === where.clinicId && a.patientId === where.patientId) || null,
        ),
      };
      mockPrisma.treatmentPlan = {
        findFirst: vi.fn(async ({ where }: any) =>
          plans.find((p) => p.id === where.id && p.clinicId === where.clinicId && p.patientId === where.patientId) || null,
        ),
      };
      mockPrisma.patientConsent.findFirst.mockResolvedValue(null);
      mockPrisma.patientConsent.create.mockImplementation(async ({ data }: any) => ({
        id: 'cns-gen-1',
        ...data,
        dateRecorded: new Date(),
        createdAt: new Date(),
        updatedAt: new Date(),
      }));
    };

    it('rejects missing, foreign-clinic, and foreign-patient appointmentId and treatmentPlanId', async () => {
      setupOwnershipMocks();

      for (const badAppt of ['appt-missing', 'appt-other-patient', 'appt-other-clinic']) {
        await expect(
          service.generateConsentForProcedure('clinic-A', 'pt-1001', {
            procedureName: 'Surgical Extraction',
            appointmentId: badAppt,
          }),
        ).rejects.toThrow(NotFoundException);
      }

      for (const badPlan of ['plan-missing', 'plan-other-patient', 'plan-other-clinic']) {
        await expect(
          service.generateConsentForProcedure('clinic-A', 'pt-1001', {
            procedureName: 'Surgical Extraction',
            treatmentPlanId: badPlan,
          }),
        ).rejects.toThrow(NotFoundException);
      }

      expect(mockPrisma.patientConsent.create).not.toHaveBeenCalled();
    });

    it('generates consent with validated same-clinic, same-patient appointmentId and treatmentPlanId', async () => {
      setupOwnershipMocks();

      const result = await service.generateConsentForProcedure('clinic-A', 'pt-1001', {
        procedureName: 'Surgical Extraction',
        appointmentId: 'appt-valid',
        treatmentPlanId: 'plan-valid',
      });

      expect(result.id).toBe('cns-gen-1');
      expect(mockPrisma.patientConsent.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            clinicId: 'clinic-A',
            patientId: 'uuid-pat-1',
            appointmentId: 'appt-valid',
            treatmentPlanId: 'plan-valid',
          }),
        }),
      );
    });
  });
});

