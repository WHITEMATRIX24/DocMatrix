import React, { useEffect, useMemo, useState } from 'react'
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ClipboardList,
  Clock,
  FileDown,
  History,
  Plus,
  Printer,
  Receipt,
  RefreshCw,
  RotateCcw,
  Search,
  Stethoscope,
} from 'lucide-react'
import {
  ALL_VALID_FDI_TEETH,
  DENTAL_CONDITION_CATALOG,
  PERIODONTAL_RANGES,
  PERIODONTAL_SITES,
  PERMANENT_QUADRANTS,
  PRIMARY_QUADRANTS,
  addOdontogramCondition,
  addOdontogramTreatment,
  compareOdontogramByDate,
  exportOdontogramPdf,
  fetchPatientOdontogram,
  getFdiToothName,
  getFdiToothType,
  getSurfacesForTooth,
  parsePeriodontalNumber,
  savePeriodontalEntry,
  updateOdontogramCondition,
  updateOdontogramTreatment,
  upsertPatientOdontogram,
  type ClinicalState,
  type DentitionType,
  type OdontogramConditionRecord,
  type OdontogramTreatmentRecord,
  type PatientOdontogramData,
  type ToothSurfaceCode,
} from '@/services/odontogramService'
import {
  DENTAL_TREATMENTS,
  CLINIC_CONFIG,
  createItemisedInvoice,
  isAuthenticatedClinic,
  type PatientRecord,
} from '@/services/clinicStore'
import { getBillingSnapshot, effectivePrice } from '@/services/billingStore'
import { canClinic, getPermissionUser } from '@/services/permissions'
import { InteractiveToothSvg } from './InteractiveToothSvg'
import { SurfaceSelector } from './SurfaceSelector'
import './odontogram.css'

interface OdontogramWorkspaceProps {
  patient: PatientRecord
  appointmentId?: string
  doctorName?: string
  onOpenTreatmentPlans?: () => void
}

type SubViewKey = 'odontogram' | 'periodontal' | 'treatment-plan' | 'history'
type ConditionFilterKey = 'ALL' | 'EXISTING' | 'PLANNED' | 'COMPLETED'

