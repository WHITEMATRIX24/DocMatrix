import { randomUUID } from 'node:crypto';
import {
  FhirMappingError, NRCES, entry, idOf, makeRefs, organizationResource, patientResource, practitionerResource,
  type ClinicInput, type DoctorInput, type PatientInput, day,
} from './fhir-common.js';

/**
 * Builds an ABDM "OPConsultRecord" document Bundle from a finalised clinical note.
 * Pure, like the prescription mapper.
 *
 * DRAFT — not yet run through the HL7 FHIR Validator. The Composition type
 * (371530004), Procedure (371525003) and Follow Up (736271009) section codes were
 * seen in the IG example bundle. The Chief complaints (422843007) and Physical exam
 * (425044008) section codes are NOT confirmed against the IG: check them first.
 * Not mapped yet (open question for the team): historyNotes, materialsUsed,
 * treatmentRecommendations, referralNotes, painSeverity.
 */
export interface OpConsultBundleInput {
  note: {
    id: string;
    noteNumber: string;
    status: string;
    consultationDate: Date;
    finalizedAt: Date | null;
    chiefComplaint: string;
    symptoms: string | null;
    symptomDuration: string | null;
    historyNotes: string | null;
    extraoralFindings: string | null;
    intraoralFindings: string | null;
    toothSpecificFindings: string | null;
    periodontalFindings: string | null;
    examinationNotes: string | null;
    primaryDiagnosis: string;
    additionalDiagnoses: unknown;
    treatmentPerformed: string | null;
    treatmentToothNumber: string | null;
    treatmentDescription: string | null;
    treatmentOutcome: string | null;
    followUpRequired: boolean;
    followUpDate: Date | null;
    followUpInstructions: string | null;
    patientAdvice: string | null;
  };
  patient: PatientInput;
  doctor: DoctorInput;
  clinic: ClinicInput;
}

export class OpConsultMappingError extends FhirMappingError {}

const SNOMED = 'http://snomed.info/sct';
const coding = (code: string, display: string) => ({ coding: [{ system: SNOMED, code, display }] });
const join = (parts: Array<string | null | undefined>, sep = '. ') => parts.filter((p) => p && p.trim()).join(sep);
const div = (text: string) => ({ status: 'generated', div: `<div xmlns="http://www.w3.org/1999/xhtml">${escapeHtml(text)}</div>` });
const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** additionalDiagnoses is free JSON: accept string[] or {title}[]; ignore anything else. */
function extraDiagnoses(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((d) => (typeof d === 'string' ? d : typeof (d as any)?.title === 'string' ? (d as any).title : ''))
    .map((d) => d.trim())
    .filter(Boolean);
}

