/** documents an external applicant uploads in the Job Portal (one file per document) */
export const APPLICANT_DOCUMENT_TYPES = [
  { type: 'application_letter', label: 'Application letter addressed to the General Manager', required: true },
  { type: 'diploma_tor', label: 'Photocopy of Diploma / Transcript of Records', required: true },
  { type: 'eligibility', label: 'Photocopy of PRC license / CSC eligibility', required: true },
  { type: 'employment_certificate', label: 'Certificate from previous employment (if applicable)', required: false },
  { type: 'training_certificate', label: 'Certificate of training (if applicable)', required: false },
] as const;

export type ApplicantDocumentType = typeof APPLICANT_DOCUMENT_TYPES[number]['type'];

export const REQUIRED_DOCUMENT_TYPES = APPLICANT_DOCUMENT_TYPES.filter((d) => d.required).map((d) => d.type) as string[];

/** one file per document: PDF, JPG or PNG up to 5 MB (several pages = one PDF) */
export const ALLOWED_DOCUMENT_MIME_TYPES: Record<string, string> = {
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/png': 'png',
};
export const MAX_DOCUMENT_BYTES = 5 * 1024 * 1024;

export function isApplicantDocumentType(type: string): type is ApplicantDocumentType {
  return APPLICANT_DOCUMENT_TYPES.some((d) => d.type === type);
}

/** null = acceptable, otherwise the reason */
export function validateDocumentFile(file: { mimetype?: string; size?: number } | undefined | null): string | null {
  if (!file) return 'Select a file to upload.';
  if (!ALLOWED_DOCUMENT_MIME_TYPES[file.mimetype ?? '']) return 'Only PDF, JPG or PNG files can be uploaded.';
  if ((file.size ?? 0) > MAX_DOCUMENT_BYTES) return 'The file is larger than 5 MB.';
  if ((file.size ?? 0) === 0) return 'The file is empty.';
  return null;
}

/** required documents not uploaded yet (labels) */
export function missingRequiredDocuments(uploadedTypes: string[]): string[] {
  return APPLICANT_DOCUMENT_TYPES.filter((d) => d.required && !uploadedTypes.includes(d.type)).map((d) => d.label);
}
