import React from 'react'
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import MovementsPage from '../src/pages/inventory/MovementsPage'
import ItemsPage from '../src/pages/inventory/ItemsPage'
import { TreatmentMaterialUsageModal } from '../src/components/inventory/TreatmentMaterialUsageModal'
import { apiClient } from '../src/services/apiClient'
import { STORAGE_KEYS } from '../src/services/authService'
import { browserLocalStorage, browserSessionStorage } from '../src/services/browserStorage'
import {
  clearInventoryStore,
  createNewInventoryItem,
  seedDemoInventoryForTesting,
  syncInventoryWithBackend
} from '../src/services/adaptiveInventoryStore'

describe('Stock Movement History UI & Reason Validation', () => {
  beforeEach(() => {
    browserLocalStorage.clear()
    browserSessionStorage.clear()
    clearInventoryStore()
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    browserLocalStorage.clear()
    browserSessionStorage.clear()
  })

  it('displays full stock movement ledger on MovementsPage with actor, batch, qty delta, and reason', async () => {
    browserSessionStorage.setItem(STORAGE_KEYS.TOKEN, 'clinic-token')
    browserSessionStorage.setItem(
      STORAGE_KEYS.USER,
      JSON.stringify({ id: 'u1', fullName: 'Priya Pharmacist', role: 'PHARMACIST', clinicId: 'clinic-1' })
    )

    vi.spyOn(apiClient, 'get').mockImplementation(async (path) => {
      if (path === '/inventory/items') return []
      if (path === '/inventory/movements') return []
      if (path === '/inventory/stock-movements') {
        return [
          {
            id: 'mov-rec-1',
            itemId: 'item-1',
            itemSku: 'AMX-500',
            itemName: 'Amoxicillin Capsules',
            unit: 'boxes',
            batchNumber: 'LOT-2026-09',
            movementType: 'RECEIPT',
            previousQty: 10,
            quantityDelta: 50,
            newQty: 60,
            itemPreviousQty: 10,
            itemNewQty: 60,
            reason: 'PO #77 supplier delivery',
            actorName: 'Priya Pharmacist',
            actorRole: 'PHARMACIST',
            createdAt: '2026-12-28T05:10:00.000Z'
          },
          {
            id: 'mov-adj-1',
            itemId: 'item-1',
            itemSku: 'AMX-500',
            itemName: 'Amoxicillin Capsules',
            unit: 'boxes',
            batchNumber: 'LOT-2026-09',
            movementType: 'ADJUSTMENT',
            previousQty: 60,
            quantityDelta: 10,
            newQty: 70,
            itemPreviousQty: 60,
            itemNewQty: 70,
            reason: 'Physical shelf count surplus',
            actorName: 'Dr. Nair',
            actorRole: 'ORGANIZATION_ADMIN',
            createdAt: '2026-12-28T05:20:00.000Z'
          }
        ]
      }
      return []
    })

    await syncInventoryWithBackend()

    render(
      <MemoryRouter>
        <MovementsPage />
      </MemoryRouter>
    )

    expect(await screen.findByText('All Stock Movements (2)')).toBeInTheDocument()
    expect(screen.getByText('PO #77 supplier delivery')).toBeInTheDocument()
    expect(screen.getByText('Physical shelf count surplus')).toBeInTheDocument()
    expect(screen.getByText('Priya Pharmacist')).toBeInTheDocument()
    expect(screen.getByText('+50 boxes')).toBeInTheDocument()
    expect(screen.getByText('+10 boxes')).toBeInTheDocument()

    // Filter down to ADJUSTMENT only
    fireEvent.change(screen.getByLabelText('Filter by movement type'), {
      target: { value: 'ADJUSTMENT' }
    })

    expect(screen.queryByText('PO #77 supplier delivery')).not.toBeInTheDocument()
    expect(screen.getByText('Physical shelf count surplus')).toBeInTheDocument()
  })

  it('requires a reason before submitting a manual stock adjustment in ItemsPage', async () => {
    seedDemoInventoryForTesting()
    browserSessionStorage.setItem(STORAGE_KEYS.TOKEN, 'clinic-token')
    browserSessionStorage.setItem(
      STORAGE_KEYS.USER,
      JSON.stringify({ id: 'u1', fullName: 'Clinic Admin', role: 'ORGANIZATION_ADMIN', clinicId: 'clinic-1' })
    )

    vi.spyOn(apiClient, 'get').mockImplementation(async (path) => {
      if (path === '/inventory/items') {
        return [
          {
            id: 'mat-gloves',
            sku: 'PPE-GLV-M',
            name: 'Dental gloves',
            category: 'PPE & General',
            unit: 'pairs',
            totalStock: 250,
            reorderLevel: 80,
            costPerUnit: 15,
            activeBatches: [
              { batchNumber: 'GLV-2026-B1', expiryDate: '2029-10-30', quantity: 250, location: 'Shelf A-1' }
            ]
          }
        ]
      }
      return []
    })
    const postSpy = vi.spyOn(apiClient, 'post').mockResolvedValue({ ok: true })

    render(
      <MemoryRouter>
        <ItemsPage />
      </MemoryRouter>
    )

    const adjustBtn = await screen.findByTitle('Adjust stock quantity')
    fireEvent.click(adjustBtn)

    // Increase stock by +10 without entering reason -> blocked with alert
    fireEvent.click(screen.getByRole('button', { name: '+10' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Please provide a reason for this stock change.')
    expect(postSpy).not.toHaveBeenCalled()

    // Enter reason -> calls POST /inventory/adjust with exact reason
    fireEvent.change(
      screen.getByPlaceholderText(/Shelf recount surplus/i),
      { target: { value: 'Recounted spare sealed pack' } }
    )
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }))

    await waitFor(() => {
      expect(postSpy).toHaveBeenCalledWith(
        '/inventory/adjust',
        expect.objectContaining({
          itemId: 'mat-gloves',
          batchNumber: 'GLV-2026-B1',
          adjustmentAmount: 10,
          reason: 'Recounted spare sealed pack'
        })
      )
    })
  })

  it('blocks expired batch deduction in TreatmentMaterialUsageModal for doctors and allows audited pharmacist override', async () => {
    await createNewInventoryItem({
      sku: 'ANE-LID-EXP',
      name: 'Dental gloves',
      category: 'PPE & General',
      unit: 'pairs',
      reorderLevel: 10,
      initialBatch: {
        batchNumber: 'OLD-EXP-01',
        expiryDate: '2020-05-01',
        quantity: 20
      }
    })

    // Doctor sees blocked expired warning and cannot override
    browserSessionStorage.setItem(STORAGE_KEYS.TOKEN, '')
    browserSessionStorage.setItem(
      STORAGE_KEYS.USER,
      JSON.stringify({ id: 'doc-1', fullName: 'Dr. Nair', role: 'DOCTOR', clinicId: 'clinic-1' })
    )

    const { rerender } = render(
      <MemoryRouter>
        <TreatmentMaterialUsageModal
          isOpen
          onClose={() => {}}
          procedureId="trt-root-canal"
          procedureName="Root Canal Treatment"
          patientId="pt-1"
          patientName="Meera"
          doctorId="doc-1"
          doctorName="Dr. Nair"
        />
      </MemoryRouter>
    )

    expect(screen.getByText(/Expired on 2020-05-01/i)).toBeInTheDocument()
    expect(screen.getByText(/Select an unexpired batch or ask an authorized Pharmacist/i)).toBeInTheDocument()
    expect(screen.queryByText(/Authorized Pharmacist \/ Admin Override/i)).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /Confirm Actual Consumption/i }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/expired on 2020-05-01/i)

    // Switch to Pharmacist -> can authorize override with reason
    browserSessionStorage.setItem(STORAGE_KEYS.TOKEN, 'clinic-token')
    browserSessionStorage.setItem(
      STORAGE_KEYS.USER,
      JSON.stringify({ id: 'pharm-1', fullName: 'Priya Pharmacist', role: 'PHARMACIST', clinicId: 'clinic-1' })
    )
    const postSpy = vi.spyOn(apiClient, 'post').mockResolvedValue({ id: 'audit-override-1' })

    rerender(
      <MemoryRouter>
        <TreatmentMaterialUsageModal
          isOpen
          onClose={() => {}}
          procedureId="trt-root-canal"
          procedureName="Root Canal Treatment"
          patientId="pt-1"
          patientName="Meera"
          doctorId="doc-2"
          doctorName="Dr. Nair"
        />
      </MemoryRouter>
    )

    const overrideToggle = await screen.findByLabelText(/Authorized Pharmacist \/ Admin Override/i)
    fireEvent.click(overrideToggle)
    fireEvent.change(screen.getByPlaceholderText(/pharmacist approval reason/i), {
      target: { value: 'Emergency sterile batch approved' }
    })
    fireEvent.click(screen.getByRole('button', { name: /Confirm Actual Consumption/i }))

    await waitFor(() => {
      expect(postSpy).toHaveBeenCalledWith(
        '/inventory/deduct',
        expect.objectContaining({
          allowExpiredOverride: true,
          expiredOverrideReason: 'Emergency sterile batch approved'
        })
      )
    })
  })

  it('previews FEFO split across batches in TreatmentMaterialUsageModal and displays server batch breakdown', async () => {
    const seededItem = await createNewInventoryItem({
      sku: 'PPE-GLV-M',
      name: 'Dental gloves',
      category: 'PPE & General',
      unit: 'pairs',
      reorderLevel: 5,
      initialBatch: {
        batchNumber: 'BATCH-A',
        expiryDate: '2028-06-01',
        quantity: 10
      }
    })
    const { addBatchToItem } = await import('../src/services/adaptiveInventoryStore')
    await addBatchToItem(seededItem.id, {
      batchNumber: 'BATCH-C',
      expiryDate: '2029-12-01',
      quantity: 25
    })
    await addBatchToItem(seededItem.id, {
      batchNumber: 'BATCH-B',
      expiryDate: '2027-08-01',
      quantity: 20
    })

    browserSessionStorage.setItem(STORAGE_KEYS.TOKEN, 'clinic-token')
    browserSessionStorage.setItem(
      STORAGE_KEYS.USER,
      JSON.stringify({ id: 'doc-1', fullName: 'Dr. Nair', role: 'DOCTOR', clinicId: 'clinic-1' })
    )

    vi.spyOn(apiClient, 'get').mockResolvedValue([])
    vi.spyOn(apiClient, 'post').mockResolvedValue({
      id: 'audit-fefo-1',
      batchDeductions: [
        { batchNumber: 'BATCH-A', deductedQty: 10, unit: 'pairs' },
        { batchNumber: 'BATCH-B', deductedQty: 5, unit: 'pairs' }
      ],
      materials: [
        {
          itemId: seededItem.id,
          name: 'Dental gloves',
          unit: 'pairs',
          confirmedQty: 15,
          wastageQty: 0,
          batchNumber: 'BATCH-A',
          batchDeductions: [
            { batchNumber: 'BATCH-A', deductedQty: 10 },
            { batchNumber: 'BATCH-B', deductedQty: 5 }
          ]
        }
      ]
    })

    render(
      <MemoryRouter>
        <TreatmentMaterialUsageModal
          isOpen
          onClose={() => {}}
          procedureId="trt-root-canal"
          procedureName="Root Canal Treatment"
          patientId="pt-1"
          patientName="Meera"
          doctorId="doc-1"
          doctorName="Dr. Nair"
        />
      </MemoryRouter>
    )

    const batchSelect = screen.getAllByRole('combobox')[0]
    fireEvent.change(batchSelect, { target: { value: 'BATCH-A' } })
    expect(batchSelect).toHaveValue('BATCH-A')

    // Change actual quantity to 15 (exceeds BATCH-A's 10) -> live FEFO split preview appears
    const qtyInputs = screen.getAllByRole('spinbutton')
    fireEvent.change(qtyInputs[0], { target: { value: '15' } })

    expect(screen.getByText(/FEFO split: BATCH-A \(10\) \+ BATCH-B \(5\)/i)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /Confirm Actual Consumption/i }))

    expect(await screen.findByText(/Batch breakdown: BATCH-A: 10 pairs, BATCH-B: 5 pairs/i)).toBeInTheDocument()
  })

  it('normalizes SKUs and displays a visible error when creating a duplicate SKU in ItemsPage', async () => {
    browserSessionStorage.setItem(STORAGE_KEYS.TOKEN, 'clinic-token')
    browserSessionStorage.setItem(
      STORAGE_KEYS.USER,
      JSON.stringify({ id: 'u1', fullName: 'Clinic Admin', role: 'ORGANIZATION_ADMIN', clinicId: 'clinic-1' })
    )

    vi.spyOn(apiClient, 'get').mockImplementation(async (path) => {
      if (path === '/inventory/items') {
        return [
          {
            id: 'item-para-1',
            sku: 'MED001',
            name: 'Paracetamol',
            category: 'PPE & General',
            unit: 'boxes',
            totalStock: 10,
            reorderLevel: 5,
            costPerUnit: 12,
            activeBatches: []
          }
        ]
      }
      return []
    })
    const postSpy = vi.spyOn(apiClient, 'post').mockResolvedValue({ id: 'new-item-2', sku: 'MED002' })

    render(
      <MemoryRouter>
        <ItemsPage />
      </MemoryRouter>
    )

    expect(await screen.findByText('Paracetamol')).toBeInTheDocument()

    // Open Add Inventory Item modal
    fireEvent.click(screen.getByRole('button', { name: /Add Inventory Item/i }))

    const nameInput = screen.getByPlaceholderText(/Dental Examination Gloves/i)
    const skuInput = screen.getByPlaceholderText(/PPE-GLV-01/i)

    fireEvent.change(nameInput, { target: { value: 'Another Item' } })
    fireEvent.change(skuInput, { target: { value: '  med 001  ' } })

    // Preview normalized SKU cleanly before submit
    expect(screen.getByText('MED001')).toBeInTheDocument()

    // Attempting duplicate SKU submits nothing and displays clear alert
    fireEvent.click(screen.getByRole('button', { name: /Save & Add Item/i }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/SKU "MED001" already exists/i)
    expect(postSpy).not.toHaveBeenCalled()

    // Change to unique lowercase/spaced SKU -> normalizes to MED002 when calling backend
    fireEvent.change(skuInput, { target: { value: '  med 002  ' } })
    fireEvent.click(screen.getByRole('button', { name: /Save & Add Item/i }))

    await waitFor(() => {
      expect(postSpy).toHaveBeenCalledWith(
        '/inventory/items',
        expect.objectContaining({
          sku: 'MED002',
          name: 'Another Item'
        })
      )
    })
  })
})
