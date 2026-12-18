import { browserLocalStorage, browserSessionStorage } from '@/services/browserStorage';
import { verifiedBirthDate } from './patientImport'
import { isClinicalStaffMember, subscribeStaff } from './clinicStaffStore'
import { canClinic, getPermissionUser } from './permissions'
import { useSyncExternalStore } from 'react'
import { loadFromStorage, saveToStorage, removeFromStorage, STORAGE_KEYS } from './storageService'
import { apiClient } from './apiClient'
import { billingApi, toFrontendStatus, toFrontendMode, toBackendMode, type BackendInvoice } from './billingApi'
import { getAuthSessionVersion } from './authSession'
import { canRescheduleAppointment, canTransitionAppointment, clinicHours, getClinicNow, setAppointmentScheduleConfig } from './appointmentPolicy'
import {
  inspectSurgicalConsentForProcedure,
  isSurgicalProcedureClient,
  matchFrontendConsentTemplate,
  type ConsentSnapshot,
  type ConsentWorkflowStatus,
} from './consentService'
import { DENTAL_TREATMENTS, type PaymentMode, type TreatmentType } from './clinicCatalog'

export type MedicalAnswer = 'yes' | 'no' | 'unknown'

export interface PatientRecord {
  id: string
  backendId?: string
  patientCode?: string
  medicalSafetyAlerts?: { allergies?: string; conditions?: string; medications?: string }
  firstName: string
  lastName: string
  age: string
  dateOfBirth: string
  gender: string
  mobile: string
  countryCode: string
  email: string
  language: string
  city: string
  state: string
  postalCode: string
  address: string
  emergencyName: string
  emergencyPhone: string
  relationship: string
  allergies: MedicalAnswer
  allergiesDetails: string
  medications: MedicalAnswer
  medicationsDetails: string
  conditions: MedicalAnswer
  conditionsDetails: string
  createdAt: string
}

export type AppointmentStatus =
  | 'scheduled'
  | 'confirmed'
  | 'checked-in'
  | 'in-progress'
  | 'completed'
  | 'cancelled'
  | 'no-show'

export type AppointmentPriority = 'normal' | 'urgent' | 'emergency'

export interface RescheduleRecord {
  previousDate: string
  previousTime: string
  newDate: string
  newTime: string
  reason: string
  changedAt: string
}

export interface StatusHistoryRecord {
  status: AppointmentStatus
  timestamp: string
  note?: string
}

export interface AppointmentRecord {
  id: string
  backendId?: string
  bookingRef?: string
  revisitOfId?: string
  revision?: number
  patientId: string
  patientName?: string
  doctor: string
  chair?: string
  treatmentType?: string
  visitType: string
  date: string
  time: string
  durationMinutes?: number
  status: AppointmentStatus
  priority?: AppointmentPriority
  notes?: string
  isWalkIn?: boolean
  queueToken?: string
  checkInTime?: string
  consultationStartTime?: string
  completedTime?: string
  cancellationReason?: string
  rescheduleHistory?: RescheduleRecord[]
  statusHistory?: StatusHistoryRecord[]
  remindersSent?: {
    type: 'confirmation' | '24h' | '2h' | 'whatsapp' | 'call_in'
    sentAt: string
    recipient: string
  }[]
  createdAt: string
}

export interface ClinicalNoteAddendumRecord {
  id: string
  noteId: string
  clinicalNoteId?: string
  content: string
  authorId?: string
  authorName?: string
  doctorId?: string
  doctorName?: string
  createdAt: string
}

export interface ClinicalNoteRecord {
  id: string
  clinicId?: string
  patientId: string
  appointmentId?: string
  doctorId?: string
  noteNumber?: string
  consultationDate?: string
  consultationType?: string
  status?: 'DRAFT' | 'FINALIZED'
  isFinalized?: boolean
  finalizedAt?: string
  finalizedById?: string
  finalizedByName?: string
  doctorName?: string

  // Section 1: Chief Complaint
  chiefComplaint?: string

  // Section 2: Symptoms & History
  symptoms?: string
  symptomDuration?: string
  painSeverity?: number
  historyNotes?: string

  // Section 3: Clinical Examination
  extraoralFindings?: string
  intraoralFindings?: string
  toothSpecificFindings?: string
  periodontalFindings?: string
  examinationNotes?: string

  // Section 4: Diagnosis
  primaryDiagnosis?: string
  additionalDiagnoses?: any
  diagnosisNotes?: string

  // Section 5: Treatment Performed
  treatmentPerformed?: string
  treatmentToothNumber?: string
  treatmentDescription?: string
  materialsUsed?: string
  treatmentOutcome?: string

  // Section 6: Treatment Recommendations
  treatmentRecommendations?: string
  referralNotes?: string

  // Section 7: Follow-up & Advice
  followUpRequired?: boolean
  followUpDate?: string
  followUpInstructions?: string
  patientAdvice?: string

  // Addenda
  addenda?: ClinicalNoteAddendumRecord[]

  // Legacy compatibility fields
  visitDate: string
  complaint: string
  findings: string
  plan: string
  createdAt: string
  updatedAt?: string

  patient?: {
    id: string
    patientCode?: string
    firstName: string
    lastName: string
    gender?: string
    dateOfBirth?: string
    mobile?: string
    medicalSafetyAlerts?: string[]
  }
  doctor?: {
    id: string
    fullName?: string
    name?: string
    email?: string
    role?: string
  }
  appointment?: {
    id: string
    clinicId?: string
    patientId?: string
    startTime?: string
    endTime?: string
    visitType?: string
    treatmentType?: string
    status?: string
    priority?: string
    bookingRef?: string
    operatoryChair?: string
    date?: string
    time?: string
    type?: string
  }
}

export type { PaymentMode } from './clinicCatalog'

export interface InvoiceLineItem {
  id: string
  serviceId?: string
  treatmentPlanItemId?: string
  name: string
  toothNumber?: string
  qty: number
  unitPrice: number
  discount: number // flat ₹ discount on this line
  gstRate: number // percent, 0 for treatment, 18 for cosmetic
}

export interface InvoicePayment {
  id: string
  amount: number
  mode: PaymentMode
  reference?: string
  receivedAt: string
  type?: 'PAYMENT' | 'REFUND'
}

export interface InvoiceRecord {
  id: string
  backendId?: string
  patientId: string
  treatmentPlanId?: string
  description: string
  amount: number // grand total including GST
  status: 'Draft' | 'Unpaid' | 'Partial' | 'Paid' | 'Void' | 'Cancelled'
  createdAt: string
  items?: InvoiceLineItem[]
  subtotal?: number
  discountTotal?: number
  taxTotal?: number
  payments?: InvoicePayment[]
  appointmentId?: string
  notes?: string
  dueDate?: string
  cancelledAt?: string
  cancelledBy?: string
  cancellationReason?: string
  voidedAt?: string
  voidReason?: string
}

export const isInvoiceCancelled = (invoice?: InvoiceRecord | null): boolean => {
  if (!invoice) return false
  return invoice.status === 'Void' || invoice.status === 'Cancelled'
}

/** Amount received against an invoice. Older invoices without a payment log count as fully paid when marked Paid. */
export const invoicePaidAmount = (invoice: InvoiceRecord): number => {
  if (Array.isArray(invoice.payments)) {
    return Math.max(0, Math.round(invoice.payments.reduce((sum, p) => sum + p.amount, 0) * 100) / 100)
  }
  return invoice.status === 'Paid' ? invoice.amount : 0
}

export const invoiceBalance = (invoice: InvoiceRecord): number => {
  if (invoice.status === 'Void' || invoice.status === 'Cancelled') return 0
  return Math.max(0, Math.round((invoice.amount - invoicePaidAmount(invoice)) * 100) / 100)
}

export const lineItemTotals = (item: InvoiceLineItem) => {
  const gross = item.qty * item.unitPrice
  const taxable = Math.max(0, gross - item.discount)
  const tax = Math.round(taxable * item.gstRate) / 100
  return { gross, taxable, tax, total: taxable + tax }
}

export interface TreatmentPlanItemRecord {
  id: string
  stageId?: string
  procedureCode?: string
  procedureName: string
  category: string
  toothNumber?: string
  surface?: string
  quantity: number
  unitFee: number
  discount: number
  netFee: number
  status: 'PENDING' | 'IN_PROGRESS' | 'COMPLETED' | 'DEFERRED' | 'CANCELLED'
  notes?: string
}

export interface TreatmentPlanStageRecord {
  id: string
  treatmentPlanId?: string
  stageNumber: number
  name: string
  status: 'PLANNED' | 'IN_PROGRESS' | 'COMPLETED'
  targetDate?: string
  estimatedCost: number
  items: TreatmentPlanItemRecord[]
}

export interface TreatmentEstimateRevisionRecord {
  id: string
  treatmentPlanId?: string
  versionNumber: number
  revisionReason?: string
  subtotal: number
  discount: number
  tax: number
  totalEstimatedCost: number
  status: string
  acceptedAt?: string
  acceptedByName?: string
  acceptanceMethod?: string
  isStaffRecorded?: boolean
  createdByName?: string
  createdAt: string
  itemsSnapshot?: any
}

export interface TreatmentPlanRecord {
  billingContextOnly?: boolean
  id: string
  backendId?: string
  clinicId?: string
  planNumber?: string
  patientId: string
  patientUuid?: string
  title?: string
  procedure: string
  category: string
  toothNumber?: string
  status: 'Proposed' | 'Accepted' | 'In Progress' | 'Completed' | 'Pending' | 'Rejected' | 'Cancelled'
  cost: number
  doctor: string
  doctorId?: string
  notes?: string
  date: string
  subtotal?: number
  discount?: number
  tax?: number
  totalEstimatedCost?: number
  currentVersion?: number
  acceptedVersion?: number
  patientAcceptedAt?: string
  patientAcceptedByName?: string
  acceptanceMethod?: string
  isStaffRecorded?: boolean
  rejectionReason?: string
  origin?: string
  stages?: TreatmentPlanStageRecord[]
  history?: { id: string; action: string; createdAt: string; userName?: string }[]
  estimateRevisions?: TreatmentEstimateRevisionRecord[]
  patient?: any
}

export interface PatientDocumentRecord {
  id: string
  patientId: string
  title: string
  category: 'Radiology' | 'Intraoral Photo' | 'Lab Report' | 'Prescription' | 'Consent' | 'Identification' | 'Referral' | 'Other'
  fileName: string
  fileSize: string
  uploadDate: string
  doctor?: string
  url?: string
  downloadUrl?: string
  previewUrl?: string
  signedUrl?: string
  contentBase64?: string
  mimeType?: string
  notes?: string
}

export interface PatientConsentRecord {
  id: string
  patientId: string
  patientUuid?: string
  appointmentId?: string | null
  treatmentPlanId?: string | null
  consultationId?: string | null
  doctorId?: string | null
  doctorName?: string | null
  procedureName?: string | null
  toothNumber?: string | null
  treatmentArea?: string | null
  templateId?: string | null
  templateVersion?: number | null
  documentVersion?: number
  replacesConsentId?: string | null
  consentType: string
  status: ConsentWorkflowStatus
  consentText?: string
  consentContentSnapshot?: ConsentSnapshot
  signatureData?: string
  patientSignature?: string
  patientSignedAt?: string
  patientSignatureMethod?: string
  patientAccepted?: boolean
  guardianName?: string
  guardianRelationship?: string
  guardianAuthorized?: boolean
  guardianSignature?: string
  guardianSignedAt?: string
  dentistSignature?: string
  dentistVerifiedBy?: string
  verifiedAt?: string
  declinedReason?: string
  declinedAt?: string
  cancelledReason?: string
  cancelledAt?: string
  expiresAt?: string
  evidenceHash?: string
  revokedAt?: string
  _syncPromise?: Promise<void>
  dateRecorded: string
  recordedBy: string
  documentRef?: string
  notes?: string
  createdAt?: string
  updatedAt?: string
}

export type ToothConditionType = 'Healthy' | 'Caries' | 'Restored' | 'Missing' | 'Crown' | 'RCT'

export interface ToothConditionRecord {
  condition: ToothConditionType
  notes?: string
}

export type PatientToothChartMap = Record<number, ToothConditionRecord>
export type ClinicToothCharts = Record<string, PatientToothChartMap>

export interface DentistSchedule {
  id: string
  name: string
  specialization: string
  chair: string
  color: string
  workingDays: number[] // 0 = Sunday, 1 = Monday ... 6 = Saturday
  shiftStart: string // "09:00"
  shiftEnd: string // "18:00"
  lunchStart: string // "13:00"
  lunchEnd: string // "14:00"
  leaveDates: string[] // "YYYY-MM-DD"
}

export type { TreatmentType } from './clinicCatalog'

export const getTodayDateStr = (): string => {
  return getClinicNow().date
}

const DENTIST_COLORS = ['#0ea5e9', '#10b981', '#8b5cf6', '#f59e0b', '#ec4899', '#6366f1'];

export function getActiveDentists(): DentistSchedule[] {
  try {
    const authRaw = typeof browserSessionStorage !== 'undefined'
      ? (browserSessionStorage.getItem('docmatrix_auth_user') || browserLocalStorage.getItem('docmatrix_auth_user'))
      : null;
    let clinicUser: any = null;
    if (authRaw) {
      try { clinicUser = JSON.parse(authRaw); } catch {}
    }
    const clinicId = clinicUser?.clinicId;
    const storedStaffKey = clinicId ? `docmatrix_clinic_staff_${clinicId}` : 'docmatrix_clinic_staff';
    const rawStaff = typeof browserLocalStorage !== 'undefined' ? browserLocalStorage.getItem(storedStaffKey) : null;
    let staffList: any[] = [];
    if (rawStaff) {
      try { staffList = JSON.parse(rawStaff); } catch {}
    }

    const doctors = staffList.filter(isClinicalStaffMember);

    if (clinicUser && isClinicalStaffMember(clinicUser)) {
      const alreadyIncluded = doctors.some((d: any) =>
        d.id === clinicUser.id || (d.fullName && d.fullName.toLowerCase() === clinicUser.fullName?.toLowerCase())
      );
      if (!alreadyIncluded && clinicUser.fullName) {
        doctors.unshift({
          id: clinicUser.id || 'owner-practitioner',
          fullName: clinicUser.fullName,
          role: clinicUser.role,
          email: clinicUser.email,
        });
      }
    }

    if (doctors.length > 0) {
      return doctors.map((doc: any, index: number) => ({
        id: doc.id || `doc-${index + 1}`,
        name: doc.fullName || doc.name || 'Attending Doctor',
        specialization: doc.specialization || 'General Dentistry',
        chair: `Chair ${index + 1}`,
        color: DENTIST_COLORS[index % DENTIST_COLORS.length],
        workingDays: [1, 2, 3, 4, 5, 6],
        shiftStart: '09:00',
        shiftEnd: '18:00',
        lunchStart: '13:00',
        lunchEnd: '14:00',
        leaveDates: [],
      }));
    }
  } catch {}

  return [
    {
      id: 'doc-main',
      name: 'Attending Doctor',
      specialization: 'General Dentistry',
      chair: 'Chair 1',
      color: '#008891',
      workingDays: [1, 2, 3, 4, 5, 6],
      shiftStart: '09:00',
      shiftEnd: '18:00',
      lunchStart: '13:00',
      lunchEnd: '14:00',
      leaveDates: [],
    },
  ];
}

// Predefined Dentists (dynamically backed by real clinic practitioners)
export const DENTISTS: DentistSchedule[] = new Proxy([] as DentistSchedule[], {
  get(target, prop) {
    const list = getActiveDentists();
    if (prop === 'length') return list.length;
    if (typeof prop === 'string' && !isNaN(Number(prop))) {
      return list[Number(prop)];
    }
    const val = (list as any)[prop];
    if (typeof val === 'function') {
      return val.bind(list);
    }
    return val;
  },
});

// Predefined Treatments
export { DENTAL_TREATMENTS } from './clinicCatalog'

export const CLINIC_CONFIG = {
  openingTime: '09:00',
  closingTime: '19:00',
  slotDurationMinutes: 30,
  walkInTokenPrefix: 'W-',
  clinicPhone: '+91 98765 43210',
  clinicName: 'DocMatrix Dental Clinic',
  clinicAddress: 'Suite 401, MedTech Health City'
}

// Initial seed data (empty by default for real clinics)
export interface PrescriptionItemRecord {
  id: string;
  prescriptionId?: string;
  medicineName: string;
  strength?: string;
  dosage: string;
  route?: string;
  frequency: string;
  duration: string;
  quantity?: number;
  instructions?: string;
}

export interface PrescriptionRecord {
  clinicalNoteId?: string;
  id: string;
  clinicId?: string;
  patientId: string;
  doctorId: string;
  prescriptionNumber: string;
  diagnosis: string;
  clinicalNotes?: string;
  status: 'DRAFT' | 'FINALIZED' | 'CANCELLED';
  prescribedAt: string;
  finalizedAt?: string;
  finalizedById?: string;
  cancelledAt?: string;
  cancelledById?: string;
  cancellationReason?: string;
  createdAt?: string;
  items: PrescriptionItemRecord[];
  patient?: {
    id: string;
    patientCode?: string;
    firstName: string;
    lastName: string;
    gender?: string;
    dateOfBirth?: string;
    mobile?: string;
    medicalSafetyAlerts?: string[];
  };
  doctor?: {
    id: string;
    fullName: string;
    email?: string;
    role?: string;
  };
}

export interface EnquiryRecord {
  id: string;
  name: string;
  phone?: string;
  email?: string;
  request: string;
  status: 'PENDING' | 'CONTACTED' | 'CONVERTED' | 'DISMISSED';
  notes?: string;
  createdAt: string;
}

const initialToothConditions: ToothConditionRecord[] = [];
const initialPatients: PatientRecord[] = [
  {
    id: 'pt-1001',
    firstName: 'Meera',
    lastName: 'Nambiar',
    age: '34',
    dateOfBirth: '1990-04-12',
    gender: 'female',
    mobile: '9447123456',
    countryCode: '+91',
    email: 'meera.nambiar@example.com',
    language: 'English, Malayalam',
    city: 'Kochi',
    state: 'Kerala',
    postalCode: '682001',
    address: '42 Orchid Park, Marine Drive',
    emergencyName: 'Suresh Nambiar',
    emergencyPhone: '9447123457',
    relationship: 'Spouse',
    allergies: 'yes',
    allergiesDetails: 'Penicillin allergy, Latex sensitivity',
    medications: 'yes',
    medicationsDetails: 'Amoxicillin contraindicated; Paracetamol as needed',
    conditions: 'yes',
    conditionsDetails: 'Mild Asthma',
    createdAt: '2026-01-10T10:00:00.000Z'
  },
  {
    id: 'PAT-1001',
    firstName: 'Aarav',
    lastName: 'Sharma',
    age: '32',
    dateOfBirth: '1992-05-14',
    gender: 'male',
    mobile: '9845012345',
    countryCode: '+91',
    email: 'aarav.sharma@example.com',
    language: 'English, Hindi',
    city: 'Kochi',
    state: 'Kerala',
    postalCode: '682001',
    address: '14/2 Palm Meadows',
    emergencyName: 'Meera Sharma',
    emergencyPhone: '9845012346',
    relationship: 'Spouse',
    allergies: 'yes',
    allergiesDetails: 'Penicillin, Latex gloves',
    medications: 'no',
    medicationsDetails: '',
    conditions: 'no',
    conditionsDetails: '',
    createdAt: new Date().toISOString()
  },
  {
    id: 'PAT-1002',
    firstName: 'Devika',
    lastName: 'Menon',
    age: '28',
    dateOfBirth: '1996-08-22',
    gender: 'female',
    mobile: '9744123456',
    countryCode: '+91',
    email: 'devika.menon@example.com',
    language: 'Malayalam, English',
    city: 'Ernakulam',
    state: 'Kerala',
    postalCode: '682016',
    address: '8B Sky High Towers',
    emergencyName: 'Ramesh Menon',
    emergencyPhone: '9744123457',
    relationship: 'Father',
    allergies: 'no',
    allergiesDetails: '',
    medications: 'no',
    medicationsDetails: '',
    conditions: 'no',
    conditionsDetails: '',
    createdAt: new Date().toISOString()
  },
  {
    id: 'PAT-1003',
    firstName: 'Marcus',
    lastName: 'Vance',
    age: '45',
    dateOfBirth: '1979-11-03',
    gender: 'male',
    mobile: '9655234567',
    countryCode: '+91',
    email: 'marcus.v@example.com',
    language: 'English',
    city: 'Kochi',
    state: 'Kerala',
    postalCode: '682020',
    address: 'Seaside Villa 4',
    emergencyName: 'Linda Vance',
    emergencyPhone: '9655234568',
    relationship: 'Spouse',
    allergies: 'no',
    allergiesDetails: '',
    medications: 'yes',
    medicationsDetails: 'Blood pressure medication (Amlodipine 5mg)',
    conditions: 'yes',
    conditionsDetails: 'Hypertension',
    createdAt: new Date().toISOString()
  },
  {
    id: 'PAT-1004',
    firstName: 'Ananya',
    lastName: 'Iyer',
    age: '19',
    dateOfBirth: '2005-02-17',
    gender: 'female',
    mobile: '9446345678',
    countryCode: '+91',
    email: 'ananya.iyer@example.com',
    language: 'Tamil, English',
    city: 'Kochi',
    state: 'Kerala',
    postalCode: '682035',
    address: 'College Road, Lane 2',
    emergencyName: 'Suresh Iyer',
    emergencyPhone: '9446345679',
    relationship: 'Father',
    allergies: 'no',
    allergiesDetails: '',
    medications: 'no',
    medicationsDetails: '',
    conditions: 'no',
    conditionsDetails: '',
    createdAt: new Date().toISOString()
  },
  {
    id: 'PAT-1005',
    firstName: 'Rohit',
    lastName: 'Verma',
    age: '37',
    dateOfBirth: '1987-07-30',
    gender: 'male',
    mobile: '9123456789',
    countryCode: '+91',
    email: 'rohit.v@example.com',
    language: 'Hindi, English',
    city: 'Kochi',
    state: 'Kerala',
    postalCode: '682011',
    address: 'Green Park View, Apt 304',
    emergencyName: 'Pooja Verma',
    emergencyPhone: '9123456780',
    relationship: 'Spouse',
    allergies: 'no',
    allergiesDetails: '',
    medications: 'no',
    medicationsDetails: '',
    conditions: 'no',
    conditionsDetails: '',
    createdAt: new Date().toISOString()
  }
]

const initialAppointments: AppointmentRecord[] = [
  {
    id: 'APT-1001',
    patientId: 'pt-1001',
    doctor: 'Dr. Arun Kumar',
    chair: 'Chair 1',
    treatmentType: 'Root Canal Treatment (Session 2/3)',
    visitType: 'Dental procedure',
    date: getTodayDateStr(),
    time: '11:00',
    durationMinutes: 45,
    status: 'in-progress',
    priority: 'urgent',
    notes: 'Access opening completed. Bio-mechanical preparation and irrigation with NaOCl. Temp Cavit placed.',
    checkInTime: '10:45',
    consultationStartTime: '11:02',
    createdAt: new Date().toISOString()
  },
  {
    id: 'APT-1000',
    patientId: 'pt-1001',
    doctor: 'Dr. Arun Kumar',
    chair: 'Chair 1',
    treatmentType: 'Emergency Pain Relief Consultation',
    visitType: 'Consultation',
    date: '2026-10-24',
    time: '14:30',
    durationMinutes: 30,
    status: 'completed',
    priority: 'urgent',
    notes: 'Acute irreversible pulpitis in #46. Emergency pulpectomy performed.',
    completedTime: '15:15',
    createdAt: '2026-10-24T09:00:00.000Z'
  },
  {
    id: 'APT-2001',
    patientId: 'PAT-1001',
    doctor: 'Dr. Arun Kumar',
    chair: 'Chair 1',
    treatmentType: 'Orthodontic Bracket Adjustment',
    visitType: 'Follow-up',
    date: getTodayDateStr(),
    time: '09:30',
    durationMinutes: 30,
    status: 'in-progress',
    priority: 'normal',
    notes: 'Upper archwire activation and check bracket alignment on 14, 24.',
    checkInTime: '09:20',
    consultationStartTime: '09:32',
    createdAt: new Date().toISOString()
  },
  {
    id: 'APT-2002',
    patientId: 'PAT-1002',
    doctor: 'Dr. Priya Nair',
    chair: 'Chair 2',
    treatmentType: 'Root Canal Treatment (Single Sitting)',
    visitType: 'Dental treatment',
    date: getTodayDateStr(),
    time: '10:00',
    durationMinutes: 60,
    status: 'checked-in',
    priority: 'urgent',
    notes: 'Severe pain on lower right first molar (#46). Pulpitis test positive.',
    checkInTime: '09:50',
    createdAt: new Date().toISOString()
  },
  {
    id: 'APT-2003',
    patientId: 'PAT-1003',
    doctor: 'Dr. Tariq Antoun',
    chair: 'Chair 3',
    treatmentType: 'Surgical Wisdom Tooth Removal',
    visitType: 'Consultation',
    date: getTodayDateStr(),
    time: '11:30',
    durationMinutes: 60,
    status: 'scheduled',
    priority: 'normal',
    notes: 'Pre-op evaluation for impacted third molar extraction.',
    createdAt: new Date().toISOString()
  },
  {
    id: 'APT-2004',
    patientId: 'PAT-1004',
    doctor: 'Dr. Arun Kumar',
    chair: 'Chair 1',
    treatmentType: 'Clear Aligner Scan & Assessment',
    visitType: 'Check-up',
    date: getTodayDateStr(),
    time: '14:00',
    durationMinutes: 45,
    status: 'confirmed',
    priority: 'normal',
    notes: 'iTero digital scan for Invisalign treatment plan stage 1.',
    createdAt: new Date().toISOString()
  },
  {
    id: 'APT-2005',
    patientId: 'PAT-1005',
    doctor: 'Dr. Sarah Thomas',
    chair: 'Chair 4',
    treatmentType: 'Ultrasonic Scaling & Polishing',
    visitType: 'Cleaning',
    date: getTodayDateStr(),
    time: '15:30',
    durationMinutes: 45,
    status: 'scheduled',
    priority: 'normal',
    notes: 'Routine 6-month prophylaxis and calculus removal.',
    createdAt: new Date().toISOString()
  }
]


