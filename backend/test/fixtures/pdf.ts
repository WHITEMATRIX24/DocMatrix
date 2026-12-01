import { PDFDocument } from 'pdf-lib';
/** Real one-page PDF bytes for storage/HTTP tests; contains no patient data. */
export async function createTestPdf(): Promise<Buffer> {
  const document = await PDFDocument.create();
  document.addPage().drawText('Synthetic clinical document');
  return Buffer.from(await document.save({ useObjectStreams: false }));
}
