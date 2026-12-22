import { BadRequestException, Body, Controller, Get, Param, Post, Res, StreamableFile, UnauthorizedException, UploadedFiles, UseInterceptors } from '@nestjs/common';
import { AnyFilesInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { ExternalApplicantsLogin } from '../external-applicants/decorators/external-applicants.decorator';
import { ApplicantDocumentsService } from './applicant-documents.service';
import { APPLICANT_DOCUMENT_TYPES, MAX_DOCUMENT_BYTES } from './applicant-documents.util';

type Login = { externalApplicantId: string; vppId: string } | null;

const send = (res: any, file: { stream: any; mimeType: string; originalName: string }) => {
  res.set({
    'Content-Type': file.mimeType,
    'Content-Disposition': `inline; filename="${encodeURIComponent(file.originalName)}"`,
    'Cache-Control': 'private, no-store',
  });
  return new StreamableFile(file.stream);
};

/** Job Portal: documents of the logged-in external applicant for the publication of the session */
@Controller('external-applicants/documents')
export class ApplicantDocumentsController {
  constructor(private readonly applicantDocumentsService: ApplicantDocumentsService) {}

  private login(login: Login) {
    if (!login) throw new UnauthorizedException('Your session has ended. Please open the publication again.');
    return login;
  }

  @Get()
  async getChecklist(@ExternalApplicantsLogin() login: Login) {
    const { vppId, externalApplicantId } = this.login(login);
    return await this.applicantDocumentsService.getChecklist(vppId, { kind: 'external', id: externalApplicantId });
  }

  /**
   * Save the documents prepared in the browser in one request: one file per document (form field name = document
   * type), "remove" = JSON array of document types to delete.
   */
  @Post()
  @UseInterceptors(AnyFilesInterceptor({ storage: memoryStorage(), limits: { fileSize: MAX_DOCUMENT_BYTES + 1, files: APPLICANT_DOCUMENT_TYPES.length } }))
  async saveAll(@ExternalApplicantsLogin() login: Login, @UploadedFiles() files: any[], @Body('remove') remove?: string) {
    const { vppId, externalApplicantId } = this.login(login);
    let removeTypes: string[] = [];
    try {
      removeTypes = remove ? JSON.parse(remove) : [];
    } catch {
      throw new BadRequestException('Invalid list of documents to remove.');
    }
    if (!Array.isArray(removeTypes)) throw new BadRequestException('Invalid list of documents to remove.');
    return await this.applicantDocumentsService.saveAll(vppId, { kind: 'external', id: externalApplicantId }, files, removeTypes);
  }

  @Get('file/:document_id')
  async getOwnFile(@ExternalApplicantsLogin() login: Login, @Param('document_id') documentId: string, @Res({ passthrough: true }) res: any) {
    const { vppId, externalApplicantId } = this.login(login);
    return send(res, await this.applicantDocumentsService.getFile(documentId, { vppId, applicant: { kind: 'external', id: externalApplicantId } }));
  }
}

/** RSP: HR views the documents of an applicant */
@Controller('applicant-documents')
export class HrApplicantDocumentsController {
  constructor(private readonly applicantDocumentsService: ApplicantDocumentsService) {}

  @Get(':posting_applicant_id')
  async getByPostingApplicant(@Param('posting_applicant_id') postingApplicantId: string) {
    return await this.applicantDocumentsService.getByPostingApplicant(postingApplicantId);
  }

  @Get('file/:document_id')
  async getFile(@Param('document_id') documentId: string, @Res({ passthrough: true }) res: any) {
    return send(res, await this.applicantDocumentsService.getFile(documentId));
  }
}

/**
 * Employee Portal: documents of an employee applying internally to a publication (same requirements as the Job
 * Portal, without the passport photo). One set per publication; saved together before the application is sent.
 */
@Controller('internal-applicants/:vpp_id/:employee_id/documents')
export class InternalApplicantDocumentsController {
  constructor(private readonly applicantDocumentsService: ApplicantDocumentsService) {}

  @Get()
  async getChecklist(@Param('vpp_id') vppId: string, @Param('employee_id') employeeId: string) {
    return await this.applicantDocumentsService.getChecklist(vppId, { kind: 'internal', id: employeeId });
  }

  @Post()
  @UseInterceptors(AnyFilesInterceptor({ storage: memoryStorage(), limits: { fileSize: MAX_DOCUMENT_BYTES + 1, files: APPLICANT_DOCUMENT_TYPES.length } }))
  async saveAll(@Param('vpp_id') vppId: string, @Param('employee_id') employeeId: string, @UploadedFiles() files: any[], @Body('remove') remove?: string) {
    let removeTypes: string[] = [];
    try {
      removeTypes = remove ? JSON.parse(remove) : [];
    } catch {
      throw new BadRequestException('Invalid list of documents to remove.');
    }
    if (!Array.isArray(removeTypes)) throw new BadRequestException('Invalid list of documents to remove.');
    return await this.applicantDocumentsService.saveAll(vppId, { kind: 'internal', id: employeeId }, files, removeTypes);
  }

  @Get('file/:document_id')
  async getFile(@Param('vpp_id') vppId: string, @Param('employee_id') employeeId: string, @Param('document_id') documentId: string, @Res({ passthrough: true }) res: any) {
    return send(res, await this.applicantDocumentsService.getFile(documentId, { vppId, applicant: { kind: 'internal', id: employeeId } }));
  }
}