export function buildOpConsultBundle(input: OpConsultBundleInput, newId: () => string = randomUUID): Record<string, unknown> {
  const { note, patient, doctor, clinic } = input;
  if (note.status !== 'FINALIZED' || !note.finalizedAt) {
    throw new OpConsultMappingError('Only finalised clinical notes can be shared.');
  }
  const ref = makeRefs(newId);
  const patientUrl = ref();
  const doctorUrl = ref();
  const orgUrl = ref();
  const compositionUrl = ref();
  const when = note.consultationDate.toISOString();

  const entries: Array<ReturnType<typeof entry>> = [];
  const condition = (text: string, category: string) => {
    const url = ref();
    entries.push(entry(url, {
      resourceType: 'Condition', id: idOf(url), meta: { profile: [`${NRCES}/Condition`] },
      clinicalStatus: { coding: [{ system: 'http://terminology.hl7.org/CodeSystem/condition-clinical', code: 'active' }] },
      category: [{ text: category }], code: { text }, subject: { reference: patientUrl }, recordedDate: when,
    }));
    return { reference: url };
  };

  const sections: Array<Record<string, unknown>> = [];

  const complaint = join([note.chiefComplaint, note.symptoms, note.symptomDuration && `Duration: ${note.symptomDuration}`]);
  sections.push({ title: 'Chief complaints', code: coding('422843007', 'Chief complaint section'), text: div(complaint), entry: [condition(note.chiefComplaint, 'Chief complaint')] });

  const exam = join([
    note.extraoralFindings && `Extraoral: ${note.extraoralFindings}`,
    note.intraoralFindings && `Intraoral: ${note.intraoralFindings}`,
    note.toothSpecificFindings && `Tooth-specific: ${note.toothSpecificFindings}`,
    note.periodontalFindings && `Periodontal: ${note.periodontalFindings}`,
    note.examinationNotes,
  ]);
  if (exam) {
    const url = ref();
    entries.push(entry(url, {
      resourceType: 'Observation', id: idOf(url), meta: { profile: [`${NRCES}/Observation`] }, status: 'final',
      code: { text: 'Clinical examination' }, subject: { reference: patientUrl }, effectiveDateTime: when, valueString: exam,
    }));
    sections.push({ title: 'Physical examination', code: coding('425044008', 'Physical exam section'), text: div(exam), entry: [{ reference: url }] });
  }

  const diagnoses = [note.primaryDiagnosis, ...extraDiagnoses(note.additionalDiagnoses)];
  const diagnosisRefs = diagnoses.map((d, i) => condition(d, i === 0 ? 'Primary diagnosis' : 'Additional diagnosis'));

  const treatment = join([note.treatmentPerformed, note.treatmentDescription, note.treatmentToothNumber && `Tooth: ${note.treatmentToothNumber}`, note.treatmentOutcome && `Outcome: ${note.treatmentOutcome}`]);
  if (treatment) {
    const url = ref();
    entries.push(entry(url, {
      resourceType: 'Procedure', id: idOf(url), meta: { profile: [`${NRCES}/Procedure`] }, status: 'completed',
      code: { text: note.treatmentPerformed || note.treatmentDescription || 'Dental procedure' },
      subject: { reference: patientUrl }, performedDateTime: when,
      ...(note.treatmentToothNumber && { bodySite: [{ text: `Tooth ${note.treatmentToothNumber}` }] }),
      ...(note.treatmentOutcome && { outcome: { text: note.treatmentOutcome } }),
    }));
    sections.push({ title: 'Procedure', code: coding('371525003', 'Clinical procedure report'), text: div(treatment), entry: [{ reference: url }] });
  }

  const followUp = join([
    note.followUpRequired ? 'Follow-up required.' : null,
    note.followUpDate && `Date: ${day(note.followUpDate)}`,
    note.followUpInstructions,
    note.patientAdvice && `Advice: ${note.patientAdvice}`,
  ], ' ');
  if (followUp) sections.push({ title: 'Follow Up', code: coding('736271009', 'Outpatient care plan'), text: div(followUp) });

  // Diagnoses ride on the first section that already lists Conditions, keeping the section count small.
  (sections[0].entry as Array<{ reference: string }>).push(...diagnosisRefs);

  const composition = {
    resourceType: 'Composition', id: idOf(compositionUrl), meta: { profile: [`${NRCES}/OPConsultRecord`] },
    identifier: { system: 'https://docmatrix.invalid/clinical-note-number', value: note.noteNumber },
    status: 'final', type: coding('371530004', 'Clinical consultation report'),
    subject: { reference: patientUrl }, date: note.finalizedAt.toISOString(), author: [{ reference: doctorUrl }],
    title: 'Consultation Report', custodian: { reference: orgUrl }, section: sections,
  };

  return {
    resourceType: 'Bundle', id: note.id,
    meta: { profile: [`${NRCES}/DocumentBundle`], lastUpdated: note.finalizedAt.toISOString() },
    identifier: { system: 'https://docmatrix.invalid/bundle', value: note.id },
    type: 'document', timestamp: note.finalizedAt.toISOString(),
    entry: [
      entry(compositionUrl, composition),
      entry(patientUrl, patientResource(patientUrl, patient)),
      entry(doctorUrl, practitionerResource(doctorUrl, doctor)),
      entry(orgUrl, organizationResource(orgUrl, clinic)),
      ...entries,
    ],
  };
}
