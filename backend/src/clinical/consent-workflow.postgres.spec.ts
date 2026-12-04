import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { ClinicalService } from './clinical.service.js';
import type { AuthenticatedUser } from '../common/decorators/current-user.decorator.js';

const url = process.env.BATCH1_DATABASE_URL;
if (url) {
  const target = new URL(url);
  if (target.hostname !== '127.0.0.1' || target.port !== '55440'
    || target.username !== 'batch_security' || target.searchParams.get('schema') !== 'batch1_security') {
    throw new Error('Consent integration tests require the disposable local database.');
  }
}

describe.skipIf(!url)('Consent workflow on a migration-created PostgreSQL database', () => {
  let db: PrismaClient;
  let service: ClinicalService;
  let clinic: { id: string };
  let patient: { id: string; patientCode: string };
  let actor: AuthenticatedUser;
  let appointment: { id: string };

  beforeAll(async () => {
    db = new PrismaClient({ datasources: { db: { url } } });
    service = new ClinicalService(db as any);
    clinic = await db.clinic.create({ data: {
      name: 'Synthetic consent migration clinic', slug: randomUUID(), email: 'consent@example.test', phone: '000',
    } });
    patient = await db.patient.create({ data: {
      clinicId: clinic.id, patientCode: 'CONSENT-1', firstName: 'Synthetic', lastName: 'Patient',
      dateOfBirth: new Date('2000-01-01'), mobile: '000',
    } });
    const doctor = await db.user.create({ data: {
      clinicId: clinic.id, fullName: 'Synthetic Dentist', email: `${randomUUID()}@example.test`,
      passwordHash: 'not-a-login-hash', role: 'DOCTOR', isPlatformAdmin: false, isPrimaryContact: false,
    } });
    actor = { ...doctor, clinicId: clinic.id, role: 'DOCTOR' };
    appointment = await db.appointment.create({ data: {
      clinicId: clinic.id, patientId: patient.id, doctorId: actor.id,
      startTime: new Date('2030-01-07T04:00:00Z'), endTime: new Date('2030-01-07T04:30:00Z'),
      durationMinutes: 30, treatmentType: 'Wisdom Tooth Extraction',
    } });
  });
  afterAll(async () => { await db?.$disconnect(); });

  const generate = () => service.generateConsentForProcedure(clinic.id, patient.id, {
    procedureName: 'Wisdom Tooth Extraction',
  }, actor);

  it('defaults database inserts to unsigned without inventing signature evidence', async () => {
    const rows = await db.$queryRaw<Array<{ status: string; patientAccepted: boolean; guardianAuthorized: boolean; documentVersion: number; patientSignature: string | null }>>`
      INSERT INTO "PatientConsent" (id, "clinicId", "patientId", "consentType", "recordedBy", "updatedAt")
      VALUES (${randomUUID()}, ${clinic.id}, ${patient.id}, 'Synthetic default check', ${actor.fullName}, CURRENT_TIMESTAMP)
      RETURNING status, "patientAccepted", "guardianAuthorized", "documentVersion", "patientSignature"`;
    expect(rows).toEqual([{
      status: 'PENDING_SIGNATURE', patientAccepted: false, guardianAuthorized: false,
      documentVersion: 1, patientSignature: null,
    }]);
  });

  it('persists templates, appointment association and a versioned consent snapshot', async () => {
    const consent = await service.generateConsentForProcedure(clinic.id, patient.id, {
      procedureName: 'Wisdom Tooth Extraction', appointmentId: appointment.id,
    }, actor);
    const stored = await db.patientConsent.findUniqueOrThrow({ where: { id: consent.id }, include: { template: true, appointment: true } });
    expect(stored).toMatchObject({
      clinicId: clinic.id, patientId: patient.id, appointmentId: appointment.id,
      status: 'PENDING_SIGNATURE', documentVersion: 1, templateVersion: 1,
    });
    expect(stored.template?.clinicId).toBe(clinic.id);
    expect(stored.appointment?.patientId).toBe(patient.id);
    expect(stored.consentContentSnapshot).toBeTruthy();
    const duplicate = await service.generateConsentForProcedure(clinic.id, patient.id, {
      procedureName: 'Wisdom Tooth Extraction', appointmentId: appointment.id,
    }, actor);
    expect(duplicate.id).toBe(consent.id);
    await expect(service.getConsent('foreign-clinic', patient.id, consent.id)).rejects.toThrow();
  });

  it('persists patient signature, separate dentist verification and immutable evidence', async () => {
    const consent = await generate();
    await service.submitPatientSignature(clinic.id, patient.id, consent.id, {
      accepted: true, signatureData: 'Synthetic patient signature', signatureMethod: 'DRAW_TOUCH',
    }, actor);
    expect(await db.patientConsent.findUniqueOrThrow({ where: { id: consent.id } })).toMatchObject({
      status: 'PATIENT_SIGNED', patientAccepted: true, patientSignature: 'Synthetic patient signature',
    });
    await expect(service.submitPatientSignature(clinic.id, patient.id, consent.id, {
      accepted: true, signatureData: 'Overwrite attempt',
    }, actor)).rejects.toThrow(/already been signed/);
    await service.verifyConsentByDentist(clinic.id, patient.id, consent.id, {
      dentistSignature: 'Synthetic dentist approval', markCompleted: false,
    }, actor);
    expect(await db.patientConsent.findUniqueOrThrow({ where: { id: consent.id } })).toMatchObject({ status: 'DENTIST_VERIFIED' });
    await service.verifyConsentByDentist(clinic.id, patient.id, consent.id, {
      dentistSignature: 'Synthetic final approval', markCompleted: true,
    }, actor);
    const stored = await db.patientConsent.findUniqueOrThrow({ where: { id: consent.id } });
    expect(stored).toMatchObject({ status: 'COMPLETED', dentistVerifiedBy: actor.fullName });
    expect(stored.patientSignedAt).toBeInstanceOf(Date);
    expect(stored.verifiedAt).toBeInstanceOf(Date);
    const revisions = await db.consentRevision.findMany({ where: { consentId: consent.id } });
    expect(revisions.map(r => r.action)).toEqual(expect.arrayContaining(['GENERATED', 'PATIENT_SIGNED', 'DENTIST_VERIFIED', 'COMPLETED']));
    expect(revisions.every(r => r.evidenceHash.length === 64)).toBe(true);
  });

  it('persists authorized guardian signatures and dentist completion for a minor', async () => {
    const minor = await db.patient.create({ data: {
      clinicId: clinic.id, patientCode: 'CONSENT-MINOR', firstName: 'Synthetic', lastName: 'Minor',
      dateOfBirth: new Date(), mobile: '000',
    } });
    const consent = await service.generateConsentForProcedure(clinic.id, minor.id, {
      procedureName: 'Orthodontic Treatment',
    }, actor);
    await expect(service.submitGuardianSignature(clinic.id, minor.id, consent.id, {
      accepted: true, guardianAuthorized: false, guardianName: 'Synthetic Guardian',
      guardianRelationship: 'Parent', signatureData: 'Synthetic guardian signature',
    }, actor)).rejects.toThrow(/authorization/);
    await service.submitGuardianSignature(clinic.id, minor.id, consent.id, {
      accepted: true, guardianAuthorized: true, guardianName: 'Synthetic Guardian',
      guardianRelationship: 'Parent', signatureData: 'Synthetic guardian signature',
    }, actor);
    await service.verifyConsentByDentist(clinic.id, minor.id, consent.id, {
      dentistSignature: 'Synthetic dentist approval',
    }, actor);
    expect(await db.patientConsent.findUniqueOrThrow({ where: { id: consent.id } })).toMatchObject({
      status: 'COMPLETED', guardianName: 'Synthetic Guardian', guardianRelationship: 'Parent',
      guardianAuthorized: true, guardianSignature: 'Synthetic guardian signature', patientAccepted: true,
    });
  });

  it('persists declines and prevents signing a declined consent', async () => {
    const consent = await generate();
    await service.declineConsent(clinic.id, patient.id, consent.id, { reason: 'Synthetic decline' }, actor);
    expect(await db.patientConsent.findUniqueOrThrow({ where: { id: consent.id } })).toMatchObject({
      status: 'DECLINED', declinedReason: 'Synthetic decline',
    });
    await expect(service.submitPatientSignature(clinic.id, patient.id, consent.id, {
      accepted: true, signatureData: 'Synthetic signature',
    }, actor)).rejects.toThrow(/DECLINED/);
  });

  it('creates a replacement version while preserving the original signed record', async () => {
    const consent = await generate();
    await service.submitPatientSignature(clinic.id, patient.id, consent.id, {
      accepted: true, signatureData: 'Synthetic original signature',
    }, actor);
    const before = await db.patientConsent.findUniqueOrThrow({ where: { id: consent.id } });
    const replacement = await service.replaceConsent(clinic.id, patient.id, consent.id, actor);
    expect(await db.patientConsent.findUniqueOrThrow({ where: { id: consent.id } })).toEqual(before);
    expect(await db.patientConsent.findUniqueOrThrow({ where: { id: replacement.id } })).toMatchObject({
      replacesConsentId: consent.id, documentVersion: 2, status: 'PENDING_SIGNATURE',
      patientSignature: null, patientAccepted: false,
    });
  });

  it('enforces the added template and appointment foreign keys', async () => {
    const data = { clinicId: clinic.id, patientId: patient.id, consentType: 'Synthetic FK check', recordedBy: actor.fullName };
    await expect(db.patientConsent.create({ data: { ...data, templateId: randomUUID() } })).rejects.toMatchObject({ code: 'P2003' });
    await expect(db.patientConsent.create({ data: { ...data, appointmentId: randomUUID() } })).rejects.toMatchObject({ code: 'P2003' });
  });

  it('persists and preserves all eight consent provenance fields', async () => {
    const approvedAt = new Date('2026-12-01T10:00:00.000Z');
    const template = await db.consentTemplate.create({
      data: {
        clinicId: clinic.id,
        title: 'Synthetic Provenance Template',
        procedureType: `Provenance-${randomUUID()}`,
        anesthesiaInfo: 'Local infiltration with 2% lignocaine',
        approvedAt,
        approvedBy: actor.fullName,
        isApproved: true,
        sourceReference: 'IDA-CONSENT-REF-01',
        sourceUrl: 'https://example.test/consent-guideline',
      },
    });
    const consent = await db.patientConsent.create({
      data: {
        clinicId: clinic.id,
        patientId: patient.id,
        templateId: template.id,
        consentType: 'Synthetic provenance check',
        recordedBy: actor.fullName,
        documentPath: 'clinics/synthetic/consents/doc-1.pdf',
        sourceReference: 'PATIENT-CONSENT-REF-01',
      },
    });
    expect(await db.consentTemplate.findUniqueOrThrow({ where: { id: template.id } })).toMatchObject({
      anesthesiaInfo: 'Local infiltration with 2% lignocaine',
      approvedAt,
      approvedBy: actor.fullName,
      isApproved: true,
      sourceReference: 'IDA-CONSENT-REF-01',
      sourceUrl: 'https://example.test/consent-guideline',
    });
    expect(await db.patientConsent.findUniqueOrThrow({ where: { id: consent.id } })).toMatchObject({
      documentPath: 'clinics/synthetic/consents/doc-1.pdf',
      sourceReference: 'PATIENT-CONSENT-REF-01',
    });
  });
});
