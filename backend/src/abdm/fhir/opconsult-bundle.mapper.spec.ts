import { describe, expect, it } from 'vitest';
import { buildOpConsultBundle, OpConsultMappingError, type OpConsultBundleInput } from './opconsult-bundle.mapper.js';

const make = (over: Partial<OpConsultBundleInput['note']> = {}): OpConsultBundleInput => ({
  note: {
    id: 'cn-1', noteNumber: 'CN-1001', status: 'FINALIZED', consultationDate: new Date('2026-12-10T09:00:00Z'), finalizedAt: new Date('2026-12-10T10:00:00Z'),
    chiefComplaint: 'Tooth pain', symptoms: 'Sensitivity to cold', symptomDuration: '3 days', historyNotes: 'Private history',
    extraoralFindings: null, intraoralFindings: 'Deep caries 46', toothSpecificFindings: null, periodontalFindings: null, examinationNotes: null,
    primaryDiagnosis: 'Irreversible pulpitis', additionalDiagnoses: ['Gingivitis', { title: 'Calculus' }, 42, { code: 'x' }],
    treatmentPerformed: 'Root canal started', treatmentToothNumber: '46', treatmentDescription: null, treatmentOutcome: 'Pain relieved',
    followUpRequired: true, followUpDate: new Date('2026-12-17T00:00:00Z'), followUpInstructions: 'Return for obturation', patientAdvice: 'Avoid hard food',
    ...over,
  },
  patient: { patientCode: 'pt-1001', firstName: 'Asha', lastName: 'Nair', gender: 'FEMALE', dateOfBirth: null, mobile: '9876543210', countryCode: '+91' },
  doctor: { fullName: 'Dr Rao', hprId: 'dr.rao@hpr.abdm' },
  clinic: { name: 'Test Clinic', hfrFacilityId: 'IN0410000183' },
});
const ids = () => { let n = 0; return () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`; };
const build = (i = make()) => buildOpConsultBundle(i, ids()) as any;
const types = (b: any) => b.entry.map((e: any) => e.resource.resourceType);

describe('buildOpConsultBundle', () => {
  it('builds a document bundle, Composition first, all references resolving', () => {
    const b = build();
    expect(b.type).toBe('document');
    expect(b.entry[0].resource.resourceType).toBe('Composition');
    expect(b.entry[0].resource.type.coding[0].code).toBe('371530004');
    const urls = new Set(b.entry.map((e: any) => e.fullUrl));
    for (const r of JSON.stringify(b).match(/urn:uuid:[0-9a-f-]+/g) ?? []) expect(urls.has(r)).toBe(true);
    expect(b.entry[0].resource.section.map((s: any) => s.title)).toEqual(['Chief complaints', 'Physical examination', 'Procedure', 'Follow Up']);
  });

  it('maps primary and usable additional diagnoses, skipping malformed ones', () => {
    const b = build();
    const conditions = b.entry.filter((e: any) => e.resource.resourceType === 'Condition').map((e: any) => e.resource.code.text);
    expect(conditions).toEqual(['Tooth pain', 'Irreversible pulpitis', 'Gingivitis', 'Calculus']);
  });

  it('omits sections with no content and tolerates non-array diagnoses', () => {
    const b = build(make({ intraoralFindings: null, treatmentPerformed: null, treatmentToothNumber: null, treatmentOutcome: null, followUpRequired: false, followUpDate: null, followUpInstructions: null, patientAdvice: null, additionalDiagnoses: { bad: true } }));
    expect(b.entry[0].resource.section.map((s: any) => s.title)).toEqual(['Chief complaints']);
    expect(types(b)).not.toContain('Procedure');
    expect(types(b)).not.toContain('Observation');
  });

  it('escapes narrative text', () => {
    const b = build(make({ chiefComplaint: 'Pain <script>alert(1)</script> & swelling' }));
    expect(JSON.stringify(b.entry[0].resource.section[0].text)).not.toContain('<script>');
  });

  it('refuses drafts and notes without a finalisation time', () => {
    expect(() => buildOpConsultBundle(make({ status: 'DRAFT' }))).toThrow(OpConsultMappingError);
    expect(() => buildOpConsultBundle(make({ finalizedAt: null }))).toThrow(OpConsultMappingError);
  });

  it('leaves unmapped free-text fields and internal ids out of the bundle', () => {
    const json = JSON.stringify(build());
    for (const s of ['Private history', 'clinicId', 'finalizedById']) expect(json).not.toContain(s);
  });
});
