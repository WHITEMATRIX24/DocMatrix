import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { AbdmConsentService } from './consent/abdm-consent.service.js';
import { AbdmMaintenanceService } from './abdm-maintenance.service.js';

const url = process.env.BATCH1_DATABASE_URL;
if (url) {
  const target = new URL(url);
  if (target.hostname !== '127.0.0.1' || target.port !== '55440'
    || target.username !== 'batch_security' || target.searchParams.get('schema') !== 'batch1_security') {
    throw new Error('ABDM maintenance tests require the disposable local database.');
  }
}

const day = 86_400_000;
describe.skipIf(!url)('ABDM maintenance on a migration-created PostgreSQL database', () => {
  let db: PrismaClient;
  let svc: AbdmMaintenanceService;
  const audit = { recordEvent: vi.fn() };
  const now = new Date('2026-12-15T10:00:00Z');
  const make = (label: string) => db.clinic.create({ data: { name: `Maint ${label}`, slug: randomUUID(), email: `${label}@example.test`, phone: '000' } });
  const artefact = (clinicId: string, expiry: Date, status = 'GRANTED') => db.abdmConsentArtefact.create({
    data: {
      clinicId, consentId: randomUUID(), consentDetail: {}, hiTypes: ['Prescription'], status,
      dateRangeFrom: new Date(now.getTime() - 30 * day), dateRangeTo: new Date(now.getTime() - day), expiry,
    },
  });

  beforeAll(async () => {
    db = new PrismaClient({ datasources: { db: { url } } });
    svc = new AbdmMaintenanceService(db as never, new AbdmConsentService(db as never, audit as never), { enabled: false } as never);
  });
  afterAll(async () => { await db.$disconnect(); });

  it('expires due consents in every clinic and leaves the others alone', async () => {
    const [a, b] = await Promise.all([make('a'), make('b')]);
    const dueA = await artefact(a.id, new Date(now.getTime() - 1000));
    const dueB = await artefact(b.id, new Date(now.getTime() - day));
    const future = await artefact(a.id, new Date(now.getTime() + day));
    const revoked = await artefact(b.id, new Date(now.getTime() - day), 'REVOKED');
    const count = await svc.expireDueConsents(now);
    expect(count).toBeGreaterThanOrEqual(2);
    const status = async (id: string) => (await db.abdmConsentArtefact.findUniqueOrThrow({ where: { id } })).status;
    expect(await status(dueA.id)).toBe('EXPIRED');
    expect(await status(dueB.id)).toBe('EXPIRED');
    expect(await status(future.id)).toBe('GRANTED');
    expect(await status(revoked.id)).toBe('REVOKED');
  });

  it('deletes only gateway rows older than the retention period', async () => {
    const old = await db.abdmGatewayRequest.create({ data: { requestId: randomUUID(), operation: 'x', createdAt: new Date(now.getTime() - 40 * day) } });
    const recent = await db.abdmGatewayRequest.create({ data: { requestId: randomUUID(), operation: 'x', createdAt: new Date(now.getTime() - 10 * day) } });
    await svc.pruneGatewayRequests(now);
    expect(await db.abdmGatewayRequest.findUnique({ where: { id: old.id } })).toBeNull();
    expect(await db.abdmGatewayRequest.findUnique({ where: { id: recent.id } })).not.toBeNull();
  });

  it('never prunes below the 7 day floor, even if asked', async () => {
    const row = await db.abdmGatewayRequest.create({ data: { requestId: randomUUID(), operation: 'x', createdAt: new Date(now.getTime() - 3 * day) } });
    await svc.pruneGatewayRequests(now, 0);
    await svc.pruneGatewayRequests(now, Number.NaN);
    expect(await db.abdmGatewayRequest.findUnique({ where: { id: row.id } })).not.toBeNull();
  });

  it('runOnce reports counts and does not throw on failure', async () => {
    const ok = await svc.runOnce(now);
    expect(ok).toEqual({ expired: expect.any(Number), pruned: expect.any(Number) });
    const broken = new AbdmMaintenanceService({ abdmConsentArtefact: { findMany: () => { throw new Error('secret row data'); } } } as never, {} as never, { enabled: false } as never);
    expect(await broken.runOnce(now)).toBeNull();
  });
});
