import { browserLocalStorage, browserSessionStorage } from '@/services/browserStorage';
import { reportPersistenceFailure, getClinicMutationVersion } from './clinicStore'
import { canClinic, getPermissionUser } from './permissions'
import { useSyncExternalStore } from 'react'
import { loadFromStorage, saveToStorage } from './storageService'
import { apiClient, getStoredToken } from './apiClient'

export type SuggestionMode = 'standard' | 'doctor-specific' | 'manual'

export type InventoryCategory =
  | 'Endodontics'
  | 'Surgical'
  | 'Restorative'
  | 'Preventive'
  | 'PPE & General'
  | 'Anesthetics'
  | 'Prosthodontics'
  | 'Orthodontics'

export interface InventoryBatch {
  batchNumber: string
  expiryDate: string // YYYY-MM-DD
  quantity: number
  location?: string
}

export interface InventoryStockItem {
  id: string
  sku: string
  name: string
  category: InventoryCategory
  unit: string // 'pairs' | 'cones' | 'ml' | 'set' | 'pieces' | 'cartridges' | 'cups' | 'kits' | 'syringes' | 'grams' | 'sheets' | 'vials' | 'packs'
  totalStock: number
  stockMismatch?: boolean
  reorderLevel: number
  costPerUnit: number
  activeBatches: InventoryBatch[]
}

export interface TemplateMaterialItem {
  itemId: string
  name: string
  suggestedQty: number
  unit: string
  category?: string
  isMandatory?: boolean
  notes?: string
}

export interface TreatmentMaterialTemplate {
  procedureId: string
  procedureName: string
  category: string
  description: string
  materials: TemplateMaterialItem[]
  lastUpdated: string
  approvedBy: string
}

export interface DoctorHistoricalConsumption {
  id: string
  doctorId: string
  doctorName: string
  procedureId: string
  itemId: string
  confirmedQty: number
  wastageQty: number
  timestamp: string
}

export interface DoctorAdaptivePreference {
  doctorId: string
  doctorName: string
  procedureId: string
  itemId: string
  suggestedQty: number
  confidence: number // percentage e.g. 92
  sampleSize: number // number of past confirmed treatments
  standardQty: number
  historicalAverage: number
  clinicalNotes?: string
}

export interface BatchDeductionAllocation {
  batchId?: string
  batchNumber: string
  expiryDate: string
  deductedQty: number
  confirmedQty: number
  wastageQty: number
  previousBatchQty: number
  newBatchQty: number
  expiredBatchOverride?: boolean
}

export interface ConfirmedMaterialDeduction {
  _syncPromise?: Promise<void>
  id: string
  treatmentId?: string
  appointmentId?: string
  patientId: string
  patientName: string
  doctorId: string
  doctorName: string
  procedureName: string
  procedureId: string
  modeUsed: SuggestionMode
  timestamp: string
  materials: {
    itemId: string
    name: string
    unit: string
    suggestedQty: number
    confirmedQty: number
    wastageQty: number
    batchNumber: string
    deductedTotal: number
    batchDeductions?: BatchDeductionAllocation[]
  }[]
  batchDeductions?: Array<BatchDeductionAllocation & { itemId: string; name?: string; unit?: string }>
  notes?: string
  confirmedBy: string
}

export type StockMovementType = 'OPENING' | 'RECEIPT' | 'ADJUSTMENT' | 'BATCH_EDIT' | 'DEDUCTION'

export interface StockMovementRecord {
  id: string
  clinicId?: string | null
  itemId: string
  itemSku: string
  itemName: string
  unit: string
  batchId?: string | null
  batchNumber: string
  movementType: StockMovementType
  previousQty: number
  quantityDelta: number
  newQty: number
  itemPreviousQty?: number | null
  itemNewQty?: number | null
  reason: string
  actorId?: string | null
  actorName: string
  actorRole?: string | null
  referenceId?: string | null
  referenceType?: string | null
  metadata?: Record<string, any> | null
  createdAt: string
}

export interface AdaptiveInventoryState {
  suggestionMode: SuggestionMode
  items: InventoryStockItem[]
  templates: TreatmentMaterialTemplate[]
  doctorPreferences: DoctorAdaptivePreference[]
  consumptionHistory: DoctorHistoricalConsumption[]
  deductionAuditLog: ConfirmedMaterialDeduction[]
  stockMovements: StockMovementRecord[]
  syncError?: string | null
}

export const getInventoryClinicId = (): string | null => {
  try {
    const raw =
      (typeof browserSessionStorage !== 'undefined' && browserSessionStorage.getItem('docmatrix_auth_user')) ||
      (typeof browserLocalStorage !== 'undefined' && browserLocalStorage.getItem('docmatrix_auth_user'))
    if (raw) {
      return JSON.parse(raw)?.clinicId || null
    }
  } catch {}
  return null
}

export const getInventoryStorageKey = (clinicId?: string): string => {
  const cid = clinicId || getInventoryClinicId()
  if (cid) {
    return `docmatrix_inventory_${cid}`
  }
  return 'docmatrix_v3_live_inventory'
}

// Clear legacy mock browserLocalStorage keys if present
if (typeof window !== 'undefined') {
  try {
    browserLocalStorage.removeItem('docmatrix_v2_adaptive_inventory')
  } catch {}
}

// 1. Initial inventory items: Clean slate (0 hardcoded items)
export const INITIAL_INVENTORY_ITEMS: InventoryStockItem[] = []


