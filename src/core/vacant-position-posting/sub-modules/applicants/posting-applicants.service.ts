import { ApplicantDocumentsService } from './applicant-documents/applicant-documents.service';
import { lastValueFrom } from 'rxjs';
import { MicroserviceType } from './../../../../global/utils/enums/microservice-type.enum';
import { ClientProxy, RpcException } from '@nestjs/microservices';
import { VacantPositionPosting } from 'src/core/vacant-position-posting/data/entities/vacant-position-posting.entity';
import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { BaseEntityCrudService } from 'src/core/base-entity/base-entity.service';
import { Repository } from 'typeorm';
import {
  UpdateApplicantsExamDTO,
  PostingApplicantsDTOForUpdate,
  PostingApplicantsExamDTO,
  ApplicantStatusDTO,
  AddEmployeePostingApplicantDTO,
} from './data/dtos/posting-applicants.dto';
import { PostingApplicants } from './data/entities/posting-applicants.entity';
import { ApplicantStatus } from './utils/enums/applicant-status.enum';

/** statuses HR sets when reviewing an applicant's qualifications */
const REVIEW_STATUSES = ['for review', 'qualified', 'not qualified'];
/** publication statuses from 'Scheduled for examination' / 'Scheduled for interview' on */
const REVIEW_LOCKED_FROM = [
  'Scheduled for examination',
  'Examination done',
  'Scheduled for interview',
  'Interview ongoing',
  'Interview done',
  'Selection done',
  'Appointing authority selection',
  'Appointing authority selection done',
  'Date of effectivity set',
  'Hiring process done',
  'For printing',
];

@Injectable()
export class ApplicantsService extends BaseEntityCrudService<PostingApplicants> {
  constructor(
    @InjectRepository(PostingApplicants) private readonly postingApplicantsRepository: Repository<PostingApplicants>,
    @Inject(MicroserviceType.AUTHN) private readonly client: ClientProxy,
  ) {
    super(postingApplicantsRepository);
  }

  async updateApplicantStatus(postingApplicantsDTOForUpdate: PostingApplicantsDTOForUpdate) {
    try {
      let applicantField = 'external_applicant_id_fk';
      const { internal, vacantPositionPostingId, applicantStatus, applicantId } = postingApplicantsDTOForUpdate;

      if (internal === true) applicantField = 'employee_id_fk';
      const executeQuery = await this.entityRepository
        .createQueryBuilder('pa')
        .update()
        .set({ vacantPositionPostingId, applicantStatus })
        .where(`vacant_position_posting_id_fk = :vacantPositionPostingId AND ${applicantField} = :applicantId ;`, { vacantPositionPostingId, applicantId })
        .execute();
      if (executeQuery.affected == 0) throw new HttpException('Posting or Applicant Not Found', HttpStatus.NOT_FOUND);
      return postingApplicantsDTOForUpdate;
    } catch (error) {
      if (error.message == "Data truncated for column 'applicant_status' at row 1") throw new HttpException('Invalid Applicant Status', HttpStatus.NOT_ACCEPTABLE);
      if (error.message == 'Posting or Applicant Not Found') throw new HttpException('Posting or Applicant Not Found', HttpStatus.NOT_FOUND);
    }
  }

  async updateApplicantStatus2(postingApplicantId: string, applicantStatusDTO: ApplicantStatusDTO) {
    // HR's review (For review / Qualified / Not qualified) is locked once exams or interviews are scheduled.
    // Accepted / Declined (Results of Hiring) are still allowed.
    if (REVIEW_STATUSES.includes(String(applicantStatusDTO?.applicantStatus ?? '').toLowerCase())) {
      const [row] = await this.entityRepository.query(
        `SELECT vpp.posting_status postingStatus
           FROM posting_applicants pa
           INNER JOIN vacant_position_posting vpp ON vpp._id = pa.vacant_position_posting_id_fk
          WHERE pa._id = ?;`,
        [postingApplicantId],
      );
      if (!row) throw new HttpException('Applicant not found.', HttpStatus.NOT_FOUND);
      if (REVIEW_LOCKED_FROM.includes(row.postingStatus))
        throw new HttpException(
          `The publication is already at "${row.postingStatus}": the applicant status can no longer be changed.`,
          HttpStatus.FORBIDDEN,
        );
    }
    try {

      const result = await this.entityRepository
        .createQueryBuilder()
        .update()
        .set({
          applicantStatus: applicantStatusDTO.applicantStatus,
        })
        .where({ _id: postingApplicantId })
        .execute();
      if (result.affected > 0) return applicantStatusDTO;
    } catch (error) {
      throw new HttpException(error.message, 500);
    }
  }

