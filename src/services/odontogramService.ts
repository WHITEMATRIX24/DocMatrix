import { jsPDF } from 'jspdf'
import { apiClient } from '@/services/apiClient'
import { isAuthenticatedClinic } from '@/services/clinicStore'

export type DentitionType = 'PERMANENT' | 'PRIMARY' | 'MIXED'
export type OdontogramToothType = 'molar' | 'premolar' | 'canine' | 'incisor'
export type ToothSurfaceCode = 'M' | 'D' | 'B' | 'F' | 'L' | 'O' | 'I' | 'WHOLE'
export type ClinicalState = 'EXISTING' | 'PLANNED' | 'COMPLETED'
export type ConditionRecordStatus = 'ACTIVE' | 'RESOLVED' | 'ARCHIVED'
export type TreatmentWorkflowStatus = 'PLANNED' | 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED'

export interface DentalConditionDef {
  code: string
  name: string
  description: string
  category: 'Healthy' | 'Pathology' | 'Restorative' | 'Endodontic' | 'Prosthetic' | 'Surgical' | 'Periodontal' | 'Wear'
  colorHex: string
  applicableToothTypes: OdontogramToothType[]
  surfaceSpecific: boolean
}

export interface OdontogramConditionRecord {
  id: string
  toothNumber: number
  toothType: OdontogramToothType
  conditionCode: string
  conditionName: string
  category: string
  surfaces: string[]
  surfaceKey?: string
  clinicalState: ClinicalState
  status: ConditionRecordStatus
  severity?: string | null
  colorHex?: string | null
  notes?: string | null
  appointmentId?: string | null
  diagnosedByName?: string | null
  diagnosedAt: string
  createdAt?: string
  updatedAt?: string
}

export interface OdontogramTreatmentRecord {
  id: string
  toothNumber: number
  surfaces: string[]
  treatmentPlanId?: string | null
  appointmentId?: string | null
  invoiceId?: string | null
  procedureCode?: string | null
  procedureName: string
  category?: string | null
  priority: 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT'
  estimatedCost: number
  treatmentStatus: TreatmentWorkflowStatus
  plannedDate?: string | null
  completedDate?: string | null
  performedByName?: string | null
  notes?: string | null
  createdAt: string
  updatedAt?: string
}

export interface OdontogramHistoryRecord {
  id: string
  toothNumber?: number | null
  surfaces: string[]
  action: string
  previousValue?: any
  newValue?: any
  appointmentId?: string | null
  treatmentId?: string | null
  changedByName?: string | null
  notes?: string | null
  changedAt: string
}

export interface PeriodontalEntryRecord {
  id: string
  toothNumber: number
  pocketDepths?: Record<string, number> | null
  gingivalMargins?: Record<string, number> | null
  cal?: Record<string, number> | null
  bleedingOnProbing: boolean
  recession?: number | null
  mobility?: number | null
  furcation?: number | null
  plaque: boolean
  calculus: boolean
  notes?: string | null
  recordedByName?: string | null
  recordedAt: string
}

export interface PatientOdontogramData {
  id: string | null
  patientId: string
  patientUuid?: string
  dentitionType: DentitionType
  isEmpty: boolean
  lastExaminedAt?: string | null
  treatingDoctorName?: string | null
  notes?: string | null
  createdAt?: string | null
  updatedAt?: string | null
  conditions: OdontogramConditionRecord[]
  treatments: OdontogramTreatmentRecord[]
  histories: OdontogramHistoryRecord[]
  periodontal: PeriodontalEntryRecord[]
}

export const PERMANENT_QUADRANTS = {
  upperRight: [18, 17, 16, 15, 14, 13, 12, 11],
  upperLeft: [21, 22, 23, 24, 25, 26, 27, 28],
  lowerRight: [48, 47, 46, 45, 44, 43, 42, 41],
  lowerLeft: [31, 32, 33, 34, 35, 36, 37, 38],
}

export const PRIMARY_QUADRANTS = {
  upperRight: [55, 54, 53, 52, 51],
  upperLeft: [61, 62, 63, 64, 65],
  lowerRight: [85, 84, 83, 82, 81],
  lowerLeft: [71, 72, 73, 74, 75],
}

const ALL_TYPES: OdontogramToothType[] = ['molar', 'premolar', 'canine', 'incisor']

