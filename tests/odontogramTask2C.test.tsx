import React from 'react'
import { describe, it, expect, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { seedClinicFixture } from './fixtures/clinic'
import { savePatient } from '@/services/clinicStore'
import {
  addOdontogramCondition,
  fetchPatientOdontogram,
  resetLocalOdontograms,
  savePeriodontalEntry,
  updateOdontogramCondition,
  updateOdontogramTreatment,
  addOdontogramTreatment,
} from '@/services/odontogramService'
import { PatientProfilePage } from '@/pages/patients/PatientProfilePage'
import { InteractiveToothSvg } from '@/components/clinical/odontogram/InteractiveToothSvg'

describe('Task 2C — Odontogram Surfaces, Periodontal Validation & Completed Condition Deduplication', () => {
  beforeEach(() => {
    seedClinicFixture('ORGANIZATION_ADMIN')
    resetLocalOdontograms()
  })

  const createPatient = (firstName: string) =>
    savePatient({
      firstName,
      lastName: 'Task2C',
      dateOfBirth: '1993-05-10',
      age: '33',
      gender: 'female',
      mobile: '9876500112',
      countryCode: '+91',
      email: `${firstName.toLowerCase()}@example.com`,
      language: 'English',
      city: 'Bengaluru',
      state: 'KA',
      postalCode: '560001',
      address: 'Clinic Street',
      emergencyName: 'Contact',
      emergencyPhone: '9876500113',
      relationship: 'Spouse',
      allergies: 'no',
      allergiesDetails: '',
      medications: 'no',
      medicationsDetails: '',
      conditions: 'no',
      conditionsDetails: '',
    })

  it('adds Caries and Restoration to specific teeth/surfaces, preserves positions, and updates existing conditions in UI', async () => {
    const pat = createPatient('SurfaceCheck')

    render(
      <MemoryRouter initialEntries={[`/patients/${pat.id}?tab=odontogram`]}>
        <Routes>
          <Route path="/patients/:id" element={<PatientProfilePage />} />
        </Routes>
      </MemoryRouter>,
    )

    await screen.findByTestId('odontogram-workspace')

    // 1. Add Caries on Tooth 16 surface O
    fireEvent.click(screen.getByTestId('odo-tooth-16'))
    fireEvent.click(screen.getByTestId('odo-surface-btn-O'))
    fireEvent.change(screen.getByTestId('odo-condition-select'), { target: { value: 'CARIES' } })
    fireEvent.change(screen.getByPlaceholderText(/Clinical diagnosis notes/i), {
      target: { value: 'Occlusal decay #16' },
    })
    fireEvent.click(screen.getByTestId('odo-save-condition-btn'))
    await screen.findByText(/Saved condition for Tooth #16/i)

    // 2. Add Filling / Restoration on Tooth 26 surface M
    fireEvent.click(screen.getByTestId('odo-tooth-26'))
    fireEvent.click(screen.getByTestId('odo-surface-btn-M'))
    fireEvent.change(screen.getByTestId('odo-condition-select'), { target: { value: 'FILLING' } })
    fireEvent.change(screen.getByPlaceholderText(/Clinical diagnosis notes/i), {
      target: { value: 'Mesial restoration #26' },
    })
    fireEvent.click(screen.getByTestId('odo-save-condition-btn'))
    await screen.findByText(/Saved condition for Tooth #26/i)

    const chart = await fetchPatientOdontogram(pat.id)
    const caries = chart.conditions.find((c) => c.conditionCode === 'CARIES')
    const filling = chart.conditions.find((c) => c.conditionCode === 'FILLING')
    expect(caries?.toothNumber).toBe(16)
    expect(caries?.surfaces).toEqual(['O'])
    expect(filling?.toothNumber).toBe(26)
    expect(filling?.surfaces).toEqual(['M'])

    // Verify UI editing of existing condition
    fireEvent.click(screen.getByTestId(`odo-edit-condition-${filling!.id}`))
    fireEvent.change(screen.getByPlaceholderText(/Update clinical notes/i), {
      target: { value: 'Updated composite restoration #26' },
    })
    fireEvent.click(screen.getByTestId(`odo-save-edit-condition-${filling!.id}`))
    await screen.findByText(/Updated "Filling \/ Restoration" on Tooth #26/i)
    expect(screen.getByText('Updated composite restoration #26')).toBeInTheDocument()
  })

  it('highlights mesial and distal surfaces on the anatomically correct screen sides for Q1 and Q2 teeth', () => {
    const condQ1 = [
      {
        id: 'c1',
        toothNumber: 16,
        toothType: 'molar' as const,
        conditionCode: 'CARIES',
        conditionName: 'Caries',
        category: 'Pathology',
        surfaces: ['D'],
        clinicalState: 'EXISTING' as const,
        status: 'ACTIVE' as const,
        colorHex: '#dc2626',
        diagnosedAt: new Date().toISOString(),
      },
    ]
    const condQ2 = [
      {
        ...condQ1[0],
        id: 'c2',
        toothNumber: 26,
        surfaces: ['M'],
      },
    ]
    const { container } = render(
      <>
        <InteractiveToothSvg toothNumber={16} isUpper={true} isSelected={false} conditions={condQ1} treatments={[]} onSelect={() => {}} />
        <InteractiveToothSvg toothNumber={26} isUpper={true} isSelected={false} conditions={condQ2} treatments={[]} onSelect={() => {}} />
      </>,
    )
    const buttons = container.querySelectorAll('button.odo-tooth-btn')
    // Tooth 16 (Q1, left side of screen): Distal = left polygon (points starting "3,4 ...")
    const q1LeftPoly = buttons[0].querySelector('polygon[points^="3,4"]')
    expect(q1LeftPoly).toHaveStyle({ fill: '#dc2626' })
    // Tooth 26 (Q2, right side of screen): Mesial = left polygon toward midline (points starting "3,4 ...")
    const q2LeftPoly = buttons[1].querySelector('polygon[points^="3,4"]')
    expect(q2LeftPoly).toHaveStyle({ fill: '#dc2626' })
  })

  it('validates periodontal inputs strictly in both UI and service without corrupting valid records', async () => {
    const pat = createPatient('PerioCheck')

    render(
      <MemoryRouter initialEntries={[`/patients/${pat.id}?tab=odontogram`]}>
        <Routes>
          <Route path="/patients/:id" element={<PatientProfilePage />} />
        </Routes>
      </MemoryRouter>,
    )

    await screen.findByTestId('odontogram-workspace')
    fireEvent.click(screen.getByTestId('odo-tab-periodontal'))
    await screen.findByTestId('odo-periodontal-view')

    fireEvent.change(screen.getByTestId('perio-tooth-select'), { target: { value: '36' } })
    fireEvent.change(screen.getByTestId('perio-pd-mb'), { target: { value: '4' } })
    fireEvent.change(screen.getByTestId('perio-pd-db'), { target: { value: '5' } })
    fireEvent.change(screen.getByTestId('perio-gm-b'), { target: { value: '-1' } })
    fireEvent.click(screen.getByTestId('perio-save-btn'))

    await screen.findByTestId('perio-entry-row-36')
    expect(within(screen.getByTestId('perio-entry-row-36')).getByText(/4\/2\/5/)).toBeInTheDocument()

    // Submit invalid inputs: negative, text/alpha, out of range, bad format, blank
    for (const [testId, badVal] of [
      ['perio-pd-mb', '-2'],
      ['perio-pd-mb', 'abc'],
      ['perio-pd-mb', '25'],
      ['perio-pd-mb', '3.1.2'],
      ['perio-pd-mb', ''],
      ['perio-gm-b', '-20'],
      ['perio-gm-b', '18'],
      ['perio-mobility', '5'],
    ] as const) {
      // Restore PD-MB before testing GM/mobility failures
      if (testId !== 'perio-pd-mb') {
        fireEvent.change(screen.getByTestId('perio-pd-mb'), { target: { value: '4' } })
      }
      if (testId !== 'perio-gm-b') {
        fireEvent.change(screen.getByTestId('perio-gm-b'), { target: { value: '0' } })
      }
      fireEvent.change(screen.getByTestId(testId), { target: { value: badVal } })
      fireEvent.click(screen.getByTestId('perio-save-btn'))
      await screen.findByTestId('perio-validation-error')
    }

    const chart = await fetchPatientOdontogram(pat.id)
    expect(chart.periodontal).toHaveLength(1)
    expect(chart.periodontal[0].pocketDepths?.mb).toBe(4)

    await expect(
      savePeriodontalEntry(pat.id, { toothNumber: 36, pocketDepths: { mb: -1 } }),
    ).rejects.toThrow(/negative/i)
    await expect(
      savePeriodontalEntry(pat.id, { toothNumber: 36, pocketDepths: { mb: 'abc' as any } }),
    ).rejects.toThrow(/valid number/i)
  })

  it('deduplicates completed odontogram conditions while keeping separate surfaces and teeth distinct', async () => {
    const pat = createPatient('DedupCheck')

    const c1 = await addOdontogramCondition(pat.id, {
      toothNumber: 46,
      conditionCode: 'FILLING',
      surfaces: ['M', 'O'],
      clinicalState: 'COMPLETED',
      notes: 'First completion',
    })
    const c2 = await addOdontogramCondition(pat.id, {
      toothNumber: 46,
      conditionCode: 'FILLING',
      surfaces: ['O', 'M'],
      clinicalState: 'COMPLETED',
      notes: 'Second completion same surfaces',
    })
    expect(c2.id).toBe(c1.id)

    const planned = await addOdontogramCondition(pat.id, {
      toothNumber: 46,
      conditionCode: 'FILLING',
      surfaces: ['M', 'O'],
      clinicalState: 'PLANNED',
    })
    const merged = await updateOdontogramCondition(pat.id, planned.id, { clinicalState: 'COMPLETED' })
    expect(merged.id).toBe(c1.id)

    // Separate surface D on tooth 46 must stay separate
    const cDistal = await addOdontogramCondition(pat.id, {
      toothNumber: 46,
      conditionCode: 'FILLING',
      surfaces: ['D'],
      clinicalState: 'COMPLETED',
    })
    expect(cDistal.id).not.toBe(c1.id)

    // Treatment completion reuses existing completed condition
    const trt = await addOdontogramTreatment(pat.id, {
      toothNumber: 46,
      surfaces: ['O', 'M'],
      procedureName: 'Composite Filling',
    })
    await updateOdontogramTreatment(pat.id, trt.id, { treatmentStatus: 'COMPLETED' })

    const chart = await fetchPatientOdontogram(pat.id)
    const activeCompleted46 = chart.conditions.filter(
      (c) => c.toothNumber === 46 && c.conditionCode === 'FILLING' && c.clinicalState === 'COMPLETED' && c.status === 'ACTIVE',
    )
    expect(activeCompleted46).toHaveLength(2)
  })
})
