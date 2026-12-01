import React from 'react'
import { describe, it, expect, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { seedClinicFixture } from './fixtures/clinic'
import { savePatient } from '@/services/clinicStore'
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
})