export const DENTAL_CONDITION_CATALOG: DentalConditionDef[] = [
  { code: 'HEALTHY', name: 'Healthy / Sound', description: 'Clinically examined and sound tooth structure.', category: 'Healthy', colorHex: '#16a34a', applicableToothTypes: ALL_TYPES, surfaceSpecific: false },
  { code: 'CARIES', name: 'Caries', description: 'Active dental carious lesion.', category: 'Pathology', colorHex: '#dc2626', applicableToothTypes: ALL_TYPES, surfaceSpecific: true },
  { code: 'RECURRENT_CARIES', name: 'Recurrent Caries', description: 'Secondary caries adjacent to an existing restoration.', category: 'Pathology', colorHex: '#b91c1c', applicableToothTypes: ALL_TYPES, surfaceSpecific: true },
  { code: 'MISSING', name: 'Missing', description: 'Congenitally missing or absent tooth.', category: 'Surgical', colorHex: '#94a3b8', applicableToothTypes: ALL_TYPES, surfaceSpecific: false },
  { code: 'EXTRACTED', name: 'Extracted', description: 'Tooth previously extracted.', category: 'Surgical', colorHex: '#64748b', applicableToothTypes: ALL_TYPES, surfaceSpecific: false },
  { code: 'IMPACTED', name: 'Impacted', description: 'Tooth blocked from normal eruption.', category: 'Surgical', colorHex: '#ea580c', applicableToothTypes: ALL_TYPES, surfaceSpecific: false },
  { code: 'UNERUPTED', name: 'Unerupted', description: 'Developing tooth not yet erupted.', category: 'Surgical', colorHex: '#a8a29e', applicableToothTypes: ALL_TYPES, surfaceSpecific: false },
  { code: 'FRACTURED', name: 'Fractured', description: 'Crown or root fracture.', category: 'Pathology', colorHex: '#e11d48', applicableToothTypes: ALL_TYPES, surfaceSpecific: true },
  { code: 'RCT', name: 'Root Canal Treated', description: 'Completed endodontic root canal therapy.', category: 'Endodontic', colorHex: '#7c3aed', applicableToothTypes: ALL_TYPES, surfaceSpecific: false },
  { code: 'CROWN', name: 'Crown', description: 'Full-coverage prosthetic crown.', category: 'Prosthetic', colorHex: '#d97706', applicableToothTypes: ALL_TYPES, surfaceSpecific: false },
  { code: 'BRIDGE', name: 'Bridge', description: 'Fixed partial denture abutment or pontic.', category: 'Prosthetic', colorHex: '#b45309', applicableToothTypes: ALL_TYPES, surfaceSpecific: false },
  { code: 'IMPLANT', name: 'Implant', description: 'Osseointegrated dental implant fixture.', category: 'Prosthetic', colorHex: '#0d9488', applicableToothTypes: ALL_TYPES, surfaceSpecific: false },
  { code: 'FILLING', name: 'Filling / Restoration', description: 'Existing composite, amalgam, or GIC restoration.', category: 'Restorative', colorHex: '#2563eb', applicableToothTypes: ALL_TYPES, surfaceSpecific: true },
  { code: 'TEMP_FILLING', name: 'Temporary Filling', description: 'Interim/provisional restorative dressing.', category: 'Restorative', colorHex: '#60a5fa', applicableToothTypes: ALL_TYPES, surfaceSpecific: true },
  { code: 'SEALANT', name: 'Sealant', description: 'Pit and fissure preventive sealant.', category: 'Restorative', colorHex: '#0284c7', applicableToothTypes: ['molar', 'premolar'], surfaceSpecific: true },
  { code: 'MOBILITY', name: 'Mobility', description: 'Pathologic tooth mobility (Grade I–III).', category: 'Periodontal', colorHex: '#c026d3', applicableToothTypes: ALL_TYPES, surfaceSpecific: false },
  { code: 'TOOTH_WEAR', name: 'Tooth Wear', description: 'Non-carious tooth surface loss.', category: 'Wear', colorHex: '#ca8a04', applicableToothTypes: ALL_TYPES, surfaceSpecific: true },
  { code: 'ABRASION', name: 'Abrasion', description: 'Mechanical wear (e.g., cervical abrasion).', category: 'Wear', colorHex: '#a16207', applicableToothTypes: ALL_TYPES, surfaceSpecific: true },
  { code: 'ATTRITION', name: 'Attrition', description: 'Tooth-to-tooth occlusal/incisal wear.', category: 'Wear', colorHex: '#854d0e', applicableToothTypes: ALL_TYPES, surfaceSpecific: true },
  { code: 'EROSION', name: 'Erosion', description: 'Chemical dissolution of enamel/dentin.', category: 'Wear', colorHex: '#d97706', applicableToothTypes: ALL_TYPES, surfaceSpecific: true },
  { code: 'ROOT_REMNANT', name: 'Root Remnant', description: 'Residual root fragment.', category: 'Surgical', colorHex: '#9f1239', applicableToothTypes: ALL_TYPES, surfaceSpecific: false },
  { code: 'RETAINED_ROOT', name: 'Retained Root', description: 'Retained deciduous or fractured root.', category: 'Surgical', colorHex: '#881337', applicableToothTypes: ALL_TYPES, surfaceSpecific: false },
  { code: 'PROSTHESIS', name: 'Prosthesis', description: 'Removable denture or prosthetic unit.', category: 'Prosthetic', colorHex: '#4f46e5', applicableToothTypes: ALL_TYPES, surfaceSpecific: false },
]

export function getFdiToothType(toothNumber: number): OdontogramToothType {
  const quadrant = Math.floor(toothNumber / 10)
  const pos = toothNumber % 10
  if (quadrant >= 5) {
    if (pos >= 4) return 'molar'
    if (pos === 3) return 'canine'
    return 'incisor'
  }
  if (pos >= 6) return 'molar'
  if (pos >= 4) return 'premolar'
  if (pos === 3) return 'canine'
  return 'incisor'
}

