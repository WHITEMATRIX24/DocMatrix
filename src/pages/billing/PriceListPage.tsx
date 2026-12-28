import React, { useMemo, useState } from 'react'
import { History, Pencil, Plus, Search, X } from 'lucide-react'
import { effectivePrice, gstRateFor, saveService, toggleServiceActive, useBillingData, type GstClass, type ServicePrice } from '@/services/billingStore'
import { getCurrentUser } from '@/services/authService'
import { canManageTariffs } from '@/services/billingPermissions'
import { inr, prettyDate } from './BillingShared'

type Draft = { id?: string; name: string; category: string; price: string; offerPrice: string; gstClass: GstClass; active: boolean; reason: string }

const blank: Draft = { name: '', category: 'General', price: '', offerPrice: '', gstClass: 'treatment', active: true, reason: '' }

const toDraft = (s: ServicePrice): Draft => ({
  id: s.id,
  name: s.name,
  category: s.category,
  price: String(s.price),
  offerPrice: s.offerPrice ? String(s.offerPrice) : '',
  gstClass: s.gstClass,
  active: s.active,
  reason: '',
})

export const PriceListPage: React.FC = () => {
  const { services, history } = useBillingData()
  const [query, setQuery] = useState('')
  const [draft, setDraft] = useState<Draft | null>(null)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [toggleError, setToggleError] = useState<string | null>(null)
  const [togglingId, setTogglingId] = useState<string | null>(null)
  const [showHistory, setShowHistory] = useState(false)
  const categories = useMemo(() => [...new Set(services.map((s) => s.category))].sort(), [services])
  const tariffHistory = useMemo(() => history.filter((h) => h.entityType === 'TARIFF'), [history])

  const currentUser = getCurrentUser()
  const canManage = canManageTariffs(currentUser?.role)

  const grouped = useMemo(() => {
    const q = query.trim().toLowerCase()
    const map = new Map<string, ServicePrice[]>()
    services
      .filter((s) => !q || s.name.toLowerCase().includes(q) || s.category.toLowerCase().includes(q))
      .forEach((s) => map.set(s.category, [...(map.get(s.category) || []), s]))
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]))
  }, [services, query])

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!draft || isSubmitting) return
    const price = Number(draft.price)
    const offer = Number(draft.offerPrice)
    if (!draft.name.trim() || !(price > 0)) return
    if (draft.id && !draft.reason.trim()) {
      setError('Please enter a reason for updating this service tariff.')
      return
    }
    setIsSubmitting(true)
    setError(null)
    try {
      await saveService({
        id: draft.id,
        name: draft.name.trim(),
        category: draft.category.trim() || 'General',
        price,
        offerPrice: offer > 0 && offer < price ? offer : undefined,
        gstClass: draft.gstClass,
        active: draft.active,
        reason: draft.reason.trim() || undefined,
      })
      setDraft(null)
    } catch (err: any) {
      setError(err?.message || 'Failed to save service tariff.')
    } finally {
      setIsSubmitting(false)
    }
  }

  const handleToggleActive = async (id: string) => {
    if (togglingId) return
    setTogglingId(id)
    setToggleError(null)
    try {
      await toggleServiceActive(id)
    } catch (err: any) {
      setToggleError(err?.message || 'Failed to update service availability.')
    } finally {
      setTogglingId(null)
    }
  }

  const offerInvalid = draft && Number(draft.offerPrice) > 0 && Number(draft.offerPrice) >= Number(draft.price)

  return (
    <div className="bill-page" data-testid="feature-page-bill.price-list">
      <div className="bill-toolbar">
        <label className="bill-search">
          <Search size={15} />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search services" />
        </label>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          <button
            type="button"
            className="patient-intake-secondary bill-btn-sm"
            onClick={() => setShowHistory((s) => !s)}
          >
            <History size={14} /> {showHistory ? 'Hide History' : `Tariff History (${tariffHistory.length})`}
          </button>
          {canManage && (
            <button className="patient-intake-primary" onClick={() => { setError(null); setDraft({ ...blank }) }}>
              <Plus size={15} /> Add service
            </button>
          )}
        </div>
      </div>

      {showHistory && (
        <section className="bill-card" style={{ marginBottom: '16px' }}>
          <h2 className="bill-section-title">Tariff Change History</h2>
          {tariffHistory.length > 0 ? (
            <div className="bill-table-wrap">
              <table className="bill-table">
                <thead>
                  <tr>
                    <th>When</th>
                    <th>Tariff</th>
                    <th>Action</th>
                    <th>Previous &rarr; New Fee</th>
                    <th>Reason</th>
                    <th>Changed By</th>
                  </tr>
                </thead>
                <tbody>
                  {tariffHistory.map((h) => (
                    <tr key={h.id}>
                      <td>{prettyDate(h.createdAt)}</td>
                      <td>{h.entityReference || h.entityId}</td>
                      <td><span className="bill-pill bill-pill-mode">{h.action}</span></td>
                      <td>
                        {h.previousValues?.standardFee !== undefined && h.newValues?.standardFee !== undefined
                          ? `${inr(Number(h.previousValues.standardFee))} \u2192 ${inr(Number(h.newValues.standardFee))}`
                          : h.newValues?.standardFee !== undefined
                            ? inr(Number(h.newValues.standardFee))
                            : 'Updated'}
                      </td>
                      <td>{h.reason}</td>
                      <td>{h.actorName}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="bill-muted">No tariff changes recorded yet.</p>
          )}
        </section>
      )}

      {draft && (
        <form className="bill-card bill-service-form" onSubmit={submit}>
          <header className="bill-card-head">
            <h2>{draft.id ? 'Edit service' : 'New service'}</h2>
            <button type="button" className="bill-icon-btn" onClick={() => setDraft(null)} aria-label="Cancel"><X size={16} /></button>
          </header>
          <div className="bill-form-grid">
            <label className="bill-field bill-span-2">Service name<input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} required autoFocus /></label>
            <label className="bill-field">Category
              <input list="bill-categories" value={draft.category} onChange={(e) => setDraft({ ...draft, category: e.target.value })} />
              <datalist id="bill-categories">{categories.map((c) => <option key={c} value={c} />)}</datalist>
            </label>
            <label className="bill-field">Price ₹<input type="number" min="1" step="0.01" value={draft.price} onChange={(e) => setDraft({ ...draft, price: e.target.value })} required /></label>
            <label className="bill-field">Offer price ₹ <span className="bill-optional">optional</span><input type="number" min="0" step="0.01" value={draft.offerPrice} onChange={(e) => setDraft({ ...draft, offerPrice: e.target.value })} /></label>
            <div className="bill-field">GST type
              <div className="bill-segment">
                <button type="button" className={draft.gstClass === 'treatment' ? 'is-on' : ''} onClick={() => setDraft({ ...draft, gstClass: 'treatment' })}>Treatment · exempt</button>
                <button type="button" className={draft.gstClass === 'cosmetic' ? 'is-on' : ''} onClick={() => setDraft({ ...draft, gstClass: 'cosmetic' })}>Cosmetic · 18%</button>
              </div>
            </div>
            {draft.id && (
              <label className="bill-field bill-span-2">
                Reason for tariff change *
                <input
                  value={draft.reason}
                  onChange={(e) => {
                    setDraft({ ...draft, reason: e.target.value })
                    if (error) setError(null)
                  }}
                  placeholder="e.g. Updated lab crown pricing from ₹1,000 to ₹1,500"
                />
              </label>
            )}
          </div>
          {offerInvalid && <p className="bill-error">Offer price must be lower than the regular price.</p>}
          {error && <p className="bill-error" role="alert">{error}</p>}
          <footer className="bill-dialog-foot">
            <button type="button" className="patient-intake-secondary" onClick={() => setDraft(null)} disabled={isSubmitting}>Cancel</button>
            <button type="submit" className="patient-intake-primary" disabled={Boolean(offerInvalid) || isSubmitting}>
              {isSubmitting ? 'Saving...' : 'Save service'}
            </button>
          </footer>
        </form>
      )}

      {toggleError && (
        <p className="bill-error" role="alert" style={{ marginBottom: '12px' }}>
          {toggleError}
        </p>
      )}

      {grouped.map(([category, list]) => (
        <section key={category} className="bill-card bill-price-group">
          <h2 className="bill-section-title">{category} <span className="bill-count">{list.length}</span></h2>
          <ul className="bill-price-list">
            {list.map((s) => {
              const price = effectivePrice(s)
              const rate = gstRateFor(s.gstClass)
              return (
                <li key={s.id} className={s.active ? '' : 'is-off'}>
                  <span className="bill-price-name">
                    <strong>{s.name}</strong>
                    <span className={`bill-pill ${s.gstClass === 'cosmetic' ? 'bill-pill-partial' : 'bill-pill-mode'}`}>{s.gstClass === 'cosmetic' ? 'Cosmetic · GST 18%' : 'Treatment · exempt'}</span>
                    {!s.active && <span className="bill-pill bill-pill-unpaid">Hidden</span>}
                  </span>
                  <span className="bill-price-amount">
                    {price < s.price && <s className="bill-muted">{inr(s.price)}</s>}
                    <strong>{inr(price)}</strong>
                    {rate > 0 && <small className="bill-sub">{inr(price * (1 + rate / 100))} incl. GST</small>}
                  </span>
                  {canManage && (
                    <span className="bill-price-actions">
                      <button className="bill-icon-btn" onClick={() => { setError(null); setDraft(toDraft(s)) }} aria-label={`Edit ${s.name}`}><Pencil size={14} /></button>
                      <label className="bill-switch" title={s.active ? 'Shown when billing' : 'Hidden from billing'}>
                        <input type="checkbox" checked={s.active} disabled={togglingId === s.id} onChange={() => handleToggleActive(s.id)} aria-label={`${s.name} available for billing`} />
                        <span />
                      </label>
                    </span>
                  )}
                </li>
              )
            })}
          </ul>
        </section>
      ))}
      {!grouped.length && <p className="bill-muted">No services match “{query}”.</p>}
    </div>
  )
}

export default PriceListPage
