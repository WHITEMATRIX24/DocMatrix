import { ForbiddenException } from '@nestjs/common';
import { matchDefaultConsentTemplate } from '../clinical/consent-templates.catalog.js';

const SURGICAL_PROCEDURE_PATTERN =
  /\b(oral\s*surgery|implantology|surgical\s+extraction|surgical|surgery|extract|extraction|wisdom\s+tooth|third\s+molar|implant|odontectomy|apicoectomy|gingivectomy|bone\s*graft(?:ing)?|socket\s*preservation|ridge\s*augmentation|sinus\s*lift|sinus\s*augmentation|flap\s*surgery|crown\s*lengthening|frenectomy|biopsy|alveoloplasty|cyst)\b/i;

export function isSurgicalProcedure(procedure: {
  category?: string | null;
  procedureName?: string | null;
  procedureCode?: string | null;
}): boolean {
  const combined = `${procedure.category || ''} ${procedure.procedureName || ''}`.trim();
  if (SURGICAL_PROCEDURE_PATTERN.test(combined)) return true;

  const tpl = matchDefaultConsentTemplate(procedure.procedureName) ||
    (procedure.procedureCode ? matchDefaultConsentTemplate(procedure.procedureCode) : null);
  if (tpl && (tpl.procedureCategory === 'Oral Surgery' || /surgery|implant/i.test(tpl.procedureType))) {
    return true;
  }
  return false;
}

export async function prescriptionPolicy(db: any, clinicId: string, userId: string, sessionId: string | undefined, diagnosis: string) {
  const clinic = await db.clinic.findUnique({ where: { id: clinicId }, select: { clinicalConfig: true } });
  const policy = clinic?.clinicalConfig?.governancePolicies || {};
  if (policy.mandatoryDiagnosisBeforeRx !== false && !diagnosis?.trim()) throw new ForbiddenException('A diagnosis is required before finalizing a prescription.');
  if (policy.twoFactorForPrescriptions) {
    const session = sessionId && await db.userSession.findFirst({ where: { id: sessionId, userId, clinicId, isRevoked: false, expiresAt: { gt: new Date() }, mfaVerifiedAt: { gt: new Date(Date.now() - 5 * 60000) } } });
    if (!session) throw new ForbiddenException('Verify a new authenticator code before finalizing this prescription.');
  }
}

export async function surgeryConsentPolicy(
  db: any,
  clinicId: string,
  patientId: string,
  procedure: {
    category?: string | null;
    procedureName?: string | null;
    procedureCode?: string | null;
    treatmentPlanId?: string | null;
  },
  phase: 'IN_PROGRESS' | 'COMPLETED' = 'IN_PROGRESS',
) {
  if (!isSurgicalProcedure(procedure)) return;

  const clinic = await db.clinic.findUnique({ where: { id: clinicId }, select: { clinicalConfig: true } });
  if (clinic?.clinicalConfig?.governancePolicies?.mandatoryConsentForSurgery === false) return;

  const rawName = (procedure.procedureName || '').trim();
  const tpl =
    matchDefaultConsentTemplate(rawName) ||
    (procedure.procedureCode ? matchDefaultConsentTemplate(procedure.procedureCode) : null);

  const candidateExactValues = Array.from(
    new Set(
      [
        rawName,
        tpl?.procedureType,
        tpl?.title,
        ...(tpl?.aliases || []),
      ]
        .map((v) => (v || '').trim())
        .filter(Boolean),
    ),
  );

  const procedureMatchers: any[] = [];
  for (const val of candidateExactValues) {
    procedureMatchers.push({ consentType: { equals: val, mode: 'insensitive' } });
    procedureMatchers.push({ procedureName: { equals: val, mode: 'insensitive' } });
  }
  if (rawName) {
    procedureMatchers.push({ consentText: { contains: rawName, mode: 'insensitive' } });
  }
  if (tpl?.procedureType) {
    procedureMatchers.push({ consentText: { contains: tpl.procedureType, mode: 'insensitive' } });
  }
  if (procedureMatchers.length === 0) {
    procedureMatchers.push({ consentType: { equals: '__missing__', mode: 'insensitive' } });
  }

  const now = new Date();
  const where: Record<string, any> = {
    clinicId,
    patientId,
    status: { in: ['Signed', 'PATIENT_SIGNED', 'DENTIST_VERIFIED', 'COMPLETED'] },
    revokedAt: null,
    cancelledAt: null,
    declinedAt: null,
    evidenceHash: { not: null },
    AND: [
      {
        OR: [
          { expiresAt: null },
          { expiresAt: { gt: now } },
        ],
      },
      {
        OR: [
          { signatureData: { not: null } },
          { patientSignature: { not: null } },
          { guardianSignature: { not: null } },
        ],
      },
      {
        OR: procedureMatchers,
      },
      ...(procedure.treatmentPlanId
        ? [
            {
              OR: [
                { treatmentPlanId: null },
                { treatmentPlanId: procedure.treatmentPlanId },
              ],
            },
          ]
        : []),
    ],
  };

  const consent = await db.patientConsent.findFirst({ where });
  if (!consent) {
    const label = rawName || procedure.category || 'surgical procedure';
    const actionVerb = phase === 'COMPLETED' ? 'completing' : 'starting';
    throw new ForbiddenException(
      `A valid, non-expired signed consent with preserved evidence is required before ${actionVerb} surgery (${label}).`,
    );
  }
}
