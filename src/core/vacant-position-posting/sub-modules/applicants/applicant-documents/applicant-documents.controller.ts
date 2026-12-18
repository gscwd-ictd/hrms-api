import { Controller, Delete, Get, Param, Post, Res, StreamableFile, UnauthorizedException, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { ExternalApplicantsLogin } from '../external-applicants/decorators/external-applicants.decorator';
import { ApplicantDocumentsService } from './applicant-documents.service';
import { MAX_DOCUMENT_BYTES } from './applicant-documents.util';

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
    return await this.applicantDocumentsService.getChecklist(vppId, externalApplicantId);
  }

  /** one file (form field "file") per document type; uploading again replaces it */
  @Post(':document_type')
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: MAX_DOCUMENT_BYTES + 1, files: 1 } }))
  async upload(@ExternalApplicantsLogin() login: Login, @Param('document_type') documentType: string, @UploadedFile() file: any) {
    const { vppId, externalApplicantId } = this.login(login);
    return await this.applicantDocumentsService.upload(vppId, externalApplicantId, documentType, file);
  }

  @Delete(':document_type')
  async remove(@ExternalApplicantsLogin() login: Login, @Param('document_type') documentType: string) {
    const { vppId, externalApplicantId } = this.login(login);
    return await this.applicantDocumentsService.remove(vppId, externalApplicantId, documentType);
  }

  @Get('file/:document_id')
  async getOwnFile(@ExternalApplicantsLogin() login: Login, @Param('document_id') documentId: string, @Res({ passthrough: true }) res: any) {
    return send(res, await this.applicantDocumentsService.getFile(documentId, this.login(login)));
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
