import React, { useState, useEffect } from 'react'
import {
  History,
  Search,
  CheckCircle2,
  X,
  ArrowUpRight,
  ArrowDownRight,
  Layers
} from 'lucide-react'
import {
  useAdaptiveInventory,
  syncInventoryWithBackend,
  type StockMovementType
} from '@/services/adaptiveInventoryStore'
import {
  getClinicStaffDoctors,
  fetchAndSyncClinicStaff,
  subscribeStaff
} from '@/services/clinicStaffStore'
import './adaptiveInventory.css'

const MOVEMENT_TYPE_META: Record<StockMovementType, { label: string; className: string }> = {
  OPENING: { label: 'Opening Stock', className: 'mov-badge-opening' },
  RECEIPT: { label: 'Stock Received', className: 'mov-badge-receipt' },
  ADJUSTMENT: { label: 'Manual Adjustment', className: 'mov-badge-adjustment' },
  BATCH_EDIT: { label: 'Batch Edit', className: 'mov-badge-edit' },
  DEDUCTION: { label: 'Treatment Used', className: 'mov-badge-deduction' }
}

export const MovementsPage: React.FC = () => {
  const inventory = useAdaptiveInventory()
  const [activeTab, setActiveTab] = useState<'ledger' | 'deductions'>('ledger')
  const [searchQuery, setSearchQuery] = useState('')
  const [selectedTypeFilter, setSelectedTypeFilter] = useState<'ALL' | StockMovementType>('ALL')
  const [selectedDoctorFilter, setSelectedDoctorFilter] = useState('All')
  const [doctorsList, setDoctorsList] = useState<string[]>([])

  useEffect(() => {
    syncInventoryWithBackend()
    fetchAndSyncClinicStaff()
  }, [])

  useEffect(() => {
    const updateDoctors = () => {
      const staffDocs = getClinicStaffDoctors().map((d) => d.name)
      const auditDocs = inventory.deductionAuditLog.map((l) => l.doctorName)
      const allUnique = Array.from(new Set([...staffDocs, ...auditDocs].filter(Boolean)))
      setDoctorsList(allUnique)
    }

    updateDoctors()
    const unsub = subscribeStaff(updateDoctors)
    return () => unsub()
  }, [inventory.deductionAuditLog])

  const stockMovements = inventory.stockMovements || []
  const auditLogs = inventory.deductionAuditLog

  const filteredMovements = stockMovements.filter((mov) => {
    if (selectedTypeFilter !== 'ALL' && mov.movementType !== selectedTypeFilter) {
      return false
    }
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase().trim()
      return (
        mov.itemName.toLowerCase().includes(q) ||
        mov.itemSku.toLowerCase().includes(q) ||
        mov.batchNumber.toLowerCase().includes(q) ||
        mov.reason.toLowerCase().includes(q) ||
        mov.actorName.toLowerCase().includes(q)
      )
    }
    return true
  })

  const filteredLogs = auditLogs.filter((log) => {
    if (selectedDoctorFilter !== 'All' && log.doctorName !== selectedDoctorFilter) {
      return false
    }
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase().trim()
      return (
        log.id.toLowerCase().includes(q) ||
        log.procedureName.toLowerCase().includes(q) ||
        log.patientName.toLowerCase().includes(q) ||
        log.doctorName.toLowerCase().includes(q)
      )
    }
    return true
  })

  const formatDate = (isoString: string) => {
    try {
      const d = new Date(isoString)
      return d.toLocaleDateString('en-GB', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
      })
    } catch {
      return isoString
    }
  }

  return (
    <section className="clinic-record-page adaptive-inventory-container" data-testid="feature-page-inv.movements">
      {/* Page Header */}
      <div style={{ margin: '0 0 16px 0', display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', flexWrap: 'wrap', gap: '12px' }}>
        <div>
          <h1 className="inv-page-title">
            Stock Movements & Audit
          </h1>
          <p className="inv-page-subtitle">
            Complete stock ledger across opening balances, receipts, manual adjustments, batch edits, and treatment deductions.
          </p>
        </div>

        <div className="ai-mode-selector" role="tablist" aria-label="Inventory movement views">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'ledger'}
            onClick={() => setActiveTab('ledger')}
            className={`ai-mode-btn ${activeTab === 'ledger' ? 'is-active' : ''}`}
          >
            All Stock Movements ({stockMovements.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'deductions'}
            onClick={() => setActiveTab('deductions')}
            className={`ai-mode-btn ${activeTab === 'deductions' ? 'is-active' : ''}`}
          >
            Treatment Audits ({auditLogs.length})
          </button>
        </div>
      </div>

      {/* Unified Table Card */}
      <div className="unified-inventory-card">
        {/* Unified Card Header Toolbar */}
        <div className="unified-table-toolbar">
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flex: 1, minWidth: 'min(280px, 100%)', flexWrap: 'wrap' }}>
            <div className="unified-search-wrap">
              <Search size={15} style={{ position: 'absolute', left: '12px', color: 'var(--text-faint, #94a3b8)', pointerEvents: 'none' }} />
              <input
                className="unified-search-input"
                placeholder={
                  activeTab === 'ledger'
                    ? 'Search item, SKU, batch, reason, or staff...'
                    : 'Search audit ID, procedure, doctor, patient...'
                }
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                style={{ paddingRight: searchQuery ? '32px' : '14px' }}
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  style={{
                    position: 'absolute',
                    right: '10px',
                    background: 'none',
                    border: 'none',
                    padding: 0,
                    cursor: 'pointer',
                    color: 'var(--text-muted, #94a3b8)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center'
                  }}
                  title="Clear search"
                >
                  <X size={14} />
                </button>
              )}
            </div>

            {activeTab === 'ledger' ? (
              <select
                value={selectedTypeFilter}
                onChange={(e) => setSelectedTypeFilter(e.target.value as 'ALL' | StockMovementType)}
                className="unified-select"
                aria-label="Filter by movement type"
              >
                <option value="ALL">All Movement Types</option>
                <option value="OPENING">Opening Stock</option>
                <option value="RECEIPT">Stock Received</option>
                <option value="ADJUSTMENT">Manual Adjustments</option>
                <option value="BATCH_EDIT">Batch Edits</option>
                <option value="DEDUCTION">Treatment Deductions</option>
              </select>
            ) : (
              <select
                value={selectedDoctorFilter}
                onChange={(e) => setSelectedDoctorFilter(e.target.value)}
                className="unified-select"
              >
                <option value="All">All Doctors</option>
                {doctorsList.map((doc) => (
                  <option key={doc} value={doc}>{doc}</option>
                ))}
              </select>
            )}
          </div>
        </div>

        {activeTab === 'ledger' ? (
          filteredMovements.length > 0 ? (
            <div className="inv-sheet-container" style={{ border: 'none', borderRadius: 0, boxShadow: 'none' }}>
              <table className="inv-sheet-table" style={{ width: '100%', minWidth: '960px' }}>
                <thead>
                  <tr>
                    <th style={{ width: '15%' }}>When</th>
                    <th style={{ width: '14%' }}>Movement Type</th>
                    <th style={{ width: '21%' }}>Item & Batch</th>
                    <th style={{ width: '16%' }}>Stock Change</th>
                    <th style={{ width: '20%' }}>Reason</th>
                    <th style={{ width: '14%' }}>Changed By</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredMovements.map((mov) => {
                    const meta = MOVEMENT_TYPE_META[mov.movementType] || {
                      label: mov.movementType,
                      className: 'mov-badge-edit'
                    }
                    const isPositive = mov.quantityDelta > 0
                    const isNegative = mov.quantityDelta < 0
                    const deltaLabel =
                      mov.quantityDelta > 0
                        ? `+${mov.quantityDelta}`
                        : `${mov.quantityDelta}`

                    return (
                      <tr key={mov.id} className="inv-sheet-row">
                        <td style={{ verticalAlign: 'top', paddingTop: '14px' }}>
                          <div className="audit-ref-date" style={{ marginTop: 0, fontWeight: 600, color: 'var(--text-strong, #0f172a)' }}>
                            {formatDate(mov.createdAt)}
                          </div>
                          <div className="audit-ref-badge" style={{ marginTop: '4px' }}>
                            {mov.id.slice(0, 12)}
                          </div>
                        </td>

                        <td style={{ verticalAlign: 'top', paddingTop: '14px' }}>
                          <span className={`mov-type-badge ${meta.className}`}>
                            {meta.label}
                          </span>
                          {mov.metadata?.expiredBatchOverride && (
                            <div style={{ marginTop: '4px' }}>
                              <span className="mov-type-badge mov-badge-adjustment">
                                Expired Override
                              </span>
                            </div>
                          )}
                        </td>

                        <td style={{ verticalAlign: 'top', paddingTop: '14px' }}>
                          <div className="audit-proc-name" style={{ fontSize: '13px' }}>
                            {mov.itemName}
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginTop: '4px', flexWrap: 'wrap' }}>
                            <span style={{ fontSize: '11.5px', color: 'var(--text-muted, #64748b)' }}>
                              {mov.itemSku}
                            </span>
                            <span className="audit-mat-batch">
                              {mov.batchNumber}
                            </span>
                          </div>
                        </td>

                        <td style={{ verticalAlign: 'top', paddingTop: '14px' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                            <span
                              className={`mov-delta-pill ${
                                isPositive
                                  ? 'is-positive'
                                  : isNegative
                                    ? 'is-negative'
                                    : 'is-neutral'
                              }`}
                            >
                              {isPositive ? <ArrowUpRight size={12} /> : isNegative ? <ArrowDownRight size={12} /> : <Layers size={12} />}
                              {deltaLabel} {mov.unit}
                            </span>
                          </div>
                          <div style={{ fontSize: '12px', color: 'var(--text-muted, #64748b)', marginTop: '5px' }}>
                            Batch: <strong>{mov.previousQty}</strong> &rarr; <strong>{mov.newQty}</strong> {mov.unit}
                          </div>
                          {mov.itemPreviousQty !== null &&
                            mov.itemPreviousQty !== undefined &&
                            mov.itemNewQty !== null &&
                            mov.itemNewQty !== undefined && (
                              <div style={{ fontSize: '11px', color: 'var(--text-faint, #94a3b8)', marginTop: '2px' }}>
                                Total: {mov.itemPreviousQty} &rarr; {mov.itemNewQty}
                              </div>
                            )}
                        </td>

                        <td style={{ verticalAlign: 'top', paddingTop: '14px' }}>
                          <div style={{ fontSize: '13px', color: 'var(--text, #334155)', lineHeight: 1.45 }}>
                            {mov.reason}
                          </div>
                        </td>

                        <td style={{ verticalAlign: 'top', paddingTop: '14px' }}>
                          <div className="audit-confirm-name" style={{ fontSize: '13px' }}>
                            {mov.actorName}
                          </div>
                          {mov.actorRole && (
                            <div style={{ fontSize: '11px', color: 'var(--text-muted, #64748b)', marginTop: '2px' }}>
                              {mov.actorRole}
                            </div>
                          )}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="audit-empty-box">
              <div className="audit-empty-icon-wrap">
                <History size={22} />
              </div>
              <h3 className="audit-empty-title">
                No stock movements recorded yet
              </h3>
              <p className="audit-empty-desc">
                Receipts, manual adjustments, batch edits, opening stock, and treatment deductions will appear here automatically.
              </p>
            </div>
          )
        ) : filteredLogs.length > 0 ? (
          <div className="inv-sheet-container" style={{ border: 'none', borderRadius: 0, boxShadow: 'none' }}>
            <table className="inv-sheet-table" style={{ width: '100%', minWidth: '960px' }}>
              <thead>
                <tr>
                  <th style={{ width: '14%' }}>Audit Ref & Date</th>
                  <th style={{ width: '18%' }}>Procedure & Patient</th>
                  <th style={{ width: '13%' }}>Doctor</th>
                  <th style={{ width: '44%' }}>Items Used</th>
                  <th style={{ width: '6%' }}>Wastage</th>
                  <th style={{ width: '11%' }}>Confirmed By</th>
                </tr>
              </thead>
              <tbody>
                {filteredLogs.map((log) => {
                  const logWastage = log.materials.reduce((s, m) => s + m.wastageQty, 0)

                  return (
                    <tr key={log.id} className="inv-sheet-row">
                      <td style={{ verticalAlign: 'top', paddingTop: '16px' }}>
                        <div className="audit-ref-badge">
                          {log.id}
                        </div>
                        <div className="audit-ref-date">
                          {formatDate(log.timestamp)}
                        </div>
                      </td>

                      <td style={{ verticalAlign: 'top', paddingTop: '16px' }}>
                        <div className="audit-proc-name">
                          {log.procedureName}
                        </div>
                        <div className="audit-patient-sub">
                          <span className="audit-patient-label">Patient:</span>
                          <span className="audit-patient-name">{log.patientName}</span>
                        </div>
                      </td>

                      <td style={{ verticalAlign: 'top', paddingTop: '16px' }}>
                        <span className="audit-doc-name">
                          {log.doctorName}
                        </span>
                      </td>

                      <td style={{ verticalAlign: 'top', paddingTop: '14px' }}>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
                          {log.materials.map((m, idx) => {
                            const hasBatchSplits = Array.isArray(m.batchDeductions) && m.batchDeductions.length > 0
                            const batchSummary = hasBatchSplits
                              ? m.batchDeductions!
                                  .map((bd) => `${bd.batchNumber} (-${bd.deductedQty})`)
                                  .join(', ')
                              : m.batchNumber
                            return (
                              <div
                                key={`${m.itemId}-${idx}`}
                                className="audit-mat-row"
                              >
                                <span
                                  className="audit-mat-name"
                                  title={m.name}
                                >
                                  {m.name}
                                </span>
                                <span className="audit-mat-qty">
                                  {m.confirmedQty} {m.unit}
                                </span>
                                <span className="audit-mat-batch">
                                  {batchSummary}
                                </span>
                              </div>
                            )
                          })}
                        </div>
                      </td>

                      <td style={{ verticalAlign: 'top', paddingTop: '16px' }}>
                        {logWastage > 0 ? (
                          <span className="audit-wastage-badge">
                            {logWastage} {logWastage === 1 ? 'unit' : 'units'}
                          </span>
                        ) : (
                          <span className="audit-wastage-none">None</span>
                        )}
                      </td>

                      <td style={{ verticalAlign: 'top', paddingTop: '16px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                          <div className="audit-confirm-check">
                            <CheckCircle2 size={12} />
                          </div>
                          <span className="audit-confirm-name">{log.confirmedBy}</span>
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="audit-empty-box">
            <div className="audit-empty-icon-wrap">
              <History size={22} />
            </div>
            <h3 className="audit-empty-title">
              No audit records found
            </h3>
            <p className="audit-empty-desc">
              No consumption records matched your search criteria. Try adjusting filters or confirm a treatment from the Items page.
            </p>
          </div>
        )}
      </div>
    </section>
  )
}

export default MovementsPage
