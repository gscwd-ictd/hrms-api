import { Injectable, HttpException, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { handleRpcError } from 'src/global/utils/helper/error/rpc/rpc-error-handler';
import { Repository } from 'typeorm';
import { Users } from 'src/core/users/data/entities/users.entity';
import { BaseEntityCrudService } from 'src/core/base-entity/base-entity.service';
import { EmployeesService } from 'src/core/employees/employees.service';

@Injectable()
export class UsersService extends BaseEntityCrudService<Users> {
  constructor(
    @InjectRepository(Users)
    private readonly userRepository: Repository<Users>,
    private readonly employeesService: EmployeesService,
  ) {
    super(userRepository);
  }

  async getAssignableEMSUsers() {
    try {
      const assignables = await this.entityRepository.query(
        `
         SELECT 
            emp._id employeeId, 
            get_employee_fullname2(emp._id) fullName,
            pp.position_title positionTitle
                FROM employees emp 
           INNER JOIN plantilla_positions pp ON pp.employee_id_fk = emp._id
         AND emp._id 
         NOT IN (
        SELECT employee_id_fk FROM users 
            INNER JOIN employees ON employees._id = users.employee_id_fk
            INNER JOIN user_roles ur ON ur.user_id_fk = employees._id
            INNER JOIN modules m ON m._id = ur.module_id_fk 
        WHERE m.app = 'ems' AND has_access = 1
         ) 
         WHERE is_active_employee(emp._id, CURDATE()) = 1
         ORDER BY get_employee_fullname2(emp._id) ASC;
      `,
      );
      const result = await Promise.all(
        assignables.map(async (assignable) => {
          const { employeeId, fullName, positionTitle } = assignable;
          return {
            label: fullName,
            value: {
              employeeId,
              fullName,
              positionTitle,
            },
          };
        }),
      );
      return result;
    } catch (error) {
      throw new HttpException(error.response, error.status);
    }
  }

  async getAssignableLndUsers() {
    try {
      const assignables = (
        await this.entityRepository.query(
          `
        CALL sp_get_assignable_lnd_users();
      `,
        )
      )[0];
      const result = await Promise.all(
        assignables.map(async (assignable) => {
          const { employeeId, fullName, positionTitle } = assignable;
          return {
            employeeId,
            fullName,
            positionTitle,
          };
        }),
      );
      return result;
    } catch (error) {
      throw new HttpException(error.response, error.status);
    }
  }

  async getAssignableHRMSUsers(app: string) {
    try {
      const assignables = await this.entityRepository.query(
        `
      SELECT assignable.employeeId employeeId,assignable.fullName fullName, assignable.positionTitle positionTitle
      FROM 
      ((SELECT 
            emp._id employeeId, 
            get_employee_fullname2(emp._id) fullName,
            pp.position_title positionTitle
                FROM employees emp 
           INNER JOIN plantilla_positions pp ON pp.employee_id_fk = emp._id
           INNER JOIN division_positions dp ON dp.position_id_fk = pp._id 
           INNER JOIN divisions d ON d._id= dp.division_id_fk 
           INNER JOIN departments dep ON dep._id = d.department_id_fk 
         WHERE dep.name='Human Resource Department' AND is_active_employee(emp._id, CURDATE()) = 1
         AND emp._id NOT IN 
         (SELECT employee_id_fk FROM users 
            INNER JOIN employees ON employees._id = users.employee_id_fk
            INNER JOIN user_roles ur ON ur.user_id_fk = employees._id
            INNER JOIN modules m ON m._id = ur.module_id_fk 
        WHERE m.app = ?) 
         ORDER BY get_employee_fullname2(emp._id) ASC)
         UNION
         (SELECT 
            emp._id employeeId, 
            get_employee_fullname2(emp._id) fullName,
            pp.position_title positionTitle
                FROM employees emp 
           INNER JOIN plantilla_positions pp ON pp.employee_id_fk = emp._id
           INNER JOIN department_positions dp ON dp.position_id_fk = pp._id 
           INNER JOIN departments dep ON dep._id = dp.department_id_fk 
         WHERE dep.name='Human Resource Department' AND is_active_employee(emp._id, CURDATE()) = 1
         AND emp._id 
         NOT IN (
         SELECT employee_id_fk FROM users 
            INNER JOIN employees ON employees._id = users.employee_id_fk
            INNER JOIN user_roles ur ON ur.user_id_fk = employees._id
            INNER JOIN modules m ON m._id = ur.module_id_fk 
        WHERE m.app = ?
       ) 
         ORDER BY get_employee_fullname2(emp._id) ASC)
         UNION 
         (
         SELECT 
            emp._id employeeId, 
            get_employee_fullname2(emp._id) fullName,
            pp.position_title positionTitle
                FROM employees emp 
           INNER JOIN plantilla_positions pp ON pp.employee_id_fk = emp._id
           INNER JOIN office_positions op ON op.position_id_fk = pp._id 
           INNER JOIN office o ON o._id = op.office_id_fk 
         WHERE pp.position_title='Assistant General Manager' AND o.name='Office of the Assistant General Manager for Administration' AND is_active_employee(emp._id, CURDATE()) = 1
         AND emp._id 
         NOT IN (
        SELECT employee_id_fk FROM users 
            INNER JOIN employees ON employees._id = users.employee_id_fk
            INNER JOIN user_roles ur ON ur.user_id_fk = employees._id
            INNER JOIN modules m ON m._id = ur.module_id_fk 
        WHERE m.app = ?
         ) 
         ORDER BY get_employee_fullname2(emp._id) ASC)) as assignable ORDER BY assignable.fullName ASC;
      `,
        [app, app, app],
      );
      const result = await Promise.all(
        assignables.map(async (assignable) => {
          const { employeeId, fullName, positionTitle } = assignable;
          return {
            label: fullName,
            value: {
              employeeId,
              fullName,
              positionTitle,
            },
          };
        }),
      );
      return result;
    } catch (error) {
      throw new HttpException(error.response, error.status);
    }
  }

  async getHRMSUsers() {
    try {
      return await this.entityRepository.query(`
      SELECT DISTINCT employee_id_fk employeeId,get_employee_fullname2(employee_id_fk) fullName 
          FROM users u  
        INNER JOIN employees emp ON emp._id = u.employee_id_fk
        INNER JOIN user_roles ur ON u._id = ur.user_id_fk 
        INNER JOIN modules m  ON m._id = ur.module_id_fk 
       WHERE m.app = 'rsp' AND ur.has_access = 1 AND is_active_employee(emp._id, CURDATE()) = 1
       ORDER BY get_employee_fullname2(employee_id_fk) ASC
       ;`);
    } catch (error) {
      throw new HttpException(error.response, error.status);
    }
  }

  async getLndUsers(pagination: { page: number; limit: number }) {
    try {
      const { page, limit } = pagination;
      const _items = (await this.entityRepository.query(`CALL sp_get_hrms_users(?,?,?);`, [page, limit, 'lnd']))[0];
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
      const meta = {
        totalItems,
        itemCount: _items.length,
        itemsPerPage: limit,
        totalPages: totalItems / limit > 1 ? totalItems / limit : 1,
        currentPage: page,
      };
      return { items, meta };
    } catch (error) {
      throw new NotFoundException(error.message);
    }
  }

  async getHRMSUsersByApp(app: string) {
    try {
      return await this.entityRepository.query(
        `
        SELECT distinct employee_id_fk employeeId,get_employee_fullname2(employee_id_fk) fullName 
          FROM users u 
          INNER JOIN employees emp ON emp._id = u.employee_id_fk 
          INNER JOIN user_roles ur ON emp._id =  ur.user_id_fk 
          INNER JOIN modules m ON m._id = ur.module_id_fk 
        WHERE m.app = ? AND ur.has_access = 1 AND is_active_employee(emp._id, CURDATE()) = 1
        ORDER BY get_employee_fullname2(employee_id_fk) ASC
       ;`,
        [app],
      );
    } catch (error) {
      throw new NotFoundException(error.message);
    }
  }

  async asyncGetSuperUserAccess() {
    const userAccessResult = await this.entityRepository.query(
      `SELECT DISTINCT CONCAT(UPPER(SUBSTRING((REPLACE(REPLACE(m.url,'/',''),'-','_')),1,1)),LOWER(SUBSTRING((REPLACE(REPLACE(m.url,'/',''),'-','_')),2))) userAccess 
            FROM user_roles ur 
        INNER JOIN users u ON u._id = ur.user_id_fk 
        INNER JOIN modules m ON m._id = ur.module_id_fk 
      `,
    );

    const userAccess = await Promise.all(
      userAccessResult.map(async (userAccessItems) => {
        return { I: 'access', this: userAccessItems.userAccess };
      }),
    );
    return userAccess;
  }

  async isAppUser(userId: string, app: string) {
    /*
    SELECT IF(COUNT(u._id)=0,false,true) isLndUser FROM users u 
      INNER JOIN user_roles ur ON ur.user_id_fk = u._id 
      INNER JOIN modules m ON m._id = ur.module_id_fk 
    WHERE user_id_fk = 'af5dd57a-b26e-11ed-a79b-000c29f95a80' AND m.app = 'lnd';
    */
    try {
      const isAppUser = (
        await this.entityRepository.query(
          `
      SELECT IF(COUNT(u._id)=0,false,true) isAppUser FROM users u 
        INNER JOIN user_roles ur ON ur.user_id_fk = u._id 
        INNER JOIN modules m ON m._id = ur.module_id_fk 
      WHERE user_id_fk = ? AND m.app = ?;`,
          [userId, app],
        )
      )[0].isAppUser;
      return isAppUser > 0 ? true : false;
    } catch (error) {
      Logger.log(error);
      return null;
    }
  }

  async getAuthorizedUserById(_id: string) {
    try {
      /*
      get_employee_assignment_or_oic()
      get_employee_position_or_oic()
      
      */
      const user = await this.entityRepository.findOneOrFail({ where: { _id } });
      const userDetails = await this.entityRepository
        .createQueryBuilder('u')
        .select('emp._id', 'employeeId')
        .addSelect('get_employee_fullname(emp._id)', 'fullName')
        .addSelect('emp.first_name', 'firstName')
        .addSelect('emp.middle_name', 'middleName')
        .addSelect('emp.last_name', 'lastName')
        .addSelect('get_employee_assignment_or_oic(emp._id)', 'assignment')
        .addSelect('get_employee_position_or_oic(emp._id)', 'positionTitle')
        .addSelect('signature_url', 'signatureUrl')
        .addSelect('emp.name_extension', 'nameExtension')
        .innerJoin('employees', 'emp', 'emp._id = u.employee_id_fk')
        .where('emp._id=:employeeId', { employeeId: _id })
        .getRawOne();
      //let userAccessItems;

      const isLndUser = await this.isAppUser(_id, 'lnd');
      const isEmsUser = await this.isAppUser(_id, 'ems');

      const userAccessResult = await this.entityRepository.query(
        `SELECT 
        CONCAT(UPPER(SUBSTRING((REPLACE(REPLACE(m.url,'/',''),'-','_')),1,1)),LOWER(SUBSTRING((REPLACE(REPLACE(m.url,'/',''),'-','_')),2))) userAccess,
        m.app app
                 FROM user_roles ur 
        INNER JOIN users u ON u._id = ur.user_id_fk 
        INNER JOIN modules m ON m._id = ur.module_id_fk 
        WHERE u._id = ? and has_access=1  AND 
        CONCAT(UPPER(SUBSTRING((REPLACE(REPLACE(m.url,'/',''),'-','_')),1,1)),LOWER(SUBSTRING((REPLACE(REPLACE(m.url,'/',''),'-','_')),2))) <> '';`,
        [_id],
      );

      const userAccess = await Promise.all(
        userAccessResult.map(async (userAccessItems) => {
          return { I: 'access', this: userAccessItems.userAccess };
        }),
      );

      // access per app (rsp / ems / lnd): the same url in two apps (e.g. /system-logs, /employees, /charts) gives the
      // same permission name, so an app must use its own list - userAccess (all apps) is kept for older clients
      const appAccess: Record<string, { I: string; this: string }[]> = {};
      for (const item of userAccessResult as { userAccess: string; app: string }[]) {
        const app = item.app || 'other';
        if (!appAccess[app]) appAccess[app] = [];
        if (!appAccess[app].some((a) => a.this === item.userAccess)) appAccess[app].push({ I: 'access', this: item.userAccess });
      }

      const photoUrl = await this.employeesService.getEmployeePhotoUrl(_id);

      const email = await this.employeesService.findEmailAddressById(_id);

      const salaryGrade = await this.employeesService.getMonthHourlyRateByEmployeeId(_id);

      return {
        ...user,
        isLndUser,
        isEmsUser,
        email,
        photoUrl,
        ...userDetails,
        userAccess,
        appAccess,
        isSuperUser: false,
        salaryGradeAmount: salaryGrade.monthlyRate,
      };
    } catch (error) {
      handleRpcError(error);
    }
  }
}
