import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { AbdmConsentService } from './abdm-consent.service.js';

const url = process.env.BATCH1_DATABASE_URL;
if (url) {
  const target = new URL(url);
  if (target.hostname !== '127.0.0.1' || target.port !== '55440'
    || target.username !== 'batch_security' || target.searchParams.get('schema') !== 'batch1_security') {
    throw new Error('ABDM consent tests require the disposable local database.');
  }
}

const day = 86_400_000;
describe.skipIf(!url)('ABDM consent artefacts on a migration-created PostgreSQL database', () => {
  let db: PrismaClient;
  const audit = { recordEvent: vi.fn() };
  let svc: AbdmConsentService;
  let a: { id: string };
  let b: { id: string };
  const now = new Date('2026-12-15T10:00:00Z');
  const input = (over: Record<string, unknown> = {}) => ({
    consentId: randomUUID(),
    consentDetail: { note: 'synthetic' },
    hiTypes: ['Prescription', 'OPConsultation'],
    dateRangeFrom: new Date(now.getTime() - 30 * day),
    dateRangeTo: new Date(now.getTime() - day),
    expiry: new Date(now.getTime() + 7 * day),
    ...over,
  });
  const scope = (over: Record<string, unknown> = {}) => ({
    hiType: 'Prescription', from: new Date(now.getTime() - 10 * day), to: new Date(now.getTime() - 2 * day), ...over,
  });
  const make = (label: string) => db.clinic.create({ data: { name: `Consent ${label}`, slug: randomUUID(), email: `${label}@example.test`, phone: '000' } });

  beforeAll(async () => {
    db = new PrismaClient({ datasources: { db: { url } } });
    svc = new AbdmConsentService(db as never, audit as never);
    a = await make('a');
    b = await make('b');
  });
  beforeEach(() => audit.recordEvent.mockClear());
  afterAll(async () => { await db?.$disconnect(); });

  it('stores a consent, is idempotent, and audits without the artefact body', async () => {
    const i = input();
    const first = await svc.record(a.id, i, now);
    expect(first.status).toBe('GRANTED');
    expect((await svc.record(a.id, i, now)).id).toBe(first.id);
    expect(await db.abdmConsentArtefact.count({ where: { consentId: i.consentId } })).toBe(1);
    expect(audit.recordEvent).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(audit.recordEvent.mock.calls)).not.toContain('synthetic');
  });

  it('rejects bad input', async () => {
    await expect(svc.record(a.id, input({ hiTypes: [] }), now)).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc.record(a.id, input({ expiry: new Date(now.getTime() - 1) }), now)).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc.record(a.id, input({ dateRangeFrom: new Date(now.getTime() + day) }), now)).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc.record(a.id, input({ dateRangeTo: new Date('nope') }), now)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('enforces status, expiry, HI type and date range', async () => {
    const i = input();
    await svc.record(a.id, i, now);
    await expect(svc.assertCovers(a.id, i.consentId, scope(), now)).resolves.toBeUndefined();
    await expect(svc.assertCovers(a.id, i.consentId, scope({ hiType: 'DiagnosticReport' }), now)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(svc.assertCovers(a.id, i.consentId, scope({ from: new Date(now.getTime() - 60 * day) }), now)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(svc.assertCovers(a.id, i.consentId, scope({ to: now }), now)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(svc.assertCovers(a.id, i.consentId, scope(), new Date(now.getTime() + 8 * day))).rejects.toBeInstanceOf(ForbiddenException);
    await expect(svc.assertCovers(a.id, 'missing', scope(), now)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('revocation blocks sharing and is not undone by a repeated notify', async () => {
    const i = input();
    await svc.record(a.id, i, now);
    expect(await svc.revoke(a.id, i.consentId)).toBe(true);
    expect(await svc.revoke(a.id, i.consentId)).toBe(false);
    await svc.record(a.id, i, now);
    await expect(svc.assertCovers(a.id, i.consentId, scope(), now)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('expireDue marks only this clinic’s due consents', async () => {
    const mineDue = input({ expiry: new Date(now.getTime() + day) });
    const mineLive = input();
    const otherDue = input({ expiry: new Date(now.getTime() + day) });
    await svc.record(a.id, mineDue, now);
    await svc.record(a.id, mineLive, now);
    await svc.record(b.id, otherDue, now);
    const later = new Date(now.getTime() + 2 * day);
    expect(await svc.expireDue(a.id, later)).toBeGreaterThanOrEqual(1);
    const status = async (id: string) => (await db.abdmConsentArtefact.findUnique({ where: { consentId: id } }))!.status;
    expect(await status(mineDue.consentId)).toBe('EXPIRED');
    expect(await status(mineLive.consentId)).toBe('GRANTED');
    expect(await status(otherDue.consentId)).toBe('GRANTED');
  });

  it('keeps clinics apart', async () => {
    const i = input();
    await svc.record(a.id, i, now);
    await expect(svc.assertCovers(b.id, i.consentId, scope(), now)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(svc.record(b.id, i, now)).rejects.toBeInstanceOf(ForbiddenException);
    expect(await svc.revoke(b.id, i.consentId)).toBe(false);
    await expect(svc.assertCovers(a.id, i.consentId, scope(), now)).resolves.toBeUndefined();
  });
});
