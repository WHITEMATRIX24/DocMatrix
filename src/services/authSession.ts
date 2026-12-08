import { browserLocalStorage, browserSessionStorage } from './browserStorage'

export const AUTH_SESSION_CHANGED = 'docmatrix:auth-session-changed'
export const AUTH_SESSION_REFRESHED = 'docmatrix:auth-session-refreshed'

let sessionVersion = 0
let initialRestorePending = false
const initialRestoreListeners = new Set<() => void>()

export const getAuthSessionVersion = () => sessionVersion
export const isInitialSessionRestorePending = () => initialRestorePending

export function trackInitialSessionRestore<T>(promise: Promise<T>): Promise<T> {
  initialRestorePending = true
  return promise.finally(() => {
    initialRestorePending = false
    for (const listener of Array.from(initialRestoreListeners)) {
      try { listener() } catch { /* ignore listener errors */ }
    }
  })
}

export function onInitialSessionRestoreSettled(listener: () => void): () => void {
  initialRestoreListeners.add(listener)
  return () => { initialRestoreListeners.delete(listener) }
}

export function getSafeNextPath(rawNext: string | null | undefined): string {
  if (!rawNext) return '/dashboard'
  try {
    const decoded = decodeURIComponent(rawNext)
    if (!decoded.startsWith('/') || /[\\\x00-\x20\x7f]/.test(decoded)) return '/dashboard'
    const base = new URL('https://docmatrix.invalid')
    const target = new URL(decoded, base)
    if (target.origin === base.origin && !target.pathname.startsWith('//')) {
      return `${target.pathname}${target.search}${target.hash}`
    }
  } catch { /* fallback to dashboard */ }
  return '/dashboard'
}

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
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(AUTH_SESSION_CHANGED))
}

export function notifyAuthSessionChanged() {
  sessionVersion++
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(AUTH_SESSION_CHANGED))
}

export function notifyAuthSessionRefreshed() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(AUTH_SESSION_REFRESHED))
}