export function getFdiToothName(toothNumber: number): string {
  const quadrant = Math.floor(toothNumber / 10)
  const pos = toothNumber % 10
  const qName: Record<number, string> = {
    1: 'Upper Right',
    2: 'Upper Left',
    3: 'Lower Left',
    4: 'Lower Right',
    5: 'Upper Right Primary',
    6: 'Upper Left Primary',
    7: 'Lower Left Primary',
    8: 'Lower Right Primary',
  }
  const permNames: Record<number, string> = {
    1: 'Central Incisor',
    2: 'Lateral Incisor',
    3: 'Canine',
    4: 'First Premolar',
    5: 'Second Premolar',
    6: 'First Molar',
    7: 'Second Molar',
    8: 'Third Molar (Wisdom)',
  }
  const primNames: Record<number, string> = {
    1: 'Central Incisor',
    2: 'Lateral Incisor',
    3: 'Canine',
    4: 'First Molar',
    5: 'Second Molar',
  }
  const label = quadrant >= 5 ? primNames[pos] : permNames[pos]
  return `${qName[quadrant] || ''} ${label || `Tooth ${toothNumber}`}`.trim()
}

export function isAnteriorTooth(toothNumber: number): boolean {
  const pos = toothNumber % 10
  return pos >= 1 && pos <= 3
}

export function getSurfacesForTooth(toothNumber: number): { code: ToothSurfaceCode; label: string }[] {
  if (isAnteriorTooth(toothNumber)) {
    return [
      { code: 'M', label: 'Mesial' },
      { code: 'D', label: 'Distal' },
      { code: 'F', label: 'Facial/Buccal' },
      { code: 'L', label: 'Lingual' },
      { code: 'I', label: 'Incisal' },
    ]
  }
  return [
    { code: 'M', label: 'Mesial' },
    { code: 'D', label: 'Distal' },
    { code: 'B', label: 'Buccal' },
    { code: 'L', label: 'Lingual' },
    { code: 'O', label: 'Occlusal' },
  ]
}

export function getConditionDef(codeOrName: string): DentalConditionDef | undefined {
  const norm = (codeOrName || '').trim().toUpperCase()
  if (norm === 'RESTORATION' || norm === 'RESTORED') {
    return DENTAL_CONDITION_CATALOG.find((c) => c.code === 'FILLING')
  }
  return DENTAL_CONDITION_CATALOG.find(
    (c) => c.code === norm || c.name.toUpperCase() === norm,
  )
}

export const PERIODONTAL_SITES = ['mb', 'b', 'db', 'ml', 'l', 'dl'] as const
export type PeriodontalSiteKey = (typeof PERIODONTAL_SITES)[number]
const VALID_PERIODONTAL_SITE_SET = new Set([
  'mb',
  'b',
  'db',
  'ml',
  'l',
  'dl',
  'mp',
  'p',
  'dp',
  'mf',
  'f',
  'df',
])

export const PERIODONTAL_RANGES = {
  pocketDepth: { min: 0, max: 20, unit: 'mm' },
  gingivalMargin: { min: -15, max: 15, unit: 'mm' },
  cal: { min: 0, max: 20, unit: 'mm' },
  recession: { min: 0, max: 20, unit: 'mm' },
  mobility: { min: 0, max: 3, unit: 'grade' },
  furcation: { min: 0, max: 3, unit: 'grade' },
} as const

export const ALL_VALID_FDI_TEETH = new Set<number>([
  ...PERMANENT_QUADRANTS.upperRight,
  ...PERMANENT_QUADRANTS.upperLeft,
  ...PERMANENT_QUADRANTS.lowerRight,
  ...PERMANENT_QUADRANTS.lowerLeft,
  ...PRIMARY_QUADRANTS.upperRight,
  ...PRIMARY_QUADRANTS.upperLeft,
  ...PRIMARY_QUADRANTS.lowerRight,
  ...PRIMARY_QUADRANTS.lowerLeft,
])

export function parsePeriodontalNumber(
  raw: unknown,
  label: string,
  min: number,
  max: number,
  options: { integerOnly?: boolean } = {},
): number {
  if (raw === null || raw === undefined || (typeof raw === 'string' && raw.trim() === '')) {
    throw new Error(`${label} is required.`)
  }
  if (typeof raw === 'boolean') {
    throw new Error(`${label} must be a valid number between ${min} and ${max}.`)
  }
  let numVal: number
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
      throw new Error(`${label} must contain a valid number without text or invalid characters.`)
    }
    numVal = Number(trimmed)
  } else if (typeof raw === 'number') {
    numVal = raw
  } else {
    throw new Error(`${label} must be a valid finite number.`)
  }

  if (!Number.isFinite(numVal)) {
    throw new Error(`${label} must be a valid finite number.`)
  }
  if (min >= 0 && numVal < 0) {
    throw new Error(`${label} cannot be negative (permitted range: ${min} to ${max}).`)
  }
  if (numVal < min || numVal > max) {
    throw new Error(`${label} must be between ${min} and ${max}.`)
  }
  if (options.integerOnly && !Number.isInteger(numVal)) {
    throw new Error(`${label} must be a whole number between ${min} and ${max}.`)
  }
  return numVal
}

function validateSiteMapClient(
  map: unknown,
  fieldLabel: string,
  min: number,
  max: number,
  required: boolean,
): Record<string, number> | undefined {
  if (map === undefined) {
    if (required) {
      throw new Error(`${fieldLabel} measurements are required.`)
    }
    return undefined
  }
  if (typeof map !== 'object' || map === null || Array.isArray(map)) {
    throw new Error(`${fieldLabel} must map periodontal sites to numeric mm values.`)
  }
  const entries = Object.entries(map as Record<string, unknown>)
  if (entries.length === 0 || entries.length > 12) {
    throw new Error(`${fieldLabel} must include between 1 and 12 periodontal site measurements.`)
  }
  const clean: Record<string, number> = {}
  for (const [rawKey, rawVal] of entries) {
    const site = rawKey.trim().toLowerCase()
    if (!VALID_PERIODONTAL_SITE_SET.has(site)) {
      throw new Error(`Invalid periodontal site "${rawKey}" in ${fieldLabel}.`)
    }
    clean[site] = parsePeriodontalNumber(rawVal, `${fieldLabel} (${site.toUpperCase()})`, min, max)
  }
  return clean
}

