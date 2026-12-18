export const AUTH_SESSION_CHANGED = 'docmatrix:auth-session-changed'
export const AUTH_SESSION_REFRESHED = 'docmatrix:auth-session-refreshed'
export const ACCESS_DENIED = 'docmatrix:access-denied'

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

export function notifyAuthSessionChanged() {
  sessionVersion++
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(AUTH_SESSION_CHANGED))
}

/** A signed-in request was refused (403); the app re-reads the profile in case the role or branch changed. */
export function notifyAccessDenied() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(ACCESS_DENIED))
}

export function notifyAuthSessionRefreshed() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(AUTH_SESSION_REFRESHED))
}
