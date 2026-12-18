import { browserLocalStorage, browserSessionStorage } from '@/services/browserStorage'
import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import StaffManagementPage from '@/pages/settings/StaffManagementPage'
import AreaPage from '@/pages/areas/AreaPage'
import AppRoutes from '@/routes/appRoutes'
import PriceListPage from '@/pages/billing/PriceListPage'
import ClinicalConfigPage from '@/pages/settings/ClinicalConfigPage'
import ConsentTemplatesPage from '@/pages/settings/ConsentTemplatesPage'
import ClinicDashboard from '@/pages/dashboard/ClinicDashboard'
import StaffPortal from '@/StaffPortal'
import { apiClient } from '@/services/apiClient'
import { buildBranchUpdatePayload } from '@/services/branchStaffApi'
import { STORAGE_KEYS } from '@/services/authService'
import {
  cacheClinicStaff,
  clearClinicStaffStore,
  getClinicStaffDoctors,
  getStaffStorageKey,
} from '@/services/clinicStaffStore'
import {
  clearClinicStore,
  getActiveDentists,
  initClinicSession,
  syncWithBackend,
} from '@/services/clinicStore'
import { canManageTariffs, getBillingPermissions } from '@/services/billingPermissions'
import { getNavFeaturesByArea } from '@/features/registry'

const ALL_ROLES = [
  'ORGANIZATION_ADMIN',
  'BRANCH_ADMIN',
  'DOCTOR',
  'RECEPTIONIST',
  'ACCOUNTANT',
  'NURSE',
  'LAB_TECHNICIAN',
  'PHARMACIST',
].map((value) => ({ value, label: value.replace(/_/g, ' ') }))

const ORG_ADMIN_USER = {
  id: 'owner-1',
  fullName: 'Clinic Owner',
  email: 'owner@clinic.test',
  role: 'ORGANIZATION_ADMIN',
  isPrimaryContact: true,
  isActive: true,
  clinicId: 'clinic-multi-1',
  branchId: null,
  multiBranch: true,
}

const BRANCH_ADMIN_B1 = {
  id: 'ba-1',
  name: 'Priya Menon',
  fullName: 'Priya Menon',
  email: 'priya@clinic.test',
  role: 'BRANCH_ADMIN',
  isActive: true,
  clinicId: 'clinic-multi-1',
  branchId: 'b1',
  multiBranch: true,
}

const SAMPLE_BRANCHES = [
  {
    id: 'b1',
    name: 'Main Branch',
    address: '12 MG Road',
    city: 'Bengaluru',
    state: 'Karnataka',
    postalCode: '560001',
    phone: '+91 80 4000 1001',
    isPrimary: true,
    isActive: true,
    activeStaffCount: 2,
  },
  {
    id: 'b2',
    name: 'Indiranagar Wing',
    address: '45 100 Feet Road',
    city: 'Bengaluru',
    state: 'Karnataka',
    postalCode: '560038',
    phone: '+91 80 4000 1002',
    isPrimary: false,
    isActive: true,
    activeStaffCount: 1,
  },
  {
    id: 'b3-inactive',
    name: 'Old Annex',
    address: '89 Residency Rd',
    city: 'Bengaluru',
    state: 'Karnataka',
    postalCode: '560025',
    phone: '+91 80 4000 1003',
    isPrimary: false,
    isActive: false,
    activeStaffCount: 0,
  },
]

const SAMPLE_STAFF = [
  {
    ...ORG_ADMIN_USER,
    branchId: null,
    branch: null,
  },
  {
    id: 'doc-b1',
    fullName: 'Dr. Asha Nair',
    email: 'asha@clinic.test',
    role: 'DOCTOR',
    isActive: true,
    branchId: 'b1',
    branch: { id: 'b1', name: 'Main Branch' },
  },
  {
    id: 'doc-b2',
    fullName: 'Dr. Rohan Kapoor',
    email: 'rohan@clinic.test',
    role: 'DOCTOR',
    isActive: true,
    branchId: 'b2',
    branch: { id: 'b2', name: 'Indiranagar Wing' },
  },
  {
    id: 'nurse-unassigned',
    fullName: 'Maya Thomas',
    email: 'maya@clinic.test',
    role: 'NURSE',
    isActive: true,
    branchId: null,
    branch: null,
  },
]

function setSessionUser(user) {
  browserSessionStorage.setItem(STORAGE_KEYS.USER, JSON.stringify(user))
  browserSessionStorage.setItem(STORAGE_KEYS.TOKEN, 'synthetic-access-token')
}

