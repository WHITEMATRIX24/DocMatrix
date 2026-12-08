import React from 'react';
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import Login from '../src/pages/Login';
import PlatformAdminPage from '../src/pages/admin/PlatformAdminPage';
import { apiClient } from '../src/services/apiClient';
import { STORAGE_KEYS } from '../src/services/authService';
import { browserLocalStorage, browserSessionStorage } from '../src/services/browserStorage';

const apiError = (status, message) => Object.assign(new Error(message), { status });

const clinicUser = {
  id: 'usr-clinic-1',
  fullName: 'Dr. Clinic User',
  email: 'clinic.mfa@docmatrix.test',
  role: 'ORGANIZATION_ADMIN',
  clinicId: 'clinic-1',
  isPlatformAdmin: false,
  accountSetupRequired: false,
};

const platformAdmin = {
  id: 'usr-platform-1',
  fullName: 'Platform Operator',
  email: 'platform.mfa@docmatrix.test',
  role: 'ORGANIZATION_ADMIN',
  clinicId: null,
  isPlatformAdmin: true,
  accountSetupRequired: false,
};

const dashboardOverview = {
  user: platformAdmin,
  summary: { clinics: 2, activeClinics: 2, clinicUsers: 5, activeSubscriptions: 1 },
  overview: {
    admins: 1,
    newThisMonth: 1,
    newLastMonth: 1,
    newToday: 0,
    growthPercent: 0,
    monthlyPlanValue: 500,
    recentClinics: [],
    regions: [],
    activity: [],
  },
  generatedAt: '2026-12-01T00:00:00Z',
};

