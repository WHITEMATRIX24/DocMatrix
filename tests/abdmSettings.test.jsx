import { browserLocalStorage, browserSessionStorage } from '@/services/browserStorage';
import React from 'react';
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, within, cleanup } from '@testing-library/react';
import StaffManagementPage from '../src/pages/settings/StaffManagementPage';
import ClinicProfilePage from '../src/pages/settings/ClinicProfilePage';
import AbdmFacilitySection from '../src/features/abdm/AbdmFacilitySection';
import { apiClient } from '../src/services/apiClient';
import { STORAGE_KEYS } from '../src/services/authService';
import { validateHfrId, validateHipId, validateBridgeId, validateHprId, isHprEligibleRole } from '../src/features/abdm/abdmIds';

const FAC = '/clinics/my-clinic/abdm-facility';
const unconfigured = { configured: false, hfrFacilityId: null, hipId: null, bridgeId: null, registeredAt: null };

describe('ABDM identifier validators', () => {
  it('mirror the backend rules', () => {
    expect(validateHfrId('IN0410000183')).toBeNull();
    expect(validateHfrId('ab')).not.toBeNull();
    expect(validateHipId('clinic.hip_1')).toBeNull();
    expect(validateHipId('bad id')).not.toBeNull();
    expect(validateBridgeId('')).toBeNull();
    expect(validateBridgeId('x')).not.toBeNull();
    expect(validateHprId('')).toBeNull();
    expect(validateHprId('dr.name@hpr.abdm')).toBeNull();
    expect(validateHprId('a b')).not.toBeNull();
    expect(isHprEligibleRole('DOCTOR')).toBe(true);
    expect(isHprEligibleRole('RECEPTIONIST')).toBe(false);
  });
});

describe('AbdmFacilitySection', () => {
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });

  it('loads, validates, saves trimmed values and says it is not connected', async () => {
    vi.spyOn(apiClient, 'get').mockResolvedValue(unconfigured);
    const put = vi.spyOn(apiClient, 'put').mockImplementation(async (_p, d) => ({ configured: true, ...d, registeredAt: null }));
    render(<AbdmFacilitySection />);
    await screen.findByLabelText(/HFR facility ID/);
    expect(apiClient.get).toHaveBeenCalledWith(FAC);
    expect(screen.getByText(/not yet connected to ABDM/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Save ABDM settings/ })).toBeDisabled();

    fireEvent.change(screen.getByLabelText(/HFR facility ID/), { target: { value: 'ab' } });
    fireEvent.change(screen.getByLabelText(/HIP ID/), { target: { value: 'hip-1' } });
    fireEvent.click(screen.getByRole('button', { name: /Save ABDM settings/ }));
    expect(await screen.findByText(/HFR facility ID must be/)).toBeInTheDocument();
    expect(put).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText(/HFR facility ID/), { target: { value: '  IN0410  ' } });
    fireEvent.click(screen.getByRole('button', { name: /Save ABDM settings/ }));
    await waitFor(() => expect(put).toHaveBeenCalledWith(FAC, { hfrFacilityId: 'IN0410', hipId: 'hip-1', bridgeId: null }));
    expect(await screen.findByText('ABDM facility identifiers saved.')).toBeInTheDocument();
  });

  it.each([[409, /cannot be used/], [403, /administrator/]])('shows a friendly message for %s', async (status, text) => {
    vi.spyOn(apiClient, 'get').mockResolvedValue({ ...unconfigured, configured: true, hfrFacilityId: 'IN0410', hipId: 'hip-1' });
    vi.spyOn(apiClient, 'put').mockRejectedValue(Object.assign(new Error('raw'), { status }));
    render(<AbdmFacilitySection />);
    const hip = await screen.findByLabelText(/HIP ID/);
    fireEvent.change(hip, { target: { value: 'hip-2' } });
    fireEvent.click(screen.getByRole('button', { name: /Save ABDM settings/ }));
    expect(await screen.findByText(text)).toBeInTheDocument();
  });

  it('discard restores saved values and a load failure offers retry', async () => {
    const get = vi.spyOn(apiClient, 'get').mockRejectedValueOnce(Object.assign(new Error('down'), { status: 500 }))
      .mockResolvedValue({ ...unconfigured, configured: true, hfrFacilityId: 'IN0410', hipId: 'hip-1' });
    render(<AbdmFacilitySection />);
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    const hip = await screen.findByLabelText(/HIP ID/);
    expect(get).toHaveBeenCalledTimes(2);
    fireEvent.change(hip, { target: { value: 'changed' } });
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(screen.getByLabelText(/HIP ID/)).toHaveValue('hip-1');
  });
});

