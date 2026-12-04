import React, { useCallback, useEffect, useMemo, useState } from 'react'
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Eye,
  Plus,
  Printer,
  Receipt,
  RefreshCw,
  Search,
  Stethoscope,
  User,
} from 'lucide-react'
import type {
  InvoiceRecord,
  PatientRecord,
  TreatmentPlanRecord,
} from '@/services/clinicStore'
import {
  fetchPatientOdontogram,
  getFdiToothName,
  subscribeOdontogramChanges,
  updateOdontogramTreatment,
  type OdontogramTreatmentRecord,
  type TreatmentWorkflowStatus,
} from '@/services/odontogramService'
import { getPermissionUser } from '@/services/permissions'

export type UnifiedTreatmentSource = 'CLINICAL_PLAN' | 'ODONTOGRAM'
export type UnifiedTreatmentStatus = 'PLANNED' | 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED'

interface UnifiedTreatmentItem {
  key: string
  id: string
  source: UnifiedTreatmentSource
  title: string
  codeOrNumber: string
  toothNumber?: number | string | null
  surfaces: string[]
  description: string
  status: UnifiedTreatmentStatus
  rawStatusLabel: string
  estimatedCost: number
  actualCost?: number | null
  createdAt: string
  displayDate: string
  dentist: string
  category?: string | null
  stageSummary?: string | null
  invoiceLabel?: string | null
  invoiceStatus?: string | null
  planRecord?: TreatmentPlanRecord
  odontogramTreatment?: OdontogramTreatmentRecord
}

interface UnifiedPatientTreatmentPlansProps {
  patient: PatientRecord
  patientPlans: TreatmentPlanRecord[]
  patientInvoices: InvoiceRecord[]
  canWrite: boolean
  onOpenNewPlan: () => void
  onViewPlan: (plan: TreatmentPlanRecord) => void
  onPrintPlan: (plan: TreatmentPlanRecord) => void
  onOpenOdontogram?: () => void
}

function normalizeClinicalPlanStatus(status?: string): UnifiedTreatmentStatus {
  const s = (status || '').toLowerCase()
  if (s === 'completed') return 'COMPLETED'
  if (s === 'in progress') return 'IN_PROGRESS'
  if (s === 'cancelled' || s === 'rejected') return 'CANCELLED'
  return 'PLANNED'
}

const STATUS_BADGE_STYLES: Record<UnifiedTreatmentStatus, { bg: string; color: string; label: string }> = {
  PLANNED: { bg: 'rgba(245, 158, 11, 0.12)', color: '#b45309', label: 'Planned' },
  IN_PROGRESS: { bg: 'rgba(14, 165, 233, 0.12)', color: '#0369a1', label: 'In Progress' },
  COMPLETED: { bg: 'rgba(16, 185, 129, 0.12)', color: '#047857', label: 'Completed' },
  CANCELLED: { bg: 'rgba(100, 116, 139, 0.12)', color: '#475569', label: 'Cancelled' },
}