const initialClinicalNotes: ClinicalNoteRecord[] = [
  {
    id: 'NOT-1001',
    noteNumber: 'CN-1001',
    patientId: 'pt-1001',
    doctorId: 'doc-001',
    doctorName: 'Dr. Sarah Mitchell',
    consultationDate: '2026-10-24T15:00:00.000Z',
    consultationType: 'EMERGENCY',
    status: 'FINALIZED',
    finalizedAt: '2026-10-24T15:30:00.000Z',
    finalizedByName: 'Dr. Sarah Mitchell',
    chiefComplaint: 'Severe throbbing pain in lower right posterior quadrant radiating to ear for 2 days.',
    symptoms: 'Spontaneous pain, heightened at night, aggravated by hot fluids.',
    symptomDuration: '48 hours',
    painSeverity: 8,
    historyNotes: 'Patient took OTC Ibuprofen with transient minimal relief.',
    extraoralFindings: 'No visible facial asymmetry or extraoral lymphadenopathy.',
    intraoralFindings: 'Deep disto-occlusal caries on tooth #46 involving pulp. Tenderness on vertical percussion positive.',
    toothSpecificFindings: 'Tooth 46: Non-vital response to thermal testing, percussion sensitive.',
    periodontalFindings: 'Probing depths 2-3mm, normal physiological mobility Grade 0.',
    examinationNotes: 'Deep occlusal caries on tooth #46 involving pulp. Tenderness on vertical percussion positive. Cold test elicited prolonged lingering pain.',
    primaryDiagnosis: 'Symptomatic Irreversible Pulpitis with Acute Apical Periodontitis (#46)',
    treatmentPerformed: 'Pulpectomy and Emergency Access Opening on #46',
    treatmentToothNumber: '46',
    treatmentDescription: 'Local anesthesia administered (2% Lignocaine with 1:80000 adrenaline). Rubber dam isolation achieved. Caries excavated, pulp chamber de-roofed, coronal pulp extirpated. Working length established. Formocresol pellet and Cavit temporary seal placed.',
    materialsUsed: 'Rubber Dam, Cavit, Lignocaine 2%, EDTA gel',
    treatmentOutcome: 'Immediate alleviation of pressure; patient comfortable post-op.',
    treatmentRecommendations: 'Complete 2nd sitting Root Canal Treatment followed by core build-up and full coverage zirconia crown.',
    followUpRequired: true,
    followUpDate: '2026-10-28',
    followUpInstructions: 'Soft diet on right side, avoid hard/sticky food. Return if swelling develops.',
    patientAdvice: 'Avoid chewing on right side until definitive restoration is bonded.',
    visitDate: '2026-10-24',
    complaint: 'Severe throbbing pain in lower right posterior quadrant radiating to ear for 2 days.',
    findings: 'Deep occlusal caries on tooth #46 involving pulp. Tenderness on vertical percussion positive. Cold test elicited prolonged lingering pain.',
    plan: 'Single/two sitting Root Canal Treatment on #46 followed by full coverage crown. Patient allergic to Penicillin; prescribed Erythromycin.',
    createdAt: '2026-10-24T15:00:00.000Z'
  },
  {
    id: 'NOT-1002',
    noteNumber: 'CN-1002',
    patientId: 'pt-1001',
    doctorId: 'doc-001',
    doctorName: 'Dr. Sarah Mitchell',
    consultationDate: new Date().toISOString(),
    consultationType: 'FOLLOW_UP',
    status: 'FINALIZED',
    finalizedAt: new Date().toISOString(),
    finalizedByName: 'Dr. Sarah Mitchell',
    chiefComplaint: 'Follow-up for second sitting RCT on #46.',
    symptoms: 'Asymptomatic. Patient reports complete resolution of throbbing pain.',
    painSeverity: 0,
    intraoralFindings: 'Temporary restoration intact, gingiva surrounding #46 healthy without sinus tract.',
    toothSpecificFindings: 'Tooth 46: Percussion negative, palpation negative.',
    examinationNotes: 'Symptom-free. Temporary filling intact. Working length confirmed at 21mm MB, 21mm ML, 20.5mm Distal via RVG.',
    primaryDiagnosis: 'Previously Initiated Root Canal Therapy (#46)',
    treatmentPerformed: 'Biomechanical Preparation and Calcium Hydroxide Dressing (#46)',
    treatmentToothNumber: '46',
    treatmentDescription: 'Canals negotiated and shaped with ProTaper Gold rotary files up to F2. 3% NaOCl and 17% EDTA irrigation with sonic activation. Canals dried with paper points. Calcium hydroxide placed. Cavit sealed.',
    materialsUsed: 'ProTaper Gold, NaOCl 3%, EDTA 17%, Calcipex, Cavit',
    treatmentOutcome: 'Canals thoroughly prepared and dried.',
    treatmentRecommendations: 'Obturation with gutta-percha and bioceramic sealer at next visit.',
    followUpRequired: true,
    followUpDate: '2026-11-08',
    followUpInstructions: 'Continue routine oral hygiene. Schedule appointment for obturation.',
    visitDate: getTodayDateStr(),
    complaint: 'Follow-up for second sitting RCT on #46.',
    findings: 'Symptom-free. Temporary filling intact. Working length confirmed at 21mm MB, 21mm ML, 20.5mm Distal via RVG.',
    plan: 'Canal biomechanical preparation with ProTaper Gold rotary files. Calcium hydroxide intracanal medicament. Next: Obturation.',
    createdAt: new Date().toISOString()
  },
  {
    id: 'NOT-1003',
    noteNumber: 'CN-1003',
    patientId: 'PAT-1001',
    doctorId: 'doc-002',
    doctorName: 'Dr. Alex Vance',
    consultationDate: '2026-10-18T11:00:00.000Z',
    consultationType: 'ROUTINE_CHECKUP',
    status: 'DRAFT',
    chiefComplaint: 'Routine 6-month orthodontic bracket review and check-up.',
    symptoms: 'Mild tightness after previous archwire change.',
    painSeverity: 1,
    intraoralFindings: 'Alignment progressing well. Mild supra-gingival calculus on lower anteriors.',
    examinationNotes: 'Alignment progressing well. Mild supra-gingival calculus on lower anteriors.',
    primaryDiagnosis: 'Class I Malocclusion with mild anterior crowding; Generalized mild gingivitis',
    treatmentPerformed: 'Orthodontic Wire Adjustment & Bracket Inspection',
    treatmentDescription: '0.016x0.022 NiTi upper and lower archwires engaged. Ligatures replaced.',
    treatmentRecommendations: 'Full mouth ultrasonic scaling and prophy scheduled.',
    followUpRequired: true,
    followUpDate: '2026-11-20',
    followUpInstructions: 'Maintain interdental brushing around brackets.',
    visitDate: '2026-10-18',
    complaint: 'Routine 6-month orthodontic bracket review and check-up.',
    findings: 'Alignment progressing well. Mild supra-gingival calculus on lower anteriors.',
    plan: '0.016x0.022 NiTi archwire engaged. Ultrasonic scaling scheduled.',
    createdAt: '2026-10-18T11:00:00.000Z'
  }
]

const initialInvoices: InvoiceRecord[] = [
  {
    id: 'INV-1001',
    patientId: 'pt-1001',
    description: 'Root Canal Treatment (#46) - Sitting 1 & 2',
    amount: 3500,
    status: 'Paid',
    createdAt: '2026-10-24T15:15:00.000Z',
    payments: [{ id: 'PAY-1001', amount: 3500, mode: 'UPI', reference: 'UPI-448210', receivedAt: '2026-10-24T15:20:00.000Z' }]
  },
  {
    id: 'INV-1002',
    patientId: 'pt-1001',
    description: 'Zirconia Monolithic Crown (Post-RCT restoration)',
    amount: 6000,
    status: 'Unpaid',
    createdAt: new Date().toISOString()
  }
]

const initialTreatmentPlans: TreatmentPlanRecord[] = [
  {
    id: 'TRT-1001',
    patientId: 'pt-1001',
    procedure: 'Root Canal Treatment & Rotary Shaping',
    category: 'Endodontics',
    toothNumber: '46',
    status: 'In Progress',
    cost: 4500,
    doctor: 'Dr. Arun Kumar',
    notes: 'Working length established. Second sitting underway.',
    date: '2026-10-24'
  },
  {
    id: 'TRT-1002',
    patientId: 'pt-1001',
    procedure: 'CAD/CAM Zirconia Crown Restoration',
    category: 'Prosthodontics',
    toothNumber: '46',
    status: 'Pending',
    cost: 6500,
    doctor: 'Dr. Arun Kumar',
    notes: 'Scheduled post-obturation. Tooth preparation and digital optical scan pending.',
    date: '2026-10-24'
  },
  {
    id: 'TRT-1003',
    patientId: 'pt-1001',
    procedure: 'Comprehensive Ultrasonic Scaling & Polishing',
    category: 'Preventive',
    toothNumber: 'Full Mouth',
    status: 'Accepted',
    cost: 1200,
    doctor: 'Dr. Priya Nair',
    notes: 'Mild calculus accumulation.',
    date: '2026-10-24'
  },
  {
    id: 'TRT-1004',
    patientId: 'PAT-1001',
    procedure: 'Clear Aligner Assessment & Refinement Scan',
    category: 'Orthodontics',
    toothNumber: 'Upper & Lower',
    status: 'In Progress',
    cost: 3000,
    doctor: 'Dr. Arun Kumar',
    notes: 'Tray 14 of 20 evaluation.',
    date: '2026-10-15'
  },
  {
    id: 'TRT-1005',
    patientId: 'PAT-1002',
    procedure: 'Single Sitting Root Canal (#36)',
    category: 'Endodontics',
    toothNumber: '36',
    status: 'Proposed',
    cost: 4500,
    doctor: 'Dr. Priya Nair',
    notes: 'Awaiting patient approval.',
    date: getTodayDateStr()
  },
  {
    id: 'TRT-1006',
    patientId: 'PAT-1003',
    procedure: 'Surgical Wisdom Tooth Removal (#38)',
    category: 'Oral Surgery',
    toothNumber: '38',
    status: 'Pending',
    cost: 5000,
    doctor: 'Dr. Tariq Antoun',
    notes: 'Impaction class II position B. Pre-op bloods required.',
    date: '2026-10-20'
  }
]

const initialPatientDocuments: PatientDocumentRecord[] = [
  {
    id: 'DOC-1001',
    patientId: 'pt-1001',
    title: 'Diagnostic Digital RVG X-Ray (#46 Periapical)',
    category: 'Radiology',
    fileName: 'RVG_46_pre_op_periapical.dcm',
    fileSize: '4.2 MB',
    uploadDate: '2026-10-24',
    doctor: 'Dr. Arun Kumar',
    url: '/records/xray-sample.png'
  },
  {
    id: 'DOC-1002',
    patientId: 'pt-1001',
    title: 'Full Mouth Orthopantomogram (OPG Scan)',
    category: 'Radiology',
    fileName: 'OPG_panoramic_nambiar_meera.jpg',
    fileSize: '8.7 MB',
    uploadDate: '2026-10-24',
    doctor: 'Dr. Arun Kumar',
    url: '/records/opg-sample.png'
  },
  {
    id: 'DOC-1003',
    patientId: 'pt-1001',
    title: 'Working Length Determination Radiograph (#46)',
    category: 'Radiology',
    fileName: 'RVG_46_working_length_21mm.dcm',
    fileSize: '3.9 MB',
    uploadDate: getTodayDateStr(),
    doctor: 'Dr. Arun Kumar'
  }
]

const initialPatientConsents: PatientConsentRecord[] = [
  {
    id: 'CNS-1001',
    patientId: 'pt-1001',
    consentType: 'Informed Consent for Endodontic Root Canal Therapy',
    status: 'Signed',
    dateRecorded: '2026-10-24',
    recordedBy: 'Dr. Arun Kumar',
    documentRef: 'DMX-CONSENT-RCT-2026-089',
    notes: 'Procedure risks, alternative treatment (extraction), and post-op crown necessity explained. Patient signed digitally.'
  },
  {
    id: 'CNS-1002',
    patientId: 'pt-1001',
    consentType: 'Local Anesthesia Administration Consent',
    status: 'Signed',
    dateRecorded: '2026-10-24',
    recordedBy: 'Dr. Arun Kumar',
    documentRef: 'DMX-CONSENT-LA-2026-089',
    notes: 'Lignocaine 2% with 1:80000 adrenaline verified safe with medical history.'
  },
  {
    id: 'CNS-1003',
    patientId: 'pt-1001',
    consentType: 'CAD/CAM Prosthetic Restoration Consent',
    status: 'Pending',
    dateRecorded: getTodayDateStr(),
    recordedBy: 'Dr. Arun Kumar',
    documentRef: 'DMX-CONSENT-PROS-2026-114',
    notes: 'Awaiting digital signature upon final margin preparation.'
  }
]

const initialToothCharts: ClinicToothCharts = {
  'pt-1001': {
    46: { condition: 'RCT', notes: 'Pulpitis. Second sitting RCT underway. Bio-mechanical preparation completed.' },
    36: { condition: 'Caries', notes: 'Occlusal pit and fissure caries. Composite restoration recommended.' },
    16: { condition: 'Restored', notes: 'Occlusal composite restoration placed 2025.' },
    24: { condition: 'Healthy', notes: 'Normal vitality and intact margins.' }
  }
}


export interface PrescriptionItemRecord {
  id: string
  prescriptionId?: string
  medicineName: string
  strength?: string
  dosage: string
  route?: string
  frequency: string
  duration: string
  quantity?: number
  instructions?: string
}

export interface PrescriptionRecord {
  id: string
  clinicId?: string
  patientId: string
  doctorId: string
  prescriptionNumber: string
  diagnosis: string
  clinicalNotes?: string
  status: 'DRAFT' | 'FINALIZED' | 'CANCELLED'
  prescribedAt: string
  finalizedAt?: string
  finalizedById?: string
  cancelledAt?: string
  cancelledById?: string
  cancellationReason?: string
  createdAt?: string
  items: PrescriptionItemRecord[]
  patient?: {
    id: string
    patientCode?: string
    firstName: string
    lastName: string
    gender?: string
    dateOfBirth?: string
    mobile?: string
    medicalSafetyAlerts?: string[]
  }
  doctor?: {
    id: string
    fullName: string
    email?: string
    role?: string
  }
}

export const initialPrescriptions: PrescriptionRecord[] = [
  {
    id: 'rx-demo-001',
    patientId: 'pt-1001',
    doctorId: 'doc-001',
    prescriptionNumber: 'RX-1001',
    diagnosis: 'Acute Periapical Abscess (Tooth 16)',
    clinicalNotes: 'Initiated endodontic emergency relief. Warm saline rinses recommended.',
    status: 'FINALIZED',
    prescribedAt: new Date(Date.now() - 86400000 * 2).toISOString(),
    finalizedAt: new Date(Date.now() - 86400000 * 2).toISOString(),
    items: [
      {
        id: 'rxi-1',
        medicineName: 'Amoxicillin + Clavulanic Acid',
        strength: '625 mg',
        dosage: '1 tablet',
        route: 'Oral',
        frequency: '1-0-1 (Twice daily)',
        duration: '5 days',
        quantity: 10,
        instructions: 'Take immediately after food with plenty of water',
      },
      {
        id: 'rxi-2',
        medicineName: 'Ibuprofen + Paracetamol',
        strength: '400mg / 325mg',
        dosage: '1 tablet',
        route: 'Oral',
        frequency: '1-0-1 (Twice daily)',
        duration: '3 days',
        quantity: 6,
        instructions: 'Take strictly after meals for inflammatory pain',
      },
    ],
  },
  {
    id: 'rx-demo-002',
    patientId: 'pt-1002',
    doctorId: 'doc-001',
    prescriptionNumber: 'RX-1002',
    diagnosis: 'Generalized Chronic Marginal Gingivitis',
    clinicalNotes: 'Post ultrasonic scaling. Advised soft bristled toothbrush technique.',
    status: 'DRAFT',
    prescribedAt: new Date().toISOString(),
    items: [
      {
        id: 'rxi-3',
        medicineName: 'Chlorhexidine Gluconate Mouthwash',
        strength: '0.2% w/v',
        dosage: '10 ml',
        route: 'Topical Oral Rinse',
        frequency: '0-1-1 (Twice daily)',
        duration: '14 days',
        quantity: 1,
        instructions: 'Rinse undiluted for 30 seconds after brushing. Avoid food/drink for 30 minutes.',
      },
    ],
  },
]

export const initialEnquiries: EnquiryRecord[] = [
  { id: 'enq-001', name: 'Ananya Pillai', phone: '+91 98472 33445', request: 'New patient · Cleaning', status: 'PENDING', createdAt: 'Today, 9:42 AM' },
  { id: 'enq-002', name: 'Vivek Menon', phone: '+91 98460 54321', request: 'Existing patient · Tooth pain', status: 'PENDING', createdAt: 'Today, 9:18 AM' },
  { id: 'enq-003', name: 'Sara Thomas', phone: '+91 97455 11223', request: 'New patient · Consultation', status: 'PENDING', createdAt: 'Yesterday, 5:36 PM' },
]

interface StoredClinicSnapshot {
  enquiries?: EnquiryRecord[]
  prescriptions?: PrescriptionRecord[]
  patients: PatientRecord[]
  appointments: AppointmentRecord[]
  clinicalNotes: ClinicalNoteRecord[]
  invoices: InvoiceRecord[]
  treatmentPlans: TreatmentPlanRecord[]
  patientDocuments: PatientDocumentRecord[]
  patientConsents: PatientConsentRecord[]
  toothCharts?: ClinicToothCharts
  walkInCounter?: number
}

export type SyncStatus = 'IDLE' | 'LOADING' | 'SYNCHRONIZED' | 'FAILED' | 'AUTH_EXPIRED';

// Active clinic context and multi-tenant storage scoping helpers
export const getAuthToken = (): string | null => {
  try {
    return (
      (typeof browserSessionStorage !== 'undefined' && browserSessionStorage.getItem('docmatrix_auth_token')) ||
      (typeof browserLocalStorage !== 'undefined' && browserLocalStorage.getItem('docmatrix_auth_token')) ||
      null
    );
  } catch {
    return null;
  }
};

export const getActiveClinicId = (): string | null => {
  try {
    const raw =
      (typeof browserSessionStorage !== 'undefined' && browserSessionStorage.getItem('docmatrix_auth_user')) ||
      (typeof browserLocalStorage !== 'undefined' && browserLocalStorage.getItem('docmatrix_auth_user'));
    if (raw) {
      const parsed = JSON.parse(raw);
      return parsed?.clinicId || null;
    }
  } catch { }
  return null;
};

export const isDemoSession = (): boolean => {
  try {
    const token = getAuthToken();
    if (!token) return true;
    if (token.startsWith('demo-') || token.startsWith('google-demo') || token.startsWith('demo-reg-token')) return true;
    const clinicId = getActiveClinicId();
    if (clinicId === 'clinic-demo-001') return true;
    const rawUser =
      (typeof browserSessionStorage !== 'undefined' && browserSessionStorage.getItem('docmatrix_auth_user')) ||
      (typeof browserLocalStorage !== 'undefined' && browserLocalStorage.getItem('docmatrix_auth_user'));
    if (rawUser) {
      try {
        const u = JSON.parse(rawUser);
        if (u?.email && u.email.toLowerCase() === 'demo@docmatrix.com') return true;
      } catch { }
    }
    return false;
  } catch {
    return true;
  }
};

export const isAuthenticatedClinic = (): boolean => {
  const token = getAuthToken();
  if (!token) return false;
  return !isDemoSession();
};

export const hasAuthToken = (): boolean => {
  return isAuthenticatedClinic();
};

export const getStorageKey = (): string => {
  const clinicId = getActiveClinicId();
  if (clinicId) {
    return `docmatrix_clinic_data_${clinicId}`;
  }
  return STORAGE_KEYS.DATA;
};

let syncStatusState: SyncStatus = 'IDLE';
let syncErrorState: string | null = null;
let syncErrorStatusState: number | null = null;
let syncErrorCodeState: string | null = null;
let lastSyncTimeState: string | null = null;
let currentSyncVersion = 0;
let inFlightSyncPromise: Promise<void> | null = null;
let mutationContextVersion = 0;
let localSequence = 0;
const nextLocalId = (prefix: string): string => {
  localSequence = (localSequence + 1) % 100000;
  return `${prefix}-${Date.now().toString().slice(-6)}-${localSequence.toString(36)}`;
};
const inFlightAppointmentInvoiceCreates = new Map<string, InvoiceRecord & Promise<InvoiceRecord>>();
export const getClinicMutationVersion = () => mutationContextVersion;

interface ClinicMutationContext {
  mutationVersion: number;
  authVersion: number;
  identity: string;
}

const getActiveAuthIdentity = (): string => {
  try {
    const rawUser =
      (typeof browserSessionStorage !== 'undefined' && browserSessionStorage.getItem('docmatrix_auth_user')) ||
      (typeof browserLocalStorage !== 'undefined' && browserLocalStorage.getItem('docmatrix_auth_user'));
    if (!rawUser) return 'anon';
    const u = JSON.parse(rawUser);
    return `${u?.clinicId || ''}:${u?.id || u?.email || ''}`;
  } catch {
    return 'unknown';
  }
};

const captureClinicMutationContext = (): ClinicMutationContext => ({
  mutationVersion: mutationContextVersion,
  authVersion: getAuthSessionVersion(),
  identity: getActiveAuthIdentity(),
});

const isClinicMutationContextValid = (ctx: ClinicMutationContext): boolean =>
  ctx.mutationVersion === mutationContextVersion &&
  ctx.authVersion === getAuthSessionVersion() &&
  ctx.identity === getActiveAuthIdentity();

const initialIsAuth = isAuthenticatedClinic();
const activeKey = getStorageKey();

const emptySnapshot: StoredClinicSnapshot = {
  patients: [],
  appointments: [],
  clinicalNotes: [],
  invoices: [],
  treatmentPlans: [],
  patientDocuments: [],
  patientConsents: [],
  toothCharts: {},
  enquiries: [],
  walkInCounter: 101,
};

const demoSnapshot: StoredClinicSnapshot = {
  patients: initialPatients,
  appointments: initialAppointments,
  clinicalNotes: initialClinicalNotes,
  invoices: initialInvoices,
  treatmentPlans: initialTreatmentPlans,
  patientDocuments: initialPatientDocuments,
  patientConsents: initialPatientConsents,
  toothCharts: initialToothCharts,
  enquiries: initialEnquiries,
  walkInCounter: 101,
};

// Authenticated clinic sessions never load demo patients; they start with clinic-scoped data or empty
const loadedData = initialIsAuth ? emptySnapshot : loadFromStorage<StoredClinicSnapshot>(activeKey, demoSnapshot);

let patientsState: PatientRecord[] = Array.isArray(loadedData?.patients)
  ? loadedData.patients
  : (initialIsAuth ? [] : [...initialPatients]);

let appointmentsState: AppointmentRecord[] = Array.isArray(loadedData?.appointments)
  ? loadedData.appointments
  : (initialIsAuth ? [] : [...initialAppointments]);

let clinicalNotesState: ClinicalNoteRecord[] = Array.isArray(loadedData?.clinicalNotes)
  ? loadedData.clinicalNotes
  : (initialIsAuth ? [] : [...initialClinicalNotes]);

let invoicesState: InvoiceRecord[] = Array.isArray(loadedData?.invoices)
  ? loadedData.invoices
  : (initialIsAuth ? [] : [...initialInvoices]);

let treatmentPlansState: TreatmentPlanRecord[] = Array.isArray(loadedData?.treatmentPlans)
  ? loadedData.treatmentPlans
  : (initialIsAuth ? [] : [...initialTreatmentPlans]);

let patientDocumentsState: PatientDocumentRecord[] = Array.isArray(loadedData?.patientDocuments)
  ? loadedData.patientDocuments
  : (initialIsAuth ? [] : [...initialPatientDocuments]);

let patientConsentsState: PatientConsentRecord[] = Array.isArray(loadedData?.patientConsents)
  ? loadedData.patientConsents
  : (initialIsAuth ? [] : [...initialPatientConsents]);

let toothChartsState: ClinicToothCharts = loadedData?.toothCharts && typeof loadedData.toothCharts === 'object'
  ? loadedData.toothCharts
  : (initialIsAuth ? {} : { ...initialToothCharts });

let enquiriesState: EnquiryRecord[] = Array.isArray(loadedData?.enquiries)
  ? loadedData.enquiries
  : (initialIsAuth ? [] : [...initialEnquiries]);

let prescriptionsState: PrescriptionRecord[] = Array.isArray(loadedData?.prescriptions)
  ? loadedData.prescriptions
  : (initialIsAuth ? [] : [...initialPrescriptions]);

let walkInCounter = typeof loadedData?.walkInCounter === 'number' && loadedData.walkInCounter >= 100
  ? loadedData.walkInCounter
  : 101;

export interface ClinicSnapshot {
  patients: PatientRecord[];
  appointments: AppointmentRecord[];
  clinicalNotes: ClinicalNoteRecord[];
  invoices: InvoiceRecord[];
  treatmentPlans: TreatmentPlanRecord[];
  patientDocuments: PatientDocumentRecord[];
  patientConsents: PatientConsentRecord[];
  toothCharts: ClinicToothCharts;
  enquiries: EnquiryRecord[];
  prescriptions: PrescriptionRecord[];
  syncStatus: SyncStatus;
  syncError: string | null;
  syncErrorStatus?: number | null;
  syncErrorCode?: string | null;
  lastSyncTime: string | null;
  clinicConfig?: {
    name?: string;
    address?: string;
    phone?: string;
    email?: string;
    logoUrl?: string | null;
  };
}

const listeners = new Set<() => void>();

let cachedSnapshot: ClinicSnapshot = {
  patients: patientsState,
  appointments: appointmentsState,
  clinicalNotes: clinicalNotesState,
  invoices: invoicesState,
  treatmentPlans: treatmentPlansState,
  patientDocuments: patientDocumentsState,
  patientConsents: patientConsentsState,
  toothCharts: toothChartsState,
  enquiries: enquiriesState,
  prescriptions: prescriptionsState,
  syncStatus: syncStatusState,
  syncError: syncErrorState,
  syncErrorStatus: syncErrorStatusState,
  syncErrorCode: syncErrorCodeState,
  lastSyncTime: lastSyncTimeState,
};

const persistData = () => {
  const currentKey = getStorageKey();
  const dataToSave: StoredClinicSnapshot = {
    patients: patientsState,
    appointments: appointmentsState,
    clinicalNotes: clinicalNotesState,
    invoices: invoicesState,
    treatmentPlans: treatmentPlansState,
    patientDocuments: patientDocumentsState,
    patientConsents: patientConsentsState,
    toothCharts: toothChartsState,
    enquiries: enquiriesState,
    prescriptions: prescriptionsState,
    walkInCounter
  };
  saveToStorage<StoredClinicSnapshot>(currentKey, dataToSave);
  if (currentKey !== STORAGE_KEYS.DATA && isDemoSession()) {
    saveToStorage<StoredClinicSnapshot>(STORAGE_KEYS.DATA, dataToSave);
  }
};

const pruneRestrictedData = () => {
  if (!isAuthenticatedClinic() || isDemoSession()) return;
  const user = getPermissionUser();
  if (!canClinic(user, 'patient.read')) patientsState = [];
  else if (!canClinic(user, 'patient.write') && !canClinic(user, 'clinical.read')) {
    patientsState = patientsState.map(patient => ({ ...patient, allergies: 'unknown', allergiesDetails: '',
      medications: 'unknown', medicationsDetails: '', conditions: 'unknown', conditionsDetails: '' }));
  }
  if (!canClinic(user, 'appointment.read')) appointmentsState = [];
  if (!canClinic(user, 'appointment.schedule')) enquiriesState = [];
  if (!canClinic(user, 'clinical.read')) {
    clinicalNotesState = []; prescriptionsState = []; toothChartsState = {};
  }
  if (!canClinic(user, 'treatment.read')) {
    treatmentPlansState = canClinic(user, 'billing.invoice.read')
      ? treatmentPlansState.filter(plan => plan.billingContextOnly) : [];
  }
  if (!canClinic(user, 'billing.invoice.read')) invoicesState = [];
  if (!canClinic(user, 'document.read')) patientDocumentsState = [];
  else if (!canClinic(user, 'clinical.read')) {
    patientDocumentsState = patientDocumentsState.filter(doc => ['Identification', 'Consent', 'Referral'].includes(doc.category));
  }
  if (!canClinic(user, 'consent.read')) patientConsentsState = [];
};

const emitChange = () => {
  pruneRestrictedData();
  cachedSnapshot = {
    patients: patientsState,
    appointments: appointmentsState,
    clinicalNotes: clinicalNotesState,
    invoices: invoicesState,
    treatmentPlans: treatmentPlansState,
    patientDocuments: patientDocumentsState,
    patientConsents: patientConsentsState,
    toothCharts: toothChartsState,
    enquiries: enquiriesState,
    prescriptions: prescriptionsState,
    syncStatus: syncStatusState,
    syncError: syncErrorState,
    syncErrorStatus: syncErrorStatusState,
    syncErrorCode: syncErrorCodeState,
    lastSyncTime: lastSyncTimeState,
  };
  persistData();
  for (const listener of listeners) {
    listener();
  }
};

export const subscribeClinicData = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

// Re-render clinic views (e.g. Calendar, Live Queue, New Appointment) when staff/practitioners finish syncing
subscribeStaff(() => {
  emitChange();
});

export const getClinicSnapshot = () => cachedSnapshot;
export const getInvoices = (): InvoiceRecord[] => cachedSnapshot.invoices;

export const useClinicData = () => {
  return useSyncExternalStore(subscribeClinicData, getClinicSnapshot, getClinicSnapshot);
};

/**
 * Initialize or switch clinic session. Cancels any in-flight sync requests.
 */
export const initClinicSession = (clinicId?: string) => {
  setAppointmentScheduleConfig();
  mutationContextVersion++;
  currentSyncVersion++;
  inFlightSyncPromise = null;
  const isAuth = isAuthenticatedClinic();
  const storageKey = isAuth && clinicId ? `docmatrix_clinic_data_${clinicId}` : (isAuth ? getStorageKey() : STORAGE_KEYS.DATA);
  const loaded = isAuth ? emptySnapshot : loadFromStorage<StoredClinicSnapshot>(storageKey, demoSnapshot);

  patientsState = Array.isArray(loaded?.patients)
    ? loaded.patients
    : (isAuth ? [] : [...initialPatients]);

  appointmentsState = Array.isArray(loaded?.appointments)
    ? loaded.appointments
    : (isAuth ? [] : [...initialAppointments]);

  clinicalNotesState = Array.isArray(loaded?.clinicalNotes)
    ? loaded.clinicalNotes
    : (isAuth ? [] : [...initialClinicalNotes]);

  invoicesState = Array.isArray(loaded?.invoices)
    ? loaded.invoices
    : (isAuth ? [] : [...initialInvoices]);

  treatmentPlansState = Array.isArray(loaded?.treatmentPlans)
    ? loaded.treatmentPlans
    : (isAuth ? [] : [...initialTreatmentPlans]);

  patientDocumentsState = Array.isArray(loaded?.patientDocuments)
    ? loaded.patientDocuments
    : (isAuth ? [] : [...initialPatientDocuments]);

  patientConsentsState = Array.isArray(loaded?.patientConsents)
    ? loaded.patientConsents
    : (isAuth ? [] : [...initialPatientConsents]);
  if (!isAuth) {
    backfillUpcomingAppointmentConsentsLocal();
  }

  toothChartsState = loaded?.toothCharts && typeof loaded.toothCharts === 'object'
    ? loaded.toothCharts
    : (isAuth ? {} : { ...initialToothCharts });

  enquiriesState = Array.isArray(loaded?.enquiries)
    ? loaded.enquiries
    : (isAuth ? [] : [...initialEnquiries]);

  prescriptionsState = Array.isArray(loaded?.prescriptions)
    ? loaded.prescriptions
    : (isAuth ? [] : [...initialPrescriptions]);

  walkInCounter = typeof loaded?.walkInCounter === 'number' && loaded.walkInCounter >= 100
    ? loaded.walkInCounter
    : 101;

  syncStatusState = isAuth ? 'IDLE' : 'SYNCHRONIZED';
  syncErrorState = null;
  syncErrorStatusState = null;
  syncErrorCodeState = null;
  emitChange();
};

