import React from 'react';
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { render, screen, waitFor, cleanup, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import BillingWorkspace from '../src/pages/billing/BillingWorkspace';
import BillingOverviewPage from '../src/pages/billing/BillingOverviewPage';
import { DailyCollectionPage } from '../src/pages/billing/DailyCollectionPage';
import { PendingDuesPage } from '../src/pages/billing/PendingDuesPage';
import { billingApi } from '../src/services/billingApi';
import { apiClient } from '../src/services/apiClient';
import { STORAGE_KEYS } from '../src/services/authService';
import { browserLocalStorage, browserSessionStorage } from '../src/services/browserStorage';
import { getClinicSnapshot, resetStoreForTesting, syncWithBackend } from '../src/services/clinicStore';
import { localDate } from '../src/pages/billing/BillingShared';

function makeBackendInvoice(idx, todayIso, overrides = {}) {
  return {
    id: `inv-uuid-${idx}`,
    invoiceNumber: `INV-${idx}`,
    patientId: 'pt-1',
    status: 'PAID',
    subtotal: 100,
    discountAmount: 0,
    taxAmount: 0,
    totalAmount: 100,
    paidAmount: 100,
    balance: 0,
    createdAt: todayIso,
    items: [{ id: `item-${idx}`, name: 'Checkup', category: 'General', quantity: 1, unitPrice: 100, discount: 0, gstRate: 0 }],
    payments: [{ id: `pay-${idx}`, amount: 100, mode: 'CASH', receivedAt: todayIso, type: 'PAYMENT' }],
    ...overrides,
  };
}

describe('Billing >500 invoices pagination & backend summary endpoints', () => {
  beforeEach(() => {
    browserLocalStorage.clear();
    browserSessionStorage.clear();
    resetStoreForTesting();
    browserSessionStorage.setItem(STORAGE_KEYS.TOKEN, 'clinic-token');
    browserSessionStorage.setItem(
      STORAGE_KEYS.USER,
      JSON.stringify({ id: 'u1', role: 'ORGANIZATION_ADMIN', clinicId: 'clinic-1' }),
    );
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    browserLocalStorage.clear();
    browserSessionStorage.clear();
  });

  it('loads all 550 invoices across pages and computes full totals, dues, and UPI/NET_BANKING/CHEQUE collections', async () => {
    const today = localDate();
    const todayIso = `${today}T10:00:00.000Z`;
    const allInvoices = Array.from({ length: 550 }, (_, i) => {
      const idx = i + 1;
      if (idx === 501) {
        return makeBackendInvoice(idx, todayIso, {
          totalAmount: 1000,
          paidAmount: 1000,
          payments: [{ id: 'pay-501', amount: 1000, mode: 'NET_BANKING', receivedAt: todayIso, type: 'PAYMENT' }],
        });
      }
      if (idx === 502) {
        return makeBackendInvoice(idx, todayIso, {
          totalAmount: 2000,
          paidAmount: 2000,
          payments: [{ id: 'pay-502', amount: 2000, mode: 'CHEQUE', receivedAt: todayIso, type: 'PAYMENT' }],
        });
      }
      if (idx === 503) {
        return makeBackendInvoice(idx, todayIso, {
          totalAmount: 500,
          paidAmount: 500,
          payments: [{ id: 'pay-503', amount: 500, mode: 'UPI', receivedAt: todayIso, type: 'PAYMENT' }],
        });
      }
      if (idx === 550) {
        return makeBackendInvoice(idx, todayIso, {
          status: 'ISSUED',
          totalAmount: 1500,
          paidAmount: 0,
          balance: 1500,
          payments: [],
        });
      }
      return makeBackendInvoice(idx, todayIso);
    });

    const getSpy = vi.spyOn(apiClient, 'get').mockImplementation(async (path, params) => {
      if (path === '/billing/invoices') {
        const page = Number(params?.page || 1);
        const limit = Number(params?.limit || 500);
        const slice = allInvoices.slice((page - 1) * limit, page * limit);
        return {
          data: slice,
          meta: { total: allInvoices.length, page, limit, totalPages: Math.ceil(allInvoices.length / limit) },
        };
      }
      if (path === '/billing/dashboard') {
        return {
          metrics: { totalInvoiced: 59600, totalCollected: 58100, outstandingBalance: 1500, statusCounts: { ISSUED: 1, PAID: 549 } },
        };
      }
      if (path === '/billing/collections/daily') {
        return {
          date: today,
          grossCollections: 58100,
          totalRefunds: 0,
          netCollections: 58100,
          byMode: { CASH: { net: 54600 }, CARD: { net: 0 }, UPI: { net: 500 }, NET_BANKING: { net: 1000 }, CHEQUE: { net: 2000 } },
        };
      }
      if (path === '/billing/dues') {
        return { summary: { totalPendingAmount: 1500, invoiceCount: 1 }, data: [allInvoices[549]] };
      }
      if (path === '/patients?includeArchived=true') {
        return [{ id: 'pt-1', patientCode: 'PT-1', firstName: 'Asha', lastName: 'Menon', mobile: '9876543210' }];
      }
      return [];
    });

    const allRes = await billingApi.getAllInvoices(500);
    expect(allRes.data).toHaveLength(550);

    await syncWithBackend();
    expect(getClinicSnapshot().invoices).toHaveLength(550);

    const { unmount: u1 } = render(
      <MemoryRouter>
        <BillingWorkspace activeFeatureId="bill.overview">
          <BillingOverviewPage />
        </BillingWorkspace>
      </MemoryRouter>,
    );

    // 546*100 + 1000 + 2000 + 500 = 58,100 collected today; 1,500 dues; 59,600 billed
    const kpis = document.querySelector('.bill-kpis');
    expect(await within(kpis).findByText('₹58,100')).toBeInTheDocument();
    expect(within(kpis).getByText('₹1,500')).toBeInTheDocument();
    expect(within(kpis).getByText('₹59,600')).toBeInTheDocument();

    const overview = screen.getByTestId('feature-page-bill.overview');
    expect(within(overview).getByText('Net Banking').closest('.bill-mode-bar')).toHaveTextContent('₹1,000');
    expect(within(overview).getByText('Cheque').closest('.bill-mode-bar')).toHaveTextContent('₹2,000');
    expect(within(overview).getByText('UPI').closest('.bill-mode-bar')).toHaveTextContent('₹500');
    expect(within(overview).getByText('Cash').closest('.bill-mode-bar')).toHaveTextContent('₹54,600');
    u1();

    const { unmount: u2 } = render(
      <MemoryRouter>
        <DailyCollectionPage />
      </MemoryRouter>,
    );
    const collection = screen.getByTestId('feature-page-bill.collection');
    const cards = collection.querySelector('.bill-mode-cards');
    expect(within(cards).getByText('Net Banking').closest('.bill-mode-card')).toHaveTextContent('₹1,000');
    expect(within(cards).getByText('Cheque').closest('.bill-mode-card')).toHaveTextContent('₹2,000');
    expect(within(cards).getByText('UPI').closest('.bill-mode-card')).toHaveTextContent('₹500');
    expect(within(cards).getByText('Cash').closest('.bill-mode-card')).toHaveTextContent('₹54,600');
    expect(within(cards).getByText('Total collected').closest('.bill-mode-card')).toHaveTextContent('₹58,100');
    u2();

    render(
      <MemoryRouter>
        <PendingDuesPage />
      </MemoryRouter>,
    );
    await waitFor(() => {
      expect(getSpy).toHaveBeenCalledWith('/billing/dashboard');
      expect(getSpy).toHaveBeenCalledWith('/billing/collections/daily', { date: today });
      expect(getSpy).toHaveBeenCalledWith('/billing/dues', undefined);
    });
  });
});
