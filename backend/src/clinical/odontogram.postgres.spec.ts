import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { PassportModule } from '@nestjs/passport';
import { JwtService } from '@nestjs/jwt';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { ClinicalController } from './clinical.controller.js';
import { ClinicalService } from './clinical.service.js';
import { OdontogramService } from './odontogram.service.js';
import {
  AddOdontogramConditionDto,
  AddOdontogramTreatmentDto,
  SavePeriodontalEntryDto,
  UpdateOdontogramConditionDto,
  UpdateOdontogramTreatmentDto,
  UpsertOdontogramDto,
} from './dto/odontogram.dto.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { JwtStrategy } from '../auth/jwt.strategy.js';
import { SessionService } from '../auth/session.service.js';
import { getJwtSecret, JWT_ALGORITHM } from '../common/config/jwt.config.js';

const url = process.env.BATCH1_DATABASE_URL;
if (url) {
  const t = new URL(url);
  if (
    t.hostname !== '127.0.0.1' ||
    t.port !== '55440' ||
    t.username !== 'batch_security' ||
    t.searchParams.get('schema') !== 'batch1_security'
  ) {
    throw new Error('Disposable local database required.');
  }
}

describe.skipIf(!url)('Odontogram & Periodontal Charting (PostgreSQL + HTTP API)', () => {
  let db: PrismaClient;
  let app: INestApplication;
  let clinic: { id: string };
  let doctor: any;
  let patient: { id: string; patientCode: string };
  let token: string;

  beforeAll(async () => {
    db = new PrismaClient({ datasources: { db: { url } } });
    clinic = await db.clinic.create({
      data: {
        name: 'Synthetic Odontogram Clinic',
        slug: randomUUID(),
        email: 'odo-pg@example.test',
        phone: '000',
        status: 'ACTIVE',
      },
    });
    doctor = await db.user.create({
      data: {
        clinicId: clinic.id,
        fullName: 'Dr. Odo Verifier',
        email: `${randomUUID()}@example.test`,
        passwordHash: 'no-login',
        role: 'DOCTOR',
        emailVerifiedAt: new Date(),
        practitionerVerifiedAt: new Date(),
        practitionerRegistration: 'SYNTHETIC-ODO',
        mfaEnabled: true,
      },
    });
    patient = await db.patient.create({
      data: {
        clinicId: clinic.id,
        patientCode: 'ODO-PG-1',
        firstName: 'Odontogram',
        lastName: 'Verifier',
        mobile: '0004445556',
        dateOfBirth: new Date('1993-08-21'),
      },
    });

    const clinicalService = new ClinicalService(db as any);
    const odontogramService = new OdontogramService(db as any);

    Reflect.defineMetadata('design:paramtypes', [ClinicalService, OdontogramService], ClinicalController);
    Reflect.defineMetadata('design:paramtypes', [Object, String], ClinicalController.prototype, 'getOdontogram');
    Reflect.defineMetadata('design:paramtypes', [Object, String, UpsertOdontogramDto], ClinicalController.prototype, 'upsertOdontogram');
    Reflect.defineMetadata('design:paramtypes', [Object, String, AddOdontogramConditionDto], ClinicalController.prototype, 'addOdontogramCondition');
    Reflect.defineMetadata('design:paramtypes', [Object, String, String, UpdateOdontogramConditionDto], ClinicalController.prototype, 'updateOdontogramCondition');
    Reflect.defineMetadata('design:paramtypes', [Object, String, AddOdontogramTreatmentDto], ClinicalController.prototype, 'addOdontogramTreatment');
    Reflect.defineMetadata('design:paramtypes', [Object, String, String, UpdateOdontogramTreatmentDto], ClinicalController.prototype, 'updateOdontogramTreatment');
    Reflect.defineMetadata('design:paramtypes', [Object, String, SavePeriodontalEntryDto], ClinicalController.prototype, 'savePeriodontalEntry');

    const sessions = new SessionService(db as any);
    const createdSession = await sessions.createSession(doctor.id, clinic.id);
    const jwt = new JwtService({
      secret: getJwtSecret(),
      signOptions: { algorithm: JWT_ALGORITHM },
    });
    token = jwt.sign({
      sub: doctor.id,
      clinicId: clinic.id,
      email: doctor.email,
      role: doctor.role,
      sessionId: createdSession.session.id,
      mfaVerified: true,
    });

    const fixture = await Test.createTestingModule({
      imports: [PassportModule],
      controllers: [ClinicalController],
      providers: [
        { provide: PrismaService, useValue: db },
        { provide: ClinicalService, useValue: clinicalService },
        { provide: OdontogramService, useValue: odontogramService },
        { provide: JwtStrategy, useValue: new JwtStrategy(db as any, sessions) },
        { provide: SessionService, useValue: sessions },
      ],
    }).compile();

    app = fixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true }),
    );
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    await db?.$disconnect();
  });

  it('persists surface-specific conditions accurately, enforces 400 on invalid periodontal inputs, and enforces completed condition deduplication at DB level', async () => {
    // 1. Add Caries on Tooth 16 surface O and Filling on Tooth 26 surface M
    const cariesRes = await request(app.getHttpServer())
      .post(`/patients/${patient.id}/odontogram/conditions`)
      .set('Authorization', `Bearer ${token}`)
      .send({ toothNumber: 16, conditionCode: 'CARIES', surfaces: ['O'], notes: 'Occlusal caries' });
    expect(cariesRes.status).toBe(201);
    expect(cariesRes.body.toothNumber).toBe(16);
    expect(cariesRes.body.surfaces).toEqual(['O']);

    const restorationRes = await request(app.getHttpServer())
      .post(`/patients/${patient.id}/odontogram/conditions`)
      .set('Authorization', `Bearer ${token}`)
      .send({ toothNumber: 26, conditionCode: 'FILLING', surfaces: ['M'], notes: 'Mesial restoration' });
    expect(restorationRes.status).toBe(201);
    expect(restorationRes.body.toothNumber).toBe(26);
    expect(restorationRes.body.surfaces).toEqual(['M']);

    // Invalid surface for posterior tooth 36
    const badSurfRes = await request(app.getHttpServer())
      .post(`/patients/${patient.id}/odontogram/conditions`)
      .set('Authorization', `Bearer ${token}`)
      .send({ toothNumber: 36, conditionCode: 'CARIES', surfaces: ['I'] });
    expect(badSurfRes.status).toBe(400);

    // 2. Periodontal charting: valid entry persists, ALL invalid payloads return 400 without corrupting valid rows
    const validPerioRes = await request(app.getHttpServer())
      .post(`/patients/${patient.id}/odontogram/periodontal`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        toothNumber: 36,
        pocketDepths: { mb: 3, b: 2, db: 4, ml: 3, l: 2, dl: 3 },
        gingivalMargins: { mb: 0, b: -1, db: 1, ml: 0, l: 0, dl: -1 },
        cal: { mb: 3, b: 3, db: 4, ml: 3, l: 2, dl: 4 },
        bleedingOnProbing: true,
        mobility: 1,
        furcation: 0,
      });
    expect(validPerioRes.status).toBe(201);

    const invalidPerioPayloads = [
      { toothNumber: 36, pocketDepths: { mb: -1, b: 2, db: 2, ml: 2, l: 2, dl: 2 } },
      { toothNumber: 36, pocketDepths: { mb: 'abc', b: 2, db: 2, ml: 2, l: 2, dl: 2 } },
      { toothNumber: 36, pocketDepths: { mb: 25, b: 2, db: 2, ml: 2, l: 2, dl: 2 } },
      { toothNumber: 36, pocketDepths: { mb: 3, b: 2, db: 2, ml: 2, l: 2, dl: 2 }, gingivalMargins: { mb: -20 } },
      { toothNumber: 36, pocketDepths: { mb: 3, b: 2, db: 2, ml: 2, l: 2, dl: 2 }, gingivalMargins: { mb: 'text' } },
      { toothNumber: 36, pocketDepths: {} },
      { toothNumber: 36 },
      { toothNumber: -36, pocketDepths: { mb: 3 } },
      { toothNumber: 99, pocketDepths: { mb: 3 } },
      { toothNumber: 36, pocketDepths: { unknownSite: 3 } },
      { toothNumber: 36, pocketDepths: { mb: 3 }, mobility: 5 },
    ];

    for (const payload of invalidPerioPayloads) {
      const invalidRes = await request(app.getHttpServer())
        .post(`/patients/${patient.id}/odontogram/periodontal`)
        .set('Authorization', `Bearer ${token}`)
        .send(payload);
      expect(invalidRes.status).toBe(400);
    }

    const dbPerioRows = await db.periodontalEntry.findMany({ where: { patientId: patient.id } });
    expect(dbPerioRows).toHaveLength(1);
    expect((dbPerioRows[0].pocketDepths as any).db).toBe(4);
    expect((dbPerioRows[0].gingivalMargins as any).b).toBe(-1);

    // 3. Completed condition deduplication:
    // Complete via POST with ['M','O'] then repeated POST with ['O','M'] -> reuses single row
    const comp1 = await request(app.getHttpServer())
      .post(`/patients/${patient.id}/odontogram/conditions`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        toothNumber: 46,
        conditionCode: 'FILLING',
        surfaces: ['M', 'O'],
        clinicalState: 'COMPLETED',
        notes: 'Initial completed MO filling',
      });
    expect(comp1.status).toBe(201);

    const comp2 = await request(app.getHttpServer())
      .post(`/patients/${patient.id}/odontogram/conditions`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        toothNumber: 46,
        conditionCode: 'FILLING',
        surfaces: ['O', 'M'],
        clinicalState: 'COMPLETED',
        notes: 'Updated completed OM filling',
      });
    expect(comp2.status).toBe(201);
    expect(comp2.body.id).toBe(comp1.body.id);

    // Separate surface ['D'] on same tooth 46 MUST stay distinct
    const compDistal = await request(app.getHttpServer())
      .post(`/patients/${patient.id}/odontogram/conditions`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        toothNumber: 46,
        conditionCode: 'FILLING',
        surfaces: ['D'],
        clinicalState: 'COMPLETED',
        notes: 'Separate distal surface restoration',
      });
    expect(compDistal.status).toBe(201);
    expect(compDistal.body.id).not.toBe(comp1.body.id);

    // Transition a PLANNED condition with same tooth/surface/code to COMPLETED -> merges & reuses existing COMPLETED row
    const plannedDup = await request(app.getHttpServer())
      .post(`/patients/${patient.id}/odontogram/conditions`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        toothNumber: 46,
        conditionCode: 'FILLING',
        surfaces: ['O', 'M'],
        clinicalState: 'PLANNED',
      });
    expect(plannedDup.status).toBe(201);

    const completePlannedRes = await request(app.getHttpServer())
      .patch(`/patients/${patient.id}/odontogram/conditions/${plannedDup.body.id}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ clinicalState: 'COMPLETED', notes: 'Completed from planned' });
    expect(completePlannedRes.status).toBe(200);
    expect(completePlannedRes.body.id).toBe(comp1.body.id);

    // Concurrent completed treatment updates on tooth 37 surface O must converge to a SINGLE active COMPLETED condition
    const trtA = await request(app.getHttpServer())
      .post(`/patients/${patient.id}/odontogram/treatments`)
      .set('Authorization', `Bearer ${token}`)
      .send({ toothNumber: 37, surfaces: ['O'], procedureName: 'Composite Restoration' });
    const trtB = await request(app.getHttpServer())
      .post(`/patients/${patient.id}/odontogram/treatments`)
      .set('Authorization', `Bearer ${token}`)
      .send({ toothNumber: 37, surfaces: ['O'], procedureName: 'Composite Restoration Polish' });

    const [doneA, doneB] = await Promise.all([
      request(app.getHttpServer())
        .patch(`/patients/${patient.id}/odontogram/treatments/${trtA.body.id}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ treatmentStatus: 'COMPLETED' }),
      request(app.getHttpServer())
        .patch(`/patients/${patient.id}/odontogram/treatments/${trtB.body.id}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ treatmentStatus: 'COMPLETED', resultingConditionCode: 'FILLING' }),
    ]);
    expect(doneA.status).toBe(200);
    expect(doneB.status).toBe(200);

    const activeCompleted46 = await db.odontogramCondition.findMany({
      where: {
        patientId: patient.id,
        toothNumber: 46,
        conditionCode: 'FILLING',
        clinicalState: 'COMPLETED',
        status: 'ACTIVE',
      },
    });
    expect(activeCompleted46).toHaveLength(2); // ['M','O'] and ['D'] preserved separately

    const activeCompleted37 = await db.odontogramCondition.findMany({
      where: {
        patientId: patient.id,
        toothNumber: 37,
        conditionCode: 'FILLING',
        clinicalState: 'COMPLETED',
        status: 'ACTIVE',
      },
    });
    expect(activeCompleted37).toHaveLength(1);

    // Database partial unique index rejects direct duplicate COMPLETED insert at SQL level
    await expect(
      db.odontogramCondition.create({
        data: {
          clinicId: clinic.id,
          odontogramId: activeCompleted37[0].odontogramId,
          patientId: patient.id,
          toothNumber: 37,
          toothType: 'molar',
          conditionCode: 'FILLING',
          conditionName: 'Filling / Restoration',
          category: 'Restorative',
          surfaces: ['O'],
          surfaceKey: 'O',
          clinicalState: 'COMPLETED',
          status: 'ACTIVE',
        },
      }),
    ).rejects.toThrow(/OdontogramCondition_active_completed_unique_idx|Unique constraint/i);
  });
});
