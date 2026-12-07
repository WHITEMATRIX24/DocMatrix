import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { PassportModule } from '@nestjs/passport';
import { JwtService } from '@nestjs/jwt';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { TreatmentPlansController } from './treatment-plans.controller.js';
import { TreatmentPlansService } from './treatment-plans.service.js';
import { CreateTreatmentPlanDto } from './dto/create-treatment-plan.dto.js';
import { UpdateTreatmentPlanDto } from './dto/update-treatment-plan.dto.js';
import { RecordAcceptanceDto } from './dto/record-acceptance.dto.js';
import { UpdatePlanStatusDto } from './dto/update-plan-status.dto.js';
import { UpdatePlanItemDto } from './dto/update-plan-item.dto.js';
import { ClinicalService } from '../clinical/clinical.service.js';
import { ClinicalController } from '../clinical/clinical.controller.js';
import { GenerateConsentDto, SubmitPatientSignatureDto } from '../clinical/dto/consent-workflow.dto.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { JwtStrategy } from '../auth/jwt.strategy.js';
import { SessionService } from '../auth/session.service.js';
import { getJwtSecret, JWT_ALGORITHM } from '../common/config/jwt.config.js';
import { AuditLogService } from '../common/services/audit-log.service.js';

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
  'Treatment plans lifecycle & surgical consent enforcement on real PostgreSQL',
  () => {
    let db: PrismaClient;
    let app: INestApplication;
    let clinic: any;
    let doctor: any;
    let patientA: any;
    let patientB: any;
    let token: string;

    beforeAll(async () => {
      db = new PrismaClient({ datasources: { db: { url } } });
      clinic = await db.clinic.create({
        data: {
          name: 'Synthetic treatment plans clinic',
          slug: randomUUID(),
          email: 'tp-test@example.test',
          phone: '000',
          status: 'ACTIVE',
        },
      });
      doctor = await db.user.create({
        data: {
          clinicId: clinic.id,
          fullName: 'Dr. TP Verifier',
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
          patientCode: 'TP-PAT-A',
          firstName: 'Surgical',
          lastName: 'PatientA',
          mobile: '000111222',
          dateOfBirth: new Date('1991-05-14'),
        },
      });
      patientB = await db.patient.create({
        data: {
          clinicId: clinic.id,
          patientCode: 'TP-PAT-B',
          firstName: 'Other',
          lastName: 'PatientB',
          mobile: '000333444',
          dateOfBirth: new Date('1992-06-20'),
        },
      });

      const auditService = new AuditLogService(db as any);
      const tpService = new TreatmentPlansService(db as any, auditService);
      const clinicalService = new ClinicalService(db as any);

      Reflect.defineMetadata('design:paramtypes', [TreatmentPlansService], TreatmentPlansController);
      Reflect.defineMetadata('design:paramtypes', [Object, CreateTreatmentPlanDto], TreatmentPlansController.prototype, 'createTreatmentPlan');
      Reflect.defineMetadata('design:paramtypes', [Object, String, UpdateTreatmentPlanDto], TreatmentPlansController.prototype, 'updateTreatmentPlan');
      Reflect.defineMetadata('design:paramtypes', [Object, String, UpdatePlanStatusDto], TreatmentPlansController.prototype, 'updatePlanStatus');
      Reflect.defineMetadata('design:paramtypes', [Object, String, RecordAcceptanceDto], TreatmentPlansController.prototype, 'recordAcceptance');
      Reflect.defineMetadata('design:paramtypes', [Object, String, String, UpdatePlanItemDto], TreatmentPlansController.prototype, 'updatePlanItemStatus');

      Reflect.defineMetadata('design:paramtypes', [ClinicalService], ClinicalController);
      Reflect.defineMetadata('design:paramtypes', [Object, String, GenerateConsentDto], ClinicalController.prototype, 'generateConsentForProcedure');
      Reflect.defineMetadata('design:paramtypes', [Object, String, String, SubmitPatientSignatureDto], ClinicalController.prototype, 'submitPatientSignature');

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
        controllers: [TreatmentPlansController, ClinicalController],
        providers: [
          { provide: PrismaService, useValue: db },
          { provide: TreatmentPlansService, useValue: tpService },
          { provide: ClinicalService, useValue: clinicalService },
          { provide: JwtStrategy, useValue: new JwtStrategy(db as any, sessions) },
        ],
      }).compile();

      app = fixture.createNestApplication();
      app.useGlobalPipes(
        new ValidationPipe({
          whitelist: true,
          transform: true,
          forbidNonWhitelisted: true,
        }),
      );
      await app.init();
    }, 60000);

    afterAll(async () => {
      await app?.close();
      await db?.$disconnect();
    });

    it('enforces multi-stage workflow, completion prerequisites, invalid transition blocks, and surgical consent gate', async () => {
      // 1. Reject duplicate procedure entry inside same stage
      const dupRes = await request(app.getHttpServer())
        .post('/treatment-plans')
        .set('Authorization', `Bearer ${token}`)
        .send({
          patientId: patientA.id,
          title: 'Duplicate Test',
          stages: [
            {
              stageNumber: 1,
              name: 'Stage 1',
              items: [
                { procedureName: 'Resin-based Composite (1 Surface)', category: 'Restorative', toothNumber: '16', surface: 'O', unitFee: 1800 },
                { procedureName: 'Resin-based Composite (1 Surface)', category: 'Restorative', toothNumber: '16', surface: 'O', unitFee: 1800 },
              ],
            },
          ],
        });
      expect(dupRes.status).toBe(400);

      // 2. Non-surgical multi-stage, multi-procedure plan works cleanly without surgical consent
      const nonSurgRes = await request(app.getHttpServer())
        .post('/treatment-plans')
        .set('Authorization', `Bearer ${token}`)
        .send({
          patientId: patientA.id,
          title: 'Non-Surgical Restorative Care Plan',
          stages: [
            {
              stageNumber: 1,
              name: 'Stage 1: Hygiene & Caries Control',
              items: [
                { procedureCode: 'D1110', procedureName: 'Adult Dental Prophylaxis / Scaling', category: 'Preventive', unitFee: 1500 },
                { procedureCode: 'D2330', procedureName: 'Resin-based Composite (1 Surface)', category: 'Restorative', toothNumber: '16', surface: 'O', unitFee: 1800 },
              ],
            },
            {
              stageNumber: 2,
              name: 'Stage 2: Endodontic & Crown',
              items: [
                { procedureCode: 'D3330', procedureName: 'Root Canal Therapy - Molar', category: 'Endodontics', toothNumber: '26', unitFee: 6500 },
              ],
            },
          ],
        });
      expect(nonSurgRes.status).toBe(201);
      const nsPlan = nonSurgRes.body;
      expect(nsPlan.stages).toHaveLength(2);
      const nsItems = nsPlan.stages.flatMap((s: any) => s.items);
      expect(nsItems).toHaveLength(3);

      // Invalid direct skip PROPOSED -> IN_PROGRESS or COMPLETED rejected
      expect(
        (
          await request(app.getHttpServer())
            .patch(`/treatment-plans/${nsPlan.id}/status`)
            .set('Authorization', `Bearer ${token}`)
            .send({ status: 'IN_PROGRESS' })
        ).status,
      ).toBe(400);
      expect(
        (
          await request(app.getHttpServer())
            .patch(`/treatment-plans/${nsPlan.id}`)
            .set('Authorization', `Bearer ${token}`)
            .send({ status: 'COMPLETED' })
        ).status,
      ).toBe(400);

      // Accept -> Move to IN_PROGRESS
      const accNs = await request(app.getHttpServer())
        .post(`/treatment-plans/${nsPlan.id}/accept`)
        .set('Authorization', `Bearer ${token}`)
        .send({
          versionNumber: 1,
          patientAcceptedByName: 'Surgical PatientA',
          acceptanceMethod: 'STAFF_RECORDED',
          isStaffRecorded: true,
        });
      expect(accNs.status).toBe(201);
      expect(accNs.body.status).toBe('ACCEPTED');

      const startNs = await request(app.getHttpServer())
        .patch(`/treatment-plans/${nsPlan.id}/status`)
        .set('Authorization', `Bearer ${token}`)
        .send({ status: 'IN_PROGRESS' });
      expect(startNs.status).toBe(200);
      expect(startNs.body.status).toBe('IN_PROGRESS');

      // Cannot complete plan before all procedures/stages are completed
      const prematureComplete = await request(app.getHttpServer())
        .patch(`/treatment-plans/${nsPlan.id}/status`)
        .set('Authorization', `Bearer ${token}`)
        .send({ status: 'COMPLETED' });
      expect(prematureComplete.status).toBe(400);

      for (const item of nsItems) {
        const compItem = await request(app.getHttpServer())
          .patch(`/treatment-plans/${nsPlan.id}/items/${item.id}`)
          .set('Authorization', `Bearer ${token}`)
          .send({ status: 'COMPLETED' });
        expect(compItem.status).toBe(200);
      }

      const finalNs = await request(app.getHttpServer())
        .get(`/treatment-plans/${nsPlan.id}`)
        .set('Authorization', `Bearer ${token}`);
      expect(finalNs.status).toBe(200);
      expect(finalNs.body.status).toBe('COMPLETED');
      expect(finalNs.body.stages.every((s: any) => s.status === 'COMPLETED')).toBe(true);

      // 3. Surgical multi-stage plan: blocks start & completion without valid signed consent for patientA
      const surgCreate = await request(app.getHttpServer())
        .post('/treatment-plans')
        .set('Authorization', `Bearer ${token}`)
        .send({
          patientId: patientA.id,
          title: 'Impacted Third Molar Extraction Surgery',
          stages: [
            {
              stageNumber: 1,
              name: 'Stage 1: Diagnostics',
              items: [
                { procedureCode: 'D0150', procedureName: 'Comprehensive Oral Evaluation', category: 'Diagnostic', unitFee: 800 },
              ],
            },
            {
              stageNumber: 2,
              name: 'Stage 2: Oral Surgery',
              items: [
                { procedureCode: 'D7240', procedureName: 'Removal of Impacted Tooth - Complete Bony', category: 'Oral Surgery', toothNumber: '48', unitFee: 5000 },
              ],
            },
          ],
        });
      expect(surgCreate.status).toBe(201);
      const surgPlan = surgCreate.body;
      const surgDiagItem = surgPlan.stages[0].items[0];
      const surgOpItem = surgPlan.stages[1].items[0];

      const accSurg = await request(app.getHttpServer())
        .post(`/treatment-plans/${surgPlan.id}/accept`)
        .set('Authorization', `Bearer ${token}`)
        .send({
          versionNumber: 1,
          patientAcceptedByName: 'Surgical PatientA',
          acceptanceMethod: 'STAFF_RECORDED',
          isStaffRecorded: true,
        });
      expect(accSurg.status).toBe(201);

      // Missing consent: block status IN_PROGRESS, item IN_PROGRESS, item COMPLETED
      expect(
        (
          await request(app.getHttpServer())
            .patch(`/treatment-plans/${surgPlan.id}/status`)
            .set('Authorization', `Bearer ${token}`)
            .send({ status: 'IN_PROGRESS' })
        ).status,
      ).toBe(403);
      expect(
        (
          await request(app.getHttpServer())
            .patch(`/treatment-plans/${surgPlan.id}/items/${surgOpItem.id}`)
            .set('Authorization', `Bearer ${token}`)
            .send({ status: 'IN_PROGRESS' })
        ).status,
      ).toBe(403);
      expect(
        (
          await request(app.getHttpServer())
            .patch(`/treatment-plans/${surgPlan.id}/items/${surgOpItem.id}`)
            .set('Authorization', `Bearer ${token}`)
            .send({ status: 'COMPLETED' })
        ).status,
      ).toBe(403);

      // Unsigned (PENDING_SIGNATURE) consent does NOT unlock surgery
      const genConsent = await request(app.getHttpServer())
        .post(`/patients/${patientA.id}/consents/generate`)
        .set('Authorization', `Bearer ${token}`)
        .send({
          procedureName: 'Removal of Impacted Tooth - Complete Bony',
          treatmentPlanId: surgPlan.id,
          toothNumber: '48',
        });
      expect(genConsent.status).toBe(201);
      const consentRecord = genConsent.body;
      expect(consentRecord.status).toBe('PENDING_SIGNATURE');

      expect(
        (
          await request(app.getHttpServer())
            .patch(`/treatment-plans/${surgPlan.id}/status`)
            .set('Authorization', `Bearer ${token}`)
            .send({ status: 'IN_PROGRESS' })
        ).status,
      ).toBe(403);

      // Foreign patient's signed consent does NOT unlock patientA's surgery
      const foreignGen = await request(app.getHttpServer())
        .post(`/patients/${patientB.id}/consents/generate`)
        .set('Authorization', `Bearer ${token}`)
        .send({ procedureName: 'Removal of Impacted Tooth - Complete Bony' });
      expect(foreignGen.status).toBe(201);
      const foreignSign = await request(app.getHttpServer())
        .post(`/patients/${patientB.id}/consents/${foreignGen.body.id}/sign-patient`)
        .set('Authorization', `Bearer ${token}`)
        .send({ accepted: true, signatureData: 'data:image/png;base64,Zm9yZWlnbg==' });
      expect(foreignSign.status).toBe(201);

      expect(
        (
          await request(app.getHttpServer())
            .patch(`/treatment-plans/${surgPlan.id}/status`)
            .set('Authorization', `Bearer ${token}`)
            .send({ status: 'IN_PROGRESS' })
        ).status,
      ).toBe(403);

      // Expired signed consent does NOT unlock surgery
      const expiredSigned = await db.patientConsent.create({
        data: {
          clinicId: clinic.id,
          patientId: patientA.id,
          treatmentPlanId: surgPlan.id,
          procedureName: 'Removal of Impacted Tooth - Complete Bony',
          consentType: 'Informed Consent for Wisdom Tooth Extraction',
          status: 'PATIENT_SIGNED',
          recordedBy: doctor.fullName,
          evidenceHash: 'expired-hash',
          patientSignature: 'sig',
          patientAccepted: true,
          expiresAt: new Date(Date.now() - 3600 * 1000),
        },
      });
      expect(
        (
          await request(app.getHttpServer())
            .patch(`/treatment-plans/${surgPlan.id}/status`)
            .set('Authorization', `Bearer ${token}`)
            .send({ status: 'IN_PROGRESS' })
        ).status,
      ).toBe(403);
      await db.patientConsent.delete({ where: { id: expiredSigned.id } });

      // Valid signed consent unlocks surgical workflow
      const signRes = await request(app.getHttpServer())
        .post(`/patients/${patientA.id}/consents/${consentRecord.id}/sign-patient`)
        .set('Authorization', `Bearer ${token}`)
        .send({ accepted: true, signatureData: 'data:image/png;base64,cGF0aWVudC1zaWc=' });
      expect(signRes.status).toBe(201);
      expect(signRes.body.status).toBe('PATIENT_SIGNED');

      const startSurg = await request(app.getHttpServer())
        .patch(`/treatment-plans/${surgPlan.id}/status`)
        .set('Authorization', `Bearer ${token}`)
        .send({ status: 'IN_PROGRESS' });
      expect(startSurg.status).toBe(200);
      expect(startSurg.body.status).toBe('IN_PROGRESS');

      // Now revoke consent mid-treatment -> completing surgery must be blocked!
      await db.patientConsent.update({
        where: { id: consentRecord.id },
        data: { revokedAt: new Date(), status: 'Revoked' },
      });
      expect(
        (
          await request(app.getHttpServer())
            .patch(`/treatment-plans/${surgPlan.id}/items/${surgOpItem.id}`)
            .set('Authorization', `Bearer ${token}`)
            .send({ status: 'COMPLETED' })
        ).status,
      ).toBe(403);

      // Restore valid consent & complete all stages/items -> COMPLETED succeeds
      await db.patientConsent.update({
        where: { id: consentRecord.id },
        data: { revokedAt: null, status: 'PATIENT_SIGNED' },
      });
      expect(
        (
          await request(app.getHttpServer())
            .patch(`/treatment-plans/${surgPlan.id}/items/${surgDiagItem.id}`)
            .set('Authorization', `Bearer ${token}`)
            .send({ status: 'COMPLETED' })
        ).status,
      ).toBe(200);
      expect(
        (
          await request(app.getHttpServer())
            .patch(`/treatment-plans/${surgPlan.id}/items/${surgOpItem.id}`)
            .set('Authorization', `Bearer ${token}`)
            .send({ status: 'COMPLETED' })
        ).status,
      ).toBe(200);

      const finalSurg = await db.treatmentPlan.findUniqueOrThrow({ where: { id: surgPlan.id } });
      expect(finalSurg.status).toBe('COMPLETED');
      const blockedAudits = await db.auditEvent.count({
        where: { clinicId: clinic.id, action: 'TREATMENT_PLAN_SURGICAL_CONSENT_BLOCKED' },
      });
      expect(blockedAudits).toBeGreaterThanOrEqual(3);
    });
  },
);
