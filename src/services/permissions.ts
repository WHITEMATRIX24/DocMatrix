import { browserLocalStorage, browserSessionStorage } from '@/services/browserStorage';
import { findDemoUserById, type StaffRole } from '@/mocks/auth'

const admins: StaffRole[] = ['ORGANIZATION_ADMIN', 'BRANCH_ADMIN']
const clinicians: StaffRole[] = [...admins, 'DOCTOR', 'NURSE']
const intake: StaffRole[] = [...clinicians, 'RECEPTIONIST']
const billing: StaffRole[] = [...admins, 'DOCTOR', 'RECEPTIONIST', 'ACCOUNTANT']
export const OPERATION_ROLES = {
  'appointment.read': intake,
  'appointment.schedule': [...admins, 'DOCTOR', 'RECEPTIONIST'],
  'appointment.check_in': intake,
  'appointment.consult': ['DOCTOR'],
  'clinical.read': clinicians,
  'clinical.write': ['DOCTOR'],
  'treatment.read': clinicians,
  'treatment.write': [...admins, 'DOCTOR'],
  'patient.read': [...intake, 'ACCOUNTANT'],
  'patient.write': intake,
  'document.read': intake,
  'document.write': intake,
  'document.delete': admins,
  'consent.read': intake,
  'consent.write': intake,
  'consent.verify': [...admins, 'DOCTOR'],
  'consent.template.manage': admins,
  'inventory.read': [...intake, 'PHARMACIST', 'ACCOUNTANT'],
  'billing.invoice.read': billing,
  'billing.invoice.create': billing,
  'billing.tariff.read': billing,
  'billing.expense.read': [...admins, 'RECEPTIONIST', 'ACCOUNTANT'],
  'report.financial': [...admins, 'ACCOUNTANT'],
  'report.clinical': [...clinicians, 'ACCOUNTANT'],
  'report.follow_up': intake,
} satisfies Record<string, readonly string[]>
export type ClinicOperation = keyof typeof OPERATION_ROLES
export interface PermissionUser {
  role?: string
  clinicId?: string
  isPlatformAdmin?: boolean
  isPrimaryContact?: boolean
  canPractice?: boolean
  branchId?: string | null
  multiBranch?: boolean
}

/**
 * Organization-wide feature routes restricted for Branch Admins once a clinic
 * operates more than one active branch.
 */
export const MULTI_BRANCH_RESTRICTED_FEATURE_IDS = [
  'set.data',
  'set.activity',
  'set.clinic',
  'set.privacy',
  'set.clinical-config',
  'set.consent-templates',
  'set.plan',
] as const

export function isMultiBranchRestrictedBranchAdmin(user?: PermissionUser | null): boolean {
  return user?.role === 'BRANCH_ADMIN' && user?.multiBranch === true
}

export function isFeatureRestrictedForUser(featureId: string, user?: PermissionUser | null): boolean {
  if (!isMultiBranchRestrictedBranchAdmin(user)) return false
  return (MULTI_BRANCH_RESTRICTED_FEATURE_IDS as readonly string[]).includes(featureId)
}

/** The API's machine-readable reason for refusing a Branch Admin who has no branch. */
export const BRANCH_ASSIGNMENT_REQUIRED = 'BRANCH_ASSIGNMENT_REQUIRED'

/**
 * True only when the API itself said the branch assignment is missing. A bare 403 is not
 * enough: it also means a restricted action, a role limit or a suspended clinic.
 */
export function isBranchAssignmentRequiredError(error: unknown): boolean {
  const e = error as { status?: unknown; code?: unknown } | null
  return Boolean(e) && e!.status === 403 && e!.code === BRANCH_ASSIGNMENT_REQUIRED
}

export function isBranchAdminWithoutBranch(user?: PermissionUser | null): boolean {
  return user?.role === 'BRANCH_ADMIN' && !user?.branchId
}

// Read session storage directly to avoid circular dependencies between auth and stores.
export function getPermissionUser(): PermissionUser | null {
  try {
    const raw = browserSessionStorage.getItem('docmatrix_auth_user') || browserLocalStorage.getItem('docmatrix_auth_user')
    if (raw) return JSON.parse(raw)
    const token = browserSessionStorage.getItem('docmatrix_auth_token') || browserLocalStorage.getItem('docmatrix_auth_token')
    if (token && !token.startsWith('demo-') && !token.startsWith('google-demo')) return null
    const demoId = browserSessionStorage.getItem('docmatrix-demo-session')
    return demoId ? findDemoUserById(demoId) || null : null
  } catch { return null }
}
export function canClinic(user: PermissionUser | null | undefined, operation: ClinicOperation): boolean {
  if (user?.clinicId && !user.isPlatformAdmin && user.role === 'ORGANIZATION_ADMIN' && user.isPrimaryContact && user.canPractice === true && ['clinical.write', 'appointment.consult'].includes(operation)) return true
  return !!user?.clinicId && user.isPlatformAdmin !== true &&
    (OPERATION_ROLES[operation] as readonly string[]).includes(user.role || '')
}
