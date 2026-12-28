import { employeeSpecialGroupValues } from './utils/employee-special-groups.util';
import { HttpException, HttpStatus, Inject, Injectable, InternalServerErrorException, Logger, NotFoundException } from '@nestjs/common';
import { ClientProxy, RpcException } from '@nestjs/microservices';
import { InjectRepository } from '@nestjs/typeorm';
import { lastValueFrom } from 'rxjs';
import { EmailService } from 'src/global/auth/services/email.service';
import { EmployeeDTO, UpdateBasicEmployeeInfoDto } from 'src/core/employees/data/dtos/employee.dto';
import { Employees } from 'src/core/employees/data/entities/employees.entity';
import { MicroserviceType } from 'src/global/utils/enums/microservice-type.enum';
import { EntityManager, Repository } from 'typeorm';
import { BaseEntityCrudService } from '../base-entity/base-entity.service';
import { PlantillaPositionsService } from '../plantilla-positions/plantilla-positions.service';
import { UserRole } from '../users/utils/enums/role.enum';
import { OfficerInChargeViewService } from '../officer-in-charge/data/officer-in-charge-view/officer-in-charge-view.service';
import { CommitteeMembersService } from '../committee-members/committee-members.service';
import { NatureOfAppointment } from 'src/global/utils/enums/nature-of-appointment.enum';
import { PlantillaPositions } from '../plantilla-positions/data/entities/plantilla-positions.entity';
import { BasicEmployeeInfo } from './utils/employee.type';
import { NosiNosaStatus } from 'src/core/salary-grade/utils/types/salary-grade.type';
import { randomUUID } from 'crypto';
import * as argon from 'argon2';
import { Cron } from '@nestjs/schedule';
import { promises as fs } from 'fs';
import { join } from 'path';
import {
  detectImageExtension,
  EmployeeImageKind,
  employeeImageFileName,
  isReplaceableImageFile,
  toEmployeeImage,
  IMAGE_FILE_MODE,
  IMAGE_UPLOAD_DIR,
  MAX_IMAGE_BYTES,
} from './utils/employee-image.util';
import {
  defaultEmailCandidates,
  defaultPortalPassword,
  initialCasualLeaveCredits,
  nextCompanyId,
  RegisterCasualJobOrderDto,
  validateRegistration,
  inactivePortalCredentials,
} from './utils/casual-job-order-registration.util';
import { archivedName, PDS_COPY_TABLES, PDS_WORK_EXPERIENCE_COLUMNS, q, RegisterPermanentEmployeeDto, validatePermanentRegistration } from './utils/permanent-registration.util';

/**
 * Position an accepted applicant goes to (SQL, aliases pa / vpp): the vacant plantilla position with the item number
 * of the applicant's position description form (DBM-CSC details); without that form, the posting's only vacant position.
 */
const ACCEPTED_APPLICANT_POSITION_ID_SQL = `COALESCE(
  (SELECT p1._id FROM position_description_form_basic pdf
     INNER JOIN plantilla_positions p1 ON p1.item_number = pdf.item_number AND p1.employee_id_fk IS NULL
    WHERE pdf.posting_applicants_id_fk = pa._id LIMIT 1),
  (SELECT MIN(p2._id) FROM vpp_positions vp
     INNER JOIN plantilla_positions p2 ON p2._id = vp.prf_positions_positions_id_fk AND p2.employee_id_fk IS NULL
    WHERE vp.vacant_position_posting_id_fk = vpp._id
      AND NOT EXISTS (SELECT 1 FROM position_description_form_basic pdf2 WHERE pdf2.posting_applicants_id_fk = pa._id AND pdf2.item_number IS NOT NULL)
   HAVING COUNT(*) = 1)
)`;

@Injectable()
export class EmployeesService extends BaseEntityCrudService<Employees> {
  constructor(
    @Inject(MicroserviceType.AUTHN) private readonly clientAuthn: ClientProxy,
    @Inject(MicroserviceType.EMPLOYEE_MONITORING) private readonly clientEms: ClientProxy,
    @InjectRepository(Employees) private readonly employeeRepository: Repository<Employees>,
    private readonly plantillaPositionsService: PlantillaPositionsService,
    private readonly emailService: EmailService,
    private readonly officerInChargeViewService: OfficerInChargeViewService,
    private readonly committeeMembersService: CommitteeMembersService,
  ) {
    super(employeeRepository);
  }

  async getEmployeeNameById(_id: string) {
    const empName = await this.employeeRepository
      .createQueryBuilder('emp')
      .select('get_employee_fullname2(emp._id)', 'fullName')
      .innerJoin('plantilla_positions', 'pp', 'pp.employee_id_fk = emp._id')
      .where('emp._id = :_id', { _id })
      .getRawOne();
    return empName;
  }

  async getEmployeePortalDetails(_id: string) {
    try {
      return await lastValueFrom(this.clientAuthn.send({ msg: 'get_employee_portal_details' }, _id));
    } catch (error) {
      return {
        email: null,
        photoUrl: null,
      };
    }
  }

  async getEmployeeDetails(_id: string) {
    const empPosition = await this.employeeRepository
      .createQueryBuilder('emp')
      .select('emp._id', 'userId')
      .addSelect('emp.company_id', 'companyId')
      .addSelect('pp.position_title', 'positionTitle')
      .addSelect('pp._id', 'positionId')
      .addSelect('get_employee_fullname2(emp._id)', 'fullName')
      .addSelect('get_employee_fullname(emp._id)', 'fullNameFirst')
      .addSelect('get_employee_assignment_id(emp._id)', 'id')
      .addSelect('get_employee_assignment(emp._id)', 'name')
      .addSelect('get_user_role(emp._id)', 'userRole')
      .addSelect('is_hrm_psb(emp._id)', 'isHRMPSB')
      .innerJoin('plantilla_positions', 'pp', 'pp.employee_id_fk = emp._id')
      .where('emp._id = :_id', { _id })
      .getRawOne();

    const { id, name, userId, companyId, positionId, positionTitle, fullNameFirst, fullName, isHRMPSB, userRole } = empPosition;
    const employeePortalDetails = await lastValueFrom(this.clientAuthn.send({ msg: 'get_employee_portal_details' }, userId));
    const overtimeImmediateSupervisorId = await lastValueFrom(this.clientEms.send('get_overtime_immediate_supervisor', _id));
    const { officeName, divisionName, departmentName } = (await this.entityRepository.query(`CALL sp_get_office_department_division(?);`, [id]))[0][0];
    const employeeSchedule = await lastValueFrom(this.clientEms.send('get_employee_schedule', _id));

    return {
      userId,
      ...employeePortalDetails,
      companyId: companyId !== null ? companyId : 'BOD001',
      fullName,
      fullNameFirst,
      isHRMPSB,
      scheduleBase: employeeSchedule.schedule.scheduleBase,
      overtimeImmediateSupervisorId,
      assignment: { id, name, officeName, divisionName, departmentName, positionId, positionTitle },
      userRole,
    };
  }

  async getEmployeesByOrgId(orgId: string) {
    const employees = (await this.entityRepository.query(`CALL sp_get_employees_under_org_id(?);`, [orgId]))[0];
    return employees;
  }

  async getEmployeesByOrgIdWithManagers(orgId: string) {
    const employees = (await this.entityRepository.query(`CALL sp_get_employees_with_manager_under_org_id(?);`, [orgId]))[0];
    return employees;
  }

  async getEmployeesByOrgId2(orgId: string) {
    const employees = (await this.entityRepository.query(`CALL sp_get_employees_under_org_id2(?);`, [orgId]))[0];
    return employees;
  }

  async testEmail() {
    return await this.emailService.sendEmail('allynjosephcubero@gmail.com', '62fef63c-b26f-11ed-a79b-000c29f95a80', 1, null);
  }

  async getEmployeesUnderSupervisor(employeeId: string) {
    const orgId = (await this.entityRepository.query('SELECT get_employee_assignment_id(?) orgId;', [employeeId]))[0];
    return await this.getEmployeesByOrgId(employeeId);
  }

  async getEmployeeWithSupervisor(employeeId: string) {
    try {
      const employeeDetails = await this.getEmployeeDetailsByEmployeeId(employeeId);
      const supervisorDetails = await this.getEmployeeDetailsByEmployeeId(await this.getEmployeeSupervisor(employeeId, false));
      return {
        employee: {
          _id: employeeDetails.userId,
          name: employeeDetails.employeeFullName,
          positionTitle: employeeDetails.assignment.positionTitle,
          assignment: employeeDetails.assignment.name,
        },
        supervisor: {
          _id: supervisorDetails.userId,
          name: supervisorDetails.employeeFullName,
          positionTitle: supervisorDetails.assignment.positionTitle,
          assignment: supervisorDetails.assignment.name,
        },
      };
    } catch (error) {
      throw new HttpException(error.message, error.status);
    }
  }

  async getAllEmployeesWithSupervisor() {
    let _employeeId;
    let _employeeDetails;
    try {
      const employeeList = await this.getAllEmployeesForMS();
      const employees = await Promise.all(
        employeeList.map(async (emp) => {
          const { value } = emp;
          _employeeId = value;
          const employeeDetails = await this.getEmployeeDetailsByEmployeeId(value);
          _employeeDetails = employeeDetails;
          const supervisorDetails = await this.getEmployeeDetailsByEmployeeId(await this.getEmployeeSupervisor(value, false));
          const hrdDetails = await this.getEmployeeDetailsByEmployeeId(await this.getHrdManager());
          return {
            employee: {
              _id: employeeDetails.userId,
              name: employeeDetails.employeeFullName,
              positionTitle: employeeDetails.assignment.positionTitle,
              assignment: employeeDetails.assignment.name,
            },
            supervisor: {
              _id:
                employeeDetails.assignment.positionTitle === 'OIC-General Manager' || employeeDetails.assignment.positionTitle === 'General Manager A'
                  ? hrdDetails.userId
                  : supervisorDetails.userId,
              name:
                employeeDetails.assignment.positionTitle === 'OIC-General Manager' || employeeDetails.assignment.positionTitle === 'General Manager A'
                  ? hrdDetails.employeeFullName
                  : supervisorDetails.employeeFullName,
              positionTitle:
                employeeDetails.assignment.positionTitle === 'OIC-General Manager' || employeeDetails.assignment.positionTitle === 'General Manager A'
                  ? hrdDetails.assignment.positionTitle
                  : supervisorDetails.assignment.positionTitle,
              assignment:
                employeeDetails.assignment.positionTitle === 'OIC-General Manager' || employeeDetails.assignment.positionTitle === 'General Manager A'
                  ? hrdDetails.assignment.name
                  : supervisorDetails.assignment.name,
            },
          };
        }),
      );
      console.log(employees);
      return employees;
    } catch (error) {
      throw new HttpException(error.message, 500);
    }
  }

  async getAllPermanentCasualEmployeesWithSupervisor() {
    try {
      const employeeList = await this.getAllPermanentCasualEmployees();
      const employees = await Promise.all(
        employeeList.map(async (emp) => {
          const { value } = emp;
          const employeeDetails = await this.getEmployeeDetailsByEmployeeId(value);
          const supervisorDetails = await this.getEmployeeDetailsByEmployeeId(await this.getEmployeeSupervisor(value, false));
          const hrdDetails = await this.getEmployeeDetailsByEmployeeId(await this.getHrdManager());
          return {
            employee: {
              _id: employeeDetails.userId,
              name: employeeDetails.employeeFullName,
              positionTitle: employeeDetails.assignment.positionTitle,
              assignment: employeeDetails.assignment.name,
            },
            supervisor: {
              _id:
                employeeDetails.assignment.positionTitle === 'OIC-General Manager' || employeeDetails.assignment.positionTitle === 'General Manager A'
                  ? hrdDetails.userId
                  : supervisorDetails.userId,
              name:
                employeeDetails.assignment.positionTitle === 'OIC-General Manager' || employeeDetails.assignment.positionTitle === 'General Manager A'
                  ? hrdDetails.employeeFullName
                  : supervisorDetails.employeeFullName,
              positionTitle:
                employeeDetails.assignment.positionTitle === 'OIC-General Manager' || employeeDetails.assignment.positionTitle === 'General Manager A'
                  ? hrdDetails.assignment.positionTitle
                  : supervisorDetails.assignment.positionTitle,
              assignment:
                employeeDetails.assignment.positionTitle === 'OIC-General Manager' || employeeDetails.assignment.positionTitle === 'General Manager A'
                  ? hrdDetails.assignment.name
                  : supervisorDetails.assignment.name,
            },
          };
        }),
      );
      console.log(employees);
      return employees;
    } catch (error) {
      throw new HttpException(error.message, error.status);
    }
  }

  async getEmployeeByIdForLND(employeeId: string) {
    const empPosition = await this.employeeRepository
      .createQueryBuilder('emp')
      .select('emp._id', 'employeeId')
      .addSelect('emp.company_id', 'companyId')
      .addSelect('pp.position_title', 'positionTitle')
      .addSelect('pp._id', 'positionId')
      .addSelect('get_employee_assignment_id(emp._id)', 'id')
      .addSelect('get_employee_assignment(emp._id)', 'name')
      .addSelect('get_employee_fullname2(emp._id)', 'employeeFullName')
      .addSelect('get_employee_fullname(emp._id)', 'fullNameFirst')
      .innerJoin('plantilla_positions', 'pp', 'pp.employee_id_fk = emp._id')
      .where('pp.employee_id_fk IS NOT NULL AND company_id IS NOT NULL AND emp._id=:employeeId', { employeeId })
      .getRawOne();

    const { id, employeeFullName, fullNameFirst, companyId, positionTitle } = empPosition;

    const employeePortalDetails = await lastValueFrom(this.clientAuthn.send({ msg: 'get_employee_portal_details' }, employeeId));

    const orgStruct = (await this.entityRepository.query(`CALL sp_get_office_department_division(?);`, [id]))[0][0] as {
      officeId: string;
      officeName: string;
      departmentId: string;
      departmentName: string;
      divisionId: string;
      divisionName: string;
    };
    const { departmentName, divisionName, officeName } = orgStruct;
    return {
      id: employeeId,
      companyId,
      fullName: employeeFullName,
      fullNameFirst,
      avatar: employeePortalDetails.photoUrl,
      email: employeePortalDetails.emailAddress,
      division: divisionName,
      department: departmentName,
      office: officeName,
      positionTitle,
    };
  }

  async getEmployeesForLND() {
    const empPositions = await this.employeeRepository
      .createQueryBuilder('emp')
      .select('emp._id', 'employeeId')
      .addSelect('emp.company_id', 'companyId')
      .addSelect('pp.position_title', 'positionTitle')
      .addSelect('pp._id', 'positionId')
      .addSelect('get_employee_assignment_id(emp._id)', 'id')
      .addSelect('get_employee_assignment(emp._id)', 'name')
      .addSelect('get_employee_fullname2(emp._id)', 'employeeFullName')
      .addSelect('get_employee_fullname(emp._id)', 'fullNameFirst')
      .innerJoin('plantilla_positions', 'pp', 'pp.employee_id_fk = emp._id')
      .where('pp.employee_id_fk IS NOT NULL AND company_id IS NOT NULL')
      .getRawMany();

    const employees = await Promise.all(
      empPositions.map(async (empPosition) => {
        const { id, name, employeeId, employeeFullName, fullNameFirst, companyId, positionTitle } = empPosition;

        const employeePortalDetails = await lastValueFrom(this.clientAuthn.send({ msg: 'get_employee_portal_details' }, employeeId));

        const orgStruct = (await this.entityRepository.query(`CALL sp_get_office_department_division(?);`, [id]))[0][0] as {
          officeId: string;
          officeName: string;
          departmentId: string;
          departmentName: string;
          divisionId: string;
          divisionName: string;
        };

        const { departmentName, divisionName, officeName } = orgStruct;

        return {
          id: employeeId,
          companyId,
          fullName: employeeFullName,
          fullNameFirst,
          avatar: employeePortalDetails.photoUrl,
          email: employeePortalDetails.emailAddress,
          division: divisionName,
          department: departmentName,
          office: officeName,
          positionTitle,
        };
      }),
    );
    return employees;
  }

  async getEmployeeDetailsWithSignatureByEmployeeId(employeeId: string) {
    try {
      const empPosition = await this.employeeRepository
        .createQueryBuilder('emp')
        .select('emp._id', 'userId')
        .addSelect('emp.company_id', 'companyId')
        .addSelect('get_employee_position_or_oic(emp._id)', 'positionTitle')
        .addSelect('get_employee_position_id_or_oic(emp._id)', 'positionId')
        .addSelect('get_position_assignment_id(get_employee_position_id_or_oic(emp._id))', 'id')
        .addSelect('get_position_assignment(get_employee_position_id_or_oic(emp._id))', 'name')
        .addSelect('is_hrm_psb(emp._id)', 'isHRMPSB')
        .addSelect('emp.signature_url', 'signatureUrl')
        .addSelect('get_employee_fullname(emp._id)', 'employeeFullName')
        .addSelect('get_employee_fullname2(emp._id)', 'employeefullNameFirst')
        .addSelect('get_user_role(emp._id)', 'userRole')
        .innerJoin('plantilla_positions', 'pp', 'pp.employee_id_fk = emp._id')
        .where('emp._id = :employeeId', { employeeId })
        .getRawOne();

      const employeeSchedule = await this.getEmployeeSchedule(employeeId);

      const isPdcChairman = await this.committeeMembersService.isPdcChairman(employeeId);
      const isPdcSecretariat = await this.committeeMembersService.isPdcSecretariat(employeeId);
      const { id, name, userId, employeeFullName, employeeFullNameFirst, companyId, positionId, positionTitle, isHRMPSB, userRole, signatureUrl } = empPosition;
      const { officeName, divisionName, departmentName } = (await this.entityRepository.query(`CALL sp_get_office_department_division(?);`, [id]))[0][0];
      const salaryGradeDetails = await this.getMonthHourlyRateByEmployeeId(employeeId);

      const salaryGradeAmount = salaryGradeDetails.monthlyRate;

      const salaryGrade = salaryGradeDetails.salaryGrade;

      const salaryGradeLevel = salaryGradeDetails.salaryGradeLevel;

      const salaryGradeStepIncrement = salaryGradeDetails.stepIncrement;

      const photoUrl = await this.getEmployeePhotoUrlFromPortal(employeeId);

      const dailyRate = salaryGradeDetails.dailyRate;

      return {
        userId,
        companyId,
        isPdcChairman,
        isPdcSecretariat,
        employeeFullName,
        employeeFullNameFirst,
        photoUrl,
        signatureUrl,
        salaryGradeAmount,
        salaryGrade,
        salaryGradeLevel,
        salaryGradeStepIncrement,
        dailyRate,
        isHRMPSB,
        assignment: { id, name, positionId, positionTitle },
        orgStruct: { officeName, divisionName, departmentName },
        scheduleBase: employeeSchedule.scheduleBase,
        userRole,
      };
    } catch (error) {
      console.log(error);
      throw new HttpException(error.message, error.status);
    }
  }