// 2. Standard Clinical Dental Procedure Templates
export const INITIAL_TREATMENT_TEMPLATES: TreatmentMaterialTemplate[] = [
  {
    procedureId: 'trt-root-canal',
    procedureName: 'Root Canal Treatment',
    category: 'Endodontics',
    description: 'Biomechanical preparation, irrigation, and obturation of root canal spaces.',
    lastUpdated: '2026-10-15',
    approvedBy: 'Clinical Board / Endodontic Lead',
    materials: [
      { itemId: 'mat-gloves', name: 'Dental gloves', suggestedQty: 2, unit: 'pairs', isMandatory: true },
      { itemId: 'mat-guttapercha', name: 'Gutta-percha', suggestedQty: 3, unit: 'cones', isMandatory: true },
      { itemId: 'mat-irrigation', name: 'Irrigation solution', suggestedQty: 5, unit: 'ml', isMandatory: true },
      { itemId: 'mat-files', name: 'Dental files', suggestedQty: 1, unit: 'set', isMandatory: true },
      { itemId: 'mat-cotton', name: 'Cotton pellets', suggestedQty: 5, unit: 'pieces', isMandatory: false }
    ]
  },
  {
    procedureId: 'trt-extraction',
    procedureName: 'Tooth Extraction (Simple / Surgical)',
    category: 'Oral Surgery',
    description: 'Exodontia procedure with local anesthesia, elevation, and socket hemostasis.',
    lastUpdated: '2026-10-10',
    approvedBy: 'Chief Dental Officer',
    materials: [
      { itemId: 'mat-gloves', name: 'Dental gloves', suggestedQty: 2, unit: 'pairs', isMandatory: true },
      { itemId: 'mat-anesthetic', name: 'Dental Anesthetic', suggestedQty: 2, unit: 'cartridges', isMandatory: true },
      { itemId: 'mat-needles', name: 'Dental Disposable Needles', suggestedQty: 1, unit: 'pieces', isMandatory: true },
      { itemId: 'mat-gauze', name: 'Surgical Gauze Sponges', suggestedQty: 4, unit: 'pieces', isMandatory: true },
      { itemId: 'mat-cotton', name: 'Cotton Pellets', suggestedQty: 4, unit: 'pieces', isMandatory: false }
    ]
  },
  {
    procedureId: 'trt-scaling',
    procedureName: 'Ultrasonic Scaling & Polishing',
    category: 'Preventive',
    description: 'Supragingival & subgingival calculus debridement and paste polishing.',
    lastUpdated: '2026-09-28',
    approvedBy: 'Periodontal Care Board',
    materials: [
      { itemId: 'mat-gloves', name: 'Dental gloves', suggestedQty: 2, unit: 'pairs', isMandatory: true },
      { itemId: 'mat-prophy', name: 'Prophy Paste & Cup', suggestedQty: 1, unit: 'cups', isMandatory: true },
      { itemId: 'mat-prophy-brush', name: 'Disposable Prophy Polishing Brushes', suggestedQty: 1, unit: 'pieces', isMandatory: true },
      { itemId: 'mat-suction', name: 'Disposable Saliva Ejector Tips', suggestedQty: 1, unit: 'pieces', isMandatory: true },
      { itemId: 'mat-cotton-rolls', name: 'Dental Absorbent Cotton Rolls', suggestedQty: 4, unit: 'pieces', isMandatory: false }
    ]
  },
  {
    procedureId: 'trt-filling',
    procedureName: 'Composite Dental Restoration (Filling)',
    category: 'Restorative',
    description: 'Caries excavation, selective etch, bonding, composite placement and finishing.',
    lastUpdated: '2026-10-02',
    approvedBy: 'Restorative Lead',
    materials: [
      { itemId: 'mat-gloves', name: 'Dental gloves', suggestedQty: 2, unit: 'pairs', isMandatory: true },
      { itemId: 'mat-composite', name: 'Composite Resin', suggestedQty: 1, unit: 'cartridges', isMandatory: true },
      { itemId: 'mat-etchant', name: 'Dental Etchant Gel', suggestedQty: 1, unit: 'ml', isMandatory: true },
      { itemId: 'mat-bonding', name: 'Dental Bonding Adhesive', suggestedQty: 1, unit: 'ml', isMandatory: true },
      { itemId: 'mat-matrix', name: 'Sectional Matrix Bands & Wedges', suggestedQty: 1, unit: 'pieces', isMandatory: true }
    ]
  },
  {
    procedureId: 'trt-crown',
    procedureName: 'Crown & Bridge Preparation & Impression',
    category: 'Prosthodontics',
    description: 'Tooth abutment reduction, gingival retraction, PVS dual-phase impression and temporary crown.',
    lastUpdated: '2026-10-08',
    approvedBy: 'Prosthodontics Lead',
    materials: [
      { itemId: 'mat-gloves', name: 'Dental gloves', suggestedQty: 2, unit: 'pairs', isMandatory: true },
      { itemId: 'mat-anesthetic', name: 'Dental Anesthetic', suggestedQty: 2, unit: 'cartridges', isMandatory: true },
      { itemId: 'mat-retraction', name: 'Gingival Retraction Cord', suggestedQty: 1, unit: 'vials', isMandatory: true },
      { itemId: 'mat-pvs-putty', name: 'Addition Silicone (PVS Putty)', suggestedQty: 1, unit: 'kits', isMandatory: true },
      { itemId: 'mat-pvs-light', name: 'PVS Light Body', suggestedQty: 1, unit: 'cartridges', isMandatory: true }
    ]
  },
  {
    procedureId: 'trt-ortho',
    procedureName: 'Orthodontic Bracket Bonding & Wire Adjustment',
    category: 'Orthodontics',
    description: 'Direct bonding of orthodontic brackets and archwire insertion with elastomeric ligatures.',
    lastUpdated: '2026-09-15',
    approvedBy: 'Orthodontic Specialist',
    materials: [
      { itemId: 'mat-gloves', name: 'Dental gloves', suggestedQty: 2, unit: 'pairs', isMandatory: true },
      { itemId: 'mat-etchant', name: 'Dental Etchant Gel', suggestedQty: 1, unit: 'ml', isMandatory: true },
      { itemId: 'mat-bracket-glue', name: 'Orthodontic Bracket Adhesive', suggestedQty: 1, unit: 'syringes', isMandatory: true },
      { itemId: 'mat-ortho-wire', name: 'NiTi Superelastic Archwires', suggestedQty: 1, unit: 'packs', isMandatory: true },
      { itemId: 'mat-ortho-ties', name: 'Orthodontic Ligature Ties', suggestedQty: 2, unit: 'packs', isMandatory: true }
    ]
  }
]

// 3. Initial Doctor Adaptive Preferences
export const INITIAL_DOCTOR_PREFERENCES: DoctorAdaptivePreference[] = []

// 4. Initial Deduction Audit Records (Clinical Treatment Movement Records): Clean slate for clinics
export const INITIAL_DEDUCTION_AUDIT: ConfirmedMaterialDeduction[] = []

const loadInitialInventoryState = (): AdaptiveInventoryState => {
  const key = getInventoryStorageKey()
  const loaded = loadFromStorage<AdaptiveInventoryState>(key, {
    suggestionMode: 'standard',
    items: INITIAL_INVENTORY_ITEMS,
    templates: INITIAL_TREATMENT_TEMPLATES,
    doctorPreferences: INITIAL_DOCTOR_PREFERENCES,
    consumptionHistory: [],
    deductionAuditLog: INITIAL_DEDUCTION_AUDIT,
    stockMovements: []
  })

  return {
    suggestionMode: loaded?.suggestionMode || 'standard',
    items: Array.isArray(loaded?.items) ? loaded.items : [],
    templates: Array.isArray(loaded?.templates) && loaded.templates.length > 0 ? loaded.templates : INITIAL_TREATMENT_TEMPLATES,
    doctorPreferences: Array.isArray(loaded?.doctorPreferences) ? loaded.doctorPreferences : [],
    consumptionHistory: Array.isArray(loaded?.consumptionHistory) ? loaded.consumptionHistory : [],
    deductionAuditLog: Array.isArray(loaded?.deductionAuditLog) ? loaded.deductionAuditLog : [],
    stockMovements: Array.isArray(loaded?.stockMovements) ? loaded.stockMovements : []
  }
}

// In-memory state with browserLocalStorage sync
let state: AdaptiveInventoryState = loadInitialInventoryState()

const listeners = new Set<() => void>()

function emitChange() {
  if (getStoredToken() && getPermissionUser() && !canClinic(getPermissionUser(), 'inventory.read')) {
    state = { suggestionMode: 'standard', items: [], templates: [], doctorPreferences: [], consumptionHistory: [], deductionAuditLog: [], stockMovements: [] }
  }
  saveToStorage(getInventoryStorageKey(), state)
  listeners.forEach((listener) => listener())
}

/**
 * Initialize or switch clinic inventory session.
 */