  async setExamScore(applicantsExamScores: PostingApplicantsExamDTO) {
    try {
      const result = await Promise.all(
        applicantsExamScores.applicantsExamScores.map(async (applicantExamScore) => {
          const executeQuery = await this.entityRepository
            .createQueryBuilder()
            .update()
            .set({ examScore: applicantExamScore.examScore })
            .where({ _id: applicantExamScore.postingApplicantId })
            .execute();
          if (executeQuery.affected > 0) return { _id: applicantExamScore.postingApplicantId, examScore: applicantExamScore.examScore };
        }),
      );
      return result;
    } catch (error) {
      throw new HttpException(error.message, 500);
    }
  }

  /** one application per publication: an applicant who already applied updates their PDS, not a new application */
  private async assertNotApplied(vppId: string, column: 'external_applicant_id_fk' | 'employee_id_fk', id: string) {
    const [{ n }] = await this.entityRepository.query(`SELECT COUNT(*) n FROM posting_applicants WHERE vacant_position_posting_id_fk = ? AND ${column} = ?;`, [vppId, id]);
    if (Number(n) > 0) throw new HttpException('You have already applied for this position.', HttpStatus.CONFLICT);
  }

  async addExternalApplicant(vppId: string, externalApplicantId: string) {
    await this.assertNotApplied(vppId, 'external_applicant_id_fk', externalApplicantId);
    try {
      return await this.saveEntity({
        vacantPositionPostingId: vppId,
        externalApplicantId,
        applicantStatus: ApplicantStatus.FOR_REVIEW,
        examScore: 0,
      });
    } catch (error) {
      throw new HttpException(error.message, 500);
    }
  }

  async addInternalApplicant(vppId: string, employeeId: string, addEmployeePostingApplicantDTO: AddEmployeePostingApplicantDTO) {
    await this.assertNotApplied(vppId, 'employee_id_fk', employeeId);
    // the required documents are saved first (Employee Portal: Documents step)
    await new ApplicantDocumentsService().assertRequiredUploaded(vppId, { kind: 'internal', id: employeeId });
    try {
      const { withRelevantExperience, workExperienceSheet } = addEmployeePostingApplicantDTO;
      const internalApplicant = await this.saveEntity({
        vacantPositionPostingId: vppId,
        employeeId,
        ApplicantStatus: ApplicantStatus.FOR_REVIEW,
        examScore: 0,
        withRelevantExperience,
      });
      const payload = { postingApplicantId: internalApplicant._id, workExperienceSheetAddDTO: { workExperienceSheet, vppId } };
      if (withRelevantExperience) {
        const workExperienceSheetResult = await lastValueFrom(this.client.send({ msg: 'add_employee_work_experience_sheet' }, payload));
        return { internalApplicant, workExperienceSheetResult };
      }
      return { internalApplicant };
    } catch (error) {
      throw new HttpException(error.message, error.status);
    }
  }

  async getInternalApplicantDetails(vppId: string, employeeId: string) {
    try {
      return (
        await this.entityRepository.query(
          `
          SELECT DISTINCT if(count(postingApplicantId)>0, true, false) hasApplied,vppId,padv.applicantName2 applicantName FROM posting_applicants_detailed_view padv
               INNER JOIN posting_applicants pa ON pa._id = padv.postingApplicantId
          WHERE vppId = ? AND pa.employee_id_fk = ? GROUP BY padv.applicantName2;`,
          [vppId, employeeId],
        )
      )[0];
    } catch (error) {
      throw new HttpException(error.message, error.status);
    }
  }
}
