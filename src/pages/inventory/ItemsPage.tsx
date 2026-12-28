import React, { useState, useMemo, useEffect } from 'react'
import { useLocation } from 'react-router-dom'
import {
  Package,
  Layers,
  Sparkles,
  Sliders,
  History,
  CheckCircle2,
  AlertTriangle,
  FileSpreadsheet,
  Plus,
  RefreshCw,
  Search,
  Filter,
  UserCheck,
  Stethoscope,
  Info,
  ShieldCheck,
  RotateCcw,
  Trash2,
  Calendar,
  MapPin,
  Clock,
  LayoutGrid,
  List,
  ChevronDown,
  ChevronUp,
  PlusCircle,
  Edit3,
  X,
  ArrowRight,
  TrendingDown,
  TrendingUp,
  Activity,
  HeartPulse,
  Shield,
  Syringe,
  Scissors,
  Smile,
  ArrowUpRight
} from 'lucide-react'
import {
  useAdaptiveInventory,
  setSuggestionMode,
  calculateProcedureSuggestions,
  confirmConsumptionAndDeductStock,
  resetAdaptiveInventory,
  addBatchToItem,
  adjustBatchQuantity,
  updateItemBatch,
  updateInventoryItem,
  deleteInventoryItem,
  createNewInventoryItem,
  syncInventoryWithBackend,
  getDefaultSelectableBatch,
  isBatchExpired,
  normalizeInventorySku,
  type SuggestionMode,
  type InventoryStockItem,
  type InventoryBatch,
  type InventoryCategory
} from '@/services/adaptiveInventoryStore'
import { canClinic, getPermissionUser } from '@/services/permissions'
import { apiClient } from '@/services/apiClient'
import {
  getClinicStaffDoctors,
  fetchAndSyncClinicStaff,
  subscribeStaff,
  addClinicDoctor
} from '@/services/clinicStaffStore'
import { TreatmentMaterialUsageModal } from '@/components/inventory/TreatmentMaterialUsageModal'
import { useClinicData } from '@/services/clinicStore'
import './adaptiveInventory.css'

export interface TerminalItem {
  itemId: string
  name: string
  unit: string
  suggestedQty: number
  confirmedQty: number
  wastageQty: number
  batchNumber: string
  standardQty: number
  isAdaptiveOverride: boolean
  confidence?: number
  availableStock: number
}

interface ActiveLotItemRowProps {
  batch: InventoryBatch
  item: InventoryStockItem
  onAdjust: () => void
  onUpdateBatch: (oldBatchNumber: string, updates: { newBatchNumber?: string; expiryDate?: string }) => void
}

function ActiveLotItemRow({ batch, item, onAdjust, onUpdateBatch }: ActiveLotItemRowProps) {
  const [lotVal, setLotVal] = useState(batch.batchNumber)
  const [expVal, setExpVal] = useState(batch.expiryDate)

  useEffect(() => {
    setLotVal(batch.batchNumber)
    setExpVal(batch.expiryDate)
  }, [batch.batchNumber, batch.expiryDate])

  const commitChanges = () => {
    const trimmedLot = lotVal.trim().toUpperCase()
    const trimmedExp = expVal.trim()
    if (!trimmedLot) {
      setLotVal(batch.batchNumber)
      return
    }
    if (trimmedLot !== batch.batchNumber || trimmedExp !== batch.expiryDate) {
      onUpdateBatch(batch.batchNumber, {
        newBatchNumber: trimmedLot,
        expiryDate: trimmedExp || batch.expiryDate
      })
    }
  }

  return (
    <div className="ai-modal-batch-item" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
        <input
          type="text"
          value={lotVal}
          onChange={(e) => setLotVal(e.target.value.toUpperCase())}
          onBlur={commitChanges}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.currentTarget.blur()
            }
          }}
          className="pat-input"
          placeholder="Lot number"
          style={{
            fontWeight: 700,
            fontSize: '12.5px',
            color: 'var(--text-strong, #0f172a)',
            background: 'var(--bg-input, #ffffff)',
            border: '1px solid var(--line, #cbd5e1)',
            borderRadius: '6px',
            padding: '3px 8px',
            width: '125px'
          }}
        />
        <span style={{ color: 'var(--text-muted, #64748b)', fontSize: '12px' }}>&bull; Exp:</span>
        <input
          type="text"
          value={expVal}
          onChange={(e) => setExpVal(e.target.value)}
          onBlur={commitChanges}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.currentTarget.blur()
            }
          }}
          className="pat-input"
          placeholder="YYYY-MM-DD"
          style={{
            fontSize: '12px',
            color: 'var(--text-muted, #475569)',
            background: 'var(--bg-input, #ffffff)',
            border: '1px solid var(--line, #cbd5e1)',
            borderRadius: '6px',
            padding: '3px 8px',
            width: '105px'
          }}
        />
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
        <span style={{ fontWeight: 700, color: 'var(--text-strong, #0f172a)', fontSize: '12.5px' }}>
          {batch.quantity} {item.unit}
        </span>
        <button
          type="button"
          onClick={onAdjust}
          className="careplus-pill-btn secondary"
          style={{ padding: '3px 10px', fontSize: '11px' }}
        >
          Adjust
        </button>
      </div>
    </div>
  )
}

