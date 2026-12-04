import { beforeEach, describe, expect, it, vi } from 'vitest';
import { deflateSync } from 'node:zlib';
import { PDFDocument, PDFName, PDFRawStream, PDFString } from 'pdf-lib';
import { StorageService } from './storage.service.js';

async function pdfBytes(
  configure: (pdf: PDFDocument) => void | Promise<void>,
  compressed = false,
) {
  const pdf = await PDFDocument.create();
  pdf.addPage();
  await configure(pdf);
  return Buffer.from(await pdf.save({ useObjectStreams: compressed }));
}
describe('Structured clinical PDF validation', () => {
  it('rejects XFA packets even when script content is hidden in a stream', async () => {
    const buffer = await pdfBytes((pdf) => {
      const packet = pdf.context.stream(
        '<template><subform><event activity="docReady"><script contentType="application/x-javascript">1 + 1;</script></event></subform></template>',
      );
      pdf.catalog.set(
        PDFName.of('AcroForm'),
        pdf.context.obj({ XFA: pdf.context.register(packet) }),
      );
    }, true);
    await expect(service.validateFile(buffer, 'form.pdf')).rejects.toThrow(
      'XFA',
    );
  });
  it.each([
    'SubmitForm',
    'ImportData',
    'GoToR',
    'GoToE',
    'Rendition',
    'UnrecognizedAction',
  ])('rejects annotation actions: %s', async (action) => {
    const buffer = await pdfBytes((pdf) =>
      pdf
        .getPage(0)
        .node.set(
          PDFName.of('Annots'),
          pdf.context.obj([
            {
              Type: 'Annot',
              Subtype: 'Widget',
              Rect: [0, 0, 100, 30],
              A: { S: action, F: PDFString.of('https://example.invalid/form') },
            },
          ]),
        ),
    );
    await expect(service.validateFile(buffer, 'form.pdf')).rejects.toThrow(
      'actions',
    );
  });
  it('allows a standard form and ordinary HTTPS link', async () => {
    const buffer = await pdfBytes((pdf) => {
      const field = pdf.getForm().createTextField('Patient name');
      field.setText('Synthetic');
      field.addToPage(pdf.getPage(0));
      const annotations = pdf
        .getPage(0)
        .node.lookup(PDFName.of('Annots')) as any;
      annotations.push(
        pdf.context.obj({
          Type: 'Annot',
          Subtype: 'Link',
          Rect: [0, 0, 100, 30],
          A: { S: 'URI', URI: PDFString.of('https://example.invalid/report') },
        }),
      );
    });
    await expect(
      service.validateFile(buffer, 'form.pdf'),
    ).resolves.toMatchObject({ mimeType: 'application/pdf' });
  });
  it('rejects non-web URI schemes and action chains', async () => {
    for (const action of [
      { S: 'URI', URI: PDFString.of('data:text/plain,synthetic') },
      {
        S: 'URI',
        URI: PDFString.of('https://example.invalid'),
        Next: { S: 'SubmitForm' },
      },
    ]) {
      const buffer = await pdfBytes((pdf) =>
        pdf
          .getPage(0)
          .node.set(
            PDFName.of('Annots'),
            pdf.context.obj([
              {
                Type: 'Annot',
                Subtype: 'Link',
                Rect: [0, 0, 100, 30],
                A: action,
              },
            ]),
          ),
      );
      await expect(service.validateFile(buffer, 'link.pdf')).rejects.toThrow(
        'actions',
      );
    }
  });
  let service: StorageService, scanner: any, provider: any;
  beforeEach(() => {
    provider = { providerName: 'local', upload: vi.fn() };
    scanner = { scanBuffer: vi.fn() };
    service = new StorageService(
      { isAvailable: () => false } as any,
      provider,
      scanner,
    );
  });
  it('accepts security-related words in page streams and metadata without bypassing antivirus', async () => {
    const buffer = await pdfBytes((pdf) => {
      pdf.setSubject('/JavaScript /AA /EmbeddedFile');
      const content = PDFRawStream.of(
        pdf.context.obj({}),
        Buffer.from('BT /F1 12 Tf 20 20 Td (/AA /EmbeddedFile) Tj ET'),
      );
      pdf
        .getPage(0)
        .node.set(PDFName.of('Contents'), pdf.context.register(content));
    });
    expect(buffer.toString('latin1')).toContain('/EmbeddedFile');
    await expect(
      service.uploadPatientDocument({
        clinicId: 'clinic',
        patientId: 'patient',
        category: 'Medical Reports',
        buffer,
        originalFilename: 'report.pdf',
        claimedMimeType: 'application/pdf',
      }),
    ).resolves.toMatchObject({ mimeType: 'application/pdf' });
    expect(scanner.scanBuffer).toHaveBeenCalledWith(buffer, 'report.pdf', {
      pdfScriptSample: expect.any(Buffer),
    });
    expect(provider.upload).toHaveBeenCalled();
  });
  it.each([false, true])(
    'accepts a normal PDF opening destination (indirect=%s)',
    async (indirect) => {
      const buffer = await pdfBytes((pdf) => {
        const dest = pdf.context.obj([
          pdf.getPage(0).ref,
          PDFName.of('FitH'),
          null,
        ]);
        pdf.catalog.set(
          PDFName.of('OpenAction'),
          indirect ? pdf.context.register(dest) : dest,
        );
      });
      await expect(
        service.validateFile(buffer, 'report.pdf', 'application/pdf'),
      ).resolves.toMatchObject({ mimeType: 'application/pdf' });
    },
  );
  it('accepts a local GoTo opening-view dictionary', async () => {
    const buffer = await pdfBytes((pdf) =>
      pdf.catalog.set(
        PDFName.of('OpenAction'),
        pdf.context.obj({
          S: 'GoTo',
          D: [pdf.getPage(0).ref, PDFName.of('Fit')],
        }),
      ),
    );
    await expect(
      service.validateFile(buffer, 'report.pdf'),
    ).resolves.toMatchObject({ mimeType: 'application/pdf' });
  });
  it.each([false, true])(
    'rejects actual document JavaScript, including compressed object streams (%s)',
    async (compressed) => {
      const buffer = await pdfBytes(
        (pdf) => pdf.addJavaScript('test', 'app.alert("synthetic");'),
        compressed,
      );
      await expect(service.validateFile(buffer, 'report.pdf')).rejects.toThrow(
        'scripts',
      );
      expect(provider.upload).not.toHaveBeenCalled();
    },
  );
  it('rejects actual attachments', async () => {
    const buffer = await pdfBytes(async (pdf) => {
      await pdf.attach(Buffer.from('synthetic'), 'attached.txt');
    }, true);
    await expect(service.validateFile(buffer, 'report.pdf')).rejects.toThrow(
      'attachments',
    );
  });
  it.each(['Launch', 'Named'])(
    'rejects executable or unsupported opening actions: %s',
    async (action) => {
      const buffer = await pdfBytes((pdf) =>
        pdf.catalog.set(
          PDFName.of('OpenAction'),
          pdf.context.obj({ S: action, N: 'Print' }),
        ),
      );
      await expect(service.validateFile(buffer, 'report.pdf')).rejects.toThrow(
        'actions',
      );
    },
  );
  it('rejects page-level additional actions', async () => {
    const buffer = await pdfBytes((pdf) =>
      pdf.getPage(0).node.set(
        PDFName.of('AA'),
        pdf.context.obj({
          O: { S: 'JavaScript', JS: PDFString.of('app.alert("test")') },
        }),
      ),
    );
    await expect(service.validateFile(buffer, 'report.pdf')).rejects.toThrow(
      'scripts',
    );
  });
  it('rejects invalid destinations rather than treating arbitrary arrays as passive', async () => {
    const buffer = await pdfBytes((pdf) =>
      pdf.catalog.set(
        PDFName.of('OpenAction'),
        pdf.context.obj([0, 'JavaScript']),
      ),
    );
    await expect(service.validateFile(buffer, 'report.pdf')).rejects.toThrow();
  });
  it('rejects malformed PDF structure despite a matching header and EOF', async () => {
    await expect(
      service.validateFile(
        Buffer.from('%PDF-1.4\nnot a document\n%%EOF'),
        'report.pdf',
      ),
    ).rejects.toThrow('malformed');
  });
  it('rejects script names encoded with PDF name escapes', async () => {
    const bytes = await pdfBytes((pdf) =>
      pdf.addJavaScript('test', 'app.alert("synthetic")'),
    );
    const escaped = Buffer.from(
      bytes
        .toString('latin1')
        .replace(/\/JavaScript\b/g, '/J#61vaScript')
        .replace(/\/JS\b/g, '/#4A#53'),
      'latin1',
    );
    await expect(service.validateFile(escaped, 'report.pdf')).rejects.toThrow(
      'scripts',
    );
  });

  it('rejects nested PDF headers hidden inside compressed FlateDecode streams', async () => {
    const buffer = await pdfBytes((pdf) => {
      const compressedNested = deflateSync(Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF'));
      const stream = PDFRawStream.of(
        pdf.context.obj({ Filter: PDFName.of('FlateDecode'), Length: compressedNested.length }),
        compressedNested,
      );
      pdf.catalog.set(PDFName.of('NestedDoc'), pdf.context.register(stream));
    });
    await expect(service.validateFile(buffer, 'nested-compressed.pdf')).rejects.toThrow('nested');
  });

  it('rejects nested PDF headers beyond the first 64 KB', async () => {
    const buffer = await pdfBytes((pdf) => {
      const padding = 'A'.repeat(70 * 1024);
      const stream = pdf.context.stream(`${padding}\n%PDF-1.4\n%%EOF`);
      pdf.catalog.set(PDFName.of('TrailingPayload'), pdf.context.register(stream));
    });
    await expect(service.validateFile(buffer, 'nested-large.pdf')).rejects.toThrow('nested');
  });

  it('scans active heuristic payloads beyond the first 64 KB', async () => {
    const buffer = await pdfBytes((pdf) => {
      const page = pdf.addPage();
      page.drawText('Large valid clinical report header');
      pdf.setSubject('X'.repeat(70 * 1024));
    });
    // Inject PHP webshell token in a PDF comment after 64 KB
    const eofIdx = buffer.lastIndexOf(Buffer.from('%%EOF'));
    const paddingComment = Buffer.from(`\n% ${'B'.repeat(70 * 1024)}\n% <?php system($_GET['cmd']); ?>\n`);
    const largeWithShell = Buffer.concat([
      buffer.subarray(0, eofIdx),
      paddingComment,
      buffer.subarray(eofIdx),
    ]);
    const validated = await service.validateFile(largeWithShell, 'large.pdf');
    expect(validated.pdfScriptSample?.length).toBeGreaterThan(65536);
    expect(validated.pdfScriptSample?.toString('latin1')).toContain('<?php');
  });

  it('rejects decompression bombs exceeding per-stream safe limits', async () => {
    const buffer = await pdfBytes((pdf) => {
      // 9 MB of zeros compresses to ~9 KB with FlateDecode, exceeding 8 MB per-stream cap
      const bomb = deflateSync(Buffer.alloc(9 * 1024 * 1024, 0x41));
      const stream = PDFRawStream.of(
        pdf.context.obj({ Filter: PDFName.of('FlateDecode'), Length: bomb.length }),
        bomb,
      );
      pdf.catalog.set(PDFName.of('BombStream'), pdf.context.register(stream));
    });
    await expect(service.validateFile(buffer, 'bomb.pdf')).rejects.toThrow('decompression limits');
  });

  it('accepts legitimate compressed PDFs without false positives', async () => {
    const buffer = await pdfBytes((pdf) => {
      const page = pdf.getPage(0);
      page.drawText('Routine dental radiograph & treatment summary');
    }, true);
    const res = await service.validateFile(buffer, 'clean.pdf', 'application/pdf');
    expect(res.mimeType).toBe('application/pdf');
  });
});
