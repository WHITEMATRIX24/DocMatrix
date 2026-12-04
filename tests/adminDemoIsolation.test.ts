import { afterEach, describe, expect, it, vi } from 'vitest';
import { browserSessionStorage } from '../src/services/browserStorage';
import {
  getPermissionUser,
  getTestModeDemoUser,
  isTestModeDemoEnabled,
} from '../src/services/permissions';

afterEach(() => {
  vi.unstubAllEnvs();
  browserSessionStorage.removeItem('docmatrix-demo-session');
});

describe('Frontend Admin / Demo Fallback Environment Guard', () => {
  it('disables demo-session privilege fallback when MODE is production or development', () => {
    browserSessionStorage.setItem('docmatrix-demo-session', 'usr-101');
    expect(isTestModeDemoEnabled()).toBe(true);
    expect(getTestModeDemoUser()?.role).toBe('ORGANIZATION_ADMIN');

    vi.stubEnv('MODE', 'production');
    expect(isTestModeDemoEnabled()).toBe(false);
    expect(getTestModeDemoUser()).toBeNull();
    expect(getPermissionUser()).toBeNull();

    vi.stubEnv('MODE', 'development');
    expect(isTestModeDemoEnabled()).toBe(false);
    expect(getTestModeDemoUser()).toBeNull();
    expect(getPermissionUser()).toBeNull();
  });
});