export function validatePeriodontalPayload(payload: {
  toothNumber: unknown
  pocketDepths?: unknown
  gingivalMargins?: unknown
  cal?: unknown
  recession?: unknown
  mobility?: unknown
  furcation?: unknown
}): void {
  const toothNum = parsePeriodontalNumber(payload.toothNumber, 'FDI Tooth Number', 11, 85, {
    integerOnly: true,
  })
  if (!ALL_VALID_FDI_TEETH.has(toothNum)) {
    throw new Error(`Invalid FDI tooth number: ${toothNum}.`)
  }
  validateSiteMapClient(
    payload.pocketDepths,
    'Pocket Depth',
    PERIODONTAL_RANGES.pocketDepth.min,
    PERIODONTAL_RANGES.pocketDepth.max,
    true,
  )
  validateSiteMapClient(
    payload.gingivalMargins,
    'Gingival Margin',
    PERIODONTAL_RANGES.gingivalMargin.min,
    PERIODONTAL_RANGES.gingivalMargin.max,
    false,
  )
  validateSiteMapClient(
    payload.cal,
    'Clinical Attachment Level (CAL)',
    PERIODONTAL_RANGES.cal.min,
    PERIODONTAL_RANGES.cal.max,
    false,
  )
  if (payload.recession !== undefined && payload.recession !== null) {
    parsePeriodontalNumber(
      payload.recession,
      'Recession',
      PERIODONTAL_RANGES.recession.min,
      PERIODONTAL_RANGES.recession.max,
      { integerOnly: true },
    )
  }
  if (payload.mobility !== undefined && payload.mobility !== null) {
    parsePeriodontalNumber(
      payload.mobility,
      'Mobility Grade',
      PERIODONTAL_RANGES.mobility.min,
      PERIODONTAL_RANGES.mobility.max,
      { integerOnly: true },
    )
  }
  if (payload.furcation !== undefined && payload.furcation !== null) {
    parsePeriodontalNumber(
      payload.furcation,
      'Furcation Grade',
      PERIODONTAL_RANGES.furcation.min,
      PERIODONTAL_RANGES.furcation.max,
      { integerOnly: true },
    )
  }
}

function normalizeLocalSurfaces(surfaces?: string[]): string[] {
  const cleaned = Array.from(
    new Set((surfaces || []).map((s) => String(s || '').trim().toUpperCase()).filter(Boolean)),
  )
  return cleaned.length > 0 ? cleaned : ['WHOLE']
}

function localSurfaceKey(surfaces?: string[]): string {
  return normalizeLocalSurfaces(surfaces).slice().sort().join('|')
}