/**
 * Clear clinic-scoped store completely on logout or account switch
 */
export const clearClinicStore = () => {
  mutationContextVersion++;
  currentSyncVersion++;
  inFlightSyncPromise = null;
  inFlightAppointmentInvoiceCreates.clear();
  const currentKey = getStorageKey();
  removeFromStorage(currentKey);
  removeFromStorage(STORAGE_KEYS.DATA);
  patientsState = [];
  appointmentsState = [];
  clinicalNotesState = [];
  invoicesState = [];
  treatmentPlansState = [];
  patientDocumentsState = [];
  patientConsentsState = [];
  toothChartsState = {};
  enquiriesState = [];
  prescriptionsState = [];
  walkInCounter = 101;
  syncStatusState = 'IDLE';
  syncErrorState = null;
  syncErrorStatusState = null;
  syncErrorCodeState = null;
  lastSyncTimeState = null;
  emitChange();
};

const BOOKING_REF_MAP_KEY = 'docmatrix_booking_ref_map';

const loadBookingRefMap = (): Record<string, string> => {
  try {
    if (typeof browserLocalStorage === 'undefined') return {};
    const raw = browserLocalStorage.getItem(BOOKING_REF_MAP_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
};

let bookingRefMap: Record<string, string> = loadBookingRefMap();

export const generateBookingRef = (): string => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `APT-${crypto.randomUUID().replace(/-/g, '').slice(0, 6).toUpperCase()}`;
  }
  return `APT-${Math.random().toString(36).substring(2, 8).toUpperCase()}`;
};

export const formatShortBookingRef = (refOrId?: string): string => {
  if (!refOrId) return '';
  const clean = refOrId.trim();
  if (clean.startsWith('APT-')) {
    const suffix = clean.slice(4).replace(/-/g, '');
    return `APT-${(suffix.length > 8 ? suffix.slice(0, 6) : suffix).toUpperCase()}`;
  }
  return clean.length > 8 ? clean.replace(/-/g, '').slice(0, 8).toUpperCase() : clean.toUpperCase();
};

export const registerBookingRef = (bookingRef: string, backendId: string) => {
  if (!bookingRef || !backendId) return;
  bookingRefMap[bookingRef] = backendId;
  bookingRefMap[backendId] = bookingRef;
  try {
    if (typeof browserLocalStorage !== 'undefined') {
      browserLocalStorage.setItem(BOOKING_REF_MAP_KEY, JSON.stringify(bookingRefMap));
    }
  } catch { /* ignore */ }
};

export const resolveAppointmentId = (id?: string): string => {
  if (!id) return '';
  const mapped = bookingRefMap[id];
  if (mapped && id.startsWith('APT-')) return mapped;
  return id;
};

export const matchesAppointmentId = (appt: AppointmentRecord, id?: string): boolean => {
  if (!appt || !id) return false;
  if (appt.id === id || appt.backendId === id || appt.bookingRef === id) return true;
  const mapped = bookingRefMap[id];
  if (mapped && (appt.id === mapped || appt.backendId === mapped || appt.bookingRef === mapped)) return true;
  return false;
};

export const findAppointment = (
  appointments: AppointmentRecord[],
  id?: string
): AppointmentRecord | undefined => {
  if (!id) return undefined;
  return appointments.find((entry) => matchesAppointmentId(entry, id));
};

export const computeAgeFromDob = (dob?: string, fallbackAge?: string): string => {
  const cleanFallback = fallbackAge !== undefined && fallbackAge !== null ? String(fallbackAge).trim() : '';
  if (dob && typeof dob === 'string' && dob.trim() !== '') {
    const trimmedDob = dob.trim();
    // If legacy placeholder 1990-01-01 was used alongside an explicit non-default age, preserve fallbackAge
    if (trimmedDob.startsWith('1990-01-01') && cleanFallback && cleanFallback !== '30') {
      return cleanFallback;
    }
    const birth = new Date(trimmedDob.length === 10 ? `${trimmedDob}T00:00:00` : trimmedDob);
    if (!Number.isNaN(birth.getTime())) {
      const now = new Date();
      let years = now.getFullYear() - birth.getFullYear();
      const monthDiff = now.getMonth() - birth.getMonth();
      if (monthDiff < 0 || (monthDiff === 0 && now.getDate() < birth.getDate())) {
        years -= 1;
      }
      if (years >= 0 && years <= 130) {
        return String(years);
      }
    }
  }
  return cleanFallback;
};

const NON_CLINICAL_NAMES = new Set([
  'unassigned',
  'dr. attending dentist',
  'attending dentist',
  'reception staff',
  'organization admin',
  'branch admin',
  'clinic admin',
  'admin',
  'clinical staff',
  'aashna jose alappattu',
  'aashna jose',
]);

const NON_CLINICAL_ROLES = new Set([
  'RECEPTIONIST',
  'ORGANIZATION_ADMIN',
  'BRANCH_ADMIN',
  'ADMIN',
  'STAFF',
]);

export const isClinicalDoctorName = (name?: string): boolean => {
  if (!name || typeof name !== 'string') return false;
  const trimmed = name.trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();
  if (NON_CLINICAL_NAMES.has(lower)) return false;

  try {
    if (typeof browserLocalStorage !== 'undefined') {
      const rawStaff =
        browserLocalStorage.getItem('docmatrix_clinic_staff') ||
        browserLocalStorage.getItem('docmatrix_staff_members_v1');
      if (rawStaff) {
        const staffList = JSON.parse(rawStaff);
        if (Array.isArray(staffList)) {
          const matched = staffList.find(
            (s: any) => String(s?.name || s?.fullName || '').trim().toLowerCase() === lower
          );
          if (matched?.role) {
            const roleUpper = String(matched.role).toUpperCase();
            if (roleUpper !== 'DOCTOR') return false;
            return true;
          }
        }
      }
      const rawUser =
        (typeof browserSessionStorage !== 'undefined' &&
          (browserSessionStorage.getItem('docmatrix_auth_user') || browserSessionStorage.getItem('docmatrix_current_user'))) ||
        browserLocalStorage.getItem('docmatrix_auth_user') ||
        browserLocalStorage.getItem('docmatrix_current_user');
      if (rawUser) {
        const currentUser = JSON.parse(rawUser);
        const currentName = String(currentUser?.fullName || currentUser?.name || '').trim().toLowerCase();
        const currentRole = String(currentUser?.role || '').toUpperCase();
        if (currentName === lower && currentRole !== 'DOCTOR') {
          return false;
        }
      }
    }
  } catch { /* ignore */ }

  if (DENTISTS.some((d) => d.name.toLowerCase() === lower)) return true;
  if (/^dr\.?\s+/i.test(trimmed)) return true;
  return false;
};

export const resolvePlanDoctor = (
  rawDoctorName: string | undefined,
  patientId: string | undefined,
  patientCode: string | undefined,
  categoryOrProcedure: string | undefined,
  appointments: AppointmentRecord[] = appointmentsState
): string => {
  if (isClinicalDoctorName(rawDoctorName)) {
    return rawDoctorName!.trim();
  }

  const pIdLower = (patientId || '').toLowerCase();
  const pCodeLower = (patientCode || '').toLowerCase();
  const patientAppts = appointments.filter((a) => {
    const aPid = (a.patientId || '').toLowerCase();
    return (
      (pIdLower && aPid === pIdLower) ||
      (pCodeLower && aPid === pCodeLower)
    ) && isClinicalDoctorName(a.doctor);
  });

  const activeAppts = patientAppts.filter((a) => a.status !== 'cancelled' && a.status !== 'no-show');
  const candidateAppts = activeAppts.length > 0 ? activeAppts : patientAppts;

  const catLower = (categoryOrProcedure || '').toLowerCase();
  if (catLower && candidateAppts.length > 0) {
    const specialtyMatch = candidateAppts.find((a) => {
      const dentist = DENTISTS.find((d) => d.name.toLowerCase() === a.doctor.toLowerCase());
      if (!dentist) return false;
      const spec = dentist.specialization.toLowerCase();
      return (
        (catLower.includes('endo') || catLower.includes('root canal')) && spec.includes('endo') ||
        (catLower.includes('ortho') || catLower.includes('aligner')) && spec.includes('ortho') ||
        (catLower.includes('surg') || catLower.includes('extract') || catLower.includes('implant')) && spec.includes('surg') ||
        (catLower.includes('pedi')) && spec.includes('pedi') ||
        (catLower.includes('prostho') || catLower.includes('crown') || catLower.includes('restor') || catLower.includes('cosmetic') || catLower.includes('veneer')) && spec.includes('prostho')
      );
    });
    if (specialtyMatch) return specialtyMatch.doctor;
  }

  const completedMatch = candidateAppts.find((a) => a.status === 'completed');
  if (completedMatch) return completedMatch.doctor;
  if (candidateAppts.length > 0) return candidateAppts[0].doctor;

  if (catLower) {
    const dentistByCat = DENTISTS.find((d) => {
      const spec = d.specialization.toLowerCase();
      return (
        (catLower.includes('endo') || catLower.includes('root canal')) && spec.includes('endo') ||
        (catLower.includes('ortho') || catLower.includes('aligner')) && spec.includes('ortho') ||
        (catLower.includes('surg') || catLower.includes('extract') || catLower.includes('implant')) && spec.includes('surg') ||
        (catLower.includes('pedi')) && spec.includes('pedi') ||
        (catLower.includes('prostho') || catLower.includes('crown') || catLower.includes('veneer')) && spec.includes('prostho')
      );
    });
    if (dentistByCat) return dentistByCat.name;
  }

  return DENTISTS[0]?.name || 'Unassigned';
};

export const mapRemoteAppointment = (a: any): AppointmentRecord => {
  const resolvedChair = a.chair || a.operatoryChair || undefined;
  const resolvedDoctor = a.doctor || a.doctorName || 'Unassigned';
  const existing = appointmentsState.find(
    (entry) => entry.id === a.id || entry.backendId === a.id
  );
  const mappedRef = bookingRefMap[a.id] || existing?.bookingRef;
  if (mappedRef && a.id) {
    registerBookingRef(mappedRef, a.id);
  }
  return {
    id: a.id,
    backendId: a.id,
    bookingRef: a.bookingRef || mappedRef,
    revisitOfId: a.revisitOfId,
    revision: a.revision ?? 0,
    rescheduleHistory: a.rescheduleHistory || [],
    statusHistory: a.statusHistory || [],
    cancellationReason: a.cancellationReason || undefined,
    checkInTime: a.checkInTime,
    consultationStartTime: a.consultationStartTime,
    completedTime: a.completedTime,
    patientId: a.patientCode || a.patient?.patientCode || a.patientId,
    patientName: a.patientName || (a.patient ? `${a.patient.firstName || ''} ${a.patient.lastName || ''}`.trim() : undefined),
    doctor: resolvedDoctor,
    chair: resolvedChair,
    treatmentType: a.treatmentType || a.visitType || 'General Consultation',
    visitType: a.visitType || 'General Consultation',
    date: typeof a.date === 'string' ? a.date.slice(0, 10) : a.date,
    time: a.time,
    durationMinutes: a.durationMinutes || 30,
    status: (typeof a.status === 'string' ? a.status.toLowerCase().replace('_', '-') : 'scheduled') as AppointmentStatus,
    priority: (typeof a.priority === 'string' ? a.priority.toLowerCase() : 'normal') as AppointmentPriority,
    notes: a.notes || '',
    isWalkIn: Boolean(a.isWalkIn),
    createdAt: a.createdAt || new Date().toISOString(),
  };
};

export const fetchAppointmentById = async (id: string): Promise<AppointmentRecord | null> => {
  if (!id) return null;
  const existing = findAppointment(appointmentsState, id);
  if (existing) return existing;

  const token = getAuthToken();
  if (!token || isDemoSession()) return null;

  const ctx = captureClinicMutationContext();
  const resolvedId = resolveAppointmentId(id);
  try {
    if (resolvedId && !resolvedId.startsWith('APT-')) {
      const remote = await apiClient.get<any>(`/appointments/${resolvedId}`);
      if (!isClinicMutationContextValid(ctx)) return null;
      if (remote && remote.id) {
        if (id.startsWith('APT-')) {
          registerBookingRef(id, remote.id);
        }
        const mapped = mapRemoteAppointment(remote);
        if (id.startsWith('APT-') && !mapped.bookingRef) {
          mapped.bookingRef = id;
        }
        const idx = appointmentsState.findIndex((entry) => matchesAppointmentId(entry, mapped.id) || matchesAppointmentId(entry, id));
        if (idx >= 0) {
          appointmentsState = appointmentsState.map((entry, i) => (i === idx ? { ...entry, ...mapped } : entry));
        } else {
          appointmentsState = [mapped, ...appointmentsState];
        }
        emitChange();
        return mapped;
      }
    }
  } catch {
    if (!isClinicMutationContextValid(ctx)) return null;
    // Fall through to full appointments sync if direct fetch fails
  }

  try {
    if (!isClinicMutationContextValid(ctx)) return null;
    await syncWithBackend();
    if (!isClinicMutationContextValid(ctx)) return null;
    const afterSync = findAppointment(appointmentsState, id);
    if (afterSync) return afterSync;
  } catch { /* ignore */ }
  return null;
};

export const fetchPatientAppointments = async (patientId: string): Promise<AppointmentRecord[]> => {
  const normalizedId = patientId.trim();
  if (!normalizedId || !hasAuthToken()) {
    return appointmentsState.filter(
      (a) => a.patientId === normalizedId || a.patientId?.toLowerCase() === normalizedId.toLowerCase()
    );
  }
  try {
    const remote = await apiClient.get<any[]>(`/appointments?patientId=${encodeURIComponent(normalizedId)}`);
    if (Array.isArray(remote)) {
      const mapped = remote.map(mapRemoteAppointment);
      const mappedById = new Map(mapped.map((m) => [m.backendId || m.id, m]));
      const retained = appointmentsState.filter((a) => !mappedById.has(a.backendId || a.id));
      appointmentsState = [...mapped, ...retained];
      emitChange();
      return mapped;
    }
  } catch (err) {
    console.warn('[clinicStore] fetchPatientAppointments failed:', err);
  }
  return appointmentsState.filter(
    (a) => a.patientId === normalizedId || a.patientId?.toLowerCase() === normalizedId.toLowerCase()
  );
};

const sanitizeTreatmentStagesForDto = (
  stages: {
    stageNumber: number;
    name: string;
    targetDate?: string;
    items: {
      procedureCode?: string;
      procedureName: string;
      category: string;
      toothNumber?: string;
      surface?: string;
      quantity?: number;
      unitFee: number;
      discount?: number;
      notes?: string;
    }[];
  }[] = [],
) =>
  stages.map((st, idx) => ({
    stageNumber: Number(st.stageNumber) > 0 ? Number(st.stageNumber) : idx + 1,
    name: String(st.name || '').trim(),
    ...(st.targetDate ? { targetDate: String(st.targetDate).slice(0, 10) } : {}),
    items: (Array.isArray(st.items) ? st.items : []).map((it) => ({
      ...(it.procedureCode ? { procedureCode: String(it.procedureCode).trim() } : {}),
      procedureName: String(it.procedureName || '').trim(),
      category: String(it.category || 'General').trim(),
      ...(it.toothNumber ? { toothNumber: String(it.toothNumber).trim() } : {}),
      ...(it.surface ? { surface: String(it.surface).trim() } : {}),
      quantity: Number(it.quantity) > 0 ? Number(it.quantity) : 1,
      unitFee: Number(it.unitFee) >= 0 ? Number(it.unitFee) : 0,
      ...(it.discount !== undefined && it.discount !== null ? { discount: Math.max(0, Number(it.discount) || 0) } : {}),
      ...(it.notes ? { notes: String(it.notes).trim() } : {}),
    })),
  }));

const validateTreatmentPlanClientStages = (
  title: string | undefined,
  stages: { stageNumber?: number; name?: string; items?: any[] }[] | undefined,
  requireTitle = true,
) => {
  if (requireTitle && (!title || !title.trim())) {
    throw new Error('Treatment plan title is required.');
  }
  if (!Array.isArray(stages) || stages.length === 0) {
    throw new Error('At least one stage with one procedure is required.');
  }
  const seenStageNumbers = new Set<number>();
  for (const [idx, st] of stages.entries()) {
    const stageNum =
      st.stageNumber !== undefined && st.stageNumber !== null
        ? Number(st.stageNumber)
        : idx + 1;
    if (!Number.isFinite(stageNum) || stageNum < 1) {
      throw new Error('Stage number must be a positive integer.');
    }
    if (seenStageNumbers.has(stageNum)) {
      throw new Error(`Duplicate stage number (${stageNum}) is not allowed in the same treatment plan.`);
    }
    seenStageNumbers.add(stageNum);
    if (!st.name || !String(st.name).trim()) {
      throw new Error(`Stage ${stageNum} must have a valid name.`);
    }
    if (!Array.isArray(st.items) || st.items.length === 0) {
      throw new Error(`Stage "${String(st.name).trim()}" must contain at least one procedure.`);
    }
    const seenProcedures = new Set<string>();
    for (const it of st.items) {
      const procName = String(it.procedureName || '').trim();
      if (!procName) {
        throw new Error(`Every procedure in stage "${String(st.name).trim()}" must have a procedure name.`);
      }
      if (it.category !== undefined && it.category !== null && !String(it.category).trim()) {
        throw new Error(`Procedure "${procName}" must have a clinical category.`);
      }
      const tooth = String(it.toothNumber || '').trim().toLowerCase();
      const surface = String(it.surface || '').trim().toLowerCase();
      const dupKey = `${procName.toLowerCase()}::${tooth}::${surface}`;
      if (seenProcedures.has(dupKey)) {
        throw new Error(
          `Duplicate procedure "${procName}"${tooth ? ` on tooth #${it.toothNumber}` : ''} in stage "${String(st.name).trim()}".`,
        );
      }
      seenProcedures.add(dupKey);
    }
  }
};

export const mapRemoteTreatmentPlan = (
  tp: any,
  mappedAppts: AppointmentRecord[] = appointmentsState,
): TreatmentPlanRecord => {
  let s: TreatmentPlanRecord['status'] = 'Proposed';
  if (tp.status === 'ACCEPTED') s = 'Accepted';
  else if (tp.status === 'IN_PROGRESS') s = 'In Progress';
  else if (tp.status === 'COMPLETED') s = 'Completed';
  else if (tp.status === 'PENDING') s = 'Pending';
  else if (tp.status === 'REJECTED') s = 'Rejected';
  else if (tp.status === 'CANCELLED') s = 'Cancelled';

  const stages: TreatmentPlanStageRecord[] = Array.isArray(tp.stages)
    ? tp.stages.map((st: any) => ({
      id: st.id,
      treatmentPlanId: st.treatmentPlanId || tp.id,
      stageNumber: st.stageNumber,
      name: st.name,
      status: st.status || 'PLANNED',
      targetDate: st.targetDate ? String(st.targetDate).slice(0, 10) : undefined,
      estimatedCost: Number(st.estimatedCost) || 0,
      items: Array.isArray(st.items)
        ? st.items.map((it: any) => ({
          id: it.id,
          stageId: it.stageId || st.id,
          procedureCode: it.procedureCode,
          procedureName: it.procedureName,
          category: it.category,
          toothNumber: it.toothNumber,
          surface: it.surface,
          quantity: it.quantity || 1,
          unitFee: Number(it.unitFee) || 0,
          discount: Number(it.discount) || 0,
          netFee: Number(it.netFee) || 0,
          status: it.status || 'PENDING',
          notes: it.notes,
        }))
        : [],
    }))
    : [];

  const estimateRevisions: TreatmentEstimateRevisionRecord[] = Array.isArray(tp.estimateRevisions)
    ? tp.estimateRevisions.map((rev: any) => ({
      id: rev.id,
      treatmentPlanId: rev.treatmentPlanId,
      versionNumber: rev.versionNumber,
      revisionReason: rev.revisionReason,
      subtotal: Number(rev.subtotal) || 0,
      discount: Number(rev.discount) || 0,
      tax: Number(rev.tax) || 0,
      totalEstimatedCost: Number(rev.totalEstimatedCost) || 0,
      status: rev.status,
      acceptedAt: rev.acceptedAt,
      acceptedByName: rev.acceptedByName,
      acceptanceMethod: rev.acceptanceMethod,
      isStaffRecorded: rev.isStaffRecorded,
      createdByName: rev.createdByName,
      createdAt: rev.createdAt,
      itemsSnapshot: rev.itemsSnapshot,
    }))
    : [];

  const primaryItem = stages[0]?.items[0];
  const cost = Number(tp.totalEstimatedCost) || Number(tp.subtotal) || 0;
  const linkedAppt = tp.appointmentId
    ? mappedAppts.find((a) => a.id === tp.appointmentId || a.backendId === tp.appointmentId)
    : undefined;
  const resolvedDoctorName = isClinicalDoctorName(tp.doctorName)
    ? tp.doctorName.trim()
    : (linkedAppt && isClinicalDoctorName(linkedAppt.doctor))
      ? linkedAppt.doctor
      : resolvePlanDoctor(
          tp.doctorName,
          tp.patientId,
          tp.patient?.patientCode,
          `${primaryItem?.category || ''} ${primaryItem?.procedureName || ''} ${tp.title || ''}`,
          mappedAppts
        );

  return {
    id: tp.id,
    billingContextOnly: tp.billingContextOnly === true,
    backendId: tp.id,
    clinicId: tp.clinicId,
    planNumber: tp.planNumber || tp.id,
    patientId: tp.patient?.patientCode || tp.patientId,
    patientUuid: tp.patientId,
    title: tp.title || primaryItem?.procedureName || 'Dental Care Plan',
    procedure: tp.title || primaryItem?.procedureName || 'Comprehensive Care Plan',
    category: primaryItem?.category || 'General',
    toothNumber: primaryItem?.toothNumber || '',
    status: s,
    cost,
    doctor: resolvedDoctorName,
    doctorId: tp.doctorId,
    notes: tp.notes || '',
    date: tp.createdAt ? String(tp.createdAt).slice(0, 10) : getTodayDateStr(),
    subtotal: Number(tp.subtotal) || cost,
    discount: Number(tp.discount) || 0,
    tax: Number(tp.tax) || 0,
    totalEstimatedCost: cost,
    currentVersion: tp.currentVersion || 1,
    acceptedVersion: tp.acceptedVersion,
    patientAcceptedAt: tp.patientAcceptedAt,
    patientAcceptedByName: tp.patientAcceptedByName,
    acceptanceMethod: tp.acceptanceMethod,
    isStaffRecorded: tp.isStaffRecorded,
    rejectionReason: tp.rejectionReason,
    origin: tp.origin,
    stages,
    estimateRevisions,
    history: Array.isArray(tp.histories) ? tp.histories : (Array.isArray(tp.history) ? tp.history : []),
    patient: tp.patient,
  };
};

/**
 * Synchronize local clinic store with DocMatrix NestJS/PostgreSQL backend.
 * Overwrites with authoritative database records; never appends mock data.
 */
export const syncWithBackend = async (options?: { force?: boolean }): Promise<void> => {
  if (isDemoSession()) {
    syncStatusState = 'SYNCHRONIZED';
    syncErrorState = null;
    syncErrorStatusState = null;
    syncErrorCodeState = null;
    emitChange();
    return;
  }

  const token = getAuthToken();
  if (!token) {
    syncStatusState = 'IDLE';
    syncErrorState = null;
    syncErrorStatusState = null;
    syncErrorCodeState = null;
    emitChange();
    return;
  }

  if (pendingAppointmentMutations.size) return;

  if (!options?.force && inFlightSyncPromise) {
    return inFlightSyncPromise;
  }

  const syncVersion = ++currentSyncVersion;
  syncStatusState = 'LOADING';
  syncErrorState = null;
  syncErrorStatusState = null;
  syncErrorCodeState = null;
  emitChange();

  const user = getPermissionUser();
  const allowed = (operation: Parameters<typeof canClinic>[1]) => canClinic(user, operation);

  const runSync = async (): Promise<void> => {
    try {
    const [
      remotePatients,
      remoteAppts,
      remoteCharts,
      remoteDocs,
      remoteConsents,
      remoteEnquiries,
      remotePrescriptions,
      remoteClinicalNotes,
      remoteTreatmentPlans,
      remoteInvoices,
      schedulingConfig,
    ] = await Promise.all([
      allowed('patient.read') ? apiClient.get<any[]>('/patients?includeArchived=true') : [],
      allowed('appointment.read') ? apiClient.get<any[]>('/appointments') : [],
      allowed('clinical.read') ? apiClient.get<Record<string, Record<number, { condition: string; notes?: string }>>>('/clinical/tooth-charts') : {},
      allowed('document.read') ? apiClient.get<any[]>('/clinical/documents') : [],
      allowed('consent.read') ? apiClient.get<any[]>('/clinical/consents') : [],
      allowed('appointment.schedule') ? apiClient.get<any[]>('/enquiries') : [],
      allowed('clinical.read') ? apiClient.get<any[]>('/prescriptions') : [],
      allowed('clinical.read') ? apiClient.get<any[]>('/clinical-notes') : [],
      allowed('treatment.read') ? apiClient.get<any>('/treatment-plans')
        : allowed('billing.invoice.read') ? apiClient.get<any[]>('/billing/treatment-plans') : [],
      allowed('billing.invoice.read') ? billingApi.getAllInvoices(100) : { data: [] },
      allowed('appointment.read') ? apiClient.get<any>('/appointments/scheduling-config') : {},
    ]);

    // Also trigger master billing data sync (tariffs, expenses) in background
    import('./billingStore')
      .then(({ syncBillingMasterData }) => syncBillingMasterData())
      .catch((e) => console.warn('[clinicStore] syncBillingMasterData failed:', e));

    if (syncVersion !== currentSyncVersion) return;
    setAppointmentScheduleConfig(schedulingConfig);

    const mappedPatients: PatientRecord[] = Array.isArray(remotePatients)
      ? remotePatients.map((p: any) => ({
          id: p.patientCode || p.id,
          backendId: p.id,
          firstName: p.firstName,
          lastName: p.lastName,
          age: computeAgeFromDob(p.dateOfBirth, p.age) || '30',
          dateOfBirth: p.dateOfBirth || '',
          gender: (p.gender || 'other').toLowerCase(),
          mobile: p.mobile,
          countryCode: p.countryCode || '+91',
          email: p.email || '',
          language: 'English',
          city: p.city || '',
          state: p.state || '',
          postalCode: p.postalCode || '',
          address: p.address || '',
          emergencyName: p.emergencyName || '',
          emergencyPhone: p.emergencyPhone || '',
          relationship: p.relationship || '',
          allergies: p.medicalSafetyAlerts?.allergies ? 'yes' : 'no',
          allergiesDetails: p.medicalSafetyAlerts?.allergies || '',
          medications: p.medicalSafetyAlerts?.medications ? 'yes' : 'no',
          medicationsDetails: p.medicalSafetyAlerts?.medications || '',
          conditions: p.medicalSafetyAlerts?.conditions ? 'yes' : 'no',
          conditionsDetails: p.medicalSafetyAlerts?.conditions || '',
          createdAt: p.createdAt || new Date().toISOString(),
        }))
      : [];

    const mappedAppts: AppointmentRecord[] = Array.isArray(remoteAppts)
      ? remoteAppts.map((a: any) => mapRemoteAppointment(a))
      : [];

    const mappedDocs: PatientDocumentRecord[] = Array.isArray(remoteDocs)
      ? remoteDocs.map((d: any) => ({
        id: d.id,
        patientId: d.patientId,
        title: d.title,
        category: d.category,
        fileName: d.fileName,
        fileSize: d.fileSize,
        uploadDate: d.uploadDate || d.createdAt?.slice(0, 10) || new Date().toISOString().slice(0, 10),
        doctor: d.doctor || d.doctorName || 'Unassigned',
        url: d.signedUrl || d.previewUrl || d.downloadUrl,
        downloadUrl: d.downloadUrl,
        previewUrl: d.previewUrl,
        signedUrl: d.signedUrl,
        mimeType: d.mimeType,
      }))
      : [];

    const mappedConsents: PatientConsentRecord[] = Array.isArray(remoteConsents)
      ? remoteConsents.map((c: any) => mapRemoteConsent(c))
      : [];

    // Authoritative backend data: strictly assign (no dummy records retained)
    const mappedEnquiries: EnquiryRecord[] = Array.isArray(remoteEnquiries)
      ? remoteEnquiries.map((e: any) => ({
        id: e.id,
        name: e.name,
        phone: e.phone || '',
        email: e.email || '',
        request: e.request,
        status: (e.status || 'PENDING') as any,
        notes: e.notes || '',
        createdAt: e.createdAt || new Date().toISOString(),
      }))
      : [];

    const mappedPrescriptions: PrescriptionRecord[] = Array.isArray(remotePrescriptions)
      ? remotePrescriptions.map((p: any) => ({
        id: p.id,
        clinicId: p.clinicId,
        patientId: p.patientId,
        doctorId: p.doctorId,
        prescriptionNumber: p.prescriptionNumber,
        clinicalNoteId: p.clinicalNoteId,
        diagnosis: p.diagnosis,
        clinicalNotes: p.clinicalNotes || '',
        status: p.status,
        prescribedAt: p.prescribedAt || p.createdAt,
        finalizedAt: p.finalizedAt,
        finalizedById: p.finalizedById,
        cancelledAt: p.cancelledAt,
        cancelledById: p.cancelledById,
        cancellationReason: p.cancellationReason,
        createdAt: p.createdAt,
        items: Array.isArray(p.items)
          ? p.items.map((it: any) => ({
            id: it.id,
            prescriptionId: it.prescriptionId,
            medicineName: it.medicineName,
            strength: it.strength || '',
            dosage: it.dosage,
            route: it.route || 'Oral',
            frequency: it.frequency,
            duration: it.duration,
            quantity: it.quantity,
            instructions: it.instructions || '',
          }))
          : [],
        patient: p.patient
          ? {
            id: p.patient.id,
            patientCode: p.patient.patientCode,
            firstName: p.patient.firstName,
            lastName: p.patient.lastName,
            gender: p.patient.gender,
            dateOfBirth: p.patient.dateOfBirth,
            mobile: p.patient.mobile,
            medicalSafetyAlerts: Array.isArray(p.patient.medicalSafetyAlerts)
              ? p.patient.medicalSafetyAlerts
              : [],
          }
          : undefined,
        doctor: p.doctor
          ? {
            id: p.doctor.id,
            fullName: p.doctor.fullName,
            email: p.doctor.email,
            role: p.doctor.role,
          }
          : undefined,
      }))
      : [];

    const mappedClinicalNotes: ClinicalNoteRecord[] = Array.isArray(remoteClinicalNotes)
      ? remoteClinicalNotes.map(mapRemoteClinicalNote)
      : [];

    const rawPlansList = Array.isArray(remoteTreatmentPlans)
      ? remoteTreatmentPlans
      : (Array.isArray(remoteTreatmentPlans?.items) ? remoteTreatmentPlans.items : []);

    const mappedTreatmentPlans: TreatmentPlanRecord[] = rawPlansList.map((tp: any) =>
      mapRemoteTreatmentPlan(tp, mappedAppts)
    );

    const rawInvoicesList = Array.isArray(remoteInvoices?.data)
      ? remoteInvoices.data
      : (Array.isArray(remoteInvoices) ? remoteInvoices : []);

    const mappedInvoices: InvoiceRecord[] = rawInvoicesList.map(normalizeBackendInvoice);

    const inFlightAppts = appointmentsState.filter(
      (a) => (a as any)._syncing && !mappedAppts.some((m) => matchesAppointmentId(m, a.id) || (a.bookingRef && matchesAppointmentId(m, a.bookingRef)))
    );

    patientsState = mappedPatients;
    if (pendingAppointmentMutations.size) return;
    appointmentsState = [...inFlightAppts, ...mappedAppts];
    toothChartsState = remoteCharts && typeof remoteCharts === 'object' ? (remoteCharts as ClinicToothCharts) : {};
    patientDocumentsState = mappedDocs;
    patientConsentsState = mappedConsents;
    enquiriesState = mappedEnquiries;
    prescriptionsState = mappedPrescriptions;
    clinicalNotesState = mappedClinicalNotes;
    treatmentPlansState = mappedTreatmentPlans;
    invoicesState = mappedInvoices;

    syncStatusState = 'SYNCHRONIZED';
    syncErrorState = null;
    syncErrorStatusState = null;
    syncErrorCodeState = null;
    lastSyncTimeState = new Date().toISOString();
    emitChange();
  } catch (err: any) {
    if (syncVersion !== currentSyncVersion) return;
    const status =
      typeof err?.status === 'number'
        ? err.status
        : typeof err?.response?.status === 'number'
          ? err.response.status
          : null;
    const isAuthError =
      status === 401 ||
      err?.message?.includes('401') ||
      err?.message?.toLowerCase().includes('unauthorized');

    syncErrorStatusState = status;
    syncErrorCodeState = typeof err?.code === 'string' ? err.code : null;
    if (isAuthError) {
      syncStatusState = 'AUTH_EXPIRED';
      syncErrorState = 'Authentication session expired. Please log in again.';
    } else {
      syncStatusState = 'FAILED';
      syncErrorState = err?.message || 'Data synchronization failed';
    }
    emitChange();
    console.warn('[clinicStore] syncWithBackend failed:', err);
  }
  };

  const promise = runSync().finally(() => {
    if (inFlightSyncPromise === promise) {
      inFlightSyncPromise = null;
    }
  });
  inFlightSyncPromise = promise;
  return promise;
};