describe('Staff HPR ID field', () => {
  const owner = { id: 'owner-a', fullName: 'Clinic Owner', email: 'o@c.test', role: 'ORGANIZATION_ADMIN', isPrimaryContact: true, isActive: true, clinicId: 'clinic-a' };
  const roles = ['DOCTOR', 'RECEPTIONIST'].map(value => ({ value, label: value }));
  let staff;
  beforeEach(() => {
    browserLocalStorage.clear(); browserSessionStorage.clear();
    browserSessionStorage.setItem(STORAGE_KEYS.USER, JSON.stringify(owner));
    browserSessionStorage.setItem(STORAGE_KEYS.TOKEN, 'synthetic-access');
    staff = [owner, { id: 'doctor-a', fullName: 'Dentist One', email: 'd@c.test', role: 'DOCTOR', isActive: true, hprId: 'dr.one@hpr' }];
    vi.spyOn(apiClient, 'get').mockImplementation(async p => (p.endsWith('/roles') ? roles : staff));
    vi.spyOn(apiClient, 'patch').mockImplementation(async (p, d) => { staff = staff.map(s => (p.endsWith(s.id) ? { ...s, ...d } : s)); return {}; });
  });
  afterEach(() => { cleanup(); vi.restoreAllMocks(); browserLocalStorage.clear(); browserSessionStorage.clear(); });

  async function openEdit() {
    render(<StaffManagementPage />);
    await screen.findByText('Dentist One');
    fireEvent.click(within(screen.getByText('Dentist One').closest('tr')).getByTitle('Edit details'));
    return within(screen.getByRole('dialog', { name: 'Edit staff member' }));
  }

  it('shows the saved HPR ID, and sends it only when changed (blank clears)', async () => {
    const edit = await openEdit();
    expect(edit.getByLabelText(/HPR ID/)).toHaveValue('dr.one@hpr');
    fireEvent.change(edit.getByLabelText('Full name'), { target: { value: 'Dentist Uno' } });
    fireEvent.click(edit.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(apiClient.patch).toHaveBeenCalled());
    expect(apiClient.patch.mock.calls[0][1]).not.toHaveProperty('hprId');
  });

  it('clears with null and blocks invalid values', async () => {
    const edit = await openEdit();
    fireEvent.change(edit.getByLabelText(/HPR ID/), { target: { value: 'bad id' } });
    fireEvent.click(edit.getByRole('button', { name: 'Save Changes' }));
    expect(apiClient.patch).not.toHaveBeenCalled();
    fireEvent.change(edit.getByLabelText(/HPR ID/), { target: { value: '' } });
    fireEvent.click(edit.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(apiClient.patch).toHaveBeenCalledWith('/clinics/my-clinic/staff/doctor-a', expect.objectContaining({ hprId: null })));
  });

  it('hides the field for ineligible roles and does not send hprId', async () => {
    const edit = await openEdit();
    fireEvent.change(edit.getByLabelText('Staff role'), { target: { value: 'RECEPTIONIST' } });
    expect(edit.queryByLabelText(/HPR ID/)).not.toBeInTheDocument();
    expect(edit.getByText(/will be removed/)).toBeInTheDocument();
    fireEvent.click(edit.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(apiClient.patch).toHaveBeenCalled());
    expect(apiClient.patch.mock.calls[0][1]).not.toHaveProperty('hprId');
  });
});

describe('AbdmFacilitySection demo mode and page visibility', () => {
  afterEach(() => { cleanup(); vi.restoreAllMocks(); browserSessionStorage.clear(); browserLocalStorage.clear(); });

  it('demo mode never calls the backend and keeps values in the session', async () => {
    const get = vi.spyOn(apiClient, 'get');
    const put = vi.spyOn(apiClient, 'put');
    const { unmount } = render(<AbdmFacilitySection demo />);
    expect(await screen.findByText('Not yet connected to ABDM')).toBeInTheDocument();
    fireEvent.change(await screen.findByLabelText(/HFR facility ID/), { target: { value: 'IN0410' } });
    fireEvent.change(screen.getByLabelText(/HIP ID/), { target: { value: 'hip-1' } });
    fireEvent.click(screen.getByRole('button', { name: /Save ABDM settings/ }));
    expect(await screen.findByText('ABDM facility identifiers saved.')).toBeInTheDocument();
    unmount();
    render(<AbdmFacilitySection demo />);
    await waitFor(() => expect(screen.getByLabelText(/HIP ID/)).toHaveValue('hip-1'));
    expect(get).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
  });

  it.each([['ORGANIZATION_ADMIN', true], ['BRANCH_ADMIN', true], ['DOCTOR', false], ['RECEPTIONIST', false]])(
    'clinic profile shows the ABDM section for %s: %s', async (role, visible) => {
      browserSessionStorage.setItem(STORAGE_KEYS.USER, JSON.stringify({ id: 'u1', role, clinicId: 'c1' }));
      browserSessionStorage.setItem(STORAGE_KEYS.TOKEN, 'synthetic-access');
      vi.spyOn(apiClient, 'get').mockImplementation(async (p) => (p.includes('abdm-facility') ? { configured: false } : { id: 'c1', name: 'Clinic' }));
      render(<ClinicProfilePage />);
      await screen.findByRole('button', { name: /Save Profile/i });
      if (visible) expect(await screen.findByRole('region', { name: 'ABDM facility settings' })).toBeInTheDocument();
      else expect(screen.queryByRole('region', { name: 'ABDM facility settings' })).not.toBeInTheDocument();
    });
});
