import 'reflect-metadata';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { UnauthorizedException, ValidationPipe } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { PrismaClient, StaffRole } from '@prisma/client';
import bcrypt from 'bcryptjs';
import request from 'supertest';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuthService } from '../auth/auth.service.js';
import { AccountRequestService } from '../auth/account-request.service.js';
import { JwtStrategy } from '../auth/jwt.strategy.js';
import { SessionService } from '../auth/session.service.js';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard.js';
import { AuthenticatedUser } from '../common/decorators/current-user.decorator.js';
import { BillingController } from '../billing/billing.controller.js';
import { BillingService } from '../billing/billing.service.js';
import { BillingPermissionGuard } from '../billing/guards/billing-permission.guard.js';
import { ClinicalController } from '../clinical/clinical.controller.js';
import { ClinicalService } from '../clinical/clinical.service.js';
import { OdontogramService } from '../clinical/odontogram.service.js';
import { SubscriptionsController } from '../subscriptions/subscriptions.controller.js';
import { SubscriptionsService } from '../subscriptions/subscriptions.service.js';
import { ClinicExportService } from './clinic-export.service.js';
import { AllExceptionsFilter } from '../common/filters/all-exceptions.filter.js';
import { ClinicsController } from './clinics.controller.js';
import { ClinicsService } from './clinics.service.js';
import { BranchesController } from './branches.controller.js';
import { BranchesService } from './branches.service.js';
import { ensurePrimaryBranch } from './branch.util.js';
import { CreateStaffDto } from './dto/create-staff.dto.js';
import { UpdateStaffDto } from './dto/update-staff.dto.js';
import { CreateBranchDto } from './dto/create-branch.dto.js';
import { UpdateBranchDto } from './dto/update-branch.dto.js';

const url = process.env.BATCH1_DATABASE_URL;
if (url) {
  const target = new URL(url);
  if (target.hostname !== '127.0.0.1' || target.port !== '55440' || target.username !== 'batch_security') {
    throw new Error('Disposable local database required.');
  }
}

// Vitest does not emit design metadata; supply what the Nest build would emit.
const meta = (types: unknown[], target: object, method?: string) =>
  method ? Reflect.defineMetadata('design:paramtypes', types, target, method) : Reflect.defineMetadata('design:paramtypes', types, target);
meta([AuthenticatedUser, CreateStaffDto], ClinicsController.prototype, 'addStaff');
meta([AuthenticatedUser, String, UpdateStaffDto], ClinicsController.prototype, 'updateStaff');
meta([AuthenticatedUser, CreateBranchDto], BranchesController.prototype, 'create');
meta([AuthenticatedUser, String, UpdateBranchDto], BranchesController.prototype, 'update');
meta([SubscriptionsService], SubscriptionsController);
meta([ClinicalService, OdontogramService], ClinicalController);

const password = 'Synthetic-Staff-2026!';

