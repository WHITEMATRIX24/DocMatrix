// Full-stack browser + API + PostgreSQL verification for Task 2B (Treatment Plans & Surgical Consent Gate).
// Invoked only against the isolated local synthetic PostgreSQL cluster.
import assert from 'node:assert/strict';
import { expect } from '@playwright/test';

export async function verifyTreatmentPlansTask2B({ page, db, token, clinicId, apiBase, appBase }) {
  const url = new URL(process.env.BATCH1_DATABASE_URL || '');
  if (
    url.hostname !== '127.0.0.1' ||
    url.port !== '55440' ||
    url.username !== 'batch_security' ||
    url.searchParams.get('schema') !== 'batch1_security'
  ) {
    throw new Error('Task 2B verification requires the isolated synthetic test database.');
  }

  const headers = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };

  // Create synthetic patients for Task 2B (primary patient + foreign patient for isolation check)
  const patResp = await page.request.post(`${apiBase}/patients`, {
    headers,
    data: {
      firstName: 'Task2B',
      lastName: 'PlansPatient',
      dateOfBirth: '1992-07-18',
      mobile: '0008887776',
    },
  });
  assert.equal(patResp.status(), 201, `Create synthetic patient failed: ${await patResp.text()}`);
  const testPatient = await patResp.json();

  const foreignPatResp = await page.request.post(`${apiBase}/patients`, {
    headers,
    data: {
      firstName: 'Task2B',
      lastName: 'ForeignPatient',
      dateOfBirth: '1991-02-05',
      mobile: '0008887775',
    },
  });
  assert.equal(foreignPatResp.status(), 201, `Create foreign patient failed: ${await foreignPatResp.text()}`);
  const foreignPatient = await foreignPatResp.json();

  // Navigate to Treatment Plans page and sync patient list cleanly
  await page.goto(`${appBase}/clinical/treatment-plans`, { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: 'Treatment Plans', exact: true })).toBeVisible({ timeout: 20000 });

  // =========================================================================
  // SCENARIOS 1 & 2: Create non-surgical multi-procedure & multi-stage plan
  // =========================================================================
  await page.getByRole('button', { name: /New Treatment Plan/i }).click();
  const createModal = page.locator('.tp-modal-dialog').last();
  await expect(createModal).toBeVisible();

  const patientSelect = createModal.locator('select').first();
  const targetPatOption = patientSelect.locator('option').filter({ hasText: 'Task2B PlansPatient' }).first();
  await expect(targetPatOption).toHaveCount(1, { timeout: 15000 });
  const targetPatValue = await targetPatOption.getAttribute('value');
  await patientSelect.selectOption(targetPatValue);

  await createModal.getByPlaceholder('e.g. Full Mouth Rehabilitation, Crown & Bridge').fill(
    'Task2B Restorative Multi-Stage Plan',
  );

  // Stage 1: Name + 2 procedures (D2330 + D3330)
  await createModal.getByPlaceholder('Stage name e.g. Stage 1: Urgent Relief').first().fill(
    'Stage 1: Caries & Endodontic Care',
  );
  const cdtSelects = createModal.locator('select').filter({ hasText: 'Select CDT Procedure' });
  await cdtSelects.nth(0).selectOption('D2330');
  await createModal.getByPlaceholder('FDI Tooth e.g. 16, 24').nth(0).fill('16');

  await createModal.getByRole('button', { name: /Add procedure to Stage 1/i }).click();
  await cdtSelects.nth(1).selectOption('D3330');
  await createModal.getByPlaceholder('FDI Tooth e.g. 16, 24').nth(1).fill('36');

  // Add Stage 2 + 1 procedure (D2740)
  await createModal.getByRole('button', { name: /Add Stage/i }).click();
  await createModal.getByPlaceholder('Stage name e.g. Stage 1: Urgent Relief').nth(1).fill(
    'Stage 2: Crown Rehabilitation',
  );
  await cdtSelects.nth(2).selectOption('D2740');
  await createModal.getByPlaceholder('FDI Tooth e.g. 16, 24').nth(2).fill('36');

  const createNonSurgWait = page.waitForResponse(
    (res) => res.url().endsWith('/treatment-plans') && res.request().method() === 'POST',
  );
  await createModal.getByTestId('save-treatment-plan-btn').click();
  const createNonSurgRes = await createNonSurgWait;
  assert.equal(createNonSurgRes.status(), 201, `Create non-surgical plan failed: ${await createNonSurgRes.text()}`);
  const nonSurgPlan = await createNonSurgRes.json();
  assert.equal(nonSurgPlan.stages.length, 2);
  assert.equal(nonSurgPlan.stages[0].items.length, 2);
  assert.equal(nonSurgPlan.stages[1].items.length, 1);

  // Verify invalid direct skip PROPOSED -> IN_PROGRESS is rejected on backend
  const skipStatusRes = await page.request.patch(`${apiBase}/treatment-plans/${nonSurgPlan.id}/status`, {
    headers,
    data: { status: 'IN_PROGRESS' },
  });
  assert.equal(skipStatusRes.status(), 400);

  // =========================================================================
  // SCENARIO 3 & 4: Accept the plan, refresh (F5), verify preserved details
  // =========================================================================
  const nonSurgRow = page.locator('tr').filter({ hasText: 'Task2B Restorative Multi-Stage Plan' }).first();
  await expect(nonSurgRow).toBeVisible({ timeout: 15000 });
  await nonSurgRow.getByRole('button', { name: /^Stages$/i }).click();

  const detailsModal = page.locator('.tp-modal-dialog-xl').first();
  await expect(detailsModal).toBeVisible();
  await detailsModal.getByTestId('record-acceptance-btn').click();

  const acceptDialog = page.locator('.tp-modal-dialog').filter({ hasText: 'Confirm Acceptance' }).last();
  await acceptDialog.getByPlaceholder('Full name of consenting patient or guardian').fill('Task2B PlansPatient');
  const acceptWait = page.waitForResponse(
    (res) => res.url().includes(`/treatment-plans/${nonSurgPlan.id}/accept`) && res.request().method() === 'POST',
  );
  await acceptDialog.getByRole('button', { name: 'Confirm Acceptance' }).click();
  const acceptRes = await acceptWait;
  assert.ok([200, 201].includes(acceptRes.status()));

  await detailsModal.getByRole('button', { name: 'Close', exact: true }).click();
  await page.reload({ waitUntil: 'domcontentloaded' });

  const reloadedNonSurgRow = page.locator('tr').filter({ hasText: 'Task2B Restorative Multi-Stage Plan' }).first();
  await expect(reloadedNonSurgRow).toBeVisible({ timeout: 20000 });
  await expect(reloadedNonSurgRow.getByLabel('Treatment plan status')).toHaveValue('Accepted');

  await reloadedNonSurgRow.getByRole('button', { name: /^Stages$/i }).click();
  await expect(detailsModal.getByText('Stage 1: Caries & Endodontic Care')).toBeVisible();
  await expect(detailsModal.getByText('Stage 2: Crown Rehabilitation')).toBeVisible();
  await expect(detailsModal.getByText('Resin-based Composite (1 Surface)')).toBeVisible();
  await expect(detailsModal.getByText('Root Canal Therapy - Molar')).toBeVisible();
  await expect(detailsModal.getByText('Crown - Porcelain / Ceramic Substrate')).toBeVisible();

  // =========================================================================
  // SCENARIO 5 & 6: Move to IN_PROGRESS, verify premature complete blocked, reload
  // =========================================================================
  const startNonSurgWait = page.waitForResponse(
    (res) => res.url().includes(`/treatment-plans/${nonSurgPlan.id}/status`) && res.request().method() === 'PATCH',
  );
  await detailsModal.getByTestId('start-treatment-plan-btn').click();
  const startNonSurgRes = await startNonSurgWait;
  assert.equal(startNonSurgRes.status(), 200);
  await expect(detailsModal.locator('.tp-status-badge').first()).toHaveText('In Progress');

  // Premature completion attempt while procedures are incomplete must be rejected!
  const prematureCompleteWait = page.waitForResponse(
    (res) => res.url().includes(`/treatment-plans/${nonSurgPlan.id}/status`) && res.request().method() === 'PATCH',
  );
  await detailsModal.getByTestId('complete-treatment-plan-btn').click();
  const prematureCompleteRes = await prematureCompleteWait;
  assert.equal(prematureCompleteRes.status(), 400);
  await expect(detailsModal.getByTestId('tp-details-error')).toContainText(/all required procedures and stages/i);

  await detailsModal.getByRole('button', { name: 'Close', exact: true }).click();
  await page.reload({ waitUntil: 'domcontentloaded' });
  const rowInProgress = page.locator('tr').filter({ hasText: 'Task2B Restorative Multi-Stage Plan' }).first();
  await expect(rowInProgress.getByLabel('Treatment plan status')).toHaveValue('In Progress', { timeout: 20000 });

  // =========================================================================
  // SCENARIOS 7, 8, 9 & 14: Complete all procedures/stages & verify Completed persists (non-surgical without surgical consent)
  // =========================================================================
  await rowInProgress.getByRole('button', { name: /^Stages$/i }).click();
  const itemIds = [
    nonSurgPlan.stages[0].items[0].id,
    nonSurgPlan.stages[0].items[1].id,
    nonSurgPlan.stages[1].items[0].id,
  ];
  for (const itemId of itemIds) {
    const itemWait = page.waitForResponse(
      (res) => res.url().includes(`/treatment-plans/${nonSurgPlan.id}/items/${itemId}`) && res.request().method() === 'PATCH',
    );
    await detailsModal.getByTestId(`tp-item-status-${itemId}`).selectOption('COMPLETED');
    const itemRes = await itemWait;
    assert.equal(itemRes.status(), 200);
  }
  await expect(detailsModal.getByText(/3 of 3 completed \(100%\)/i)).toBeVisible({ timeout: 10000 });
  await expect(detailsModal.locator('.tp-status-badge').first()).toHaveText('Completed');

  await detailsModal.getByRole('button', { name: 'Close', exact: true }).click();
  await page.reload({ waitUntil: 'domcontentloaded' });
  const completedRow = page.locator('tr').filter({ hasText: 'Task2B Restorative Multi-Stage Plan' }).first();
  await expect(completedRow.getByLabel('Treatment plan status')).toHaveValue('Completed', { timeout: 20000 });

  const dbNonSurg = await db.treatmentPlan.findUniqueOrThrow({
    where: { id: nonSurgPlan.id },
    include: { stages: { include: { items: true } } },
  });
  assert.equal(dbNonSurg.status, 'COMPLETED');
  assert.equal(dbNonSurg.patientId, testPatient.id);
  assert.ok(dbNonSurg.stages.every((st) => st.status === 'COMPLETED'));

  // =========================================================================
  // SCENARIOS 10, 11, 12, 13: Surgical Treatment Plan & Mandatory Signed Consent Gate
  // =========================================================================
  await page.getByRole('button', { name: /New Treatment Plan/i }).click();
  const surgCreateModal = page.locator('.tp-modal-dialog').last();
  await surgCreateModal.locator('select').first().selectOption(targetPatValue);
  await surgCreateModal.getByPlaceholder('e.g. Full Mouth Rehabilitation, Crown & Bridge').fill(
    'Task2B Surgical Wisdom Extraction Plan',
  );
  await surgCreateModal.getByPlaceholder('Stage name e.g. Stage 1: Urgent Relief').first().fill(
    'Stage 1: Surgical Impaction Removal',
  );
  await surgCreateModal.locator('select').filter({ hasText: 'Select CDT Procedure' }).first().selectOption('D7240');
  await surgCreateModal.getByPlaceholder('FDI Tooth e.g. 16, 24').first().fill('48');

  const createSurgWait = page.waitForResponse(
    (res) => res.url().endsWith('/treatment-plans') && res.request().method() === 'POST',
  );
  await surgCreateModal.getByTestId('save-treatment-plan-btn').click();
  const createSurgRes = await createSurgWait;
  assert.equal(createSurgRes.status(), 201);
  const surgPlan = await createSurgRes.json();
  const surgItemId = surgPlan.stages[0].items[0].id;

  // Accept surgical plan via UI
  const surgRow = page.locator('tr').filter({ hasText: 'Task2B Surgical Wisdom Extraction Plan' }).first();
  await surgRow.getByRole('button', { name: /^Stages$/i }).click();
  await detailsModal.getByTestId('record-acceptance-btn').click();
  const surgAcceptDialog = page.locator('.tp-modal-dialog').filter({ hasText: 'Confirm Acceptance' }).last();
  await surgAcceptDialog.getByPlaceholder('Full name of consenting patient or guardian').fill('Task2B PlansPatient');
  const surgAcceptWait = page.waitForResponse(
    (res) => res.url().includes(`/treatment-plans/${surgPlan.id}/accept`) && res.request().method() === 'POST',
  );
  await surgAcceptDialog.getByRole('button', { name: 'Confirm Acceptance' }).click();
  assert.ok([200, 201].includes((await surgAcceptWait).status()));

  // Scenario 10: UI blocks Start Treatment Plan without signed consent (button clickable, NOT merely disabled)
  await expect(detailsModal.getByTestId('surgical-consent-banner')).toContainText(/Signed surgical consent required/i);
  const startSurgBtn = detailsModal.getByTestId('start-treatment-plan-btn');
  await expect(startSurgBtn).toBeEnabled();
  await startSurgBtn.click();
  await expect(detailsModal.getByTestId('tp-details-error')).toContainText(/signed.*consent.*required/i);
  await expect(detailsModal.locator('.tp-status-badge').first()).toHaveText('Accepted');

  // Scenario 12: Direct API rejection with no consent, draft/pending consent, foreign patient, and expired consent
  const noConsentApi = await page.request.patch(`${apiBase}/treatment-plans/${surgPlan.id}/status`, {
    headers,
    data: { status: 'IN_PROGRESS' },
  });
  assert.equal(noConsentApi.status(), 403);

  const itemNoConsentApi = await page.request.patch(`${apiBase}/treatment-plans/${surgPlan.id}/items/${surgItemId}`, {
    headers,
    data: { status: 'IN_PROGRESS' },
  });
  assert.equal(itemNoConsentApi.status(), 403);

  const foreignSignedConsent = await db.patientConsent.create({
    data: {
      clinicId,
      patientId: foreignPatient.id,
      procedureName: 'Removal of Impacted Tooth - Complete Bony',
      consentType: 'Informed Consent for Wisdom Tooth Extraction',
      status: 'PATIENT_SIGNED',
      patientSignature: 'foreign-sig',
      signatureData: 'foreign-sig',
      evidenceHash: 'foreign-hash',
      recordedBy: 'Task2B Test',
    },
  });
  const foreignBlockApi = await page.request.patch(`${apiBase}/treatment-plans/${surgPlan.id}/status`, {
    headers,
    data: { status: 'IN_PROGRESS' },
  });
  assert.equal(foreignBlockApi.status(), 403);

  const expiredConsent = await db.patientConsent.create({
    data: {
      clinicId,
      patientId: testPatient.id,
      treatmentPlanId: surgPlan.id,
      procedureName: 'Removal of Impacted Tooth - Complete Bony',
      consentType: 'Informed Consent for Wisdom Tooth Extraction',
      status: 'PATIENT_SIGNED',
      patientSignature: 'expired-sig',
      signatureData: 'expired-sig',
      evidenceHash: 'expired-hash',
      expiresAt: new Date(Date.now() - 86400000),
      recordedBy: 'Task2B Test',
    },
  });
  const expiredBlockApi = await page.request.patch(`${apiBase}/treatment-plans/${surgPlan.id}/status`, {
    headers,
    data: { status: 'IN_PROGRESS' },
  });
  assert.equal(expiredBlockApi.status(), 403);
  await db.patientConsent.deleteMany({ where: { id: { in: [foreignSignedConsent.id, expiredConsent.id] } } });

  // Scenario 13a: Generate & Sign Consent via UI ConsentDocumentModal + SignaturePad
  const genConsentWait = page.waitForResponse(
    (res) => res.url().includes('/consents/generate') && res.request().method() === 'POST',
  );
  await detailsModal.getByTestId('generate-surgical-consent-btn').click();
  const genConsentRes = await genConsentWait;
  assert.equal(genConsentRes.status(), 201);
  const generatedConsent = await genConsentRes.json();

  // Direct API must STILL block while consent is PENDING_SIGNATURE (unsigned)
  const pendingConsentApi = await page.request.patch(`${apiBase}/treatment-plans/${surgPlan.id}/status`, {
    headers,
    data: { status: 'IN_PROGRESS' },
  });
  assert.equal(pendingConsentApi.status(), 403);

  await page.getByTestId('patient-consent-accept-checkbox').check();
  const canvas = page.getByTestId('signature-pad-canvas').first();
  const box = await canvas.boundingBox();
  assert.ok(box && box.width > 10, 'SignaturePad canvas did not render');
  await page.mouse.move(box.x + 20, box.y + 20);
  await page.mouse.down();
  await page.mouse.move(box.x + 90, box.y + 45);
  await page.mouse.move(box.x + 140, box.y + 30);
  await page.mouse.up();

  const signWait = page.waitForResponse(
    (res) => res.url().includes(`/consents/${generatedConsent.id}/sign-patient`) && res.request().method() === 'POST',
  );
  await page.getByTestId('submit-patient-signature-btn').click();
  const signRes = await signWait;
  assert.equal(signRes.status(), 201);

  // Close ConsentDocumentModal and confirm verified banner in TreatmentPlanDetailsModal
  await page.getByTestId('close-consent-modal-btn').click();
  await expect(detailsModal.getByTestId('surgical-consent-verified-banner')).toContainText(/Surgical Consent Verified/i);

  // Now Start Treatment Plan succeeds!
  const startSurgWait = page.waitForResponse(
    (res) => res.url().includes(`/treatment-plans/${surgPlan.id}/status`) && res.request().method() === 'PATCH',
  );
  await detailsModal.getByTestId('start-treatment-plan-btn').click();
  assert.equal((await startSurgWait).status(), 200);
  await expect(detailsModal.locator('.tp-status-badge').first()).toHaveText('In Progress');

  // Scenario 11: If consent is revoked while surgical plan is IN_PROGRESS, completion is blocked on BOTH UI and API!
  await db.patientConsent.update({
    where: { id: generatedConsent.id },
    data: { status: 'Revoked', revokedAt: new Date() },
  });
  const revokedCompleteApi = await page.request.patch(`${apiBase}/treatment-plans/${surgPlan.id}/status`, {
    headers,
    data: { status: 'COMPLETED' },
  });
  assert.equal(revokedCompleteApi.status(), 403);

  await page.reload({ waitUntil: 'domcontentloaded' });
  const surgRowReloaded = page.locator('tr').filter({ hasText: 'Task2B Surgical Wisdom Extraction Plan' }).first();
  await surgRowReloaded.getByRole('button', { name: /^Stages$/i }).click();
  await expect(detailsModal.getByTestId('surgical-consent-banner')).toContainText(/Signed surgical consent required/i);
  await expect(detailsModal.getByTestId('complete-treatment-plan-btn')).toBeEnabled();
  await detailsModal.getByTestId('complete-treatment-plan-btn').click();
  await expect(detailsModal.getByTestId('tp-details-error')).toContainText(/signed.*consent.*required/i);

  // Scenario 13b: Re-generate and sign valid consent -> mark surgical item completed -> plan completes & persists!
  const genConsentWait2 = page.waitForResponse(
    (res) => res.url().includes('/consents/generate') && res.request().method() === 'POST',
  );
  await detailsModal.getByTestId('generate-surgical-consent-btn').click();
  const genConsentRes2 = await genConsentWait2;
  assert.equal(genConsentRes2.status(), 201);
  const generatedConsent2 = await genConsentRes2.json();

  await page.getByTestId('patient-consent-accept-checkbox').check();
  const canvas2 = page.getByTestId('signature-pad-canvas').first();
  const box2 = await canvas2.boundingBox();
  await page.mouse.move(box2.x + 25, box2.y + 25);
  await page.mouse.down();
  await page.mouse.move(box2.x + 110, box2.y + 50);
  await page.mouse.up();

  const signWait2 = page.waitForResponse(
    (res) => res.url().includes(`/consents/${generatedConsent2.id}/sign-patient`) && res.request().method() === 'POST',
  );
  await page.getByTestId('submit-patient-signature-btn').click();
  assert.equal((await signWait2).status(), 201);
  await page.getByTestId('close-consent-modal-btn').click();

  await expect(detailsModal.getByTestId('surgical-consent-verified-banner')).toContainText(/Surgical Consent Verified/i);

  const completeSurgItemWait = page.waitForResponse(
    (res) => res.url().includes(`/treatment-plans/${surgPlan.id}/items/${surgItemId}`) && res.request().method() === 'PATCH',
  );
  await detailsModal.getByTestId(`tp-item-status-${surgItemId}`).selectOption('COMPLETED');
  assert.equal((await completeSurgItemWait).status(), 200);
  await expect(detailsModal.locator('.tp-status-badge').first()).toHaveText('Completed');

  await detailsModal.getByRole('button', { name: 'Close', exact: true }).click();
  await page.reload({ waitUntil: 'domcontentloaded' });
  const surgCompletedRow = page.locator('tr').filter({ hasText: 'Task2B Surgical Wisdom Extraction Plan' }).first();
  await expect(surgCompletedRow.getByLabel('Treatment plan status')).toHaveValue('Completed', { timeout: 20000 });

  const dbFinalSurg = await db.treatmentPlan.findUniqueOrThrow({
    where: { id: surgPlan.id },
    include: { stages: { include: { items: true } } },
  });
  assert.equal(dbFinalSurg.status, 'COMPLETED');
  assert.equal(dbFinalSurg.patientId, testPatient.id);

  return {
    passed: true,
    patientId: testPatient.id,
    nonSurgicalPlanId: nonSurgPlan.id,
    surgicalPlanId: surgPlan.id,
    scenariosVerified: 14,
  };
}
