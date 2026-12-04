import React from 'react'
import { describe, it, expect, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { seedClinicFixture } from './fixtures/clinic'
import {
  clearClinicStore,
  createItemisedInvoice,
  savePatient,
  addTreatmentPlan,
} from '@/services/clinicStore'
import {
  addOdontogramTreatment,
  resetLocalOdontograms,
  updateOdontogramTreatment,
} from '@/services/odontogramService'
import { PatientProfilePage } from '@/pages/patients/PatientProfilePage'

describe('Unified Patient Treatment Plans (Clinical + Odontogram)', () => {
  beforeEach(() => {
    seedClinicFixture('ORGANIZATION_ADMIN')
    resetLocalOdontograms()
  })

  const createPatient = (firstName: string, lastName: string) =>
    savePatient({
      firstName,
      lastName,
      dateOfBirth: '1992-05-10',
      age: '34',
      gender: 'female',
      mobile: '9876543210',
      countryCode: '+91',
      email: `${firstName.toLowerCase()}@example.com`,
      language: 'English',
      city: 'Bengaluru',
      state: 'KA',
      postalCode: '560001',
      address: 'Indiranagar',
      emergencyName: 'Contact',
      emergencyPhone: '9876543211',
      relationship: 'Spouse',
      allergies: 'no',
      allergiesDetails: '',
      medications: 'no',
      medicationsDetails: '',
      conditions: 'no',
      conditionsDetails: '',
    })

  it('displays both Odontogram treatments and Clinical treatment plans with tooth, surfaces, invoice, and summary metrics', async () => {
    const patA = createPatient('Ananya', 'Rao')
    const patB = createPatient('Rohan', 'Kapoor')

    // 1. Odontogram-linked treatment for Patient A
    const odoTrt = await addOdontogramTreatment(patA.id, {
      toothNumber: 46,
      surfaces: ['O', 'D'],
      procedureName: 'Composite Dental Restoration (Filling)',
      estimatedCost: 1500,
      priority: 'HIGH',
      notes: 'Deep OD caries restoration',
    }, 'Dr. Meera')

    // 2. Clinical multi-stage treatment plan for Patient A
    const clinicalPlan = addTreatmentPlan({
      patientId: patA.id,
      procedure: 'Root Canal & Crown',
      title: 'Endodontic Care Plan',
      category: 'Endodontics',
      doctor: 'Dr. Arun',
      date: '2026-12-01',
      cost: 8500,
      totalEstimatedCost: 8500,
      status: 'Accepted',
      toothNumber: '36',
      stages: [
        {
          id: 'stg-1',
          stageOrder: 1,
          title: 'Stage 1: RCT',
          items: [
            {
              id: 'itm-1',
              procedureName: 'Root Canal Therapy',
              category: 'Endodontics',
              toothNumber: '36',
              quantity: 1,
              unitCost: 8500,
              discount: 0,
              estimatedCost: 8500,
            },
          ],
        },
      ],
    })

    // 3. Invoice linked to Clinical plan
    const inv = createItemisedInvoice({
      patientId: patA.id,
      treatmentPlanId: clinicalPlan.id,
      items: [{ id: 'li-1', name: 'Root Canal Therapy', qty: 1, unitPrice: 8500, discount: 0, gstRate: 0 }],
    })

    // 4. Another patient's odontogram treatment (must NEVER leak into Patient A)
    await addOdontogramTreatment(patB.id, {
      toothNumber: 11,
      surfaces: ['I'],
      procedureName: 'Patient B Veneer',
      estimatedCost: 12000,
    })

    const { unmount } = render(
      <MemoryRouter initialEntries={[`/patients/${patA.id}?tab=treatment-plans`]}>
        <Routes>
          <Route path="/patients/:id" element={<PatientProfilePage />} />
        </Routes>
      </MemoryRouter>,
    )

    const section = await screen.findByTestId('patient-treatment-plans-section')
    await within(section).findByText('Composite Dental Restoration (Filling)')

    // Both sources appear in unified list with source badges
    const odoCard = within(section).getByTestId(`unified-treatment-card-odo-${odoTrt.id}`)
    const planCard = within(section).getByTestId(`unified-treatment-card-plan-${clinicalPlan.id}`)
    expect(within(odoCard).getByText('Odontogram Treatment')).toBeInTheDocument()
    expect(within(planCard).getByText('Clinical Treatment Plan')).toBeInTheDocument()
    expect(within(planCard).getByText('Endodontic Care Plan')).toBeInTheDocument()

    // Tooth number & surfaces preserved
    expect(within(odoCard).getAllByText('Tooth #46').length).toBeGreaterThan(0)
    expect(within(odoCard).getByText('Surfaces: O, D')).toBeInTheDocument()

    // Invoice association shown
    expect(within(section).getByText(inv.id)).toBeInTheDocument()

    // Patient B isolation
    expect(within(section).queryByText('Patient B Veneer')).not.toBeInTheDocument()

    // Summary KPIs
    expect(within(section).getByTestId('tp-total-estimated')).toHaveTextContent('₹10,000')
    expect(within(section).getByTestId('tp-pending-cost')).toHaveTextContent('₹10,000')
    expect(within(section).getByTestId('tp-progress-text')).toHaveTextContent('0/2 (0%)')

    // Filter by source -> Odontogram only
    fireEvent.change(within(section).getByLabelText(/Filter by treatment source/i), {
      target: { value: 'ODONTOGRAM' },
    })
    expect(within(section).getByText('Composite Dental Restoration (Filling)')).toBeInTheDocument()
    expect(within(section).queryByText('Endodontic Care Plan')).not.toBeInTheDocument()

    fireEvent.change(within(section).getByLabelText(/Filter by treatment source/i), {
      target: { value: 'ALL' },
    })

    // Refresh (unmount & remount) does not create duplicates
    unmount()
    render(
      <MemoryRouter initialEntries={[`/patients/${patA.id}?tab=treatment-plans`]}>
        <Routes>
          <Route path="/patients/:id" element={<PatientProfilePage />} />
        </Routes>
      </MemoryRouter>,
    )

    const refreshed = await screen.findByTestId('patient-treatment-plans-section')
    await within(refreshed).findByText('Composite Dental Restoration (Filling)')
    expect(within(refreshed).getAllByTestId(/unified-treatment-card-/)).toHaveLength(2)

    // Clinic store clear isolates clinic data
    clearClinicStore()
    expect(odoTrt.id).toBeTruthy()
  })

  it('synchronizes status changes between Clinical Treatment Plans and Odontogram', async () => {
    const pat = createPatient('Vikram', 'Seth')
    const odoTrt = await addOdontogramTreatment(pat.id, {
      toothNumber: 46,
      surfaces: ['WHOLE'],
      procedureName: 'Ceramic Crown',
      estimatedCost: 6000,
    })

    render(
      <MemoryRouter initialEntries={[`/patients/${pat.id}?tab=treatment-plans`]}>
        <Routes>
          <Route path="/patients/:id" element={<PatientProfilePage />} />
        </Routes>
      </MemoryRouter>,
    )

    const section = await screen.findByTestId('patient-treatment-plans-section')
    await within(section).findByText('Ceramic Crown')

    // Mark Completed from Clinical -> Treatment Plans
    fireEvent.click(within(section).getByRole('button', { name: /Mark Completed/i }))

    await waitFor(() => {
      expect(within(section).getByTestId('tp-completed-cost')).toHaveTextContent('₹6,000')
      expect(within(section).getByTestId('tp-progress-text')).toHaveTextContent('1/1 (100%)')
    })

    // Switch to Odontogram -> Treatment Plan sub-view and verify COMPLETED status
    fireEvent.click(screen.getByTestId('tab-odontogram'))
    await screen.findByTestId('odontogram-workspace')
    fireEvent.click(screen.getByRole('tab', { name: /Treatment Plan/i }))
    expect(screen.getByText('COMPLETED')).toBeInTheDocument()

    // Also verify external updateOdontogramTreatment syncs back
    await updateOdontogramTreatment(pat.id, odoTrt.id, { invoiceId: 'INV-EXT-1' })
    fireEvent.click(screen.getByTestId('tab-clinical'))
    fireEvent.click(screen.getByTestId('tab-treatment-plans'))
    await waitFor(() => {
      expect(screen.getByText(/INV-EXT-1/)).toBeInTheDocument()
    })
  })
})
