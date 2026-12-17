import { HttpException, HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { MicroserviceType } from 'src/global/utils/enums/microservice-type.enum';
import { ClientProxy } from '@nestjs/microservices';
import { PrfTrailService } from '../document-tracking/prf/trail/prf-trail.service';
import { getManager } from 'typeorm';
import { OrganizationService } from '../organization/organization.service';
import { EmployeesService } from '../employees/employees.service';
import {
  ACTIVE_PERSONNEL_SQL,
  addToCount,
  ageBracketOf,
  AGE_BRACKETS,
  breakdown,
  capitalize,
  emptyCount,
  indigenousKey,
  indigenousLabels,
  NATURE_ORDER,
  OIC_MANAGERIAL_SQL,
  OicRow,
  oicPositionOf,
  OrgScope,
  PersonnelRow,
  positionLevelOf,
} from './utils/sex-disaggregated.util';

@Injectable()
export class StatsService {
  constructor(
    @Inject(MicroserviceType.AUTHN) private readonly clientAuthn: ClientProxy,
    private readonly prfTrailService: PrfTrailService,
    private readonly organizationService: OrganizationService,
    private readonly employeesService: EmployeesService,
  ) {}

  /** active personnel (no Board of Directors, no separated employees) */
  async countEmployees() {
    try {
      return { employeesTotal: (await this.getActivePersonnel()).length };
    } catch (error) {
      Logger.error(error);
      throw new HttpException('Internal server error', HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }

  async countApprovedPrf() {
    try {
      const count = await this.prfTrailService.countApprovedPrf();
      return { approvedPrf: count };
    } catch (error) {
      Logger.error(error);
      throw new HttpException('Internal server error', HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }

  async countApplicants() {
    try {
      const currentYear = new Date().getFullYear();
      const count = (
        await getManager().query(
          'select count(applicantId) as applicantCount from posting_applicants_view left join vacant_position_posting on posting_applicants_view.vppId  = vacant_position_posting._id where year(posting_date) = ?',
          [currentYear],
        )
      )[0];
      return {
        count: parseInt(count.applicantCount),
      };
    } catch (error) {
      Logger.error(error);
      throw new HttpException('Internal server error', HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }

  /** birthday celebrants of the current month among active personnel (separated employees are left out) */
  async findCurrentBirthdays() {
    try {
      const portal = process.env.PORTAL_DB_NAME ?? '';
      const active = new Set((await this.getActivePersonnel()).map((r) => r.employeeId));
      const rows = (await getManager().query(
        `SELECT pe.user_id_fk id, get_employee_fullname(pe.user_id_fk) name, DATE_FORMAT(pe.birth_date, '%M %d, %Y') birthday, pe.photo_url picture
           FROM ${portal}employees pe
          WHERE MONTH(pe.birth_date) = MONTH(CURDATE())
          ORDER BY DAY(pe.birth_date), name;`,
      )) as { id: string; name: string; birthday: string; picture: string | null }[];
      return rows.filter((r) => active.has(r.id));
    } catch (error) {
      Logger.error(error);
      throw new HttpException('Internal server error', HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }

  /** active personnel per nature of appointment */
  async countEmployeesByNatureOfAppointment() {
    try {
      const rows = breakdown(await this.getActivePersonnel(), (r) =>
        r.natureOfAppointment ? [r.natureOfAppointment, r.natureOfAppointment, NATURE_ORDER.indexOf(r.natureOfAppointment)] : null,
      );
      return { labels: rows.map((r) => r.label), data: rows.map((r) => r.total) };
    } catch (error) {
      Logger.error(error);
      throw new HttpException('Bad request', HttpStatus.BAD_REQUEST);
    }
  }

  /**
   * Active personnel by sex per department (dashboard). Office-level staff are shown under their office; the Office of
   * the General Manager includes the LEG department and the Office of the Board of Directors staff (as before).
   */
  async countPersonnelPerDepartment() {
    try {
      const [rows, orgs] = await Promise.all([this.getActivePersonnel(), this.getOrgLookup()]);
      const ogm = orgs.offices.find((o) => o.code === 'OGM');
      const groups = breakdown(rows, (r) => {
        const department = r.departmentId ? orgs.departmentById.get(r.departmentId) : null;
        const office = r.officeId ? orgs.officeById.get(r.officeId) : null;
        if (department && department.code !== 'LEG') return [department.code, department.code, 1];
        if (ogm && (department?.code === 'LEG' || office?.code === 'OGM' || office?.code === 'BOD')) return [ogm.code, ogm.code, 2];
        if (office) return [office.code, `${office.code} Office`, 3];
        return ['none', 'No assignment', 3];
      });
      return {
        labels: groups.map((g) => g.label),
        datasets: [
          { label: 'Male', data: groups.map((g) => g.male) },
          { label: 'Female', data: groups.map((g) => g.female) },
        ],
      };
    } catch (error) {
      Logger.error(error);
      throw new HttpException('Internal server error', HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }

  /** active personnel by age bracket and sex */
  async countPersonnelByAgeBracket() {
    try {
      const rows = breakdown(await this.getActivePersonnel(), (r) => ageBracketOf(r.birthDate));
      return {
        labels: rows.map((r) => r.label),
        datasets: [
          { label: 'Male', data: rows.map((r) => r.male) },
          { label: 'Female', data: rows.map((r) => r.female) },
        ],
      };
    } catch (error) {
      Logger.error(error);
      throw new HttpException('Internal server error', HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }

  // ------------------------------------------------------------------------------------------------
  // Sex-disaggregated data (Charts page)
  // ------------------------------------------------------------------------------------------------

  /** active personnel (see sex-disaggregated.util), optionally within an office / department / division */
  async getActivePersonnel(scope: OrgScope = {}): Promise<PersonnelRow[]> {
    const portal = process.env.PORTAL_DB_NAME ?? '';
    const rows = (await getManager().query(ACTIVE_PERSONNEL_SQL(portal))) as PersonnelRow[];
    return rows.filter(
      (r) =>
        (!scope.officeId || r.officeId === scope.officeId) &&
        (!scope.departmentId || r.departmentId === scope.departmentId) &&
        (!scope.divisionId || r.divisionId === scope.divisionId),
    );
  }

  /** officers-in-charge of managerial positions, optionally within the office / department / division they are OIC of */
  async getOicManagerial(scope: OrgScope = {}): Promise<OicRow[]> {
    const portal = process.env.PORTAL_DB_NAME ?? '';
    const rows = (await getManager().query(OIC_MANAGERIAL_SQL(portal))) as OicRow[];
    return rows.filter(
      (r) =>
        (!scope.officeId || r.officeId === scope.officeId) &&
        (!scope.departmentId || r.departmentId === scope.departmentId) &&
        (!scope.divisionId || r.divisionId === scope.divisionId),
    );
  }

  private async getOrgLookup() {
    const [offices, departments, divisions] = await Promise.all([
      getManager().query(`SELECT _id, name, code FROM office ORDER BY name;`),
      getManager().query(`SELECT _id, name, code, office_id_fk officeId FROM departments ORDER BY name;`),
      getManager().query(`SELECT _id, name, code, department_id_fk departmentId FROM divisions ORDER BY name;`),
    ]);
    return {
      offices,
      departments,
      divisions,
      officeById: new Map<string, { _id: string; name: string; code: string }>(offices.map((o) => [o._id, o])),
      departmentById: new Map<string, { _id: string; name: string; code: string; officeId: string }>(departments.map((d) => [d._id, d])),
      divisionById: new Map<string, { _id: string; name: string; code: string; departmentId: string }>(divisions.map((d) => [d._id, d])),
    };
  }

  /** offices > departments > divisions, for the Charts filters */
  async getOrgOptions() {
    const orgs = await this.getOrgLookup();
    return orgs.offices.map((o) => ({
      _id: o._id,
      name: o.name,
      code: o.code,
      departments: orgs.departments
        .filter((d) => d.officeId === o._id)
        .map((d) => ({
          _id: d._id,
          name: d.name,
          code: d.code,
          divisions: orgs.divisions.filter((v) => v.departmentId === d._id).map((v) => ({ _id: v._id, name: v.name, code: v.code })),
        })),
    }));
  }

  /**
   * Sex-disaggregated personnel data for HR (Charts page), for all personnel or one office / department / division:
   * totals, the units under the selection, nature of appointment, position level, age bracket and civil status.
   */
  async getSexDisaggregatedData(scope: OrgScope = {}) {
    try {
      const [rows, orgs, oics] = await Promise.all([this.getActivePersonnel(scope), this.getOrgLookup(), this.getOicManagerial(scope)]);

      let level: 'all' | 'office' | 'department' | 'division' = 'all';
      let scopeName = 'All personnel';
      if (scope.divisionId) {
        level = 'division';
        scopeName = orgs.divisionById.get(scope.divisionId)?.name ?? 'Division';
      } else if (scope.departmentId) {
        level = 'department';
        scopeName = orgs.departmentById.get(scope.departmentId)?.name ?? 'Department';
      } else if (scope.officeId) {
        level = 'office';
        scopeName = orgs.officeById.get(scope.officeId)?.name ?? 'Office';
      }

      // the units one level below the selection; staff directly under the selected unit are shown on their own
      const orgUnits = breakdown(rows, (r) => {
        if (level === 'all') {
          const office = r.officeId ? orgs.officeById.get(r.officeId) : null;
          return office ? [office._id, office.name, 0] : ['none', 'No assignment', 9];
        }
        if (level === 'office') {
          const department = r.departmentId ? orgs.departmentById.get(r.departmentId) : null;
          return department ? [department._id, department.name, 1] : ['direct', `${scopeName} (office staff)`, 0];
        }
        if (level === 'department') {
          const division = r.divisionId ? orgs.divisionById.get(r.divisionId) : null;
          return division ? [division._id, division.name, 1] : ['direct', `${scopeName} (department staff)`, 0];
        }
        return null;
      });

      const total = emptyCount();
      rows.forEach((r) => addToCount(total, r.sex));

      return {
        asOf: new Date().toISOString().slice(0, 10),
        scope: { level, name: scopeName, ...scope },
        basis:
          'Employees with a plantilla position (permanent, casual, job order), excluding the Board of Directors and separated employees; ' +
          'counted in the office / department / division of their position. Sex and birth date: Employee Portal profile; civil status: PDS (Job Order: employee record); PWD, Solo Parent and indigenous group: PDS question 40.',
        total,
        orgUnits,
        natureOfAppointment: breakdown(rows, (r) =>
          r.natureOfAppointment ? [r.natureOfAppointment, capitalize(r.natureOfAppointment), NATURE_ORDER.indexOf(r.natureOfAppointment)] : null,
        ),
        positionLevel: breakdown(rows, (r) => positionLevelOf(r)),
        ageBracket: breakdown(rows, (r) => ageBracketOf(r.birthDate)),
        ageBrackets: AGE_BRACKETS.map(([label]) => label),
        // managerial positions: held (SG 24 and up) and officers-in-charge
        oicManagerial: breakdown(oics as unknown as PersonnelRow[], (r) => oicPositionOf((r as unknown as OicRow).oicPosition)),
        oicList: oics
          .map((o) => ({ employeeName: o.employeeName, oicPosition: o.oicPosition, oicOrgName: o.oicOrgName, sex: o.sex }))
          .sort((a, b) => oicPositionOf(a.oicPosition)[2] - oicPositionOf(b.oicPosition)[2] || String(a.oicOrgName).localeCompare(String(b.oicOrgName))),
        managerialLeadership: (() => {
          const held = rows.filter((r) => positionLevelOf(r)[0] === 'managerial');
          const all = [...held.map((r) => ({ ...r, group: 'held' })), ...oics.map((o) => ({ ...(o as unknown as PersonnelRow), group: 'oic' }))];
          return breakdown(all, (r) =>
            (r as PersonnelRow & { group: string }).group === 'held'
              ? ['held', 'Managerial positions held (SG 24 and up)', 0]
              : ['oic', 'Officers-in-Charge of managerial positions', 1],
          );
        })(),
        civilStatus: breakdown(rows, (r) => (r.civilStatus ? [r.civilStatus, r.civilStatus, 0] : ['none', 'Not recorded', 9])),
        // PWD and Solo Parent (an employee can be both)
        specialGroups: (
          [
            ['pwd', 'Persons with Disability (PWD)', (r: PersonnelRow) => Number(r.isPwd) === 1],
            ['soloParent', 'Solo Parents', (r: PersonnelRow) => Number(r.isSoloParent) === 1],
          ] as [string, string, (r: PersonnelRow) => boolean][]
        ).map(([key, label, test], sort) => {
          const count = emptyCount();
          rows.filter(test).forEach((r) => addToCount(count, r.sex));
          return { key, label, sort, ...count };
        }),
        // Indigenous Peoples by group (PDS question 40a)
        indigenousGroups: (() => {
          const labels = indigenousLabels(rows);
          return breakdown(rows, (r) => (r.indigenousGroup ? [indigenousKey(r.indigenousGroup), labels.get(indigenousKey(r.indigenousGroup)), 0] : null));
        })(),
        // the whole selection by office, department or division (Charts' "Group by")
        byUnit: {
          office: breakdown(rows, (r) => {
            const o = r.officeId ? orgs.officeById.get(r.officeId) : null;
            return o ? [o._id, o.name, 0] : ['none', 'No office', 9];
          }),
          department: breakdown(rows, (r) => {
            const d = r.departmentId ? orgs.departmentById.get(r.departmentId) : null;
            return d ? [d._id, d.name, 0] : ['none', 'Directly under an office', 9];
          }),
          division: breakdown(rows, (r) => {
            const v = r.divisionId ? orgs.divisionById.get(r.divisionId) : null;
            return v ? [v._id, v.name, 0] : ['none', 'Not in a division', 9];
          }),
        },
      };
    } catch (error) {
      Logger.error(error);
      throw new HttpException('Internal server error', HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }
}
