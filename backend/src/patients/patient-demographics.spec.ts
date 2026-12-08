import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { CreatePatientDto } from './dto/create-patient.dto.js';
import { PatientsService } from './patients.service.js';

const input = { firstName: 'Synthetic', lastName: 'Patient', mobile: '000' };
describe('Truthful patient demographics', () => {
  it.each([0, 30, 130])('allows unknown birth date and supplied age %s', async age => {
    const dto = plainToInstance(CreatePatientDto, { ...input, age });
    expect(await validate(dto)).toEqual([]);
  });
  it('rejects missing both dateOfBirth and age', async () => {
    const dto = plainToInstance(CreatePatientDto, { ...input });
    expect((await validate(dto)).length).toBeGreaterThan(0);
  });
  it.each([-1, 131, 1.5, 'abc'])('rejects invalid API age %s', async age => {
    expect((await validate(plainToInstance(CreatePatientDto, { ...input, age }))).some(e => e.property === 'age')).toBe(true);
  });
  it.each([0, 30])('persists age %s without fabricating a birth date', async age => {
    const create = vi.fn(async ({ data }) => ({ id: 'synthetic-patient', ...data, createdAt: new Date(), updatedAt: new Date() }));
    const tx = { $queryRaw: vi.fn(async () => [{ id: 'synthetic-clinic' }]),
      patient: { findUnique: vi.fn(async () => null), create } };
    const db = { $transaction: (work: (tx: unknown) => unknown) => work(tx) };
    const service = new PatientsService(db as any);
    const result = await service.createPatient('synthetic-clinic', { ...input, patientCode: 'SYNTHETIC-1', age });
    expect(create.mock.calls[0][0].data).toMatchObject({ dateOfBirth: null, age });
    expect(result.dateOfBirth).toBeNull();
    expect(result.age).toBe(String(age));
  });
});
