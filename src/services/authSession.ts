import { browserLocalStorage, browserSessionStorage } from './browserStorage'

export const AUTH_SESSION_CHANGED = 'docmatrix:auth-session-changed'
export const AUTH_SESSION_REFRESHED = 'docmatrix:auth-session-refreshed'

let sessionVersion = 0
export const getAuthSessionVersion = () => sessionVersion

// Stable across token/display-name refreshes; changes with the security principal.
export function getAuthSessionIdentity() {
  try {
    const raw = browserSessionStorage.getItem('docmatrix_auth_user') || browserLocalStorage.getItem('docmatrix_auth_user')
    const user = raw ? JSON.parse(raw) : null
    const authenticated = Boolean(browserSessionStorage.getItem('docmatrix_auth_token') || browserLocalStorage.getItem('docmatrix_auth_token'))
    return JSON.stringify([authenticated, user?.id, user?.clinicId, user?.role, user?.isPlatformAdmin, user?.canPractice])
  } catch { return JSON.stringify([false, 'invalid-session']) }
}

export const getAuthSessionContext = () => JSON.stringify([sessionVersion, getAuthSessionIdentity()])

export function notifyAuthSessionRefreshed(previousIdentity = getAuthSessionIdentity()) {
  if (previousIdentity !== getAuthSessionIdentity()) return notifyAuthSessionChanged()
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(AUTH_SESSION_CHANGED))
    window.dispatchEvent(new Event(AUTH_SESSION_REFRESHED))
  }
}

export function notifyAuthSessionChanged() {
  sessionVersion++
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(AUTH_SESSION_CHANGED))
}
