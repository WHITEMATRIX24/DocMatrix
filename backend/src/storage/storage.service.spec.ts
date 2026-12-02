import { createTestPdf } from '../../test/fixtures/pdf.js';
import { PDFDocument, PDFName } from 'pdf-lib';
import { deflateSync } from 'node:zlib';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { StorageService, MAX_FILE_SIZE_BYTES } from './storage.service.js';
import { S3StorageProvider } from './s3-storage.provider.js';
import { LocalStorageProvider } from './local-storage.provider.js';
import { BadRequestException } from '@nestjs/common';

describe('StorageService', () => {
  let storageService: StorageService;
  let mockS3Provider: any;
  let mockLocalProvider: any;

  beforeEach(() => {
    mockS3Provider = {
      providerName: 's3',
      isAvailable: vi.fn().mockReturnValue(true),
      upload: vi.fn().mockResolvedValue({
        key: 'clinics/c1/patients/p1/radiology/123-uuid-scan.dcm',
        size: 1024,
        eTag: '"mock-etag"',
        provider: 's3',
      }),
      getBuffer: vi.fn().mockResolvedValue({
        buffer: Buffer.from('mock-bytes'),
        mimeType: 'application/dicom',
        contentLength: 10,
      }),
      delete: vi.fn().mockResolvedValue(undefined),
      getSignedDownloadUrl: vi
        .fn()
        .mockResolvedValue('https://mock-s3.com/signed-url?token=xyz'),
    };

    mockLocalProvider = {
      providerName: 'local',
      isAvailable: vi.fn().mockReturnValue(true),
      upload: vi.fn().mockResolvedValue({
        key: 'clinics/c1/patients/p1/radiology/123-uuid-scan.dcm',
        size: 1024,
        provider: 'local',
      }),
      getBuffer: vi.fn().mockResolvedValue({
        buffer: Buffer.from('mock-local-bytes'),
        mimeType: 'application/octet-stream',
        contentLength: 16,
      }),
      delete: vi.fn().mockResolvedValue(undefined),
      getSignedDownloadUrl: vi.fn().mockResolvedValue(null),
    };

    storageService = new StorageService(mockS3Provider, mockLocalProvider);
  });

  describe('File Validation & Magic Bytes', () => {
    it('validates authentic PDF files using magic bytes (%PDF-)', async () => {
      const pdfBuffer = await createTestPdf();
      const res = await storageService.validateFile(
        pdfBuffer,
        'xray_report.pdf',
      );
      expect(res.mimeType).toBe('application/pdf');
      expect(res.extension).toBe('.pdf');
    });

    it('validates authentic PNG files using magic bytes', async () => {
      const pngBuffer = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jXioAAAAASUVORK5CYII=',
        'base64',
      );
      const res = await storageService.validateFile(
        pngBuffer,
        'intraoral_photo.png',
      );
      expect(res.mimeType).toBe('image/png');
      expect(res.extension).toBe('.png');
    });

    it('validates authentic JPEG files using magic bytes', async () => {
      const jpegBuffer = Buffer.from([
        0xff, 0xd8, 0xff, 0xe0, 0, 6, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9,
      ]);
      const res = await storageService.validateFile(jpegBuffer, 'smile.jpg');
      expect(res.mimeType).toBe('image/jpeg');
      expect(res.extension).toBe('.jpg');
    });

    it('validates authentic DICOM files with 128-byte preamble + DICM', async () => {
      const dicomBuffer = Buffer.alloc(140);
      dicomBuffer.write('DICM', 128, 'ascii');
      const res = await storageService.validateFile(
        dicomBuffer,
        'cbct_scan.dcm',
      );
      expect(res.mimeType).toBe('application/dicom');
      expect(res.extension).toBe('.dcm');
    });

    it('rejects disallowed executable extensions (.exe, .sh, .bat, .vbs)', async () => {
      const exeBuffer = Buffer.from('malicious payload');
      await expect(
        storageService.validateFile(exeBuffer, 'trojan.exe'),
      ).rejects.toThrow(BadRequestException);
      await expect(
        storageService.validateFile(exeBuffer, 'script.sh'),
      ).rejects.toThrow(BadRequestException);
      await expect(
        storageService.validateFile(exeBuffer, 'exploit.bat'),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects empty files', async () => {
      const emptyBuffer = Buffer.alloc(0);
      await expect(
        storageService.validateFile(emptyBuffer, 'empty.pdf'),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects oversized files exceeding 25 MB', async () => {
      const oversizedBuffer = Buffer.alloc(MAX_FILE_SIZE_BYTES + 1024);
      await expect(
        storageService.validateFile(oversizedBuffer, 'huge_volume.dcm'),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('Key Generation & Security', () => {
    it('generates randomized, collision-resistant keys scoped to clinic and patient', () => {
      const key1 = storageService.generateObjectKey(
        'clinic-123',
        'pat-456',
        'Radiology',
        'opg.dcm',
      );
      const key2 = storageService.generateObjectKey(
        'clinic-123',
        'pat-456',
        'Radiology',
        'opg.dcm',
      );

      expect(key1).toContain('clinics/clinic-123/patients/pat-456/radiology/');
      expect(key1).not.toBe(key2); // Collision resistant timestamps/UUIDs
    });

    it('sanitizes dangerous filenames preventing path traversal', () => {
      const sanitized = storageService.sanitizeFilename(
        '../../etc/passwd..//xray.dcm',
      );
      expect(sanitized).not.toContain('/');
      expect(sanitized).not.toContain('..');
      expect(sanitized).toContain('xray.dcm');
    });
  });

  describe('Upload & Download Workflows', () => {
    it('uploads valid patient document through active cloud provider and returns metadata', async () => {
      const pdfBuffer = await createTestPdf();
      const result = await storageService.uploadPatientDocument({
        clinicId: 'clinic-A',
        patientId: 'pat-101',
        category: 'Consent',
        buffer: pdfBuffer,
        originalFilename: 'signed_consent.pdf',
        doctorName: 'डॉक्टर',
      });

      expect(mockS3Provider.upload).toHaveBeenCalledTimes(1);
      expect(
        mockS3Provider.upload.mock.calls[0][0].metadata,
      ).not.toHaveProperty('doctorName');
      expect(result.provider).toBe('s3');
      expect(result.mimeType).toBe('application/pdf');
      expect(result.fileKey).toContain(
        'clinics/clinic-A/patients/pat-101/consent/',
      );
    });

    it('generates signed download URL with 15-minute expiration for secure retrieval', async () => {
      const signedUrl = await storageService.getSignedDownloadUrl(
        'test-key.pdf',
        'report.pdf',
        900,
      );
      expect(signedUrl).toBe('https://mock-s3.com/signed-url?token=xyz');
      expect(mockS3Provider.getSignedDownloadUrl).toHaveBeenCalledWith(
        'test-key.pdf',
        'report.pdf',
        900,
      );
    });

    it('falls back to local storage provider when S3 credentials are unavailable', () => {
      mockS3Provider.isAvailable.mockReturnValue(false);
      const fallbackService = new StorageService(
        mockS3Provider,
        mockLocalProvider,
      );

      expect(fallbackService.providerName).toBe('local');
      expect(fallbackService.isCloudStorageEnabled()).toBe(false);
    });

    it('deletes document cleanly from storage provider', async () => {
      await storageService.deleteDocument('clinics/c1/patients/p1/scan.dcm');
      expect(mockS3Provider.delete).toHaveBeenCalledWith(
        'clinics/c1/patients/p1/scan.dcm',
      );
    });

    it('rejects compressed FlateDecode XFA, compressed JS, hex-escaped action names, and embedded filespecs in PDFs', async () => {
      const basePdfBytes = await createTestPdf();

      // 1. Compressed /FlateDecode stream smuggled with XFA XML
      const xfaDoc = await PDFDocument.load(basePdfBytes);
      const compressedXfa = xfaDoc.context.flateStream(
        Buffer.from('<xdp:xdp xmlns:xfa="http://www.xfa.org/schema/xfa-template/3.0/"><template/></xdp:xdp>'),
      );
      const xfaRef = xfaDoc.context.register(compressedXfa);
      xfaDoc.catalog.set(PDFName.of('CustomPayload'), xfaRef);
      const xfaBuf = Buffer.from(await xfaDoc.save({ useObjectStreams: false }));
      await expect(
        storageService.validateFile(xfaBuf, 'xfa-compressed.pdf', 'application/pdf'),
      ).rejects.toThrow(BadRequestException);

      // 2. Compressed /FlateDecode stream containing Acrobat JS API call
      const jsStreamDoc = await PDFDocument.load(basePdfBytes);
      const compressedJs = jsStreamDoc.context.stream(
        deflateSync(Buffer.from('app.alert("xss");')),
        { Filter: PDFName.of('FlateDecode') },
      );
      const jsRef = jsStreamDoc.context.register(compressedJs);
      jsStreamDoc.catalog.set(PDFName.of('PageMeta'), jsRef);
      const jsBuf = Buffer.from(await jsStreamDoc.save({ useObjectStreams: false }));
      await expect(
        storageService.validateFile(jsBuf, 'js-compressed.pdf', 'application/pdf'),
      ).rejects.toThrow(BadRequestException);

      // 3. Embedded Filespec / EF payload
      const efDoc = await PDFDocument.load(basePdfBytes);
      const attachedStream = efDoc.context.flateStream(Buffer.from('payload'));
      const efDict = efDoc.context.obj({
        Type: PDFName.of('Filespec'),
        EF: efDoc.context.obj({ F: efDoc.context.register(attachedStream) }),
      });
      efDoc.catalog.set(PDFName.of('Attachment'), efDoc.context.register(efDict));
      const efBuf = Buffer.from(await efDoc.save({ useObjectStreams: false }));
      await expect(
        storageService.validateFile(efBuf, 'embedded.pdf', 'application/pdf'),
      ).rejects.toThrow(BadRequestException);

      // 4. PDF hex-escaped active name (#58FA -> XFA, #4A#53 -> JS)
      const escapedPdf = Buffer.from(
        basePdfBytes
          .toString('latin1')
          .replace('/Type /Catalog', '/Type /Catalog /#58FA null'),
        'latin1',
      );
      await expect(
        storageService.validateFile(escapedPdf, 'escaped.pdf', 'application/pdf'),
      ).rejects.toThrow(BadRequestException);

      // 5. Valid PDF compressed with ObjectStreams still passes
      const cleanObjStmDoc = await PDFDocument.load(basePdfBytes);
      const cleanBuf = Buffer.from(await cleanObjStmDoc.save({ useObjectStreams: true }));
      const cleanRes = await storageService.validateFile(cleanBuf, 'clean-objstm.pdf', 'application/pdf');
      expect(cleanRes.mimeType).toBe('application/pdf');
    });
  });
});
