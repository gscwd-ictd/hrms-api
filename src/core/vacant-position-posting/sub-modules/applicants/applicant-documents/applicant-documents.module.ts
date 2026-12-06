import { Module } from '@nestjs/common';
import { ApplicantDocumentsController, HrApplicantDocumentsController } from './applicant-documents.controller';
import { ApplicantDocumentsService } from './applicant-documents.service';

@Module({
  providers: [ApplicantDocumentsService],
  controllers: [ApplicantDocumentsController, HrApplicantDocumentsController],
  exports: [ApplicantDocumentsService],
})
export class ApplicantDocumentsModule {}
