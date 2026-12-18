import { browserLocalStorage, browserSessionStorage } from '@/services/browserStorage'
import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import App from '@/App'
import AppRoutes from '@/routes/appRoutes'
import StaffManagementPage from '@/pages/settings/StaffManagementPage'
import ClinicDashboard from '@/pages/dashboard/ClinicDashboard'
import StaffPortal from '@/StaffPortal'
import { apiClient } from '@/services/apiClient'
import { ACCESS_DENIED, AUTH_SESSION_CHANGED, notifyAccessDenied } from '@/services/authSession'
import { STORAGE_KEYS, getCurrentUser, restoreSession } from '@/services/authService'
import { BRANCH_ASSIGNMENT_REQUIRED, isBranchAssignmentRequiredError } from '@/services/permissions'
import { clearClinicStaffStore } from '@/services/clinicStaffStore'
import { clearClinicStore, initClinicSession, syncWithBackend } from '@/services/clinicStore'

const BRANCH_ADMIN = {
  id: 'ba-1', name: 'Priya Menon', fullName: 'Priya Menon', email: 'priya@clinic.test', role: 'BRANCH_ADMIN',
  isActive: true, clinicId: 'clinic-multi-1', branchId: 'b1', multiBranch: false,
}
const NO_ASSIGNMENT = 'No branch is assigned to your account. Ask an Organization Administrator to assign one.'
const RESTRICTED = 'Only Organization Administrators may do this in a multi-branch clinic.'
const forbidden = (message, code) => Object.assign(new Error(message), { status: 403, ...(code && { code }) })

function setSessionUser(user) {
  browserSessionStorage.setItem(STORAGE_KEYS.USER, JSON.stringify(user))
  browserSessionStorage.setItem(STORAGE_KEYS.TOKEN, 'synthetic-access-token')
}
const reply = (status, body = {}) => ({ ok: status >= 200 && status < 300, status, json: async () => body })

beforeEach(() => {
  browserLocalStorage.clear(); browserSessionStorage.clear(); clearClinicStaffStore(); clearClinicStore()
})
afterEach(() => {
  cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals()
  browserLocalStorage.clear(); browserSessionStorage.clear(); clearClinicStaffStore(); clearClinicStore()
})

describe('403 handling: only a confirmed missing branch is reported as a missing branch', () => {
  it('apiClient keeps the API\'s machine-readable code and tells restricted actions apart', async () => {
    browserSessionStorage.setItem(STORAGE_KEYS.TOKEN, 'synthetic-access-token')
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(reply(403, { statusCode: 403, message: NO_ASSIGNMENT, code: BRANCH_ASSIGNMENT_REQUIRED }))
      .mockResolvedValueOnce(reply(403, { statusCode: 403, message: RESTRICTED })))
    const missing = await apiClient.get('/clinics/my-clinic/staff').catch(e => e)
    const restricted = await apiClient.get('/clinics/my-clinic/export').catch(e => e)
    expect(missing).toMatchObject({ status: 403, code: BRANCH_ASSIGNMENT_REQUIRED, message: NO_ASSIGNMENT })
    expect(restricted).toMatchObject({ status: 403, message: RESTRICTED })
    expect(restricted.code).toBeUndefined()
    expect(isBranchAssignmentRequiredError(missing)).toBe(true)
    expect(isBranchAssignmentRequiredError(restricted)).toBe(false)
    expect(isBranchAssignmentRequiredError({ status: 404, code: BRANCH_ASSIGNMENT_REQUIRED })).toBe(false)
    expect(isBranchAssignmentRequiredError(null)).toBe(false)
  })

  it('Staff Management shows the real message, not "Branch Assignment Required", for any other 403', async () => {
    // Even a Branch Admin whose profile has no branch: the status alone proves nothing.
    for (const user of [BRANCH_ADMIN, { ...BRANCH_ADMIN, branchId: null }]) {
      setSessionUser({ ...user, multiBranch: true })
      vi.spyOn(apiClient, 'get').mockImplementation(async path => {
        if (path === '/clinics/my-clinic/staff') throw forbidden('Your role does not permit this operation.')
        return []
      })
      const view = render(<StaffManagementPage />)
      expect(await screen.findByText('Your role does not permit this operation.')).toBeInTheDocument()
      expect(screen.queryByTestId('branch-assignment-required-alert')).not.toBeInTheDocument()
      view.unmount(); vi.restoreAllMocks()
    }
  })

  it('Staff Management reports a missing branch when the API says so', async () => {
    setSessionUser({ ...BRANCH_ADMIN, branchId: null })
    vi.spyOn(apiClient, 'get').mockImplementation(async path => {
      if (path === '/clinics/my-clinic/staff') throw forbidden(NO_ASSIGNMENT, BRANCH_ASSIGNMENT_REQUIRED)
      return []
    })
    render(<StaffManagementPage />)
    const alert = await screen.findByTestId('branch-assignment-required-alert')
    expect(alert).toHaveTextContent('Branch Assignment Required')
    expect(alert).toHaveTextContent(NO_ASSIGNMENT)
  })

  it('Dashboard and portal do not claim a missing branch for a restricted-action 403', async () => {
    for (const user of [BRANCH_ADMIN, { ...BRANCH_ADMIN, branchId: null }]) {
      setSessionUser(user); initClinicSession(user.clinicId)
      vi.spyOn(apiClient, 'get').mockRejectedValue(forbidden(RESTRICTED))
      await syncWithBackend({ force: true })

      const dashboard = render(<MemoryRouter><ClinicDashboard currentUser={user} navigateTo={vi.fn()} /></MemoryRouter>)
      expect(screen.queryByTestId('dashboard-branch-assignment-required')).not.toBeInTheDocument()
      dashboard.unmount()

      const portal = render(
        <MemoryRouter initialEntries={['/patients/list']}>
          <StaffPortal user={user}><div>Patients placeholder</div></StaffPortal>
        </MemoryRouter>,
      )
      await waitFor(() => expect(screen.getAllByText(new RegExp(RESTRICTED.slice(0, 30))).length).toBeGreaterThan(0))
      expect(screen.queryByTestId('unassigned-branch-admin-banner')).not.toBeInTheDocument()
      portal.unmount(); vi.restoreAllMocks(); clearClinicStore()
    }
  })

  it('Dashboard and portal show the assignment message when the API confirms it', async () => {
    const user = { ...BRANCH_ADMIN, branchId: null }
    setSessionUser(user); initClinicSession(user.clinicId)
    vi.spyOn(apiClient, 'get').mockRejectedValue(forbidden(NO_ASSIGNMENT, BRANCH_ASSIGNMENT_REQUIRED))
    await syncWithBackend({ force: true })
    const dashboard = render(<MemoryRouter><ClinicDashboard currentUser={user} navigateTo={vi.fn()} /></MemoryRouter>)
    expect(await screen.findByTestId('dashboard-branch-assignment-required')).toHaveTextContent(NO_ASSIGNMENT)
    dashboard.unmount()
    render(
      <MemoryRouter initialEntries={['/patients/list']}>
        <StaffPortal user={user}><div>Patients placeholder</div></StaffPortal>
      </MemoryRouter>,
    )
    expect(await screen.findByTestId('unassigned-branch-admin-banner')).toHaveTextContent('Branch Assignment Required')
  })
})

