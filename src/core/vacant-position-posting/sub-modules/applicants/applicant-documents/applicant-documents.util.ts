/**
 * Requirements of an external applicant (Job Portal), numbered as in the publication:
 * 1 application letter, 2 PDS (filled in online; the photo goes in its page 4), 3 WES (online),
 * 4 diploma / TOR, 5 PRC license / CSC eligibility, 6 employment certificate, 7 training certificate.
 * One file per document.
 */
const FILES = ['application/pdf', 'image/jpeg', 'image/png'];
const IMAGES = ['image/jpeg', 'image/png'];

export const APPLICANT_DOCUMENT_TYPES = [
  { type: 'application_letter', number: 1, label: 'Application letter addressed to the General Manager', required: true, mimeTypes: FILES, maxBytes: 5 * 1024 * 1024 },
  {
    type: 'passport_photo',
    number: 2,
    label: 'Passport size photo (4.5 cm x 3.5 cm, unfiltered, taken within the last 6 months) for page 4 of the PDS',
    required: true,
    mimeTypes: IMAGES,
    maxBytes: 2 * 1024 * 1024,
  },
  { type: 'diploma_tor', number: 4, label: 'Photocopy of Diploma / Transcript of Records', required: true, mimeTypes: FILES, maxBytes: 5 * 1024 * 1024 },
  { type: 'eligibility', number: 5, label: 'Photocopy of PRC license / CSC eligibility', required: true, mimeTypes: FILES, maxBytes: 5 * 1024 * 1024 },
  { type: 'employment_certificate', number: 6, label: 'Certificate from previous employment (if applicable)', required: false, mimeTypes: FILES, maxBytes: 5 * 1024 * 1024 },
  { type: 'training_certificate', number: 7, label: 'Certificate of training (if applicable)', required: false, mimeTypes: FILES, maxBytes: 5 * 1024 * 1024 },
] as const;

export type ApplicantDocumentType = typeof APPLICANT_DOCUMENT_TYPES[number]['type'];

export const REQUIRED_DOCUMENT_TYPES = APPLICANT_DOCUMENT_TYPES.filter((d) => d.required).map((d) => d.type) as string[];

/** file extension of each accepted type */
export const ALLOWED_DOCUMENT_MIME_TYPES: Record<string, string> = {
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/png': 'png',
};
/** largest file of any document (upload limit) */
export const MAX_DOCUMENT_BYTES = Math.max(...APPLICANT_DOCUMENT_TYPES.map((d) => d.maxBytes));

export function isApplicantDocumentType(type: string): type is ApplicantDocumentType {
  return APPLICANT_DOCUMENT_TYPES.some((d) => d.type === type);
}

const mb = (bytes: number) => `${bytes / 1024 / 1024} MB`;

/** null = acceptable, otherwise the reason. Without a type: any document (PDF, JPG or PNG up to 5 MB). */
export function validateDocumentFile(file: { mimetype?: string; size?: number } | undefined | null, documentType?: string): string | null {
  const doc = APPLICANT_DOCUMENT_TYPES.find((d) => d.type === documentType);
  const mimeTypes: readonly string[] = doc ? doc.mimeTypes : FILES;
  const maxBytes = doc ? doc.maxBytes : 5 * 1024 * 1024;
  if (!file) return 'Select a file to upload.';
  if (!mimeTypes.includes(file.mimetype ?? '')) return mimeTypes.includes('application/pdf') ? 'Only PDF, JPG or PNG files can be uploaded.' : 'Only a JPG or PNG picture can be uploaded.';
  if ((file.size ?? 0) > maxBytes) return `The file is larger than ${mb(maxBytes)}.`;
  if ((file.size ?? 0) === 0) return 'The file is empty.';
  return null;
}

/** required documents not uploaded yet (labels) */
export function missingRequiredDocuments(uploadedTypes: string[]): string[] {
  return APPLICANT_DOCUMENT_TYPES.filter((d) => d.required && !uploadedTypes.includes(d.type)).map((d) => d.label);
}
