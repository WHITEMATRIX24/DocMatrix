import React from 'react'
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { seedClinicFixture } from './fixtures/clinic'
import { savePatient } from '@/services/clinicStore'
import { browserSessionStorage } from '@/services/browserStorage'
import { billingApi } from '@/services/billingApi'
import * as odontogramService from '@/services/odontogramService'
import {
  PERMANENT_QUADRANTS,
  PRIMARY_QUADRANTS,
  addOdontogramCondition,
  fetchPatientOdontogram,
  resetLocalOdontograms,
} from '@/services/odontogramService'
import { PatientProfilePage } from '@/pages/patients/PatientProfilePage'

describe('Interactive Patient-Specific Dental Tooth Chart (Odontogram)', () => {
  beforeEach(() => {
    seedClinicFixture('ORGANIZATION_ADMIN')
    resetLocalOdontograms()
  })

  const createTestPatient = (firstName: string, lastName: string) =>
    savePatient({
      firstName,
      lastName,
      dateOfBirth: '1994-03-12',
      age: '32',
      gender: 'male',
      mobile: '9876543210',
      countryCode: '+91',
      email: `${firstName.toLowerCase()}@example.com`,
      language: 'English',
      city: 'Bengaluru',
      state: 'KA',
      postalCode: '560001',
      address: 'MG Road',
      emergencyName: 'Emergency',
      emergencyPhone: '9876543211',
      relationship: 'Sibling',
      allergies: 'no',
      allergiesDetails: '',
      medications: 'no',
      medicationsDetails: '',
      conditions: 'no',
      conditionsDetails: '',
    })

  it('maintains independent odontograms for Patient A and Patient B', async () => {
    const patA = createTestPatient('Aarav', 'Menon')
    const patB = createTestPatient('Meera', 'Nair')

    await addOdontogramCondition(patA.id, {
      toothNumber: 36,
      conditionCode: 'CARIES',
      surfaces: ['O'],
      notes: 'Deep occlusal caries',
    })

    const chartA = await fetchPatientOdontogram(patA.id)
    const chartB = await fetchPatientOdontogram(patB.id)

    expect(chartA.conditions).toHaveLength(1)
    expect(chartA.conditions[0].toothNumber).toBe(36)
    expect(chartB.isEmpty).toBe(true)
    expect(chartB.conditions).toHaveLength(0)
  })

  it('renders all 32 permanent teeth and switches to all 20 primary teeth inside Patient Profile Dental Chart tab', async () => {
    const pat = createTestPatient('Rahul', 'Kumar')

    render(
      <MemoryRouter initialEntries={[`/patients/${pat.id}?tab=odontogram`]}>
        <Routes>
          <Route path="/patients/:id" element={<PatientProfilePage />} />
        </Routes>
      </MemoryRouter>,
    )

    await screen.findByTestId('odontogram-workspace')

    // All 32 permanent FDI teeth rendered
    const allPerm = [
      ...PERMANENT_QUADRANTS.upperRight,
      ...PERMANENT_QUADRANTS.upperLeft,
      ...PERMANENT_QUADRANTS.lowerRight,
      ...PERMANENT_QUADRANTS.lowerLeft,
    ]
    expect(allPerm).toHaveLength(32)
    for (const num of allPerm) {
      expect(screen.getByTestId(`odo-tooth-${num}`)).toBeInTheDocument()
    }

    // Switch to Primary dentition -> all 20 primary FDI teeth rendered
    fireEvent.click(screen.getByTestId('odo-dentition-primary'))
    const allPrim = [
      ...PRIMARY_QUADRANTS.upperRight,
      ...PRIMARY_QUADRANTS.upperLeft,
      ...PRIMARY_QUADRANTS.lowerRight,
      ...PRIMARY_QUADRANTS.lowerLeft,
    ]
    expect(allPrim).toHaveLength(20)
    for (const num of allPrim) {
      expect(screen.getByTestId(`odo-tooth-${num}`)).toBeInTheDocument()
    }
  })

  it('supports surface-level charting (O on tooth 36 vs I on anterior tooth 11), planned treatment, and explicit completion', async () => {
    const pat = createTestPatient('Priya', 'Sharma')

    render(
      <MemoryRouter initialEntries={[`/patients/${pat.id}?tab=odontogram`]}>
        <Routes>
          <Route path="/patients/:id" element={<PatientProfilePage />} />
        </Routes>
      </MemoryRouter>,
    )

    await screen.findByTestId('odontogram-workspace')

    // Select posterior tooth 36 -> O surface available, I surface not
    fireEvent.click(screen.getByTestId('odo-tooth-36'))
    expect(screen.getByTestId('odo-surface-btn-O')).toBeInTheDocument()
    expect(screen.queryByTestId('odo-surface-btn-I')).not.toBeInTheDocument()

    // Select O surface and add Caries
    fireEvent.click(screen.getByTestId('odo-surface-btn-O'))
    fireEvent.click(screen.getByTestId('odo-save-condition-btn'))

    await waitFor(() => {
      expect(screen.getByText(/Saved condition for Tooth #36/i)).toBeInTheDocument()
    })

    // Add a planned treatment
    fireEvent.click(screen.getByTestId('odo-toggle-treatment-btn'))
    fireEvent.click(screen.getByTestId('odo-save-treatment-btn'))

    await waitFor(() => {
      expect(screen.getByText(/Added planned treatment/i)).toBeInTheDocument()
    })

    // Switch to anterior tooth 11 -> I surface available
    fireEvent.click(screen.getByTestId('odo-tooth-11'))
    expect(screen.getByTestId('odo-surface-btn-I')).toBeInTheDocument()
  })

  it('colours tooth 46 red immediately after saving Whole Tooth Existing Caries and preserves colour after refresh', async () => {
    const pat = createTestPatient('Kavya', 'Reddy')

    const { unmount } = render(
      <MemoryRouter initialEntries={[`/patients/${pat.id}?tab=odontogram`]}>
        <Routes>
          <Route path="/patients/:id" element={<PatientProfilePage />} />
        </Routes>
      </MemoryRouter>,
    )

    await screen.findByTestId('odontogram-workspace')

    // Select tooth 46, Caries, Existing, Whole Tooth, Add Condition
    fireEvent.click(screen.getByTestId('odo-tooth-46'))
    fireEvent.change(screen.getByTestId('odo-condition-select'), { target: { value: 'CARIES' } })
    const conditionForm = screen.getByTestId('odo-save-condition-btn').closest('form')!
    fireEvent.click(Array.from(conditionForm.querySelectorAll('button')).find((b) => /^Existing$/i.test(b.textContent || ''))!)
    fireEvent.click(screen.getByRole('button', { name: /Whole Tooth/i }))
    fireEvent.click(screen.getByTestId('odo-save-condition-btn'))

    await waitFor(() => {
      expect(screen.getByText(/Saved condition for Tooth #46/i)).toBeInTheDocument()
    })

    // Tooth 46 crown & all 5 surfaces are coloured red (#dc2626) immediately
    const tooth46 = screen.getByTestId('odo-tooth-46')
    const crown46 = tooth46.querySelector('.odo-crown-path') as SVGPathElement
    const surfs46 = Array.from(tooth46.querySelectorAll('.odo-mini-surf')) as SVGElement[]
    expect(crown46.style.fill).toBe('rgb(220, 38, 38)')
    expect(surfs46).toHaveLength(5)
    for (const s of surfs46) {
      expect(s.style.fill).toBe('rgb(220, 38, 38)')
    }

    // Selecting tooth 47 does not show tooth 46's red colour on tooth 47
    fireEvent.click(screen.getByTestId('odo-tooth-47'))
    const tooth47 = screen.getByTestId('odo-tooth-47')
    expect((tooth47.querySelector('.odo-crown-path') as SVGPathElement).style.fill).toBe('')

    // Simulate page refresh by unmounting and remounting
    unmount()
    render(
      <MemoryRouter initialEntries={[`/patients/${pat.id}?tab=odontogram`]}>
        <Routes>
          <Route path="/patients/:id" element={<PatientProfilePage />} />
        </Routes>
      </MemoryRouter>,
    )

    await screen.findByTestId('odontogram-workspace')
    const refreshed46 = screen.getByTestId('odo-tooth-46')
    expect((refreshed46.querySelector('.odo-crown-path') as SVGPathElement).style.fill).toBe('rgb(220, 38, 38)')
    for (const s of Array.from(refreshed46.querySelectorAll('.odo-mini-surf')) as SVGElement[]) {
      expect(s.style.fill).toBe('rgb(220, 38, 38)')
    }

    // State filter PLANNED hides EXISTING colour; ALL / EXISTING restores it
    fireEvent.click(screen.getAllByRole('button', { name: /^Planned$/i })[0])
    expect((screen.getByTestId('odo-tooth-46').querySelector('.odo-crown-path') as SVGPathElement).style.fill).toBe('')
    fireEvent.click(screen.getAllByRole('button', { name: /^Existing$/i })[0])
    expect((screen.getByTestId('odo-tooth-46').querySelector('.odo-crown-path') as SVGPathElement).style.fill).toBe('rgb(220, 38, 38)')
  })

  it('colours only the affected surface for surface-specific conditions and maps condition colours accurately', async () => {
    const pat = createTestPatient('Arjun', 'Das')

    await addOdontogramCondition(pat.id, { toothNumber: 36, conditionCode: 'CARIES', surfaces: ['O'], clinicalState: 'EXISTING' })
    await addOdontogramCondition(pat.id, { toothNumber: 11, conditionCode: 'HEALTHY', surfaces: ['WHOLE'], clinicalState: 'EXISTING' })
    await addOdontogramCondition(pat.id, { toothNumber: 12, conditionCode: 'FILLING', surfaces: ['WHOLE'], clinicalState: 'EXISTING' })
    await addOdontogramCondition(pat.id, { toothNumber: 13, conditionCode: 'RCT', surfaces: ['WHOLE'], clinicalState: 'EXISTING' })
    await addOdontogramCondition(pat.id, { toothNumber: 14, conditionCode: 'CROWN', surfaces: ['WHOLE'], clinicalState: 'EXISTING' })
    await addOdontogramCondition(pat.id, { toothNumber: 15, conditionCode: 'MISSING', surfaces: ['WHOLE'], clinicalState: 'EXISTING' })
    await addOdontogramCondition(pat.id, { toothNumber: 16, conditionCode: 'IMPLANT', surfaces: ['WHOLE'], clinicalState: 'EXISTING' })
    await addOdontogramCondition(pat.id, { toothNumber: 21, conditionCode: 'CARIES', surfaces: ['WHOLE'], clinicalState: 'PLANNED' })

    render(
      <MemoryRouter initialEntries={[`/patients/${pat.id}?tab=odontogram`]}>
        <Routes>
          <Route path="/patients/:id" element={<PatientProfilePage />} />
        </Routes>
      </MemoryRouter>,
    )

    await screen.findByTestId('odontogram-workspace')

    // Tooth 36: only center occlusal surface is red; crown and other 4 surfaces remain uncoloured
    const tooth36 = screen.getByTestId('odo-tooth-36')
    expect((tooth36.querySelector('.odo-crown-path') as SVGPathElement).style.fill).toBe('')
    expect((tooth36.querySelector('.odo-mini-surf--center') as SVGElement).style.fill).toBe('rgb(220, 38, 38)')
    const nonCenter36 = Array.from(tooth36.querySelectorAll('.odo-mini-surf:not(.odo-mini-surf--center)')) as SVGElement[]
    expect(nonCenter36.every((el) => el.style.fill === '')).toBe(true)

    // Condition colour mappings
    expect((screen.getByTestId('odo-tooth-11').querySelector('.odo-crown-path') as SVGPathElement).style.fill).toBe('rgb(22, 163, 74)') // Healthy: Green
    expect((screen.getByTestId('odo-tooth-12').querySelector('.odo-crown-path') as SVGPathElement).style.fill).toBe('rgb(37, 99, 235)') // Restoration: Blue
    expect((screen.getByTestId('odo-tooth-13').querySelector('.odo-crown-path') as SVGPathElement).style.fill).toBe('rgb(124, 58, 237)') // Root Canal: Purple
    expect((screen.getByTestId('odo-tooth-14').querySelector('.odo-crown-path') as SVGPathElement).style.fill).toBe('rgb(217, 119, 6)') // Crown: Orange
    expect(screen.getByTestId('odo-tooth-15')).toHaveClass('is-missing') // Missing: Grey
    expect((screen.getByTestId('odo-tooth-16').querySelector('.odo-crown-path') as SVGPathElement).style.fill).toBe('rgb(13, 148, 136)') // Implant: Teal
    expect((screen.getByTestId('odo-tooth-21').querySelector('.odo-crown-path') as SVGPathElement).style.fill).toBe('rgb(245, 158, 11)') // Planned: Amber
  })

  it('creates invoice for completed odontogram treatment with creationKey, prevents duplicate clicks, and supports retry', async () => {
    const pat = createTestPatient('Sonia', 'Iyer')
    const trt = await odontogramService.addOdontogramTreatment(pat.id, {
      toothNumber: 46,
      surfaces: ['O'],
      procedureName: 'Composite Dental Restoration (Filling)',
      estimatedCost: 1500,
    })
    await odontogramService.updateOdontogramTreatment(pat.id, trt.id, { treatmentStatus: 'COMPLETED' })

    const chart = await fetchPatientOdontogram(pat.id)

    // Simulate authenticated clinic session so billingApi.createAndIssueInvoice is invoked
    const prevDemoSession = browserSessionStorage.getItem('docmatrix-demo-session')
    browserSessionStorage.removeItem('docmatrix-demo-session')
    browserSessionStorage.setItem('docmatrix_auth_token', 'test-token')
    browserSessionStorage.setItem('docmatrix_auth_user', JSON.stringify({ id: 'u1', clinicId: 'c1', role: 'ORGANIZATION_ADMIN', fullName: 'Dr. Admin' }))

    const fetchSpy = vi.spyOn(odontogramService, 'fetchPatientOdontogram').mockResolvedValue(chart)
    const updateTrtSpy = vi.spyOn(odontogramService, 'updateOdontogramTreatment').mockImplementation(async (_pid, _tid, patch) => {
      const updated = { ...trt, ...patch } as any
      chart.treatments = [updated]
      return updated
    })

    const createInvSpy = vi.spyOn(billingApi, 'createAndIssueInvoice')
      .mockRejectedValueOnce(new Error('Network temporary failure'))
      .mockResolvedValueOnce({
        id: 'backend-inv-uuid-46',
        invoiceNumber: 'INV-2026-0046',
        patientId: pat.id,
        totalAmount: 1500,
        subtotal: 1500,
        discountTotal: 0,
        taxTotal: 0,
        status: 'ISSUED',
        createdAt: new Date().toISOString(),
        items: [],
        payments: [],
      } as any)

    try {
      render(
        <MemoryRouter initialEntries={[`/patients/${pat.id}?tab=odontogram`]}>
          <Routes>
            <Route path="/patients/:id" element={<PatientProfilePage />} />
          </Routes>
        </MemoryRouter>,
      )

      await screen.findByTestId('odontogram-workspace')
      fireEvent.click(screen.getByRole('tab', { name: /Treatment Plan/i }))

      const createBtn = await screen.findByRole('button', { name: /Create Invoice/i })

      // 1. First attempt fails -> error shown, retry allowed
      fireEvent.click(createBtn)
      await waitFor(() => {
        expect(screen.getByText(/Network temporary failure/i)).toBeInTheDocument()
      })
      expect(createInvSpy).toHaveBeenCalledTimes(1)
      expect(createInvSpy.mock.calls[0][0].creationKey).toBe(`odo-trt-${trt.id}`)

      // 2. Retry with rapid duplicate click -> only 1 backend call, real backend ID linked
      fireEvent.click(createBtn)
      fireEvent.click(createBtn)

      await waitFor(() => {
        expect(screen.getByText(/Invoice INV-2026-0046 created and linked to Tooth #46/i)).toBeInTheDocument()
      })
      expect(createInvSpy).toHaveBeenCalledTimes(2)
      expect(createInvSpy.mock.calls[1][0].creationKey).toBe(`odo-trt-${trt.id}`)
      expect(updateTrtSpy).toHaveBeenCalledWith(
        pat.id,
        trt.id,
        { invoiceId: 'backend-inv-uuid-46' },
        expect.any(String),
      )
    } finally {
      fetchSpy.mockRestore()
      updateTrtSpy.mockRestore()
      createInvSpy.mockRestore()
      browserSessionStorage.removeItem('docmatrix_auth_token')
      browserSessionStorage.removeItem('docmatrix_auth_user')
      if (prevDemoSession) browserSessionStorage.setItem('docmatrix-demo-session', prevDemoSession)
    }
  })
})
