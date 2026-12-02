export const AUTH_SESSION_CHANGED = 'docmatrix:auth-session-changed'
export const AUTH_SESSION_REFRESHED = 'docmatrix:auth-session-refreshed'

let sessionVersion = 0
export const getAuthSessionVersion = () => sessionVersion

export function notifyAuthSessionChanged() {
  sessionVersion++
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(AUTH_SESSION_CHANGED))
}

export function notifyAuthSessionRefreshed() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(AUTH_SESSION_REFRESHED))
}