export const OdontogramWorkspace: React.FC<OdontogramWorkspaceProps> = ({
  patient,
  appointmentId,
  doctorName,
  onOpenTreatmentPlans,
}) => {
  const effectivePatientId = patient.backendId || patient.id
  const permUser = getPermissionUser()
  const canWrite = !isAuthenticatedClinic() || canClinic(permUser, 'clinical.write')
  const canBill = !isAuthenticatedClinic() || canClinic(permUser, 'billing.invoice.create')
  const activeDoctor = doctorName || (permUser as any)?.fullName || (permUser as any)?.name || 'Attending Dentist'

  const [odontogram, setOdontogram] = useState<PatientOdontogramData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState('')

  const [subView, setSubView] = useState<SubViewKey>('odontogram')
  const [dentition, setDentition] = useState<DentitionType>('PERMANENT')
  const [stateFilter, setStateFilter] = useState<ConditionFilterKey>('ALL')
  const [searchTooth, setSearchTooth] = useState('')
  const [selectedTeeth, setSelectedTeeth] = useState<number[]>([])
  const [multiSelectMode, setMultiSelectMode] = useState(false)

  // Condition form state
  const [selectedSurfaces, setSelectedSurfaces] = useState<ToothSurfaceCode[]>([])
  const [conditionCode, setConditionCode] = useState('CARIES')
  const [clinicalState, setClinicalState] = useState<ClinicalState>('EXISTING')
  const [conditionNotes, setConditionNotes] = useState('')
  const [editingConditionId, setEditingConditionId] = useState<string | null>(null)
  const [editCondSurfaces, setEditCondSurfaces] = useState<ToothSurfaceCode[]>([])
  const [editCondState, setEditCondState] = useState<ClinicalState>('EXISTING')
  const [editCondNotes, setEditCondNotes] = useState('')

  // Treatment form state
  const [showAddTreatment, setShowAddTreatment] = useState(false)
  const [selectedProcedureName, setSelectedProcedureName] = useState(DENTAL_TREATMENTS[0]?.name || 'Composite Dental Restoration (Filling)')
  const [treatmentPriority, setTreatmentPriority] = useState<'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT'>('MEDIUM')
  const [treatmentCost, setTreatmentCost] = useState<string>('')
  const [treatmentPlannedDate, setTreatmentPlannedDate] = useState('')
  const [treatmentNotes, setTreatmentNotes] = useState('')

  // Periodontal form state
  const [perioTooth, setPerioTooth] = useState<string>('36')
  const [perioMb, setPerioMb] = useState('2')
  const [perioB, setPerioB] = useState('2')
  const [perioDb, setPerioDb] = useState('2')
  const [perioMl, setPerioMl] = useState('2')
  const [perioL, setPerioL] = useState('2')
  const [perioDl, setPerioDl] = useState('2')
  const [perioGmMb, setPerioGmMb] = useState('0')
  const [perioGmB, setPerioGmB] = useState('0')
  const [perioGmDb, setPerioGmDb] = useState('0')
  const [perioGmMl, setPerioGmMl] = useState('0')
  const [perioGmL, setPerioGmL] = useState('0')
  const [perioGmDl, setPerioGmDl] = useState('0')
  const [perioBop, setPerioBop] = useState(false)
  const [perioMobility, setPerioMobility] = useState('0')
  const [perioFurcation, setPerioFurcation] = useState('0')
  const [perioPlaque, setPerioPlaque] = useState(false)
  const [perioCalculus, setPerioCalculus] = useState(false)
  const [perioNotes, setPerioNotes] = useState('')
  const [perioError, setPerioError] = useState('')

  // Historical comparison state
  const [compareDateIso, setCompareDateIso] = useState<string>('')

  const hasUnsavedDraft = Boolean(conditionNotes.trim() || treatmentNotes.trim() || selectedSurfaces.length > 0)

  const procedureCatalog = useMemo(() => {
    const tariffs = getBillingSnapshot().services || []
    const items: { name: string; code?: string; category?: string; price: number }[] = []
    const seen = new Set<string>()
    for (const s of tariffs) {
      const key = s.name.trim().toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      items.push({ name: s.name, code: (s as any).code, category: s.category, price: effectivePrice(s) })
    }
    for (const t of DENTAL_TREATMENTS) {
      const key = t.name.trim().toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      items.push({ name: t.name, category: t.category, price: t.standardFee })
    }
    return items
  }, [])

  const loadChart = async () => {
    setLoading(true)
    setError('')
    try {
      const data = await fetchPatientOdontogram(effectivePatientId)
      setOdontogram(data)
      if (data.dentitionType) setDentition(data.dentitionType)
    } catch (err: any) {
      setError(err?.message || 'Could not load patient odontogram.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    setSelectedTeeth([])
    setSelectedSurfaces([])
    setConditionNotes('')
    setTreatmentNotes('')
    setNotice('')
    void loadChart()
  }, [effectivePatientId])

  useEffect(() => {
    const match = procedureCatalog.find((p) => p.name === selectedProcedureName)
    if (match) setTreatmentCost(String(match.price))
  }, [selectedProcedureName, procedureCatalog])

  const primaryTooth = selectedTeeth[0] ?? null

  const handleSelectTooth = (toothNum: number, ctrlOrShift: boolean) => {
    setNotice('')
    if (multiSelectMode || ctrlOrShift) {
      setSelectedTeeth((prev) =>
        prev.includes(toothNum) ? prev.filter((n) => n !== toothNum) : [...prev, toothNum],
      )
    } else {
      setSelectedTeeth((prev) => (prev.length === 1 && prev[0] === toothNum ? [] : [toothNum]))
    }
    setSelectedSurfaces([])
  }

  const handleSelectQuadrant = (quadrantTeeth: number[]) => {
    setSelectedTeeth(quadrantTeeth)
    setSelectedSurfaces([])
  }

  const handleSearchToothSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    const num = Number(searchTooth.trim())
    const allPerm = [
      ...PERMANENT_QUADRANTS.upperRight,
      ...PERMANENT_QUADRANTS.upperLeft,
      ...PERMANENT_QUADRANTS.lowerRight,
      ...PERMANENT_QUADRANTS.lowerLeft,
    ]
    const allPrim = [
      ...PRIMARY_QUADRANTS.upperRight,
      ...PRIMARY_QUADRANTS.upperLeft,
      ...PRIMARY_QUADRANTS.lowerRight,
      ...PRIMARY_QUADRANTS.lowerLeft,
    ]
    if (allPerm.includes(num)) {
      if (dentition === 'PRIMARY') setDentition('MIXED')
      setSelectedTeeth([num])
      setSelectedSurfaces([])
    } else if (allPrim.includes(num)) {
      if (dentition === 'PERMANENT') setDentition('MIXED')
      setSelectedTeeth([num])
      setSelectedSurfaces([])
    } else if (searchTooth.trim()) {
      setNotice(`FDI tooth "${searchTooth.trim()}" not found.`)
    }
  }

  const handleDentitionChange = async (next: DentitionType) => {
    setDentition(next)
    if (!canWrite) return
    try {
      const updated = await upsertPatientOdontogram(effectivePatientId, { dentitionType: next }, activeDoctor)
      setOdontogram(updated)
    } catch {
      // Keep UI responsive even if metadata update fails
    }
  }

  const handleToggleSurface = (surf: ToothSurfaceCode) => {
    setSelectedSurfaces((prev) => {
      const withoutWhole = prev.filter((s) => s !== 'WHOLE') as ToothSurfaceCode[]
      return withoutWhole.includes(surf)
        ? withoutWhole.filter((s) => s !== surf)
        : [...withoutWhole, surf]
    })
  }

  const handleUndoDraft = () => {
    setSelectedSurfaces([])
    setConditionNotes('')
    setTreatmentNotes('')
    setNotice('Unsaved draft inputs cleared.')
  }

  const handleAddCondition = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!canWrite || selectedTeeth.length === 0) return
    setSaving(true)
    setError('')
    setNotice('')
    try {
      const surfaces = selectedSurfaces.length > 0 ? selectedSurfaces : ['WHOLE']
      for (const toothNumber of selectedTeeth) {
        await addOdontogramCondition(
          effectivePatientId,
          {
            toothNumber,
            conditionCode,
            surfaces,
            clinicalState,
            notes: conditionNotes.trim() || undefined,
            appointmentId,
          },
          activeDoctor,
        )
      }
      setConditionNotes('')
      setSelectedSurfaces([])
      await loadChart()
      setNotice(
        `Saved condition for ${selectedTeeth.length === 1 ? `Tooth #${selectedTeeth[0]}` : `${selectedTeeth.length} teeth`}.`,
      )
    } catch (err: any) {
      setError(err?.message || 'Failed to save tooth condition.')
    } finally {
      setSaving(false)
    }
  }

  const handleArchiveCondition = async (cond: OdontogramConditionRecord) => {
    if (!canWrite) return
    if (!window.confirm(`Archive "${cond.conditionName}" on Tooth #${cond.toothNumber}? Original diagnosis will remain in history.`)) return
    setSaving(true)
    setError('')
    try {
      await updateOdontogramCondition(effectivePatientId, cond.id, { status: 'ARCHIVED' }, activeDoctor)
      await loadChart()
      setNotice(`Archived condition on Tooth #${cond.toothNumber} (preserved in history).`)
    } catch (err: any) {
      setError(err?.message || 'Failed to archive condition.')
    } finally {
      setSaving(false)
    }
  }

  const handleStartEditCondition = (cond: OdontogramConditionRecord) => {
    setEditingConditionId(cond.id)
    setEditCondSurfaces((cond.surfaces || ['WHOLE']) as ToothSurfaceCode[])
    setEditCondState(cond.clinicalState)
    setEditCondNotes(cond.notes || '')
  }

  const handleSaveEditedCondition = async (cond: OdontogramConditionRecord) => {
    if (!canWrite) return
    setSaving(true)
    setError('')
    setNotice('')
    try {
      const nextSurfaces = editCondSurfaces.length > 0 ? editCondSurfaces : ['WHOLE']
      await updateOdontogramCondition(
        effectivePatientId,
        cond.id,
        {
          surfaces: nextSurfaces,
          clinicalState: editCondState,
          notes: editCondNotes.trim(),
        },
        activeDoctor,
      )
      setEditingConditionId(null)
      await loadChart()
      setNotice(`Updated "${cond.conditionName}" on Tooth #${cond.toothNumber}.`)
    } catch (err: any) {
      setError(err?.message || 'Failed to update condition.')
    } finally {
      setSaving(false)
    }
  }

  const handleCompleteCondition = async (cond: OdontogramConditionRecord) => {
    if (!canWrite) return
    setSaving(true)
    setError('')
    setNotice('')
    try {
      await updateOdontogramCondition(
        effectivePatientId,
        cond.id,
        { clinicalState: 'COMPLETED' },
        activeDoctor,
      )
      await loadChart()
      setNotice(`Marked "${cond.conditionName}" on Tooth #${cond.toothNumber} as Completed.`)
    } catch (err: any) {
      setError(err?.message || 'Failed to complete condition.')
    } finally {
      setSaving(false)
    }
  }

  const handleAddTreatment = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!canWrite || selectedTeeth.length === 0 || !selectedProcedureName.trim()) return
    setSaving(true)
    setError('')
    setNotice('')
    try {
      const match = procedureCatalog.find((p) => p.name === selectedProcedureName)
      const surfaces = selectedSurfaces.length > 0 ? selectedSurfaces : ['WHOLE']
      const costNum = Number(treatmentCost) || match?.price || 0
      for (const toothNumber of selectedTeeth) {
        await addOdontogramTreatment(
          effectivePatientId,
          {
            toothNumber,
            surfaces,
            procedureName: selectedProcedureName,
            procedureCode: match?.code,
            category: match?.category,
            priority: treatmentPriority,
            estimatedCost: costNum,
            plannedDate: treatmentPlannedDate || undefined,
            appointmentId,
            notes: treatmentNotes.trim() || undefined,
          },
          activeDoctor,
        )
      }
      setTreatmentNotes('')
      setShowAddTreatment(false)
      await loadChart()
      setNotice(`Added planned treatment "${selectedProcedureName}" for ${selectedTeeth.map((n) => `#${n}`).join(', ')}.`)
    } catch (err: any) {
      setError(err?.message || 'Failed to add planned treatment.')
    } finally {
      setSaving(false)
    }
  }

  const handleCompleteTreatment = async (trt: OdontogramTreatmentRecord) => {
    if (!canWrite) return
    if (!window.confirm(`Mark "${trt.procedureName}" on Tooth #${trt.toothNumber} as Completed?`)) return
    setSaving(true)
    setError('')
    try {
      await updateOdontogramTreatment(
        effectivePatientId,
        trt.id,
        { treatmentStatus: 'COMPLETED', appointmentId },
        activeDoctor,
      )
      await loadChart()
      setNotice(`Marked "${trt.procedureName}" on Tooth #${trt.toothNumber} as Completed.`)
    } catch (err: any) {
      setError(err?.message || 'Failed to complete treatment.')
    } finally {
      setSaving(false)
    }
  }

  const handleSendToBilling = async (trt: OdontogramTreatmentRecord) => {
    if (!canBill) return
    if (trt.treatmentStatus !== 'COMPLETED') {
      setError('Only completed procedures can be billed.')
      return
    }
    if (trt.invoiceId) {
      setNotice(`This procedure is already billed under invoice ${trt.invoiceId}.`)
      return
    }
    setSaving(true)
    setError('')
    try {
      const inv = await Promise.resolve(
        createItemisedInvoice({
          patientId: patient.id,
          appointmentId: trt.appointmentId || appointmentId || undefined,
          items: [
            {
              id: `odo-${trt.id}`,
              name: `${trt.procedureName} (Tooth #${trt.toothNumber}${trt.surfaces.length ? ` · ${trt.surfaces.join('/')}` : ''})`,
              toothNumber: String(trt.toothNumber),
              qty: 1,
              unitPrice: trt.estimatedCost || 0,
              discount: 0,
              gstRate: 0,
            },
          ],
          notes: `Generated from Odontogram completed procedure on Tooth #${trt.toothNumber}${trt.performedByName || activeDoctor ? ` (${trt.performedByName || activeDoctor})` : ''}.`,
        }),
      )
      const persistedInvoiceId = inv.backendId || inv.id
      if (!persistedInvoiceId) {
        throw new Error('Invoice could not be confirmed before linking to odontogram treatment.')
      }
      await updateOdontogramTreatment(
        effectivePatientId,
        trt.id,
        { invoiceId: persistedInvoiceId },
        activeDoctor,
      )
      await loadChart()
      setNotice(`Invoice ${inv.id} created and linked to Tooth #${trt.toothNumber}.`)
    } catch (err: any) {
      setError(err?.message || 'Could not create invoice for this procedure.')
    } finally {
      setSaving(false)
    }
  }

  const handleSavePerio = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!canWrite) return
    setPerioError('')
    setError('')
    setNotice('')
    try {
      const parsedTooth = parsePeriodontalNumber(perioTooth, 'FDI Tooth Number', 11, 85, { integerOnly: true })
      if (!ALL_VALID_FDI_TEETH.has(parsedTooth)) {
        throw new Error(`Invalid FDI tooth number: ${parsedTooth}.`)
      }
      const pdInputs: Record<string, string> = {
        mb: perioMb,
        b: perioB,
        db: perioDb,
        ml: perioMl,
        l: perioL,
        dl: perioDl,
      }
      const gmInputs: Record<string, string> = {
        mb: perioGmMb,
        b: perioGmB,
        db: perioGmDb,
        ml: perioGmMl,
        l: perioGmL,
        dl: perioGmDl,
      }
      const pocketDepths: Record<string, number> = {}
      const gingivalMargins: Record<string, number> = {}
      const cal: Record<string, number> = {}

      for (const site of PERIODONTAL_SITES) {
        const pdVal = parsePeriodontalNumber(
          pdInputs[site],
          `Pocket Depth (${site.toUpperCase()})`,
          PERIODONTAL_RANGES.pocketDepth.min,
          PERIODONTAL_RANGES.pocketDepth.max,
        )
        const gmVal = parsePeriodontalNumber(
          gmInputs[site],
          `Gingival Margin (${site.toUpperCase()})`,
          PERIODONTAL_RANGES.gingivalMargin.min,
          PERIODONTAL_RANGES.gingivalMargin.max,
        )
        pocketDepths[site] = pdVal
        gingivalMargins[site] = gmVal
        cal[site] = Math.min(20, Math.max(0, Number((pdVal - gmVal).toFixed(2))))
      }

      const mobility = parsePeriodontalNumber(
        perioMobility,
        'Mobility Grade',
        PERIODONTAL_RANGES.mobility.min,
        PERIODONTAL_RANGES.mobility.max,
        { integerOnly: true },
      )
      const furcation = parsePeriodontalNumber(
        perioFurcation,
        'Furcation Grade',
        PERIODONTAL_RANGES.furcation.min,
        PERIODONTAL_RANGES.furcation.max,
        { integerOnly: true },
      )

      setSaving(true)
      await savePeriodontalEntry(
        effectivePatientId,
        {
          toothNumber: parsedTooth,
          pocketDepths,
          gingivalMargins,
          cal,
          bleedingOnProbing: perioBop,
          mobility,
          furcation,
          plaque: perioPlaque,
          calculus: perioCalculus,
          notes: perioNotes.trim() || undefined,
        },
        activeDoctor,
      )
      setPerioNotes('')
      await loadChart()
      setNotice(`Saved periodontal measurements for Tooth #${parsedTooth}.`)
    } catch (err: any) {
      const msg = err?.message || 'Failed to save periodontal entry.'
      setPerioError(msg)
      setError(msg)
    } finally {
      setSaving(false)
    }
  }

  const filteredConditionsByTooth = useMemo(() => {
    const map = new Map<number, OdontogramConditionRecord[]>()
    for (const c of odontogram?.conditions || []) {
      if (stateFilter !== 'ALL' && c.clinicalState !== stateFilter) continue
      const list = map.get(c.toothNumber) || []
      list.push(c)
      map.set(c.toothNumber, list)
    }
    return map
  }, [odontogram, stateFilter])

  const treatmentsByTooth = useMemo(() => {
    const map = new Map<number, OdontogramTreatmentRecord[]>()
    for (const t of odontogram?.treatments || []) {
      const list = map.get(t.toothNumber) || []
      list.push(t)
      map.set(t.toothNumber, list)
    }
    return map
  }, [odontogram])

  const primaryToothConditions = primaryTooth
    ? (odontogram?.conditions || []).filter((c) => c.toothNumber === primaryTooth && c.status !== 'ARCHIVED')
    : []
  const primaryToothTreatments = primaryTooth
    ? (odontogram?.treatments || []).filter((t) => t.toothNumber === primaryTooth)
    : []
  const primaryToothHistories = primaryTooth
    ? (odontogram?.histories || []).filter((h) => h.toothNumber === primaryTooth)
    : []

  const comparison = useMemo(() => {
    if (!odontogram || !compareDateIso) return null
    return compareOdontogramByDate(odontogram, compareDateIso)
  }, [odontogram, compareDateIso])

  const historyDateOptions = useMemo(() => {
    const dates = Array.from(
      new Set((odontogram?.histories || []).map((h) => h.changedAt.slice(0, 16))),
    )
    return dates
  }, [odontogram])

  if (loading && !odontogram) {
    return (
      <div className="odo-workspace" data-testid="odontogram-loading">
        <div style={{ padding: '40px', textAlign: 'center', color: '#64748b' }}>
          Loading patient dental chart (odontogram)…
        </div>
      </div>
    )
  }

  return (
    <div className="odo-workspace" data-testid="odontogram-workspace">
      {/* A. Header */}
      <div className="odo-header">
        <div>
          <h3 className="odo-header-title">
            <Stethoscope size={20} style={{ color: '#0b8185' }} />
            <span>Dental Chart / Odontogram</span>
          </h3>
          <div className="odo-header-meta">
            <span><strong>Patient:</strong> {patient.firstName} {patient.lastName} ({patient.id})</span>
            <span><strong>Age:</strong> {patient.age || '—'}</span>
            <span><strong>Created:</strong> {odontogram?.createdAt ? new Date(odontogram.createdAt).toLocaleDateString() : 'New chart'}</span>
            <span><strong>Last Updated:</strong> {odontogram?.updatedAt ? new Date(odontogram.updatedAt).toLocaleString() : '—'}</span>
            <span><strong>Last Examined:</strong> {odontogram?.lastExaminedAt ? new Date(odontogram.lastExaminedAt).toLocaleDateString() : 'Not examined'}</span>
            <span><strong>Dentist:</strong> {odontogram?.treatingDoctorName || activeDoctor}</span>
          </div>
        </div>

        <div className="odo-header-actions">
          <span className={`odo-save-pill${hasUnsavedDraft ? ' odo-save-pill--dirty' : ''}`}>
            {saving ? 'Saving…' : hasUnsavedDraft ? 'Unsaved draft' : 'Saved'}
          </span>
          {hasUnsavedDraft && (
            <button type="button" onClick={handleUndoDraft} className="pat-btn pat-btn-secondary" style={{ padding: '5px 9px', fontSize: '12px' }}>
              <RotateCcw size={13} /> Undo Draft
            </button>
          )}
          <button
            type="button"
            onClick={() => odontogram && exportOdontogramPdf(odontogram, patient, CLINIC_CONFIG.clinicName)}
            className="pat-btn pat-btn-secondary"
            style={{ padding: '5px 10px', fontSize: '12px', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
          >
            <FileDown size={13} /> Export PDF
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="pat-btn pat-btn-secondary"
            style={{ padding: '5px 10px', fontSize: '12px', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
          >
            <Printer size={13} /> Print
          </button>
          <button
            type="button"
            onClick={loadChart}
            className="pat-btn pat-btn-secondary"
            style={{ padding: '5px 10px', fontSize: '12px', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
          >
            <RefreshCw size={13} /> Refresh
          </button>
        </div>
      </div>

      {error && (
        <div role="alert" style={{ padding: '10px 12px', borderRadius: '8px', background: '#fee2e2', color: '#991b1b', fontSize: '13px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
            <AlertTriangle size={15} /> {error}
          </span>
          <button type="button" onClick={loadChart} className="pat-btn pat-btn-secondary" style={{ padding: '3px 8px', fontSize: '11.5px' }}>Retry</button>
        </div>
      )}
      {notice && (
        <div style={{ padding: '8px 12px', borderRadius: '8px', background: '#dcfce7', color: '#166534', fontSize: '12.5px', display: 'flex', alignItems: 'center', gap: '6px' }}>
          <CheckCircle2 size={14} /> {notice}
        </div>
      )}
      {!canWrite && (
        <div style={{ padding: '8px 12px', borderRadius: '8px', background: '#f1f5f9', color: '#475569', fontSize: '12.5px' }}>
          Read-only view for your role. A verified dentist can record or update odontogram findings.
        </div>
      )}

      {/* B. Sub-Navigation */}
      <div className="odo-subnav" role="tablist" aria-label="Odontogram Sections">
        <button type="button" role="tab" aria-selected={subView === 'odontogram'} onClick={() => setSubView('odontogram')} className={`odo-subnav-btn${subView === 'odontogram' ? ' odo-subnav-btn--active' : ''}`}>
          <Stethoscope size={14} /> Odontogram
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={subView === 'periodontal'}
          onClick={() => {
            if (primaryTooth) setPerioTooth(String(primaryTooth))
            setSubView('periodontal')
          }}
          className={`odo-subnav-btn${subView === 'periodontal' ? ' odo-subnav-btn--active' : ''}`}
          data-testid="odo-tab-periodontal"
        >
          <Activity size={14} /> Periodontal Chart ({odontogram?.periodontal.length || 0})
        </button>
        <button type="button" role="tab" aria-selected={subView === 'treatment-plan'} onClick={() => setSubView('treatment-plan')} className={`odo-subnav-btn${subView === 'treatment-plan' ? ' odo-subnav-btn--active' : ''}`}>
          <ClipboardList size={14} /> Treatment Plan ({odontogram?.treatments.length || 0})
        </button>
        <button type="button" role="tab" aria-selected={subView === 'history'} onClick={() => setSubView('history')} className={`odo-subnav-btn${subView === 'history' ? ' odo-subnav-btn--active' : ''}`}>
          <History size={14} /> Dental History ({odontogram?.histories.length || 0})
        </button>
      </div>

      {/* C. Toolbar (visible on Odontogram view) */}
      {subView === 'odontogram' && (
        <div className="odo-toolbar">
          <div className="odo-toolbar-group" role="group" aria-label="Dentition Mode">
            {(['PERMANENT', 'PRIMARY', 'MIXED'] as DentitionType[]).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => handleDentitionChange(mode)}
                className={`odo-seg-btn${dentition === mode ? ' odo-seg-btn--active' : ''}`}
                data-testid={`odo-dentition-${mode.toLowerCase()}`}
              >
                {mode === 'PERMANENT' ? 'Permanent (32)' : mode === 'PRIMARY' ? 'Primary (20)' : 'Mixed'}
              </button>
            ))}
          </div>

          <div className="odo-toolbar-group" role="group" aria-label="Clinical State Filter">
            {(
              [
                { id: 'ALL', label: 'All Conditions' },
                { id: 'EXISTING', label: 'Existing' },
                { id: 'PLANNED', label: 'Planned' },
                { id: 'COMPLETED', label: 'Completed' },
              ] as { id: ConditionFilterKey; label: string }[]
            ).map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setStateFilter(f.id)}
                className={`odo-seg-btn${stateFilter === f.id ? ' odo-seg-btn--active' : ''}`}
              >
                {f.label}
              </button>
            ))}
          </div>

          <div className="odo-toolbar-group">
            <form onSubmit={handleSearchToothSubmit} style={{ display: 'inline-flex', gap: '4px' }}>
              <input
                className="odo-search-input"
                placeholder="FDI # (e.g. 36)"
                value={searchTooth}
                onChange={(e) => setSearchTooth(e.target.value)}
                aria-label="Search Tooth by FDI number"
              />
              <button type="submit" className="odo-seg-btn" title="Find Tooth">
                <Search size={13} />
              </button>
            </form>
            <button
              type="button"
              onClick={() => setMultiSelectMode((v) => !v)}
              className={`odo-seg-btn${multiSelectMode ? ' odo-seg-btn--active' : ''}`}
              data-testid="odo-multiselect-toggle"
            >
              Multi-Select
            </button>
            {selectedTeeth.length > 0 && (
              <button type="button" onClick={() => { setSelectedTeeth([]); setSelectedSurfaces([]) }} className="odo-seg-btn">
                Clear ({selectedTeeth.length})
              </button>
            )}
            <button
              type="button"
              onClick={() => { setStateFilter('ALL'); setSelectedTeeth([]); setSelectedSurfaces([]); setSearchTooth('') }}
              className="odo-seg-btn"
            >
              Reset View
            </button>
          </div>
        </div>
      )}

      {/* VIEW 1: INTERACTIVE ODONTOGRAM */}
      {subView === 'odontogram' && (
        <div className="odo-main-grid">
          <div className="odo-chart-card">
            {odontogram?.isEmpty && (
              <div className="odo-empty-banner" data-testid="odo-empty-banner">
                <Stethoscope size={15} className="odo-empty-banner-icon" />
                <span>
                  First-time dental chart for <strong>{patient.firstName} {patient.lastName}</strong> — click any tooth below to chart findings, surfaces, or planned procedures.
                </span>
              </div>
            )}

            {/* PERMANENT UPPER ARCH */}
            {(dentition === 'PERMANENT' || dentition === 'MIXED') && (
              <div className="odo-arch-section">
                <div className="odo-arch-header">
                  <button
                    type="button"
                    className="odo-quad-pill"
                    onClick={() => handleSelectQuadrant(PERMANENT_QUADRANTS.upperRight)}
                    title="Select all teeth in Q1 (Upper Right)"
                  >
                    <span className="odo-quad-code">Q1</span>
                    <span>Upper Right (18–11)</span>
                  </button>
                  <button
                    type="button"
                    className="odo-quad-pill"
                    onClick={() => handleSelectQuadrant(PERMANENT_QUADRANTS.upperLeft)}
                    title="Select all teeth in Q2 (Upper Left)"
                  >
                    <span className="odo-quad-code">Q2</span>
                    <span>Upper Left (21–28)</span>
                  </button>
                </div>
                <div className="odo-arch-row" data-testid="odo-arch-upper-permanent">
                  <div className="odo-quadrant">
                    {PERMANENT_QUADRANTS.upperRight.map((num) => (
                      <InteractiveToothSvg
                        key={num}
                        toothNumber={num}
                        isUpper
                        isSelected={selectedTeeth.includes(num)}
                        conditions={filteredConditionsByTooth.get(num) || []}
                        treatments={treatmentsByTooth.get(num) || []}
                        onSelect={handleSelectTooth}
                      />
                    ))}
                  </div>
                  <div className="odo-midline" aria-hidden="true" />
                  <div className="odo-quadrant">
                    {PERMANENT_QUADRANTS.upperLeft.map((num) => (
                      <InteractiveToothSvg
                        key={num}
                        toothNumber={num}
                        isUpper
                        isSelected={selectedTeeth.includes(num)}
                        conditions={filteredConditionsByTooth.get(num) || []}
                        treatments={treatmentsByTooth.get(num) || []}
                        onSelect={handleSelectTooth}
                      />
                    ))}
                  </div>
                </div>
              </div>
            )}

            {/* PRIMARY UPPER ARCH */}
            {(dentition === 'PRIMARY' || dentition === 'MIXED') && (
              <div className="odo-arch-section">
                <div className="odo-arch-header">
                  <button
                    type="button"
                    className="odo-quad-pill"
                    onClick={() => handleSelectQuadrant(PRIMARY_QUADRANTS.upperRight)}
                  >
                    <span className="odo-quad-code">Q5</span>
                    <span>Primary Upper Right (55–51)</span>
                  </button>
                  <button
                    type="button"
                    className="odo-quad-pill"
                    onClick={() => handleSelectQuadrant(PRIMARY_QUADRANTS.upperLeft)}
                  >
                    <span className="odo-quad-code">Q6</span>
                    <span>Primary Upper Left (61–65)</span>
                  </button>
                </div>
                <div className="odo-arch-row odo-arch-row--primary" data-testid="odo-arch-upper-primary">
                  <div className="odo-quadrant odo-quadrant--primary">
                    {PRIMARY_QUADRANTS.upperRight.map((num) => (
                      <InteractiveToothSvg
                        key={num}
                        toothNumber={num}
                        isUpper
                        isPrimary
                        isSelected={selectedTeeth.includes(num)}
                        conditions={filteredConditionsByTooth.get(num) || []}
                        treatments={treatmentsByTooth.get(num) || []}
                        onSelect={handleSelectTooth}
                      />
                    ))}
                  </div>
                  <div className="odo-midline" aria-hidden="true" />
                  <div className="odo-quadrant odo-quadrant--primary">
                    {PRIMARY_QUADRANTS.upperLeft.map((num) => (
                      <InteractiveToothSvg
                        key={num}
                        toothNumber={num}
                        isUpper
                        isPrimary
                        isSelected={selectedTeeth.includes(num)}
                        conditions={filteredConditionsByTooth.get(num) || []}
                        treatments={treatmentsByTooth.get(num) || []}
                        onSelect={handleSelectTooth}
                      />
                    ))}
                  </div>
                </div>
              </div>
            )}

            <div className="odo-occlusal-plane" aria-hidden="true">
              <span className="odo-plane-side">Right (R)</span>
              <span className="odo-plane-line" />
              <span className="odo-plane-center">Occlusal Midline</span>
              <span className="odo-plane-line" />
              <span className="odo-plane-side">Left (L)</span>
            </div>

            {/* PRIMARY LOWER ARCH */}
            {(dentition === 'PRIMARY' || dentition === 'MIXED') && (
              <div className="odo-arch-section">
                <div className="odo-arch-row odo-arch-row--primary" data-testid="odo-arch-lower-primary">
                  <div className="odo-quadrant odo-quadrant--primary">
                    {PRIMARY_QUADRANTS.lowerRight.map((num) => (
                      <InteractiveToothSvg
                        key={num}
                        toothNumber={num}
                        isUpper={false}
                        isPrimary
                        isSelected={selectedTeeth.includes(num)}
                        conditions={filteredConditionsByTooth.get(num) || []}
                        treatments={treatmentsByTooth.get(num) || []}
                        onSelect={handleSelectTooth}
                      />
                    ))}
                  </div>
                  <div className="odo-midline" aria-hidden="true" />
                  <div className="odo-quadrant odo-quadrant--primary">
                    {PRIMARY_QUADRANTS.lowerLeft.map((num) => (
                      <InteractiveToothSvg
                        key={num}
                        toothNumber={num}
                        isUpper={false}
                        isPrimary
                        isSelected={selectedTeeth.includes(num)}
                        conditions={filteredConditionsByTooth.get(num) || []}
                        treatments={treatmentsByTooth.get(num) || []}
                        onSelect={handleSelectTooth}
                      />
                    ))}
                  </div>
                </div>
                <div className="odo-arch-header">
                  <button
                    type="button"
                    className="odo-quad-pill"
                    onClick={() => handleSelectQuadrant(PRIMARY_QUADRANTS.lowerRight)}
                  >
                    <span className="odo-quad-code">Q8</span>
                    <span>Primary Lower Right (85–81)</span>
                  </button>
                  <button
                    type="button"
                    className="odo-quad-pill"
                    onClick={() => handleSelectQuadrant(PRIMARY_QUADRANTS.lowerLeft)}
                  >
                    <span className="odo-quad-code">Q7</span>
                    <span>Primary Lower Left (71–75)</span>
                  </button>
                </div>
              </div>
            )}

            {/* PERMANENT LOWER ARCH */}
            {(dentition === 'PERMANENT' || dentition === 'MIXED') && (
              <div className="odo-arch-section">
                <div className="odo-arch-row" data-testid="odo-arch-lower-permanent">
                  <div className="odo-quadrant">
                    {PERMANENT_QUADRANTS.lowerRight.map((num) => (
                      <InteractiveToothSvg
                        key={num}
                        toothNumber={num}
                        isUpper={false}
                        isSelected={selectedTeeth.includes(num)}
                        conditions={filteredConditionsByTooth.get(num) || []}
                        treatments={treatmentsByTooth.get(num) || []}
                        onSelect={handleSelectTooth}
                      />
                    ))}
                  </div>
                  <div className="odo-midline" aria-hidden="true" />
                  <div className="odo-quadrant">
                    {PERMANENT_QUADRANTS.lowerLeft.map((num) => (
                      <InteractiveToothSvg
                        key={num}
                        toothNumber={num}
                        isUpper={false}
                        isSelected={selectedTeeth.includes(num)}
                        conditions={filteredConditionsByTooth.get(num) || []}
                        treatments={treatmentsByTooth.get(num) || []}
                        onSelect={handleSelectTooth}
                      />
                    ))}
                  </div>
                </div>
                <div className="odo-arch-header">
                  <button
                    type="button"
                    className="odo-quad-pill"
                    onClick={() => handleSelectQuadrant(PERMANENT_QUADRANTS.lowerRight)}
                    title="Select all teeth in Q4 (Lower Right)"
                  >
                    <span className="odo-quad-code">Q4</span>
                    <span>Lower Right (48–41)</span>
                  </button>
                  <button
                    type="button"
                    className="odo-quad-pill"
                    onClick={() => handleSelectQuadrant(PERMANENT_QUADRANTS.lowerLeft)}
                    title="Select all teeth in Q3 (Lower Left)"
                  >
                    <span className="odo-quad-code">Q3</span>
                    <span>Lower Left (31–38)</span>
                  </button>
                </div>
              </div>
            )}

            {/* Condition Colour Legend */}
            <div className="odo-legend" aria-label="Dental condition legend">
              {[
                { label: 'Healthy', color: '#16a34a' },
                { label: 'Caries', color: '#dc2626' },
                { label: 'Restoration', color: '#2563eb' },
                { label: 'Root Canal', color: '#7c3aed' },
                { label: 'Crown / Bridge', color: '#d97706' },
                { label: 'Missing / Extracted', color: '#64748b' },
                { label: 'Implant', color: '#0d9488' },
                { label: 'Planned Treatment', color: '#f59e0b' },
              ].map((l) => (
                <span key={l.label} className="odo-legend-item">
                  <span className="odo-legend-dot" style={{ background: l.color }} />
                  {l.label}
                </span>
              ))}
            </div>
          </div>

          {/* E. Tooth Details Side Panel */}
          <aside className="odo-detail-panel" data-testid="odo-detail-panel">
            {selectedTeeth.length === 0 ? (
              <div className="odo-empty-state odo-detail-empty">
                <div className="odo-detail-empty-icon">
                  <Stethoscope size={22} />
                </div>
                <strong>Select a Tooth to Inspect</strong>
                <p>
                  Click any tooth on the dental chart to record surface conditions, add planned treatments, or inspect clinical history. Hold <kbd>Ctrl</kbd> or toggle <strong>Multi-Select</strong> for batch charting.
                </p>
              </div>
            ) : (
              <>
                <div className="odo-selected-header">
                  {selectedTeeth.length === 1 && primaryTooth ? (
                    <>
                      <span className="odo-selected-badge">#{primaryTooth}</span>
                      <div className="odo-selected-meta">
                        <div className="odo-selected-title">{getFdiToothName(primaryTooth)}</div>
                        <div className="odo-selected-sub">
                          <span className="odo-type-tag">{getFdiToothType(primaryTooth)}</span>
                          <span>FDI Notation</span>
                        </div>
                      </div>
                    </>
                  ) : (
                    <div className="odo-selected-meta">
                      <div className="odo-selected-title">{selectedTeeth.length} Teeth Selected</div>
                      <div className="odo-selected-sub">{selectedTeeth.map((n) => `#${n}`).join(', ')}</div>
                    </div>
                  )}
                </div>

                {/* Surface Selector */}
                {primaryTooth && (
                  <div className="odo-panel-section">
                    <h4>Affected Surfaces</h4>
                    <SurfaceSelector
                      toothNumber={primaryTooth}
                      selectedSurfaces={selectedSurfaces}
                      onToggleSurface={handleToggleSurface}
                      onSelectWholeTooth={() => setSelectedSurfaces(['WHOLE'])}
                      disabled={!canWrite}
                    />
                  </div>
                )}

                {/* Add Condition Form */}
                {canWrite && (
                  <form className="odo-panel-section" onSubmit={handleAddCondition}>
                    <h4>Add Condition / Clinical Finding</h4>
                    <select
                      className="pat-form-select"
                      value={conditionCode}
                      onChange={(e) => setConditionCode(e.target.value)}
                      data-testid="odo-condition-select"
                    >
                      {DENTAL_CONDITION_CATALOG.map((c) => (
                        <option key={c.code} value={c.code}>
                          {c.name} ({c.category})
                        </option>
                      ))}
                    </select>

                    <div style={{ display: 'flex', gap: '6px' }}>
                      {(['EXISTING', 'PLANNED', 'COMPLETED'] as ClinicalState[]).map((st) => (
                        <button
                          key={st}
                          type="button"
                          onClick={() => setClinicalState(st)}
                          className={`odo-seg-btn${clinicalState === st ? ' odo-seg-btn--active' : ''}`}
                          style={{ flex: 1 }}
                        >
                          {st === 'EXISTING' ? 'Existing' : st === 'PLANNED' ? 'Planned' : 'Completed'}
                        </button>
                      ))}
                    </div>

                    <textarea
                      className="pat-form-textarea"
                      rows={2}
                      placeholder="Clinical diagnosis notes..."
                      value={conditionNotes}
                      onChange={(e) => setConditionNotes(e.target.value)}
                    />

                    <div style={{ display: 'flex', gap: '8px' }}>
                      <button type="submit" disabled={saving} className="pat-btn pat-btn-primary" style={{ flex: 1 }} data-testid="odo-save-condition-btn">
                        <Plus size={14} /> Add Condition
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowAddTreatment((v) => !v)}
                        className="pat-btn pat-btn-secondary"
                        data-testid="odo-toggle-treatment-btn"
                      >
                        Add Treatment
                      </button>
                    </div>
                  </form>
                )}

                {/* Add Treatment Form */}
                {canWrite && showAddTreatment && (
                  <form className="odo-panel-section" onSubmit={handleAddTreatment} data-testid="odo-add-treatment-form">
                    <h4>Plan Treatment Procedure</h4>
                    <select
                      className="pat-form-select"
                      value={selectedProcedureName}
                      onChange={(e) => setSelectedProcedureName(e.target.value)}
                      data-testid="odo-procedure-select"
                    >
                      {procedureCatalog.map((p) => (
                        <option key={p.name} value={p.name}>
                          {p.name} (₹{p.price})
                        </option>
                      ))}
                    </select>

                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                      <input
                        type="number"
                        min="0"
                        className="pat-form-input"
                        placeholder="Est. Cost (₹)"
                        value={treatmentCost}
                        onChange={(e) => setTreatmentCost(e.target.value)}
                      />
                      <select
                        className="pat-form-select"
                        value={treatmentPriority}
                        onChange={(e) => setTreatmentPriority(e.target.value as any)}
                      >
                        <option value="LOW">Low Priority</option>
                        <option value="MEDIUM">Medium Priority</option>
                        <option value="HIGH">High Priority</option>
                        <option value="URGENT">Urgent</option>
                      </select>
                    </div>

                    <input
                      type="date"
                      className="pat-form-input"
                      value={treatmentPlannedDate}
                      onChange={(e) => setTreatmentPlannedDate(e.target.value)}
                    />

                    <textarea
                      className="pat-form-textarea"
                      rows={2}
                      placeholder="Treatment notes..."
                      value={treatmentNotes}
                      onChange={(e) => setTreatmentNotes(e.target.value)}
                    />

                    <button type="submit" disabled={saving} className="pat-btn pat-btn-primary" data-testid="odo-save-treatment-btn">
                      Save Planned Treatment
                    </button>
                  </form>
                )}

                {/* Recorded Conditions on Selected Tooth */}
                {primaryTooth && (
                  <div className="odo-panel-section">
                    <h4>Recorded Conditions ({primaryToothConditions.length})</h4>
                    {primaryToothConditions.length === 0 ? (
                      <div style={{ fontSize: '12px', color: 'var(--odo-text-muted)' }}>No conditions recorded for Tooth #{primaryTooth}.</div>
                    ) : (
                      primaryToothConditions.map((c) => {
                        const isEditing = editingConditionId === c.id
                        const availSurfs = getSurfacesForTooth(c.toothNumber)
                        return (
                          <div key={c.id} className="odo-item-card" data-testid={`odo-condition-card-${c.id}`}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px' }}>
                              <strong style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', color: 'var(--odo-text-strong)' }}>
                                <span className="odo-legend-dot" style={{ background: c.colorHex || '#dc2626' }} />
                                {c.conditionName}
                              </strong>
                              <span className="odo-badge" style={{ background: 'var(--odo-surface-raised)', color: 'var(--odo-text)', border: '1px solid var(--odo-line)' }}>
                                {c.clinicalState}
                              </span>
                            </div>
                            <div style={{ color: 'var(--odo-text-muted)', fontSize: '11.5px' }}>
                              Surfaces: <strong>{c.surfaces.join(', ')}</strong> · {new Date(c.diagnosedAt).toLocaleDateString()}
                            </div>
                            {c.notes && <div style={{ color: 'var(--odo-text)' }}>{c.notes}</div>}
                            {isEditing ? (
                              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', marginTop: '6px', paddingTop: '6px', borderTop: '1px solid var(--odo-line)' }}>
                                <div style={{ display: 'flex', gap: '4px', flexWrap: 'wrap' }}>
                                  {availSurfs.map((s) => {
                                    const active = editCondSurfaces.includes(s.code)
                                    return (
                                      <button
                                        key={s.code}
                                        type="button"
                                        onClick={() =>
                                          setEditCondSurfaces((prev) => {
                                            const base = prev.filter((x) => x !== 'WHOLE') as ToothSurfaceCode[]
                                            return base.includes(s.code)
                                              ? base.filter((x) => x !== s.code)
                                              : [...base, s.code]
                                          })
                                        }
                                        className={`odo-surf-pill${active ? ' odo-surf-pill--active' : ''}`}
                                      >
                                        {s.code}
                                      </button>
                                    )
                                  })}
                                  <button
                                    type="button"
                                    onClick={() => setEditCondSurfaces(['WHOLE'])}
                                    className={`odo-surf-pill${editCondSurfaces.includes('WHOLE') ? ' odo-surf-pill--active' : ''}`}
                                  >
                                    WHOLE
                                  </button>
                                </div>
                                <select
                                  className="pat-form-select"
                                  value={editCondState}
                                  onChange={(e) => setEditCondState(e.target.value as ClinicalState)}
                                  aria-label="Edit condition state"
                                >
                                  <option value="EXISTING">Existing</option>
                                  <option value="PLANNED">Planned</option>
                                  <option value="COMPLETED">Completed</option>
                                </select>
                                <input
                                  type="text"
                                  className="pat-form-input"
                                  value={editCondNotes}
                                  onChange={(e) => setEditCondNotes(e.target.value)}
                                  placeholder="Update clinical notes..."
                                />
                                <div style={{ display: 'flex', gap: '6px', justifyContent: 'flex-end' }}>
                                  <button
                                    type="button"
                                    onClick={() => setEditingConditionId(null)}
                                    className="pat-btn pat-btn-secondary"
                                    style={{ padding: '3px 8px', fontSize: '11px' }}
                                  >
                                    Cancel
                                  </button>
                                  <button
                                    type="button"
                                    disabled={saving}
                                    onClick={() => handleSaveEditedCondition(c)}
                                    data-testid={`odo-save-edit-condition-${c.id}`}
                                    className="pat-btn pat-btn-primary"
                                    style={{ padding: '3px 8px', fontSize: '11px' }}
                                  >
                                    Save Changes
                                  </button>
                                </div>
                              </div>
                            ) : (
                              canWrite && (
                                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', flexWrap: 'wrap' }}>
                                  {c.clinicalState !== 'COMPLETED' && (
                                    <button
                                      type="button"
                                      disabled={saving}
                                      onClick={() => handleCompleteCondition(c)}
                                      data-testid={`odo-complete-condition-${c.id}`}
                                      style={{ background: 'none', border: 'none', color: '#059669', fontSize: '11px', fontWeight: 600, cursor: 'pointer' }}
                                    >
                                      Mark Completed
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    disabled={saving}
                                    onClick={() => handleStartEditCondition(c)}
                                    data-testid={`odo-edit-condition-${c.id}`}
                                    style={{ background: 'none', border: 'none', color: '#0b8185', fontSize: '11px', fontWeight: 600, cursor: 'pointer' }}
                                  >
                                    Edit
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleArchiveCondition(c)}
                                    style={{ background: 'none', border: 'none', color: 'var(--odo-text-muted)', fontSize: '11px', cursor: 'pointer' }}
                                  >
                                    Archive
                                  </button>
                                </div>
                              )
                            )}
                          </div>
                        )
                      })
                    )}
                  </div>
                )}

                {primaryTooth && (
                  <div className="odo-panel-section">
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                      <h4 style={{ margin: 0 }}>Periodontal Status</h4>
                      <button
                        type="button"
                        className="pat-btn pat-btn-secondary"
                        style={{ padding: '4px 8px', fontSize: '11.5px' }}
                        onClick={() => {
                          setPerioTooth(String(primaryTooth))
                          setSubView('periodontal')
                        }}
                      >
                        <Activity size={12} /> Chart Periodontal ({(odontogram?.periodontal || []).filter((p) => p.toothNumber === primaryTooth).length})
                      </button>
                    </div>
                  </div>
                )}

                {/* Tooth-wise History Timeline */}
                {primaryTooth && (
                  <div className="odo-panel-section">
                    <h4>Tooth #{primaryTooth} History</h4>
                    {primaryToothHistories.length === 0 ? (
                      <div style={{ fontSize: '12px', color: 'var(--odo-text-muted)' }}>No historical events yet.</div>
                    ) : (
                      primaryToothHistories.slice(0, 8).map((h) => (
                        <div key={h.id} style={{ fontSize: '11.5px', borderLeft: '2px solid var(--odo-line-strong)', paddingLeft: '8px', color: 'var(--odo-text)' }}>
                          <div>
                            <strong>{h.action.replace(/_/g, ' ')}</strong> · {new Date(h.changedAt).toLocaleDateString()}
                          </div>
                          <div style={{ color: 'var(--odo-text-muted)' }}>
                            By {h.changedByName || 'Dentist'}{h.surfaces.length ? ` · Surfaces: ${h.surfaces.join('/')}` : ''}
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </>
            )}
          </aside>
        </div>
      )}

      {/* VIEW 2: PERIODONTAL CHARTING */}
      {subView === 'periodontal' && (
        <div className="odo-main-grid" data-testid="odo-periodontal-view">
          <div className="odo-panel-section">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
              <h4 style={{ margin: 0 }}>6-Site Periodontal Probing &amp; Gingival Margin Chart</h4>
              <span style={{ fontSize: '11.5px', color: 'var(--odo-text-muted)' }}>
                Pocket Depth: {PERIODONTAL_RANGES.pocketDepth.min}–{PERIODONTAL_RANGES.pocketDepth.max} mm · Gingival Margin: {PERIODONTAL_RANGES.gingivalMargin.min} to {PERIODONTAL_RANGES.gingivalMargin.max} mm
              </span>
            </div>

            {perioError && (
              <div
                role="alert"
                data-testid="perio-validation-error"
                style={{
                  padding: '10px 12px',
                  borderRadius: '8px',
                  background: '#fef2f2',
                  border: '1px solid #fca5a5',
                  color: '#b91c1c',
                  fontSize: '12.5px',
                  fontWeight: 600,
                }}
              >
                {perioError}
              </div>
            )}

            <form noValidate onSubmit={handleSavePerio} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '10px' }}>
                <div>
                  <label htmlFor="perio-tooth-select" style={{ display: 'block', fontSize: '12px', fontWeight: 600, marginBottom: '4px' }}>
                    FDI Tooth #
                  </label>
                  <select
                    id="perio-tooth-select"
                    data-testid="perio-tooth-select"
                    className="pat-form-select"
                    value={perioTooth}
                    disabled={!canWrite}
                    onChange={(e) => setPerioTooth(e.target.value)}
                  >
                    {[
                      ...PERMANENT_QUADRANTS.upperRight,
                      ...PERMANENT_QUADRANTS.upperLeft,
                      ...PERMANENT_QUADRANTS.lowerRight,
                      ...PERMANENT_QUADRANTS.lowerLeft,
                      ...PRIMARY_QUADRANTS.upperRight,
                      ...PRIMARY_QUADRANTS.upperLeft,
                      ...PRIMARY_QUADRANTS.lowerRight,
                      ...PRIMARY_QUADRANTS.lowerLeft,
                    ].map((num) => (
                      <option key={num} value={String(num)}>
                        #{num} — {getFdiToothName(num)}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="perio-mobility" style={{ display: 'block', fontSize: '12px', fontWeight: 600, marginBottom: '4px' }}>
                    Mobility Grade (0–3)
                  </label>
                  <input
                    id="perio-mobility"
                    data-testid="perio-mobility"
                    type="text"
                    inputMode="numeric"
                    disabled={!canWrite}
                    className="pat-form-input"
                    value={perioMobility}
                    onChange={(e) => setPerioMobility(e.target.value)}
                  />
                </div>

                <div>
                  <label htmlFor="perio-furcation" style={{ display: 'block', fontSize: '12px', fontWeight: 600, marginBottom: '4px' }}>
                    Furcation Grade (0–3)
                  </label>
                  <input
                    id="perio-furcation"
                    data-testid="perio-furcation"
                    type="text"
                    inputMode="numeric"
                    disabled={!canWrite}
                    className="pat-form-input"
                    value={perioFurcation}
                    onChange={(e) => setPerioFurcation(e.target.value)}
                  />
                </div>
              </div>

              <div>
                <div style={{ fontSize: '12.5px', fontWeight: 700, marginBottom: '6px' }}>
                  Pocket Depths (mm, 0–20)
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(70px, 100%), 1fr))', gap: '8px' }}>
                  {[
                    { key: 'mb', label: 'MB', val: perioMb, set: setPerioMb },
                    { key: 'b', label: 'B', val: perioB, set: setPerioB },
                    { key: 'db', label: 'DB', val: perioDb, set: setPerioDb },
                    { key: 'ml', label: 'ML', val: perioMl, set: setPerioMl },
                    { key: 'l', label: 'L', val: perioL, set: setPerioL },
                    { key: 'dl', label: 'DL', val: perioDl, set: setPerioDl },
                  ].map((s) => (
                    <div key={s.key}>
                      <label htmlFor={`perio-pd-${s.key}`} style={{ display: 'block', fontSize: '11px', fontWeight: 600, marginBottom: '3px' }}>
                        PD {s.label}
                      </label>
                      <input
                        id={`perio-pd-${s.key}`}
                        data-testid={`perio-pd-${s.key}`}
                        type="text"
                        inputMode="decimal"
                        disabled={!canWrite}
                        className="pat-form-input"
                        value={s.val}
                        onChange={(e) => s.set(e.target.value)}
                      />
                    </div>
                  ))}
                </div>
              </div>

              <div>
                <div style={{ fontSize: '12.5px', fontWeight: 700, marginBottom: '6px' }}>
                  Gingival Margins (mm, -15 to 15)
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(70px, 100%), 1fr))', gap: '8px' }}>
                  {[
                    { key: 'mb', label: 'MB', val: perioGmMb, set: setPerioGmMb },
                    { key: 'b', label: 'B', val: perioGmB, set: setPerioGmB },
                    { key: 'db', label: 'DB', val: perioGmDb, set: setPerioGmDb },
                    { key: 'ml', label: 'ML', val: perioGmMl, set: setPerioGmMl },
                    { key: 'l', label: 'L', val: perioGmL, set: setPerioGmL },
                    { key: 'dl', label: 'DL', val: perioGmDl, set: setPerioGmDl },
                  ].map((s) => (
                    <div key={s.key}>
                      <label htmlFor={`perio-gm-${s.key}`} style={{ display: 'block', fontSize: '11px', fontWeight: 600, marginBottom: '3px' }}>
                        GM {s.label}
                      </label>
                      <input
                        id={`perio-gm-${s.key}`}
                        data-testid={`perio-gm-${s.key}`}
                        type="text"
                        inputMode="decimal"
                        disabled={!canWrite}
                        className="pat-form-input"
                        value={s.val}
                        onChange={(e) => s.set(e.target.value)}
                      />
                    </div>
                  ))}
                </div>
              </div>

              <div style={{ display: 'flex', gap: '16px', flexWrap: 'wrap', fontSize: '12.5px' }}>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    data-testid="perio-bop"
                    checked={perioBop}
                    disabled={!canWrite}
                    onChange={(e) => setPerioBop(e.target.checked)}
                  />
                  Bleeding on Probing (BOP)
                </label>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    data-testid="perio-plaque"
                    checked={perioPlaque}
                    disabled={!canWrite}
                    onChange={(e) => setPerioPlaque(e.target.checked)}
                  />
                  Plaque Present
                </label>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    data-testid="perio-calculus"
                    checked={perioCalculus}
                    disabled={!canWrite}
                    onChange={(e) => setPerioCalculus(e.target.checked)}
                  />
                  Calculus Present
                </label>
              </div>

              <input
                type="text"
                data-testid="perio-notes"
                className="pat-form-input"
                placeholder="Periodontal findings / clinical notes..."
                value={perioNotes}
                disabled={!canWrite}
                onChange={(e) => setPerioNotes(e.target.value)}
              />

              {canWrite && (
                <div>
                  <button
                    type="submit"
                    disabled={saving}
                    data-testid="perio-save-btn"
                    className="pat-btn pat-btn-primary"
                  >
                    <Plus size={14} /> {saving ? 'Saving...' : 'Save Periodontal Measurements'}
                  </button>
                </div>
              )}
            </form>
          </div>

          <div className="odo-panel-section" data-testid="perio-entries-table">
            <h4>Saved Periodontal Measurements ({odontogram?.periodontal.length || 0})</h4>
            {(odontogram?.periodontal || []).length === 0 ? (
              <div className="odo-empty-state">No periodontal charting records recorded yet.</div>
            ) : (
              <div style={{ overflowX: 'auto' }}>
                <table className="tp-stage-items-table" style={{ width: '100%' }}>
                  <thead>
                    <tr>
                      <th>Tooth</th>
                      <th>Pocket Depths (MB/B/DB · ML/L/DL)</th>
                      <th>Gingival Margins (MB/B/DB · ML/L/DL)</th>
                      <th>Indices</th>
                      <th>Notes</th>
                      <th>Recorded</th>
                    </tr>
                  </thead>
                  <tbody>
                    {odontogram!.periodontal.map((entry) => {
                      const pd = entry.pocketDepths || {}
                      const gm = entry.gingivalMargins || {}
                      return (
                        <tr key={entry.id} data-testid={`perio-entry-row-${entry.toothNumber}`}>
                          <td><strong>#{entry.toothNumber}</strong></td>
                          <td>
                            {`${pd.mb ?? '—'}/${pd.b ?? '—'}/${pd.db ?? '—'} · ${pd.ml ?? '—'}/${pd.l ?? '—'}/${pd.dl ?? '—'} mm`}
                          </td>
                          <td>
                            {entry.gingivalMargins
                              ? `${gm.mb ?? '—'}/${gm.b ?? '—'}/${gm.db ?? '—'} · ${gm.ml ?? '—'}/${gm.l ?? '—'}/${gm.dl ?? '—'} mm`
                              : '—'}
                          </td>
                          <td>
                            Mob: {entry.mobility ?? 0} · Furc: {entry.furcation ?? 0}
                            {entry.bleedingOnProbing ? ' · BOP+' : ''}
                          </td>
                          <td>{entry.notes || '—'}</td>
                          <td>{new Date(entry.recordedAt).toLocaleDateString()}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* VIEW 3: TREATMENT PLAN OVERVIEW */}
      {subView === 'treatment-plan' && (
        <div className="odo-panel-section">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
            <h4>Odontogram-Linked Treatments ({odontogram?.treatments.length || 0})</h4>
            {onOpenTreatmentPlans && (
              <button type="button" onClick={onOpenTreatmentPlans} className="pat-btn pat-btn-secondary" style={{ fontSize: '12px' }}>
                Open Full Treatment Plans Tab
              </button>
            )}
          </div>
          {(odontogram?.treatments || []).length === 0 ? (
            <div className="odo-empty-state">No tooth-specific treatments planned yet. Select a tooth on the Odontogram tab and click Add Treatment.</div>
          ) : (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(300px, 100%), 1fr))', gap: '10px' }}>
              {odontogram!.treatments.map((t) => (
                <div key={t.id} className="odo-item-card">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <strong>Tooth #{t.toothNumber} — {t.procedureName}</strong>
                    <span className="odo-badge" style={{ background: t.treatmentStatus === 'COMPLETED' ? '#dcfce7' : '#fef3c7', color: t.treatmentStatus === 'COMPLETED' ? '#166534' : '#92400e' }}>
                      {t.treatmentStatus}
                    </span>
                  </div>
                  <div style={{ color: '#64748b' }}>
                    Surfaces: {t.surfaces.join(', ')} · Priority: {t.priority} · Est: ₹{t.estimatedCost}
                  </div>
                  <div style={{ display: 'flex', gap: '6px', marginTop: '4px' }}>
                    {canWrite && t.treatmentStatus !== 'COMPLETED' && t.treatmentStatus !== 'CANCELLED' && (
                      <button type="button" onClick={() => handleCompleteTreatment(t)} className="pat-btn pat-btn-primary" style={{ padding: '3px 8px', fontSize: '11.5px' }}>
                        Mark Completed
                      </button>
                    )}
                    {canBill && t.treatmentStatus === 'COMPLETED' && !t.invoiceId && (
                      <button type="button" onClick={() => handleSendToBilling(t)} className="pat-btn pat-btn-secondary" style={{ padding: '3px 8px', fontSize: '11.5px' }}>
                        Create Invoice
                      </button>
                    )}
                    {t.invoiceId && <span style={{ fontSize: '11.5px', color: '#059669', fontWeight: 600 }}>Billed ({t.invoiceId})</span>}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* VIEW 4: DENTAL HISTORY & HISTORICAL COMPARISON */}
      {subView === 'history' && (
        <div className="odo-main-grid">
          <div className="odo-panel-section">
            <h4>Historical Chart Comparison</h4>
            <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
              <label style={{ fontSize: '12.5px', fontWeight: 600 }}>Compare Current Chart Against:</label>
              <select
                className="pat-form-select"
                style={{ width: 'auto', minWidth: 'min(220px, 100%)', maxWidth: '100%' }}
                value={compareDateIso}
                onChange={(e) => setCompareDateIso(e.target.value)}
                data-testid="odo-history-compare-select"
              >
                <option value="">Select previous date/time…</option>
                {historyDateOptions.map((d) => (
                  <option key={d} value={d}>{new Date(d).toLocaleString()}</option>
                ))}
              </select>
            </div>

            {comparison ? (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(220px, 100%), 1fr))', gap: '10px', marginTop: '6px' }}>
                <div className="odo-item-card">
                  <strong>Previous Conditions ({comparison.previousConditions.length})</strong>
                  {comparison.previousConditions.map((c) => (
                    <div key={c.id} style={{ color: '#475569' }}>#{c.toothNumber} {c.conditionName} ({c.surfaces.join('/')})</div>
                  ))}
                </div>
                <div className="odo-item-card" style={{ borderColor: '#fecaca', background: '#fef2f2' }}>
                  <strong>Newly Recorded Since Baseline ({comparison.newlyRecordedConditions.length})</strong>
                  {comparison.newlyRecordedConditions.map((c) => (
                    <div key={c.id} style={{ color: '#991b1b' }}>#{c.toothNumber} {c.conditionName} ({c.surfaces.join('/')})</div>
                  ))}
                </div>
                <div className="odo-item-card" style={{ borderColor: '#bbf7d0', background: '#f0fdf4' }}>
                  <strong>Completed Treatments Since Baseline ({comparison.completedSince.length})</strong>
                  {comparison.completedSince.map((t) => (
                    <div key={t.id} style={{ color: '#166534' }}>#{t.toothNumber} {t.procedureName}</div>
                  ))}
                </div>
              </div>
            ) : (
              <div className="odo-empty-state">Select a baseline timestamp above to compare previous and current dental conditions.</div>
            )}
          </div>

          <div className="odo-panel-section">
            <h4>Complete Audit Trail ({odontogram?.histories.length || 0})</h4>
            {(odontogram?.histories || []).length === 0 ? (
              <div className="odo-empty-state">No clinical history recorded yet.</div>
            ) : (
              odontogram!.histories.map((h) => (
                <div key={h.id} className="odo-item-card">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <strong>{h.toothNumber ? `Tooth #${h.toothNumber} · ` : ''}{h.action.replace(/_/g, ' ')}</strong>
                    <span style={{ fontSize: '11px', color: '#64748b' }}>
                      <Clock size={11} /> {new Date(h.changedAt).toLocaleString()}
                    </span>
                  </div>
                  <div style={{ color: '#64748b', fontSize: '11.5px' }}>
                    Dentist: {h.changedByName || 'Dentist'}{h.surfaces.length ? ` · Surfaces: ${h.surfaces.join('/')}` : ''}
                    {h.appointmentId ? ` · Appt: ${h.appointmentId}` : ''}
                  </div>
                  {h.notes && <div>{h.notes}</div>}
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  )
}
