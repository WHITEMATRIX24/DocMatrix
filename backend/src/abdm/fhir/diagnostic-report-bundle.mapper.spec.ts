import { describe, expect, it } from 'vitest';
import { buildDiagnosticReportBundle, DiagnosticReportMappingError, MAX_ATTACHMENT_BYTES, type DiagnosticReportBundleInput } from './diagnostic-report-bundle.mapper.js';

const make = (docOver: Partial<DiagnosticReportBundleInput['document']> = {}, over: Partial<DiagnosticReportBundleInput> = {}): DiagnosticReportBundleInput => ({
  document: { id: 'doc-1', title: 'OPG 2026-12-01', category: 'Radiology', mimeType: 'image/png', documentDate: new Date('2026-12-01T00:00:00Z'), createdAt: new Date('2026-12-02T08:00:00Z'), archivedAt: null, imagingType: 'OPG', toothNumbers: [46, 47], notes: 'Periapical lesion', ...docOver },
  content: Buffer.from('synthetic-bytes'),
  patient: { patientCode: 'pt-1001', firstName: 'Asha', lastName: 'Nair', gender: 'FEMALE', dateOfBirth: null, mobile: '9876543210', countryCode: '+91', legalHold: false },
  clinic: { name: 'Test Clinic', hfrFacilityId: 'IN0410000183' },
  ...over,
});
const ids = () => { let n = 0; return () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`; };
const build = (i = make()) => buildDiagnosticReportBundle(i, ids()) as any;
const fails = (i: DiagnosticReportBundleInput) => expect(() => buildDiagnosticReportBundle(i)).toThrow(DiagnosticReportMappingError);

describe('buildDiagnosticReportBundle', () => {
  it('builds a document bundle with the file attached as base64 and references resolving', () => {
    const b = build();
    expect(b.entry[0].resource.resourceType).toBe('Composition');
    expect(b.entry[0].resource.type.coding[0].code).toBe('721981007');
    const report = b.entry.find((e: any) => e.resource.resourceType === 'DiagnosticReport').resource;
    expect(report.presentedForm[0]).toMatchObject({ contentType: 'image/png', data: Buffer.from('synthetic-bytes').toString('base64') });
    expect(report.conclusion).toBe('OPG. Teeth: 46, 47. Periapical lesion');
    const urls = new Set(b.entry.map((e: any) => e.fullUrl));
    for (const r of JSON.stringify(b).match(/urn:uuid:[0-9a-f-]+/g) ?? []) expect(urls.has(r)).toBe(true);
  });

  it('shares lab reports too, and picks a lab profile', () => {
    const b = build(make({ category: 'Lab Report', mimeType: 'application/pdf' }));
    expect(b.entry.find((e: any) => e.resource.resourceType === 'DiagnosticReport').resource.meta.profile[0]).toMatch(/Lab$/);
  });

  it('refuses legal hold, archived, other categories, odd file types, empty and oversized files', () => {
    fails(make({}, { patient: { ...make().patient, legalHold: true } }));
    fails(make({ archivedAt: new Date() }));
    fails(make({ category: 'Consent' }));
    fails(make({ category: 'Intraoral Photo' }));
    fails(make({ mimeType: 'application/zip' }));
    fails(make({ mimeType: null }));
    fails(make({}, { content: Buffer.alloc(0) }));
    fails(make({}, { content: Buffer.alloc(MAX_ATTACHMENT_BYTES + 1) }));
  });

  it('leaves storage keys, file names and uploader details out', () => {
    const i = make(); (i.document as any).fileKey = 'secret/key'; (i.document as any).fileName = 'internal.png'; (i.document as any).uploadedByName = 'Staff';
    const json = JSON.stringify(build(i));
    for (const s of ['secret/key', 'internal.png', 'Staff', 'clinicId']) expect(json).not.toContain(s);
  });
});
