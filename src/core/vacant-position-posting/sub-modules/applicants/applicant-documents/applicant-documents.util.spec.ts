import { missingRequiredDocuments, validateDocumentFile, isApplicantDocumentType } from './applicant-documents.util';

describe('applicant documents', () => {
  it('accepts one PDF / JPG / PNG up to 5 MB', () => {
    expect(validateDocumentFile({ mimetype: 'application/pdf', size: 1000 })).toBeNull();
    expect(validateDocumentFile({ mimetype: 'image/png', size: 5 * 1024 * 1024 })).toBeNull();
    expect(validateDocumentFile({ mimetype: 'application/msword', size: 10 })).toMatch(/PDF/);
    expect(validateDocumentFile({ mimetype: 'application/pdf', size: 5 * 1024 * 1024 + 1 })).toMatch(/5 MB/);
    expect(validateDocumentFile(null)).toMatch(/Select/);
  });
  it('lists missing required documents', () => {
    expect(missingRequiredDocuments(['application_letter', 'diploma_tor', 'eligibility'])).toEqual([]);
    expect(missingRequiredDocuments(['application_letter', 'training_certificate'])).toHaveLength(2);
  });
  it('knows the document types', () => {
    expect(isApplicantDocumentType('eligibility')).toBe(true);
    expect(isApplicantDocumentType('resume')).toBe(false);
  });
});
