import { Controller, Get, Query } from '@nestjs/common';
import { StatsService } from './stats.service';

@Controller({ path: 'stats' })
export class StatsController {
  constructor(private readonly statsService: StatsService) {}

  @Get('count/employees')
  async countEmployees() {
    return await this.statsService.countEmployees();
  }

  @Get('count/prf')
  async countApprovedPrf() {
    return await this.statsService.countApprovedPrf();
  }

  @Get('count/applicants')
  async countApplicants() {
    return await this.statsService.countApplicants();
  }

  @Get('current/birthdays')
  async findCurrentBirthdays() {
    return await this.statsService.findCurrentBirthdays();
  }

  @Get('count/appointment')
  async countEmployeesByNatureOfAppointment() {
    return await this.statsService.countEmployeesByNatureOfAppointment();
  }

  @Get('count/department')
  async countPersonnelPerDepartment() {
    return await this.statsService.countPersonnelPerDepartment();
  }

  @Get('count/age')
  async countPersonnelByAgeBracket() {
    return await this.statsService.countPersonnelByAgeBracket();
  }

  /** offices > departments > divisions (Charts filters) */
  @Get('org-options')
  async getOrgOptions() {
    return await this.statsService.getOrgOptions();
  }

  /** sex-disaggregated personnel data (Charts), optionally for one office / department / division */
  @Get('sex-disaggregated')
  async getSexDisaggregatedData(@Query('officeId') officeId?: string, @Query('departmentId') departmentId?: string, @Query('divisionId') divisionId?: string) {
    return await this.statsService.getSexDisaggregatedData({ officeId, departmentId, divisionId });
  }
}
