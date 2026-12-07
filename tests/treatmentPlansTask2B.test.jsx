import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import {
  addPatientConsent,
  createStructuredTreatmentPlan,
  getClinicSnapshot,
  recordTreatmentPlanAcceptance,
  resetStoreForTesting,
  updateStructuredTreatmentPlan,
  updateTreatmentPlanItemStatus,
  updateTreatmentPlanStatus,
  upsertPatientConsentRecord,
} from '../src/services/clinicStore';
import { TreatmentPlanDetailsModal } from '../src/components/clinical/TreatmentPlanDetailsModal';
import { apiClient } from '../src/services/apiClient';
import { browserLocalStorage, browserSessionStorage } from '../src/services/browserStorage';

vi.mock('../src/components/clinical/ConsentDocumentModal', () => ({
  ConsentDocumentModal: ({ consent, onClose }) => (
    <div data-testid="mock-consent-document-modal">
      <span>{consent.procedureName}</span>
      <button type="button" onClick={onClose}>Close Consent Modal</button>
    </div>
  ),
}));

describe('Task 2B — Treatment Plans Workflow, Prerequisites & Surgical Consent Gate', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    browserLocalStorage.clear();
    browserSessionStorage.clear();
    resetStoreForTesting();
    browserSessionStorage.setItem(
      'docmatrix_auth_user',
      JSON.stringify({ id: 'doc-1', clinicId: 'clinic-1', role: 'DOCTOR', fullName: 'Dr. Test Doctor' }),
    );
  });

  it('rejects duplicate stage numbers and duplicate procedures in the same stage', async () => {
    await expect(
      createStructuredTreatmentPlan({
        patientId: 'pt-1001',
        title: 'Duplicate Stage Test',
        stages: [
          {
            stageNumber: 1,
            name: 'Stage A',
            items: [{ procedureName: 'Scaling', category: 'Periodontics', unitFee: 500 }],
          },
          {
            stageNumber: 1,
            name: 'Stage B',
            items: [{ procedureName: 'Crown', category: 'Prosthodontics', unitFee: 5000 }],
          },
        ],
      }),
    ).rejects.toThrow(/Duplicate stage number/i);

    await expect(
      createStructuredTreatmentPlan({
        patientId: 'pt-1001',
        title: 'Duplicate Procedure Test',
        stages: [
          {
            stageNumber: 1,
            name: 'Stage 1',
            items: [
              { procedureName: 'Tooth Extraction', category: 'Oral Surgery', toothNumber: '48', unitFee: 3000 },
              { procedureName: 'Tooth Extraction', category: 'Oral Surgery', toothNumber: '48', unitFee: 3000 },
            ],
          },
        ],
      }),
    ).rejects.toThrow(/Duplicate procedure/i);
  });

  it('sanitizes create and update DTO payloads to omit non-whitelisted fields', async () => {
    browserSessionStorage.setItem('docmatrix_auth_token', 'synthetic-token');
    const postSpy = vi.spyOn(apiClient, 'post').mockResolvedValueOnce({
      id: 'tp-remote-1',
      planNumber: 'TRT-9001',
      patientId: 'pat-uuid-1',
      title: 'Sanitized Plan',
      status: 'PROPOSED',
      subtotal: 1200,
      discount: 0,
      tax: 0,
      totalEstimatedCost: 1200,
      currentVersion: 1,
      stages: [
        {
          id: 'st-remote-1',
          stageNumber: 1,
          name: 'Stage 1',
          status: 'PLANNED',
          estimatedCost: 1200,
          items: [
            {
              id: 'item-remote-1',
              procedureName: 'Composite Restoration',
              category: 'Restorative',
              quantity: 1,
              unitFee: 1200,
              discount: 0,
              netFee: 1200,
              status: 'PENDING',
            },
          ],
        },
      ],
    });

    const created = await createStructuredTreatmentPlan({
      patientId: 'pat-uuid-1',
      doctorName: 'Dr. Extraneous Name',
      title: 'Sanitized Plan',
      stages: [
        {
          stageNumber: 1,
          name: 'Stage 1',
          items: [{ procedureName: 'Composite Restoration', category: 'Restorative', unitFee: 1200 }],
        },
      ],
    });

    expect(postSpy).toHaveBeenCalledTimes(1);
    const sentCreatePayload = postSpy.mock.calls[0][1];
    expect(sentCreatePayload).not.toHaveProperty('doctorName');
    expect(sentCreatePayload.stages[0]).not.toHaveProperty('id');
    expect(created.id).toBe('tp-remote-1');
    expect(created.stages?.[0]?.items?.[0]?.id).toBe('item-remote-1');

    const patchSpy = vi.spyOn(apiClient, 'patch').mockResolvedValueOnce({
      ...postSpy.mock.results[0].value,
      title: 'Sanitized Plan Updated',
      currentVersion: 2,
    });

    await updateStructuredTreatmentPlan(created.id, {
      title: 'Sanitized Plan Updated',
      doctorName: 'Dr. Extraneous Name',
      stages: [
        {
          id: 'st-remote-1',
          stageNumber: 1,
          name: 'Stage 1',
          status: 'PLANNED',
          estimatedCost: 1500,
          items: [
            {
              id: 'item-remote-1',
              stageId: 'st-remote-1',
              procedureName: 'Composite Restoration',
              category: 'Restorative',
              unitFee: 1500,
              netFee: 1500,
              status: 'PENDING',
            },
          ],
        },
      ],
    });

    const sentPatchPayload = patchSpy.mock.calls[0][1];
    expect(sentPatchPayload).not.toHaveProperty('doctorName');
    expect(sentPatchPayload).not.toHaveProperty('status');
    expect(sentPatchPayload.stages[0]).not.toHaveProperty('id');
    expect(sentPatchPayload.stages[0]).not.toHaveProperty('status');
    expect(sentPatchPayload.stages[0]).not.toHaveProperty('estimatedCost');
    expect(sentPatchPayload.stages[0].items[0]).not.toHaveProperty('id');
    expect(sentPatchPayload.stages[0].items[0]).not.toHaveProperty('netFee');
    expect(sentPatchPayload.stages[0].items[0]).not.toHaveProperty('status');
  });

  it('enforces transition order and requires all procedures completed before completing a non-surgical plan', async () => {
    const plan = await createStructuredTreatmentPlan({
      patientId: 'pt-1001',
      title: 'Restorative Multi-Stage Care',
      stages: [
        {
          stageNumber: 1,
          name: 'Stage 1: Caries Control',
          items: [{ procedureName: 'Composite Filling #16', category: 'Restorative', toothNumber: '16', unitFee: 1800 }],
        },
        {
          stageNumber: 2,
          name: 'Stage 2: Prosthetic',
          items: [{ procedureName: 'Zirconia Crown #16', category: 'Prosthodontics', toothNumber: '16', unitFee: 7500 }],
        },
      ],
    });

    await expect(updateTreatmentPlanStatus(plan.id, 'In Progress')).rejects.toThrow(/must be Accepted/i);

    await recordTreatmentPlanAcceptance(plan.id, {
      versionNumber: 1,
      patientAcceptedByName: 'Patient One',
      acceptanceMethod: 'STAFF_RECORDED',
      isStaffRecorded: true,
    });

    await updateTreatmentPlanStatus(plan.id, 'In Progress');
    await expect(updateTreatmentPlanStatus(plan.id, 'Completed')).rejects.toThrow(
      /Complete all required procedures and stages/i,
    );

    const item1 = getClinicSnapshot().treatmentPlans.find((p) => p.id === plan.id).stages[0].items[0];
    const item2 = getClinicSnapshot().treatmentPlans.find((p) => p.id === plan.id).stages[1].items[0];
    await updateTreatmentPlanItemStatus(plan.id, item1.id, 'COMPLETED');
    await updateTreatmentPlanItemStatus(plan.id, item2.id, 'COMPLETED');
    await updateTreatmentPlanStatus(plan.id, 'Completed');

    expect(getClinicSnapshot().treatmentPlans.find((p) => p.id === plan.id).status).toBe('Completed');
  });

  it('blocks starting and completing surgical treatment plans without valid patient-matched signed consent', async () => {
    const plan = await createStructuredTreatmentPlan({
      patientId: 'PAT-SURG-1',
      title: 'Surgical Wisdom Extraction Plan',
      stages: [
        {
          stageNumber: 1,
          name: 'Surgical Extraction',
          items: [
            {
              procedureName: 'Wisdom Tooth Extraction',
              category: 'Oral Surgery',
              toothNumber: '48',
              unitFee: 6500,
            },
          ],
        },
      ],
    });

    await recordTreatmentPlanAcceptance(plan.id, {
      versionNumber: 1,
      patientAcceptedByName: 'Surgical Patient',
      acceptanceMethod: 'STAFF_RECORDED',
      isStaffRecorded: true,
    });

    // Pending/Draft/Expired/Revoked/Wrong-patient consents must ALL be rejected
    upsertPatientConsentRecord({
      id: 'cns-pending',
      patientId: 'PAT-SURG-1',
      procedureName: 'Wisdom Tooth Extraction',
      consentType: 'Informed Consent for Wisdom Tooth Extraction',
      status: 'PENDING_SIGNATURE',
      dateRecorded: '2026-12-07',
      recordedBy: 'Doctor',
    });

    await expect(updateTreatmentPlanStatus(plan.id, 'In Progress')).rejects.toThrow(
      /Signed surgical consent is required/i,
    );

    // Wrong patient signed consent
    upsertPatientConsentRecord({
      id: 'cns-foreign',
      patientId: 'PAT-OTHER',
      procedureName: 'Wisdom Tooth Extraction',
      consentType: 'Informed Consent for Wisdom Tooth Extraction',
      status: 'PATIENT_SIGNED',
      patientSignature: 'sig-other',
      evidenceHash: 'hash-other',
      dateRecorded: '2026-12-07',
      recordedBy: 'Doctor',
    });
    await expect(updateTreatmentPlanStatus(plan.id, 'In Progress')).rejects.toThrow(
      /Signed surgical consent is required/i,
    );

    // Expired consent
    upsertPatientConsentRecord({
      id: 'cns-expired',
      patientId: 'PAT-SURG-1',
      procedureName: 'Wisdom Tooth Extraction',
      consentType: 'Informed Consent for Wisdom Tooth Extraction',
      status: 'PATIENT_SIGNED',
      patientSignature: 'sig-expired',
      evidenceHash: 'hash-expired',
      expiresAt: '2020-01-01T00:00:00.000Z',
      dateRecorded: '2026-12-07',
      recordedBy: 'Doctor',
    });
    await expect(updateTreatmentPlanStatus(plan.id, 'In Progress')).rejects.toThrow(
      /Signed surgical consent is required/i,
    );

    // UI verification: button is clickable (not merely disabled) and shows clear alert when clicked without signed consent
    const acceptedPlan = getClinicSnapshot().treatmentPlans.find((p) => p.id === plan.id);
    const { rerender } = render(
      <MemoryRouter>
        <TreatmentPlanDetailsModal plan={acceptedPlan} isOpen={true} onClose={vi.fn()} onPrint={vi.fn()} />
      </MemoryRouter>,
    );

    expect(screen.getByTestId('surgical-consent-banner')).toHaveTextContent(/Signed surgical consent required/i);
    const startBtn = screen.getByTestId('start-treatment-plan-btn');
    expect(startBtn).toBeEnabled();
    fireEvent.click(startBtn);

    await waitFor(() => {
      expect(screen.getByTestId('tp-details-error')).toHaveTextContent(/Signed surgical consent is required/i);
    });

    // Now add valid signed consent for PAT-SURG-1
    upsertPatientConsentRecord({
      id: 'cns-valid',
      patientId: 'PAT-SURG-1',
      procedureName: 'Wisdom Tooth Extraction',
      consentType: 'Informed Consent for Wisdom Tooth Extraction',
      status: 'PATIENT_SIGNED',
      patientSignature: 'data:image/png;base64,valid-sig',
      evidenceHash: 'sha256-valid',
      expiresAt: null,
      dateRecorded: '2026-12-07',
      recordedBy: 'Doctor',
    });

    rerender(
      <MemoryRouter>
        <TreatmentPlanDetailsModal
          plan={getClinicSnapshot().treatmentPlans.find((p) => p.id === plan.id)}
          isOpen={true}
          onClose={vi.fn()}
          onPrint={vi.fn()}
        />
      </MemoryRouter>,
    );

    expect(screen.getByTestId('surgical-consent-verified-banner')).toHaveTextContent(/Surgical Consent Verified/i);
    fireEvent.click(screen.getByTestId('start-treatment-plan-btn'));
    await waitFor(() => {
      expect(getClinicSnapshot().treatmentPlans.find((p) => p.id === plan.id).status).toBe('In Progress');
    });

    // If consent is subsequently revoked before completion, Complete Treatment Plan must still block!
    upsertPatientConsentRecord({
      id: 'cns-valid',
      patientId: 'PAT-SURG-1',
      procedureName: 'Wisdom Tooth Extraction',
      consentType: 'Informed Consent for Wisdom Tooth Extraction',
      status: 'Revoked',
      revokedAt: '2026-12-07T02:00:00.000Z',
      dateRecorded: '2026-12-07',
      recordedBy: 'Doctor',
    });

    await expect(updateTreatmentPlanStatus(plan.id, 'Completed')).rejects.toThrow(
      /Signed surgical consent is required/i,
    );

    // Re-add valid signed consent, mark procedure complete, and verify plan completion succeeds
    addPatientConsent({
      patientId: 'PAT-SURG-1',
      procedureName: 'Wisdom Tooth Extraction',
      consentType: 'Informed Consent for Wisdom Tooth Extraction',
      status: 'PATIENT_SIGNED',
      patientSignature: 'data:image/png;base64,valid-sig-2',
      evidenceHash: 'sha256-valid-2',
      recordedBy: 'Doctor',
    });

    const itemId = getClinicSnapshot().treatmentPlans.find((p) => p.id === plan.id).stages[0].items[0].id;
    await updateTreatmentPlanItemStatus(plan.id, itemId, 'COMPLETED');
    await updateTreatmentPlanStatus(plan.id, 'Completed');
    expect(getClinicSnapshot().treatmentPlans.find((p) => p.id === plan.id).status).toBe('Completed');
  });
});