describe.skipIf(!url)('Branch staff management on PostgreSQL', () => {
  let db: PrismaClient, app: any, auth: AuthService, sessions: SessionService;
  const jwt = new JwtService({ secret: 'synthetic-test-key-for-branch-authorization', signOptions: { expiresIn: '15m' } });
  const events: any[] = [];
  const audit = { recordEvent: (event: any) => { events.push(event); } } as any;
  let passwordHash: string;

  beforeAll(async () => {
    passwordHash = await bcrypt.hash(password, 4);
    db = new PrismaClient({ datasources: { db: { url: url! } } });
    await db.$connect();
    sessions = new SessionService(db as any);
    auth = new AuthService(db as any, jwt, sessions, undefined, audit);
    const fixture = await Test.createTestingModule({
      controllers: [BranchesController, ClinicsController, BillingController, ClinicalController, SubscriptionsController],
      providers: [
        { provide: PrismaService, useValue: db },
        { provide: ClinicsService, useValue: new ClinicsService(db as any, audit) },
        { provide: BranchesService, useValue: new BranchesService(db as any, audit) },
        { provide: ClinicExportService, useValue: { export: async () => ({ exported: true }) } },
        { provide: BillingService, useValue: { createTariff: async () => ({}), getTariffs: async () => [] } },
        { provide: ClinicalService, useValue: { createConsentTemplate: async () => ({}), getConsentTemplates: async () => [] } },
        { provide: OdontogramService, useValue: {} },
        { provide: SubscriptionsService, useValue: { getCurrentSubscription: async () => ({}) } },
      ],
    }).overrideGuard(JwtAuthGuard).useValue({ canActivate: async (ctx: any) => {
      const req = ctx.switchToHttp().getRequest();
      try {
        const payload = jwt.verify(req.headers.authorization?.replace(/^Bearer /, ''));
        req.user = await JwtStrategy.prototype.validate.call({ prisma: db, sessionService: sessions } as any, payload);
        return true;
      } catch { throw new UnauthorizedException(); }
    } }).overrideGuard(BillingPermissionGuard).useValue(new BillingPermissionGuard(new Reflector())).compile();
    app = fixture.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true }));
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.init();
  });
  afterAll(async () => { await app?.close(); await db?.$disconnect(); });

  async function makeUser(clinicId: string, role: StaffRole, branchId: string | null, extra: object = {}) {
    return db.user.create({ data: { clinicId, role, branchId, fullName: `${role} ${randomUUID().slice(0, 4)}`, email: `${randomUUID()}@example.test`, passwordHash, ...extra } });
  }
  async function makeClinic() {
    const clinic = await db.clinic.create({ data: { name: 'Synthetic clinic', slug: randomUUID(), email: 'c@example.test', phone: '000', city: 'Kochi', status: 'ACTIVE' } });
    const main = await db.$transaction(tx => ensurePrimaryBranch(tx, clinic.id));
    const owner = await makeUser(clinic.id, 'ORGANIZATION_ADMIN', null, { isPrimaryContact: true });
    return { id: clinic.id, main, owner };
  }
  const login = async (user: { email: string }) => auth.login({ email: user.email, password });
  const as = (token: string) => {
    const send = (method: 'get' | 'post' | 'patch' | 'put' | 'delete', route: string) =>
      request(app.getHttpServer())[method](route).set('Authorization', `Bearer ${token}`);
    return {
      get: (route: string) => send('get', route), post: (route: string) => send('post', route),
      patch: (route: string) => send('patch', route), put: (route: string) => send('put', route),
      delete: (route: string) => send('delete', route),
    };
  };
  const base = '/clinics/my-clinic';
  const staffBody = (extra: object = {}) => ({ fullName: 'New Staff', email: `${randomUUID()}@example.test`, password, role: 'DOCTOR', ...extra });

  let a: Awaited<ReturnType<typeof makeClinic>>, b: Awaited<ReturnType<typeof makeClinic>>;
  let owner: ReturnType<typeof as>, calicut: any, kochiAdmin: any, kochiDoctor: any, calicutDoctor: any;

  beforeEach(async () => {
    events.length = 0;
    a = await makeClinic();
    b = await makeClinic();
    owner = as((await login(a.owner)).token);
    calicut = (await owner.post(`${base}/branches`).send({ name: 'Calicut', city: 'Calicut' }).expect(201)).body;
    kochiAdmin = await makeUser(a.id, 'BRANCH_ADMIN', a.main.id);
    kochiDoctor = await makeUser(a.id, 'DOCTOR', a.main.id);
    calicutDoctor = await makeUser(a.id, 'DOCTOR', calicut.id);
  });

  describe('branches', () => {
    it('creates, lists and updates branches for Organization Admins', async () => {
      const list = (await owner.get(`${base}/branches`).expect(200)).body;
      expect(list.map((x: any) => [x.name, x.isPrimary, x.activeStaffCount])).toEqual([['Main Branch', true, 2], ['Calicut', false, 1]]);
      const updated = (await owner.patch(`${base}/branches/${calicut.id}`).send({ name: 'Calicut Central', phone: '' }).expect(200)).body;
      expect(updated).toMatchObject({ name: 'Calicut Central', phone: null, city: 'Calicut' });
      expect(events.map(e => e.action)).toEqual(expect.arrayContaining(['BRANCH_CREATED', 'BRANCH_UPDATED']));
    });
    it('rejects duplicate names, including a different case, and invalid input', async () => {
      await owner.post(`${base}/branches`).send({ name: 'CALICUT' }).expect(409);
      await owner.patch(`${base}/branches/${calicut.id}`).send({ name: 'main branch' }).expect(409);
      await owner.post(`${base}/branches`).send({ name: '   ' }).expect(400);
      await owner.post(`${base}/branches`).send({ name: 'X', isPrimary: true }).expect(400);
    });
    it('shows a Branch Admin only their branch and refuses changes', async () => {
      const admin = as((await login(kochiAdmin)).token);
      expect((await admin.get(`${base}/branches`).expect(200)).body.map((x: any) => x.id)).toEqual([a.main.id]);
      await admin.post(`${base}/branches`).send({ name: 'Thrissur' }).expect(403);
      await admin.patch(`${base}/branches/${a.main.id}`).send({ name: 'Renamed' }).expect(403);
    });
    it('deactivates only an empty, non-primary branch', async () => {
      await owner.patch(`${base}/branches/${calicut.id}`).send({ isActive: false }).expect(409);
      await owner.patch(`${base}/branches/${a.main.id}`).send({ isActive: false }).expect(400);
      await owner.patch(`${base}/staff/${calicutDoctor.id}`).send({ isActive: false }).expect(200);
      await owner.patch(`${base}/branches/${calicut.id}`).send({ isActive: false }).expect(200);
      // neither new staff nor a reactivation may land in an inactive branch
      await owner.post(`${base}/staff`).send(staffBody({ branchId: calicut.id })).expect(400);
      await owner.patch(`${base}/staff/${calicutDoctor.id}`).send({ isActive: true }).expect(400);
      expect(events.map(e => e.action)).toContain('BRANCH_DEACTIVATED');
    });
    it('cannot reach another clinic\'s branches', async () => {
      await owner.patch(`${base}/branches/${b.main.id}`).send({ name: 'Taken over' }).expect(404);
      await owner.get(`${base}/staff?branchId=${b.main.id}`).expect(404);
      await owner.post(`${base}/staff`).send(staffBody({ branchId: b.main.id })).expect(404);
      await owner.patch(`${base}/staff/${kochiDoctor.id}`).send({ branchId: b.main.id }).expect(404);
    });
    it('never leaves active staff in a deactivated branch under concurrency', async () => {
      const empty = (await owner.post(`${base}/branches`).send({ name: 'Race' }).expect(201)).body;
      await Promise.all([
        owner.patch(`${base}/branches/${empty.id}`).send({ isActive: false }),
        owner.post(`${base}/staff`).send(staffBody({ branchId: empty.id })),
      ]);
      const branch = await db.branch.findUniqueOrThrow({ where: { id: empty.id } });
      const active = await db.user.count({ where: { branchId: empty.id, isActive: true } });
      expect(branch.isActive || active === 0).toBe(true);
    });
  });

  describe('database constraints', () => {
    it('refuses a branch of another clinic, a branch without a clinic and a second primary', async () => {
      await expect(db.user.update({ where: { id: kochiDoctor.id }, data: { branchId: b.main.id } })).rejects.toThrow();
      await expect(db.$executeRaw`UPDATE "User" SET "clinicId" = NULL WHERE "id" = ${kochiDoctor.id}`).rejects.toThrow();
      await expect(db.branch.create({ data: { clinicId: a.id, name: 'Second primary', isPrimary: true } })).rejects.toThrow();
    });
    it('creates exactly one primary branch when called concurrently', async () => {
      const clinic = await db.clinic.create({ data: { name: 'Bare', slug: randomUUID(), email: 'x@example.test', phone: '000' } });
      const results = await Promise.all([1, 2, 3].map(() => db.$transaction(tx => ensurePrimaryBranch(tx, clinic.id))));
      expect(new Set(results.map(r => r.id)).size).toBe(1);
      expect(await db.branch.count({ where: { clinicId: clinic.id } })).toBe(1);
    });
  });

  describe('staff visibility and assignment', () => {
    const ids = (response: any) => response.body.map((x: any) => x.id).sort();
    it('gives Organization Admins all, one branch or unassigned', async () => {
      const stray = await makeUser(a.id, 'NURSE', null);
      expect(ids(await owner.get(`${base}/staff`))).toEqual([a.owner.id, kochiAdmin.id, kochiDoctor.id, calicutDoctor.id, stray.id].sort());
      const one = await owner.get(`${base}/staff?branchId=${calicut.id}`).expect(200);
      expect(ids(one)).toEqual([calicutDoctor.id]);
      expect(one.body[0]).toMatchObject({ branchId: calicut.id, branch: { id: calicut.id, name: 'Calicut' } });
      expect(one.body[0].passwordHash).toBeUndefined();
      expect(ids(await owner.get(`${base}/staff?branchId=unassigned`))).toEqual([stray.id]);
      await owner.get(`${base}/staff?branchId=${a.main.id}&branchId=${calicut.id}`).expect(404);
    });
    it('scopes a Branch Admin to their own branch', async () => {
      const admin = as((await login(kochiAdmin)).token);
      expect(ids(await admin.get(`${base}/staff`))).toEqual([kochiAdmin.id, kochiDoctor.id].sort());
      await admin.get(`${base}/staff?branchId=${calicut.id}`).expect(404);
      await admin.get(`${base}/staff?branchId=unassigned`).expect(404);
      await admin.patch(`${base}/staff/${calicutDoctor.id}`).send({ fullName: 'No' }).expect(404);
      await admin.delete(`${base}/staff/${calicutDoctor.id}`).expect(404);
      await admin.patch(`${base}/staff/${a.owner.id}`).send({ fullName: 'No' }).expect(404);
    });
    it('lets a Branch Admin manage non-admins of their branch without moving them', async () => {
      const other = await makeUser(a.id, 'BRANCH_ADMIN', a.main.id);
      const admin = as((await login(kochiAdmin)).token);
      const created = (await admin.post(`${base}/staff`).send(staffBody()).expect(201)).body;
      expect(created.branchId).toBe(a.main.id);
      await admin.patch(`${base}/staff/${created.id}`).send({ fullName: 'Renamed', branchId: a.main.id }).expect(200);
      await admin.patch(`${base}/staff/${created.id}`).send({ branchId: calicut.id }).expect(403);
      await admin.post(`${base}/staff`).send(staffBody({ branchId: calicut.id })).expect(404);
      await admin.post(`${base}/staff`).send(staffBody({ role: 'BRANCH_ADMIN' })).expect(403);
      await admin.patch(`${base}/staff/${other.id}`).send({ fullName: 'No' }).expect(403);
      await admin.delete(`${base}/staff/${created.id}`).expect(200);
    });
    it('gives a Branch Admin without a branch no staff access', async () => {
      const lost = as((await login(await makeUser(a.id, 'BRANCH_ADMIN', null))).token);
      await lost.get(`${base}/staff`).expect(403);
      await lost.get(`${base}/staff/roles`).expect(403);
      await lost.post(`${base}/staff`).send(staffBody()).expect(403);
      await lost.patch(`${base}/staff/${kochiDoctor.id}`).send({ fullName: 'No' }).expect(403);
      await lost.delete(`${base}/staff/${kochiDoctor.id}`).expect(403);
      await lost.get(`${base}/branches`).expect(403);
    });
    it('tells clients a missing branch assignment apart from other refusals with a machine-readable code', async () => {
      const lost = as((await login(await makeUser(a.id, 'BRANCH_ADMIN', null))).token);
      for (const route of ['/staff', '/export', '', '/branches']) {
        const response = await lost.get(`${base}${route}`).expect(403);
        expect(response.body).toMatchObject({ statusCode: 403, code: 'BRANCH_ASSIGNMENT_REQUIRED' });
        expect(response.body.message).toMatch(/No branch is assigned/);
      }
      // An assigned Branch Admin refused for another reason must not carry that code.
      const assigned = as((await login(kochiAdmin)).token);
      const refused = await assigned.get(`${base}/export`).expect(403);
      expect(refused.body.code).toBeUndefined();
      expect(refused.body.message).toMatch(/Organization Administrators/);
      const outsideOwn = await assigned.post(`${base}/branches`).send({ name: 'No' }).expect(403);
      expect(outsideOwn.body.code).toBeUndefined();
    });
    it('denies a Branch Admin without a branch every clinic endpoint, even in a single-branch clinic', async () => {
      const admin = await makeUser(b.id, 'BRANCH_ADMIN', null);
      await makeUser(b.id, 'DOCTOR', b.main.id);
      const lost = as((await login(admin)).token);
      expect(await db.branch.count({ where: { clinicId: b.id, isActive: true } })).toBe(1);
      for (const route of ['/export', '/activity-log', '/staff', '/staff/roles', '/practitioners', '/branches', '', '/clinical-config']) {
        const response = await lost.get(`${base}${route}`);
        expect([route, response.status]).toEqual([route, 403]);
        expect(JSON.stringify(response.body)).not.toContain('@example.test');
      }
    });
    it('defaults new staff to the primary branch and keeps Organization Admins unassigned', async () => {
      expect((await owner.post(`${base}/staff`).send(staffBody()).expect(201)).body.branchId).toBe(a.main.id);
      expect((await owner.post(`${base}/staff`).send(staffBody({ role: 'ORGANIZATION_ADMIN' })).expect(201)).body.branchId).toBeNull();
      await owner.post(`${base}/staff`).send(staffBody({ role: 'ORGANIZATION_ADMIN', branchId: calicut.id })).expect(400);
      await owner.post(`${base}/staff`).send(staffBody({ branchId: '' })).expect(400);
      expect((await owner.patch(`${base}/staff/${kochiDoctor.id}`).send({ role: 'ORGANIZATION_ADMIN' }).expect(200)).body.branchId).toBeNull();
      expect((await owner.patch(`${base}/staff/${kochiDoctor.id}`).send({ role: 'DOCTOR' }).expect(200)).body.branchId).toBe(a.main.id);
    });
    it('audits a branch move and ends the moved member\'s sessions', async () => {
      const before = await login(kochiDoctor);
      await as(before.token).get(`${base}/practitioners`).expect(200);
      await owner.patch(`${base}/staff/${kochiDoctor.id}`).send({ branchId: calicut.id }).expect(200);
      await as(before.token).get(`${base}/practitioners`).expect(401);
      await expect(sessions.rotateRefreshToken(before.refreshToken)).rejects.toThrow();
      expect(events).toContainEqual(expect.objectContaining({ action: 'STAFF_BRANCH_CHANGED', actorId: a.owner.id,
        metadata: { staffId: kochiDoctor.id, previousBranchId: a.main.id, branchId: calicut.id } }));
    });
    it('keeps the practitioner list clinic-wide', async () => {
      const admin = as((await login(kochiAdmin)).token);
      expect(ids(await admin.get(`${base}/practitioners`))).toEqual([kochiDoctor.id, calicutDoctor.id].sort());
    });
  });

  describe('concurrent staff changes', () => {
    /** Sends a request while another transaction holds an uncommitted change, then commits it. */
    async function whileChanging(change: (tx: any) => Promise<unknown>, send: () => PromiseLike<any>) {
      let commit!: () => void, changed!: () => void;
      const held = new Promise<void>(resolve => { commit = resolve; });
      const ready = new Promise<void>(resolve => { changed = resolve; });
      const transaction = db.$transaction(async tx => { await change(tx); changed(); await held; }, { timeout: 20_000 });
      await ready;
      const pending = send().then(response => response);
      await delay(700);
      commit();
      await transaction;
      return pending;
    }
    const patch = (id: string, data: object) => (tx: any) => tx.user.update({ where: { id }, data });
    const row = (id: string) => db.user.findUniqueOrThrow({ where: { id } });

    it('refuses a Branch Admin edit of someone who is being moved out of the branch', async () => {
      const admin = as((await login(kochiAdmin)).token);
      const response = await whileChanging(patch(kochiDoctor.id, { branchId: calicut.id }),
        () => admin.patch(`${base}/staff/${kochiDoctor.id}`).send({ fullName: 'Stale edit' }));
      expect(response.status).toBe(404);
      expect((await row(kochiDoctor.id)).fullName).toBe(kochiDoctor.fullName);
    });
    it('refuses a Branch Admin removal of someone who is being moved out of the branch', async () => {
      const admin = as((await login(kochiAdmin)).token);
      const response = await whileChanging(patch(kochiDoctor.id, { branchId: calicut.id }),
        () => admin.delete(`${base}/staff/${kochiDoctor.id}`));
      expect(response.status).toBe(404);
      expect((await row(kochiDoctor.id)).isActive).toBe(true);
    });
    it('authorizes with the Branch Admin\'s current branch, not the one at the start of the request', async () => {
      const admin = as((await login(kochiAdmin)).token);
      const response = await whileChanging(patch(kochiAdmin.id, { branchId: calicut.id }),
        () => admin.patch(`${base}/staff/${kochiDoctor.id}`).send({ fullName: 'Stale actor' }));
      expect(response.status).toBe(404);
      expect((await row(kochiDoctor.id)).fullName).toBe(kochiDoctor.fullName);
    });
    it('refuses creation by a Branch Admin who is being demoted', async () => {
      const admin = as((await login(kochiAdmin)).token);
      const body = staffBody();
      const response = await whileChanging(patch(kochiAdmin.id, { role: 'RECEPTIONIST' }),
        () => admin.post(`${base}/staff`).send(body));
      expect(response.status).toBe(403);
      expect(await db.user.count({ where: { email: (body as any).email } })).toBe(0);
    });
    it('never leaves an Organization Admin attached to a branch', async () => {
      await whileChanging(patch(kochiDoctor.id, { role: 'ORGANIZATION_ADMIN', branchId: null }),
        () => owner.patch(`${base}/staff/${kochiDoctor.id}`).send({ branchId: calicut.id }));
      expect(await row(kochiDoctor.id)).toMatchObject({ role: 'ORGANIZATION_ADMIN', branchId: null });
    });
    it('handles two administrators editing each other\'s target without deadlocking', async () => {
      const other = await makeUser(a.id, 'ORGANIZATION_ADMIN', null);
      const second = as((await login(other)).token);
      const responses = await Promise.all([
        owner.patch(`${base}/staff/${other.id}`).send({ fullName: 'One' }),
        second.patch(`${base}/staff/${a.owner.id}`).send({ fullName: 'Two' }),
      ]);
      expect(responses.map(r => r.status)).toEqual([200, 200]);
    });
  });

  describe('clinic export', () => {
    const exportClinic = async (clinicId: string) =>
      (await new ClinicExportService(db as any, {} as any).export(clinicId)).records as any;

    it('lists the clinic\'s branches and each staff member\'s branch, with null for no branch', async () => {
      const stray = await makeUser(a.id, 'NURSE', null);
      const records = await exportClinic(a.id);
      expect(records.branches.map((x: any) => [x.name, x.isPrimary, x.clinicId])).toEqual([['Main Branch', true, a.id], ['Calicut', false, a.id]]);
      const byId = new Map(records.staff.map((x: any) => [x.id, x]));
      expect(byId.get(a.owner.id)).toMatchObject({ role: 'ORGANIZATION_ADMIN', branchId: null });
      expect(byId.get(kochiAdmin.id)).toMatchObject({ branchId: a.main.id });
      expect(byId.get(kochiDoctor.id)).toMatchObject({ branchId: a.main.id });
      expect(byId.get(calicutDoctor.id)).toMatchObject({ branchId: calicut.id });
      expect(byId.get(stray.id)).toMatchObject({ branchId: null });
      // Existing staff fields are unchanged.
      expect(Object.keys(byId.get(kochiDoctor.id) as object).sort()).toEqual(['branchId', 'email', 'fullName', 'id', 'isActive', 'role']);
    });
    it('never includes another clinic\'s branches or staff', async () => {
      const other = await makeUser(b.id, 'DOCTOR', b.main.id);
      const records = await exportClinic(a.id);
      expect(records.branches.map((x: any) => x.id)).not.toContain(b.main.id);
      expect(records.staff.map((x: any) => x.id)).not.toContain(other.id);
      expect(JSON.stringify(records)).not.toContain(b.id);
      expect((await exportClinic(b.id)).branches.map((x: any) => x.id)).toEqual([b.main.id]);
    });
    it('exports an empty branch list for a clinic that has no branches yet', async () => {
      const bare = await db.clinic.create({ data: { name: 'Bare', slug: randomUUID(), email: 'bare@example.test', phone: '000', status: 'ACTIVE' } });
      const worker = await makeUser(bare.id, 'DOCTOR', null);
      const records = await exportClinic(bare.id);
      expect(records.branches).toEqual([]);
      expect(records.staff).toEqual([expect.objectContaining({ id: worker.id, branchId: null })]);
    });
    it('keeps the archive format and leaves single-patient exports without clinic-level records', async () => {
      const archive = await new ClinicExportService(db as any, {} as any).export(a.id);
      expect(archive).toMatchObject({ format: 'docmatrix-record-archive', version: 1, scope: 'clinic', clinicId: a.id });
      expect(archive.recordsIncluded).toEqual(expect.arrayContaining(['clinic', 'patients', 'staff', 'tariffs', 'branches']));
      const patient = await db.patient.create({ data: { clinicId: a.id, patientCode: `P-${randomUUID().slice(0, 6)}`, firstName: 'Export', lastName: 'Patient', mobile: '9000000000' } });
      const single = await new ClinicExportService(db as any, {} as any).export(a.id, patient.id);
      expect(single.scope).toBe('patient');
      expect(single.recordsIncluded).not.toContain('branches');
      expect(single.recordsIncluded).not.toContain('staff');
    });
    it('keeps Branch Admins out of the export in a multi-branch clinic', async () => {
      const admin = as((await login(kochiAdmin)).token);
      const refused = await admin.get(`${base}/export`).expect(403);
      expect(JSON.stringify(refused.body)).not.toContain('@example.test');
      await owner.get(`${base}/export`).expect(200);
    });
  });

  describe('organization-wide endpoints', () => {
    // Thunks: each request must be sent before the next one is built.
    const blocked = (user: ReturnType<typeof as>) => [
      () => user.get(`${base}/export`), () => user.get(`${base}/activity-log`), () => user.patch(base).send({}),
      () => user.put(`${base}/clinical-config`).send({}), () => user.post('/billing/tariffs').send({}),
      () => user.post('/clinical/consent-templates').send({}), () => user.get('/subscriptions/current'),
    ];
    const statuses = async (user: ReturnType<typeof as>) => {
      const results: number[] = [];
      for (const call of blocked(user)) results.push((await call()).status);
      return results;
    };
    it('refuses Branch Admins of a multi-branch clinic but not Organization Admins', async () => {
      const admin = as((await login(kochiAdmin)).token);
      expect(await statuses(admin)).toEqual(Array(7).fill(403));
      // Deliberately empty bodies may fail validation; what matters is that access is not refused.
      expect(await statuses(owner)).not.toContain(403);
      // reading what daily work needs stays available
      await admin.get(base).expect(200);
      await admin.get(`${base}/clinical-config`).expect(200);
      await admin.get('/billing/tariffs').expect(200);
    });
    it('keeps existing Branch Admin permissions while only one branch is active', async () => {
      await db.user.update({ where: { id: calicutDoctor.id }, data: { isActive: false } });
      await owner.patch(`${base}/branches/${calicut.id}`).send({ isActive: false }).expect(200);
      expect(await statuses(as((await login(kochiAdmin)).token))).not.toContain(403);
    });
    it('reports branch context to the client', async () => {
      const session = await login(kochiAdmin);
      expect(session.user).toMatchObject({ branchId: a.main.id, multiBranch: true });
      expect((await auth.getProfile(kochiAdmin.id))).toMatchObject({ branchId: a.main.id, multiBranch: true });
      expect((await auth.getProfile(kochiAdmin.id)).clinic).not.toHaveProperty('_count');
      expect((await auth.getProfile(kochiAdmin.id)).clinicName).toBe(session.user.clinicName);
      expect(session.user.clinicName).toBe('Synthetic clinic');
      expect((await login(b.owner)).user).toMatchObject({ branchId: null, multiBranch: false });
      expect((await auth.refreshSession(session.refreshToken)).user).toMatchObject({ branchId: a.main.id, multiBranch: true });
    });
  });

  describe('signup', () => {
    const signup = () => ({ fullName: 'Owner', email: `${randomUUID()}@example.test`, mobile: '9000000000', clinicName: 'New Practice', city: 'Thrissur', password });
    const expectMainBranch = async (email: string) => {
      const user = await db.user.findUniqueOrThrow({ where: { email } });
      expect(user.branchId).toBeNull();
      expect(await db.branch.findMany({ where: { clinicId: user.clinicId! } }))
        .toMatchObject([{ name: 'Main Branch', isPrimary: true, city: 'Thrissur' }]);
    };
    it('creates a Main Branch on direct registration', async () => {
      const dto = signup();
      await auth.registerClinic(dto as any);
      await expectMainBranch(dto.email);
    });
    it('creates a Main Branch for queued account requests', async () => {
      const { password: _password, ...dto } = signup();
      await (new AccountRequestService(db as any, {} as any, {} as any) as any).register({ ...dto, passwordHash });
      await expectMainBranch(dto.email);
    });
  });
});

