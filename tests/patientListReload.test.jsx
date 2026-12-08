import React from 'react';
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { render, screen, waitFor, cleanup } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import { AppRoutes } from '../src/routes/appRoutes';
import Login from '../src/pages/Login';
import { STORAGE_KEYS } from '../src/services/authService';
import { browserLocalStorage, browserSessionStorage } from '../src/services/browserStorage';

const clinicUser = {
  id: 'usr-clinic-reload',
  name: 'Dr. Reload Tester',
  fullName: 'Dr. Reload Tester',
  email: 'reload@docmatrix.test',
  role: 'ORGANIZATION_ADMIN',
  clinicId: 'clinic-reload-1',
  isPlatformAdmin: false,
  accountSetupRequired: false,
};

const LocationDisplay = () => <div aria-label="Current path">{useLocation().pathname + useLocation().search}</div>;

describe('P0-2 Patient list reload and next-path preservation', () => {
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

  it('waits for sessionChecked before redirecting /patients/list and renders /patients/list once restored', async () => {
    const { rerender } = render(
      <MemoryRouter initialEntries={['/patients/list']}>
        <AppRoutes
          currentUser={null}
          sessionChecked={false}
          renderLandingPage={() => <div>Landing</div>}
        />
        <LocationDisplay />
      </MemoryRouter>,
    );

    expect(screen.getByRole('status')).toBeInTheDocument();
    expect(screen.getByLabelText('Current path')).toHaveTextContent('/patients/list');

    rerender(
      <MemoryRouter initialEntries={['/patients/list']}>
        <AppRoutes
          currentUser={clinicUser}
          sessionChecked={true}
          renderLandingPage={() => <div>Landing</div>}
        />
        <LocationDisplay />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByLabelText('Current path')).toHaveTextContent('/patients/list');
    });
    expect(await screen.findByRole('heading', { name: 'Patients' })).toBeInTheDocument();
  });

  it('preserves ?next=/patients/list when an authenticated user hits /login', async () => {
    render(
      <MemoryRouter initialEntries={['/login?next=%2Fpatients%2Flist']}>
        <AppRoutes
          currentUser={clinicUser}
          sessionChecked={true}
          renderLandingPage={() => <div>Login View</div>}
        />
        <LocationDisplay />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByLabelText('Current path')).toHaveTextContent('/patients/list');
    });
  });

  it('redirects already-authenticated Login.jsx users to ?next=/patients/list instead of /dashboard', async () => {
    browserSessionStorage.setItem(STORAGE_KEYS.TOKEN, 'session-token');
    browserSessionStorage.setItem(STORAGE_KEYS.USER, JSON.stringify(clinicUser));

    render(
      <MemoryRouter initialEntries={['/login?next=%2Fpatients%2Flist']}>
        <Routes>
          <Route path="/login" element={<Login />} />
          <Route path="/patients/list" element={<div>Patients Target</div>} />
          <Route path="/dashboard" element={<div>Dashboard Target</div>} />
        </Routes>
        <LocationDisplay />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByLabelText('Current path')).toHaveTextContent('/patients/list');
    });
  });
});
