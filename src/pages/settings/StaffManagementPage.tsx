import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react'
import {
  Users, UserPlus, Search, Shield,
  CheckCircle2, AlertCircle, Edit2, Trash2, Power, X, RefreshCw,
  User, Mail, Lock, Phone, Eye, EyeOff, Key, Check, Info, Building2
} from 'lucide-react'
import { AUTH_SESSION_CHANGED } from '@/services/authSession'
import { getPermissionUser, isBranchAssignmentRequiredError, type PermissionUser } from '@/services/permissions'
import { cacheClinicStaff, fetchAndSyncClinicStaff, getStaffClinicId } from '@/services/clinicStaffStore'
import {
  buildBranchUpdatePayload,
  createClinicBranch,
  createClinicStaffMember,
  deleteClinicStaffMember,
  getAssignableStaffRoles,
  getClinicBranches,
  getClinicStaff,
  updateClinicBranch,
  updateClinicStaffMember,
  type AssignableRole,
  type BranchStaffFilter,
  type ClinicBranch,
  type StaffMemberItem,
} from '@/services/branchStaffApi'
import { BranchManagementSection } from '@/components/settings/BranchManagementSection'
import { BranchFormModal, type BranchFormValues } from '@/components/settings/BranchFormModal'

type StaffMember = StaffMemberItem

const ROLE_DESCRIPTIONS: Record<string, { title: string; desc: string }> = {
  ORGANIZATION_ADMIN: {
    title: 'Organization Administrator',
    desc: 'Full administrative control over all clinic branches, subscription plans, and organizational settings.'
  },
  BRANCH_ADMIN: {
    title: 'Branch Administrator',
    desc: 'Manages day-to-day operations and staff for their assigned branch. In clinics with more than one active branch, organization-wide settings (clinic profile, subscription, price lists, consent templates, clinical configuration, data export) are restricted to Organization Administrators.'
  },
  DOCTOR: {
    title: 'Dentist / Practitioner',
    desc: 'Full clinical care access: patient records, interactive tooth charts, clinical notes, prescriptions, and treatment plans.'
  },
  DENTIST: {
    title: 'Dentist / Practitioner',
    desc: 'Full clinical care access: patient records, interactive tooth charts, clinical notes, prescriptions, and treatment plans.'
  },
  RECEPTIONIST: {
    title: 'Front Desk & Operations',
    desc: 'Patient intake, appointment booking, check-in, live OPD queue management, and basic patient documents.'
  },
  ACCOUNTANT: {
    title: 'Billing & Financials',
    desc: 'Invoicing, payment collection, expense records, tax reports, and Tally exports.'
  },
  NURSE: {
    title: 'Dental Assistant',
    desc: 'Clinical assistance: view appointments, patient records, and assist with clinical charting.'
  },
  CLINICAL_ASSISTANT: {
    title: 'Dental Assistant',
    desc: 'Clinical assistance: view appointments, patient records, and assist with clinical charting.'
  },
  LAB_TECHNICIAN: {
    title: 'Dental Lab Technician',
    desc: 'Dental lab tracking, prosthetics status updates, and lab order coordination.'
  },
  PHARMACIST: {
    title: 'Clinic Pharmacist',
    desc: 'Medication dispensing, pharmacy inventory, and prescription fulfillment.'
  }
}

