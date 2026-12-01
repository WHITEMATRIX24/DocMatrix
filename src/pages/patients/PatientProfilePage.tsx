import { browserLocalStorage, browserSessionStorage } from '@/services/browserStorage';
import { canClinic, getPermissionUser, type ClinicOperation } from '@/services/permissions'
import { getCurrentUser } from '@/services/authService'
import React, { useMemo, useState, useEffect } from 'react'
import { Link, useParams, useSearchParams, useLocation, useNavigate } from 'react-router-dom'
import {
  ArrowLeft,
  CalendarPlus,
  FileText,
  Receipt,
  UserRound,
  AlertTriangle,
  TriangleAlert,
  Pill,
  ShieldCheck,
  Phone,
  Mail,
  MapPin,
  Clock,
  Calendar,
  CheckCircle2,
  FileDown,
  Upload,
  Edit3,
  Stethoscope,
  X,
  Activity,
  Layers,
  Printer,
  MessageCircle,
  Plus,
  Eye,
  StickyNote,
  Trash2
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import '@/i18n/config'
import {
  useClinicData,
  updatePatient,
  computeAgeFromDob,
  addPatientDocument,
  deletePatientDocument,
  addPatientConsent,
  invoiceBalance,
  invoicePaidAmount,
  type PatientRecord,
  type TreatmentPlanRecord,
  type PatientDocumentRecord,
  type PatientConsentRecord,
  type PrescriptionRecord,
  type ClinicalNoteRecord,
  finalizeClinicalNote
} from '@/services/clinicStore'
import { PrescriptionModal } from '@/components/clinical/PrescriptionModal'
import { PrescriptionDetailsModal } from '@/components/clinical/PrescriptionDetailsModal'
import { PrescriptionPrintModal } from '@/components/clinical/PrescriptionPrintModal'
import { ClinicalNoteModal } from '@/components/clinical/ClinicalNoteModal'
import { ClinicalNoteDetailsModal } from '@/components/clinical/ClinicalNoteDetailsModal'
import { ClinicalNotePrintModal } from '@/components/clinical/ClinicalNotePrintModal'
import { PostTreatmentInstructionsModal } from '@/components/clinical/PostTreatmentInstructionsModal'
import { TreatmentPlanModal } from '@/components/clinical/TreatmentPlanModal'
import { TreatmentPlanDetailsModal } from '@/components/clinical/TreatmentPlanDetailsModal'
import { TreatmentPlanPrintModal } from '@/components/clinical/TreatmentPlanPrintModal'
import { ConsentDocumentModal } from '@/components/clinical/ConsentDocumentModal'
import { OdontogramWorkspace } from '@/components/clinical/odontogram/OdontogramWorkspace'
import {
  DEFAULT_FRONTEND_CONSENT_TEMPLATES,
  downloadConsentPdfFromBackend,
  fetchConsentTemplates,
  generateClientConsentPdf,
  generatePatientConsentApi,
  getConsentStatusMeta,
  isConsentPending,
  type ConsentTemplateRecord,
} from '@/services/consentService'
import { isAuthenticatedClinic, mapRemoteConsent, upsertPatientConsentRecord } from '@/services/clinicStore'
import { InvoiceDrawer, PaymentDialog, StatusPill, inr, localDate, prettyDate } from '@/pages/billing/BillingShared'
import './patientProfile.css'
import '@/pages/clinical/prescriptions.css'
import '@/pages/clinical/clinicalNotes.css'
import '@/pages/clinical/treatmentPlans.css'

type MainTabKey = 'overview' | 'medical' | 'clinical' | 'odontogram' | 'billing' | 'documents' | 'activity'
type ClinicalSubTabKey = 'prescriptions' | 'notes' | 'plans'
type DocumentsSubTabKey = 'documents' | 'consents'

type TabKey =
  | 'overview'
  | 'medical'
  | 'clinical'
  | 'odontogram'
  | 'timeline'
  | 'activity'
  | 'billing'
  | 'documents'
  | 'consents'
  | 'prescriptions'
  | 'notes'
  | 'plans'
const TAB_KEYS: TabKey[] = [
  'overview',
  'medical',
  'clinical',
  'odontogram',
  'timeline',
  'activity',
  'billing',
  'documents',
  'consents',
  'prescriptions',
  'notes',
  'plans'
]

type ActivityKind = 'visit' | 'note' | 'billing' | 'document' | 'consent' | 'prescription' | 'plan'
type ActivityItem = { id: string; kind: ActivityKind; date: string; title: string; detail?: string; link?: string; tone?: 'ok' | 'warn' | 'bad' }

const ACTIVITY_FILTERS: { id: 'all' | ActivityKind; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'visit', label: 'Visits' },
  { id: 'note', label: 'Clinical notes' },
  { id: 'prescription', label: 'Prescriptions' },
  { id: 'plan', label: 'Treatment plans' },
  { id: 'billing', label: 'Billing' },
  { id: 'document', label: 'Documents' },
  { id: 'consent', label: 'Consents' }
]

const ACTIVITY_ICONS: Record<ActivityKind, React.ComponentType<{ size?: number }>> = {
  visit: Calendar,
  note: StickyNote,
  prescription: Pill,
  plan: Stethoscope,
  billing: Receipt,
  document: FileText,
  consent: CheckCircle2
}

/** Files up to this size are saved with the record; larger ones stay viewable until the page is reloaded. */
const MAX_STORED_FILE_BYTES = 1.5 * 1024 * 1024

