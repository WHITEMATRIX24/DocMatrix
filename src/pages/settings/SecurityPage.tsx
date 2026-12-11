import { browserLocalStorage, browserSessionStorage } from '@/services/browserStorage';
import React, { useEffect, useState } from 'react'
import {
  ShieldCheck, Lock, Smartphone, Database, CheckCircle2,
  AlertCircle, Key, RefreshCw, LogOut, Laptop, Check, AlertTriangle
} from 'lucide-react'
import { apiClient } from '@/services/apiClient'

export const SecurityPage: React.FC = () => {
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [savingPassword, setSavingPassword] = useState(false)
  const [passwordFeedback, setPasswordFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null)
  const [terminatingSessions, setTerminatingSessions] = useState(false)
  const [sessionFeedback, setSessionFeedback] = useState<string | null>(null)

  // Parse current user from session / local storage
  const currentUser = (() => {
    try {
      const raw =
        (typeof browserSessionStorage !== 'undefined' ? browserSessionStorage.getItem('docmatrix_auth_user') : null) ||
        (typeof browserLocalStorage !== 'undefined' ? browserLocalStorage.getItem('docmatrix_auth_user') : null)
      return raw ? JSON.parse(raw) : null
    } catch {
      return null
    }
  })()

  const [mfaEnabled, setMfaEnabled] = useState<boolean>(Boolean(currentUser?.mfaEnabled))

  useEffect(() => {
    const token =
      (typeof browserSessionStorage !== 'undefined' ? browserSessionStorage.getItem('docmatrix_auth_token') : null) ||
      (typeof browserLocalStorage !== 'undefined' ? browserLocalStorage.getItem('docmatrix_auth_token') : null)
    if (!token) return
    let active = true
    apiClient.get<{ mfaEnabled?: boolean }>('/auth/me').then((profile) => {
      if (active && typeof profile?.mfaEnabled === 'boolean') {
        setMfaEnabled(profile.mfaEnabled)
      }
    }).catch(() => {})
    return () => { active = false }
  }, [])

  // Detect current client device
  const userAgent = typeof navigator !== 'undefined' ? navigator.userAgent : 'DocMatrix Secure Client'
  const isWindows = userAgent.includes('Windows')
  const isMac = userAgent.includes('Mac')
  const osName = isWindows ? 'Windows PC' : isMac ? 'macOS Device' : 'Desktop Browser'
  const browserName = userAgent.includes('Chrome') ? 'Google Chrome' : userAgent.includes('Firefox') ? 'Mozilla Firefox' : userAgent.includes('Safari') ? 'Safari' : 'Web Browser'

  const handlePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setPasswordFeedback(null)

    if (newPassword.length < 12 || new TextEncoder().encode(newPassword).length > 72) {
      setPasswordFeedback({ type: 'error', message: 'New password must be at least 12 characters and at most 72 UTF-8 bytes.' })
      return
    }

    if (newPassword !== confirmPassword) {
      setPasswordFeedback({ type: 'error', message: 'New password and confirmation do not match.' })
      return
    }

    try {
      setSavingPassword(true)
      await apiClient.post('/auth/change-password', {
        currentPassword,
        newPassword
      })

      setPasswordFeedback({ type: 'success', message: 'Your password was changed successfully. Use it for your next login.' })
      setCurrentPassword('')
      setNewPassword('')
      setConfirmPassword('')
    } catch (err: any) {
      setPasswordFeedback({
        type: 'error',
        message: err?.message || 'Failed to change password. Please ensure your current password is correct.'
      })
    } finally {
      setSavingPassword(false)
    }
  }

  const handleTerminateOtherSessions = async () => {
    try {
      setTerminatingSessions(true)
      await apiClient.post('/auth/revoke-sessions')
      setSessionFeedback('All other active browser sessions and device tokens have been revoked on the server.')
      setTimeout(() => setSessionFeedback(null), 5000)
    } catch {
      setSessionFeedback('Session revocation failed. Please try again.')
      setTimeout(() => setSessionFeedback(null), 5000)
    } finally {
      setTerminatingSessions(false)
    }
  }

  return (
    <div className="dmx-settings-shell" style={{ maxWidth: '1000px', margin: '0 auto', fontFamily: 'inherit' }} data-testid="feature-page-set.security">
      <p><a href="/account-security">Set up two-step verification and verify email</a></p>
      {/* Header */}
      <header style={{ marginBottom: '24px' }}>
        <span style={{ fontSize: '11px', fontWeight: 700, letterSpacing: '0.06em', color: 'var(--teal-primary, #008891)', textTransform: 'uppercase' }}>
          CLINIC SETTINGS &amp; ADMINISTRATION
        </span>
        <h1 style={{ fontSize: '24px', fontWeight: 700, margin: '4px 0', color: 'var(--text-strong, #0f172a)' }}>
          Security &amp; Device Verification
        </h1>
        <p style={{ margin: 0, color: 'var(--text-muted, #64748b)', fontSize: '14px' }}>
          Manage your account credentials, authorized devices, and review database recovery requirements.
        </p>
      </header>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(320px, 100%), 1fr))', gap: '24px' }}>
        {/* Left Column: Change Password */}
        <div>
          <div style={{
            background: 'var(--surface-raised, #ffffff)',
            border: '1px solid var(--line, #e2e8f0)',
            borderRadius: '12px',
            padding: '24px',
            marginBottom: '24px',
            boxShadow: '0 1px 3px rgba(0,0,0,0.04)'
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '16px' }}>
              <Key size={20} color="var(--teal-primary, #008891)" />
              <h2 style={{ fontSize: '16px', fontWeight: 700, margin: 0, color: 'var(--text-strong, #0f172a)' }}>
                Change Password
              </h2>
            </div>

            {passwordFeedback && (
              <div style={{
                padding: '12px 14px',
                borderRadius: '8px',
                marginBottom: '16px',
                fontSize: '13.5px',
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
                background: passwordFeedback.type === 'success' ? 'rgba(5, 150, 105, 0.12)' : 'rgba(220, 38, 38, 0.12)',
                border: `1px solid ${passwordFeedback.type === 'success' ? 'rgba(5, 150, 105, 0.3)' : 'rgba(220, 38, 38, 0.3)'}`,
                color: passwordFeedback.type === 'success' ? 'var(--tone-green, #059669)' : 'var(--tone-red, #dc2626)'
              }}>
                {passwordFeedback.type === 'success' ? <CheckCircle2 size={16} /> : <AlertCircle size={16} />}
                <span>{passwordFeedback.message}</span>
              </div>
            )}

            <form onSubmit={handlePasswordSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
              <div>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: 'var(--text-strong, #334155)', marginBottom: '5px' }}>
                  Current Password *
                </label>
                <input
                  type="password"
                  required
                  placeholder="Enter current password"
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  style={{
                    width: '100%',
                    padding: '9px 12px',
                    borderRadius: '6px',
                    border: '1px solid var(--line-strong, #cbd5e1)',
                    background: 'var(--surface-sunken, #ffffff)',
                    color: 'var(--text-strong, #0f172a)',
                    fontSize: '14px',
                    boxSizing: 'border-box'
                  }}
                />
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: 'var(--text-strong, #334155)', marginBottom: '5px' }}>
                  New Password *
                </label>
                <input
                  type="password"
                  required
                  placeholder="Minimum 12 characters"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  style={{
                    width: '100%',
                    padding: '9px 12px',
                    borderRadius: '6px',
                    border: '1px solid var(--line-strong, #cbd5e1)',
                    background: 'var(--surface-sunken, #ffffff)',
                    color: 'var(--text-strong, #0f172a)',
                    fontSize: '14px',
                    boxSizing: 'border-box'
                  }}
                />
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: 'var(--text-strong, #334155)', marginBottom: '5px' }}>
                  Confirm New Password *
                </label>
                <input
                  type="password"
                  required
                  placeholder="Re-enter new password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  style={{
                    width: '100%',
                    padding: '9px 12px',
                    borderRadius: '6px',
                    border: '1px solid var(--line-strong, #cbd5e1)',
                    background: 'var(--surface-sunken, #ffffff)',
                    color: 'var(--text-strong, #0f172a)',
                    fontSize: '14px',
                    boxSizing: 'border-box'
                  }}
                />
              </div>

              {/* Strength indicators */}
              <div style={{
                background: 'var(--surface-alt, #f8fafc)',
                border: '1px solid var(--line, #e2e8f0)',
                padding: '10px 14px',
                borderRadius: '6px',
                fontSize: '12px',
                color: 'var(--text-muted, #64748b)'
              }}>
                <div style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                  marginBottom: '4px',
                  color: newPassword.length >= 12 && new TextEncoder().encode(newPassword).length <= 72 ? 'var(--tone-green, #059669)' : 'var(--text-muted, #64748b)'
                }}>
                  <Check size={13} /> At least 12 characters
                </div>
                <div style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                  color: newPassword && confirmPassword && newPassword === confirmPassword ? 'var(--tone-green, #059669)' : 'var(--text-muted, #64748b)'
                }}>
                  <Check size={13} /> Passwords match
                </div>
              </div>

              <button
                type="submit"
                disabled={savingPassword}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '8px',
                  padding: '10px 18px',
                  borderRadius: '8px',
                  fontSize: '14px',
                  fontWeight: 600,
                  background: 'var(--teal-primary, #008891)',
                  color: '#ffffff',
                  border: 'none',
                  cursor: savingPassword ? 'wait' : 'pointer',
                  marginTop: '4px'
                }}
              >
                {savingPassword ? <RefreshCw size={16} className="animate-spin" /> : <Lock size={16} />}
                {savingPassword ? 'Updating Password...' : 'Update Password'}
              </button>
            </form>
          </div>

          {/* MFA / 2FA Status Card */}
          <div style={{
            background: 'var(--surface-raised, #ffffff)',
            border: '1px solid var(--line, #e2e8f0)',
            borderRadius: '12px',
            padding: '24px',
            boxShadow: '0 1px 3px rgba(0,0,0,0.04)'
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '12px' }}>
              <Smartphone size={20} color="var(--teal-primary, #008891)" />
              <h2 style={{ fontSize: '16px', fontWeight: 700, margin: 0, color: 'var(--text-strong, #0f172a)' }}>
                Two-Factor Authentication (2FA)
              </h2>
            </div>
            <p style={{ fontSize: '13.5px', color: 'var(--text-muted, #64748b)', lineHeight: 1.5, margin: '0 0 16px 0' }}>
              DocMatrix supports multi-factor authentication via TOTP authenticator apps (Google Authenticator, Microsoft Authenticator) and WhatsApp OTP verification for staff logins.
            </p>
            <div style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '12px 16px',
              background: 'var(--surface-alt, #f8fafc)',
              border: '1px solid var(--line, #e2e8f0)',
              borderRadius: '8px'
            }}>
              <div>
                <span style={{ fontSize: '13px', fontWeight: 600, color: 'var(--text-strong, #0f172a)', display: 'block' }}>Authenticator App (TOTP)</span>
                <span style={{ fontSize: '12px', color: 'var(--text-muted, #64748b)' }}>Secondary verification code required upon login</span>
              </div>
              <span style={{
                fontSize: '11px',
                fontWeight: 700,
                color: mfaEnabled ? 'var(--tone-green, #059669)' : 'var(--text-muted, #64748b)',
                background: mfaEnabled ? 'rgba(5, 150, 105, 0.12)' : 'var(--surface-sunken, #f1f5f9)',
                border: mfaEnabled ? '1px solid rgba(5, 150, 105, 0.25)' : '1px solid var(--line, #cbd5e1)',
                padding: '3px 8px',
                borderRadius: '4px'
              }}>
                {mfaEnabled ? 'Enabled' : 'Not enabled'}
              </span>
            </div>
          </div>
        </div>

        {/* Right Column: Active Devices & Backup */}
        <div>
          {/* Active Devices & Sessions */}
          <div style={{
            background: 'var(--surface-raised, #ffffff)',
            border: '1px solid var(--line, #e2e8f0)',
            borderRadius: '12px',
            padding: '24px',
            marginBottom: '24px',
            boxShadow: '0 1px 3px rgba(0,0,0,0.04)'
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '16px' }}>
              <Laptop size={20} color="var(--teal-primary, #008891)" />
              <h2 style={{ fontSize: '16px', fontWeight: 700, margin: 0, color: 'var(--text-strong, #0f172a)' }}>
                Active Session &amp; Verified Devices
              </h2>
            </div>

            {sessionFeedback && (
              <div style={{
                padding: '10px 14px',
                borderRadius: '6px',
                background: 'rgba(5, 150, 105, 0.12)',
                border: '1px solid rgba(5, 150, 105, 0.3)',
                color: 'var(--tone-green, #059669)',
                fontSize: '13px',
                marginBottom: '14px'
              }}>
                {sessionFeedback}
              </div>
            )}

            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', marginBottom: '18px' }}>
              {/* Current Device */}
              <div style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '14px',
                border: '1px solid var(--teal-primary, #008891)',
                background: 'var(--teal-tint, rgba(0, 136, 145, 0.05))',
                borderRadius: '8px'
              }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                  <div style={{
                    width: '36px',
                    height: '36px',
                    borderRadius: '8px',
                    background: 'var(--teal-primary, #008891)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    color: '#fff'
                  }}>
                    <Laptop size={18} />
                  </div>
                  <div>
                    <div style={{ fontSize: '13.5px', fontWeight: 600, color: 'var(--text-strong, #0f172a)' }}>
                      {browserName} on {osName}
                    </div>
                    <div style={{ fontSize: '12px', color: 'var(--text-muted, #64748b)' }}>
                      Current active session • Signed in as {currentUser?.fullName || 'Staff Member'}
                    </div>
                  </div>
                </div>
                <span style={{
                  fontSize: '11px',
                  fontWeight: 700,
                  color: 'var(--tone-green, #065f46)',
                  background: 'rgba(16, 185, 129, 0.15)',
                  border: '1px solid rgba(16, 185, 129, 0.3)',
                  padding: '2px 8px',
                  borderRadius: '9999px'
                }}>
                  This Device
                </span>
              </div>
            </div>

            <button
              type="button"
              disabled={terminatingSessions}
              onClick={handleTerminateOtherSessions}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '8px',
                padding: '8px 14px',
                borderRadius: '6px',
                fontSize: '13px',
                fontWeight: 500,
                background: 'rgba(239, 68, 68, 0.1)',
                border: '1px solid rgba(239, 68, 68, 0.25)',
                color: 'var(--tone-red, #dc2626)',
                cursor: 'pointer'
              }}
            >
              <LogOut size={14} />
              {terminatingSessions ? 'Terminating...' : 'Terminate All Other Sessions'}
            </button>
          </div>

          {/* Database Backup & Disaster Recovery */}
          <div style={{
            background: 'var(--surface-raised, #ffffff)',
            border: '1px solid var(--line, #e2e8f0)',
            borderRadius: '12px',
            padding: '24px',
            boxShadow: '0 1px 3px rgba(0,0,0,0.04)'
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '14px' }}>
              <Database size={20} color="var(--teal-primary, #008891)" />
              <h2 style={{ fontSize: '16px', fontWeight: 700, margin: 0, color: 'var(--text-strong, #0f172a)' }}>
                Database recovery verification
              </h2>
            </div>

            <p style={{ fontSize: '13.5px', color: 'var(--text-muted, #64748b)', lineHeight: 1.5, margin: '0 0 16px 0' }}>
              Recovery status must be verified by your deployment administrator. This page does not monitor provider backups, retention, encryption settings or restore drills.
            </p>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              <div style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                padding: '10px 14px',
                background: 'var(--surface-alt, #f8fafc)',
                border: '1px solid var(--line, #e2e8f0)',
                borderRadius: '6px'
              }}>
                <span style={{ fontSize: '13px', color: 'var(--text-muted, #334155)' }}>Backup Engine</span>
                <span style={{ fontSize: '13px', fontWeight: 600, color: 'var(--text-strong, #0f172a)' }}>Not verified</span>
              </div>

              <div style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                padding: '10px 14px',
                background: 'var(--surface-alt, #f8fafc)',
                border: '1px solid var(--line, #e2e8f0)',
                borderRadius: '6px'
              }}>
                <span style={{ fontSize: '13px', color: 'var(--text-muted, #334155)' }}>Backup Frequency</span>
                <span style={{ fontSize: '13px', fontWeight: 600, color: 'var(--tone-green, #059669)' }}>Not verified</span>
              </div>

              <div style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                padding: '10px 14px',
                background: 'var(--surface-alt, #f8fafc)',
                border: '1px solid var(--line, #e2e8f0)',
                borderRadius: '6px'
              }}>
                <span style={{ fontSize: '13px', color: 'var(--text-muted, #334155)' }}>Encryption Standard</span>
                <span style={{ fontSize: '13px', fontWeight: 600, color: 'var(--text-strong, #0f172a)' }}>Verify with hosting provider</span>
              </div>

              <div style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                padding: '10px 14px',
                background: 'var(--surface-alt, #f8fafc)',
                border: '1px solid var(--line, #e2e8f0)',
                borderRadius: '6px'
              }}>
                <span style={{ fontSize: '13px', color: 'var(--text-muted, #334155)' }}>Retention Window</span>
                <span style={{ fontSize: '13px', fontWeight: 600, color: 'var(--text-strong, #0f172a)' }}>Not verified</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

export default SecurityPage