export const StaffManagementPage: React.FC = () => {
  const [currentUser, setCurrentUser] = useState<PermissionUser | null>(() => getPermissionUser())
  const [staff, setStaff] = useState<StaffMember[]>([])
  const [branches, setBranches] = useState<ClinicBranch[]>([])
  const [selectedBranch, setSelectedBranch] = useState<BranchStaffFilter>('ALL')
  const [branchAccessDenied, setBranchAccessDenied] = useState(false)
  const [branchAccessMessage, setBranchAccessMessage] = useState<string | null>(null)
  const [assignableRoles, setAssignableRoles] = useState<AssignableRole[]>([])
  const [loading, setLoading] = useState(true)
  const [searchQuery, setSearchQuery] = useState('')
  const [selectedRole, setSelectedRole] = useState<string>('ALL')
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'ACTIVE' | 'INACTIVE'>('ALL')
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null)
  const [actionLoadingId, setActionLoadingId] = useState<string | null>(null)
  const staffFetchSeqRef = useRef(0)

  // Branch Modal State
  const [showBranchModal, setShowBranchModal] = useState(false)
  const [editingBranch, setEditingBranch] = useState<ClinicBranch | null>(null)
  const [branchSubmitting, setBranchSubmitting] = useState(false)
  const [branchModalError, setBranchModalError] = useState<string | null>(null)

  // Add Staff Modal State
  const [showAddModal, setShowAddModal] = useState(false)
  const [showPassword, setShowPassword] = useState(false)
  const [formData, setFormData] = useState({
    fullName: '',
    email: '',
    phone: '',
    role: 'DOCTOR' as StaffMember['role'],
    password: '',
    branchId: '',
  })
  const [submitting, setSubmitting] = useState(false)

  // Edit Staff Modal State
  const [editingStaff, setEditingStaff] = useState<StaffMember | null>(null)
  const [editFormData, setEditFormData] = useState({
    fullName: '',
    phone: '',
    role: 'DOCTOR' as StaffMember['role'],
    branchId: '',
  })
  const [editBranchError, setEditBranchError] = useState<string | null>(null)

  useEffect(() => {
    const handleSessionChange = () => {
      setCurrentUser(getPermissionUser())
    }
    window.addEventListener(AUTH_SESSION_CHANGED, handleSessionChange)
    return () => window.removeEventListener(AUTH_SESSION_CHANGED, handleSessionChange)
  }, [])

  const isBranchAdmin = currentUser?.role === 'BRANCH_ADMIN'
  const isOrgAdmin = !isBranchAdmin && (!currentUser?.role || currentUser.role === 'ORGANIZATION_ADMIN')
  const activeBranches = useMemo(() => branches.filter((b) => b.isActive), [branches])
  const primaryActiveBranch = useMemo(
    () => activeBranches.find((b) => b.isPrimary) || activeBranches[0] || null,
    [activeBranches],
  )
  const ownBranch = useMemo(() => {
    if (!isBranchAdmin) return null
    if (currentUser?.branchId) {
      return branches.find((b) => b.id === currentUser.branchId) || branches[0] || null
    }
    return branches[0] || null
  }, [isBranchAdmin, currentUser?.branchId, branches])

  // Fetch staff list and branches while guarding the clinic-wide practitioner cache (H1)
  const fetchStaff = useCallback(async (branchOverride?: BranchStaffFilter) => {
    const fetchSeq = ++staffFetchSeqRef.current
    const clinicId = getStaffClinicId()
    const userSnapshot = getPermissionUser()
    const branchAdminSession = userSnapshot?.role === 'BRANCH_ADMIN'
    const effectiveBranchFilter: BranchStaffFilter = branchAdminSession
      ? 'ALL'
      : (branchOverride ?? selectedBranch)

    try {
      setLoading(true)
      setBranchAccessDenied(false)
      setBranchAccessMessage(null)

      const [branchesRes, staffRes, rolesRes] = await Promise.allSettled([
        getClinicBranches(),
        getClinicStaff(effectiveBranchFilter),
        getAssignableStaffRoles(),
      ])

      if (fetchSeq !== staffFetchSeqRef.current || clinicId !== getStaffClinicId()) return

      // Only a confirmed missing assignment (the API's own code) closes the page as "no branch".
      // Any other refusal falls through and shows the API's real message below.
      const deniedResult = [branchesRes, staffRes, rolesRes].find(
        (res) => res.status === 'rejected' && isBranchAssignmentRequiredError(res.reason),
      )
      if (branchAdminSession && deniedResult && deniedResult.status === 'rejected') {
        const msg =
          (deniedResult.reason as { message?: string })?.message ||
          'Branch assignment required: your Branch Administrator account is not assigned to a branch (403 Forbidden). Ask an Organization Administrator to assign your branch.'
        setBranches([])
        setStaff([])
        setAssignableRoles([])
        setBranchAccessDenied(true)
        setBranchAccessMessage(msg)
        // The dedicated "Branch assignment required" alert (branchAccessDenied) is the only message
        // shown for this code; a second generic error banner would duplicate it.
        setFeedback(null)
        return
      }

      if (staffRes.status === 'rejected') throw staffRes.reason
      if (rolesRes.status === 'rejected') throw rolesRes.reason

      const loadedBranches = branchesRes.status === 'fulfilled' ? branchesRes.value : []
      setBranches(loadedBranches)
      setAssignableRoles(Array.isArray(rolesRes.value) ? rolesRes.value : [])

      if (Array.isArray(staffRes.value)) {
        setStaff(staffRes.value)
        // H1: Never overwrite clinic-wide practitioner cache with branch-filtered or Branch Admin results.
        const isBranchFiltered = branchAdminSession || effectiveBranchFilter !== 'ALL'
        if (!isBranchFiltered) {
          cacheClinicStaff(staffRes.value, clinicId)
        }
      }
    } catch (err: any) {
      if (fetchSeq !== staffFetchSeqRef.current || clinicId !== getStaffClinicId()) return
      setStaff([])
      setAssignableRoles([])
      setFeedback({ type: 'error', message: err?.message || 'Could not load staff management. Please retry.' })
    } finally {
      if (fetchSeq === staffFetchSeqRef.current) {
        setLoading(false)
      }
    }
  }, [selectedBranch])

  useEffect(() => {
    void fetchStaff()
  }, [fetchStaff])

  const defaultBranchIdForRole = useCallback(
    (role: StaffMember['role']): string => {
      if (role === 'ORGANIZATION_ADMIN') return ''
      if (isBranchAdmin) {
        return ownBranch?.id || currentUser?.branchId || ''
      }
      if (selectedBranch !== 'ALL' && selectedBranch !== 'unassigned') {
        const selectedActive = activeBranches.find((b) => b.id === selectedBranch)
        if (selectedActive) return selectedActive.id
      }
      return primaryActiveBranch?.id || ''
    },
    [isBranchAdmin, ownBranch?.id, currentUser?.branchId, selectedBranch, activeBranches, primaryActiveBranch],
  )

  // Branch the member belongs to today ('' = none). Same fallback everywhere the edit form needs it.
  const editOriginalBranchId = editingStaff ? (editingStaff.branchId || editingStaff.branch?.id || '') : ''
  // A branch must be chosen explicitly (never defaulted by the server) when a member with no branch
  //  - is demoted from Organization Administrator to any branch-scoped role, or
  //  - is promoted to Branch Administrator (an unassigned Branch Administrator is locked out).
  // Changing between other roles on an already-unassigned member does not need one.
  const editNeedsBranch =
    Boolean(editingStaff) &&
    isOrgAdmin &&
    !editingStaff?.isPrimaryContact &&
    editFormData.role !== 'ORGANIZATION_ADMIN' &&
    !editOriginalBranchId &&
    (editingStaff?.role === 'ORGANIZATION_ADMIN' ||
      (editFormData.role === 'BRANCH_ADMIN' && editFormData.role !== editingStaff?.role))

  const openAddModal = () => {
    setFeedback(null)
    setFormData({
      fullName: '',
      email: '',
      phone: '',
      role: 'DOCTOR',
      password: '',
      branchId: defaultBranchIdForRole('DOCTOR'),
    })
    setShowAddModal(true)
  }

  const closeAddModal = () => {
    setShowAddModal(false)
    setShowPassword(false)
    setFormData({ fullName: '', email: '', phone: '', role: 'DOCTOR', password: '', branchId: '' })
  }

  const generatePassword = () => {
    const chars = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789!@#$%^&*'
    let pwd = 'Dm@'
    for (let i = 0; i < 11; i++) {
      pwd += chars.charAt(Math.floor(Math.random() * chars.length))
    }
    setFormData(prev => ({ ...prev, password: pwd }))
    setShowPassword(true)
  }
  const canManageMember = (member: StaffMember) => assignableRoles.some(r => r.value === member.role)
  const roleFilters = [...new Set(staff.map(s => s.role).concat(assignableRoles.map(r => r.value)))]

  const syncPractitionerDirectoryAfterMutation = async () => {
    if (isBranchAdmin || selectedBranch !== 'ALL') {
      await fetchAndSyncClinicStaff()
    }
  }

  const handleAddStaff = async (e: React.FormEvent) => {
    e.preventDefault()
    if (submitting || branchAccessDenied || !assignableRoles.some(r => r.value === formData.role)) return
    setSubmitting(true)
    setFeedback(null)

    try {
      await createClinicStaffMember({
        fullName: formData.fullName,
        email: formData.email,
        phone: formData.phone,
        role: formData.role,
        password: formData.password,
        branchId: formData.role === 'ORGANIZATION_ADMIN' ? undefined : (formData.branchId || undefined),
      })
      const addedName = formData.fullName
      closeAddModal()
      setFeedback({ type: 'success', message: `Staff member "${addedName}" added successfully.` })
      await fetchStaff()
      await syncPractitionerDirectoryAfterMutation()
    } catch (err: any) {
      setFeedback({
        type: 'error',
        message: err?.message || 'Failed to create staff member. Verify that the email is unique.'
      })
    } finally {
      setSubmitting(false)
    }
  }

  const handleStartEdit = (member: StaffMember) => {
    setEditBranchError(null)
    setEditingStaff(member)
    setEditFormData({
      fullName: member.fullName,
      phone: member.phone || '',
      role: member.role,
      branchId: member.role === 'ORGANIZATION_ADMIN' ? '' : (member.branchId || member.branch?.id || ''),
    })
  }

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!editingStaff || submitting || branchAccessDenied || !canManageMember(editingStaff)) return
    if (editNeedsBranch && !activeBranches.some((b) => b.id === editFormData.branchId)) {
      setEditBranchError('Select the branch this staff member will belong to.')
      return
    }
    setEditBranchError(null)
    setSubmitting(true)
    setFeedback(null)

    try {
      const originalBranchId = editOriginalBranchId
      const shouldSendBranchTransfer =
        isOrgAdmin &&
        !editingStaff.isPrimaryContact &&
        editFormData.role !== 'ORGANIZATION_ADMIN' &&
        Boolean(editFormData.branchId) &&
        editFormData.branchId !== originalBranchId

      await updateClinicStaffMember(editingStaff.id, {
        fullName: editFormData.fullName,
        phone: editFormData.phone,
        role: editFormData.role,
        ...(shouldSendBranchTransfer ? { branchId: editFormData.branchId } : {}),
      })
      setEditingStaff(null)
      setFeedback({ type: 'success', message: 'Staff member details updated successfully.' })
      await fetchStaff()
      await syncPractitionerDirectoryAfterMutation()
    } catch (err: any) {
      setFeedback({
        type: 'error',
        message: err?.message || 'Failed to update staff member.'
      })
    } finally {
      setSubmitting(false)
    }
  }

  const handleToggleActive = async (member: StaffMember) => {
    if (actionLoadingId || branchAccessDenied || !canManageMember(member)) return
    if (member.isPrimaryContact) {
      setFeedback({ type: 'error', message: 'Cannot deactivate the primary clinic owner account.' })
      return
    }

    try {
      setActionLoadingId(member.id)
      await updateClinicStaffMember(member.id, {
        isActive: !member.isActive
      })
      setFeedback({
        type: 'success',
        message: `Staff member ${member.fullName} marked as ${!member.isActive ? 'Active' : 'Inactive'}.`
      })
      await fetchStaff()
      await syncPractitionerDirectoryAfterMutation()
    } catch (err: any) {
      setFeedback({ type: 'error', message: err?.message || 'Failed to change staff active status.' })
    } finally {
      setActionLoadingId(null)
    }
  }

  const handleDeleteStaff = async (member: StaffMember) => {
    if (actionLoadingId || branchAccessDenied || !canManageMember(member)) return
    if (member.isPrimaryContact) {
      setFeedback({ type: 'error', message: 'The primary clinic owner account cannot be deleted.' })
      return
    }

    const confirmDelete = window.confirm(`Are you sure you want to remove ${member.fullName} from your clinic staff?`)
    if (!confirmDelete) return

    try {
      setActionLoadingId(member.id)
      await deleteClinicStaffMember(member.id)
      setFeedback({ type: 'success', message: `Access removed for ${member.fullName}. Historical records are retained.` })
      await fetchStaff()
      await syncPractitionerDirectoryAfterMutation()
    } catch (err: any) {
      setFeedback({ type: 'error', message: err?.message || 'Failed to delete staff member.' })
    } finally {
      setActionLoadingId(null)
    }
  }

  const handleOpenCreateBranch = () => {
    setEditingBranch(null)
    setBranchModalError(null)
    setShowBranchModal(true)
  }

  const handleOpenEditBranch = (branch: ClinicBranch) => {
    setEditingBranch(branch)
    setBranchModalError(null)
    setShowBranchModal(true)
  }

  const handleSaveBranch = async (values: BranchFormValues) => {
    setBranchSubmitting(true)
    setBranchModalError(null)
    try {
      if (editingBranch) {
        const patchPayload = buildBranchUpdatePayload(values, editingBranch)
        if (Object.keys(patchPayload).length === 0) {
          setShowBranchModal(false)
          setEditingBranch(null)
          return
        }
        const updated = await updateClinicBranch(editingBranch.id, patchPayload)
        setFeedback({ type: 'success', message: `Branch "${updated.name || values.name}" updated successfully.` })
      } else {
        const created = await createClinicBranch(values)
        setFeedback({ type: 'success', message: `Branch "${created.name || values.name}" created successfully.` })
      }
      setShowBranchModal(false)
      setEditingBranch(null)
      await fetchStaff()
    } catch (err: any) {
      setBranchModalError(err?.message || 'Failed to save branch details.')
    } finally {
      setBranchSubmitting(false)
    }
  }

  const renderBranchBadge = (member: StaffMember) => {
    if (member.role === 'ORGANIZATION_ADMIN') {
      return (
        <span
          data-testid={`staff-branch-badge-${member.id}`}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '4px',
            background: 'rgba(0, 136, 145, 0.1)',
            color: 'var(--teal-primary, #0f766e)',
            border: '1px solid rgba(0, 136, 145, 0.24)',
            fontSize: '12px',
            padding: '3px 9px',
            borderRadius: '6px',
            fontWeight: 600,
          }}
        >
          <Building2 size={12} />
          All Branches
        </span>
      )
    }

    const branchObj = branches.find((b) => b.id === (member.branchId || member.branch?.id))
    const branchName = member.branch?.name || branchObj?.name

    if (branchName) {
      return (
        <span
          data-testid={`staff-branch-badge-${member.id}`}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '5px',
            background: 'var(--surface-alt, #f1f5f9)',
            color: 'var(--text-strong, #334155)',
            border: '1px solid var(--line, #e2e8f0)',
            fontSize: '12px',
            padding: '3px 9px',
            borderRadius: '6px',
            fontWeight: 600,
          }}
        >
          <Building2 size={12} />
          <span>{branchName}</span>
          {branchObj?.isPrimary && (
            <span style={{
              fontSize: '10px',
              padding: '0 5px',
              borderRadius: '9999px',
              background: 'rgba(0, 136, 145, 0.12)',
              color: 'var(--teal-primary, #0f766e)',
            }}>
              Primary
            </span>
          )}
        </span>
      )
    }

    return (
      <span
        data-testid={`staff-branch-badge-${member.id}`}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: '4px',
          background: 'rgba(245, 158, 11, 0.14)',
          color: 'var(--tone-amber, #92400e)',
          border: '1px solid rgba(245, 158, 11, 0.35)',
          fontSize: '12px',
          padding: '3px 9px',
          borderRadius: '6px',
          fontWeight: 600,
        }}
      >
        Unassigned
      </span>
    )
  }

  const filteredStaff = useMemo(() => {
    return staff.filter((m) => {
      if (selectedRole !== 'ALL' && m.role !== selectedRole) return false
      if (statusFilter === 'ACTIVE' && !m.isActive) return false
      if (statusFilter === 'INACTIVE' && m.isActive) return false

      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase()
        const matchName = m.fullName.toLowerCase().includes(q)
        const matchEmail = m.email.toLowerCase().includes(q)
        const matchPhone = m.phone ? m.phone.toLowerCase().includes(q) : false
        if (!matchName && !matchEmail && !matchPhone) return false
      }

      return true
    })
  }, [staff, searchQuery, selectedRole, statusFilter])

  return (
    <div className="dmx-settings-shell" style={{ maxWidth: '1100px', margin: '0 auto', fontFamily: 'inherit' }} data-testid="feature-page-set.staff">
      <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '24px', flexWrap: 'wrap', gap: '16px' }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: 'var(--teal-primary, #008891)', fontSize: '11px', fontWeight: 700, letterSpacing: '0.06em', textTransform: 'uppercase' }}>
            <Users size={16} />
            <span>CLINICAL TEAM &amp; PERMISSIONS</span>
          </div>
          <h1 style={{ fontSize: '24px', fontWeight: 700, color: 'var(--text-strong, #0f172a)', margin: '4px 0' }}>
            Staff &amp; Practitioner Management
          </h1>
          <p style={{ color: 'var(--text-muted, #64748b)', fontSize: '14px', margin: 0 }}>
            Manage dental practitioners, receptionists, access privileges, and account active statuses.
          </p>
        </div>

        <button
          type="button"
          disabled={loading || branchAccessDenied || !assignableRoles.length || submitting}
          onClick={openAddModal}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '8px',
            background: 'var(--teal-primary, #008891)',
            color: '#ffffff',
            padding: '9px 18px',
            borderRadius: '8px',
            fontSize: '14px',
            fontWeight: 600,
            border: 'none',
            cursor: 'pointer'
          }}
        >
          <UserPlus size={16} />
          <span>Add Staff Member</span>
        </button>
      </header>

      {feedback && (
        <div role={feedback.type === 'error' ? 'alert' : 'status'} style={{
          padding: '12px 16px',
          borderRadius: '8px',
          marginBottom: '20px',
          fontSize: '14px',
          background: feedback.type === 'success' ? 'rgba(5, 150, 105, 0.12)' : 'rgba(220, 38, 38, 0.12)',
          border: `1px solid ${feedback.type === 'success' ? 'rgba(5, 150, 105, 0.3)' : 'rgba(220, 38, 38, 0.3)'}`,
          color: feedback.type === 'success' ? 'var(--tone-green, #065f46)' : 'var(--tone-red, #991b1b)',
          display: 'flex',
          alignItems: 'center',
          gap: '8px'
        }}>
          {feedback.type === 'success' ? <CheckCircle2 size={16} /> : <AlertCircle size={16} />}
          <span>{feedback.message}</span>
          {feedback.type === 'error' && <button type="button" onClick={() => void fetchStaff()}>Reload staff</button>}
        </div>
      )}

      <BranchManagementSection
        branches={branches}
        selectedBranch={selectedBranch}
        isOrgAdmin={isOrgAdmin}
        isBranchAdmin={isBranchAdmin}
        branchAccessDenied={branchAccessDenied}
        branchAccessMessage={branchAccessMessage}
        loading={loading}
        onSelectBranchFilter={(nextBranch) => {
          setSelectedBranch(nextBranch)
          void fetchStaff(nextBranch)
        }}
        onOpenCreateBranch={handleOpenCreateBranch}
        onOpenEditBranch={handleOpenEditBranch}
      />

      {/* Filter and Search Bar */}
      <div style={{
        background: 'var(--surface-raised, #ffffff)',
        border: '1px solid var(--line, #e2e8f0)',
        borderRadius: '10px',
        padding: '14px 18px',
        marginBottom: '20px',
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: '12px'
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flex: '1 1 260px' }}>
          <Search size={16} color="var(--text-muted, #94a3b8)" />
          <input
            type="text"
            placeholder="Search by name, email, or phone..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            style={{ width: '100%', border: 'none', outline: 'none', fontSize: '13.5px', background: 'transparent', color: 'var(--text-strong)' }}
          />
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
          {(isBranchAdmin || branches.length > 0 || isOrgAdmin) && (
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <span style={{ fontSize: '12.5px', color: 'var(--text-muted, #64748b)', fontWeight: 500 }}>Branch:</span>
              {isBranchAdmin ? (
                <select
                  aria-label="Filter by branch"
                  disabled
                  value={ownBranch?.id || ''}
                  style={{
                    padding: '6px 10px',
                    borderRadius: '6px',
                    border: '1px solid var(--line-strong, #cbd5e1)',
                    fontSize: '13px',
                    background: 'var(--surface-alt, #f1f5f9)',
                    color: 'var(--text-strong, #0f172a)',
                    cursor: 'not-allowed',
                  }}
                >
                  <option value={ownBranch?.id || ''}>
                    {branchAccessDenied ? 'No branch assigned' : (ownBranch?.name || 'Assigned branch')}
                  </option>
                </select>
              ) : (
                <select
                  aria-label="Filter by branch"
                  value={selectedBranch}
                  onChange={(e) => {
                    const nextBranch = e.target.value
                    setSelectedBranch(nextBranch)
                    void fetchStaff(nextBranch)
                  }}
                  style={{
                    padding: '6px 10px',
                    borderRadius: '6px',
                    border: '1px solid var(--line-strong, #cbd5e1)',
                    fontSize: '13px',
                    background: 'var(--surface-sunken, #fff)',
                    color: 'var(--text-strong, #0f172a)'
                  }}
                >
                  <option value="ALL">All Branches</option>
                  {branches.map((branch) => (
                    <option key={branch.id} value={branch.id}>
                      {branch.name}{branch.isPrimary ? ' (Primary)' : ''}{!branch.isActive ? ' (Inactive)' : ''}
                    </option>
                  ))}
                  <option value="unassigned">Unassigned</option>
                </select>
              )}
            </div>
          )}

          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <span style={{ fontSize: '12.5px', color: 'var(--text-muted, #64748b)', fontWeight: 500 }}>Role:</span>
            <select
              value={selectedRole}
              onChange={(e) => setSelectedRole(e.target.value)}
              style={{
                padding: '6px 10px',
                borderRadius: '6px',
                border: '1px solid var(--line-strong, #cbd5e1)',
                fontSize: '13px',
                background: 'var(--surface-sunken, #fff)',
                color: 'var(--text-strong, #0f172a)'
              }}
            >
              <option value="ALL">All Roles ({staff.length})</option>
              {roleFilters.map(role => (
                <option key={role} value={role}>{assignableRoles.find(r => r.value === role)?.label || role.replace(/_/g, ' ')}</option>
              ))}
            </select>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <span style={{ fontSize: '12.5px', color: 'var(--text-muted, #64748b)', fontWeight: 500 }}>Status:</span>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as any)}
              style={{
                padding: '6px 10px',
                borderRadius: '6px',
                border: '1px solid var(--line-strong, #cbd5e1)',
                fontSize: '13px',
                background: 'var(--surface-sunken, #fff)',
                color: 'var(--text-strong, #0f172a)'
              }}
            >
              <option value="ALL">All Status</option>
              <option value="ACTIVE">Active Only</option>
              <option value="INACTIVE">Inactive Only</option>
            </select>
          </div>
        </div>
      </div>

      {/* Staff Table */}
      <div style={{
        background: 'var(--surface-raised, #ffffff)',
        border: '1px solid var(--line, #e2e8f0)',
        borderRadius: '12px',
        overflowX: 'auto',
        overflowY: 'hidden',
        boxShadow: '0 1px 3px rgba(0,0,0,0.04)'
      }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '13.5px' }}>
          <thead>
            <tr style={{ background: 'var(--surface-alt, #f8fafc)', borderBottom: '1px solid var(--line, #e2e8f0)', color: 'var(--text-muted, #64748b)', fontSize: '12px', textTransform: 'uppercase' }}>
              <th style={{ padding: '12px 18px' }}>Staff Member</th>
              <th style={{ padding: '12px 18px' }}>Role</th>
              <th style={{ padding: '12px 18px' }}>Branch</th>
              <th style={{ padding: '12px 18px' }}>Contact</th>
              <th style={{ padding: '12px 18px' }}>Status</th>
              <th style={{ padding: '12px 18px', textAlign: 'right' }}>Actions</th>
            </tr>
          </thead>
          <tbody>
            {filteredStaff.length === 0 ? (
              <tr>
                <td colSpan={6} style={{ padding: '36px', textAlign: 'center', color: 'var(--text-faint, #94a3b8)' }}>
                  {loading ? 'Loading clinic team...' : branchAccessDenied ? 'Branch assignment is required before viewing staff members.' : 'No staff members match the current filter criteria.'}
                </td>
              </tr>
            ) : (
              filteredStaff.map((member) => (
                <tr key={member.id} style={{ borderBottom: '1px solid var(--line, #f1f5f9)', opacity: member.isActive ? 1 : 0.65 }}>
                  <td style={{ padding: '14px 18px' }}>
                    <div style={{ fontWeight: 600, color: 'var(--text-strong, #0f172a)' }}>
                      {member.fullName}
                      {member.isPrimaryContact && (
                        <span style={{
                          marginLeft: '8px',
                          background: 'var(--teal-tint, rgba(0, 136, 145, 0.12))',
                          border: '1px solid var(--teal-border, rgba(0, 136, 145, 0.25))',
                          color: 'var(--teal-primary, #0369a1)',
                          fontSize: '11px',
                          padding: '2px 8px',
                          borderRadius: '9999px',
                          fontWeight: 600
                        }}>
                          Owner
                        </span>
                      )}
                    </div>
                  </td>
                  <td style={{ padding: '14px 18px' }}>
                    <span style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '4px',
                      background: member.role === 'DOCTOR' ? 'var(--teal-tint, #f0fdfa)' : 'var(--surface-alt, #f1f5f9)',
                      color: member.role === 'DOCTOR' ? 'var(--teal-primary, #0f766e)' : 'var(--text, #475569)',
                      border: '1px solid var(--line, #e2e8f0)',
                      fontSize: '12px',
                      padding: '3px 10px',
                      borderRadius: '6px',
                      fontWeight: 600
                    }}>
                      <Shield size={12} />
                      {member.role === 'NURSE' ? 'Dental Assistant' : member.role.replace(/_/g, ' ')}
                    </span>
                  </td>
                  <td style={{ padding: '14px 18px' }}>
                    {renderBranchBadge(member)}
                  </td>
                  <td style={{ padding: '14px 18px' }}>
                    <div style={{ color: 'var(--text-strong, #334155)', fontSize: '13px' }}>{member.email}</div>
                    {member.phone && <div style={{ color: 'var(--text-muted, #94a3b8)', fontSize: '12px' }}>{member.phone}</div>}
                  </td>
                  <td style={{ padding: '14px 18px' }}>
                    <span style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '6px',
                      fontSize: '12.5px',
                      fontWeight: 500,
                      color: member.isActive ? 'var(--tone-green, #065f46)' : 'var(--text-muted, #64748b)'
                    }}>
                      <span style={{
                        width: '8px',
                        height: '8px',
                        borderRadius: '50%',
                        background: member.isActive ? 'var(--tone-green, #10b981)' : 'var(--text-muted, #cbd5e1)'
                      }} />
                      {member.isActive ? 'Active' : 'Inactive'}
                    </span>
                  </td>
                  <td style={{ padding: '14px 18px', textAlign: 'right' }}>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
                      <button
                        type="button"
                        title="Edit details"
                        disabled={!canManageMember(member) || Boolean(actionLoadingId) || submitting}
                        onClick={() => handleStartEdit(member)}
                        style={{
                          padding: '6px',
                          borderRadius: '6px',
                          background: 'var(--surface-sunken, #f8fafc)',
                          border: '1px solid var(--line-strong, #cbd5e1)',
                          color: 'var(--text-strong, #475569)',
                          cursor: 'pointer'
                        }}
                      >
                        <Edit2 size={14} />
                      </button>

                      {!member.isPrimaryContact && canManageMember(member) && (
                        <>
                          <button
                            type="button"
                            title={member.isActive ? 'Deactivate staff' : 'Activate staff'}
                            disabled={Boolean(actionLoadingId) || submitting}
                            onClick={() => handleToggleActive(member)}
                            style={{
                              padding: '6px',
                              borderRadius: '6px',
                              background: member.isActive ? 'rgba(245, 158, 11, 0.12)' : 'rgba(5, 150, 105, 0.12)',
                              border: `1px solid ${member.isActive ? 'rgba(245, 158, 11, 0.3)' : 'rgba(5, 150, 105, 0.3)'}`,
                              color: member.isActive ? 'var(--tone-amber, #92400e)' : 'var(--tone-green, #065f46)',
                              cursor: 'pointer'
                            }}
                          >
                            <Power size={14} />
                          </button>

                          <button
                            type="button"
                            title="Remove staff member"
                            disabled={Boolean(actionLoadingId) || submitting}
                            onClick={() => handleDeleteStaff(member)}
                            style={{
                              padding: '6px',
                              borderRadius: '6px',
                              background: 'rgba(220, 38, 38, 0.12)',
                              border: '1px solid rgba(220, 38, 38, 0.3)',
                              color: 'var(--tone-red, #b91c1c)',
                              cursor: 'pointer'
                            }}
                          >
                            <Trash2 size={14} />
                          </button>
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* Add Staff Modal */}
      {showAddModal && (
        <div style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          background: 'rgba(15, 23, 42, 0.65)',
          backdropFilter: 'blur(6px)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 1000,
          padding: '20px'
        }}>
          <div style={{
            background: 'var(--surface-raised, #ffffff)',
            border: '1px solid var(--line, #e2e8f0)',
            borderRadius: '16px',
            maxWidth: '500px',
            width: '100%',
            padding: '26px 28px',
            boxShadow: '0 20px 25px -5px rgba(15, 23, 42, 0.18), 0 8px 10px -6px rgba(15, 23, 42, 0.1)',
            position: 'relative'
          }}>
            {/* Modal Header */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '20px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <div style={{
                  width: '42px',
                  height: '42px',
                  borderRadius: '10px',
                  background: 'rgba(0, 136, 145, 0.1)',
                  border: '1px solid rgba(0, 136, 145, 0.2)',
                  color: 'var(--teal-primary, #008891)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0
                }}>
                  <UserPlus size={20} strokeWidth={2.2} />
                </div>
                <div>
                  <h2 style={{ fontSize: '18px', fontWeight: 700, color: 'var(--text-strong, #0f172a)', margin: 0, letterSpacing: '-0.01em' }}>
                    Add New Staff Member
                  </h2>
                  <p style={{ margin: '2px 0 0', fontSize: '12.5px', color: 'var(--text-muted, #64748b)' }}>
                    Set up credentials and assign role permissions for clinic access.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={closeAddModal}
                disabled={submitting}
                aria-label="Close"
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
                  cursor: 'pointer'
                }}
              >
                <X size={16} />
              </button>
            </div>

            <form role="dialog" aria-label="Add staff member" onSubmit={handleAddStaff} style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
              {/* Full Name */}
              <div>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: 'var(--text-strong, #334155)', marginBottom: '5px' }}>
                  Full Name <span style={{ color: '#ef4444' }}>*</span>
                </label>
                <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                  <User size={16} style={{ position: 'absolute', left: '12px', color: 'var(--text-muted, #94a3b8)', pointerEvents: 'none' }} />
                  <input
                    type="text"
                    required
                    placeholder="e.g. Dr. Kavitha Rajan"
                    aria-label="Full name"
                    maxLength={150}
                    value={formData.fullName}
                    onChange={(e) => setFormData({ ...formData, fullName: e.target.value })}
                    style={{
                      width: '100%',
                      padding: '10px 14px 10px 38px',
                      borderRadius: '8px',
                      border: '1px solid var(--line-strong, #cbd5e1)',
                      background: 'var(--surface-base, #ffffff)',
                      color: 'var(--text-strong, #0f172a)',
                      fontSize: '13.5px',
                      boxSizing: 'border-box',
                      outline: 'none'
                    }}
                  />
                </div>
              </div>

              {/* Email */}
              <div>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: 'var(--text-strong, #334155)', marginBottom: '5px' }}>
                  Email Address (Login) <span style={{ color: '#ef4444' }}>*</span>
                </label>
                <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                  <Mail size={16} style={{ position: 'absolute', left: '12px', color: 'var(--text-muted, #94a3b8)', pointerEvents: 'none' }} />
                  <input
                    type="email"
                    required
                    placeholder="doctor@docmatrix.com"
                    aria-label="Email"
                    autoComplete="off"
                    maxLength={254}
                    value={formData.email}
                    onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                    style={{
                      width: '100%',
                      padding: '10px 14px 10px 38px',
                      borderRadius: '8px',
                      border: '1px solid var(--line-strong, #cbd5e1)',
                      background: 'var(--surface-base, #ffffff)',
                      color: 'var(--text-strong, #0f172a)',
                      fontSize: '13.5px',
                      boxSizing: 'border-box',
                      outline: 'none'
                    }}
                  />
                </div>
              </div>

              {/* Password */}
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '5px' }}>
                  <label style={{ fontSize: '13px', fontWeight: 600, color: 'var(--text-strong, #334155)' }}>
                    Initial Password <span style={{ color: '#ef4444' }}>*</span>
                  </label>
                  <button
                    type="button"
                    onClick={generatePassword}
                    style={{
                      background: 'none',
                      border: 'none',
                      color: 'var(--teal-primary, #008891)',
                      fontWeight: 600,
                      cursor: 'pointer',
                      fontSize: '11.5px',
                      padding: '0',
                      display: 'flex',
                      alignItems: 'center',
                      gap: '4px'
                    }}
                  >
                    <Key size={12} /> Auto-suggest password
                  </button>
                </div>
                <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                  <Lock size={16} style={{ position: 'absolute', left: '12px', color: 'var(--text-muted, #94a3b8)', pointerEvents: 'none' }} />
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    placeholder="Minimum 12 characters"
                    aria-label="Initial password"
                    autoComplete="new-password"
                    minLength={12}
                    maxLength={72}
                    value={formData.password}
                    onChange={(e) => setFormData({ ...formData, password: e.target.value })}
                    style={{
                      width: '100%',
                      padding: '10px 38px 10px 38px',
                      borderRadius: '8px',
                      border: '1px solid var(--line-strong, #cbd5e1)',
                      background: 'var(--surface-base, #ffffff)',
                      color: 'var(--text-strong, #0f172a)',
                      fontSize: '13.5px',
                      boxSizing: 'border-box',
                      outline: 'none'
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    tabIndex={-1}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    style={{
                      position: 'absolute',
                      right: '10px',
                      background: 'transparent',
                      border: 'none',
                      color: 'var(--text-muted, #94a3b8)',
                      cursor: 'pointer',
                      padding: '4px',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      borderRadius: '4px'
                    }}
                  >
                    {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '4px', marginTop: '4px', fontSize: '11.5px' }}>
                  <span style={{ color: formData.password.length >= 12 ? 'var(--tone-green, #059669)' : 'var(--text-muted, #64748b)', display: 'flex', alignItems: 'center', gap: '3px' }}>
                    {formData.password.length >= 12 && <Check size={12} strokeWidth={2.6} />}
                    {formData.password.length >= 12 ? 'Password meets minimum length' : 'Minimum 12 characters required'}
                  </span>
                </div>
              </div>

              {/* Phone */}
              <div>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: 'var(--text-strong, #334155)', marginBottom: '5px' }}>
                  Phone Number
                </label>
                <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                  <Phone size={16} style={{ position: 'absolute', left: '12px', color: 'var(--text-muted, #94a3b8)', pointerEvents: 'none' }} />
                  <input
                    type="tel"
                    placeholder="+91 98765 00000"
                    value={formData.phone}
                    onChange={(e) => setFormData({ ...formData, phone: e.target.value })}
                    style={{
                      width: '100%',
                      padding: '10px 14px 10px 38px',
                      borderRadius: '8px',
                      border: '1px solid var(--line-strong, #cbd5e1)',
                      background: 'var(--surface-base, #ffffff)',
                      color: 'var(--text-strong, #0f172a)',
                      fontSize: '13.5px',
                      boxSizing: 'border-box',
                      outline: 'none'
                    }}
                  />
                </div>
              </div>

              {/* Role & Permissions */}
              <div>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: 'var(--text-strong, #334155)', marginBottom: '5px' }}>
                  Role &amp; Permissions
                </label>
                <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                  <Shield size={16} style={{ position: 'absolute', left: '12px', color: 'var(--text-muted, #94a3b8)', pointerEvents: 'none', zIndex: 1 }} />
                  <select
                    value={formData.role}
                    aria-label="Staff role"
                    onChange={(e) => {
                      const nextRole = e.target.value as StaffMember['role']
                      setFormData((prev) => ({
                        ...prev,
                        role: nextRole,
                        branchId:
                          nextRole === 'ORGANIZATION_ADMIN'
                            ? ''
                            : (prev.branchId || defaultBranchIdForRole(nextRole)),
                      }))
                    }}
                    style={{
                      width: '100%',
                      padding: '10px 34px 10px 38px',
                      borderRadius: '8px',
                      border: '1px solid var(--line-strong, #cbd5e1)',
                      background: 'var(--surface-base, #ffffff)',
                      color: 'var(--text-strong, #0f172a)',
                      fontSize: '13.5px',
                      fontWeight: 500,
                      boxSizing: 'border-box',
                      outline: 'none',
                      appearance: 'none',
                      cursor: 'pointer'
                    }}
                  >
                    {assignableRoles.map(r => (
                      <option key={r.value} value={r.value}>{r.label}</option>
                    ))}
                  </select>
                  <div style={{ position: 'absolute', right: '12px', pointerEvents: 'none', color: 'var(--text-muted, #94a3b8)', display: 'flex', alignItems: 'center' }}>
                    <svg width="12" height="12" viewBox="0 0 12 12" fill="none"><path d="M2.5 4.5L6 8L9.5 4.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
                  </div>
                </div>

                {ROLE_DESCRIPTIONS[formData.role] && (
                  <div style={{
                    marginTop: '6px',
                    padding: '8px 12px',
                    borderRadius: '8px',
                    background: 'rgba(0, 136, 145, 0.05)',
                    border: '1px solid rgba(0, 136, 145, 0.15)',
                    fontSize: '12px',
                    color: 'var(--text, #334155)',
                    lineHeight: 1.4,
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: '8px'
                  }}>
                    <Info size={14} color="var(--teal-primary, #008891)" style={{ flexShrink: 0, marginTop: '2px' }} />
                    <span>
                      <strong style={{ color: 'var(--teal-primary, #008891)', marginRight: '4px' }}>
                        {ROLE_DESCRIPTIONS[formData.role].title}:
                      </strong>
                      {ROLE_DESCRIPTIONS[formData.role].desc}
                    </span>
                  </div>
                )}
              </div>

              {/* Branch Assignment */}
              <div>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: 'var(--text-strong, #334155)', marginBottom: '5px' }}>
                  Branch Assignment
                </label>
                {formData.role === 'ORGANIZATION_ADMIN' ? (
                  <div style={{
                    padding: '10px 12px',
                    borderRadius: '8px',
                    border: '1px solid var(--line, #e2e8f0)',
                    background: 'var(--surface-alt, #f8fafc)',
                    fontSize: '13px',
                    color: 'var(--text-muted, #64748b)',
                  }}>
                    Organization-wide (All Branches) — Organization Administrators do not belong to a single branch.
                  </div>
                ) : (
                  <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                    <Building2 size={16} style={{ position: 'absolute', left: '12px', color: 'var(--text-muted, #94a3b8)', pointerEvents: 'none', zIndex: 1 }} />
                    <select
                      aria-label="Assign branch"
                      disabled={isBranchAdmin}
                      value={isBranchAdmin ? (ownBranch?.id || currentUser?.branchId || '') : formData.branchId}
                      onChange={(e) => setFormData({ ...formData, branchId: e.target.value })}
                      style={{
                        width: '100%',
                        padding: '10px 34px 10px 38px',
                        borderRadius: '8px',
                        border: '1px solid var(--line-strong, #cbd5e1)',
                        background: isBranchAdmin ? 'var(--surface-alt, #f1f5f9)' : 'var(--surface-base, #ffffff)',
                        color: 'var(--text-strong, #0f172a)',
                        fontSize: '13.5px',
                        fontWeight: 500,
                        boxSizing: 'border-box',
                        outline: 'none',
                        cursor: isBranchAdmin ? 'not-allowed' : 'pointer',
                      }}
                    >
                      {isBranchAdmin ? (
                        <option value={ownBranch?.id || currentUser?.branchId || ''}>
                          {ownBranch?.name || 'Assigned branch'}
                        </option>
                      ) : (
                        <>
                          <option value="">Default (Primary Branch)</option>
                          {activeBranches.map((branch) => (
                            <option key={branch.id} value={branch.id}>
                              {branch.name}{branch.isPrimary ? ' (Primary)' : ''}
                            </option>
                          ))}
                        </>
                      )}
                    </select>
                  </div>
                )}
              </div>

              {/* Actions */}
              <div style={{ display: 'flex', gap: '10px', marginTop: '14px' }}>
                <button
                  type="button"
                  onClick={closeAddModal}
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
                    cursor: 'pointer'
                  }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting || !assignableRoles.some(r => r.value === formData.role)}
                  style={{
                    flex: 1.2,
                    padding: '10px 18px',
                    borderRadius: '8px',
                    border: 'none',
                    background: submitting || !assignableRoles.some(r => r.value === formData.role)
                      ? 'var(--line-strong, #cbd5e1)'
                      : 'var(--teal-primary, #008891)',
                    color: '#ffffff',
                    fontSize: '13.5px',
                    fontWeight: 600,
                    cursor: submitting ? 'not-allowed' : 'pointer',
                    boxShadow: '0 2px 4px rgba(0, 136, 145, 0.25)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '6px'
                  }}
                >
                  {submitting ? (
                    <>
                      <RefreshCw size={14} className="spin" />
                      <span>Creating...</span>
                    </>
                  ) : (
                    'Create Account'
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit Staff Modal */}
      {editingStaff && (
        <div style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          background: 'rgba(15, 23, 42, 0.65)',
          backdropFilter: 'blur(6px)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 1000,
          padding: '20px'
        }}>
          <div style={{
            background: 'var(--surface-raised, #ffffff)',
            border: '1px solid var(--line, #e2e8f0)',
            borderRadius: '16px',
            maxWidth: '480px',
            width: '100%',
            padding: '26px 28px',
            boxShadow: '0 20px 25px -5px rgba(15, 23, 42, 0.18), 0 8px 10px -6px rgba(15, 23, 42, 0.1)',
            position: 'relative'
          }}>
            {/* Modal Header */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '20px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <div style={{
                  width: '42px',
                  height: '42px',
                  borderRadius: '10px',
                  background: 'rgba(0, 136, 145, 0.1)',
                  border: '1px solid rgba(0, 136, 145, 0.2)',
                  color: 'var(--teal-primary, #008891)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0
                }}>
                  <Edit2 size={18} strokeWidth={2.2} />
                </div>
                <div>
                  <h2 style={{ fontSize: '18px', fontWeight: 700, color: 'var(--text-strong, #0f172a)', margin: 0, letterSpacing: '-0.01em' }}>
                    Edit Staff Member
                  </h2>
                  <p style={{ margin: '2px 0 0', fontSize: '12.5px', color: 'var(--text-muted, #64748b)' }}>
                    Update staff profile details and role assignment.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setEditingStaff(null)}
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
                  cursor: 'pointer'
                }}
              >
                <X size={16} />
              </button>
            </div>

            <form role="dialog" aria-label="Edit staff member" onSubmit={handleSaveEdit} style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
              {/* Full Name */}
              <div>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: 'var(--text-strong, #334155)', marginBottom: '5px' }}>
                  Full Name <span style={{ color: '#ef4444' }}>*</span>
                </label>
                <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                  <User size={16} style={{ position: 'absolute', left: '12px', color: 'var(--text-muted, #94a3b8)', pointerEvents: 'none' }} />
                  <input
                    type="text"
                    required
                    value={editFormData.fullName}
                    aria-label="Full name"
                    maxLength={150}
                    onChange={(e) => setEditFormData({ ...editFormData, fullName: e.target.value })}
                    style={{
                      width: '100%',
                      padding: '10px 14px 10px 38px',
                      borderRadius: '8px',
                      border: '1px solid var(--line-strong, #cbd5e1)',
                      background: 'var(--surface-base, #ffffff)',
                      color: 'var(--text-strong, #0f172a)',
                      fontSize: '13.5px',
                      boxSizing: 'border-box',
                      outline: 'none'
                    }}
                  />
                </div>
              </div>

              {/* Phone */}
              <div>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: 'var(--text-strong, #334155)', marginBottom: '5px' }}>
                  Phone Number
                </label>
                <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                  <Phone size={16} style={{ position: 'absolute', left: '12px', color: 'var(--text-muted, #94a3b8)', pointerEvents: 'none' }} />
                  <input
                    type="tel"
                    value={editFormData.phone}
                    onChange={(e) => setEditFormData({ ...editFormData, phone: e.target.value })}
                    style={{
                      width: '100%',
                      padding: '10px 14px 10px 38px',
                      borderRadius: '8px',
                      border: '1px solid var(--line-strong, #cbd5e1)',
                      background: 'var(--surface-base, #ffffff)',
                      color: 'var(--text-strong, #0f172a)',
                      fontSize: '13.5px',
                      boxSizing: 'border-box',
                      outline: 'none'
                    }}
                  />
                </div>
              </div>

              {/* Role & Permissions */}
              <div>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: 'var(--text-strong, #334155)', marginBottom: '5px' }}>
                  Role &amp; Permissions
                </label>
                <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                  <Shield size={16} style={{ position: 'absolute', left: '12px', color: 'var(--text-muted, #94a3b8)', pointerEvents: 'none', zIndex: 1 }} />
                  <select
                    disabled={editingStaff.isPrimaryContact}
                    aria-label="Staff role"
                    value={editFormData.role}
                    onChange={(e) => {
                      const nextRole = e.target.value as StaffMember['role']
                      setEditBranchError(null)
                      setEditFormData((prev) => ({
                        ...prev,
                        role: nextRole,
                        branchId:
                          nextRole === 'ORGANIZATION_ADMIN'
                            ? ''
                            : (prev.branchId || editOriginalBranchId),
                      }))
                    }}
                    style={{
                      width: '100%',
                      padding: '10px 34px 10px 38px',
                      borderRadius: '8px',
                      border: '1px solid var(--line-strong, #cbd5e1)',
                      background: editingStaff.isPrimaryContact ? 'var(--surface-alt, #f1f5f9)' : 'var(--surface-base, #ffffff)',
                      color: 'var(--text-strong, #0f172a)',
                      fontSize: '13.5px',
                      fontWeight: 500,
                      boxSizing: 'border-box',
                      outline: 'none',
                      appearance: 'none',
                      cursor: editingStaff.isPrimaryContact ? 'not-allowed' : 'pointer'
                    }}
                  >
                    {assignableRoles.map(r => (
                      <option key={r.value} value={r.value}>{r.label}</option>
                    ))}
                  </select>
                  <div style={{ position: 'absolute', right: '12px', pointerEvents: 'none', color: 'var(--text-muted, #94a3b8)', display: 'flex', alignItems: 'center' }}>
                    <svg width="12" height="12" viewBox="0 0 12 12" fill="none"><path d="M2.5 4.5L6 8L9.5 4.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
                  </div>
                </div>
                {editingStaff.isPrimaryContact ? (
                  <span style={{ fontSize: '11px', color: 'var(--text-muted, #64748b)', marginTop: '4px', display: 'block' }}>
                    Owner role cannot be changed.
                  </span>
                ) : ROLE_DESCRIPTIONS[editFormData.role] && (
                  <div style={{
                    marginTop: '6px',
                    padding: '8px 12px',
                    borderRadius: '8px',
                    background: 'rgba(0, 136, 145, 0.05)',
                    border: '1px solid rgba(0, 136, 145, 0.15)',
                    fontSize: '12px',
                    color: 'var(--text, #334155)',
                    lineHeight: 1.4,
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: '8px'
                  }}>
                    <Info size={14} color="var(--teal-primary, #008891)" style={{ flexShrink: 0, marginTop: '2px' }} />
                    <span>
                      <strong style={{ color: 'var(--teal-primary, #008891)', marginRight: '4px' }}>
                        {ROLE_DESCRIPTIONS[editFormData.role].title}:
                      </strong>
                      {ROLE_DESCRIPTIONS[editFormData.role].desc}
                    </span>
                  </div>
                )}
              </div>

              {/* Branch Assignment / Transfer */}
              <div>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: 'var(--text-strong, #334155)', marginBottom: '5px' }}>
                  Branch Assignment
                </label>
                {editFormData.role === 'ORGANIZATION_ADMIN' ? (
                  <div style={{
                    padding: '10px 12px',
                    borderRadius: '8px',
                    border: '1px solid var(--line, #e2e8f0)',
                    background: 'var(--surface-alt, #f8fafc)',
                    fontSize: '13px',
                    color: 'var(--text-muted, #64748b)',
                  }}>
                    Organization-wide (All Branches) — not assigned to a single branch.
                  </div>
                ) : (
                  <>
                    <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                      <Building2 size={16} style={{ position: 'absolute', left: '12px', color: 'var(--text-muted, #94a3b8)', pointerEvents: 'none', zIndex: 1 }} />
                      <select
                        aria-label="Staff branch"
                        disabled={isBranchAdmin || editingStaff.isPrimaryContact}
                        aria-required={editNeedsBranch || undefined}
                        aria-invalid={editBranchError ? true : undefined}
                        value={editFormData.branchId}
                        onChange={(e) => {
                          setEditBranchError(null)
                          setEditFormData({ ...editFormData, branchId: e.target.value })
                        }}
                        style={{
                          width: '100%',
                          padding: '10px 34px 10px 38px',
                          borderRadius: '8px',
                          border: '1px solid var(--line-strong, #cbd5e1)',
                          background: isBranchAdmin || editingStaff.isPrimaryContact ? 'var(--surface-alt, #f1f5f9)' : 'var(--surface-base, #ffffff)',
                          color: 'var(--text-strong, #0f172a)',
                          fontSize: '13.5px',
                          fontWeight: 500,
                          boxSizing: 'border-box',
                          outline: 'none',
                          cursor: isBranchAdmin || editingStaff.isPrimaryContact ? 'not-allowed' : 'pointer',
                        }}
                      >
                        <option value="">
                          {editNeedsBranch ? 'Select a branch…' : editOriginalBranchId ? 'Keep current branch' : 'Unassigned'}
                        </option>
                        {editOriginalBranchId &&
                          !activeBranches.some((b) => b.id === editOriginalBranchId) && (
                            <option value={editOriginalBranchId} disabled>
                              {editingStaff.branch?.name ||
                                branches.find((b) => b.id === editOriginalBranchId)?.name ||
                                'Current Branch'}{' '}
                              (Inactive)
                            </option>
                          )}
                        {activeBranches.map((branch) => (
                          <option key={branch.id} value={branch.id}>
                            {branch.name}{branch.isPrimary ? ' (Primary)' : ''}
                          </option>
                        ))}
                      </select>
                    </div>
                    {editBranchError ? (
                      <span role="alert" style={{ fontSize: '12px', color: 'var(--tone-red, #991b1b)', marginTop: '4px', display: 'block' }}>
                        {editBranchError}
                      </span>
                    ) : editNeedsBranch ? (
                      <span style={{ fontSize: '11.5px', color: 'var(--text-muted, #64748b)', marginTop: '4px', display: 'block' }}>
                        This account has no branch yet. Choose the branch it will belong to.
                      </span>
                    ) : null}
                    {isBranchAdmin ? (
                      <span style={{ fontSize: '11px', color: 'var(--text-muted, #64748b)', marginTop: '4px', display: 'block' }}>
                        Only Organization Administrators can transfer staff between branches.
                      </span>
                    ) : editFormData.branchId && editFormData.branchId !== editOriginalBranchId ? (
                      <span style={{ fontSize: '11.5px', color: 'var(--tone-amber, #92400e)', marginTop: '4px', display: 'block' }}>
                        Transferring to a different branch will end this staff member&apos;s active sessions.
                      </span>
                    ) : null}
                  </>
                )}
              </div>

              {/* Actions */}
              <div style={{ display: 'flex', gap: '10px', marginTop: '14px' }}>
                <button
                  type="button"
                  onClick={() => setEditingStaff(null)}
                  style={{
                    flex: 1,
                    padding: '10px 16px',
                    borderRadius: '8px',
                    border: '1px solid var(--line-strong, #cbd5e1)',
                    background: 'var(--surface-base, #ffffff)',
                    color: 'var(--text-strong, #334155)',
                    fontSize: '13.5px',
                    fontWeight: 600,
                    cursor: 'pointer'
                  }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  style={{
                    flex: 1.2,
                    padding: '10px 18px',
                    borderRadius: '8px',
                    border: 'none',
                    background: submitting ? 'var(--line-strong, #cbd5e1)' : 'var(--teal-primary, #008891)',
                    color: '#fff',
                    fontSize: '13.5px',
                    fontWeight: 600,
                    cursor: submitting ? 'not-allowed' : 'pointer',
                    boxShadow: '0 2px 4px rgba(0, 136, 145, 0.25)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '6px'
                  }}
                >
                  {submitting ? (
                    <>
                      <RefreshCw size={14} className="spin" />
                      <span>Saving...</span>
                    </>
                  ) : (
                    'Save Changes'
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <BranchFormModal
        isOpen={showBranchModal}
        branch={editingBranch}
        submitting={branchSubmitting}
        error={branchModalError}
        onClose={() => {
          if (branchSubmitting) return
          setShowBranchModal(false)
          setEditingBranch(null)
          setBranchModalError(null)
        }}
        onSubmit={handleSaveBranch}
      />
    </div>
  )
}

export default StaffManagementPage
