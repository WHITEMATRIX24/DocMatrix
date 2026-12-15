import { randomUUID } from 'node:crypto';
import {
  FhirMappingError, NRCES, day, entry, idOf, makeRefs, organizationResource, patientResource,
  type ClinicInput, type PatientInput,
} from './fhir-common.js';

/**
 * Builds an ABDM "DiagnosticReportRecord" document Bundle for one uploaded
 * radiology or lab document, carrying the file itself as a base64 attachment.
 * Pure: the caller loads the file bytes from storage and passes them in.
 *
 * DRAFT — not yet run through the HL7 FHIR Validator. Composition type 721981007
 * ("Diagnostic studies report") is confirmed in the IG's report-type value set.
 * The DiagnosticReportLab/Imaging profile names are from memory and unconfirmed.
 * The section code reuses it and is NOT confirmed (the IG examples use a
 * modality-specific code). Only Radiology and Lab Report documents are shared;
 * everything else is refused until the team decides what else may leave the clinic.
 */
export interface DiagnosticReportBundleInput {
  document: {
    id: string;
    title: string;
    category: string;
    mimeType: string | null;
    documentDate: Date | null;
    createdAt: Date;
    archivedAt: Date | null;
    imagingType: string | null;
    toothNumbers: number[];
    notes: string | null;
  };
  /** The file bytes, already loaded from storage by the caller. */
  content: Buffer;
  patient: PatientInput & { legalHold: boolean };
  clinic: ClinicInput;
}

export class DiagnosticReportMappingError extends FhirMappingError {}

export const SHAREABLE_CATEGORIES = ['Radiology', 'Lab Report'] as const;
export const SHAREABLE_MIME_TYPES = ['application/pdf', 'image/jpeg', 'image/png'] as const;
/** Keeps a single push well inside gateway payload limits. Assumption: confirm in the sandbox. */
export const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;

const SNOMED = 'http://snomed.info/sct';
const REPORT = { coding: [{ system: SNOMED, code: '721981007', display: 'Diagnostic studies report' }] };

export function buildDiagnosticReportBundle(
  input: DiagnosticReportBundleInput,
  newId: () => string = randomUUID,
): Record<string, unknown> {
  const { document: doc, content, patient, clinic } = input;
  if (patient.legalHold) throw new DiagnosticReportMappingError('This patient is under legal hold; records cannot be shared.');
  if (doc.archivedAt) throw new DiagnosticReportMappingError('Archived documents cannot be shared.');
  if (!(SHAREABLE_CATEGORIES as readonly string[]).includes(doc.category)) {
    throw new DiagnosticReportMappingError('This document category cannot be shared.');
  }
  if (!doc.mimeType || !(SHAREABLE_MIME_TYPES as readonly string[]).includes(doc.mimeType)) {
    throw new DiagnosticReportMappingError('This file type cannot be shared.');
  }
  if (content.length === 0) throw new DiagnosticReportMappingError('The document file is empty.');
  if (content.length > MAX_ATTACHMENT_BYTES) throw new DiagnosticReportMappingError('The document file is too large to share.');

  const ref = makeRefs(newId);
  const patientUrl = ref();
  const orgUrl = ref();
  const reportUrl = ref();
  const compositionUrl = ref();
  const reportDate = doc.documentDate ?? doc.createdAt;
  const issued = reportDate.toISOString();

  const reportRes = {
    resourceType: 'DiagnosticReport',
    id: idOf(reportUrl),
    meta: { profile: [`${NRCES}/${doc.category === 'Lab Report' ? 'DiagnosticReportLab' : 'DiagnosticReportImaging'}`] },
    status: 'final',
    code: { text: doc.title },
    subject: { reference: patientUrl },
    effectiveDateTime: day(reportDate),
    issued,
    performer: [{ reference: orgUrl }],
    ...(doc.imagingType || doc.toothNumbers.length || doc.notes
      ? { conclusion: [doc.imagingType, doc.toothNumbers.length ? `Teeth: ${doc.toothNumbers.join(', ')}` : null, doc.notes].filter(Boolean).join('. ') }
      : {}),
    presentedForm: [{ contentType: doc.mimeType, data: content.toString('base64'), title: doc.title, creation: issued }],
  };

  const composition = {
    resourceType: 'Composition',
    id: idOf(compositionUrl),
    meta: { profile: [`${NRCES}/DiagnosticReportRecord`] },
    identifier: { system: 'https://docmatrix.invalid/document-id', value: doc.id },
    status: 'final',
    type: REPORT,
    subject: { reference: patientUrl },
    date: issued,
    author: [{ reference: orgUrl }],
    title: 'Diagnostic Report',
    custodian: { reference: orgUrl },
    section: [{ title: doc.title, code: REPORT, entry: [{ reference: reportUrl }] }],
  };

  return {
    resourceType: 'Bundle',
    id: doc.id,
    meta: { profile: [`${NRCES}/DocumentBundle`], lastUpdated: issued },
    identifier: { system: 'https://docmatrix.invalid/bundle', value: doc.id },
    type: 'document',
    timestamp: issued,
    entry: [
      entry(compositionUrl, composition),
      entry(patientUrl, patientResource(patientUrl, patient)),
      entry(orgUrl, organizationResource(orgUrl, clinic)),
      entry(reportUrl, reportRes),
    ],
  };
}
