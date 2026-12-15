import { describe, expect, it } from 'vitest';
import { buildPrescriptionBundle, PrescriptionMappingError, type PrescriptionBundleInput } from './prescription-bundle.mapper.js';

const base = (over: Partial<PrescriptionBundleInput['prescription']> = {}): PrescriptionBundleInput => ({
  prescription: {
    id: 'rx-1', prescriptionNumber: 'RX-1001', status: 'FINALIZED', diagnosis: 'Acute pulpitis',
    prescribedAt: new Date('2026-12-10T09:00:00Z'), finalizedAt: new Date('2026-12-10T09:30:00Z'),
    items: [
      { id: 'i1', medicineName: 'Amoxicillin', strength: '500 mg', dosage: '1 capsule', route: 'Oral', frequency: '1-0-1', duration: '5 days', quantity: 10, instructions: 'After food' },
      { id: 'i2', medicineName: 'Paracetamol', strength: null, dosage: '1 tablet', route: 'Oral', frequency: 'PRN', duration: '3 days', quantity: null, instructions: null },
    ],
    ...over,
  },
  patient: { patientCode: 'pt-1001', firstName: 'Asha', lastName: 'Nair', gender: 'FEMALE', dateOfBirth: new Date('1990-04-02T00:00:00Z'), mobile: '9876543210', countryCode: '+91' },
  doctor: { fullName: 'Dr Rao', hprId: 'dr.rao@hpr.abdm' },
  clinic: { name: 'Test Clinic', hfrFacilityId: 'IN0410000183' },
});
const ids = () => { let n = 0; return () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`; };
const build = (i = base()) => buildPrescriptionBundle(i, ids()) as any;

describe('buildPrescriptionBundle', () => {
  it('produces a document bundle with the Composition first and consistent references', () => {
    const b = build();
    expect(b.type).toBe('document');
    expect(b.entry[0].resource.resourceType).toBe('Composition');
    expect(b.entry[0].resource.type.coding[0].code).toBe('440545006');
    const urls = new Set(b.entry.map((e: any) => e.fullUrl));
    const refs: string[] = JSON.stringify(b).match(/urn:uuid:[0-9a-f-]+/g) ?? [];
    for (const r of refs) expect(urls.has(r)).toBe(true);
    expect(b.entry.filter((e: any) => e.resource.resourceType === 'MedicationRequest')).toHaveLength(2);
    expect(b.entry[0].resource.section[0].entry).toHaveLength(2);
  });

  it('maps prescriber HPR ID, facility ID and medicine details', () => {
    const b = build();
    const doc = b.entry.find((e: any) => e.resource.resourceType === 'Practitioner').resource;
    expect(doc.identifier[0]).toMatchObject({ system: 'https://doctor.ndhm.gov.in', value: 'dr.rao@hpr.abdm' });
    expect(b.entry.find((e: any) => e.resource.resourceType === 'Organization').resource.identifier[0].value).toBe('IN0410000183');
    const rx = b.entry.filter((e: any) => e.resource.resourceType === 'MedicationRequest').map((e: any) => e.resource);
    expect(rx[0].medicationCodeableConcept.text).toBe('Amoxicillin 500 mg');
    expect(rx[0].dosageInstruction[0].text).toBe('1 capsule, 1-0-1, for 5 days');
    expect(rx[0].dispenseRequest.quantity.value).toBe(10);
    expect(rx[1].dispenseRequest).toBeUndefined();
  });

  it('omits identifiers that are not configured instead of inventing them', () => {
    const i = base(); i.doctor.hprId = null; i.clinic.hfrFacilityId = null;
    const b = build(i);
    expect(b.entry.find((e: any) => e.resource.resourceType === 'Practitioner').resource.identifier).toBeUndefined();
    expect(b.entry.find((e: any) => e.resource.resourceType === 'Organization').resource.identifier).toBeUndefined();
  });

  it('refuses drafts, cancelled prescriptions and empty prescriptions', () => {
    for (const status of ['DRAFT', 'CANCELLED']) {
      expect(() => buildPrescriptionBundle(base({ status }))).toThrow(PrescriptionMappingError);
    }
    expect(() => buildPrescriptionBundle(base({ finalizedAt: null }))).toThrow(PrescriptionMappingError);
    expect(() => buildPrescriptionBundle(base({ items: [] }))).toThrow(PrescriptionMappingError);
  });

  it('does not leak clinic-internal fields or internal database ids', () => {
    const json = JSON.stringify(build());
    for (const secret of ['clinicId', 'finalizedById', 'passwordHash', 'invoice']) expect(json).not.toContain(secret);
    expect(json).not.toContain('"i1"');
  });
});