function upsertLocalCompletedCondition(
  conditions: OdontogramConditionRecord[],
  candidate: Omit<OdontogramConditionRecord, 'id' | 'surfaceKey'>,
  excludeConditionId?: string,
): { conditions: OdontogramConditionRecord[]; record: OdontogramConditionRecord; reused: boolean } {
  const targetKey = localSurfaceKey(candidate.surfaces)
  const existingIdx = conditions.findIndex(
    (c) =>
      c.id !== excludeConditionId &&
      c.toothNumber === candidate.toothNumber &&
      c.conditionCode === candidate.conditionCode &&
      c.clinicalState === 'COMPLETED' &&
      c.status === 'ACTIVE' &&
      localSurfaceKey(c.surfaces) === targetKey,
  )

  if (existingIdx >= 0) {
    const existing = conditions[existingIdx]
    const updated: OdontogramConditionRecord = {
      ...existing,
      surfaces: normalizeLocalSurfaces(candidate.surfaces),
      surfaceKey: targetKey,
      notes: candidate.notes || existing.notes,
      appointmentId: candidate.appointmentId || existing.appointmentId || null,
      diagnosedByName: candidate.diagnosedByName || existing.diagnosedByName,
      diagnosedAt: candidate.diagnosedAt,
      updatedAt: candidate.updatedAt || candidate.diagnosedAt,
    }
    const nextList = conditions
      .map((c, i) => {
        if (i === existingIdx) return updated
        if (excludeConditionId && c.id === excludeConditionId) {
          return { ...c, status: 'ARCHIVED' as const, updatedAt: candidate.updatedAt || candidate.diagnosedAt }
        }
        return c
      })
    return { conditions: nextList, record: updated, reused: true }
  }

  const created: OdontogramConditionRecord = {
    ...candidate,
    id: `cond-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    surfaces: normalizeLocalSurfaces(candidate.surfaces),
    surfaceKey: targetKey,
  }
  return { conditions: [created, ...conditions], record: created, reused: false }
}

// ─── Local Per-Patient In-Memory Store (for demo/offline & unit tests) ───────
const localOdontograms = new Map<string, PatientOdontogramData>()

export function resetLocalOdontograms(): void {
  localOdontograms.clear()
}

function getOrCreateLocalOdontogram(patientId: string): PatientOdontogramData {
  const key = patientId.toLowerCase()
  const existing = localOdontograms.get(key)
  if (existing) return existing
  const fresh: PatientOdontogramData = {
    id: null,
    patientId,
    dentitionType: 'PERMANENT',
    isEmpty: true,
    lastExaminedAt: null,
    treatingDoctorName: null,
    notes: null,
    createdAt: null,
    updatedAt: null,
    conditions: [],
    treatments: [],
    histories: [],
    periodontal: [],
  }
  localOdontograms.set(key, fresh)
  return fresh
}

function inferLocalConditionFromProcedure(procedureName: string): string | null {
  const p = (procedureName || '').toLowerCase()
  if (/extract|exodontia|wisdom tooth removal/.test(p)) return 'EXTRACTED'
  if (/implant/.test(p)) return 'IMPLANT'
  if (/root canal|rct|pulpectomy|endodontic/.test(p)) return 'RCT'
  if (/crown/.test(p)) return 'CROWN'
  if (/bridge/.test(p)) return 'BRIDGE'
  if (/sealant/.test(p)) return 'SEALANT'
  if (/temp.*fill|temporary/.test(p)) return 'TEMP_FILLING'
  if (/fill|restor|composite|amalgam|gic/.test(p)) return 'FILLING'
  return null
}

// ─── API + Local Fallback Operations ─────────────────────────────────────────

export async function fetchPatientOdontogram(patientId: string): Promise<PatientOdontogramData> {
  if (isAuthenticatedClinic()) {
    return apiClient.get<PatientOdontogramData>(`/patients/${encodeURIComponent(patientId)}/odontogram`)
  }
  const local = getOrCreateLocalOdontogram(patientId)
  return {
    ...local,
    conditions: [...local.conditions],
    treatments: [...local.treatments],
    histories: [...local.histories],
    periodontal: [...local.periodontal],
  }
}

export async function upsertPatientOdontogram(
  patientId: string,
  payload: { dentitionType?: DentitionType; notes?: string; markExamined?: boolean },
  doctorName = 'Attending Dentist',
): Promise<PatientOdontogramData> {
  if (isAuthenticatedClinic()) {
    return apiClient.post<PatientOdontogramData>(`/patients/${encodeURIComponent(patientId)}/odontogram`, payload)
  }
  const now = new Date().toISOString()
  const current = getOrCreateLocalOdontogram(patientId)
  const updated: PatientOdontogramData = {
    ...current,
    id: current.id || `odo-${Date.now()}`,
    dentitionType: payload.dentitionType || current.dentitionType,
    notes: payload.notes !== undefined ? payload.notes : current.notes,
    lastExaminedAt: payload.markExamined ? now : current.lastExaminedAt,
    treatingDoctorName: doctorName,
    createdAt: current.createdAt || now,
    updatedAt: now,
  }
  localOdontograms.set(patientId.toLowerCase(), updated)
  return updated
}

export async function addOdontogramCondition(
  patientId: string,
  payload: {
    toothNumber: number
    conditionCode: string
    surfaces: string[]
    clinicalState?: ClinicalState
    severity?: string
    notes?: string
    appointmentId?: string
  },
  doctorName = 'Attending Dentist',
): Promise<OdontogramConditionRecord> {
  if (isAuthenticatedClinic()) {
    return apiClient.post<OdontogramConditionRecord>(
      `/patients/${encodeURIComponent(patientId)}/odontogram/conditions`,
      payload,
    )
  }
  const now = new Date().toISOString()
  const current = getOrCreateLocalOdontogram(patientId)
  const def = getConditionDef(payload.conditionCode)
  const cleanSurfaces = normalizeLocalSurfaces(payload.surfaces)
  const conditionCode = def?.code || payload.conditionCode.toUpperCase()
  const conditionName = def?.name || payload.conditionCode
  const category = def?.category || 'Pathology'
  const colorHex = def?.colorHex || '#dc2626'
  const targetState = payload.clinicalState || 'EXISTING'

  let record: OdontogramConditionRecord
  let nextConditions: OdontogramConditionRecord[]
  let wasReused = false

  if (targetState === 'COMPLETED') {
    const res = upsertLocalCompletedCondition(current.conditions, {
      toothNumber: payload.toothNumber,
      toothType: getFdiToothType(payload.toothNumber),
      conditionCode,
      conditionName,
      category,
      surfaces: cleanSurfaces,
      clinicalState: 'COMPLETED',
      status: 'ACTIVE',
      severity: payload.severity || null,
      colorHex,
      notes: payload.notes?.trim() || null,
      appointmentId: payload.appointmentId || null,
      diagnosedByName: doctorName,
      diagnosedAt: now,
      createdAt: now,
      updatedAt: now,
    })
    record = res.record
    nextConditions = res.conditions
    wasReused = res.reused
  } else {
    record = {
      id: `cond-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      toothNumber: payload.toothNumber,
      toothType: getFdiToothType(payload.toothNumber),
      conditionCode,
      conditionName,
      category,
      surfaces: cleanSurfaces,
      surfaceKey: localSurfaceKey(cleanSurfaces),
      clinicalState: targetState,
      status: 'ACTIVE',
      severity: payload.severity || null,
      colorHex,
      notes: payload.notes?.trim() || null,
      appointmentId: payload.appointmentId || null,
      diagnosedByName: doctorName,
      diagnosedAt: now,
      createdAt: now,
      updatedAt: now,
    }
    nextConditions = [record, ...current.conditions]
  }
  const hist: OdontogramHistoryRecord = {
    id: `hist-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    toothNumber: payload.toothNumber,
    surfaces: record.surfaces,
    action: wasReused ? 'CONDITION_UPDATED' : 'CONDITION_ADDED',
    newValue: { conditionName: record.conditionName, surfaces: record.surfaces, clinicalState: record.clinicalState },
    appointmentId: payload.appointmentId || null,
    changedByName: doctorName,
    notes: record.notes,
    changedAt: now,
  }
  localOdontograms.set(patientId.toLowerCase(), {
    ...current,
    id: current.id || `odo-${Date.now()}`,
    isEmpty: false,
    lastExaminedAt: now,
    treatingDoctorName: doctorName,
    createdAt: current.createdAt || now,
    updatedAt: now,
    conditions: nextConditions,
    histories: [hist, ...current.histories],
  })
  return record
}

export async function updateOdontogramCondition(
  patientId: string,
  conditionId: string,
  payload: {
    surfaces?: string[]
    clinicalState?: ClinicalState
    status?: ConditionRecordStatus
    notes?: string
  },
  doctorName = 'Attending Dentist',
): Promise<OdontogramConditionRecord> {
  if (isAuthenticatedClinic()) {
    return apiClient.patch<OdontogramConditionRecord>(
      `/patients/${encodeURIComponent(patientId)}/odontogram/conditions/${encodeURIComponent(conditionId)}`,
      payload,
    )
  }
  const now = new Date().toISOString()
  const current = getOrCreateLocalOdontogram(patientId)
  const existing = current.conditions.find((c) => c.id === conditionId)
  if (!existing) throw new Error('Condition not found.')

  const nextSurfaces = payload.surfaces ? normalizeLocalSurfaces(payload.surfaces) : existing.surfaces
  const nextState = payload.clinicalState || existing.clinicalState
  const nextStatus = payload.status || existing.status
  let nextConditions: OdontogramConditionRecord[]
  let updatedRecord: OdontogramConditionRecord

  if (nextState === 'COMPLETED' && nextStatus === 'ACTIVE') {
    const dup = current.conditions.find(
      (c) =>
        c.id !== existing.id &&
        c.toothNumber === existing.toothNumber &&
        c.conditionCode === existing.conditionCode &&
        c.clinicalState === 'COMPLETED' &&
        c.status === 'ACTIVE' &&
        localSurfaceKey(c.surfaces) === localSurfaceKey(nextSurfaces),
    )
    if (dup) {
      const merged = upsertLocalCompletedCondition(
        current.conditions,
        {
          toothNumber: existing.toothNumber,
          toothType: existing.toothType,
          conditionCode: existing.conditionCode,
          conditionName: existing.conditionName,
          category: existing.category,
          surfaces: nextSurfaces,
          clinicalState: 'COMPLETED',
          status: 'ACTIVE',
          colorHex: existing.colorHex,
          notes: payload.notes !== undefined ? payload.notes : existing.notes,
          appointmentId: existing.appointmentId,
          diagnosedByName: doctorName,
          diagnosedAt: now,
          createdAt: dup.createdAt || now,
          updatedAt: now,
        },
        existing.id,
      )
      nextConditions = merged.conditions
      updatedRecord = merged.record
    } else {
      updatedRecord = {
        ...existing,
        surfaces: nextSurfaces,
        surfaceKey: localSurfaceKey(nextSurfaces),
        clinicalState: nextState,
        status: nextStatus,
        ...(payload.notes !== undefined ? { notes: payload.notes } : {}),
        updatedAt: now,
      }
      nextConditions = current.conditions.map((c) => (c.id === conditionId ? updatedRecord : c))
    }
  } else {
    updatedRecord = {
      ...existing,
      surfaces: nextSurfaces,
      surfaceKey: localSurfaceKey(nextSurfaces),
      clinicalState: nextState,
      status: nextStatus,
      ...(payload.notes !== undefined ? { notes: payload.notes } : {}),
      updatedAt: now,
    }
    nextConditions = current.conditions.map((c) => (c.id === conditionId ? updatedRecord : c))
  }
  const hist: OdontogramHistoryRecord = {
    id: `hist-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    toothNumber: (updatedRecord as OdontogramConditionRecord).toothNumber,
    surfaces: (updatedRecord as OdontogramConditionRecord).surfaces,
    action: payload.status === 'ARCHIVED' ? 'CONDITION_ARCHIVED' : 'CONDITION_UPDATED',
    newValue: payload,
    changedByName: doctorName,
    notes: payload.notes || null,
    changedAt: now,
  }
  localOdontograms.set(patientId.toLowerCase(), {
    ...current,
    updatedAt: now,
    conditions: nextConditions,
    histories: [hist, ...current.histories],
  })
  return updatedRecord
}