describe('Branch Admin permissions follow the current profile', () => {
  const clinicLink = 'sidebar-link-set.clinic'

  it('restoreSession replaces the stored profile, so multiBranch and branchId are current', async () => {
    setSessionUser(BRANCH_ADMIN)
    const changed = vi.fn()
    window.addEventListener(AUTH_SESSION_CHANGED, changed)
    vi.spyOn(apiClient, 'get').mockResolvedValue({ ...BRANCH_ADMIN, multiBranch: true, branchId: 'b2' })
    await restoreSession()
    window.removeEventListener(AUTH_SESSION_CHANGED, changed)
    expect(getCurrentUser()).toMatchObject({ multiBranch: true, branchId: 'b2' })
    expect(changed).toHaveBeenCalled()
  })

  it('restricted menus and routes switch as soon as the profile says multiBranch, with no new login', async () => {
    setSessionUser(BRANCH_ADMIN)
    const view = render(
      <MemoryRouter initialEntries={['/settings/staff']}>
        <AppRoutes currentUser={BRANCH_ADMIN} renderLandingPage={() => null} />
      </MemoryRouter>,
    )
    expect(await screen.findByTestId(clinicLink)).toBeInTheDocument()
    view.rerender(
      <MemoryRouter initialEntries={['/settings/staff']}>
        <AppRoutes currentUser={{ ...BRANCH_ADMIN, multiBranch: true }} renderLandingPage={() => null} />
      </MemoryRouter>,
    )
    await waitFor(() => expect(screen.queryByTestId(clinicLink)).not.toBeInTheDocument())
    expect(screen.getByTestId('sidebar-link-set.staff')).toBeInTheDocument()
  })

  it('a refused request makes the app re-read the profile at once, and the menu follows', async () => {
    // A second branch was opened after this Branch Admin signed in: their cached profile is stale.
    setSessionUser(BRANCH_ADMIN)
    let profile = { ...BRANCH_ADMIN }
    vi.spyOn(apiClient, 'get').mockImplementation(async path => path === '/auth/me' ? profile : [])
    render(<MemoryRouter initialEntries={['/settings/staff']}><App /></MemoryRouter>)
    expect(await screen.findByTestId(clinicLink)).toBeInTheDocument()

    profile = { ...BRANCH_ADMIN, multiBranch: true }
    const denied = vi.fn()
    window.addEventListener(ACCESS_DENIED, denied)
    await act(async () => { notifyAccessDenied() })
    window.removeEventListener(ACCESS_DENIED, denied)
    expect(denied).toHaveBeenCalled()
    await waitFor(() => expect(screen.queryByTestId(clinicLink)).not.toBeInTheDocument(), { timeout: 4000 })
    expect(getCurrentUser()).toMatchObject({ multiBranch: true })
  })

  it('apiClient announces a 403 on clinic data, but not on /auth endpoints', async () => {
    browserSessionStorage.setItem(STORAGE_KEYS.TOKEN, 'synthetic-access-token')
    vi.stubGlobal('fetch', vi.fn(async () => reply(403, { message: RESTRICTED })))
    const denied = vi.fn()
    window.addEventListener(ACCESS_DENIED, denied)
    await apiClient.get('/auth/me').catch(() => {})
    expect(denied).not.toHaveBeenCalled()
    await apiClient.get('/clinics/my-clinic/export').catch(() => {})
    expect(denied).toHaveBeenCalledTimes(1)
    window.removeEventListener(ACCESS_DENIED, denied)
  })
})
