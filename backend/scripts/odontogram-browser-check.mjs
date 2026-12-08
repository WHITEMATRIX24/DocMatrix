// Full-stack browser + API + PostgreSQL verification for Task 2C (Odontogram & Periodontal Charting).
// Invoked only against the isolated local synthetic PostgreSQL cluster.
import assert from 'node:assert/strict';
import { expect } from '@playwright/test';

export async function verifyOdontogramTask2C({ page, db, token, apiBase, appBase }) {
  const url = new URL(process.env.BATCH1_DATABASE_URL || '');
  if (
    url.hostname !== '127.0.0.1' ||
    url.port !== '55440' ||
    url.username !== 'batch_security' ||
    url.searchParams.get('schema') !== 'batch1_security'
  ) {
    throw new Error('Task 2C verification requires the isolated synthetic test database.');
  }

  const headers = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };

  // Create dedicated synthetic patient for Task 2C
  const patResp = await page.request.post(`${apiBase}/patients`, {
    headers,
    data: {
      firstName: 'Task2C',
      lastName: 'OdontoPatient',
      dateOfBirth: '1991-09-14',
      mobile: '0007776665',
    },
  });
  assert.equal(patResp.status(), 201, `Create Task 2C patient failed: ${await patResp.text()}`);
  const testPatient = await patResp.json();

  // Navigate to Patient Profile -> Odontogram tab
  await page.goto(`${appBase}/patients/${testPatient.id}?tab=odontogram`, {
    waitUntil: 'domcontentloaded',
  });
  await expect(page.getByTestId('odontogram-workspace')).toBeVisible({ timeout: 20000 });

  // =========================================================================
  // SCENARIOS 1, 2 & 3: Add Caries & Restoration to specific teeth & surfaces, then F5 reload
  // =========================================================================
  // Scenario 1: Add Caries to Tooth #16 surface 'O'
  await page.getByTestId('odo-tooth-16').click();
  await page.getByTestId('odo-surface-btn-O').click();
  await page.getByTestId('odo-condition-select').selectOption('CARIES');
  await page.getByPlaceholder(/Clinical diagnosis notes/i).fill('Task2C Caries #16 Occlusal');

  const cond1Wait = page.waitForResponse(
    (res) =>
      res.url().includes(`/patients/${testPatient.id}/odontogram/conditions`) &&
      res.request().method() === 'POST',
  );
  await page.getByTestId('odo-save-condition-btn').click();
  const cond1Res = await cond1Wait;
  assert.equal(cond1Res.status(), 201);
  const cariesCond = await cond1Res.json();
  assert.equal(cariesCond.toothNumber, 16);
  assert.deepEqual(cariesCond.surfaces, ['O']);

  // Scenario 2: Add Filling / Restoration to Tooth #26 surface 'M'
  await page.getByTestId('odo-tooth-26').click();
  await page.getByTestId('odo-surface-btn-M').click();
  await page.getByTestId('odo-condition-select').selectOption('FILLING');
  await page.getByPlaceholder(/Clinical diagnosis notes/i).fill('Task2C Restoration #26 Mesial');

  const cond2Wait = page.waitForResponse(
    (res) =>
      res.url().includes(`/patients/${testPatient.id}/odontogram/conditions`) &&
      res.request().method() === 'POST',
  );
  await page.getByTestId('odo-save-condition-btn').click();
  const cond2Res = await cond2Wait;
  assert.equal(cond2Res.status(), 201);
  const fillingCond = await cond2Res.json();
  assert.equal(fillingCond.toothNumber, 26);
  assert.deepEqual(fillingCond.surfaces, ['M']);

  // Scenario 3: F5 reload and confirm both conditions appear on exact teeth & surfaces
  const reloadChart1Wait = page.waitForResponse(
    (res) => res.url().includes(`/patients/${testPatient.id}/odontogram`) && res.request().method() === 'GET',
  );
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.getByTestId('odontogram-workspace')).toBeVisible({ timeout: 20000 });
  await reloadChart1Wait;

  await page.getByTestId('odo-tooth-16').click();
  const cariesCard = page.getByTestId(`odo-condition-card-${cariesCond.id}`);
  await expect(cariesCard).toContainText('Caries');
  await expect(cariesCard).toContainText('Surfaces: O');
  await expect(cariesCard).toContainText('Task2C Caries #16 Occlusal');

  // Update existing condition on Tooth #16 via inline Edit & verify persistence after F5
  await page.getByTestId(`odo-edit-condition-${cariesCond.id}`).click();
  await cariesCard.getByPlaceholder('Update clinical notes...').fill('Task2C Caries #16 Verified');
  const editCondWait = page.waitForResponse(
    (res) =>
      res.url().includes(`/patients/${testPatient.id}/odontogram/conditions/${cariesCond.id}`) &&
      res.request().method() === 'PATCH',
  );
  await page.getByTestId(`odo-save-edit-condition-${cariesCond.id}`).click();
  assert.equal((await editCondWait).status(), 200);

  await page.getByTestId('odo-tooth-26').click();
  const fillingCard = page.getByTestId(`odo-condition-card-${fillingCond.id}`);
  await expect(fillingCard).toContainText('Filling / Restoration');
  await expect(fillingCard).toContainText('Surfaces: M');

  // =========================================================================
  // SCENARIOS 4 & 5: Valid periodontal pocket depths & gingival margins + F5 reload
  // =========================================================================
  await page.getByTestId('odo-tab-periodontal').click();
  await expect(page.getByTestId('odo-periodontal-view')).toBeVisible();

  await page.getByTestId('perio-tooth-select').selectOption('36');
  await page.getByTestId('perio-pd-mb').fill('4');
  await page.getByTestId('perio-pd-b').fill('3');
  await page.getByTestId('perio-pd-db').fill('5');
  await page.getByTestId('perio-pd-ml').fill('3');
  await page.getByTestId('perio-pd-l').fill('2');
  await page.getByTestId('perio-pd-dl').fill('4');
  await page.getByTestId('perio-gm-mb').fill('0');
  await page.getByTestId('perio-gm-b').fill('-1');
  await page.getByTestId('perio-gm-db').fill('1');
  await page.getByTestId('perio-gm-ml').fill('0');
  await page.getByTestId('perio-gm-l').fill('0');
  await page.getByTestId('perio-gm-dl').fill('-1');
  await page.getByTestId('perio-mobility').fill('1');
  await page.getByTestId('perio-furcation').fill('1');
  await page.getByTestId('perio-bop').check();
  await page.getByTestId('perio-notes').fill('Baseline 6-site probing #36');

  const perioSaveWait = page.waitForResponse(
    (res) =>
      res.url().includes(`/patients/${testPatient.id}/odontogram/periodontal`) &&
      res.request().method() === 'POST',
  );
  await page.getByTestId('perio-save-btn').click();
  assert.equal((await perioSaveWait).status(), 201);
  await expect(page.getByTestId('perio-entry-row-36')).toContainText('4/3/5 · 3/2/4 mm');
  await expect(page.getByTestId('perio-entry-row-36')).toContainText('0/-1/1 · 0/0/-1 mm');

  // F5 Reload -> confirm periodontal measurements persist accurately
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.getByTestId('odontogram-workspace')).toBeVisible({ timeout: 20000 });
  await page.getByTestId('odo-tab-periodontal').click();
  await expect(page.getByTestId('perio-entry-row-36')).toContainText('4/3/5 · 3/2/4 mm');
  await expect(page.getByTestId('perio-entry-row-36')).toContainText('0/-1/1 · 0/0/-1 mm');

  // =========================================================================
  // SCENARIO 6: Invalid periodontal inputs (UI validation + Direct API 400 + No corruption)
  // =========================================================================
  const invalidUiCases = [
    ['perio-pd-mb', '-2'],
    ['perio-pd-mb', 'abc'],
    ['perio-pd-mb', '25'],
    ['perio-pd-mb', '3..4'],
    ['perio-pd-mb', ''],
    ['perio-gm-mb', '-20'],
    ['perio-gm-mb', '18'],
    ['perio-mobility', '5'],
  ];
  for (const [fieldId, badVal] of invalidUiCases) {
    await page.getByTestId('perio-pd-mb').fill('4');
    await page.getByTestId('perio-gm-mb').fill('0');
    await page.getByTestId('perio-mobility').fill('1');
    await page.getByTestId(fieldId).fill(badVal);
    await page.getByTestId('perio-save-btn').click();
    await expect(page.getByTestId('perio-validation-error')).toBeVisible();
  }

  // Direct backend API validation checks -> ALL must return HTTP 400
  for (const badBody of [
    { toothNumber: 36, pocketDepths: { mb: -1, b: 2, db: 2, ml: 2, l: 2, dl: 2 } },
    { toothNumber: 36, pocketDepths: { mb: 'abc', b: 2, db: 2, ml: 2, l: 2, dl: 2 } },
    { toothNumber: 36, pocketDepths: { mb: 25, b: 2, db: 2, ml: 2, l: 2, dl: 2 } },
    { toothNumber: 36, pocketDepths: { mb: 3, b: 2, db: 2, ml: 2, l: 2, dl: 2 }, gingivalMargins: { mb: -20 } },
    { toothNumber: 36, pocketDepths: { mb: 3 }, gingivalMargins: { mb: 'text' } },
    { toothNumber: 36, pocketDepths: {} },
    { toothNumber: 36 },
    { toothNumber: -36, pocketDepths: { mb: 3 } },
    { toothNumber: 99, pocketDepths: { mb: 3 } },
    { toothNumber: 36, pocketDepths: { mb: 3 }, mobility: 4 },
  ]) {
    const res = await page.request.post(`${apiBase}/patients/${testPatient.id}/odontogram/periodontal`, {
      headers,
      data: badBody,
    });
    assert.equal(res.status(), 400, `Expected 400 for invalid perio body ${JSON.stringify(badBody)}, got ${res.status()}`);
  }

  // Confirm DB only contains the single valid periodontal row
  const dbPerioRows = await db.periodontalEntry.findMany({ where: { patientId: testPatient.id } });
  assert.equal(dbPerioRows.length, 1);

  // =========================================================================
  // SCENARIO 7: Completed condition deduplication across UI & API + F5 reload
  // =========================================================================
  await page.getByRole('tab', { name: 'Odontogram', exact: true }).click();
  await page.getByTestId('odo-tooth-26').click();

  // Complete existing Filling on #26 ['M'] via UI "Mark Completed"
  const markDoneWait = page.waitForResponse(
    (res) =>
      res.url().includes(`/patients/${testPatient.id}/odontogram/conditions/${fillingCond.id}`) &&
      res.request().method() === 'PATCH',
  );
  await page.getByTestId(`odo-complete-condition-${fillingCond.id}`).click();
  assert.equal((await markDoneWait).status(), 200);

  // Submit COMPLETED Filling on #26 ['M'] again via UI -> backend reuses existing completed row!
  await page.getByTestId('odo-surface-btn-M').click();
  await page.getByTestId('odo-condition-select').selectOption('FILLING');
  await page.getByTestId('odo-detail-panel').getByRole('button', { name: 'Completed', exact: true }).click();
  await page.getByPlaceholder(/Clinical diagnosis notes/i).fill('Repeated completion same surface M');

  const repeatWait = page.waitForResponse(
    (res) =>
      res.url().includes(`/patients/${testPatient.id}/odontogram/conditions`) &&
      res.request().method() === 'POST',
  );
  await page.getByTestId('odo-save-condition-btn').click();
  const repeatRes = await repeatWait;
  assert.equal(repeatRes.status(), 201);
  const repeatedJson = await repeatRes.json();
  assert.equal(repeatedJson.id, fillingCond.id);

  // Also add COMPLETED Filling on a DIFFERENT surface ['D'] of tooth #26 -> preserved distinctly
  await page.getByTestId('odo-surface-btn-D').click();
  await page.getByTestId('odo-condition-select').selectOption('FILLING');
  await page.getByTestId('odo-detail-panel').getByRole('button', { name: 'Completed', exact: true }).click();
  await page.getByPlaceholder(/Clinical diagnosis notes/i).fill('Separate distal restoration #26');
  const distalWait = page.waitForResponse(
    (res) =>
      res.url().includes(`/patients/${testPatient.id}/odontogram/conditions`) &&
      res.request().method() === 'POST',
  );
  await page.getByTestId('odo-save-condition-btn').click();
  const distalRes = await distalWait;
  assert.equal(distalRes.status(), 201);
  const distalJson = await distalRes.json();
  assert.notEqual(distalJson.id, fillingCond.id);

  // Reload F5 and verify NO duplicate completed conditions in UI or Postgres
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.getByTestId('odontogram-workspace')).toBeVisible({ timeout: 20000 });
  await page.getByTestId('odo-tooth-26').click();
  await expect(page.getByTestId(`odo-condition-card-${fillingCond.id}`)).toBeVisible();
  await expect(page.getByTestId(`odo-condition-card-${distalJson.id}`)).toBeVisible();

  const dbCompleted26M = await db.odontogramCondition.findMany({
    where: {
      patientId: testPatient.id,
      toothNumber: 26,
      conditionCode: 'FILLING',
      clinicalState: 'COMPLETED',
      status: 'ACTIVE',
      surfaceKey: 'M',
    },
  });
  assert.equal(dbCompleted26M.length, 1);

  const dbCompleted26All = await db.odontogramCondition.findMany({
    where: {
      patientId: testPatient.id,
      toothNumber: 26,
      conditionCode: 'FILLING',
      clinicalState: 'COMPLETED',
      status: 'ACTIVE',
    },
  });
  assert.equal(dbCompleted26All.length, 2); // M and D preserved distinctly

  const dbTooth16Check = await db.odontogramCondition.findUniqueOrThrow({ where: { id: cariesCond.id } });
  assert.equal(dbTooth16Check.toothNumber, 16);
  assert.deepEqual(dbTooth16Check.surfaces, ['O']);
  assert.equal(dbTooth16Check.notes, 'Task2C Caries #16 Verified');

  return {
    passed: true,
    patientId: testPatient.id,
    cariesConditionId: cariesCond.id,
    fillingConditionId: fillingCond.id,
    distalConditionId: distalJson.id,
    periodontalRowCount: dbPerioRows.length,
  };
}
