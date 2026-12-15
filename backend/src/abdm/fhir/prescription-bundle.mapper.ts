import { randomUUID } from 'node:crypto';

/**
 * Builds an ABDM "PrescriptionRecord" FHIR document Bundle from a finalised
 * prescription. Pure: no database, no network, no clock (the caller passes the
 * data and, optionally, an id generator), so output is deterministic in tests.
 *
 * DRAFT — not yet validated against the NRCeS IG with the HL7 FHIR Validator
 * (DESIGN.md §7). Profile URLs and the SNOMED code come from the IG v6.5.0
 * PrescriptionRecord page. Medications carry text only: no drug coding yet.
 */
const NRCES = 'https://nrces.in/ndhm/fhir/r4/StructureDefinition';
const HPR_SYSTEM = 'https://doctor.ndhm.gov.in';

export interface PrescriptionBundleInput {
  prescription: {
    id: string;
    prescriptionNumber: string;
    status: string;
    diagnosis: string;
    prescribedAt: Date;
    finalizedAt: Date | null;
    items: Array<{
      id: string;
      medicineName: string;
      strength: string | null;
      dosage: string;
      route: string;
      frequency: string;
      duration: string;
      quantity: number | null;
      instructions: string | null;
    }>;
  };
  patient: {
    patientCode: string;
    firstName: string;
    lastName: string;
    gender: string;
    dateOfBirth: Date | null;
    mobile: string;
    countryCode: string;
  };
  doctor: { fullName: string; hprId: string | null };
  clinic: { name: string; hfrFacilityId: string | null };
}

export class PrescriptionMappingError extends Error {}

const GENDER: Record<string, string> = { MALE: 'male', FEMALE: 'female', OTHER: 'other' };
const day = (d: Date) => d.toISOString().slice(0, 10);

export function buildPrescriptionBundle(
  input: PrescriptionBundleInput,
  newId: () => string = randomUUID,
): Record<string, unknown> {
  const { prescription: rx, patient, doctor, clinic } = input;
  // Only finalised records may leave the clinic.
  if (rx.status !== 'FINALIZED' || !rx.finalizedAt) {
    throw new PrescriptionMappingError('Only finalised prescriptions can be shared.');
  }
  if (rx.items.length === 0) throw new PrescriptionMappingError('A prescription needs at least one medicine.');

  const ref = () => `urn:uuid:${newId()}`;
  const patientUrl = ref();
  const doctorUrl = ref();
  const orgUrl = ref();
  const compositionUrl = ref();
  const requests = rx.items.map((item) => ({ item, url: ref() }));

  const patientRes = {
    resourceType: 'Patient',
    id: patientUrl.slice(9),
    meta: { profile: [`${NRCES}/Patient`] },
    identifier: [{ type: { coding: [{ system: 'http://terminology.hl7.org/CodeSystem/v2-0203', code: 'MR' }] }, value: patient.patientCode }],
    name: [{ text: `${patient.firstName} ${patient.lastName}`.trim() }],
    gender: GENDER[patient.gender] ?? 'unknown',
    ...(patient.dateOfBirth && { birthDate: day(patient.dateOfBirth) }),
    telecom: [{ system: 'phone', value: `${patient.countryCode}${patient.mobile}` }],
  };

  const practitionerRes = {
    resourceType: 'Practitioner',
    id: doctorUrl.slice(9),
    meta: { profile: [`${NRCES}/Practitioner`] },
    ...(doctor.hprId && {
      identifier: [{ type: { coding: [{ system: 'http://terminology.hl7.org/CodeSystem/v2-0203', code: 'MD' }] }, system: HPR_SYSTEM, value: doctor.hprId }],
    }),
    name: [{ text: doctor.fullName }],
  };

  const orgRes = {
    resourceType: 'Organization',
    id: orgUrl.slice(9),
    meta: { profile: [`${NRCES}/Organization`] },
    ...(clinic.hfrFacilityId && {
      identifier: [{ system: 'https://facility.ndhm.gov.in', value: clinic.hfrFacilityId }],
    }),
    name: clinic.name,
  };

  const requestRes = requests.map(({ item, url }) => ({
    resourceType: 'MedicationRequest',
    id: url.slice(9),
    meta: { profile: [`${NRCES}/MedicationRequest`] },
    status: 'active',
    intent: 'order',
    medicationCodeableConcept: { text: [item.medicineName, item.strength].filter(Boolean).join(' ') },
    subject: { reference: patientUrl },
    authoredOn: rx.prescribedAt.toISOString(),
    requester: { reference: doctorUrl },
    reasonCode: [{ text: rx.diagnosis }],
    dosageInstruction: [
      {
        text: [item.dosage, item.frequency, `for ${item.duration}`].join(', '),
        route: { text: item.route },
        ...(item.instructions && { additionalInstruction: [{ text: item.instructions }] }),
      },
    ],
    ...(item.quantity != null && { dispenseRequest: { quantity: { value: item.quantity } } }),
  }));

  const composition = {
    resourceType: 'Composition',
    id: compositionUrl.slice(9),
    meta: { profile: [`${NRCES}/PrescriptionRecord`] },
    identifier: { system: 'https://docmatrix.invalid/prescription-number', value: rx.prescriptionNumber },
    status: 'final',
    type: { coding: [{ system: 'http://snomed.info/sct', code: '440545006', display: 'Prescription record' }], text: 'Prescription record' },
    subject: { reference: patientUrl },
    date: rx.finalizedAt.toISOString(),
    author: [{ reference: doctorUrl }],
    title: 'Prescription record',
    custodian: { reference: orgUrl },
    section: [
      {
        title: 'Prescription record',
        code: { coding: [{ system: 'http://snomed.info/sct', code: '440545006', display: 'Prescription record' }] },
        entry: requests.map(({ url }) => ({ reference: url })),
      },
    ],
  };

  const entry = (fullUrl: string, resource: Record<string, unknown>) => ({ fullUrl, resource });
  return {
    resourceType: 'Bundle',
    id: rx.id,
    meta: { profile: [`${NRCES}/DocumentBundle`], lastUpdated: rx.finalizedAt.toISOString() },
    identifier: { system: 'https://docmatrix.invalid/bundle', value: rx.id },
    type: 'document',
    timestamp: rx.finalizedAt.toISOString(),
    // The Composition must be the first entry of a document Bundle.
    entry: [
      entry(compositionUrl, composition),
      entry(patientUrl, patientRes),
      entry(doctorUrl, practitionerRes),
      entry(orgUrl, orgRes),
      ...requests.map(({ url }, i) => entry(url, requestRes[i])),
    ],
  };
}
