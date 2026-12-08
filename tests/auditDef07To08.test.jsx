import React from 'react';
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import PrivacySettingsPage from '../src/pages/settings/PrivacySettingsPage';
import PriceListPage from '../src/pages/billing/PriceListPage';
import DentalReportsPage from '../src/pages/clinical/DentalReportsPage';
import { reportsApi } from '../src/services/reportsApi';
import { apiClient } from '../src/services/apiClient';
import { STORAGE_KEYS } from '../src/services/authService';
import { browserLocalStorage, browserSessionStorage } from '../src/services/browserStorage';
import { resetStoreForTesting, savePatient } from '../src/services/clinicStore';
import { saveService, clearBillingStore } from '../src/services/billingStore';
import ItemsPage from '../src/pages/inventory/ItemsPage';
import { syncInventoryWithBackend } from '../src/services/adaptiveInventoryStore';

describe('DEF-07 and DEF-08 regression tests', () => {
  beforeEach(() => {
    browserLocalStorage.clear();
    browserSessionStorage.clear();
    resetStoreForTesting();
    clearBillingStore();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    browserLocalStorage.clear();
    browserSessionStorage.clear();
  });

  describe('DEF-07 Privacy Export', () => {
    it('prompts for Patient ID or Patient Code and surfaces the real backend error instead of a connection error', async () => {
      vi.spyOn(apiClient, 'get').mockImplementation(async (path) => {
        if (path === '/clinics/my-clinic/export') {
          throw Object.assign(new Error('Patient not found in this clinic. Use the exact patient ID.'), { status: 404 });
        }
        return [];
      });

      render(
        <MemoryRouter>
          <PrivacySettingsPage />
        </MemoryRouter>,
      );

      const input = await screen.findByLabelText('Patient ID or Patient Code');
      expect(input).toHaveAttribute('placeholder', 'e.g. PT-1002 or exact patient ID');

      fireEvent.change(input, { target: { value: 'WRONG-ID' } });
      fireEvent.click(screen.getByRole('button', { name: /Export Complete Patient Bundle/i }));

      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent('Patient not found in this clinic. Use the exact patient ID.');
      expect(alert).not.toHaveTextContent('Please verify your connection.');
    });

    it('downloads patient DPDP export when backend returns matching patient', async () => {
      if (!URL.createObjectURL) URL.createObjectURL = vi.fn(() => 'blob:test');
      if (!URL.revokeObjectURL) URL.revokeObjectURL = vi.fn();
      vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-export');
      vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

      vi.spyOn(apiClient, 'get').mockImplementation(async (path) => {
        if (path === '/clinics/my-clinic/export') {
          return {
            records: {
              patients: [{ id: 'pt-uuid-1', patientCode: 'PT-1002', firstName: 'Asha', lastName: 'Menon' }],
            },
          };
        }
        return [];
      });

      render(
        <MemoryRouter>
          <PrivacySettingsPage />
        </MemoryRouter>,
      );

      fireEvent.change(await screen.findByLabelText('Patient ID or Patient Code'), {
        target: { value: 'PT-1002' },
      });
      fireEvent.click(screen.getByRole('button', { name: /Export Complete Patient Bundle/i }));

      expect(await screen.findByText(/Patient record package downloaded for Asha Menon/i)).toBeInTheDocument();
    });
  });

  describe('DEF-08 Inventory, Price List toggle, and Dental Reports', () => {
    it('does not expose dead /reports/inventory client method', () => {
      expect('getInventoryReport' in reportsApi).toBe(false);
    });

    it('reverts Price List toggle and displays visible error banner when API rejects', async () => {
      browserSessionStorage.setItem(STORAGE_KEYS.TOKEN, 'clinic-token');
      browserSessionStorage.setItem(
        STORAGE_KEYS.USER,
        JSON.stringify({ id: 'u1', role: 'ORGANIZATION_ADMIN', clinicId: 'clinic-1' }),
      );
      vi.spyOn(apiClient, 'post').mockResolvedValueOnce({
        id: 'tariff-uuid-1',
        name: 'Composite Filling',
        category: 'Restorative',
        price: 1500,
        gstClass: 'treatment',
        isActive: true,
      });
      await saveService({ name: 'Composite Filling', category: 'Restorative', price: 1500, gstClass: 'treatment' });

      vi.spyOn(apiClient, 'patch').mockRejectedValueOnce(new Error('Permission denied for tariff update'));

      render(
        <MemoryRouter>
          <PriceListPage />
        </MemoryRouter>,
      );

      const toggle = screen.getByLabelText('Composite Filling available for billing');
      expect(toggle).toBeChecked();
      fireEvent.click(toggle);

      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent('Permission denied for tariff update');
      expect(screen.getByLabelText('Composite Filling available for billing')).toBeChecked();
    });

    it('displays visible error banner in DentalReportsPage when report generation fails', async () => {
      browserSessionStorage.setItem(STORAGE_KEYS.TOKEN, 'clinic-token');
      browserSessionStorage.setItem(
        STORAGE_KEYS.USER,
        JSON.stringify({ id: 'u1', role: 'DOCTOR', clinicId: 'clinic-1' }),
      );
      savePatient({
        id: 'pt-1001',
        firstName: 'Asha',
        lastName: 'Menon',
        mobile: '9876543210',
        age: '30',
        gender: 'Female',
      });
      vi.spyOn(apiClient, 'post').mockRejectedValue(new Error('Report generation service unavailable'));
      vi.spyOn(apiClient, 'get').mockResolvedValue([]);

      render(
        <MemoryRouter initialEntries={['/clinical/dental-reports?patientId=pt-1001']}>
          <DentalReportsPage />
        </MemoryRouter>,
      );

      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent('Report generation service unavailable');
    });

    it('surfaces inventory sync failure instead of silently swallowing it', async () => {
      browserSessionStorage.setItem(STORAGE_KEYS.TOKEN, 'clinic-token');
      browserSessionStorage.setItem(
        STORAGE_KEYS.USER,
        JSON.stringify({ id: 'u1', role: 'ORGANIZATION_ADMIN', clinicId: 'clinic-1' }),
      );
      vi.spyOn(apiClient, 'get').mockRejectedValue(new Error('Inventory API unreachable'));

      await syncInventoryWithBackend();
      render(
        <MemoryRouter>
          <ItemsPage />
        </MemoryRouter>,
      );

      expect(await screen.findByRole('alert')).toHaveTextContent('Inventory API unreachable');
    });
  });
});