export function initInventorySession(clinicId?: string) {
  const key = getInventoryStorageKey(clinicId)
  const loaded = loadFromStorage<AdaptiveInventoryState>(key, {
    suggestionMode: 'standard',
    items: INITIAL_INVENTORY_ITEMS,
    templates: INITIAL_TREATMENT_TEMPLATES,
    doctorPreferences: INITIAL_DOCTOR_PREFERENCES,
    consumptionHistory: [],
    deductionAuditLog: [],
    stockMovements: []
  })

  state = {
    suggestionMode: loaded?.suggestionMode || 'standard',
    items: Array.isArray(loaded?.items) ? loaded.items : [],
    templates: Array.isArray(loaded?.templates) && loaded.templates.length > 0 ? loaded.templates : INITIAL_TREATMENT_TEMPLATES,
    doctorPreferences: Array.isArray(loaded?.doctorPreferences) ? loaded.doctorPreferences : [],
    consumptionHistory: Array.isArray(loaded?.consumptionHistory) ? loaded.consumptionHistory : [],
    deductionAuditLog: Array.isArray(loaded?.deductionAuditLog) ? loaded.deductionAuditLog : [],
    stockMovements: Array.isArray(loaded?.stockMovements) ? loaded.stockMovements : []
  }
  emitChange()
}

/**
 * Clear clinic inventory store on logout or account switch.
 */
export function clearInventoryStore() {
  const key = getInventoryStorageKey()
  try {
    browserLocalStorage.removeItem(key)
    browserLocalStorage.removeItem('docmatrix_v3_live_inventory')
  } catch {}
  state = {
    suggestionMode: 'standard',
    items: [],
    templates: INITIAL_TREATMENT_TEMPLATES,
    doctorPreferences: [],
    consumptionHistory: [],
    deductionAuditLog: [],
    stockMovements: []
  }
  emitChange()
}

