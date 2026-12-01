type Answer = 'yes' | 'no' | 'unknown';
type Category = 'allergies' | 'medications' | 'conditions';
const categories: Category[] = ['allergies', 'medications', 'conditions'];

export function mapMedicalHistory(alerts: unknown) {
  const source = alerts && typeof alerts === 'object' && !Array.isArray(alerts)
    ? alerts as Record<string, unknown> : {};
  const answer = (key: Category): Answer => {
    const recorded = source[`${key}Answer`];
    if (recorded === 'yes' || recorded === 'no' || recorded === 'unknown') return recorded;
    if (source[key] === false) return 'no';
    if (source[key] === true || typeof source[key] === 'string' && (source[key] as string).trim()) return 'yes';
    return 'unknown';
  };
  const detail = (key: Category) => typeof source[key] === 'string' ? source[key] as string : '';
  return {
    allergies: answer('allergies'), allergiesDetails: detail('allergies'),
    medications: answer('medications'), medicationsDetails: detail('medications'),
    conditions: answer('conditions'), conditionsDetails: detail('conditions'),
  };
}

export function medicalHistoryPayload(patient: Partial<Record<Category, Answer> & Record<`${Category}Details`, string>>) {
  return Object.fromEntries(categories.flatMap(key => [
    [key, patient[`${key}Details`] || ''], [ `${key}Answer`, patient[key] || 'unknown'],
  ]));
}