describe('P0-1 MFA login flows', () => {
  beforeEach(() => {
    browserLocalStorage.clear();
    browserSessionStorage.clear();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    browserLocalStorage.clear();
    browserSessionStorage.clear();
  });

  describe('Clinic Login (Login.jsx)', () => {
    const renderLogin = (onLoginSuccess = vi.fn()) =>
      render(
        <MemoryRouter initialEntries={['/login']}>
          <Login onLoginSuccess={onLoginSuccess} />
        </MemoryRouter>,
      );

    it('logs in without showing MFA input when MFA is disabled', async () => {
      const onLoginSuccess = vi.fn();
      vi.spyOn(apiClient, 'post').mockResolvedValueOnce({
        token: 'clinic-token',
        user: clinicUser,
      });

      renderLogin(onLoginSuccess);
      fireEvent.change(screen.getByLabelText('Email address'), {
        target: { value: clinicUser.email },
      });
      fireEvent.change(screen.getByLabelText('Password'), {
        target: { value: 'Password@123' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));

      await waitFor(() => expect(onLoginSuccess).toHaveBeenCalledWith(clinicUser));
      expect(apiClient.post).toHaveBeenCalledWith('/auth/login', {
        email: clinicUser.email,
        password: 'Password@123',
      });
      expect(screen.queryByLabelText('Authenticator or recovery code')).not.toBeInTheDocument();
    });

    it('prompts for MFA code when required and completes login with a 6-digit TOTP code', async () => {
      const onLoginSuccess = vi.fn();
      const postSpy = vi
        .spyOn(apiClient, 'post')
        .mockRejectedValueOnce(apiError(401, 'Enter your authenticator or recovery code.'))
        .mockResolvedValueOnce({ token: 'clinic-mfa-token', user: clinicUser });

      renderLogin(onLoginSuccess);
      fireEvent.change(screen.getByLabelText('Email address'), {
        target: { value: clinicUser.email },
      });
      fireEvent.change(screen.getByLabelText('Password'), {
        target: { value: 'Password@123' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));

      expect(
        await screen.findByText('Enter your authenticator or recovery code.'),
      ).toBeInTheDocument();
      const codeInput = screen.getByLabelText('Authenticator or recovery code');
      expect(codeInput).toBeInTheDocument();

      fireEvent.change(codeInput, { target: { value: ' 123456 ' } });
      fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));

      await waitFor(() => expect(onLoginSuccess).toHaveBeenCalledWith(clinicUser));
      expect(postSpy).toHaveBeenNthCalledWith(2, '/auth/login', {
        email: clinicUser.email,
        password: 'Password@123',
        code: '123456',
      });
    });

    it('accepts a 20-character recovery code and preserves invalid code error messages', async () => {
      const onLoginSuccess = vi.fn();
      const recoveryCode = '0123456789abcdef0123';
      const postSpy = vi
        .spyOn(apiClient, 'post')
        .mockRejectedValueOnce(apiError(401, 'Enter your authenticator or recovery code.'))
        .mockRejectedValueOnce(apiError(401, 'Invalid or already used verification code.'))
        .mockResolvedValueOnce({ token: 'clinic-recovery-token', user: clinicUser });

      renderLogin(onLoginSuccess);
      fireEvent.change(screen.getByLabelText('Email address'), {
        target: { value: clinicUser.email },
      });
      fireEvent.change(screen.getByLabelText('Password'), {
        target: { value: 'Password@123' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));

      const codeInput = await screen.findByLabelText('Authenticator or recovery code');
      fireEvent.change(codeInput, { target: { value: '000000' } });
      fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));

      expect(
        await screen.findByText('Invalid or already used verification code.'),
      ).toBeInTheDocument();
      expect(screen.getByLabelText('Authenticator or recovery code')).toBeInTheDocument();

      fireEvent.change(screen.getByLabelText('Authenticator or recovery code'), {
        target: { value: recoveryCode },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));

      await waitFor(() => expect(onLoginSuccess).toHaveBeenCalledWith(clinicUser));
      expect(postSpy).toHaveBeenNthCalledWith(3, '/auth/login', {
        email: clinicUser.email,
        password: 'Password@123',
        code: recoveryCode,
      });
    });
  });

  describe('Platform Admin Login (PlatformAdminPage.tsx)', () => {
    const renderPlatformAdmin = () =>
      render(
        <MemoryRouter initialEntries={['/admin']}>
          <PlatformAdminPage />
        </MemoryRouter>,
      );

    it('preserves MFA 401 messages instead of replacing with Incorrect email or password and submits TOTP/recovery code', async () => {
      const recoveryCode = 'abcdef0123456789abcd';
      vi.spyOn(apiClient, 'get').mockImplementation(async (path) =>
        path === '/admin/dashboard' ? dashboardOverview : [],
      );
      const postSpy = vi
        .spyOn(apiClient, 'post')
        .mockRejectedValueOnce(apiError(401, 'Enter your authenticator or recovery code.'))
        .mockRejectedValueOnce(apiError(401, 'Invalid verification code.'))
        .mockResolvedValueOnce({ token: 'platform-mfa-token', user: platformAdmin });

      renderPlatformAdmin();
      fireEvent.change(screen.getByLabelText('Email address'), {
        target: { value: platformAdmin.email },
      });
      fireEvent.change(screen.getByLabelText('Password'), {
        target: { value: 'PlatformPass@123' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Sign in to platform' }));

      const alert1 = await screen.findByRole('alert');
      expect(alert1).toHaveTextContent('Enter your authenticator or recovery code.');
      expect(alert1).not.toHaveTextContent('Incorrect email or password.');

      const codeInput = screen.getByLabelText('Authenticator or recovery code');
      fireEvent.change(codeInput, { target: { value: '999999' } });
      fireEvent.click(screen.getByRole('button', { name: 'Sign in to platform' }));

      const alert2 = await screen.findByRole('alert');
      expect(alert2).toHaveTextContent('Invalid verification code.');

      fireEvent.change(screen.getByLabelText('Authenticator or recovery code'), {
        target: { value: ` ${recoveryCode} ` },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Sign in to platform' }));

      expect(
        await screen.findByRole('heading', { name: 'Platform Admin Dashboard' }),
      ).toBeInTheDocument();
      expect(postSpy).toHaveBeenNthCalledWith(3, '/auth/platform-login', {
        email: platformAdmin.email,
        password: 'PlatformPass@123',
        code: recoveryCode,
      });
      expect(browserSessionStorage.getItem(STORAGE_KEYS.TOKEN)).toBe('platform-mfa-token');
    });
  });
});