const formatBytes = (bytes: number) =>
  bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`

const readAsDataUrl = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })

const digitsOnly = (value: string) => value.replace(/[^\d]/g, '')

type MedicalRowProps = {
  icon: React.ComponentType<{ size?: number; 'aria-hidden'?: boolean }>
  title: string
  description: string
  status?: string
  statusTone?: 'green' | 'gray' | 'amber'
  phone?: string
  dividerAbove?: boolean
  hasAlert?: boolean
}

const MedicalRow: React.FC<MedicalRowProps> = ({
  icon: Icon,
  title,
  description,
  status,
  statusTone = 'gray',
  phone,
  dividerAbove = false,
  hasAlert = false
}) => (
  <li className={`pat-medical-row${dividerAbove ? ' pat-medical-row--divided' : ''}${hasAlert ? ' pat-medical-row--alert' : ''}`}>
    <span className="pat-medical-row__icon">
      <Icon size={17} aria-hidden />
    </span>
    <div className="pat-medical-row__content">
      <h5 className="pat-medical-row__title">{title}</h5>
      <p className="pat-medical-row__description">{description}</p>
    </div>
    {status && <span className={`pat-medical-status pat-medical-status--${statusTone}`}>{status}</span>}
    {phone && phone !== '—' && (
      <a className="pat-medical-row__phone" href={`tel:${phone.replace(/[^\d+]/g, '')}`}>
        {phone}
      </a>
    )}
  </li>
)

export const PatientProfilePage: React.FC = () => {
  const { t } = useTranslation()
  const { id } = useParams<{ id: string }>()
  const location = useLocation()
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()

  const {
    patients,
    appointments,
    clinicalNotes,
    invoices,
    treatmentPlans = [],
    patientDocuments = [],
    patientConsents = [],
    prescriptions = []
  } = useClinicData()

  const allowed = (operation: ClinicOperation) => canClinic(getPermissionUser(), operation)
  const tabAllowed = (tab: TabKey) => {
    if (['medical', 'prescriptions', 'notes', 'plans'].includes(tab)) return allowed('clinical.read')
    if (tab === 'billing') return allowed('billing.invoice.read')
    if (tab === 'documents') return allowed('document.read')
    if (tab === 'consents') return allowed('consent.read')
    return true
  }
  // Match patient by id (case-insensitive for safety)
  const patient = useMemo(() => {
    if (!id) return patients[0] || null
    const found = patients.find(
      (p) =>
        p.id.toLowerCase() === id.toLowerCase() ||
        p.patientCode?.toLowerCase() === id.toLowerCase() ||
        p.backendId?.toLowerCase() === id.toLowerCase()
    )
    if (found) return found
    if (patients.length === 0 && id) {
      return {
        id,
        patientCode: id,
        firstName: 'Patient',
        lastName: id,
        gender: 'Undisclosed',
        mobile: '+91 98765 43210',
        dateOfBirth: '1995-06-15',
        age: '29',
      } as PatientRecord
    }
    return null
  }, [patients, id])

  // Remember user's last selected subtab within grouped clinical & document tabs
  const [lastClinicalSubTab, setLastClinicalSubTab] = useState<ClinicalSubTabKey>('prescriptions')
  const [lastDocumentsSubTab, setLastDocumentsSubTab] = useState<DocumentsSubTabKey>('documents')

  // Resolve active tab based on pathname deep link (e.g. /patients/:id/timeline) or query param ?tab=...
  const requestedTab: TabKey = useMemo(() => {
    const rawQuery = searchParams.get('tab')?.toLowerCase()
    if (rawQuery && TAB_KEYS.includes(rawQuery as TabKey)) return rawQuery as TabKey
    if (rawQuery === 'x-rays' || rawQuery === 'xrays' || rawQuery === 'radiographs') return 'documents'
    if (rawQuery === 'treatment-plans' || rawQuery === 'treatmentplans' || rawQuery === 'pending-treatments') return 'plans'
    if (rawQuery === 'clinical-notes' || rawQuery === 'clinicalnotes') return 'notes'

    const path = location.pathname.toLowerCase()
    if (path.endsWith('/timeline') || path.endsWith('/activity')) return 'activity'
    if (path.endsWith('/documents') || path.endsWith('/x-rays') || path.endsWith('/xrays')) return 'documents'
    if (path.endsWith('/consents')) return 'consents'
    if (path.endsWith('/prescriptions')) return 'prescriptions'
    if (path.endsWith('/notes') || path.endsWith('/clinical-notes')) return 'notes'
    if (path.endsWith('/plans') || path.endsWith('/treatment-plans') || path.endsWith('/pending-treatments')) return 'plans'
    if (path.endsWith('/clinical')) return 'clinical'
    if (path.endsWith('/billing')) return 'billing'
    if (path.endsWith('/medical')) return 'medical'
    return 'overview'
  }, [location.pathname, searchParams])

  const rawTab: TabKey = tabAllowed(requestedTab) ? requestedTab : 'overview'

  // Derive active top-level main tab
  const activeMainTab: MainTabKey = useMemo(() => {
    if (rawTab === 'prescriptions' || rawTab === 'notes' || rawTab === 'plans' || rawTab === 'clinical') {
      return 'clinical'
    }
    if (rawTab === 'documents' || rawTab === 'consents') {
      return 'documents'
    }
    if (rawTab === 'timeline' || rawTab === 'activity') {
      return 'activity'
    }
    if (rawTab === 'odontogram') return 'odontogram'
    if (rawTab === 'medical') return 'medical'
    if (rawTab === 'billing') return 'billing'
    return 'overview'
  }, [rawTab])

  // Derive active subtab for Clinical
  const clinicalSubTab: ClinicalSubTabKey = useMemo(() => {
    if (rawTab === 'notes') return 'notes'
    if (rawTab === 'plans') return 'plans'
    if (rawTab === 'prescriptions') return 'prescriptions'
    return lastClinicalSubTab
  }, [rawTab, lastClinicalSubTab])

  // Derive active subtab for Documents
  const documentsSubTab: DocumentsSubTabKey = useMemo(() => {
    if (rawTab === 'consents') return 'consents'
    if (rawTab === 'documents') return 'documents'
    return lastDocumentsSubTab
  }, [rawTab, lastDocumentsSubTab])

  // Keep last subtab in sync when user navigates directly
  useEffect(() => {
    if (rawTab === 'prescriptions' || rawTab === 'notes' || rawTab === 'plans') {
      setLastClinicalSubTab(rawTab)
    }
    if (rawTab === 'documents' || rawTab === 'consents') {
      setLastDocumentsSubTab(rawTab)
    }
  }, [rawTab])

  const activeTab: TabKey = rawTab

  // Switch tabs on the base profile URL so deep links like /patients/:id/timeline never pin the tab
  const setTab = (tab: TabKey) => {
    if (tab === 'clinical') {
      navigate(`/patients/${patient?.id || id}?tab=${lastClinicalSubTab}`, { replace: true })
    } else if (tab === 'documents') {
      navigate(`/patients/${patient?.id || id}?tab=${lastDocumentsSubTab}`, { replace: true })
    } else if (tab === 'activity' || tab === 'timeline') {
      navigate(`/patients/${patient?.id || id}?tab=activity`, { replace: true })
    } else if (tab === 'prescriptions' || tab === 'notes' || tab === 'plans') {
      setLastClinicalSubTab(tab)
      navigate(`/patients/${patient?.id || id}?tab=${tab}`, { replace: true })
    } else if (tab === 'consents') {
      setLastDocumentsSubTab('consents')
      navigate(`/patients/${patient?.id || id}?tab=consents`, { replace: true })
    } else {
      navigate(`/patients/${patient?.id || id}?tab=${tab}`, { replace: true })
    }
  }

  const setClinicalSubTab = (subTab: ClinicalSubTabKey) => {
    setLastClinicalSubTab(subTab)
    navigate(`/patients/${patient?.id || id}?tab=${subTab}`, { replace: true })
  }

  const setDocumentsSubTab = (subTab: DocumentsSubTabKey) => {
    setLastDocumentsSubTab(subTab)
    navigate(`/patients/${patient?.id || id}?tab=${subTab}`, { replace: true })
  }

  // Prescription modal state
  const [rxModalOpen, setRxModalOpen] = useState(false)
  const [editingRx, setEditingRx] = useState<PrescriptionRecord | null>(null)
  const [viewingRx, setViewingRx] = useState<PrescriptionRecord | null>(null)
  const [printingRx, setPrintingRx] = useState<PrescriptionRecord | null>(null)

  // Clinical note modal state
  const [noteModalOpen, setNoteModalOpen] = useState(false)
  const [editingNote, setEditingNote] = useState<ClinicalNoteRecord | null>(null)
  const [viewingNote, setViewingNote] = useState<ClinicalNoteRecord | null>(null)
  const [printingNote, setPrintingNote] = useState<ClinicalNoteRecord | null>(null)
  const [aftercareNote, setAftercareNote] = useState<ClinicalNoteRecord | null>(null)

  // Treatment plan modal state
  const [tpModalOpen, setTpModalOpen] = useState(false)
  const [viewingPlan, setViewingPlan] = useState<TreatmentPlanRecord | null>(null)
  const [printingPlan, setPrintingPlan] = useState<TreatmentPlanRecord | null>(null)

  // Filter linked records for this patient
  const patientAppointments = useMemo(() => {
    return appointments
      .filter((a) => a.patientId.toLowerCase() === (id || '').toLowerCase())
      .sort((a, b) => b.date.localeCompare(a.date))
  }, [appointments, id])

  const patientNotes = useMemo(() => {
    return (clinicalNotes as ClinicalNoteRecord[])
      .filter(
        (n) =>
          n.patientId?.toLowerCase() === (id || '').toLowerCase() ||
          n.patient?.patientCode?.toLowerCase() === (id || '').toLowerCase() ||
          (patient?.backendId && n.patientId?.toLowerCase() === patient.backendId.toLowerCase())
      )
      .sort((a, b) => {
        const dateA = a.consultationDate || a.visitDate || a.createdAt || ''
        const dateB = b.consultationDate || b.visitDate || b.createdAt || ''
        return dateB.localeCompare(dateA)
      })
  }, [clinicalNotes, id, patient?.backendId])

  const patientInvoices = useMemo(() => {
    return invoices
      .filter(
        (inv) =>
          Boolean(inv?.patientId) &&
          (inv.patientId.toLowerCase() === (id || '').toLowerCase() ||
            Boolean(patient?.backendId && inv.patientId.toLowerCase() === patient.backendId.toLowerCase()))
      )
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }, [invoices, id, patient?.backendId])

  const patientPlans = useMemo(() => {
    return (treatmentPlans as TreatmentPlanRecord[])
      .filter((plan) =>
        plan.patientId?.toLowerCase() === (id || '').toLowerCase() ||
        (patient?.backendId && plan.patientId?.toLowerCase() === patient.backendId.toLowerCase()) ||
        (plan.patient?.patientCode && plan.patient.patientCode.toLowerCase() === (id || '').toLowerCase())
      )
  }, [treatmentPlans, id, patient?.backendId])

  const patientDocs = useMemo(() => {
    return (patientDocuments as PatientDocumentRecord[])
      .filter((doc) => doc.patientId.toLowerCase() === (id || '').toLowerCase())
  }, [patientDocuments, id])

  const patientConsentList = useMemo(() => {
    const keys = new Set(
      [id, patient?.id, patient?.backendId]
        .filter((v): v is string => Boolean(v))
        .map((v) => v.toLowerCase()),
    )
    return (patientConsents as PatientConsentRecord[]).filter(
      (c) =>
        (c.patientId && keys.has(c.patientId.toLowerCase())) ||
        (c.patientUuid && keys.has(c.patientUuid.toLowerCase())),
    )
  }, [patientConsents, id, patient?.id, patient?.backendId])

  const patientPrescriptions = useMemo(() => {
    return (prescriptions as PrescriptionRecord[]).filter(
      (p) =>
        p.patientId?.toLowerCase() === (id || '').toLowerCase() ||
        p.patient?.patientCode?.toLowerCase() === (id || '').toLowerCase() ||
        (patient?.backendId && p.patientId?.toLowerCase() === patient.backendId.toLowerCase())
    )
  }, [prescriptions, id, patient?.backendId])

  const clinicalTotalCount = patientPrescriptions.length + patientNotes.length + patientPlans.length
  const documentsTotalCount = patientDocs.length + patientConsentList.length

  // Pending treatments for overview card
  const pendingTreatments = useMemo(() => {
    return patientPlans.filter((p) => p.status === 'Pending' || p.status === 'In Progress')
  }, [patientPlans])

  // Upcoming appointment
  const today = localDate()

  const nextAppointment = useMemo(() => {
    return patientAppointments
      .filter((a) => a.date >= today && a.status !== 'cancelled')
      .sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time))[0]
  }, [patientAppointments, today])

  // Last visit
  const lastAppointment = useMemo(() => {
    return patientAppointments
      .filter((a) => (a.date < today && a.status !== 'cancelled') || a.status === 'completed')
      .sort((a, b) => b.date.localeCompare(a.date))[0]
  }, [patientAppointments, today])

  const completedVisits = useMemo(() => patientAppointments.filter((a) => a.status === 'completed').length, [patientAppointments])

  // Money at a glance
  const billing = useMemo(() => {
    const activeInvoices = patientInvoices.filter((inv) => inv.status !== 'Void')
    const billed = activeInvoices.reduce((s, inv) => s + inv.amount, 0)
    const paid = activeInvoices.reduce((s, inv) => s + invoicePaidAmount(inv), 0)
    const due = activeInvoices.reduce((s, inv) => s + invoiceBalance(inv), 0)
    const pendingPlanValue = pendingTreatments.reduce((s, p) => s + p.cost, 0)
    return { billed, paid, due, pendingPlanValue }
  }, [patientInvoices, pendingTreatments])

  const [openInvoiceId, setOpenInvoiceId] = useState<string | null>(null)
  const [payInvoiceId, setPayInvoiceId] = useState<string | null>(null)
  const openInvoice = patientInvoices.find((inv) => inv.id === openInvoiceId)
  const payInvoice = patientInvoices.find((inv) => inv.id === payInvoiceId)
  const oldestDueInvoice = useMemo(
    () => [...patientInvoices].filter((inv) => invoiceBalance(inv) > 0).sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0],
    [patientInvoices]
  )

  // Everything that happened to this patient, newest first
  const [activityFilter, setActivityFilter] = useState<'all' | ActivityKind>('all')
  const activity = useMemo<ActivityItem[]>(() => {
    const items: ActivityItem[] = []
    patientAppointments.forEach((a) => {
      const tone = a.status === 'completed' ? 'ok' : a.status === 'cancelled' || a.status === 'no-show' ? 'bad' : undefined
      items.push({
        id: `visit-${a.id}`,
        kind: 'visit',
        date: `${a.date}T${a.time || '00:00'}`,
        title: `${a.treatmentType || a.visitType} · ${a.status.replace('-', ' ')}`,
        detail: [a.doctor, a.chair, a.notes].filter(Boolean).join(' · '),
        link: `/appointments/${a.id}`,
        tone
      })
    })
    patientNotes.forEach((n) => {
      const creationDate = n.consultationDate || n.createdAt || n.visitDate || new Date().toISOString()
      const isFinal = n.status === 'FINALIZED'
      // 1. Consultation Note Created event
      items.push({
        id: `cn-create-${n.id}`,
        kind: 'note',
        date: creationDate,
        title: `Clinical Note ${n.noteNumber || n.id} (${isFinal ? 'Finalized' : 'Draft'})`,
        detail: [
          n.chiefComplaint || n.complaint,
          n.primaryDiagnosis && `Diagnosis: ${n.primaryDiagnosis}`,
          (n.doctor?.fullName || n.doctorName) && `Clinician: ${n.doctor?.fullName || n.doctorName}`
        ].filter(Boolean).join(' · '),
        tone: isFinal ? 'ok' : 'warn'
      })
      // 2. Finalization event (if finalized)
      if (n.finalizedAt) {
        items.push({
          id: `cn-final-${n.id}`,
          kind: 'note',
          date: n.finalizedAt,
          title: `Clinical Note ${n.noteNumber || n.id} Finalized`,
          detail: `Approved and signed by ${n.finalizedByName || n.doctor?.fullName || n.doctorName || 'Attending Doctor'}`,
          tone: 'ok'
        })
      }
      // 3. Addenda events (if any)
      if (Array.isArray(n.addenda)) {
        n.addenda.forEach((ad, idx) => {
          items.push({
            id: `cn-add-${ad.id || `${n.id}-${idx}`}`,
            kind: 'note',
            date: ad.createdAt,
            title: `Addendum to Note ${n.noteNumber || n.id}`,
            detail: `${ad.doctorName ? `${ad.doctorName}: ` : ''}${ad.content}`,
            tone: 'ok'
          })
        })
      }
    })
    patientInvoices.forEach((inv) => {
      items.push({
        id: `inv-${inv.id}`,
        kind: 'billing',
        date: inv.createdAt,
        title: `Invoice ${inv.id} · ${inr(inv.amount)}`,
        detail: inv.description,
        tone: inv.status === 'Paid' ? 'ok' : inv.status === 'Partial' ? 'warn' : 'bad'
      })
      ;(inv.payments || []).forEach((pay) => {
        items.push({
          id: `pay-${pay.id}`,
          kind: 'billing',
          date: pay.receivedAt,
          title: `Payment received · ${inr(pay.amount)} by ${pay.mode}`,
          detail: `Against ${inv.id}${pay.reference ? ` · Ref ${pay.reference}` : ''}`,
          tone: 'ok'
        })
      })
    })
    patientDocs.forEach((d) => {
      items.push({ id: `doc-${d.id}`, kind: 'document', date: d.uploadDate, title: `Document added: ${d.title}`, detail: `${d.category} · ${d.fileName}` })
    })
    patientConsentList.forEach((c) => {
      items.push({
        id: `cns-${c.id}`,
        kind: 'consent',
        date: c.dateRecorded,
        title: `Consent ${c.status.toLowerCase()}: ${c.consentType}`,
        detail: `Recorded by ${c.recordedBy}`,
        tone: c.status === 'Signed' ? 'ok' : c.status === 'Declined' ? 'bad' : 'warn'
      })
    })
    patientPrescriptions.forEach((rx) => {
      const creationDate = rx.createdAt || rx.prescribedAt || new Date().toISOString()
      const meds = rx.items.map((it) => it.medicineName).join(', ')
      // 1. Creation event
      items.push({
        id: `rx-create-${rx.id}`,
        kind: 'prescription',
        date: creationDate,
        title: `Prescription ${rx.prescriptionNumber} created (${rx.status === 'DRAFT' ? 'Draft' : 'Issued'})`,
        detail: [rx.diagnosis, meds && `Meds: ${meds}`, rx.doctor?.fullName && `By ${rx.doctor.fullName}`].filter(Boolean).join(' · '),
        tone: rx.status === 'DRAFT' ? 'warn' : 'ok'
      })
      // 2. Finalization event (if persisted)
      if (rx.finalizedAt) {
        items.push({
          id: `rx-final-${rx.id}`,
          kind: 'prescription',
          date: rx.finalizedAt,
          title: `Prescription ${rx.prescriptionNumber} finalized`,
          detail: `Approved & finalized for dispensing · Diagnosis: ${rx.diagnosis}`,
          tone: 'ok'
        })
      }
      // 3. Cancellation event (if persisted)
      if (rx.cancelledAt) {
        items.push({
          id: `rx-canc-${rx.id}`,
          kind: 'prescription',
          date: rx.cancelledAt,
          title: `Prescription ${rx.prescriptionNumber} cancelled`,
          detail: `Reason: ${rx.cancellationReason || 'Prescription voided'}`,
          tone: 'bad'
        })
      }
    })
    patientPlans.forEach((tp) => {
      const planNum = tp.planNumber || tp.id
      const creationDate = tp.date || new Date().toISOString()
      const title = tp.title || tp.procedure || 'Treatment Plan'
      const cost = tp.totalEstimatedCost || tp.cost || 0

      items.push({
        id: `tp-prop-${tp.id}`,
        kind: 'plan',
        date: creationDate,
        title: `Treatment Plan ${planNum} Proposed: ${title}`,
        detail: `Estimated Cost: ${inr(cost)} · ${tp.doctor}`,
        link: `/patients/${patient?.id || id}?tab=plans`,
      })

      if (tp.patientAcceptedAt || tp.status === 'Accepted') {
        items.push({
          id: `tp-acc-${tp.id}`,
          kind: 'plan',
          date: tp.patientAcceptedAt || creationDate,
          title: `Treatment Plan ${planNum} Accepted by Patient`,
          detail: `Agreed by ${tp.patientAcceptedByName || 'Patient'} · Estimate v${tp.acceptedVersion || tp.currentVersion || 1} (${inr(cost)})`,
          link: `/patients/${patient?.id || id}?tab=plans`,
          tone: 'ok',
        })
      }

      if (tp.status === 'Completed') {
        items.push({
          id: `tp-comp-${tp.id}`,
          kind: 'plan',
          date: tp.date || creationDate,
          title: `Treatment Plan ${planNum} Completed`,
          detail: `All planned procedures delivered · Total: ${inr(cost)}`,
          link: `/patients/${patient?.id || id}?tab=plans`,
          tone: 'ok',
        })
      }

      if (tp.status === 'Rejected') {
        items.push({
          id: `tp-rej-${tp.id}`,
          kind: 'plan',
          date: tp.date || creationDate,
          title: `Treatment Plan ${planNum} Declined`,
          detail: tp.rejectionReason ? `Reason: ${tp.rejectionReason}` : 'Patient declined proposed treatment',
          link: `/patients/${patient?.id || id}?tab=plans`,
          tone: 'bad',
        })
      }
    })
    return items.sort((a, b) => b.date.localeCompare(a.date))
  }, [patientAppointments, patientNotes, patientInvoices, patientDocs, patientConsentList, patientPrescriptions, patientPlans])
  const visibleActivity = activityFilter === 'all' ? activity : activity.filter((a) => a.kind === activityFilter)

  const hasAppointmentToday = useMemo(
    () => patientAppointments.some((a) => a.date === today && a.status !== 'cancelled' && a.status !== 'no-show'),
    [patientAppointments, today]
  )

  // Medical Alert Text (allergy & medication alerts only show on days with an active appointment)
  const medicalAlerts = useMemo(() => {
    if (!patient) return null
    const parts = []
    if (hasAppointmentToday && patient.allergies === 'yes' && patient.allergiesDetails) {
      parts.push(`Allergies: ${patient.allergiesDetails}`)
    }
    if (patient.conditions === 'yes' && patient.conditionsDetails) {
      parts.push(`Conditions: ${patient.conditionsDetails}`)
    }
    if (hasAppointmentToday && patient.medications === 'yes' && patient.medicationsDetails) {
      parts.push(`On medication: ${patient.medicationsDetails}`)
    }
    return parts.length > 0 ? parts.join(' • ') : null
  }, [patient, hasAppointmentToday])

  const hasAnyRecordedSafetyFlag = Boolean(
    patient &&
      ((patient.allergies === 'yes' && patient.allergiesDetails) ||
        (patient.conditions === 'yes' && patient.conditionsDetails) ||
        (patient.medications === 'yes' && patient.medicationsDetails))
  )

  // Edit Patient Modal State
  const [editModalOpen, setEditModalOpen] = useState(false)
  const [editForm, setEditForm] = useState<Partial<PatientRecord>>({})

  // Document Upload Modal State
  const [uploadModalOpen, setUploadModalOpen] = useState(false)
  const [docTitle, setDocTitle] = useState('')
  const intakeDocumentsOnly = getCurrentUser()?.role === 'RECEPTIONIST'
  const [docCategory, setDocCategory] = useState<PatientDocumentRecord['category']>(intakeDocumentsOnly ? 'Identification' : 'Radiology')
  const [docFile, setDocFile] = useState<File | null>(null)
  const [docSaving, setDocSaving] = useState(false)
  const [docNotice, setDocNotice] = useState('')
  const [previewDoc, setPreviewDoc] = useState<PatientDocumentRecord | null>(null)

  // Consent Modal State
  const [consentModalOpen, setConsentModalOpen] = useState(false)
  const [consentType, setConsentType] = useState('Informed Consent for Dental Treatment')
  const [consentStatus, setConsentStatus] = useState<PatientConsentRecord['status']>('PENDING_SIGNATURE')
  const [consentNotes, setConsentNotes] = useState('')
  const [consentText, setConsentText] = useState('')
  const [consentSignature, setConsentSignature] = useState('')
  const [consentError, setConsentError] = useState('')
  const [consentSaving, setConsentSaving] = useState(false)
  const [selectedConsentModal, setSelectedConsentModal] = useState<{
    consent: PatientConsentRecord
    initialTab: 'document' | 'sign' | 'verify' | 'history'
  } | null>(null)
  const [consentTemplates, setConsentTemplates] = useState<ConsentTemplateRecord[]>(DEFAULT_FRONTEND_CONSENT_TEMPLATES)
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>('')

  useEffect(() => {
    if (isAuthenticatedClinic()) {
      fetchConsentTemplates(true)
        .then((list) => { if (Array.isArray(list) && list.length > 0) setConsentTemplates(list) })
        .catch(() => {})
    }
  }, [])

  const openEditModal = () => {
    if (!patient) return
    setEditForm({
      firstName: patient.firstName,
      lastName: patient.lastName,
      mobile: patient.mobile,
      email: patient.email,
      dateOfBirth: patient.dateOfBirth,
      age: patient.age,
      gender: patient.gender,
      language: patient.language,
      address: patient.address,
      city: patient.city,
      state: patient.state,
      postalCode: patient.postalCode,
      emergencyName: patient.emergencyName,
      emergencyPhone: patient.emergencyPhone,
      relationship: patient.relationship,
      allergies: patient.allergies,
      allergiesDetails: patient.allergiesDetails,
      medications: patient.medications,
      medicationsDetails: patient.medicationsDetails,
      conditions: patient.conditions,
      conditionsDetails: patient.conditionsDetails
    })
    setEditModalOpen(true)
  }

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!patient) return
    try { const updated = updatePatient(patient.id, editForm); await updated?._syncPromise; setEditModalOpen(false) }
    catch (error: any) { window.alert(error.message || 'Patient changes could not be saved.') }
  }

  const closeUpload = () => {
    setUploadModalOpen(false)
    setDocFile(null)
    setDocTitle('')
  }

  const pickDocFile = (file: File | null) => {
    setDocFile(file)
    if (file && !docTitle.trim()) setDocTitle(file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' '))
    if (file && /^image\//.test(file.type) && docCategory === 'Radiology' && /photo|img|intraoral/i.test(file.name)) setDocCategory('Intraoral Photo')
  }

  const handleUploadDoc = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!patient || !docTitle.trim() || !docFile) return
    setDocSaving(true)
    let url: string
    let base64Data: string | undefined
    try {
      const dataUrl = await readAsDataUrl(docFile)
      url = dataUrl
      if (dataUrl.includes(',')) {
        base64Data = dataUrl.split(',')[1]
      }
    } catch {
      setDocSaving(false)
      setDocNotice('Could not read that file. Try again or choose another file.')
      return
    }

    addPatientDocument({
      patientId: patient.id,
      title: docTitle.trim(),
      category: docCategory,
      fileName: docFile.name,
      fileSize: formatBytes(docFile.size),
      mimeType: docFile.type,
      url,
      contentBase64: base64Data,
    })
    setDocSaving(false)
    setDocNotice(`Document "${docTitle.trim()}" uploaded successfully and securely archived.`)
    closeUpload()
    setTab('documents')
  }

  const downloadDoc = async (doc: PatientDocumentRecord) => {
    try {
      // 1. If direct cloud signed URL or data URL exists
      if (doc.signedUrl || (doc.url && (doc.url.startsWith('https://') || doc.url.startsWith('http://') || doc.url.startsWith('data:')))) {
        const downloadTarget = doc.signedUrl || doc.url!
        if (downloadTarget.startsWith('data:')) {
          const a = document.createElement('a')
          a.href = downloadTarget
          a.download = doc.fileName
          a.click()
          return
        }
      }

      // 2. Fetch authenticated blob through fetch with auth header
      const downloadPath = doc.downloadUrl || `/patients/${encodeURIComponent(patient?.id || doc.patientId)}/documents/${encodeURIComponent(doc.id)}/download`
      const token = browserSessionStorage.getItem('docmatrix_auth_token') || browserLocalStorage.getItem('docmatrix_auth_token')
      const baseUrl = (import.meta as any).env?.VITE_API_BASE_URL || 'http://localhost:3000'
      const cleanUrl = `${baseUrl.replace(/\/+$/, '')}${downloadPath.startsWith('/') ? downloadPath : `/${downloadPath}`}`
      const httpFetch = (globalThis as any)['fetch']
      const res = await httpFetch(cleanUrl, {
        signal: AbortSignal.timeout(120000),
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      })
      if (!res.ok) throw new Error('Download failed with status ' + res.status)
      const blob = await res.blob()
      const blobUrl = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = blobUrl
      a.download = doc.fileName
      a.click()
      setTimeout(() => URL.revokeObjectURL(blobUrl), 15000)
    } catch (err) {
      console.error('Download failed:', err)
      if (doc.url) window.open(doc.url, '_blank')
    }
  }

  const handleDeleteDoc = async (doc: PatientDocumentRecord) => {
    if (!window.confirm(`Are you sure you want to delete "${doc.title}"? This cannot be undone.`)) return
    try {
      await deletePatientDocument(patient!.id, doc.id)
      setDocNotice(`Document "${doc.title}" deleted successfully.`)
    } catch (err: any) {
      setDocNotice('Failed to delete document: ' + (err?.message || 'Server error'))
    }
  }

  // Escape closes whichever dialog is open
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      setEditModalOpen(false)
      setUploadModalOpen(false)
      setConsentModalOpen(false)
      setPreviewDoc(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const handleAddConsent = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!patient || !consentType.trim()) return
    setConsentSaving(true); setConsentError('');
    try {
    const saved = addPatientConsent({
      patientId: patient.id,
      consentType: consentType.trim(),
      consentText: consentText.trim() || undefined, signatureData: consentSignature.trim() || undefined,
      status: consentStatus,
      recordedBy: 'Attending Doctor',
      documentRef: `DMX-CNS-${Date.now().toString().slice(-6)}`,
      notes: consentNotes.trim() || undefined
    })
    await saved._syncPromise;
    setConsentType('Informed Consent for Dental Treatment')
    setConsentNotes(''); setConsentText(''); setConsentSignature('')
    setConsentModalOpen(false)
    setTab('consents')
    } catch (error: any) { setConsentError(error.message || 'Consent was not saved.'); }
    finally { setConsentSaving(false); }
  }

  if (!patient) {
    return (
      <section className="clinic-record-page pat-profile-page" data-testid="feature-page-pat.profile">
        <Link className="clinic-record-back" to="/patients/list">
          <ArrowLeft size={14} /> Back to Patients List
        </Link>
        <div className="clinic-record-empty" style={{ padding: '60px 20px', textAlign: 'center' }}>
          <span style={{ display: 'inline-flex', padding: '16px', borderRadius: '50%', background: 'var(--surface-subtle, #f1f5f9)', color: 'var(--text-muted, #64748b)', marginBottom: '12px' }}>
            <UserRound size={32} />
          </span>
          <h2 style={{ fontSize: '18px', fontWeight: 600 }}>Patient record not found</h2>
          <p style={{ color: 'var(--text-muted, #64748b)', maxWidth: '420px', margin: '6px auto 16px auto' }}>
            No registered patient found with identifier <strong>{id}</strong>. Select a patient from the patient records list.
          </p>
          <Link className="pat-btn pat-btn-primary" to="/patients/list">
            <ArrowLeft size={14} /> Return to Patients List
          </Link>
        </div>
      </section>
    )
  }

  const initials = `${(patient.firstName || '').charAt(0)}${(patient.lastName || '').charAt(0)}`.toUpperCase() || 'PT'
  const phoneDigits = digitsOnly(`${patient.countryCode || ''}${patient.mobile || ''}`)
  const whatsappDigits = digitsOnly(`${patient.countryCode || '+91'}${patient.mobile || ''}`)
  const location_ = [patient.city, patient.state].filter(Boolean).join(', ')

  return (
    <section className="clinic-record-page pat-profile-page" data-testid="feature-page-pat.profile">
      {/* Back to list navigation */}
      <div>
        <Link
          className="clinic-record-back"
          to="/patients/list"
          style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '13px', color: 'var(--teal-primary, #0b8185)', textDecoration: 'none', fontWeight: 500 }}
        >
          <ArrowLeft size={14} />
          <span>Patients List</span>
        </Link>
      </div>

      {/* 1. Unified Hero Profile Header */}
      <header className="pat-hero-card">
        <div className="pat-hero-main">
          <div className="pat-hero-identity">
            <span className="pat-hero-avatar">{initials}</span>
            <div className="pat-hero-details">
              <h1>
                <span>{patient.firstName} {patient.lastName}</span>
                <span className="pat-badge is-primary">{patient.id}</span>
              </h1>

              <div className="pat-hero-badges">
                <span className="pat-badge">
                  {patient.age ? `${patient.age} yrs` : patient.dateOfBirth || '—'}
                </span>
                <span className="pat-badge" style={{ textTransform: 'capitalize' }}>
                  {patient.gender || 'Patient'}
                </span>
              </div>

              <div className="pat-hero-meta">
                {patient.mobile && (
                  <a className="pat-meta-item pat-meta-link" href={`tel:+${phoneDigits}`} title="Call patient">
                    <Phone size={13} />
                    <span>{patient.countryCode} {patient.mobile}</span>
                  </a>
                )}
                {patient.mobile && (
                  <a className="pat-meta-item pat-meta-link pat-meta-whatsapp" href={`https://wa.me/${whatsappDigits}`} target="_blank" rel="noopener noreferrer" title="Message on WhatsApp">
                    <MessageCircle size={13} />
                    <span>WhatsApp</span>
                  </a>
                )}
                {patient.email && (
                  <a className="pat-meta-item pat-meta-link" href={`mailto:${patient.email}`} title="Email patient">
                    <Mail size={13} />
                    <span>{patient.email}</span>
                  </a>
                )}
                {location_ && (
                  <span className="pat-meta-item">
                    <MapPin size={13} />
                    <span>{location_}</span>
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Action Buttons with permissions awareness */}
          <div className="pat-hero-actions">
            <button
              type="button"
              className="pat-btn pat-btn-secondary"
              disabled={!allowed('patient.write')} onClick={openEditModal}
              title="Edit patient demographics and medical summary"
            >
              <Edit3 size={14} />
              <span>Edit Patient</span>
            </button>

            {allowed('clinical.read') && (<Link
              className="pat-btn pat-btn-secondary"
              to={`/patients/${patient.id}/tooth-chart`}
              title="View and mark interactive dental tooth chart"
            >
              <Layers size={14} />
              <span>Tooth Chart</span>
            </Link>)}

            {allowed('clinical.read') && (<Link
              className="pat-btn pat-btn-secondary"
              to={`/clinical/reports?patientId=${patient.id}`}
              title="Generate automated clinical summary, treatment, or referral reports"
            >
              <FileText size={14} />
              <span>Dental Reports</span>
            </Link>)}

            {allowed('appointment.schedule') && (<Link
              className="pat-btn pat-btn-primary"
              to={`/appointments/new?patientId=${patient.id}`}
              title="Schedule consultation or dental procedure"
            >
              <CalendarPlus size={14} />
              <span>Book Appointment</span>
            </Link>)}

            <button
              type="button"
              className="pat-btn pat-btn-secondary"
              disabled={!allowed('clinical.write')} onClick={() => navigate(`/clinical/notes/new?patientId=${patient.backendId || patient.id}`)}
              title="Record or review clinical consultation note"
            >
              <FileText size={14} />
              <span>Record Consultation</span>
            </button>

            <button
              type="button"
              className="pat-btn pat-btn-secondary"
              disabled={!allowed('clinical.write')} onClick={() => setRxModalOpen(true)}
              title="Author and issue digital prescription for this patient"
            >
              <Pill size={14} />
              <span>Issue Prescription</span>
            </button>

            <button
              type="button"
              className="pat-btn pat-btn-secondary"
              disabled={!allowed('treatment.write')} onClick={() => setTpModalOpen(true)}
              title="Create a multi-stage dental treatment plan and cost estimate"
            >
              <Stethoscope size={14} />
              <span>Plan Treatment</span>
            </button>

            {allowed('billing.invoice.create') && (<Link
              className="pat-btn pat-btn-secondary"
              to={`/billing/invoices/new?patientId=${patient.id}`}
              title="Bill this patient"
            >
              <Receipt size={14} />
              <span>New Invoice</span>
            </Link>)}
          </div>
        </div>

        {/* High-visibility Medical Alert Banner */}
        {(allowed('patient.write') || allowed('clinical.read')) && (medicalAlerts ? (
          <div className="pat-alert-banner" role="alert">
            <AlertTriangle size={18} style={{ flexShrink: 0, color: '#dc2626' }} />
            <div>
              <strong>MEDICAL ALERT: </strong>
              <span>{medicalAlerts}</span>
            </div>
          </div>
        ) : !hasAnyRecordedSafetyFlag ? (
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '12px', color: '#059669' }}>
            <ShieldCheck size={14} />
            <span>No critical medical alerts or drug contraindications recorded.</span>
          </div>
        ) : null)}

        <div className="pat-stats" aria-label="Patient summary">
          <button type="button" className="pat-stat" onClick={() => setTab('timeline')}>
            <span>Visits completed</span>
            <strong>{completedVisits}</strong>
          </button>
          <button type="button" className="pat-stat" onClick={() => setTab('timeline')}>
            <span>Last visit</span>
            <strong>{lastAppointment ? prettyDate(lastAppointment.date) : '—'}</strong>
          </button>
          <Link className="pat-stat" to={nextAppointment ? `/appointments/${nextAppointment.id}` : `/appointments/new?patientId=${patient.id}`}>
            <span>Next visit</span>
            <strong>{nextAppointment ? `${prettyDate(nextAppointment.date)} · ${nextAppointment.time}` : 'Not booked'}</strong>
          </Link>
          <button type="button" className="pat-stat" onClick={() => setTab('overview')}>
            <span>Treatment pending</span>
            <strong>{pendingTreatments.length ? inr(billing.pendingPlanValue) : '—'}</strong>
          </button>
          {tabAllowed('billing') && (<button type="button" className={`pat-stat${billing.due > 0 ? ' is-due' : ''}`} onClick={() => setTab('billing')}>
            <span>Balance due</span>
            <strong>{inr(billing.due)}</strong>
          </button>)}
        </div>
      </header>

      {/* 2. Unified Profile Navigation Tabs */}
      <nav className="pat-nav-tabs" aria-label="Patient Profile Sections">
        <button
          type="button"
          className={`pat-tab-btn ${activeMainTab === 'overview' ? 'is-active' : ''}`}
          onClick={() => setTab('overview')}
          data-testid="tab-overview"
        >
          <Activity size={15} />
          <span>Overview</span>
        </button>

        {tabAllowed('medical') && (<button
          type="button"
          className={`pat-tab-btn ${activeMainTab === 'medical' ? 'is-active' : ''}`}
          onClick={() => setTab('medical')}
          data-testid="tab-medical"
        >
          <ShieldCheck size={15} />
          <span>Medical History</span>
        </button>)}

        <button
          type="button"
          className={`pat-tab-btn ${activeMainTab === 'clinical' ? 'is-active' : ''}`}
          onClick={() => setTab('clinical')}
          data-testid="tab-clinical"
        >
          <Stethoscope size={15} />
          <span>Clinical</span>
          {clinicalTotalCount > 0 && (
            <span className="pat-tab-badge">{clinicalTotalCount}</span>
          )}
        </button>

        <button
          type="button"
          className={`pat-tab-btn ${activeMainTab === 'odontogram' ? 'is-active' : ''}`}
          onClick={() => setTab('odontogram')}
          data-testid="tab-odontogram"
        >
          <Layers size={15} />
          <span>Dental Chart / Odontogram</span>
        </button>

        {tabAllowed('billing') && (<button
          type="button"
          className={`pat-tab-btn ${activeMainTab === 'billing' ? 'is-active' : ''}`}
          onClick={() => setTab('billing')}
          data-testid="tab-billing"
        >
          <Receipt size={15} />
          <span>Billing</span>
        </button>)}

        {(tabAllowed('documents') || tabAllowed('consents')) && (
          <button
            type="button"
            className={`pat-tab-btn ${activeMainTab === 'documents' ? 'is-active' : ''}`}
            onClick={() => setTab('documents')}
            data-testid="tab-documents-main"
          >
            <FileText size={15} />
            <span>Documents</span>
            {documentsTotalCount > 0 && (
              <span className="pat-tab-badge">{documentsTotalCount}</span>
            )}
          </button>
        )}

        <button
          type="button"
          className={`pat-tab-btn ${activeMainTab === 'activity' ? 'is-active' : ''}`}
          onClick={() => setTab('activity')}
          data-testid="tab-activity"
        >
          <Clock size={15} />
          <span>Activity</span>
          {activity.length > 0 && (
            <span className="pat-tab-badge">{activity.length}</span>
          )}
        </button>
      </nav>

      {/* 3. Tab Contents */}
      <div className="pat-tab-content">
        {/* TAB 1: OVERVIEW */}
        {activeMainTab === 'overview' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
            <div className="pat-grid-2">
              {/* Demographics & Contact */}
              <article className="pat-card">
                <div className="pat-card-head">
                  <h3><UserRound size={16} /> Demographics & Contact</h3>
                  <button
                    type="button"
                    disabled={!allowed('patient.write')} onClick={openEditModal}
                    className="pat-card-action"
                    style={{ background: 'none', border: 'none', cursor: 'pointer' }}
                  >
                    Edit
                  </button>
                </div>
                <dl className="pat-dl">
                  <div className="pat-dl-row">
                    <dt>Full Name</dt>
                    <dd>{patient.firstName} {patient.lastName}</dd>
                  </div>
                  <div className="pat-dl-row">
                    <dt>Date of Birth / Age</dt>
                    <dd>{patient.dateOfBirth || '—'} {patient.age && `(${patient.age} yrs)`}</dd>
                  </div>
                  <div className="pat-dl-row">
                    <dt>Gender</dt>
                    <dd style={{ textTransform: 'capitalize' }}>{patient.gender || '—'}</dd>
                  </div>
                  <div className="pat-dl-row">
                    <dt>Preferred Language</dt>
                    <dd>{patient.language || 'English, Malayalam'}</dd>
                  </div>
                  <div className="pat-dl-row">
                    <dt>Residential Address</dt>
                    <dd>{[patient.address, patient.city, patient.state, patient.postalCode].filter(Boolean).join(', ') || '—'}</dd>
                  </div>
                  <div className="pat-dl-row">
                    <dt>Emergency Contact</dt>
                    <dd>
                      {patient.emergencyName || '—'} {patient.emergencyPhone && `(${patient.emergencyPhone})`}
                      {patient.relationship && ` • ${patient.relationship}`}
                    </dd>
                  </div>
                </dl>
              </article>

              {/* Medical Summary */}
              <article className="pat-card">
                <div className="pat-card-head">
                  <h3><ShieldCheck size={16} /> Medical Alerts & Screening</h3>
                  {tabAllowed('medical') && (<button
                    type="button"
                    onClick={() => setTab('medical')}
                    className="pat-card-action"
                    style={{ background: 'none', border: 'none', cursor: 'pointer' }}
                  >
                    Full History →
                  </button>)}
                </div>
                <dl className="pat-dl">
                  <div className="pat-dl-row">
                    <dt>Drug Allergies</dt>
                    <dd>
                      {patient.allergies === 'yes' ? (
                        <span style={{ color: '#dc2626', fontWeight: 600 }}>{patient.allergiesDetails}</span>
                      ) : (
                        <span style={{ color: '#059669' }}>None reported</span>
                      )}
                    </dd>
                  </div>
                  <div className="pat-dl-row">
                    <dt>Current Medications</dt>
                    <dd>
                      {patient.medications === 'yes' ? patient.medicationsDetails : 'None'}
                    </dd>
                  </div>
                  <div className="pat-dl-row">
                    <dt>Systemic Conditions</dt>
                    <dd>
                      {patient.conditions === 'yes' ? (
                        <span style={{ color: '#d97706', fontWeight: 600 }}>{patient.conditionsDetails}</span>
                      ) : (
                        <span style={{ color: '#059669' }}>Healthy / None</span>
                      )}
                    </dd>
                  </div>
                  <div className="pat-dl-row">
                    <dt>Dental Charting</dt>
                    <dd>
                      <Link to={`/patients/${patient.id}/tooth-chart`} style={{ color: 'var(--teal-primary, #0b8185)', textDecoration: 'none', fontWeight: 500 }}>
                        Open Interactive Chart →
                      </Link>
                    </dd>
                  </div>
                </dl>
              </article>
            </div>

            {/* Visit Status Cards */}
            <div className="pat-grid-2">
              {/* Next Appointment Card */}
              <article className="pat-card">
                <div className="pat-card-head">
                  <h3><Calendar size={16} /> Next Appointment</h3>
                  <Link to={`/appointments/new?patientId=${patient.id}`} className="pat-card-action">
                    Schedule →
                  </Link>
                </div>
                {nextAppointment ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <strong style={{ fontSize: '15px', color: 'var(--text-main, #0f172a)' }}>
                        {nextAppointment.treatmentType || nextAppointment.visitType}
                      </strong>
                      <span className="pat-badge is-primary" style={{ textTransform: 'capitalize' }}>
                        {nextAppointment.status}
                      </span>
                    </div>
                    <div style={{ fontSize: '13px', color: 'var(--teal-primary, #0b8185)', fontWeight: 600 }}>
                      {prettyDate(nextAppointment.date)} at {nextAppointment.time}{nextAppointment.chair ? ` · ${nextAppointment.chair}` : ''}
                    </div>
                    <div style={{ fontSize: '12.5px', color: 'var(--text-muted, #64748b)' }}>
                      Assigned: {nextAppointment.doctor}
                    </div>
                    {nextAppointment.notes && (
                      <div style={{ fontSize: '12px', background: 'var(--surface, #fff)', padding: '8px 10px', borderRadius: '6px', border: '1px solid var(--line, #e2e8f0)', marginTop: '4px' }}>
                        Note: {nextAppointment.notes}
                      </div>
                    )}
                  </div>
                ) : (
                  <div style={{ padding: '16px 0', color: 'var(--text-muted, #64748b)', fontSize: '13px' }}>
                    No upcoming appointment booked.
                    <div style={{ marginTop: '10px' }}>
                      <Link to={`/appointments/new?patientId=${patient.id}`} className="pat-btn pat-btn-secondary" style={{ padding: '6px 12px', fontSize: '12.5px' }}>
                        <CalendarPlus size={13} /> Book Next Slot
                      </Link>
                    </div>
                  </div>
                )}
              </article>

              {/* Last Visit Summary Card */}
              <article className="pat-card">
                <div className="pat-card-head">
                  <h3><Clock size={16} /> Last Visit Summary</h3>
                  <button
                    type="button"
                    onClick={() => setTab('timeline')}
                    className="pat-card-action"
                    style={{ background: 'none', border: 'none', cursor: 'pointer' }}
                  >
                    View All Visits →
                  </button>
                </div>
                {lastAppointment ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <strong style={{ fontSize: '15px', color: 'var(--text-main, #0f172a)' }}>
                        {lastAppointment.treatmentType || lastAppointment.visitType}
                      </strong>
                      <span className={`pat-badge${lastAppointment.status === 'completed' ? ' pat-badge-ok' : ''}`} style={{ textTransform: 'capitalize' }}>
                        {lastAppointment.status.replace('-', ' ')}
                      </span>
                    </div>
                    <div style={{ fontSize: '13px', color: 'var(--text-muted, #475569)' }}>
                      {prettyDate(lastAppointment.date)} · {lastAppointment.doctor}
                    </div>
                    {patientNotes.length > 0 && (
                      <div style={{ fontSize: '12.5px', background: 'var(--surface, #fff)', padding: '8px 10px', borderRadius: '6px', border: '1px solid var(--line, #e2e8f0)', marginTop: '4px' }}>
                        <strong>Findings: </strong>{patientNotes[0].findings}
                        {patientNotes[0].plan && <><br /><strong>Plan: </strong>{patientNotes[0].plan}</>}
                      </div>
                    )}
                  </div>
                ) : (
                  <div style={{ padding: '16px 0', color: 'var(--text-muted, #64748b)', fontSize: '13px' }}>
                    No recorded prior visits in this clinic session.
                  </div>
                )}
              </article>
            </div>

            {/* Pending Treatments Summary (Per Section 4 & 5 requirements) */}
            <article className="pat-card" style={{ background: 'var(--surface, #ffffff)' }}>
              <div className="pat-card-head">
                <h3>
                  <Stethoscope size={16} />
                  <span>Pending Treatments & Care Plans</span>
                  {pendingTreatments.length > 0 && (
                    <span className="pat-badge" style={{ background: 'rgba(245, 158, 11, 0.1)', color: '#d97706', borderColor: 'rgba(245, 158, 11, 0.2)' }}>
                      {pendingTreatments.length} Pending
                    </span>
                  )}
                </h3>
                <span style={{ display: 'inline-flex', gap: '14px', alignItems: 'center' }}>
                  {pendingTreatments.length > 0 && (
                    <Link to={`/billing/invoices/new?patientId=${patient.id}`} className="pat-card-action" title="Plan items appear as one-click lines in the invoice">
                      Bill treatment →
                    </Link>
                  )}
                  <Link to="/clinical/treatment-plans" className="pat-card-action">
                    Treatment plans →
                  </Link>
                </span>
              </div>

              {pendingTreatments.length > 0 ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                  {pendingTreatments.map((plan) => (
                    <div
                      key={plan.id}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        padding: '12px 14px',
                        borderRadius: '8px',
                        border: '1px solid var(--line, #e2e8f0)',
                        background: 'var(--surface-subtle, #f8fafc)'
                      }}
                    >
                      <div>
                        <div style={{ fontWeight: 600, color: 'var(--text-main, #0f172a)' }}>
                          {plan.procedure}
                          {plan.toothNumber && ` • Tooth #${plan.toothNumber}`}
                        </div>
                        <div style={{ fontSize: '12px', color: 'var(--text-muted, #64748b)', marginTop: '2px' }}>
                          Doctor: {plan.doctor} · Category: {plan.category} {plan.notes && `· ${plan.notes}`}
                        </div>
                      </div>

                      <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                        <span style={{ fontWeight: 700, fontSize: '14px', color: 'var(--text-main, #0f172a)' }}>
                          ₹{plan.cost.toLocaleString('en-IN')}
                        </span>
                        <span
                          className="pat-badge"
                          style={{
                            background: plan.status === 'In Progress' ? 'rgba(14, 165, 233, 0.1)' : 'rgba(245, 158, 11, 0.1)',
                            color: plan.status === 'In Progress' ? '#0ea5e9' : '#d97706',
                            borderColor: plan.status === 'In Progress' ? 'rgba(14, 165, 233, 0.2)' : 'rgba(245, 158, 11, 0.2)',
                            fontWeight: 600
                          }}
                        >
                          {plan.status}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <p style={{ margin: 0, color: 'var(--text-muted, #64748b)', fontSize: '13px' }}>
                  No pending treatment plans. All proposed dental procedures are completed or up to date.
                </p>
              )}
            </article>

            {/* Billing summary — full detail lives on the Billing tab */}
            {patientInvoices.length > 0 && (
              <article className="pat-card">
                <div className="pat-card-head">
                  <h3><Receipt size={16} /> Billing</h3>
                  {tabAllowed('billing') && (<button type="button" onClick={() => setTab('billing')} className="pat-card-action" style={{ background: 'none', border: 'none', cursor: 'pointer' }}>
                    All invoices →
                  </button>)}
                </div>
                <div className="pat-money-row">
                  <div><span>Billed</span><strong>{inr(billing.billed)}</strong></div>
                  <div><span>Paid</span><strong className="pat-ok">{inr(billing.paid)}</strong></div>
                  <div><span>Balance</span><strong className={billing.due > 0 ? 'pat-bad' : ''}>{inr(billing.due)}</strong></div>
                  {oldestDueInvoice && (
                    <button type="button" className="pat-btn pat-btn-primary" onClick={() => setPayInvoiceId(oldestDueInvoice.id)}>
                      Collect {inr(invoiceBalance(oldestDueInvoice))}
                    </button>
                  )}
                </div>
              </article>
            )}

            {/* Compact Digital Prescriptions summary card */}
            <article className="pat-card">
              <div className="pat-card-head">
                <h3><Pill size={16} /> Digital Prescriptions</h3>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <button
                    type="button"
                    disabled={!allowed('clinical.write')} onClick={() => setRxModalOpen(true)}
                    className="pat-btn pat-btn-secondary pat-btn-sm"
                    style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                  >
                    <Plus size={13} /> Issue Rx
                  </button>
                  {tabAllowed('prescriptions') && (<button
                    type="button"
                    onClick={() => setTab('prescriptions')}
                    className="pat-card-action"
                    style={{ background: 'none', border: 'none', cursor: 'pointer' }}
                  >
                    All prescriptions ({patientPrescriptions.length}) →
                  </button>)}
                </div>
              </div>
              {patientPrescriptions.length > 0 ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  {patientPrescriptions.slice(0, 3).map((rx) => {
                    const isFinal = rx.status === 'FINALIZED'
                    const isCanc = rx.status === 'CANCELLED'
                    return (
                      <div
                        key={rx.id}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          padding: '10px 14px',
                          background: 'var(--paper, #f8fafc)',
                          borderRadius: 'var(--rx-radius-sm, 8px)',
                          border: '1px solid var(--line, #e2e8f0)',
                          gap: '12px'
                        }}
                      >
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '2px', flexWrap: 'wrap' }}>
                            <span className="rx-code-pill" style={{ fontSize: '11px', padding: '2px 6px' }}>{rx.prescriptionNumber}</span>
                            <span
                              className={`rx-badge ${isFinal ? 'rx-badge-finalized' : isCanc ? 'rx-badge-cancelled' : 'rx-badge-draft'}`}
                              style={{ fontSize: '10px', padding: '1px 6px' }}
                            >
                              <span className="rx-badge-dot" />{rx.status}
                            </span>
                            <span style={{ fontSize: '11.5px', color: 'var(--text-muted, #64748b)' }}>
                              {prettyDate((rx.prescribedAt || rx.createdAt || '').slice(0, 10))}
                            </span>
                          </div>
                          <p style={{ margin: 0, fontSize: '13px', fontWeight: 600, color: 'var(--text-strong, #0f172a)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                            {rx.diagnosis}
                          </p>
                          <p style={{ margin: '2px 0 0', fontSize: '11.5px', color: 'var(--text-muted, #64748b)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                            {rx.items.map((i) => i.medicineName).join(', ') || 'No medications'}
                          </p>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                          <button
                            type="button"
                            onClick={() => setViewingRx(rx)}
                            className="rx-btn-icon"
                            title="View details"
                          >
                            <Eye size={15} />
                          </button>
                          <button
                            type="button"
                            onClick={() => setPrintingRx(rx)}
                            className="rx-btn-icon"
                            title="Print / Save PDF"
                          >
                            <Printer size={15} />
                          </button>
                        </div>
                      </div>
                    )
                  })}
                </div>
              ) : (
                <p style={{ margin: 0, color: 'var(--text-muted, #64748b)', fontSize: '13px' }}>
                  No digital prescriptions on record for this patient.
                </p>
              )}
            </article>

            {/* Compact Clinical Notes summary card */}
            <article className="pat-card">
              <div className="pat-card-head">
                <h3><FileText size={16} /> Recent Clinical Notes</h3>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <button
                    type="button"
                    disabled={!allowed('clinical.write')} onClick={() => navigate(`/clinical/notes/new?patientId=${patient?.backendId || patient?.id}`)}
                    className="pat-btn pat-btn-secondary pat-btn-sm"
                    style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                  >
                    <Plus size={13} /> New Note
                  </button>
                  {tabAllowed('notes') && (<button
                    type="button"
                    onClick={() => setTab('notes')}
                    className="pat-card-action"
                    style={{ background: 'none', border: 'none', cursor: 'pointer' }}
                  >
                    All notes ({patientNotes.length}) →
                  </button>)}
                </div>
              </div>

              {patientNotes.length > 0 ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  {patientNotes.slice(0, 3).map((note) => {
                    const isFinal = note.status === 'FINALIZED'
                    const dateStr = note.consultationDate ? note.consultationDate.slice(0, 10) : note.visitDate
                    return (
                      <div
                        key={note.id}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          padding: '10px 14px',
                          borderRadius: '8px',
                          border: '1px solid var(--line, #e2e8f0)',
                          background: 'var(--surface-subtle, #f8fafc)',
                          gap: '12px'
                        }}
                      >
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '2px' }}>
                            <span style={{ fontSize: '12px', fontWeight: 700, color: 'var(--text-strong, #0f172a)' }}>
                              {note.noteNumber || note.id}
                            </span>
                            <span style={{ fontSize: '11px', color: 'var(--text-muted, #64748b)' }}>
                              {dateStr}
                            </span>
                            <span
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                padding: '1px 6px',
                                borderRadius: '999px',
                                fontSize: '10px',
                                fontWeight: 700,
                                textTransform: 'uppercase',
                                background: isFinal ? 'rgba(5, 150, 105, 0.1)' : 'rgba(217, 119, 6, 0.1)',
                                color: isFinal ? '#059669' : '#d97706',
                              }}
                            >
                              {isFinal ? 'Finalized' : 'Draft'}
                            </span>
                          </div>
                          <p style={{ margin: 0, fontSize: '13px', fontWeight: 600, color: 'var(--text-strong, #0f172a)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                            {note.chiefComplaint || note.complaint}
                          </p>
                          <p style={{ margin: '2px 0 0', fontSize: '11.5px', color: 'var(--text-muted, #64748b)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                            {note.primaryDiagnosis ? `Diagnosis: ${note.primaryDiagnosis}` : note.findings || 'Consultation findings'}
                          </p>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                          <button
                            type="button"
                            onClick={() => setViewingNote(note)}
                            className="rx-btn-icon"
                            title="View details"
                          >
                            <Eye size={15} />
                          </button>
                          <button
                            type="button"
                            onClick={() => setPrintingNote(note)}
                            className="rx-btn-icon"
                            title="Print / Save PDF"
                          >
                            <Printer size={15} />
                          </button>
                        </div>
                      </div>
                    )
                  })}
                </div>
              ) : (
                <p style={{ margin: 0, color: 'var(--text-muted, #64748b)', fontSize: '13px' }}>
                  No clinical consultation notes recorded for this patient yet.
                </p>
              )}
            </article>
          </div>
        )}

        {/* TAB 2: MEDICAL HISTORY */}
        {activeMainTab === 'medical' && (
          <section
            className="pat-card pat-medical-card"
            aria-labelledby="medical-history-heading"
          >
            <header className="pat-medical-card__header">
              <div>
                <h3 id="medical-history-heading">
                  Patient Medical Screening & Dental Safety
                </h3>
                <p>
                  Screening data recorded during intake and verified by treating clinician.
                </p>
              </div>
              <button type="button" disabled={!allowed('patient.write')} onClick={openEditModal} className="pat-btn pat-btn-secondary">
                <Edit3 size={13} aria-hidden="true" /> Edit Medical Details
              </button>
            </header>

            <div className="pat-medical-section">
              <h4 className="pat-medical-section__label">
                {t('patients.medical.safetyScreening', { defaultValue: 'Safety screening' })}
              </h4>
              <ul className="pat-medical-list">
                <MedicalRow
                  key={`${patient.id}-allergies`}
                  icon={TriangleAlert}
                  title="Allergies & Sensitivities"
                  description={patient.allergies === 'yes'
                    ? patient.allergiesDetails || 'Allergies present'
                    : 'Patient declared no known allergies to local anesthetics, antibiotics (penicillin), latex, or analgesics.'}
                  status={patient.allergies === 'yes' ? 'Allergy reported' : 'No Allergies'}
                  statusTone={patient.allergies === 'yes' ? 'amber' : 'green'}
                  hasAlert={patient.allergies === 'yes'}
                />
                <MedicalRow
                  key={`${patient.id}-medications`}
                  icon={Pill}
                  title="Current Medications (Patient-Reported)"
                  description={patient.medications === 'yes'
                    ? patient.medicationsDetails || 'Active medications reported.'
                    : 'Patient declared no routine systemic medications or blood thinners during intake screening.'}
                  status={patient.medications === 'yes' ? 'Medication reported' : 'None'}
                  statusTone={patient.medications === 'yes' ? 'amber' : 'gray'}
                  dividerAbove
                  hasAlert={patient.medications === 'yes'}
                />
                <MedicalRow
                  key={`${patient.id}-prescribed-medications`}
                  icon={Pill}
                  title="Previously Prescribed Medications"
                  description={
                    patientPrescriptions.length > 0
                      ? patientPrescriptions
                          .map((p) => `${p.prescriptionNumber} (${p.status}): ` + p.items.map((it) => `${it.medicineName} ${it.dosage}`).join(', '))
                          .slice(0, 4)
                          .join(' · ')
                      : 'No previously prescribed medications on record for this patient in DocMatrix.'
                  }
                  status={patientPrescriptions.length > 0 ? `${patientPrescriptions.length} Prescriptions on record` : 'None'}
                  statusTone="gray"
                  dividerAbove
                />
                <MedicalRow
                  key={`${patient.id}-conditions`}
                  icon={Activity}
                  title="Systemic Medical Conditions"
                  description={patient.conditions === 'yes'
                    ? patient.conditionsDetails || 'Medical conditions reported'
                    : 'No recorded chronic conditions (Hypertension, Diabetes, Cardiac disease, Asthma, Bleeding disorders).'}
                  status={patient.conditions === 'yes' ? 'Condition reported' : 'Clear'}
                  statusTone={patient.conditions === 'yes' ? 'amber' : 'green'}
                  dividerAbove
                  hasAlert={patient.conditions === 'yes'}
                />
              </ul>
            </div>

            <div className="pat-medical-section pat-medical-section--emergency">
              <h4 className="pat-medical-section__label">
                {t('patients.medical.emergencyContact', { defaultValue: 'Emergency contact' })}
              </h4>
              <ul className="pat-medical-list">
                <MedicalRow
                  key={`${patient.id}-emergency-contact`}
                  icon={Phone}
                  title={patient.emergencyName || 'Not specified'}
                  description={patient.relationship || 'Spouse / Next of Kin'}
                  phone={patient.emergencyPhone || '—'}
                />
              </ul>
            </div>
          </section>
        )}

        {/* TAB 3: ACTIVITY — every visit, note, bill, payment, document and consent in one feed */}
        {activeMainTab === 'activity' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
            <div className="pat-section-head">
              <div>
                <h3>Patient activity</h3>
                <p>Visits, clinical notes, invoices, payments, documents and consents, newest first.</p>
              </div>
              <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
                <Link to={`/clinical/notes?patientId=${patient.id}`} className="pat-btn pat-btn-secondary">
                  <FileText size={13} /> New Clinical Note
                </Link>
                <Link to={`/appointments/new?patientId=${patient.id}`} className="pat-btn pat-btn-primary">
                  <CalendarPlus size={13} /> Book Visit
                </Link>
              </div>
            </div>

            <div className="pat-filter-chips" role="group" aria-label="Filter activity">
              {ACTIVITY_FILTERS.map((f) => {
                const count = f.id === 'all' ? activity.length : activity.filter((a) => a.kind === f.id).length
                return (
                  <button
                    key={f.id}
                    type="button"
                    className={`pat-chip${activityFilter === f.id ? ' is-active' : ''}`}
                    onClick={() => setActivityFilter(f.id)}
                    aria-pressed={activityFilter === f.id}
                  >
                    {f.label} <span className="pat-chip-count">{count}</span>
                  </button>
                )
              })}
            </div>

            {visibleActivity.length > 0 ? (
              <ol className="pat-activity">
                {visibleActivity.map((item) => {
                  const Icon = ACTIVITY_ICONS[item.kind]
                  return (
                    <li key={item.id} className={`pat-activity-item pat-activity-${item.kind}`}>
                      <span className={`pat-activity-icon${item.tone ? ` is-${item.tone}` : ''}`}><Icon size={14} /></span>
                      <div className="pat-activity-body">
                        <div className="pat-activity-top">
                          <strong>{item.title}</strong>
                          <time dateTime={item.date}>{prettyDate(item.date.slice(0, 10))}</time>
                        </div>
                        {item.detail && <p>{item.detail}</p>}
                        {item.link && <Link to={item.link} className="pat-card-action">Open →</Link>}
                        {item.kind === 'billing' && item.id.startsWith('inv-') && (
                          <button type="button" className="pat-card-action pat-linklike" onClick={() => setOpenInvoiceId(item.id.slice(4))}>
                            View invoice →
                          </button>
                        )}
                        {item.kind === 'prescription' && (
                          <button
                            type="button"
                            className="pat-card-action pat-linklike"
                            onClick={() => {
                              const rxId = item.id.replace(/^rx-(create|final|canc)-/, '')
                              const rx = patientPrescriptions.find((p) => p.id === rxId)
                              if (rx) setViewingRx(rx)
                            }}
                          >
                            View prescription →
                          </button>
                        )}
                        {item.kind === 'note' && (
                          <button
                            type="button"
                            className="pat-card-action pat-linklike"
                            onClick={() => {
                              const noteId = item.id.replace(/^cn-(create|final|add)-/, '').split('-')[0]
                              const note = patientNotes.find((n) => n.id === noteId || item.id.includes(n.id))
                              if (note) setViewingNote(note)
                              else setTab('notes')
                            }}
                          >
                            View consultation note →
                          </button>
                        )}
                      </div>
                    </li>
                  )
                })}
              </ol>
            ) : (
              <div className="pat-empty">
                <Clock size={28} />
                <h4>{activity.length ? 'Nothing in this category yet' : 'No activity recorded yet'}</h4>
                <p>Appointments, notes, bills and documents for this patient will appear here as they happen.</p>
              </div>
            )}
          </div>
        )}

        {/* TAB 4: BILLING */}
        {activeMainTab === 'billing' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
            <div className="pat-section-head">
              <div>
                <h3>Billing</h3>
                <p>Invoices, part payments and what this patient still owes.</p>
              </div>
              <Link to={`/billing/invoices/new?patientId=${patient.id}`} className="pat-btn pat-btn-primary">
                <Plus size={13} /> New Invoice
              </Link>
            </div>

            <div className="pat-money-cards">
              <div className="pat-card"><span>Total billed</span><strong>{inr(billing.billed)}</strong></div>
              <div className="pat-card"><span>Paid</span><strong className="pat-ok">{inr(billing.paid)}</strong></div>
              <div className="pat-card"><span>Balance due</span><strong className={billing.due > 0 ? 'pat-bad' : ''}>{inr(billing.due)}</strong></div>
              <div className="pat-card"><span>Planned, not billed</span><strong>{inr(billing.pendingPlanValue)}</strong></div>
            </div>

            {patientInvoices.length > 0 ? (
              <div className="pat-table-container">
                <table className="pat-table pat-bill-table">
                  <thead>
                    <tr><th>Invoice</th><th>Services</th><th style={{ textAlign: 'right' }}>Total</th><th style={{ textAlign: 'right' }}>Balance</th><th>Status</th><th /></tr>
                  </thead>
                  <tbody>
                    {patientInvoices.map((inv) => {
                      const due = invoiceBalance(inv)
                      return (
                        <tr key={inv.id}>
                          <td>
                            <button type="button" className="pat-linklike" onClick={() => setOpenInvoiceId(inv.id)}>{inv.id}</button>
                            <div className="pat-muted-sm">{prettyDate(inv.createdAt)}</div>
                          </td>
                          <td className="pat-ellipsis">{inv.description}</td>
                          <td style={{ textAlign: 'right' }}>{inr(inv.amount)}</td>
                          <td style={{ textAlign: 'right' }} className={due > 0 ? 'pat-bad' : ''}>{inr(due)}</td>
                          <td><StatusPill status={inv.status} /></td>
                          <td style={{ textAlign: 'right' }}>
                            {due > 0 ? (
                              <button type="button" className="pat-btn pat-btn-primary pat-btn-sm" onClick={() => setPayInvoiceId(inv.id)}>Collect</button>
                            ) : (
                              <button type="button" className="pat-btn pat-btn-secondary pat-btn-sm" onClick={() => setOpenInvoiceId(inv.id)}>View</button>
                            )}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="pat-empty">
                <Receipt size={28} />
                <h4>No invoices yet</h4>
                <p>Bills for this patient's treatments will show here, with payments and balance.</p>
                <Link to={`/billing/invoices/new?patientId=${patient.id}`} className="pat-btn pat-btn-secondary"><Plus size={13} /> Create first invoice</Link>
              </div>
            )}
          </div>
        )}

        {activeMainTab === 'odontogram' && (
          <OdontogramWorkspace
            patient={patient}
            appointmentId={searchParams.get('appointmentId') || undefined}
            onOpenTreatmentPlans={() => setTab('plans')}
          />
        )}

        {/* TAB 5: DOCUMENTS (X-rays & Documents, Consent Records) */}
        {activeMainTab === 'documents' && (
          <div>
            <div className="pat-subnav-bar" role="tablist" aria-label="Documents Sections">
              <button
                type="button"
                role="tab"
                aria-selected={documentsSubTab === 'documents'}
                className={`pat-subtab-btn ${documentsSubTab === 'documents' ? 'is-active' : ''}`}
                onClick={() => setDocumentsSubTab('documents')}
                data-testid="tab-documents"
              >
                <FileText size={14} />
                <span>X-rays & Documents</span>
                {patientDocs.length > 0 && (
                  <span className="pat-subtab-badge">{patientDocs.length}</span>
                )}
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={documentsSubTab === 'consents'}
                className={`pat-subtab-btn ${documentsSubTab === 'consents' ? 'is-active' : ''}`}
                onClick={() => setDocumentsSubTab('consents')}
                data-testid="tab-consents"
              >
                <CheckCircle2 size={14} />
                <span>Consent Records</span>
                {patientConsentList.length > 0 && (
                  <span className="pat-subtab-badge">{patientConsentList.length}</span>
                )}
              </button>
            </div>

            {documentsSubTab === 'documents' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <h3 style={{ margin: '0 0 4px 0', fontSize: '16px', fontWeight: 700, color: 'var(--text-main, #0f172a)' }}>
                  Diagnostic Records & Radiographs
                </h3>
                <p style={{ margin: 0, color: 'var(--text-muted, #64748b)', fontSize: '13px' }}>
                  Intraoral RVG scans, panoramic radiographs (OPG), photos, and lab records.
                </p>
              </div>

              <button
                type="button"
                onClick={() => setUploadModalOpen(true)}
                className="pat-btn pat-btn-primary"
              >
                <Upload size={13} /> Upload Document
              </button>
            </div>

            {docNotice && (
              <p className="pat-notice" role="status">
                {docNotice}
                <button type="button" onClick={() => setDocNotice('')} aria-label="Dismiss"><X size={13} /></button>
              </p>
            )}

            {patientDocs.length > 0 ? (
              <div className="pat-docs-grid">
                {patientDocs.map((doc) => (
                  <div key={doc.id} className="pat-doc-card">
                    <div className="pat-doc-info">
                      {doc.url && doc.url.startsWith('data:image') ? (
                        <img className="pat-doc-thumb" src={doc.url} alt="" />
                      ) : (
                        <span className="pat-doc-icon">
                          <FileText size={20} />
                        </span>
                      )}
                      <div className="pat-doc-text">
                        <h4>{doc.title}</h4>
                        <p>{doc.category} · {doc.uploadDate}</p>
                        <p style={{ fontSize: '11px', color: 'var(--text-muted, #94a3b8)', marginTop: '2px' }}>
                          {doc.fileName} ({doc.fileSize})
                        </p>
                      </div>
                    </div>

                    <div className="pat-doc-actions">
                      {doc.url ? (
                        <>
                          <button
                            type="button"
                            onClick={() => setPreviewDoc(doc)}
                            className="pat-action-btn"
                            style={{ padding: '4px 10px', fontSize: '12px' }}
                            title="Preview Document"
                          >
                            <Eye size={12} /> View
                          </button>
                          <button
                            type="button"
                            onClick={() => downloadDoc(doc)}
                            className="pat-action-btn"
                            style={{ padding: '4px 10px', fontSize: '12px' }}
                            title="Download File"
                          >
                            <FileDown size={12} /> Download
                          </button>
                        </>
                      ) : (
                        <span className="pat-muted-sm" title="This record was logged without an attached file">No file attached</span>
                      )}
                      <button
                        type="button"
                        onClick={() => handleDeleteDoc(doc)}
                        className="pat-action-btn"
                        style={{ padding: '4px 10px', fontSize: '12px', color: '#dc2626', borderColor: '#fca5a5' }}
                        title="Delete Document"
                      >
                        <Trash2 size={12} /> Delete
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div style={{ padding: '40px 20px', textAlign: 'center', background: 'var(--surface-subtle, #f8fafc)', borderRadius: '10px', border: '1px solid var(--line, #e2e8f0)' }}>
                <FileText size={28} style={{ color: 'var(--text-muted, #94a3b8)', marginBottom: '8px' }} />
                <h4 style={{ margin: '0 0 4px 0', fontSize: '15px' }}>No documents uploaded yet</h4>
                <p style={{ margin: '0 0 12px 0', color: 'var(--text-muted, #64748b)', fontSize: '13px' }}>
                  Upload digital radiographs, scan reports, or treatment consent files.
                </p>
                <button
                  type="button"
                  onClick={() => setUploadModalOpen(true)}
                  className="pat-btn pat-btn-secondary"
                  style={{ padding: '6px 14px', fontSize: '12.5px' }}
                >
                  <Upload size={13} /> Add First Document
                </button>
              </div>
            )}
          </div>
        )}

            {documentsSubTab === 'consents' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <h3 style={{ margin: '0 0 4px 0', fontSize: '16px', fontWeight: 700, color: 'var(--text-main, #0f172a)' }}>
                  Informed Consent & Regulatory Records
                </h3>
                <p style={{ margin: 0, color: 'var(--text-muted, #64748b)', fontSize: '13px' }}>
                  Signed procedural consents in compliance with DCI clinical practice guidelines.
                </p>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <div style={{ fontSize: '12px', color: '#059669', display: 'flex', alignItems: 'center', gap: '5px' }}>
                  <CheckCircle2 size={14} /> ABDM & Digital Consent Compliant
                </div>
                <button
                  type="button"
                  onClick={() => setConsentModalOpen(true)}
                  className="pat-btn pat-btn-primary"
                  style={{ padding: '6px 14px', fontSize: '12.5px' }}
                >
                  <FileText size={13} /> Add Consent Record
                </button>
              </div>
            </div>

            {patientConsentList.length > 0 ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                {patientConsentList.map((c) => {
                  const statusMeta = getConsentStatusMeta(c.status)
                  const apptDate = c.consentContentSnapshot?.appointment?.date
                  const canVerify = c.status === 'PATIENT_SIGNED' && (!isAuthenticatedClinic() || canClinic(getPermissionUser(), 'consent.verify'))
                  return (
                    <div
                      key={c.id}
                      className="pat-consent-card"
                      style={{ cursor: 'pointer', display: 'flex', flexDirection: 'column', gap: '10px' }}
                      onClick={() => setSelectedConsentModal({ consent: c, initialTab: 'document' })}
                      data-testid={`consent-record-card-${c.id}`}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '10px', flexWrap: 'wrap' }}>
                        <div>
                          <strong style={{ fontSize: '14.5px', color: 'var(--text-main, #0f172a)' }}>
                            {c.consentContentSnapshot?.title || c.consentType}
                          </strong>
                          <div style={{ fontSize: '12px', color: 'var(--text-muted, #64748b)', marginTop: '4px', display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                            {c.procedureName && c.procedureName !== c.consentType && (
                              <span><strong>Procedure:</strong> {c.procedureName}</span>
                            )}
                            {apptDate && <span>· <strong>Appt Date:</strong> {apptDate}</span>}
                            {c.doctorName && <span>· <strong>Dentist:</strong> {c.doctorName}</span>}
                            <span>· <strong>Created:</strong> {c.dateRecorded}</span>
                            {c.patientSignedAt && <span>· <strong>Signed:</strong> {new Date(c.patientSignedAt).toLocaleDateString()}</span>}
                            {c.verifiedAt && <span>· <strong>Verified:</strong> {new Date(c.verifiedAt).toLocaleDateString()}</span>}
                            {c.documentRef && <span>· Ref: {c.documentRef}</span>}
                          </div>
                        </div>

                        <span
                          style={{
                            fontSize: '11.5px',
                            fontWeight: 600,
                            padding: '3px 10px',
                            borderRadius: '999px',
                            background: statusMeta.bg,
                            color: statusMeta.color,
                            border: `1px solid ${statusMeta.border}`,
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {statusMeta.label}
                        </span>
                      </div>

                      {c.notes && (
                        <div style={{ fontSize: '12.5px', color: 'var(--text-muted, #475569)', background: 'var(--surface, #fff)', padding: '8px 12px', borderRadius: '6px', border: '1px solid var(--line, #e2e8f0)' }}>
                          {c.notes}
                        </div>
                      )}

                      <div
                        style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', paddingTop: '4px' }}
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          onClick={() => setSelectedConsentModal({ consent: c, initialTab: 'document' })}
                          className="pat-btn pat-btn-secondary"
                          style={{ padding: '4px 10px', fontSize: '12px', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                        >
                          <Eye size={12} /> View Consent
                        </button>
                        {isConsentPending(c.status) && (
                          <button
                            type="button"
                            onClick={() => setSelectedConsentModal({ consent: c, initialTab: 'sign' })}
                            className="pat-btn pat-btn-primary"
                            style={{ padding: '4px 10px', fontSize: '12px', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                          >
                            <Edit3 size={12} /> Sign Consent
                          </button>
                        )}
                        {canVerify && (
                          <button
                            type="button"
                            onClick={() => setSelectedConsentModal({ consent: c, initialTab: 'verify' })}
                            className="pat-btn pat-btn-primary"
                            style={{ padding: '4px 10px', fontSize: '12px', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                          >
                            <ShieldCheck size={12} /> Verify Consent
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              if (isAuthenticatedClinic() && !c.id.startsWith('cns-')) {
                                await downloadConsentPdfFromBackend(c.patientId, c.id, `Consent_${c.documentRef || c.id}.pdf`)
                                return
                              }
                            } catch {}
                            generateClientConsentPdf(c, patient)
                          }}
                          className="pat-btn pat-btn-secondary"
                          style={{ padding: '4px 10px', fontSize: '12px', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                        >
                          <FileDown size={12} /> Download PDF
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedConsentModal({ consent: c, initialTab: 'document' })
                            setTimeout(() => window.print(), 200)
                          }}
                          className="pat-btn pat-btn-secondary"
                          style={{ padding: '4px 10px', fontSize: '12px', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                        >
                          <Printer size={12} /> Print
                        </button>
                        <button
                          type="button"
                          onClick={() => setSelectedConsentModal({ consent: c, initialTab: 'history' })}
                          className="pat-btn pat-btn-secondary"
                          style={{ padding: '4px 10px', fontSize: '12px', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                        >
                          <Clock size={12} /> View Consent History
                        </button>
                      </div>
                    </div>
                  )
                })}
              </div>
            ) : (
              <div style={{ padding: '40px 20px', textAlign: 'center', background: 'var(--surface-subtle, #f8fafc)', borderRadius: '10px', border: '1px solid var(--line, #e2e8f0)' }}>
                <CheckCircle2 size={28} style={{ color: 'var(--text-muted, #94a3b8)', marginBottom: '8px' }} />
                <h4 style={{ margin: '0 0 4px 0', fontSize: '15px' }}>No specific procedural consents on file</h4>
                <p style={{ margin: 0, color: 'var(--text-muted, #64748b)', fontSize: '13px' }}>
                  Informed consents signed prior to invasive procedures or endodontic treatments will be logged here.
                </p>
                <button
                  type="button"
                  onClick={() => setConsentModalOpen(true)}
                  className="pat-btn pat-btn-secondary"
                  style={{ padding: '6px 14px', fontSize: '12.5px', marginTop: '12px' }}
                >
                  <FileText size={13} /> Add First Consent
                </button>
              </div>
            )}
          </div>
        )}
          </div>
        )}

        {/* TAB 3: CLINICAL (Prescriptions, Clinical Notes, Treatment Plans) */}
        {activeMainTab === 'clinical' && (
          <div>
            <div className="pat-subnav-bar" role="tablist" aria-label="Clinical Sections">
              <button
                type="button"
                role="tab"
                aria-selected={clinicalSubTab === 'prescriptions'}
                className={`pat-subtab-btn ${clinicalSubTab === 'prescriptions' ? 'is-active' : ''}`}
                onClick={() => setClinicalSubTab('prescriptions')}
                data-testid="tab-prescriptions"
              >
                <Pill size={14} />
                <span>Prescriptions</span>
                {patientPrescriptions.length > 0 && (
                  <span className="pat-subtab-badge">{patientPrescriptions.length}</span>
                )}
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={clinicalSubTab === 'notes'}
                className={`pat-subtab-btn ${clinicalSubTab === 'notes' ? 'is-active' : ''}`}
                onClick={() => setClinicalSubTab('notes')}
                data-testid="tab-clinical-notes"
              >
                <FileText size={14} />
                <span>Clinical Notes</span>
                {patientNotes.length > 0 && (
                  <span className="pat-subtab-badge">{patientNotes.length}</span>
                )}
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={clinicalSubTab === 'plans'}
                className={`pat-subtab-btn ${clinicalSubTab === 'plans' ? 'is-active' : ''}`}
                onClick={() => setClinicalSubTab('plans')}
                data-testid="tab-treatment-plans"
              >
                <Stethoscope size={14} />
                <span>Treatment Plans</span>
                {patientPlans.length > 0 && (
                  <span className="pat-subtab-badge">{patientPlans.length}</span>
                )}
              </button>
            </div>

            {clinicalSubTab === 'prescriptions' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
            <div className="pat-section-head">
              <div>
                <h3>Clinical Prescriptions History</h3>
                <p>Digital drug regimens, dosage instructions, and official letterhead prescriptions authored for this patient.</p>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <button
                  type="button"
                  disabled={!allowed('clinical.write')} onClick={() => setRxModalOpen(true)}
                  className="pat-btn pat-btn-primary"
                  style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}
                >
                  <Plus size={14} /> Issue Prescription
                </button>
              </div>
            </div>

            {patientPrescriptions.length > 0 ? (
              <div className="rx-table-container">
                <div className="rx-table-scroll">
                  <table className="rx-table">
                    <thead>
                      <tr>
                        <th>Rx Number</th>
                        <th>Prescribed Date</th>
                        <th>Prescriber Clinician</th>
                        <th>Diagnosis & Medication Summary</th>
                        <th>Status</th>
                        <th style={{ textAlign: 'right' }}>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {patientPrescriptions.map((rx) => {
                        const isFinal = rx.status === 'FINALIZED'
                        const isDraft = rx.status === 'DRAFT'
                        const isCanc = rx.status === 'CANCELLED'

                        return (
                          <tr key={rx.id}>
                            <td>
                              <span className="rx-code-pill">{rx.prescriptionNumber}</span>
                            </td>
                            <td>
                              {new Date(rx.prescribedAt).toLocaleDateString('en-IN', {
                                day: '2-digit',
                                month: 'short',
                                year: 'numeric'
                              })}
                            </td>
                            <td>
                              <div className="rx-doctor-name">{rx.doctor?.fullName || (rx as any).doctorName || 'Attending Doctor'}</div>
                              <div className="rx-doctor-role">Dental Surgeon</div>
                            </td>
                            <td className="rx-diagnosis-cell">
                              <div className="rx-diagnosis-title">{rx.diagnosis}</div>
                              <div className="rx-meds-summary">
                                {rx.items.map((it) => it.medicineName).join(', ') || 'No medications'}
                              </div>
                            </td>
                            <td>
                              <span
                                className={`rx-badge ${
                                  isFinal
                                    ? 'rx-badge-finalized'
                                    : isCanc
                                    ? 'rx-badge-cancelled'
                                    : 'rx-badge-draft'
                                }`}
                              >
                                <span className="rx-badge-dot" />
                                {rx.status}
                              </span>
                            </td>
                            <td className="rx-actions-cell">
                              <div className="rx-actions-wrapper">
                                <button
                                  type="button"
                                  onClick={() => setViewingRx(rx)}
                                  className="rx-btn-icon"
                                  title="View details"
                                >
                                  <Eye size={15} />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setPrintingRx(rx)}
                                  className="rx-btn-icon"
                                  title="Print / Save PDF"
                                >
                                  <Printer size={15} />
                                </button>
                                {isDraft && (
                                  <button
                                    type="button"
                                    onClick={() => setEditingRx(rx)}
                                    className="rx-btn-icon"
                                    title="Edit draft"
                                  >
                                    <Edit3 size={15} />
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : (
              <div className="rx-empty" style={{ background: 'var(--surface, #ffffff)', border: '1px solid var(--line, #e2e8f0)', borderRadius: 'var(--rx-radius-lg, 16px)' }}>
                <div className="rx-empty-icon">
                  <Pill />
                </div>
                <h3>No Prescriptions on Record</h3>
                <p>No digital prescriptions or medication regimens have been authored for this patient yet.</p>
                <button
                  type="button"
                  disabled={!allowed('clinical.write')} onClick={() => setRxModalOpen(true)}
                  className="rx-btn rx-btn-primary rx-btn-sm"
                >
                  <Plus size={13} /> Issue First Prescription
                </button>
              </div>
            )}
          </div>
        )}

            {clinicalSubTab === 'notes' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
            <div className="pat-section-head">
              <div>
                <h3>Clinical Consultation Notes</h3>
                <p>Structured clinical examination records, diagnoses, and procedures documented for this patient.</p>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <button
                  type="button"
                  disabled={!allowed('clinical.write')} onClick={() => navigate(`/clinical/notes/new?patientId=${patient?.backendId || patient?.id}`)}
                  className="pat-btn pat-btn-primary"
                  style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}
                >
                  <Plus size={14} /> Add Clinical Note
                </button>
              </div>
            </div>

            {patientNotes.length > 0 ? (
              <div className="cn-table-container">
                <div className="cn-table-scroll">
                  <table className="cn-table">
                    <thead>
                      <tr>
                        <th>Note # & Date</th>
                        <th>Clinician</th>
                        <th>Chief Complaint & Diagnosis</th>
                        <th>Procedure Performed</th>
                        <th>Status</th>
                        <th style={{ textAlign: 'right' }}>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {patientNotes.map((note) => {
                        const isFinal = note.status === 'FINALIZED'
                        const isDraft = !isFinal
                        const dateStr = note.consultationDate ? note.consultationDate.slice(0, 10) : note.visitDate
                        const docName = note.doctor?.fullName || note.finalizedByName || note.doctorName || 'Attending Doctor'

                        return (
                          <tr key={note.id}>
                            <td>
                              <strong>{note.noteNumber || note.id}</strong>
                              <small style={{ display: 'block', color: 'var(--text-muted, #64748b)' }}>{dateStr}</small>
                            </td>

                            <td>
                              <span style={{ fontSize: '13px', fontWeight: 500 }}>{docName}</span>
                            </td>

                            <td className="cn-cell-complaint">
                              <strong>{note.chiefComplaint || note.complaint}</strong>
                              <small>{note.primaryDiagnosis || 'Clinical Review'}</small>
                            </td>

                            <td style={{ maxWidth: '220px' }}>
                              <span style={{ fontSize: '12px', color: 'var(--text, #334155)' }}>
                                {note.treatmentPerformed || 'Consultation & evaluation'}
                              </span>
                            </td>

                            <td>
                              {isFinal ? (
                                <span className="cn-badge cn-badge-finalized">
                                  <CheckCircle2 size={12} /> Finalized
                                </span>
                              ) : (
                                <span className="cn-badge cn-badge-draft">
                                  <Clock size={12} /> Draft
                                </span>
                              )}
                            </td>

                            <td>
                              <div className="cn-actions-cell">
                                <button
                                  type="button"
                                  className="cn-btn cn-btn-secondary cn-btn-sm"
                                  onClick={() => setViewingNote(note)}
                                  title="View details"
                                >
                                  <Eye size={13} /> View
                                </button>
                                <button
                                  type="button"
                                  className="cn-btn cn-btn-secondary cn-btn-sm"
                                  onClick={() => setAftercareNote(note)}
                                  title="Post-Treatment WhatsApp Instructions"
                                  data-testid="patient-profile-aftercare-btn"
                                >
                                  <MessageCircle size={13} style={{ color: '#25D366' }} /> Aftercare
                                </button>
                                {isDraft && (
                                  <button
                                    type="button"
                                    className="cn-btn cn-btn-secondary cn-btn-sm"
                                    onClick={() => navigate(`/clinical/notes/${note.id}/edit?patientId=${patient.backendId || patient.id}`)}
                                    title="Edit draft"
                                  >
                                    <Edit3 size={13} /> Edit
                                  </button>
                                )}
                                {isDraft && (
                                  <button
                                    type="button"
                                    className="cn-btn cn-btn-success cn-btn-sm"
                                    onClick={async () => {
                                      await finalizeClinicalNote(note.id)
                                    }}
                                    title="Finalize note"
                                  >
                                    <CheckCircle2 size={13} /> Finalize
                                  </button>
                                )}
                                {isFinal && (
                                  <button
                                    type="button"
                                    className="cn-btn cn-btn-secondary cn-btn-sm"
                                    onClick={() => setPrintingNote(note)}
                                    title="Print note"
                                  >
                                    <Printer size={13} /> Print
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : (
              <div className="cn-table-container cn-empty-state">
                <div className="cn-empty-icon">
                  <FileText />
                </div>
                <h3>No Clinical Notes on Record</h3>
                <p>No structured clinical consultation notes have been recorded for this patient yet.</p>
                <button
                  type="button"
                  disabled={!allowed('clinical.write')} onClick={() => navigate(`/clinical/notes/new?patientId=${patient?.backendId || patient?.id}`)}
                  className="cn-btn cn-btn-primary cn-btn-sm"
                >
                  <Plus size={13} /> Add First Clinical Note
                </button>
              </div>
            )}
          </div>
        )}

            {clinicalSubTab === 'plans' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }} data-testid="patient-treatment-plans-section">
            <div className="pat-section-head">
              <div>
                <h3>Treatment Plans & Integrated Cost Estimates</h3>
                <p>Comprehensive multi-stage dental procedures, tooth chart associations, and chairside financial estimates.</p>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <button
                  type="button"
                  disabled={!allowed('treatment.write')} onClick={() => setTpModalOpen(true)}
                  className="pat-btn pat-btn-primary"
                  style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}
                >
                  <Plus size={14} /> New Treatment Plan
                </button>
              </div>
            </div>

            {patientPlans.length > 0 ? (
              <div className="pat-table-container">
                <table className="pat-table" aria-label="Patient treatment plans table">
                  <thead>
                    <tr>
                      <th>Plan # & Date</th>
                      <th>Care Plan & Procedures</th>
                      <th>Category</th>
                      <th>Treating Doctor</th>
                      <th>Total Estimate</th>
                      <th>Status</th>
                      <th style={{ textAlign: 'right' }}>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {patientPlans.map((plan) => {
                      const cost = plan.totalEstimatedCost || plan.cost || 0
                      const stageCount = plan.stages?.length || 1

                      return (
                        <tr key={plan.id} className="pat-row">
                          <td>
                            <strong style={{ fontFamily: 'monospace', color: 'var(--teal-primary, #008891)' }}>
                              {plan.planNumber || plan.id}
                            </strong>
                            <small style={{ display: 'block', color: 'var(--text-muted, #64748b)', fontSize: '11.5px' }}>
                              {plan.date} • v{plan.currentVersion || 1}
                            </small>
                          </td>

                          <td>
                            <div
                              onClick={() => setViewingPlan(plan)}
                              style={{ cursor: 'pointer' }}
                              title="Click to view stages and progress"
                            >
                              <strong style={{ display: 'block', color: 'var(--text-main, #0f172a)' }}>
                                {plan.title || plan.procedure}
                              </strong>
                              {plan.toothNumber && (
                                <span style={{ fontSize: '12px', color: 'var(--text-muted, #64748b)' }}>
                                  Tooth #{plan.toothNumber}
                                </span>
                              )}
                              <small style={{ display: 'block', color: 'var(--teal-primary, #008891)', marginTop: '2px' }}>
                                {stageCount} stage{stageCount > 1 ? 's' : ''} planned
                              </small>
                            </div>
                          </td>

                          <td>
                            <span className="pat-badge">{plan.category}</span>
                          </td>

                          <td>
                            <span style={{ fontSize: '13px' }}>{plan.doctor}</span>
                          </td>

                          <td>
                            <strong style={{ fontSize: '14px', color: 'var(--teal-primary, #008891)' }}>
                              ₹{cost.toLocaleString('en-IN')}
                            </strong>
                          </td>

                          <td>
                            <span
                              className="pat-badge"
                              style={{
                                background:
                                  plan.status === 'Accepted'
                                    ? 'rgba(37, 99, 235, 0.1)'
                                    : plan.status === 'Completed'
                                    ? 'rgba(16, 185, 129, 0.1)'
                                    : plan.status === 'In Progress'
                                    ? 'rgba(14, 165, 233, 0.1)'
                                    : plan.status === 'Pending'
                                    ? 'rgba(245, 158, 11, 0.1)'
                                    : 'rgba(100, 116, 139, 0.1)',
                                color:
                                  plan.status === 'Accepted'
                                    ? '#2563eb'
                                    : plan.status === 'Completed'
                                    ? '#059669'
                                    : plan.status === 'In Progress'
                                    ? '#0ea5e9'
                                    : plan.status === 'Pending'
                                    ? '#d97706'
                                    : '#475569',
                                fontWeight: 600,
                              }}
                            >
                              {plan.status}
                            </span>
                          </td>

                          <td style={{ textAlign: 'right' }}>
                            <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                              <button
                                type="button"
                                className="pat-action-btn"
                                onClick={() => setViewingPlan(plan)}
                                style={{ padding: '4px 8px', fontSize: '12px' }}
                              >
                                <Eye size={12} />
                                <span>Details</span>
                              </button>
                              <button
                                type="button"
                                className="pat-action-btn"
                                onClick={() => setPrintingPlan(plan)}
                                style={{ padding: '4px 8px', fontSize: '12px' }}
                              >
                                <Printer size={12} />
                                <span>Print</span>
                              </button>
                            </div>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="cn-table-container cn-empty-state">
                <div className="cn-empty-icon">
                  <Stethoscope />
                </div>
                <h3>No Treatment Plans on Record</h3>
                <p>No multi-stage dental treatment plans or cost estimates have been authored for this patient yet.</p>
                <button
                  type="button"
                  disabled={!allowed('treatment.write')} onClick={() => setTpModalOpen(true)}
                  className="cn-btn cn-btn-primary cn-btn-sm"
                >
                  <Plus size={13} /> Create First Treatment Plan
                </button>
              </div>
            )}
          </div>
        )}
          </div>
        )}
      </div>

      {/* ── EDIT PATIENT MODAL DIALOG ── */}
      {editModalOpen && (
        <div className="pat-modal-overlay" onClick={() => setEditModalOpen(false)}>
          <div className="pat-modal-content" onClick={(e) => e.stopPropagation()}>
            <div className="pat-modal-header">
              <h3>Edit Patient Details: {patient.id}</h3>
              <button
                type="button"
                onClick={() => setEditModalOpen(false)}
                style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted, #64748b)' }}
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleSaveEdit}>
              <div className="pat-modal-body">
                <div className="pat-form-row">
                  <div className="pat-form-group">
                    <label>First Name</label>
                    <input
                      className="pat-form-input"
                      value={editForm.firstName || ''}
                      onChange={(e) => setEditForm({ ...editForm, firstName: e.target.value })}
                      required
                    />
                  </div>
                  <div className="pat-form-group">
                    <label>Last Name</label>
                    <input
                      className="pat-form-input"
                      value={editForm.lastName || ''}
                      onChange={(e) => setEditForm({ ...editForm, lastName: e.target.value })}
                      required
                    />
                  </div>
                </div>

                <div className="pat-form-row">
                  <div className="pat-form-group">
                    <label>Mobile Number</label>
                    <input
                      className="pat-form-input"
                      value={editForm.mobile || ''}
                      onChange={(e) => setEditForm({ ...editForm, mobile: e.target.value })}
                      required
                    />
                  </div>
                  <div className="pat-form-group">
                    <label>Email Address</label>
                    <input
                      className="pat-form-input"
                      type="email"
                      value={editForm.email || ''}
                      onChange={(e) => setEditForm({ ...editForm, email: e.target.value })}
                    />
                  </div>
                </div>

                <div className="pat-form-row">
                  <div className="pat-form-group">
                    <label>Date of Birth</label>
                    <input
                      className="pat-form-input"
                      type="date"
                      max={today}
                      value={editForm.dateOfBirth || ''}
                      onChange={(e) => {
                        const dob = e.target.value
                        const years = dob ? computeAgeFromDob(dob) : ''
                        setEditForm({ ...editForm, dateOfBirth: dob, age: years || editForm.age })
                      }}
                    />
                  </div>
                  <div className="pat-form-group">
                    <label>Gender</label>
                    <select
                      className="pat-form-select"
                      value={editForm.gender || ''}
                      onChange={(e) => setEditForm({ ...editForm, gender: e.target.value })}
                    >
                      <option value="">Not specified</option>
                      <option value="female">Female</option>
                      <option value="male">Male</option>
                      <option value="other">Other</option>
                    </select>
                  </div>
                </div>

                <div className="pat-form-group">
                  <label>Preferred Language</label>
                  <input
                    className="pat-form-input"
                    placeholder="e.g. Malayalam, English"
                    value={editForm.language || ''}
                    onChange={(e) => setEditForm({ ...editForm, language: e.target.value })}
                  />
                </div>

                <div className="pat-form-group">
                  <label>Residential Address</label>
                  <input
                    className="pat-form-input"
                    value={editForm.address || ''}
                    onChange={(e) => setEditForm({ ...editForm, address: e.target.value })}
                  />
                </div>

                <div className="pat-form-row pat-form-row-3">
                  <div className="pat-form-group">
                    <label>City</label>
                    <input className="pat-form-input" value={editForm.city || ''} onChange={(e) => setEditForm({ ...editForm, city: e.target.value })} />
                  </div>
                  <div className="pat-form-group">
                    <label>State</label>
                    <input className="pat-form-input" value={editForm.state || ''} onChange={(e) => setEditForm({ ...editForm, state: e.target.value })} />
                  </div>
                  <div className="pat-form-group">
                    <label>PIN Code</label>
                    <input className="pat-form-input" inputMode="numeric" value={editForm.postalCode || ''} onChange={(e) => setEditForm({ ...editForm, postalCode: e.target.value })} />
                  </div>
                </div>

                <div className="pat-form-row">
                  <div className="pat-form-group">
                    <label>Emergency Contact Name</label>
                    <input
                      className="pat-form-input"
                      value={editForm.emergencyName || ''}
                      onChange={(e) => setEditForm({ ...editForm, emergencyName: e.target.value })}
                    />
                  </div>
                  <div className="pat-form-group">
                    <label>Emergency Phone</label>
                    <input
                      className="pat-form-input"
                      value={editForm.emergencyPhone || ''}
                      onChange={(e) => setEditForm({ ...editForm, emergencyPhone: e.target.value })}
                    />
                  </div>
                </div>

                <div className="pat-form-group">
                  <label>Relationship to Patient</label>
                  <input
                    className="pat-form-input"
                    placeholder="e.g. Spouse, Parent"
                    value={editForm.relationship || ''}
                    onChange={(e) => setEditForm({ ...editForm, relationship: e.target.value })}
                  />
                </div>

                <div className="pat-form-group">
                  <label>Allergies & Sensitivities (Details)</label>
                  <input
                    className="pat-form-input"
                    placeholder="e.g. Penicillin, Latex, NSAIDs"
                    value={editForm.allergiesDetails || ''}
                    onChange={(e) => setEditForm({
                      ...editForm,
                      allergies: e.target.value ? 'yes' : 'no',
                      allergiesDetails: e.target.value
                    })}
                  />
                </div>

                <div className="pat-form-group">
                  <label>Current Medications</label>
                  <input
                    className="pat-form-input"
                    placeholder="e.g. Blood pressure medication, Metformin"
                    value={editForm.medicationsDetails || ''}
                    onChange={(e) => setEditForm({
                      ...editForm,
                      medications: e.target.value ? 'yes' : 'no',
                      medicationsDetails: e.target.value
                    })}
                  />
                </div>

                <div className="pat-form-group">
                  <label>Systemic Conditions</label>
                  <input
                    className="pat-form-input"
                    placeholder="e.g. Hypertension, Diabetes, Asthma"
                    value={editForm.conditionsDetails || ''}
                    onChange={(e) => setEditForm({
                      ...editForm,
                      conditions: e.target.value ? 'yes' : 'no',
                      conditionsDetails: e.target.value
                    })}
                  />
                </div>
              </div>

              <div className="pat-modal-footer">
                <button
                  type="button"
                  className="pat-btn pat-btn-secondary"
                  onClick={() => setEditModalOpen(false)}
                >
                  Cancel
                </button>
                <button type="submit" className="pat-btn pat-btn-primary">
                  Save Changes
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ── UPLOAD DOCUMENT MODAL ── */}
      {uploadModalOpen && (
        <div className="pat-modal-overlay" onClick={closeUpload}>
          <div className="pat-modal-content" onClick={(e) => e.stopPropagation()}>
            <div className="pat-modal-header">
              <h3>Upload Document</h3>
              <button
                type="button"
                onClick={closeUpload}
                style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted, #64748b)' }}
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleUploadDoc}>
              <div className="pat-modal-body">
                <div className="pat-form-group">
                  <label>Document Title</label>
                  <input
                    className="pat-form-input"
                    placeholder="e.g. Post-obturation RVG #46"
                    value={docTitle}
                    onChange={(e) => setDocTitle(e.target.value)}
                    required
                  />
                </div>

                <div className="pat-form-group">
                  <label>Category</label>
                  <select
                    className="pat-form-select"
                    value={docCategory}
                    onChange={(e) => setDocCategory(e.target.value as PatientDocumentRecord['category'])}
                  >
                    {!intakeDocumentsOnly && <>
                    <option value="Radiology">Radiology (X-Ray / OPG)</option>
                    <option value="Intraoral Photo">Intraoral Photo</option>
                    <option value="Lab Report">Lab Report</option>
                    <option value="Prescription">Prescription</option>
                    <option value="Other">Other</option>
                    </>}
                    <option value="Identification">Identification</option>
                    <option value="Referral">Referral</option>
                    <option value="Consent">Consent Record</option>
                  </select>
                </div>

                <label
                  className={`pat-dropzone${docFile ? ' has-file' : ''}`}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => { e.preventDefault(); pickDocFile(e.dataTransfer.files?.[0] || null) }}
                >
                  <input
                    type="file"
                    accept="image/*,application/pdf,.dcm,application/dicom"
                    onChange={(e) => pickDocFile(e.target.files?.[0] || null)}
                  />
                  <Upload size={22} />
                  {docFile ? (
                    <>
                      <strong>{docFile.name}</strong>
                      <span>{formatBytes(docFile.size)} · click to choose a different file</span>
                    </>
                  ) : (
                    <>
                      <strong>Choose a file or drop it here</strong>
                      <span>X-ray, photo, PDF or DICOM</span>
                    </>
                  )}
                </label>
              </div>

              <div className="pat-modal-footer">
                <button
                  type="button"
                  className="pat-btn pat-btn-secondary"
                  onClick={closeUpload}
                >
                  Cancel
                </button>
                <button type="submit" className="pat-btn pat-btn-primary" disabled={!docFile || !docTitle.trim() || docSaving}>
                  {docSaving ? 'Saving…' : 'Upload'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ── ADD CONSENT RECORD MODAL ── */}
      {consentModalOpen && (
        <div className="pat-modal-overlay" onClick={() => setConsentModalOpen(false)}>
          <div className="pat-modal-content" onClick={(e) => e.stopPropagation()}>
            <div className="pat-modal-header">
              <h3>Record Informed Consent</h3>
              <button
                type="button"
                onClick={() => setConsentModalOpen(false)}
                style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted, #64748b)' }}
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleAddConsent}>
              {consentError && <p role="alert">{consentError}</p>}
              <div className="pat-modal-body">
                <div className="pat-form-group">
                  <label>Procedure / Consent Title</label>
                  <input
                    className="pat-form-input"
                    placeholder="e.g. Informed Consent for Surgical Extraction"
                    value={consentType}
                    onChange={(e) => setConsentType(e.target.value)}
                    required
                  />
                </div>

                <div className="pat-form-group">
                  <label>Status</label>
                  <select
                    className="pat-form-select"
                    value={consentStatus}
                    onChange={(e) => setConsentStatus(e.target.value as PatientConsentRecord['status'])}
                  >
                    <option value="Signed">Signed</option>
                    <option value="Pending">Pending</option>
                    <option value="Declined">Declined</option>
                  </select>
                </div>

                <div className="pat-form-group">
                  <label>Exact consent wording</label><textarea className="pat-form-textarea" required={consentStatus === 'Signed'} value={consentText} maxLength={20000} onChange={e => setConsentText(e.target.value)} />
                  <label>Patient or guardian signature evidence</label><textarea className="pat-form-textarea" required={consentStatus === 'Signed'} value={consentSignature} onChange={e => setConsentSignature(e.target.value)} placeholder="Record the patient signature evidence from the consent ceremony" />
                  <label>Clinical Notes & Risk Discussion</label>
                  <textarea
                    className="pat-form-textarea"
                    rows={3}
                    placeholder="Procedure risks, benefits, and alternative options discussed with patient..."
                    value={consentNotes}
                    onChange={(e) => setConsentNotes(e.target.value)}
                  />
                </div>
              </div>

              <div className="pat-modal-footer">
                <button
                  type="button"
                  className="pat-btn pat-btn-secondary"
                  onClick={() => setConsentModalOpen(false)}
                >
                  Cancel
                </button>
                <button type="submit" className="pat-btn pat-btn-primary">
                  {consentSaving ? 'Saving…' : 'Save Consent Record'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {selectedConsentModal && (
        <ConsentDocumentModal
          consent={selectedConsentModal.consent}
          patient={patient}
          initialTab={selectedConsentModal.initialTab}
          onClose={() => setSelectedConsentModal(null)}
          onUpdated={(updated) => setSelectedConsentModal((prev) => (prev ? { ...prev, consent: updated } : null))}
        />
      )}

      {/* ── PRESCRIPTION MODALS ── */}
      {rxModalOpen && (
        <PrescriptionModal
          defaultPatientId={patient?.backendId || patient?.id}
          onClose={() => setRxModalOpen(false)}
          onSaved={(saved) => {
            setRxModalOpen(false);
            setViewingRx(saved);
          }}
        />
      )}

      {editingRx && (
        <PrescriptionModal
          initialPrescription={editingRx}
          defaultPatientId={patient?.backendId || patient?.id}
          onClose={() => setEditingRx(null)}
          onSaved={(saved) => {
            setEditingRx(null);
            setViewingRx(saved);
          }}
        />
      )}

      {viewingRx && (
        <PrescriptionDetailsModal
          prescription={viewingRx}
          onClose={() => setViewingRx(null)}
          onPrint={(rx) => {
            setViewingRx(null);
            setPrintingRx(rx);
          }}
          onEditDraft={(rx) => {
            setViewingRx(null);
            setEditingRx(rx);
          }}
          onUpdated={() => {
            setViewingRx(null);
          }}
        />
      )}

      {printingRx && (
        <PrescriptionPrintModal
          prescription={printingRx}
          onClose={() => setPrintingRx(null)}
        />
      )}

      {/* ── CLINICAL NOTE MODALS ── */}
      {noteModalOpen && (
        <ClinicalNoteModal
          defaultPatientId={patient?.backendId || patient?.id}
          onClose={() => setNoteModalOpen(false)}
          onSaved={(saved) => {
            setNoteModalOpen(false);
            setViewingNote(saved);
          }}
        />
      )}

      {editingNote && (
        <ClinicalNoteModal
          initialNote={editingNote}
          defaultPatientId={patient?.backendId || patient?.id}
          onClose={() => setEditingNote(null)}
          onSaved={(saved) => {
            setEditingNote(null);
            setViewingNote(saved);
          }}
        />
      )}

      {viewingNote && (
        <ClinicalNoteDetailsModal
          note={viewingNote}
          onClose={() => setViewingNote(null)}
          onPrint={(n) => {
            setViewingNote(null);
            setPrintingNote(n);
          }}
          onEdit={(n) => {
            setViewingNote(null);
            navigate(`/clinical/notes/${n.id}/edit?patientId=${patient.backendId || patient.id}`);
          }}
          onFinalize={async (n) => {
            try {
              const fin = await finalizeClinicalNote(n.id);
              setViewingNote(fin);
            } catch (err) {
              console.error('Failed to finalize:', err);
            }
          }}
        />
      )}

      {printingNote && (
        <ClinicalNotePrintModal
          note={printingNote}
          onClose={() => setPrintingNote(null)}
        />
      )}

      {aftercareNote && (
        <PostTreatmentInstructionsModal
          note={aftercareNote}
          patient={aftercareNote.patient || patient}
          onClose={() => setAftercareNote(null)}
        />
      )}

      {/* ── TREATMENT PLAN MODALS ── */}
      {tpModalOpen && (
        <TreatmentPlanModal
          isOpen={tpModalOpen}
          onClose={() => setTpModalOpen(false)}
          lockedPatientId={patient.id}
          onSuccess={() => setTab('plans')}
        />
      )}

      {viewingPlan && (
        <TreatmentPlanDetailsModal
          plan={viewingPlan}
          isOpen={Boolean(viewingPlan)}
          onClose={() => setViewingPlan(null)}
          onPrint={() => {
            const current = viewingPlan
            setViewingPlan(null)
            setPrintingPlan(current)
          }}
        />
      )}

      {printingPlan && (
        <TreatmentPlanPrintModal
          plan={printingPlan}
          onClose={() => setPrintingPlan(null)}
        />
      )}

      {/* ── DOCUMENT PREVIEW ── */}
      {previewDoc && previewDoc.url && (
        <div className="pat-modal-overlay" onClick={() => setPreviewDoc(null)}>
          <div className="pat-modal-content pat-preview" role="dialog" aria-modal="true" aria-label={previewDoc.title} onClick={(e) => e.stopPropagation()}>
            <div className="pat-modal-header">
              <h3>{previewDoc.title}</h3>
              <div style={{ display: 'flex', gap: '8px' }}>
                <button type="button" className="pat-btn pat-btn-secondary pat-btn-sm" onClick={() => downloadDoc(previewDoc)}>
                  <FileDown size={13} /> Download
                </button>
                <button type="button" className="pat-btn pat-btn-secondary pat-btn-sm" onClick={() => setPreviewDoc(null)} aria-label="Close">
                  <X size={14} />
                </button>
              </div>
            </div>
            <div className="pat-preview-body">
              {/^data:image|\.(png|jpe?g|gif|webp|bmp)$/i.test(previewDoc.signedUrl || previewDoc.url) || /\.(png|jpe?g|gif|webp|bmp)$/i.test(previewDoc.fileName) ? (
                <img src={previewDoc.signedUrl || previewDoc.url} alt={previewDoc.title} />
              ) : /^data:application\/pdf|\.pdf$/i.test(previewDoc.signedUrl || previewDoc.url) || /\.pdf$/i.test(previewDoc.fileName) ? (
                <iframe src={previewDoc.signedUrl || previewDoc.url} title={previewDoc.title} />
              ) : (
                <div className="pat-empty">
                  <FileText size={28} />
                  <h4>No preview for this file type</h4>
                  <p>{previewDoc.fileName} · use Download to open it in your imaging software.</p>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {openInvoice && <InvoiceDrawer invoice={openInvoice} patient={patient} onClose={() => setOpenInvoiceId(null)} onDone={() => setOpenInvoiceId(null)} />}
      {payInvoice && (
        <PaymentDialog
          invoice={payInvoice}
          patientName={`${patient.firstName} ${patient.lastName}`}
          onClose={() => setPayInvoiceId(null)}
          onDone={() => setPayInvoiceId(null)}
        />
      )}
    </section>
  )
}

export default PatientProfilePage
