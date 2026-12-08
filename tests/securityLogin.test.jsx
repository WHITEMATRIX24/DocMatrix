import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation, Routes, Route } from 'react-router-dom';
import Login from '../src/pages/Login';
import * as auth from '../src/services/authService';
import { browserLocalStorage, browserSessionStorage } from '../src/services/browserStorage';
import { getSafeNextPath } from '../src/services/safeNavigation';

describe('Security login flows', () => {
  beforeEach(() => {
    browserLocalStorage.clear(); browserSessionStorage.clear();
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  });
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });
  it.each(['https://untrusted.invalid', '//untrusted.invalid', '/\\untrusted.invalid', '/%5cuntrusted.invalid', '/%0a/untrusted.invalid'])('rejects unsafe next destination %s', value => {
    expect(getSafeNextPath(value)).toBe('/dashboard');
  });
  it('preserves safe internal destinations', () => {
    expect(getSafeNextPath('/patients?search=Alice#details')).toBe('/patients?search=Alice#details');
  });
  it('preserves an internal destination when a refreshed session reaches login', async () => {
    vi.spyOn(auth, 'isAuthenticated').mockReturnValue(true);
    vi.spyOn(auth, 'getCurrentUser').mockReturnValue({ id: 'synthetic-user', role: 'DOCTOR' });
    const Location = () => <output aria-label="Current path">{useLocation().pathname}</output>;
    render(<MemoryRouter initialEntries={['/login?next=%2Fpatients%2Flist']}><Routes><Route path="/login" element={<Login />} /><Route path="/patients/list" element={<div>Patients</div>} /></Routes><Location /></MemoryRouter>);
    await waitFor(() => expect(screen.getByLabelText('Current path')).toHaveTextContent('/patients/list'));
  });
  it('submits the clinic MFA code and validates the next destination', async () => {
    const login = vi.spyOn(auth, 'login')
      .mockRejectedValueOnce(Object.assign(new Error('Enter your authenticator or recovery code.'), { code: 'MFA_REQUIRED', mfaRequired: true }))
      .mockResolvedValueOnce({ user: { id: 'synthetic-user' }, token: 'synthetic-token' });
    const Location = () => <output aria-label="Current path">{useLocation().pathname}</output>;
    render(<MemoryRouter initialEntries={['/login?next=//untrusted.invalid']}><Login /><Location /></MemoryRouter>);
    fireEvent.change(screen.getByLabelText(/email address/i), { target: { value: 'user@example.test' } });
    fireEvent.change(screen.getByLabelText(/^password$/i), { target: { value: 'Synthetic-Password!' } });
    fireEvent.click(screen.getByRole('button', { name: /sign in/i }));
    const mfaInput = await screen.findByLabelText(/Authenticator or recovery code/);
    fireEvent.change(mfaInput, { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: /sign in/i }));
    await waitFor(() => expect(login).toHaveBeenLastCalledWith('user@example.test', 'Synthetic-Password!', false, '123456'));
    await waitFor(() => expect(screen.getByLabelText('Current path')).toHaveTextContent('/dashboard'));
  });
});
