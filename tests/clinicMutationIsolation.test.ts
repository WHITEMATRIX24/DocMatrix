import { beforeEach, describe, expect, it, vi } from 'vitest';
import { browserLocalStorage, browserSessionStorage } from '@/services/browserStorage';
import { apiClient, requestNewAccessToken } from '@/services/apiClient';
import { billingApi } from '@/services/billingApi';
import { getAuthSessionVersion, notifyAuthSessionChanged, notifyAuthSessionRefreshed } from '@/services/authSession';
import { addPrescription, cacheBackendInvoice, clearClinicStore, createItemisedInvoice, fetchAppointmentById, getClinicSnapshot,
  recordInvoicePayment, refundInvoicePayment, refreshPrescriptions, savePatient, updatePrescription } from '@/services/clinicStore';

function deferred<T = any>() {
  let resolve!: (value: T) => void, reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function login(clinicId = 'clinic-a', id = 'user-a') {
  browserSessionStorage.setItem('docmatrix_auth_token', 'synthetic-token');
  browserSessionStorage.setItem('docmatrix_auth_user', JSON.stringify({ id, clinicId, role: 'DOCTOR' }));
}
const invoice = { id: 'invoice-a', invoiceNumber: 'INV-A', patientId: 'patient-a', status: 'ISSUED', totalAmount: 500, balance: 500, payments: [] } as any;
const details = { patientId: 'patient-a', items: [{ name: 'Review', qty: 1, unitPrice: 500, discount: 0, gstRate: 0 }] };
const prescription = { patientId: 'patient-a', diagnosis: 'Recorded diagnosis', items: [] };
beforeEach(() => { vi.restoreAllMocks(); browserSessionStorage.clear(); browserLocalStorage.clear(); clearClinicStore(); login(); });

describe('Clinic mutation response isolation', () => {
  it.each(['success', 'failure'])('discards an invoice %s after switching clinics', async outcome => {
    const remote = deferred(); vi.spyOn(billingApi, 'createAndIssueInvoice').mockReturnValue(remote.promise);
    const pending = createItemisedInvoice(details) as any;
    const rejected = expect(pending).rejects.toThrow('Session changed');
    clearClinicStore(); login('clinic-b', 'user-b');
    if (outcome === 'success') remote.resolve(invoice); else remote.reject(new Error('Rejected'));
    await rejected; expect(getClinicSnapshot().invoices).toEqual([]);
  });
  it('discards responses after re-login to the same clinic', async () => {
    const remote = deferred(); vi.spyOn(billingApi, 'createAndIssueInvoice').mockReturnValue(remote.promise);
    const pending = createItemisedInvoice(details) as any; const rejected = expect(pending).rejects.toThrow('Session changed');
    notifyAuthSessionChanged(); remote.resolve(invoice); await rejected;
    expect(getClinicSnapshot().invoices.some(i => i.backendId === invoice.id)).toBe(false);
  });
  it('detects an account change even without a store reset', async () => {
    const remote = deferred(); vi.spyOn(billingApi, 'createAndIssueInvoice').mockReturnValue(remote.promise);
    const pending = createItemisedInvoice(details) as any; const rejected = expect(pending).rejects.toThrow('Session changed');
    login('clinic-b', 'user-b'); remote.resolve(invoice); await rejected;
    expect(getClinicSnapshot().invoices.some(i => i.backendId === invoice.id)).toBe(false);
  });
  it('keeps valid pending saves when the same session refreshes', async () => {
    const remote = deferred(); vi.spyOn(billingApi, 'createAndIssueInvoice').mockReturnValue(remote.promise);
    const pending = createItemisedInvoice(details) as any;
    const currentUser = JSON.parse(browserSessionStorage.getItem('docmatrix_auth_user')!);
    browserSessionStorage.setItem('docmatrix_auth_token', 'refreshed-synthetic-token');
    browserSessionStorage.setItem('docmatrix_auth_user', JSON.stringify({ ...currentUser, clinicName: 'Updated display name' }));
    notifyAuthSessionRefreshed(); remote.resolve(invoice);
    await expect(pending).resolves.toMatchObject({ backendId: invoice.id });
  });
  it('does not discard a concurrent successful prescription when another create fails', async () => {
    const failed = deferred();
    vi.spyOn(apiClient, 'post').mockReturnValueOnce(failed.promise).mockResolvedValueOnce({ id: 'rx-successful' });
    const pending = addPrescription(prescription); const rejected = expect(pending).rejects.toThrow('Rejected');
    await addPrescription(prescription); failed.reject(new Error('Rejected')); await rejected;
    expect(getClinicSnapshot().prescriptions.map(rx => rx.id)).toContain('rx-successful');
  });
  it('does not fetch a previous clinic invoice after a delayed payment response', async () => {
    cacheBackendInvoice(invoice); const remote = deferred(); vi.spyOn(billingApi, 'recordPayment').mockReturnValue(remote.promise);
    const fetch = vi.spyOn(billingApi, 'getInvoiceById');
    const pending = recordInvoicePayment('INV-A', { amount: 100, mode: 'Cash' }) as any;
    const rejected = expect(pending).rejects.toThrow('Session changed');
    clearClinicStore(); login('clinic-b'); remote.resolve({ id: 'payment-a' }); await rejected;
    expect(fetch).not.toHaveBeenCalled(); expect(getClinicSnapshot().invoices).toEqual([]);
  });
  it('preserves a saved payment when only the following invoice refresh fails', async () => {
    cacheBackendInvoice(invoice);
    vi.spyOn(billingApi, 'recordPayment').mockResolvedValue({ id: 'saved-payment', amount: 100 } as any);
    vi.spyOn(billingApi, 'getInvoiceById').mockRejectedValue(new Error('Refresh unavailable'));
    await expect(recordInvoicePayment('INV-A', { amount: 100, mode: 'Cash' })).resolves.toMatchObject({ payments: [expect.objectContaining({ id: 'saved-payment', amount: 100 })] });
    expect(getClinicSnapshot().syncError).toContain('Payment saved');
  });
  it('preserves a saved refund when only the following invoice refresh fails', async () => {
    cacheBackendInvoice({ ...invoice, status: 'PARTIALLY_PAID', paidAmount: 100, balance: 400, payments: [{ id: 'payment-a', amount: 100, mode: 'CASH' }] });
    vi.spyOn(billingApi, 'refundPayment').mockResolvedValue({ id: 'saved-refund', amount: 100 } as any);
    vi.spyOn(billingApi, 'getInvoiceById').mockRejectedValue(new Error('Refresh unavailable'));
    await expect(refundInvoicePayment('INV-A', 'payment-a', 100)).resolves.toMatchObject({ payments: expect.arrayContaining([expect.objectContaining({ id: 'saved-refund', amount: -100 })]) });
    expect(getClinicSnapshot().syncError).toContain('Refund saved');
  });
  it.each(['success', 'failure'])('does not commit or roll back a prescription %s into a new session', async outcome => {
    const remote = deferred(); vi.spyOn(apiClient, 'post').mockReturnValue(remote.promise);
    const pending = addPrescription(prescription); const rejected = expect(pending).rejects.toThrow('Session changed');
    clearClinicStore(); login('clinic-b');
    if (outcome === 'success') remote.resolve({ id: 'rx-a' }); else remote.reject(new Error('Rejected'));
    await rejected; expect(getClinicSnapshot().prescriptions).toEqual([]);
  });
  it('does not restore old prescriptions after a failed edit', async () => {
    vi.spyOn(apiClient, 'post').mockResolvedValue({ id: 'rx-a' }); await addPrescription(prescription);
    const remote = deferred(); vi.spyOn(apiClient, 'patch').mockReturnValue(remote.promise);
    const pending = updatePrescription('rx-a', { diagnosis: 'Edited' }); const rejected = expect(pending).rejects.toThrow('Session changed');
    clearClinicStore(); login('clinic-b'); remote.reject(new Error('Rejected')); await rejected;
    expect(getClinicSnapshot().prescriptions).toEqual([]);
  });
  it('discards a delayed prescription list', async () => {
    const remote = deferred(); vi.spyOn(apiClient, 'get').mockReturnValue(remote.promise);
    const pending = refreshPrescriptions(); const rejected = expect(pending).rejects.toThrow('Session changed');
    clearClinicStore(); login('clinic-b'); remote.resolve([{ id: 'rx-a' }]); await rejected;
    expect(getClinicSnapshot().prescriptions).toEqual([]);
  });
  it('allows two distinct unlinked services with identical descriptions', async () => {
    const create = vi.spyOn(billingApi, 'createAndIssueInvoice').mockImplementation(async () => ({ ...invoice, id: crypto.randomUUID(), invoiceNumber: crypto.randomUUID() }));
    await createItemisedInvoice(details); await createItemisedInvoice(details);
    expect(create).toHaveBeenCalledTimes(2);
    expect(create.mock.calls[0][0].creationKey).not.toBe(create.mock.calls[1][0].creationKey);
  });
  it('does not invent an age or date of birth during patient registration', async () => {
    const post = vi.spyOn(apiClient, 'post').mockResolvedValue({ id: 'patient-created', patientCode: 'PAT-CREATED' });
    const patient = savePatient({ firstName: 'Synthetic', lastName: 'Patient', age: '', dateOfBirth: '', mobile: '000', gender: 'undisclosed' } as any);
    await (patient as any)._syncPromise;
    expect(patient.age).toBe('');
    expect(post.mock.calls[0][1]).toMatchObject({ dateOfBirth: undefined, age: undefined,
      medicalSafetyAlerts: expect.objectContaining({ allergiesAnswer: 'unknown' }) });
  });
  it('discards a direct appointment read after changing clinics', async () => {
    const remote = deferred(); vi.spyOn(apiClient, 'get').mockReturnValue(remote.promise);
    const pending = fetchAppointmentById('previous-appointment');
    clearClinicStore(); login('clinic-b');
    remote.resolve({ id: 'previous-appointment', patientId: 'previous-patient', date: '2030-01-07', time: '10:00', status: 'scheduled' });
    await expect(pending).resolves.toBeNull();
    expect(getClinicSnapshot().appointments).toEqual([]);
  });
  it('does not reuse a cancelled invoice when creating a replacement', async () => {
    cacheBackendInvoice({ ...invoice, status: 'VOID', appointmentId: 'visit-a' });
    const create = vi.spyOn(billingApi, 'createAndIssueInvoice').mockResolvedValue({ ...invoice, id: 'replacement', invoiceNumber: 'INV-REPLACEMENT' });
    await createItemisedInvoice({ ...details, appointmentId: 'visit-a' });
    expect(create).toHaveBeenCalledTimes(1);
  });
  it('shares the actual pending save rather than reporting an optimistic duplicate as saved', async () => {
    const remote = deferred(); const create = vi.spyOn(billingApi, 'createAndIssueInvoice').mockReturnValue(remote.promise);
    const first = createItemisedInvoice({ ...details, appointmentId: 'visit-a' }) as any;
    const second = createItemisedInvoice({ ...details, appointmentId: 'visit-a' }) as any;
    expect(second).toBe(first);
    const results = Promise.allSettled([first, second]); remote.reject(new Error('Save rejected'));
    expect((await results).every(result => result.status === 'rejected')).toBe(true);
    expect(create).toHaveBeenCalledTimes(1);
    expect(getClinicSnapshot().invoices).toEqual([]);
  });
  it('does not suppress a differently priced service whose description partially matches', async () => {
    const create = vi.spyOn(billingApi, 'createAndIssueInvoice').mockImplementation(async payload => ({
      ...invoice, id: crypto.randomUUID(), invoiceNumber: crypto.randomUUID(), totalAmount: payload.items[0].unitPrice,
    }));
    await createItemisedInvoice(details);
    const second = await createItemisedInvoice({ ...details, items: [{ ...details.items[0], name: 'Review extended', unitPrice: 900 }] });
    expect(create).toHaveBeenCalledTimes(2);
    expect(second.amount).toBe(900);
  });
  it('does not restore the old clinic list over newly saved records after an old edit fails', async () => {
    vi.spyOn(apiClient, 'post').mockResolvedValueOnce({ id: 'rx-a' }).mockResolvedValueOnce({ id: 'rx-b' });
    await addPrescription(prescription);
    const remote = deferred(); vi.spyOn(apiClient, 'patch').mockReturnValue(remote.promise);
    const pending = updatePrescription('rx-a', { diagnosis: 'Edited' });
    const rejected = expect(pending).rejects.toThrow('Session changed');
    clearClinicStore(); login('clinic-b', 'user-b');
    await addPrescription({ ...prescription, patientId: 'patient-b' });
    remote.reject(new Error('Old edit rejected')); await rejected;
    expect(getClinicSnapshot().prescriptions.map(rx => rx.id)).toEqual(['rx-b']);
  });
  it('preserves a pending save through an actual same-principal token refresh', async () => {
    const remote = deferred(); vi.spyOn(billingApi, 'createAndIssueInvoice').mockReturnValue(remote.promise);
    const pending = createItemisedInvoice(details) as any;
    const version = getAuthSessionVersion();
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: true, status: 200,
      json: async () => ({ token: 'refreshed-synthetic-token', user: { id: 'user-a', clinicId: 'clinic-a', role: 'DOCTOR', clinicName: 'Updated' } }),
    } as Response);
    expect(await requestNewAccessToken()).toBe('refreshed-synthetic-token');
    expect(getAuthSessionVersion()).toBe(version);
    remote.resolve(invoice);
    await expect(pending).resolves.toMatchObject({ backendId: invoice.id });
  });
});
