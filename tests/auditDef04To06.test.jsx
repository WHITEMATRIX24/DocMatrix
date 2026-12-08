import React from 'react';
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import MissedEnquiriesPage from '../src/pages/appointments/MissedEnquiriesPage';
import ActivityLogPage from '../src/pages/settings/ActivityLogPage';
import PlanSubscriptionPage from '../src/pages/settings/PlanSubscriptionPage';
import { apiClient } from '../src/services/apiClient';
import { STORAGE_KEYS } from '../src/services/authService';
import { browserLocalStorage, browserSessionStorage } from '../src/services/browserStorage';
import { resetStoreForTesting, getClinicSnapshot } from '../src/services/clinicStore';

describe('DEF-04, DEF-05, DEF-06 regression tests', () => {
  beforeEach(() => {
    browserLocalStorage.clear();
    browserSessionStorage.clear();
    resetStoreForTesting();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    browserLocalStorage.clear();
    browserSessionStorage.clear();
  });

  describe('DEF-04 Missed Enquiries', () => {
    const authClinic = () => {
      browserSessionStorage.setItem(STORAGE_KEYS.TOKEN, 'clinic-token');
      browserSessionStorage.setItem(
        STORAGE_KEYS.USER,
        JSON.stringify({ id: 'u1', role: 'ORGANIZATION_ADMIN', clinicId: 'clinic-1' }),
      );
    };

    it('omits blank email when creating enquiry and rolls back with error on backend failure', async () => {
      authClinic();
      const postSpy = vi
        .spyOn(apiClient, 'post')
        .mockRejectedValueOnce(new Error('Request rejected by backend'))
        .mockResolvedValueOnce({ id: 'srv-enq-1', name: 'Ravi', request: 'Checkup', status: 'PENDING' });

      render(
        <MemoryRouter>
          <MissedEnquiriesPage />
        </MemoryRouter>,
      );

      fireEvent.click(screen.getByRole('button', { name: /New Enquiry/i }));
      fireEvent.change(screen.getByPlaceholderText('e.g. Rohith Sharma'), { target: { value: 'Ravi' } });
      fireEvent.change(screen.getByPlaceholderText(/Teeth Whitening consultation/i), { target: { value: 'Checkup' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save Enquiry' }));

      expect(await screen.findByRole('alert')).toHaveTextContent('Request rejected by backend');
      expect(getClinicSnapshot().enquiries.some((e) => e.name === 'Ravi')).toBe(false);
      expect(postSpy).toHaveBeenNthCalledWith(1, '/enquiries', {
        name: 'Ravi',
        request: 'Checkup',
        status: 'PENDING',
      });
      expect('email' in postSpy.mock.calls[0][1]).toBe(false);

      fireEvent.click(screen.getByRole('button', { name: 'Save Enquiry' }));
      await waitFor(() => {
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      });
      expect(getClinicSnapshot().enquiries.some((e) => e.id === 'srv-enq-1')).toBe(true);
    });
  });

  describe('DEF-05 Activity Log', () => {
    it('passes { limit: 100 } directly without params wrapper and shows error banner on failure', async () => {
      const getSpy = vi
        .spyOn(apiClient, 'get')
        .mockRejectedValueOnce(new Error('Audit service unavailable'))
        .mockResolvedValueOnce([
          {
            id: 'log-1',
            timestamp: '2026-12-01T10:00:00Z',
            module: 'Security',
            action: 'LOGIN_SUCCESS',
            actorName: 'Dr. Test',
            description: 'Signed in',
            severity: 'info',
          },
        ]);

      render(<ActivityLogPage />);

      expect(await screen.findByRole('alert')).toHaveTextContent('Audit service unavailable');
      expect(getSpy).toHaveBeenCalledWith('/clinics/my-clinic/activity-log', { limit: 100 });

      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      expect(await screen.findByText('Signed in')).toBeInTheDocument();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });
  });

  describe('DEF-06 Plans and Subscriptions', () => {
    it('shows error on load failure, honest empty state without fake trial/dates, real features, and cancels via API', async () => {
      let mode = 'fail';
      vi.spyOn(apiClient, 'get').mockImplementation(async (path) => {
        if (mode === 'fail') throw new Error('Subscription API down');
        if (path === '/plans') {
          return [
            {
              id: 'plan-starter',
              name: 'Starter Plan',
              slug: 'starter',
              description: 'Starter clinic tier',
              basePrice: 1999,
              maxUsers: 2,
              features: [{ featureKey: 'DENTAL_REPORTS', isEnabled: true, limitValue: 50 }],
            },
          ];
        }
        if (path === '/subscriptions/current') {
          if (mode === 'empty') {
            return {
              hasActiveSubscription: false,
              subscription: null,
              plan: null,
              features: [],
            };
          }
          if (mode === 'active') {
            return {
              subscription: {
                id: 'sub-1',
                status: 'ACTIVE',
                billingInterval: 'MONTHLY',
                currentPeriodEnd: '2027-01-15T00:00:00Z',
                lockedPrice: 1999,
              },
              plan: {
                id: 'plan-starter',
                name: 'Starter Plan',
                slug: 'starter',
                description: 'Starter clinic tier',
                maxUsers: 2,
              },
              features: [{ featureKey: 'DENTAL_REPORTS', isEnabled: true, limitValue: 50 }],
            };
          }
        }
        return null;
      });

      const postSpy = vi
        .spyOn(apiClient, 'post')
        .mockRejectedValueOnce(new Error('Cancel failed'))
        .mockImplementationOnce(async () => {
          mode = 'empty';
          return { status: 'CANCELED' };
        });

      render(<PlanSubscriptionPage />);
      expect(await screen.findByRole('alert')).toHaveTextContent('Subscription API down');

      // Retry -> empty subscription (no fake 30 Nov 2026 or TRIALING fallback)
      mode = 'empty';
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      expect(await screen.findByText('No active subscription')).toBeInTheDocument();
      expect(screen.queryByText('30 Nov 2026')).not.toBeInTheDocument();
      expect(screen.queryByText('Current Plan')).not.toBeInTheDocument();
      expect(screen.getByText('DENTAL REPORTS (50)')).toBeInTheDocument();

      // Re-render with active subscription & test cancellation failure -> success
      cleanup();
      mode = 'active';
      render(<PlanSubscriptionPage />);
      expect(await screen.findByRole('button', { name: 'Cancel Subscription' })).toBeInTheDocument();
      expect(screen.getByText('Current Plan')).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'Cancel Subscription' }));
      fireEvent.change(screen.getByPlaceholderText(/Reason for cancellation/i), {
        target: { value: 'Closing branch' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Confirm Cancel' }));
      expect(await screen.findByRole('alert')).toHaveTextContent('Cancel failed');
      expect(postSpy).toHaveBeenCalledWith('/subscriptions/cancel', { reason: 'Closing branch' });

      fireEvent.click(screen.getByRole('button', { name: 'Confirm Cancel' }));
      expect(await screen.findByRole('status')).toHaveTextContent('Subscription cancelled');
    });
  });
});