  async getBasicEmployeeDetailsByEmployeeId(employeeId: string) {
    try {
      const empPosition = await this.employeeRepository
        .createQueryBuilder('emp')
        .select('emp._id', 'userId')
        .addSelect('emp.company_id', 'companyId')
        .addSelect('get_employee_position_or_oic(emp._id)', 'positionTitle')
        .addSelect('get_employee_position_id_or_oic(emp._id)', 'positionId')
        .addSelect('get_position_assignment_id(get_employee_position_id_or_oic(emp._id))', 'id')
        .addSelect('get_position_assignment(get_employee_position_id_or_oic(emp._id))', 'name')
        .addSelect('is_hrm_psb(emp._id)', 'isHRMPSB')
        .addSelect('get_employee_fullname2(emp._id)', 'employeeFullName')
        .addSelect('get_employee_fullname(emp._id)', 'employeeFullNameFirst')
        .addSelect('get_user_role(emp._id)', 'userRole')
        .innerJoin('plantilla_positions', 'pp', 'pp.employee_id_fk = emp._id')
        .where('emp._id = :employeeId', { employeeId })
        .getRawOne();

      const { id, name, userId, employeeFullName, companyId, positionId, positionTitle, userRole, employeeFullNameFirst } = empPosition;
      const { officeName, divisionName, departmentName } = (await this.entityRepository.query(`CALL sp_get_office_department_division(?);`, [id]))[0][0];

      const photoUrl = await this.getEmployeePhotoUrlFromPortal(employeeId);

      return {
        userId,
        companyId,
        employeeFullName,
        employeeFullNameFirst,
        photoUrl,
        assignment: { id, name, positionId, positionTitle },
        orgStruct: { officeName, divisionName, departmentName },
        userRole,
      };
    } catch (error) {
      throw new HttpException(error.status, error.message);
    }
  }

  async getBasicEmployeeDetailsByEmployeeIdWithSignature(employeeId: string) {
    try {
      const empPosition = await this.employeeRepository
        .createQueryBuilder('emp')
        .select('emp._id', 'userId')
        .addSelect('emp.company_id', 'companyId')
        .addSelect('get_employee_position_or_oic(emp._id)', 'positionTitle')
        .addSelect('get_employee_position_id_or_oic(emp._id)', 'positionId')
        .addSelect('get_position_assignment_id(get_employee_position_id_or_oic(emp._id))', 'id')
        .addSelect('get_position_assignment(get_employee_position_id_or_oic(emp._id))', 'name')
        .addSelect('is_hrm_psb(emp._id)', 'isHRMPSB')
        .addSelect('get_employee_fullname2(emp._id)', 'employeeFullName')
        .addSelect('get_employee_fullname(emp._id)', 'employeeFullNameFirst')
        .addSelect('get_user_role(emp._id)', 'userRole')
        .addSelect('emp.signature_url', 'signatureUrl')
        .innerJoin('plantilla_positions', 'pp', 'pp.employee_id_fk = emp._id')
        .where('emp._id = :employeeId', { employeeId })
        .getRawOne();

      const { id, name, userId, employeeFullName, companyId, signatureUrl, positionId, positionTitle, userRole, employeeFullNameFirst } = empPosition;
      const { officeName, divisionName, departmentName } = (await this.entityRepository.query(`CALL sp_get_office_department_division(?);`, [id]))[0][0];

      const photoUrl = await this.getEmployeePhotoUrlFromPortal(employeeId);

      return {
        userId,
        companyId,
        employeeFullName,
        employeeFullNameFirst,
        signatureUrl,
        photoUrl,
        assignment: { id, name, positionId, positionTitle },
        orgStruct: { officeName, divisionName, departmentName },
        userRole,
      };
    } catch (error) {
      throw new HttpException(error.status, error.message);
    }
  }

  async getEmployeeDetailsByEmployeeId(employeeId: string) {
    try {
      const empPosition = await this.employeeRepository
        .createQueryBuilder('emp')
        .select('emp._id', 'userId')
        .addSelect('emp.company_id', 'companyId')
        .addSelect('get_employee_position_or_oic(emp._id)', 'positionTitle')
        .addSelect('get_employee_position_id_or_oic(emp._id)', 'positionId')
        .addSelect('get_position_assignment_id(get_employee_position_id_or_oic(emp._id))', 'id')
        .addSelect('get_position_assignment(get_employee_position_id_or_oic(emp._id))', 'name')
        .addSelect('is_hrm_psb(emp._id)', 'isHRMPSB')
        .addSelect('get_employee_fullname2(emp._id)', 'employeeFullName')
        .addSelect('get_employee_fullname(emp._id)', 'employeeFullNameFirst')
        .addSelect('get_user_role(emp._id)', 'userRole')
        .innerJoin('plantilla_positions', 'pp', 'pp.employee_id_fk = emp._id')
        .where('emp._id = :employeeId', { employeeId })
        .getRawOne();

      const employeeSchedule = await this.getEmployeeSchedule(employeeId);
      const isPdcChairman = await this.committeeMembersService.isPdcChairman(employeeId);
      const isPdcSecretariat = await this.committeeMembersService.isPdcSecretariat(employeeId);
      const { id, name, userId, employeeFullName, companyId, positionId, positionTitle, isHRMPSB, userRole, employeeFullNameFirst } = empPosition;
      const { officeName, divisionName, departmentName } = (await this.entityRepository.query(`CALL sp_get_office_department_division(?);`, [id]))[0][0];
      const salaryGradeDetails = await this.getMonthHourlyRateByEmployeeId(employeeId);

      const salaryGradeAmount = salaryGradeDetails.monthlyRate;

      const salaryGrade = salaryGradeDetails.salaryGrade;

      const photoUrl = await this.getEmployeePhotoUrlFromPortal(employeeId);

      return {
        userId,
        companyId,
        isPdcChairman,
        isPdcSecretariat,
        employeeFullName,
        employeeFullNameFirst,
        photoUrl,
        salaryGradeAmount,
        salaryGrade,
        isHRMPSB,
        assignment: { id, name, positionId, positionTitle },
        orgStruct: { officeName, divisionName, departmentName },
        scheduleBase: employeeSchedule ? employeeSchedule.scheduleBase : null,
        userRole,
      };
    } catch (error) {
      console.log(error.message);
      throw new HttpException(error.status, error.message);
    }
  }

  async getEmployeesByOrgIdAlone(orgId: string) {
    return (await this.entityRepository.query(`CALL get_employees_by_org(?);`, [orgId]))[0];
  }

  async getEmployeeDetailByCompanyId(_companyId: string) {
    try {
      const empPosition = await this.employeeRepository
        .createQueryBuilder('emp')
        .select('emp._id', 'userId')
        .addSelect('emp.company_id', 'companyId')
        .addSelect('pp.position_title', 'positionTitle')
        .addSelect('pp._id', 'positionId')
        .addSelect('get_employee_assignment_id(emp._id)', 'id')
        .addSelect('get_employee_assignment(emp._id)', 'name')
        .addSelect('get_employee_fullname(emp._id)', 'employeeFullName')
        .addSelect('get_user_role(emp._id)', 'userRole')
        .innerJoin('plantilla_positions', 'pp', 'pp.employee_id_fk = emp._id')
        .where('emp.company_id = :_companyId', { _companyId })
        .getRawOne();
      const { id, name, userId, employeeFullName, companyId, positionId, positionTitle, userRole } = empPosition;

      const employeePortalDetails = await lastValueFrom(this.clientAuthn.send({ msg: 'get_employee_portal_details' }, userId));

      return {
        userId,
        companyId,
        employeeFullName,
        photoUrl: employeePortalDetails.photoUrl,
        assignment: { id, name, positionId, positionTitle },
        userRole,
      };
    } catch (error) {}
  }

  async getEmployeeDetailByCompanyIdMS(_companyId: string) {
    try {
      const empPosition = await this.employeeRepository
        .createQueryBuilder('emp')
        .select('emp._id', 'userId')
        .addSelect('emp.company_id', 'companyId')
        .addSelect('pp.position_title', 'positionTitle')
        .addSelect('pp._id', 'positionId')
        .addSelect('get_employee_assignment_id(emp._id)', 'id')
        .addSelect('get_employee_assignment(emp._id)', 'name')
        .addSelect('get_employee_fullname2(emp._id)', 'employeeFullName')
        .addSelect('get_employee_fullname(emp._id)', 'employeeFullNameFirst')
        .addSelect('get_user_role(emp._id)', 'userRole')
        .innerJoin('plantilla_positions', 'pp', 'pp.employee_id_fk = emp._id')
        .where('emp.company_id = :_companyId', { _companyId })
        .getRawOne();
      const { id, name, userId, employeeFullName, companyId, positionId, positionTitle, userRole } = empPosition;

      const photoUrl = await this.getEmployeePhotoUrlFromPortal(userId);
      return {
        userId,
        companyId,
        employeeFullName,
        photoUrl,
        assignment: { id, name, positionId, positionTitle },
        userRole,
      };
    } catch (error) {
      throw new RpcException('Employee not found. but not sure. ');
    }
  }

  async getCustomGroupsUnassignedJobOrderCOSMember(employeeIds: string[]) {
    let unassignedEmployees;
    if (employeeIds.length === 0) {
      unassignedEmployees = await this.entityRepository.query(
        `
        SELECT 
          emp._id employeeId,
          emp.company_id companyId,
          get_employee_fullname2(emp._id) fullName,
          pp.position_title positionTitle,
          get_employee_assignment(emp._id) assignment 
        FROM employees emp INNER JOIN plantilla_positions pp ON 
        emp._id = pp.employee_id_fk WHERE nature_of_appointment = 'contract of service' OR nature_of_appointment = 'job order' 
        ORDER BY get_employee_fullname2(emp._id) ASC
      `,
      );
    } else
      unassignedEmployees = await this.entityRepository.query(
        `
      SELECT 
        emp._id employeeId,
        emp.company_id companyId,
        get_employee_fullname2(emp._id) fullName,
        pp.position_title positionTitle,
        get_employee_assignment(emp._id) assignment 
      FROM employees emp INNER JOIN plantilla_positions pp ON 
      emp._id = pp.employee_id_fk WHERE emp._id NOT IN (?) AND (nature_of_appointment = 'contract of service' OR nature_of_appointment = 'job order') 
      ORDER BY get_employee_fullname2(emp._id) ASC
    `,
        [employeeIds],
      );

    return unassignedEmployees;
  }

  async getCompanyIdsByOrgId(orgId: string) {
    try {
      return (await this.entityRepository.query(`CALL sp_get_employees_company_id_under_org_id(?);`, [orgId]))[0];
    } catch (error) {
      throw new RpcException(error);
    }
  }

  async getCustomGroupsUnassignedRankFileMember(employeeIds: string[]) {
    let unassignedEmployees;
    if (employeeIds.length === 0) {
      unassignedEmployees = await this.entityRepository.query(
        `
        SELECT 
          emp._id employeeId,
          emp.company_id companyId,
          get_employee_fullname2(emp._id) fullName,
          pp.position_title positionTitle,
          get_employee_assignment(emp._id) assignment 
        FROM employees emp INNER JOIN plantilla_positions pp ON 
        emp._id = pp.employee_id_fk WHERE nature_of_appointment = 'casual' OR nature_of_appointment = 'permanent' 
        ORDER BY get_employee_fullname2(emp._id) ASC
      `,
      );
    } else
      unassignedEmployees = await this.entityRepository.query(
        `
      SELECT 
        emp._id employeeId,
        emp.company_id companyId,
        get_employee_fullname2(emp._id) fullName,
        pp.position_title positionTitle,
        get_employee_assignment(emp._id) assignment 
      FROM employees emp INNER JOIN plantilla_positions pp ON 
      emp._id = pp.employee_id_fk WHERE emp._id NOT IN (?) AND (nature_of_appointment = 'casual' OR nature_of_appointment = 'permanent') 
      ORDER BY get_employee_fullname2(emp._id) ASC
    `,
        [employeeIds],
      );

    return unassignedEmployees;
  }

  async getCustomGroupsAssignedMember(employeeIds: string[]) {
    let assignedEmployees;
    if (employeeIds.length === 0) return [];
    else
      assignedEmployees = await this.entityRepository.query(
        `
      SELECT 
        emp._id employeeId,
        emp.company_id companyId,
        get_employee_fullname2(emp._id) fullName,
        pp.position_title positionTitle,
        get_employee_assignment(emp._id) assignment 
      FROM employees emp INNER JOIN plantilla_positions pp ON 
      emp._id = pp.employee_id_fk WHERE emp._id IN (?) ORDER BY get_employee_fullname2(emp._id) ASC;
    `,
        [employeeIds],
      );

    return assignedEmployees;
  }

  async getEmployeeDetailsEMS(_id: string) {
    const empPosition = await this.employeeRepository
      .createQueryBuilder('emp')
      .select('emp._id', 'userId')
      .addSelect('emp.company_id', 'companyId')
      .addSelect('first_name', 'firstName')
      .addSelect('middle_name', 'middleName')
      .addSelect('last_name', 'lastName')
      .addSelect('name_extension', 'nameExtension')
      .addSelect('pp.position_title', 'positionTitle')
      .addSelect('pp._id', 'positionId')
      .addSelect('get_leave_form_assignment(pp._id)', 'name')
      .addSelect("CONCAT('₱ ',FORMAT(get_salary_grade_amount(pp.salary_grade_id_fk),2))", 'salary')
      .addSelect('get_employee_assignment_id(emp._id)', 'id')
      .addSelect('get_user_role(emp._id)', 'userRole')
      .innerJoin('plantilla_positions', 'pp', 'pp.employee_id_fk = emp._id')
      .where('emp._id = :_id', { _id })
      .getRawOne();

    const employeePortalDetails = await lastValueFrom(this.clientAuthn.send({ msg: 'get_employee_portal_details' }, _id));

    const { id, name, userId, companyId, positionId, positionTitle, userRole, salary, firstName, middleName, lastName, nameExtension } = empPosition;
    return {
      userId,
      companyId,
      firstName,
      middleName,
      lastName,
      nameExtension,
      photoUrl: employeePortalDetails.photoUrl,
      assignment: { id, name, positionId, positionTitle, salary },
      userRole,
    };
  }

  async getEmployeeNameByIdForEmpMonitoring(ids: { employeeId: string; supervisorId: string }) {
    let _employeeId = '';
    let _supervisorId = '';
    try {
      const { employeeId, supervisorId } = ids;
      _employeeId = employeeId;
      _supervisorId = supervisorId;
      const employeeSignature = await this.getEmployeeSignature(employeeId);
      const supervisorSignature = await this.getEmployeeSignature(supervisorId);
      const employeeName = (await this.getEmployeeNameById(employeeId)).fullName;
      const supervisorName = (await this.getEmployeeNameById(supervisorId)).fullName;
      return { employeeName, employeeSignature, supervisorName, supervisorSignature };
    } catch (error) {
      console.log(_employeeId, ' ', _supervisorId);
      console.log(error);
      throw new RpcException('Employee not found');
    }
  }

  async getEmployeeSignature(_id: string) {
    try {
      return (await this.entityRepository.findOne({ select: ['signatureUrl'], where: { _id } })).signatureUrl;
    } catch (error) {
      throw new HttpException(error.message, error.status);
    }
  }

  async getCompanyIdByEmployeeId(employeeId: string) {
    return await this.employeeRepository.findOne({ where: { _id: employeeId }, select: ['companyId'] });
  }

  async getAllManagers() {
    return await this.entityRepository.query(`
      SELECT emp._id, get_employee_fullname2(emp._id) fullName FROM employees emp 
      INNER JOIN plantilla_positions pp ON pp.employee_id_fk = emp._id
      INNER JOIN salary_grade sg ON sg._id = pp.salary_grade_id_fk 
      WHERE sg.salary_grade >= 20 ORDER BY get_employee_fullname2(emp._id) ASC;
    `);
  }

  /**
   * Managers (SG 24 and up) and officers-in-charge who can receive L&D slot distributions.
   * Excludes separated employees: latest NOSI/NOSA record is 'inactive' (retirement, resignation, death, ...)
   * with an effectivity date on or before today.
   */
  async getAllManagersForLnd() {
    const managers = await this.entityRepository.query(`
    SELECT employeeId, fullName FROM ((SELECT emp._id employeeId, get_employee_fullname2(emp._id) fullName FROM employees emp 
      INNER JOIN plantilla_positions pp ON pp.employee_id_fk = emp._id
      INNER JOIN salary_grade sg ON sg._id = pp.salary_grade_id_fk 
    WHERE sg.salary_grade >= 24 ORDER BY get_employee_fullname2(emp._id) ASC)
    UNION (
      SELECT employee_id_fk employeeId, get_employee_fullname2(employee_id_fk) fullName FROM officer_in_charge oic
    )) managers
    WHERE NOT EXISTS (
      SELECT 1 FROM nosi_nosa nn
       WHERE nn.employee_id_fk = managers.employeeId
         AND nn.status = 'inactive'
         AND nn.effectivity_date <= CURDATE()
         AND nn.effectivity_date = (SELECT MAX(nn2.effectivity_date) FROM nosi_nosa nn2 WHERE nn2.employee_id_fk = managers.employeeId)
    )
    ORDER BY fullName ASC;
    `);
    return managers;
  }

  async getEmployeePhotoUrl(employeeId: string) {
    try {
      const employeePortalDetails = await lastValueFrom(this.clientAuthn.send({ msg: 'get_employee_portal_details' }, employeeId));
      const { photoUrl } = employeePortalDetails;
      return photoUrl;
    } catch (error) {
      throw new InternalServerErrorException();
    }
  }

