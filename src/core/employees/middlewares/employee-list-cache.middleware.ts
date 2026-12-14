import { Injectable, NestMiddleware } from '@nestjs/common';
import { NextFunction, Request, Response } from 'express';
import { EmployeesService } from '../employees.service';

/**
 * Routes whose changes show in the cached employee lists (EMS / RSP "Employees", Active and Inactive Roll):
 * employee details, 201, NOSI/NOSA (separation = 'inactive', promotions), plantilla positions (position title,
 * assignment of an employee), temporary assignment and the office / department / division of a position.
 */
const EMPLOYEE_LIST_ROUTES = [
  'employees',
  '201',
  'nosi-nosa',
  'plantilla-positions',
  'plantilla',
  'temporary-assignment',
  'office-positions',
  'department-positions',
  'division-positions',
];

/** first path segment after the optional global prefix (/api) */
export const routeSegment = (url: string) => {
  const parts = String(url || '')
    .split('?')[0]
    .split('/')
    .filter(Boolean);
  return parts[0] === 'api' ? parts[1] : parts[0];
};

/** a successful change (not GET) to one of these routes clears the cached employee lists */
@Injectable()
export class EmployeeListCacheMiddleware implements NestMiddleware {
  use(req: Request, res: Response, next: NextFunction) {
    if (req.method !== 'GET' && req.method !== 'OPTIONS' && EMPLOYEE_LIST_ROUTES.includes(routeSegment(req.originalUrl))) {
      res.on('finish', () => {
        if (res.statusCode < 400) EmployeesService.clearEmployeeListCache();
      });
    }
    next();
  }
}
