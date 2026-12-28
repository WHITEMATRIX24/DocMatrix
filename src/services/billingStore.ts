import { browserLocalStorage, browserSessionStorage } from '@/services/browserStorage';
import { canClinic, getPermissionUser } from './permissions'
import { useSyncExternalStore } from 'react'
import { loadFromStorage, saveToStorage } from './storageService'
import { DENTAL_TREATMENTS, type PaymentMode } from './clinicCatalog'
import {
  billingApi,
  toBackendMode,
  toFrontendMode,
  type BackendExpense,
  type BackendFinancialChangeHistory,
  type BackendTariff,
} from './billingApi'

/**
 * Billing master data: the service price list (Tariffs) and clinic expenses.
 * Authoritative persistence is provided by NestJS Billing APIs / PostgreSQL.
 */

export type GstClass = 'treatment' | 'cosmetic'

export interface ServicePrice {
  id: string
  name: string
  category: string
  price: number
  offerPrice?: number
  gstClass: GstClass
  active: boolean
}

export const EXPENSE_CATEGORIES = [
  'Lab fees',
  'Dental supplies',
  'Rent',
  'Salaries',
  'Utilities',
  'Equipment & maintenance',
  'Marketing',
  'Other',
] as const

export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number]

export interface ExpenseRecord {
  id: string
  backendId?: string
  date: string // YYYY-MM-DD
  category: ExpenseCategory
  description: string
  vendor?: string
  amount: number
  mode: PaymentMode
  status?: 'ACTIVE' | 'VOID'
  voidedAt?: string
  voidedByName?: string
  voidReason?: string
  createdAt: string
}

export type FinancialChangeEntry = {
  id: string
  entityType: 'INVOICE' | 'PAYMENT' | 'REFUND' | 'EXPENSE' | 'TARIFF'
  entityId: string
  entityReference?: string | null
  action:
    | 'CREATED'
    | 'UPDATED'
    | 'ISSUED'
    | 'VOIDED'
    | 'PAYMENT_RECORDED'
    | 'REFUND_ISSUED'
    | 'DEACTIVATED'
    | 'REACTIVATED'
  previousValues?: Record<string, any> | null
  newValues?: Record<string, any> | null
  reason: string
  actorName: string
  actorRole?: string | null
  createdAt: string
}

/** Cosmetic services attract 18% GST; clinical treatment is exempt. */
export const gstRateFor = (gstClass: GstClass) => (gstClass === 'cosmetic' ? 18 : 0)

export const effectivePrice = (service: ServicePrice) =>
  service.offerPrice && service.offerPrice > 0 && service.offerPrice < service.price
    ? service.offerPrice
    : service.price

interface BillingSnapshot {
  services: ServicePrice[]
  expenses: ExpenseRecord[]
  history: FinancialChangeEntry[]
  isLoading: boolean
  error: string | null
}

const mapBackendCategoryToFrontend = (cat: string): ExpenseCategory => {
  const norm = cat?.toUpperCase().replace(/[\s&]+/g, '_')
  switch (norm) {
    case 'LAB_FEES':
      return 'Lab fees'
    case 'DENTAL_SUPPLIES':
      return 'Dental supplies'
    case 'RENT':
      return 'Rent'
    case 'SALARIES':
      return 'Salaries'
    case 'UTILITIES':
      return 'Utilities'
    case 'EQUIPMENT_MAINTENANCE':
      return 'Equipment & maintenance'
    case 'MARKETING':
      return 'Marketing'
    default:
      return 'Other'
  }
}

const mapFrontendCategoryToBackend = (cat: string): string => {
  switch (cat) {
    case 'Lab fees':
      return 'LAB_FEES'
    case 'Dental supplies':
      return 'DENTAL_SUPPLIES'
    case 'Rent':
      return 'RENT'
    case 'Salaries':
      return 'SALARIES'
    case 'Utilities':
      return 'UTILITIES'
    case 'Equipment & maintenance':
      return 'EQUIPMENT_MAINTENANCE'
    case 'Marketing':
      return 'MARKETING'
    default:
      return 'OTHER'
  }
}

const getSeedServices = (): ServicePrice[] => {
  if (typeof DENTAL_TREATMENTS !== 'undefined' && Array.isArray(DENTAL_TREATMENTS)) {
    return DENTAL_TREATMENTS.map((t) => ({
      id: t.id,
      name: t.name,
      category: t.category,
      price: t.standardFee,
      gstClass: t.category === 'Cosmetic' ? 'cosmetic' : 'treatment',
      active: true,
    }))
  }
  return []
}

