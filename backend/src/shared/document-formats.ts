// Browser-safe upload contract shared by the API and patient document UI.
export const MAX_DOCUMENT_SIZE_BYTES = 25 * 1024 * 1024;
export const DOCUMENT_FORMATS = [
  { extensions: ['pdf'], mimeType: 'application/pdf' },
  { extensions: ['jpg', 'jpeg'], mimeType: 'image/jpeg' },
  { extensions: ['png'], mimeType: 'image/png' },
  { extensions: ['webp'], mimeType: 'image/webp' },
  { extensions: ['dcm', 'dicom'], mimeType: 'application/dicom' },
  { extensions: ['txt'], mimeType: 'text/plain' },
  { extensions: ['csv'], mimeType: 'text/csv' },
] as const;
export const DOCUMENT_ACCEPT = DOCUMENT_FORMATS.flatMap((format) =>
  format.extensions.map((extension) => `.${extension}`),
).join(',');
export const DOCUMENT_FORMAT_LABEL = 'PDF, JPG, PNG, WebP, DICOM, TXT or CSV';
export const isSupportedDocumentName = (name: string): boolean => {
  const extension = name.split('.').pop()?.toLowerCase();
  return (
    name.includes('.') &&
    DOCUMENT_FORMATS.some((format) =>
      (format.extensions as readonly string[]).includes(extension || ''),
    )
  );
};
