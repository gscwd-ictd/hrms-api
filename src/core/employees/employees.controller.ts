import { Body, Controller, Get, HttpException, HttpStatus, Param, Post, Put, Query, Req, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { MAX_IMAGE_BYTES } from './utils/employee-image.util';
import { EmployeeDTO, UpdateBasicEmployeeInfoDto } from 'src/core/employees/data/dtos/employee.dto';
import { EmployeesService } from './employees.service';
import { NatureOfAppointment } from 'src/global/utils/enums/nature-of-appointment.enum';
import { BasicEmployeeInfo } from './utils/employee.type';
import { RegisterCasualJobOrderDto } from './utils/casual-job-order-registration.util';
import { RegisterPermanentEmployeeDto } from './utils/permanent-registration.util';

@Controller('employees')
export class EmployeesController {
  constructor(private readonly employeesService: EmployeesService) {}

  @Get('/name/')
  async getEmployeesByNameMatch(@Query('value') name: string) {
    if (name === undefined) return await this.employeesService.getAllEmployeeNames();
    return await this.employeesService.getEmployeesByNameMatch(name);
  }

  /** HR separates an employee (inactive NOSI/NOSA on the termination effectivity) */
  @Post('separation')
  async separateEmployee(
    @Body() dto: { employeeId: string; separationType: string; lastWorkingDay: string; terminationEffectivity: string; remarks?: string },
  ) {
    return await this.employeesService.separateEmployee(dto);
  }

  /** cached; ?refresh=true rebuilds the list */
  @Get('')
  async getAllEmployeesList(@Query('refresh') refresh?: string, @Req() req?: any) {
    // signed-in users other than the super user / HR personnel see only their own org unit and the units under it
    const list = (await this.employeesService.getAllEmployees(refresh === 'true')) as unknown[];
    return await this.employeesService.scopeEmployeeRoll(list, req?.session?.user);
  }

  /** cached; ?refresh=true rebuilds the list */
  @Get('/inactive')
  async getAllInactiveEmployeesList(@Query('refresh') refresh?: string, @Req() req?: any) {
    const list = (await this.employeesService.getAllInactiveEmployees(refresh === 'true')) as unknown[];
    return await this.employeesService.scopeEmployeeRoll(list, req?.session?.user);
  }

  @Get('test/test/test/test')
  async testEmail() {
    return await this.employeesService.testEmail();
  }

  @Get('/sub')
  async getEmployeesUnderSupervisor(employeeId: string) {
    return await this.employeesService.getEmployeesUnderSupervisor(employeeId);
  }

  @Get('/:organization_id/list/')
  async getEmployeesByOrgIdAlone(@Param('organization_id') orgId: string) {
    return await this.employeesService.getEmployeesByOrgIdAlone(orgId);
  }

  /** active Job Order employees (dropdown for Casual registration) */
  @Get('casual-job-order/job-order-employees')
  async getJobOrderEmployeesForCasual() {
    return await this.employeesService.getJobOrderEmployeesForCasual();
  }

  /** HR: reset an employee's Employee Portal password to the default (@juan2026044, @juanjr2026044) */
  @Post('portal-password/reset/:employee_id')
  async resetPortalPasswordToDefault(@Param('employee_id') employeeId: string) {
    return await this.employeesService.resetPortalPasswordToDefault(employeeId);
  }

  /** next Employee No. a new Casual / Job Order registration will get (header counter) */
  /** default office email that is still free (name + extension, then with the middle initial) */
  @Get('casual-job-order/default-email')
  async getDefaultCasualJobOrderEmail(
    @Query('firstName') firstName: string,
    @Query('middleName') middleName: string,
    @Query('lastName') lastName: string,
    @Query('nameExtension') nameExtension: string,
  ) {
    return await this.employeesService.getDefaultCasualJobOrderEmail(firstName, middleName, lastName, nameExtension);
  }

  @Get('casual-job-order/next-employee-no')
  async getNextCasualJobOrderEmployeeNo() {
    return await this.employeesService.getNextCasualJobOrderEmployeeNo();
  }

  /** Casual / Job Order registration (hris_prod + Employee Portal account) */
  @Get('permanent/accepted-applicants')
  async getAcceptedApplicantsForRegistration() {
    return await this.employeesService.getAcceptedApplicantsForRegistration();
  }

  @Post('permanent')
  async registerPermanentEmployee(@Body() dto: RegisterPermanentEmployeeDto) {
    return await this.employeesService.registerPermanentEmployee(dto);
  }

  @Post('casual-job-order')
  async registerCasualJobOrder(@Body() dto: RegisterCasualJobOrderDto) {
    return await this.employeesService.registerCasualJobOrder(dto);
  }

  @Post()
  async addEmployeeWithRegisterLink(@Body() addEmployeeObj: EmployeeDTO) {
    return await this.employeesService.addEmployeeWithRegisterLink(addEmployeeObj);
  }

  @Get()
  async getEmployeesWithPositions() {
    return await this.employeesService.getAllEmployees();
  }

  @Get('/options/')
  async getAllPermanentCasualEmployees() {
    return await this.employeesService.getAllPermanentCasualEmployees();
  }

  @Get('/options/v2/')
  async getAllPermanentCasualEmployees2() {
    return await this.employeesService.getAllPermanentCasualEmployees2();
  }

  @Get('asd/asd/asd/asd/asd/:employee_id')
  async getEmployeeWithSupervisor(@Param('employee_id') employeeId: string) {
    return await this.employeesService.getEmployeeWithSupervisor(employeeId);
  }

  @Get('asd/asd/asd/asd')
  async getAllEmployeesWithSupervisor() {
    return await this.employeesService.getAllEmployeesWithSupervisor();
  }

  @Get('/:employee_id/company-id')
  async getCompanyIdByEmployeeId(@Param('employee_id') employeeId: string) {
    return await this.employeesService.getCompanyIdByEmployeeId(employeeId);
  }

  /** photo and signature file names (employee details header) */
  @Get(':employee_id/photo-signature')
  async getEmployeePhotoAndSignature(@Param('employee_id') employeeId: string) {
    return await this.employeesService.getEmployeePhotoAndSignature(employeeId);
  }

  /** upload the employee photo (multipart, field "file"; JPG / PNG / WEBP up to 5 MB) */
  @Put(':employee_id/photo')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_IMAGE_BYTES } }))
  async uploadEmployeePhoto(@Param('employee_id') employeeId: string, @UploadedFile() file: Express.Multer.File) {
    return await this.employeesService.uploadEmployeeImage(employeeId, 'photo', file);
  }

  /** upload the employee signature (multipart, field "file"; JPG / PNG / WEBP up to 5 MB) */
  @Put(':employee_id/signature')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_IMAGE_BYTES } }))
  async uploadEmployeeSignature(@Param('employee_id') employeeId: string, @UploadedFile() file: Express.Multer.File) {
    return await this.employeesService.uploadEmployeeImage(employeeId, 'signature', file);
  }

  @Get(':id')
  async getAnEmployeeById(@Param('id') _id: string) {
    try {
      return await this.employeesService.getEmployeeDetails(_id);
    } catch (error) {
      throw new HttpException('Employee not found', HttpStatus.NOT_FOUND);
    }
  }

  @Get('employee-portal/details/:id')
  async getEmployeePortalDetails(@Param('id') _id: string) {
    return await this.employeesService.getEmployeePortalDetails(_id);
  }

  @Get('company-id/:company_id')
  async getEmployeeDetailsByCompanyId(@Param('company_id') companyId: string) {
    return await this.employeesService.getEmployeeDetailByCompanyId(companyId);
  }

  @Get('supervisors/:employee_id/subordinates')
  async getSubordinates(@Param('employee_id') employeeId: string) {
    return await this.employeesService.getSubordinates(employeeId);
  }

  /* find employee details by plantilla id */
  @Get('plantilla/:plantillaId')
  async getEmployeeDetailsByPlantillaId(@Param('plantillaId') plantillaId: string) {
    return await this.employeesService.getEmployeeDetailsByPlantillaId(plantillaId);
  }

  @Get('plantilla-positions/get-everything/:employee_id')
  async getEmployeePosition(@Param('employee_id') employeeId: string) {
    //return employeeId;
    return await this.employeesService.getEmployeePosition(employeeId);
  }

  /**
   * @dateCreated 2025-02-25
   * @description this function is used for updating Employee's (Name, Title Prefix/Suffix, Birthday, Sex)
   * @author RV
   * @param updateBasicEmployeeInfoDto
   * @returns Promise<BasicEmployeeInfo>
   */
  @Put('details/basic')
  async updateBasicEmployeeInfo(@Body() updateBasicEmployeeInfoDto: UpdateBasicEmployeeInfoDto): Promise<BasicEmployeeInfo> {
    const result = await this.employeesService.updateBasicEmployeeInfo(updateBasicEmployeeInfoDto);
    return result;
  }

  /**
   * @dateCreated 2025-02-25
   * @description this function is used for fetching Employee's (Name, Title Prefix/Suffix, Birthday, Sex,CivilStatus)
   * @param employeeId
   * @author RV
   * @returns Promise<BasicEmployeeInfo>
   */
  @Get('details/basic/:employee_id')
  async getBasicEmployeeInfo(@Param('employee_id') employeeId: string) {
    const result = await this.employeesService.getBasicEmployeeInfo(employeeId);
    return result;
  }

  @Get('reports/detailed/')
  async generateReportOnEmployeeDetails(
    @Query('company_id') companyId: boolean,
    @Query('employee_id') employeeId: string,
    @Query('nature_of_appointment') natureOfAppointment: NatureOfAppointment,
    @Query('personal_details') personalDetails: boolean,
    @Query('gsis') gsis: boolean,
    @Query('pagibig') pagibig: boolean,
    @Query('sss') sss: boolean,
    @Query('tin') tin: boolean,
    @Query('philhealth') philhealth: boolean,
    @Query('residential_address') residentialAddress: boolean,
    @Query('permanent_address') permanentAddress: boolean,
    @Query('primary_education') primaryEducation: boolean,
    @Query('secondary_education') secondaryEducation: boolean,
    @Query('vocational_course') vocationalCourse: boolean,
    @Query('college_education') collegeEducation: boolean,
    @Query('graduate_studies') graduateStudies: boolean,
    @Query('eligibility') eligibility: boolean,
    @Query('date_hired') dateHired: boolean,
    @Query('office') office: boolean,
    @Query('division') division: boolean,
    @Query('department') department: boolean,
    @Query('position_title') positionTitle: boolean,
    @Query('assignment') assignment: boolean,
    @Query('salary_grade') salaryGrade: boolean,
    @Query('amount') amount: boolean,
    @Query('as_of') asOf: string,
  ) {
    return await this.employeesService.generateReportOnEmployeeDetails({
      asOf,
      companyId,
      employeeId,
      natureOfAppointment,
      personalDetails,
      gsis,
      pagibig,
      sss,
      tin,
      residentialAddress,
      permanentAddress,
      primaryEducation,
      secondaryEducation,
      vocationalCourse,
      collegeEducation,
      graduateStudies,
      eligibility,
      philhealth,
      dateHired,
      assignment,
      positionTitle,
      department,
      division,
      office,
      salaryGrade,
      amount,
    });
  }

  @Get('meter-reading/all-employees/')
  async getAllEmployeesWithPagination(@Query('page') page: number, @Query('limit') limit: number, @Query('q') name: string) {
    return await this.employeesService.getAllEmployeesWithPagination({ page: page ? page : 0, limit: limit ? limit : 0, name: name ? name : '' });
  }
}
