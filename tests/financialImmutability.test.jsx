import React from 'react'
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import ExpensesPage from '@/pages/billing/ExpensesPage'
import PriceListPage from '@/pages/billing/PriceListPage'
import { clearBillingStore } from '@/services/billingStore'
import { browserLocalStorage, browserSessionStorage } from '@/services/browserStorage'

describe('Financial Immutability & Change History UI (Audit #3)', () => {
  beforeEach(() => {
    browserLocalStorage.clear()
    browserSessionStorage.clear()
    browserSessionStorage.setItem(
      'docmatrix_auth_user',
      JSON.stringify({
        id: 'acc-1',
        fullName: 'Audit Accountant',
        role: 'ACCOUNTANT',
        clinicId: 'clinic-1',
      }),
    )
    clearBillingStore()
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    browserLocalStorage.clear()
    browserSessionStorage.clear()
  })

  it('tracks ₹1,000 -> ₹1,500 expense edits and voids without deleting records', async () => {
    render(
      <MemoryRouter>
        <ExpensesPage />
      </MemoryRouter>,
    )

    fireEvent.change(screen.getByPlaceholderText(/Composite kit refill/i), {
      target: { value: 'Composite refill kit' },
    })
    fireEvent.change(screen.getByLabelText(/Amount/i), {
      target: { value: '1000' },
    })
    fireEvent.click(screen.getByRole('button', { name: /Add expense/i }))

    expect(await screen.findByText('Composite refill kit')).toBeInTheDocument()

    // Edit expense 1000 -> 1500
    fireEvent.click(screen.getByRole('button', { name: /Edit Composite refill kit/i }))
    const editForm = screen.getByRole('form', { name: /Edit expense/i })
    fireEvent.change(within(editForm).getByLabelText(/Edit amount/i), {
      target: { value: '1500' },
    })

    // Missing reason blocks submit
    fireEvent.click(within(editForm).getByRole('button', { name: /Save expense changes/i }))
    expect(await within(editForm).findByRole('alert')).toHaveTextContent(
      /Please enter a reason for changing this expense/i,
    )

    fireEvent.change(within(editForm).getByPlaceholderText(/1,000 to ₹1,500/i), {
      target: { value: 'Supplier revised box price with GST' },
    })
    fireEvent.click(within(editForm).getByRole('button', { name: /Save expense changes/i }))

    await waitFor(() => {
      expect(screen.queryByRole('form', { name: /Edit expense/i })).not.toBeInTheDocument()
    })

    // Open change history -> both 1,000 and 1,500 are retained with actor and reason
    fireEvent.click(screen.getByRole('button', { name: /Change History/i }))
    expect(screen.getByText(/₹1,000 → ₹1,500/)).toBeInTheDocument()
    expect(screen.getByText('Supplier revised box price with GST')).toBeInTheDocument()
    expect(screen.getAllByText('Audit Accountant').length).toBeGreaterThan(0)

    // Void expense -> record stays visible with Void badge while excluded from active total
    fireEvent.click(screen.getByRole('button', { name: /Void Composite refill kit/i }))
    const voidForm = screen.getByRole('form', { name: /Void expense/i })
    fireEvent.change(within(voidForm).getByPlaceholderText(/Duplicate entry/i), {
      target: { value: 'Duplicate invoice posted in March' },
    })
    fireEvent.click(within(voidForm).getByRole('button', { name: /Confirm Void Expense/i }))

    expect(await screen.findByText('Void')).toBeInTheDocument()
    expect(screen.getByText(/Void reason: Duplicate invoice posted in March/)).toBeInTheDocument()
    expect(screen.getByText('Composite refill kit')).toBeInTheDocument()
    expect(screen.getByText(/0 active expenses/)).toBeInTheDocument()
  })

  it('requires a reason when editing a service tariff and keeps price change history', async () => {
    render(
      <MemoryRouter>
        <PriceListPage />
      </MemoryRouter>,
    )

    fireEvent.click(screen.getByRole('button', { name: /Add service/i }))
    fireEvent.change(screen.getByLabelText(/Service name/i), {
      target: { value: 'Audit Polish' },
    })
    fireEvent.change(screen.getByLabelText(/^Price ₹$/i), {
      target: { value: '1000' },
    })
    fireEvent.click(screen.getByRole('button', { name: /Save service/i }))

    expect(await screen.findByText('Audit Polish')).toBeInTheDocument()

    // Edit tariff -> requires reason
    fireEvent.click(screen.getByRole('button', { name: /Edit Audit Polish/i }))
    fireEvent.change(screen.getByLabelText(/^Price ₹$/i), {
      target: { value: '1500' },
    })
    fireEvent.click(screen.getByRole('button', { name: /Save service/i }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/enter a reason/i)

    fireEvent.change(screen.getByPlaceholderText(/Updated lab crown pricing/i), {
      target: { value: 'Annual fee revision' },
    })
    fireEvent.click(screen.getByRole('button', { name: /Save service/i }))

    await waitFor(() => {
      expect(screen.queryByPlaceholderText(/Updated lab crown pricing/i)).not.toBeInTheDocument()
    })

    fireEvent.click(screen.getByRole('button', { name: /Tariff History/i }))
    expect(screen.getByText(/₹1,000 → ₹1,500/)).toBeInTheDocument()
    expect(screen.getByText('Annual fee revision')).toBeInTheDocument()
  })
})