  async getEmployeesByNatureOfAppointmentAndEmployeeId(natureOfAppointment: string, employeeId: string) {
    let empPositions;
    if (employeeId !== null && employeeId !== '' && typeof employeeId !== 'undefined') {
      empPositions = await this.employeeRepository
        .createQueryBuilder('emp')
        .select('emp._id', 'employeeId')
        .addSelect('emp.company_id', 'companyId')
        .addSelect('get_employee_fullname2(emp._id)', 'fullName')
        .addSelect('emp.first_name', 'firstName')
        .addSelect('emp.middle_name', 'middleName')
        .addSelect('emp.last_name', 'lastName')
        .addSelect('emp.name_extension', 'nameExt')
        .addSelect('pp.position_title', 'positionTitle')
        .addSelect('pp._id', 'positionId')
        .addSelect('pp.nature_of_appointment', 'natureOfAppointment')
        .addSelect('get_employee_assignment_id(emp._id)', 'id')
        .addSelect('get_employee_assignment(emp._id)', 'name')
        .innerJoin('plantilla_positions', 'pp', 'pp.employee_id_fk = emp._id')
        .orderBy('get_employee_fullname2(emp._id)', 'ASC')
        .where(`pp.position_title<>'Chairman' AND emp._id= :employeeId`, { employeeId })
        .getRawMany();
    } else if (typeof employeeId === 'undefined' && natureOfAppointment !== null && natureOfAppointment !== '') {
      empPositions = await this.employeeRepository
        .createQueryBuilder('emp')
        .select('emp._id', 'employeeId')
        .addSelect('emp.company_id', 'companyId')
        .addSelect('get_employee_fullname2(emp._id)', 'fullName')
        .addSelect('emp.first_name', 'firstName')
        .addSelect('emp.middle_name', 'middleName')
        .addSelect('emp.last_name', 'lastName')
        .addSelect('emp.name_extension', 'nameExt')
        .addSelect('pp.position_title', 'positionTitle')
        .addSelect('pp._id', 'positionId')
        .addSelect('pp.nature_of_appointment', 'natureOfAppointment')
        .addSelect('get_employee_assignment_id(emp._id)', 'id')
        .addSelect('get_employee_assignment(emp._id)', 'name')
        .innerJoin('plantilla_positions', 'pp', 'pp.employee_id_fk = emp._id')
        .orderBy('get_employee_fullname2(emp._id)', 'ASC')
        .where(`pp.position_title<>'Chairman' AND nature_of_appointment = :natureOfAppointment`, { natureOfAppointment })
        .getRawMany();
    } else if (typeof employeeId === 'undefined' && natureOfAppointment === '') {
      empPositions = await this.employeeRepository
        .createQueryBuilder('emp')
        .select('emp._id', 'employeeId')
        .addSelect('emp.company_id', 'companyId')
        .addSelect('get_employee_fullname2(emp._id)', 'fullName')
        .addSelect('emp.first_name', 'firstName')
        .addSelect('emp.middle_name', 'middleName')
        .addSelect('emp.last_name', 'lastName')
        .addSelect('emp.name_extension', 'nameExt')
        .addSelect('pp.position_title', 'positionTitle')
        .addSelect('pp._id', 'positionId')
        .addSelect('pp.nature_of_appointment', 'natureOfAppointment')
        .addSelect('get_employee_assignment_id(emp._id)', 'id')
        .addSelect('get_employee_assignment(emp._id)', 'name')
        .innerJoin('plantilla_positions', 'pp', 'pp.employee_id_fk = emp._id')
        .orderBy('get_employee_fullname2(emp._id)', 'ASC')
        .where(`pp.position_title<>'Chairman'`, {})
        .getRawMany();
    }

    const _empPositions = await Promise.all(
      empPositions.map(async (empPosition) => {
        const { id, name, userId, companyId, fullName, firstName, middleName, lastName, positionTitle, nameExt, employeeId, natureOfAppointment, positionId } = empPosition;
        let avatarUrl = null;
        const { officeName, divisionName, departmentName } = (await this.entityRepository.query(`CALL sp_get_office_department_division(?);`, [id]))[0][0];

        const employeeSchedule = await lastValueFrom(this.clientEms.send('get_employee_schedule', employeeId));

        try {
          const employeePortalDetails = await lastValueFrom(this.clientAuthn.send({ msg: 'get_employee_portal_details' }, employeeId));
          const { photoUrl } = employeePortalDetails;
          avatarUrl = photoUrl;
        } catch {
          avatarUrl = null;
        }
        return {
          employmentDetails: {
            employeeId,
            userId,
            companyId,
            positionTitle,
            assignment: { id, name, divisionName, departmentName, officeName },
            positionId,
            scheduleBase: employeeSchedule.schedule.scheduleBase,
            natureOfAppointment,
            avatarUrl,
          },
          personalDetails: { fullName, firstName, middleName, lastName, nameExt },
        };
      }),
    );
    return _empPositions;
  }

  async getEmployeeSchedule(employeeId: string) {
    try {
      const employeeSchedule = await this.entityRepository.query(
        `
        SELECT 
           s.schedule_id id,
           s.name scheduleName, 
           s.schedule_type scheduleType, 
           s.time_in timeIn,
           s.lunch_out lunchOut,
           s.lunch_in lunchIn, 
           s.time_out timeOut, 
           s.shift shift,
           s.schedule_base scheduleBase,
           DATE_FORMAT(emr.date_from,'%Y-%m-%d') dateFrom,
           DATE_FORMAT(emr.date_to,'%Y-%m-%d') dateTo,
           GROUP_CONCAT(emrs.rest_day SEPARATOR ', ') restDaysNumbers,
           GROUP_CONCAT(employee_monitoring.get_weekday((emrs.rest_day - 1)) SEPARATOR ', ') restDaysNames 
       FROM employee_monitoring.employee_schedule es 
       INNER JOIN employee_monitoring.schedule s ON s.schedule_id = es.schedule_id_fk 
       LEFT JOIN employee_monitoring.employee_rest_day emr ON emr.employee_id_fk = es.employee_id_fk 
       INNER JOIN employee_monitoring.employee_rest_days emrs ON emr.employee_rest_day_id = emrs.employee_rest_day_id_fk  
       WHERE emr.employee_id_fk = ? GROUP BY s.schedule_id,es.created_at,dateFrom,dateTo ORDER BY DATE_FORMAT(emr.date_from,'%Y-%m-%d') 
       DESC LIMIT 1
 `,
        [employeeId],
      );
      return employeeSchedule.length > 0 ? employeeSchedule[0] : null;
    } catch (error) {
      return null;
    }
  }

  /** photo (Employee Portal profile) and signature file names of an employee */
  async getEmployeePhotoAndSignature(employeeId: string) {
    const portal = process.env.PORTAL_DB_NAME ?? '';
    const [employee] = await this.entityRepository.query(
      `SELECT e._id employeeId, e.signature_url signatureUrl, pe.photo_url photoUrl, pe.employee_id portalEmployeeId
         FROM employees e LEFT JOIN ${portal}employees pe ON pe.user_id_fk = e._id
        WHERE e._id = ?;`,
      [employeeId],
    );
    if (!employee) throw new HttpException('Employee not found.', HttpStatus.NOT_FOUND);
    return {
      employeeId,
      photoUrl: employee.photoUrl ?? null,
      signatureUrl: employee.signatureUrl ?? null,
      hasPortalAccount: !!employee.portalEmployeeId,
    };
  }

  /**
   * Saves an uploaded photo / signature in the image server folder (0755) and stores the file name:
   * photo -> portal_prod.employees.photo_url (600 x 600 .jpg, JASSEM-TALIB.jpg),
   * signature -> hris_prod.employees.signature_url (600 x 600 .png, JASSEM-TALIB-SIGNATURE.png).
   * JPG / PNG (checked from the file content), at most 5 MB. Name: first + last name + extension (JUAN-DELA-CRUZ-JR.jpg).
   * The employee's previous file is deleted (not a default image, not used by another employee).
   */
  async uploadEmployeeImage(employeeId: string, kind: EmployeeImageKind, file?: { buffer?: Buffer; size?: number }) {
    if (!file || !file.buffer || !file.buffer.length) throw new HttpException('Please choose an image file.', HttpStatus.BAD_REQUEST);
    if ((file.size ?? file.buffer.length) > MAX_IMAGE_BYTES) throw new HttpException('The image must be 5 MB or smaller.', HttpStatus.BAD_REQUEST);
    if (!detectImageExtension(file.buffer)) throw new HttpException('Only JPG or PNG images can be uploaded.', HttpStatus.BAD_REQUEST);

    const portal = process.env.PORTAL_DB_NAME ?? '';
    const [employee] = await this.entityRepository.query(
      `SELECT e.company_id companyId, e.first_name firstName, e.last_name lastName, e.name_extension nameExtension,
              e.signature_url signatureUrl, pe.employee_id portalEmployeeId, pe.photo_url photoUrl
         FROM employees e LEFT JOIN ${portal}employees pe ON pe.user_id_fk = e._id
        WHERE e._id = ?;`,
      [employeeId],
    );
    if (!employee) throw new HttpException('Employee not found.', HttpStatus.NOT_FOUND);
    if (kind === 'photo' && !employee.portalEmployeeId)
      throw new HttpException('The employee has no Employee Portal profile for the photo.', HttpStatus.BAD_REQUEST);

    if (!employee.firstName || !employee.lastName) throw new HttpException('The employee has no first / last name for the file name.', HttpStatus.BAD_REQUEST);

    let image: Buffer;
    try {
      image = await toEmployeeImage(kind, file.buffer);
    } catch (error) {
      throw new HttpException('The image could not be read. Please use a JPG or PNG file.', HttpStatus.BAD_REQUEST);
    }

    const fileName = employeeImageFileName(kind, employee);
    const directory = IMAGE_UPLOAD_DIR();
    const filePath = join(directory, fileName);
    // written to a temporary file, then renamed over the old one: an existing file of the same name that was copied in
    // by another user (e.g. root, so hrms-api cannot write into it) is still replaced, since the folder is writable
    const tempPath = join(directory, `.${fileName}.${process.pid}.${Date.now()}.tmp`);
    try {
      await fs.mkdir(directory, { recursive: true });
      await fs.writeFile(tempPath, image, { mode: IMAGE_FILE_MODE });
      await fs.chmod(tempPath, IMAGE_FILE_MODE); // the umask may have removed bits on write
      await fs.rename(tempPath, filePath);
    } catch (error) {
      await fs.unlink(tempPath).catch(() => null);
      new Logger('EmployeeImageUpload').error(`cannot write ${filePath}: ${error.code ?? ''} ${error.message}`);
      throw new HttpException(
        `The image could not be saved on the server (${error.code ?? error.message}): ${directory} must be writable by the hrms-api user.`,
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }

    if (kind === 'photo') await this.entityRepository.query(`UPDATE ${portal}employees SET photo_url = ? WHERE user_id_fk = ?;`, [fileName, employeeId]);
    else await this.entityRepository.query(`UPDATE employees SET signature_url = ? WHERE _id = ?;`, [fileName, employeeId]);

    // the old photo / signature (e.g. ABAN.jpg) is deleted, unless it is a default image or another employee uses it
    const previousFile = kind === 'photo' ? employee.photoUrl : employee.signatureUrl;
    let replacedFile: string | null = null;
    if (isReplaceableImageFile(previousFile, fileName)) {
      const [{ n }] = await this.entityRepository.query(
        `SELECT (SELECT COUNT(*) FROM ${portal}employees WHERE photo_url = ?) + (SELECT COUNT(*) FROM employees WHERE signature_url = ?) n;`,
        [previousFile, previousFile],
      );
      if (Number(n) === 0) {
        try {
          await fs.unlink(join(directory, previousFile));
          replacedFile = previousFile;
        } catch {
          // already gone or not deletable: the new file is saved either way
        }
      }
    }

    return { employeeId, kind, fileName, replacedFile, ...(kind === 'photo' ? { photoUrl: fileName } : { signatureUrl: fileName }) };
  }

  async getEmployeePhotoUrlFromPortal(employeeId: string) {
    try {
      const photoUrl = await this.entityRepository.query(
        `
        SELECT photo_url photoUrl FROM ${process.env.PORTAL_DB_NAME}employees WHERE user_id_fk = ?;
        `,
        [employeeId],
      );
      return photoUrl.length > 0 ? photoUrl[0].photoUrl : null;
    } catch (error) {
      return null;
    }
  }

  /**
   * Employee lists (EMS and RSP "Employees" pages) are slow to build (assignment, schedule and photo per employee),
   * so they are cached in memory. The cache is cleared when an employee is added (registration), edited or separated
   * (EmployeeListCacheMiddleware: changes to employees, 201, NOSI/NOSA, plantilla, assignments); ?refresh=true
   * rebuilds a list on demand. Requests while a list is being built share the same build.
   */
  private static employeeListCache = new Map<'active' | 'inactive', Promise<unknown[]>>();

  /** runs an "add employee" action; the employee lists are rebuilt on the next request once it succeeds */
  private async withEmployeeListCacheCleared<T>(action: () => Promise<T>): Promise<T> {
    const result = await action();
    EmployeesService.clearEmployeeListCache();
    return result;
  }

  static clearEmployeeListCache() {
    EmployeesService.employeeListCache.clear();
  }

  private cachedEmployeeList(key: 'active' | 'inactive', load: () => Promise<unknown[]>, refresh = false) {
    const cache = EmployeesService.employeeListCache;
    if (refresh || !cache.has(key)) {
      const build = load().catch((error) => {
        // a failed build is not kept
        if (cache.get(key) === build) cache.delete(key);
        throw error;
      });
      cache.set(key, build);
    }
    return cache.get(key);
  }

  /**
   * Separates an employee: adds the 'inactive' NOSI/NOSA record (status inactive + reason) on the effectivity date,
   * with the current position, salary grade / daily rate. The service record, Active / Inactive Roll, EMS leave and
   * attendance rules all read this record. The plantilla position stays linked (history), as with earlier separations.
   */
  async separateEmployee(dto: { employeeId: string; separationType: string; lastWorkingDay: string; terminationEffectivity: string; remarks?: string }) {
    const reasons: Record<string, string> = {
      resignation: 'resignation',
      'mandatory retirement': 'mandatory_retirement',
      'optional retirement': 'optional_retirement',
      retirement: 'optional_retirement',
      'dismissal/termination': 'dismissal',
      dismissal: 'dismissal',
      death: 'death',
      'end of contract': 'end_of_contract',
      'expiration of appointment': 'expiration_of_appointment',
    };
    const { employeeId, separationType, lastWorkingDay, terminationEffectivity } = dto ?? ({} as typeof dto);
    const reason = reasons[String(separationType ?? '').trim().toLowerCase()];
    if (!employeeId) throw new HttpException('Employee is required.', HttpStatus.BAD_REQUEST);
    if (!reason) throw new HttpException('Select a valid separation type.', HttpStatus.BAD_REQUEST);
    const isDate = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(String(d ?? ''));
    if (!isDate(lastWorkingDay) || !isDate(terminationEffectivity))
      throw new HttpException('Last working day and termination effectivity are required.', HttpStatus.BAD_REQUEST);
    if (lastWorkingDay > terminationEffectivity)
      throw new HttpException('The last working day cannot be after the termination effectivity.', HttpStatus.BAD_REQUEST);

    const q = (sql: string, params: unknown[]) => this.employeeRepository.query(sql, params);
    const [employee] = await q(
      `SELECT emp._id employeeId, pp._id positionId, pp.nature_of_appointment natureOfAppointment
         FROM employees emp LEFT JOIN plantilla_positions pp ON pp.employee_id_fk = emp._id WHERE emp._id = ?;`,
      [employeeId],
    );
    if (!employee) throw new HttpException('Employee not found.', HttpStatus.NOT_FOUND);

    const [latest] = await q(
      `SELECT _id, status, DATE_FORMAT(effectivity_date, '%Y-%m-%d') effectivityDate, position_id_fk positionId,
              actual_salary_grade_id_fk actualSalaryGradeId, adjusted_salary_grade_id_fk adjustedSalaryGradeId, rate, is_per_piece isPerPiece
         FROM nosi_nosa WHERE employee_id_fk = ? ORDER BY effectivity_date DESC, created_at DESC LIMIT 1;`,
      [employeeId],
    );
    if (latest?.status === 'inactive')
      throw new HttpException(`The employee is already separated (effective ${latest.effectivityDate}).`, HttpStatus.CONFLICT);
    if (latest && terminationEffectivity < latest.effectivityDate)
      throw new HttpException(
        `The termination effectivity must be on or after the employee's latest NOSI/NOSA (${latest.effectivityDate}).`,
        HttpStatus.BAD_REQUEST,
      );

    const remarks = [`Last working day ${lastWorkingDay}`, dto.remarks?.trim()].filter(Boolean).join('; ').slice(0, 255);
    await q(
      `INSERT INTO nosi_nosa (_id, employee_id_fk, position_id_fk, actual_salary_grade_id_fk, adjusted_salary_grade_id_fk,
                              rate, is_per_piece, effectivity_date, status, inactive_reason, remarks)
       VALUES (UUID(), ?, ?, ?, ?, ?, ?, ?, 'inactive', ?, ?);`,
      [
        employeeId,
        latest?.positionId ?? employee.positionId ?? null,
        latest?.actualSalaryGradeId ?? null,
        latest?.adjustedSalaryGradeId ?? null,
        latest?.rate ?? null,
        latest?.isPerPiece ?? 0,
        terminationEffectivity,
        reason,
        remarks,
      ],
    );
    EmployeesService.clearEmployeeListCache();
    // portal access: job order switches once the separation takes effect (now if already in effect, else by the job);
    // permanent / casual keep their login to file Terminal Leave and switch after filing it (job)
    const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10); // Asia/Manila
    const isJobOrder = employee.natureOfAppointment !== 'permanent' && employee.natureOfAppointment !== 'casual';
    const portalAccount = isJobOrder && terminationEffectivity <= today ? await this.setInactivePortalAccess(employeeId) : null;
    return { employeeId, separationType, inactiveReason: reason, lastWorkingDay, terminationEffectivity, remarks, portalAccount };
  }

  /**
   * Employee Portal access of a separated employee: email lastname+ext@gscwd.app (a number is added if another
   * account already has it), password firstname+ext@employeeno. Returns the new email, or null without a portal account.
   */
  async setInactivePortalAccess(employeeId: string) {
    const portal = process.env.PORTAL_DB_NAME ?? '';
    const [employee] = await this.employeeRepository.query(
      `SELECT first_name firstName, last_name lastName, name_extension nameExtension, company_id companyId FROM employees WHERE _id = ?;`,
      [employeeId],
    );
    const [user] = await this.employeeRepository.query(`SELECT email FROM ${portal}users WHERE user_id = ?;`, [employeeId]);
    if (!employee || !user) return null;
    const { emailLocal, password } = inactivePortalCredentials(employee.firstName, employee.lastName, employee.companyId, employee.nameExtension);
    let email = `${emailLocal}@gscwd.app`;
    for (let n = 2; ; n++) {
      const [taken] = await this.employeeRepository.query(`SELECT 1 x FROM ${portal}users WHERE email = ? AND user_id <> ? LIMIT 1;`, [email, employeeId]);
      if (!taken) break;
      email = `${emailLocal}${n}@gscwd.app`;
    }
    await this.employeeRepository.query(`UPDATE ${portal}users SET email = ?, password = ? WHERE user_id = ?;`, [email, await argon.hash(password), employeeId]);
    return email;
  }

