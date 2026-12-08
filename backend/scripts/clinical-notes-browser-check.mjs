// Full-stack browser + API + PostgreSQL verification for Task 2A (Clinical Notes).
// Invoked only against the isolated local synthetic PostgreSQL cluster.
import assert from 'node:assert/strict';
import { expect } from '@playwright/test';

export async function verifyClinicalNotesTask2A({ page, db, token, clinicId, apiBase, appBase }) {
  const url = new URL(process.env.BATCH1_DATABASE_URL || '');
  if (
    url.hostname !== '127.0.0.1' ||
    url.port !== '55440' ||
    url.username !== 'batch_security' ||
    url.searchParams.get('schema') !== 'batch1_security'
  ) {
    throw new Error('Task 2A verification requires the isolated synthetic test database.');
  }

  const headers = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };

  // Create dedicated synthetic patient & appointment for Task 2A
  const patientResp = await page.request.post(`${apiBase}/patients`, {
    headers,
    data: {
      firstName: 'Task2A',
      lastName: 'ClinicalPatient',
      dateOfBirth: '1994-04-12',
      mobile: '0009998887',
    },
  });
  assert.equal(patientResp.status(), 201, `Create synthetic patient failed: ${await patientResp.text()}`);
  const testPatient = await patientResp.json();

  const doctorRow = await db.user.findFirstOrThrow({ where: { clinicId, isPrimaryContact: true } });
  const apptResp = await page.request.post(`${apiBase}/appointments`, {
    headers,
    data: {
      patientId: testPatient.id,
      doctorId: doctorRow.id,
      date: '2030-03-15',
      time: '11:00',
      durationMinutes: 30,
      visitType: 'Consultation',
      treatmentType: 'Endodontic Evaluation',
      chair: 'Task2A-Chair',
    },
  });
  assert.equal(apptResp.status(), 201, `Create synthetic appointment failed: ${await apptResp.text()}`);
  const testAppt = await apptResp.json();

  // Scenario 1: Create a clinical note linked to the appointment via Appointment Detail UI
  await page.goto(`${appBase}/appointments/${testAppt.id}`, { waitUntil: 'domcontentloaded' });
  await expect(page.getByText('Task2A ClinicalPatient').first()).toBeVisible({ timeout: 20000 });
  await page.getByRole('button', { name: /Add Clinical Note/i }).click();

  const createDialog = page.getByRole('dialog');
  await expect(createDialog.getByText(/Linked to appointment:/i)).toBeVisible();
  await createDialog
    .getByLabel(/Patient's Primary Concern/i)
    .fill('Task2A Initial Draft Complaint Tooth #36');
  await createDialog.getByLabel(/Primary Diagnosis/i).fill('Task2A Reversible Pulpitis');

  const createApiWait = page.waitForResponse(
    (res) => res.url().endsWith('/clinical-notes') && res.request().method() === 'POST',
  );
  await createDialog.getByRole('button', { name: /Save as Draft/i }).click();
  const createHttpRes = await createApiWait;
  assert.equal(createHttpRes.status(), 201);
  const createdNote = await createHttpRes.json();
  assert.equal(createdNote.appointmentId, testAppt.id);
  assert.equal(createdNote.patientId, testPatient.id);

  // Auto-opened details dialog immediately shows stored appointment link (Scenario 1)
  const afterSaveDialog = page.getByRole('dialog');
  await expect(afterSaveDialog.getByText(/Linked Appointment:/i)).toBeVisible({ timeout: 15000 });
  await afterSaveDialog.getByRole('button', { name: 'Close', exact: true }).click();

  // Scenario 2: Full page refresh (F5 / browser reload) and confirm the appointment link persists from PostgreSQL
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.getByText('Task2A Initial Draft Complaint Tooth #36')).toBeVisible({ timeout: 20000 });
  await page.getByRole('button', { name: /^View$/i }).first().click();
  const afterReloadDialog = page.getByRole('dialog');
  await expect(afterReloadDialog.getByText(/Linked Appointment:/i)).toBeVisible();
  await expect(afterReloadDialog.getByText(/Draft Note/i)).toBeVisible();
  await afterReloadDialog.getByRole('button', { name: 'Close', exact: true }).click();

  // Scenario 3: Edit and save draft note while preserving appointmentId & patientId
  await page.goto(`${appBase}/clinical/notes/${createdNote.id}/edit`, { waitUntil: 'domcontentloaded' });
  const editWorkspace = page.getByTestId('record-consultation-page');
  await expect(editWorkspace.getByLabel(/Patient's Primary Concern/i)).toHaveValue(
    'Task2A Initial Draft Complaint Tooth #36',
    { timeout: 15000 },
  );
  await editWorkspace
    .getByLabel(/Patient's Primary Concern/i)
    .fill('Task2A Edited Draft Complaint Tooth #36');

  const patchWait = page.waitForResponse(
    (res) =>
      res.url().includes(`/clinical-notes/${createdNote.id}`) && res.request().method() === 'PATCH',
  );
  await editWorkspace.getByRole('button', { name: /Save as Draft/i }).click();
  const patchRes = await patchWait;
  assert.equal(patchRes.status(), 200);
  const patchedNote = await patchRes.json();
  assert.equal(patchedNote.appointmentId, testAppt.id);
  assert.equal(patchedNote.patientId, testPatient.id);

  // Scenario 4: Refresh again (F5 / browser reload) and confirm updated draft and appointment link remain intact
  await page.goto(`${appBase}/appointments/${testAppt.id}`, { waitUntil: 'domcontentloaded' });
  await expect(page.getByText('Task2A Edited Draft Complaint Tooth #36')).toBeVisible({ timeout: 20000 });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.getByText('Task2A Edited Draft Complaint Tooth #36')).toBeVisible({ timeout: 20000 });

  const dbDraftCheck = await db.clinicalNote.findUniqueOrThrow({ where: { id: createdNote.id } });
  assert.equal(dbDraftCheck.chiefComplaint, 'Task2A Edited Draft Complaint Tooth #36');
  assert.equal(dbDraftCheck.appointmentId, testAppt.id);
  assert.equal(dbDraftCheck.patientId, testPatient.id);
  assert.equal(dbDraftCheck.status, 'DRAFT');

  // Scenario 5: Finalize the note through UI
  await page.getByRole('button', { name: /^View$/i }).first().click();
  const detailsBeforeFinalize = page.getByRole('dialog');
  const finalizeWait = page.waitForResponse(
    (res) =>
      res.url().includes(`/clinical-notes/${createdNote.id}/finalize`) &&
      res.request().method() === 'POST',
  );
  await detailsBeforeFinalize.getByRole('button', { name: /Finalize Note/i }).click();
  const finalizeRes = await finalizeWait;
  assert.equal(finalizeRes.status(), 201);
  await expect(detailsBeforeFinalize.getByText(/Finalized & Signed by/i)).toBeVisible();
  await expect(detailsBeforeFinalize.getByRole('button', { name: /Edit Draft/i })).not.toBeVisible();
  await detailsBeforeFinalize.getByRole('button', { name: 'Close', exact: true }).click();

  // Scenario 6: Attempt to edit finalized note directly via UI route and verify editing is blocked
  await page.goto(`${appBase}/clinical/notes/${createdNote.id}/edit`, { waitUntil: 'domcontentloaded' });
  const lockedBanner = page.getByTestId('finalized-note-locked-banner');
  await expect(lockedBanner).toBeVisible({ timeout: 15000 });
  await expect(page.getByLabel(/Patient's Primary Concern/i)).toBeDisabled();
  await expect(page.getByRole('button', { name: /Save as Draft/i })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Finalize Note/i })).toHaveCount(0);

  // Scenario 7: Direct API PATCH on finalized note must be rejected by backend (403)
  const directPatch = await page.request.patch(`${apiBase}/clinical-notes/${createdNote.id}`, {
    headers,
    data: { chiefComplaint: 'Tampered via direct API' },
  });
  assert.equal(directPatch.status(), 403, 'Expected 403 rejecting direct edit of finalized note.');
  const dbAfterTamper = await db.clinicalNote.findUniqueOrThrow({ where: { id: createdNote.id } });
  assert.equal(dbAfterTamper.chiefComplaint, 'Task2A Edited Draft Complaint Tooth #36');

  // Scenario 8 & 9: Add addendum via UI -> appears separately with author & timestamp, original note unchanged
  await page.goto(`${appBase}/appointments/${testAppt.id}`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: /^View$/i }).first().click();
  const detailsForAddendum = page.getByRole('dialog');
  await detailsForAddendum
    .getByPlaceholder(/Enter supplementary clinical findings/i)
    .fill('Task2A Addendum: Follow-up PA X-ray confirms intact lamina dura.');

  const addendumWait = page.waitForResponse(
    (res) =>
      res.url().includes(`/clinical-notes/${createdNote.id}/addenda`) &&
      res.request().method() === 'POST',
  );
  await detailsForAddendum.getByRole('button', { name: /Add Addendum/i }).click();
  const addendumRes = await addendumWait;
  assert.equal(addendumRes.status(), 201);
  const createdAddendum = await addendumRes.json();
  assert.equal(createdAddendum.authorName, 'Synthetic Doctor Owner');

  await expect(detailsForAddendum.getByTestId('clinical-note-addendum-0')).toContainText(
    'Synthetic Doctor Owner',
  );
  await expect(detailsForAddendum.getByTestId('clinical-note-addendum-0')).toContainText(
    'Task2A Addendum: Follow-up PA X-ray confirms intact lamina dura.',
  );
  await expect(detailsForAddendum.getByText('Task2A Edited Draft Complaint Tooth #36')).toBeVisible();

  // Refresh (F5 / browser reload) and verify addenda + original finalized content + appointment link persist cleanly
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('button', { name: /^View$/i }).first()).toBeVisible({ timeout: 20000 });
  await page.getByRole('button', { name: /^View$/i }).first().click();
  const detailsAfterReload = page.getByRole('dialog');
  await expect(detailsAfterReload.getByTestId('clinical-note-addendum-0')).toContainText(
    'Synthetic Doctor Owner',
    { timeout: 15000 },
  );
  await expect(detailsAfterReload.getByText('Task2A Edited Draft Complaint Tooth #36')).toBeVisible();
  await expect(detailsAfterReload.getByText(/Linked Appointment:/i)).toBeVisible();
  await detailsAfterReload.getByRole('button', { name: 'Close', exact: true }).click();

  // Scenario 10: Final DB & endpoint relationship assertions
  const dbFinalNote = await db.clinicalNote.findUniqueOrThrow({
    where: { id: createdNote.id },
    include: { addenda: true },
  });
  assert.equal(dbFinalNote.status, 'FINALIZED');
  assert.equal(dbFinalNote.patientId, testPatient.id);
  assert.equal(dbFinalNote.appointmentId, testAppt.id);
  assert.equal(dbFinalNote.chiefComplaint, 'Task2A Edited Draft Complaint Tooth #36');
  assert.equal(dbFinalNote.primaryDiagnosis, 'Task2A Reversible Pulpitis');
  assert.equal(dbFinalNote.addenda.length, 1);
  assert.equal(dbFinalNote.addenda[0].clinicalNoteId, createdNote.id);
  assert.equal(dbFinalNote.addenda[0].authorId, doctorRow.id);

  return {
    passed: true,
    noteId: createdNote.id,
    appointmentId: testAppt.id,
    patientId: testPatient.id,
    addendumId: dbFinalNote.addenda[0].id,
  };
}
