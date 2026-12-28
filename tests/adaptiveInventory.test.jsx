import { browserLocalStorage, browserSessionStorage } from '@/services/browserStorage';
import { describe, it, expect, beforeEach } from 'vitest'
import {
  calculateProcedureSuggestions,
  confirmConsumptionAndDeductStock,
  addBatchToItem,
  updateItemBatch,
  adjustBatchQuantity,
  createNewInventoryItem,
  setSuggestionMode,
  resetAdaptiveInventory,
  seedDemoInventoryForTesting,
  getAdaptiveInventorySnapshot,
  deleteInventoryItem,
  INITIAL_INVENTORY_ITEMS
} from '../src/services/adaptiveInventoryStore'

describe('Adaptive Treatment-Based Inventory Engine', () => {
  beforeEach(() => {
    browserLocalStorage.clear()
    browserSessionStorage.clear()
    seedDemoInventoryForTesting()
    getAdaptiveInventorySnapshot().doctorPreferences.push({ doctorId: 'doc-2', doctorName: 'Dr. Priya Nair', procedureId: 'trt-root-canal',
      itemId: 'mat-files', suggestedQty: 2, confidence: 96, sampleSize: 20, standardQty: 1, historicalAverage: 2 })
  })

  it('maintains clinic default material templates with starting quantities for Root Canal', () => {
    const calc = calculateProcedureSuggestions('trt-root-canal', undefined, 'standard')
    expect(calc.modeUsed).toBe('standard')

    const fileItem = calc.materials.find((m) => m.itemId === 'mat-files')
    const gloveItem = calc.materials.find((m) => m.itemId === 'mat-gloves')
    const gpItem = calc.materials.find((m) => m.itemId === 'mat-guttapercha')
    const irrItem = calc.materials.find((m) => m.itemId === 'mat-irrigation')
    const cottonItem = calc.materials.find((m) => m.itemId === 'mat-cotton')

    expect(fileItem?.suggestedQty).toBe(1)
    expect(fileItem?.unit).toBe('set')
    expect(gloveItem?.suggestedQty).toBe(2)
    expect(gloveItem?.unit).toBe('pairs')
    expect(gpItem?.suggestedQty).toBe(3)
    expect(gpItem?.unit).toBe('cones')
    expect(irrItem?.suggestedQty).toBe(5)
    expect(irrItem?.unit).toBe('ml')
    expect(cottonItem?.suggestedQty).toBe(5)
    expect(cottonItem?.unit).toBe('pieces')
  })

  it('suggests doctor-specific quantities for Doctor B (Dr. Priya Nair) based on historical usage', () => {
    // Doctor B (doc-2) prefers 2 sets of dental files and 4 cones
    const calcDocB = calculateProcedureSuggestions('trt-root-canal', 'doc-2', 'doctor-specific')
    expect(calcDocB.modeUsed).toBe('doctor-specific')

    const fileItemB = calcDocB.materials.find((m) => m.itemId === 'mat-files')
    expect(fileItemB?.suggestedQty).toBe(2)
    expect(fileItemB?.isAdaptiveOverride).toBe(true)
    expect(fileItemB?.confidence).toBeGreaterThan(90)

    // Doctor A (doc-1) standard is 1 set
    const calcDocA = calculateProcedureSuggestions('trt-root-canal', 'doc-1', 'doctor-specific')
    const fileItemA = calcDocA.materials.find((m) => m.itemId === 'mat-files')
    expect(fileItemA?.suggestedQty).toBe(1)
    expect(fileItemA?.isAdaptiveOverride).toBe(false)
  })

  it('strictly adheres to the three suggestion modes (standard, doctor-specific, manual)', () => {
    // 1. Standard mode forces clinic baseline even for Doctor B
    const standardCalc = calculateProcedureSuggestions('trt-root-canal', 'doc-2', 'standard')
    const fileItemStd = standardCalc.materials.find((m) => m.itemId === 'mat-files')
    expect(fileItemStd?.suggestedQty).toBe(1) // baseline clinic standard

    // 2. Doctor-specific mode returns learned preference
    const adaptiveCalc = calculateProcedureSuggestions('trt-root-canal', 'doc-2', 'doctor-specific')
    const fileItemAdapt = adaptiveCalc.materials.find((m) => m.itemId === 'mat-files')
    expect(fileItemAdapt?.suggestedQty).toBe(2)

    // 3. Manual mode returns empty list so user enters from scratch
    const manualCalc = calculateProcedureSuggestions('trt-root-canal', 'doc-2', 'manual')
    expect(manualCalc.materials).toHaveLength(0)
  })

  it('executes actual inventory deduction only upon confirmed consumption with separate wastage', () => {
    const initialSnapshot = getAdaptiveInventorySnapshot()
    const initialFiles = initialSnapshot.items.find((i) => i.id === 'mat-files')?.totalStock || 0
    const initialGloves = initialSnapshot.items.find((i) => i.id === 'mat-gloves')?.totalStock || 0

    // Doctor modifies quantities: confirms 2 sets of files with 1 wasted, confirms 3 pairs of gloves with 0 wasted
    const auditRecord = confirmConsumptionAndDeductStock({
      patientId: 'pt-1001',
      patientName: 'Meera Nambiar',
      doctorId: 'doc-2',
      doctorName: 'Dr. Priya Nair',
      procedureId: 'trt-root-canal',
      procedureName: 'Root Canal Treatment',
      modeUsed: 'doctor-specific',
      notes: 'Curved distal canal required extra files',
      confirmedBy: 'Dr. Priya Nair',
      items: [
        {
          itemId: 'mat-files',
          name: 'Dental files',
          unit: 'set',
          suggestedQty: 2,
          confirmedQty: 2,
          wastageQty: 1, // 1 file dropped/broken
          batchNumber: 'DF-2026-X1'
        },
        {
          itemId: 'mat-gloves',
          name: 'Dental gloves',
          unit: 'pairs',
          suggestedQty: 2,
          confirmedQty: 3,
          wastageQty: 0,
          batchNumber: 'GLV-2026-B1'
        }
      ]
    })

    // Verify audit record created
    expect(auditRecord.id).toMatch(/^AUD-INV-/)
    expect(auditRecord.doctorName).toBe('Dr. Priya Nair')
    expect(auditRecord.materials).toHaveLength(2)

    const updatedSnapshot = getAdaptiveInventorySnapshot()
    const updatedFiles = updatedSnapshot.items.find((i) => i.id === 'mat-files')?.totalStock || 0
    const updatedGloves = updatedSnapshot.items.find((i) => i.id === 'mat-gloves')?.totalStock || 0

    // Deducted: files total = confirmed(2) + wastage(1) = 3 sets deducted
    expect(updatedFiles).toBe(initialFiles - 3)
    // Deducted: gloves total = confirmed(3) + wastage(0) = 3 pairs deducted
    expect(updatedGloves).toBe(initialGloves - 3)

    // Verify batch level deduction
    const fileBatch = updatedSnapshot.items.find((i) => i.id === 'mat-files')?.activeBatches.find((b) => b.batchNumber === 'DF-2026-X1')
    expect(fileBatch).toBeDefined()
  })

  it('learns and refines doctor adaptive model after confirmation without changing clinic templates', () => {
    const initialPrefs = getAdaptiveInventorySnapshot().doctorPreferences
    const docAPref = initialPrefs.find((p) => p.doctorId === 'doc-1' && p.itemId === 'mat-files')
    const initialSampleSize = docAPref?.sampleSize || 0

    // Doctor A confirms 2 sets of files (higher than usual 1 set)
    confirmConsumptionAndDeductStock({
      patientId: 'pt-1002',
      patientName: 'Rajesh Varma',
      doctorId: 'doc-1',
      doctorName: 'Dr. Arun Kumar',
      procedureId: 'trt-root-canal',
      procedureName: 'Root Canal Treatment',
      modeUsed: 'doctor-specific',
      confirmedBy: 'Dr. Arun Kumar',
      items: [
        {
          itemId: 'mat-files',
          name: 'Dental files',
          unit: 'set',
          suggestedQty: 1,
          confirmedQty: 2,
          wastageQty: 0,
          batchNumber: 'DF-2026-X1'
        }
      ]
    })

    const updatedPrefs = getAdaptiveInventorySnapshot().doctorPreferences
    const updatedDocAPref = updatedPrefs.find((p) => p.doctorId === 'doc-1' && p.itemId === 'mat-files')

    // Sample size increased by 1
    expect(updatedDocAPref?.sampleSize).toBe(initialSampleSize + 1)

    // Clinic standard template remains untouched
    const rootCanalTemplate = getAdaptiveInventorySnapshot().templates.find((t) => t.procedureId === 'trt-root-canal')
    const standardFile = rootCanalTemplate?.materials.find((m) => m.itemId === 'mat-files')
    expect(standardFile?.suggestedQty).toBe(1)
  })

  it('supports inventory items and standard procedure templates across clinical departments', () => {
    const snapshot = getAdaptiveInventorySnapshot()
    expect(snapshot.templates.length).toBeGreaterThanOrEqual(5)

    const categories = new Set(snapshot.templates.map((t) => t.category))
    expect(categories.has('Endodontics')).toBe(true)
    expect(categories.has('Oral Surgery')).toBe(true)
    expect(categories.has('Restorative')).toBe(true)
    expect(categories.has('Preventive')).toBe(true)
    expect(categories.has('Prosthodontics')).toBe(true)
    expect(categories.has('Orthodontics')).toBe(true)
  })

  it('reliably removes inventory item from store state by id and sku', () => {
    const initialItems = getAdaptiveInventorySnapshot().items
    expect(initialItems.length).toBeGreaterThan(0)

    const targetItem = initialItems[0]
    deleteInventoryItem(targetItem.id, targetItem.sku)

    const updatedItems = getAdaptiveInventorySnapshot().items
    expect(updatedItems.find((i) => i.id === targetItem.id)).toBeUndefined()
    expect(updatedItems.find((i) => i.sku === targetItem.sku)).toBeUndefined()
  })

  it('tracks permanent stock movement history for opening, receipt, adjustment, batch edit, and deduction', async () => {
    const created = await createNewInventoryItem({
      sku: 'AMX-500-HIST',
      name: 'Amoxicillin 500mg',
      category: 'Pharmaceuticals',
      unit: 'boxes',
      reorderLevel: 10,
      reason: 'Initial supplier delivery',
      initialBatch: {
        batchNumber: 'LOT-A1',
        expiryDate: '2029-05-01',
        quantity: 20
      }
    })

    await addBatchToItem(created.id, {
      batchNumber: 'LOT-A2',
      expiryDate: '2029-10-01',
      quantity: 50,
      reason: 'Pharmacist received 50 new boxes (PO-21)'
    })

    await adjustBatchQuantity(created.id, 'LOT-A2', {
      delta: 10,
      reason: 'Manual shelf recount surplus'
    })

    await updateItemBatch(created.id, 'LOT-A2', {
      quantity: 55,
      reason: 'Batch box audit correction'
    })

    confirmConsumptionAndDeductStock({
      patientId: 'pt-101',
      patientName: 'Test Patient',
      doctorId: 'doc-1',
      doctorName: 'Dr. Test',
      procedureId: 'trt-root-canal',
      procedureName: 'Root Canal Therapy',
      modeUsed: 'standard',
      notes: 'Clinical procedure usage',
      confirmedBy: 'Dr. Test',
      items: [
        {
          itemId: created.id,
          name: 'Amoxicillin 500mg',
          unit: 'boxes',
          suggestedQty: 5,
          confirmedQty: 5,
          wastageQty: 0,
          batchNumber: 'LOT-A2'
        }
      ]
    })

    const movements = getAdaptiveInventorySnapshot().stockMovements
    const itemMovements = movements.filter((m) => m.itemId === created.id)
    expect(itemMovements.map((m) => [m.movementType, m.previousQty, m.quantityDelta, m.newQty, m.batchNumber, m.reason])).toEqual([
      ['DEDUCTION', 55, -5, 50, 'LOT-A2', 'Clinical procedure usage'],
      ['BATCH_EDIT', 60, -5, 55, 'LOT-A2', 'Batch box audit correction'],
      ['ADJUSTMENT', 50, 10, 60, 'LOT-A2', 'Manual shelf recount surplus'],
      ['RECEIPT', 0, 50, 50, 'LOT-A2', 'Pharmacist received 50 new boxes (PO-21)'],
      ['OPENING', 0, 20, 20, 'LOT-A1', 'Initial supplier delivery']
    ])
  })

  it('blocks deducting expired batches by default and requires authorized pharmacist/admin override with reason', async () => {
    const expiredItem = await createNewInventoryItem({
      sku: 'ANE-EXP-1',
      name: 'Expired Anesthetic',
      category: 'Anesthetics',
      unit: 'cartridges',
      reorderLevel: 5,
      initialBatch: {
        batchNumber: 'LOT-OLD-01',
        expiryDate: '2021-01-15',
        quantity: 10
      }
    })

    // Doctor cannot deduct expired batch
    browserSessionStorage.setItem(
      'docmatrix_auth_user',
      JSON.stringify({ id: 'doc-1', role: 'DOCTOR', clinicId: 'clinic-1', fullName: 'Dr. Nair' })
    )
    expect(() =>
      confirmConsumptionAndDeductStock({
        patientId: 'pt-101',
        patientName: 'Test Patient',
        doctorId: 'doc-1',
        doctorName: 'Dr. Nair',
        procedureId: 'trt-root-canal',
        procedureName: 'Extraction',
        modeUsed: 'standard',
        confirmedBy: 'Dr. Nair',
        items: [
          {
            itemId: expiredItem.id,
            name: 'Expired Anesthetic',
            unit: 'cartridges',
            suggestedQty: 1,
            confirmedQty: 2,
            wastageQty: 0,
            batchNumber: 'LOT-OLD-01'
          }
        ]
      })
    ).toThrow(/expired on 2021-01-15/i)

    // Doctor cannot override even with a reason
    expect(() =>
      confirmConsumptionAndDeductStock({
        patientId: 'pt-101',
        patientName: 'Test Patient',
        doctorId: 'doc-1',
        doctorName: 'Dr. Nair',
        procedureId: 'trt-root-canal',
        procedureName: 'Extraction',
        modeUsed: 'standard',
        confirmedBy: 'Dr. Nair',
        allowExpiredOverride: true,
        expiredOverrideReason: 'Doctor tried to bypass',
        items: [
          {
            itemId: expiredItem.id,
            name: 'Expired Anesthetic',
            unit: 'cartridges',
            suggestedQty: 1,
            confirmedQty: 2,
            wastageQty: 0,
            batchNumber: 'LOT-OLD-01'
          }
        ]
      })
    ).toThrow(/Only authorized pharmacists or clinic administrators/i)

    // Pharmacist cannot override without a reason
    browserSessionStorage.setItem(
      'docmatrix_auth_user',
      JSON.stringify({ id: 'pharm-1', role: 'PHARMACIST', clinicId: 'clinic-1', fullName: 'Priya Pharmacist' })
    )
    expect(() =>
      confirmConsumptionAndDeductStock({
        patientId: 'pt-101',
        patientName: 'Test Patient',
        doctorId: 'doc-1',
        doctorName: 'Dr. Nair',
        procedureId: 'trt-root-canal',
        procedureName: 'Extraction',
        modeUsed: 'standard',
        confirmedBy: 'Priya Pharmacist',
        allowExpiredOverride: true,
        expiredOverrideReason: '   ',
        items: [
          {
            itemId: expiredItem.id,
            name: 'Expired Anesthetic',
            unit: 'cartridges',
            suggestedQty: 1,
            confirmedQty: 2,
            wastageQty: 0,
            batchNumber: 'LOT-OLD-01'
          }
        ]
      })
    ).toThrow(/override reason is required/i)

    // Pharmacist override with reason succeeds and records override metadata
    confirmConsumptionAndDeductStock({
      patientId: 'pt-101',
      patientName: 'Test Patient',
      doctorId: 'doc-1',
      doctorName: 'Dr. Nair',
      procedureId: 'trt-root-canal',
      procedureName: 'Extraction',
      modeUsed: 'standard',
      confirmedBy: 'Priya Pharmacist',
      allowExpiredOverride: true,
      expiredOverrideReason: 'Approved by clinical lead under shelf extension memo',
      items: [
        {
          itemId: expiredItem.id,
          name: 'Expired Anesthetic',
          unit: 'cartridges',
          suggestedQty: 1,
          confirmedQty: 2,
          wastageQty: 0,
          batchNumber: 'LOT-OLD-01'
        }
      ]
    })

    const snap = getAdaptiveInventorySnapshot()
    expect(snap.items.find((i) => i.id === expiredItem.id)?.totalStock).toBe(8)
    const latestMov = snap.stockMovements[0]
    expect(latestMov.metadata?.expiredBatchOverride).toBe(true)
    expect(latestMov.reason).toContain('Approved by clinical lead under shelf extension memo')
  })

  it('deducts from the requested batch first, then FEFO unexpired batches, recording per-batch breakdown', async () => {
    const multiItem = await createNewInventoryItem({
      sku: 'COMP-MULTI-1',
      name: 'Composite Multi-Batch',
      category: 'Restorative',
      unit: 'units',
      reorderLevel: 5,
      initialBatch: {
        batchNumber: 'BATCH-A',
        expiryDate: '2028-06-01',
        quantity: 10
      }
    })
    await addBatchToItem(multiItem.id, {
      batchNumber: 'BATCH-EXP',
      expiryDate: '2020-01-01',
      quantity: 15,
      reason: 'Expired stock still on shelf'
    })
    await addBatchToItem(multiItem.id, {
      batchNumber: 'BATCH-C',
      expiryDate: '2029-12-01',
      quantity: 25,
      reason: 'Later expiry shelf box'
    })
    await addBatchToItem(multiItem.id, {
      batchNumber: 'BATCH-B',
      expiryDate: '2027-08-01',
      quantity: 20,
      reason: 'Earliest unexpired FEFO box'
    })

    const audit = confirmConsumptionAndDeductStock({
      patientId: 'pt-201',
      patientName: 'Multi Batch Patient',
      doctorId: 'doc-1',
      doctorName: 'Dr. Nair',
      procedureId: 'trt-filling',
      procedureName: 'Composite Restoration',
      modeUsed: 'standard',
      confirmedBy: 'Dr. Nair',
      items: [
        {
          itemId: multiItem.id,
          name: 'Composite Multi-Batch',
          unit: 'units',
          suggestedQty: 15,
          confirmedQty: 15,
          wastageQty: 0,
          batchNumber: 'BATCH-A'
        }
      ]
    })

    expect(audit.batchDeductions).toEqual([
      expect.objectContaining({
        itemId: multiItem.id,
        batchNumber: 'BATCH-A',
        deductedQty: 10,
        previousBatchQty: 10,
        newBatchQty: 0
      }),
      expect.objectContaining({
        itemId: multiItem.id,
        batchNumber: 'BATCH-B',
        deductedQty: 5,
        previousBatchQty: 20,
        newBatchQty: 15
      })
    ])

    const updatedItem = getAdaptiveInventorySnapshot().items.find((i) => i.id === multiItem.id)
    expect(updatedItem?.totalStock).toBe(55)
    expect(updatedItem?.activeBatches.find((b) => b.batchNumber === 'BATCH-B')?.quantity).toBe(15)
    expect(updatedItem?.activeBatches.find((b) => b.batchNumber === 'BATCH-C')?.quantity).toBe(25)
    expect(updatedItem?.activeBatches.find((b) => b.batchNumber === 'BATCH-EXP')?.quantity).toBe(15)

    const splitMovements = getAdaptiveInventorySnapshot().stockMovements.filter(
      (m) => m.referenceId === audit.id
    )
    expect(splitMovements).toHaveLength(2)
    expect(splitMovements.map((m) => [m.batchNumber, m.previousQty, m.quantityDelta, m.newQty])).toEqual([
      ['BATCH-A', 10, -10, 0],
      ['BATCH-B', 20, -5, 15]
    ])

    // Should reject without mutating if non-expired stock is insufficient (cannot consume BATCH-EXP silently)
    expect(() =>
      confirmConsumptionAndDeductStock({
        patientId: 'pt-201',
        patientName: 'Multi Batch Patient',
        doctorId: 'doc-1',
        doctorName: 'Dr. Nair',
        procedureId: 'trt-filling',
        procedureName: 'Composite Restoration',
        modeUsed: 'standard',
        confirmedBy: 'Dr. Nair',
        items: [
          {
            itemId: multiItem.id,
            name: 'Composite Multi-Batch',
            unit: 'units',
            suggestedQty: 45,
            confirmedQty: 45,
            wastageQty: 0,
            batchNumber: 'BATCH-B'
          }
        ]
      })
    ).toThrow(/Insufficient non-expired stock/i)
    expect(getAdaptiveInventorySnapshot().items.find((i) => i.id === multiItem.id)?.totalStock).toBe(55)
  })

  it('normalizes SKU whitespace/case and rejects duplicate or blank SKUs within the clinic', async () => {
    const first = await createNewInventoryItem({
      sku: '  med 001  ',
      name: 'Paracetamol',
      category: 'Pharmaceuticals',
      unit: 'boxes',
      reorderLevel: 10
    })
    expect(first.sku).toBe('MED001')

    await expect(
      createNewInventoryItem({
        sku: 'med001',
        name: 'Duplicate Paracetamol',
        category: 'Pharmaceuticals',
        unit: 'boxes',
        reorderLevel: 5
      })
    ).rejects.toThrow(/SKU "MED001" already exists/i)

    await expect(
      createNewInventoryItem({
        sku: '   ',
        name: 'Blank SKU Item',
        category: 'Pharmaceuticals',
        unit: 'boxes',
        reorderLevel: 5
      })
    ).rejects.toThrow(/SKU is required/i)
  })
})

