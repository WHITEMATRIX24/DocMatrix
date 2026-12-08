import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { Test } from '@nestjs/testing';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { PassportModule } from '@nestjs/passport';
import { JwtService } from '@nestjs/jwt';
import request from 'supertest';
import { ClinicalController } from './clinical.controller.js';
import { ClinicalService } from './clinical.service.js';
import { OdontogramService } from './odontogram.service.js';
import { AddOdontogramTreatmentDto, UpdateOdontogramTreatmentDto } from './dto/odontogram.dto.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { JwtStrategy } from '../auth/jwt.strategy.js';
import { SessionService } from '../auth/session.service.js';
import { getJwtSecret, JWT_ALGORITHM } from '../common/config/jwt.config.js';

const url = process.env.BATCH1_DATABASE_URL;
if (url) {
  const target = new URL(url);
  if (target.hostname !== '127.0.0.1' || target.port !== '55440' || target.username !== 'batch_security'
    || target.pathname !== '/postgres' || target.searchParams.get('schema') !== 'batch1_security') {
    throw new Error('Odontogram tests require the disposable local PostgreSQL cluster.');
  }
}

describe.skipIf(!url)('Odontogram ownership: authenticated HTTP and PostgreSQL', () => {
  let db: PrismaClient;
  let app: INestApplication;
  let service: OdontogramService;
  let token: string;
  let owners: Array<{ clinicId: string; patientId: string; appointmentId: string; invoiceId: string; treatmentPlanId: string }>;
  let patientId: string;
  let clinicId: string;
  let path: string;

  beforeAll(async () => {
    db = new PrismaClient({ datasources: { db: { url } } });
    owners = [];
    const clinics = await Promise.all([0, 1].map(() => db.clinic.create({ data: {
      name: 'Synthetic odontogram', slug: randomUUID(), email: 'odontogram@example.test', phone: '000', status: 'ACTIVE',
    } })));
    let doctor: any;
    for (const index of [0, 1, 2]) {
      const clinic = clinics[index === 2 ? 1 : 0];
      const user = await db.user.create({ data: {
        clinicId: clinic.id, fullName: 'Synthetic dentist', email: `${randomUUID()}@example.test`,
        passwordHash: 'not-a-login-hash', role: 'DOCTOR', emailVerifiedAt: new Date(),
      } });
      if (index === 0) doctor = user;
      const patient = await db.patient.create({ data: {
        clinicId: clinic.id, patientCode: `ODONTO-${index}`, firstName: 'Synthetic', lastName: 'Patient',
        dateOfBirth: new Date('2000-01-01'), mobile: '000',
      } });
      const appointment = await db.appointment.create({ data: {
        clinicId: clinic.id, patientId: patient.id, doctorId: user.id,
        startTime: new Date('2030-01-01T10:00:00Z'), endTime: new Date('2030-01-01T10:30:00Z'), durationMinutes: 30,
      } });
      const invoice = await db.invoice.create({ data: {
        clinicId: clinic.id, patientId: patient.id, invoiceNumber: `INV-${index}`, description: 'Synthetic invoice',
      } });
      const plan = await db.treatmentPlan.create({ data: {
        clinicId: clinic.id, patientId: patient.id, doctorId: user.id, doctorName: user.fullName,
        planNumber: `TP-${index}`, title: 'Synthetic plan',
      } });
      owners.push({ clinicId: clinic.id, patientId: patient.id, appointmentId: appointment.id,
        invoiceId: invoice.id, treatmentPlanId: plan.id });
    }
    ({ clinicId, patientId } = owners[0]);
    path = `/patients/${patientId}/odontogram/treatments`;
    service = new OdontogramService(db as any);
    const sessions = new SessionService(db as any);
    const { session } = await sessions.createSession(doctor.id, clinicId);
    token = new JwtService({ secret: getJwtSecret(), signOptions: { algorithm: JWT_ALGORITHM } }).sign({
      sub: doctor.id, sessionId: session.id, clinicId, role: 'DOCTOR',
    });
    // Vitest does not emit TypeScript design metadata. Match the production controller types.
    Reflect.defineMetadata('design:paramtypes', [ClinicalService, OdontogramService], ClinicalController);
    Reflect.defineMetadata('design:paramtypes', [Object, String, AddOdontogramTreatmentDto], ClinicalController.prototype, 'addOdontogramTreatment');
    Reflect.defineMetadata('design:paramtypes', [Object, String, String, UpdateOdontogramTreatmentDto], ClinicalController.prototype, 'updateOdontogramTreatment');
    const fixture = await Test.createTestingModule({ imports: [PassportModule], controllers: [ClinicalController], providers: [
      { provide: ClinicalService, useValue: new ClinicalService(db as any) },
      { provide: OdontogramService, useValue: service },
      { provide: PrismaService, useValue: db },
      { provide: JwtStrategy, useValue: new JwtStrategy(db as any, sessions) },
    ] }).compile();
    app = fixture.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }));
    await app.init();
  }, 60000);
  afterAll(async () => { await app?.close(); await db?.$disconnect(); });

  const post = (data: object) => request(app.getHttpServer()).post(path).auth(token, { type: 'bearer' }).send(data);
  const patch = (id: string, data: object) => request(app.getHttpServer()).patch(`${path}/${id}`).auth(token, { type: 'bearer' }).send(data);
  const planned = (extra: object = {}) => post({ toothNumber: 36, procedureName: 'Filling', ...extra });
  const snapshot = () => Promise.all([
    db.odontogramTreatment.findMany({ where: { patientId }, orderBy: { id: 'asc' } }),
    db.odontogramCondition.findMany({ where: { patientId }, orderBy: { id: 'asc' } }),
    db.odontogramHistory.findMany({ where: { patientId }, orderBy: { id: 'asc' } }),
    db.patientOdontogram.findMany({ where: { patientId }, orderBy: { id: 'asc' } }),
  ]);
  const invalid = (field: 'appointmentId' | 'invoiceId' | 'treatmentPlanId') => [
    owners[2][field], owners[1][field], randomUUID(), '', '   ',
  ];

  it('requires a real authenticated session', async () => {
    await request(app.getHttpServer()).post(path).send({ toothNumber: 36, procedureName: 'Filling' }).expect(401);
  });
  it.each(['appointmentId', 'treatmentPlanId'] as const)('rejects invalid %s on creation without any partial chart or history', async field => {
    for (const value of invalid(field)) {
      const before = await snapshot();
      const response = await planned({ [field]: value });
      expect(response.status, JSON.stringify(response.body)).toBe(400);
      expect(await snapshot()).toEqual(before);
    }
  });
  it('does not allow invoice assignment on creation', async () => {
    for (const invoiceId of [owners[0].invoiceId, ...invalid('invoiceId'), null]) {
      const before = await snapshot();
      await planned({ invoiceId }).expect(400);
      expect(await snapshot()).toEqual(before);
    }
  });
  it.each(['appointmentId', 'invoiceId'] as const)('rejects invalid %s during completion with no treatment, condition or history changes', async field => {
    const created = await planned();
    expect(created.status).toBe(201);
    for (const value of invalid(field)) {
      const before = await snapshot();
      await patch(created.body.id, { treatmentStatus: 'COMPLETED', [field]: value }).expect(400);
      expect(await snapshot()).toEqual(before);
    }
  });
  it('accepts valid links, preserves omitted fields and consistently clears an optional appointment on completion', async () => {
    const created = await planned({ appointmentId: owners[0].appointmentId, treatmentPlanId: owners[0].treatmentPlanId });
    expect(created.status).toBe(201);
    await patch(created.body.id, { notes: 'Safe edit' }).expect(200);
    expect(await db.odontogramTreatment.findUniqueOrThrow({ where: { id: created.body.id } })).toMatchObject({ appointmentId: owners[0].appointmentId });
    await patch(created.body.id, { treatmentStatus: 'COMPLETED', appointmentId: null, invoiceId: owners[0].invoiceId }).expect(200);
    const treatment = await db.odontogramTreatment.findUniqueOrThrow({ where: { id: created.body.id } });
    expect(treatment).toMatchObject({ appointmentId: null, invoiceId: owners[0].invoiceId, treatmentPlanId: owners[0].treatmentPlanId });
    const history = await db.odontogramHistory.findFirstOrThrow({ where: { treatmentId: treatment.id, action: 'TREATMENT_COMPLETED' } });
    expect(history.appointmentId).toBeNull();
    const condition = await db.odontogramCondition.findFirstOrThrow({ where: { patientId, clinicalState: 'COMPLETED' } });
    expect(condition.appointmentId).toBeNull();
    await patch(treatment.id, { invoiceId: owners[0].invoiceId, notes: 'Same invoice is safe' }).expect(200);
    for (const invoiceId of [null, '', ' ', owners[1].invoiceId, owners[2].invoiceId]) {
      const before = await snapshot();
      await patch(treatment.id, { invoiceId }).expect(400);
      expect(await snapshot()).toEqual(before);
    }
    const before = await snapshot();
    await patch(treatment.id, { treatmentStatus: 'PLANNED' }).expect(400);
    expect(await snapshot()).toEqual(before);
  });
  it('accepts valid appointment changes and optional references omitted or explicitly null', async () => {
    const created = await planned({ appointmentId: null, treatmentPlanId: null });
    expect(created.status).toBe(201);
    await patch(created.body.id, { invoiceId: null }).expect(200);
    await patch(created.body.id, { appointmentId: owners[0].appointmentId }).expect(200);
    expect(await db.odontogramTreatment.findUniqueOrThrow({ where: { id: created.body.id } })).toMatchObject({ appointmentId: owners[0].appointmentId });
  });
  it('rejects invalid references even when called directly without DTO validation', async () => {
    const before = await snapshot();
    await expect(service.addTreatment(clinicId, patientId, { toothNumber: 36, procedureName: 'Filling', appointmentId: ' ' })).rejects.toThrow(/nonempty/);
    await expect(service.addTreatment(clinicId, patientId, { toothNumber: 36, procedureName: 'Filling', treatmentPlanId: owners[2].treatmentPlanId })).rejects.toThrow(/not valid/);
    expect(await snapshot()).toEqual(before);
  });
  it('rejects the exact combined foreign appointment and invoice payload from A04', async () => {
    const created = await planned();
    await patch(created.body.id, { treatmentStatus: 'COMPLETED' }).expect(200);
    const before = await snapshot();
    await patch(created.body.id, {
      appointmentId: owners[2].appointmentId, invoiceId: owners[2].invoiceId,
    }).expect(400);
    expect(await snapshot()).toEqual(before);
    await expect(service.updateTreatment(clinicId, patientId, created.body.id, {
      appointmentId: owners[2].appointmentId, invoiceId: owners[2].invoiceId,
    })).rejects.toThrow(/not valid/);
    expect(await snapshot()).toEqual(before);
  });
  it('cannot edit a treatment through another patient or clinic', async () => {
    const created = await planned();
    const before = await snapshot();
    for (const owner of [owners[1], owners[2]]) {
      await request(app.getHttpServer())
        .patch(`/patients/${owner.patientId}/odontogram/treatments/${created.body.id}`)
        .auth(token, { type: 'bearer' }).send({ notes: 'Unauthorized patient edit' }).expect(404);
    }
    expect(await snapshot()).toEqual(before);
  });
  it('rolls back treatment completion, its resulting condition and invoice link if history persistence fails', async () => {
    const created = await planned();
    const before = await snapshot();
    await db.$executeRawUnsafe(`CREATE FUNCTION a04_reject_test_history() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'A04 synthetic history failure'; END $$`);
    try {
      await db.$executeRawUnsafe(`CREATE TRIGGER a04_reject_test_history BEFORE INSERT ON "OdontogramHistory"
        FOR EACH ROW WHEN (NEW.notes = 'A04 rollback sentinel') EXECUTE FUNCTION a04_reject_test_history()`);
      await expect(service.updateTreatment(clinicId, patientId, created.body.id, {
        treatmentStatus: 'COMPLETED', appointmentId: owners[0].appointmentId,
        invoiceId: owners[0].invoiceId, notes: 'A04 rollback sentinel',
      })).rejects.toThrow(/A04 synthetic history failure/);
      expect(await snapshot()).toEqual(before);
    } finally {
      await db.$executeRawUnsafe('DROP TRIGGER IF EXISTS a04_reject_test_history ON "OdontogramHistory"');
      await db.$executeRawUnsafe('DROP FUNCTION a04_reject_test_history()');
    }
  });
  it('enforces all ownership constraints for direct database writes', async () => {
    const created = await planned();
    for (const field of ['appointmentId', 'invoiceId', 'treatmentPlanId'] as const) {
      for (const value of invalid(field)) {
        await expect(db.odontogramTreatment.update({ where: { id: created.body.id }, data: { [field]: value } })).rejects.toMatchObject({ code: 'P2003' });
      }
    }
    const otherChart = await db.patientOdontogram.create({ data: { clinicId: owners[1].clinicId, patientId: owners[1].patientId } });
    await expect(db.odontogramTreatment.update({ where: { id: created.body.id }, data: { odontogramId: otherChart.id } })).rejects.toMatchObject({ code: 'P2003' });
  });
  it('serializes simultaneous invoice assignments so only one link and one completion history persist', async () => {
    const created = await planned();
    const second = await db.invoice.create({ data: { clinicId, patientId, invoiceNumber: randomUUID(), description: 'Second valid invoice' } });
    const invoices = [owners[0].invoiceId, second.id];
    const responses = await Promise.all(invoices.map(invoiceId => patch(created.body.id, { treatmentStatus: 'COMPLETED', invoiceId })));
    expect(responses.map(response => response.status).sort()).toEqual([200, 400]);
    const stored = await db.odontogramTreatment.findUniqueOrThrow({ where: { id: created.body.id } });
    expect(stored.invoiceId).toBe(invoices[responses.findIndex(response => response.status === 200)]);
    expect(await db.odontogramHistory.count({ where: { treatmentId: stored.id, action: 'TREATMENT_COMPLETED' } })).toBe(1);
  });
});
