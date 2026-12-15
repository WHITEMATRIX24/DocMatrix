/** Shared pieces of the ABDM FHIR document builders (draft, see DESIGN.md §7). */
export const NRCES = 'https://nrces.in/ndhm/fhir/r4/StructureDefinition';
const HPR_SYSTEM = 'https://doctor.ndhm.gov.in';
const HFR_SYSTEM = 'https://facility.ndhm.gov.in';
const V2_0203 = 'http://terminology.hl7.org/CodeSystem/v2-0203';
const GENDER: Record<string, string> = { MALE: 'male', FEMALE: 'female', OTHER: 'other' };

export interface PatientInput {
  patientCode: string;
  firstName: string;
  lastName: string;
  gender: string;
  dateOfBirth: Date | null;
  mobile: string;
  countryCode: string;
}
export interface DoctorInput { fullName: string; hprId: string | null }
export interface ClinicInput { name: string; hfrFacilityId: string | null }

export class FhirMappingError extends Error {}

export const day = (d: Date) => d.toISOString().slice(0, 10);

/** Allocates `urn:uuid:` references so every cross-reference resolves inside the bundle. */
export function makeRefs(newId: () => string) {
  return () => `urn:uuid:${newId()}`;
}
export const idOf = (ref: string) => ref.slice('urn:uuid:'.length);

export function patientResource(ref: string, p: PatientInput) {
  return {
    resourceType: 'Patient',
    id: idOf(ref),
    meta: { profile: [`${NRCES}/Patient`] },
    identifier: [{ type: { coding: [{ system: V2_0203, code: 'MR' }] }, value: p.patientCode }],
    name: [{ text: `${p.firstName} ${p.lastName}`.trim() }],
    gender: GENDER[p.gender] ?? 'unknown',
    ...(p.dateOfBirth && { birthDate: day(p.dateOfBirth) }),
    telecom: [{ system: 'phone', value: `${p.countryCode}${p.mobile}` }],
  };
}

/** The HPR identifier is added only when the clinic has actually recorded one. */
export function practitionerResource(ref: string, d: DoctorInput) {
  return {
    resourceType: 'Practitioner',
    id: idOf(ref),
    meta: { profile: [`${NRCES}/Practitioner`] },
    ...(d.hprId && { identifier: [{ type: { coding: [{ system: V2_0203, code: 'MD' }] }, system: HPR_SYSTEM, value: d.hprId }] }),
    name: [{ text: d.fullName }],
  };
}

export function organizationResource(ref: string, c: ClinicInput) {
  return {
    resourceType: 'Organization',
    id: idOf(ref),
    meta: { profile: [`${NRCES}/Organization`] },
    ...(c.hfrFacilityId && { identifier: [{ system: HFR_SYSTEM, value: c.hfrFacilityId }] }),
    name: c.name,
  };
}

export const entry = (fullUrl: string, resource: Record<string, unknown>) => ({ fullUrl, resource });
