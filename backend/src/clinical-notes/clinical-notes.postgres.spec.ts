import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { PassportModule } from '@nestjs/passport';
import { JwtService } from '@nestjs/jwt';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { ClinicalNotesController } from './clinical-notes.controller.js';
import { ClinicalNotesService } from './clinical-notes.service.js';
import { CreateClinicalNoteDto } from './dto/create-clinical-note.dto.js';
import { UpdateClinicalNoteDto } from './dto/update-clinical-note.dto.js';
import { ClinicalNoteQueryDto } from './dto/clinical-note-query.dto.js';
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

describe.skipIf(!url)(
  'Clinical notes & appointment linking on real PostgreSQL',
  () => {
    let db: PrismaClient;
    let service: ClinicalNotesService;
    let app: INestApplication;
    let clinic: any;
    let foreignClinic: any;
    let doctor: any;
    let patientA: any;
    let patientB: any;
    let foreignPatient: any;
    let apptA1: any;
    let apptA2: any;
    let apptB1: any;
    let apptForeign: any;
    let token: string;

    beforeAll(async () => {
      db = new PrismaClient({ datasources: { db: { url } } });
      clinic = await db.clinic.create({
        data: {
          name: 'Synthetic clinical notes clinic',
          slug: randomUUID(),
          email: 'notes@example.test',
          phone: '000',
          status: 'ACTIVE',
        },
      });
      foreignClinic = await db.clinic.create({
        data: {
          name: 'Foreign notes clinic',
          slug: randomUUID(),
          email: 'foreign-notes@example.test',
          phone: '000',
          status: 'ACTIVE',
        },
      });
      doctor = await db.user.create({
        data: {
          clinicId: clinic.id,
          fullName: 'Dr. PostgreSQL Tester',
          email: `${randomUUID()}@example.test`,
          passwordHash: 'no-login',
          role: 'DOCTOR',
          emailVerifiedAt: new Date(),
          mfaEnabled: true,
        },
      });
      patientA = await db.patient.create({
        data: {
          clinicId: clinic.id,
          patientCode: 'CN-P1',
          firstName: 'Patient',
          lastName: 'Alpha',
          mobile: '0001',
          dateOfBirth: new Date('1992-01-01'),
        },
      });
      patientB = await db.patient.create({
        data: {
          clinicId: clinic.id,
          patientCode: 'CN-P2',
          firstName: 'Patient',
          lastName: 'Beta',
          mobile: '0002',
          dateOfBirth: new Date('1993-01-01'),
        },
      });
      foreignPatient = await db.patient.create({
        data: {
          clinicId: foreignClinic.id,
          patientCode: 'CN-P1',
          firstName: 'Foreign',
          lastName: 'Patient',
          mobile: '0003',
          dateOfBirth: new Date('1994-01-01'),
        },
      });

      apptA1 = await db.appointment.create({
        data: {
          clinicId: clinic.id,
          patientId: patientA.id,
          doctorId: doctor.id,
          startTime: new Date('2030-02-01T10:00Z'),
          endTime: new Date('2030-02-01T10:30Z'),
          durationMinutes: 30,
          treatmentType: 'Root Canal Treatment',
          visitType: 'RCT',
        },
      });
      apptA2 = await db.appointment.create({
        data: {
          clinicId: clinic.id,
          patientId: patientA.id,
          doctorId: doctor.id,
          startTime: new Date('2030-02-05T11:00Z'),
          endTime: new Date('2030-02-05T11:30Z'),
          durationMinutes: 30,
          treatmentType: 'Crown Fitting',
          visitType: 'Crown',
        },
      });
      apptB1 = await db.appointment.create({
        data: {
          clinicId: clinic.id,
          patientId: patientB.id,
          doctorId: doctor.id,
          startTime: new Date('2030-02-06T09:00Z'),
          endTime: new Date('2030-02-06T09:30Z'),
          durationMinutes: 30,
          treatmentType: 'Scaling',
        },
      });
      apptForeign = await db.appointment.create({
        data: {
          clinicId: foreignClinic.id,
          patientId: foreignPatient.id,
          startTime: new Date('2030-02-07T09:00Z'),
          endTime: new Date('2030-02-07T09:30Z'),
          durationMinutes: 30,
          treatmentType: 'Extraction',
        },
      });

      service = new ClinicalNotesService(db as any);
      Reflect.defineMetadata(
        'design:paramtypes',
        [ClinicalNotesService],
        ClinicalNotesController,
      );
      Reflect.defineMetadata(
        'design:paramtypes',
        [Object, CreateClinicalNoteDto],
        ClinicalNotesController.prototype,
        'createClinicalNote',
      );
      Reflect.defineMetadata(
        'design:paramtypes',
        [Object, ClinicalNoteQueryDto],
        ClinicalNotesController.prototype,
        'getClinicalNotes',
      );
      Reflect.defineMetadata(
        'design:paramtypes',
        [Object, String, UpdateClinicalNoteDto],
        ClinicalNotesController.prototype,
        'updateClinicalNote',
      );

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
        controllers: [ClinicalNotesController],
        providers: [
          { provide: ClinicalNotesService, useValue: service },
          { provide: PrismaService, useValue: db },
          {
            provide: JwtStrategy,
            useValue: new JwtStrategy(db as any, sessions),
          },
        ],
      }).compile();
      app = fixture.createNestApplication();
      app.useGlobalPipes(
        new ValidationPipe({
          transform: true,
          whitelist: true,
          forbidNonWhitelisted: true,
        }),
      );
      await app.init();
    }, 60000);

    afterAll(async () => {
      await app?.close();
      await db?.$disconnect();
    });

    it('creates, retrieves by appointment, preserves links on draft edit, and rejects cross-patient & cross-clinic links at API + PostgreSQL FK level', async () => {
      // 1. Create notes for apptA1, apptA2, and an unlinked note for patientA
      const note1Res = await request(app.getHttpServer())
        .post('/clinical-notes')
        .set('Authorization', `Bearer ${token}`)
        .send({
          patientId: patientA.id,
          appointmentId: apptA1.id,
          chiefComplaint: 'Pain #46',
          primaryDiagnosis: 'Pulpitis',
        })
        .expect(201);
      expect(note1Res.body.appointmentId).toBe(apptA1.id);
      expect(note1Res.body.appointment?.id).toBe(apptA1.id);

      const note2Res = await request(app.getHttpServer())
        .post('/clinical-notes')
        .set('Authorization', `Bearer ${token}`)
        .send({
          patientId: patientA.id,
          appointmentId: apptA2.id,
          chiefComplaint: 'Crown check',
          primaryDiagnosis: 'Prepared abutment',
        })
        .expect(201);
      expect(note2Res.body.appointmentId).toBe(apptA2.id);

      const unlinkedRes = await request(app.getHttpServer())
        .post('/clinical-notes')
        .set('Authorization', `Bearer ${token}`)
        .send({
          patientId: patientA.id,
          chiefComplaint: 'Phone consult',
          primaryDiagnosis: 'Sensitive dentin',
        })
        .expect(201);
      expect(unlinkedRes.body.appointmentId).toBeNull();

      // 2. Retrieve by appointment ID (both query filter and dedicated endpoint)
      const listByQuery = await request(app.getHttpServer())
        .get(`/clinical-notes?appointmentId=${apptA1.id}`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      expect(listByQuery.body).toHaveLength(1);
      expect(listByQuery.body[0].id).toBe(note1Res.body.id);
      expect(listByQuery.body[0].appointment?.treatmentType).toBe('Root Canal Treatment');

      const listByApptRoute = await request(app.getHttpServer())
        .get(`/appointments/${apptA2.id}/clinical-notes`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      expect(listByApptRoute.body).toHaveLength(1);
      expect(listByApptRoute.body[0].id).toBe(note2Res.body.id);

      // Patient history returns all 3 notes with appointment summaries
      const patientHistory = await request(app.getHttpServer())
        .get(`/patients/${patientA.id}/clinical-notes`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      expect(patientHistory.body).toHaveLength(3);

      // 3. Editing draft without appointmentId or with accidental '' preserves existing link in PostgreSQL
      const editWithoutAppt = await request(app.getHttpServer())
        .patch(`/clinical-notes/${note1Res.body.id}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ chiefComplaint: 'Severe pain #46', appointmentId: '' })
        .expect(200);
      expect(editWithoutAppt.body.appointmentId).toBe(apptA1.id);

      // Finalizing preserves appointment link and locks further edits
      const finalized = await request(app.getHttpServer())
        .post(`/clinical-notes/${note1Res.body.id}/finalize`)
        .set('Authorization', `Bearer ${token}`)
        .expect(201);
      expect(finalized.body.status).toBe('FINALIZED');
      expect(finalized.body.appointmentId).toBe(apptA1.id);

      await request(app.getHttpServer())
        .patch(`/clinical-notes/${note1Res.body.id}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ chiefComplaint: 'Tamper finalized' })
        .expect(403);

      // 4. API rejects cross-patient and cross-clinic appointments on create and update
      await request(app.getHttpServer())
        .post('/clinical-notes')
        .set('Authorization', `Bearer ${token}`)
        .send({
          patientId: patientA.id,
          appointmentId: apptB1.id,
          chiefComplaint: 'Invalid patient link',
          primaryDiagnosis: 'Test',
        })
        .expect(400);

      await request(app.getHttpServer())
        .post('/clinical-notes')
        .set('Authorization', `Bearer ${token}`)
        .send({
          patientId: patientA.id,
          appointmentId: apptForeign.id,
          chiefComplaint: 'Invalid clinic link',
          primaryDiagnosis: 'Test',
        })
        .expect(400);

      await request(app.getHttpServer())
        .patch(`/clinical-notes/${note2Res.body.id}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ appointmentId: apptB1.id })
        .expect(400);

      // 5. PostgreSQL compound FK rejects cross-patient AND cross-clinic associations even directly via Prisma
      await expect(
        db.clinicalNote.create({
          data: {
            clinicId: clinic.id,
            noteNumber: `CN-FK-PAT-${randomUUID()}`,
            patientId: patientA.id,
            doctorId: doctor.id,
            appointmentId: apptB1.id,
            chiefComplaint: 'Bypass attempt same clinic other patient',
            primaryDiagnosis: 'Blocked by FK',
          },
        }),
      ).rejects.toThrow();

      await expect(
        db.clinicalNote.create({
          data: {
            clinicId: clinic.id,
            noteNumber: `CN-FK-CLINIC-${randomUUID()}`,
            patientId: patientA.id,
            doctorId: doctor.id,
            appointmentId: apptForeign.id,
            chiefComplaint: 'Bypass attempt other clinic',
            primaryDiagnosis: 'Blocked by FK',
          },
        }),
      ).rejects.toThrow();

      // 6. Addendum persists separately with author & timestamp without mutating finalized note body or links
      const addendumRes = await request(app.getHttpServer())
        .post(`/clinical-notes/${note1Res.body.id}/addenda`)
        .set('Authorization', `Bearer ${token}`)
        .send({ content: 'Post-finalization radiograph confirms clean apex.' })
        .expect(201);
      expect(addendumRes.body.clinicalNoteId).toBe(note1Res.body.id);
      expect(addendumRes.body.authorId).toBe(doctor.id);
      expect(addendumRes.body.authorName).toBe('Dr. PostgreSQL Tester');
      expect(addendumRes.body.createdAt).toBeTruthy();

      await request(app.getHttpServer())
        .post(`/clinical-notes/${note1Res.body.id}/addenda`)
        .set('Authorization', `Bearer ${token}`)
        .send({ content: '   ' })
        .expect(400);

      const reread = await request(app.getHttpServer())
        .get(`/clinical-notes/${note1Res.body.id}`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      expect(reread.body.status).toBe('FINALIZED');
      expect(reread.body.chiefComplaint).toBe('Severe pain #46');
      expect(reread.body.primaryDiagnosis).toBe('Pulpitis');
      expect(reread.body.appointmentId).toBe(apptA1.id);
      expect(reread.body.patientId).toBe(patientA.id);
      expect(reread.body.addenda).toHaveLength(1);
      expect(reread.body.addenda[0].content).toBe('Post-finalization radiograph confirms clean apex.');
      expect(reread.body.addenda[0].authorName).toBe('Dr. PostgreSQL Tester');

      // Direct second finalize or draft-edit attempts stay blocked
      await request(app.getHttpServer())
        .post(`/clinical-notes/${note1Res.body.id}/finalize`)
        .set('Authorization', `Bearer ${token}`)
        .expect(400);

      // Clean addendum cannot be added to a remaining draft note
      await request(app.getHttpServer())
        .post(`/clinical-notes/${note2Res.body.id}/addenda`)
        .set('Authorization', `Bearer ${token}`)
        .send({ content: 'Should fail on draft' })
        .expect(400);
    });
  },
);
