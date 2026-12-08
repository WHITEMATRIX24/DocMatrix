import { BadRequestException } from '@nestjs/common';
import {
  decodePDFRawStream,
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFInvalidObject,
  PDFName,
  PDFNull,
  PDFNumber,
  PDFObject,
  PDFRawStream,
  PDFRef,
  PDFStream,
  PDFString,
} from 'pdf-lib';

const MAX_DECODED_STREAM_BYTES = 4 * 1024 * 1024;
const MAX_TOTAL_DECODED_BYTES = 16 * 1024 * 1024;

function decodePdfName(object: PDFName): string {
  return object
    .decodeText()
    .replace(/#([0-9a-fA-F]{2})/g, (_, hex) =>
      String.fromCharCode(parseInt(hex, 16)),
    );
}

/** Inspect parsed PDF objects, never byte patterns in compressed page/font streams. */
export async function assertSafePdf(buffer: Buffer): Promise<Buffer> {
  const blocked = new Set([
    'JavaScript',
    'JS',
    'Launch',
    'AA',
    'EmbeddedFile',
    'EmbeddedFiles',
    'Filespec',
    'EF',
    'RichMedia',
    'RichMediaContent',
    'RichMediaSettings',
    'RichMediaExecute',
    'XFA',
    'SubmitForm',
    'ImportData',
    'ResetForm',
    'GoToR',
    'GoToE',
    'Movie',
    'Sound',
    '3D',
    'Rendition',
  ]);
  const rejectActive = () => {
    throw new BadRequestException(
      'PDFs containing scripts, embedded attachments or executable actions are not supported.',
    );
  };
  try {
    const pdf = await PDFDocument.load(buffer, {
      updateMetadata: false,
      throwOnInvalidObject: true,
    });
    if (pdf.isEncrypted || pdf.context.trailerInfo.Encrypt) {
      throw new Error('Encrypted PDFs are not supported.');
    }
    const pages = new Set(pdf.getPages().map((page) => page.ref.toString()));
    if (!pages.size) throw new Error('PDF has no pages.');
    const name = (object: PDFObject | undefined) =>
      object instanceof PDFName ? decodePdfName(object) : undefined;
    const destination = (value: PDFObject | undefined): boolean => {
      if (!(value instanceof PDFArray) || value.size() < 2) return false;
      const page = value.get(0),
        mode = name(value.get(1));
      if (!(page instanceof PDFRef) || !pages.has(page.toString()) || !mode)
        return false;
      const operands: Record<string, number> = {
        XYZ: 3,
        Fit: 0,
        FitH: 1,
        FitV: 1,
        FitR: 4,
        FitB: 0,
        FitBH: 1,
        FitBV: 1,
      };
      if (!(mode in operands) || value.size() !== operands[mode] + 2)
        return false;
      for (let index = 2; index < value.size(); index++) {
        const item = value.get(index);
        if (
          !(item instanceof PDFNumber) &&
          !(item === PDFNull && mode !== 'FitR')
        )
          return false;
      }
      return true;
    };
    const checkOpeningView = (value: PDFObject) => {
      const resolved = pdf.context.lookup(value);
      if (destination(resolved)) return;
      if (
        resolved instanceof PDFDict &&
        name(resolved.lookup(PDFName.of('S'))) === 'GoTo' &&
        !resolved.has(PDFName.of('Next'))
      ) {
        const target = pdf.context.lookup(resolved.get(PDFName.of('D')));
        if (
          destination(target) ||
          target instanceof PDFName ||
          target instanceof PDFString ||
          target instanceof PDFHexString
        )
          return;
      }
      rejectActive();
    };
    const actionNames = new Set([
      'GoTo',
      'URI',
      'GoToR',
      'GoToE',
      'Launch',
      'Thread',
      'Named',
      'Sound',
      'Movie',
      'Hide',
      'SubmitForm',
      'ResetForm',
      'ImportData',
      'JavaScript',
      'SetOCGState',
      'Rendition',
      'Trans',
      'GoTo3DView',
    ]);
    const checkAction = (value: PDFObject) => {
      const action = pdf.context.lookup(value);
      if (!(action instanceof PDFDict) || action.has(PDFName.of('Next')))
        return rejectActive();
      const type = name(action.lookup(PDFName.of('S')));
      if (type === 'GoTo') return checkOpeningView(action);
      if (type === 'URI') {
        const uri = action.lookup(PDFName.of('URI'));
        if (uri instanceof PDFString || uri instanceof PDFHexString) {
          const address = new URL(uri.decodeText());
          if (['https:', 'http:', 'mailto:'].includes(address.protocol)) return;
        }
      }
      rejectActive();
    };
    // Raw stream contents are byte views into the original Buffer in pdf-lib.
    // Verify those bounds before excluding non-executable data from text heuristics.
    const scriptSample = Buffer.from(buffer.subarray(0, 65536));
    const pending: PDFObject[] = [
      pdf.catalog,
      ...pdf.context.enumerateIndirectObjects().map(([, object]) => object),
    ];
    const visited = new Set<PDFObject>();
    const rawStreamsToInspect: PDFRawStream[] = [];
    while (pending.length) {
      const object = pending.pop()!;
      if (visited.has(object)) continue;
      visited.add(object);
      if (object instanceof PDFInvalidObject)
        throw new Error('Invalid PDF object.');
      if (object instanceof PDFName) {
        const decodedName = decodePdfName(object);
        if (blocked.has(decodedName)) {
          if (decodedName === 'XFA')
            throw new BadRequestException(
              'XFA PDF forms are not supported. Export a standard or flattened PDF and upload again.',
            );
          if (
            ['EmbeddedFile', 'EmbeddedFiles', 'Filespec', 'EF'].includes(
              decodedName,
            )
          ) {
            throw new BadRequestException(
              'PDFs with embedded attachments are not supported. Remove the attachments and upload again.',
            );
          }
          rejectActive();
        }
      }
      if (object instanceof PDFStream) {
        const contents = object.getContents();
        const start = contents.byteOffset - buffer.byteOffset;
        if (
          contents.buffer !== buffer.buffer ||
          start < 0 ||
          start + contents.byteLength > buffer.byteLength
        ) {
          throw new Error('PDF stream source bounds could not be verified.');
        }
        scriptSample.fill(
          32,
          Math.min(start, scriptSample.length),
          Math.min(start + contents.byteLength, scriptSample.length),
        );
        if (object instanceof PDFRawStream) {
          rawStreamsToInspect.push(object);
        }
        pending.push(object.dict);
      }
      if (object instanceof PDFArray)
        for (let index = 0; index < object.size(); index++)
          pending.push(object.get(index));
      if (object instanceof PDFDict) {
        if (
          name(object.get(PDFName.of('Type'))) === 'Action' ||
          actionNames.has(name(object.get(PDFName.of('S'))) || '')
        )
          checkAction(object);
        for (const [key, value] of object.entries()) {
          pending.push(key, value);
          const keyName = decodePdfName(key);
          if (keyName === 'OpenAction') checkOpeningView(value);
          if (keyName === 'A') {
            const action = pdf.context.lookup(value);
            if (action instanceof PDFDict && action.has(PDFName.of('S')))
              checkAction(action);
          }
        }
      }
    }
    let totalDecodedBytes = 0;
    for (const rawStream of rawStreamsToInspect) {
      const subtype = name(rawStream.dict.lookup(PDFName.of('Subtype')));
      if (subtype === 'Image') continue;
      let decodedBytes: Uint8Array;
      try {
        decodedBytes = decodePDFRawStream(rawStream).decode();
      } catch {
        throw new BadRequestException(
          'This PDF contains corrupted or unsupported compressed streams.',
        );
      }
      if (decodedBytes.byteLength > MAX_DECODED_STREAM_BYTES) {
        throw new BadRequestException(
          'PDF compressed stream exceeds maximum safe inspected size.',
        );
      }
      totalDecodedBytes += decodedBytes.byteLength;
      if (totalDecodedBytes > MAX_TOTAL_DECODED_BYTES) {
        throw new BadRequestException(
          'PDF cumulative compressed stream payload exceeds safe inspection limits.',
        );
      }
      const streamText = Buffer.from(decodedBytes).toString('latin1');
      if (/<xdp:xdp\b|xmlns:xfa\b|<xfa:/i.test(streamText)) {
        throw new BadRequestException(
          'XFA PDF forms are not supported. Export a standard or flattened PDF and upload again.',
        );
      }
      if (
        /<(?:script|iframe)\b/i.test(streamText) ||
        /\b(?:app\.alert|app\.launchURL|xfa\.host|this\.exportDataObject|this\.submitForm|this\.importTextData)\s*\(/i.test(
          streamText,
        )
      ) {
        rejectActive();
      }
      const structuralText = streamText.replace(
        /\((?:\\.|[^\\()])*\)/g,
        ' ',
      );
      if (
        /%PDF-\d\.\d/i.test(structuralText) ||
        /\/(?:JavaScript|JS|Launch|EmbeddedFiles?|Filespec|EF|SubmitForm|ImportData|ResetForm|RichMedia|XFA|AA|OpenAction)\b/.test(
          structuralText,
        )
      ) {
        rejectActive();
      }
    }
    // Literal and hexadecimal strings are PDF data, not server-side programs.
    // Comments and bytes outside PDF data remain available to the heuristics.
    for (let index = 0; index < scriptSample.length; index++) {
      if (scriptSample[index] === 37) {
        // Inspect comment bytes, but do not interpret parentheses inside comments.
        while (
          index + 1 < scriptSample.length &&
          ![10, 13].includes(scriptSample[index + 1])
        )
          index++;
      } else if (scriptSample[index] === 40) {
        let depth = 1;
        scriptSample[index] = 32;
        while (++index < scriptSample.length && depth) {
          const byte = scriptSample[index];
          scriptSample[index] = 32;
          if (byte === 92) {
            if (++index < scriptSample.length) scriptSample[index] = 32;
          } else if (byte === 40) depth++;
          else if (byte === 41) depth--;
        }
        index--;
      } else if (
        scriptSample[index] === 60 &&
        scriptSample[index + 1] !== 60 &&
        scriptSample[index - 1] !== 60
      ) {
        let end = index + 1;
        while (
          end < scriptSample.length &&
          /[0-9a-f\s]/i.test(String.fromCharCode(scriptSample[end]))
        )
          end++;
        if (scriptSample[end] === 62) {
          scriptSample.fill(32, index, end + 1);
          index = end;
        }
      }
    }
    return scriptSample;
  } catch (error) {
    if (error instanceof BadRequestException) throw error;
    throw new BadRequestException(
      'This PDF is malformed, unreadable or password-protected. Please provide a valid, unlocked PDF.',
    );
  }
}
