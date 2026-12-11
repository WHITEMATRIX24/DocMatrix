import React, { useEffect, useMemo, useState } from 'react'
import { ChevronLeft, ChevronRight, Printer } from 'lucide-react'
import { isAuthenticatedClinic, isDemoSession, useClinicData } from '@/services/clinicStore'
import { billingApi } from '@/services/billingApi'
import { PAYMENT_MODES, getPaymentModeIcon, inr, localDate, normalizePaymentModeLabel, patientLabel, summarizePaymentsByMode, usePayments } from './BillingShared'

const shiftDate = (date: string, days: number) => {
  const d = new Date(`${date}T00:00:00`)
  d.setDate(d.getDate() + days)
  return localDate(d.toISOString())
}

export const DailyCollectionPage: React.FC = () => {
  const { invoices, patients } = useClinicData()
  const payments = usePayments(invoices)
  const [date, setDate] = useState(localDate())
  const isToday = date === localDate()
  const [serverDaily, setServerDaily] = useState<{
    netCollections: number
    byMode: Record<string, { payments?: number; refunds?: number; net?: number }>
    payments?: Array<any>
  } | null>(null)

  useEffect(() => {
    if (!isAuthenticatedClinic() || isDemoSession()) {
      setServerDaily(null)
      return
    }
    let active = true
    billingApi.getDailyCollections({ date }).then((res) => {
      if (active && res && typeof res.netCollections === 'number') {
        setServerDaily(res)
      }
    }).catch(() => {
      if (active) setServerDaily(null)
    })
    return () => { active = false }
  }, [date, invoices.length])

  const dayPayments = useMemo(() => {
    if (serverDaily?.payments && Array.isArray(serverDaily.payments)) {
      return serverDaily.payments.map((p: any) => ({
        id: p.id,
        invoiceId: p.invoiceNumber || p.invoiceId,
        patientId: p.patientId || p.invoice?.patientId || '',
        amount: p.type === 'REFUND' ? -Math.abs(Number(p.amount || 0)) : Number(p.amount || 0),
        mode: normalizePaymentModeLabel(p.mode),
        reference: p.reference || undefined,
        receivedAt: p.receivedAt,
      }))
    }
    return payments.filter((p) => localDate(p.receivedAt) === date)
  }, [payments, date, serverDaily])

  const { byMode, extraModes } = useMemo(() => {
    const summary = summarizePaymentsByMode(dayPayments)
    if (serverDaily?.byMode && dayPayments.length === 0) {
      for (const [rawKey, entry] of Object.entries(serverDaily.byMode)) {
        const key = normalizePaymentModeLabel(rawKey)
        if (!summary.byMode[key]) {
          summary.byMode[key] = { amount: 0, count: 0 }
          summary.extraModes.push(key)
        }
        summary.byMode[key].amount = Number(entry?.net ?? entry?.payments ?? 0)
      }
    }
    return summary
  }, [dayPayments, serverDaily])
  const modeEntries = [
    ...PAYMENT_MODES.map(({ id, icon }) => ({ id, icon })),
    ...extraModes.map((id) => ({ id, icon: getPaymentModeIcon(id) })),
  ]

  const total = dayPayments.reduce((s, p) => s + p.amount, 0)

  return (
    <div className="bill-page bill-printable" data-testid="feature-page-bill.collection">
      <div className="bill-toolbar">
        <div className="bill-date-nav">
          <button className="bill-icon-btn" onClick={() => setDate(shiftDate(date, -1))} aria-label="Previous day"><ChevronLeft size={16} /></button>
          <input type="date" value={date} max={localDate()} onChange={(e) => e.target.value && setDate(e.target.value)} aria-label="Collection date" />
          <button className="bill-icon-btn" onClick={() => setDate(shiftDate(date, 1))} disabled={isToday} aria-label="Next day"><ChevronRight size={16} /></button>
          {!isToday && <button className="bill-link" onClick={() => setDate(localDate())}>Today</button>}
        </div>
        <button className="patient-intake-secondary" onClick={() => window.print()}><Printer size={15} /> Print cash-up</button>
      </div>

      <div className="bill-mode-cards">
        {modeEntries.map(({ id, icon: Icon }) => (
          <article key={id} className="bill-card bill-mode-card">
            <span className="bill-kpi-label"><Icon size={15} /> {id}</span>
            <strong>{inr(byMode[id].amount)}</strong>
            <small className="bill-sub">{byMode[id].count} payment{byMode[id].count === 1 ? '' : 's'}</small>
          </article>
        ))}
        <article className="bill-card bill-mode-card bill-mode-card-total">
          <span className="bill-kpi-label">Total collected</span>
          <strong>{inr(total)}</strong>
          <small className="bill-sub">Cash expected in drawer: {inr(byMode.Cash.amount)}</small>
        </article>
      </div>

      <article className="bill-card">
        <h2 className="bill-section-title">Received ({dayPayments.length})</h2>
        {dayPayments.length ? (
          <div className="bill-table-wrap">
          <table className="bill-table bill-table-compact">
            <tbody>
              {dayPayments.map((p) => (
                <tr key={p.id + p.invoiceId}>
                  <td>{new Date(p.receivedAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}</td>
                  <td>{patientLabel(patients, p.patientId)}<small className="bill-sub">{p.invoiceId}</small></td>
                  <td>{p.mode}{p.reference ? <small className="bill-sub">{p.reference}</small> : null}</td>
                  <td className="r">{inr(p.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        ) : <p className="bill-muted">No payments on this day.</p>}
      </article>
    </div>
  )
}

export default DailyCollectionPage