  /**
   * Hourly (at :10): separations in effect get the inactive portal access —
   * job order (and anyone without a permanent / casual position) right away; permanent / casual once a
   * Terminal Leave has been filed (any status except cancelled), so they can still log in to file it.
   */
  @Cron('0 10 * * * *', { timeZone: 'Asia/Manila' })
  async applyInactivePortalAccess() {
    const portal = process.env.PORTAL_DB_NAME ?? '';
    const ems = process.env.EMS_DB_NAME ?? 'employee_monitoring.';
    try {
      const rows = await this.employeeRepository.query(
        `SELECT u.user_id employeeId FROM ${portal}users u
          INNER JOIN employees e ON e._id = u.user_id
          LEFT JOIN plantilla_positions pp ON pp.employee_id_fk = e._id
          WHERE is_active_employee(e._id, CURDATE()) = 0 AND u.email NOT LIKE '%@gscwd.app'
            AND (IFNULL(pp.nature_of_appointment, '') NOT IN ('permanent', 'casual')
                 OR EXISTS (SELECT 1 FROM ${ems}leave_application la
                              LEFT JOIN ${ems}leave_benefits lb ON lb.leave_benefits_id = la.leave_benefits_id_fk
                             WHERE la.employee_id_fk = e._id AND la.deleted_at IS NULL AND la.status <> 'cancelled'
                               AND (la.is_terminal_leave = 1 OR lb.leave_name = 'Terminal Leave')));`,
      );
      for (const r of rows) await this.setInactivePortalAccess(r.employeeId);
      if (rows.length) Logger.log(`Inactive portal access set for ${rows.length} separated employee(s)`, 'EmployeesService');
    } catch (error) {
      Logger.error(`Inactive portal access job failed: ${error?.message}`, 'EmployeesService');
    }
  }

  /**
   * Which employees a signed-in user may see on the Active / Inactive Roll.
   * null = everyone (super user, HR personnel: Human Resource Department and its divisions; env HR_DEPARTMENT_CODE).
   * Otherwise the org unit ids the user may see: their own assignment and every unit under it, plus units they are OIC of.
   */
  async getVisibleAssignmentIds(user: { _id?: string; employeeId?: string; isSuperUser?: boolean } | undefined): Promise<Set<string> | null> {
    if (!user || user.isSuperUser) return null;
    const employeeId = user.employeeId ?? user._id;
    if (!employeeId) return new Set();
    const hrCode = process.env.HR_DEPARTMENT_CODE || 'HRD';
    const q = (sql: string, params: unknown[]) => this.employeeRepository.query(sql, params) as Promise<Record<string, string>[]>;

    const hr = await q(
      `SELECT 1 isHr FROM plantilla_positions pp
        WHERE pp.employee_id_fk = ? AND (
          EXISTS (SELECT 1 FROM department_positions dpp INNER JOIN departments dp ON dp._id = dpp.department_id_fk
                   WHERE dpp.position_id_fk = pp._id AND dp.code = ?)
          OR EXISTS (SELECT 1 FROM division_positions dvp INNER JOIN divisions dv ON dv._id = dvp.division_id_fk
                     INNER JOIN departments dp ON dp._id = dv.department_id_fk
                   WHERE dvp.position_id_fk = pp._id AND dp.code = ?))
        LIMIT 1;`,
      [employeeId, hrCode, hrCode],
    );
    if (hr.length > 0) return null;

    const roots = new Set<string>();
    const own = (await q(`SELECT get_employee_assignment_id(?) id;`, [employeeId]))[0]?.id;
    if (own) roots.add(own);
    for (const r of await q(
      `SELECT _id id FROM office WHERE oic_employee_id_fk = ?
       UNION SELECT _id FROM departments WHERE oic_employee_id_fk = ?
       UNION SELECT _id FROM divisions WHERE oic_employee_id_fk = ?;`,
      [employeeId, employeeId, employeeId],
    ))
      roots.add(r.id);
    if (roots.size === 0) return roots;

    const ids = new Set(roots);
    const rootList = [...roots];
    const departments = await q(`SELECT _id id FROM departments WHERE office_id_fk IN (?);`, [rootList]);
    departments.forEach((d) => ids.add(d.id));
    const divisions = await q(`SELECT _id id FROM divisions WHERE department_id_fk IN (?);`, [[...ids]]);
    divisions.forEach((d) => ids.add(d.id));
    return ids;
  }

  /** filters a roll (active / inactive) to what the signed-in user may see */
  async scopeEmployeeRoll<T>(list: T[], user: { _id?: string; employeeId?: string; isSuperUser?: boolean } | undefined) {
    const ids = await this.getVisibleAssignmentIds(user);
    if (ids === null) return list;
    return (list ?? []).filter((row) => {
      const assignment = (row as { employmentDetails?: { assignment?: { id?: string } } })?.employmentDetails?.assignment;
      return !!assignment?.id && ids.has(assignment.id);
    });
  }

  async getAllEmployees(refresh = false) {
    return await this.cachedEmployeeList('active', () => this.loadAllEmployees(), refresh);
  }

  async getAllInactiveEmployees(refresh = false) {
    return await this.cachedEmployeeList('inactive', () => this.loadAllInactiveEmployees(), refresh);
  }

  private async loadAllEmployees() {
    try {
      const empPositions = await this.employeeRepository
        .createQueryBuilder('emp')
        .select('emp._id', 'employeeId')
        .addSelect('emp.company_id', 'companyId')
        .addSelect('get_employee_fullname2(emp._id)', 'fullName')
        .addSelect('emp.first_name', 'firstName')
        .addSelect('emp.middle_name', 'middleName')
        .addSelect('emp.last_name', 'lastName')
        .addSelect('emp.name_extension', 'nameExt')
        .addSelect('pp.position_title', 'positionTitle')
        .addSelect('pp._id', 'positionId')
        .addSelect('pp.nature_of_appointment', 'natureOfAppointment')
        .addSelect('get_employee_assignment_id(emp._id)', 'id')
        .addSelect('get_employee_assignment(emp._id)', 'name')
        .addSelect('is_ta(emp._id)', 'isTa')
        .addSelect(`if(is_ta(emp._id)=1,get_actual_employee_assignment(emp._id),'N/A')`, 'actualAssignment')
        .innerJoin('plantilla_positions', 'pp', 'pp.employee_id_fk = emp._id')
        .orderBy('get_employee_fullname2(emp._id)', 'ASC')
        .where(`pp.position_title<>'Chairman'`, {})
        .andWhere(
          `NOT EXISTS (
          SELECT 1 FROM nosi_nosa nn
          WHERE nn.employee_id_fk = emp._id
          AND nn.status = 'inactive'
        )`,
        )
        .getRawMany();

      const _empPositions = await Promise.all(
        empPositions.map(async (empPosition) => {
          const {
            id,
            name,
            userId,
            companyId,
            fullName,
            firstName,
            middleName,
            lastName,
            positionTitle,
            nameExt,
            employeeId,
            natureOfAppointment,
            positionId,
            isTa,
            actualAssignment,
          } = empPosition;

          const { officeName, divisionName, departmentName } = (await this.entityRepository.query(`CALL sp_get_office_department_division(?);`, [id]))[0][0];
          const employeeSchedule = await this.getEmployeeSchedule(employeeId);
          const avatarUrl = await this.getEmployeePhotoUrlFromPortal(employeeId);

          return {
            employmentDetails: {
              employeeId,
              userId,
              companyId,
              positionTitle,
              assignment: { id, name, divisionName, departmentName, officeName, isTa, actualAssignment },
              positionId,
              scheduleBase: employeeSchedule ? employeeSchedule.scheduleBase : null,
              natureOfAppointment,
              avatarUrl,
            },
            personalDetails: { fullName, firstName, middleName, lastName, nameExt },
          };
        }),
      );
      return _empPositions;
    } catch (error) {
      throw new NotFoundException(error.message);
    }
  }

  /**
   * @description Returns all employees who have at least one nosi_nosa record
   * with status = 'inactive'. A single inactive nosi_nosa entry, at any
   * effectivity_date, permanently marks the employee as inactive here —
   * a later non-inactive entry does not reverse it.
   */
  private async loadAllInactiveEmployees() {
    try {
      const empPositions = await this.employeeRepository
        .createQueryBuilder('emp')
        .select('emp._id', 'employeeId')
        .addSelect('emp.company_id', 'companyId')
        .addSelect('get_employee_fullname2(emp._id)', 'fullName')
        .addSelect('emp.first_name', 'firstName')
        .addSelect('emp.middle_name', 'middleName')
        .addSelect('emp.last_name', 'lastName')
        .addSelect('emp.name_extension', 'nameExt')
        .addSelect('pp.position_title', 'positionTitle')
        .addSelect('pp._id', 'positionId')
        .addSelect('pp.nature_of_appointment', 'natureOfAppointment')
        .addSelect('get_employee_assignment_id(emp._id)', 'id')
        .addSelect('get_employee_assignment(emp._id)', 'name')
        .addSelect('is_ta(emp._id)', 'isTa')
        .addSelect(`if(is_ta(emp._id)=1,get_actual_employee_assignment(emp._id),'N/A')`, 'actualAssignment')
        .addSelect(
          `(SELECT DATE_FORMAT(nn.effectivity_date, '%Y-%m-%d') FROM nosi_nosa nn WHERE nn.employee_id_fk = emp._id AND nn.status = 'inactive' ORDER BY nn.effectivity_date DESC LIMIT 1)`,
          'separationDate',
        )
        .addSelect(
          `(SELECT nn.inactive_reason FROM nosi_nosa nn WHERE nn.employee_id_fk = emp._id AND nn.status = 'inactive' ORDER BY nn.effectivity_date DESC LIMIT 1)`,
          'separationReason',
        )
        .innerJoin('plantilla_positions', 'pp', 'pp.employee_id_fk = emp._id')
        .orderBy('get_employee_fullname2(emp._id)', 'ASC')
        .where(`pp.position_title<>'Chairman'`, {})
        .andWhere(
          `EXISTS (
            SELECT 1 FROM nosi_nosa nn
            WHERE nn.employee_id_fk = emp._id
            AND nn.status = :inactiveStatus
          )`,
          { inactiveStatus: NosiNosaStatus.INACTIVE },
        )
        .getRawMany();

      const _empPositions = await Promise.all(
        empPositions.map(async (empPosition) => {
          const {
            id,
            name,
            userId,
            companyId,
            fullName,
            firstName,
            middleName,
            lastName,
            positionTitle,
            nameExt,
            employeeId,
            natureOfAppointment,
            positionId,
            isTa,
            actualAssignment,
            separationDate,
            separationReason,
          } = empPosition;

          const { officeName, divisionName, departmentName } = (await this.entityRepository.query(`CALL sp_get_office_department_division(?);`, [id]))[0][0];
          const employeeSchedule = await this.getEmployeeSchedule(employeeId);

          const avatarUrl = await this.getEmployeePhotoUrlFromPortal(employeeId);

          return {
            employmentDetails: {
              employeeId,
              userId,
              companyId,
              positionTitle,
              assignment: { id, name, divisionName, departmentName, officeName, isTa, actualAssignment },
              positionId,
              scheduleBase: employeeSchedule ? employeeSchedule.scheduleBase : null,
              natureOfAppointment,
              avatarUrl,
              separationDate,
              separationReason,
            },
            personalDetails: { fullName, firstName, middleName, lastName, nameExt },
          };
        }),
      );
      return _empPositions;
    } catch (error) {
      throw new NotFoundException(error.message);
    }
  }

  async getAllPermanentCasualEmployees() {
    return await this.entityRepository.query(
      `SELECT get_employee_fullname(emp._id) label,emp._id value FROM employees emp 
        INNER JOIN plantilla_positions pp ON pp.employee_id_fk = emp._id
        INNER JOIN salary_grade sg ON sg._id = pp.salary_grade_id_fk  
       WHERE pp.nature_of_appointment = 'casual' OR pp.nature_of_appointment = 'permanent' 
       AND sg.salary_grade <= 27
       ORDER BY get_employee_fullname(emp._id) ASC;`,
    );
  }

  async getAllEmployeesForMS() {
    return await this.entityRepository.query(`
      SELECT get_employee_fullname(emp._id) label,emp._id value FROM employees emp
        INNER JOIN plantilla_positions pp ON pp.employee_id_fk = emp._id
      WHERE 
      pp.nature_of_appointment = 'casual' 
      OR pp.nature_of_appointment = 'permanent' 
      OR pp.nature_of_appointment = 'job order'
      ORDER BY get_employee_fullname(emp._id) ASC;`);
  }

  async getAllAssignableSupervisorEmployeesByEmployeeId(employeeId: string) {
    const supervisors = (await this.entityRepository.query(`CALL sp_get_assignable_supervisors(?);`, [employeeId]))[0] as { label: string; value: string }[];
    // separated employees (latest NOSI/NOSA 'inactive') cannot approve
    if (!supervisors?.length) return supervisors;
    const active = (await this.entityRepository.query(`SELECT _id FROM employees WHERE _id IN (?) AND is_active_employee(_id, CURDATE()) = 1;`, [
      supervisors.map((s) => s.value),
    ])) as { _id: string }[];
    const activeIds = new Set(active.map((a) => a._id));
    return supervisors.filter((s) => activeIds.has(s.value));
  }

  async getAllAssignableSupervisoryEmployees() {
    return await this.entityRepository.query(`
      SELECT get_employee_fullname(emp._id) label,emp._id value FROM employees emp 
        INNER JOIN plantilla_positions pp ON pp.employee_id_fk = emp._id
        INNER JOIN salary_grade sg ON sg._id = pp.salary_grade_id_fk  
      WHERE (pp.nature_of_appointment = 'casual' OR pp.nature_of_appointment = 'permanent') 
      AND sg.salary_grade >= 16 
      AND is_active_employee(emp._id, CURDATE()) = 1
      ORDER BY get_employee_fullname(emp._id) ASC;
    `);
  }

  async getAllPermanentCasualEmployees2() {
    return (await this.entityRepository.query(
      `SELECT get_employee_fullname2(emp._id) label, emp._id value
        FROM employees emp
        INNER JOIN plantilla_positions pp ON pp.employee_id_fk = emp._id
        WHERE (pp.nature_of_appointment = 'casual' OR pp.nature_of_appointment = 'permanent')
        AND company_id NOT IN ('2008-005','2021-002','2017-031','2022-002','2020-007','2007-003','2000-001','2013-006','2002-002','2021-022','2017-013','1989-002','1998-002')
        ORDER BY get_employee_fullname2(emp._id) ASC;`,
    )) as { label: string; value: string }[];
  }

  async getAllAssignablePermanentCasualEmployees(employeeIds: string[]) {
    if (employeeIds.length > 0)
      return await this.entityRepository.query(
        `SELECT get_employee_fullname2(emp._id) label,emp._id value FROM employees emp 
                INNER JOIN plantilla_positions pp ON pp.employee_id_fk = emp._id 
        WHERE pp.nature_of_appointment = 'casual' OR pp.nature_of_appointment = 'permanent' AND 
        emp._id NOT IN (?) ORDER BY get_employee_fullname2(emp._id) ASC;`,
        [employeeIds],
      );
    return await this.getAllPermanentCasualEmployees2();
  }

  async findEmailAddress(email: string) {
    try {
      return await lastValueFrom(this.clientAuthn.send({ msg: 'find_user_email' }, email));
    } catch (error) {
      return null;
    }
  }

  async findEmailAddressById(employeeId: string) {
    try {
      return await lastValueFrom(this.clientAuthn.send({ msg: 'find_email_by_employee_id' }, employeeId));
    } catch (error) {
      throw new InternalServerErrorException();
    }
  }

  private async findTempEmailAddress(email: string) {
    try {
      return await lastValueFrom(this.clientAuthn.send({ msg: 'find_pending_email' }, email));
    } catch (error) {
      //throw new HttpException('Email address already exists', HttpStatus.BAD_REQUEST);
      return null;
    }
  }

  private async createTempEmailAddress(email: string) {
    try {
      return await lastValueFrom(this.clientAuthn.send({ msg: 'create_pending_email' }, { email }));
    } catch (error) {
      //throw new HttpException('Email address already exists', HttpStatus.BAD_REQUEST);
      return null;
    }
  }

  /**
   * Registers a Casual or Job Order employee (HR 2026-11-11), in one transaction:
   *  hris_prod:   employees (Employee No. = year-sequence), plantilla_positions (title, nature, daily rate),
   *               office/department/division_positions (designation), nosi_nosa (Job Order: 'active' + daily rate; Casual: 'approved nosa' + salary grade)
   *  portal_prod: users (login: email + default password '@' + first name + name extension (if any) + employee no., lowercase, no dash), employees (profile)
   *  employee_monitoring: employee schedule + rest days; Casual only: leave credits - Beginning Balance + FL 5, VL 0, SL 0, SPL 3, Wellness by months left
   */
  /**
   * Casual leave credits in employee_monitoring.leave_credit_earnings (Beginning Balance + initial credits).
   * Skipped when the employee already has a Beginning Balance for that year.
   */
  private async addInitialCasualLeaveCredits(manager: EntityManager, employeeId: string, effectivityDate: string) {
    const ems = process.env.EMS_DB_NAME ?? 'employee_monitoring.';
    const [{ n }] = await manager.query(
      `SELECT COUNT(*) n FROM ${ems}leave_credit_earnings WHERE employee_id_fk = ? AND remarks = 'Beginning Balance' AND YEAR(credit_date) = ? AND deleted_at IS NULL;`,
      [employeeId, effectivityDate.slice(0, 4)],
    );
    if (Number(n) > 0) return [];
    const rows = initialCasualLeaveCredits(effectivityDate);
    for (const row of rows) {
      // the leave ledger reads credits through leave_card_ledger_credit (same pair EMS creates for every earning)
      const earningId = randomUUID();
      await manager.query(
        `INSERT INTO ${ems}leave_credit_earnings (leave_credit_earnings_id, created_at, employee_id_fk, credit_date, credit_value, leave_benefits_id_fk, remarks) VALUES (?, ?, ?, ?, ?, ?, ?);`,
        [earningId, row.creditDate, employeeId, row.creditDate, row.creditValue, row.leaveBenefitsId, row.remarks],
      );
      await manager.query(
        `INSERT INTO ${ems}leave_card_ledger_credit (leave_card_ledger_credit_id, created_at, leave_credit_earning_id_fk) VALUES (?, ?, ?);`,
        [randomUUID(), row.creditDate, earningId],
      );
    }
    return rows;
  }

  /** EMS employee schedule + rest days (same rows as EMS "add employee schedule") */
  private async addEmployeeScheduleForRegistration(manager: EntityManager, employeeId: string, dto: RegisterCasualJobOrderDto) {
    const ems = process.env.EMS_DB_NAME ?? 'employee_monitoring.';
    const [schedule] = await manager.query(`SELECT name FROM ${ems}schedule WHERE schedule_id = ? AND deleted_at IS NULL;`, [dto.scheduleId]);
    if (!schedule) throw new HttpException('Employee schedule not found.', HttpStatus.BAD_REQUEST);
    await manager.query(
      `INSERT INTO ${ems}employee_schedule (employee_schedule_id, employee_id_fk, date_from, date_to, schedule_id_fk) VALUES (?, ?, ?, ?, ?);`,
      [randomUUID(), employeeId, dto.scheduleDateFrom, dto.scheduleDateTo, dto.scheduleId],
    );
    const restDayId = randomUUID();
    await manager.query(`INSERT INTO ${ems}employee_rest_day (employee_rest_day_id, employee_id_fk, date_from, date_to) VALUES (?, ?, ?, ?);`, [
      restDayId,
      employeeId,
      dto.scheduleDateFrom,
      dto.scheduleDateTo,
    ]);
    for (const day of [...new Set(dto.restDays.map((d) => String(d)))]) {
      await manager.query(`INSERT INTO ${ems}employee_rest_days (employee_rest_days_id, rest_day, employee_rest_day_id_fk) VALUES (?, ?, ?);`, [randomUUID(), day, restDayId]);
    }
    return { schedule: schedule.name, dateFrom: dto.scheduleDateFrom, dateTo: dto.scheduleDateTo, restDays: dto.restDays };
  }

