import React from 'react'
import { Building2, Edit2, MapPin, Phone, Plus, ShieldAlert, Users } from 'lucide-react'
import type { ClinicBranch } from '@/services/branchStaffApi'

export interface BranchManagementSectionProps {
  branches: ClinicBranch[]
  selectedBranch: string
  isOrgAdmin: boolean
  isBranchAdmin: boolean
  branchAccessDenied: boolean
  branchAccessMessage: string | null
  loading: boolean
  onSelectBranchFilter: (branchFilter: string) => void
  onOpenCreateBranch: () => void
  onOpenEditBranch: (branch: ClinicBranch) => void
}

function formatBranchLocation(branch: ClinicBranch): string {
  return [branch.address, branch.city, branch.state, branch.postalCode]
    .filter((part): part is string => Boolean(part && part.trim()))
    .join(', ')
}

/**
 * Displays clinic branches for Organization Admins (create/edit/filter) or the
 * fixed assigned branch for Branch Admins, plus a fail-closed banner on 403.
 */
export const BranchManagementSection: React.FC<BranchManagementSectionProps> = ({
  branches,
  selectedBranch,
  isOrgAdmin,
  isBranchAdmin,
  branchAccessDenied,
  branchAccessMessage,
  loading,
  onSelectBranchFilter,
  onOpenCreateBranch,
  onOpenEditBranch,
}) => {
  if (branchAccessDenied) {
    return (
      <section
        role="alert"
        data-testid="branch-assignment-required-alert"
        style={{
          background: 'rgba(220, 38, 38, 0.08)',
          border: '1px solid rgba(220, 38, 38, 0.35)',
          borderRadius: '12px',
          padding: '16px 18px',
          marginBottom: '20px',
          display: 'flex',
          alignItems: 'flex-start',
          gap: '12px',
          color: 'var(--tone-red, #991b1b)',
        }}
      >
        <ShieldAlert size={20} style={{ flexShrink: 0, marginTop: '2px' }} />
        <div>
          <strong style={{ display: 'block', fontSize: '14.5px', marginBottom: '4px' }}>
            Branch Assignment Required
          </strong>
          <p style={{ margin: 0, fontSize: '13.5px', lineHeight: 1.45 }}>
            {branchAccessMessage ||
              'Your Branch Administrator account is not assigned to a clinic branch (HTTP 403 Forbidden). Ask an Organization Administrator to assign you to a branch before viewing or managing staff.'}
          </p>
        </div>
      </section>
    )
  }

  if (isBranchAdmin) {
    const assignedBranch = branches[0]
    if (!assignedBranch) return null
    const locationText = formatBranchLocation(assignedBranch)

    return (
      <section
        data-testid="branch-admin-scope-card"
        style={{
          background: 'var(--surface-raised, #ffffff)',
          border: '1px solid var(--line, #e2e8f0)',
          borderRadius: '12px',
          padding: '14px 18px',
          marginBottom: '20px',
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '12px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: '10px' }}>
          <Building2 size={18} style={{ color: 'var(--teal-primary, #008891)', marginTop: '2px', flexShrink: 0 }} />
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              <strong style={{ fontSize: '14px', color: 'var(--text-strong, #0f172a)' }}>
                {assignedBranch.name}
              </strong>
              {assignedBranch.isPrimary && (
                <span style={{
                  fontSize: '11px',
                  fontWeight: 600,
                  padding: '2px 8px',
                  borderRadius: '9999px',
                  background: 'rgba(0, 136, 145, 0.12)',
                  color: 'var(--teal-primary, #0f766e)',
                }}>
                  Primary Branch
                </span>
              )}
              <span style={{
                fontSize: '11px',
                fontWeight: 600,
                padding: '2px 8px',
                borderRadius: '9999px',
                background: assignedBranch.isActive ? 'rgba(5, 150, 105, 0.12)' : 'var(--surface-alt, #f1f5f9)',
                color: assignedBranch.isActive ? 'var(--tone-green, #065f46)' : 'var(--text-muted, #64748b)',
              }}>
                {assignedBranch.isActive ? 'Active' : 'Inactive'}
              </span>
            </div>
            {(locationText || assignedBranch.phone) && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px', marginTop: '4px', fontSize: '12.5px', color: 'var(--text-muted, #64748b)' }}>
                {locationText && (
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                    <MapPin size={12} /> {locationText}
                  </span>
                )}
                {assignedBranch.phone && (
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                    <Phone size={12} /> {assignedBranch.phone}
                  </span>
                )}
              </div>
            )}
          </div>
        </div>

        <span style={{ fontSize: '12.5px', color: 'var(--text-muted, #64748b)', display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
          <Users size={14} /> {assignedBranch.activeStaffCount} active staff (Branch scope locked)
        </span>
      </section>
    )
  }

  if (!isOrgAdmin) return null

  return (
    <section
      data-testid="clinic-branches-section"
      style={{
        background: 'var(--surface-raised, #ffffff)',
        border: '1px solid rgba(15, 23, 42, 0.05)',
        borderRadius: '18px',
        padding: '20px 22px',
        marginBottom: '22px',
        boxShadow: '0 1px 2px rgba(15, 23, 42, 0.04), 0 10px 28px rgba(15, 23, 42, 0.05)',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px', marginBottom: branches.length ? '16px' : 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <Building2 size={17} style={{ color: 'var(--teal-primary, #008891)' }} />
          <h2 style={{ margin: 0, fontSize: '15px', fontWeight: 700, color: 'var(--text-strong, #0f172a)' }}>
            Clinic Branches
          </h2>
          <span style={{
            fontSize: '11.5px',
            fontWeight: 600,
            padding: '2px 8px',
            borderRadius: '9999px',
            background: 'var(--surface-alt, #f1f5f9)',
            color: 'var(--text-muted, #64748b)',
          }}>
            {branches.length} {branches.length === 1 ? 'branch' : 'branches'}
          </span>
        </div>

        <button
          type="button"
          disabled={loading}
          onClick={onOpenCreateBranch}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '6px',
            padding: '7px 12px',
            borderRadius: '8px',
            border: '1px solid rgba(0, 136, 145, 0.3)',
            background: 'rgba(0, 136, 145, 0.08)',
            color: 'var(--teal-primary, #008891)',
            fontSize: '12.5px',
            fontWeight: 600,
            cursor: 'pointer',
          }}
        >
          <Plus size={14} />
          <span>Add Branch</span>
        </button>
      </div>

      {branches.length > 0 && (
        <div style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))',
          gap: '14px',
        }}>
          {branches.map((branch) => {
            const isSelected = selectedBranch === branch.id
            const locationText = formatBranchLocation(branch)
            return (
              <div
                key={branch.id}
                data-testid={`branch-card-${branch.id}`}
                style={{
                  padding: '14px 16px',
                  borderRadius: '14px',
                  border: isSelected
                    ? '1px solid rgba(0, 136, 145, 0.4)'
                    : '1px solid rgba(15, 23, 42, 0.05)',
                  background: isSelected ? 'rgba(0, 136, 145, 0.05)' : 'var(--surface-alt, #f8fafc)',
                  boxShadow: isSelected
                    ? '0 0 0 3px rgba(0, 136, 145, 0.09), 0 4px 14px rgba(0, 136, 145, 0.08)'
                    : '0 1px 2px rgba(15, 23, 42, 0.03)',
                  transition: 'box-shadow 160ms ease, background 160ms ease, border-color 160ms ease',
                  opacity: branch.isActive ? 1 : 0.72,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '8px',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '8px' }}>
                  <button
                    type="button"
                    onClick={() => onSelectBranchFilter(isSelected ? 'ALL' : branch.id)}
                    style={{
                      background: 'none',
                      border: 'none',
                      padding: 0,
                      textAlign: 'left',
                      fontWeight: 700,
                      fontSize: '13.5px',
                      color: 'var(--text-strong, #0f172a)',
                      cursor: 'pointer',
                    }}
                  >
                    {branch.name}
                  </button>
                  <button
                    type="button"
                    aria-label={`Edit branch ${branch.name}`}
                    onClick={() => onOpenEditBranch(branch)}
                    style={{
                      padding: '5px 7px',
                      borderRadius: '8px',
                      border: '1px solid var(--line, rgba(15, 23, 42, 0.08))',
                      background: 'var(--surface-raised, #ffffff)',
                      color: 'var(--text-muted, #475569)',
                      cursor: 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                    }}
                  >
                    <Edit2 size={12} />
                  </button>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                  {branch.isPrimary && (
                    <span style={{
                      fontSize: '10.5px',
                      fontWeight: 600,
                      padding: '1px 7px',
                      borderRadius: '9999px',
                      background: 'rgba(0, 136, 145, 0.12)',
                      color: 'var(--teal-primary, #0f766e)',
                    }}>
                      Primary
                    </span>
                  )}
                  <span style={{
                    fontSize: '10.5px',
                    fontWeight: 600,
                    padding: '1px 7px',
                    borderRadius: '9999px',
                    background: branch.isActive ? 'rgba(5, 150, 105, 0.12)' : 'rgba(100, 116, 139, 0.16)',
                    color: branch.isActive ? 'var(--tone-green, #065f46)' : 'var(--text-muted, #475569)',
                  }}>
                    {branch.isActive ? 'Active' : 'Inactive'}
                  </span>
                  <span style={{ fontSize: '11.5px', color: 'var(--text-muted, #64748b)', marginLeft: 'auto' }}>
                    {branch.activeStaffCount} active staff
                  </span>
                </div>

                {(locationText || branch.phone) && (
                  <div style={{ fontSize: '11.5px', color: 'var(--text-muted, #64748b)', display: 'flex', flexDirection: 'column', gap: '2px' }}>
                    {locationText && <span>{locationText}</span>}
                    {branch.phone && <span>{branch.phone}</span>}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}