export const UnifiedPatientTreatmentPlans: React.FC<UnifiedPatientTreatmentPlansProps> = ({
  patient,
  patientPlans,
  patientInvoices,
  canWrite,
  onOpenNewPlan,
  onViewPlan,
  onPrintPlan,
  onOpenOdontogram,
}) => {
  const effectivePatientId = patient.backendId || patient.id
  const permUser = getPermissionUser()
  const activeDoctor = (permUser as any)?.fullName || (permUser as any)?.name || 'Attending Dentist'

  const [odoTreatments, setOdoTreatments] = useState<OdontogramTreatmentRecord[]>([])
  const [odoDoctor, setOdoDoctor] = useState<string>('')
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [updatingId, setUpdatingId] = useState<string | null>(null)
  const [actionError, setActionError] = useState('')

  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState<'ALL' | UnifiedTreatmentStatus>('ALL')
  const [sourceFilter, setSourceFilter] = useState<'ALL' | UnifiedTreatmentSource>('ALL')

  const loadOdontogramTreatments = useCallback(async () => {
    setLoading(true)
    setLoadError('')
    try {
      const chart = await fetchPatientOdontogram(effectivePatientId)
      setOdoTreatments(Array.isArray(chart?.treatments) ? chart.treatments : [])
      setOdoDoctor(chart?.treatingDoctorName || '')
    } catch (err: any) {
      setLoadError(err?.message || 'Unable to load odontogram-linked treatments.')
    } finally {
      setLoading(false)
    }
  }, [effectivePatientId])

  useEffect(() => {
    void loadOdontogramTreatments()
    const unsubscribe = subscribeOdontogramChanges((changedPatientId) => {
      const target = changedPatientId.toLowerCase()
      if (
        target === effectivePatientId.toLowerCase() ||
        target === patient.id.toLowerCase()
      ) {
        void loadOdontogramTreatments()
      }
    })
    return unsubscribe
  }, [effectivePatientId, patient.id, loadOdontogramTreatments])

  const findInvoiceForPlan = useCallback(
    (plan: TreatmentPlanRecord): InvoiceRecord | undefined => {
      return patientInvoices.find(
        (inv) =>
          inv.treatmentPlanId === plan.id ||
          (plan.backendId && inv.treatmentPlanId === plan.backendId),
      )
    },
    [patientInvoices],
  )

  const findInvoiceForOdo = useCallback(
    (trt: OdontogramTreatmentRecord): InvoiceRecord | undefined => {
      if (!trt.invoiceId) return undefined
      return patientInvoices.find(
        (inv) => inv.id === trt.invoiceId || inv.backendId === trt.invoiceId,
      )
    },
    [patientInvoices],
  )

  const unifiedItems = useMemo<UnifiedTreatmentItem[]>(() => {
    const planItems: UnifiedTreatmentItem[] = patientPlans.map((plan) => {
      const matchedInv = findInvoiceForPlan(plan)
      const stageCount = plan.stages?.length || 1
      const itemNames = (plan.stages || [])
        .flatMap((s) => s.items || [])
        .map((i) => i.procedureName)
        .filter(Boolean)
      const toothList = Array.from(
        new Set(
          [
            plan.toothNumber,
            ...(plan.stages || []).flatMap((s) => (s.items || []).map((i) => i.toothNumber)),
          ].filter(Boolean),
        ),
      )
      const est = Number(plan.totalEstimatedCost || plan.cost || 0)
      const actual = matchedInv ? matchedInv.amount : (plan as any).totalActualCost ?? null
      const normStatus = normalizeClinicalPlanStatus(plan.status)

      return {
        key: `plan-${plan.id}`,
        id: plan.id,
        source: 'CLINICAL_PLAN',
        title: plan.title || plan.procedure || 'Treatment Plan',
        codeOrNumber: `${plan.planNumber || plan.id} • v${plan.currentVersion || 1}`,
        toothNumber: toothList.length > 0 ? toothList.join(', ') : null,
        surfaces: [],
        description:
          (plan as any).notes ||
          (plan as any).clinicalNotes ||
          (itemNames.length > 0 ? itemNames.slice(0, 4).join(', ') : `${stageCount} stage${stageCount > 1 ? 's' : ''} planned`),
        status: normStatus,
        rawStatusLabel: plan.status || STATUS_BADGE_STYLES[normStatus].label,
        estimatedCost: est,
        actualCost: actual !== null && actual !== undefined ? Number(actual) : null,
        createdAt: plan.date || '',
        displayDate: plan.date || '—',
        dentist: plan.doctor || 'Attending Dentist',
        category: plan.category || 'Clinical Plan',
        stageSummary: `${stageCount} stage${stageCount > 1 ? 's' : ''}`,
        invoiceLabel: matchedInv?.id || null,
        invoiceStatus: matchedInv?.status || null,
        planRecord: plan,
      }
    })

    const odoItems: UnifiedTreatmentItem[] = odoTreatments.map((trt) => {
      const matchedInv = findInvoiceForOdo(trt)
      const est = Number(trt.estimatedCost || 0)
      const actual = matchedInv
        ? matchedInv.amount
        : trt.treatmentStatus === 'COMPLETED'
          ? est
          : null

      return {
        key: `odo-${trt.id}`,
        id: trt.id,
        source: 'ODONTOGRAM',
        title: trt.procedureName,
        codeOrNumber: trt.procedureCode || `Tooth #${trt.toothNumber}`,
        toothNumber: trt.toothNumber,
        surfaces: Array.isArray(trt.surfaces) ? trt.surfaces : [],
        description:
          trt.notes ||
          `${getFdiToothName(trt.toothNumber)} · Priority: ${trt.priority}`,
        status: trt.treatmentStatus,
        rawStatusLabel: STATUS_BADGE_STYLES[trt.treatmentStatus].label,
        estimatedCost: est,
        actualCost: actual,
        createdAt: trt.createdAt || '',
        displayDate: trt.createdAt ? new Date(trt.createdAt).toLocaleDateString() : '—',
        dentist: trt.performedByName || odoDoctor || 'Attending Dentist',
        category: trt.category || 'Odontogram Procedure',
        stageSummary: null,
        invoiceLabel: matchedInv?.id || trt.invoiceId || null,
        invoiceStatus: matchedInv?.status || (trt.invoiceId ? 'Issued' : null),
        odontogramTreatment: trt,
      }
    })

    return [...odoItems, ...planItems].sort((a, b) =>
      String(b.createdAt).localeCompare(String(a.createdAt)),
    )
  }, [patientPlans, odoTreatments, odoDoctor, findInvoiceForPlan, findInvoiceForOdo])

  const metrics = useMemo(() => {
    const active = unifiedItems.filter((i) => i.status !== 'CANCELLED')
    const totalEstimated = active.reduce((sum, i) => sum + i.estimatedCost, 0)
    const completedCost = active
      .filter((i) => i.status === 'COMPLETED')
      .reduce((sum, i) => sum + (i.actualCost ?? i.estimatedCost), 0)
    const pendingCost = active
      .filter((i) => i.status === 'PLANNED' || i.status === 'IN_PROGRESS')
      .reduce((sum, i) => sum + i.estimatedCost, 0)
    const completedCount = active.filter((i) => i.status === 'COMPLETED').length
    const progressPct = active.length > 0 ? Math.round((completedCount / active.length) * 100) : 0

    return {
      totalCount: unifiedItems.length,
      activeCount: active.length,
      completedCount,
      progressPct,
      totalEstimated,
      completedCost,
      pendingCost,
    }
  }, [unifiedItems])

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase()
    return unifiedItems.filter((item) => {
      if (statusFilter !== 'ALL' && item.status !== statusFilter) return false
      if (sourceFilter !== 'ALL' && item.source !== sourceFilter) return false
      if (!q) return true
      return (
        item.title.toLowerCase().includes(q) ||
        item.codeOrNumber.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q) ||
        item.dentist.toLowerCase().includes(q) ||
        (item.toothNumber !== null && item.toothNumber !== undefined && String(item.toothNumber).toLowerCase().includes(q)) ||
        item.surfaces.join(' ').toLowerCase().includes(q) ||
        (item.invoiceLabel && item.invoiceLabel.toLowerCase().includes(q))
      )
    })
  }, [unifiedItems, statusFilter, sourceFilter, search])

  const handleOdoStatusChange = async (
    trt: OdontogramTreatmentRecord,
    nextStatus: TreatmentWorkflowStatus,
  ) => {
    if (!canWrite || updatingId) return
    setUpdatingId(trt.id)
    setActionError('')
    try {
      await updateOdontogramTreatment(
        effectivePatientId,
        trt.id,
        { treatmentStatus: nextStatus },
        activeDoctor,
      )
      await loadOdontogramTreatments()
    } catch (err: any) {
      setActionError(err?.message || 'Failed to update odontogram treatment status.')
    } finally {
      setUpdatingId(null)
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }} data-testid="patient-treatment-plans-section">
      <div className="pat-section-head">
        <div>
          <h3>Treatment Plans & Integrated Cost Estimates</h3>
          <p>All clinical multi-stage treatment plans and odontogram tooth-specific procedures for this patient.</p>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          {onOpenOdontogram && (
            <button
              type="button"
              onClick={onOpenOdontogram}
              className="pat-btn pat-btn-secondary"
              style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}
            >
              <Stethoscope size={14} /> Open Dental Chart
            </button>
          )}
          <button
            type="button"
            disabled={!canWrite}
            onClick={onOpenNewPlan}
            className="pat-btn pat-btn-primary"
            style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}
          >
            <Plus size={14} /> New Treatment Plan
          </button>
        </div>
      </div>

      {/* KPI Summary Strip */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))',
          gap: '10px',
        }}
        data-testid="unified-tp-summary"
      >
        <div className="pat-card" style={{ padding: '12px 14px' }}>
          <div style={{ fontSize: '11.5px', color: '#64748b', fontWeight: 600 }}>Total Estimated Cost</div>
          <div style={{ fontSize: '18px', fontWeight: 700, color: '#0f172a', marginTop: '4px' }} data-testid="tp-total-estimated">
            ₹{metrics.totalEstimated.toLocaleString('en-IN')}
          </div>
        </div>
        <div className="pat-card" style={{ padding: '12px 14px' }}>
          <div style={{ fontSize: '11.5px', color: '#64748b', fontWeight: 600 }}>Completed Cost</div>
          <div style={{ fontSize: '18px', fontWeight: 700, color: '#047857', marginTop: '4px' }} data-testid="tp-completed-cost">
            ₹{metrics.completedCost.toLocaleString('en-IN')}
          </div>
        </div>
        <div className="pat-card" style={{ padding: '12px 14px' }}>
          <div style={{ fontSize: '11.5px', color: '#64748b', fontWeight: 600 }}>Pending Cost</div>
          <div style={{ fontSize: '18px', fontWeight: 700, color: '#b45309', marginTop: '4px' }} data-testid="tp-pending-cost">
            ₹{metrics.pendingCost.toLocaleString('en-IN')}
          </div>
        </div>
        <div className="pat-card" style={{ padding: '12px 14px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '11.5px', color: '#64748b', fontWeight: 600 }}>
            <span>Treatment Progress</span>
            <span data-testid="tp-progress-text">{metrics.completedCount}/{metrics.activeCount} ({metrics.progressPct}%)</span>
          </div>
          <div style={{ height: '7px', background: '#e2e8f0', borderRadius: '999px', marginTop: '10px', overflow: 'hidden' }}>
            <div style={{ width: `${metrics.progressPct}%`, height: '100%', background: '#0b8185', transition: 'width 0.2s ease' }} />
          </div>
        </div>
      </div>

      {/* Filters & Search */}
      <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center' }}>
        <div style={{ position: 'relative', flex: '1 1 220px' }}>
          <Search size={14} style={{ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)', color: '#64748b' }} />
          <input
            type="text"
            className="pat-form-input"
            style={{ paddingLeft: '32px' }}
            placeholder="Search treatments, tooth #, surfaces, dentist..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Search treatments"
          />
        </div>
        <select
          className="pat-form-select"
          style={{ width: 'auto', minWidth: '150px' }}
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as any)}
          aria-label="Filter by status"
        >
          <option value="ALL">All Statuses</option>
          <option value="PLANNED">Planned</option>
          <option value="IN_PROGRESS">In Progress</option>
          <option value="COMPLETED">Completed</option>
          <option value="CANCELLED">Cancelled</option>
        </select>
        <select
          className="pat-form-select"
          style={{ width: 'auto', minWidth: '185px' }}
          value={sourceFilter}
          onChange={(e) => setSourceFilter(e.target.value as any)}
          aria-label="Filter by treatment source"
        >
          <option value="ALL">All Sources</option>
          <option value="CLINICAL_PLAN">Clinical Treatment Plan</option>
          <option value="ODONTOGRAM">Odontogram Treatment</option>
        </select>
      </div>

      {loadError && (
        <div role="alert" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', padding: '10px 14px', borderRadius: '8px', background: 'rgba(220, 38, 38, 0.08)', color: '#b91c1c', fontSize: '13px' }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
            <AlertCircle size={15} /> {loadError}
          </span>
          <button type="button" onClick={() => void loadOdontogramTreatments()} className="pat-action-btn" style={{ fontSize: '12px' }}>
            <RefreshCw size={12} /> Retry
          </button>
        </div>
      )}

      {actionError && (
        <div role="alert" style={{ padding: '10px 14px', borderRadius: '8px', background: 'rgba(220, 38, 38, 0.08)', color: '#b91c1c', fontSize: '13px' }}>
          {actionError}
        </div>
      )}

      {loading && unifiedItems.length === 0 ? (
        <div style={{ padding: '32px', textAlign: 'center', color: '#64748b', fontSize: '13.5px' }}>
          Loading patient treatment plans…
        </div>
      ) : filteredItems.length > 0 ? (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(340px, 1fr))', gap: '12px' }}>
          {filteredItems.map((item) => {
            const badge = STATUS_BADGE_STYLES[item.status]
            const isOdo = item.source === 'ODONTOGRAM'
            return (
              <article
                key={item.key}
                className="pat-card"
                data-testid={`unified-treatment-card-${item.key}`}
                style={{ padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: '10px' }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '8px' }}>
                  <div>
                    <span
                      className="pat-badge"
                      style={{
                        background: isOdo ? 'rgba(11, 129, 133, 0.1)' : 'rgba(79, 70, 229, 0.1)',
                        color: isOdo ? '#0b8185' : '#4338ca',
                        fontWeight: 600,
                        fontSize: '11px',
                        marginBottom: '6px',
                        display: 'inline-block',
                      }}
                    >
                      {isOdo ? 'Odontogram Treatment' : 'Clinical Treatment Plan'}
                    </span>
                    <h4 style={{ margin: 0, fontSize: '15px', color: '#0f172a' }}>{item.title}</h4>
                    <div style={{ fontSize: '11.5px', color: '#64748b', fontFamily: 'monospace', marginTop: '2px' }}>
                      {item.codeOrNumber}
                    </div>
                  </div>
                  <span
                    className="pat-badge"
                    style={{ background: badge.bg, color: badge.color, fontWeight: 600, whiteSpace: 'nowrap' }}
                  >
                    {item.source === 'CLINICAL_PLAN' ? item.rawStatusLabel : badge.label}
                  </span>
                </div>

                {(item.toothNumber || item.surfaces.length > 0 || item.stageSummary) && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', fontSize: '12px' }}>
                    {item.toothNumber && (
                      <span className="pat-badge">Tooth #{item.toothNumber}</span>
                    )}
                    {item.surfaces.length > 0 && (
                      <span className="pat-badge">Surfaces: {item.surfaces.join(', ')}</span>
                    )}
                    {item.stageSummary && (
                      <span className="pat-badge">{item.stageSummary}</span>
                    )}
                  </div>
                )}

                <p style={{ margin: 0, fontSize: '13px', color: '#475569', lineHeight: 1.45 }}>
                  {item.description}
                </p>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px', fontSize: '12.5px', paddingTop: '6px', borderTop: '1px solid #f1f5f9' }}>
                  <div>
                    <span style={{ color: '#64748b', display: 'block', fontSize: '11px' }}>Estimated Cost</span>
                    <strong style={{ color: '#0f172a' }}>₹{item.estimatedCost.toLocaleString('en-IN')}</strong>
                  </div>
                  <div>
                    <span style={{ color: '#64748b', display: 'block', fontSize: '11px' }}>Actual Cost</span>
                    <strong style={{ color: item.actualCost !== null && item.actualCost !== undefined ? '#047857' : '#64748b' }}>
                      {item.actualCost !== null && item.actualCost !== undefined
                        ? `₹${item.actualCost.toLocaleString('en-IN')}`
                        : '—'}
                    </strong>
                  </div>
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', color: '#475569' }}>
                    <Clock size={12} /> {item.displayDate}
                  </div>
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', color: '#475569' }}>
                    <User size={12} /> {item.dentist}
                  </div>
                </div>

                {item.invoiceLabel && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', color: '#047857', background: 'rgba(16, 185, 129, 0.08)', padding: '6px 10px', borderRadius: '6px' }}>
                    <Receipt size={13} />
                    <span>
                      Invoice <strong>{item.invoiceLabel}</strong>
                      {item.invoiceStatus ? ` (${item.invoiceStatus})` : ''}
                    </span>
                  </div>
                )}

                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginTop: 'auto', paddingTop: '4px' }}>
                  {item.planRecord && (
                    <>
                      <button
                        type="button"
                        className="pat-action-btn"
                        onClick={() => onViewPlan(item.planRecord!)}
                        style={{ padding: '4px 10px', fontSize: '12px' }}
                      >
                        <Eye size={12} /> Details
                      </button>
                      <button
                        type="button"
                        className="pat-action-btn"
                        onClick={() => onPrintPlan(item.planRecord!)}
                        style={{ padding: '4px 10px', fontSize: '12px' }}
                      >
                        <Printer size={12} /> Print
                      </button>
                    </>
                  )}
                  {item.odontogramTreatment && canWrite && item.status !== 'COMPLETED' && item.status !== 'CANCELLED' && (
                    <>
                      {item.status === 'PLANNED' && (
                        <button
                          type="button"
                          disabled={updatingId === item.id}
                          onClick={() => void handleOdoStatusChange(item.odontogramTreatment!, 'IN_PROGRESS')}
                          className="pat-action-btn"
                          style={{ padding: '4px 10px', fontSize: '12px' }}
                        >
                          Start
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={updatingId === item.id}
                        onClick={() => void handleOdoStatusChange(item.odontogramTreatment!, 'COMPLETED')}
                        className="pat-btn pat-btn-primary"
                        style={{ padding: '4px 10px', fontSize: '12px', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                      >
                        <CheckCircle2 size={12} /> Mark Completed
                      </button>
                      <button
                        type="button"
                        disabled={updatingId === item.id}
                        onClick={() => void handleOdoStatusChange(item.odontogramTreatment!, 'CANCELLED')}
                        className="pat-action-btn"
                        style={{ padding: '4px 10px', fontSize: '12px' }}
                      >
                        Cancel
                      </button>
                    </>
                  )}
                </div>
              </article>
            )
          })}
        </div>
      ) : (
        <div className="cn-table-container cn-empty-state">
          <div className="cn-empty-icon">
            <Stethoscope />
          </div>
          <h3>{unifiedItems.length > 0 ? 'No Matching Treatments' : 'No Treatment Plans on Record'}</h3>
          <p>
            {unifiedItems.length > 0
              ? 'Try clearing your search or status/source filters.'
              : 'No multi-stage dental treatment plans or odontogram procedures have been authored for this patient yet.'}
          </p>
          {unifiedItems.length === 0 && (
            <button
              type="button"
              disabled={!canWrite}
              onClick={onOpenNewPlan}
              className="cn-btn cn-btn-primary cn-btn-sm"
            >
              <Plus size={13} /> Create First Treatment Plan
            </button>
          )}
        </div>
      )}
    </div>
  )
}