  async registerCasualJobOrder(dto: RegisterCasualJobOrderDto) {
    return this.withEmployeeListCacheCleared(() => this._registerCasualJobOrder(dto));
  }

  private async _registerCasualJobOrder(dto: RegisterCasualJobOrderDto) {
    const problem = validateRegistration(dto);
    if (problem) throw new HttpException(problem, HttpStatus.BAD_REQUEST);

    const portal = process.env.PORTAL_DB_NAME ?? '';
    const email = (dto.email ?? '').trim().toLowerCase();
    const isJobOrder = dto.natureOfAppointment === 'job order';
    const dailyRate = isJobOrder ? Number(dto.dailyRate) : null;
    const today = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const effectivityDate = dto.effectivityDate || `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;
    const nullIfBlank = (v?: string) => (v && v.trim() !== '' ? v.trim() : null);

    return await this.entityRepository.manager.transaction(async (manager) => {
      // one registration at a time, so two HR users cannot get the same Employee No.
      const [{ locked }] = await manager.query(`SELECT GET_LOCK('hrms:register-employee', 10) locked;`);
      if (Number(locked) !== 1) throw new HttpException('Another registration is in progress. Please try again.', HttpStatus.CONFLICT);
      try {
        // designation: which org table the selected id belongs to
        const [org] = await manager.query(
          `SELECT 'office' type FROM office WHERE _id = ?
           UNION ALL SELECT 'department' FROM departments WHERE _id = ?
           UNION ALL SELECT 'division' FROM divisions WHERE _id = ?;`,
          [dto.orgId, dto.orgId, dto.orgId],
        );
        if (!org) throw new HttpException('Office / department / division not found.', HttpStatus.BAD_REQUEST);
        const orgTable = { office: ['office_positions', 'office_id_fk'], department: ['department_positions', 'department_id_fk'], division: ['division_positions', 'division_id_fk'] }[
          org.type as 'office' | 'department' | 'division'
        ];

        // Casual: salary grade row (SG + step) of the effectivity year (latest table on or before it)
        let salaryGradeId: number | null = null;
        if (dto.natureOfAppointment === 'casual') {
          const [sgRow] = await manager.query(
            `SELECT _id FROM salary_grade WHERE salary_grade = ? AND step_increment = ? AND effectivity_year <= ?
              ORDER BY effectivity_year DESC LIMIT 1;`,
            [Number(dto.salaryGrade), Number(dto.stepIncrement), Number(effectivityDate.slice(0, 4))],
          );
          if (!sgRow) throw new HttpException(`Salary grade ${dto.salaryGrade} step ${dto.stepIncrement} is not in the salary grade table.`, HttpStatus.BAD_REQUEST);
          salaryGradeId = sgRow._id;
        }

        // Casual from an existing Job Order employee: new Casual position, the Job Order position is vacated;
        // Employee No. and Employee Portal account stay the same
        if (dto.existingEmployeeId) {
          const [current] = await manager.query(
            `SELECT e.company_id companyId, pp._id positionId, pp.nature_of_appointment nature,
                    (SELECT n.status FROM nosi_nosa n WHERE n.employee_id_fk = e._id AND n.effectivity_date <= CURDATE()
                      ORDER BY n.effectivity_date DESC, n.created_at DESC LIMIT 1) latestStatus
               FROM employees e LEFT JOIN plantilla_positions pp ON pp.employee_id_fk = e._id
              WHERE e._id = ?;`,
            [dto.existingEmployeeId],
          );
          if (!current) throw new HttpException('Employee not found.', HttpStatus.NOT_FOUND);
          if (current.nature !== 'job order') throw new HttpException('The selected employee is not a Job Order employee.', HttpStatus.BAD_REQUEST);
          if (current.latestStatus === 'inactive') throw new HttpException('The selected employee is already separated.', HttpStatus.BAD_REQUEST);

          const casualPositionId = randomUUID();
          await manager.query(`UPDATE plantilla_positions SET employee_id_fk = NULL WHERE _id = ?;`, [current.positionId]);
          await manager.query(
            `INSERT INTO plantilla_positions (_id, position_title, nature_of_appointment, employee_id_fk, salary_grade_id_fk) VALUES (?, ?, 'casual', ?, ?);`,
            [casualPositionId, dto.positionTitle.trim(), dto.existingEmployeeId, salaryGradeId],
          );
          await manager.query(`INSERT INTO ${orgTable[0]} (_id, position_id_fk, ${orgTable[1]}) VALUES (?, ?, ?);`, [randomUUID(), casualPositionId, dto.orgId]);
          await manager.query(`UPDATE employees SET user_role = ? WHERE _id = ?;`, [UserRole.RANK_AND_FILE, dto.existingEmployeeId]);
          await manager.query(
            `INSERT INTO nosi_nosa (_id, effectivity_date, status, employee_id_fk, position_id_fk, actual_salary_grade_id_fk, adjusted_salary_grade_id_fk, is_per_piece)
             VALUES (?, ?, 'approved nosa', ?, ?, ?, ?, 0);`,
            [randomUUID(), effectivityDate, dto.existingEmployeeId, casualPositionId, salaryGradeId, salaryGradeId],
          );
          const leaveCredits = await this.addInitialCasualLeaveCredits(manager, dto.existingEmployeeId, effectivityDate);
          const employeeSchedule = await this.addEmployeeScheduleForRegistration(manager, dto.existingEmployeeId, dto);
          return {
            employeeSchedule,
            employeeId: dto.existingEmployeeId,
            companyId: current.companyId,
            leaveCredits,
            positionId: casualPositionId,
            previousJobOrderPositionId: current.positionId,
            portalAccount: 'unchanged',
          };
        }

        const [{ n: emailUsed }] = await manager.query(`SELECT COUNT(*) n FROM ${portal}users WHERE LOWER(email) = ?;`, [email]);
        if (Number(emailUsed) > 0) throw new HttpException('This email is already used by an Employee Portal account.', HttpStatus.CONFLICT);

        // Employee No.: +1 from the latest employee number of this year
        const year = today.getFullYear();
        const [latest] = await manager.query(
          `SELECT company_id companyId FROM employees WHERE company_id REGEXP ? ORDER BY CAST(SUBSTRING_INDEX(company_id, '-', -1) AS UNSIGNED) DESC LIMIT 1;`,
          [`^${year}-[0-9]+$`],
        );
        const companyId = nextCompanyId(year, latest?.companyId);

        const employeeId = randomUUID();
        const positionId = randomUUID();
        const userRole = isJobOrder ? UserRole.JOB_ORDER : UserRole.RANK_AND_FILE;

        // hris_prod
        await manager.query(
          `INSERT INTO employees (_id, company_id, first_name, middle_name, last_name, name_extension, title_prefix, title_suffix, user_role, signature_url)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'signature.png');`,
          [
            employeeId,
            companyId,
            dto.firstName.trim(),
            (dto.middleName ?? '').trim(),
            dto.lastName.trim(),
            nullIfBlank(dto.nameExtension),
            nullIfBlank(dto.titlePrefix),
            nullIfBlank(dto.titleSuffix),
            userRole,
          ],
        );
        await manager.query(
          `INSERT INTO plantilla_positions (_id, position_title, nature_of_appointment, employee_id_fk, daily_rate, salary_grade_id_fk) VALUES (?, ?, ?, ?, ?, ?);`,
          [positionId, dto.positionTitle.trim(), dto.natureOfAppointment, employeeId, dailyRate, salaryGradeId],
        );
        await manager.query(`INSERT INTO ${orgTable[0]} (_id, position_id_fk, ${orgTable[1]}) VALUES (?, ?, ?);`, [randomUUID(), positionId, dto.orgId]);
        await manager.query(
          // Job Order: 'active' with the daily rate; Casual: 'approved nosa' with the salary grade
          isJobOrder
            ? `INSERT INTO nosi_nosa (_id, effectivity_date, status, employee_id_fk, position_id_fk, rate, is_per_piece) VALUES (?, ?, 'active', ?, ?, ?, ?);`
            : `INSERT INTO nosi_nosa (_id, effectivity_date, status, employee_id_fk, position_id_fk, actual_salary_grade_id_fk, adjusted_salary_grade_id_fk, is_per_piece)
               VALUES (?, ?, 'approved nosa', ?, ?, ?, ?, 0);`,
          isJobOrder
            ? [randomUUID(), effectivityDate, employeeId, positionId, dailyRate, dto.isPerPieceRate ? 1 : 0]
            : [randomUUID(), effectivityDate, employeeId, positionId, salaryGradeId, salaryGradeId],
        );

        // portal_prod
        const password = defaultPortalPassword(dto.firstName, companyId, dto.nameExtension);
        await manager.query(`INSERT INTO ${portal}users (user_id, email, password) VALUES (?, ?, ?);`, [employeeId, email, await argon.hash(password)]);
        await manager.query(
          `INSERT INTO ${portal}employees (employee_id, company_id, first_name, middle_name, last_name, name_ext, sex, birth_date, mobile_number, email_address, photo_url, user_id_fk)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'user.png', ?);`,
          [
            randomUUID(),
            companyId,
            dto.firstName.trim(),
            (dto.middleName ?? '').trim(),
            dto.lastName.trim(),
            nullIfBlank(dto.nameExtension),
            dto.sex,
            dto.birthday,
            String(dto.phoneNumber).trim(),
            email,
            employeeId,
          ],
        );

        const leaveCredits = isJobOrder ? [] : await this.addInitialCasualLeaveCredits(manager, employeeId, effectivityDate);

        const employeeSchedule = await this.addEmployeeScheduleForRegistration(manager, employeeId, dto);

        return { employeeId, companyId, positionId, email, defaultPassword: password, leaveCredits, employeeSchedule };
      } finally {
        await manager.query(`SELECT RELEASE_LOCK('hrms:register-employee');`);
      }
    });
  }

  // ---------------------------------------------------------------------------------------------
  // Register Permanent Employee
  // ---------------------------------------------------------------------------------------------

  /**
   * Applicants who accepted a permanent position and are not registered yet: their position (item number of
   * their position description form) is still vacant. An internal applicant whose NOSI/NOSA already has an
   * entry on or after the posting's effectivity date was processed another way and is left out.
   */
  async getAcceptedApplicantsForRegistration() {
    const rows = (await this.entityRepository.query(`
      SELECT pa._id postingApplicantId,
             IF(pa.employee_id_fk IS NULL, 'external', 'internal') applicantType,
             pa.employee_id_fk employeeId,
             pa.external_applicant_id_fk externalApplicantId,
             COALESCE(e.first_name, ea.first_name) firstName,
             COALESCE(e.middle_name, ea.middle_name) middleName,
             COALESCE(e.last_name, ea.last_name) lastName,
             COALESCE(e.name_extension, ea.name_extension) nameExtension,
             IF(pa.employee_id_fk IS NULL, TRIM(CONCAT(ea.last_name, ', ', ea.first_name, ' ', IFNULL(ea.middle_name, ''))), get_employee_fullname2(pa.employee_id_fk)) applicantName,
             e.company_id companyId,
             ea.email applicantEmail,
             DATE_FORMAT(vpp.effectivity_date, '%Y-%m-%d') effectivityDate,
             vpp.posting_status postingStatus,
             pp._id positionId, pp.item_number itemNumber, pp.position_title positionTitle,
             get_plantilla_salary_grade(pp._id) salaryGradeLevel,
             get_position_assignment(pp._id) placeOfAssignment,
             cur._id currentPositionId, cur.item_number currentItemNumber, cur.position_title currentPositionTitle,
             cur.nature_of_appointment currentNatureOfAppointment
        FROM posting_applicants pa
       INNER JOIN vacant_position_posting vpp ON vpp._id = pa.vacant_position_posting_id_fk
       INNER JOIN plantilla_positions pp ON pp._id = ${ACCEPTED_APPLICANT_POSITION_ID_SQL}
        LEFT JOIN employees e ON e._id = pa.employee_id_fk
        LEFT JOIN external_applicants ea ON ea._id = pa.external_applicant_id_fk
        LEFT JOIN plantilla_positions cur ON cur.employee_id_fk = pa.employee_id_fk AND (cur.item_number IS NULL OR cur.item_number NOT LIKE '%*%')
       WHERE pa.applicant_status = 'Accepted'
         AND (pa.employee_id_fk IS NULL OR NOT EXISTS (
               SELECT 1 FROM nosi_nosa nn WHERE nn.employee_id_fk = pa.employee_id_fk AND nn.effectivity_date >= vpp.effectivity_date))
       ORDER BY applicantName;`)) as any[];

    return await Promise.all(
      rows.map(async (row) => ({
        label: row.applicantName,
        value: {
          ...row,
          isExistingEmployee: row.applicantType === 'internal',
          currentSchedule: row.employeeId ? (await this.getEmployeeSchedule(row.employeeId)) ?? null : null,
        },
      })),
    );
  }

  /**
   * Registers an applicant who accepted a permanent position, in one transaction (see permanent-registration.util).
   * Effectivity date: the posting's effectivity date.
   */
  async registerPermanentEmployee(dto: RegisterPermanentEmployeeDto) {
    return this.withEmployeeListCacheCleared(() => this._registerPermanentEmployee(dto));
  }

  private async _registerPermanentEmployee(dto: RegisterPermanentEmployeeDto) {
    if (!dto || !dto.postingApplicantId) throw new HttpException('Please select an applicant.', HttpStatus.BAD_REQUEST);
    const portal = process.env.PORTAL_DB_NAME ?? '';
    const ems = process.env.EMS_DB_NAME ?? 'employee_monitoring.';

    return await this.entityRepository.manager.transaction(async (manager) => {
      const [{ locked }] = await manager.query(`SELECT GET_LOCK('hrms:register-employee', 10) locked;`);
      if (Number(locked) !== 1) throw new HttpException('Another registration is in progress. Please try again.', HttpStatus.CONFLICT);
      try {
        const [applicant] = await manager.query(
          `SELECT pa._id, pa.applicant_status status, pa.employee_id_fk employeeId, pa.external_applicant_id_fk externalApplicantId,
                  DATE_FORMAT(vpp.effectivity_date, '%Y-%m-%d') effectivityDate, ${ACCEPTED_APPLICANT_POSITION_ID_SQL} positionId
             FROM posting_applicants pa
            INNER JOIN vacant_position_posting vpp ON vpp._id = pa.vacant_position_posting_id_fk
            WHERE pa._id = ?;`,
          [dto.postingApplicantId],
        );
        if (!applicant) throw new HttpException('Applicant not found.', HttpStatus.NOT_FOUND);
        if (applicant.status !== 'Accepted') throw new HttpException('The applicant has not accepted the position.', HttpStatus.BAD_REQUEST);
        if (!applicant.positionId)
          throw new HttpException(
            'No vacant position found for the applicant: add the DBM-CSC details (item number) in Results of Hiring, or the position is already filled.',
            HttpStatus.BAD_REQUEST,
          );
        if (!applicant.effectivityDate) throw new HttpException('The effectivity date of the posting is not set yet.', HttpStatus.BAD_REQUEST);

        const isNewEmployee = !applicant.employeeId;
        const problem = validatePermanentRegistration(dto, isNewEmployee);
        if (problem) throw new HttpException(problem, HttpStatus.BAD_REQUEST);

        // the position, still vacant (locked until the transaction ends)
        const [position] = await manager.query(
          `SELECT _id, item_number itemNumber, position_title positionTitle, salary_grade_id_fk salaryGradeId, nature_of_appointment natureOfAppointment
             FROM plantilla_positions WHERE _id = ? AND employee_id_fk IS NULL FOR UPDATE;`,
          [applicant.positionId],
        );
        if (!position) throw new HttpException('The position is no longer vacant (already registered?).', HttpStatus.CONFLICT);
        const [{ salaryGrade }] = await manager.query(`SELECT get_plantilla_salary_grade(?) salaryGrade;`, [position._id]);
        const userRole = this.getUserRole(parseInt(salaryGrade));
        const effectivityDate: string = applicant.effectivityDate;

        if (!isNewEmployee) {
          const employeeId: string = applicant.employeeId;
          const [latest] = await manager.query(
            `SELECT status FROM nosi_nosa WHERE employee_id_fk = ? ORDER BY effectivity_date DESC, created_at DESC LIMIT 1;`,
            [employeeId],
          );
          if (latest?.status === 'inactive') throw new HttpException('The employee is separated (inactive).', HttpStatus.BAD_REQUEST);

          const previous = await this.archivePreviousPosition(manager, employeeId);

          await manager.query(`UPDATE plantilla_positions SET employee_id_fk = ? WHERE _id = ?;`, [employeeId, position._id]);
          await manager.query(`UPDATE employees SET user_role = ? WHERE _id = ?;`, [userRole, employeeId]);
          await manager.query(
            `INSERT INTO nosi_nosa (_id, effectivity_date, status, employee_id_fk, position_id_fk, actual_salary_grade_id_fk, adjusted_salary_grade_id_fk, is_per_piece)
             VALUES (?, ?, 'approved nosa', ?, ?, ?, ?, 0);`,
            [randomUUID(), effectivityDate, employeeId, position._id, position.salaryGradeId, position.salaryGradeId],
          );
          const overtimeAdjustments = await this.adjustOvertimeSalaryAfter(manager, employeeId, effectivityDate);

          // selected for a new position: the employee's Officer-in-Charge designations end (removed, as "Unassign" does)
          // and active temporary assignments become inactive
          const endedOic = (await manager.query(
            `SELECT get_role_by_org_position_id(COALESCE(office_positions_id_fk, department_positions_id_fk, division_positions_id_fk)) oicPosition,
                    get_org_name_by_org_position_id(COALESCE(office_positions_id_fk, department_positions_id_fk, division_positions_id_fk)) oicOrgName
               FROM officer_in_charge WHERE employee_id_fk = ?;`,
            [employeeId],
          )) as { oicPosition: string; oicOrgName: string }[];
          await manager.query(`DELETE FROM officer_in_charge WHERE employee_id_fk = ?;`, [employeeId]);
          const ta = await manager.query(
            `UPDATE employee_temporary_assignment SET status = 'inactive' WHERE employee_id_fk = ? AND status = 'active' AND deleted_at IS NULL;`,
            [employeeId],
          );
          const endedTemporaryAssignments = Number(ta?.affectedRows ?? 0);
          const [{ companyId }] = await manager.query(`SELECT company_id companyId FROM employees WHERE _id = ?;`, [employeeId]);

          return {
            employeeId,
            companyId,
            isExistingEmployee: true,
            effectivityDate,
            position: { _id: position._id, itemNumber: position.itemNumber, positionTitle: position.positionTitle },
            previousPosition: previous,
            overtimeAdjustments,
            endedOic,
            endedTemporaryAssignments,
            portalAccount: 'unchanged',
          };
        }

        // ---------- new employee (external applicant) ----------
        const [external] = await manager.query(
          `SELECT ea.first_name firstName, ea.middle_name middleName, ea.last_name lastName, ea.name_extension nameExtension,
                  DATE_FORMAT(pi.birth_date, '%Y-%m-%d') birthDate, pi.sex, pi.mobile_number mobileNumber
             FROM external_applicants ea LEFT JOIN pds_basic_personal_info pi ON pi.external_applicant_id_fk = ea._id
            WHERE ea._id = ? LIMIT 1;`,
          [applicant.externalApplicantId],
        );
        if (!external) throw new HttpException('Applicant details not found.', HttpStatus.NOT_FOUND);

        const email = String(dto.email).trim().toLowerCase();
        const [{ n: emailUsed }] = await manager.query(`SELECT COUNT(*) n FROM ${portal}users WHERE LOWER(email) = ?;`, [email]);
        if (Number(emailUsed) > 0) throw new HttpException('This email is already used by an Employee Portal account.', HttpStatus.CONFLICT);

        const year = new Date().getFullYear();
        const [latestNo] = await manager.query(
          `SELECT company_id companyId FROM employees WHERE company_id REGEXP ? ORDER BY CAST(SUBSTRING_INDEX(company_id, '-', -1) AS UNSIGNED) DESC LIMIT 1;`,
          [`^${year}-[0-9]+$`],
        );
        const companyId = nextCompanyId(year, latestNo?.companyId);
        const employeeId = randomUUID();
        const blankToNull = (v?: string) => (v && v.trim() !== '' && v.trim().toUpperCase() !== 'N/A' ? v.trim() : null);

        // hris_prod
        await manager.query(
          `INSERT INTO employees (_id, company_id, first_name, middle_name, last_name, name_extension, user_role, signature_url)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'signature.png');`,
          [employeeId, companyId, external.firstName.trim(), (external.middleName ?? '').trim(), external.lastName.trim(), blankToNull(external.nameExtension), userRole],
        );
        await manager.query(`UPDATE plantilla_positions SET employee_id_fk = ? WHERE _id = ?;`, [employeeId, position._id]);
        await manager.query(
          `INSERT INTO nosi_nosa (_id, effectivity_date, status, employee_id_fk, position_id_fk, actual_salary_grade_id_fk, adjusted_salary_grade_id_fk, is_per_piece)
           VALUES (?, ?, 'approved nosa', ?, ?, ?, ?, 0);`,
          [randomUUID(), effectivityDate, employeeId, position._id, position.salaryGradeId, position.salaryGradeId],
        );

        // portal_prod: account, profile (default photo), PDS
        const password = defaultPortalPassword(external.firstName, companyId, external.nameExtension);
        await manager.query(`INSERT INTO ${portal}users (user_id, email, password) VALUES (?, ?, ?);`, [employeeId, email, await argon.hash(password)]);
        await manager.query(
          `INSERT INTO ${portal}employees (employee_id, company_id, first_name, middle_name, last_name, name_ext, sex, birth_date, mobile_number, email_address, photo_url, user_id_fk)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'user.png', ?);`,
          [
            randomUUID(),
            companyId,
            external.firstName.trim(),
            (external.middleName ?? '').trim(),
            external.lastName.trim(),
            blankToNull(external.nameExtension),
            external.sex ?? null,
            external.birthDate ?? null,
            external.mobileNumber ?? null,
            email,
            employeeId,
          ],
        );
        const pdsCopied = await this.copyApplicantPdsToPortal(manager, applicant.externalApplicantId, employeeId);

        // employee_monitoring
        const leaveCredits = await this.addInitialCasualLeaveCredits(manager, employeeId, effectivityDate);
        const employeeSchedule = await this.addEmployeeScheduleForRegistration(manager, employeeId, {
          scheduleId: dto.scheduleId,
          scheduleDateFrom: dto.scheduleDateFrom,
          scheduleDateTo: dto.scheduleDateTo,
          restDays: dto.restDays,
        } as RegisterCasualJobOrderDto);

        return {
          employeeId,
          companyId,
          isExistingEmployee: false,
          effectivityDate,
          position: { _id: position._id, itemNumber: position.itemNumber, positionTitle: position.positionTitle },
          email,
          defaultPassword: password,
          birthDate: external.birthDate ?? null,
          leaveCredits,
          employeeSchedule,
          pdsCopied,
        };
      } finally {
        await manager.query(`SELECT RELEASE_LOCK('hrms:register-employee');`);
      }
    });
  }

  /**
   * The employee's current position before a promotion / transfer.
   * Permanent (item number): archived - item number and title get "*" and keep the history (nosi_nosa, postings),
   * the employee leaves it, and a vacant duplicate (same item number and title) takes its place with the same
   * office / department / division, qualification standards, occupation and competency / proficiency levels
   * (duties too). An OIC of the old position moves to the duplicate.
   * Casual / job order (no item number): the employee just leaves it.
   */
  private async archivePreviousPosition(manager: EntityManager, employeeId: string) {
    const [previous] = await manager.query(
      `SELECT _id, item_number itemNumber, position_title positionTitle, nature_of_appointment natureOfAppointment
         FROM plantilla_positions WHERE employee_id_fk = ? AND (item_number IS NULL OR item_number NOT LIKE '%*%') FOR UPDATE;`,
      [employeeId],
    );
    if (!previous) return null;
    if (!previous.itemNumber || previous.natureOfAppointment !== 'permanent') {
      await manager.query(`UPDATE plantilla_positions SET employee_id_fk = NULL WHERE _id = ?;`, [previous._id]);
      return { _id: previous._id, itemNumber: previous.itemNumber, positionTitle: previous.positionTitle, vacated: true, duplicateId: null };
    }

    const oldId: string = previous._id;
    const newId = randomUUID();
    await manager.query(
      `INSERT INTO plantilla_positions (_id, item_number, position_title, salary_grade_id_fk, nature_of_appointment, employee_id_fk, step_increment_start, step_increment_end, daily_rate)
       SELECT ?, item_number, position_title, salary_grade_id_fk, nature_of_appointment, NULL, step_increment_start, step_increment_end, daily_rate
         FROM plantilla_positions WHERE _id = ?;`,
      [newId, oldId],
    );
    await manager.query(`UPDATE plantilla_positions SET item_number = ?, position_title = ?, employee_id_fk = NULL WHERE _id = ?;`, [
      archivedName(previous.itemNumber),
      archivedName(previous.positionTitle),
      oldId,
    ]);

    // office / department / division (an OIC of the old position moves to the duplicate)
    const orgTables = [
      ['office_positions', 'office_id_fk', 'office_positions_id_fk'],
      ['department_positions', 'department_id_fk', 'department_positions_id_fk'],
      ['division_positions', 'division_id_fk', 'division_positions_id_fk'],
    ];
    for (const [table, orgColumn, oicColumn] of orgTables) {
      const links = await manager.query(`SELECT _id, summary, ${orgColumn} orgId FROM ${table} WHERE position_id_fk = ?;`, [oldId]);
      for (const link of links) {
        const linkId = randomUUID();
        await manager.query(`INSERT INTO ${table} (_id, summary, position_id_fk, ${orgColumn}) VALUES (?, ?, ?, ?);`, [linkId, link.summary, newId, link.orgId]);
        await manager.query(`UPDATE officer_in_charge SET ${oicColumn} = ? WHERE ${oicColumn} = ?;`, [linkId, link._id]);
      }
    }

    // qualification standards
    await manager.query(
      `INSERT INTO qualification_standards (_id, position_id_fk, education, training, eligibility, experience)
       SELECT UUID(), ?, education, training, eligibility, experience FROM qualification_standards WHERE position_id_fk = ?;`,
      [newId, oldId],
    );

    // occupation -> competency / proficiency levels -> duties
    const groups = await manager.query(`SELECT _id, occupation_id_fk occupationId FROM occupational_group WHERE position_id_fk = ?;`, [oldId]);
    for (const group of groups) {
      const groupId = randomUUID();
      await manager.query(`INSERT INTO occupational_group (_id, occupation_id_fk, position_id_fk) VALUES (?, ?, ?);`, [groupId, group.occupationId, newId]);
      const levelIds = new Map<string, string>();
      const levels = await manager.query(`SELECT _id, proficiency_id_fk proficiencyId FROM position_competency_proficiency_level WHERE occupational_group_id_fk = ?;`, [group._id]);
      for (const level of levels) {
        const levelId = randomUUID();
        levelIds.set(level._id, levelId);
        await manager.query(`INSERT INTO position_competency_proficiency_level (_id, occupational_group_id_fk, proficiency_id_fk) VALUES (?, ?, ?);`, [
          levelId,
          groupId,
          level.proficiencyId,
        ]);
        await manager.query(
          `INSERT INTO position_duties_responsibilities (_id, duty, percentage, duty_type, position_competency_proficiency_level_id_fk)
           SELECT UUID(), duty, percentage, duty_type, ? FROM position_duties_responsibilities WHERE position_competency_proficiency_level_id_fk = ?;`,
          [levelId, level._id],
        );
      }
      const duties = await manager.query(
        `SELECT percentage, odr_id_fk odrId, duty_type dutyType, pcpl_id_fk pcplId FROM occupational_group_duties_responsibilities WHERE occupational_group_id_fk = ?;`,
        [group._id],
      );
      for (const duty of duties) {
        await manager.query(
          `INSERT INTO occupational_group_duties_responsibilities (_id, percentage, occupational_group_id_fk, odr_id_fk, duty_type, pcpl_id_fk) VALUES (?, ?, ?, ?, ?, ?);`,
          [randomUUID(), duty.percentage, groupId, duty.odrId, duty.dutyType, duty.pcplId ? levelIds.get(duty.pcplId) ?? duty.pcplId : null],
        );
      }
    }

    return {
      _id: oldId,
      itemNumber: archivedName(previous.itemNumber),
      positionTitle: archivedName(previous.positionTitle),
      vacated: false,
      duplicateId: newId,
      duplicateItemNumber: previous.itemNumber,
    };
  }

  /**
   * Overtime on or after the effectivity date: overtime_employee keeps the salary grade amount in effect on the
   * planned date (nosi_nosa). Rows saved with the old salary are updated. Returns what changed.
   */
  private async adjustOvertimeSalaryAfter(manager: EntityManager, employeeId: string, effectivityDate: string) {
    const ems = process.env.EMS_DB_NAME ?? 'employee_monitoring.';
    const rows = (await manager.query(
      `SELECT oe.overtime_employee_id overtimeEmployeeId, DATE_FORMAT(oa.planned_date, '%Y-%m-%d') plannedDate,
              oe.salary_grade_amount oldAmount, get_nosi_nosa_salary_grade_amount(oe.employee_id_fk, oa.planned_date) newAmount
         FROM ${ems}overtime_employee oe
        INNER JOIN ${ems}overtime_application oa ON oa.overtime_application_id = oe.overtime_application_id_fk
        WHERE oe.employee_id_fk = ? AND oa.planned_date >= ? AND oe.deleted_at IS NULL AND oa.deleted_at IS NULL;`,
      [employeeId, effectivityDate],
    )) as { overtimeEmployeeId: string; plannedDate: string; oldAmount: string | null; newAmount: string | null }[];

    const changed = rows.filter((r) => r.newAmount !== null && Number(r.newAmount) > 0 && Number(r.oldAmount ?? 0) !== Number(r.newAmount));
    for (const row of changed) {
      await manager.query(`UPDATE ${ems}overtime_employee SET salary_grade_amount = ? WHERE overtime_employee_id = ?;`, [row.newAmount, row.overtimeEmployeeId]);
    }
    return changed.map((r) => ({ plannedDate: r.plannedDate, from: r.oldAmount === null ? null : Number(r.oldAmount), to: Number(r.newAmount) }));
  }

  /** Applicant PDS (hris_prod) -> Employee Portal PDS (portal_prod). Returns rows copied per table. */
  private async copyApplicantPdsToPortal(manager: EntityManager, externalApplicantId: string, userId: string) {
    const portal = process.env.PORTAL_DB_NAME ?? '';
    const copied: Record<string, number> = {};

    // portal columns that cannot be NULL and have no default: a missing applicant value is saved as '' / 0
    const required = (await manager.query(
      `SELECT table_name tableName, column_name columnName, data_type dataType FROM information_schema.columns
        WHERE table_schema = ? AND table_name LIKE 'pds%' AND is_nullable = 'NO' AND column_default IS NULL AND extra NOT LIKE '%auto_increment%';`,
      [portal.replace(/\.$/, '') || 'portal_prod'],
    )) as { tableName: string; columnName: string; dataType: string }[];
    const emptyValue = (dataType: string) => (/int|decimal|float|double|bit/.test(dataType) ? 0 : /date|time/.test(dataType) ? null : '');
    const fill = (table: string, values: Record<string, unknown>, skip: string[]) => {
      const out = { ...values };
      for (const column of required.filter((r) => r.tableName === table && !skip.includes(r.columnName) && r.columnName !== 'user_id_fk'))
        if (out[column.columnName] === null || out[column.columnName] === undefined) out[column.columnName] = emptyValue(column.dataType);
      return out;
    };

    for (const table of PDS_COPY_TABLES) {
      const portalColumns = Object.keys(table.columns);
      const rows = await manager.query(
        `SELECT ${portalColumns.map((c) => `${q(table.columns[c])} ${q(c)}`).join(', ')} FROM ${table.hris} WHERE external_applicant_id_fk = ?;`,
        [externalApplicantId],
      );
      for (const row of rows) {
        const values = fill(table.portal, row, table.portalId ? [table.portalId] : []);
        if (table.portalId) values[table.portalId] = randomUUID();
        values.user_id_fk = userId;
        const columns = Object.keys(values);
        await manager.query(`INSERT INTO ${portal}${table.portal} (${columns.map(q).join(', ')}) VALUES (${columns.map(() => '?').join(', ')});`, columns.map((c) => values[c]));
      }
      copied[table.portal] = rows.length;
    }

    // work experience, with its sheets (duties / accomplishments)
    const weColumns = Object.keys(PDS_WORK_EXPERIENCE_COLUMNS);
    const experiences = await manager.query(
      `SELECT _id, ${weColumns.map((c) => `${q(PDS_WORK_EXPERIENCE_COLUMNS[c])} ${q(c)}`).join(', ')} FROM pds_work_experience WHERE external_applicant_id_fk = ?;`,
      [externalApplicantId],
    );
    for (const experience of experiences) {
      const experienceId = randomUUID();
      const { _id: _ignored, ...experienceRow } = experience;
      const values = fill('pds_work_experience', experienceRow, ['work_experience_id']);
      values.work_experience_id = experienceId;
      values.user_id_fk = userId;
      const columns = Object.keys(values);
      await manager.query(`INSERT INTO ${portal}pds_work_experience (${columns.map(q).join(', ')}) VALUES (${columns.map(() => '?').join(', ')});`, columns.map((c) => values[c]));
      const sheets = await manager.query(
        `SELECT _id, supervisor, office, posting_applicant_id_fk postingApplicantId FROM pds_work_experience_sheet_basic WHERE pds_work_experience_id_fk = ?;`,
        [experience._id],
      );
      for (const sheet of sheets) {
        const sheetId = randomUUID();
        await manager.query(
          `INSERT INTO ${portal}pds_work_experience_sheet_basic (basic_id, posting_applicant_id_fk, office, supervisor, pds_work_experience_id_fk) VALUES (?, ?, ?, ?, ?);`,
          [sheetId, sheet.postingApplicantId, sheet.office ?? '', sheet.supervisor ?? '', experienceId],
        );
        await manager.query(
          `INSERT INTO ${portal}pds_work_experience_sheet_duties (basic_id, duty, work_experience_sheet_basic_id_fk)
           SELECT UUID(), duty, ? FROM pds_work_experience_sheet_duties WHERE work_experience_sheet_basic_id_fk = ?;`,
          [sheetId, sheet._id],
        );
        await manager.query(
          `INSERT INTO ${portal}pds_work_experience_sheet_accomplishments (basic_id, accomplishment, work_experience_sheet_basic_id_fk)
           SELECT UUID(), accomplishment, ? FROM pds_work_experience_sheet_accomplishments WHERE work_experience_sheet_basic_id_fk = ?;`,
          [sheetId, sheet._id],
        );
      }
    }
    copied.pds_work_experience = experiences.length;
    return copied;
  }

  /** Active Job Order employees, for the "Casual from an existing Job Order employee" dropdown: { value, label } */
  /**
   * Default office email for a new employee: firstName + lastName + nameExtension @gscwd.com; if an Employee Portal
   * account already uses it (same name and extension), the middle initial is added. taken = all candidates are used.
   */
  async getDefaultCasualJobOrderEmail(firstName: string, middleName: string, lastName: string, nameExtension: string) {
    const candidates = defaultEmailCandidates(firstName, middleName, lastName, nameExtension);
    const portal = process.env.PORTAL_DB_NAME ?? '';
    for (const email of candidates) {
      const [{ n }] = await this.entityRepository.query(`SELECT COUNT(*) n FROM ${portal}users WHERE LOWER(email) = ?;`, [email]);
      if (Number(n) === 0) return { email, taken: false };
    }
    return { email: candidates[candidates.length - 1] ?? '', taken: candidates.length > 0 };
  }

  /**
   * Resets an employee's Employee Portal password to the default (@juan2026044 / @juanjr2026044),
   * e.g. when the password set at registration was changed by hand. Returns the login and the new password for HR.
   */
  async resetPortalPasswordToDefault(employeeId: string) {
    const portal = process.env.PORTAL_DB_NAME ?? '';
    const [employee] = await this.entityRepository.query(
      `SELECT first_name firstName, name_extension nameExtension, company_id companyId FROM employees WHERE _id = ?;`,
      [employeeId],
    );
    if (!employee) throw new HttpException('Employee not found.', HttpStatus.NOT_FOUND);
    if (!employee.companyId) throw new HttpException('The employee has no Employee No.', HttpStatus.BAD_REQUEST);
    const [user] = await this.entityRepository.query(`SELECT email FROM ${portal}users WHERE user_id = ?;`, [employeeId]);
    if (!user) throw new HttpException('The employee has no Employee Portal account.', HttpStatus.NOT_FOUND);
    const password = defaultPortalPassword(employee.firstName, employee.companyId, employee.nameExtension);
    await this.entityRepository.query(`UPDATE ${portal}users SET password = ? WHERE user_id = ?;`, [await argon.hash(password), employeeId]);
    return { employeeId, email: user.email, defaultPassword: password };
  }

  /** the Employee No. the next registration gets: +1 from the latest of this year (same rule as registerCasualJobOrder) */
  async getNextCasualJobOrderEmployeeNo() {
    const year = new Date().getFullYear();
    const [latest] = await this.entityRepository.query(
      `SELECT company_id companyId FROM employees WHERE company_id REGEXP ? ORDER BY CAST(SUBSTRING_INDEX(company_id, '-', -1) AS UNSIGNED) DESC LIMIT 1;`,
      [`^${year}-[0-9]+$`],
    );
    return { nextEmployeeNo: nextCompanyId(year, latest?.companyId), latestEmployeeNo: latest?.companyId ?? null };
  }

  async getJobOrderEmployeesForCasual() {
    return await this.entityRepository.query(`
      SELECT e._id value, CONCAT(get_employee_fullname2(e._id), ' (', IFNULL(e.company_id, ''), ') - ', pp.position_title) label
        FROM employees e
       INNER JOIN plantilla_positions pp ON pp.employee_id_fk = e._id AND pp.nature_of_appointment = 'job order'
       WHERE COALESCE((SELECT n.status FROM nosi_nosa n WHERE n.employee_id_fk = e._id AND n.effectivity_date <= CURDATE()
                        ORDER BY n.effectivity_date DESC, n.created_at DESC LIMIT 1), '') <> 'inactive'
       ORDER BY label;`);
  }

  async addEmployeeWithRegisterLink(employeeDto: EmployeeDTO) {
    return this.withEmployeeListCacheCleared(() => this._addEmployeeWithRegisterLink(employeeDto));
  }

  private async _addEmployeeWithRegisterLink(employeeDto: EmployeeDTO) {
    //
    try {
      const position = await this.plantillaPositionsService.entityRepository.findOne({
        where: { _id: employeeDto.positionId },
      });
      if (!position) throw new HttpException('Position does not exists.', HttpStatus.BAD_REQUEST);

      const { email, restDays, applicantId, scheduleId, ...restOfEmployeeDTO } = employeeDto;
      const { _id, ...rest } = position;

      //4. Get salary grade of position
      const salaryGrade = (await this.plantillaPositionsService.entityRepository.query('SELECT get_plantilla_salary_grade(?) salaryGrade;', [employeeDto.positionId]))[0]
        .salaryGrade;

      const companyId = (await this.plantillaPositionsService.entityRepository.query('SELECT generate_company_id() companyId;', []))[0].companyId;

      const role = this.getUserRole(parseInt(salaryGrade));
      //5. Save employee
      const employee = await this.saveEntity({ ...restOfEmployeeDTO, companyId, userRole: role });
      //5.1 Add employee default schedule
      const schedule = await lastValueFrom(this.clientEms.send('add_employee_schedule', { employeeId: employee._id, scheduleId, restDays, dateFrom: null, dateTo: null }));
      //6. Assign Employee to plantilla
      const { firstName, middleName, lastName, nameExtension } = restOfEmployeeDTO;

      const updatedPosition = await this.plantillaPositionsService.updateEntity({
        _id,
        employeeId: employee._id,
        //...rest,
      });

      //7. Send Email to Employee Portal User
      // const emailResult = await this.emailService.sendEmail(employeeDto.email, employee._id, salaryGrade, {
      //   companyId,
      //   firstName,
      //   middleName,
      //   lastName,
      //   nameExt: nameExtension,
      // });

      return {
        createdUser: employee,
        updatedPosition,
        //email: emailResult,
        schedule,
      };
    } catch (error) {
      throw new HttpException(error, 500);
    }
  }

  async getEmployeeSupervisor(employeeId: string, isRpc?: boolean) {
    try {
      return (
        await this.entityRepository.query(`SELECT get_employee_supervisor(?) supervisorId, get_employee_fullname(get_employee_supervisor(?)) employeeName`, [
          employeeId,
          employeeId,
        ])
      )[0].supervisorId;
    } catch (error) {
      if (isRpc) throw new RpcException(error);
      throw new HttpException(error.message, error.status);
    }
  }

  async getEmployeeSupervisorEms(employeeId: string, isRpc?: boolean) {
    try {
      return (
        await this.entityRepository.query(`SELECT get_employee_supervisor(?) supervisorId, get_employee_fullname(get_employee_supervisor_ems(?)) employeeName`, [
          employeeId,
          employeeId,
        ])
      )[0].supervisorId;
    } catch (error) {
      if (isRpc) throw new RpcException(error);
      throw new HttpException(error.message, error.status);
    }
  }

  async getAllEmployeeNames() {
    return await this.entityRepository.query(`SELECT _id employeeId, get_employee_fullname(_id) fullName, get_employee_position_or_oic(_id) positionTitle FROM employees;`);
  }

  async getEmployeesByNameMatch(name: string) {
    return await this.entityRepository.query(
      `SELECT _id employeeId, get_employee_fullname(_id) fullName,get_employee_position_or_oic(_id) positionTitle FROM employees WHERE get_employee_fullname(_id) LIKE CONCAT('%',?,'%') ORDER BY get_employee_fullname(_id) ASC;`,
      [name],
    );
  }

  async getAllActiveRegularEmployeeIds() {
    try {
      const employeeIds = await this.entityRepository.query(
        `SELECT 
        emp._id employeeId,
        get_employee_fullname2(emp._id), 
        emp.company_id companyId 
      FROM 
        employees emp 
      INNER JOIN plantilla_positions pp ON pp.employee_id_fk = emp._id 
      WHERE user_role IN 
      ('rank_and_file',
      'division_manager',
      'department_manager',
      'general_manager',
      'assistant_general_manager') 
      AND company_id IS NOT NULL AND company_id <> '' 
      AND (pp.item_number IS NULL OR pp.item_number NOT LIKE '%*%')
      AND is_active_employee(emp._id,now()) = 1;`,
      );

      return employeeIds;
    } catch (error) {
      throw new RpcException(error);
    }
  }

  async getAllRegularEmployeeIds() {
    try {
      const employeeIds = await this.entityRepository.query(
        `SELECT emp._id employeeId,emp.company_id companyId FROM employees emp INNER JOIN plantilla_positions pp ON pp.employee_id_fk = emp._id WHERE user_role IN ('rank_and_file','division_manager','department_manager','general_manager','assistant_general_manager') AND company_id IS NOT NULL AND company_id <> '';`,
      );

      return employeeIds;
    } catch (error) {
      throw new RpcException(error);
    }
  }

  async getMonthHourlyRateByEmployeeId(employeeId: string) {
    try {
      const monthlyRate = await this.entityRepository.query(
        `
        SELECT 
          amount, 
          concat(sg.salary_grade, '-',sg.step_increment) salaryGrade,
          sg.salary_grade salaryGradeLevel,
          sg.step_increment stepIncrement,
          pp.daily_rate dailyRate
        FROM salary_grade sg 
          RIGHT JOIN plantilla_positions pp ON pp.salary_grade_id_fk = sg._id
          INNER JOIN employees e ON e._id = pp.employee_id_fk WHERE e._id = ?;`,
        [employeeId],
      );

      if (typeof monthlyRate[0] !== 'undefined') {
        const hourlyRate = parseFloat((monthlyRate[0].amount / 22 / 8).toFixed(2));
        return {
          monthlyRate: monthlyRate[0].amount,
          hourlyRate,
          salaryGrade: monthlyRate[0].salaryGrade,
          salaryGradeLevel: monthlyRate[0].salaryGradeLevel,
          stepIncrement: monthlyRate[0].stepIncrement,
          dailyRate: monthlyRate[0].dailyRate,
        };
      } else return { monthlyRate: null, hourlyRate: null, salaryGrade: null, salaryGradeLevel: null, stepIncrement: null, dailyRate: null };
    } catch (error) {
      console.log(error);
      return { monthlyRate: null, hourlyRate: null, salaryGrade: null, salaryGradeLevel: null, stepIncrement: null, dailyRate: null };
    }
  }

  async getSalaryGradeIdOrDailyRateByEmployeeId(employeeId: string) {
    return (
      await this.entityRepository.query(
        `
      SELECT amount salaryGradeAmount, daily_rate dailyRate FROM plantilla_positions pp 
          LEFT JOIN salary_grade sg ON pp.salary_grade_id_fk = sg._id
      WHERE employee_id_fk = ?`,
        [employeeId],
      )
    )[0];
  }

  async getEmployeeNatureOfAppointment(employeeId: string) {
    try {
      return (
        await this.entityRepository.query(
          `
      SELECT DISTINCT pp.nature_of_appointment natureOfAppointment 
        FROM plantilla_positions pp 
      WHERE pp.employee_id_fk = ?;`,
          [employeeId],
        )
      )[0].natureOfAppointment;
    } catch (error) {
      throw new RpcException(error.message);
    }
  }

  /**
   * Employees under a manager ({ value, label }), used by the portal training nomination dropdown
   * (GET employees/supervisors/:employee_id/subordinates) and LMS (get_employees_under_manager).
   * Separated employees (latest NOSI/NOSA 'inactive', effective on or before today) are left out.
   */
  async getSubordinates(employeeId: string) {
    const subordinates = (await this.entityRepository.query(`CALL sp_get_employees_under_manager(?);`, [employeeId]))[0] as { value: string; label: string }[];
    const separated = await this.getSeparatedEmployeeIds();
    return subordinates.filter((subordinate) => !separated.has(subordinate.value));
  }

  /** Employees whose latest NOSI/NOSA record is 'inactive' (retirement, resignation, death, ...) effective on or before today. */
  async getSeparatedEmployeeIds(): Promise<Set<string>> {
    const rows = (await this.entityRepository.query(`
      SELECT nn.employee_id_fk employeeId
        FROM nosi_nosa nn
       WHERE nn.status = 'inactive'
         AND nn.effectivity_date <= CURDATE()
         AND nn.effectivity_date = (SELECT MAX(nn2.effectivity_date) FROM nosi_nosa nn2 WHERE nn2.employee_id_fk = nn.employee_id_fk);
    `)) as { employeeId: string }[];
    return new Set(rows.map((row) => row.employeeId));
  }

  async getSubordinatesWithCompanyId(employeeId: string) {
    return (await this.entityRepository.query(`CALL sp_get_employees_with_company_id_under_manager(?);`, [employeeId]))[0];
  }

  async isGeneralManager(employeeId: string) {
    try {
      const { isGeneralManager } = (await this.entityRepository.query(`SELECT is_general_manager(?) isGeneralManager;`, [employeeId]))[0];
      if (isGeneralManager === 1) return true;
      return false;
    } catch (error) {
      throw new RpcException(error.message);
    }
  }

  private getUserRole(salaryGrade: number) {
    if (salaryGrade < 24) return UserRole.RANK_AND_FILE;
    else if (salaryGrade === 24) return UserRole.DIVISION_MANAGER;
    else if (salaryGrade === 26) return UserRole.DEPARTMENT_MANAGER;
    else if (salaryGrade === 27) return UserRole.ASSISTANT_GENERAL_MANAGER;
    else if (salaryGrade === 28) return UserRole.GENERAL_MANAGER;
    else if (salaryGrade === 0) return UserRole.BOARD_MEMBER;
  }

  /* find employee details by plantilla id */
  async getEmployeeDetailsByPlantillaId(plantillaId: string) {
    try {
      const plantilla = await this.entityRepository.query(
        `select em._id employeeId, get_employee_fullname(em._id) fullName, em.company_id companyId, pp.nature_of_appointment natureOfAppointment from plantilla_positions pp left join employees em on pp.employee_id_fk = em._id where pp._id = ?`,
        [plantillaId],
      );

      const photoUrl = (await this.getEmployeePortalDetails(plantilla[0].employeeId)).photoUrl;

      return {
        photoUrl: photoUrl,
        name: plantilla[0].fullName,
        companyId: plantilla[0].companyId,
        natureOfAppointment: plantilla[0].natureOfAppointment,
      };
    } catch (error) {
      Logger.error(error);
      throw new HttpException('Not found', HttpStatus.NOT_FOUND);
    }
  }

  async getEmployeePosition(employeeId: string) {
    try {
      const result = await this.entityRepository.query(`SELECT _id id, position_title positionTitle FROM plantilla_positions WHERE employee_id_fk = ?;`, [employeeId]);
      if (result.length === 0) return null;
      return result[0];
    } catch (error) {
      return null;
    }
  }

  /**
   * Report on Employee Information.
   *  - Only employees active on the active roll date (asOf, default today), based on NOSI/NOSA:
   *      * the latest record effective on or before the date is not 'inactive' (retired, resigned, deceased ...)
   *      * no record yet on the date: included only when the employee's first record is permanent / casual
   *        (records encoded late); a job order / contract of service whose first record is later was not yet hired
   *  - Nature of appointment filter ('' = all)
   *  - Salary grade / amount in effect on the date (NOSI/NOSA), else the plantilla position's
   *  - Age on the date; addresses without empty parts; columns kept only when selected (TIN was always removed)
   * Built with a few queries in HRIS (+ portal tables) instead of several microservice calls per employee.
   */
  async generateReportOnEmployeeDetails(employeeDetailsFilter: {
    companyId: boolean | string;
    employeeId: string;
    natureOfAppointment: NatureOfAppointment | string;
    personalDetails: boolean | string;
    gsis: boolean | string;
    pagibig: boolean | string;
    sss: boolean | string;
    tin: boolean | string;
    residentialAddress: boolean | string;
    permanentAddress: boolean | string;
    primaryEducation: boolean | string;
    secondaryEducation: boolean | string;
    vocationalCourse: boolean | string;
    collegeEducation: boolean | string;
    graduateStudies: boolean | string;
    eligibility: boolean | string;
    dateHired: boolean | string;
    philhealth: boolean | string;
    assignment: boolean | string;
    office: boolean | string;
    department: boolean | string;
    division: boolean | string;
    positionTitle: boolean | string;
    salaryGrade: boolean | string;
    amount: boolean | string;
    asOf?: string;
  }) {
    const portal = process.env.PORTAL_DB_NAME;
    const f = employeeDetailsFilter;
    const on = (v: boolean | string | undefined) => v !== undefined && v !== null && v.toString() === 'true';
    const asOf = f.asOf && /^\d{4}-\d{2}-\d{2}$/.test(f.asOf) ? f.asOf : new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10); // today in Asia/Manila
    const natureOfAppointment = f.natureOfAppointment && !['false', 'all', 'undefined'].includes(f.natureOfAppointment.toString()) ? f.natureOfAppointment.toString() : '';
    const employeeId = f.employeeId && f.employeeId !== 'undefined' ? f.employeeId : '';

    const rows = (await this.entityRepository.query(
      `
      SELECT * FROM (
        SELECT
          emp._id employeeId,
          get_employee_fullname2(emp._id) fullName,
          emp.company_id companyId,
          pp.position_title positionTitle,
          pp.nature_of_appointment natureOfAppointment,
          get_employee_assignment_id(emp._id) assignmentId,
          get_employee_assignment(emp._id) assignment,
          (SELECT IF(n.status = 'inactive', 'inactive', 'active') FROM nosi_nosa n
            WHERE n.employee_id_fk = emp._id AND n.effectivity_date <= ?
            ORDER BY n.effectivity_date DESC, n.created_at DESC LIMIT 1) statusOnDate,
          (SELECT p2.nature_of_appointment FROM nosi_nosa n LEFT JOIN plantilla_positions p2 ON p2._id = n.position_id_fk
            WHERE n.employee_id_fk = emp._id ORDER BY n.effectivity_date ASC, n.created_at ASC LIMIT 1) firstAppointment,
          (SELECT CONCAT(sg.salary_grade, ' - ', sg.step_increment) FROM nosi_nosa n INNER JOIN salary_grade sg ON sg._id = n.adjusted_salary_grade_id_fk
            WHERE n.employee_id_fk = emp._id AND n.effectivity_date <= ? AND n.status IN ('approved nosi', 'approved nosa')
            ORDER BY n.effectivity_date DESC, n.created_at DESC LIMIT 1) nosiSalaryGrade,
          NULLIF(get_nosi_nosa_salary_grade_amount(emp._id, ?), 0) nosiSalaryGradeAmount,
          NULLIF(get_nosi_nosa_daily_rate(emp._id, ?), 0) nosiDailyRate,
          CONCAT(psg.salary_grade, ' - ', psg.step_increment) plantillaSalaryGrade,
          psg.amount plantillaSalaryGradeAmount,
          pp.daily_rate plantillaDailyRate,
          pe.sex sex,
          DATE_FORMAT(pe.birth_date, '%M %d, %Y') birthDate,
          TIMESTAMPDIFF(YEAR, pe.birth_date, ?) age,
          u.email email,
          gi.gsis_number gsis, gi.pagibig_number pagibig, gi.sss_number sss, gi.philhealth_number philhealth, gi.tin_number tin,
          pi.height height, pi.weight weight, pi.blood_type bloodType, pi.birth_place birthPlace, pi.civil_status civilStatus,
          NULLIF(CONCAT_WS(', ', NULLIF(TRIM(CONCAT_WS(' ', NULLIF(pa.house_number, ''), NULLIF(pa.street, ''))), ''),
                 NULLIF(pa.subdivision, ''), NULLIF(pa.barangay, ''), NULLIF(pa.city, ''), NULLIF(pa.province, ''), NULLIF(pa.zip_code, '')), '') permanentAddress,
          NULLIF(CONCAT_WS(', ', NULLIF(TRIM(CONCAT_WS(' ', NULLIF(ra.house_number, ''), NULLIF(ra.street, ''))), ''),
                 NULLIF(ra.subdivision, ''), NULLIF(ra.barangay, ''), NULLIF(ra.city, ''), NULLIF(ra.province, ''), NULLIF(ra.zip_code, '')), '') residentialAddress,
          IF(ee.user_id_fk IS NULL, NULL, CONCAT(IF(ee.year_graduated IS NOT NULL, 'Graduated', 'Attended'), ' (',
             IF(ee.year_graduated IS NOT NULL, ee.year_graduated, CONCAT_WS('-', ee.from, ee.to)), ')')) primaryEducation,
          IF(es.user_id_fk IS NULL, NULL, CONCAT(IF(es.year_graduated IS NOT NULL, 'Graduated', 'Attended'), ' (',
             IF(es.year_graduated IS NOT NULL, es.year_graduated, CONCAT_WS('-', es.from, es.to)), ')')) secondaryEducation,
          ${portal}get_vocational(emp._id) vocationalCourse,
          ${portal}get_college(emp._id) collegeEducation,
          ${portal}get_graduate(emp._id) graduateStudies,
          ${portal}get_eligibility(emp._id) eligibility,
          ${portal}get_date_hired_from_pds(emp._id) dateHired
        FROM employees emp
          INNER JOIN plantilla_positions pp ON pp.employee_id_fk = emp._id
          LEFT JOIN salary_grade psg ON psg._id = pp.salary_grade_id_fk
          LEFT JOIN ${portal}employees pe ON pe.user_id_fk = emp._id
          LEFT JOIN ${portal}users u ON u.user_id = emp._id
          LEFT JOIN ${portal}pds_basic_government_info gi ON gi.user_id_fk = emp._id
          LEFT JOIN ${portal}pds_basic_personal_info pi ON pi.user_id_fk = emp._id
          LEFT JOIN ${portal}pds_basic_permanent_address pa ON pa.user_id_fk = emp._id
          LEFT JOIN ${portal}pds_basic_residential_address ra ON ra.user_id_fk = emp._id
          LEFT JOIN ${portal}pds_education_elementary ee ON ee.user_id_fk = emp._id
          LEFT JOIN ${portal}pds_education_secondary es ON es.user_id_fk = emp._id
        WHERE pp.position_title <> 'Chairman'
          AND (? = '' OR pp.nature_of_appointment = ?)
          AND (? = '' OR emp._id = ?)
      ) employees
      WHERE (statusOnDate = 'active' OR (statusOnDate IS NULL AND (firstAppointment IS NULL OR firstAppointment IN ('permanent', 'casual'))))
      ORDER BY fullName ASC;`,
      [asOf, asOf, asOf, asOf, asOf, natureOfAppointment, natureOfAppointment, employeeId, employeeId],
    )) as Record<string, any>[];

    // office / department / division names of each assignment (one call per distinct assignment)
    const orgNames = new Map<string, { officeName: string | null; departmentName: string | null; divisionName: string | null }>();
    for (const assignmentId of [...new Set(rows.map((r) => r.assignmentId).filter(Boolean))]) {
      const result = await this.entityRepository.query(`CALL sp_get_office_department_division(?);`, [assignmentId]);
      orgNames.set(assignmentId, result?.[0]?.[0] ?? { officeName: null, departmentName: null, divisionName: null });
    }

    return rows.map((r) => {
      const org = orgNames.get(r.assignmentId) ?? { officeName: null, departmentName: null, divisionName: null };
      const isSalaryGradeBased = r.natureOfAppointment === 'permanent' || r.natureOfAppointment === 'casual';
      const row: Record<string, any> = {
        fullName: r.fullName,
        natureOfAppointment: r.natureOfAppointment,
        companyId: r.companyId,
        positionTitle: r.positionTitle,
        assignment: r.assignment,
        office: org.officeName,
        department: org.departmentName,
        division: org.divisionName,
        sex: r.sex,
        birthDate: r.birthDate,
        age: r.age,
        email: r.email,
        civilStatus: r.civilStatus,
        birthPlace: r.birthPlace,
        height: r.height,
        weight: r.weight,
        bloodType: r.bloodType,
        dateHired: r.dateHired,
        residentialAddress: r.residentialAddress,
        permanentAddress: r.permanentAddress,
        gsis: r.gsis,
        pagibig: r.pagibig,
        philhealth: r.philhealth,
        sss: r.sss,
        tin: r.tin,
        primaryEducation: r.primaryEducation,
        secondaryEducation: r.secondaryEducation,
        vocationalCourse: r.vocationalCourse,
        collegeEducation: r.collegeEducation,
        graduateStudies: r.graduateStudies,
        eligibility: r.eligibility,
        salaryGrade: isSalaryGradeBased ? r.nosiSalaryGrade ?? r.plantillaSalaryGrade : null,
        salaryGradeAmount: isSalaryGradeBased ? r.nosiSalaryGradeAmount ?? r.plantillaSalaryGradeAmount : r.nosiDailyRate ?? r.plantillaDailyRate,
      };
      const keep: Array<[boolean | string, string[]]> = [
        [f.companyId, ['companyId']],
        [f.positionTitle, ['positionTitle']],
        [f.assignment, ['assignment']],
        [f.office, ['office']],
        [f.department, ['department']],
        [f.division, ['division']],
        [f.dateHired, ['dateHired']],
        [f.residentialAddress, ['residentialAddress']],
        [f.permanentAddress, ['permanentAddress']],
        [f.gsis, ['gsis']],
        [f.pagibig, ['pagibig']],
        [f.philhealth, ['philhealth']],
        [f.sss, ['sss']],
        [f.tin, ['tin']],
        [f.primaryEducation, ['primaryEducation']],
        [f.secondaryEducation, ['secondaryEducation']],
        [f.vocationalCourse, ['vocationalCourse']],
        [f.collegeEducation, ['collegeEducation']],
        [f.graduateStudies, ['graduateStudies']],
        [f.eligibility, ['eligibility']],
        [f.salaryGrade, ['salaryGrade']],
        [f.amount, ['salaryGradeAmount']],
        [f.personalDetails, ['sex', 'birthDate', 'age', 'email', 'civilStatus', 'birthPlace', 'height', 'weight', 'bloodType']],
      ];
      for (const [selected, keys] of keep) if (!on(selected)) keys.forEach((key) => delete row[key]);
      return row;
    });
  }

  async getHrdManager() {
    return (
      await this.entityRepository.query(`
    SELECT employeeId FROM 
    ((SELECT pp.employee_id_fk employeeId FROM plantilla_positions pp 
      INNER JOIN department_positions dp ON dp.position_id_fk = pp._id 
      INNER JOIN departments d ON dp.department_id_fk = d._id 
    WHERE pp.position_title = 'Department Manager A' AND d.name = 'Human Resource Department') 
    UNION
    (
      SELECT employeeId FROM officer_in_charge_view 
      WHERE oicOrgName = 'Human Resource Department' AND oicPosition = 'OIC-Department Manager'
    )) hrdManagers WHERE employeeId IS NOT NULL;`)
    )[0].employeeId;
  }

  async getTddManager() {
    return (
      await this.entityRepository.query(`
    SELECT employeeId FROM 
    ((SELECT pp.employee_id_fk employeeId FROM plantilla_positions pp 
      INNER JOIN division_positions dp ON dp.position_id_fk = pp._id 
      INNER JOIN divisions d ON dp.division_id_fk = d._id 
    WHERE pp.position_title = 'Division Manager A' AND d.name = 'Training and Development Division') 
    UNION
    (
      SELECT employeeId FROM officer_in_charge_view 
      WHERE oicOrgName = 'Training and Development Division' AND oicPosition = 'OIC-Division Manager'
    )) hrdManagers WHERE employeeId IS NOT NULL;`)
    )[0].employeeId;
  }

  async getGeneralManager() {
    return (
      await this.entityRepository.query(`
    SELECT employeeId FROM
    ((SELECT pp.employee_id_fk employeeId FROM plantilla_positions pp
      INNER JOIN office_positions op ON op.position_id_fk = pp._id
      INNER JOIN office o ON op.office_id_fk = o._id
    WHERE pp.position_title = 'General Manager A' AND o.name = 'Office of the General Manager')
    UNION
    (
      SELECT employeeId FROM officer_in_charge_view
      WHERE oicOrgName = 'Office of the General Manager' AND oicPosition = 'OIC-General Manager'
    )) hrdManagers WHERE employeeId IS NOT NULL;`)
    )[0].employeeId;
  }

  /**
   * @author RV
   * @description Get Employee list by nature of appointment
   * @returns array { employeeId: string, fullName: string }[]
   */
  async getEmployeesByNatureOfAppointment(natureOfAppointment: NatureOfAppointment) {
    try {
      return await this.entityRepository.query(
        `
        SELECT distinct employee_id_fk employeeId,get_employee_fullname2(employee_id_fk) fullName 
          FROM plantilla_positions WHERE nature_of_appointment = ? AND employee_id_fk IS NOT NULL 
        ORDER BY get_employee_fullname2(employee_id_fk) ASC;`,
        [natureOfAppointment],
      );
    } catch (error) {
      throw new HttpException(error.message, error.status);
    }
  }

  async getEmployeesByNatureOfAppointmentAndEmployeeIdRange(natureOfAppointment: NatureOfAppointment, employeeIds: string[]) {
    try {
      return await this.entityRepository.query(
        `
        SELECT distinct employee_id_fk employeeId,get_employee_fullname2(employee_id_fk) fullName 
          FROM plantilla_positions WHERE nature_of_appointment = ? AND employee_id_fk IN (?) AND employee_id_fk IS NOT NULL 
        ORDER BY get_employee_fullname2(employee_id_fk) ASC;`,
        [natureOfAppointment, employeeIds],
      );
    } catch (error) {
      throw new HttpException(error.message, error.status);
    }
  }

  /**
   * @author RV
   * @param includeGm boolean
   * @description used for getting training certification signatories
   */
  async getSignatoriesForTrainingCertification(includeGm: boolean) {
    const hrdManagerId = await this.getHrdManager();
    const hrdDetails = await this.getEmployeeDetailsWithSignatureByEmployeeId(hrdManagerId);
    console.log(hrdDetails);

    const tddManagerId = await this.getTddManager();
    const tddDetails = await this.getEmployeeDetailsWithSignatureByEmployeeId(tddManagerId);
    console.log(tddDetails);

    const gmId = await this.getGeneralManager();
    const gmDetails = await this.getEmployeeDetailsWithSignatureByEmployeeId(gmId);
    console.log(gmDetails);

    return {
      tddMgr: {
        name: tddDetails.employeeFullName,
        signature: tddDetails.signatureUrl,
        position: tddDetails.assignment.positionTitle === 'OIC-Division Manager' ? 'Acting Division Manager' : tddDetails.assignment.positionTitle,
      },
      hrdMgr: {
        name: hrdDetails.employeeFullName,
        signature: hrdDetails.signatureUrl,
        position: hrdDetails.assignment.positionTitle === 'OIC-Department Manager' ? 'Acting Department Manager' : hrdDetails.assignment.positionTitle,
      },
      gm: includeGm
        ? {
            name: gmDetails.employeeFullName,
            signature: hrdDetails.signatureUrl,
            position: gmDetails.assignment.positionTitle === 'OIC-General Manager' ? 'Acting General Manager' : gmDetails.assignment.positionTitle,
          }
        : null,
    };
  }

  /**
   * @dateCreated 2025-02-25
   * @description this function is used for updating Employee's (Name, Title Prefix/Suffix, Birthday, Sex)
   * @param updateBasicEmployeeInfoDto
   * @author RV
   * @returns Promise<BasicEmployeeInfo>
   */
  async updateBasicEmployeeInfo(updateBasicEmployeeInfoDto: UpdateBasicEmployeeInfoDto) {
    try {
      const { dailyRate, email, employeeId, firstName, lastName, middleName, nameExtension, phoneNumber, sex, birthday, titlePrefix, titleSuffix, civilStatus } =
        updateBasicEmployeeInfoDto;
      const special = employeeSpecialGroupValues(updateBasicEmployeeInfoDto);
      const civil = civilStatus && civilStatus.toString() !== '' ? civilStatus : null;
      await this.entityRepository.manager.transaction(async (transactionalEntityManager) => {
        //Update Employee details in RSP
        await transactionalEntityManager
          .createQueryBuilder()
          .update(Employees)
          .set({
            firstName,
            middleName,
            lastName,
            nameExtension,
            titlePrefix,
            titleSuffix,
            ...special.dates,
            ...(civil ? { civilStatus: civil } : {}),
          })
          .where('_id=:employeeId', { employeeId })
          .execute();

        //Update Employee daily rate in RSP
        await transactionalEntityManager
          .createQueryBuilder()
          .update(PlantillaPositions)
          .set({
            dailyRate: dailyRate.toString() === '' ? null : dailyRate,
          })
          .where('employee_id_fk = :employeeId', { employeeId })
          .execute();

        //Update Employee Details in Portal
        await transactionalEntityManager.query(
          `
          UPDATE ${process.env.PORTAL_DB_NAME}employees SET 
            first_name=?, middle_name=?, last_name=?, name_ext=?, sex=?, birth_date=?,mobile_number=?,email_address=? WHERE 
          user_id_fk=?;
        `,
          [firstName, middleName, lastName, nameExtension, sex, birthday, phoneNumber, email, employeeId],
        );

        // Indigenous group, PWD, Solo Parent: PDS question 40 a, b and c (row created with the other answers 'No' when the employee has none yet)
        const pdsSpecial = await transactionalEntityManager.query(
          `UPDATE ${process.env.PORTAL_DB_NAME}pds_indigenous_pwd_soloparent
              SET is_indigenous_member = ?, indigenous_member_details = ?, is_pwd = ?, pwd_id_number = ?, is_soloparent = ?, soloparent_id_number = ?
            WHERE user_id_fk = ?;`,
          [special.pds.isIndigenous ? 1 : 0, special.pds.indigenousGroup, special.pds.isPwd ? 1 : 0, special.pds.pwdIdNumber, special.pds.isSoloParent ? 1 : 0, special.pds.soloParentIdNumber, employeeId],
        );
        if (Number(pdsSpecial?.affectedRows ?? 0) === 0 && (special.pds.isIndigenous || special.pds.isPwd || special.pds.isSoloParent))
          await transactionalEntityManager.query(
            `INSERT INTO ${process.env.PORTAL_DB_NAME}pds_indigenous_pwd_soloparent
               (indigenous_pwd_soloparent_id, is_indigenous_member, indigenous_member_details, is_pwd, pwd_id_number, is_soloparent, soloparent_id_number, user_id_fk)
             VALUES (UUID(), ?, ?, ?, ?, ?, ?, ?);`,
            [special.pds.isIndigenous ? 1 : 0, special.pds.indigenousGroup, special.pds.isPwd ? 1 : 0, special.pds.pwdIdNumber, special.pds.isSoloParent ? 1 : 0, special.pds.soloParentIdNumber, employeeId],
          );

        //Update Employee Username(email) in Portal
        await transactionalEntityManager.query(`UPDATE ${process.env.PORTAL_DB_NAME}users SET email=? WHERE user_id=?`, [email, employeeId]);
        //Update Civil Status  in Portal
        if (civilStatus.toString() !== '')
          await transactionalEntityManager.query(`UPDATE ${process.env.PORTAL_DB_NAME}pds_basic_personal_info SET civil_status = ? WHERE user_id_fk = ?;`, [
            civilStatus,
            employeeId,
          ]);
      });
      return updateBasicEmployeeInfoDto;
    } catch (error) {
      if (error instanceof HttpException) throw error;
      throw new InternalServerErrorException(error.message);
    }
  }

  /**
   * @dateCreated 2025-02-25
   * @description this function is used for fetching Employee's (Name, Title Prefix/Suffix, Birthday, Sex)
   * @param employeeId
   * @author RV
   * @returns Promise<BasicEmployeeInfo>
   */
  async getBasicEmployeeInfo(employeeId: string): Promise<BasicEmployeeInfo> | null {
    try {
      const employee = await this.employeeRepository.query(
        `
        SELECT 
            h_emp._id employeeId, 
            h_emp.first_name firstName, 
            h_emp.middle_name middleName, 
            h_emp.last_name lastName, 
            h_emp.name_extension nameExtension, 
            h_emp.title_prefix titlePrefix,
            h_emp.title_suffix titleSuffix,
            p_emp.sex sex,
            p_emp.mobile_number phoneNumber,
            p_emp.email_address email,
            DATE_FORMAT(p_emp.birth_date,'%Y-%m-%d') birthday,
            COALESCE(pbpi.civil_status, h_emp.civil_status) civilStatus,
            pp.daily_rate dailyRate,
            COALESCE(pips.is_pwd, 0) isPwd,
            NULLIF(pips.pwd_id_number, '') pwdIdNumber,
            DATE_FORMAT(h_emp.pwd_id_expiration_date,'%Y-%m-%d') pwdIdExpirationDate,
            COALESCE(pips.is_soloparent, 0) isSoloParent,
            COALESCE(pips.soloparent_id_number, '') soloParentIdNumber,
            COALESCE(pips.is_indigenous_member, 0) isIndigenous,
            NULLIF(pips.indigenous_member_details, '') indigenousGroup,
            DATE_FORMAT(h_emp.solo_parent_id_issuance_date,'%Y-%m-%d') soloParentIdIssuanceDate,
            DATE_FORMAT(h_emp.solo_parent_id_expiration_date,'%Y-%m-%d') soloParentIdExpirationDate
        FROM employees h_emp 
          INNER JOIN ${process.env.PORTAL_DB_NAME}employees p_emp ON h_emp._id = p_emp.user_id_fk
          INNER JOIN plantilla_positions pp ON pp.employee_id_fk = h_emp._id
          LEFT JOIN ${process.env.PORTAL_DB_NAME}pds_basic_personal_info pbpi ON pbpi.user_id_fk = h_emp._id 
          LEFT JOIN ${process.env.PORTAL_DB_NAME}pds_indigenous_pwd_soloparent pips ON pips.user_id_fk = h_emp._id 
        WHERE h_emp._id = ?;`,
        [employeeId],
      );
      return employee.length > 0 ? { ...employee[0], isPwd: Number(employee[0].isPwd) === 1, isSoloParent: Number(employee[0].isSoloParent) === 1, isIndigenous: Number(employee[0].isIndigenous) === 1 } : null;
    } catch (error) {
      throw new NotFoundException(error.message);
    }
  }

  async getAllEmployeesWithPagination(pagination: { page: number; limit: number; name: string }) {
    try {
      const { page, limit, name } = pagination;
      const _items = (await this.entityRepository.query(`CALL sp_get_all_employees_paginated(?,?,?);`, [page, limit, name]))[0];
      let totalItems = 0;
      let items = [];
      if (_items.length > 0) {
        items = await Promise.all(
          _items.map(async (item) => {
            const { totalCount, ...rest } = item;
            return rest;
          }),
        );
        totalItems = _items[0].totalCount;
      }
      if (page !== 0 && limit !== 0) {
        const meta = {
          totalItems,
          itemCount: _items.length,
          itemsPerPage: Number(limit),
          totalPages: totalItems / limit > 1 ? Math.ceil(totalItems / limit) : 1,
          currentPage: Number(page),
        };
        console.log({ items, meta });
        return { items, meta };
      }
      return items;
    } catch (error) {
      throw new NotFoundException(error.message);
    }
  }

  async getSimpleEmployeeDetails(employeeId: string) {
    try {
      const employeeDetails = (
        await this.employeeRepository.query(
          `
        SELECT
            hris_emp._id employeeId,
            hris_emp.company_id companyId,
            ${process.env.HRMS_DB_NAME}get_employee_fullname2(hris_emp._id) name,
            ${process.env.HRMS_DB_NAME}get_employee_position_or_oic(hris_emp._id) positionTitle,
            ${process.env.HRMS_DB_NAME}get_employee_assignment_or_oic(hris_emp._id) assignment,
            port_emp.mobile_number mobileNumber,
            port_emp.photo_url photoUrl
        FROM ${process.env.HRMS_DB_NAME}employees hris_emp
        INNER JOIN ${process.env.PORTAL_DB_NAME}employees port_emp ON hris_emp._id=port_emp.user_id_fk
        WHERE ${process.env.HRMS_DB_NAME}get_employee_position_or_oic(hris_emp._id) IS NOT NULL AND 
        hris_emp._id = ? 
        `,
          [employeeId],
        )
      )[0];
      console.log(employeeDetails);
      return employeeDetails;
    } catch (error) {
      throw new NotFoundException(error.message);
    }
  }
}
