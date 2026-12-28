import React, { useMemo, useState } from 'react'
import { Ban, History, Pencil, Plus, WalletCards, X } from 'lucide-react'
import type { PaymentMode } from '@/services/clinicStore'
import {
  EXPENSE_CATEGORIES,
  addExpense,
  updateExpense,
  voidExpense,
  useBillingData,
  type ExpenseCategory,
  type ExpenseRecord,
} from '@/services/billingStore'
import { getCurrentUser } from '@/services/authService'
import { canManageExpenses } from '@/services/billingPermissions'
import { PAYMENT_MODES, inr, localDate, prettyDate } from './BillingShared'

export const ExpensesPage: React.FC = () => {
  const { expenses, history } = useBillingData()
  const [month, setMonth] = useState(localDate().slice(0, 7))
  const [date, setDate] = useState(localDate())
  const [category, setCategory] = useState<ExpenseCategory>('Dental supplies')
  const [description, setDescription] = useState('')
  const [vendor, setVendor] = useState('')
  const [amount, setAmount] = useState('')
  const [mode, setMode] = useState<PaymentMode>('Cash')
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [editingExpense, setEditingExpense] = useState<{
    id: string
    date: string
    category: ExpenseCategory
    description: string
    vendor: string
    amount: string
    mode: PaymentMode
    reason: string
  } | null>(null)
  const [editError, setEditError] = useState<string | null>(null)
  const [isSavingEdit, setIsSavingEdit] = useState(false)

  const [voidTarget, setVoidTarget] = useState<ExpenseRecord | null>(null)
  const [voidReason, setVoidReason] = useState('')
  const [voidError, setVoidError] = useState<string | null>(null)
  const [isVoiding, setIsVoiding] = useState(false)

  const [showHistory, setShowHistory] = useState(false)

  const currentUser = getCurrentUser()
  const canManage = canManageExpenses(currentUser?.role)

  const monthRows = useMemo(
    () =>
      expenses
        .filter((e) => e.date.startsWith(month))
        .sort((a, b) => b.date.localeCompare(a.date)),
    [expenses, month],
  )
  const activeMonthRows = useMemo(
    () => monthRows.filter((e) => e.status !== 'VOID'),
    [monthRows],
  )
  const monthTotal = activeMonthRows.reduce((s, e) => s + e.amount, 0)
  const byCategory = useMemo(() => {
    const map = new Map<string, number>()
    activeMonthRows.forEach((e) => map.set(e.category, (map.get(e.category) || 0) + e.amount))
    return [...map.entries()].sort((a, b) => b[1] - a[1])
  }, [activeMonthRows])

  const expenseHistory = useMemo(
    () => history.filter((h) => h.entityType === 'EXPENSE'),
    [history],
  )

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    const value = Number(amount)
    if (!(value > 0) || !description.trim() || isSubmitting) return
    setIsSubmitting(true)
    setError(null)
    try {
      await addExpense({
        date,
        category,
        description: description.trim(),
        vendor: vendor.trim() || undefined,
        amount: value,
        mode,
      })
      setDescription('')
      setVendor('')
      setAmount('')
      if (!date.startsWith(month)) setMonth(date.slice(0, 7))
    } catch (err: any) {
      setError(err?.message || 'Failed to record expense.')
    } finally {
      setIsSubmitting(false)
    }
  }

  const startEdit = (e: ExpenseRecord) => {
    setEditError(null)
    setVoidTarget(null)
    setEditingExpense({
      id: e.id,
      date: e.date,
      category: e.category,
      description: e.description,
      vendor: e.vendor || '',
      amount: String(e.amount),
      mode: e.mode,
      reason: '',
    })
  }

  const submitEdit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!editingExpense || isSavingEdit) return
    const nextAmt = Number(editingExpense.amount)
    if (!(nextAmt > 0) || !editingExpense.description.trim()) {
      setEditError('Description and a positive amount are required.')
      return
    }
    if (!editingExpense.reason.trim()) {
      setEditError('Please enter a reason for changing this expense.')
      return
    }
    setIsSavingEdit(true)
    setEditError(null)
    try {
      await updateExpense(editingExpense.id, {
        date: editingExpense.date,
        category: editingExpense.category,
        description: editingExpense.description.trim(),
        vendor: editingExpense.vendor.trim(),
        amount: nextAmt,
        mode: editingExpense.mode,
        reason: editingExpense.reason.trim(),
      })
      setEditingExpense(null)
    } catch (err: any) {
      setEditError(err?.message || 'Failed to update expense.')
    } finally {
      setIsSavingEdit(false)
    }
  }

  const submitVoid = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!voidTarget || isVoiding) return
    if (!voidReason.trim()) {
      setVoidError('Please enter a reason for voiding this expense.')
      return
    }
    setIsVoiding(true)
    setVoidError(null)
    try {
      await voidExpense(voidTarget.id, voidReason.trim())
      setVoidTarget(null)
      setVoidReason('')
    } catch (err: any) {
      setVoidError(err?.message || 'Failed to void expense.')
    } finally {
      setIsVoiding(false)
    }
  }

  return (
    <div className="bill-page" data-testid="feature-page-bill.expenses">
      {canManage && (
        <form className="bill-card bill-expense-form" onSubmit={submit}>
          <h2 className="bill-section-title">Add expense</h2>
          <div className="bill-form-grid">
            <label className="bill-field">Date<input type="date" value={date} max={localDate()} onChange={(e) => setDate(e.target.value)} required /></label>
            <label className="bill-field">Category
              <select value={category} onChange={(e) => setCategory(e.target.value as ExpenseCategory)}>
                {EXPENSE_CATEGORIES.map((c) => <option key={c}>{c}</option>)}
              </select>
            </label>
            <label className="bill-field bill-span-2">What for<input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="e.g. Composite kit refill" required /></label>
            <label className="bill-field">Paid to <span className="bill-optional">optional</span><input value={vendor} onChange={(e) => setVendor(e.target.value)} placeholder="Vendor / lab" /></label>
            <label className="bill-field">Amount ₹<input type="number" min="1" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} required /></label>
            <div className="bill-field">Paid by
              <div className="bill-mode-group">
                {PAYMENT_MODES.map(({ id, icon: Icon }) => (
                  <label key={id} className={`bill-mode${mode === id ? ' is-on' : ''}`}>
                    <input type="radio" name="expmode" checked={mode === id} onChange={() => setMode(id)} />
                    <Icon size={14} /> {id}
                  </label>
                ))}
              </div>
            </div>
            <div className="bill-field bill-form-submit">
              {error && <p className="bill-error" role="alert">{error}</p>}
              <button type="submit" className="patient-intake-primary" disabled={isSubmitting}>
                <Plus size={15} /> {isSubmitting ? 'Adding...' : 'Add expense'}
              </button>
            </div>
          </div>
        </form>
      )}

      {editingExpense && (
        <form className="bill-card bill-service-form" onSubmit={submitEdit} aria-label="Edit expense">
          <header className="bill-card-head">
            <h2>Edit expense</h2>
            <button type="button" className="bill-icon-btn" onClick={() => setEditingExpense(null)} aria-label="Close edit expense"><X size={16} /></button>
          </header>
          <div className="bill-form-grid">
            <label className="bill-field">Edit date<input type="date" value={editingExpense.date} onChange={(e) => setEditingExpense({ ...editingExpense, date: e.target.value })} required /></label>
            <label className="bill-field">Edit category
              <select value={editingExpense.category} onChange={(e) => setEditingExpense({ ...editingExpense, category: e.target.value as ExpenseCategory })}>
                {EXPENSE_CATEGORIES.map((c) => <option key={c}>{c}</option>)}
              </select>
            </label>
            <label className="bill-field bill-span-2">Edit description<input value={editingExpense.description} onChange={(e) => setEditingExpense({ ...editingExpense, description: e.target.value })} required /></label>
            <label className="bill-field">Edit vendor<input value={editingExpense.vendor} onChange={(e) => setEditingExpense({ ...editingExpense, vendor: e.target.value })} /></label>
            <label className="bill-field">Edit amount ₹<input type="number" min="1" step="0.01" value={editingExpense.amount} onChange={(e) => setEditingExpense({ ...editingExpense, amount: e.target.value })} required /></label>
            <label className="bill-field bill-span-2">
              Reason for change *
              <input
                value={editingExpense.reason}
                onChange={(e) => {
                  setEditingExpense({ ...editingExpense, reason: e.target.value })
                  if (editError) setEditError(null)
                }}
                placeholder="e.g. Supplier invoice updated from ₹1,000 to ₹1,500 after GST"
              />
            </label>
          </div>
          {editError && <p className="bill-error" role="alert">{editError}</p>}
          <footer className="bill-dialog-foot">
            <button type="button" className="patient-intake-secondary" onClick={() => setEditingExpense(null)}>Cancel</button>
            <button type="submit" className="patient-intake-primary" disabled={isSavingEdit}>
              {isSavingEdit ? 'Saving...' : 'Save expense changes'}
            </button>
          </footer>
        </form>
      )}

      {voidTarget && (
        <form className="bill-card bill-service-form" onSubmit={submitVoid} aria-label="Void expense">
          <header className="bill-card-head">
            <h2>Void expense &middot; {voidTarget.description}</h2>
            <button type="button" className="bill-icon-btn" onClick={() => setVoidTarget(null)} aria-label="Close void expense"><X size={16} /></button>
          </header>
          <p className="bill-muted" style={{ marginBottom: '10px' }}>
            Expenses are never permanently deleted. Voiding keeps {inr(voidTarget.amount)} in financial history while excluding it from active totals.
          </p>
          <label className="bill-field">
            Reason for voiding *
            <input
              value={voidReason}
              onChange={(e) => {
                setVoidReason(e.target.value)
                if (voidError) setVoidError(null)
              }}
              placeholder="e.g. Duplicate entry or cancelled supplier order"
            />
          </label>
          {voidError && <p className="bill-error" role="alert">{voidError}</p>}
          <footer className="bill-dialog-foot">
            <button type="button" className="patient-intake-secondary" onClick={() => setVoidTarget(null)}>Cancel</button>
            <button type="submit" className="ivd-btn ivd-btn-danger" disabled={isVoiding}>
              {isVoiding ? 'Voiding...' : 'Confirm Void Expense'}
            </button>
          </footer>
        </form>
      )}

      <div className="bill-toolbar">
        <label className="bill-month">
          Month <input type="month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} />
        </label>
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
          <p className="bill-summary-line">
            {activeMonthRows.length} active expense{activeMonthRows.length === 1 ? '' : 's'} · <strong>{inr(monthTotal)}</strong>
          </p>
          <button
            type="button"
            className="patient-intake-secondary bill-btn-sm"
            onClick={() => setShowHistory((s) => !s)}
          >
            <History size={14} /> {showHistory ? 'Hide History' : `Change History (${expenseHistory.length})`}
          </button>
        </div>
      </div>

      {showHistory && (
        <section className="bill-card" style={{ marginBottom: '16px' }}>
          <h2 className="bill-section-title">Expense Change History</h2>
          {expenseHistory.length > 0 ? (
            <div className="bill-table-wrap">
              <table className="bill-table">
                <thead>
                  <tr>
                    <th>When</th>
                    <th>Expense</th>
                    <th>Action</th>
                    <th>Previous &rarr; New</th>
                    <th>Reason</th>
                    <th>Changed By</th>
                  </tr>
                </thead>
                <tbody>
                  {expenseHistory.map((h) => (
                    <tr key={h.id}>
                      <td>{prettyDate(h.createdAt)}</td>
                      <td>{h.entityReference || h.entityId}</td>
                      <td><span className="bill-pill bill-pill-mode">{h.action}</span></td>
                      <td>
                        {h.previousValues?.amount !== undefined && h.newValues?.amount !== undefined
                          ? `${inr(Number(h.previousValues.amount))} \u2192 ${inr(Number(h.newValues.amount))}`
                          : h.newValues?.amount !== undefined
                            ? inr(Number(h.newValues.amount))
                            : 'Recorded'}
                      </td>
                      <td>{h.reason}</td>
                      <td>{h.actorName}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="bill-muted">No expense edits or voids recorded yet.</p>
          )}
        </section>
      )}

      {byCategory.length > 0 && monthTotal > 0 && (
        <div className="bill-cat-bars">
          {byCategory.map(([cat, value]) => (
            <div key={cat} className="bill-mode-bar">
              <span>{cat}</span>
              <div className="bill-bar-track"><div className="bill-bar-fill bill-bar-fill-alt" style={{ width: `${(value / monthTotal) * 100}%` }} /></div>
              <strong>{inr(value)}</strong>
            </div>
          ))}
        </div>
      )}

      {monthRows.length ? (
        <div className="bill-table-wrap">
          <table className="bill-table">
            <thead><tr><th>Date</th><th>Category</th><th>Details</th><th>Mode</th><th className="r">Amount</th><th /></tr></thead>
            <tbody>
              {monthRows.map((e) => {
                const isVoid = e.status === 'VOID'
                return (
                  <tr key={e.id} style={isVoid ? { opacity: 0.72 } : undefined}>
                    <td>{prettyDate(e.date)}</td>
                    <td>{e.category}</td>
                    <td>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                        <span style={isVoid ? { textDecoration: 'line-through' } : undefined}>{e.description}</span>
                        {isVoid && <span className="bill-pill bill-pill-void">Void</span>}
                      </div>
                      {e.vendor && <small className="bill-sub">{e.vendor}</small>}
                      {isVoid && e.voidReason && (
                        <small className="bill-sub">Void reason: {e.voidReason}</small>
                      )}
                    </td>
                    <td>{e.mode}</td>
                    <td className="r">
                      <strong style={isVoid ? { textDecoration: 'line-through' } : undefined}>
                        {inr(e.amount)}
                      </strong>
                    </td>
                    <td className="r">
                      {canManage && !isVoid && (
                        <div style={{ display: 'inline-flex', gap: '6px' }}>
                          <button
                            type="button"
                            className="bill-icon-btn"
                            aria-label={`Edit ${e.description}`}
                            onClick={() => startEdit(e)}
                          >
                            <Pencil size={14} />
                          </button>
                          <button
                            type="button"
                            className="bill-icon-btn"
                            aria-label={`Void ${e.description}`}
                            onClick={() => {
                              setEditingExpense(null)
                              setVoidError(null)
                              setVoidReason('')
                              setVoidTarget(e)
                            }}
                          >
                            <Ban size={14} />
                          </button>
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
        <div className="bill-empty">
          <WalletCards size={22} />
          <h2>No expenses this month</h2>
          <p>Log lab bills, supplies, rent and salaries to see the clinic's real net.</p>
        </div>
      )}
    </div>
  )
}

export default ExpensesPage
