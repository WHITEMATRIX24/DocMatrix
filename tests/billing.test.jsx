import { browserSessionStorage } from '@/services/browserStorage';
import React from 'react'
import { describe, it, expect, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import App from '@/App'
import { createItemisedInvoice, invoiceBalance, recordInvoicePayment, refundInvoicePayment, voidInvoiceRecord, resetStoreForTesting, getClinicSnapshot, savePatient } from '@/services/clinicStore'
import { findPatient, summarizePaymentsByMode } from '@/pages/billing/BillingShared'
import BillingOverviewPage from '@/pages/billing/BillingOverviewPage'
import { DailyCollectionPage } from '@/pages/billing/DailyCollectionPage'
import { toFrontendMode } from '@/services/billingApi'

describe('Billing workspace', () => {
  beforeEach(() => {
    browserSessionStorage.clear()
    browserSessionStorage.setItem('docmatrix-demo-session', 'usr-101')
    resetStoreForTesting()
  })

  it.each([['/billing/price-list', 'bill.price-list'], ['/billing/expenses', 'bill.expenses']])('opens the existing MVP billing route %s', async (route, feature) => {
    render(<MemoryRouter initialEntries={[route]}><App /></MemoryRouter>)
    expect(await screen.findByTestId(`feature-page-${feature}`, {}, { timeout: 15000 })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Prices' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Expenses' })).toBeInTheDocument()
  })

  it('computes itemised totals with GST only on cosmetic lines and tracks part payments', () => {
    const inv = createItemisedInvoice({
      patientId: 'pt-1001',
      items: [
        { id: 'a', name: 'Scaling', qty: 1, unitPrice: 1200, discount: 200, gstRate: 0 },
        { id: 'b', name: 'Whitening', qty: 1, unitPrice: 8000, discount: 0, gstRate: 18 },
      ],
      upfrontPayment: { amount: 5000, mode: 'UPI' },
    })
    expect(inv.subtotal).toBe(9200)
    expect(inv.discountTotal).toBe(200)
    expect(inv.taxTotal).toBe(1440)
    expect(inv.amount).toBe(10440)
    expect(inv.status).toBe('Partial')
    expect(invoiceBalance(inv)).toBe(5440)

    const paid = recordInvoicePayment(inv.id, { amount: 99999, mode: 'Cash' })
    expect(paid.status).toBe('Paid')
    expect(invoiceBalance(paid)).toBe(0)
    expect(paid.payments.reduce((s, p) => s + p.amount, 0)).toBe(10440)
  })

  it('shows Billing as a single sidebar link that opens the tabbed workspace', async () => {
    render(
      <MemoryRouter initialEntries={['/billing']}>
        <App />
      </MemoryRouter>
    )
    const link = screen.getByTestId('sidebar-link-area-billing')
    expect(link).toHaveAttribute('aria-current', 'page')
    expect(screen.queryByTestId('sidebar-link-bill.dues')).not.toBeInTheDocument()

    const tabs = await screen.findByRole('navigation', { name: 'Billing sections' })
    for (const name of ['Overview', 'Invoices', 'Dues', 'Collection', 'Payments', 'Prices', 'Expenses']) {
      expect(within(tabs).getByRole('button', { name: new RegExp(name) })).toBeInTheDocument()
    }
    expect(await screen.findByTestId('feature-page-bill.overview')).toBeInTheDocument()
  })

  it('creates an itemised invoice with a part payment from the composer', async () => {
    const pat = savePatient({
      name: 'Asha',
      firstName: 'Asha',
      phone: '9876543210',
      mobile: '9876543210',
      age: '30',
      gender: 'Female',
    })
    render(
      <MemoryRouter initialEntries={[`/billing/invoices/new?patientId=${pat.id}`]}>
        <App />
      </MemoryRouter>
    )
    await screen.findByTestId('feature-page-bill.invoice-new')
    fireEvent.change(screen.getByLabelText('Add service'), { target: { value: 'trt-2' } })
    expect(screen.getByDisplayValue('Ultrasonic Scaling & Polishing')).toBeInTheDocument()

    fireEvent.click(screen.getByLabelText('Collect payment now'))
    const amount = screen.getByRole('spinbutton', { name: 'Amount' })
    fireEvent.change(amount, { target: { value: '500' } })
    fireEvent.click(screen.getByRole('button', { name: /Create invoice/ }))

    await waitFor(() => {
      const created = getClinicSnapshot().invoices[0]
      expect(created.items).toHaveLength(1)
      expect(created.amount).toBe(1200)
      expect(created.status).toBe('Partial')
      expect(invoiceBalance(created)).toBe(700)
    })
    // Lands on the invoice list with the new invoice's drawer open
    expect(await screen.findByRole('dialog', { name: /Invoice INV-/ }, { timeout: 5000 })).toBeInTheDocument()
  })

  it('supports payment refunds, voiding unpaid invoices, and backendId patient lookup', async () => {
    const inv = createItemisedInvoice({
      patientId: 'pt-1001',
      items: [{ id: 'a', name: 'Scaling', qty: 1, unitPrice: 1200, discount: 0, gstRate: 0 }],
      upfrontPayment: { amount: 1200, mode: 'UPI' },
    })
    expect(inv.status).toBe('Paid')
    expect(invoiceBalance(inv)).toBe(0)

    const pmtId = inv.payments[0].id
    const afterPartialRefund = await refundInvoicePayment(inv.id, pmtId, { amount: 500, reason: 'Discount adjustment' })
    expect(afterPartialRefund.status).toBe('Partial')
    expect(invoiceBalance(afterPartialRefund)).toBe(500)

    const afterRemainingRefund = await refundInvoicePayment(inv.id, pmtId, 700, 'Full reversal')
    expect(afterRemainingRefund.status).toBe('Unpaid')
    expect(invoiceBalance(afterRemainingRefund)).toBe(1200)

    const voided = await voidInvoiceRecord(inv.id, 'Duplicate entry')
    expect(voided.status).toBe('Void')
    expect(invoiceBalance(voided)).toBe(0)

    const pts = [{ id: 'pt-1001', backendId: 'uuid-backend-123', name: 'Asha' }]
    expect(findPatient(pts, 'pt-1001')?.name).toBe('Asha')
    expect(findPatient(pts, 'uuid-backend-123')?.name).toBe('Asha')
  })

  it('categorizes UPI, NET_BANKING, CHEQUE, and unknown payment modes separately in Billing Overview, Daily Collection, and shared helpers', async () => {
    expect(toFrontendMode('UPI')).toBe('UPI')
    expect(toFrontendMode('NET_BANKING')).toBe('Net Banking')
    expect(toFrontendMode('CHEQUE')).toBe('Cheque')
    expect(toFrontendMode('INSURANCE_WALLET')).toBe('INSURANCE_WALLET')

    const { byMode, extraModes } = summarizePaymentsByMode([
      { mode: 'UPI', amount: 1000 },
      { mode: 'NET_BANKING', amount: 2500 },
      { mode: 'CHEQUE', amount: 3500 },
      { mode: 'INSURANCE_WALLET', amount: 750 },
    ])
    expect(byMode.UPI).toEqual({ amount: 1000, count: 1 })
    expect(byMode['Net Banking']).toEqual({ amount: 2500, count: 1 })
    expect(byMode.Cheque).toEqual({ amount: 3500, count: 1 })
    expect(byMode.INSURANCE_WALLET).toEqual({ amount: 750, count: 1 })
    expect(extraModes).toEqual(['INSURANCE_WALLET'])

    createItemisedInvoice({
      patientId: 'pt-1001',
      items: [{ id: 'a', name: 'Scaling', qty: 1, unitPrice: 7750, discount: 0, gstRate: 0 }],
      upfrontPayment: { amount: 1000, mode: 'UPI' },
    })
    const inv2 = createItemisedInvoice({
      patientId: 'pt-1001',
      items: [{ id: 'b', name: 'Crown', qty: 1, unitPrice: 6750, discount: 0, gstRate: 0 }],
      upfrontPayment: { amount: 2500, mode: 'Net Banking' },
    })
    recordInvoicePayment(inv2.id, { amount: 3500, mode: 'Cheque' })
    recordInvoicePayment(inv2.id, { amount: 750, mode: 'INSURANCE_WALLET' })

    const { unmount } = render(
      <MemoryRouter>
        <BillingOverviewPage />
      </MemoryRouter>,
    )
    const overview = screen.getByTestId('feature-page-bill.overview')
    expect(within(overview).getByText('Net Banking').closest('.bill-mode-bar')).toHaveTextContent('₹2,500')
    expect(within(overview).getByText('Cheque').closest('.bill-mode-bar')).toHaveTextContent('₹3,500')
    expect(within(overview).getByText('UPI').closest('.bill-mode-bar')).toHaveTextContent('₹1,000')
    expect(within(overview).getByText('INSURANCE_WALLET').closest('.bill-mode-bar')).toHaveTextContent('₹750')
    unmount()

    render(
      <MemoryRouter>
        <DailyCollectionPage />
      </MemoryRouter>,
    )
    const collection = screen.getByTestId('feature-page-bill.collection')
    const modeCards = collection.querySelector('.bill-mode-cards')
    expect(within(modeCards).getByText('Net Banking').closest('.bill-mode-card')).toHaveTextContent('₹2,500')
    expect(within(modeCards).getByText('Cheque').closest('.bill-mode-card')).toHaveTextContent('₹3,500')
    expect(within(modeCards).getByText('UPI').closest('.bill-mode-card')).toHaveTextContent('₹1,000')
    expect(within(modeCards).getByText('INSURANCE_WALLET').closest('.bill-mode-card')).toHaveTextContent('₹750')
  })
})