export async function addOdontogramTreatment(
  patientId: string,
  payload: {
    toothNumber: number
    surfaces: string[]
    procedureName: string
    procedureCode?: string
    category?: string
    priority?: 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT'
    estimatedCost?: number
    plannedDate?: string
    treatmentPlanId?: string
    appointmentId?: string
    notes?: string
  },
  doctorName = 'Attending Dentist',
): Promise<OdontogramTreatmentRecord> {
  if (isAuthenticatedClinic()) {
    return apiClient.post<OdontogramTreatmentRecord>(
      `/patients/${encodeURIComponent(patientId)}/odontogram/treatments`,
      payload,
    )
  }
  const now = new Date().toISOString()
  const current = getOrCreateLocalOdontogram(patientId)
  const record: OdontogramTreatmentRecord = {
    id: `trt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    toothNumber: payload.toothNumber,
    surfaces: payload.surfaces.length > 0 ? payload.surfaces : ['WHOLE'],
    treatmentPlanId: payload.treatmentPlanId || null,
    appointmentId: payload.appointmentId || null,
    invoiceId: null,
    procedureCode: payload.procedureCode || null,
    procedureName: payload.procedureName.trim(),
    category: payload.category || null,
    priority: payload.priority || 'MEDIUM',
    estimatedCost: payload.estimatedCost ?? 0,
    treatmentStatus: 'PLANNED',
    plannedDate: payload.plannedDate || null,
    completedDate: null,
    performedByName: null,
    notes: payload.notes?.trim() || null,
    createdAt: now,
    updatedAt: now,
  }
  const hist: OdontogramHistoryRecord = {
    id: `hist-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    toothNumber: payload.toothNumber,
    surfaces: record.surfaces,
    action: 'TREATMENT_PLANNED',
    newValue: { procedureName: record.procedureName, estimatedCost: record.estimatedCost },
    appointmentId: payload.appointmentId || null,
    treatmentId: record.id,
    changedByName: doctorName,
    notes: record.notes,
    changedAt: now,
  }
  localOdontograms.set(patientId.toLowerCase(), {
    ...current,
    id: current.id || `odo-${Date.now()}`,
    isEmpty: false,
    createdAt: current.createdAt || now,
    updatedAt: now,
    treatments: [record, ...current.treatments],
    histories: [hist, ...current.histories],
  })
  return record
}

