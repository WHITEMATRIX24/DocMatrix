import { describe, expect, it, vi } from 'vitest';
import { Logger } from '@nestjs/common';
import { lastValueFrom, of, throwError } from 'rxjs';
import { SecurityAuditInterceptor } from './security-audit.interceptor.js';

const context = { switchToHttp: () => ({ getRequest: () => ({ user: { id: 'synthetic-user', clinicId: 'synthetic-clinic' }, method: 'POST', headers: {}, params: {} }) }) } as any;
describe('Security audit response accuracy', () => {
  it('does not run a mutation when the initial durable audit write fails', async () => {
    const audit = { recordRequest: vi.fn().mockRejectedValue(new Error('Audit unavailable')) };
    const handle = vi.fn(() => of({ saved: true }));
    await expect(lastValueFrom(new SecurityAuditInterceptor(audit as any).intercept(context, { handle }))).rejects.toThrow('Audit unavailable');
    expect(handle).not.toHaveBeenCalled();
    expect(audit.recordRequest).toHaveBeenCalledTimes(1);
  });
  it('preserves success and logs error when completion auditing fails after a committed mutation', async () => {
    const logSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    try {
      const audit = { recordRequest: vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('Audit unavailable')) };
      const result = { saved: true };
      await expect(lastValueFrom(new SecurityAuditInterceptor(audit as any).intercept(context, { handle: () => of(result) }))).resolves.toBe(result);
      expect(audit.recordRequest).toHaveBeenCalledTimes(2);
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('Completion audit could not be persisted; the action outcome is preserved.'));
    } finally {
      logSpy.mockRestore();
    }
  });
  it('preserves the actual business error and logs error when failure auditing also fails', async () => {
    const logSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    try {
      const audit = { recordRequest: vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('Audit unavailable')) };
      const error = new Error('Slot already occupied');
      await expect(lastValueFrom(new SecurityAuditInterceptor(audit as any).intercept(context, { handle: () => throwError(() => error) }))).rejects.toBe(error);
      expect(audit.recordRequest).toHaveBeenCalledTimes(2);
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('Completion audit could not be persisted; the action outcome is preserved.'));
    } finally {
      logSpy.mockRestore();
    }
  });
});
