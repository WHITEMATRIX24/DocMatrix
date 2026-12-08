import 'reflect-metadata';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Reflector } from '@nestjs/core';
import { randomBytes } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { AccessPolicyGuard } from '../common/guards/access-policy.guard.js';
import { Roles } from '../common/decorators/roles.decorator.js';
import { isPublicAddress } from '../common/security-http.js';
import { AccountRequestService } from '../auth/account-request.service.js';
import { MfaService } from '../auth/mfa.service.js';
import { AuthService } from '../auth/auth.service.js';
import { SecurityAlertService } from '../common/services/security-alert.service.js';

afterEach(() => vi.unstubAllEnvs());
function endpoint() {}
class Controller {}
function context(user: any, path = '/new-endpoint') {
  const req = { user, path, method: 'GET' };
  return { getHandler: () => endpoint, getClass: () => Controller,
    switchToHttp: () => ({ getRequest: () => req, getResponse: () => ({ setHeader: vi.fn() }) }) } as any;
}
describe('Audit access policy regressions', () => {
  const user = { id: 'u', clinicId: 'c', role: 'DOCTOR' };
  it('denies a newly added endpoint without a declared access policy', async () => {
    const guard = new AccessPolicyGuard(new Reflector(), {} as any, {} as any);
    await expect(guard.canActivate(context(user))).rejects.toThrow('policy is missing');
  });
  it('denies missing authentication and platform-to-clinic access', async () => {
    const guard = new AccessPolicyGuard(new Reflector(), {} as any, {} as any);
    expect(await guard.canActivate(context(null))).toBe(false);
    await expect(guard.canActivate(context({ ...user, isPlatformAdmin: true }))).rejects.toThrow('Clinic staff');
  });
  it('enforces declared roles and user limits across IP addresses', async () => {
    class ScopedController { read() {} }
    Roles('DOCTOR')(ScopedController);
    const limits = { defaultLimit: 100, consume: vi.fn().mockResolvedValueOnce({ allowed: true }).mockResolvedValueOnce({ allowed: false, retryAfterSeconds: 60 }) };
    const guard = new AccessPolicyGuard(new Reflector(), { clinic: { findUnique: vi.fn().mockResolvedValue({ status: 'ACTIVE' }) } } as any, limits as any);
    const ctx = context(user); ctx.getClass = () => ScopedController;
    expect(await guard.canActivate(ctx)).toBe(true);
    await expect(guard.canActivate(ctx)).rejects.toThrow('Too many');
    expect(limits.consume.mock.calls[0][0]).toBe(limits.consume.mock.calls[1][0]);
    await expect(guard.canActivate({ ...ctx, switchToHttp: context({ ...user, role: 'LAB_TECHNICIAN' }).switchToHttp })).rejects.toThrow('Role');
  });
});

describe('Account request privacy', () => {
  it('encrypts requests and returns the same response without querying account existence', async () => {
    vi.stubEnv('AUTH_ENCRYPTION_KEY', randomBytes(32).toString('hex'));
    const db: any = { accountRequest: { create: vi.fn() }, user: { findUnique: vi.fn() } };
    const mfa = new MfaService(db);
    const limits: any = { consume: vi.fn().mockResolvedValue({ allowed: true }) };
    const requests = new AccountRequestService(db, mfa, limits);
    const first = await requests.enqueue('RESET', 'known@example.test');
    const second = await requests.enqueue('RESET', 'unknown@example.test');
    expect(first).toEqual(second);
    expect(db.user.findUnique).not.toHaveBeenCalled();
    const payload = db.accountRequest.create.mock.calls[0][0].data.encryptedPayload;
    expect(payload).not.toContain('known@example.test');
    expect(JSON.parse(mfa.decryptPayload(payload).toString()).email).toBe('known@example.test');
    limits.consume.mockResolvedValue({ allowed: false });
    expect(await requests.enqueue('RESET', 'known@example.test')).toEqual(first);
    expect(db.accountRequest.create).toHaveBeenCalledTimes(2);
  });
  it('queues only a password hash and never issues a registration session', async () => {
    const enqueue = vi.fn().mockResolvedValue({ success: true });
    const sessions: any = { createSession: vi.fn() };
    const auth = new AuthService({} as any, {} as any, sessions, undefined, undefined, undefined, { enqueue } as any);
    const dto = { email: 'owner@example.test', password: 'SyntheticRegistration!', fullName: 'Owner', clinicName: 'Clinic', mobile: '000' };
    await auth.registerClinic(dto);
    const payload = enqueue.mock.calls[0][2];
    expect(payload.password).toBeUndefined();
    expect(await bcrypt.compare(dto.password, payload.passwordHash)).toBe(true);
    expect(bcrypt.getRounds(payload.passwordHash)).toBe(12);
    expect(sessions.createSession).not.toHaveBeenCalled();
  });
});

describe('Network and monitoring defenses', () => {
  it.each(['127.0.0.1', '10.0.0.1', '169.254.169.254', '192.168.1.1', '::1', 'fc00::1', '::ffff:127.0.0.1'])('rejects internal destination %s', address => {
    expect(isPublicAddress(address)).toBe(false);
  });
  it('accepts public IPv4 and IPv6 addresses', () => {
    expect(isPublicAddress('8.8.8.8')).toBe(true);
    expect(isPublicAddress('2606:4700:4700::1111')).toBe(true);
  });
  it('persists a security spike alert and suppresses repeated alerts during cooldown', async () => {
    const limits: any = { getIpSubnetPrefix: (ip: string) => ip, consume: vi.fn()
      .mockResolvedValueOnce({ allowed: false }).mockResolvedValueOnce({ allowed: true })
      .mockResolvedValueOnce({ allowed: false }).mockResolvedValueOnce({ allowed: false }) };
    const audit: any = { recordRequest: vi.fn() };
    const alerts = new SecurityAlertService(limits, audit);
    await alerts.observe(401, '198.51.100.1'); await alerts.observe(401, '198.51.100.1');
    expect(audit.recordRequest).toHaveBeenCalledTimes(1);
    expect(audit.recordRequest.mock.calls[0][0].action).toBe('SECURITY_SPIKE_ALERT');
  });
});
