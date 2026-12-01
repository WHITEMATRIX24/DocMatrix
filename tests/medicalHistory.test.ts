import { describe, expect, it } from 'vitest';
import { mapMedicalHistory, medicalHistoryPayload } from '@/services/medicalHistory';

describe('Medical history preserves documented answers', () => {
  it.each([undefined, null, {}, [], { allergies: '', medications: '', conditions: '' }])('keeps missing answers unknown: %j', value => {
    expect(mapMedicalHistory(value)).toMatchObject({ allergies: 'unknown', medications: 'unknown', conditions: 'unknown' });
  });
  it('recognizes legacy positive history without inventing negative answers', () => {
    expect(mapMedicalHistory({ allergies: 'Penicillin' })).toMatchObject({ allergies: 'yes', allergiesDetails: 'Penicillin', conditions: 'unknown' });
  });
  it('round-trips explicitly documented negative and unknown answers', () => {
    const patient = { allergies: 'no', medications: 'unknown', conditions: 'yes', conditionsDetails: 'Recorded condition' } as const;
    expect(mapMedicalHistory(medicalHistoryPayload(patient))).toMatchObject(patient);
  });
});