export async function updateOdontogramTreatment(
  patientId: string,
  treatmentId: string,
  payload: {
    treatmentStatus?: TreatmentWorkflowStatus
    invoiceId?: string
    notes?: string
    resultingConditionCode?: string
    appointmentId?: string
  },
  doctorName = 'Attending Dentist',
): Promise<OdontogramTreatmentRecord> {
  if (isAuthenticatedClinic()) {
    return apiClient.patch<OdontogramTreatmentRecord>(
      `/patients/${encodeURIComponent(patientId)}/odontogram/treatments/${encodeURIComponent(treatmentId)}`,
      payload,
    )
  }
  const now = new Date().toISOString()
  const current = getOrCreateLocalOdontogram(patientId)
  const existing = current.treatments.find((t) => t.id === treatmentId)
  if (!existing) throw new Error('Treatment not found.')
  if (payload.invoiceId && existing.invoiceId && existing.invoiceId !== payload.invoiceId) {
    throw new Error('This completed procedure is already linked to an invoice.')
  }
  if (existing.treatmentStatus === 'COMPLETED' && payload.treatmentStatus === 'CANCELLED') {
    throw new Error('Completed treatment history cannot be silently cancelled.')
  }

  const nextStatus = payload.treatmentStatus || existing.treatmentStatus
  const isCompleting = existing.treatmentStatus !== 'COMPLETED' && nextStatus === 'COMPLETED'
  const updated: OdontogramTreatmentRecord = {
    ...existing,
    treatmentStatus: nextStatus,
    ...(payload.invoiceId ? { invoiceId: payload.invoiceId } : {}),
    ...(payload.notes !== undefined ? { notes: payload.notes } : {}),
    ...(isCompleting ? { completedDate: now, performedByName: doctorName } : {}),
    updatedAt: now,
  }

  let nextConditions = [...current.conditions]
  if (isCompleting) {
    const code = payload.resultingConditionCode || inferLocalConditionFromProcedure(existing.procedureName)
    if (code) {
      const def = getConditionDef(code)
      const deduped = upsertLocalCompletedCondition(nextConditions, {
        toothNumber: existing.toothNumber,
        toothType: getFdiToothType(existing.toothNumber),
        conditionCode: def?.code || code,
        conditionName: def?.name || existing.procedureName,
        category: def?.category || 'Restorative',
        surfaces: existing.surfaces,
        clinicalState: 'COMPLETED',
        status: 'ACTIVE',
        colorHex: def?.colorHex || '#2563eb',
        notes: `Completed: ${existing.procedureName}`,
        appointmentId: payload.appointmentId || existing.appointmentId || null,
        diagnosedByName: doctorName,
        diagnosedAt: now,
        createdAt: now,
        updatedAt: now,
      })
      nextConditions = deduped.conditions
    }
  }

  const hist: OdontogramHistoryRecord = {
    id: `hist-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    toothNumber: existing.toothNumber,
    surfaces: existing.surfaces,
    action: isCompleting ? 'TREATMENT_COMPLETED' : payload.invoiceId ? 'TREATMENT_BILLED' : 'TREATMENT_UPDATED',
    previousValue: { treatmentStatus: existing.treatmentStatus },
    newValue: { treatmentStatus: updated.treatmentStatus, invoiceId: updated.invoiceId },
    treatmentId: updated.id,
    changedByName: doctorName,
    notes: updated.notes,
    changedAt: now,
  }

  localOdontograms.set(patientId.toLowerCase(), {
    ...current,
    updatedAt: now,
    conditions: nextConditions,
    treatments: current.treatments.map((t) => (t.id === treatmentId ? updated : t)),
    histories: [hist, ...current.histories],
  })
  return updated
}

export async function savePeriodontalEntry(
  patientId: string,
  payload: {
    toothNumber: number
    pocketDepths?: Record<string, number>
    gingivalMargins?: Record<string, number>
    cal?: Record<string, number>
    bleedingOnProbing?: boolean
    recession?: number
    mobility?: number
    furcation?: number
    plaque?: boolean
    calculus?: boolean
    notes?: string
  },
  doctorName = 'Attending Dentist',
): Promise<PeriodontalEntryRecord> {
  validatePeriodontalPayload(payload)
  if (isAuthenticatedClinic()) {
    return apiClient.post<PeriodontalEntryRecord>(
      `/patients/${encodeURIComponent(patientId)}/odontogram/periodontal`,
      payload,
    )
  }
  const now = new Date().toISOString()
  const current = getOrCreateLocalOdontogram(patientId)
  const entry: PeriodontalEntryRecord = {
    id: `perio-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    toothNumber: payload.toothNumber,
    pocketDepths: payload.pocketDepths || null,
    gingivalMargins: payload.gingivalMargins || null,
    cal: payload.cal || null,
    bleedingOnProbing: Boolean(payload.bleedingOnProbing),
    recession: payload.recession ?? null,
    mobility: payload.mobility ?? null,
    furcation: payload.furcation ?? null,
    plaque: Boolean(payload.plaque),
    calculus: Boolean(payload.calculus),
    notes: payload.notes?.trim() || null,
    recordedByName: doctorName,
    recordedAt: now,
  }
  localOdontograms.set(patientId.toLowerCase(), {
    ...current,
    id: current.id || `odo-${Date.now()}`,
    updatedAt: now,
    periodontal: [entry, ...current.periodontal],
  })
  return entry
}