export const reportPersistenceFailure = (operation: string, error: any) => {
  syncStatusState = 'FAILED';
  syncErrorState = `${operation} was not saved. ${error?.message || 'Please retry.'}`;
  emitChange();
};

export const dismissSyncError = (): void => {
  syncErrorState = null;
  syncErrorStatusState = null;
  syncErrorCodeState = null;
  syncStatusState = lastSyncTimeState ? 'SYNCHRONIZED' : 'IDLE';
  emitChange();
};

export const retrySync = async (): Promise<void> => {
  return syncWithBackend({ force: true });
};

export const getSyncStatus = (): { status: SyncStatus; error: string | null; errorStatus: number | null; errorCode: string | null; lastSyncTime: string | null } => {
  return {
    status: syncStatusState,
    error: syncErrorState,
    errorStatus: syncErrorStatusState,
    errorCode: syncErrorCodeState,
    lastSyncTime: lastSyncTimeState,
  };
};

// ─────────────────────────────────────────────────────────────────────────────
// 1. AVAILABILITY CHECKING & CONFLICT PREVENTION
// ─────────────────────────────────────────────────────────────────────────────

export interface AvailabilityResult {
  available: boolean
  reason?: string
}

export const checkDentistAvailability = (
  doctorName: string,
  date: string,
  time: string,
  durationMinutes = 30,
  excludeAppointmentId?: string,
  requestedChair?: string,
  priority: AppointmentPriority = 'normal'
): AvailabilityResult => {
  const dentist = DENTISTS.find((d) => d.name.trim().toLowerCase() === doctorName.trim().toLowerCase())
  const [h, m] = time.split(':').map(Number)
  const start = h * 60 + m
  const requestedDate = new Date(`${date}T12:00:00Z`)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time) || !Number.isInteger(durationMinutes) || durationMinutes < 5 || durationMinutes > 1440 || !Number.isFinite(requestedDate.getTime()) || requestedDate.toISOString().slice(0, 10) !== date) return { available: false, reason: 'Enter a valid date, time and duration.' }
  const chair = requestedChair || dentist?.chair
  const requestedStart = Date.parse(`${date}T${time}:00Z`) / 60000
  const conflict = appointmentsState.find(a => !matchesAppointmentId(a, excludeAppointmentId || '') && !['cancelled', 'no-show'].includes(a.status) &&
    (a.doctor.trim().toLowerCase() === doctorName.trim().toLowerCase() || !!chair && a.chair === chair) &&
    requestedStart < Date.parse(`${a.date}T${a.time}:00Z`) / 60000 + (a.durationMinutes || 30) && requestedStart + durationMinutes > Date.parse(`${a.date}T${a.time}:00Z`) / 60000)
  if (conflict) return { available: false, reason: `Doctor or chair already has appointment (${conflict.id}) at ${conflict.time}.` }

  // Enforce lunch break for all doctors in both authenticated and demo modes
  const [lunchStartH, lunchStartM] = (dentist?.lunchStart || '13:00').split(':').map(Number)
  const [lunchEndH, lunchEndM] = (dentist?.lunchEnd || '14:00').split(':').map(Number)
  const lunchStartMin = lunchStartH * 60 + lunchStartM
  const lunchEndMin = lunchEndH * 60 + lunchEndM
  if (start < lunchEndMin && start + durationMinutes > lunchStartMin) {
    return {
      available: false,
      reason: `${dentist?.name || doctorName} has a scheduled lunch & break between ${dentist?.lunchStart || '13:00'} and ${dentist?.lunchEnd || '14:00'}.`,
    }
  }

  if (priority === 'emergency') return { available: true }
  if (isAuthenticatedClinic() || !dentist) {
    const hours = clinicHours(date)
    if (!hours) return { available: false, reason: 'The clinic is closed at this time.' }
    if (start < hours[0] || start + durationMinutes > hours[1]) return { available: false, reason: 'Appointment falls outside clinic working hours.' }
    return { available: true }
  }
  // Check day of week
  const parsedDate = new Date(`${date}T12:00:00`)
  const dayOfWeek = parsedDate.getDay() // 0 = Sunday
  if (!dentist.workingDays.includes(dayOfWeek)) {
    const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
    return { available: false, reason: `${dentist.name} does not work on ${days[dayOfWeek]}s.` }
  }

  // Check leave dates
  if (dentist.leaveDates.includes(date)) {
    return { available: false, reason: `${dentist.name} is on approved leave on ${date}.` }
  }

  // Convert time to minutes from midnight
  const [hour, min] = time.split(':').map(Number)
  const reqStart = hour * 60 + min
  const reqEnd = reqStart + durationMinutes

  const [shiftStartH, shiftStartM] = dentist.shiftStart.split(':').map(Number)
  const [shiftEndH, shiftEndM] = dentist.shiftEnd.split(':').map(Number)
  const shiftStart = shiftStartH * 60 + shiftStartM
  const shiftEnd = shiftEndH * 60 + shiftEndM

  if (reqStart < shiftStart || reqEnd > shiftEnd) {
    return {
      available: false,
      reason: `Outside working hours (${dentist.shiftStart} - ${dentist.shiftEnd}).`
    }
  }

  return { available: true }
}

// ─────────────────────────────────────────────────────────────────────────────
// 2. APPOINTMENT BOOKING & RESCHEDULING
// ─────────────────────────────────────────────────────────────────────────────

export const bookAppointment = (data: {
  patientId: string
  doctor: string
  chair?: string
  treatmentType?: string
  visitType: string
  date: string
  time: string
  durationMinutes?: number
  priority?: AppointmentPriority
  notes?: string
  revisitOfId?: string
  bookingRef?: string
}): AppointmentRecord => {
  if (isAuthenticatedClinic() && !canClinic(getPermissionUser(), 'appointment.schedule')) throw new Error('Your role cannot book appointments.');
  if (data.revisitOfId) {
    const previous = findAppointment(appointmentsState, data.revisitOfId);
    if (!previous || previous.status !== 'completed' || previous.patientId !== data.patientId) throw new Error('Select a completed visit for the same patient before booking a revisit.');
  }
  const dentist = DENTISTS.find((d) => d.name === data.doctor)
  const chair = data.chair || dentist?.chair || 'Chair 1'
  const mutationSession = getClinicMutationVersion();
  const localId = data.bookingRef || generateBookingRef()

  const newAppt: AppointmentRecord = {
    id: localId,
    bookingRef: localId,
    revisitOfId: data.revisitOfId,
    revision: 0,
    patientId: data.patientId,
    doctor: data.doctor,
    chair,
    treatmentType: data.treatmentType || data.visitType,
    visitType: data.visitType,
    date: data.date,
    time: data.time,
    durationMinutes: data.durationMinutes || 30,
    status: 'scheduled',
    priority: data.priority || 'normal',
    notes: data.notes || '',
    statusHistory: [
      {
        status: 'scheduled',
        timestamp: new Date().toISOString(),
        note: 'Appointment booked.'
      }
    ],
    createdAt: new Date().toISOString()
  }

  appointmentsState = [newAppt, ...appointmentsState]
  emitChange()

  // Background sync to backend if authenticated
  try {
    const token = typeof browserSessionStorage !== 'undefined'
      ? (browserSessionStorage.getItem('docmatrix_auth_token') || browserLocalStorage.getItem('docmatrix_auth_token'))
      : null;
    if (token && isAuthenticatedClinic()) {
      (newAppt as any)._syncing = true;
      const syncTask = async () => {
        const patient = patientsState.find((p) => p.id === data.patientId || p.backendId === data.patientId) as any;
        if (patient?._syncPromise) {
          await patient._syncPromise;
        }
        const targetPatientId = patient?.backendId || patient?.id || data.patientId;

        if (getClinicMutationVersion() !== mutationSession) throw new Error('Session changed.');
        const created = await apiClient.post('/appointments', {
          bookingRef: localId,
          revisitOfId: data.revisitOfId,
          patientId: targetPatientId,
          doctorName: data.doctor,
          chair,
          treatmentType: data.treatmentType || data.visitType,
          visitType: data.visitType,
          date: data.date,
          time: data.time,
          durationMinutes: data.durationMinutes || 30,
          priority: data.priority || 'normal',
          notes: data.notes || '',
        });
        if (getClinicMutationVersion() !== mutationSession) throw new Error('Session changed.');
        if (!created?.id) throw new Error('Appointment saving was not confirmed.');
        currentSyncVersion++;
        (newAppt as any)._syncing = false;
        if (created?.id) {
          registerBookingRef(localId, created.id);
          Object.assign(newAppt, mapRemoteAppointment(created));
          newAppt.backendId = created.id;
          newAppt.bookingRef = localId;
          if (created.id !== newAppt.id) {
            newAppt.id = created.id;
          }
          // Deduplicate in case syncWithBackend already fetched created.id
          const seen = new Set<string>();
          appointmentsState = appointmentsState
            .map((entry) =>
              entry === newAppt || entry.id === localId || entry.bookingRef === localId || entry.id === created.id
                ? { ...entry, ...newAppt, id: created.id, backendId: created.id, bookingRef: localId }
                : entry
            )
            .filter((entry) => {
              const key = entry.backendId || entry.id;
              if (seen.has(key)) return false;
              seen.add(key);
              return true;
            });
          if (Array.isArray(created.generatedConsents) && created.generatedConsents.length > 0) {
            for (const gc of created.generatedConsents) {
              upsertPatientConsentRecord(mapRemoteConsent(gc));
            }
          }
          emitChange();
        }
        return created;
      };

      const syncPromise = syncTask().catch((err) => {
        (newAppt as any)._syncing = false;
        if (getClinicMutationVersion() === mutationSession) {
          appointmentsState = appointmentsState.filter(a => a !== newAppt && a.bookingRef !== localId);
          reportPersistenceFailure('Appointment booking', err);
        }
        throw err;
      });
      (newAppt as any)._syncPromise = syncPromise;
      void syncPromise.catch(() => {});
    } else {
      // Offline / demo mode: auto-generate consent locally for consent-required procedures
      autoGenerateLocalConsentForAppointment(newAppt);
    }
  } catch { /* ignore */ }

  return newAppt
}

const pendingAppointmentMutations = new Set<string>();

export const rescheduleAppointment = (
  appointmentId: string, newDate: string, newTime: string, reason: string
): { success: boolean; error?: string; _syncPromise?: Promise<void> } => {
  const context = getClinicMutationVersion();
  const appt = findAppointment(appointmentsState, appointmentId);
  if (!appt) return { success: false, error: 'Appointment not found.' };
  if (isAuthenticatedClinic() && !canClinic(getPermissionUser(), 'appointment.schedule')) return { success: false, error: 'Your role cannot reschedule appointments.' };
  if (!canRescheduleAppointment(appt.status)) return { success: false, error: 'Only upcoming appointments can be rescheduled. Book a separate revisit for a completed visit.' };
  if ((appt as any)._syncing || pendingAppointmentMutations.has(appt.id) || (hasAuthToken() && !appt.backendId && appt.id.startsWith('APT-'))) return { success: false, error: 'This appointment is still saving. Please wait and try again.' };
  if (appt.date === newDate && appt.time === newTime) return { success: true };
  const available = checkDentistAvailability(appt.doctor, newDate, newTime, appt.durationMinutes || 30, appt.id, appt.chair, appt.priority);
  if (!available.available) return { success: false, error: available.reason };
  const resolvedReason = reason.trim();
  if (!resolvedReason) return { success: false, error: 'Enter a reason for rescheduling.' };
  const timestamp = new Date().toISOString();
  const next = { ...appt, date: newDate, time: newTime,
    rescheduleHistory: [...(appt.rescheduleHistory || []), { previousDate: appt.date, previousTime: appt.time, newDate, newTime, reason: resolvedReason, changedAt: timestamp }],
    statusHistory: [...(appt.statusHistory || []), { status: appt.status, timestamp, note: resolvedReason }] };
  const apply = (remote?: any) => {
    if (getClinicMutationVersion() !== context) throw new Error('Session changed.');
    currentSyncVersion++;
    appointmentsState = appointmentsState.map(a => matchesAppointmentId(a, appointmentId) ? remote?.id ? { ...next, ...mapRemoteAppointment(remote) } : next : a);
    emitChange();
  };
  if (!hasAuthToken()) { apply(); return { success: true }; }
  pendingAppointmentMutations.add(appt.id);
  const persistence = apiClient.patch(`/appointments/${appt.backendId || appt.id}`, { date: newDate, time: newTime, reason: resolvedReason, expectedRevision: appt.revision ?? 0 })
    .then(remote => { apply(remote); })
    .catch(error => { if (getClinicMutationVersion() === context) reportPersistenceFailure('Appointment reschedule', error); throw error; })
    .finally(() => { pendingAppointmentMutations.delete(appt.id); });
  void persistence.catch(() => {});
  return { success: true, _syncPromise: persistence };
}

export const cancelAppointment = (appointmentId: string, reason: string) => cancelAppointmentPersisted(appointmentId, reason);

export async function cancelAppointmentPersisted(appointmentId: string, reason: string): Promise<boolean> {
  if (!reason.trim()) throw new Error('Enter a reason for cancellation.');
  await updateAppointmentStatus(appointmentId, 'cancelled', reason.trim());
  return true;
}

type AppointmentCompletedListener = (appointment: AppointmentRecord) => void
const appointmentCompletedListeners = new Set<AppointmentCompletedListener>()

export const onAppointmentCompleted = (listener: AppointmentCompletedListener) => {
  appointmentCompletedListeners.add(listener)
  return () => {
    appointmentCompletedListeners.delete(listener)
  }
}

export const triggerAppointmentCompleted = (appointment: AppointmentRecord) => {
  appointmentCompletedListeners.forEach((listener) => {
    try {
      listener(appointment)
    } catch (err) {
      console.error('[clinicStore] error in appointment completed listener:', err)
    }
  })
}

export const updateAppointmentStatus = (appointmentId: string, status: AppointmentStatus, note?: string): Promise<AppointmentRecord> => {
  if (isAuthenticatedClinic()) {
    const operation = ['in-progress', 'completed'].includes(status) ? 'appointment.consult' : status === 'checked-in' ? 'appointment.check_in' : 'appointment.schedule';
    if (!canClinic(getPermissionUser(), operation)) throw new Error('Your role cannot change this appointment status.');
  }
  const context = getClinicMutationVersion();
  const appt = findAppointment(appointmentsState, appointmentId);
  if (!appt) throw new Error('Appointment not found.');
  if (!canTransitionAppointment(appt.status, status)) throw new Error(`Cannot change ${appt.status} to ${status}.`);
  if (status === appt.status) return Promise.resolve(appt);
  if (status === 'cancelled' && !note?.trim()) throw new Error('Enter a reason for cancellation.');
  if ((appt as any)._syncing || pendingAppointmentMutations.has(appt.id)) throw new Error('This appointment is still saving.');
  const time = getClinicNow().time;
  const next: AppointmentRecord = { ...appt, status,
    ...(status === 'checked-in' ? { checkInTime: time } : {}),
    ...(status === 'in-progress' ? { consultationStartTime: time } : {}),
    ...(status === 'completed' ? { completedTime: time } : {}),
    ...(status === 'cancelled' ? { cancellationReason: note!.trim() } : {}),
    statusHistory: [...(appt.statusHistory || []), { status, timestamp: new Date().toISOString(), note: note || `Status updated to ${status}` }] };
  const apply = (remote?: any) => {
    if (getClinicMutationVersion() !== context) throw new Error('Session changed.');
    const confirmed = remote?.id ? { ...next, ...mapRemoteAppointment(remote) } : next;
    currentSyncVersion++;
    appointmentsState = appointmentsState.map(a => matchesAppointmentId(a, appointmentId) ? confirmed : a);
    emitChange();
    if (status === 'completed') triggerAppointmentCompleted(confirmed);
    return confirmed;
  };
  if (!hasAuthToken()) return Promise.resolve(apply());
  if (!appt.backendId && appt.id.startsWith('APT-')) throw new Error('Wait for the appointment to finish saving.');
  pendingAppointmentMutations.add(appt.id);
  const persistence = apiClient.patch(`/appointments/${appt.backendId || appt.id}`, { status, reason: note, expectedRevision: appt.revision ?? 0 })
    .then(apply).catch(error => { if (getClinicMutationVersion() === context) reportPersistenceFailure('Appointment status change', error); throw error; })
    .finally(() => { pendingAppointmentMutations.delete(appt.id); });
  void persistence.catch(() => {});
  return persistence;
}

export const generateNextPatientId = (existingPatients: PatientRecord[] = patientsState): string => {
  const idSet = new Set(
    (existingPatients || [])
      .map((p) => (p.id || '').trim().toUpperCase())
      .filter(Boolean)
  );
  let seq = 1;
  while (idSet.has(`PAT-${String(seq).padStart(3, '0')}`)) {
    seq++;
  }
  return `PAT-${String(seq).padStart(3, '0')}`;
};

// ─────────────────────────────────────────────────────────────────────────────
// 3. WALK-INS & LIVE QUEUE MANAGEMENT
// ─────────────────────────────────────────────────────────────────────────────

export const registerWalkIn = async (data: {
  patientName: string
  mobile: string
  gender: string
  age: string
  dateOfBirth?: string
  complaint: string
  doctor: string
  priority: AppointmentPriority
  bookingRef?: string
}): Promise<AppointmentRecord> => {
  if (isAuthenticatedClinic() && !canClinic(getPermissionUser(), 'appointment.schedule')) throw new Error('Your role cannot register walk-in appointments.');
  const [firstName, ...rest] = data.patientName.split(' ')
  const lastName = rest.join(' ') || ''

  // Look for existing patient or create quick record
  const context = getClinicMutationVersion();
  const mobile = data.mobile.replace(/\D/g, '');
  const matches = patientsState.filter(p => p.mobile.replace(/\D/g, '') === mobile);
  if (matches.length > 1) throw new Error('Several patients share this phone number. Register the appointment from the correct patient profile.');
  const normalizeName = (name: string) => name.trim().replace(/\s+/g, ' ').toLowerCase();
  if (matches.length === 1 && normalizeName(`${matches[0].firstName} ${matches[0].lastName || ''}`) !== normalizeName(data.patientName)) throw new Error('This phone belongs to a differently named patient. Use the correct patient profile or full registration; phone numbers alone do not identify a patient.');
  let patient = matches[0];
  if (!patient) {
    patient = {
      id: generateNextPatientId(patientsState),
      firstName: firstName || 'Walk-in',
      lastName: lastName || 'Patient',
      age: data.dateOfBirth ? computeAgeFromDob(data.dateOfBirth) : data.age || '',
      dateOfBirth: data.dateOfBirth || '',
      gender: data.gender || 'other',
      mobile: data.mobile || '',
      countryCode: '+91',
      email: '',
      language: 'English',
      city: 'Local',
      state: '',
      postalCode: '',
      address: 'Walk-in registered at reception',
      emergencyName: '',
      emergencyPhone: '',
      relationship: '',
      allergies: 'unknown',
      allergiesDetails: '',
      medications: 'unknown',
      medicationsDetails: '',
      conditions: 'unknown',
      conditionsDetails: '',
      createdAt: new Date().toISOString()
    }
    if (hasAuthToken()) {
      if (!verifiedBirthDate(data.dateOfBirth)) throw new Error('Enter a verified date of birth for this new patient.');
      const created: any = await apiClient.post('/patients', { firstName: patient.firstName, lastName: patient.lastName, mobile: data.mobile, dateOfBirth: data.dateOfBirth, gender: (data.gender || 'UNDISCLOSED').toUpperCase() });
      if (!created?.id || !created?.patientCode) throw new Error('Patient creation was not confirmed. Check the patient list before retrying.');
      if (context !== getClinicMutationVersion()) throw new Error('Session changed.');
      patient.backendId = created.id; patient.id = created.patientCode;
    }
    patientsState = [patient, ...patientsState]
  }

  const dentist = DENTISTS.find((d) => d.name === data.doctor)
  const token = `${CLINIC_CONFIG.walkInTokenPrefix}${walkInCounter++}`
  const currentTime = getClinicNow().time
  const localId = data.bookingRef || generateBookingRef()

  const walkInAppt: AppointmentRecord = {
    id: localId,
    bookingRef: localId,
    patientId: patient.id,
    doctor: data.doctor,
    chair: dentist?.chair || 'Chair 1',
    treatmentType: data.complaint || 'General Dental Consultation',
    visitType: 'Walk-in',
    date: getTodayDateStr(),
    time: currentTime,
    durationMinutes: 30,
    status: 'checked-in',
    priority: data.priority,
    isWalkIn: true,
    queueToken: token,
    checkInTime: currentTime,
    notes: `Walk-in complaint: ${data.complaint}`,
    statusHistory: [
      {
        status: 'checked-in',
        timestamp: new Date().toISOString(),
        note: `Registered as walk-in with token ${token}.`
      }
    ],
    createdAt: new Date().toISOString()
  }



  if (hasAuthToken()) {
    const created: any = await apiClient.post('/appointments', {
      patientId: patient.backendId || patient.id, doctorName: data.doctor, chair: walkInAppt.chair, bookingRef: localId,
      treatmentType: data.complaint || 'General Dental Consultation', visitType: 'Walk-In Consultation',
      date: getTodayDateStr(), time: currentTime, durationMinutes: 30, status: 'checked-in',
      priority: data.priority || 'normal', isWalkIn: true,
    });
    if (!created?.id) throw new Error('Appointment saving was not confirmed. Check the queue before retrying.');
    Object.assign(walkInAppt, mapRemoteAppointment(created));
    walkInAppt.backendId = created.id; walkInAppt.id = created.id;
  }
  if (context !== getClinicMutationVersion()) throw new Error('Session changed.');
  currentSyncVersion++;
  appointmentsState = [walkInAppt, ...appointmentsState.filter(a => a.id !== walkInAppt.id)]; emitChange();
  return walkInAppt;
}

// ─────────────────────────────────────────────────────────────────────────────
// 4. REMINDERS & WHATSAPP
// ─────────────────────────────────────────────────────────────────────────────

const resolveActiveClinicName = (): string => {
  try {
    const rawUser =
      browserSessionStorage.getItem('docmatrix_auth_user') ||
      browserLocalStorage.getItem('docmatrix_auth_user')
    if (rawUser) {
      const parsed = JSON.parse(rawUser)
      if (parsed?.clinicName) return parsed.clinicName
      if (parsed?.clinic?.name) return parsed.clinic.name
    }
  } catch { /* fallback to default */ }
  return CLINIC_CONFIG.clinicName
}

export const generateWhatsAppMessage = (
  type: 'confirmation' | 'reminder_24h' | 'reminder_2h' | 'recall' | 'call_in',
  appointment: AppointmentRecord,
  patient: PatientRecord
): string => {
  const patientName = `${patient.firstName} ${patient.lastName}`.trim() || 'Patient'
  const clinic = resolveActiveClinicName()
  const date = appointment.date
  const time = appointment.time
  const doctor = appointment.doctor
  const treatment = appointment.treatmentType || appointment.visitType

  if (type === 'call_in') {
    return `Hello ${patientName}, your turn has arrived at ${clinic}. The doctor is ready to see you. Please proceed to the consultation room. Thank you!`
  } else if (type === 'confirmation') {
    return `Hello ${patientName}, your appointment at *${clinic}* is CONFIRMED!\n\n📅 Date: ${date}\n⏰ Time: ${time}\n👨‍⚕️ Doctor: ${doctor}\n🦷 Treatment: ${treatment}\n📍 Address: ${CLINIC_CONFIG.clinicAddress}\n\nTo reschedule or reply, send us a message here. See you soon!`
  } else if (type === 'reminder_24h') {
    return `Reminder from *${clinic}*: Hello ${patientName}, you have an appointment scheduled for TOMORROW (${date}) at ${time} with ${doctor}.\n\nPlease arrive 10 minutes prior. Reply 'CONFIRM' or message us if you need to reschedule.`
  } else if (type === 'reminder_2h') {
    return `Immediate Reminder: Hello ${patientName}, your dental appointment with ${doctor} at *${clinic}* starts in 2 hours (${time}). Please contact ${CLINIC_CONFIG.clinicPhone} if you are delayed.`
  } else {
    return `Hello ${patientName}, it has been 6 months since your last dental visit at *${clinic}*. Routine check-ups help prevent dental complications. Reply here to book your seasonal examination!`
  }
}

export const sendAppointmentReminder = (
  appointmentId: string,
  type: 'confirmation' | '24h' | '2h' | 'whatsapp' | 'call_in'
) => {
  const appt = findAppointment(appointmentsState, appointmentId)
  if (!appt) return

  const patient = patientsState.find((p) => p.id === appt.patientId || p.backendId === appt.patientId)
  const phone = patient?.mobile || CLINIC_CONFIG.clinicPhone

  const reminderLog = {
    type,
    sentAt: new Date().toISOString(),
    recipient: phone
  }

  appointmentsState = appointmentsState.map((entry) => {
    if (!matchesAppointmentId(entry, appointmentId)) return entry
    return {
      ...entry,
      remindersSent: [...(entry.remindersSent || []), reminderLog]
    }
  })

  emitChange()
}