const storageKey = () => {
  try {
    const raw =
      browserSessionStorage.getItem('docmatrix_auth_user') ||
      browserLocalStorage.getItem('docmatrix_auth_user')
    const clinicId = raw ? JSON.parse(raw)?.clinicId : null
    if (clinicId) return `docmatrix_billing_${clinicId}`
  } catch {}
  return 'docmatrix_v1_billing'
}

const hasAuthToken = (): boolean => {
  try {
    return Boolean(
      browserSessionStorage.getItem('docmatrix_auth_token') ||
        browserLocalStorage.getItem('docmatrix_auth_token'),
    )
  } catch {
    return false
  }
}

const loaded = loadFromStorage<{ services?: ServicePrice[]; expenses?: ExpenseRecord[]; history?: FinancialChangeEntry[] } | null>(
  storageKey(),
  null,
)

let snapshot: BillingSnapshot = {
  services: hasAuthToken() && !canClinic(getPermissionUser(), 'billing.tariff.read') ? [] : Array.isArray(loaded?.services) ? loaded!.services : getSeedServices(),
  expenses: hasAuthToken() && !canClinic(getPermissionUser(), 'billing.expense.read') ? [] : Array.isArray(loaded?.expenses) ? loaded!.expenses : [],
  history: Array.isArray(loaded?.history) ? loaded!.history : [],
  isLoading: false,
  error: null,
}

let sessionVersion = 0
const listeners = new Set<() => void>()

const commit = (next: Partial<BillingSnapshot>) => {
  snapshot = { ...snapshot, ...next }
  if (hasAuthToken()) {
    if (!canClinic(getPermissionUser(), 'billing.tariff.read')) snapshot.services = []
    if (!canClinic(getPermissionUser(), 'billing.expense.read')) snapshot.expenses = []
  }
  saveToStorage(storageKey(), {
    services: snapshot.services,
    expenses: snapshot.expenses,
    history: snapshot.history,
  })
  listeners.forEach((l) => l())
}

function getBillingActor(): { actorName: string; actorRole: string | null } {
  try {
    const raw =
      browserSessionStorage.getItem('docmatrix_auth_user') ||
      browserLocalStorage.getItem('docmatrix_auth_user')
    if (raw) {
      const parsed = JSON.parse(raw)
      return {
        actorName: parsed.fullName || parsed.name || parsed.email || 'Clinic Staff',
        actorRole: parsed.role || null,
      }
    }
  } catch {}
  return { actorName: 'Clinic Staff', actorRole: getPermissionUser()?.role || null }
}

