import { BadRequestException } from '@nestjs/common';
import { inflateSync } from 'node:zlib';
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFInvalidObject,
  PDFName,
  PDFNull,
  PDFNumber,
  PDFObject,
  PDFRef,
  PDFStream,
  PDFString,
} from 'pdf-lib';

const MAX_PDF_OBJECTS = 20_000;
const MAX_STREAM_DECOMPRESSED_BYTES = 8 * 1024 * 1024;
const MAX_TOTAL_DECOMPRESSED_BYTES = 32 * 1024 * 1024;
const NESTED_PDF_HEADER = /%PDF-[12]\.[0-9]/;

/** Inspect parsed PDF objects, never byte patterns in compressed page/font streams. */
export async function assertSafePdf(buffer: Buffer): Promise<Buffer> {
  const blocked = new Set([
    'JavaScript',
    'JS',
    'Launch',
    'AA',
    'EmbeddedFile',
    'EmbeddedFiles',
    'RichMedia',
    'RichMediaContent',
    'RichMediaSettings',
    'XFA',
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
    const pages = new Set(pdf.getPages().map((page) => page.ref.toString()));
    if (!pages.size) throw new Error('PDF has no pages.');
    const name = (object: PDFObject | undefined) =>
      object instanceof PDFName ? object.decodeText() : undefined;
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
    const scriptSample = Buffer.from(buffer);
    const pending: PDFObject[] = pdf.context
      .enumerateIndirectObjects()
      .map(([, object]) => object);
    const visited = new Set<PDFObject>();
    let totalDecompressedBytes = 0;

    const hasFlateFilter = (dict: PDFDict): boolean => {
      const filter = pdf.context.lookup(dict.get(PDFName.of('Filter')));
      if (filter instanceof PDFName) return filter.decodeText() === 'FlateDecode';
      if (filter instanceof PDFArray) {
        for (let i = 0; i < filter.size(); i++) {
          const item = pdf.context.lookup(filter.get(i));
          if (item instanceof PDFName && item.decodeText() === 'FlateDecode') return true;
        }
      }
      return false;
    };

    const rejectNestedPdf = () => {
      throw new BadRequestException(
        'PDFs containing nested or embedded PDF documents are not supported.',
      );
    };

    while (pending.length) {
      const object = pending.pop()!;
      if (visited.has(object)) continue;
      visited.add(object);
      if (visited.size > MAX_PDF_OBJECTS) {
        throw new BadRequestException(
          'This PDF exceeds safe structural limits and cannot be processed.',
        );
      }
      if (object instanceof PDFInvalidObject)
        throw new Error('Invalid PDF object.');
      if (object instanceof PDFName && blocked.has(object.decodeText())) {
        if (object.decodeText() === 'XFA')
          throw new BadRequestException(
            'XFA PDF forms are not supported. Export a standard or flattened PDF and upload again.',
          );
        if (['EmbeddedFile', 'EmbeddedFiles'].includes(object.decodeText())) {
          throw new BadRequestException(
            'PDFs with embedded attachments are not supported. Remove the attachments and upload again.',
          );
        }
        rejectActive();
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
        scriptSample.fill(32, start, start + contents.byteLength);

        if (hasFlateFilter(object.dict)) {
          let inflated: Buffer;
          try {
            inflated = inflateSync(contents, {
              maxOutputLength: MAX_STREAM_DECOMPRESSED_BYTES,
            });
          } catch (inflateErr: any) {
            if (inflateErr?.code === 'ERR_BUFFER_TOO_LARGE') {
              throw new BadRequestException(
                'This PDF exceeds safe decompression limits and cannot be processed.',
              );
            }
            throw new Error('Malformed compressed PDF stream.');
          }
          totalDecompressedBytes += inflated.length;
          if (totalDecompressedBytes > MAX_TOTAL_DECOMPRESSED_BYTES) {
            throw new BadRequestException(
              'This PDF exceeds safe decompression limits and cannot be processed.',
            );
          }
          if (NESTED_PDF_HEADER.test(inflated.toString('latin1'))) {
            rejectNestedPdf();
          }
        } else if (NESTED_PDF_HEADER.test(Buffer.from(contents).toString('latin1'))) {
          rejectNestedPdf();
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
          if (key.decodeText() === 'OpenAction') checkOpeningView(value);
          if (key.decodeText() === 'A') {
            const action = pdf.context.lookup(value);
            if (action instanceof PDFDict && action.has(PDFName.of('S')))
              checkAction(action);
          }
        }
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
    if (NESTED_PDF_HEADER.test(scriptSample.subarray(8).toString('latin1'))) {
      rejectNestedPdf();
    }
    return scriptSample;
  } catch (error) {
    if (error instanceof BadRequestException) throw error;
    throw new BadRequestException(
      'This PDF is malformed, unreadable or password-protected. Please provide a valid, unlocked PDF.',
    );
  }
}