// ─────────────────────────────────────────────────────────────────────────────
// 5. PATIENTS & CLINICAL NOTES HELPERS
// ─────────────────────────────────────────────────────────────────────────────

export const savePatient = (data: Omit<PatientRecord, 'id' | 'createdAt'>): PatientRecord => {
  const ctx = captureClinicMutationContext();
  const trimmedDob = data.dateOfBirth ? String(data.dateOfBirth).trim() : '';
  const trimmedAge = data.age !== undefined && data.age !== null ? String(data.age).trim() : '';
  const computedAge = (trimmedDob ? computeAgeFromDob(trimmedDob) : '') || trimmedAge;
  const newPatient: PatientRecord = {
    ...data,
    dateOfBirth: trimmedDob,
    age: computedAge,
    id: generateNextPatientId(patientsState),
    createdAt: new Date().toISOString()
  }
  patientsState = [newPatient, ...patientsState]
  emitChange()

  // Background sync to backend if authenticated
  try {
    const token = typeof browserSessionStorage !== 'undefined'
      ? (browserSessionStorage.getItem('docmatrix_auth_token') || browserLocalStorage.getItem('docmatrix_auth_token'))
      : null;
    if (token) {
      const parsedAgeNum = trimmedAge !== '' ? Number(trimmedAge) : NaN;
      const numericAge = Number.isFinite(parsedAgeNum) ? Math.round(parsedAgeNum) : undefined;
      const syncPromise = apiClient.post('/patients', {
        patientCode: newPatient.id,
        firstName: data.firstName,
        lastName: data.lastName,
        dateOfBirth: trimmedDob || undefined,
        age: !trimmedDob ? numericAge : undefined,
        gender: (data.gender || 'undisclosed').toUpperCase(),
        mobile: data.mobile || '0000000000',
        countryCode: data.countryCode || '+91',
        email: data.email || undefined,
        city: data.city || undefined,
        state: data.state || undefined,
        postalCode: data.postalCode || undefined,
        address: data.address || undefined,
        emergencyName: data.emergencyName || undefined,
        emergencyPhone: data.emergencyPhone || undefined,
        relationship: data.relationship || undefined,
        medicalSafetyAlerts: {
          allergiesAnswer: data.allergies || 'unknown',
          ...(data.allergies === 'yes' && data.allergiesDetails ? { allergies: data.allergiesDetails } : {}),
          conditionsAnswer: data.conditions || 'unknown',
          ...(data.conditions === 'yes' && data.conditionsDetails ? { conditions: data.conditionsDetails } : {}),
          medicationsAnswer: data.medications || 'unknown',
          ...(data.medications === 'yes' && data.medicationsDetails ? { medications: data.medicationsDetails } : {}),
        },
      }).then((created) => {
        if (!isClinicMutationContextValid(ctx)) return;
        if (created?.id) {
          newPatient.backendId = created.id;
          if (created.patientCode && created.patientCode !== newPatient.id) {
            newPatient.id = created.patientCode;
          }
          emitChange();
        }
      }).catch((err) => {
        if (!isClinicMutationContextValid(ctx)) throw err;
        patientsState = patientsState.filter(patient => patient !== newPatient);
        reportPersistenceFailure('Patient registration', err);
        throw err;
      });
      void syncPromise.catch(() => {});
      (newPatient as any)._syncPromise = syncPromise;
    }
  } catch { /* ignore */ }

  return newPatient
}

// Clinical notes creation moved to end of file (addClinicalNote / saveClinicalNote)

export function normalizeBackendInvoice(inv: BackendInvoice): InvoiceRecord {
  return {
      id: inv.invoiceNumber || inv.id,
      backendId: inv.id,
      patientId: inv.patient?.patientCode || inv.patientId,
      treatmentPlanId: inv.treatmentPlanId || undefined,
      description:
        inv.description ||
        (Array.isArray(inv.items) && inv.items.length > 0
          ? inv.items.map((i: any) => i.name).join(', ')
          : 'Dental Treatment'),
      amount: Number(inv.totalAmount) || 0,
      subtotal: Number(inv.subtotal) || 0,
      discountTotal: Number(inv.discountTotal) || 0,
      taxTotal: Number(inv.taxTotal) || 0,
      status: toFrontendStatus(inv.status),
      createdAt: inv.createdAt || new Date().toISOString(),
      dueDate: inv.dueDate || undefined,
      appointmentId: inv.appointmentId || undefined,
      notes: inv.notes || undefined,
      cancelledAt: inv.cancelledAt || (inv as any).voidedAt || undefined,
      voidedAt: (inv as any).voidedAt || undefined,
      cancellationReason: inv.cancellationReason || (inv as any).voidReason || undefined,
      voidReason: (inv as any).voidReason || undefined,
      cancelledBy: inv.cancelledBy || (inv as any).voidedBy?.fullName || (inv as any).voidedBy?.name || (inv as any).voidedById || undefined,
      items: Array.isArray(inv.items)
        ? inv.items.map((it: any) => ({
          id: it.id,
          serviceId: it.serviceTariffId || undefined,
          treatmentPlanItemId: it.treatmentPlanItemId || undefined,
          name: it.name,
          toothNumber: it.toothNumber || undefined,
          qty: Number(it.quantity) || 1,
          unitPrice: Number(it.unitPrice) || 0,
          discount: Number(it.discount) || 0,
          gstRate: Number(it.gstRate) || 0,
        }))
        : [],
      payments: Array.isArray(inv.payments)
        ? inv.payments.map((p: any) => ({
            id: p.id,
            amount: p.type === 'REFUND' ? -Math.abs(Number(p.amount) || 0) : (Number(p.amount) || 0),
            mode: toFrontendMode(p.mode) as PaymentMode,
            reference: p.reference || undefined,
            receivedAt: p.receivedAt || new Date().toISOString(),
            type: p.type || 'PAYMENT',
          }))
        : [],

  };
}

export function cacheBackendInvoice(invoice: BackendInvoice): InvoiceRecord {
  const record = normalizeBackendInvoice(invoice);
  invoicesState = [record, ...invoicesState.filter(i => i.backendId !== record.backendId && i.id !== record.id)];
  emitChange();
  return record;
}

export function createInvoice(details: Omit<InvoiceRecord, 'id' | 'status' | 'createdAt'>) {
  const record: InvoiceRecord = {
    ...details,
    id: `INV-${Date.now().toString().slice(-8)}`,
    status: 'Unpaid',
    createdAt: new Date().toISOString()
  }
  invoicesState = [record, ...invoicesState]
  emitChange()
  return record
}

const deriveInvoiceStatus = (invoice: InvoiceRecord): InvoiceRecord['status'] => {
  if (invoice.status === 'Void') return 'Void'
  if (invoice.status === 'Cancelled') return 'Cancelled'
  if (invoice.status === 'Draft') return 'Draft'
  const paid = invoicePaidAmount(invoice)
  if (paid <= 0) return 'Unpaid'
  return invoiceBalance(invoice) <= 0 ? 'Paid' : 'Partial'
}

const sanitizeTariffId = (serviceId?: string): string | undefined => {
  if (!serviceId) return undefined;
  const trimmed = serviceId.trim();
  if (!trimmed) return undefined;
  // Ignore client-side mock/seed identifiers (e.g. 'trt-101', 'SRV-102', 'plan-...')
  if (trimmed.startsWith('trt-') || trimmed.startsWith('SRV-') || trimmed.startsWith('plan-') || trimmed.startsWith('seed-')) {
    return undefined;
  }
  // Valid backend tariffs must be standard UUIDs
  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (!uuidPattern.test(trimmed)) {
    return undefined;
  }
  return trimmed;
};

function invoiceItemsSignature(items: Array<{ name: string; qty?: number; unitPrice: number; discount?: number; gstRate?: number; toothNumber?: string }>): string {
  return [...(items || [])]
    .map((it) => `${it.name.trim().toLowerCase()}|${it.qty || 1}|${Number(it.unitPrice || 0)}|${Number(it.discount || 0)}|${Number(it.gstRate || 0)}|${it.toothNumber || ''}`)
    .sort()
    .join(';');
}

/** Create an itemised invoice; totals are computed from the line items. An optional upfront payment can be recorded. */
export function createItemisedInvoice(details: {
  patientId: string
  items: InvoiceLineItem[]
  appointmentId?: string
  treatmentPlanId?: string
  notes?: string
  upfrontPayment?: Omit<InvoicePayment, 'id' | 'receivedAt'>
}): InvoiceRecord {
  const isAuthMode = isAuthenticatedClinic() && !isDemoSession();
  const itemsSig = invoiceItemsSignature(details.items);

  // Duplicate prevention check 1: Match active invoice on same appointment only when line items represent the same procedure(s)
  if (details.appointmentId) {
    const targetApptId = details.appointmentId
    const existing = invoicesState.find(
      (inv) =>
        inv.status !== 'Void' &&
        inv.status !== 'Cancelled' &&
        (inv.appointmentId === targetApptId ||
          (inv.notes && inv.notes.includes(targetApptId))) &&
        invoiceItemsSignature(inv.items || []) === itemsSig
    )
    if (existing) {
      return Object.assign(Promise.resolve(existing), existing) as InvoiceRecord & Promise<InvoiceRecord>
    }
    if (isAuthMode) {
      const inFlightKey = `${getActiveClinicId() || 'auth'}:${targetApptId}:${itemsSig}`;
      const existingPending = inFlightAppointmentInvoiceCreates.get(inFlightKey);
      if (existingPending) {
        return existingPending;
      }
    }
  }

  // Duplicate prevention check 2 (demo/offline unlinked calls only): Same patient + same treatment description today
  const treatmentDesc = details.items.map((i) => i.name).join(', ')
  if (!isAuthMode) {
    const todayStr = new Date().toISOString().slice(0, 10)
    const existingSameConsultation = invoicesState.find((inv) => {
      if (details.appointmentId || inv.appointmentId) return false
      if (inv.status === 'Void' || inv.status === 'Cancelled') return false
      if (inv.patientId !== details.patientId) return false
      const invDate = (inv.createdAt || '').slice(0, 10)
      if (invDate && invDate !== todayStr) return false
      const d1 = (inv.description || '').toLowerCase().replace(/[^a-z0-9]/g, '')
      const d2 = treatmentDesc.toLowerCase().replace(/[^a-z0-9]/g, '')
      return d1 && d2 && (d1 === d2 || d1.includes(d2) || d2.includes(d1))
    })
    if (existingSameConsultation) {
      return Object.assign(Promise.resolve(existingSameConsultation), existingSameConsultation) as InvoiceRecord & Promise<InvoiceRecord>
    }
  }

  const totals = details.items.reduce(
    (acc, item) => {
      const t = lineItemTotals(item)
      acc.subtotal += t.gross
      acc.discount += Math.min(item.discount, t.gross)
      acc.tax += t.tax
      return acc
    },
    { subtotal: 0, discount: 0, tax: 0 }
  )
  const amount = Math.round((totals.subtotal - totals.discount + totals.tax) * 100) / 100
  const now = new Date().toISOString()

  const payments: InvoicePayment[] = []
  if (details.upfrontPayment && details.upfrontPayment.amount > 0) {
    payments.push({
      ...details.upfrontPayment,
      amount: Math.min(details.upfrontPayment.amount, amount),
      id: nextLocalId('PAY'),
      receivedAt: now,
    })
  }
  const record: InvoiceRecord = {
    id: nextLocalId('INV'),
    patientId: details.patientId,
    description: treatmentDesc,
    amount,
    status: 'Unpaid',
    createdAt: now,
    items: details.items,
    subtotal: totals.subtotal,
    discountTotal: totals.discount,
    taxTotal: Math.round(totals.tax * 100) / 100,
    payments,
    appointmentId: details.appointmentId,
    treatmentPlanId: details.treatmentPlanId,
    notes: details.notes,
  }
  record.status = deriveInvoiceStatus(record)

  if (isAuthMode) {
    const ctx = captureClinicMutationContext();
    const targetApptId = details.appointmentId
    const targetAppt = targetApptId ? findAppointment(appointmentsState, targetApptId) : undefined
    const safeApptId = targetAppt?.backendId || (targetApptId && !targetApptId.startsWith('APT-')
      ? targetApptId
      : undefined)
    const safePlanId = details.treatmentPlanId && !details.treatmentPlanId.startsWith('TRT-')
      ? details.treatmentPlanId
      : undefined
    const apptNoteTag = targetApptId ? `Appointment: ${targetApptId}` : ''
    const combinedNotes = details.notes
      ? (targetApptId && apptNoteTag && !details.notes.includes(targetApptId) ? `${details.notes} | ${apptNoteTag}` : details.notes)
      : (apptNoteTag || undefined)
    const creationKey =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : nextLocalId('CRK');
    const inFlightKey = targetApptId ? `${getActiveClinicId() || 'auth'}:${targetApptId}:${itemsSig}` : null;

    const payload = {
      patientId: details.patientId,
      appointmentId: safeApptId,
      treatmentPlanId: safePlanId,
      creationKey,
      description: treatmentDesc || 'Dental Treatment',
      notes: combinedNotes,
      items: details.items.map((it) => ({
        name: it.name,
        quantity: it.qty || 1,
        unitPrice: it.unitPrice,
        discount: it.discount || 0,
        gstRate: it.gstRate || 0,
        toothNumber: it.toothNumber || undefined,
        serviceTariffId: sanitizeTariffId(it.serviceId),
      })),
      upfrontPayment:
        details.upfrontPayment && details.upfrontPayment.amount > 0
          ? {
            amount: details.upfrontPayment.amount,
            mode: toBackendMode(details.upfrontPayment.mode as any),
            reference: details.upfrontPayment.reference || undefined,
          }
          : undefined,
    }

    const promise = billingApi.createAndIssueInvoice(payload).then((created) => {
      if (!isClinicMutationContextValid(ctx)) {
        throw new Error('Session changed.')
      }
      const syncedRecord: InvoiceRecord = {
        ...record,
        id: created.invoiceNumber || created.id,
        backendId: created.id,
        amount: Number(created.totalAmount) || record.amount,
        subtotal: Number(created.subtotal) || record.subtotal,
        discountTotal: Number(created.discountTotal) || record.discountTotal,
        taxTotal: Number(created.taxTotal) || record.taxTotal,
        status: toFrontendStatus(created.status),
        createdAt: created.createdAt || record.createdAt,
        payments: Array.isArray(created.payments)
          ? created.payments.map((p: any) => ({
              id: p.id,
              amount: p.type === 'REFUND' ? -Math.abs(Number(p.amount) || 0) : (Number(p.amount) || 0),
              mode: toFrontendMode(p.mode) as PaymentMode,
              reference: p.reference || undefined,
              receivedAt: p.receivedAt || now,
              type: p.type || 'PAYMENT',
            }))
          : record.payments,
      }
      // Authoritative database-confirmed update: commit to invoicesState only on success
      invoicesState = [syncedRecord, ...invoicesState.filter((inv) => inv.id !== syncedRecord.id && inv.id !== record.id)]
      emitChange()
      return syncedRecord
    }).catch((err) => {
      if (!isClinicMutationContextValid(ctx)) {
        throw new Error('Session changed.')
      }
      invoicesState = invoicesState.filter((inv) => inv.id !== record.id)
      emitChange()
      throw err
    }).finally(() => {
      if (inFlightKey && inFlightAppointmentInvoiceCreates.get(inFlightKey) === assigned) {
        inFlightAppointmentInvoiceCreates.delete(inFlightKey);
      }
    })

    const assigned = Object.assign(promise, record) as InvoiceRecord & Promise<InvoiceRecord>
    if (inFlightKey) {
      inFlightAppointmentInvoiceCreates.set(inFlightKey, assigned);
    }
    return assigned
  }

  // Demo / offline unauthenticated session: commit locally
  invoicesState = [record, ...invoicesState]
  emitChange()
  return Object.assign(Promise.resolve(record), record) as InvoiceRecord & Promise<InvoiceRecord>
}

/** Record a part or full payment against an invoice. The amount is capped at the remaining balance. */
export function recordInvoicePayment(
  invoiceId: string,
  payment: Omit<InvoicePayment, 'id' | 'receivedAt'> & { receivedAt?: string }
): (InvoiceRecord & Promise<InvoiceRecord>) | null {
  const index = invoicesState.findIndex(
    (inv) => inv.id === invoiceId || inv.backendId === invoiceId
  )
  if (index === -1) return null
  const invoice = invoicesState[index]
  const targetId = invoice.backendId || invoice.id

  if (invoice.status === 'Void' || invoice.status === 'Cancelled') {
    throw new Error('Cannot record payment against a cancelled invoice.')
  }

  const amount = Math.min(payment.amount, invoiceBalance(invoice))
  if (amount <= 0) {
    return Object.assign(Promise.resolve(invoice), invoice) as InvoiceRecord & Promise<InvoiceRecord>
  }

  const existing = Array.isArray(invoice.payments)
    ? invoice.payments
    : invoice.status === 'Paid'
      ? [
        {
          id: `PAY-${invoice.id}`,
          amount: invoice.amount,
          mode: 'Cash' as PaymentMode,
          receivedAt: invoice.createdAt,
        },
      ]
      : []

  const updated: InvoiceRecord = {
    ...invoice,
    payments: [
      ...existing,
      {
        ...payment,
        amount,
        id: `PAY-${Date.now().toString().slice(-8)}`,
        receivedAt: payment.receivedAt || new Date().toISOString(),
      },
    ],
  }
  updated.status = deriveInvoiceStatus(updated)

  const ctx = captureClinicMutationContext();
  if (isAuthenticatedClinic() && !isDemoSession()) {
    const promise = billingApi
      .recordPayment(targetId, {
        amount: payment.amount,
        mode: toBackendMode(payment.mode as any),
        reference: payment.reference,
        receivedAt: payment.receivedAt,
      })
      .then(async (savedPayment) => {
        if (!isClinicMutationContextValid(ctx)) {
          throw new Error('Session changed.')
        }
        const optimisticPayment = updated.payments?.[updated.payments.length - 1];
        const savedPaymentRecord: InvoicePayment = {
          ...payment,
          id: savedPayment?.id || optimisticPayment?.id || nextLocalId('PAY'),
          amount: Number(savedPayment?.amount ?? payment.amount) || amount,
          mode: (savedPayment?.mode ? toFrontendMode(savedPayment.mode) : payment.mode) as PaymentMode,
          reference: savedPayment?.reference ?? payment.reference,
          receivedAt: savedPayment?.receivedAt || payment.receivedAt || new Date().toISOString(),
        };
        const savedUpdated: InvoiceRecord = {
          ...updated,
          payments: [...existing, savedPaymentRecord],
        };
        savedUpdated.status = deriveInvoiceStatus(savedUpdated);

        try {
          const updatedBackendInv = await billingApi.getInvoiceById(targetId)
          if (!isClinicMutationContextValid(ctx)) {
            throw new Error('Session changed.')
          }
          const refreshed: InvoiceRecord = {
            ...savedUpdated,
            id: updatedBackendInv.invoiceNumber || savedUpdated.id,
            backendId: updatedBackendInv.id,
            amount: Number(updatedBackendInv.totalAmount) || savedUpdated.amount,
            subtotal: Number(updatedBackendInv.subtotal) || savedUpdated.subtotal,
            discountTotal: Number(updatedBackendInv.discountTotal) || savedUpdated.discountTotal,
            taxTotal: Number(updatedBackendInv.taxTotal) || savedUpdated.taxTotal,
            status: toFrontendStatus(updatedBackendInv.status),
            payments: Array.isArray(updatedBackendInv.payments)
              ? updatedBackendInv.payments.map((p: any) => ({
                  id: p.id,
                  amount: p.type === 'REFUND' ? -Math.abs(Number(p.amount) || 0) : (Number(p.amount) || 0),
                  mode: toFrontendMode(p.mode) as PaymentMode,
                  reference: p.reference || undefined,
                  receivedAt: p.receivedAt || new Date().toISOString(),
                  type: p.type || 'PAYMENT',
                }))
              : savedUpdated.payments,
          }
          // Authoritative database-confirmed update: commit to invoicesState only on success
          invoicesState = invoicesState.map((inv) =>
            inv.id === invoice.id || inv.backendId === invoice.backendId || inv.id === refreshed.id
              ? refreshed
              : inv
          )
          emitChange()
          return refreshed
        } catch (refreshErr) {
          if (!isClinicMutationContextValid(ctx) || (refreshErr instanceof Error && refreshErr.message === 'Session changed.')) {
            throw new Error('Session changed.')
          }
          syncErrorState = 'Payment saved, but refreshing the invoice summary failed.'
          invoicesState = invoicesState.map((inv) =>
            inv.id === invoice.id || inv.backendId === invoice.backendId ? savedUpdated : inv
          )
          emitChange()
          return savedUpdated
        }
      })
      .catch((err) => {
        if (!isClinicMutationContextValid(ctx)) {
          throw new Error('Session changed.')
        }
        throw err
      })

    return Object.assign(promise, updated) as InvoiceRecord & Promise<InvoiceRecord>
  }

  // Demo / offline unauthenticated session: commit locally
  invoicesState = invoicesState.map((inv, i) => (i === index ? updated : inv))
  emitChange()
  return Object.assign(Promise.resolve(updated), updated) as InvoiceRecord & Promise<InvoiceRecord>
}

/** Refund an existing payment against an invoice and recalculate paidAmount/balance. */
export async function refundInvoicePayment(
  invoiceId: string,
  paymentId: string,
  amountOrOpts: number | { amount: number; reason?: string },
  reasonArg?: string
): Promise<InvoiceRecord | null> {
  const index = invoicesState.findIndex((inv) => inv.id === invoiceId || inv.backendId === invoiceId)
  if (index === -1) return null
  const invoice = invoicesState[index]
  const targetId = invoice.backendId || invoice.id
  const original = (invoice.payments || []).find((p) => p.id === paymentId)
  const rawAmt = typeof amountOrOpts === 'object' && amountOrOpts !== null ? Number(amountOrOpts.amount) || 0 : Number(amountOrOpts) || 0
  const reason = typeof amountOrOpts === 'object' && amountOrOpts !== null ? amountOrOpts.reason : reasonArg
  const refundAmt = Math.min(Math.abs(rawAmt), original ? Math.abs(original.amount) : Math.abs(rawAmt))
  if (refundAmt <= 0) return invoice

  const ctx = captureClinicMutationContext();
  if (isAuthenticatedClinic() && !isDemoSession()) {
    let savedRefund: any;
    try {
      savedRefund = await billingApi.refundPayment(paymentId, {
        amount: refundAmt,
        reason: reason?.trim() || 'Payment refunded',
      })
    } catch (err) {
      if (!isClinicMutationContextValid(ctx)) throw new Error('Session changed.')
      throw err
    }
    if (!isClinicMutationContextValid(ctx)) {
      throw new Error('Session changed.')
    }

    const fallbackRefund: InvoicePayment = {
      id: savedRefund?.id || nextLocalId('REF'),
      amount: -Math.abs(Number(savedRefund?.amount ?? refundAmt) || refundAmt),
      mode: original?.mode || 'Cash',
      reference: savedRefund?.reference || `REFUND-${paymentId.slice(0, 8)}`,
      receivedAt: savedRefund?.receivedAt || new Date().toISOString(),
      type: 'REFUND',
    };
    const fallbackUpdated: InvoiceRecord = {
      ...invoice,
      payments: [...(invoice.payments || []), fallbackRefund],
    };
    fallbackUpdated.status = deriveInvoiceStatus(fallbackUpdated);

    try {
      const updatedBackendInv = await billingApi.getInvoiceById(targetId)
      if (!isClinicMutationContextValid(ctx)) {
        throw new Error('Session changed.')
      }
      const refreshed: InvoiceRecord = {
        ...fallbackUpdated,
        id: updatedBackendInv.invoiceNumber || invoice.id,
        backendId: updatedBackendInv.id,
        amount: Number(updatedBackendInv.totalAmount) || invoice.amount,
        subtotal: Number(updatedBackendInv.subtotal) || invoice.subtotal,
        discountTotal: Number(updatedBackendInv.discountTotal) || invoice.discountTotal,
        taxTotal: Number(updatedBackendInv.taxTotal) || invoice.taxTotal,
        status: toFrontendStatus(updatedBackendInv.status),
        payments: Array.isArray(updatedBackendInv.payments)
          ? updatedBackendInv.payments.map((p: any) => ({
              id: p.id,
              amount: p.type === 'REFUND' ? -Math.abs(Number(p.amount) || 0) : (Number(p.amount) || 0),
              mode: toFrontendMode(p.mode) as PaymentMode,
              reference: p.reference || undefined,
              receivedAt: p.receivedAt || new Date().toISOString(),
              type: p.type || 'PAYMENT',
            }))
          : fallbackUpdated.payments,
      }
      invoicesState = invoicesState.map((inv) =>
        inv.id === invoice.id || inv.backendId === invoice.backendId || inv.id === refreshed.id
          ? refreshed
          : inv
      )
      emitChange()
      return refreshed
    } catch (refreshErr) {
      if (!isClinicMutationContextValid(ctx) || (refreshErr instanceof Error && refreshErr.message === 'Session changed.')) {
        throw new Error('Session changed.')
      }
      syncErrorState = 'Refund saved, but refreshing the invoice summary failed.'
      invoicesState = invoicesState.map((inv) =>
        inv.id === invoice.id || inv.backendId === invoice.backendId ? fallbackUpdated : inv
      )
      emitChange()
      return fallbackUpdated
    }
  }

  const refundEntry: InvoicePayment = {
    id: `REF-${Date.now().toString().slice(-8)}`,
    amount: -refundAmt,
    mode: original?.mode || 'Cash',
    reference: `REFUND-${paymentId.slice(0, 8)}`,
    receivedAt: new Date().toISOString(),
    type: 'REFUND',
  }
  const updated: InvoiceRecord = {
    ...invoice,
    payments: [...(invoice.payments || []), refundEntry],
  }
  updated.status = deriveInvoiceStatus(updated)
  invoicesState = invoicesState.map((inv, i) => (i === index ? updated : inv))
  emitChange()
  return updated
}

/** Cancel an issued invoice with audit reason and timestamp. Requires non-empty reason. */
export async function cancelInvoiceRecord(
  invoiceId: string,
  reason: string,
  targetStatus: 'Cancelled' | 'Void' = 'Cancelled'
): Promise<InvoiceRecord | null> {
  const cleanReason = reason?.trim()
  if (!cleanReason) {
    throw new Error('A cancellation reason is required before confirming invoice cancellation.')
  }

  const index = invoicesState.findIndex((inv) => inv.id === invoiceId || inv.backendId === invoiceId)
  if (index === -1) return null
  const invoice = invoicesState[index]
  const targetId = invoice.backendId || invoice.id

  if (invoice.status === 'Void' || invoice.status === 'Cancelled') {
    return invoice
  }

  const paid = invoicePaidAmount(invoice)
  if (invoice.status === 'Paid' || paid > 0) {
    throw new Error(
      `Paid invoices cannot be cancelled. If a reversal is needed, please use the refund option on the payment records.`
    )
  }

  const now = new Date().toISOString()
  const dateStr = new Date(now).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
  const reasonNote = `[Cancelled on ${dateStr}: ${cleanReason}]`
  const updatedNotes = invoice.notes ? `${invoice.notes} · ${reasonNote}` : reasonNote

  let cancellerName: string | undefined = undefined
  try {
    const rawUser = browserSessionStorage.getItem('docmatrix_auth_user') || browserLocalStorage.getItem('docmatrix_auth_user')
    if (rawUser) {
      const u = JSON.parse(rawUser)
      cancellerName = u.fullName || u.name
    }
  } catch {}

  if (isAuthenticatedClinic() && !isDemoSession()) {
    try {
      const res = await billingApi.cancelInvoice(targetId, cleanReason)
      const updated: InvoiceRecord = {
        ...invoice,
        status: targetStatus,
        cancelledAt: res?.voidedAt || now,
        voidedAt: res?.voidedAt || now,
        cancellationReason: res?.voidReason || cleanReason,
        voidReason: res?.voidReason || cleanReason,
        cancelledBy: res?.voidedBy?.fullName || res?.voidedBy?.name || cancellerName || undefined,
        notes: updatedNotes,
      }
      invoicesState = invoicesState.map((inv, i) => (i === index ? updated : inv))
      emitChange()
      return updated
    } catch (err) {
      console.error('[clinicStore] cancelInvoiceRecord backend call failed:', err)
      throw err
    }
  }

  const updated: InvoiceRecord = {
    ...invoice,
    status: targetStatus,
    cancelledAt: now,
    voidedAt: now,
    cancellationReason: cleanReason,
    voidReason: cleanReason,
    cancelledBy: cancellerName || undefined,
    notes: updatedNotes,
  }
  invoicesState = invoicesState.map((inv, i) => (i === index ? updated : inv))
  emitChange()
  return updated
}

export const voidInvoiceRecord = (invoiceId: string, reason: string) =>
  cancelInvoiceRecord(invoiceId, reason, 'Void')

