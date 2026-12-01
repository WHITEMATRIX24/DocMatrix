import { describe, expect, it, vi } from 'vitest';
import { lastValueFrom, of, throwError } from 'rxjs';
import { SecurityAuditInterceptor } from './security-audit.interceptor.js';

const context = { switchToHttp: () => ({ getRequest: () => ({ user: { id: 'synthetic-user', clinicId: 'synthetic-clinic' }, method: 'POST', headers: {}, params: {} }) }) } as any;
describe('Security audit response accuracy', () => {
  it('does not run a mutation when the initial durable audit write fails', async () => {
    const audit = { recordRequest: vi.fn().mockRejectedValue(new Error('Audit unavailable')) };
    const handle = vi.fn(() => of({ saved: true }));
    await expect(lastValueFrom(new SecurityAuditInterceptor(audit as any).intercept(context, { handle }))).rejects.toThrow('Audit unavailable');
    expect(handle).not.toHaveBeenCalled();
  });
  it('preserves success when completion auditing fails after a committed mutation', async () => {
    const audit = { recordRequest: vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('Audit unavailable')) };
    const result = { saved: true };
    await expect(lastValueFrom(new SecurityAuditInterceptor(audit as any).intercept(context, { handle: () => of(result) }))).resolves.toBe(result);
    expect(audit.recordRequest).toHaveBeenCalledTimes(2);
  });
  it('preserves the actual business error when failure auditing also fails', async () => {
    const audit = { recordRequest: vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('Audit unavailable')) };
    const error = new Error('Slot already occupied');
    await expect(lastValueFrom(new SecurityAuditInterceptor(audit as any).intercept(context, { handle: () => throwError(() => error) }))).rejects.toBe(error);
  });
});