export function subscribeToAdaptiveInventory(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getAdaptiveInventorySnapshot(): AdaptiveInventoryState {
  return state
}

export function useAdaptiveInventory(): AdaptiveInventoryState {
  return useSyncExternalStore(subscribeToAdaptiveInventory, getAdaptiveInventorySnapshot, getAdaptiveInventorySnapshot)
}

/**
 * Synchronize inventory items & movements with backend database
 */
export async function syncInventoryWithBackend() {
  const contextVersion = getClinicMutationVersion();
  if (!canClinic(getPermissionUser(), 'inventory.read')) return
  if (!getStoredToken()) return
  try {
    const backendItems = await apiClient.get<InventoryStockItem[]>('/inventory/items')
    if (contextVersion !== getClinicMutationVersion()) return;
    if (Array.isArray(backendItems)) {
      state = {
        ...state,
        items: backendItems,
        syncError: null,
      }
      emitChange()
    }
  } catch (err: any) {
    if (contextVersion === getClinicMutationVersion()) {
      state = {
        ...state,
        syncError: err?.message || 'Unable to load inventory items from server.',
      }
      emitChange()
    }
  }

  try {
    if (!getStoredToken()) return
    const [backendAudits, backendStockMovements] = await Promise.all([
      apiClient.get<ConfirmedMaterialDeduction[]>('/inventory/movements'),
      apiClient.get<StockMovementRecord[]>('/inventory/stock-movements').catch(() => null),
    ])
    if (contextVersion !== getClinicMutationVersion()) return;
    state = {
      ...state,
      ...(Array.isArray(backendAudits) ? { deductionAuditLog: backendAudits } : {}),
      ...(Array.isArray(backendStockMovements) ? { stockMovements: backendStockMovements } : {}),
    }
    emitChange()
  } catch (err: any) {
    if (contextVersion === getClinicMutationVersion() && !state.syncError) {
      state = {
        ...state,
        syncError: err?.message || 'Unable to load inventory movement logs.',
      }
      emitChange()
    }
  }
}

function getStoredActorIdentity(): { id?: string; fullName?: string; name?: string; email?: string; role?: string } | null {
  try {
    const raw =
      (typeof browserSessionStorage !== 'undefined' && browserSessionStorage.getItem('docmatrix_auth_user')) ||
      (typeof browserLocalStorage !== 'undefined' && browserLocalStorage.getItem('docmatrix_auth_user'))
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}

function buildLocalStockMovement(input: {
  itemId: string
  itemSku: string
  itemName: string
  unit: string
  batchNumber: string
  movementType: StockMovementType
  previousQty: number
  quantityDelta: number
  newQty: number
  itemPreviousQty?: number | null
  itemNewQty?: number | null
  reason: string
  actorName?: string
  referenceId?: string | null
  referenceType?: string | null
  metadata?: Record<string, any> | null
}): StockMovementRecord {
  const user = getPermissionUser()
  const actorIdentity = getStoredActorIdentity()
  return {
    id: 'mov-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6),
    itemId: input.itemId,
    itemSku: input.itemSku,
    itemName: input.itemName,
    unit: input.unit,
    batchNumber: input.batchNumber,
    movementType: input.movementType,
    previousQty: input.previousQty,
    quantityDelta: input.quantityDelta,
    newQty: input.newQty,
    itemPreviousQty: input.itemPreviousQty ?? null,
    itemNewQty: input.itemNewQty ?? null,
    reason: input.reason.trim(),
    actorId: actorIdentity?.id ?? null,
    actorName:
      input.actorName?.trim() ||
      actorIdentity?.fullName ||
      actorIdentity?.name ||
      actorIdentity?.email ||
      'Clinic Staff',
    actorRole: user?.role ?? actorIdentity?.role ?? null,
    referenceId: input.referenceId ?? null,
    referenceType: input.referenceType ?? null,
    metadata: input.metadata ?? null,
    createdAt: new Date().toISOString()
  }
}

// Initial background sync with backend on boot
if (typeof window !== 'undefined') {
  setTimeout(() => {
    syncInventoryWithBackend()
  }, 100)
}

/**
 * Configure global suggestion mode: 'standard' | 'doctor-specific' | 'manual'
 */
export function setSuggestionMode(mode: SuggestionMode) {
  state = {
    ...state,
    suggestionMode: mode
  }
  emitChange()
}

export function getTodayLocalIsoDate(): string {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
}

export function normalizeInventorySku(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim().replace(/\s+/g, '').toUpperCase() : ''
}

function matchesItemIdentifier(item: InventoryStockItem, identifier: string): boolean {
  if (!identifier) return false
  if (item.id === identifier || item.sku === identifier) return true
  const normalizedTarget = normalizeInventorySku(identifier)
  return Boolean(normalizedTarget && normalizeInventorySku(item.sku) === normalizedTarget)
}

export function isBatchExpired(
  expiryDate?: string | null,
  referenceDate: string = getTodayLocalIsoDate()
): boolean {
  const raw = typeof expiryDate === 'string' ? expiryDate.trim().slice(0, 10) : ''
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return true
  const parsed = new Date(`${raw}T00:00:00.000Z`)
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== raw) return true
  return raw < referenceDate
}

export function getDefaultSelectableBatch(item?: InventoryStockItem | null): InventoryBatch | null {
  if (!item || item.activeBatches.length === 0) return null
  const sorted = [...item.activeBatches].sort((a, b) => a.expiryDate.localeCompare(b.expiryDate))
  return (
    sorted.find((b) => b.quantity > 0 && !isBatchExpired(b.expiryDate)) ||
    sorted.find((b) => !isBatchExpired(b.expiryDate)) ||
    sorted.find((b) => b.quantity > 0) ||
    sorted[0]
  )
}

/**
 * Get suggestions for a specific doctor & procedure based on chosen or active mode.
 */
export function calculateProcedureSuggestions(
  procedureId: string,
  doctorId?: string,
  overrideMode?: SuggestionMode
): {
  modeUsed: SuggestionMode
  materials: {
    itemId: string
    name: string
    unit: string
    suggestedQty: number
    standardQty: number
    isAdaptiveOverride: boolean
    confidence?: number
    sampleSize?: number
    notes?: string
    availableStock: number
    suggestedBatch: InventoryBatch | null
  }[]
} {
  const mode = overrideMode || state.suggestionMode
  const template = state.templates.find((t) => t.procedureId === procedureId) || state.templates[0]

  if (mode === 'manual' || !template) {
    return {
      modeUsed: 'manual',
      materials: []
    }
  }

  const materials = template.materials.map((tmplItem) => {
    const stockItem = state.items.find((i) => i.id === tmplItem.itemId || i.name.toLowerCase() === tmplItem.name.toLowerCase())
    const availableStock = stockItem ? stockItem.totalStock : 0
    const suggestedBatch = getDefaultSelectableBatch(stockItem)

    let suggestedQty = tmplItem.suggestedQty
    let isAdaptiveOverride = false
    let confidence: number | undefined
    let sampleSize: number | undefined
    let notes: string | undefined

    if (mode === 'doctor-specific' && doctorId) {
      const pref = state.doctorPreferences.find(
        (p) => p.doctorId === doctorId && p.procedureId === procedureId && (p.itemId === tmplItem.itemId || p.itemId === stockItem?.id)
      )
      if (pref) {
        suggestedQty = pref.suggestedQty
        isAdaptiveOverride = pref.suggestedQty !== tmplItem.suggestedQty
        confidence = pref.confidence
        sampleSize = pref.sampleSize
        notes = pref.clinicalNotes
      }
    }

    return {
      itemId: stockItem?.id || tmplItem.itemId,
      name: stockItem?.name || tmplItem.name,
      unit: stockItem?.unit || tmplItem.unit,
      suggestedQty,
      standardQty: tmplItem.suggestedQty,
      isAdaptiveOverride,
      confidence,
      sampleSize,
      notes,
      availableStock,
      suggestedBatch
    }
  })

  return {
    modeUsed: mode,
    materials
  }
}

function parseBatchExpiryTimestamp(expiryDate?: string | null): number {
  const raw = typeof expiryDate === 'string' ? expiryDate.trim().slice(0, 10) : ''
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return Number.MAX_SAFE_INTEGER
  const parsed = Date.parse(`${raw}T00:00:00.000Z`)
  return Number.isNaN(parsed) ? Number.MAX_SAFE_INTEGER : parsed
}

export interface FefoBatchPlanResult {
  steps: Array<{
    batch: InventoryBatch
    deductQty: number
    previousQty: number
    newQty: number
    isExpired: boolean
  }>
  remainingShortfall: number
  usableStockAvailable: number
  expiredSkippedQty: number
  requestedBatchExpired: boolean
  usesExpiredBatch: boolean
}

/**
 * Pure FEFO multi-batch planner matching backend deduction semantics:
 * 1) requested batch first -> 2) remaining unexpired batches ordered earliest-expiry first ->
 * 3) expired batches only when allowExpiredOverride is explicitly enabled.
 */
export function planFefoBatchDeduction(
  batches: InventoryBatch[],
  requestedBatchNumber: string,
  totalToDeduct: number,
  options?: { allowExpiredOverride?: boolean; referenceDate?: string },
): FefoBatchPlanResult {
  const refDate = options?.referenceDate || getTodayLocalIsoDate()
  const allowExpiredOverride = Boolean(options?.allowExpiredOverride)
  const targetIdx = batches.findIndex((b) => b.batchNumber === requestedBatchNumber)
  const targetBatch = targetIdx >= 0 ? batches[targetIdx] : undefined
  const requestedBatchExpired = Boolean(targetBatch && isBatchExpired(targetBatch.expiryDate, refDate))

  const otherBatches = batches.filter((_, idx) => idx !== targetIdx && batches[idx].quantity > 0)
  const unexpiredOthers = otherBatches
    .filter((b) => !isBatchExpired(b.expiryDate, refDate))
    .sort((a, b) => {
      const diff = parseBatchExpiryTimestamp(a.expiryDate) - parseBatchExpiryTimestamp(b.expiryDate)
      return diff !== 0 ? diff : a.batchNumber.localeCompare(b.batchNumber)
    })
  const expiredOthers = otherBatches
    .filter((b) => isBatchExpired(b.expiryDate, refDate))
    .sort((a, b) => {
      const diff = parseBatchExpiryTimestamp(a.expiryDate) - parseBatchExpiryTimestamp(b.expiryDate)
      return diff !== 0 ? diff : a.batchNumber.localeCompare(b.batchNumber)
    })

  const usableStockAvailable =
    (targetBatch && !requestedBatchExpired ? Math.max(0, targetBatch.quantity) : 0) +
    unexpiredOthers.reduce((sum, b) => sum + b.quantity, 0)
  const expiredSkippedQty =
    (requestedBatchExpired && targetBatch && !allowExpiredOverride ? targetBatch.quantity : 0) +
    (!allowExpiredOverride ? expiredOthers.reduce((sum, b) => sum + b.quantity, 0) : 0)

  const steps: FefoBatchPlanResult['steps'] = []
  let remaining = Math.max(0, totalToDeduct)

  if (targetBatch && targetBatch.quantity > 0 && remaining > 0) {
    if (!requestedBatchExpired || allowExpiredOverride) {
      const takeQty = Math.min(targetBatch.quantity, remaining)
      steps.push({
        batch: targetBatch,
        deductQty: takeQty,
        previousQty: targetBatch.quantity,
        newQty: targetBatch.quantity - takeQty,
        isExpired: requestedBatchExpired,
      })
      remaining -= takeQty
    }
  }

  for (const candidate of unexpiredOthers) {
    if (remaining <= 0) break
    const takeQty = Math.min(candidate.quantity, remaining)
    steps.push({
      batch: candidate,
      deductQty: takeQty,
      previousQty: candidate.quantity,
      newQty: candidate.quantity - takeQty,
      isExpired: false,
    })
    remaining -= takeQty
  }

  if (remaining > 0 && allowExpiredOverride) {
    for (const candidate of expiredOthers) {
      if (remaining <= 0) break
      const takeQty = Math.min(candidate.quantity, remaining)
      steps.push({
        batch: candidate,
        deductQty: takeQty,
        previousQty: candidate.quantity,
        newQty: candidate.quantity - takeQty,
        isExpired: true,
      })
      remaining -= takeQty
    }
  }

  return {
    steps,
    remainingShortfall: remaining,
    usableStockAvailable,
    expiredSkippedQty,
    requestedBatchExpired,
    usesExpiredBatch: steps.some((s) => s.isExpired) || requestedBatchExpired,
  }
}

/**
 * Confirm actual consumption, perform FEFO batch deductions, and write audit log
 */
export function confirmConsumptionAndDeductStock(payload: {
  operationId?: string
  deductionId?: string
  treatmentId?: string
  appointmentId?: string
  patientId: string
  patientName: string
  doctorId: string
  doctorName: string
  procedureId: string
  procedureName: string
  modeUsed: SuggestionMode
  notes?: string
  confirmedBy: string
  allowExpiredOverride?: boolean
  expiredOverrideReason?: string
  items: {
    itemId: string
    name: string
    unit: string
    suggestedQty: number
    confirmedQty: number
    wastageQty: number
    batchNumber: string
  }[]
}): ConfirmedMaterialDeduction {
  const previousState = state;
  const mutationSession = getClinicMutationVersion();
  const deductionId = payload.operationId || payload.deductionId || `AUD-INV-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
  const overrideReasonTrimmed = payload.expiredOverrideReason?.trim() || ''

  const assertExpiredAuthorized = (batchNumber: string, itemName: string, expiryDate?: string) => {
    if (!payload.allowExpiredOverride) {
      throw new Error(
        `Batch "${batchNumber}" for "${itemName}" expired on ${expiryDate || 'an unknown date'} and cannot be deducted.`
      )
    }
    const actorUser = getPermissionUser()
    if (!canClinic(actorUser, 'inventory.expiry.override')) {
      throw new Error('Only authorized pharmacists or clinic administrators can override expired stock deductions.')
    }
    if (!overrideReasonTrimmed) {
      throw new Error('An override reason is required when deducting an expired batch.')
    }
  }

  // Deep copy items so sequential/multi-line planning validates atomically before mutating global state
  const workingItems: InventoryStockItem[] = state.items.map((item) => ({
    ...item,
    activeBatches: item.activeBatches.map((b) => ({ ...b })),
  }))

  const localDeductionMovements: StockMovementRecord[] = []
  const plannedMaterials: ConfirmedMaterialDeduction['materials'] = []
  const flatBatchDeductions: NonNullable<ConfirmedMaterialDeduction['batchDeductions']> = []

  for (const consumedItem of payload.items) {
    const totalToDeduct = consumedItem.confirmedQty + consumedItem.wastageQty
    if (totalToDeduct <= 0) {
      plannedMaterials.push({
        ...consumedItem,
        deductedTotal: 0,
        batchDeductions: [],
      })
      continue
    }

    const stockItemIndex = workingItems.findIndex(
      (s) =>
        matchesItemIdentifier(s, consumedItem.itemId) ||
        (consumedItem.name && s.name && consumedItem.name.trim().toLowerCase() === s.name.trim().toLowerCase())
    )
    const stockItem = stockItemIndex >= 0 ? workingItems[stockItemIndex] : undefined
    if (!stockItem) {
      plannedMaterials.push({
        ...consumedItem,
        deductedTotal: totalToDeduct,
        batchDeductions: [],
      })
      continue
    }

    const selectedBatch = stockItem.activeBatches.find((b) => b.batchNumber === consumedItem.batchNumber)
    if (selectedBatch && isBatchExpired(selectedBatch.expiryDate)) {
      assertExpiredAuthorized(selectedBatch.batchNumber, stockItem.name || consumedItem.name, selectedBatch.expiryDate)
    }

    const plan = planFefoBatchDeduction(stockItem.activeBatches, consumedItem.batchNumber, totalToDeduct, {
      allowExpiredOverride: Boolean(payload.allowExpiredOverride),
    })

    if (plan.steps.some((s) => s.isExpired)) {
      const expiredStep = plan.steps.find((s) => s.isExpired)!
      assertExpiredAuthorized(
        expiredStep.batch.batchNumber,
        stockItem.name || consumedItem.name,
        expiredStep.batch.expiryDate,
      )
    }

    if (plan.remainingShortfall > 0) {
      if (plan.expiredSkippedQty > 0 && !payload.allowExpiredOverride) {
        throw new Error(
          `Insufficient non-expired stock for "${stockItem.name || consumedItem.name}". Requested ${totalToDeduct}, available usable stock is ${totalToDeduct - plan.remainingShortfall}.`
        )
      }
      throw new Error(
        `Insufficient stock for "${stockItem.name || consumedItem.name}". Requested ${totalToDeduct}, available ${totalToDeduct - plan.remainingShortfall}.`
      )
    }

    let runningItemTotal = stockItem.totalStock
    let remainingConfirmed = consumedItem.confirmedQty
    let remainingWastage = consumedItem.wastageQty
    const deductionsByBatchNumber = new Map<string, number>()
    const itemBatchDeductions: BatchDeductionAllocation[] = []

    for (const step of plan.steps) {
      deductionsByBatchNumber.set(
        step.batch.batchNumber,
        (deductionsByBatchNumber.get(step.batch.batchNumber) || 0) + step.deductQty,
      )
      const itemPrevQty = runningItemTotal
      const itemNewQty = itemPrevQty - step.deductQty
      runningItemTotal = itemNewQty

      const confirmedFromBatch = Math.min(remainingConfirmed, step.deductQty)
      remainingConfirmed -= confirmedFromBatch
      const wastageFromBatch = Math.min(remainingWastage, step.deductQty - confirmedFromBatch)
      remainingWastage -= wastageFromBatch

      const movementReason = step.isExpired
        ? payload.notes?.trim()
          ? `${payload.notes.trim()} — Expired batch override (${step.batch.expiryDate}): ${overrideReasonTrimmed}`
          : `Expired batch override (${step.batch.expiryDate}): ${overrideReasonTrimmed}`
        : payload.notes?.trim() || `Treatment consumption: ${payload.procedureName}`

      localDeductionMovements.push(
        buildLocalStockMovement({
          itemId: stockItem.id,
          itemSku: stockItem.sku,
          itemName: stockItem.name,
          unit: stockItem.unit,
          batchNumber: step.batch.batchNumber,
          movementType: 'DEDUCTION',
          previousQty: step.previousQty,
          quantityDelta: -step.deductQty,
          newQty: step.newQty,
          itemPreviousQty: itemPrevQty,
          itemNewQty,
          reason: movementReason,
          actorName: payload.confirmedBy,
          referenceId: deductionId,
          referenceType: 'DEDUCTION',
          metadata: step.isExpired
            ? {
                expiredBatchOverride: true,
                batchExpiryDate: step.batch.expiryDate,
                expiredOverrideReason: overrideReasonTrimmed,
              }
            : null,
        })
      )

      const allocation: BatchDeductionAllocation = {
        batchNumber: step.batch.batchNumber,
        expiryDate: step.batch.expiryDate,
        deductedQty: step.deductQty,
        confirmedQty: confirmedFromBatch,
        wastageQty: wastageFromBatch,
        previousBatchQty: step.previousQty,
        newBatchQty: step.newQty,
        ...(step.isExpired ? { expiredBatchOverride: true } : {}),
      }
      itemBatchDeductions.push(allocation)
      flatBatchDeductions.push({
        itemId: stockItem.id,
        name: stockItem.name,
        unit: stockItem.unit,
        ...allocation,
      })
    }

    const updatedBatches: InventoryBatch[] = []
    for (const batch of stockItem.activeBatches) {
      const taken = deductionsByBatchNumber.get(batch.batchNumber) || 0
      const nextQty = batch.quantity - taken
      if (nextQty > 0) {
        updatedBatches.push({ ...batch, quantity: nextQty })
      }
    }
    const nextItemTotal = updatedBatches.reduce((sum, b) => sum + b.quantity, 0)
    workingItems[stockItemIndex] = {
      ...stockItem,
      totalStock: nextItemTotal,
      activeBatches: updatedBatches,
    }

    plannedMaterials.push({
      ...consumedItem,
      deductedTotal: totalToDeduct,
      batchDeductions: itemBatchDeductions,
    })
  }

  const updatedItems = workingItems

  // 2. Build Audit Log Entry
  const auditRecord: ConfirmedMaterialDeduction = {
    id: deductionId,
    treatmentId: payload.treatmentId,
    appointmentId: payload.appointmentId,
    patientId: payload.patientId,
    patientName: payload.patientName,
    doctorId: payload.doctorId,
    doctorName: payload.doctorName,
    procedureId: payload.procedureId,
    procedureName: payload.procedureName,
    modeUsed: payload.modeUsed,
    timestamp: new Date().toISOString(),
    notes: payload.notes,
    confirmedBy: payload.confirmedBy,
    materials: plannedMaterials,
    batchDeductions: flatBatchDeductions,
  }

  // 3. Update Adaptive Learning Preferences (Doctor Model refinement)
  const updatedPreferences = [...state.doctorPreferences]

  payload.items.forEach((c) => {
    if (c.confirmedQty <= 0) return

    const existingPrefIndex = updatedPreferences.findIndex(
      (p) => p.doctorId === payload.doctorId && p.procedureId === payload.procedureId && p.itemId === c.itemId
    )

    if (existingPrefIndex >= 0) {
      const current = updatedPreferences[existingPrefIndex]
      const newSampleSize = current.sampleSize + 1
      const newAvg = (current.historicalAverage * current.sampleSize + c.confirmedQty) / newSampleSize
      const roundedSuggested = Math.round(newAvg * 10) / 10
      const newConfidence = Math.min(99, Math.round(80 + (newSampleSize / 30) * 19))

      updatedPreferences[existingPrefIndex] = {
        ...current,
        sampleSize: newSampleSize,
        historicalAverage: Number(newAvg.toFixed(2)),
        suggestedQty: Math.round(roundedSuggested),
        confidence: newConfidence
      }
    } else {
      const template = state.templates.find((t) => t.procedureId === payload.procedureId)
      const tmplItem = template?.materials.find((m) => m.itemId === c.itemId)
      const standardQty = tmplItem?.suggestedQty || 1

      updatedPreferences.push({
        doctorId: payload.doctorId,
        doctorName: payload.doctorName,
        procedureId: payload.procedureId,
        itemId: c.itemId,
        suggestedQty: c.confirmedQty,
        confidence: 82,
        sampleSize: 1,
        standardQty,
        historicalAverage: c.confirmedQty,
        clinicalNotes: `Initial baseline confirmed on ${new Date().toLocaleDateString()}`
      })
    }
  })

  // 4. Update state and notify subscribers
  state = {
    ...state,
    items: updatedItems,
    deductionAuditLog: [auditRecord, ...state.deductionAuditLog],
    stockMovements: [...localDeductionMovements, ...state.stockMovements],
    doctorPreferences: updatedPreferences
  }

  emitChange()

  // Asynchronously synchronize confirmed deduction with backend database
  const persistence = getStoredToken() ? apiClient
    .post('/inventory/deduct', {
      operationId: deductionId,
      deductionId,
      treatmentId: payload.treatmentId,
      appointmentId: payload.appointmentId,
      patientId: payload.patientId,
      patientName: payload.patientName,
      doctorId: payload.doctorId,
      doctorName: payload.doctorName,
      procedureId: payload.procedureId,
      procedureName: payload.procedureName,
      modeUsed: payload.modeUsed,
      materials: payload.items,
      confirmedBy: payload.confirmedBy,
      notes: payload.notes,
      allowExpiredOverride: Boolean(payload.allowExpiredOverride),
      ...(overrideReasonTrimmed ? { expiredOverrideReason: overrideReasonTrimmed } : {})
    })
    .then((serverAudit: any) => {
      if (getClinicMutationVersion() === mutationSession && serverAudit && typeof serverAudit === 'object') {
        const resolvedMaterials = Array.isArray(serverAudit.materials) ? serverAudit.materials : auditRecord.materials
        const resolvedBatchDeductions = Array.isArray(serverAudit.batchDeductions)
          ? serverAudit.batchDeductions
          : auditRecord.batchDeductions
        auditRecord.materials = resolvedMaterials
        auditRecord.batchDeductions = resolvedBatchDeductions
        state = {
          ...state,
          deductionAuditLog: state.deductionAuditLog.map((entry) =>
            entry.id === deductionId
              ? {
                  ...entry,
                  materials: resolvedMaterials,
                  batchDeductions: resolvedBatchDeductions,
                }
              : entry,
          ),
        }
        emitChange()
      }
      void syncInventoryWithBackend();
    })
    .catch(error => {
      if (getClinicMutationVersion() !== mutationSession) throw error;
      state = previousState;
      emitChange();
      reportPersistenceFailure('Inventory deduction', error);
      throw error;
    }) : Promise.resolve()
  void persistence.catch(() => {})
  Object.defineProperty(auditRecord, '_syncPromise', { value: persistence })

  return auditRecord
}

/**
 * Create a new inventory item and persist to backend
 */
export async function createNewInventoryItem(data: {
  sku: string
  name: string
  category: InventoryCategory
  unit: string
  reorderLevel: number
  costPerUnit?: number
  reason?: string
  initialBatch?: {
    batchNumber: string
    expiryDate: string
    quantity: number
    location?: string
    reason?: string
  }
}): Promise<InventoryStockItem> {
  const mutationSession = getClinicMutationVersion();
  const normalizedSku = normalizeInventorySku(data.sku)
  if (!normalizedSku) {
    throw new Error('SKU is required and cannot be blank.')
  }
  if (state.items.some((item) => normalizeInventorySku(item.sku) === normalizedSku)) {
    throw new Error(`An inventory item with SKU "${normalizedSku}" already exists in this clinic.`)
  }

  const newItemId = 'item-' + Date.now().toString(36)
  const batches: InventoryBatch[] =
    data.initialBatch && data.initialBatch.quantity > 0
      ? [
          {
            batchNumber: data.initialBatch.batchNumber || `LOT-${new Date().getFullYear()}-01`,
            expiryDate: data.initialBatch.expiryDate || '2028-12-31',
            quantity: data.initialBatch.quantity,
            location: data.initialBatch.location || 'Central Storage'
          }
        ]
      : []

  const totalStock = batches.reduce((sum, b) => sum + b.quantity, 0)

  const cleanName = data.name.trim()
  const cleanUnit = data.unit.trim() || 'pieces'
  const newItem: InventoryStockItem = {
    id: newItemId,
    sku: normalizedSku,
    name: cleanName,
    category: data.category,
    unit: cleanUnit,
    totalStock,
    reorderLevel: data.reorderLevel,
    costPerUnit: data.costPerUnit || 0,
    activeBatches: batches
  }

  const openingReason =
    data.reason?.trim() ||
    data.initialBatch?.reason?.trim() ||
    'Opening stock received'
  const openingMovement =
    batches[0] && batches[0].quantity > 0
      ? buildLocalStockMovement({
          itemId: newItemId,
          itemSku: normalizedSku,
          itemName: cleanName,
          unit: cleanUnit,
          batchNumber: batches[0].batchNumber,
          movementType: 'OPENING',
          previousQty: 0,
          quantityDelta: batches[0].quantity,
          newQty: batches[0].quantity,
          itemPreviousQty: 0,
          itemNewQty: totalStock,
          reason: openingReason,
          referenceType: 'ITEM_CREATE',
        })
      : null

  state = {
    ...state,
    items: [newItem, ...state.items],
    stockMovements: openingMovement ? [openingMovement, ...state.stockMovements] : state.stockMovements,
  }
  emitChange()

  try {
    if (!getStoredToken()) return newItem
    const res = await apiClient.post<any>('/inventory/items', {
      sku: normalizedSku,
      name: cleanName,
      category: data.category,
      unit: cleanUnit,
      totalStock: 0,
      reason: openingReason,
      initialBatch: batches[0],
      reorderLevel: data.reorderLevel,
      costPerUnit: data.costPerUnit || 0
    })

    if (getClinicMutationVersion() !== mutationSession) return newItem;
    if (res?.id) newItem.id = res.id;
    if (res?.sku) newItem.sku = res.sku;
    state = { ...state, items: state.items.map(item => item === newItem ? { ...newItem } : item) };
    emitChange();
    void syncInventoryWithBackend();
  } catch (error) {
    if (getClinicMutationVersion() !== mutationSession) throw error;
    state = {
      ...state,
      items: state.items.filter(item => item.id !== newItem.id),
      stockMovements: openingMovement
        ? state.stockMovements.filter(m => m.id !== openingMovement.id)
        : state.stockMovements,
    }
    emitChange()
    reportPersistenceFailure('Inventory item', error)
    throw error
  }

  return newItem
}

/**
 * Update an existing inventory item (name, category, unit, reorderLevel, cost)
 */
async function persistInventoryMutation(work: () => Promise<unknown>): Promise<boolean> {
  const version = getClinicMutationVersion();
  if (getStoredToken()) {
    try { await work(); }
    catch (error) { if (version === getClinicMutationVersion()) reportPersistenceFailure('Inventory change', error); throw error; }
  }
  return version === getClinicMutationVersion();
}

export async function updateInventoryItem(itemId: string, updates: Partial<InventoryStockItem>) {
  const item = state.items.find((i) => matchesItemIdentifier(i, itemId))
  const targetKey = item?.id?.startsWith('item-') && item?.sku ? item.sku : itemId

  if (getStoredToken() && !await persistInventoryMutation(() => apiClient.patch(`/inventory/items/${encodeURIComponent(targetKey)}`, updates))) return;
  state = {
    ...state,
    items: state.items.map((item) => {
      if (!matchesItemIdentifier(item, itemId)) return item
      return {
        ...item,
        ...updates
      }
    })
  }
  emitChange()


}

/**
 * Delete an inventory item
 */
export async function deleteInventoryItem(itemIdOrSku: string, sku?: string) {
  const targetKey = itemIdOrSku.startsWith('item-') && sku ? normalizeInventorySku(sku) || sku : itemIdOrSku;
  if (getStoredToken() && !await persistInventoryMutation(() => apiClient.delete(`/inventory/items/${encodeURIComponent(targetKey)}`))) return;
  state = {
    ...state,
    items: state.items.filter((item) => {
      if (matchesItemIdentifier(item, itemIdOrSku)) return false
      if (sku && matchesItemIdentifier(item, sku)) return false
      return true
    })
  }
  emitChange()


}

/**
 * Add a new batch to an existing inventory item
 */
export async function addBatchToItem(
  itemId: string,
  batch: InventoryBatch & { reason?: string }
) {
  const receiptReason = batch.reason?.trim() || 'New batch stock received'
  if (getStoredToken() && !await persistInventoryMutation(() => apiClient.post('/inventory/batches', { itemId, ...batch, reason: receiptReason }))) return;
  const targetItem = state.items.find((item) => matchesItemIdentifier(item, itemId))
  const existingBatch = targetItem?.activeBatches.find((b) => b.batchNumber === batch.batchNumber)
  const prevBatchQty = existingBatch ? existingBatch.quantity : 0
  const newBatchQty = prevBatchQty + batch.quantity
  const itemPrevQty = targetItem?.totalStock ?? 0
  const itemNewQty = itemPrevQty + batch.quantity

  const movement = targetItem
    ? buildLocalStockMovement({
        itemId: targetItem.id,
        itemSku: targetItem.sku,
        itemName: targetItem.name,
        unit: targetItem.unit,
        batchNumber: batch.batchNumber,
        movementType: 'RECEIPT',
        previousQty: prevBatchQty,
        quantityDelta: batch.quantity,
        newQty: newBatchQty,
        itemPreviousQty: itemPrevQty,
        itemNewQty,
        reason: receiptReason,
        referenceType: 'BATCH_RECEIPT',
      })
    : null

  state = {
    ...state,
    items: state.items.map((item) => {
      if (!matchesItemIdentifier(item, itemId)) return item
      const existing = item.activeBatches.some(b => b.batchNumber === batch.batchNumber)
      const updatedBatches = existing
        ? item.activeBatches.map(b => b.batchNumber === batch.batchNumber ? { ...b, quantity: b.quantity + batch.quantity } : b)
        : [...item.activeBatches, { batchNumber: batch.batchNumber, expiryDate: batch.expiryDate, quantity: batch.quantity, location: batch.location }]
      const updatedTotal = updatedBatches.reduce((sum, b) => sum + b.quantity, 0)
      return {
        ...item,
        totalStock: updatedTotal,
        activeBatches: updatedBatches
      }
    }),
    stockMovements: movement ? [movement, ...state.stockMovements] : state.stockMovements,
  }
  emitChange()
  if (getStoredToken()) void syncInventoryWithBackend()


}

/**
 * Update an existing batch (batchNumber, expiryDate, quantity)
 */
export async function updateItemBatch(
  itemId: string,
  batchNumber: string,
  updates: { newBatchNumber?: string; expiryDate?: string; quantity?: number; reason?: string }
) {
  const item = state.items.find(i => matchesItemIdentifier(i, itemId));
  const existingBatch = item?.activeBatches.find((b) => b.batchNumber === batchNumber)
  const targetKey = item?.id?.startsWith('item-') && item?.sku ? item.sku : itemId;
  const effectiveReason =
    updates.reason?.trim() ||
    (updates.newBatchNumber && updates.newBatchNumber.trim().toUpperCase() !== batchNumber
      ? `Batch lot renamed (${batchNumber} -> ${updates.newBatchNumber.trim().toUpperCase()})`
      : updates.expiryDate && existingBatch && updates.expiryDate !== existingBatch.expiryDate
        ? `Batch expiry updated (${existingBatch.expiryDate} -> ${updates.expiryDate})`
        : 'Batch updated')

  if (getStoredToken() && !await persistInventoryMutation(() => apiClient.patch('/inventory/batches', { itemId: targetKey, batchNumber, ...updates, reason: effectiveReason }))) return;
  const prevBatchQty = existingBatch?.quantity ?? 0
  const newBatchQty = updates.quantity !== undefined ? Math.max(0, updates.quantity) : prevBatchQty
  const quantityDelta = newBatchQty - prevBatchQty
  const itemPrevQty = item?.totalStock ?? 0
  const itemNewQty = itemPrevQty + quantityDelta

  const movement = item && existingBatch
    ? buildLocalStockMovement({
        itemId: item.id,
        itemSku: item.sku,
        itemName: item.name,
        unit: item.unit,
        batchNumber: updates.newBatchNumber?.trim().toUpperCase() || existingBatch.batchNumber,
        movementType: 'BATCH_EDIT',
        previousQty: prevBatchQty,
        quantityDelta,
        newQty: newBatchQty,
        itemPreviousQty: itemPrevQty,
        itemNewQty,
        reason: effectiveReason,
        referenceType: 'BATCH_EDIT',
      })
    : null

  state = {
    ...state,
    items: state.items.map((item) => {
      if (!matchesItemIdentifier(item, itemId)) return item
      const updatedBatches = item.activeBatches.map((b) => {
        if (b.batchNumber !== batchNumber) return b
        return {
          ...b,
          batchNumber: updates.newBatchNumber?.trim().toUpperCase() || b.batchNumber,
          expiryDate: updates.expiryDate || b.expiryDate,
          quantity: updates.quantity !== undefined ? Math.max(0, updates.quantity) : b.quantity
        }
      })
      const updatedTotal = updatedBatches.reduce((sum, b) => sum + b.quantity, 0)
      return {
        ...item,
        totalStock: updatedTotal,
        activeBatches: updatedBatches
      }
    }),
    stockMovements: movement ? [movement, ...state.stockMovements] : state.stockMovements,
  }
  emitChange()
  if (getStoredToken()) void syncInventoryWithBackend()


}

/**
 * Adjust stock quantity for a specific batch
 */
export async function adjustBatchQuantity(
  itemId: string,
  batchNumber: string,
  deltaOrExact: { delta?: number; exact?: number; reason?: string }
) {
  let calculatedDelta = 0
  const item = state.items.find((i) => matchesItemIdentifier(i, itemId))
  const existingBatch = item?.activeBatches.find((b) => b.batchNumber === batchNumber)

  if (deltaOrExact.delta !== undefined) {
    calculatedDelta = deltaOrExact.delta
  } else if (deltaOrExact.exact !== undefined && existingBatch) {
    calculatedDelta = deltaOrExact.exact - existingBatch.quantity
  }

  const targetKey = item?.id?.startsWith('item-') && item?.sku ? item.sku : itemId;
  const adjustReason = deltaOrExact.reason?.trim() || 'Manual stock adjustment'
  if (calculatedDelta !== 0 && getStoredToken() && !await persistInventoryMutation(() => apiClient.post('/inventory/adjust', { itemId: targetKey, batchNumber, adjustmentAmount: calculatedDelta, reason: adjustReason }))) return;

  const prevBatchQty = existingBatch?.quantity ?? 0
  const nextBatchQty = deltaOrExact.exact !== undefined
    ? Math.max(0, deltaOrExact.exact)
    : Math.max(0, prevBatchQty + (deltaOrExact.delta || 0))
  const effectiveDelta = nextBatchQty - prevBatchQty
  const itemPrevQty = item?.totalStock ?? 0
  const itemNewQty = itemPrevQty + effectiveDelta

  const movement = item && existingBatch && effectiveDelta !== 0
    ? buildLocalStockMovement({
        itemId: item.id,
        itemSku: item.sku,
        itemName: item.name,
        unit: item.unit,
        batchNumber: existingBatch.batchNumber,
        movementType: 'ADJUSTMENT',
        previousQty: prevBatchQty,
        quantityDelta: effectiveDelta,
        newQty: nextBatchQty,
        itemPreviousQty: itemPrevQty,
        itemNewQty,
        reason: adjustReason,
        referenceType: 'MANUAL_ADJUSTMENT',
      })
    : null

  state = {
    ...state,
    items: state.items.map((item) => {
      if (!matchesItemIdentifier(item, itemId)) return item
      const updatedBatches = item.activeBatches.map((b) => {
        if (b.batchNumber !== batchNumber) return b
        const newQty = deltaOrExact.exact !== undefined
          ? Math.max(0, deltaOrExact.exact)
          : Math.max(0, b.quantity + (deltaOrExact.delta || 0))
        return { ...b, quantity: newQty }
      })
      const updatedTotal = updatedBatches.reduce((sum, b) => sum + b.quantity, 0)
      return {
        ...item,
        totalStock: updatedTotal,
        activeBatches: updatedBatches
      }
    }),
    stockMovements: movement ? [movement, ...state.stockMovements] : state.stockMovements,
  }
  emitChange()
  if (getStoredToken() && calculatedDelta !== 0) void syncInventoryWithBackend()

}

/**
 * Reset all inventory state (clean slate)
 */
export function resetAdaptiveInventory() {
  state = {
    suggestionMode: 'standard',
    items: [],
    templates: INITIAL_TREATMENT_TEMPLATES,
    doctorPreferences: [
      {
        doctorId: 'doc-2',
        doctorName: 'Dr. Priya Nair',
        procedureId: 'trt-root-canal',
        itemId: 'mat-files',
        suggestedQty: 2,
        confidence: 94,
        sampleSize: 26,
        standardQty: 1,
        historicalAverage: 2.1
      }
    ],
    consumptionHistory: [],
    deductionAuditLog: [],
    stockMovements: []
  }
  emitChange()
}

/**
 * Seed helper strictly for unit testing verification
 */
export function seedDemoInventoryForTesting() {
  state = {
    suggestionMode: 'doctor-specific',
    items: [
      {
        id: 'mat-gloves',
        sku: 'PPE-GLV-M',
        name: 'Dental gloves',
        category: 'PPE & General',
        unit: 'pairs',
        totalStock: 450,
        reorderLevel: 80,
        costPerUnit: 15,
        activeBatches: [
          { batchNumber: 'GLV-2026-B1', expiryDate: '2027-10-30', quantity: 250, location: 'Shelf A-1' },
          { batchNumber: 'GLV-2026-B2', expiryDate: '2028-02-15', quantity: 200, location: 'Shelf A-2' }
        ]
      },
      {
        id: 'mat-files',
        sku: 'ENDO-FIL-ROT',
        name: 'Dental files',
        category: 'Endodontics',
        unit: 'set',
        totalStock: 40,
        reorderLevel: 10,
        costPerUnit: 1450,
        activeBatches: [
          { batchNumber: 'DF-2026-X1', expiryDate: '2029-01-01', quantity: 40, location: 'Endo Drawer 1' }
        ]
      },
      {
        id: 'mat-guttapercha',
        sku: 'ENDO-OBT-GUT',
        name: 'Gutta-percha',
        category: 'Endodontics',
        unit: 'cones',
        totalStock: 480,
        reorderLevel: 120,
        costPerUnit: 5.5,
        activeBatches: [
          { batchNumber: 'GP-2026-09', expiryDate: '2028-09-15', quantity: 480, location: 'Endo Drawer 2' }
        ]
      },
      {
        id: 'mat-irrigation',
        sku: 'ENDO-IRR-HYP',
        name: 'Irrigation solution',
        category: 'Endodontics',
        unit: 'ml',
        totalStock: 3000,
        reorderLevel: 500,
        costPerUnit: 0.45,
        activeBatches: [
          { batchNumber: 'IRR-NC-44', expiryDate: '2027-08-30', quantity: 3000, location: 'Endo Station' }
        ]
      },
      {
        id: 'mat-cotton',
        sku: 'GEN-COT-PEL',
        name: 'Cotton pellets',
        category: 'PPE & General',
        unit: 'pieces',
        totalStock: 1200,
        reorderLevel: 200,
        costPerUnit: 1.2,
        activeBatches: [
          { batchNumber: 'COT-2026-01', expiryDate: '2029-12-31', quantity: 1200, location: 'Central Dispensary' }
        ]
      }
    ],
    templates: INITIAL_TREATMENT_TEMPLATES,
    doctorPreferences: [
      {
        doctorId: 'doc-2',
        doctorName: 'Dr. Priya Nair',
        procedureId: 'trt-root-canal',
        itemId: 'mat-files',
        suggestedQty: 2,
        confidence: 94,
        sampleSize: 26,
        standardQty: 1,
        historicalAverage: 2.1
      }
    ],
    consumptionHistory: [],
    deductionAuditLog: [],
    stockMovements: []
  }
}