/** Permanently remove a cancelled or voided invoice */
export async function removeInvoiceRecord(invoiceId: string): Promise<boolean> {
  const index = invoicesState.findIndex((inv) => inv.id === invoiceId || inv.backendId === invoiceId)
  if (index === -1) return false
  const invoice = invoicesState[index]
  const targetId = invoice.backendId || invoice.id

  if (invoice.status !== 'Cancelled' && invoice.status !== 'Void' && invoice.status !== 'Draft') {
    throw new Error('Only cancelled or draft invoices can be removed.')
  }

  if (isAuthenticatedClinic() && !isDemoSession()) {
    try {
      await billingApi.deleteInvoice(targetId)
    } catch (err) {
      console.error('[clinicStore] removeInvoiceRecord backend call failed:', err)
      throw err
    }
  }

  invoicesState = invoicesState.filter((inv) => inv.id !== invoice.id && inv.backendId !== targetId)
  emitChange()
  return true
}

export const updatePatient = (
  id: string,
  updates: Partial<Omit<PatientRecord, 'id' | 'createdAt'>>
): (PatientRecord & { _syncPromise?: Promise<void> }) | null => {
  const mutationSession = getClinicMutationVersion();
  const index = patientsState.findIndex((p) => p.id === id)
  if (index === -1) return null
  const previous = patientsState[index];
  const computedAge = updates.dateOfBirth ? computeAgeFromDob(updates.dateOfBirth) : updates.age
  patientsState[index] = {
    ...patientsState[index],
    ...updates,
    ...(computedAge ? { age: computedAge } : {})
  }
  patientsState = [...patientsState]
  emitChange()

  // Background sync to backend if authenticated
  try {
    const token = typeof browserSessionStorage !== 'undefined'
      ? (browserSessionStorage.getItem('docmatrix_auth_token') || browserLocalStorage.getItem('docmatrix_auth_token'))
      : null;
    if (token) {
      const persistence = apiClient.patch(`/patients/${previous.backendId || id}`, {
        ...(updates.firstName && { firstName: updates.firstName }),
        ...(updates.lastName && { lastName: updates.lastName }),
        ...(updates.dateOfBirth && { dateOfBirth: updates.dateOfBirth }),
        ...(updates.gender && { gender: updates.gender.toUpperCase() }),
        ...(updates.mobile && { mobile: updates.mobile }),
        ...(updates.countryCode && { countryCode: updates.countryCode }),
        ...(updates.email !== undefined && { email: updates.email || null }),
        ...(updates.city !== undefined && { city: updates.city || null }),
        ...(updates.state !== undefined && { state: updates.state || null }),
        ...(updates.postalCode !== undefined && { postalCode: updates.postalCode || null }),
        ...(updates.address !== undefined && { address: updates.address || null }),
        ...(updates.emergencyName !== undefined && { emergencyName: updates.emergencyName || null }),
        ...(updates.emergencyPhone !== undefined && { emergencyPhone: updates.emergencyPhone || null }),
        ...(updates.relationship !== undefined && { relationship: updates.relationship || null }),
      }).then(() => undefined).catch(error => { if (getClinicMutationVersion() !== mutationSession) throw error; patientsState = patientsState.map(patient => patient.id === id ? previous : patient); reportPersistenceFailure('Patient update', error); throw error; });
      Object.defineProperty(patientsState[index], '_syncPromise', { value: persistence, configurable: true });
      void persistence.catch(() => {});
    }
  } catch { /* ignore */ }

  return patientsState[index]
}

export const archivePatient = (patientId: string): boolean => {
  const mutationSession = getClinicMutationVersion();
  const p = patientsState.find((item) => item.id === patientId)
  if (!p) return false
  patientsState = patientsState.filter((item) => item.id !== patientId)
  emitChange()

  try {
    const token = typeof browserSessionStorage !== 'undefined'
      ? (browserSessionStorage.getItem('docmatrix_auth_token') || browserLocalStorage.getItem('docmatrix_auth_token'))
      : null;
    if (token) {
      apiClient.delete(`/patients/${p.backendId || patientId}`).catch(error => { if (getClinicMutationVersion() !== mutationSession) return; patientsState = [p, ...patientsState.filter(patient => patient.id !== p.id)]; reportPersistenceFailure('Patient removal', error); });
    }
  } catch { /* ignore */ }

  return true
}

export const addTreatmentPlan = (
  data: Omit<TreatmentPlanRecord, 'id' | 'date'>
): TreatmentPlanRecord => {
  const newPlan: TreatmentPlanRecord = {
    ...data,
    id: `TRT-${Date.now().toString().slice(-4)}`,
    date: new Date().toISOString().slice(0, 10),
    planNumber: data.planNumber || `TRT-${Date.now().toString().slice(-4)}`,
    subtotal: data.subtotal || data.cost,
    discount: data.discount || 0,
    tax: data.tax || 0,
    totalEstimatedCost: data.totalEstimatedCost || data.cost,
    currentVersion: data.currentVersion || 1,
    stages: data.stages || [
      {
        id: `stage-${Date.now().toString().slice(-4)}`,
        stageNumber: 1,
        name: 'Stage 1: Primary Treatment',
        status: 'PLANNED',
        estimatedCost: data.cost,
        items: [
          {
            id: `item-${Date.now().toString().slice(-4)}`,
            procedureName: data.procedure,
            category: data.category,
            toothNumber: data.toothNumber,
            quantity: 1,
            unitFee: data.cost,
            discount: 0,
            netFee: data.cost,
            status: 'PENDING',
          },
        ],
      },
    ],
  }
  treatmentPlansState = [newPlan, ...treatmentPlansState]
  emitChange()

  // Background sync if authenticated
  try {
    const token = typeof browserSessionStorage !== 'undefined'
      ? (browserSessionStorage.getItem('docmatrix_auth_token') || browserLocalStorage.getItem('docmatrix_auth_token'))
      : null;
    if (token) {
      apiClient.post<any>('/treatment-plans', {
        patientId: data.patientId,
        title: data.title || data.procedure,
        notes: data.notes,
        stages: (newPlan.stages || []).map((st) => ({
          stageNumber: st.stageNumber,
          name: st.name,
          items: st.items.map((it) => ({
            procedureName: it.procedureName,
            category: it.category,
            toothNumber: it.toothNumber,
            surface: it.surface,
            quantity: it.quantity,
            unitFee: it.unitFee,
            discount: it.discount,
            notes: it.notes,
          })),
        })),
      }).then((remote) => {
        if (remote && remote.id) {
          newPlan.backendId = remote.id;
          newPlan.planNumber = remote.planNumber;
          emitChange();
        }
      }).catch(() => { /* silent fallback */ });
    }
  } catch { /* ignore */ }

  return newPlan
}

export const createStructuredTreatmentPlan = async (
  dto: {
    patientId: string;
    appointmentId?: string;
    doctorId?: string;
    doctorName?: string;
    title: string;
    notes?: string;
    taxRate?: number;
    stages: {
      stageNumber: number;
      name: string;
      targetDate?: string;
      items: {
        procedureCode?: string;
        procedureName: string;
        category: string;
        toothNumber?: string;
        surface?: string;
        quantity?: number;
        unitFee: number;
        discount?: number;
        notes?: string;
      }[];
    }[];
  }
): Promise<TreatmentPlanRecord> => {
  validateTreatmentPlanClientStages(dto.title, dto.stages, true);

  let subtotal = 0;
  let totalDiscount = 0;
  const stages: TreatmentPlanStageRecord[] = dto.stages.map((st, idx) => {
    let stageTotal = 0;
    const items: TreatmentPlanItemRecord[] = st.items.map((it, iIdx) => {
      const qty = it.quantity || 1;
      const disc = it.discount || 0;
      const net = Math.max(0, it.unitFee * qty - disc);
      stageTotal += net;
      totalDiscount += disc;
      return {
        id: `item-${Date.now()}-${idx}-${iIdx}`,
        procedureCode: it.procedureCode,
        procedureName: it.procedureName,
        category: it.category,
        toothNumber: it.toothNumber,
        surface: it.surface,
        quantity: qty,
        unitFee: it.unitFee,
        discount: disc,
        netFee: net,
        status: (it as any).status || 'PENDING',
        notes: it.notes,
      };
    });
    subtotal += stageTotal;
    return {
      id: `stage-${Date.now()}-${idx}`,
      stageNumber: st.stageNumber,
      name: st.name,
      status: 'PLANNED',
      targetDate: st.targetDate,
      estimatedCost: stageTotal,
      items,
    };
  });

  const tax = Math.round(subtotal * (dto.taxRate || 0)) / 100;
  const total = subtotal + tax;
  const primaryItem = stages[0]?.items[0];
  const resolvedDoctor = resolvePlanDoctor(
    dto.doctorName,
    dto.patientId,
    dto.patientId,
    `${primaryItem?.category || ''} ${primaryItem?.procedureName || ''} ${dto.title || ''}`,
    appointmentsState
  );

  const localPlan: TreatmentPlanRecord = {
    id: `TP-${Date.now().toString().slice(-4)}`,
    planNumber: `TP-${Date.now().toString().slice(-4)}`,
    patientId: dto.patientId,
    title: dto.title.trim(),
    procedure: primaryItem?.procedureName || dto.title.trim(),
    category: primaryItem?.category || 'General',
    toothNumber: primaryItem?.toothNumber || '',
    status: 'Proposed',
    cost: total,
    doctor: resolvedDoctor,
    doctorId: dto.doctorId,
    notes: dto.notes || '',
    date: getTodayDateStr(),
    subtotal,
    discount: totalDiscount,
    tax,
    totalEstimatedCost: total,
    currentVersion: 1,
    stages,
    estimateRevisions: [
      {
        id: `rev-${Date.now()}`,
        versionNumber: 1,
        revisionReason: 'Initial treatment plan and cost estimate proposal',
        subtotal,
        discount: totalDiscount,
        tax,
        totalEstimatedCost: total,
        status: 'PROPOSED',
        isStaffRecorded: true,
        createdByName: resolvedDoctor,
        createdAt: new Date().toISOString(),
      },
    ],
  };

  treatmentPlansState = [localPlan, ...treatmentPlansState];
  emitChange();

  try {
    const token = typeof browserSessionStorage !== 'undefined'
      ? (browserSessionStorage.getItem('docmatrix_auth_token') || browserLocalStorage.getItem('docmatrix_auth_token'))
      : null;
    if (token) {
      const apiPayload = {
        patientId: dto.patientId,
        ...(dto.appointmentId ? { appointmentId: dto.appointmentId } : {}),
        ...(dto.doctorId ? { doctorId: dto.doctorId } : {}),
        title: dto.title.trim(),
        ...(dto.notes !== undefined ? { notes: dto.notes } : {}),
        ...(dto.taxRate !== undefined ? { taxRate: dto.taxRate } : {}),
        stages: sanitizeTreatmentStagesForDto(dto.stages),
      };
      const remote = await apiClient.post<any>('/treatment-plans', apiPayload);
      if (remote && remote.id) {
        const synced = mapRemoteTreatmentPlan(remote);
        if (!isClinicalDoctorName(remote.doctorName) && isClinicalDoctorName(localPlan.doctor)) {
          synced.doctor = localPlan.doctor;
        }
        treatmentPlansState = treatmentPlansState.map((p) => (p === localPlan ? synced : p));
        emitChange();
        return synced;
      }
    }
  } catch (err) {
    if (hasAuthToken() && !isDemoSession()) {
      treatmentPlansState = treatmentPlansState.filter((p) => p !== localPlan);
      emitChange();
      throw err;
    }
    console.warn('[clinicStore] createStructuredTreatmentPlan backend call failed, kept local:', err);
  }

  return localPlan;
};

export const getPatientIdentifiersForPlan = (plan: TreatmentPlanRecord): string[] => {
  const matchedPatient = patientsState.find(
    (p) =>
      p.id === plan.patientId ||
      p.backendId === plan.patientId ||
      p.patientCode === plan.patientId ||
      (plan.patientUuid && (p.backendId === plan.patientUuid || p.id === plan.patientUuid)),
  );
  return Array.from(
    new Set(
      [
        plan.patientId,
        plan.patientUuid,
        plan.patient?.id,
        plan.patient?.patientCode,
        matchedPatient?.id,
        matchedPatient?.backendId,
        matchedPatient?.patientCode,
      ].filter((v): v is string => Boolean(v && String(v).trim())),
    ),
  );
};

export interface PlanSurgicalConsentItemStatus {
  itemId: string;
  procedureName: string;
  procedureCode?: string;
  category: string;
  toothNumber?: string;
  stageName?: string;
  state: 'signed' | 'pending' | 'expired' | 'revoked' | 'declined' | 'cancelled' | 'missing';
  consentId?: string | null;
}

export const getSurgicalConsentSummaryForPlan = (
  plan: TreatmentPlanRecord,
): {
  hasSurgicalProcedures: boolean;
  allSigned: boolean;
  items: PlanSurgicalConsentItemStatus[];
  missingOrInvalid: PlanSurgicalConsentItemStatus[];
} => {
  const patientIds = getPatientIdentifiersForPlan(plan);
  const rawItems: Array<{
    itemId: string;
    procedureName: string;
    procedureCode?: string;
    category: string;
    toothNumber?: string;
    stageName?: string;
  }> = [];

  if (Array.isArray(plan.stages) && plan.stages.length > 0) {
    for (const st of plan.stages) {
      for (const it of st.items || []) {
        if (it.status === 'CANCELLED') continue;
        if (isSurgicalProcedureClient({ category: it.category, procedureName: it.procedureName, procedureCode: it.procedureCode })) {
          rawItems.push({
            itemId: it.id,
            procedureName: it.procedureName,
            procedureCode: it.procedureCode,
            category: it.category,
            toothNumber: it.toothNumber,
            stageName: st.name,
          });
        }
      }
    }
  } else if (
    isSurgicalProcedureClient({ category: plan.category, procedureName: plan.procedure || plan.title })
  ) {
    rawItems.push({
      itemId: plan.id,
      procedureName: plan.procedure || plan.title || 'Surgical Procedure',
      category: plan.category || 'Oral Surgery',
      toothNumber: plan.toothNumber,
    });
  }

  const statuses: PlanSurgicalConsentItemStatus[] = rawItems.map((it) => {
    const inspection = inspectSurgicalConsentForProcedure({
      consents: patientConsentsState,
      patientIds,
      procedure: {
        category: it.category,
        procedureName: it.procedureName,
        procedureCode: it.procedureCode,
      },
      treatmentPlanId: plan.backendId || plan.id,
    });
    return {
      ...it,
      state: inspection.state,
      consentId: inspection.consent?.id || null,
    };
  });

  const missingOrInvalid = statuses.filter((s) => s.state !== 'signed');
  return {
    hasSurgicalProcedures: statuses.length > 0,
    allSigned: statuses.length === 0 || missingOrInvalid.length === 0,
    items: statuses,
    missingOrInvalid,
  };
};

const assertSurgicalPlanConsentClient = (
  plan: TreatmentPlanRecord,
  phaseLabel: 'starting' | 'completing',
) => {
  const summary = getSurgicalConsentSummaryForPlan(plan);
  if (!summary.hasSurgicalProcedures || summary.allSigned) return;
  const firstBad = summary.missingOrInvalid[0];
  const procNames = summary.missingOrInvalid.map((i) => i.procedureName).join(', ');
  const reasonDetail =
    firstBad.state === 'expired'
      ? 'existing consent is expired'
      : firstBad.state === 'pending'
        ? 'consent is still pending signature'
        : firstBad.state === 'revoked'
          ? 'existing consent was revoked'
          : firstBad.state === 'declined'
            ? 'existing consent was declined'
            : firstBad.state === 'cancelled'
              ? 'existing consent was cancelled'
              : 'no valid signed consent exists';
  throw new Error(
    `Signed surgical consent is required before ${phaseLabel} this treatment plan (${procNames}: ${reasonDetail}).`,
  );
};

export const updateStructuredTreatmentPlan = async (
  id: string,
  dto: {
    title?: string;
    notes?: string;
    status?: TreatmentPlanRecord['status'];
    taxRate?: number;
    stages?: any[];
    revisionReason?: string;
    doctorId?: string;
    doctorName?: string;
  }
): Promise<TreatmentPlanRecord | null> => {
  const plan = treatmentPlansState.find((p) => p.id === id || p.backendId === id);
  if (!plan) return null;
  if (dto.stages !== undefined) {
    validateTreatmentPlanClientStages(dto.title ?? plan.title, dto.stages, false);
  }
  const previousPlan: TreatmentPlanRecord = JSON.parse(JSON.stringify(plan));

  let subtotal = plan.subtotal || plan.cost;
  let totalDiscount = plan.discount || 0;
  let stages = plan.stages || [];
  let newVersion = plan.currentVersion || 1;

  if (dto.stages && dto.stages.length > 0) {
    stages = dto.stages;
    subtotal = 0;
    totalDiscount = 0;
    stages.forEach((stg) => {
      let stageCost = 0;
      stg.items?.forEach((it: any) => {
        const qty = it.quantity && it.quantity > 0 ? it.quantity : 1;
        const gross = (it.unitFee || 0) * qty;
        const disc = it.discount || 0;
        const net = Math.max(0, gross - disc);
        it.netFee = net;
        stageCost += net;
        totalDiscount += disc;
      });
      stg.estimatedCost = stageCost;
      subtotal += stageCost;
    });
    newVersion += 1;
  }

  const tax = dto.taxRate !== undefined ? Math.round(subtotal * (dto.taxRate || 0)) / 100 : (plan.tax || 0);
  const total = subtotal + tax;

  const nextStatus =
    dto.status ||
    (newVersion > (plan.currentVersion || 1) && plan.status === 'Accepted'
      ? 'Proposed'
      : plan.status);

  const updatedRevisions = plan.estimateRevisions ? [...plan.estimateRevisions] : [];
  if (dto.stages && dto.stages.length > 0) {
    updatedRevisions.unshift({
      id: `rev-${Date.now()}`,
      versionNumber: newVersion,
      revisionReason: dto.revisionReason || `Estimate revision v${newVersion} - clinical adjustments`,
      subtotal,
      discount: totalDiscount,
      tax,
      totalEstimatedCost: total,
      status: nextStatus.toUpperCase() as any,
      isStaffRecorded: true,
      createdByName: dto.doctorName || plan.doctor || 'Attending Doctor',
      createdAt: new Date().toISOString(),
    });
  }

  plan.title = dto.title || plan.title;
  if (dto.notes !== undefined) plan.notes = dto.notes;
  plan.status = nextStatus;
  plan.subtotal = subtotal;
  plan.discount = totalDiscount;
  plan.tax = tax;
  plan.totalEstimatedCost = total;
  plan.cost = total;
  plan.currentVersion = newVersion;
  plan.stages = stages;
  plan.estimateRevisions = updatedRevisions;
  if (dto.doctorId) plan.doctorId = dto.doctorId;
  if (dto.doctorName) plan.doctor = dto.doctorName;

  treatmentPlansState = [...treatmentPlansState];
  emitChange();

  const targetId = plan.backendId || plan.id;
  try {
    const token =
      typeof browserSessionStorage !== 'undefined'
        ? browserSessionStorage.getItem('docmatrix_auth_token') || browserLocalStorage.getItem('docmatrix_auth_token')
        : null;
    if (token && targetId && !targetId.startsWith('TRT-')) {
      const toBackendStatus = (st: TreatmentPlanRecord['status']) => {
        if (st === 'Accepted') return 'ACCEPTED';
        if (st === 'In Progress') return 'IN_PROGRESS';
        if (st === 'Completed') return 'COMPLETED';
        if (st === 'Pending') return 'PENDING';
        if (st === 'Rejected') return 'REJECTED';
        if (st === 'Cancelled') return 'CANCELLED';
        return 'PROPOSED';
      };

      const apiPayload: Record<string, any> = {
        ...(dto.title !== undefined ? { title: dto.title.trim() } : {}),
        ...(dto.notes !== undefined ? { notes: dto.notes } : {}),
        ...(dto.taxRate !== undefined ? { taxRate: dto.taxRate } : {}),
        ...(dto.stages !== undefined ? { stages: sanitizeTreatmentStagesForDto(dto.stages) } : {}),
        ...(dto.revisionReason !== undefined ? { revisionReason: dto.revisionReason } : {}),
        ...(dto.doctorId ? { doctorId: dto.doctorId } : {}),
        ...(nextStatus !== previousPlan.status || dto.status !== undefined
          ? { status: toBackendStatus(nextStatus) }
          : {}),
      };

      const remote = await apiClient.patch<any>(`/treatment-plans/${targetId}`, apiPayload);
      if (remote && remote.id) {
        const synced = mapRemoteTreatmentPlan(remote);
        treatmentPlansState = treatmentPlansState.map((p) => (p === plan ? synced : p));
        emitChange();
        return synced;
      }
    }
  } catch (err) {
    treatmentPlansState = treatmentPlansState.map(p => p === plan ? previousPlan : p);
    emitChange();
    throw err;
  }

  return plan;
};

export const updateTreatmentPlanStatus = async (
  id: string,
  status: TreatmentPlanRecord['status'],
  reason?: string
): Promise<boolean> => {
  const plan = treatmentPlansState.find(p => p.id === id || p.backendId === id || p.planNumber === id);
  if (!plan) throw new Error('Treatment plan not found.');
  if (status === 'Accepted' || status === 'Rejected') throw new Error('Open the plan details to record acceptance or rejection evidence.');

  const allowedClientTransitions: Record<TreatmentPlanRecord['status'], TreatmentPlanRecord['status'][]> = {
    Proposed: ['Pending', 'Cancelled'],
    Pending: ['In Progress', 'Cancelled'],
    Accepted: ['In Progress', 'Cancelled'],
    'In Progress': ['Completed', 'Pending', 'Cancelled'],
    Rejected: ['Proposed', 'Cancelled'],
    Completed: [],
    Cancelled: [],
  };

  if (status !== plan.status && !(allowedClientTransitions[plan.status] || []).includes(status)) {
    if (status === 'In Progress') {
      throw new Error('Treatment plan must be Accepted before moving to In Progress.');
    }
    if (status === 'Completed') {
      throw new Error('Treatment plan must be In Progress before marking as Completed.');
    }
    throw new Error(`Invalid treatment plan status transition from ${plan.status} to ${status}.`);
  }

  const targetId = plan.backendId || plan.id;
  if (status === 'In Progress') {
    assertSurgicalPlanConsentClient(plan, 'starting');
  } else if (status === 'Completed') {
    assertSurgicalPlanConsentClient(plan, 'completing');
    if (
      (isDemoSession() || !hasAuthToken() || targetId.startsWith('TRT-')) &&
      Array.isArray(plan.stages) &&
      plan.stages.length > 0
    ) {
      const activeItems = plan.stages.flatMap((s) => s.items || []).filter((i) => i.status !== 'CANCELLED');
      if (activeItems.length === 0 || activeItems.some((i) => i.status !== 'COMPLETED')) {
        throw new Error('Complete all required procedures and stages before marking this treatment plan as Completed.');
      }
    }
  }
  const session = getClinicMutationVersion();
  if (!isDemoSession()) {
    if (!hasAuthToken()) throw new Error('Sign in again to update this plan.');
    if (targetId.startsWith('TRT-')) throw new Error('Save the plan before changing its status.');
    const statuses: Record<string, string> = { Proposed: 'PROPOSED', 'In Progress': 'IN_PROGRESS', Completed: 'COMPLETED', Pending: 'PENDING', Cancelled: 'CANCELLED' };
    const remote = await apiClient.patch<any>(`/treatment-plans/${targetId}/status`, { status: statuses[status], reason });
    if (session !== getClinicMutationVersion()) return false;
    if (remote && Array.isArray(remote.stages)) {
      const synced = mapRemoteTreatmentPlan(remote);
      treatmentPlansState = treatmentPlansState.map((p) => (p === plan ? synced : p));
      emitChange();
      return true;
    }
  }

  plan.status = status;
  if (status === 'Completed' && Array.isArray(plan.stages)) {
    plan.stages = plan.stages.map((st) => ({ ...st, status: 'COMPLETED' }));
  }
  treatmentPlansState = [...treatmentPlansState];
  emitChange();
  return true;
};

export async function cancelTreatmentPlan(id: string, reason: string): Promise<boolean> {
  if (!reason.trim()) throw new Error('A cancellation reason is required.');
  const plan = treatmentPlansState.find(p => p.id === id || p.backendId === id);
  if (!plan) throw new Error('Treatment plan not found.');
  if (hasAuthToken()) {
    await apiClient.patch(`/treatment-plans/${plan.backendId || plan.id}/status`, { status: 'CANCELLED', reason: reason.trim() });
  }
  plan.status = 'Cancelled';
  treatmentPlansState = [...treatmentPlansState];
  emitChange();
  return true;
}

export const recordTreatmentPlanAcceptance = async (
  id: string,
  dto: {
    versionNumber: number;
    patientAcceptedByName: string;
    acceptanceMethod: 'STAFF_RECORDED' | 'WRITTEN_CONSENT' | 'DIGITAL_SIGNATURE' | 'PATIENT_PORTAL';
    isStaffRecorded?: boolean;
    evidenceDocumentId?: string;
    notes?: string;
  }
): Promise<boolean> => {
  const plan = treatmentPlansState.find((p) => p.id === id || p.backendId === id);
  if (!plan) return false;
  if (plan.status !== 'Proposed') {
    throw new Error('Only a Proposed treatment plan can be accepted.');
  }

  const targetId = plan.backendId || plan.id;
  const token = typeof browserSessionStorage !== 'undefined'
    ? (browserSessionStorage.getItem('docmatrix_auth_token') || browserLocalStorage.getItem('docmatrix_auth_token'))
    : null;
  if (!isDemoSession()) {
    if (!token) throw new Error('Sign in again to record acceptance.');
    if (!targetId || targetId.startsWith('TRT-')) throw new Error('Save the treatment plan before recording acceptance.');
    await apiClient.post(`/treatment-plans/${targetId}/accept`, dto);
  }

  plan.status = 'Accepted';
  plan.acceptedVersion = dto.versionNumber;
  plan.patientAcceptedAt = new Date().toISOString();
  plan.patientAcceptedByName = dto.patientAcceptedByName;
  plan.acceptanceMethod = dto.acceptanceMethod;
  plan.isStaffRecorded = dto.isStaffRecorded !== undefined ? dto.isStaffRecorded : true;
  plan.rejectionReason = undefined;

  treatmentPlansState = [...treatmentPlansState];
  emitChange();

  return true;
};

export const recordTreatmentPlanRejection = async (
  id: string,
  dto: {
    rejectionReason: string;
    notes?: string;
  }
): Promise<boolean> => {
  const plan = treatmentPlansState.find((p) => p.id === id || p.backendId === id);
  if (!plan) return false;
  if (!dto.rejectionReason || !dto.rejectionReason.trim()) {
    throw new Error('A rejection reason is required.');
  }
  const previousPlan: TreatmentPlanRecord = JSON.parse(JSON.stringify(plan));

  plan.status = 'Rejected';
  plan.rejectionReason = dto.rejectionReason;

  treatmentPlansState = [...treatmentPlansState];
  emitChange();

  const targetId = plan.backendId || plan.id;
  try {
    const token = typeof browserSessionStorage !== 'undefined'
      ? (browserSessionStorage.getItem('docmatrix_auth_token') || browserLocalStorage.getItem('docmatrix_auth_token'))
      : null;
    if (token && targetId && !targetId.startsWith('TRT-')) {
      await apiClient.post(`/treatment-plans/${targetId}/reject`, dto);
    }
  } catch (err) {
    if (hasAuthToken() && !isDemoSession()) {
      treatmentPlansState = treatmentPlansState.map((p) => (p === plan ? previousPlan : p));
      emitChange();
      throw err;
    }
    console.warn('[clinicStore] recordTreatmentPlanRejection failed on backend:', err);
  }

  return true;
};

