import { apiClient } from '@/services/apiClient'
import type { StaffRole } from '@/mocks/auth'

export interface BranchSummary {
  id: string
  name: string
}

export interface ClinicBranch {
  id: string
  name: string
  address?: string | null
  city?: string | null
  state?: string | null
  postalCode?: string | null
  phone?: string | null
  isPrimary: boolean
  isActive: boolean
  activeStaffCount: number
}

export interface CreateBranchPayload {
  name: string
  address?: string
  city?: string
  state?: string
  postalCode?: string
  phone?: string
}

export interface UpdateBranchPayload extends Partial<CreateBranchPayload> {
  isActive?: boolean
}

export interface StaffMemberItem {
  id: string
  fullName: string
  email: string
  phone?: string | null
  role: StaffRole
  isActive: boolean
  isPrimaryContact?: boolean
  createdAt?: string
  branchId?: string | null
  branch?: BranchSummary | null
}

export interface AssignableRole {
  value: StaffRole
  label: string
}

export interface CreateStaffPayload {
  fullName: string
  email: string
  phone?: string
  role: StaffRole
  password: string
  branchId?: string
}

export interface UpdateStaffPayload {
  fullName?: string
  phone?: string
  role?: StaffRole
  isActive?: boolean
  branchId?: string
}

export type BranchStaffFilter = 'ALL' | 'unassigned' | string

export function getHttpErrorStatus(error: unknown): number | null {
  if (!error || typeof error !== 'object') return null
  const raw = (error as { status?: unknown }).status
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : null
}

export function isClinicBranchRecord(value: unknown): value is ClinicBranch {
  if (!value || typeof value !== 'object') return false
  const record = value as Record<string, unknown>
  return typeof record.id === 'string' && typeof record.name === 'string'
}

function buildBranchCreateBody(payload: CreateBranchPayload): CreateBranchPayload {
  const body: CreateBranchPayload = {
    name: payload.name.trim(),
  }
  const optionalKeys = ['address', 'city', 'state', 'postalCode', 'phone'] as const
  for (const key of optionalKeys) {
    const val = payload[key]
    if (typeof val === 'string' && val.trim()) {
      body[key] = val.trim()
    }
  }
  return body
}

export interface BranchFormFieldValues {
  name: string
  phone?: string
  address?: string
  city?: string
  state?: string
  postalCode?: string
  isActive?: boolean
}

export function buildBranchUpdatePayload(
  values: BranchFormFieldValues,
  original: ClinicBranch,
): UpdateBranchPayload {
  const payload: UpdateBranchPayload = {}
  const nextName = values.name.trim()
  if (nextName && nextName !== (original.name || '').trim()) {
    payload.name = nextName
  }

  const optionalKeys = ['address', 'city', 'state', 'postalCode', 'phone'] as const
  for (const key of optionalKeys) {
    if (values[key] === undefined) continue
    const nextTrimmed = values[key]!.trim()
    const origTrimmed = (original[key] || '').trim()
    // Only send changed fields; untouched blank fields stay omitted, while previously
    // populated fields cleared by the user send "" rather than inventing null semantics.
    if (nextTrimmed !== origTrimmed) {
      payload[key] = nextTrimmed
    }
  }

  if (typeof values.isActive === 'boolean' && values.isActive !== original.isActive) {
    payload.isActive = values.isActive
  }
  return payload
}

function buildBranchUpdateBody(payload: UpdateBranchPayload): UpdateBranchPayload {
  const body: UpdateBranchPayload = {}
  if (typeof payload.name === 'string') {
    body.name = payload.name.trim()
  }
  const optionalKeys = ['address', 'city', 'state', 'postalCode', 'phone'] as const
  for (const key of optionalKeys) {
    if (payload[key] !== undefined && typeof payload[key] === 'string') {
      body[key] = payload[key]!.trim()
    }
  }
  if (typeof payload.isActive === 'boolean') {
    body.isActive = payload.isActive
  }
  return body
}

export async function getClinicBranches(): Promise<ClinicBranch[]> {
  const res = await apiClient.get<unknown[]>('/clinics/my-clinic/branches')
  if (!Array.isArray(res)) return []
  return res.filter(isClinicBranchRecord)
}

export async function createClinicBranch(payload: CreateBranchPayload): Promise<ClinicBranch> {
  return apiClient.post<ClinicBranch>('/clinics/my-clinic/branches', buildBranchCreateBody(payload))
}

export async function updateClinicBranch(branchId: string, payload: UpdateBranchPayload): Promise<ClinicBranch> {
  return apiClient.patch<ClinicBranch>(
    `/clinics/my-clinic/branches/${encodeURIComponent(branchId)}`,
    buildBranchUpdateBody(payload),
  )
}

export async function getClinicStaff(branchFilter?: BranchStaffFilter): Promise<StaffMemberItem[]> {
  if (branchFilter && branchFilter !== 'ALL') {
    return apiClient.get<StaffMemberItem[]>('/clinics/my-clinic/staff', { branchId: branchFilter })
  }
  return apiClient.get<StaffMemberItem[]>('/clinics/my-clinic/staff')
}

export async function getAssignableStaffRoles(): Promise<AssignableRole[]> {
  const res = await apiClient.get<AssignableRole[]>('/clinics/my-clinic/staff/roles')
  return Array.isArray(res) ? res : []
}

export async function createClinicStaffMember(payload: CreateStaffPayload): Promise<StaffMemberItem> {
  const body: CreateStaffPayload = {
    fullName: payload.fullName,
    email: payload.email,
    phone: payload.phone,
    role: payload.role,
    password: payload.password,
  }
  // Organization Admins are clinic-wide and must never carry a branchId.
  if (payload.role !== 'ORGANIZATION_ADMIN' && payload.branchId && payload.branchId.trim()) {
    body.branchId = payload.branchId.trim()
  }
  return apiClient.post<StaffMemberItem>('/clinics/my-clinic/staff', body)
}

export async function updateClinicStaffMember(
  staffId: string,
  payload: UpdateStaffPayload,
): Promise<StaffMemberItem> {
  const body: UpdateStaffPayload = {}
  if (payload.fullName !== undefined) body.fullName = payload.fullName
  if (payload.phone !== undefined) body.phone = payload.phone
  if (payload.role !== undefined) body.role = payload.role
  if (payload.isActive !== undefined) body.isActive = payload.isActive
  if (payload.role !== 'ORGANIZATION_ADMIN' && payload.branchId && payload.branchId.trim()) {
    body.branchId = payload.branchId.trim()
  }
  return apiClient.patch<StaffMemberItem>(
    `/clinics/my-clinic/staff/${encodeURIComponent(staffId)}`,
    body,
  )
}

export async function deleteClinicStaffMember(staffId: string): Promise<void> {
  await apiClient.delete(`/clinics/my-clinic/staff/${encodeURIComponent(staffId)}`)
}
