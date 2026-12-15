import 'reflect-metadata';
import { ValidationPipe, type CanActivate, type ExecutionContext, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthenticatedUser } from '../../common/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { TenantGuard } from '../../common/guards/tenant.guard.js';
import { UpdateStaffDto } from '../../clinics/dto/update-staff.dto.js';
import { AbdmFacilityController } from './abdm-facility.controller.js';
import { AbdmFacilityService } from './abdm-facility.service.js';
import { UpdateAbdmFacilityDto } from './update-abdm-facility.dto.js';

// Vitest's esbuild transform does not emit design metadata; supply what the Nest build emits.
Reflect.defineMetadata('design:paramtypes', [AuthenticatedUser, UpdateAbdmFacilityDto], AbdmFacilityController.prototype, 'save');

const errorsFor = async <T extends object>(cls: new () => T, plain: object) =>
  (await validate(plainToInstance(cls, plain))).flatMap((e) => Object.values(e.constraints ?? {}));

describe('UpdateAbdmFacilityDto', () => {
  it('accepts valid identifiers and trims them', async () => {
    const dto = plainToInstance(UpdateAbdmFacilityDto, { hfrFacilityId: ' IN0410000183 ', hipId: ' clinic-hip.1 ', bridgeId: '  ' });
    expect(await validate(dto)).toHaveLength(0);
    expect(dto).toMatchObject({ hfrFacilityId: 'IN0410000183', hipId: 'clinic-hip.1', bridgeId: null });
  });

  it('rejects missing, too short and unsafe values', async () => {
    expect((await errorsFor(UpdateAbdmFacilityDto, {})).length).toBeGreaterThan(0);
    for (const bad of ['a', 'has space', "x'; DROP TABLE", '<script>', 'a'.repeat(51)]) {
      expect(await errorsFor(UpdateAbdmFacilityDto, { hfrFacilityId: bad, hipId: 'ok-id' })).not.toHaveLength(0);
    }
    expect(await errorsFor(UpdateAbdmFacilityDto, { hfrFacilityId: 'IN001', hipId: 'bad id' })).not.toHaveLength(0);
    expect(await errorsFor(UpdateAbdmFacilityDto, { hfrFacilityId: 'IN001', hipId: 'ok-id', bridgeId: 'no good' })).not.toHaveLength(0);
  });
});

describe('UpdateStaffDto hprId', () => {
  const base = { fullName: 'Dr Synthetic' };
  it('is optional, accepts HPR-style values, and turns blank into null (clear)', async () => {
    expect(await errorsFor(UpdateStaffDto, base)).toHaveLength(0);
    expect(await errorsFor(UpdateStaffDto, { ...base, hprId: '12-3456-7890-1234' })).toHaveLength(0);
    expect(await errorsFor(UpdateStaffDto, { ...base, hprId: 'dr.name@hpr.abdm' })).toHaveLength(0);
    expect(plainToInstance(UpdateStaffDto, { hprId: '   ' }).hprId).toBeNull();
    expect(await errorsFor(UpdateStaffDto, { ...base, hprId: null })).toHaveLength(0);
  });
  it('rejects unsafe values', async () => {
    for (const bad of ['ab', 'with space', '<b>x</b>', "1'; --", 'x'.repeat(101), 12345678]) {
      expect(await errorsFor(UpdateStaffDto, { ...base, hprId: bad })).not.toHaveLength(0);
    }
  });
});

/** Stand-in for the JWT + tenant guards: the caller is read from a header. */
class HeaderUserGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    const raw = req.headers['x-test-user'];
    if (!raw) return false;
    req.user = JSON.parse(String(raw));
    return true;
  }
}

describe('AbdmFacilityController (HTTP, real RolesGuard)', () => {
  let app: INestApplication | undefined;
  const service = { get: vi.fn(), save: vi.fn() };
  afterEach(async () => { await app?.close(); app = undefined; vi.clearAllMocks(); });

  async function boot() {
    const moduleRef = await Test.createTestingModule({
      controllers: [AbdmFacilityController],
      providers: [{ provide: AbdmFacilityService, useValue: service }],
    })
      .overrideGuard(JwtAuthGuard).useClass(HeaderUserGuard)
      .overrideGuard(TenantGuard).useValue({ canActivate: () => true })
      .compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true }));
    await app.init();
    return app.getHttpServer();
  }
  const as = (role: string, clinicId = 'clinic-A') =>
    JSON.stringify({ id: 'u1', fullName: 'Synthetic', role, clinicId, isPlatformAdmin: false });
  const body = { hfrFacilityId: 'IN0410000183', hipId: 'hip-1' };

  it('lets clinic administrators read and save, always for their own clinic', async () => {
    service.get.mockResolvedValue({ configured: false });
    service.save.mockResolvedValue({ configured: true });
    const server = await boot();
    await request(server).get('/clinics/my-clinic/abdm-facility').set('x-test-user', as('BRANCH_ADMIN')).expect(200);
    expect(service.get).toHaveBeenCalledWith('clinic-A');
    await request(server).put('/clinics/my-clinic/abdm-facility').set('x-test-user', as('ORGANIZATION_ADMIN', 'clinic-B')).send(body).expect(200);
    expect(service.save).toHaveBeenCalledWith('clinic-B', expect.objectContaining(body), expect.objectContaining({ clinicId: 'clinic-B' }));
  });

  it('forbids every non-admin role', async () => {
    const server = await boot();
    for (const role of ['DOCTOR', 'NURSE', 'RECEPTIONIST', 'ACCOUNTANT', 'LAB_TECHNICIAN', 'PHARMACIST']) {
      await request(server).get('/clinics/my-clinic/abdm-facility').set('x-test-user', as(role)).expect(403);
      await request(server).put('/clinics/my-clinic/abdm-facility').set('x-test-user', as(role)).send(body).expect(403);
    }
    expect(service.get).not.toHaveBeenCalled();
    expect(service.save).not.toHaveBeenCalled();
  });

  it('refuses a body that names a clinic, so the tenant cannot be chosen by the client', async () => {
    const server = await boot();
    await request(server).put('/clinics/my-clinic/abdm-facility').set('x-test-user', as('ORGANIZATION_ADMIN'))
      .send({ ...body, clinicId: 'clinic-B' }).expect(400);
    expect(service.save).not.toHaveBeenCalled();
  });

  it('rejects invalid identifiers with 400', async () => {
    const server = await boot();
    await request(server).put('/clinics/my-clinic/abdm-facility').set('x-test-user', as('ORGANIZATION_ADMIN'))
      .send({ hfrFacilityId: 'bad id', hipId: 'hip-1' }).expect(400);
    expect(service.save).not.toHaveBeenCalled();
  });

  it('sends no-store on reads', async () => {
    service.get.mockResolvedValue({ configured: false });
    const server = await boot();
    const res = await request(server).get('/clinics/my-clinic/abdm-facility').set('x-test-user', as('BRANCH_ADMIN'));
    expect(res.headers['cache-control']).toBe('no-store');
  });
});