describe.skipIf(!url)('Branch migration on a database that already has data', () => {
  const migration = '20261217090000_branch_staff_management';
  let server: PrismaClient, db: PrismaClient, work: string, database: string, sequence = 0;
  const target = () => { const u = new URL(url!); u.pathname = `/${database}`; u.searchParams.set('schema', 'public'); return u.toString(); };

  // cwd matters: the repository's prisma.config.ts would otherwise apply every migration.
  const prisma = (...args: string[]) => new Promise<{ ok: boolean; output: string }>(resolve => execFile(process.execPath,
    [path.resolve('node_modules/prisma/build/index.js'), 'migrate', ...args, '--schema', path.join(work, 'schema.prisma')],
    { cwd: work, env: { ...process.env, DATABASE_URL: target() } },
    (error, stdout, stderr) => resolve({ ok: !error, output: stdout + stderr })));
  const addMigration = () => cpSync(path.join('prisma/migrations', migration), path.join(work, 'migrations', migration), { recursive: true });
  const applied = async () => (await db.$queryRawUnsafe<{ branch: boolean; column: boolean; check: boolean }[]>(`SELECT
    to_regclass('"Branch"') IS NOT NULL AS branch,
    EXISTS(SELECT 1 FROM information_schema.columns WHERE table_name = 'User' AND column_name = 'branchId') AS column,
    EXISTS(SELECT 1 FROM pg_constraint WHERE conname = 'User_branch_requires_clinic') AS check`))[0];
  const nothing = { branch: false, column: false, check: false }, everything = { branch: true, column: true, check: true };
  const users = () => db.$queryRawUnsafe<any[]>(`SELECT "id","clinicId","email","passwordHash","fullName","role","isActive","updatedAt" FROM "User" ORDER BY "id"`);

  beforeAll(async () => { server = new PrismaClient({ datasources: { db: { url: url! } } }); await server.$connect(); });
  afterAll(async () => { await server?.$disconnect(); });
  beforeEach(async () => {
    // Deploy everything before this migration, using a copy so the source tree is untouched.
    database = `branch_migration_${process.pid}_${++sequence}`;
    await server.$executeRawUnsafe(`CREATE DATABASE ${database}`);
    work = mkdtempSync(path.join(tmpdir(), 'branch-migration-'));
    cpSync('prisma/schema.prisma', path.join(work, 'schema.prisma'));
    mkdirSync(path.join(work, 'migrations'));
    for (const name of readdirSync('prisma/migrations')) {
      if (name < migration || name === 'migration_lock.toml') cpSync(path.join('prisma/migrations', name), path.join(work, 'migrations', name), { recursive: true });
    }
    db = new PrismaClient({ datasources: { db: { url: target() } } });
    expect((await prisma('deploy')).ok).toBe(true);
    expect(await applied()).toEqual(nothing);
    await db.$executeRawUnsafe(`INSERT INTO "Clinic" ("id","name","slug","phone","email","address","city","updatedAt") VALUES
      ('c1','One','one','111','1@example.test','1 Road','Kochi',now()), ('c2','Two','two','222','2@example.test',NULL,NULL,now())`);
    await db.$executeRawUnsafe(`INSERT INTO "User" ("id","clinicId","email","passwordHash","fullName","role","isActive","isPlatformAdmin","updatedAt") VALUES
      ('owner','c1','o@example.test','h','Owner','ORGANIZATION_ADMIN',true,false,'2026-01-01'),
      ('admin','c1','a@example.test','h','Admin','BRANCH_ADMIN',true,false,'2026-01-01'),
      ('former','c1','f@example.test','h','Former','DOCTOR',false,false,'2026-01-01'),
      ('other','c2','d@example.test','h','Other','DOCTOR',true,false,'2026-01-01'),
      ('platform',NULL,'p@example.test','h','Platform','DOCTOR',true,true,'2026-01-01')`);
  }, 120_000);
  afterEach(async () => {
    await db?.$disconnect();
    await server.$executeRawUnsafe(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
    if (work) rmSync(work, { recursive: true, force: true });
  }, 60_000);

  it('keeps every staff record and assigns non-Organization-Admins to a Main Branch', async () => {
    const before = await users();
    addMigration();
    expect((await prisma('deploy')).ok).toBe(true);
    expect(await users()).toEqual(before);
    const rows = await db.$queryRawUnsafe<any[]>(`SELECT u."id", b."clinicId", b."name", b."city", b."phone" FROM "User" u LEFT JOIN "Branch" b ON b."id" = u."branchId" ORDER BY u."id"`);
    const main = (id: string, clinicId: string, city: string | null, phone: string) => ({ id, clinicId, name: 'Main Branch', city, phone });
    const none = (id: string) => ({ id, clinicId: null, name: null, city: null, phone: null });
    expect(rows).toEqual([main('admin', 'c1', 'Kochi', '111'), main('former', 'c1', 'Kochi', '111'), main('other', 'c2', null, '222'), none('owner'), none('platform')]);
    expect(await db.branch.count()).toBe(2);
  }, 120_000);

  it('rolls back completely when the last statement fails, and can be retried', async () => {
    const before = await users();
    await db.$executeRawUnsafe(`CREATE FUNCTION reject_backfill() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic backfill failure'; END $$`);
    await db.$executeRawUnsafe(`CREATE TRIGGER reject_backfill BEFORE UPDATE ON "User" FOR EACH ROW EXECUTE FUNCTION reject_backfill()`);
    addMigration();
    const failed = await prisma('deploy');
    expect(failed.ok).toBe(false);
    expect(failed.output).toContain('synthetic backfill failure');
    expect(await applied()).toEqual(nothing);
    expect(await users()).toEqual(before);
    // Prisma blocks further deploys until the failure is marked as rolled back.
    expect((await prisma('deploy')).output).toContain('P3009');
    await db.$executeRawUnsafe(`DROP TRIGGER reject_backfill ON "User"`);
    expect((await prisma('resolve', '--rolled-back', migration)).ok).toBe(true);
    expect((await prisma('deploy')).ok).toBe(true);
    expect(await applied()).toEqual(everything);
  }, 120_000);

  it('gives up on a held lock instead of stalling the application, leaving no trace', async () => {
    addMigration();
    let release!: () => void, locked!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const ready = new Promise<void>(resolve => { locked = resolve; });
    // An ordinary read inside an open transaction, like a long export.
    const reader = db.$transaction(async tx => { await tx.$queryRawUnsafe('SELECT 1 FROM "User" LIMIT 1'); locked(); await held; }, { timeout: 60_000 });
    await ready;
    const giveUp = setTimeout(() => release(), 25_000);
    const failed = await prisma('deploy');
    clearTimeout(giveUp); release(); await reader;
    expect(failed.ok).toBe(false);
    expect(failed.output).toContain('lock timeout');
    expect(await applied()).toEqual(nothing);
    expect((await prisma('resolve', '--rolled-back', migration)).ok).toBe(true);
    expect((await prisma('deploy')).ok).toBe(true);
    expect(await applied()).toEqual(everything);
  }, 120_000);
});
