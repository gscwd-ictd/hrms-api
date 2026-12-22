import { Module } from '@nestjs/common';
import { ApplicantDocumentsController, HrApplicantDocumentsController, InternalApplicantDocumentsController } from './applicant-documents.controller';
import { ApplicantDocumentsService } from './applicant-documents.service';

@Module({
  providers: [ApplicantDocumentsService],
  controllers: [ApplicantDocumentsController, HrApplicantDocumentsController, InternalApplicantDocumentsController],
  exports: [ApplicantDocumentsService],
})
export class ApplicantDocumentsModule {}
