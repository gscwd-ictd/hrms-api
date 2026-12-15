import { HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { SalaryGrade } from 'src/core/salary-grade/data/entities/salary-grade.entity';
import { BaseEntityCrudService } from 'src/core/base-entity/base-entity.service';
import { CreateSalaryGradeDto, SalaryGradeUpdateDTO } from './data/dtos/salary-grade.dto';
@Injectable()
export class SalaryGradeService extends BaseEntityCrudService<SalaryGrade> {
  constructor(
    @InjectRepository(SalaryGrade)
    public readonly salaryGradeRepository: Repository<SalaryGrade>,
  ) {
    super(salaryGradeRepository);
  }

  /**
   * Salary grade table upload (Salary Standardization tranche), once per year:
   *  - the table is saved with effectivity year = the year it is uploaded (effective January 1 of that year);
   *  - plantilla positions move to the new table (same salary grade and step), as before (sp_update_plantilla_salary_grade);
   *  - every active employee paid by salary grade (permanent / casual, not separated) gets a NOSI/NOSA entry:
   *    'approved nosa', effective January 1, actual = their current salary grade and step, adjusted = the same
   *    salary grade and step in the new table, remarks 'Salary Grade Tranche'.
   * All in one transaction.
   */
  async createSalaryGrade(dto: CreateSalaryGradeDto) {
    const effectivityYear = new Date().getFullYear();
    const effectivityDate = `${effectivityYear}-01-01`;
    const list = dto?.salaryGradeList ?? [];
    if (list.length === 0) throw new HttpException('The salary grade file has no rows.', HttpStatus.BAD_REQUEST);

    const [{ n }] = await this.entityRepository.query(`SELECT COUNT(*) n FROM salary_grade WHERE effectivity_year = ?;`, [effectivityYear]);
    if (Number(n) > 0)
      throw new HttpException(
        `The salary grade table for ${effectivityYear} is already uploaded. It can be uploaded only once a year; edit the amounts instead.`,
        HttpStatus.CONFLICT,
      );

    try {
      return await this.entityRepository.manager.transaction(async (manager) => {
        for (const { salaryGrade, stepIncrement, amount } of list) {
          await manager.query(`INSERT INTO salary_grade (salary_grade, step_increment, amount, effectivity_year) VALUES (?, ?, ?, ?);`, [
            salaryGrade,
            stepIncrement,
            amount,
            effectivityYear,
          ]);
        }

        // NOSA for active employees paid by salary grade, from their current salary grade and step
        const employees = (await manager.query(
          `
          SELECT cur.employeeId, cur.positionId, cur.salaryGradeId, sg.salary_grade salaryGrade, sg.step_increment stepIncrement,
                 (SELECT ns._id FROM salary_grade ns
                   WHERE ns.salary_grade = sg.salary_grade AND ns.step_increment = sg.step_increment AND ns.effectivity_year = ?) newSalaryGradeId
            FROM (
              SELECT pp.employee_id_fk employeeId, pp._id positionId,
                     COALESCE(
                       (SELECT n.adjusted_salary_grade_id_fk FROM nosi_nosa n
                         WHERE n.employee_id_fk = pp.employee_id_fk AND n.effectivity_date <= CURDATE() AND n.adjusted_salary_grade_id_fk IS NOT NULL
                         ORDER BY n.effectivity_date DESC, n.created_at DESC LIMIT 1),
                       pp.salary_grade_id_fk) salaryGradeId
                FROM plantilla_positions pp
               WHERE pp.employee_id_fk IS NOT NULL
                 AND pp.nature_of_appointment IN ('permanent', 'casual')
                 AND (IFNULL(pp.item_number, '') NOT LIKE '%*%' AND pp.position_title NOT LIKE '%*%')
                 AND COALESCE((SELECT n.status FROM nosi_nosa n
                                WHERE n.employee_id_fk = pp.employee_id_fk AND n.effectivity_date <= CURDATE()
                                ORDER BY n.effectivity_date DESC, n.created_at DESC LIMIT 1), '') <> 'inactive'
            ) cur
            LEFT JOIN salary_grade sg ON sg._id = cur.salaryGradeId;`,
          [effectivityYear],
        )) as { employeeId: string; positionId: string; salaryGradeId: number | null; salaryGrade: number; stepIncrement: number; newSalaryGradeId: number | null }[];

        const notInNewTable: { employeeId: string; salaryGrade: number; stepIncrement: number }[] = [];
        let nosaCreated = 0;
        for (const e of employees) {
          if (!e.salaryGradeId || !e.newSalaryGradeId) {
            notInNewTable.push({ employeeId: e.employeeId, salaryGrade: e.salaryGrade, stepIncrement: e.stepIncrement });
            continue;
          }
          await manager.query(
            `INSERT INTO nosi_nosa (_id, effectivity_date, status, employee_id_fk, position_id_fk, actual_salary_grade_id_fk, adjusted_salary_grade_id_fk, is_per_piece, remarks)
             VALUES (UUID(), ?, 'approved nosa', ?, ?, ?, ?, 0, 'Salary Grade Tranche');`,
            [effectivityDate, e.employeeId, e.positionId, e.salaryGradeId, e.newSalaryGradeId],
          );
          nosaCreated++;
        }

        // plantilla positions to the new table (same salary grade and step)
        await manager.query(`CALL sp_update_plantilla_salary_grade()`);

        return { effectivityYear, effectivityDate, salaryGradeRows: list.length, nosaCreated, notInNewTable };
      });
    } catch (error) {
      Logger.log(error);
      if (error.errno === 1062) throw new HttpException('The file has the same salary grade and step more than once.', HttpStatus.CONFLICT);
      if (error instanceof HttpException) throw error;
      throw new HttpException('Bad Request', HttpStatus.BAD_REQUEST);
    }
  }

  async updateSalaryGrade(salaryGradeUpdateDTO: SalaryGradeUpdateDTO) {
    const updatedSalaryGrade = await Promise.all(
      salaryGradeUpdateDTO.salaryGradeList.map(async (salaryGradeItem) => {
        const { _id, salaryGrade, stepIncrement, amount } = salaryGradeItem;
        return await this.entityRepository.createQueryBuilder().update().set({ salaryGrade, stepIncrement, amount }).where('_id = :_id', { _id }).execute();
      }),
    );
    return updatedSalaryGrade;
  }

  async getSalaryGradeTable() {
    const salaryGrades = await this.entityRepository.query('SELECT DISTINCT salary_grade FROM salary_grade ORDER BY salary_grade ASC');

    const sgStepsArray = await Promise.all(
      salaryGrades.map(async (sg) => {
        const sgStep = await this.salaryGradeRepository.find({ select: ['salaryGrade', 'stepIncrement', 'amount'], where: { salaryGrade: sg.salary_grade } });
        const sgStepArrayToObject = await Promise.all(
          sgStep.map(async (sgStepArrayToObjectItem) => {
            return sgStepArrayToObjectItem.amount;
          }),
        );
        return [sg.salary_grade, ...sgStepArrayToObject];
      }),
    );

    return [...sgStepsArray];
  }

  async getCurrentSalaryGradeTable() {
    try {
      const effectivityYear = await this.entityRepository.query('SELECT DISTINCT effectivity_year FROM salary_grade ORDER BY effectivity_year DESC LIMIT 1');

      const salaryGrades = await this.entityRepository.query('SELECT DISTINCT salary_grade FROM salary_grade WHERE effectivity_year = ? ORDER BY salary_grade ASC', [
        effectivityYear[0].effectivity_year,
      ]);

      const sgStepsArray = await Promise.all(
        salaryGrades.map(async (sg) => {
          const sgStep = await this.salaryGradeRepository.find({
            select: ['salaryGrade', 'stepIncrement', 'amount'],
            where: { salaryGrade: sg.salary_grade, effectivityYear: effectivityYear[0].effectivity_year },
          });
          const sgStepArrayToObject = await Promise.all(
            sgStep.map(async (sgStepArrayToObjectItem) => {
              return sgStepArrayToObjectItem.amount;
            }),
          );
          return [sg.salary_grade, ...sgStepArrayToObject];
        }),
      );

      return [...sgStepsArray];
    } catch (error) {
      Logger.log(error);
      throw new HttpException('Internal Server Error', HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }

  async getPreviousSalaryGradeTable() {
    try {
      const effectivityYear = await this.entityRepository.query('SELECT DISTINCT effectivity_year FROM salary_grade ORDER BY effectivity_year DESC LIMIT 1 OFFSET 1');

      if (effectivityYear.length === 0) {
        return [];
      } else {
        const salaryGrades = await this.entityRepository.query('SELECT DISTINCT salary_grade FROM salary_grade WHERE effectivity_year = ? ORDER BY salary_grade ASC', [
          effectivityYear[0].effectivity_year,
        ]);
        const sgStepsArray = await Promise.all(
          salaryGrades.map(async (sg) => {
            const sgStep = await this.salaryGradeRepository.find({
              select: ['salaryGrade', 'stepIncrement', 'amount'],
              where: { salaryGrade: sg.salary_grade, effectivityYear: effectivityYear[0].effectivity_year },
            });
            const sgStepArrayToObject = await Promise.all(
              sgStep.map(async (sgStepArrayToObjectItem) => {
                return sgStepArrayToObjectItem.amount;
              }),
            );
            return [sg.salary_grade, ...sgStepArrayToObject];
          }),
        );
        return [...sgStepsArray];
      }
    } catch (error) {
      Logger.log(error);
      throw new HttpException('Internal Server Error', HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }

  async getSalaryGradeByStepIncrement(stepIncrement: number) {
    const effectivityYear = await this.entityRepository.query('SELECT DISTINCT effectivity_year FROM salary_grade ORDER BY effectivity_year DESC LIMIT 1');

    return await this.entityRepository.query(
      'SELECT _id, salary_grade salaryGrade, step_increment stepIncrement, amount FROM salary_grade WHERE step_increment = ? AND effectivity_year = ? ORDER BY salary_grade',
      [stepIncrement, effectivityYear[0].effectivity_year],
    );
  }

  async getAllSalaryGradeStepIncrement() {
    const effectivityYear = await this.entityRepository.query('SELECT DISTINCT effectivity_year FROM salary_grade ORDER BY effectivity_year DESC LIMIT 1');

    return await this.entityRepository.query(
      'SELECT _id, salary_grade salaryGrade, step_increment stepIncrement, amount FROM salary_grade WHERE effectivity_year = ? ORDER BY salary_grade ASC,step_increment ASC',
      [effectivityYear[0].effectivity_year],
    );
  }
}