export const updateTreatmentPlanItemStatus = async (
  planId: string,
  itemId: string,
  status: 'PENDING' | 'IN_PROGRESS' | 'COMPLETED' | 'DEFERRED' | 'CANCELLED',
  notes?: string
): Promise<boolean> => {
  const plan = treatmentPlansState.find((p) => p.id === planId || p.backendId === planId || p.planNumber === planId);
  if (!plan || !plan.stages) return false;

  const targetItem = plan.stages.flatMap((s) => s.items || []).find((i) => i.id === itemId);
  if (
    targetItem &&
    (status === 'IN_PROGRESS' || status === 'COMPLETED') &&
    isSurgicalProcedureClient({
      category: targetItem.category,
      procedureName: targetItem.procedureName,
      procedureCode: targetItem.procedureCode,
    })
  ) {
    assertSurgicalPlanConsentClient(
      plan,
      status === 'COMPLETED' ? 'completing' : 'starting',
    );
  }

  const allItemsPreview = plan.stages
    .flatMap((s) => s.items || [])
    .map((i) => (i.id === itemId ? { ...i, status } : i))
    .filter((i) => i.status !== 'CANCELLED');
  if (
    allItemsPreview.length > 0 &&
    allItemsPreview.every((i) => i.status === 'COMPLETED')
  ) {
    assertSurgicalPlanConsentClient(plan, 'completing');
  } else if (
    plan.status === 'Accepted' &&
    (status === 'IN_PROGRESS' || status === 'COMPLETED')
  ) {
    assertSurgicalPlanConsentClient(plan, 'starting');
  }

  const previousPlan: TreatmentPlanRecord = JSON.parse(JSON.stringify(plan));

  plan.stages = plan.stages.map((stage) => {
    const updatedItems = (stage.items || []).map((it) => {
      if (it.id !== itemId) return it;
      return {
        ...it,
        status,
        notes: notes !== undefined ? notes : it.notes,
      };
    });
    const activeStageItems = updatedItems.filter((i) => i.status !== 'CANCELLED');
    const allStageDone = activeStageItems.length > 0 && activeStageItems.every((i) => i.status === 'COMPLETED');
    const anyStageStarted = activeStageItems.some((i) => i.status === 'IN_PROGRESS' || i.status === 'COMPLETED');
    return {
      ...stage,
      status: allStageDone ? 'COMPLETED' : anyStageStarted ? 'IN_PROGRESS' : 'PLANNED',
      items: updatedItems,
    };
  });

  const allActiveItems = plan.stages.flatMap((s) => s.items || []).filter((i) => i.status !== 'CANCELLED');
  const allItemsCompleted = allActiveItems.length > 0 && allActiveItems.every((i) => i.status === 'COMPLETED');
  const anyItemStarted = allActiveItems.some((i) => i.status === 'IN_PROGRESS' || i.status === 'COMPLETED');

  if (allItemsCompleted) {
    plan.status = 'Completed';
  } else if (anyItemStarted && (plan.status === 'Proposed' || plan.status === 'Accepted' || plan.status === 'Pending' || plan.status === 'Completed')) {
    plan.status = 'In Progress';
  }

  treatmentPlansState = [...treatmentPlansState];
  emitChange();

  const targetId = plan.backendId || plan.id;
  try {
    const token = typeof browserSessionStorage !== 'undefined'
      ? (browserSessionStorage.getItem('docmatrix_auth_token') || browserLocalStorage.getItem('docmatrix_auth_token'))
      : null;
    if (token && targetId && !targetId.startsWith('TRT-')) {
      const remote = await apiClient.patch<any>(`/treatment-plans/${targetId}/items/${itemId}`, { status, notes });
      if (remote && Array.isArray(remote.stages)) {
        const synced = mapRemoteTreatmentPlan(remote);
        treatmentPlansState = treatmentPlansState.map((p) => (p === plan ? synced : p));
        emitChange();
      }
    }
  } catch (err) {
    treatmentPlansState = treatmentPlansState.map(p => p === plan ? previousPlan : p);
    emitChange();
    throw err;
  }

  return true;
};

export const migrateLegacyTreatmentPlans = async (): Promise<{ imported: number; skipped: number; errors: string[] }> => {
  const legacyPlans = treatmentPlansState.filter((p) => p.id.startsWith('TRT-') && !p.backendId);
  if (legacyPlans.length === 0) {
    return { imported: 0, skipped: 0, errors: [] };
  }

  try {
    const token = typeof browserSessionStorage !== 'undefined'
      ? (browserSessionStorage.getItem('docmatrix_auth_token') || browserLocalStorage.getItem('docmatrix_auth_token'))
      : null;
    if (!token) {
      return { imported: 0, skipped: 0, errors: ['Authentication token required for migration'] };
    }

    const payload = {
      plans: legacyPlans.map((p) => ({
        legacyId: p.id,
        patientId: p.patientId,
        procedure: p.procedure || p.title || 'General Procedure',
        category: p.category || 'General',
        toothNumber: p.toothNumber,
        status: p.status,
        cost: p.cost,
        doctor: p.doctor,
        notes: p.notes,
        date: p.date,
      })),
    };

    const res = await apiClient.post<any>('/treatment-plans/import-legacy', payload);
    await syncWithBackend();
    return res;
  } catch (err: any) {
    return { imported: 0, skipped: 0, errors: [err.message || 'Legacy migration failed'] };
  }
};

const MAX_DOCUMENT_UPLOAD_BYTES = 25 * 1024 * 1024

export interface AddPatientDocumentOptions {
  localOnly?: boolean
  id?: string
}

export const addPatientDocument = (
  data: Omit<PatientDocumentRecord, 'id' | 'uploadDate'>,
  options?: AddPatientDocumentOptions,
): PatientDocumentRecord & { _syncPromise?: Promise<PatientDocumentRecord> } => {
  const rawBase64 = data.contentBase64 || (data.url?.startsWith('data:') ? data.url.split(',')[1] : undefined)
  if (rawBase64) {
    const estimatedBytes = Math.ceil((rawBase64.replace(/=+$/, '').length * 3) / 4)
    if (estimatedBytes > MAX_DOCUMENT_UPLOAD_BYTES) {
      throw new Error('Selected file exceeds the maximum 25 MB document upload limit.')
    }
  }

  const uploadDate = new Date().toISOString().slice(0, 10)
  const localId = options?.id || `DOC-${Date.now().toString().slice(-4)}`
  const newDoc: PatientDocumentRecord = {
    ...data,
    id: localId,
    uploadDate,
  }

  if (options?.localOnly || !hasAuthToken()) {
    patientDocumentsState = [newDoc, ...patientDocumentsState.filter((d) => d.id !== newDoc.id)]
    emitChange()
    return newDoc
  }

  const uploadRequestId =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`

  let requestPromise: Promise<any>
  if (rawBase64) {
    const binary = atob(rawBase64)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i)
    }
    if (bytes.byteLength > MAX_DOCUMENT_UPLOAD_BYTES) {
      throw new Error('Selected file exceeds the maximum 25 MB document upload limit.')
    }
    const blob = new Blob([bytes], { type: data.mimeType || 'application/octet-stream' })
    const formData = new FormData()
    formData.append('file', blob, data.fileName || 'document')
    formData.append('title', data.title)
    formData.append('category', data.category)
    formData.append('fileName', data.fileName)
    formData.append('fileSize', data.fileSize)
    if (data.doctor) formData.append('doctorName', data.doctor)
    if (data.notes) formData.append('notes', data.notes)
    formData.append('mimeType', data.mimeType || 'application/octet-stream')
    formData.append('uploadRequestId', uploadRequestId)
    requestPromise = apiClient.upload<any>(
      `/patients/${encodeURIComponent(data.patientId)}/documents`,
      formData,
      () => {},
    )
  } else {
    requestPromise = apiClient.post<any>(`/patients/${encodeURIComponent(data.patientId)}/documents`, {
      title: data.title,
      category: data.category,
      fileName: data.fileName,
      fileSize: data.fileSize,
      doctorName: data.doctor,
      notes: data.notes,
      mimeType: data.mimeType,
      uploadRequestId,
    })
  }

  const _syncPromise = requestPromise.then((created) => {
    const confirmed: PatientDocumentRecord = {
      ...newDoc,
      id: created?.id || localId,
      url: created?.signedUrl || created?.previewUrl || created?.downloadUrl || newDoc.url,
      downloadUrl: created?.downloadUrl ?? newDoc.downloadUrl,
      previewUrl: created?.previewUrl ?? newDoc.previewUrl,
      signedUrl: created?.signedUrl ?? newDoc.signedUrl,
    }
    patientDocumentsState = [confirmed, ...patientDocumentsState.filter((d) => d.id !== confirmed.id)]
    emitChange()
    return confirmed
  })

  return Object.assign(newDoc, { _syncPromise })
}

export const deletePatientDocument = async (
  patientId: string,
  documentId: string,
): Promise<boolean> => {
  const previous = [...patientDocumentsState]
  patientDocumentsState = patientDocumentsState.filter((d) => d.id !== documentId)
  emitChange()

  if (hasAuthToken()) {
    try {
      await apiClient.delete(
        `/patients/${encodeURIComponent(patientId)}/documents/${encodeURIComponent(documentId)}`,
      )
      return true
    } catch (err) {
      console.error('[clinicStore] deletePatientDocument failed, rolling back:', err)
      patientDocumentsState = previous
      emitChange()
      throw err
    }
  }
  return true
}

export const addPatientConsent = (
  data: Omit<PatientConsentRecord, 'id' | 'dateRecorded'>
): PatientConsentRecord => {
  const tempId = `CNS-${Date.now().toString().slice(-4)}`
  const dateRecorded = new Date().toISOString().slice(0, 10)
  const newConsent: PatientConsentRecord = {
    ...data,
    id: tempId,
    dateRecorded,
  }
  patientConsentsState = [newConsent, ...patientConsentsState]
  emitChange()

  let persistence: Promise<void> | undefined;
  if (hasAuthToken()) {
    persistence = apiClient
      .post(`/patients/${encodeURIComponent(data.patientId)}/consents`, {
        consentType: data.consentType,
        consentText: data.consentText, signatureData: data.signatureData,
        status: data.status,
        recordedBy: data.recordedBy,
        documentRef: data.documentRef,
        notes: data.notes,
      })
      .then((created) => {
        if (created?.id) {
          patientConsentsState = patientConsentsState.map((c) =>
            c.id === tempId ? { ...c, id: created.id } : c,
          )
          emitChange()
        }
      })
      .catch((err: any) => {
        console.error('[clinicStore] addPatientConsent failed, rolling back:', err)
        patientConsentsState = patientConsentsState.filter((c) => c.id !== tempId)
        emitChange()
        throw err
      })
  }

  void persistence?.catch(() => {});
  Object.defineProperty(newConsent, '_syncPromise', { value: persistence });
  return newConsent
}

export const mapRemoteConsent = (c: any): PatientConsentRecord => ({
  id: c.id,
  patientId: c.patientId,
  patientUuid: c.patientUuid,
  appointmentId: c.appointmentId || null,
  treatmentPlanId: c.treatmentPlanId || null,
  consultationId: c.consultationId || null,
  doctorId: c.doctorId || null,
  doctorName: c.doctorName || null,
  procedureName: c.procedureName || c.consentType,
  toothNumber: c.toothNumber || null,
  treatmentArea: c.treatmentArea || null,
  templateId: c.templateId || null,
  templateVersion: c.templateVersion ?? null,
  documentVersion: c.documentVersion ?? 1,
  replacesConsentId: c.replacesConsentId || null,
  consentType: c.consentType,
  status: c.status || 'PENDING_SIGNATURE',
  consentText: c.consentText,
  consentContentSnapshot: c.consentContentSnapshot,
  signatureData: c.signatureData || c.patientSignature,
  patientSignature: c.patientSignature,
  patientSignedAt: c.patientSignedAt,
  patientSignatureMethod: c.patientSignatureMethod,
  patientAccepted: Boolean(c.patientAccepted),
  guardianName: c.guardianName,
  guardianRelationship: c.guardianRelationship,
  guardianAuthorized: Boolean(c.guardianAuthorized),
  guardianSignature: c.guardianSignature,
  guardianSignedAt: c.guardianSignedAt,
  dentistSignature: c.dentistSignature,
  dentistVerifiedBy: c.dentistVerifiedBy,
  verifiedAt: c.verifiedAt,
  declinedReason: c.declinedReason,
  declinedAt: c.declinedAt,
  cancelledReason: c.cancelledReason,
  cancelledAt: c.cancelledAt,
  expiresAt: c.expiresAt,
  evidenceHash: c.evidenceHash,
  revokedAt: c.revokedAt,
  dateRecorded: c.dateRecorded || c.createdAt?.slice(0, 10) || new Date().toISOString().slice(0, 10),
  recordedBy: c.recordedBy || 'Clinical Staff',
  documentRef: c.documentRef || '',
  notes: c.notes || '',
  createdAt: c.createdAt,
  updatedAt: c.updatedAt,
})

export const upsertPatientConsentRecord = (record: PatientConsentRecord): void => {
  const idx = patientConsentsState.findIndex((c) => c.id === record.id)
  if (idx >= 0) {
    patientConsentsState = patientConsentsState.map((c, i) => (i === idx ? { ...c, ...record } : c))
  } else {
    patientConsentsState = [record, ...patientConsentsState]
  }
  emitChange()
}

export const getConsentsForAppointment = (appointmentId: string): PatientConsentRecord[] => {
  if (!appointmentId) return []
  return patientConsentsState.filter((c) => c.appointmentId === appointmentId)
}

export const autoGenerateLocalConsentForAppointment = (appt: AppointmentRecord): PatientConsentRecord[] => {
  const procText = appt.treatmentType || appt.visitType || ''
  const procs = procText.split(/[,;]+/).map((p) => p.trim()).filter(Boolean)
  const generated: PatientConsentRecord[] = []

  for (const proc of procs) {
    const tpl = matchFrontendConsentTemplate(proc)
    if (!tpl) continue

    const duplicate = patientConsentsState.find(
      (c) =>
        c.patientId === appt.patientId &&
        c.appointmentId === appt.id &&
        (c.procedureName || '').toLowerCase() === proc.toLowerCase() &&
        !['CANCELLED', 'DECLINED', 'EXPIRED', 'Revoked', 'Declined'].includes(c.status),
    )
    if (duplicate) {
      generated.push(duplicate)
      continue
    }

    const patient = patientsState.find((p) => p.id === appt.patientId || p.backendId === appt.patientId)
    const nowIso = new Date().toISOString()
    const record: PatientConsentRecord = {
      id: `cns-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      patientId: appt.patientId,
      appointmentId: appt.id,
      doctorName: appt.doctor,
      procedureName: proc,
      templateId: tpl.id,
      templateVersion: tpl.version,
      documentVersion: 1,
      consentType: tpl.title,
      status: 'PENDING_SIGNATURE',
      dateRecorded: nowIso.slice(0, 10),
      recordedBy: 'Automated Booking System',
      documentRef: `DMX-CNS-${Date.now().toString().slice(-6)}`,
      consentText: `${tpl.title}\n\n${tpl.description}\n\nRisks:\n${tpl.risks}\n\nAlternatives:\n${tpl.alternatives}`,
      consentContentSnapshot: {
        title: tpl.title,
        procedureType: tpl.procedureType,
        procedureCategory: tpl.procedureCategory,
        templateVersion: tpl.version,
        guardianRequiredForMinors: tpl.guardianRequiredForMinors,
        clinic: {
          name: CLINIC_CONFIG.clinicName,
          address: CLINIC_CONFIG.clinicAddress,
          phone: CLINIC_CONFIG.clinicPhone,
        },
        patient: {
          id: patient?.id || appt.patientId,
          name: patient ? `${patient.firstName} ${patient.lastName}`.trim() : 'Patient',
          age: patient?.age || null,
          gender: patient?.gender || null,
          mobile: patient?.mobile ? `${patient.countryCode || '+91'} ${patient.mobile}` : null,
          address: patient ? [patient.address, patient.city, patient.state].filter(Boolean).join(', ') || null : null,
        },
        appointment: {
          id: appt.id,
          bookingRef: appt.bookingRef || appt.id,
          date: appt.date,
          time: appt.time,
        },
        procedure: {
          name: proc,
          dentistName: appt.doctor,
        },
        sections: {
          description: tpl.description,
          purpose: tpl.purpose,
          benefits: tpl.benefits,
          risks: tpl.risks,
          alternatives: tpl.alternatives,
          refusalConsequences: tpl.refusalConsequences,
          postProcedureInstructions: tpl.postProcedureInstructions,
          patientDeclaration: tpl.patientDeclaration,
          dentistDeclaration: tpl.dentistDeclaration,
        },
      },
      createdAt: nowIso,
      updatedAt: nowIso,
    }
    patientConsentsState = [record, ...patientConsentsState]
    generated.push(record)
  }

  if (generated.length > 0) emitChange()
  return generated
}

export const backfillUpcomingAppointmentConsentsLocal = (): PatientConsentRecord[] => {
  const created: PatientConsentRecord[] = []
  for (const appt of appointmentsState) {
    if (!['scheduled', 'confirmed', 'checked-in', 'in-progress'].includes(appt.status)) continue
    const res = autoGenerateLocalConsentForAppointment(appt)
    created.push(...res)
  }
  return created
}

if (!initialIsAuth) {
  backfillUpcomingAppointmentConsentsLocal()
}

export const updatePatientConsent = async (
  patientId: string,
  consentId: string,
  patch: Partial<PatientConsentRecord>,
): Promise<void> => {
  const previous = [...patientConsentsState]
  patientConsentsState = patientConsentsState.map((c) =>
    c.id === consentId ? { ...c, ...patch } : c,
  )
  emitChange()

  if (hasAuthToken()) {
    try {
      await apiClient.patch(
        `/patients/${encodeURIComponent(patientId)}/consents/${encodeURIComponent(consentId)}`,
        {
          status: patch.status,
          notes: patch.notes,
        },
      )
    } catch (err) {
      console.error('[clinicStore] updatePatientConsent failed, rolling back:', err)
      patientConsentsState = previous
      emitChange()
      throw err
    }
  }
}

export const registerPatient = savePatient

export const getToothConditionsForPatient = (patientId: string): PatientToothChartMap => {
  if (toothChartsState[patientId]) {
    return toothChartsState[patientId]
  }
  if (hasAuthToken()) {
    return {}
  }
  return initialToothCharts[patientId] ? { ...initialToothCharts[patientId] } : {}
}

export const saveToothConditionForPatient = async (
  patientId: string, toothNumber: number, condition: ToothConditionType, notes?: string
): Promise<void> => {
  const version = getClinicMutationVersion();
  if (hasAuthToken()) await apiClient.put(`/patients/${encodeURIComponent(patientId)}/tooth-chart`, { toothNumber, condition, notes });
  if (version !== getClinicMutationVersion()) return;
  toothChartsState = { ...toothChartsState, [patientId]: { ...(toothChartsState[patientId] || {}), [toothNumber]: { condition, notes } } };
  emitChange();
};

export const saveFullToothChartForPatient = (
  patientId: string,
  chart: PatientToothChartMap
) => {
  const prevChart = toothChartsState[patientId]
  toothChartsState = {
    ...toothChartsState,
    [patientId]: { ...chart }
  }
  emitChange()

  if (hasAuthToken()) {
    apiClient
      .post(`/patients/${encodeURIComponent(patientId)}/tooth-chart/batch`, {
        chart,
      })
      .catch((err: any) => {
        console.error('[clinicStore] saveFullToothChart failed, rolling back:', err)
        if (prevChart) {
          toothChartsState = {
            ...toothChartsState,
            [patientId]: prevChart
          }
        } else {
          const copy = { ...toothChartsState }
          delete copy[patientId]
          toothChartsState = copy
        }
        emitChange()
      })
  }
}

export const resetStoreForTesting = () => {
  pendingAppointmentMutations.clear();
  setAppointmentScheduleConfig();
  clearClinicStore();
  walkInCounter = 101;
}


// ─────────────────────────────────────────────────────────────────────────────
// 10. ONLINE / MISSED ENQUIRIES ACTIONS
// ─────────────────────────────────────────────────────────────────────────────

export const addEnquiry = async (enquiry: {
  name: string
  phone?: string
  email?: string
  request: string
  status?: 'PENDING' | 'CONTACTED' | 'CONVERTED' | 'DISMISSED'
  notes?: string
}): Promise<EnquiryRecord> => {
  const newEnquiry: EnquiryRecord = {
    id: `enq-${Date.now()}`,
    name: enquiry.name.trim(),
    phone: enquiry.phone?.trim() || '',
    email: enquiry.email?.trim() || '',
    request: enquiry.request.trim(),
    status: enquiry.status || 'PENDING',
    notes: enquiry.notes?.trim() || '',
    createdAt: new Date().toISOString(),
  }

  enquiriesState = [newEnquiry, ...enquiriesState];
  emitChange();

  if (hasAuthToken()) {
    try {
      const payload = {
        name: newEnquiry.name,
        ...(newEnquiry.phone ? { phone: newEnquiry.phone } : {}),
        ...(newEnquiry.email ? { email: newEnquiry.email } : {}),
        request: newEnquiry.request,
        status: newEnquiry.status,
        ...(newEnquiry.notes ? { notes: newEnquiry.notes } : {}),
      };
      const created: any = await apiClient.post('/enquiries', payload);
      if (created?.id && created.id !== newEnquiry.id) {
        enquiriesState = enquiriesState.map((e) => (e.id === newEnquiry.id ? { ...e, id: created.id } : e));
        emitChange();
        return { ...newEnquiry, id: created.id };
      }
    } catch (err) {
      enquiriesState = enquiriesState.filter((e) => e.id !== newEnquiry.id);
      emitChange();
      console.warn('[clinicStore] addEnquiry failed on backend:', err);
      throw err;
    }
  }

  return newEnquiry;
};

export const updateEnquiryStatus = (id: string, status: 'PENDING' | 'CONTACTED' | 'CONVERTED' | 'DISMISSED'): void => {
  const prevEnquiries = [...enquiriesState];
  enquiriesState = enquiriesState.map((e) => (e.id === id ? { ...e, status } : e));
  emitChange();

  if (hasAuthToken()) {
    apiClient.patch(`/enquiries/${id}`, { status }).catch((err) => {
      console.warn('[clinicStore] updateEnquiryStatus failed on backend:', err);
      enquiriesState = prevEnquiries;
      emitChange();
    });
  }
};

export const dismissEnquiry = (id: string): void => {
  const prevEnquiries = [...enquiriesState];
  enquiriesState = enquiriesState.filter((e) => e.id !== id);
  emitChange();

  if (hasAuthToken()) {
    apiClient.delete(`/enquiries/${id}`).catch((err) => {
      console.warn('[clinicStore] dismissEnquiry failed on backend:', err);
      enquiriesState = prevEnquiries;
      emitChange();
    });
  }
};

// -----------------------------------------------------------------------------
// Digital Prescriptions (Rx) Mutations
// -----------------------------------------------------------------------------

export const addPrescription = async (prescription: {
  clinicalNoteId?: string
  patientId: string
  doctorId?: string
  diagnosis: string
  clinicalNotes?: string
  prescribedAt?: string
  items: Array<{
    medicineName: string
    strength?: string
    dosage: string
    route?: string
    frequency: string
    duration: string
    quantity?: number
    instructions?: string
  }>
}): Promise<PrescriptionRecord> => {
  const ctx = captureClinicMutationContext();
  const tempId = nextLocalId('rx');
  const optimisticNumber = `RX-${1000 + prescriptionsState.length + 1}`;

  // Find matching patient record for local preview
  const matchedPatient = patientsState.find(
    (p) => p.id === prescription.patientId || p.backendId === prescription.patientId
  );

  const localPrescription: PrescriptionRecord = {
    id: tempId,
    patientId: matchedPatient?.backendId || prescription.patientId,
    doctorId: prescription.doctorId || 'doc-current',
    prescriptionNumber: optimisticNumber,
    clinicalNoteId: prescription.clinicalNoteId,
    diagnosis: prescription.diagnosis.trim(),
    clinicalNotes: prescription.clinicalNotes?.trim() || '',
    status: 'DRAFT',
    prescribedAt: prescription.prescribedAt || new Date().toISOString(),
    items: prescription.items.map((it, idx) => ({
      id: `rxi-${tempId}-${idx}`,
      medicineName: it.medicineName.trim(),
      strength: it.strength?.trim() || '',
      dosage: it.dosage.trim(),
      route: it.route?.trim() || 'Oral',
      frequency: it.frequency.trim(),
      duration: it.duration.trim(),
      quantity: it.quantity,
      instructions: it.instructions?.trim() || '',
    })),
    patient: matchedPatient
      ? {
        id: matchedPatient.backendId || matchedPatient.id,
        patientCode: matchedPatient.id,
        firstName: matchedPatient.firstName,
        lastName: matchedPatient.lastName,
        gender: matchedPatient.gender,
        dateOfBirth: matchedPatient.dateOfBirth,
        mobile: matchedPatient.mobile,
        medicalSafetyAlerts: (matchedPatient as any).medicalAlerts || (matchedPatient.allergiesDetails ? [matchedPatient.allergiesDetails] : []),
      }
      : undefined,
  };

  prescriptionsState = [localPrescription, ...prescriptionsState];
  emitChange();

  if (hasAuthToken()) {
    try {
      const created = await apiClient.post<any>('/prescriptions', {
        patientId: matchedPatient?.backendId || prescription.patientId,
        doctorId: prescription.doctorId,
        clinicalNoteId: prescription.clinicalNoteId,
        diagnosis: prescription.diagnosis.trim(),
        clinicalNotes: prescription.clinicalNotes?.trim() || undefined,
        prescribedAt: prescription.prescribedAt || undefined,
        items: prescription.items,
      });

      if (!isClinicMutationContextValid(ctx)) {
        throw new Error('Session changed.');
      }

      if (created?.id) {
        prescriptionsState = prescriptionsState.map((rx) =>
          rx.id === tempId
            ? {
              ...rx,
              id: created.id,
              prescriptionNumber: created.prescriptionNumber || rx.prescriptionNumber,
              status: created.status || rx.status,
              items: Array.isArray(created.items) ? created.items : rx.items,
              patient: created.patient || rx.patient,
              doctor: created.doctor || rx.doctor,
              createdAt: created.createdAt,
            }
            : rx
        );
        emitChange();
        return prescriptionsState.find((p) => p.id === created.id) || localPrescription;
      }
    } catch (err) {
      if (!isClinicMutationContextValid(ctx) || (err instanceof Error && err.message === 'Session changed.')) {
        throw new Error('Session changed.');
      }
      console.warn('[clinicStore] addPrescription failed on backend, rolling back:', err);
      prescriptionsState = prescriptionsState.filter((rx) => rx.id !== tempId);
      emitChange();
      throw err;
    }
  }

  return localPrescription;
};

export const updatePrescription = async (
  id: string,
  patch: {
    clinicalNoteId?: string | null
    diagnosis?: string
    clinicalNotes?: string
    prescribedAt?: string
    items?: Array<{
      medicineName: string
      strength?: string
      dosage: string
      route?: string
      frequency: string
      duration: string
      quantity?: number
      instructions?: string
    }>
  }
): Promise<void> => {
  const ctx = captureClinicMutationContext();
  const prevEntry = prescriptionsState.find((rx) => rx.id === id);
  prescriptionsState = prescriptionsState.map((rx) => {
    if (rx.id !== id) return rx;
    return {
      ...rx,
      ...(patch.clinicalNoteId !== undefined ? { clinicalNoteId: patch.clinicalNoteId || undefined } : {}),
      ...(patch.diagnosis !== undefined ? { diagnosis: patch.diagnosis.trim() } : {}),
      ...(patch.clinicalNotes !== undefined ? { clinicalNotes: patch.clinicalNotes.trim() } : {}),
      ...(patch.prescribedAt !== undefined ? { prescribedAt: patch.prescribedAt } : {}),
      ...(patch.items !== undefined
        ? {
          items: patch.items.map((it, idx) => ({
            id: `rxi-upd-${idx}`,
            medicineName: it.medicineName.trim(),
            strength: it.strength?.trim() || '',
            dosage: it.dosage.trim(),
            route: it.route?.trim() || 'Oral',
            frequency: it.frequency.trim(),
            duration: it.duration.trim(),
            quantity: it.quantity,
            instructions: it.instructions?.trim() || '',
          })),
        }
        : {}),
    };
  });
  emitChange();

  if (hasAuthToken()) {
    try {
      const updated = await apiClient.patch<any>(`/prescriptions/${id}`, patch);
      if (!isClinicMutationContextValid(ctx)) {
        throw new Error('Session changed.');
      }
      if (updated?.id) {
        prescriptionsState = prescriptionsState.map((rx) =>
          rx.id === id
            ? {
              ...rx,
              diagnosis: updated.diagnosis || rx.diagnosis,
              clinicalNotes: updated.clinicalNotes ?? rx.clinicalNotes,
              items: Array.isArray(updated.items) ? updated.items : rx.items,
            }
            : rx
        );
        emitChange();
      }
    } catch (err) {
      if (!isClinicMutationContextValid(ctx) || (err instanceof Error && err.message === 'Session changed.')) {
        throw new Error('Session changed.');
      }
      console.warn('[clinicStore] updatePrescription failed on backend, rolling back:', err);
      if (prevEntry) {
        prescriptionsState = prescriptionsState.map((rx) => (rx.id === id ? prevEntry : rx));
        emitChange();
      }
      throw err;
    }
  }
};

/**
 * Finalize a prescription.
 * Strict constraint: Never display a prescription as finalized until the backend confirms success.
 */
export const finalizePrescription = async (id: string): Promise<PrescriptionRecord> => {
  if (hasAuthToken()) {
    // Await server confirmation BEFORE updating store state to FINALIZED
    const finalized = await apiClient.post<any>(`/prescriptions/${id}/finalize`, {});
    prescriptionsState = prescriptionsState.map((rx) =>
      rx.id === id
        ? {
          ...rx,
          status: 'FINALIZED',
          finalizedAt: finalized?.finalizedAt || new Date().toISOString(),
          finalizedById: finalized?.finalizedById,
          doctor: finalized?.doctor || rx.doctor,
          patient: finalized?.patient || rx.patient,
        }
        : rx
    );
    emitChange();
    const result = prescriptionsState.find((p) => p.id === id);
    if (!result) throw new Error('Prescription not found after finalization');
    return result;
  } else {
    // Demo mode offline fallback
    prescriptionsState = prescriptionsState.map((rx) =>
      rx.id === id
        ? {
          ...rx,
          status: 'FINALIZED',
          finalizedAt: new Date().toISOString(),
        }
        : rx
    );
    emitChange();
    const result = prescriptionsState.find((p) => p.id === id);
    if (!result) throw new Error('Prescription not found after finalization');
    return result;
  }
};

/**
 * Cancel a prescription with mandatory clinical reason.
 */
