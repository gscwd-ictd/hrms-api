import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { promises as fs, createReadStream } from 'fs';
import * as path from 'path';
import { getManager } from 'typeorm';
import { ALLOWED_DOCUMENT_MIME_TYPES, APPLICANT_DOCUMENT_TYPES, isApplicantDocumentType, missingRequiredDocuments, validateDocumentFile } from './applicant-documents.util';

type UploadedDocumentFile = { originalname: string; mimetype: string; size: number; buffer: Buffer };
type DocumentRow = {
  id: string;
  documentType: string;
  originalName: string;
  mimeType: string;
  fileSize: number;
  storedName: string;
  uploadedAt: string;
};

/**
 * Job Portal documents (application letter, passport photo, diploma / TOR, eligibility, certificates) of an external applicant for
 * one publication. Files are kept on the server disk (APPLICANT_DOCUMENTS_DIR); one file per document type.
 */
@Injectable()
export class ApplicantDocumentsService {
  private get dir() {
    return process.env.APPLICANT_DOCUMENTS_DIR || path.join(process.cwd(), 'uploads', 'applicant-documents');
  }

  private get db() {
    return getManager();
  }

  /** the application letter is addressed to the current General Manager A (or the OIC-General Manager) */
  async getGeneralManager() {
    const [gm] = await this.db.query(
      `(SELECT get_employee_fullname(pp.employee_id_fk) name, 'General Manager A' position
          FROM plantilla_positions pp WHERE pp.position_title = 'General Manager A' AND pp.employee_id_fk IS NOT NULL LIMIT 1)
       UNION ALL
       (SELECT oicv.employeeFullName name, 'OIC-General Manager' position
          FROM officer_in_charge_view oicv WHERE oicv.oicPosition = 'OIC-General Manager' LIMIT 1)
       LIMIT 1;`,
    );
    return gm ?? null;
  }

  private async rows(vppId: string, externalApplicantId: string): Promise<DocumentRow[]> {
    return await this.db.query(
      `SELECT _id id, document_type documentType, original_name originalName, mime_type mimeType, file_size fileSize,
              stored_name storedName, DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s') uploadedAt
         FROM applicant_documents
        WHERE vacant_position_posting_id_fk = ? AND external_applicant_id_fk = ? AND deleted_at IS NULL;`,
      [vppId, externalApplicantId],
    );
  }

  private async hasSubmitted(vppId: string, externalApplicantId: string) {
    const [{ n }] = await this.db.query(`SELECT COUNT(*) n FROM posting_applicants WHERE vacant_position_posting_id_fk = ? AND external_applicant_id_fk = ?;`, [
      vppId,
      externalApplicantId,
    ]);
    return Number(n) > 0;
  }

  /** checklist of the applicant: each document type with the uploaded file (if any) */
  async getChecklist(vppId: string, externalApplicantId: string) {
    const uploaded = await this.rows(vppId, externalApplicantId);
    return {
      generalManager: await this.getGeneralManager(),
      submitted: await this.hasSubmitted(vppId, externalApplicantId),
      missingRequired: missingRequiredDocuments(uploaded.map((u) => u.documentType)),
      documents: APPLICANT_DOCUMENT_TYPES.map((d) => {
        const file = uploaded.find((u) => u.documentType === d.type);
        return {
          ...d,
          mimeTypes: [...d.mimeTypes],
          file: file ? { id: file.id, originalName: file.originalName, mimeType: file.mimeType, fileSize: Number(file.fileSize), uploadedAt: file.uploadedAt } : null,
        };
      }),
    };
  }

