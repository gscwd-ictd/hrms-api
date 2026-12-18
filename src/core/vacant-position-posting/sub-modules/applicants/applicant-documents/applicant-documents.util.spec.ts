import { missingRequiredDocuments, validateDocumentFile, isApplicantDocumentType } from './applicant-documents.util';

describe('applicant documents', () => {
  it('accepts one PDF / JPG / PNG up to 5 MB', () => {
    expect(validateDocumentFile({ mimetype: 'application/pdf', size: 1000 }, 'diploma_tor')).toBeNull();
    expect(validateDocumentFile({ mimetype: 'image/png', size: 5 * 1024 * 1024 }, 'eligibility')).toBeNull();
    expect(validateDocumentFile({ mimetype: 'application/msword', size: 10 }, 'eligibility')).toMatch(/PDF/);
    expect(validateDocumentFile({ mimetype: 'application/pdf', size: 5 * 1024 * 1024 + 1 }, 'eligibility')).toMatch(/5 MB/);
    expect(validateDocumentFile(null, 'eligibility')).toMatch(/Select/);
  });
  it('accepts only a JPG / PNG photo up to 2 MB', () => {
    expect(validateDocumentFile({ mimetype: 'image/jpeg', size: 300000 }, 'passport_photo')).toBeNull();
    expect(validateDocumentFile({ mimetype: 'application/pdf', size: 1000 }, 'passport_photo')).toMatch(/JPG or PNG picture/);
    expect(validateDocumentFile({ mimetype: 'image/png', size: 2 * 1024 * 1024 + 1 }, 'passport_photo')).toMatch(/2 MB/);
  });
  it('lists missing required documents', () => {
    expect(missingRequiredDocuments(['application_letter', 'passport_photo', 'diploma_tor', 'eligibility'])).toEqual([]);
    expect(missingRequiredDocuments(['application_letter', 'training_certificate'])).toHaveLength(3);
  });
  it('knows the document types', () => {
    expect(isApplicantDocumentType('passport_photo')).toBe(true);
    expect(isApplicantDocumentType('resume')).toBe(false);
  });
});
