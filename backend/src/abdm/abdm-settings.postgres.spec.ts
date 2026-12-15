import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { ClinicsService } from '../clinics/clinics.service.js';
import type { AuthenticatedUser } from '../common/decorators/current-user.decorator.js';
import { AbdmFacilityService } from './facility/abdm-facility.service.js';

const url = process.env.BATCH1_DATABASE_URL;
if (url) {
  const target = new URL(url);
  if (target.hostname !== '127.0.0.1' || target.port !== '55440'
    || target.username !== 'batch_security' || target.searchParams.get('schema') !== 'batch1_security') {
    throw new Error('ABDM settings tests require the disposable local database.');
  }
}

describe.skipIf(!url)('ABDM clinic settings on a migration-created PostgreSQL database', () => {
  let db: PrismaClient;
  const audit = { recordEvent: vi.fn() };
  let facilities: AbdmFacilityService;
  let clinics: ClinicsService;
  let clinicA: { id: string };
  let clinicB: { id: string };
  let actorA: AuthenticatedUser;
  let actorB: AuthenticatedUser;
  const staff: Record<string, { id: string }> = {};

  const makeClinic = (label: string) =>
    db.clinic.create({ data: { name: `Settings ${label}`, slug: randomUUID(), email: `${label}@example.test`, phone: '000' } });
  const makeUser = (clinicId: string, role: 'DOCTOR' | 'RECEPTIONIST' | 'ORGANIZATION_ADMIN') =>
    db.user.create({ data: { clinicId, fullName: `Synthetic ${role}`, email: `${randomUUID()}@example.test`, passwordHash: 'not-a-login-hash', role } });
  const actorFor = (u: { id: string; email: string; fullName: string }, clinicId: string): AuthenticatedUser =>
    ({ ...u, role: 'ORGANIZATION_ADMIN', clinicId, isPlatformAdmin: false, isPrimaryContact: true });
  const hpr = () => `HPR-${randomUUID()}`;
  const events = (action: string) => audit.recordEvent.mock.calls.map((c) => c[0]).filter((e) => e.action === action);

  beforeAll(async () => {
    db = new PrismaClient({ datasources: { db: { url } } });
    facilities = new AbdmFacilityService(db as never, audit as never);
    clinics = new ClinicsService(db as never, audit as never);
    clinicA = await makeClinic('settings-a');
    clinicB = await makeClinic('settings-b');
    actorA = actorFor(await makeUser(clinicA.id, 'ORGANIZATION_ADMIN'), clinicA.id);
    actorB = actorFor(await makeUser(clinicB.id, 'ORGANIZATION_ADMIN'), clinicB.id);
    staff.doctorA = await makeUser(clinicA.id, 'DOCTOR');
    staff.doctorA2 = await makeUser(clinicA.id, 'DOCTOR');
    staff.receptionA = await makeUser(clinicA.id, 'RECEPTIONIST');
    staff.doctorB = await makeUser(clinicB.id, 'DOCTOR');
  });
  beforeEach(() => audit.recordEvent.mockClear());
  afterAll(async () => { await db?.$disconnect(); });

  describe('facility identifiers', () => {
    it('reports "not configured" until something is saved', async () => {
      expect(await facilities.get(clinicA.id)).toMatchObject({ configured: false, hfrFacilityId: null, hipId: null });
    });

    it('saves identifiers, audits which fields changed (never their values), and keeps clinics apart', async () => {
      const saved = await facilities.save(clinicA.id, { hfrFacilityId: 'IN0410000183', hipId: 'Clinic-A-HIP' }, actorA);
      expect(saved).toMatchObject({ configured: true, hfrFacilityId: 'IN0410000183', hipId: 'Clinic-A-HIP', bridgeId: null });
      const [event] = events('ABDM_FACILITY_UPDATED');
      expect(event).toMatchObject({ clinicId: clinicA.id, actorId: actorA.id, metadata: { changedFields: ['hfrFacilityId', 'hipId'] } });
      expect(JSON.stringify(event)).not.toContain('Clinic-A-HIP');
      // clinic B sees nothing of clinic A
      expect(await facilities.get(clinicB.id)).toMatchObject({ configured: false, hipId: null });
    });

    it('rejects a HIP ID already used by another clinic, ignoring case, and saves nothing', async () => {
      await expect(facilities.save(clinicB.id, { hfrFacilityId: 'IN0000000001', hipId: 'clinic-a-hip' }, actorB))
        .rejects.toBeInstanceOf(ConflictException);
      expect((await facilities.get(clinicB.id)).configured).toBe(false);
    });

    it('lets a clinic re-save its own HIP ID, and does not audit a save that changes nothing', async () => {
      audit.recordEvent.mockClear();
      await facilities.save(clinicA.id, { hfrFacilityId: 'IN0410000183', hipId: 'Clinic-A-HIP' }, actorA);
      expect(events('ABDM_FACILITY_UPDATED')).toHaveLength(0);
    });

    it('resets the registration date only when an identifier actually changes', async () => {
      await db.abdmFacility.update({ where: { clinicId: clinicA.id }, data: { registeredAt: new Date('2026-12-01') } });
      await facilities.save(clinicA.id, { hfrFacilityId: 'IN0410000183', hipId: 'Clinic-A-HIP' }, actorA);
      expect((await facilities.get(clinicA.id)).registeredAt).not.toBeNull();
      await facilities.save(clinicA.id, { hfrFacilityId: 'IN0410000999', hipId: 'Clinic-A-HIP' }, actorA);
      expect((await facilities.get(clinicA.id)).registeredAt).toBeNull();
    });

    it('stores and clears the optional bridge ID', async () => {
      const withBridge = await facilities.save(clinicA.id, { hfrFacilityId: 'IN0410000999', hipId: 'Clinic-A-HIP', bridgeId: 'bridge-1' }, actorA);
      expect(withBridge.bridgeId).toBe('bridge-1');
      const cleared = await facilities.save(clinicA.id, { hfrFacilityId: 'IN0410000999', hipId: 'Clinic-A-HIP', bridgeId: null }, actorA);
      expect(cleared.bridgeId).toBeNull();
    });
  });

  describe('dentist HPR ID on the staff record', () => {
    it('sets an HPR ID, audits that it changed without logging the value, and lists it', async () => {
      const id = hpr();
      const updated = await clinics.updateStaff(clinicA.id, staff.doctorA.id, { hprId: id }, actorA);
      expect(updated.hprId).toBe(id);
      const [event] = events('STAFF_HPR_ID_CHANGED');
      expect(event).toMatchObject({ clinicId: clinicA.id, metadata: { staffId: staff.doctorA.id, cleared: false } });
      expect(JSON.stringify(audit.recordEvent.mock.calls)).not.toContain(id);
      const listed = (await clinics.getClinicStaff(clinicA.id)).find((s) => s.id === staff.doctorA.id);
      expect(listed?.hprId).toBe(id);
    });

    it('rejects an HPR ID already held by another staff member of the clinic, ignoring case', async () => {
      const id = hpr();
      await clinics.updateStaff(clinicA.id, staff.doctorA.id, { hprId: id }, actorA);
      await expect(clinics.updateStaff(clinicA.id, staff.doctorA2.id, { hprId: id.toLowerCase() }, actorA))
        .rejects.toBeInstanceOf(ConflictException);
      expect((await db.user.findUniqueOrThrow({ where: { id: staff.doctorA2.id } })).hprId).toBeNull();
    });

    it('allows the same value in a different clinic (each clinic is its own tenant)', async () => {
      const id = hpr();
      await clinics.updateStaff(clinicA.id, staff.doctorA.id, { hprId: id }, actorA);
      await expect(clinics.updateStaff(clinicB.id, staff.doctorB.id, { hprId: id }, actorB)).resolves.toMatchObject({ hprId: id });
    });

    it('refuses an HPR ID for a role that cannot hold one', async () => {
      await expect(clinics.updateStaff(clinicA.id, staff.receptionA.id, { hprId: hpr() }, actorA))
        .rejects.toBeInstanceOf(BadRequestException);
    });

    it('cannot touch another clinic\'s staff member', async () => {
      await expect(clinics.updateStaff(clinicA.id, staff.doctorB.id, { hprId: hpr() }, actorA))
        .rejects.toBeInstanceOf(NotFoundException);
    });

    it('leaves the HPR ID alone when it is omitted, and clears it on null', async () => {
      const id = hpr();
      await clinics.updateStaff(clinicA.id, staff.doctorA.id, { hprId: id }, actorA);
      audit.recordEvent.mockClear();
      const renamed = await clinics.updateStaff(clinicA.id, staff.doctorA.id, { fullName: 'Dr Renamed' }, actorA);
      expect(renamed.hprId).toBe(id);
      expect(events('STAFF_HPR_ID_CHANGED')).toHaveLength(0);
      const cleared = await clinics.updateStaff(clinicA.id, staff.doctorA.id, { hprId: null }, actorA);
      expect(cleared.hprId).toBeNull();
      expect(events('STAFF_HPR_ID_CHANGED')[0].metadata).toMatchObject({ cleared: true });
    });

    it('drops the HPR ID when the person moves to a role that cannot hold one', async () => {
      await clinics.updateStaff(clinicA.id, staff.doctorA2.id, { hprId: hpr() }, actorA);
      const moved = await clinics.updateStaff(clinicA.id, staff.doctorA2.id, { role: 'RECEPTIONIST' }, actorA);
      expect(moved.hprId).toBeNull();
      expect(events('STAFF_HPR_ID_CHANGED').at(-1)?.metadata).toMatchObject({ cleared: true });
    });
  });
});