export const cancelPrescription = async (id: string, reason: string): Promise<void> => {
  if (hasAuthToken()) {
    const cancelled = await apiClient.post<any>(`/prescriptions/${id}/cancel`, {
      reason: reason.trim(),
    });
    prescriptionsState = prescriptionsState.map((rx) =>
      rx.id === id
        ? {
          ...rx,
          status: 'CANCELLED',
          cancelledAt: cancelled?.cancelledAt || new Date().toISOString(),
          cancelledById: cancelled?.cancelledById,
          cancellationReason: reason.trim(),
        }
        : rx
    );
    emitChange();
  } else {
    prescriptionsState = prescriptionsState.map((rx) =>
      rx.id === id
        ? {
          ...rx,
          status: 'CANCELLED',
          cancelledAt: new Date().toISOString(),
          cancellationReason: reason.trim(),
        }
        : rx
    );
    emitChange();
  }
};

export const refreshPrescriptions = async (): Promise<void> => {
  if (!hasAuthToken()) return;
  const ctx = captureClinicMutationContext();
  try {
    const remote = await apiClient.get<any[]>('/prescriptions');
    if (!isClinicMutationContextValid(ctx)) {
      throw new Error('Session changed.');
    }
    if (Array.isArray(remote)) {
      prescriptionsState = remote.map((p: any) => ({
        id: p.id,
        clinicId: p.clinicId,
        patientId: p.patientId,
        doctorId: p.doctorId,
        prescriptionNumber: p.prescriptionNumber,
        clinicalNoteId: p.clinicalNoteId,
        diagnosis: p.diagnosis,
        clinicalNotes: p.clinicalNotes || '',
        status: p.status,
        prescribedAt: p.prescribedAt || p.createdAt,
        finalizedAt: p.finalizedAt,
        finalizedById: p.finalizedById,
        cancelledAt: p.cancelledAt,
        cancelledById: p.cancelledById,
        cancellationReason: p.cancellationReason,
        createdAt: p.createdAt,
        items: Array.isArray(p.items)
          ? p.items.map((it: any) => ({
            id: it.id,
            prescriptionId: it.prescriptionId,
            medicineName: it.medicineName,
            strength: it.strength || '',
            dosage: it.dosage,
            route: it.route || 'Oral',
            frequency: it.frequency,
            duration: it.duration,
            quantity: it.quantity,
            instructions: it.instructions || '',
          }))
          : [],
        patient: p.patient
          ? {
            id: p.patient.id,
            patientCode: p.patient.patientCode,
            firstName: p.patient.firstName,
            lastName: p.patient.lastName,
            gender: p.patient.gender,
            dateOfBirth: p.patient.dateOfBirth,
            mobile: p.patient.mobile,
            medicalSafetyAlerts: Array.isArray(p.patient.medicalSafetyAlerts)
              ? p.patient.medicalSafetyAlerts
              : [],
          }
          : undefined,
        doctor: p.doctor
          ? {
            id: p.doctor.id,
            fullName: p.doctor.fullName,
            email: p.doctor.email,
            role: p.doctor.role,
          }
          : undefined,
      }));
      emitChange();
    }
  } catch (err) {
    if (err instanceof Error && err.message === 'Session changed.') {
      throw err;
    }
    console.warn('[clinicStore] refreshPrescriptions failed:', err);
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// CLINICAL NOTES MANAGEMENT (STRUCTURED DENTAL CONSULTATIONS)
// ─────────────────────────────────────────────────────────────────────────────

export interface ClinicalNoteInput {
  id?: string;
  patientId: string;
  appointmentId?: string | null;
  doctorId?: string;
  doctorName?: string;
  consultationDate?: string;
  consultationType?: string;
  chiefComplaint?: string;
  symptoms?: string;
  symptomDuration?: string;
  painSeverity?: number;
  historyNotes?: string;
  extraoralFindings?: string;
  intraoralFindings?: string;
  toothSpecificFindings?: string;
  periodontalFindings?: string;
  examinationNotes?: string;
  primaryDiagnosis?: string;
  additionalDiagnoses?: any;
  diagnosisNotes?: string;
  treatmentPerformed?: string;
  treatmentToothNumber?: string;
  treatmentDescription?: string;
  materialsUsed?: string;
  treatmentOutcome?: string;
  treatmentRecommendations?: string;
  referralNotes?: string;
  followUpRequired?: boolean;
  followUpDate?: string;
  followUpInstructions?: string;
  patientAdvice?: string;
  isFinalized?: boolean;

  // Legacy fields
  visitDate?: string;
  complaint?: string;
  findings?: string;
  plan?: string;
}

export const normalizeClinicalNoteAddendum = (
  a: any,
  fallbackNoteId?: string,
): ClinicalNoteAddendumRecord => {
  const authorName = a?.authorName || a?.doctorName || 'Attending Doctor';
  const authorId = a?.authorId || a?.doctorId;
  return {
    id: a?.id || `add-${Date.now()}`,
    noteId: a?.clinicalNoteId || a?.noteId || fallbackNoteId || '',
    clinicalNoteId: a?.clinicalNoteId || a?.noteId || fallbackNoteId,
    content: a?.content || '',
    authorId,
    authorName,
    doctorId: authorId,
    doctorName: authorName,
    createdAt: a?.createdAt || new Date().toISOString(),
  };
};

export const refreshClinicalNotes = async (): Promise<void> => {
  if (!hasAuthToken()) return;
  try {
    const remote = await apiClient.get<any[]>('/clinical-notes');
    if (Array.isArray(remote)) {
      clinicalNotesState = remote.map(mapRemoteClinicalNote);
      emitChange();
    }
  } catch (err) {
    console.warn('[clinicStore] refreshClinicalNotes failed:', err);
  }
};

export const mapRemoteClinicalNote = (n: any): ClinicalNoteRecord => ({
  id: n.id,
  clinicId: n.clinicId,
  patientId: n.patient?.patientCode || n.patientId,
  appointmentId: n.appointmentId ?? undefined,
  doctorId: n.doctorId,
  noteNumber: n.noteNumber,
  consultationDate: n.consultationDate,
  consultationType: n.consultationType,
  status: n.status,
  isFinalized: n.status === 'FINALIZED',
  finalizedAt: n.finalizedAt,
  finalizedById: n.finalizedById,
  finalizedByName: n.finalizedByName,
  doctorName: n.doctor?.fullName || n.finalizedByName || 'Attending Doctor',
  chiefComplaint: n.chiefComplaint,
  symptoms: n.symptoms,
  symptomDuration: n.symptomDuration,
  painSeverity: n.painSeverity,
  historyNotes: n.historyNotes,
  extraoralFindings: n.extraoralFindings,
  intraoralFindings: n.intraoralFindings,
  toothSpecificFindings: n.toothSpecificFindings,
  periodontalFindings: n.periodontalFindings,
  examinationNotes: n.examinationNotes,
  primaryDiagnosis: n.primaryDiagnosis,
  additionalDiagnoses: n.additionalDiagnoses,
  diagnosisNotes: n.diagnosisNotes,
  treatmentPerformed: n.treatmentPerformed,
  treatmentToothNumber: n.treatmentToothNumber,
  treatmentDescription: n.treatmentDescription,
  materialsUsed: n.materialsUsed,
  treatmentOutcome: n.treatmentOutcome,
  treatmentRecommendations: n.treatmentRecommendations,
  referralNotes: n.referralNotes,
  followUpRequired: n.followUpRequired,
  followUpDate: n.followUpDate,
  followUpInstructions: n.followUpInstructions,
  patientAdvice: n.patientAdvice,
  addenda: Array.isArray(n.addenda)
    ? n.addenda.map((a: any) => normalizeClinicalNoteAddendum(a, n.id))
    : [],
  visitDate: n.consultationDate ? n.consultationDate.slice(0, 10) : (n.createdAt ? n.createdAt.slice(0, 10) : getTodayDateStr()),
  complaint: n.chiefComplaint || '',
  findings: n.examinationNotes || n.intraoralFindings || '',
  plan: n.treatmentRecommendations || n.treatmentPerformed || '',
  patient: n.patient
    ? {
      id: n.patient.id,
      patientCode: n.patient.patientCode,
      firstName: n.patient.firstName,
      lastName: n.patient.lastName,
      gender: n.patient.gender,
      dateOfBirth: n.patient.dateOfBirth,
      mobile: n.patient.mobile,
      medicalSafetyAlerts: Array.isArray(n.patient.medicalSafetyAlerts)
        ? n.patient.medicalSafetyAlerts
        : [],
    }
    : undefined,
  doctor: n.doctor
    ? {
      id: n.doctor.id,
      fullName: n.doctor.fullName,
      email: n.doctor.email,
      role: n.doctor.role,
    }
    : undefined,
  appointment: n.appointment || undefined,
  createdAt: n.createdAt || new Date().toISOString(),
  updatedAt: n.updatedAt,
});

export const fetchClinicalNoteById = async (id: string): Promise<ClinicalNoteRecord | null> => {
  const normalizedId = id.trim();
  if (!normalizedId) return null;
  const existing = clinicalNotesState.find((n) => n.id === normalizedId);
  if (!hasAuthToken()) return existing || null;

  try {
    const remote = await apiClient.get<any>(`/clinical-notes/${encodeURIComponent(normalizedId)}`);
    if (remote?.id) {
      const mapped = mapRemoteClinicalNote(remote);
      const idx = clinicalNotesState.findIndex((n) => n.id === mapped.id);
      if (idx >= 0) {
        clinicalNotesState = clinicalNotesState.map((n, i) => (i === idx ? mapped : n));
      } else {
        clinicalNotesState = [mapped, ...clinicalNotesState];
      }
      emitChange();
      return mapped;
    }
  } catch (err) {
    console.warn('[clinicStore] fetchClinicalNoteById failed:', err);
  }
  return existing || null;
};

export const fetchAppointmentClinicalNotes = async (
  appointmentId: string
): Promise<ClinicalNoteRecord[]> => {
  const normalizedId = appointmentId.trim();
  if (!normalizedId) return [];

  if (hasAuthToken()) {
    try {
      const remote = await apiClient.get<any[]>(`/appointments/${encodeURIComponent(normalizedId)}/clinical-notes`);
      if (Array.isArray(remote)) {
        const mapped: ClinicalNoteRecord[] = remote.map(mapRemoteClinicalNote);

        const mappedById = new Map(mapped.map((m) => [m.id, m]));
        const retainedOthers = clinicalNotesState.filter(
          (cn) => cn.appointmentId !== normalizedId && !mappedById.has(cn.id)
        );
        clinicalNotesState = [...mapped, ...retainedOthers];
        emitChange();
        return mapped;
      }
    } catch (err) {
      console.warn('[clinicStore] fetchAppointmentClinicalNotes failed:', err);
    }
  }

  return clinicalNotesState.filter((cn) => cn.appointmentId === normalizedId);
};

export const addClinicalNote = (
  note: ClinicalNoteInput
): Promise<ClinicalNoteRecord> & ClinicalNoteRecord => {
  const matchedPatient = patientsState.find(
    (p) =>
      p.id.toLowerCase() === note.patientId.toLowerCase() ||
      (p.backendId && p.backendId.toLowerCase() === note.patientId.toLowerCase())
  );

  const tempId = note.id || `not-temp-${Date.now()}`;
  const optimisticNumber = `CN-${1000 + clinicalNotesState.length + 1}`;
  const visitDate = note.consultationDate
    ? note.consultationDate.slice(0, 10)
    : (note.visitDate || getTodayDateStr());
  const chiefComplaint = (note.chiefComplaint || note.complaint || 'Routine dental consultation').trim();
  const primaryDiagnosis = (note.primaryDiagnosis || 'Clinical Examination').trim();
  const examinationNotes = (note.examinationNotes || note.findings || '').trim();
  const treatmentRecommendations = (note.treatmentRecommendations || note.plan || '').trim();

  const safeAppointmentId =
    typeof note.appointmentId === 'string' && note.appointmentId.trim()
      ? note.appointmentId.trim()
      : undefined;
  const matchedAppt = safeAppointmentId ? findAppointment(appointmentsState, safeAppointmentId) : undefined;
  const resolvedBackendAppointmentId = matchedAppt?.backendId || matchedAppt?.id || safeAppointmentId;

  const localNote: ClinicalNoteRecord = {
    id: tempId,
    noteNumber: optimisticNumber,
    clinicId: undefined,
    patientId: matchedPatient?.id || note.patientId,
    appointmentId: resolvedBackendAppointmentId,
    appointment: matchedAppt
      ? {
        id: matchedAppt.backendId || matchedAppt.id,
        date: matchedAppt.date,
        time: matchedAppt.time,
        visitType: matchedAppt.visitType,
        treatmentType: matchedAppt.treatmentType,
        status: matchedAppt.status,
        bookingRef: matchedAppt.bookingRef,
      }
      : undefined,
    doctorId: note.doctorId || 'doc-current',
    doctorName: note.doctorName || 'Attending Doctor',
    consultationDate: note.consultationDate || new Date().toISOString(),
    consultationType: note.consultationType || 'ROUTINE_CHECKUP',
    status: note.isFinalized ? 'FINALIZED' : 'DRAFT',
    finalizedAt: note.isFinalized ? new Date().toISOString() : undefined,
    finalizedByName: note.isFinalized ? (note.doctorName || 'Attending Doctor') : undefined,
    chiefComplaint,
    symptoms: note.symptoms?.trim() || '',
    symptomDuration: note.symptomDuration?.trim() || '',
    painSeverity: typeof note.painSeverity === 'number' ? note.painSeverity : 0,
    historyNotes: note.historyNotes?.trim() || '',
    extraoralFindings: note.extraoralFindings?.trim() || '',
    intraoralFindings: note.intraoralFindings?.trim() || '',
    toothSpecificFindings: note.toothSpecificFindings?.trim() || '',
    periodontalFindings: note.periodontalFindings?.trim() || '',
    examinationNotes,
    primaryDiagnosis,
    additionalDiagnoses: note.additionalDiagnoses,
    diagnosisNotes: note.diagnosisNotes?.trim() || '',
    treatmentPerformed: note.treatmentPerformed?.trim() || '',
    treatmentToothNumber: note.treatmentToothNumber?.trim() || '',
    treatmentDescription: note.treatmentDescription?.trim() || '',
    materialsUsed: note.materialsUsed?.trim() || '',
    treatmentOutcome: note.treatmentOutcome?.trim() || '',
    treatmentRecommendations,
    referralNotes: note.referralNotes?.trim() || '',
    followUpRequired: Boolean(note.followUpRequired),
    followUpDate: note.followUpDate,
    followUpInstructions: note.followUpInstructions?.trim() || '',
    patientAdvice: note.patientAdvice?.trim() || '',
    addenda: [],
    visitDate,
    complaint: chiefComplaint,
    findings: examinationNotes || note.intraoralFindings || '',
    plan: treatmentRecommendations || note.treatmentPerformed || '',
    createdAt: new Date().toISOString(),
    patient: matchedPatient
      ? {
        id: matchedPatient.id,
        patientCode: matchedPatient.id,
        firstName: matchedPatient.firstName,
        lastName: matchedPatient.lastName,
        gender: matchedPatient.gender,
        dateOfBirth: matchedPatient.dateOfBirth,
        mobile: matchedPatient.mobile,
        medicalSafetyAlerts: (matchedPatient as any).medicalAlerts || (matchedPatient.allergiesDetails ? [matchedPatient.allergiesDetails] : []),
      }
      : undefined,
  };

  const prevNotes = [...clinicalNotesState];
  clinicalNotesState = [localNote, ...clinicalNotesState];
  emitChange();

  const promise = (async () => {
    if (hasAuthToken()) {
      try {
        const created = await apiClient.post<any>('/clinical-notes', {
          patientId: matchedPatient?.backendId || note.patientId,
          appointmentId: resolvedBackendAppointmentId,
          doctorId: note.doctorId,
          consultationDate: note.consultationDate,
          consultationType: note.consultationType,
          chiefComplaint,
          symptoms: note.symptoms?.trim() || undefined,
          symptomDuration: note.symptomDuration?.trim() || undefined,
          painSeverity: typeof note.painSeverity === 'number' ? note.painSeverity : undefined,
          historyNotes: note.historyNotes?.trim() || undefined,
          extraoralFindings: note.extraoralFindings?.trim() || undefined,
          intraoralFindings: note.intraoralFindings?.trim() || undefined,
          toothSpecificFindings: note.toothSpecificFindings?.trim() || undefined,
          periodontalFindings: note.periodontalFindings?.trim() || undefined,
          examinationNotes: examinationNotes || undefined,
          primaryDiagnosis,
          additionalDiagnoses: note.additionalDiagnoses,
          diagnosisNotes: note.diagnosisNotes?.trim() || undefined,
          treatmentPerformed: note.treatmentPerformed?.trim() || undefined,
          treatmentToothNumber: note.treatmentToothNumber?.trim() || undefined,
          treatmentDescription: note.treatmentDescription?.trim() || undefined,
          materialsUsed: note.materialsUsed?.trim() || undefined,
          treatmentOutcome: note.treatmentOutcome?.trim() || undefined,
          treatmentRecommendations: treatmentRecommendations || undefined,
          referralNotes: note.referralNotes?.trim() || undefined,
          followUpRequired: note.followUpRequired,
          followUpDate: note.followUpDate,
          followUpInstructions: note.followUpInstructions?.trim() || undefined,
          patientAdvice: note.patientAdvice?.trim() || undefined,
          isFinalized: note.isFinalized,
        });

        if (created?.id) {
          const mappedCreated = mapRemoteClinicalNote(created);
          clinicalNotesState = clinicalNotesState.map((cn) =>
            cn.id === tempId
              ? {
                ...cn,
                ...mappedCreated,
                appointmentId: mappedCreated.appointmentId ?? cn.appointmentId,
                appointment: mappedCreated.appointment ?? cn.appointment,
              }
              : cn
          );
          emitChange();
          return clinicalNotesState.find((c) => c.id === created.id) || mappedCreated;
        }
      } catch (err) {
        console.warn('[clinicStore] addClinicalNote failed on backend, rolling back:', err);
        clinicalNotesState = prevNotes;
        emitChange();
        throw err;
      }
    }
    return localNote;
  })();

  Object.assign(promise, localNote);
  return promise as any;
};

export const saveClinicalNote = addClinicalNote;

export const updateClinicalNote = async (
  id: string,
  patch: Partial<ClinicalNoteInput>
): Promise<ClinicalNoteRecord> => {
  const existingNote = clinicalNotesState.find((cn) => cn.id === id);
  if (existingNote && (existingNote.status === 'FINALIZED' || existingNote.isFinalized)) {
    throw new Error(
      'Finalized clinical notes cannot be edited. Add an auditable addendum instead.'
    );
  }

  const prevNotes = [...clinicalNotesState];
  const normalizedApptPatch =
    patch.appointmentId === null
      ? null
      : typeof patch.appointmentId === 'string' && patch.appointmentId.trim()
        ? patch.appointmentId.trim()
        : undefined;
  const matchedPatchAppt =
    typeof normalizedApptPatch === 'string' ? findAppointment(appointmentsState, normalizedApptPatch) : undefined;
  const resolvedPatchApptId =
    normalizedApptPatch === null
      ? null
      : typeof normalizedApptPatch === 'string'
        ? (matchedPatchAppt?.backendId || matchedPatchAppt?.id || normalizedApptPatch)
        : undefined;

  clinicalNotesState = clinicalNotesState.map((cn) => {
    if (cn.id !== id) return cn;
    return {
      ...cn,
      ...(resolvedPatchApptId === null
        ? { appointmentId: undefined, appointment: undefined }
        : typeof resolvedPatchApptId === 'string'
          ? {
            appointmentId: resolvedPatchApptId,
            appointment: matchedPatchAppt
              ? {
                id: matchedPatchAppt.backendId || matchedPatchAppt.id,
                date: matchedPatchAppt.date,
                time: matchedPatchAppt.time,
                visitType: matchedPatchAppt.visitType,
                treatmentType: matchedPatchAppt.treatmentType,
                status: matchedPatchAppt.status,
                bookingRef: matchedPatchAppt.bookingRef,
              }
              : cn.appointment,
          }
          : {}),
      ...(patch.chiefComplaint !== undefined ? { chiefComplaint: patch.chiefComplaint.trim(), complaint: patch.chiefComplaint.trim() } : {}),
      ...(patch.primaryDiagnosis !== undefined ? { primaryDiagnosis: patch.primaryDiagnosis.trim() } : {}),
      ...(patch.examinationNotes !== undefined ? { examinationNotes: patch.examinationNotes.trim(), findings: patch.examinationNotes.trim() } : {}),
      ...(patch.treatmentRecommendations !== undefined ? { treatmentRecommendations: patch.treatmentRecommendations.trim(), plan: patch.treatmentRecommendations.trim() } : {}),
      ...(patch.symptoms !== undefined ? { symptoms: patch.symptoms } : {}),
      ...(patch.symptomDuration !== undefined ? { symptomDuration: patch.symptomDuration } : {}),
      ...(patch.painSeverity !== undefined ? { painSeverity: patch.painSeverity } : {}),
      ...(patch.historyNotes !== undefined ? { historyNotes: patch.historyNotes } : {}),
      ...(patch.extraoralFindings !== undefined ? { extraoralFindings: patch.extraoralFindings } : {}),
      ...(patch.intraoralFindings !== undefined ? { intraoralFindings: patch.intraoralFindings } : {}),
      ...(patch.toothSpecificFindings !== undefined ? { toothSpecificFindings: patch.toothSpecificFindings } : {}),
      ...(patch.periodontalFindings !== undefined ? { periodontalFindings: patch.periodontalFindings } : {}),
      ...(patch.additionalDiagnoses !== undefined ? { additionalDiagnoses: patch.additionalDiagnoses } : {}),
      ...(patch.diagnosisNotes !== undefined ? { diagnosisNotes: patch.diagnosisNotes } : {}),
      ...(patch.treatmentPerformed !== undefined ? { treatmentPerformed: patch.treatmentPerformed } : {}),
      ...(patch.treatmentToothNumber !== undefined ? { treatmentToothNumber: patch.treatmentToothNumber } : {}),
      ...(patch.treatmentDescription !== undefined ? { treatmentDescription: patch.treatmentDescription } : {}),
      ...(patch.materialsUsed !== undefined ? { materialsUsed: patch.materialsUsed } : {}),
      ...(patch.treatmentOutcome !== undefined ? { treatmentOutcome: patch.treatmentOutcome } : {}),
      ...(patch.referralNotes !== undefined ? { referralNotes: patch.referralNotes } : {}),
      ...(patch.followUpRequired !== undefined ? { followUpRequired: patch.followUpRequired } : {}),
      ...(patch.followUpDate !== undefined ? { followUpDate: patch.followUpDate } : {}),
      ...(patch.followUpInstructions !== undefined ? { followUpInstructions: patch.followUpInstructions } : {}),
      ...(patch.patientAdvice !== undefined ? { patientAdvice: patch.patientAdvice } : {}),
      ...(patch.consultationDate !== undefined ? { consultationDate: patch.consultationDate, visitDate: patch.consultationDate.slice(0, 10) } : {}),
      updatedAt: new Date().toISOString(),
    };
  });
  emitChange();

  const isLikelyBackendId = typeof id === 'string' &&
    id.length > 8 &&
    !id.startsWith('NOT-') &&
    !id.startsWith('cn-local-') &&
    !id.startsWith('temp-');

  if (hasAuthToken() && isLikelyBackendId) {
    try {
      const apiPatch: Record<string, any> = {};
      const allowedPatchFields = [
        'consultationDate',
        'consultationType',
        'chiefComplaint',
        'symptoms',
        'symptomDuration',
        'painSeverity',
        'historyNotes',
        'extraoralFindings',
        'intraoralFindings',
        'toothSpecificFindings',
        'periodontalFindings',
        'examinationNotes',
        'primaryDiagnosis',
        'additionalDiagnoses',
        'diagnosisNotes',
        'treatmentPerformed',
        'treatmentToothNumber',
        'treatmentDescription',
        'materialsUsed',
        'treatmentOutcome',
        'treatmentRecommendations',
        'referralNotes',
        'followUpRequired',
        'followUpDate',
        'followUpInstructions',
        'patientAdvice',
      ];
      for (const field of allowedPatchFields) {
        if ((patch as Record<string, any>)[field] !== undefined) {
          apiPatch[field] = (patch as Record<string, any>)[field];
        }
      }
      if (resolvedPatchApptId !== undefined) {
        apiPatch.appointmentId = resolvedPatchApptId;
      }
      const updated = await apiClient.patch<any>(`/clinical-notes/${id}`, apiPatch);
      if (updated?.id) {
        const mappedUpdated = mapRemoteClinicalNote(updated);
        clinicalNotesState = clinicalNotesState.map((cn) =>
          cn.id === id
            ? {
              ...cn,
              ...mappedUpdated,
              appointmentId: mappedUpdated.appointmentId ?? cn.appointmentId,
              appointment: mappedUpdated.appointment ?? cn.appointment,
            }
            : cn
        );
        emitChange();
        return clinicalNotesState.find((c) => c.id === id)!;
      }
    } catch (err) {
      console.warn('[clinicStore] updateClinicalNote failed on backend, rolling back:', err);
      clinicalNotesState = prevNotes;
      emitChange();
      throw err;
    }
  }

  return clinicalNotesState.find((c) => c.id === id)!;
};

export const finalizeClinicalNote = async (id: string): Promise<ClinicalNoteRecord> => {
  const target = clinicalNotesState.find((c) => c.id === id);
  if (!target) {
    throw new Error('Clinical note not found');
  }

  const authUser: any = getPermissionUser();

  const prevNotes = [...clinicalNotesState];
  const practitionerName = authUser?.fullName || authUser?.name || target.doctorName || 'Attending Doctor';
  const nowIso = new Date().toISOString();

  // Optimistically finalize locally so user action takes immediate visual effect
  clinicalNotesState = clinicalNotesState.map((cn) =>
    cn.id === id
      ? {
        ...cn,
        status: 'FINALIZED',
        isFinalized: true,
        finalizedAt: cn.finalizedAt || nowIso,
        finalizedByName: cn.finalizedByName || practitionerName,
        finalizedById: cn.finalizedById || authUser?.id,
      }
      : cn
  );
  emitChange();

  // If authenticated and this note has a backend-synced UUID (not mock or local temp ID), sync to backend
  const isLikelyBackendId = typeof id === 'string' &&
    id.length > 8 &&
    !id.startsWith('NOT-') &&
    !id.startsWith('cn-local-') &&
    !id.startsWith('temp-');

  if (hasAuthToken() && isLikelyBackendId) {
    try {
      const finalized = await apiClient.post<any>(`/clinical-notes/${id}/finalize`, {});
      if (finalized?.id) {
        const mappedFinalized = mapRemoteClinicalNote(finalized);
        clinicalNotesState = clinicalNotesState.map((cn) =>
          cn.id === id
            ? {
              ...cn,
              ...mappedFinalized,
              appointmentId: mappedFinalized.appointmentId ?? cn.appointmentId,
              appointment: mappedFinalized.appointment ?? cn.appointment,
            }
            : cn
        );
        emitChange();
      }
    } catch (err) {
      console.warn('[clinicStore] finalizeClinicalNote failed on backend, rolling back:', err);
      clinicalNotesState = prevNotes;
      emitChange();
      throw err;
    }
  }

  const res = clinicalNotesState.find((c) => c.id === id);
  if (!res) throw new Error('Clinical note not found after finalization');
  return res;
};

export const addClinicalNoteAddendum = async (
  noteId: string,
  content: string
): Promise<ClinicalNoteAddendumRecord> => {
  const trimmed = content.trim();
  if (!trimmed) {
    throw new Error('Addendum content cannot be empty.');
  }

  const target = clinicalNotesState.find((cn) => cn.id === noteId);
  if (target && target.status !== 'FINALIZED' && !target.isFinalized) {
    throw new Error('Addenda can only be added to finalized clinical notes.');
  }

  const authUser: any = getPermissionUser();

  const prevNotes = [...clinicalNotesState];
  const tempAddendum = normalizeClinicalNoteAddendum({
    id: `add-${Date.now()}`,
    noteId,
    content: trimmed,
    authorId: authUser?.id,
    authorName: authUser?.fullName || authUser?.name || target?.doctorName || 'Attending Doctor',
    createdAt: new Date().toISOString(),
  }, noteId);

  clinicalNotesState = clinicalNotesState.map((cn) => {
    if (cn.id !== noteId) return cn;
    return {
      ...cn,
      addenda: [...(cn.addenda || []), tempAddendum],
    };
  });
  emitChange();

  if (hasAuthToken()) {
    try {
      const created = await apiClient.post<any>(`/clinical-notes/${noteId}/addenda`, {
        content: trimmed,
      });
      if (created?.id) {
        const normalized = normalizeClinicalNoteAddendum(created, noteId);
        clinicalNotesState = clinicalNotesState.map((cn) => {
          if (cn.id !== noteId) return cn;
          return {
            ...cn,
            addenda: (cn.addenda || []).map((a) => (a.id === tempAddendum.id ? normalized : a)),
          };
        });
        emitChange();
        return normalized;
      }
    } catch (err) {
      console.warn('[clinicStore] addClinicalNoteAddendum failed on backend, rolling back:', err);
      clinicalNotesState = prevNotes;
      emitChange();
      throw err;
    }
  }

  return tempAddendum;
};