describe('Multi-Branch Staff Management Frontend', () => {
  beforeEach(() => {
    browserLocalStorage.clear()
    browserSessionStorage.clear()
    clearClinicStaffStore()
    clearClinicStore()
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    browserLocalStorage.clear()
    browserSessionStorage.clear()
    clearClinicStaffStore()
    clearClinicStore()
  })

  it('Organization Admin views All Branches, branch badges, and filters by branch or Unassigned', async () => {
    setSessionUser(ORG_ADMIN_USER)
    const getSpy = vi.spyOn(apiClient, 'get').mockImplementation(async (path, params) => {
      if (path === '/clinics/my-clinic/branches') return SAMPLE_BRANCHES
      if (path === '/clinics/my-clinic/staff/roles') return ALL_ROLES
      if (path === '/clinics/my-clinic/staff') {
        if (params?.branchId === 'b2') {
          return SAMPLE_STAFF.filter((s) => s.branchId === 'b2')
        }
        if (params?.branchId === 'unassigned') {
          return SAMPLE_STAFF.filter((s) => !s.branchId && s.role !== 'ORGANIZATION_ADMIN')
        }
        return SAMPLE_STAFF
      }
      return []
    })

    render(<StaffManagementPage />)
    await screen.findByText('Dr. Asha Nair')

    const filterSelect = screen.getByLabelText('Filter by branch')
    expect(within(filterSelect).getByRole('option', { name: 'All Branches' })).toBeInTheDocument()
    expect(within(filterSelect).getByRole('option', { name: 'Unassigned' })).toBeInTheDocument()
    expect(filterSelect).toBeEnabled()

    expect(screen.getByTestId('staff-branch-badge-owner-1')).toHaveTextContent('All Branches')
    expect(screen.getByTestId('staff-branch-badge-doc-b1')).toHaveTextContent('Main Branch')
    expect(screen.getByTestId('staff-branch-badge-doc-b1')).toHaveTextContent('Primary')
    expect(screen.getByTestId('staff-branch-badge-nurse-unassigned')).toHaveTextContent('Unassigned')

    // Filter to Indiranagar Wing (b2)
    fireEvent.change(filterSelect, { target: { value: 'b2' } })
    await waitFor(() =>
      expect(getSpy).toHaveBeenCalledWith('/clinics/my-clinic/staff', { branchId: 'b2' }),
    )
    expect(screen.getByText('Dr. Rohan Kapoor')).toBeInTheDocument()
    expect(screen.queryByText('Dr. Asha Nair')).not.toBeInTheDocument()

    // Filter to Unassigned
    fireEvent.change(filterSelect, { target: { value: 'unassigned' } })
    await waitFor(() =>
      expect(getSpy).toHaveBeenCalledWith('/clinics/my-clinic/staff', { branchId: 'unassigned' }),
    )
    expect(screen.getByText('Maya Thomas')).toBeInTheDocument()
    expect(screen.queryByText('Dr. Rohan Kapoor')).not.toBeInTheDocument()
  })

  it('Organization Admin assigns and transfers staff across active branches and never sends branchId for ORGANIZATION_ADMIN', async () => {
    setSessionUser(ORG_ADMIN_USER)
    let staffList = [...SAMPLE_STAFF]
    vi.spyOn(apiClient, 'get').mockImplementation(async (path) => {
      if (path === '/clinics/my-clinic/branches') return SAMPLE_BRANCHES
      if (path === '/clinics/my-clinic/staff/roles') return ALL_ROLES
      if (path === '/clinics/my-clinic/staff') return staffList
      if (path === '/clinics/my-clinic/practitioners') return staffList
      return []
    })
    const postSpy = vi.spyOn(apiClient, 'post').mockImplementation(async (_path, body) => {
      const branch = SAMPLE_BRANCHES.find((b) => b.id === body.branchId) || null
      const created = {
        id: `staff-${staffList.length + 1}`,
        ...body,
        isActive: true,
        branchId: body.branchId ?? null,
        branch: branch ? { id: branch.id, name: branch.name } : null,
      }
      staffList = [...staffList, created]
      return created
    })
    const patchSpy = vi.spyOn(apiClient, 'patch').mockImplementation(async (path, body) => {
      const id = path.split('/').pop()
      staffList = staffList.map((s) => {
        if (s.id !== id) return s
        const nextBranchId = body.branchId ?? s.branchId
        const nextBranch = SAMPLE_BRANCHES.find((b) => b.id === nextBranchId)
        return {
          ...s,
          ...body,
          branchId: nextBranchId,
          branch: nextBranch ? { id: nextBranch.id, name: nextBranch.name } : s.branch,
        }
      })
      return staffList.find((s) => s.id === id)
    })

    render(<StaffManagementPage />)
    await screen.findByText('Dr. Asha Nair')

    // 1. Add DOCTOR assigned to Indiranagar Wing (inactive Old Annex must be excluded)
    fireEvent.click(screen.getByRole('button', { name: 'Add Staff Member' }))
    const addDialog = within(screen.getByRole('dialog', { name: 'Add staff member' }))
    const addBranchSelect = addDialog.getByLabelText('Assign branch')
    expect(within(addBranchSelect).queryByRole('option', { name: /Old Annex/ })).not.toBeInTheDocument()

    fireEvent.change(addDialog.getByLabelText('Full name'), { target: { value: 'Dr. New Hire' } })
    fireEvent.change(addDialog.getByLabelText('Email'), { target: { value: 'newhire@clinic.test' } })
    fireEvent.change(addDialog.getByLabelText('Initial password'), { target: { value: 'Strong-Secret-123!' } })
    fireEvent.change(addBranchSelect, { target: { value: 'b2' } })
    fireEvent.click(addDialog.getByRole('button', { name: 'Create Account' }))

    await waitFor(() =>
      expect(postSpy).toHaveBeenCalledWith(
        '/clinics/my-clinic/staff',
        expect.objectContaining({
          fullName: 'Dr. New Hire',
          role: 'DOCTOR',
          branchId: 'b2',
        }),
      ),
    )

    // 2. Add ORGANIZATION_ADMIN -> branchId must NOT be sent
    fireEvent.click(screen.getByRole('button', { name: 'Add Staff Member' }))
    const orgDialog = within(screen.getByRole('dialog', { name: 'Add staff member' }))
    fireEvent.change(orgDialog.getByLabelText('Full name'), { target: { value: 'Second Org Admin' } })
    fireEvent.change(orgDialog.getByLabelText('Email'), { target: { value: 'orgadmin2@clinic.test' } })
    fireEvent.change(orgDialog.getByLabelText('Initial password'), { target: { value: 'Strong-Secret-456!' } })
    fireEvent.change(orgDialog.getByLabelText('Staff role'), { target: { value: 'ORGANIZATION_ADMIN' } })
    expect(orgDialog.getByText(/Organization-wide \(All Branches\)/i)).toBeInTheDocument()
    fireEvent.click(orgDialog.getByRole('button', { name: 'Create Account' }))

    await waitFor(() => expect(postSpy).toHaveBeenCalledTimes(2))
    const secondPayload = postSpy.mock.calls[1][1]
    expect(secondPayload.role).toBe('ORGANIZATION_ADMIN')
    expect('branchId' in secondPayload).toBe(false)

    // 3. Transfer Dr. Asha Nair from b1 -> b2
    const ashaRow = screen.getByText('Dr. Asha Nair').closest('tr')
    fireEvent.click(within(ashaRow).getByTitle('Edit details'))
    const editDialog = within(screen.getByRole('dialog', { name: 'Edit staff member' }))
    fireEvent.change(editDialog.getByLabelText('Staff branch'), { target: { value: 'b2' } })
    expect(
      editDialog.getByText(/Transferring to a different branch will end this staff member's active sessions/i),
    ).toBeInTheDocument()
    fireEvent.click(editDialog.getByRole('button', { name: 'Save Changes' }))

    await waitFor(() =>
      expect(patchSpy).toHaveBeenCalledWith(
        '/clinics/my-clinic/staff/doc-b1',
        expect.objectContaining({ branchId: 'b2' }),
      ),
    )
  })

  it('Organization Admin creates branches, respects primary lock, and displays 409 conflict errors', async () => {
    setSessionUser(ORG_ADMIN_USER)
    let branchesState = [...SAMPLE_BRANCHES]
    vi.spyOn(apiClient, 'get').mockImplementation(async (path) => {
      if (path === '/clinics/my-clinic/branches') return branchesState
      if (path === '/clinics/my-clinic/staff/roles') return ALL_ROLES
      if (path === '/clinics/my-clinic/staff') return SAMPLE_STAFF
      return []
    })
    const postSpy = vi.spyOn(apiClient, 'post').mockImplementation(async (_path, body) => {
      const created = {
        id: 'b4-new',
        ...body,
        isPrimary: false,
        isActive: true,
        activeStaffCount: 0,
      }
      branchesState = [...branchesState, created]
      return created
    })
    vi.spyOn(apiClient, 'patch').mockRejectedValueOnce(
      Object.assign(new Error('Cannot deactivate a branch with active staff members.'), { status: 409 }),
    )

    render(<StaffManagementPage />)
    await screen.findByTestId('branch-card-b1')

    // Create branch
    fireEvent.click(screen.getByRole('button', { name: 'Add Branch' }))
    const createDialog = within(screen.getByRole('dialog', { name: 'Create branch' }))
    fireEvent.change(createDialog.getByLabelText('Branch name'), { target: { value: 'Jayanagar Branch' } })
    fireEvent.change(createDialog.getByLabelText('Branch phone'), { target: { value: '+91 80 4111 2200' } })
    fireEvent.change(createDialog.getByLabelText('Branch address'), { target: { value: '4th Block' } })
    fireEvent.change(createDialog.getByLabelText('Branch city'), { target: { value: 'Bengaluru' } })
    fireEvent.change(createDialog.getByLabelText('Branch state'), { target: { value: 'Karnataka' } })
    fireEvent.change(createDialog.getByLabelText('Branch postal code'), { target: { value: '560011' } })
    fireEvent.click(createDialog.getByRole('button', { name: 'Save New Branch' }))

    await waitFor(() =>
      expect(postSpy).toHaveBeenCalledWith('/clinics/my-clinic/branches', {
        name: 'Jayanagar Branch',
        phone: '+91 80 4111 2200',
        address: '4th Block',
        city: 'Bengaluru',
        state: 'Karnataka',
        postalCode: '560011',
      }),
    )

    // Primary branch active checkbox is disabled
    fireEvent.click(screen.getByRole('button', { name: 'Edit branch Main Branch' }))
    const editPrimaryDialog = within(screen.getByRole('dialog', { name: 'Edit branch' }))
    expect(editPrimaryDialog.getByLabelText('Branch active status')).toBeDisabled()
    fireEvent.click(editPrimaryDialog.getByRole('button', { name: 'Cancel' }))

    // Non-primary branch deactivation 409 error stays open and surfaces alert
    fireEvent.click(screen.getByRole('button', { name: 'Edit branch Indiranagar Wing' }))
    const editSecondDialog = within(screen.getByRole('dialog', { name: 'Edit branch' }))
    fireEvent.click(editSecondDialog.getByLabelText('Branch active status'))
    fireEvent.click(editSecondDialog.getByRole('button', { name: 'Save Branch' }))

    expect(await screen.findByText('Cannot deactivate a branch with active staff members.')).toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: 'Edit branch' })).toBeInTheDocument()
  })

  it('Branch Admin sees locked own branch only and cannot create branches or transfer staff', async () => {
    setSessionUser(BRANCH_ADMIN_B1)
    vi.spyOn(apiClient, 'get').mockImplementation(async (path) => {
      if (path === '/clinics/my-clinic/branches') return [SAMPLE_BRANCHES[0]]
      if (path === '/clinics/my-clinic/staff/roles') {
        return ALL_ROLES.filter((r) => !['ORGANIZATION_ADMIN', 'BRANCH_ADMIN'].includes(r.value))
      }
      if (path === '/clinics/my-clinic/staff') return [SAMPLE_STAFF[1]]
      return []
    })

    render(<StaffManagementPage />)
    await screen.findByText('Dr. Asha Nair')

    expect(screen.queryByRole('button', { name: 'Add Branch' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Edit branch/ })).not.toBeInTheDocument()

    const filterSelect = screen.getByLabelText('Filter by branch')
    expect(filterSelect).toBeDisabled()
    expect(within(filterSelect).queryByRole('option', { name: 'All Branches' })).not.toBeInTheDocument()
    expect(within(filterSelect).queryByRole('option', { name: 'Unassigned' })).not.toBeInTheDocument()
    expect(within(filterSelect).getByRole('option', { name: 'Main Branch' })).toBeInTheDocument()

    // Add modal locks branch to own branch
    fireEvent.click(screen.getByRole('button', { name: 'Add Staff Member' }))
    const addDialog = within(screen.getByRole('dialog', { name: 'Add staff member' }))
    expect(addDialog.getByLabelText('Assign branch')).toBeDisabled()
    fireEvent.click(addDialog.getByRole('button', { name: 'Cancel' }))

    // Edit modal locks branch transfer
    fireEvent.click(within(screen.getByText('Dr. Asha Nair').closest('tr')).getByTitle('Edit details'))
    const editDialog = within(screen.getByRole('dialog', { name: 'Edit staff member' }))
    expect(editDialog.getByLabelText('Staff branch')).toBeDisabled()
    expect(editDialog.getByText(/Only Organization Administrators can transfer staff between branches/i)).toBeInTheDocument()
  })

  it('Unassigned Branch Admin receiving 403 from GET /branches fails closed with an explicit alert', async () => {
    setSessionUser({ ...BRANCH_ADMIN_B1, branchId: null })
    vi.spyOn(apiClient, 'get').mockImplementation(async (path) => {
      if (path === '/clinics/my-clinic/branches' || path === '/clinics/my-clinic/staff') {
        throw Object.assign(new Error('Branch assignment required before accessing clinic resources.'), {
          code: 'BRANCH_ASSIGNMENT_REQUIRED',
          status: 403,
        })
      }
      return []
    })

    render(<StaffManagementPage />)
    const deniedAlert = await screen.findByTestId('branch-assignment-required-alert')
    expect(deniedAlert).toHaveTextContent('Branch Assignment Required')
    expect(deniedAlert).toHaveTextContent('Branch assignment required before accessing clinic resources.')
    expect(screen.getByRole('button', { name: 'Add Staff Member' })).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'Add Branch' })).not.toBeInTheDocument()
  })

  it('CRITICAL (H1): preserves clinic-wide practitioner cache across Org Admin branch filters and Branch Admin loads', async () => {
    setSessionUser(ORG_ADMIN_USER)
    const allDoctors = [
      { id: 'doc-b1', fullName: 'Dr. Asha Nair', role: 'DOCTOR', isActive: true, branchId: 'b1' },
      { id: 'doc-b2', fullName: 'Dr. Rohan Kapoor', role: 'DOCTOR', isActive: true, branchId: 'b2' },
    ]
    cacheClinicStaff(allDoctors, 'clinic-multi-1')
    expect(getClinicStaffDoctors().map((d) => d.name)).toEqual(['Dr. Asha Nair', 'Dr. Rohan Kapoor'])

    // Even direct branch-filtered cacheClinicStaff calls cannot overwrite clinic-wide cache
    cacheClinicStaff([allDoctors[0]], 'clinic-multi-1', { isBranchFiltered: true })
    expect(getClinicStaffDoctors().map((d) => d.name)).toEqual(['Dr. Asha Nair', 'Dr. Rohan Kapoor'])

    vi.spyOn(apiClient, 'get').mockImplementation(async (path, params) => {
      if (path === '/clinics/my-clinic/branches') return SAMPLE_BRANCHES
      if (path === '/clinics/my-clinic/staff/roles') return ALL_ROLES
      if (path === '/clinics/my-clinic/staff') {
        if (params?.branchId === 'b1') return [SAMPLE_STAFF[1]]
        if (params?.branchId === 'unassigned') return [SAMPLE_STAFF[3]]
        return SAMPLE_STAFF
      }
      return []
    })

    const { unmount } = render(<StaffManagementPage />)
    await screen.findByText('Dr. Asha Nair')

    // Org Admin switches filter to Branch 1 -> partial response must NOT overwrite doctor cache
    fireEvent.change(screen.getByLabelText('Filter by branch'), { target: { value: 'b1' } })
    await waitFor(() => expect(screen.queryByText('Dr. Rohan Kapoor')).not.toBeInTheDocument())
    expect(getClinicStaffDoctors().map((d) => d.name)).toEqual(['Dr. Asha Nair', 'Dr. Rohan Kapoor'])
    expect(getActiveDentists().map((d) => d.name)).toEqual(['Dr. Asha Nair', 'Dr. Rohan Kapoor'])

    // Org Admin switches filter to Unassigned (0 doctors) -> doctor cache still preserved
    fireEvent.change(screen.getByLabelText('Filter by branch'), { target: { value: 'unassigned' } })
    await screen.findByText('Maya Thomas')
    expect(getClinicStaffDoctors().map((d) => d.name)).toEqual(['Dr. Asha Nair', 'Dr. Rohan Kapoor'])

    unmount()

    // Now log in as Branch Admin (Branch 1 only) -> /staff returns ONLY Dr. Asha Nair, cache stays clinic-wide
    setSessionUser(BRANCH_ADMIN_B1)
    vi.mocked(apiClient.get).mockImplementation(async (path) => {
      if (path === '/clinics/my-clinic/branches') return [SAMPLE_BRANCHES[0]]
      if (path === '/clinics/my-clinic/staff/roles') {
        return ALL_ROLES.filter((r) => !['ORGANIZATION_ADMIN', 'BRANCH_ADMIN'].includes(r.value))
      }
      if (path === '/clinics/my-clinic/staff') return [SAMPLE_STAFF[1]]
      return []
    })

    render(<StaffManagementPage />)
    await screen.findByText('Dr. Asha Nair')
    const rawCache = JSON.parse(browserLocalStorage.getItem(getStaffStorageKey('clinic-multi-1')) || '[]')
    expect(rawCache.some((d) => d.id === 'doc-b2')).toBe(true)
    expect(getClinicStaffDoctors().map((d) => d.name)).toEqual(['Dr. Asha Nair', 'Dr. Rohan Kapoor'])
    expect(getActiveDentists().map((d) => d.name)).toEqual(['Dr. Asha Nair', 'Dr. Rohan Kapoor'])
  })

  it('enforces multi-branch restrictions for Branch Admin while preserving single-branch permissions', async () => {
    const multiBranchBa = { ...BRANCH_ADMIN_B1, multiBranch: true }
    const singleBranchBa = { ...BRANCH_ADMIN_B1, multiBranch: false }

    // Navigation & operation checks
    const multiLinks = Object.values(getNavFeaturesByArea('BRANCH_ADMIN', multiBranchBa)).flat()
    const multiIds = new Set(multiLinks.map((f) => f.id))
    for (const restrictedId of [
      'set.data',
      'set.activity',
      'set.clinic',
      'set.privacy',
      'set.clinical-config',
      'set.consent-templates',
      'set.plan',
    ]) {
      expect(multiIds.has(restrictedId), `${restrictedId} must be hidden`).toBe(false)
    }
    expect(multiIds.has('set.staff')).toBe(true)
    expect(multiIds.has('set.security')).toBe(true)
    expect(multiIds.has('bill.price-list')).toBe(true)
    expect(canManageTariffs('BRANCH_ADMIN', multiBranchBa)).toBe(false)
    expect(canManageTariffs('BRANCH_ADMIN', singleBranchBa)).toBe(true)

    const singleLinks = Object.values(getNavFeaturesByArea('BRANCH_ADMIN', singleBranchBa)).flat()
    const singleIds = new Set(singleLinks.map((f) => f.id))
    expect(singleIds.has('set.clinic')).toBe(true)
    expect(singleIds.has('set.data')).toBe(true)
    expect(singleIds.has('set.activity')).toBe(true)
    expect(singleIds.has('set.plan')).toBe(true)

    // Settings hub AreaPage hides restricted items in multi-branch clinics
    setSessionUser(multiBranchBa)
    expect(getBillingPermissions().canManageTariffs).toBe(false)

    const areaView = render(
      <MemoryRouter>
        <AreaPage areaKey="settings" />
      </MemoryRouter>,
    )
    expect(screen.getByText('Staff management')).toBeInTheDocument()
    expect(screen.queryByText('Clinic profile')).not.toBeInTheDocument()
    expect(screen.queryByText('Data export and import')).not.toBeInTheDocument()
    expect(screen.queryByText('Activity log')).not.toBeInTheDocument()
    expect(screen.queryByText('Subscription & plan')).not.toBeInTheDocument()
    expect(screen.queryByText('Clinical configuration')).not.toBeInTheDocument()
    expect(screen.queryByText('Consent templates')).not.toBeInTheDocument()
    expect(screen.queryByText('Privacy & consent controls')).not.toBeInTheDocument()
    areaView.unmount()

    // Direct restricted route inside StaffPortal/AppRoutes hides restricted sidebar links and blocks access
    const routeView = render(
      <MemoryRouter initialEntries={['/settings/clinic']}>
        <AppRoutes currentUser={multiBranchBa} renderLandingPage={() => null} />
      </MemoryRouter>,
    )
    expect(await screen.findByText(/This organization-wide setting is restricted to Organization Administrators/i)).toBeInTheDocument()
    expect(screen.queryByTestId('feature-page-set.clinic')).not.toBeInTheDocument()
    expect(screen.getByTestId('sidebar-link-set.staff')).toBeInTheDocument()
    for (const hiddenId of [
      'set.clinic',
      'set.data',
      'set.activity',
      'set.privacy',
      'set.clinical-config',
      'set.consent-templates',
      'set.plan',
    ]) {
      expect(screen.queryByTestId(`sidebar-link-${hiddenId}`), `${hiddenId} sidebar link must be hidden`).not.toBeInTheDocument()
    }
    routeView.unmount()

    // Single-branch Branch Admin retains direct access to Clinic Profile
    setSessionUser(singleBranchBa)
    const singleRouteView = render(
      <MemoryRouter initialEntries={['/settings/clinic']}>
        <AppRoutes currentUser={singleBranchBa} renderLandingPage={() => null} />
      </MemoryRouter>,
    )
    await screen.findByText(/Clinic Profile & Letterhead/i)
    singleRouteView.unmount()

    // PriceListPage, ClinicalConfigPage, and ConsentTemplatesPage hide write/management actions in multi-branch clinics
    setSessionUser(multiBranchBa)
    const priceView = render(
      <MemoryRouter>
        <PriceListPage />
      </MemoryRouter>,
    )
    expect(screen.queryByRole('button', { name: /Add service/i })).not.toBeInTheDocument()
    expect(screen.getByText(/Tariff and service-price changes are restricted/i)).toBeInTheDocument()
    priceView.unmount()

    const configView = render(
      <MemoryRouter>
        <ClinicalConfigPage />
      </MemoryRouter>,
    )
    expect(screen.queryByRole('button', { name: /Save Configuration/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Add Custom/i })).not.toBeInTheDocument()
    configView.unmount()

    vi.spyOn(apiClient, 'get').mockResolvedValue([])
    render(
      <MemoryRouter>
        <ConsentTemplatesPage />
      </MemoryRouter>,
    )
    expect(screen.queryByRole('button', { name: /Create Template/i })).not.toBeInTheDocument()
  })

  it('PATCH branch omits untouched blank optional fields on rename/status toggle and sends "" when intentionally cleared', async () => {
    const sparseBranch = {
      id: 'b-sparse',
      name: 'Koramangala Wing',
      address: null,
      city: null,
      state: null,
      postalCode: null,
      phone: '+91 80 4111 9999',
      isPrimary: false,
      isActive: true,
      activeStaffCount: 0,
    }

    // Pure diff check: untouched blanks omitted, no null invented
    expect(
      buildBranchUpdatePayload(
        {
          name: 'Koramangala Main',
          address: '',
          city: '',
          state: '',
          postalCode: '',
          phone: '+91 80 4111 9999',
          isActive: true,
        },
        sparseBranch,
      ),
    ).toEqual({ name: 'Koramangala Main' })

    expect(
      buildBranchUpdatePayload(
        {
          name: 'Koramangala Wing',
          address: '',
          city: '',
          state: '',
          postalCode: '',
          phone: '',
          isActive: false,
        },
        sparseBranch,
      ),
    ).toEqual({ phone: '', isActive: false })

    setSessionUser(ORG_ADMIN_USER)
    let branchesState = [SAMPLE_BRANCHES[0], sparseBranch]
    vi.spyOn(apiClient, 'get').mockImplementation(async (path) => {
      if (path === '/clinics/my-clinic/branches') return branchesState
      if (path === '/clinics/my-clinic/staff/roles') return ALL_ROLES
      if (path === '/clinics/my-clinic/staff') return SAMPLE_STAFF
      return []
    })
    const patchSpy = vi.spyOn(apiClient, 'patch').mockImplementation(async (_path, body) => {
      branchesState = branchesState.map((b) => (b.id === 'b-sparse' ? { ...b, ...body } : b))
      return branchesState.find((b) => b.id === 'b-sparse')
    })

    render(<StaffManagementPage />)
    await screen.findByTestId('branch-card-b-sparse')

    // 1. Rename only -> omits untouched null/blank address/city/state/postalCode and unchanged phone
    fireEvent.click(screen.getByRole('button', { name: 'Edit branch Koramangala Wing' }))
    const renameDialog = within(screen.getByRole('dialog', { name: 'Edit branch' }))
    fireEvent.change(renameDialog.getByLabelText('Branch name'), { target: { value: 'Koramangala North' } })
    fireEvent.click(renameDialog.getByRole('button', { name: 'Save Branch' }))

    await waitFor(() =>
      expect(patchSpy).toHaveBeenNthCalledWith(1, '/clinics/my-clinic/branches/b-sparse', {
        name: 'Koramangala North',
      }),
    )

    // 2. Status toggle only -> sends only { isActive: false }
    fireEvent.click(screen.getByRole('button', { name: 'Edit branch Koramangala North' }))
    const toggleDialog = within(screen.getByRole('dialog', { name: 'Edit branch' }))
    fireEvent.click(toggleDialog.getByLabelText('Branch active status'))
    fireEvent.click(toggleDialog.getByRole('button', { name: 'Save Branch' }))

    await waitFor(() =>
      expect(patchSpy).toHaveBeenNthCalledWith(2, '/clinics/my-clinic/branches/b-sparse', {
        isActive: false,
      }),
    )

    // 3. Intentionally clear existing phone -> sends { phone: '' }, never null
    fireEvent.click(screen.getByRole('button', { name: 'Edit branch Koramangala North' }))
    const clearDialog = within(screen.getByRole('dialog', { name: 'Edit branch' }))
    fireEvent.change(clearDialog.getByLabelText('Branch phone'), { target: { value: '' } })
    fireEvent.click(clearDialog.getByRole('button', { name: 'Save Branch' }))

    await waitFor(() =>
      expect(patchSpy).toHaveBeenNthCalledWith(3, '/clinics/my-clinic/branches/b-sparse', {
        phone: '',
      }),
    )
    expect(patchSpy.mock.calls[2][1].phone).toBe('')
    expect('address' in patchSpy.mock.calls[2][1]).toBe(false)
  })

  it('ignores out-of-order stale staff responses when rapidly switching branch filters and preserves global practitioner cache', async () => {
    setSessionUser(ORG_ADMIN_USER)
    let resolveSlowB2
    let resolveSlowAll
    let initialAllServed = false

    vi.spyOn(apiClient, 'get').mockImplementation((path, params) => {
      if (path === '/clinics/my-clinic/branches') return Promise.resolve(SAMPLE_BRANCHES)
      if (path === '/clinics/my-clinic/staff/roles') return Promise.resolve(ALL_ROLES)
      if (path === '/clinics/my-clinic/staff') {
        if (params?.branchId === 'b2') {
          if (!resolveSlowB2) {
            return new Promise((resolve) => {
              resolveSlowB2 = resolve
            })
          }
          return Promise.resolve([SAMPLE_STAFF[2]])
        }
        if (params?.branchId === 'b1') {
          return Promise.resolve([SAMPLE_STAFF[1]])
        }
        if (params?.branchId === 'unassigned') {
          return Promise.resolve([SAMPLE_STAFF[3]])
        }
        if (!initialAllServed) {
          initialAllServed = true
          return Promise.resolve(SAMPLE_STAFF)
        }
        return new Promise((resolve) => {
          resolveSlowAll = resolve
        })
      }
      return Promise.resolve([])
    })

    render(<StaffManagementPage />)
    await screen.findByTestId('branch-card-b2')

    // Clinic-wide practitioner cache populated cleanly from unfiltered Org Admin load
    expect(getClinicStaffDoctors().map((d) => d.name)).toEqual(['Dr. Asha Nair', 'Dr. Rohan Kapoor'])

    // 1. Switch b2 (slow) -> immediately switch to b1 (fast) before b2 resolves
    const branchSelect = screen.getByLabelText('Filter by branch')
    fireEvent.change(branchSelect, { target: { value: 'b2' } })
    await waitFor(() => expect(typeof resolveSlowB2).toBe('function'))
    fireEvent.change(branchSelect, { target: { value: 'b1' } })

    await screen.findByText('Dr. Asha Nair')
    expect(screen.queryByText('Dr. Rohan Kapoor')).not.toBeInTheDocument()

    // Late resolution of stale b2 response must NOT overwrite b1 table rows
    resolveSlowB2([SAMPLE_STAFF[2]])
    await waitFor(() => expect(screen.getByText('Dr. Asha Nair')).toBeInTheDocument())
    expect(screen.queryByText('Dr. Rohan Kapoor')).not.toBeInTheDocument()

    // 2. Switch ALL (slow) -> immediately switch to b2 (fast) -> resolve stale ALL late
    fireEvent.change(branchSelect, { target: { value: 'ALL' } })
    await waitFor(() => expect(typeof resolveSlowAll).toBe('function'))
    fireEvent.change(branchSelect, { target: { value: 'b2' } })

    await screen.findByText('Dr. Rohan Kapoor')
    expect(screen.queryByText('Dr. Asha Nair')).not.toBeInTheDocument()

    resolveSlowAll([
      ORG_ADMIN_USER,
      { id: 'doc-stale', fullName: 'Dr. Stale Response', role: 'DOCTOR', isActive: true, branchId: 'b1' },
    ])
    await waitFor(() => expect(screen.getByText('Dr. Rohan Kapoor')).toBeInTheDocument())
    expect(screen.queryByText('Dr. Stale Response')).not.toBeInTheDocument()
    // Stale unfiltered response must NOT overwrite the clinic-wide practitioner cache either
    expect(getClinicStaffDoctors().map((d) => d.name)).toEqual(['Dr. Asha Nair', 'Dr. Rohan Kapoor'])
  })

  it('shows dedicated Branch Assignment Required UX on dashboard and non-staff portal routes when unassigned Branch Admin gets 403', async () => {
    const unassignedBa = {
      ...BRANCH_ADMIN_B1,
      branchId: null,
      multiBranch: false,
    }
    setSessionUser(unassignedBa)
    initClinicSession(unassignedBa.clinicId)

    vi.spyOn(apiClient, 'get').mockRejectedValue(
      Object.assign(new Error('No branch assigned to this administrator.'), { status: 403, code: 'BRANCH_ASSIGNMENT_REQUIRED' }),
    )
    await syncWithBackend({ force: true })

    // 1. Dashboard renders dedicated fail-closed card (no generic error or fake KPIs)
    const dashboardView = render(
      <MemoryRouter initialEntries={['/dashboard']}>
        <ClinicDashboard currentUser={unassignedBa} navigateTo={vi.fn()} />
      </MemoryRouter>,
    )
    const dashCard = await screen.findByTestId('dashboard-branch-assignment-required')
    expect(dashCard).toHaveTextContent('Branch Assignment Required')
    expect(dashCard).toHaveTextContent('No branch assigned to this administrator.')
    expect(screen.queryByText("Today's appointments")).not.toBeInTheDocument()
    dashboardView.unmount()

    // 2. Non-dashboard routes in StaffPortal show dedicated Branch Assignment Required banner instead of Action Could Not Be Saved
    const portalView = render(
      <MemoryRouter initialEntries={['/patients/list']}>
        <StaffPortal user={unassignedBa}>
          <div>Patients placeholder</div>
        </StaffPortal>
      </MemoryRouter>,
    )
    const portalBanner = await screen.findByTestId('unassigned-branch-admin-banner')
    expect(portalBanner).toHaveTextContent('Branch Assignment Required')
    expect(screen.queryByText('Action Could Not Be Saved')).not.toBeInTheDocument()
    portalView.unmount()

    // 3. Assigned single-branch Branch Admin keeps normal dashboard rendering
    clearClinicStore()
    const assignedSingleBa = {
      ...BRANCH_ADMIN_B1,
      branchId: 'b1',
      multiBranch: false,
    }
    setSessionUser(assignedSingleBa)
    initClinicSession(assignedSingleBa.clinicId)
    vi.mocked(apiClient.get).mockResolvedValue([])
    await syncWithBackend({ force: true })

    render(
      <MemoryRouter initialEntries={['/dashboard']}>
        <ClinicDashboard currentUser={assignedSingleBa} navigateTo={vi.fn()} />
      </MemoryRouter>,
    )
    expect(await screen.findByText('Clinic Operations Dashboard')).toBeInTheDocument()
    expect(screen.queryByTestId('dashboard-branch-assignment-required')).not.toBeInTheDocument()
  })
  describe('demoting an Organization Administrator and 403 messaging', () => {
    const SECOND_ORG_ADMIN = {
      id: 'org-2',
      fullName: 'Deputy Owner',
      email: 'deputy@clinic.test',
      role: 'ORGANIZATION_ADMIN',
      isPrimaryContact: false,
      isActive: true,
      branchId: null,
      branch: null,
    }

    function mockOrgAdminApis() {
      const staffList = [...SAMPLE_STAFF, SECOND_ORG_ADMIN]
      vi.spyOn(apiClient, 'get').mockImplementation(async (path) => {
        if (path === '/clinics/my-clinic/branches') return SAMPLE_BRANCHES
        if (path === '/clinics/my-clinic/staff/roles') return ALL_ROLES
        if (path === '/clinics/my-clinic/staff') return staffList
        return []
      })
      return vi.spyOn(apiClient, 'patch').mockImplementation(async (_path, body) => ({ ...SECOND_ORG_ADMIN, ...body }))
    }

    async function openDeputyEditor() {
      render(<StaffManagementPage />)
      await screen.findByText('Deputy Owner')
      fireEvent.click(within(screen.getByText('Deputy Owner').closest('tr')).getByTitle('Edit details'))
      return within(screen.getByRole('dialog', { name: 'Edit staff member' }))
    }

    it.each(['DOCTOR', 'RECEPTIONIST', 'BRANCH_ADMIN'])(
      'requires an explicit active branch before demoting an Organization Admin to %s',
      async (role) => {
        setSessionUser(ORG_ADMIN_USER)
        const patchSpy = mockOrgAdminApis()
        const dialog = await openDeputyEditor()

        fireEvent.change(dialog.getByLabelText('Staff role'), { target: { value: role } })
        const branchSelect = dialog.getByLabelText('Staff branch')
        expect(branchSelect).toHaveValue('')
        expect(within(branchSelect).getByRole('option', { name: 'Select a branch…' })).toBeInTheDocument()
        expect(within(branchSelect).queryByRole('option', { name: /Old Annex/ })).not.toBeInTheDocument()

        fireEvent.click(dialog.getByRole('button', { name: 'Save Changes' }))
        expect(await dialog.findByText('Select the branch this staff member will belong to.')).toBeInTheDocument()
        expect(patchSpy).not.toHaveBeenCalled()

        fireEvent.change(branchSelect, { target: { value: 'b2' } })
        expect(dialog.queryByText('Select the branch this staff member will belong to.')).not.toBeInTheDocument()
        fireEvent.click(dialog.getByRole('button', { name: 'Save Changes' }))
        await waitFor(() =>
          expect(patchSpy).toHaveBeenCalledWith(
            '/clinics/my-clinic/staff/org-2',
            expect.objectContaining({ role, branchId: 'b2' }),
          ),
        )
      },
    )

    it('does not ask for a branch when the member stays an Organization Admin', async () => {
      setSessionUser(ORG_ADMIN_USER)
      const patchSpy = mockOrgAdminApis()
      const dialog = await openDeputyEditor()

      fireEvent.change(dialog.getByLabelText('Full name'), { target: { value: 'Deputy Owner Jr' } })
      fireEvent.click(dialog.getByRole('button', { name: 'Save Changes' }))
      await waitFor(() => expect(patchSpy).toHaveBeenCalled())
      expect('branchId' in patchSpy.mock.calls[0][1]).toBe(false)
    })

    it('requires a branch when promoting an unassigned member to Branch Admin, but not for other role changes', async () => {
      setSessionUser(ORG_ADMIN_USER)
      const patchSpy = mockOrgAdminApis()
      render(<StaffManagementPage />)
      await screen.findByText('Maya Thomas')
      fireEvent.click(within(screen.getByText('Maya Thomas').closest('tr')).getByTitle('Edit details'))
      const dialog = within(screen.getByRole('dialog', { name: 'Edit staff member' }))

      // Unassigned Nurse -> Receptionist: no branch demanded, none sent.
      fireEvent.change(dialog.getByLabelText('Staff role'), { target: { value: 'RECEPTIONIST' } })
      expect(within(dialog.getByLabelText('Staff branch')).getByRole('option', { name: 'Unassigned' })).toBeInTheDocument()

      // Unassigned Nurse -> Branch Admin: a branch must be chosen first.
      fireEvent.change(dialog.getByLabelText('Staff role'), { target: { value: 'BRANCH_ADMIN' } })
      fireEvent.click(dialog.getByRole('button', { name: 'Save Changes' }))
      expect(await dialog.findByText('Select the branch this staff member will belong to.')).toBeInTheDocument()
      expect(patchSpy).not.toHaveBeenCalled()

      fireEvent.change(dialog.getByLabelText('Staff branch'), { target: { value: 'b1' } })
      fireEvent.click(dialog.getByRole('button', { name: 'Save Changes' }))
      await waitFor(() =>
        expect(patchSpy).toHaveBeenCalledWith(
          '/clinics/my-clinic/staff/nurse-unassigned',
          expect.objectContaining({ role: 'BRANCH_ADMIN', branchId: 'b1' }),
        ),
      )
    })

    it('shows the Branch Assignment Required alert once, with no duplicate error banner', async () => {
      setSessionUser({ ...BRANCH_ADMIN_B1, branchId: null })
      const message = 'Branch assignment required before accessing clinic resources.'
      vi.spyOn(apiClient, 'get').mockImplementation(async () => {
        throw Object.assign(new Error(message), { code: 'BRANCH_ASSIGNMENT_REQUIRED', status: 403 })
      })

      render(<StaffManagementPage />)
      await screen.findByTestId('branch-assignment-required-alert')
      expect(screen.getAllByText(message)).toHaveLength(1)
      expect(screen.queryByRole('button', { name: 'Reload staff' })).not.toBeInTheDocument()
    })

    it('keeps the normal error banner for an ordinary 403', async () => {
      setSessionUser({ ...BRANCH_ADMIN_B1 })
      const message = 'You do not have permission to view this.'
      vi.spyOn(apiClient, 'get').mockImplementation(async (path) => {
        if (path === '/clinics/my-clinic/staff') throw Object.assign(new Error(message), { status: 403 })
        return path === '/clinics/my-clinic/branches' ? SAMPLE_BRANCHES : ALL_ROLES
      })

      render(<StaffManagementPage />)
      expect(await screen.findByText(message)).toBeInTheDocument()
      expect(screen.queryByTestId('branch-assignment-required-alert')).not.toBeInTheDocument()
    })
  })
})
