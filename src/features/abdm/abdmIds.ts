// Client-side checks that mirror the backend DTO rules (backend/src/abdm/facility
// and backend/src/clinics/dto/update-staff.dto.ts). The server is the authority;
// these only give quick feedback. Formats are unconfirmed against ABDM docs.
export const HFR_ID_PATTERN = /^[A-Za-z0-9_-]{3,50}$/;
export const HIP_ID_PATTERN = /^[A-Za-z0-9_.-]{2,100}$/;
export const BRIDGE_ID_PATTERN = /^[A-Za-z0-9_.-]{2,100}$/;
export const HPR_ID_PATTERN = /^[A-Za-z0-9@._-]{3,100}$/;

export const HPR_ELIGIBLE_ROLES = ['DOCTOR', 'ORGANIZATION_ADMIN', 'BRANCH_ADMIN'] as const;

export const isHprEligibleRole = (role: string): boolean =>
  (HPR_ELIGIBLE_ROLES as readonly string[]).includes(role);

export function validateHfrId(value: string): string | null {
  return HFR_ID_PATTERN.test(value.trim()) ? null : 'HFR facility ID must be 3-50 letters, digits, "_" or "-".';
}
export function validateHipId(value: string): string | null {
  return HIP_ID_PATTERN.test(value.trim()) ? null : 'HIP ID must be 2-100 letters, digits, ".", "_" or "-".';
}
export function validateBridgeId(value: string): string | null {
  const v = value.trim();
  if (!v) return null;
  return BRIDGE_ID_PATTERN.test(v) ? null : 'Bridge ID must be 2-100 letters, digits, ".", "_" or "-".';
}
export function validateHprId(value: string): string | null {
  const v = value.trim();
  if (!v) return null;
  return HPR_ID_PATTERN.test(v) ? null : 'HPR ID must be 3-100 letters, digits, "@", ".", "_" or "-".';
}
