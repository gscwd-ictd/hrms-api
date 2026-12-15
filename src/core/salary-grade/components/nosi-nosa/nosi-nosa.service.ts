import { HttpException, Injectable } from '@nestjs/common';
import { BaseEntityCrudService } from 'src/core/base-entity/base-entity.service';
import { NosiNosa } from './data/entities/nosi-nosa.entity';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { NosiNosaViewService } from './nosi-nosa-view.service';
import { ServiceRecordDto } from './data/dto/nosi-nosa.dto';

@Injectable()
export class NosiNosaService extends BaseEntityCrudService<NosiNosa> {
  constructor(
    @InjectRepository(NosiNosa)
    private readonly nosiNosaRepository: Repository<NosiNosa>,
    private readonly nosiNosaViewService: NosiNosaViewService,
  ) {
    super(nosiNosaRepository);
  }

  async getForNosiList() {
    return await this.entityRepository.query(`
      SELECT 
          _id,
          employeeId,
          employeeName,
          positionTitle, 
          DATE_FORMAT(effectivityDate, '%Y-%m-%d') effectivityDate, 
          CONCAT(actualSalaryGrade,'-',actualStepIncrement) actualSalaryGrade,
          CONCAT(adjustedSalaryGrade,'-',adjustedStepIncrement) adjustedSalaryGrade,
          status
      FROM ${process.env.HRMS_DB_NAME}nosi_nosa_view 
    `);
  }

  async getNosiNosaLedgerByEmployeeId(employeeId: string) {
    return await this.entityRepository.query(
      `
        SELECT 
          _id,
          DATE_FORMAT(effectivityDate, '%Y-%m-%d') dateFrom, 
          DATE_FORMAT(DATE_SUB(
              LEAD(effectivityDate) OVER (ORDER BY effectivityDate ASC), 
              INTERVAL 1 DAY 
          ),'%Y-%m-%d') AS dateTo,
          positionTitle, 
          -- Job Order (daily rate, no salary grade): monthly salary = daily rate x 22 days
          IF(adjustedAmount IS NULL AND rate IS NOT NULL, ROUND(rate * 22, 2), adjustedAmount) adjustedAmount,
          IF(adjustedSalaryGrade IS NULL, 'N/A', CONCAT(adjustedSalaryGrade,'-',adjustedStepIncrement)) salaryGrade,
          rate dailyRate,
          get_nature_of_appointment(positionId) appointment, 
          status,
          if(get_nature_of_appointment(positionId) = 'permanent' OR get_nature_of_appointment(positionId) = 'casual', 'Yes', 'No' ) isGovernmentService
        FROM ${process.env.HRMS_DB_NAME}nosi_nosa_view
        WHERE employeeId = ? 
        ORDER BY effectivityDate DESC;
      `,
      [employeeId],
    );
  }

  /**
   * Current salary grade of an employee for the Add Service Record form: the latest NOSI/NOSA in effect with a
   * salary grade (else the salary grade of their plantilla position): table year, salary grade, step increment.
   */
  async getCurrentSalaryGrade(employeeId: string) {
    const [row] = await this.entityRepository.query(
      `
      SELECT sg.effectivity_year sgYear, sg.salary_grade salaryGrade, sg.step_increment stepIncrement, src.positionId, src.source
        FROM (
          SELECT n.adjusted_salary_grade_id_fk salaryGradeId, n.position_id_fk positionId, 'nosi_nosa' source, 0 sortKey, n.effectivity_date d, n.created_at c
            FROM nosi_nosa n
           WHERE n.employee_id_fk = ? AND n.adjusted_salary_grade_id_fk IS NOT NULL AND n.effectivity_date <= CURDATE()
          UNION ALL
          SELECT pp.salary_grade_id_fk, pp._id, 'plantilla', 1, NULL, NULL
            FROM plantilla_positions pp
           WHERE pp.employee_id_fk = ? AND pp.salary_grade_id_fk IS NOT NULL
        ) src
        INNER JOIN salary_grade sg ON sg._id = src.salaryGradeId
       ORDER BY src.sortKey, src.d DESC, src.c DESC
       LIMIT 1;`,
      [employeeId, employeeId],
    );
    return row
      ? { sgYear: Number(row.sgYear), salaryGrade: Number(row.salaryGrade), stepIncrement: Number(row.stepIncrement), positionId: row.positionId, source: row.source }
      : null;
  }

  async addServiceRecord(serviceRecordDto: ServiceRecordDto) {
    try {
      const { actualSalaryGrade, actualSgYear, actualStepIncrement, adjustedSalaryGrade, adjustedSgYear, adjustedStepIncrement, effectivityDate, employeeId, positionId, status } =
        serviceRecordDto;

      const result = await this.entityRepository.query(`CALL sp_add_initial_nosi_nosa(?,?,?,?,?,?,?,?,?,?);`, [
        employeeId,
        positionId,
        effectivityDate,
        actualSalaryGrade,
        actualStepIncrement,
        actualSgYear,
        adjustedSalaryGrade,
        adjustedStepIncrement,
        adjustedSgYear,
        status,
      ]);

      return result[0][0];
    } catch (error) {
      console.log(error);
      throw new HttpException(error.status, error.message);
    }
  }
}