export const ItemsPage: React.FC = () => {
  const inventory = useAdaptiveInventory()
  const { patients = [] } = useClinicData()
  const [terminalPatientId, setTerminalPatientId] = useState('')
  const [deducting, setDeducting] = useState(false)
  const activePatient = patients.length > 0 ? patients[0] : null
  const location = useLocation()
  const initialTab = useMemo(() => {
    const params = new URLSearchParams(location.search)
    const t = params.get('tab')
    if (t === 'consumption') return 'consumption'
    return 'stock'
  }, [location.search])

  const [activeTab, setActiveTab] = useState<'consumption' | 'stock'>(initialTab)

  useEffect(() => {
    syncInventoryWithBackend()
    const params = new URLSearchParams(location.search)
    const t = params.get('tab')
    if (t === 'consumption') {
      setActiveTab('consumption')
    } else {
      setActiveTab('stock')
      if (t === 'alerts') {
        setStatusQuickFilter('low')
      }
    }
  }, [location.search])



  // Selected doctor & procedure for the interactive simulator / consumption engine
  const [selectedDoctorId, setSelectedDoctorId] = useState('doc-1')
  const [selectedProcedureId, setSelectedProcedureId] = useState('trt-root-canal')
  const [searchStock, setSearchStock] = useState('')
  const [categoryFilter, setCategoryFilter] = useState('All')

  // Stock UI Controls
  const [stockViewMode, setStockViewMode] = useState<'grid' | 'table'>('table')
  const [statusQuickFilter, setStatusQuickFilter] = useState<'all' | 'low' | 'expiring' | 'optimal'>('all')
  const [expandedItemId, setExpandedItemId] = useState<string | null>(null)

  // Modals for adding batch and adjusting stock
  const [batchModalItem, setBatchModalItem] = useState<InventoryStockItem | null>(null)
  const [newBatchNumber, setNewBatchNumber] = useState('')
  const [newBatchExpiry, setNewBatchExpiry] = useState('')
  const [newBatchQty, setNewBatchQty] = useState(100)
  const [newBatchLocation, setNewBatchLocation] = useState('Central Dispensary')
  const [newBatchReason, setNewBatchReason] = useState('')

  const [adjustModalData, setAdjustModalData] = useState<{ item: InventoryStockItem; batch: InventoryBatch } | null>(null)
  const [adjustAmount, setAdjustAmount] = useState(0)

  // Interactive Consumption Terminal State (embedded interactive card)
  const [terminalItems, setTerminalItems] = useState<TerminalItem[]>(() => {
    const calc = calculateProcedureSuggestions('trt-root-canal', 'doc-1', 'standard')
    return calc.materials.map((m) => ({
      itemId: m.itemId,
      name: m.name,
      unit: m.unit,
      suggestedQty: m.suggestedQty,
      confirmedQty: m.suggestedQty,
      wastageQty: 0,
      batchNumber: m.suggestedBatch ? m.suggestedBatch.batchNumber : 'DEFAULT-LOT',
      standardQty: m.standardQty,
      isAdaptiveOverride: m.isAdaptiveOverride,
      confidence: m.confidence,
      availableStock: m.availableStock
    }))
  })
  const [terminalAllowExpiredOverride, setTerminalAllowExpiredOverride] = useState(false)
  const [terminalExpiredReason, setTerminalExpiredReason] = useState('')
  const [terminalError, setTerminalError] = useState('')
  const canOverrideExpired = canClinic(getPermissionUser(), 'inventory.expiry.override')

  // Add material in terminal
  const [termAddId, setTermAddId] = useState('')
  const [termAddQty, setTermAddQty] = useState(1)
  const [customAddName, setCustomAddName] = useState('')
  const [isSandboxOnly, setIsSandboxOnly] = useState(false)
  const [recentDeductionId, setRecentDeductionId] = useState<string | null>(null)

  const handleAddCustomMaterial = () => {
    if (!customAddName.trim()) return
    const matchedStock = inventory.items.find((i) => i.name.toLowerCase().includes(customAddName.trim().toLowerCase()))
    setTerminalItems((prev) => [
      ...prev,
      {
        itemId: matchedStock?.id || `custom-${Date.now()}`,
        name: customAddName.trim(),
        unit: matchedStock?.unit || 'pieces',
        suggestedQty: 0,
        confirmedQty: 1,
        wastageQty: 0,
        batchNumber: matchedStock?.activeBatches[0]?.batchNumber || 'DEF-LOT',
        standardQty: 0,
        isAdaptiveOverride: false,
        confidence: undefined,
        availableStock: matchedStock?.totalStock || 100
      }
    ])
    setCustomAddName('')
  }

  // Full-screen Modal state
  const [isModalOpen, setIsModalOpen] = useState(false)

  // Real clinic staff / doctors loaded from clinicStaffStore & API
  const [clinicStaffDoctors, setClinicStaffDoctors] = useState<{ id: string; name: string; label: string }[]>([])

  useEffect(() => {
    const updateDocs = () => {
      const staff = getClinicStaffDoctors()
      if (staff.length > 0) {
        const mapped = staff.map((s) => ({
          id: s.id,
          name: s.name,
          label: `${s.name}${s.role ? ` (${s.role})` : ''}`
        }))
        setClinicStaffDoctors(mapped)
        setSelectedDoctorId((curr) => (mapped.some((m) => m.id === curr) ? curr : mapped[0].id))
      }
    }

    updateDocs()
    fetchAndSyncClinicStaff().then(updateDocs)
    const unsub = subscribeStaff(updateDocs)
    return () => unsub()
  }, [])

  const doctorsList = clinicStaffDoctors.length > 0
    ? clinicStaffDoctors
    : [{ id: 'doc-primary', name: 'Primary Practitioner', label: 'Primary Practitioner' }]

  const activeDoctor = doctorsList.find((d) => d.id === selectedDoctorId) || doctorsList[0]
  const activeTemplate = inventory.templates.find((t) => t.procedureId === selectedProcedureId) || inventory.templates[0]

  // Add New Item Modal Form State
  const [showAddItemModal, setShowAddItemModal] = useState(false)
  const [newItemSku, setNewItemSku] = useState('')
  const [newItemName, setNewItemName] = useState('')
  const [newItemCategory, setNewItemCategory] = useState<InventoryCategory>('PPE & General')
  const [newItemUnit, setNewItemUnit] = useState('pieces')
  const [newItemReorder, setNewItemReorder] = useState(20)
  const [newItemCost, setNewItemCost] = useState(0)
  const [newInitialBatchNum, setNewInitialBatchNum] = useState('')
  const [newInitialExpiry, setNewInitialExpiry] = useState('')
  const [newInitialQty, setNewInitialQty] = useState(100)
  const [newInitialLocation, setNewInitialLocation] = useState('Central Storage')
  const [newInitialReason, setNewInitialReason] = useState('')
  const [isSubmittingItem, setIsSubmittingItem] = useState(false)
  const [newItemError, setNewItemError] = useState('')

  const handleAddNewItemSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (isSubmittingItem) return

    const normalizedSku = normalizeInventorySku(newItemSku)
    if (!normalizedSku) {
      setNewItemError('Please enter a valid SKU / catalog code.')
      return
    }
    if (!newItemName.trim()) {
      setNewItemError('Please enter an item name.')
      return
    }
    if (inventory.items.some((item) => normalizeInventorySku(item.sku) === normalizedSku)) {
      setNewItemError(`An inventory item with SKU "${normalizedSku}" already exists in this clinic.`)
      return
    }

    try {
      setIsSubmittingItem(true)
      setNewItemError('')
      const openingReason = newInitialReason.trim() || undefined
      await createNewInventoryItem({
        sku: normalizedSku,
        name: newItemName.trim(),
        category: newItemCategory,
        unit: newItemUnit.trim() || 'pieces',
        reorderLevel: Number(newItemReorder) || 10,
        costPerUnit: Number(newItemCost) || 0,
        reason: openingReason,
        initialBatch: newInitialBatchNum.trim() && newInitialQty > 0 ? {
          batchNumber: newInitialBatchNum.trim(),
          expiryDate: newInitialExpiry || '2028-12-31',
          quantity: Number(newInitialQty) || 1,
          location: newInitialLocation.trim() || 'Central Storage',
          reason: openingReason
        } : undefined
      })
      setShowAddItemModal(false)
    } catch (error: any) {
      setNewItemError(error.message || 'Inventory item could not be saved.')
    } finally {
      setIsSubmittingItem(false)
    }
  }

  const openAddItemModal = () => {
    setNewItemSku(`SKU-${Date.now().toString(36).slice(-5).toUpperCase()}`)
    setNewItemName('')
    setNewItemCategory('PPE & General')
    setNewItemUnit('pieces')
    setNewItemReorder(20)
    setNewItemCost(0)
    setNewInitialBatchNum(`LOT-${new Date().getFullYear()}-01`)
    setNewInitialExpiry('2028-12-31')
    setNewInitialQty(100)
    setNewInitialLocation('Central Storage')
    setNewInitialReason('')
    setNewItemError('')
    setShowAddItemModal(true)
  }

  // In adjust modal, allow editing item name directly
  const [editAdjustItemName, setEditAdjustItemName] = useState('')
  const [editAdjustBatchNumber, setEditAdjustBatchNumber] = useState('')
  const [targetQty, setTargetQty] = useState<number>(0)
  const [adjustReason, setAdjustReason] = useState('')
  const [adjustError, setAdjustError] = useState('')
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false)

  // Handle Delete Inventory Item
  const handleDeleteItem = async (itemId: string, sku?: string) => {
    try {
    await deleteInventoryItem(itemId, sku)
    setAdjustModalData(null)
    setDeleteConfirmOpen(false)
    setEditAdjustItemName('')
    } catch (error: any) { window.alert(error.message || 'Inventory change was not saved. Please retry.') }
  }

  // Reload terminal suggestions when doctor, procedure, or suggestion mode changes
  const reloadTerminal = (procId: string, docId: string, mode: SuggestionMode) => {
    const calc = calculateProcedureSuggestions(procId, docId, mode)
    const newItems = calc.materials.map((m) => {
      const stock = inventory.items.find((i) => i.id === m.itemId)
      const batch = getDefaultSelectableBatch(stock)?.batchNumber || 'DEFAULT-LOT'
      return {
        itemId: m.itemId,
        name: m.name,
        unit: m.unit,
        suggestedQty: m.suggestedQty,
        confirmedQty: m.suggestedQty,
        wastageQty: 0,
        batchNumber: batch,
        standardQty: m.standardQty,
        isAdaptiveOverride: m.isAdaptiveOverride,
        confidence: m.confidence,
        availableStock: m.availableStock
      }
    })
    setTerminalItems(newItems)
    setRecentDeductionId(null)
    setTerminalError('')
    setTerminalAllowExpiredOverride(false)
    setTerminalExpiredReason('')
  }

  // Handle mode toggle
  const handleModeChange = (newMode: SuggestionMode) => {
    setSuggestionMode(newMode)
    reloadTerminal(selectedProcedureId, selectedDoctorId, newMode)
  }

  // Handle doctor switch in terminal
  const handleDoctorSwitch = (docId: string) => {
    setSelectedDoctorId(docId)
    reloadTerminal(selectedProcedureId, docId, inventory.suggestionMode)
  }

  // Handle procedure switch in terminal
  const handleProcedureSwitch = (procId: string) => {
    setSelectedProcedureId(procId)
    reloadTerminal(procId, selectedDoctorId, inventory.suggestionMode)
  }

  // Terminal steppers
  const handleTerminalQty = (index: number, delta: number) => {
    setTerminalItems((prev) => {
      const next = [...prev]
      next[index] = { ...next[index], confirmedQty: Math.max(0, next[index].confirmedQty + delta) }
      return next
    })
  }

  const handleTerminalWastage = (index: number, delta: number) => {
    setTerminalItems((prev) => {
      const next = [...prev]
      next[index] = { ...next[index], wastageQty: Math.max(0, next[index].wastageQty + delta) }
      return next
    })
  }

  const handleTerminalRemove = (index: number) => {
    setTerminalItems((prev) => prev.filter((_, i) => i !== index))
  }

  const handleTerminalAdd = () => {
    if (!termAddId) return
    const stock = inventory.items.find((i) => i.id === termAddId)
    if (!stock) return

    const existingIdx = terminalItems.findIndex((t) => t.itemId === stock.id)
    if (existingIdx >= 0) {
      handleTerminalQty(existingIdx, termAddQty)
      setTermAddId('')
      return
    }

    setTerminalItems((prev) => [
      ...prev,
      {
        itemId: stock.id,
        name: stock.name,
        unit: stock.unit,
        suggestedQty: 0,
        confirmedQty: termAddQty,
        wastageQty: 0,
        batchNumber: getDefaultSelectableBatch(stock)?.batchNumber || 'DEF-LOT',
        standardQty: 0,
        isAdaptiveOverride: false,
        confidence: undefined,
        availableStock: stock.totalStock
      }
    ])
    setTermAddId('')
    setTermAddQty(1)
  }

  // Terminal Confirm Actual Consumption
  const handleTerminalConfirm = async () => {
    if (deducting) return
    if (isSandboxOnly) {
      const simId = `SIM-${Date.now().toString().slice(-4)}`
      setRecentDeductionId(simId)
      return
    }

    const patient = patients.find(p => p.id === terminalPatientId);
    if (!patient) {
      setTerminalError('Select the patient for this consumption record.')
      return
    }
    setTerminalError('')
    setDeducting(true);
    try {
    const audit = confirmConsumptionAndDeductStock({
      patientId: patient.backendId || patient.id,
      patientName: `${patient.firstName} ${patient.lastName}`,
      doctorId: activeDoctor.id,
      doctorName: activeDoctor.name,
      procedureId: activeTemplate.procedureId,
      procedureName: activeTemplate.procedureName,
      modeUsed: inventory.suggestionMode,
      confirmedBy: activeDoctor.name,
      notes: `Confirmed via Adaptive Treatment Terminal for ${activeDoctor.name}`,
      allowExpiredOverride: terminalAllowExpiredOverride,
      expiredOverrideReason: terminalExpiredReason,
      items: terminalItems.map((t) => ({
        itemId: t.itemId,
        name: t.name,
        unit: t.unit,
        suggestedQty: t.suggestedQty,
        confirmedQty: t.confirmedQty,
        wastageQty: t.wastageQty,
        batchNumber: t.batchNumber
      }))
    })

    await audit._syncPromise
    setRecentDeductionId(audit.id)
    setTerminalAllowExpiredOverride(false)
    setTerminalExpiredReason('')
    } catch (error: any) {
      setTerminalError(error.message || 'Inventory deduction was not saved. Please retry.')
    }
    finally { setDeducting(false) }
  }

  // Handle Add New Batch Submit
  const handleAddBatchSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!batchModalItem || !newBatchNumber || !newBatchExpiry || newBatchQty <= 0) return

    try {
    await addBatchToItem(batchModalItem.id, {
      batchNumber: newBatchNumber.trim().toUpperCase(),
      expiryDate: newBatchExpiry,
      quantity: newBatchQty,
      location: newBatchLocation.trim() || 'Central Dispensary',
      reason: newBatchReason.trim() || 'New batch stock received'
    })

    setBatchModalItem(null)
    setNewBatchNumber('')
    setNewBatchExpiry('')
    setNewBatchQty(100)
    setNewBatchLocation('Central Dispensary')
    setNewBatchReason('')
    } catch (error: any) { window.alert(error.message || 'Inventory change was not saved. Please retry.') }
  }

  // Handle Inline Active Batch Lot and Expiry Editing
  const handleActiveBatchUpdate = async (
    oldBatchNumber: string,
    updates: { newBatchNumber?: string; expiryDate?: string }
  ) => {
    if (!batchModalItem) return
    const newLot = updates.newBatchNumber?.trim().toUpperCase() || oldBatchNumber
    const newExp = updates.expiryDate?.trim() || ''

    try {
    await updateItemBatch(batchModalItem.id, oldBatchNumber, {
      newBatchNumber: newLot,
      expiryDate: newExp
    })

    setBatchModalItem((prev) => {
      if (!prev) return null
      return {
        ...prev,
        activeBatches: prev.activeBatches.map((b) => {
          if (b.batchNumber === oldBatchNumber) {
            return {
              ...b,
              batchNumber: newLot,
              expiryDate: newExp || b.expiryDate
            }
          }
          return b
        })
      }
    })
    } catch (error: any) { window.alert(error.message || 'Inventory change was not saved. Please retry.') }
  }

  // Handle Quick Adjust Submit
  const handleAdjustSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!adjustModalData) return

    const lotRenamed = Boolean(
      editAdjustBatchNumber.trim() &&
      editAdjustBatchNumber.trim().toUpperCase() !== adjustModalData.batch.batchNumber
    )
    const qtyChanged = targetQty !== adjustModalData.batch.quantity

    if ((lotRenamed || qtyChanged) && !adjustReason.trim()) {
      setAdjustError('Please provide a reason for this stock change.')
      return
    }

    try {
    setAdjustError('')
    if (editAdjustItemName.trim() && editAdjustItemName.trim() !== adjustModalData.item.name) {
      await updateInventoryItem(adjustModalData.item.id, {
        name: editAdjustItemName.trim()
      })
    }

    if (qtyChanged && !lotRenamed) {
      await adjustBatchQuantity(adjustModalData.item.id, adjustModalData.batch.batchNumber, {
        exact: targetQty,
        reason: adjustReason.trim()
      })
    } else if (lotRenamed) {
      await updateItemBatch(adjustModalData.item.id, adjustModalData.batch.batchNumber, {
        newBatchNumber: editAdjustBatchNumber.trim().toUpperCase(),
        ...(qtyChanged ? { quantity: targetQty } : {}),
        reason: adjustReason.trim()
      })
    }

    setAdjustModalData(null)
    setAdjustAmount(0)
    setTargetQty(0)
    setEditAdjustItemName('')
    setEditAdjustBatchNumber('')
    setAdjustReason('')
    setAdjustError('')
    } catch (error: any) {
      setAdjustError(error.message || 'Inventory change was not saved. Please retry.')
    }
  }

  // Low Stock condition: totalStock <= reorderLevel (with safe default threshold)
  const isItemLowStock = (item: InventoryStockItem) => {
    const stockQty = Number(item.totalStock) || 0
    const threshold = typeof item.reorderLevel === 'number' && !isNaN(item.reorderLevel) && item.reorderLevel > 0 
      ? Number(item.reorderLevel) 
      : 10
    return stockQty <= threshold
  }

  // Filtering Stock Items
  const filteredStock = inventory.items.filter((item) => {
    // 1. Category Filter
    if (categoryFilter !== 'All' && item.category !== categoryFilter) return false

    // 2. Search Text
    if (searchStock.trim()) {
      const q = searchStock.toLowerCase()
      const matchName = item.name.toLowerCase().includes(q)
      const matchSku = item.sku.toLowerCase().includes(q)
      const matchBatch = item.activeBatches.some((b) => b.batchNumber.toLowerCase().includes(q))
      if (!matchName && !matchSku && !matchBatch) return false
    }

    // 3. Quick Status Filter
    if (statusQuickFilter === 'low') {
      return isItemLowStock(item)
    }
    if (statusQuickFilter === 'expiring') {
      return item.activeBatches.some((b) => {
        const year = parseInt(b.expiryDate.split('-')[0], 10)
        return year <= 2027
      })
    }
    if (statusQuickFilter === 'optimal') {
      return !isItemLowStock(item)
    }

    return true
  })

  // Stock Summary Metrics
  const totalStockCount = inventory.items.reduce((s, i) => s + i.totalStock, 0)
  const lowStockCount = inventory.items.filter(isItemLowStock).length
  const totalBatchesCount = inventory.items.reduce((s, i) => s + i.activeBatches.length, 0)
  const nearExpiryCount = inventory.items.reduce((acc, item) => {
    return acc + item.activeBatches.filter((b) => parseInt(b.expiryDate.split('-')[0], 10) <= 2027).length
  }, 0)

  const getCategoryVisual = (category: string) => {
    switch (category) {
      case 'Endodontics':
        return { icon: Activity, color: '#0284c7', bg: '#e0f2fe' }
      case 'Restorative':
        return { icon: Sparkles, color: '#0d9488', bg: '#ccfbf1' }
      case 'Surgical':
        return { icon: Scissors, color: '#e11d48', bg: '#ffe4e6' }
      case 'Anesthetics':
        return { icon: Syringe, color: '#7c3aed', bg: '#ede9fe' }
      case 'Prosthodontics':
        return { icon: Layers, color: '#d97706', bg: '#fef3c7' }
      case 'PPE & General':
        return { icon: ShieldCheck, color: '#059669', bg: '#d1fae5' }
      case 'Preventive':
        return { icon: CheckCircle2, color: '#16a34a', bg: '#dcfce7' }
      case 'Orthodontics':
        return { icon: Smile, color: '#2563eb', bg: '#dbeafe' }
      default:
        return { icon: Package, color: '#008891', bg: '#e6f7f8' }
    }
  }

  const clinicalDepartments = [
    { id: 'All', label: 'All Departments', icon: Package, color: '#008891', bg: '#e6f7f8' },
    { id: 'Endodontics', label: 'Endodontics', icon: Activity, color: '#0284c7', bg: '#e0f2fe' },
    { id: 'Restorative', label: 'Restorative', icon: Sparkles, color: '#0d9488', bg: '#ccfbf1' },
    { id: 'Surgical', label: 'Surgical', icon: Scissors, color: '#e11d48', bg: '#ffe4e6' },
    { id: 'Anesthetics', label: 'Anesthetics', icon: Syringe, color: '#7c3aed', bg: '#ede9fe' },
    { id: 'Prosthodontics', label: 'Prosthodontics', icon: Layers, color: '#d97706', bg: '#fef3c7' },
    { id: 'PPE & General', label: 'PPE & General', icon: ShieldCheck, color: '#059669', bg: '#d1fae5' },
    { id: 'Preventive', label: 'Preventive', icon: CheckCircle2, color: '#16a34a', bg: '#dcfce7' },
    { id: 'Orthodontics', label: 'Orthodontics', icon: Smile, color: '#2563eb', bg: '#dbeafe' }
  ]

  const getDeptCount = (catId: string) => {
    if (catId === 'All') return inventory.items.length
    return inventory.items.filter((i) => i.category === catId).length
  }

  return (
    <section className="clinic-record-page adaptive-inventory-container" data-testid="feature-page-inv.items">
      {/* Page Header */}
      <div style={{ margin: '0 0 16px 0' }}>
        <h1 className="inv-page-title" style={{ fontSize: '22px', fontWeight: 700, margin: 0, letterSpacing: '-0.02em', fontFamily: "'Inter', -apple-system, BlinkMacSystemFont, sans-serif" }}>
          Treatment-Based Inventory
        </h1>
        <p className="inv-page-subtitle" style={{ margin: '3px 0 0 0', fontSize: '13px', fontWeight: 400 }}>
          Real-time clinical stock tracking, batch lot monitoring, and proactive alerts
        </p>
      </div>

      {inventory.syncError && (
        <div role="alert" style={{ marginBottom: '14px', padding: '10px 14px', borderRadius: '8px', background: '#fef2f2', border: '1px solid #fecaca', color: '#991b1b', fontSize: '13px' }}>
          {inventory.syncError}
        </div>
      )}

      {/* Navigation Tabs */}
      <div className="ai-tabs ai-tabs-full">
        <button
          type="button"
          className={`ai-tab ${activeTab === 'consumption' ? 'is-active' : ''}`}
          onClick={() => setActiveTab('consumption')}
        >
          Adaptive Material Consumption
        </button>
        <button
          type="button"
          className={`ai-tab ${activeTab === 'stock' ? 'is-active' : ''}`}
          onClick={() => setActiveTab('stock')}
        >
          Stock Levels & Batches
        </button>
      </div>

      {/* TAB 1: STOCK LEVELS & BATCHES (SIMPLE, CLEAN & UNIFIED) */}
      {activeTab === 'stock' && (
        <div className="unified-inventory-card">
          {/* Unified Card Header Toolbar */}
          <div className="unified-table-toolbar">
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flex: 1, minWidth: '280px', flexWrap: 'wrap' }}>
              {/* Search Box */}
              <div className="unified-search-wrap">
                <Search size={14} style={{ position: 'absolute', left: '12px', color: '#94a3b8', pointerEvents: 'none' }} />
                <input
                  className="unified-search-input"
                  placeholder="Search item, SKU, or batch..."
                  value={searchStock}
                  onChange={(e) => setSearchStock(e.target.value)}
                />
                {searchStock && (
                  <button
                    type="button"
                    onClick={() => setSearchStock('')}
                    style={{ position: 'absolute', right: '10px', background: 'none', border: 'none', padding: 0, cursor: 'pointer', color: '#94a3b8' }}
                  >
                    <X size={13} />
                  </button>
                )}
              </div>

              {/* Department Dropdown */}
              <select
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
                className="unified-select"
              >
                {clinicalDepartments.map((dept) => (
                  <option key={dept.id} value={dept.id}>
                    {dept.label}
                  </option>
                ))}
              </select>

              {/* Status Filter Dropdown */}
              <select
                value={statusQuickFilter}
                onChange={(e) => setStatusQuickFilter(e.target.value as any)}
                className="unified-select"
                aria-label="Filter by status"
              >
                <option value="all">All Status</option>
                <option value="expiring">Near Expiry ({nearExpiryCount})</option>
                <option value="low">Low Stock ({lowStockCount})</option>
                <option value="optimal">Optimal Stock</option>
              </select>
            </div>

            {/* Right Action: Add Item */}
            <div>
              <button
                type="button"
                onClick={openAddItemModal}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  height: '38px',
                  padding: '0 16px',
                  borderRadius: '8px',
                  background: '#0d9488',
                  color: '#ffffff',
                  fontSize: '13px',
                  fontWeight: 600,
                  border: 'none',
                  cursor: 'pointer',
                  fontFamily: 'inherit',
                  boxShadow: '0 2px 4px rgba(13, 148, 136, 0.2)'
                }}
              >
                <Plus size={14} /> Add Inventory Item
              </button>
            </div>
          </div>

          {/* Clean, Non-Cramped Inventory Table */}
          <div style={{ overflowX: 'auto', width: '100%' }}>
            <table className="inv-sheet-table" style={{ width: '100%', minWidth: '740px' }}>
              <thead>
                <tr>
                  <th style={{ width: '32%' }}>Item</th>
                  <th style={{ width: '22%' }}>Stock Level</th>
                  <th style={{ width: '30%', textAlign: 'center' }}>Active Batches</th>
                  <th style={{ width: '16%', textAlign: 'right', paddingRight: '20px' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredStock.map((stock) => {
                  const sortedBatches = [...stock.activeBatches].sort((a, b) => a.expiryDate.localeCompare(b.expiryDate))
                  const isLow = isItemLowStock(stock)

                  return (
                    <tr key={stock.id} className="inv-sheet-row">
                      {/* Item */}
                      <td>
                        <div className="inv-sheet-item-name">
                          {stock.name}
                        </div>
                      </td>

                      {/* Stock Level */}
                      <td>
                        {isLow ? (
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                            <span className="inv-stock-qty is-low" style={{ color: stock.totalStock === 0 ? '#dc2626' : '#d97706', fontWeight: 700 }}>
                              {stock.totalStock} <span className="inv-stock-unit">{stock.unit}</span>
                            </span>
                            <span
                              className="inv-status-pill pill-low"
                              style={{
                                background: stock.totalStock === 0 ? '#fef2f2' : '#fffbeb',
                                color: stock.totalStock === 0 ? '#dc2626' : '#b45309',
                                border: stock.totalStock === 0 ? '1px solid #fecaca' : '1px solid #fde68a',
                                padding: '2px 8px',
                                borderRadius: '12px',
                                fontSize: '11px',
                                fontWeight: 600,
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '4px'
                              }}
                            >
                              <span
                                style={{
                                  width: '6px',
                                  height: '6px',
                                  borderRadius: '50%',
                                  background: stock.totalStock === 0 ? '#dc2626' : '#f59e0b'
                                }}
                              />
                              {stock.totalStock === 0 ? 'Out of Stock' : 'Low Stock'}
                            </span>
                          </div>
                        ) : (
                          <span className="inv-stock-qty">
                            {stock.totalStock} <span className="inv-stock-unit">{stock.unit}</span>
                          </span>
                        )}
                      </td>

                      {/* Active Batches - Centered in column */}
                      <td style={{ textAlign: 'center', verticalAlign: 'middle' }}>
                        <div style={{ display: 'inline-flex', flexDirection: 'column', alignItems: 'flex-start', gap: '5px' }}>
                          {sortedBatches.slice(0, 2).map((b) => {
                            const expired = isBatchExpired(b.expiryDate)
                            const isExpiring = parseInt(b.expiryDate.split('-')[0], 10) <= 2027
                            const showExpiryAlert = expired || ((statusQuickFilter === 'expiring' || searchStock.toLowerCase().includes('expir')) && isExpiring)
                            return (
                              <div
                                key={b.batchNumber}
                                title={`${b.batchNumber}: ${b.quantity} ${stock.unit} • Expires ${b.expiryDate}`}
                                style={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  gap: '12px',
                                  fontSize: '12px'
                                }}
                              >
                                <span className="inv-sheet-batch-code">
                                  {b.batchNumber}
                                </span>

                                {expired ? (
                                  <span
                                    className="inv-sheet-exp-alert"
                                    style={{ background: '#fef2f2', color: '#dc2626', borderColor: '#fecaca' }}
                                  >
                                    Exp {b.expiryDate} (Expired)
                                  </span>
                                ) : showExpiryAlert ? (
                                  <span className="inv-sheet-exp-alert">
                                    Exp {b.expiryDate} (Expiring)
                                  </span>
                                ) : (
                                  <span className="inv-sheet-exp-date">
                                    Exp {b.expiryDate}
                                  </span>
                                )}
                              </div>
                            )
                          })}
                        </div>
                      </td>

                      {/* Actions */}
                      <td style={{ textAlign: 'right', paddingRight: '20px' }}>
                        <div style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'flex-end', gap: '8px', whiteSpace: 'nowrap' }}>
                          <button
                            type="button"
                            onClick={() => {
                              setBatchModalItem(stock)
                              setNewBatchNumber(`${stock.sku.split('-')[0]}-${new Date().getFullYear()}-01`)
                              setNewBatchExpiry('2028-12-31')
                              setNewBatchQty(stock.reorderLevel * 2)
                              setNewBatchReason('')
                            }}
                            title="Receive new batch lot"
                            className="inv-action-btn btn-lot"
                          >
                            <Plus size={12} /> Lot
                          </button>
                          {stock.activeBatches[0] && (
                            <button
                              type="button"
                              onClick={() => {
                                setAdjustModalData({ item: stock, batch: stock.activeBatches[0] })
                                setAdjustAmount(0)
                                setTargetQty(stock.activeBatches[0].quantity)
                                setEditAdjustItemName(stock.name)
                                setEditAdjustBatchNumber(stock.activeBatches[0].batchNumber)
                                setAdjustReason('')
                                setAdjustError('')
                                setDeleteConfirmOpen(false)
                              }}
                              title="Adjust stock quantity"
                              className="inv-action-btn btn-adjust"
                            >
                              Adjust
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  )
                })}
                {filteredStock.length === 0 && (
                  <tr>
                    <td colSpan={4} style={{ textAlign: 'center', padding: '48px 20px', color: 'var(--text-muted, #64748b)' }}>
                      {inventory.items.length === 0 ? (
                        <div>
                          <Package size={34} style={{ color: 'var(--teal-primary, #008891)', margin: '0 auto 10px', opacity: 0.8 }} />
                          <p style={{ margin: '0 0 6px 0', fontSize: '15px', fontWeight: 600, color: 'var(--text-strong, #0f172a)' }}>
                            No inventory items recorded yet
                          </p>
                          <p style={{ margin: '0 0 16px 0', fontSize: '13px', color: 'var(--text-muted, #64748b)' }}>
                            Your clinic inventory is clean. Add your clinic's items to start tracking stock, lots, and consumption.
                          </p>
                          <button
                            type="button"
                            onClick={openAddItemModal}
                            style={{
                              padding: '10px 22px',
                              borderRadius: '8px',
                              fontSize: '13.5px',
                              fontWeight: 600,
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '8px',
                              background: '#0d9488',
                              color: '#ffffff',
                              border: 'none',
                              cursor: 'pointer',
                              boxShadow: '0 2px 4px rgba(13, 148, 136, 0.2)'
                            }}
                          >
                            <Plus size={15} /> Add First Item
                          </button>
                        </div>
                      ) : (
                        <div>
                          <p style={{ margin: '0 0 6px 0', fontSize: '13.5px', fontWeight: 600 }}>
                            No inventory items match the current filter
                          </p>
                          <button
                            type="button"
                            onClick={() => {
                              setStatusQuickFilter('all')
                              setCategoryFilter('All')
                              setSearchStock('')
                            }}
                            style={{
                              background: 'none',
                              border: 'none',
                              color: 'var(--teal-primary, #008891)',
                              fontWeight: 700,
                              fontSize: '12px',
                              cursor: 'pointer',
                              textDecoration: 'underline'
                            }}
                          >
                            Reset all filters
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 2: ADAPTIVE MATERIAL CONSUMPTION TERMINAL (EXACT ORIGINAL IMPLEMENTATION) */}
      {activeTab === 'consumption' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
          {/* Controls Bar: Sleek Careplus Island */}
          <div className="consumption-controls-card">
            <div style={{ display: 'flex', alignItems: 'center', gap: '16px', flexWrap: 'wrap' }}>
              <div className="consumption-ctrl-group">
                <label className="consumption-ctrl-label">Procedure</label>
                <select
                  value={selectedProcedureId}
                  onChange={(e) => handleProcedureSwitch(e.target.value)}
                  className="consumption-select"
                >
                  {inventory.templates.map((tmpl) => (
                    <option key={tmpl.procedureId} value={tmpl.procedureId}>
                      {tmpl.procedureName}
                    </option>
                  ))}
                </select>
              </div>

              <div className="consumption-ctrl-group">
                <label className="consumption-ctrl-label">Doctor</label>
                <select
                  value={selectedDoctorId}
                  onChange={(e) => handleDoctorSwitch(e.target.value)}
                  className="consumption-select"
                >
                  {doctorsList.map((doc) => (
                    <option key={doc.id} value={doc.id}>
                      {doc.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="consumption-ctrl-group">
                <label className="consumption-ctrl-label">Suggestion Mode</label>
                <div className="ai-mode-selector">
                  <button
                    type="button"
                    className={`ai-mode-btn ${inventory.suggestionMode === 'standard' ? 'is-active' : ''}`}
                    onClick={() => handleModeChange('standard')}
                  >
                    Standard template
                  </button>
                  <button
                    type="button"
                    className={`ai-mode-btn ${inventory.suggestionMode === 'doctor-specific' ? 'is-active' : ''}`}
                    onClick={() => handleModeChange('doctor-specific')}
                  >
                    Doctor-specific
                  </button>
                  <button
                    type="button"
                    className={`ai-mode-btn ${inventory.suggestionMode === 'manual' ? 'is-active' : ''}`}
                    onClick={() => handleModeChange('manual')}
                  >
                    Manual
                  </button>
                </div>
              </div>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
              <button
                type="button"
                onClick={() => syncInventoryWithBackend()}
                className="consumption-subtle-btn"
                title="Refresh stock and audit records from backend"
              >
                <RotateCcw size={13} /> Refresh Data
              </button>
            </div>
          </div>

          {/* Interactive Screen Container */}
          <div className="unified-inventory-card">
            {/* Screen Header */}
            <div className="ai-terminal-card-header">
              <div>
                <h2 className="ai-terminal-title">
                  {activeTemplate.procedureName} – Material Usage
                </h2>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                  <span className="ai-terminal-subtitle">
                    {inventory.suggestionMode === 'manual'
                      ? 'Manual consumption entry · Record actual materials used'
                      : 'Suggested quantities · Editable before confirmation'}
                  </span>
                  <span className="ai-mode-pill-editable">
                    {inventory.suggestionMode === 'manual' ? 'Manual entry' : 'Editable suggestions'}
                  </span>
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span className="ai-pill ai-pill-adaptive" style={{ fontSize: '12px', padding: '5px 12px' }}>
                  {activeDoctor.name}
                </span>
                <span className="ai-pill ai-pill-standard" style={{ fontSize: '12px', padding: '5px 12px', textTransform: 'capitalize' }}>
                  {inventory.suggestionMode} Mode
                </span>
              </div>
            </div>

            <div style={{ padding: '24px', display: 'flex', flexDirection: 'column', gap: '20px' }}>
              {/* Editable Suggestions Table */}
              <div style={{ overflowX: 'auto' }}>
                <table className="ai-materials-table">
                  <thead>
                    <tr>
                      <th style={{ width: '28%' }}>Material</th>
                      <th style={{ width: '14%' }}>Suggested</th>
                      <th style={{ width: '20%' }}>Actual Quantity</th>
                      <th style={{ width: '14%' }}>Wastage</th>
                      <th style={{ width: '18%' }}>Batch & Stock</th>
                      <th style={{ width: '6%', textAlign: 'center' }}>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {terminalItems.map((item, idx) => {
                      const stockItem = inventory.items.find((i) => i.id === item.itemId)
                      const batches = stockItem?.activeBatches || []

                      return (
                        <tr key={item.itemId}>
                          <td>
                            <div style={{ fontWeight: 600, color: 'var(--text-main, #0f172a)' }}>
                              {item.name}
                            </div>
                            <div style={{ fontSize: '12px', color: 'var(--text-muted, #64748b)' }}>
                              {item.unit}
                              {item.isAdaptiveOverride && (
                                <span className="ai-pill ai-pill-adaptive" style={{ marginLeft: '6px', fontSize: '10.5px' }}>
                                  Doctor Adaptive
                                </span>
                              )}
                            </div>
                          </td>

                          <td>
                            <div style={{ fontWeight: 600, fontSize: '14px' }}>
                              {item.suggestedQty} <span style={{ fontSize: '12px', fontWeight: 400 }}>{item.unit}</span>
                            </div>
                            {item.isAdaptiveOverride && (
                              <div style={{ fontSize: '11px', color: 'var(--text-muted, #64748b)' }}>
                                Clinic std: {item.standardQty}
                              </div>
                            )}
                          </td>

                          <td>
                            <div className="ai-stepper">
                              <button
                                type="button"
                                className="ai-stepper-btn"
                                onClick={() => handleTerminalQty(idx, -1)}
                                disabled={item.confirmedQty <= 0}
                              >
                                -
                              </button>
                              <input
                                type="number"
                                min={0}
                                className="ai-stepper-input"
                                value={item.confirmedQty}
                                onChange={(e) => {
                                  const val = parseInt(e.target.value, 10)
                                  setTerminalItems((prev) => {
                                    const next = [...prev]
                                    next[idx] = { ...next[idx], confirmedQty: isNaN(val) ? 0 : Math.max(0, val) }
                                    return next
                                  })
                                }}
                              />
                              <button
                                type="button"
                                className="ai-stepper-btn"
                                onClick={() => handleTerminalQty(idx, 1)}
                              >
                                +
                              </button>
                            </div>
                          </td>

                          <td>
                            <div className="ai-stepper">
                              <button
                                type="button"
                                className="ai-stepper-btn"
                                onClick={() => handleTerminalWastage(idx, -1)}
                                disabled={item.wastageQty <= 0}
                              >
                                -
                              </button>
                              <input
                                type="number"
                                min={0}
                                className="ai-stepper-input"
                                style={{ width: '40px', color: item.wastageQty > 0 ? '#dc2626' : undefined }}
                                value={item.wastageQty}
                                onChange={(e) => {
                                  const val = parseInt(e.target.value, 10)
                                  setTerminalItems((prev) => {
                                    const next = [...prev]
                                    next[idx] = { ...next[idx], wastageQty: isNaN(val) ? 0 : Math.max(0, val) }
                                    return next
                                  })
                                }}
                              />
                              <button
                                type="button"
                                className="ai-stepper-btn"
                                onClick={() => handleTerminalWastage(idx, 1)}
                              >
                                +
                              </button>
                            </div>
                          </td>

                          <td>
                            <select
                              className="ai-batch-select"
                              value={item.batchNumber}
                              onChange={(e) => {
                                const batchNumber = e.target.value
                                setTerminalError('')
                                setTerminalItems((prev) => {
                                  const next = [...prev]
                                  next[idx] = { ...next[idx], batchNumber }
                                  return next
                                })
                              }}
                            >
                              {batches.map((b) => (
                                <option key={b.batchNumber} value={b.batchNumber}>
                                  {b.batchNumber} ({b.quantity} avail) &bull; Exp {b.expiryDate}{isBatchExpired(b.expiryDate) ? ' [EXPIRED]' : ''}
                                </option>
                              ))}
                            </select>
                            {(() => {
                              const currentBatch = batches.find((b) => b.batchNumber === item.batchNumber)
                              const expired = Boolean(currentBatch && isBatchExpired(currentBatch.expiryDate))
                              return (
                                <div style={{ fontSize: '11px', color: expired ? '#dc2626' : 'var(--text-muted, #64748b)', fontWeight: expired ? 700 : 400, marginTop: '2px' }}>
                                  {expired
                                    ? `Expired on ${currentBatch!.expiryDate}`
                                    : `Total in clinic: ${stockItem?.totalStock || item.availableStock} ${item.unit}`}
                                </div>
                              )
                            })()}
                          </td>

                          <td style={{ textAlign: 'center' }}>
                            <button
                              type="button"
                              onClick={() => handleTerminalRemove(idx)}
                              style={{ border: 'none', background: 'transparent', color: '#94a3b8', cursor: 'pointer', padding: '4px' }}
                              title="Remove unused material"
                            >
                              <Trash2 size={16} />
                            </button>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>

              {/* Add Another Material Bar */}
              <div className="ai-terminal-add-bar">
                <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flex: 1, minWidth: '280px' }}>
                  <span style={{ fontSize: '13px', fontWeight: 600, color: 'var(--text-strong, #0f172a)', whiteSpace: 'nowrap' }}>
                    Add another material:
                  </span>
                  <select
                    value={termAddId}
                    onChange={(e) => setTermAddId(e.target.value)}
                    className="consumption-select"
                    style={{ flex: 1, minWidth: '200px' }}
                  >
                    <option value="">Select material from inventory...</option>
                    {inventory.items.map((stock) => (
                      <option key={stock.id} value={stock.id}>
                        {stock.name} ({stock.totalStock} {stock.unit} available)
                      </option>
                    ))}
                  </select>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <span style={{ fontSize: '12.5px', color: 'var(--text-muted, #64748b)', fontWeight: 500 }}>Quantity:</span>
                    <input
                      type="number"
                      min={1}
                      value={termAddQty}
                      onChange={(e) => setTermAddQty(Math.max(1, parseInt(e.target.value, 10) || 1))}
                      className="consumption-select"
                      style={{ width: '64px', textAlign: 'center', padding: '6px 8px' }}
                    />
                  </div>
                  <button
                    type="button"
                    className="ai-btn-add"
                    onClick={handleTerminalAdd}
                    disabled={!termAddId}
                  >
                    <Plus size={15} /> Add
                  </button>
                </div>
              </div>

              {/* Confirmation Success Callout */}
              {recentDeductionId && (
                <div className="ai-terminal-success-box">
                  <CheckCircle2 size={22} className="ai-success-icon" />
                  <div>
                    <div className="ai-success-title">
                      Actual Consumption Confirmed & Stock Deducted
                    </div>
                    <div className="ai-success-desc">
                      Audit Ref: <strong>{recentDeductionId}</strong> &bull; Quantities deducted from FEFO batch lots. Doctor adaptive profile updated.
                    </div>
                  </div>
                </div>
              )}

              {!isSandboxOnly && <label>Patient for consumption <select aria-label="Patient for consumption" value={terminalPatientId} onChange={e => { setTerminalPatientId(e.target.value); setRecentDeductionId(null); setTerminalError('') }}><option value="">Select a patient</option>{patients.map(p => <option key={p.id} value={p.id}>{p.firstName} {p.lastName} ({p.id})</option>)}</select></label>}
              {inventory.items.some(item => item.stockMismatch) && <p role="alert">Some stock totals need reconciliation against batch records. Verify opening stock before changing these items.</p>}
              {(() => {
                const expiredTerminal = terminalItems.filter((it) => {
                  if (it.confirmedQty + it.wastageQty <= 0) return false
                  const stockItem = inventory.items.find((s) => s.id === it.itemId)
                  const batch = stockItem?.activeBatches.find((b) => b.batchNumber === it.batchNumber)
                  return Boolean(batch && isBatchExpired(batch.expiryDate))
                })
                if (expiredTerminal.length === 0) return null
                return (
                  <div
                    style={{
                      background: '#fef2f2',
                      border: '1px solid #fecaca',
                      borderRadius: '10px',
                      padding: '12px 14px',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '8px'
                    }}
                  >
                    <div style={{ fontSize: '13px', fontWeight: 700, color: '#b91c1c' }}>
                      Expired batch selected ({expiredTerminal.map((e) => `${e.name}: ${e.batchNumber}`).join(', ')}).
                    </div>
                    {canOverrideExpired ? (
                      <>
                        <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12.5px', fontWeight: 600, color: '#7f1d1d', cursor: 'pointer' }}>
                          <input
                            type="checkbox"
                            checked={terminalAllowExpiredOverride}
                            onChange={(e) => {
                              setTerminalAllowExpiredOverride(e.target.checked)
                              setTerminalError('')
                            }}
                          />
                          <span>Authorized Pharmacist / Admin Override: Allow expired batch deduction</span>
                        </label>
                        {terminalAllowExpiredOverride && (
                          <input
                            type="text"
                            className="pat-input"
                            value={terminalExpiredReason}
                            onChange={(e) => {
                              setTerminalExpiredReason(e.target.value)
                              setTerminalError('')
                            }}
                            placeholder="Required: enter clinical or pharmacist approval reason for expired batch override..."
                            style={{ width: '100%', padding: '8px 12px', borderRadius: '8px', border: '1px solid #fca5a5' }}
                          />
                        )}
                      </>
                    ) : (
                      <div style={{ fontSize: '12.5px', color: '#991b1b' }}>
                        Blocked: Switch to an unexpired batch or ask an authorized Pharmacist or Admin to override.
                      </div>
                    )}
                  </div>
                )
              })()}
              {terminalError && (
                <div
                  role="alert"
                  style={{
                    background: '#fef2f2',
                    border: '1px solid #fecaca',
                    color: '#b91c1c',
                    padding: '10px 14px',
                    borderRadius: '8px',
                    fontSize: '13px',
                    fontWeight: 600
                  }}
                >
                  {terminalError}
                </div>
              )}
              {/* Footer Actions */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '14px', borderTop: '1px solid var(--line, #f1f5f9)', paddingTop: '18px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '18px', flexWrap: 'wrap' }}>
                  <div style={{ fontSize: '13px', color: 'var(--text-muted, #64748b)' }}>
                    Confirmed Items: <strong className="ai-footer-strong">{terminalItems.reduce((s, i) => s + i.confirmedQty, 0)}</strong>
                    {' '}&bull; Wastage: <strong className={terminalItems.reduce((s, i) => s + i.wastageQty, 0) > 0 ? 'ai-footer-wastage' : 'ai-footer-strong'}>{terminalItems.reduce((s, i) => s + i.wastageQty, 0)}</strong>
                  </div>

                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', fontSize: '12.5px', color: 'var(--text-muted, #64748b)', cursor: 'pointer', userSelect: 'none' }}>
                    <input
                      type="checkbox"
                      checked={isSandboxOnly}
                      onChange={(e) => setIsSandboxOnly(e.target.checked)}
                      style={{ cursor: 'pointer', accentColor: 'var(--teal-primary, #008891)' }}
                    />
                    <span>Simulation mode (do not deduct stock)</span>
                  </label>
                </div>

                <button
                  type="button"
                  className="pat-btn pat-btn-primary"
                  onClick={handleTerminalConfirm}
                  disabled={deducting}
                  style={{ padding: '10px 26px', fontSize: '14px', fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: '8px', borderRadius: '12px' }}
                >
                  <CheckCircle2 size={17} />
                  <span>Confirm Actual Consumption & Deduct Stock</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}



      {/* MODAL 0: ADD NEW INVENTORY ITEM */}
      {showAddItemModal && (
        <div className="ai-modal-overlay" onClick={() => setShowAddItemModal(false)} role="dialog" aria-modal="true">
          <div className="ai-modal-content" style={{ maxWidth: '560px' }} onClick={(e) => e.stopPropagation()}>
            <div className="ai-modal-header">
              <div>
                <h3 style={{ margin: '0 0 4px 0', fontSize: '18px', fontWeight: 700, color: 'var(--text-strong, #0f172a)' }}>
                  Add New Inventory Item
                </h3>
                <span style={{ fontSize: '13px', color: 'var(--text-muted, #64748b)' }}>
                  Create a new stock item and record its starting batch lot
                </span>
              </div>
              <button
                type="button"
                onClick={() => setShowAddItemModal(false)}
                style={{ border: 'none', background: 'transparent', cursor: 'pointer', padding: '4px', color: 'var(--text-muted, #64748b)' }}
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleAddNewItemSubmit}>
              <div className="ai-modal-body" style={{ gap: '14px', maxHeight: '70vh', overflowY: 'auto' }}>
                {newItemError && (
                  <p
                    role="alert"
                    style={{
                      margin: 0,
                      padding: '10px 12px',
                      borderRadius: '8px',
                      background: '#fef2f2',
                      border: '1px solid #fecaca',
                      color: '#b91c1c',
                      fontSize: '13px',
                      fontWeight: 600,
                    }}
                  >
                    {newItemError}
                  </p>
                )}
                <div>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, marginBottom: '4px' }}>
                    Item Name *
                  </label>
                  <input
                    type="text"
                    required
                    value={newItemName}
                    onChange={(e) => setNewItemName(e.target.value)}
                    placeholder="e.g. Dental Examination Gloves (Nitrile)"
                    className="pat-input"
                    style={{ width: '100%', padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--line, #cbd5e1)' }}
                  />
                </div>

                <div className="dmx-responsive-grid-2">
                  <div>
                    <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, marginBottom: '4px' }}>
                      SKU / Catalog Code *
                    </label>
                    <input
                      type="text"
                      required
                      value={newItemSku}
                      onChange={(e) => {
                        setNewItemSku(e.target.value)
                        if (newItemError) setNewItemError('')
                      }}
                      placeholder="e.g. PPE-GLV-01"
                      className="pat-input"
                      style={{ width: '100%', padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--line, #cbd5e1)' }}
                    />
                    {newItemSku.trim() && normalizeInventorySku(newItemSku) !== newItemSku && (
                      <div style={{ fontSize: '11px', color: 'var(--text-muted, #64748b)', marginTop: '3px' }}>
                        Saved as: <strong>{normalizeInventorySku(newItemSku)}</strong>
                      </div>
                    )}
                  </div>

                  <div>
                    <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, marginBottom: '4px' }}>
                      Department / Category
                    </label>
                    <select
                      value={newItemCategory}
                      onChange={(e) => setNewItemCategory(e.target.value as any)}
                      className="consumption-select"
                      style={{ width: '100%' }}
                    >
                      <option value="PPE & General">PPE & General</option>
                      <option value="Endodontics">Endodontics</option>
                      <option value="Restorative">Restorative</option>
                      <option value="Surgical">Surgical</option>
                      <option value="Anesthetics">Anesthetics</option>
                      <option value="Prosthodontics">Prosthodontics</option>
                      <option value="Preventive">Preventive</option>
                      <option value="Orthodontics">Orthodontics</option>
                    </select>
                  </div>
                </div>

                <div className="dmx-responsive-grid-2">
                  <div>
                    <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, marginBottom: '4px' }}>
                      Unit of Measure *
                    </label>
                    <input
                      type="text"
                      required
                      value={newItemUnit}
                      onChange={(e) => setNewItemUnit(e.target.value)}
                      placeholder="e.g. pairs, pieces, ml, box"
                      className="pat-input"
                      style={{ width: '100%', padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--line, #cbd5e1)' }}
                    />
                  </div>

                  <div>
                    <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, marginBottom: '4px' }}>
                      Reorder Alert Level
                    </label>
                    <input
                      type="number"
                      min={0}
                      value={newItemReorder}
                      onChange={(e) => setNewItemReorder(parseInt(e.target.value, 10) || 0)}
                      className="pat-input"
                      style={{ width: '100%', padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--line, #cbd5e1)' }}
                    />
                  </div>
                </div>

                {/* Initial Batch Details */}
                <div style={{ borderTop: '1px solid #f1f5f9', paddingTop: '12px', marginTop: '6px' }}>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 700, marginBottom: '8px', color: 'var(--teal-primary, #008891)' }}>
                    Initial Batch / Lot Details (Optional)
                  </label>

                  <div className="dmx-responsive-grid-2">
                    <div>
                      <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, marginBottom: '4px' }}>
                        Batch Number
                      </label>
                      <input
                        type="text"
                        value={newInitialBatchNum}
                        onChange={(e) => setNewInitialBatchNum(e.target.value)}
                        placeholder="e.g. LOT-2026-01"
                        className="pat-input"
                        style={{ width: '100%', padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--line, #cbd5e1)' }}
                      />
                    </div>

                    <div>
                      <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, marginBottom: '4px' }}>
                        Expiry Date
                      </label>
                      <input
                        type="date"
                        value={newInitialExpiry}
                        onChange={(e) => setNewInitialExpiry(e.target.value)}
                        className="pat-input"
                        style={{ width: '100%', padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--line, #cbd5e1)' }}
                      />
                    </div>
                  </div>

                  <div className="dmx-responsive-grid-2" style={{ marginTop: '10px' }}>
                    <div>
                      <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, marginBottom: '4px' }}>
                        Initial Quantity
                      </label>
                      <input
                        type="number"
                        min={0}
                        value={newInitialQty}
                        onChange={(e) => setNewInitialQty(parseInt(e.target.value, 10) || 0)}
                        className="pat-input"
                        style={{ width: '100%', padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--line, #cbd5e1)' }}
                      />
                    </div>

                    <div>
                      <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, marginBottom: '4px' }}>
                        Storage Location
                      </label>
                      <input
                        type="text"
                        value={newInitialLocation}
                        onChange={(e) => setNewInitialLocation(e.target.value)}
                        placeholder="e.g. Shelf A-1, Cold Storage"
                        className="pat-input"
                        style={{ width: '100%', padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--line, #cbd5e1)' }}
                      />
                    </div>
                  </div>

                  {newInitialQty > 0 && (
                    <div style={{ marginTop: '10px' }}>
                      <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, marginBottom: '4px' }}>
                        Opening Stock Reason / Invoice Reference
                      </label>
                      <input
                        type="text"
                        value={newInitialReason}
                        onChange={(e) => setNewInitialReason(e.target.value)}
                        placeholder="e.g. Initial vendor delivery INV-101, Physical opening count"
                        className="pat-input"
                        style={{ width: '100%', padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--line, #cbd5e1)' }}
                      />
                    </div>
                  )}
                </div>
              </div>

              <div className="ai-modal-footer">
                <button
                  type="button"
                  onClick={() => setShowAddItemModal(false)}
                  className="pat-btn"
                  style={{ padding: '8px 16px', background: 'transparent', border: '1px solid var(--line, #cbd5e1)', borderRadius: '8px' }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmittingItem}
                  className="pat-btn pat-btn-primary"
                  style={{ padding: '8px 20px', borderRadius: '8px' }}
                >
                  {isSubmittingItem ? 'Saving...' : 'Save & Add Item'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 1: ADD NEW BATCH LOT */}
      {batchModalItem && (
        <div className="ai-modal-overlay" onClick={() => setBatchModalItem(null)} role="dialog" aria-modal="true">
          <div className="ai-modal-content" style={{ maxWidth: '520px' }} onClick={(e) => e.stopPropagation()}>
            <div className="ai-modal-header">
              <div>
                <span className="pat-badge" style={{ marginBottom: '4px', display: 'inline-block' }}>
                  {batchModalItem.category}
                </span>
                <h3 style={{ margin: '2px 0', fontSize: '18px', fontWeight: 700 }}>
                  Receive New Batch Lot
                </h3>
                <span style={{ fontSize: '13px', color: 'var(--text-muted, #64748b)' }}>
                  {batchModalItem.name} (SKU: {batchModalItem.sku})
                </span>
              </div>
              <button
                type="button"
                onClick={() => setBatchModalItem(null)}
                style={{ border: 'none', background: 'transparent', cursor: 'pointer', padding: '4px' }}
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleAddBatchSubmit}>
              <div className="ai-modal-body" style={{ gap: '14px' }}>
                {/* Active Lots in Clinic */}
                {batchModalItem.activeBatches.length > 0 && (
                  <div>
                    <label style={{ display: 'block', fontSize: '11.5px', fontWeight: 700, color: '#64748b', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: '6px' }}>
                      Active Lots in Clinic ({batchModalItem.activeBatches.length}):
                    </label>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                      {batchModalItem.activeBatches.map((b) => (
                        <ActiveLotItemRow
                          key={b.batchNumber}
                          batch={b}
                          item={batchModalItem}
                          onUpdateBatch={handleActiveBatchUpdate}
                          onAdjust={() => {
                            setAdjustModalData({ item: batchModalItem, batch: b })
                            setAdjustAmount(0)
                            setTargetQty(b.quantity)
                            setEditAdjustItemName(batchModalItem.name)
                            setEditAdjustBatchNumber(b.batchNumber)
                            setAdjustReason('')
                            setAdjustError('')
                            setDeleteConfirmOpen(false)
                          }}
                        />
                      ))}
                    </div>
                  </div>
                )}

                <div style={{ borderTop: '1px solid #f1f5f9', paddingTop: '10px' }}>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 700, marginBottom: '4px' }}>
                    Receive New Batch / Lot:
                  </label>
                  <input
                    type="text"
                    required
                    value={newBatchNumber}
                    onChange={(e) => setNewBatchNumber(e.target.value)}
                    placeholder="e.g. GLV-2026-B3"
                    className="pat-input"
                    style={{ width: '100%', padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--line, #cbd5e1)' }}
                  />
                </div>

                <div className="dmx-responsive-grid-2">
                  <div>
                    <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, marginBottom: '4px' }}>
                      Expiry Date:
                    </label>
                    <input
                      type="date"
                      required
                      value={newBatchExpiry}
                      onChange={(e) => setNewBatchExpiry(e.target.value)}
                      className="pat-input"
                      style={{ width: '100%', padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--line, #cbd5e1)' }}
                    />
                  </div>

                  <div>
                    <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, marginBottom: '4px' }}>
                      Quantity Received ({batchModalItem.unit}):
                    </label>
                    <input
                      type="number"
                      min={1}
                      required
                      value={newBatchQty}
                      onChange={(e) => setNewBatchQty(Math.max(1, parseInt(e.target.value, 10) || 1))}
                      className="pat-input"
                      style={{ width: '100%', padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--line, #cbd5e1)' }}
                    />
                  </div>
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, marginBottom: '4px' }}>
                    Storage Bay / Location:
                  </label>
                  <input
                    type="text"
                    value={newBatchLocation}
                    onChange={(e) => setNewBatchLocation(e.target.value)}
                    placeholder="e.g. Shelf A-2, Sterile Cabinet, Cold Storage"
                    className="pat-input"
                    style={{ width: '100%', padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--line, #cbd5e1)' }}
                  />
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, marginBottom: '4px' }}>
                    Receipt Reason / Reference:
                  </label>
                  <input
                    type="text"
                    value={newBatchReason}
                    onChange={(e) => setNewBatchReason(e.target.value)}
                    placeholder="e.g. PO #442 supplier delivery, restock shipment"
                    className="pat-input"
                    style={{ width: '100%', padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--line, #cbd5e1)' }}
                  />
                </div>
              </div>

              <div className="ai-modal-footer">
                <button
                  type="button"
                  onClick={() => setBatchModalItem(null)}
                  className="pat-btn"
                  style={{ padding: '8px 16px', background: 'transparent', border: '1px solid var(--line, #cbd5e1)', borderRadius: '8px' }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="pat-btn pat-btn-primary"
                  style={{ padding: '8px 20px', borderRadius: '8px' }}
                >
                  Save & Add Batch
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 2: QUICK ADJUST BATCH QUANTITY & EDIT NAME */}
      {adjustModalData && (
        <div className="ai-modal-overlay" onClick={() => setAdjustModalData(null)} role="dialog" aria-modal="true">
          <div className="ai-modal-content" style={{ maxWidth: '460px' }} onClick={(e) => e.stopPropagation()}>
            <div className="ai-modal-header">
              <div>
                <h3 style={{ margin: '2px 0', fontSize: '17px', fontWeight: 700 }}>
                  Adjust Batch Stock
                </h3>
                <span style={{ fontSize: '13px', color: 'var(--text-muted, #64748b)' }}>
                  Lot: <strong>{adjustModalData.batch.batchNumber}</strong> &bull; SKU: {adjustModalData.item.sku}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setAdjustModalData(null)}
                style={{ border: 'none', background: 'transparent', cursor: 'pointer', padding: '4px' }}
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleAdjustSubmit}>
              <div className="ai-modal-body" style={{ gap: '14px' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '12.5px', fontWeight: 600, marginBottom: '6px' }}>
                    Item Name:
                  </label>
                  <input
                    type="text"
                    required
                    value={editAdjustItemName}
                    onChange={(e) => setEditAdjustItemName(e.target.value)}
                    placeholder="Enter item name..."
                    className="pat-input"
                    style={{ width: '100%', padding: '9px 12px', borderRadius: '8px', border: '1px solid var(--line, #cbd5e1)', fontSize: '14px', fontWeight: 600 }}
                  />
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '12.5px', fontWeight: 600, marginBottom: '6px' }}>
                    Active Lot:
                  </label>
                  <input
                    type="text"
                    required
                    value={editAdjustBatchNumber}
                    onChange={(e) => setEditAdjustBatchNumber(e.target.value.toUpperCase())}
                    placeholder="e.g. LOT-2026-01"
                    className="pat-input"
                    style={{ width: '100%', padding: '9px 12px', borderRadius: '8px', border: '1px solid var(--line, #cbd5e1)', fontSize: '14px', fontWeight: 600 }}
                  />
                </div>

                <div style={{ background: 'var(--surface-sunken, #f8fafc)', padding: '12px 14px', borderRadius: '8px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div>
                    <span style={{ fontSize: '13px', color: 'var(--text-muted, #64748b)' }}>Current Lot Quantity:</span>
                    <div style={{ fontSize: '11px', color: '#94a3b8', marginTop: '3px', display: 'flex', alignItems: 'center', gap: '4px' }}>
                      <span>Min stock:</span>
                      <span style={{ fontWeight: 600, color: '#475569' }}>
                        {adjustModalData.item.reorderLevel ?? 10} {adjustModalData.item.unit}
                      </span>
                    </div>
                  </div>
                  <span style={{ fontSize: '18px', fontWeight: 800 }}>
                    {adjustModalData.batch.quantity} {adjustModalData.item.unit}
                  </span>
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '12.5px', fontWeight: 600, marginBottom: '6px' }}>
                    New Lot Quantity:
                  </label>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <input
                      type="number"
                      min={0}
                      required
                      value={targetQty}
                      onChange={(e) => {
                        const val = Math.max(0, parseInt(e.target.value, 10) || 0)
                        setTargetQty(val)
                        setAdjustAmount(val - adjustModalData.batch.quantity)
                      }}
                      className="pat-input"
                      placeholder="e.g. 5"
                      style={{ flex: 1, padding: '9px 12px', borderRadius: '8px', border: '1px solid var(--line, #cbd5e1)', fontSize: '16px', fontWeight: 700 }}
                    />
                    <span style={{ fontSize: '13px', fontWeight: 600, color: 'var(--text-muted, #64748b)' }}>
                      {adjustModalData.item.unit}
                    </span>
                  </div>
                </div>

                {/* Quick Increment Pill Shortcuts */}
                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                  {[-10, -5, +5, +10, +25].map((v) => (
                    <button
                      key={v}
                      type="button"
                      onClick={() => {
                        const next = Math.max(0, targetQty + v)
                        setTargetQty(next)
                        setAdjustAmount(next - adjustModalData.batch.quantity)
                      }}
                      style={{ flex: 1, minWidth: '40px', padding: '5px 0', borderRadius: '6px', border: '1px solid var(--line, #cbd5e1)', background: 'var(--surface, #ffffff)', cursor: 'pointer', fontSize: '12px', fontWeight: 600, color: v < 0 ? '#dc2626' : '#059669' }}
                    >
                      {v > 0 ? `+${v}` : v}
                    </button>
                  ))}
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '12.5px', fontWeight: 600, marginBottom: '6px' }}>
                    Reason for Change {(targetQty !== adjustModalData.batch.quantity || (Boolean(editAdjustBatchNumber.trim()) && editAdjustBatchNumber.trim().toUpperCase() !== adjustModalData.batch.batchNumber)) ? '*' : ''}:
                  </label>
                  <input
                    type="text"
                    value={adjustReason}
                    onChange={(e) => {
                      setAdjustReason(e.target.value)
                      if (adjustError) setAdjustError('')
                    }}
                    placeholder="e.g. Shelf recount surplus, damaged boxes, expiry write-off..."
                    className="pat-input"
                    style={{ width: '100%', padding: '9px 12px', borderRadius: '8px', border: '1px solid var(--line, #cbd5e1)', fontSize: '13.5px' }}
                  />
                </div>

                {adjustError && (
                  <div
                    role="alert"
                    style={{
                      padding: '8px 12px',
                      borderRadius: '8px',
                      background: '#fef2f2',
                      border: '1px solid #fecaca',
                      color: '#b91c1c',
                      fontSize: '12.5px',
                      fontWeight: 600
                    }}
                  >
                    {adjustError}
                  </div>
                )}
              </div>

              <div className="ai-modal-footer" style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                {deleteConfirmOpen ? (
                  <div
                    style={{
                      background: '#fff1f2',
                      border: '1px solid #fecdd3',
                      borderRadius: '8px',
                      padding: '10px 14px',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '12px',
                      width: '100%'
                    }}
                  >
                    <div style={{ fontSize: '13px', color: '#9f1239', fontWeight: 600 }}>
                      Delete <strong>{editAdjustItemName || adjustModalData.item.name}</strong> permanently?
                    </div>
                    <div style={{ display: 'flex', gap: '8px', flexShrink: 0 }}>
                      <button
                        type="button"
                        onClick={() => setDeleteConfirmOpen(false)}
                        className="pat-btn"
                        style={{
                          padding: '6px 12px',
                          fontSize: '12px',
                          fontWeight: 600,
                          borderRadius: '6px',
                          border: '1px solid var(--line, #cbd5e1)',
                          background: 'var(--surface-raised, #ffffff)',
                          color: 'var(--text, inherit)',
                          cursor: 'pointer'
                        }}
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteItem(adjustModalData.item.id, adjustModalData.item.sku)}
                        style={{
                          padding: '6px 14px',
                          fontSize: '12px',
                          fontWeight: 700,
                          borderRadius: '6px',
                          border: 'none',
                          background: '#e11d48',
                          color: '#ffffff',
                          cursor: 'pointer'
                        }}
                      >
                        Yes, Delete
                      </button>
                    </div>
                  </div>
                ) : (
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%' }}>
                    <button
                      type="button"
                      onClick={() => setDeleteConfirmOpen(true)}
                      title="Delete this item from inventory"
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        width: '38px',
                        height: '38px',
                        borderRadius: '8px',
                        border: '1px solid #fecaca',
                        background: '#fef2f2',
                        color: '#dc2626',
                        cursor: 'pointer',
                        transition: 'all 0.15s ease'
                      }}
                      onMouseEnter={(e) => { e.currentTarget.style.background = '#fee2e2'; e.currentTarget.style.borderColor = '#fca5a5' }}
                      onMouseLeave={(e) => { e.currentTarget.style.background = '#fef2f2'; e.currentTarget.style.borderColor = '#fecaca' }}
                    >
                      <Trash2 size={16} />
                    </button>

                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <button
                        type="button"
                        onClick={() => {
                          setAdjustModalData(null)
                          setDeleteConfirmOpen(false)
                        }}
                        className="pat-btn"
                        style={{ padding: '8px 16px', background: 'transparent', border: '1px solid var(--line, #cbd5e1)', borderRadius: '8px' }}
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        disabled={targetQty === adjustModalData.batch.quantity && (!editAdjustItemName.trim() || editAdjustItemName.trim() === adjustModalData.item.name) && (!editAdjustBatchNumber.trim() || editAdjustBatchNumber.trim().toUpperCase() === adjustModalData.batch.batchNumber)}
                        className="pat-btn pat-btn-primary"
                        style={{ padding: '8px 20px', borderRadius: '8px' }}
                      >
                        Save Changes
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Standalone Modal Component */}
      <TreatmentMaterialUsageModal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        procedureId={selectedProcedureId}
        procedureName={activeTemplate.procedureName}
        doctorId={selectedDoctorId}
        doctorName={activeDoctor.name}
        patientId={activePatient?.id || 'walk-in'}
        patientName={activePatient ? `${activePatient.firstName} ${activePatient.lastName}`.trim() : 'Walk-in Consultation'}
      />
    </section>
  )
}

export default ItemsPage