  /** upload (or replace) the one file of a document type; not allowed once the application is submitted */
  async upload(vppId: string, externalApplicantId: string, documentType: string, file: UploadedDocumentFile) {
    if (!isApplicantDocumentType(documentType)) throw new BadRequestException('Unknown document.');
    const problem = validateDocumentFile(file, documentType);
    if (problem) throw new BadRequestException(problem);
    if (await this.hasSubmitted(vppId, externalApplicantId)) throw new ForbiddenException('The application is already submitted. Documents can no longer be changed.');

    await fs.mkdir(this.dir, { recursive: true });
    const storedName = `${randomUUID()}.${ALLOWED_DOCUMENT_MIME_TYPES[file.mimetype]}`;
    await fs.writeFile(path.join(this.dir, storedName), file.buffer);

    // one file per document: the previous file is replaced
    const previous = (await this.rows(vppId, externalApplicantId)).find((r) => r.documentType === documentType);
    await this.db.query(
      `INSERT INTO applicant_documents
          (_id, vacant_position_posting_id_fk, external_applicant_id_fk, document_type, original_name, mime_type, file_size, stored_name)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON DUPLICATE KEY UPDATE original_name = VALUES(original_name), mime_type = VALUES(mime_type), file_size = VALUES(file_size),
          stored_name = VALUES(stored_name), deleted_at = NULL, created_at = CURRENT_TIMESTAMP(6);`,
      [randomUUID(), vppId, externalApplicantId, documentType, (file.originalname ?? 'document').slice(0, 255), file.mimetype, file.size, storedName],
    );
    if (previous) await fs.unlink(path.join(this.dir, previous.storedName)).catch(() => null);
    return await this.getChecklist(vppId, externalApplicantId);
  }

  async remove(vppId: string, externalApplicantId: string, documentType: string) {
    if (await this.hasSubmitted(vppId, externalApplicantId)) throw new ForbiddenException('The application is already submitted. Documents can no longer be changed.');
    const previous = (await this.rows(vppId, externalApplicantId)).find((r) => r.documentType === documentType);
    if (previous) {
      await this.db.query(`DELETE FROM applicant_documents WHERE _id = ?;`, [previous.id]);
      await fs.unlink(path.join(this.dir, previous.storedName)).catch(() => null);
    }
    return await this.getChecklist(vppId, externalApplicantId);
  }

  /** used before the application is submitted */
  async assertRequiredUploaded(vppId: string, externalApplicantId: string) {
    const missing = missingRequiredDocuments((await this.rows(vppId, externalApplicantId)).map((r) => r.documentType));
    if (missing.length) throw new BadRequestException(`Upload the required documents first: ${missing.join('; ')}.`);
  }

  /** HR (RSP): documents of a posting applicant */
  async getByPostingApplicant(postingApplicantId: string) {
    const [pa] = await this.db.query(`SELECT vacant_position_posting_id_fk vppId, external_applicant_id_fk externalApplicantId FROM posting_applicants WHERE _id = ?;`, [
      postingApplicantId,
    ]);
    if (!pa) throw new NotFoundException('Applicant not found.');
    if (!pa.externalApplicantId) return { internal: true, documents: [] };
    const checklist = await this.getChecklist(pa.vppId, pa.externalApplicantId);
    return { internal: false, generalManager: checklist.generalManager, missingRequired: checklist.missingRequired, documents: checklist.documents };
  }

  /** file of a document; the applicant may only open their own (vpp + applicant given), HR any */
  async getFile(documentId: string, owner?: { vppId: string; externalApplicantId: string }) {
    const [doc] = (await this.db.query(
      `SELECT _id id, vacant_position_posting_id_fk vppId, external_applicant_id_fk externalApplicantId, original_name originalName,
              mime_type mimeType, stored_name storedName
         FROM applicant_documents WHERE _id = ? AND deleted_at IS NULL;`,
      [documentId],
    )) as { vppId: string; externalApplicantId: string; originalName: string; mimeType: string; storedName: string }[];
    if (!doc) throw new NotFoundException('Document not found.');
    if (owner && (doc.vppId !== owner.vppId || doc.externalApplicantId !== owner.externalApplicantId)) throw new ForbiddenException('Document not found.');
    const filePath = path.join(this.dir, path.basename(doc.storedName));
    await fs.access(filePath).catch(() => {
      throw new NotFoundException('The file is missing on the server.');
    });
    return { stream: createReadStream(filePath), mimeType: doc.mimeType, originalName: doc.originalName };
  }
}