// ─── Historical Comparison Helpers ───────────────────────────────────────────

export function compareOdontogramByDate(
  odontogram: PatientOdontogramData,
  baselineDateIso: string,
) {
  const cutoff = new Date(baselineDateIso).getTime()
  const previousConditions = odontogram.conditions.filter(
    (c) => new Date(c.diagnosedAt).getTime() <= cutoff,
  )
  const newlyRecordedConditions = odontogram.conditions.filter(
    (c) => new Date(c.diagnosedAt).getTime() > cutoff,
  )
  const completedSince = odontogram.treatments.filter(
    (t) => t.treatmentStatus === 'COMPLETED' && t.completedDate && new Date(t.completedDate).getTime() > cutoff,
  )
  return {
    previousConditions,
    newlyRecordedConditions,
    completedSince,
  }
}

// ─── PDF Export ──────────────────────────────────────────────────────────────

export function exportOdontogramPdf(
  odontogram: PatientOdontogramData,
  patient: { id: string; firstName: string; lastName: string; age?: string | number },
  clinicName = 'DocMatrix Dental Clinic',
) {
  const doc = new jsPDF({ unit: 'pt', format: 'a4' })
  const margin = 42
  let y = 46

  const ensureSpace = (needed = 30) => {
    if (y + needed > 780) {
      doc.addPage()
      y = 46
    }
  }

  doc.setFont('helvetica', 'bold')
  doc.setFontSize(15)
  doc.text(clinicName, margin, y)
  y += 18
  doc.setFontSize(12)
  doc.text('Patient Dental Chart (Odontogram) Report', margin, y)
  y += 16

  doc.setFont('helvetica', 'normal')
  doc.setFontSize(9.5)
  doc.text(
    `Patient: ${patient.firstName} ${patient.lastName}   |   ID: ${patient.id}   |   Age: ${patient.age ?? '—'}   |   Dentition: ${odontogram.dentitionType}`,
    margin,
    y,
  )
  y += 14
  doc.text(
    `Last Examined: ${odontogram.lastExaminedAt ? new Date(odontogram.lastExaminedAt).toLocaleString() : '—'}   |   Dentist: ${odontogram.treatingDoctorName || '—'}`,
    margin,
    y,
  )
  y += 20

  doc.setFont('helvetica', 'bold')
  doc.setFontSize(11)
  doc.text('Recorded Tooth Conditions', margin, y)
  y += 14
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(9.5)

  const activeConditions = odontogram.conditions.filter((c) => c.status !== 'ARCHIVED')
  if (activeConditions.length === 0) {
    doc.text('No dental conditions recorded yet.', margin, y)
    y += 16
  } else {
    for (const c of activeConditions) {
      ensureSpace(16)
      doc.text(
        `Tooth #${c.toothNumber} (${c.surfaces.join(', ')}) — ${c.conditionName} [${c.clinicalState}]${c.notes ? ` · ${c.notes}` : ''}`,
        margin,
        y,
      )
      y += 14
    }
  }

  y += 10
  ensureSpace(26)
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(11)
  doc.text('Planned & Completed Treatments', margin, y)
  y += 14
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(9.5)

  if (odontogram.treatments.length === 0) {
    doc.text('No tooth-specific treatments recorded.', margin, y)
  } else {
    for (const t of odontogram.treatments) {
      ensureSpace(16)
      doc.text(
        `Tooth #${t.toothNumber} (${t.surfaces.join(', ')}) — ${t.procedureName} [${t.treatmentStatus}] · Est: INR ${t.estimatedCost}`,
        margin,
        y,
      )
      y += 14
    }
  }

  doc.save(`Odontogram_${patient.id}.pdf`)
}
