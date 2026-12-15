import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { AbdmGatewayRequestLog } from './gateway/gateway-request.log.js';

const url = process.env.BATCH1_DATABASE_URL;
if (url) {
  const target = new URL(url);
  if (target.hostname !== '127.0.0.1' || target.port !== '55440'
    || target.username !== 'batch_security' || target.searchParams.get('schema') !== 'batch1_security') {
    throw new Error('ABDM integration tests require the disposable local database.');
  }
}

describe.skipIf(!url)('ABDM schema on a migration-created PostgreSQL database', () => {
  let db: PrismaClient;
  let clinicA: { id: string };
  let clinicB: { id: string };
  let patientA: { id: string };
  let patientA2: { id: string };
  let patientB: { id: string };

  const makeClinic = (label: string) =>
    db.clinic.create({ data: { name: `Synthetic ABDM ${label}`, slug: randomUUID(), email: `${label}@example.test`, phone: '000' } });
  const makePatient = (clinicId: string, code: string) =>
    db.patient.create({ data: { clinicId, patientCode: code, firstName: 'Synthetic', lastName: code, mobile: '000' } });
  const abha = (clinicId: string, patientId: string, abhaNumber: string) =>
    db.patientAbhaLink.create({ data: { clinicId, patientId, abhaNumber, abhaAddress: `${abhaNumber}@sbx` } });

  beforeAll(async () => {
    db = new PrismaClient({ datasources: { db: { url } } });
    clinicA = await makeClinic('a');
    clinicB = await makeClinic('b');
    patientA = await makePatient(clinicA.id, 'ABDM-A1');
    patientA2 = await makePatient(clinicA.id, 'ABDM-A2');
    patientB = await makePatient(clinicB.id, 'ABDM-B1');
  });
  afterAll(async () => { await db?.$disconnect(); });

  it('adds a nullable HPR id without changing existing users', async () => {
    const user = await db.user.create({ data: {
      clinicId: clinicA.id, fullName: 'Synthetic Dentist', email: `${randomUUID()}@example.test`, passwordHash: 'not-a-login-hash',
    } });
    expect(user.hprId).toBeNull();
  });

  it('links one ABHA to a patient and rejects a second link for the same patient', async () => {
    await abha(clinicA.id, patientA.id, '11111111111111');
    await expect(abha(clinicA.id, patientA.id, '22222222222222')).rejects.toMatchObject({ code: 'P2002' });
  });

  it('rejects the same ABHA number for two patients of one clinic but allows it in another clinic', async () => {
    await expect(abha(clinicA.id, patientA2.id, '11111111111111')).rejects.toMatchObject({ code: 'P2002' });
    await expect(abha(clinicB.id, patientB.id, '11111111111111')).resolves.toBeTruthy();
  });

  it('rejects an ABHA link that pairs a patient with another clinic', async () => {
    await expect(abha(clinicB.id, patientA2.id, '33333333333333')).rejects.toMatchObject({ code: 'P2003' });
  });

  it('enforces one care context per source and keeps care contexts inside the clinic', async () => {
    const link = await db.patientAbhaLink.findFirstOrThrow({ where: { clinicId: clinicA.id, patientId: patientA.id } });
    const base = {
      clinicId: clinicA.id, patientId: patientA.id, abhaLinkId: link.id, display: 'OP visit',
      hiType: 'OPConsultRecord', sourceType: 'ClinicalNote',
    };
    await db.abdmCareContext.create({ data: { ...base, referenceNumber: 'note-1', sourceId: 'note-1' } });
    await expect(db.abdmCareContext.create({ data: { ...base, referenceNumber: 'note-1b', sourceId: 'note-1' } }))
      .rejects.toMatchObject({ code: 'P2002' });
    await expect(db.abdmCareContext.create({ data: { ...base, referenceNumber: 'note-1', sourceId: 'note-2' } }))
      .rejects.toMatchObject({ code: 'P2002' });
    // clinic B cannot attach a care context to clinic A's ABHA link
    await expect(db.abdmCareContext.create({ data: {
      ...base, clinicId: clinicB.id, patientId: patientB.id, referenceNumber: 'x', sourceId: 'x',
    } })).rejects.toMatchObject({ code: 'P2003' });
  });

  it('rejects a replayed gateway REQUEST-ID', async () => {
    const requestId = randomUUID();
    await db.abdmGatewayRequest.create({ data: { requestId, operation: 'scan-share' } });
    await expect(db.abdmGatewayRequest.create({ data: { requestId, operation: 'scan-share' } }))
      .rejects.toMatchObject({ code: 'P2002' });
  });

  it('allows one ABDM facility per clinic and a unique consent artefact id', async () => {
    const facility = { hfrFacilityId: 'IN0000000', hipId: 'HIP-1' };
    await db.abdmFacility.create({ data: { clinicId: clinicA.id, ...facility } });
    await expect(db.abdmFacility.create({ data: { clinicId: clinicA.id, ...facility } })).rejects.toMatchObject({ code: 'P2002' });

    const consent = { clinicId: clinicA.id, consentId: randomUUID(), consentDetail: {}, hiTypes: ['Prescription'],
      dateRangeFrom: new Date('2026-01-01'), dateRangeTo: new Date('2026-12-31'), expiry: new Date('2027-01-01') };
    const created = await db.abdmConsentArtefact.create({ data: consent });
    expect(created.status).toBe('GRANTED');
    await expect(db.abdmConsentArtefact.create({ data: consent })).rejects.toMatchObject({ code: 'P2002' });
  });

  it('request log: records outgoing calls, stores only the outcome, and detects inbound replays', async () => {
    const log = new AbdmGatewayRequestLog(db as never);
    const requestId = randomUUID();
    await log.recordOutbound(requestId, 'POST /links/add', clinicA.id);
    await log.markOutbound(requestId, 'PENDING', 202);
    const row = await db.abdmGatewayRequest.findUniqueOrThrow({ where: { requestId } });
    expect(row).toMatchObject({ clinicId: clinicA.id, operation: 'POST /links/add', status: 'PENDING', payload: null, response: { httpStatus: 202 } });
    await expect(log.recordOutbound(requestId, 'POST /links/add', clinicA.id)).rejects.toMatchObject({ code: 'P2002' });

    // a call that belongs to no clinic is stored with a null clinic
    const clinicless = randomUUID();
    await log.recordOutbound(clinicless, 'POST /session', null);
    expect((await db.abdmGatewayRequest.findUniqueOrThrow({ where: { requestId: clinicless } })).clinicId).toBeNull();

    // the foreign key stops a request being tagged with a clinic that does not exist
    await expect(log.recordOutbound(randomUUID(), 'POST /x', randomUUID())).rejects.toMatchObject({ code: 'P2003' });

    // an inbound id equal to an outbound id is not a replay (namespaced)
    await expect(log.claimInbound(requestId, 'POST /abdm/callbacks/x')).resolves.toBe(true);
    await expect(log.claimInbound(requestId, 'POST /abdm/callbacks/x')).resolves.toBe(false);
    expect(await db.abdmGatewayRequest.count({ where: { requestId: `inbound:${requestId}`, status: 'RECEIVED' } })).toBe(1);
  });

  it('refuses to delete a clinic or patient that still has ABDM records', async () => {
    await expect(db.patient.delete({ where: { id: patientA.id } })).rejects.toBeTruthy();
    await expect(db.clinic.delete({ where: { id: clinicA.id } })).rejects.toBeTruthy();
  });
});
