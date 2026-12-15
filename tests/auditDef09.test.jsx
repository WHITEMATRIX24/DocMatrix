import React from 'react';
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import SecurityPage from '../src/pages/settings/SecurityPage';
import ClinicProfilePage from '../src/pages/settings/ClinicProfilePage';
import Signup from '../src/pages/Signup';
import StaffPortal from '../src/StaffPortal';
import { apiClient } from '../src/services/apiClient';
import { STORAGE_KEYS } from '../src/services/authService';
import { AUTH_SESSION_CHANGED } from '../src/services/authSession';
import { browserLocalStorage, browserSessionStorage } from '../src/services/browserStorage';

describe('DEF-09 UI and settings mismatches', () => {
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

  it('requires 12 characters for SecurityPage password strength and shows real 2FA status from /auth/me', async () => {
    browserSessionStorage.setItem(STORAGE_KEYS.TOKEN, 'tok');
    browserSessionStorage.setItem(STORAGE_KEYS.USER, JSON.stringify({ id: 'u1', mfaEnabled: false }));
    vi.spyOn(apiClient, 'get').mockResolvedValueOnce({ id: 'u1', mfaEnabled: true });

    render(<SecurityPage />);

    expect(await screen.findByText('Enabled')).toBeInTheDocument();
    expect(screen.queryByText('Enabled for Admins')).not.toBeInTheDocument();

    const newPw = screen.getByPlaceholderText('Minimum 12 characters');
    const indicator = screen.getByText('At least 12 characters');

    fireEvent.change(newPw, { target: { value: '12345678' } });
    expect(indicator.style.color).not.toContain('tone-green');

    fireEvent.change(newPw, { target: { value: '123456789012' } });
    expect(indicator.style.color).toContain('tone-green');
  });

  it('propagates ClinicProfilePage clinicName update to local/session storage and notifies auth session', async () => {
    browserLocalStorage.setItem(STORAGE_KEYS.TOKEN, 'tok');
    browserLocalStorage.setItem(
      STORAGE_KEYS.USER,
      JSON.stringify({ id: 'u1', role: 'ORGANIZATION_ADMIN', clinicName: 'Old Clinic' }),
    );
    const sessionListener = vi.fn();
    window.addEventListener(AUTH_SESSION_CHANGED, sessionListener);

    // The page also renders the ABDM settings section, which loads its own endpoint.
    vi.spyOn(apiClient, 'get').mockImplementation(async (path) => path.includes('abdm-facility') ? { configured: false } : {
      id: 'clinic-1',
      name: 'Old Clinic',
      displayName: 'Old Clinic',
      phone: '9876543210',
      email: 'clinic@test.com',
      address: '123 Main',
      city: 'Kochi',
      state: 'Kerala',
      pincode: '682001',
      timezone: 'Asia/Kolkata',
    });
    vi.spyOn(apiClient, 'patch').mockResolvedValueOnce({
      id: 'clinic-1',
      name: 'New Dental Care',
      displayName: 'New Dental Care',
      phone: '9876543210',
      email: 'clinic@test.com',
      address: '123 Main',
      city: 'Kochi',
      state: 'Kerala',
      pincode: '682001',
      timezone: 'Asia/Kolkata',
    });

    render(<ClinicProfilePage />);
    const nameInputs = await screen.findAllByDisplayValue('Old Clinic');
    fireEvent.change(nameInputs[0], { target: { value: 'New Dental Care' } });
    fireEvent.change(nameInputs[1], { target: { value: 'New Dental Care' } });
    fireEvent.click(screen.getByRole('button', { name: /Save Profile/i }));

    await waitFor(() => {
      expect(JSON.parse(browserLocalStorage.getItem(STORAGE_KEYS.USER)).clinicName).toBe('New Dental Care');
    });
    expect(sessionListener).toHaveBeenCalled();
    window.removeEventListener(AUTH_SESSION_CHANGED, sessionListener);
  });

  it('removes unused preferredMode input from Signup', () => {
    render(
      <MemoryRouter initialEntries={['/signup']}>
        <Signup />
      </MemoryRouter>,
    );
    expect(screen.queryByText(/Preferred mode/i)).not.toBeInTheDocument();
  });

  it('removes nonfunctional language toggle in StaffPortal and switches to ORGANIZATION_ADMIN on Switch to Org Admin', () => {
    const onUserChange = vi.fn();
    render(
      <MemoryRouter initialEntries={['/settings/staff']}>
        <StaffPortal
          user={{ id: 'usr-103', role: 'RECEPTIONIST', name: 'Front Desk', clinicName: 'Test Clinic' }}
          onUserChange={onUserChange}
        >
          <div>Content</div>
        </StaffPortal>
      </MemoryRouter>,
    );

    expect(screen.queryByRole('button', { name: 'Switch language' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Switch to Org Admin' }));
    expect(onUserChange).toHaveBeenCalledWith(
      expect.objectContaining({ role: 'ORGANIZATION_ADMIN' }),
    );
  });
});
