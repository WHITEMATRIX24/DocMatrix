import React, { useEffect, useState } from 'react'
import { AlertCircle, Building2, RefreshCw, X } from 'lucide-react'
import type { ClinicBranch } from '@/services/branchStaffApi'

export interface BranchFormValues {
  name: string
  phone: string
  address: string
  city: string
  state: string
  postalCode: string
  isActive: boolean
}

export interface BranchFormModalProps {
  isOpen: boolean
  branch: ClinicBranch | null
  submitting: boolean
  error: string | null
  onClose: () => void
  onSubmit: (values: BranchFormValues) => Promise<void> | void
}

const EMPTY_VALUES: BranchFormValues = {
  name: '',
  phone: '',
  address: '',
  city: '',
  state: '',
  postalCode: '',
  isActive: true,
}

const inputStyle: React.CSSProperties = {
  width: '100%',
  padding: '10px 12px',
  borderRadius: '8px',
  border: '1px solid var(--line-strong, #cbd5e1)',
  background: 'var(--surface-base, #ffffff)',
  color: 'var(--text-strong, #0f172a)',
  fontSize: '13.5px',
  boxSizing: 'border-box',
  outline: 'none',
}

/**
 * Dialog for creating a clinic branch or editing branch details/active status.
 */
export const BranchFormModal: React.FC<BranchFormModalProps> = ({
  isOpen,
  branch,
  submitting,
  error,
  onClose,
  onSubmit,
}) => {
  const [values, setValues] = useState<BranchFormValues>(EMPTY_VALUES)

  useEffect(() => {
    if (!isOpen) return
    if (branch) {
      setValues({
        name: branch.name || '',
        phone: branch.phone || '',
        address: branch.address || '',
        city: branch.city || '',
        state: branch.state || '',
        postalCode: branch.postalCode || '',
        isActive: branch.isActive,
      })
    } else {
      setValues(EMPTY_VALUES)
    }
  }, [isOpen, branch])

  if (!isOpen) return null

  const isEdit = Boolean(branch)
  const cannotDeactivatePrimary = Boolean(branch?.isPrimary)
  const hasActiveStaff = Boolean(branch && branch.activeStaffCount > 0)

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (submitting || !values.name.trim()) return
    void onSubmit(values)
  }

  return (
    <div style={{
      position: 'fixed',
      inset: 0,
      background: 'rgba(15, 23, 42, 0.65)',
      backdropFilter: 'blur(6px)',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      zIndex: 1000,
      padding: '20px',
    }}>
      <div style={{
        background: 'var(--surface-raised, #ffffff)',
        border: '1px solid var(--line, #e2e8f0)',
        borderRadius: '16px',
        maxWidth: '520px',
        width: '100%',
        padding: '24px 26px',
        boxShadow: '0 20px 25px -5px rgba(15, 23, 42, 0.18), 0 8px 10px -6px rgba(15, 23, 42, 0.1)',
      }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '18px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
            <div style={{
              width: '40px',
              height: '40px',
              borderRadius: '10px',
              background: 'rgba(0, 136, 145, 0.1)',
              border: '1px solid rgba(0, 136, 145, 0.2)',
              color: 'var(--teal-primary, #008891)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
            }}>
              <Building2 size={18} />
            </div>
            <div>
              <h2 style={{ fontSize: '18px', fontWeight: 700, color: 'var(--text-strong, #0f172a)', margin: 0 }}>
                {isEdit ? 'Edit Branch' : 'Create Branch'}
              </h2>
              <p style={{ margin: '2px 0 0', fontSize: '12.5px', color: 'var(--text-muted, #64748b)' }}>
                {isEdit
                  ? 'Update branch contact details or active availability.'
                  : 'Add a new clinic location for assigning staff members.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            aria-label="Close branch dialog"
            style={{
              background: 'var(--surface-alt, #f1f5f9)',
              border: 'none',
              color: 'var(--text-muted, #64748b)',
              width: '30px',
              height: '30px',
              borderRadius: '8px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
            }}
          >
            <X size={16} />
          </button>
        </div>

        {error && (
          <div
            role="alert"
            style={{
              padding: '10px 12px',
              borderRadius: '8px',
              marginBottom: '14px',
              fontSize: '13px',
              background: 'rgba(220, 38, 38, 0.1)',
              border: '1px solid rgba(220, 38, 38, 0.28)',
              color: 'var(--tone-red, #991b1b)',
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
            }}
          >
            <AlertCircle size={15} />
            <span>{error}</span>
          </div>
        )}

        <form
          role="dialog"
          aria-label={isEdit ? 'Edit branch' : 'Create branch'}
          onSubmit={handleSubmit}
          style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}
        >
          <div style={{ display: 'grid', gridTemplateColumns: '1.2fr 1fr', gap: '12px' }}>
            <div>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: 'var(--text-strong, #334155)', marginBottom: '5px' }}>
                Branch Name <span style={{ color: '#ef4444' }}>*</span>
              </label>
              <input
                type="text"
                required
                aria-label="Branch name"
                placeholder="e.g. Indiranagar Wing"
                value={values.name}
                onChange={(e) => setValues({ ...values, name: e.target.value })}
                style={inputStyle}
              />
            </div>
            <div>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: 'var(--text-strong, #334155)', marginBottom: '5px' }}>
                Phone
              </label>
              <input
                type="tel"
                aria-label="Branch phone"
                placeholder="e.g. +91 80 4111 2200"
                value={values.phone}
                onChange={(e) => setValues({ ...values, phone: e.target.value })}
                style={inputStyle}
              />
            </div>
          </div>

          <div>
            <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: 'var(--text-strong, #334155)', marginBottom: '5px' }}>
              Address
            </label>
            <input
              type="text"
              aria-label="Branch address"
              placeholder="Street address"
              value={values.address}
              onChange={(e) => setValues({ ...values, address: e.target.value })}
              style={inputStyle}
            />
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 0.9fr', gap: '10px' }}>
            <div>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: 'var(--text-strong, #334155)', marginBottom: '5px' }}>
                City
              </label>
              <input
                type="text"
                aria-label="Branch city"
                placeholder="Bengaluru"
                value={values.city}
                onChange={(e) => setValues({ ...values, city: e.target.value })}
                style={inputStyle}
              />
            </div>
            <div>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: 'var(--text-strong, #334155)', marginBottom: '5px' }}>
                State
              </label>
              <input
                type="text"
                aria-label="Branch state"
                placeholder="Karnataka"
                value={values.state}
                onChange={(e) => setValues({ ...values, state: e.target.value })}
                style={inputStyle}
              />
            </div>
            <div>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: 'var(--text-strong, #334155)', marginBottom: '5px' }}>
                Postal Code
              </label>
              <input
                type="text"
                aria-label="Branch postal code"
                placeholder="560038"
                value={values.postalCode}
                onChange={(e) => setValues({ ...values, postalCode: e.target.value })}
                style={inputStyle}
              />
            </div>
          </div>

          {isEdit && branch && (
            <div style={{
              marginTop: '4px',
              padding: '10px 12px',
              borderRadius: '8px',
              background: 'var(--surface-alt, #f8fafc)',
              border: '1px solid var(--line, #e2e8f0)',
              display: 'flex',
              flexDirection: 'column',
              gap: '6px',
            }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px' }}>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', fontSize: '13px', fontWeight: 600, color: 'var(--text-strong, #0f172a)', cursor: cannotDeactivatePrimary ? 'not-allowed' : 'pointer' }}>
                  <input
                    type="checkbox"
                    aria-label="Branch active status"
                    disabled={cannotDeactivatePrimary}
                    checked={values.isActive}
                    onChange={(e) => setValues({ ...values, isActive: e.target.checked })}
                  />
                  <span>Active branch</span>
                </label>
                <span style={{ fontSize: '12px', color: 'var(--text-muted, #64748b)' }}>
                  Active staff: <strong>{branch.activeStaffCount}</strong>
                </span>
              </div>
              {cannotDeactivatePrimary && (
                <span style={{ fontSize: '11.5px', color: 'var(--text-muted, #64748b)' }}>
                  The primary branch cannot be deactivated.
                </span>
              )}
              {!cannotDeactivatePrimary && hasActiveStaff && (
                <span style={{ fontSize: '11.5px', color: 'var(--tone-amber, #92400e)' }}>
                  This branch currently has {branch.activeStaffCount} active staff member(s). Reassign or deactivate them before deactivating the branch.
                </span>
              )}
            </div>
          )}

          <div style={{ display: 'flex', gap: '10px', marginTop: '10px' }}>
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              style={{
                flex: 1,
                padding: '10px 16px',
                borderRadius: '8px',
                border: '1px solid var(--line-strong, #cbd5e1)',
                background: 'var(--surface-base, #ffffff)',
                color: 'var(--text-strong, #334155)',
                fontSize: '13.5px',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting || !values.name.trim()}
              style={{
                flex: 1.2,
                padding: '10px 18px',
                borderRadius: '8px',
                border: 'none',
                background: submitting || !values.name.trim()
                  ? 'var(--line-strong, #cbd5e1)'
                  : 'var(--teal-primary, #008891)',
                color: '#ffffff',
                fontSize: '13.5px',
                fontWeight: 600,
                cursor: submitting ? 'not-allowed' : 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '6px',
              }}
            >
              {submitting ? (
                <>
                  <RefreshCw size={14} className="spin" />
                  <span>{isEdit ? 'Saving...' : 'Creating...'}</span>
                </>
              ) : (
                isEdit ? 'Save Branch' : 'Save New Branch'
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