function createLocalHistoryEntry(input: Omit<FinancialChangeEntry, 'id' | 'actorName' | 'actorRole' | 'createdAt'>): FinancialChangeEntry {
  const actor = getBillingActor()
  return {
    id: `fch-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    ...input,
    actorName: actor.actorName,
    actorRole: actor.actorRole,
    createdAt: new Date().toISOString(),
  }
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export const useBillingData = () =>
  useSyncExternalStore(
    subscribe,
    () => snapshot,
    () => snapshot,
  )

export const getBillingSnapshot = () => snapshot

/**
 * Fetch authoritative Tariffs and Expenses from NestJS backend.
 */
export async function syncBillingMasterData(): Promise<void> {
  if (!hasAuthToken()) return

  const version = sessionVersion
  commit({ isLoading: true, error: null })
  try {
    const canReadHistory =
      canClinic(getPermissionUser(), 'billing.invoice.read') ||
      canClinic(getPermissionUser(), 'billing.expense.read') ||
      canClinic(getPermissionUser(), 'billing.tariff.read')

    const [tariffs, expenses, backendHistory] = await Promise.all([
      canClinic(getPermissionUser(), 'billing.tariff.read') ? billingApi.getTariffs() : [],
      canClinic(getPermissionUser(), 'billing.expense.read') ? billingApi.getExpenses() : [],
      canReadHistory ? billingApi.getFinancialHistory().catch(() => null) : null,
    ])

    if (version !== sessionVersion) return
    const mappedServices: ServicePrice[] = tariffs.map((t: BackendTariff) => ({
      id: t.id,
      name: t.name,
      category: t.category || 'General',
      price: Number(t.standardFee) || 0,
      offerPrice: t.offerPrice ? Number(t.offerPrice) : undefined,
      gstClass: t.gstClass === 'TAXABLE' ? 'cosmetic' : 'treatment',
      active: t.isActive,
    }))

    const mappedExpenses: ExpenseRecord[] = expenses.map((e: BackendExpense) => ({
      id: e.expenseNumber || e.id,
      backendId: e.id,
      date: e.date ? e.date.slice(0, 10) : new Date().toISOString().slice(0, 10),
      category: mapBackendCategoryToFrontend(e.category),
      description: e.description,
      vendor: e.vendor || undefined,
      amount: Number(e.amount) || 0,
      mode: toFrontendMode(e.mode) as PaymentMode,
      status: e.status || 'ACTIVE',
      voidedAt: e.voidedAt || undefined,
      voidedByName: e.voidedByName || undefined,
      voidReason: e.voidReason || undefined,
      createdAt: e.createdAt || new Date().toISOString(),
    }))

    const mappedHistory: FinancialChangeEntry[] | undefined = Array.isArray(backendHistory)
      ? backendHistory.map((h: BackendFinancialChangeHistory) => ({
          id: h.id,
          entityType: h.entityType,
          entityId: h.entityId,
          entityReference: h.entityReference,
          action: h.action,
          previousValues: h.previousValues ?? null,
          newValues: h.newValues ?? null,
          reason: h.reason,
          actorName: h.actorName,
          actorRole: h.actorRole ?? null,
          createdAt: h.createdAt,
        }))
      : undefined

    commit({
      services: mappedServices,
      expenses: mappedExpenses,
      ...(mappedHistory ? { history: mappedHistory } : {}),
      isLoading: false,
      error: null,
    })
  } catch (err: any) {
    if (version !== sessionVersion) return
    console.warn('[billingStore] syncBillingMasterData failed:', err)
    commit({ isLoading: false, error: err.message || 'Failed to sync billing master data' })
  }
}

/**
 * Save or update service tariff with backend persistence.
 */
export async function saveService(
  service: Omit<ServicePrice, 'id'> & { id?: string; reason?: string },
) {
  const existing = service.id ? snapshot.services.find((s) => s.id === service.id) : undefined
  const editReason = service.reason?.trim() || ''

  if (existing && !editReason) {
    throw new Error('Please provide a reason for updating this service tariff.')
  }

  if (hasAuthToken()) {
    try {
      if (service.id && !service.id.startsWith('SRV-') && !service.id.startsWith('trt-')) {
        // Update existing backend tariff
        const updated = await billingApi.updateTariff(service.id, {
          name: service.name,
          category: service.category,
          standardFee: service.price,
          offerPrice: service.offerPrice,
          gstClass: service.gstClass === 'cosmetic' ? 'TAXABLE' : 'EXEMPT',
          gstRate: gstRateFor(service.gstClass),
          isActive: service.active,
          reason: editReason,
        })
        const mapped: ServicePrice = {
          id: updated.id,
          name: updated.name,
          category: updated.category,
          price: Number(updated.standardFee),
          offerPrice: updated.offerPrice ? Number(updated.offerPrice) : undefined,
          gstClass: updated.gstClass === 'TAXABLE' ? 'cosmetic' : 'treatment',
          active: updated.isActive,
        }
        const historyEntry = createLocalHistoryEntry({
          entityType: 'TARIFF',
          entityId: mapped.id,
          entityReference: mapped.name,
          action: 'UPDATED',
          previousValues: existing ? { name: existing.name, standardFee: existing.price, offerPrice: existing.offerPrice ?? null, gstClass: existing.gstClass } : null,
          newValues: { name: mapped.name, standardFee: mapped.price, offerPrice: mapped.offerPrice ?? null, gstClass: mapped.gstClass },
          reason: editReason,
        })
        commit({
          services: snapshot.services.map((s) => (s.id === service.id ? mapped : s)),
          history: [historyEntry, ...snapshot.history],
        })
        void syncBillingMasterData()
        return mapped
      } else {
        // Create new backend tariff
        const created = await billingApi.createTariff({
          name: service.name,
          category: service.category,
          standardFee: service.price,
          offerPrice: service.offerPrice,
          gstClass: service.gstClass === 'cosmetic' ? 'TAXABLE' : 'EXEMPT',
          gstRate: gstRateFor(service.gstClass),
          isActive: service.active,
        })
        const mapped: ServicePrice = {
          id: created.id,
          name: created.name,
          category: created.category,
          price: Number(created.standardFee),
          offerPrice: created.offerPrice ? Number(created.offerPrice) : undefined,
          gstClass: created.gstClass === 'TAXABLE' ? 'cosmetic' : 'treatment',
          active: created.isActive,
        }
        const historyEntry = createLocalHistoryEntry({
          entityType: 'TARIFF',
          entityId: mapped.id,
          entityReference: mapped.name,
          action: 'CREATED',
          previousValues: null,
          newValues: { name: mapped.name, standardFee: mapped.price, offerPrice: mapped.offerPrice ?? null, gstClass: mapped.gstClass },
          reason: 'Service tariff created',
        })
        commit({
          services: [...snapshot.services, mapped],
          history: [historyEntry, ...snapshot.history],
        })
        return mapped
      }
    } catch (err: any) {
      console.error('[billingStore] saveService error:', err)
      throw err
    }
  }

  // Fallback for offline / dev mock
  const fallbackId = service.id || `SRV-${Date.now().toString().slice(-8)}`
  const fallbackRecord: ServicePrice = {
    id: fallbackId,
    name: service.name,
    category: service.category,
    price: service.price,
    offerPrice: service.offerPrice,
    gstClass: service.gstClass,
    active: service.active,
  }
  const historyEntry = createLocalHistoryEntry({
    entityType: 'TARIFF',
    entityId: fallbackId,
    entityReference: fallbackRecord.name,
    action: existing ? 'UPDATED' : 'CREATED',
    previousValues: existing ? { name: existing.name, standardFee: existing.price, offerPrice: existing.offerPrice ?? null, gstClass: existing.gstClass } : null,
    newValues: { name: fallbackRecord.name, standardFee: fallbackRecord.price, offerPrice: fallbackRecord.offerPrice ?? null, gstClass: fallbackRecord.gstClass },
    reason: existing ? editReason : 'Service tariff created',
  })
  commit({
    services: existing
      ? snapshot.services.map((s) => (s.id === service.id ? fallbackRecord : s))
      : [...snapshot.services, fallbackRecord],
    history: [historyEntry, ...snapshot.history],
  })
  return fallbackRecord
}

/**
 * Toggle tariff active state with backend persistence.
 */
export async function toggleServiceActive(id: string, reason?: string) {
  const current = snapshot.services.find((s) => s.id === id)
  if (!current) return

  const nextActive = !current.active
  const toggleReason =
    reason?.trim() ||
    (nextActive ? 'Tariff reactivated for billing' : 'Tariff deactivated from active billing')
  const historyEntry = createLocalHistoryEntry({
    entityType: 'TARIFF',
    entityId: current.id,
    entityReference: current.name,
    action: nextActive ? 'REACTIVATED' : 'DEACTIVATED',
    previousValues: { isActive: current.active, standardFee: current.price },
    newValues: { isActive: nextActive, standardFee: current.price },
    reason: toggleReason,
  })

  // Optimistic update
  commit({
    services: snapshot.services.map((s) => (s.id === id ? { ...s, active: nextActive } : s)),
    history: [historyEntry, ...snapshot.history],
  })

  if (hasAuthToken() && !id.startsWith('SRV-') && !id.startsWith('trt-')) {
    try {
      await billingApi.toggleTariffActive(id, toggleReason)
    } catch (err) {
      console.warn('[billingStore] toggleTariffActive error, reverting:', err)
      // Revert optimistic update
      commit({
        services: snapshot.services.map((s) => (s.id === id ? { ...s, active: current.active } : s)),
        history: snapshot.history.filter((h) => h.id !== historyEntry.id),
      })
      throw err
    }
  }
}

/**
 * Add expense with backend persistence.
 */
export async function addExpense(expense: Omit<ExpenseRecord, 'id' | 'createdAt'>) {
  if (hasAuthToken()) {
    try {
      const created = await billingApi.createExpense({
        date: expense.date,
        category: mapFrontendCategoryToBackend(expense.category),
        description: expense.description,
        vendor: expense.vendor,
        amount: expense.amount,
        mode: toBackendMode(expense.mode),
      })

      const record: ExpenseRecord = {
        id: created.expenseNumber || created.id,
        backendId: created.id,
        date: created.date.slice(0, 10),
        category: mapBackendCategoryToFrontend(created.category),
        description: created.description,
        vendor: created.vendor || undefined,
        amount: Number(created.amount),
        mode: toFrontendMode(created.mode) as PaymentMode,
        status: created.status || 'ACTIVE',
        createdAt: created.createdAt,
      }
      const historyEntry = createLocalHistoryEntry({
        entityType: 'EXPENSE',
        entityId: created.id,
        entityReference: record.id,
        action: 'CREATED',
        previousValues: null,
        newValues: { amount: record.amount, description: record.description, category: record.category, status: 'ACTIVE' },
        reason: 'Expense recorded',
      })

      commit({
        expenses: [record, ...snapshot.expenses],
        history: [historyEntry, ...snapshot.history],
      })
      void syncBillingMasterData()
      return record
    } catch (err: any) {
      console.error('[billingStore] addExpense error:', err)
      throw err
    }
  }

  const record: ExpenseRecord = {
    ...expense,
    id: `EXP-${Date.now().toString().slice(-8)}`,
    status: 'ACTIVE',
    createdAt: new Date().toISOString(),
  }
  const historyEntry = createLocalHistoryEntry({
    entityType: 'EXPENSE',
    entityId: record.id,
    entityReference: record.id,
    action: 'CREATED',
    previousValues: null,
    newValues: { amount: record.amount, description: record.description, category: record.category, status: 'ACTIVE' },
    reason: 'Expense recorded',
  })
  commit({
    expenses: [record, ...snapshot.expenses],
    history: [historyEntry, ...snapshot.history],
  })
  return record
}

/**
 * Update an active expense while keeping immutable change history of previous & new values.
 */
export async function updateExpense(
  id: string,
  updates: {
    date?: string
    category?: ExpenseCategory
    description?: string
    vendor?: string
    amount?: number
    mode?: PaymentMode
    reason: string
  },
) {
  const cleanReason = updates.reason?.trim()
  if (!cleanReason) {
    throw new Error('Please provide a reason for editing this expense.')
  }

  const target = snapshot.expenses.find((e) => e.id === id || e.backendId === id)
  if (!target) {
    throw new Error('Expense record not found.')
  }
  if (target.status === 'VOID') {
    throw new Error('Voided expenses cannot be edited.')
  }

  const previousSnapshot = {
    date: target.date,
    category: target.category,
    description: target.description,
    vendor: target.vendor ?? null,
    amount: target.amount,
    mode: target.mode,
  }

  let nextRecord: ExpenseRecord = {
    ...target,
    date: updates.date ?? target.date,
    category: updates.category ?? target.category,
    description: updates.description?.trim() || target.description,
    vendor: updates.vendor !== undefined ? updates.vendor.trim() || undefined : target.vendor,
    amount: updates.amount !== undefined ? updates.amount : target.amount,
    mode: updates.mode ?? target.mode,
  }

  if (hasAuthToken() && target.backendId) {
    const updated = await billingApi.updateExpense(target.backendId, {
      ...(updates.date ? { date: updates.date } : {}),
      ...(updates.category ? { category: mapFrontendCategoryToBackend(updates.category) } : {}),
      ...(updates.description ? { description: updates.description.trim() } : {}),
      ...(updates.vendor !== undefined ? { vendor: updates.vendor.trim() } : {}),
      ...(updates.amount !== undefined ? { amount: updates.amount } : {}),
      ...(updates.mode ? { mode: toBackendMode(updates.mode) } : {}),
      reason: cleanReason,
    })

    nextRecord = {
      ...nextRecord,
      date: updated.date ? updated.date.slice(0, 10) : nextRecord.date,
      category: mapBackendCategoryToFrontend(updated.category),
      description: updated.description,
      vendor: updated.vendor || undefined,
      amount: Number(updated.amount),
      mode: toFrontendMode(updated.mode) as PaymentMode,
      status: updated.status || 'ACTIVE',
    }
  }

  const historyEntry = createLocalHistoryEntry({
    entityType: 'EXPENSE',
    entityId: target.backendId || target.id,
    entityReference: target.id,
    action: 'UPDATED',
    previousValues: previousSnapshot,
    newValues: {
      date: nextRecord.date,
      category: nextRecord.category,
      description: nextRecord.description,
      vendor: nextRecord.vendor ?? null,
      amount: nextRecord.amount,
      mode: nextRecord.mode,
    },
    reason: cleanReason,
  })

  commit({
    expenses: snapshot.expenses.map((e) => (e.id === target.id ? nextRecord : e)),
    history: [historyEntry, ...snapshot.history],
  })
  if (hasAuthToken() && target.backendId) void syncBillingMasterData()
  return nextRecord
}

/**
 * Mark an expense VOID instead of permanently deleting it; retains record and change history.
 */
export async function voidExpense(id: string, reason: string) {
  const cleanReason = reason?.trim()
  if (!cleanReason) {
    throw new Error('Please provide a reason before voiding this expense.')
  }

  const target = snapshot.expenses.find((e) => e.id === id || e.backendId === id)
  if (!target) {
    throw new Error('Expense record not found.')
  }
  if (target.status === 'VOID') {
    throw new Error('This expense is already voided and preserved for audit history.')
  }

  const actor = getBillingActor()
  const now = new Date().toISOString()

  if (hasAuthToken() && target.backendId) {
    const voided = await billingApi.voidExpense(target.backendId, cleanReason)
    const updatedRecord: ExpenseRecord = {
      ...target,
      status: 'VOID',
      voidedAt: voided.voidedAt || now,
      voidedByName: voided.voidedByName || actor.actorName,
      voidReason: voided.voidReason || cleanReason,
    }
    const historyEntry = createLocalHistoryEntry({
      entityType: 'EXPENSE',
      entityId: target.backendId,
      entityReference: target.id,
      action: 'VOIDED',
      previousValues: { amount: target.amount, description: target.description, status: 'ACTIVE' },
      newValues: { amount: target.amount, description: target.description, status: 'VOID', voidReason: updatedRecord.voidReason },
      reason: cleanReason,
    })
    commit({
      expenses: snapshot.expenses.map((e) => (e.id === target.id ? updatedRecord : e)),
      history: [historyEntry, ...snapshot.history],
    })
    void syncBillingMasterData()
    return updatedRecord
  }

  const updatedRecord: ExpenseRecord = {
    ...target,
    status: 'VOID',
    voidedAt: now,
    voidedByName: actor.actorName,
    voidReason: cleanReason,
  }
  const historyEntry = createLocalHistoryEntry({
    entityType: 'EXPENSE',
    entityId: target.id,
    entityReference: target.id,
    action: 'VOIDED',
    previousValues: { amount: target.amount, description: target.description, status: 'ACTIVE' },
    newValues: { amount: target.amount, description: target.description, status: 'VOID', voidReason: cleanReason },
    reason: cleanReason,
  })
  commit({
    expenses: snapshot.expenses.map((e) => (e.id === target.id ? updatedRecord : e)),
    history: [historyEntry, ...snapshot.history],
  })
  return updatedRecord
}

export async function deleteExpense(id: string, reason?: string) {
  return voidExpense(id, reason?.trim() || 'Expense marked void (retained for audit)')
}

/**
 * Initialize or switch clinic billing session
 */
export function initBillingSession(clinicId?: string) {
  sessionVersion++
  const key = clinicId ? `docmatrix_billing_${clinicId}` : storageKey()
  const loaded = loadFromStorage<{ services?: ServicePrice[]; expenses?: ExpenseRecord[]; history?: FinancialChangeEntry[] } | null>(
    key,
    null
  )
  snapshot = {
    services: hasAuthToken() && !canClinic(getPermissionUser(), 'billing.tariff.read') ? [] : Array.isArray(loaded?.services) ? loaded!.services : getSeedServices(),
    expenses: hasAuthToken() && !canClinic(getPermissionUser(), 'billing.expense.read') ? [] : Array.isArray(loaded?.expenses) ? loaded!.expenses : [],
    history: Array.isArray(loaded?.history) ? loaded!.history : [],
    isLoading: false,
    error: null,
  }
  listeners.forEach((l) => l())
}

/**
 * Clear clinic billing store on logout or account switch
 */
export function clearBillingStore() {
  sessionVersion++
  try {
    browserLocalStorage.removeItem(storageKey())
    browserLocalStorage.removeItem('docmatrix_v1_billing')
  } catch {}
  snapshot = {
    services: getSeedServices(),
    expenses: [],
    history: [],
    isLoading: false,
    error: null,
  }
  listeners.forEach((l) => l())
}

