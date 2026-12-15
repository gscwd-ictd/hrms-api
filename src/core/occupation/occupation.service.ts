import { HttpException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { BaseEntityCrudService } from 'src/core/base-entity/base-entity.service';
import { Repository } from 'typeorm';
import { Occupation } from './data/entities/occupation.entity';

@Injectable()
export class OccupationService extends BaseEntityCrudService<Occupation> {
  constructor(
    @InjectRepository(Occupation)
    public readonly occupationRepository: Repository<Occupation>,
  ) {
    super(occupationRepository);
  }

  async getAllOccupations() {
    try {
      return await this.occupationRepository.find({ order: { occupationName: 'ASC' } });
    } catch (error) {
      throw new HttpException(error, 500);
    }
  }

  /**
   * Occupations page: each occupation with what is set up for it (archived "*" positions not counted):
   * positions, duties in its pool, functional competencies, and positions with no functional competency yet
   * (while the occupation has functional competencies). Also the positions in no occupation.
   */
  async getOccupationsSummary() {
    const archived = (alias: string) => `(IFNULL(${alias}.item_number, '') NOT LIKE '%*%' AND ${alias}.position_title NOT LIKE '%*%')`;
    const occupations = await this.entityRepository.query(`
      SELECT o._id, o.occupation_name occupationName,
             (SELECT COUNT(*) FROM occupational_group og INNER JOIN plantilla_positions pp ON pp._id = og.position_id_fk
               WHERE og.occupation_id_fk = o._id AND ${archived('pp')}) positions,
             (SELECT COUNT(*) FROM occupations_duties_responsibilities odr WHERE odr.occupation_id_fk = o._id) duties,
             (SELECT COUNT(*) FROM competency_model_occupation cmo WHERE cmo.occupation_id_fk = o._id) functionalCompetencies,
             (SELECT COUNT(*) FROM occupational_group og INNER JOIN plantilla_positions pp ON pp._id = og.position_id_fk
               WHERE og.occupation_id_fk = o._id AND ${archived('pp')}
                 AND EXISTS (SELECT 1 FROM competency_model_occupation cmo WHERE cmo.occupation_id_fk = o._id)
                 AND NOT EXISTS (SELECT 1 FROM position_competency_proficiency_level l
                                  INNER JOIN proficiency p ON p._id = l.proficiency_id_fk
                                  INNER JOIN competency_model cm ON cm._id = p.competency_id_fk
                                  INNER JOIN domain d ON d._id = cm.domain_id_fk
                                  WHERE l.occupational_group_id_fk = og._id AND d.type IN ('Functional', 'Cross-Cutting Functional', 'Leadership/Managerial'))) positionsWithoutFunctional
        FROM occupations o ORDER BY o.occupation_name;`);
    const positionsWithoutOccupation = await this.entityRepository.query(`
      SELECT pp._id positionId, pp.item_number itemNumber, pp.position_title positionTitle, get_position_assignment(pp._id) assignment
        FROM plantilla_positions pp
       WHERE pp.nature_of_appointment = 'permanent' AND ${archived('pp')}
         AND NOT EXISTS (SELECT 1 FROM occupational_group og WHERE og.position_id_fk = pp._id)
       ORDER BY pp.item_number;`);
    const toNumber = (row: Record<string, unknown>) =>
      Object.fromEntries(Object.entries(row).map(([k, v]) => [k, ['positions', 'duties', 'functionalCompetencies', 'positionsWithoutFunctional'].includes(k) ? Number(v) : v]));
    return { occupations: occupations.map(toNumber), positionsWithoutOccupation };
  }

  async findOccupationById(_id: string) {
    try {
      return await this.entityRepository.findOne({ where: { _id } });
    } catch (error) {
      throw new HttpException(error, 500);
    }
  }
}
