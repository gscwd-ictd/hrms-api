/**
 * Sex-disaggregated personnel data (HRMS Dashboard and Charts).
 *
 * Personnel counted: employees holding a plantilla position, except the Board of Directors and separated employees
 * (latest NOSI/NOSA in effect is 'inactive'). Each employee is counted once, in the office / department / division
 * of their plantilla position (temporary assignments are not used). Sex, birth date: Employee Portal profile;
 * civil status: Employee Portal PDS (Job Order: employee record). PWD, Solo Parent, indigenous group: PDS question 40.
 */
export type OrgScope = { officeId?: string; departmentId?: string; divisionId?: string };

export const ACTIVE_PERSONNEL_SQL = (portal: string) => `
  SELECT pp.employee_id_fk employeeId,
         pp.nature_of_appointment natureOfAppointment,
         sg.salary_grade salaryGrade,
         COALESCE(op.office_id_fk, d1.office_id_fk, d2.office_id_fk) officeId,
         COALESCE(dp.department_id_fk, dv.department_id_fk) departmentId,
         vp.division_id_fk divisionId,
         CASE WHEN pe.sex IN ('Male', 'Female') THEN pe.sex ELSE 'Unspecified' END sex,
         pe.birth_date birthDate,
         COALESCE((SELECT pi.civil_status FROM ${portal}pds_basic_personal_info pi WHERE pi.user_id_fk = pp.employee_id_fk LIMIT 1), he.civil_status) civilStatus,
         pips.is_pwd isPwd,
         pips.is_soloparent isSoloParent,
         IF(pips.is_indigenous_member = 1, NULLIF(TRIM(pips.indigenous_member_details), ''), NULL) indigenousGroup
    FROM plantilla_positions pp
    INNER JOIN employees he ON he._id = pp.employee_id_fk
    LEFT JOIN ${portal}pds_indigenous_pwd_soloparent pips ON pips.user_id_fk = pp.employee_id_fk
    LEFT JOIN salary_grade sg ON sg._id = pp.salary_grade_id_fk
    LEFT JOIN office_positions op ON op.position_id_fk = pp._id
    LEFT JOIN department_positions dp ON dp.position_id_fk = pp._id
    LEFT JOIN departments d1 ON d1._id = dp.department_id_fk
    LEFT JOIN division_positions vp ON vp.position_id_fk = pp._id
    LEFT JOIN divisions dv ON dv._id = vp.division_id_fk
    LEFT JOIN departments d2 ON d2._id = dv.department_id_fk
    LEFT JOIN ${portal}employees pe ON pe.user_id_fk = pp.employee_id_fk
   WHERE pp.employee_id_fk IS NOT NULL
     AND pp.nature_of_appointment <> 'board of directors'
     AND COALESCE((SELECT n.status FROM nosi_nosa n
                    WHERE n.employee_id_fk = pp.employee_id_fk AND n.effectivity_date <= CURDATE()
                    ORDER BY n.effectivity_date DESC, n.created_at DESC LIMIT 1), '') <> 'inactive'`;

export type PersonnelRow = {
  employeeId: string;
  natureOfAppointment: string | null;
  salaryGrade: number | string | null;
  officeId: string | null;
  departmentId: string | null;
  divisionId: string | null;
  sex: 'Male' | 'Female' | 'Unspecified';
  birthDate: Date | string | null;
  civilStatus: string | null;
  isPwd?: number | boolean | null;
  isSoloParent?: number | boolean | null;
  indigenousGroup?: string | null;
};

/**
 * Indigenous group as typed in the PDS, grouped so spelling variants count once:
 * case, spaces, apostrophes and dashes ignored (B'laan = Blaan = BLAAN). Label: the most used spelling, in title case.
 */
export const indigenousKey = (group: string) => group.toLowerCase().replace(/[^a-z0-9]/g, '');
export function indigenousLabels(rows: PersonnelRow[]): Map<string, string> {
  const spellings = new Map<string, Map<string, number>>();
  rows.forEach((r) => {
    if (!r.indigenousGroup) return;
    const key = indigenousKey(r.indigenousGroup);
    const m = spellings.get(key) ?? new Map<string, number>();
    m.set(r.indigenousGroup, (m.get(r.indigenousGroup) ?? 0) + 1);
    spellings.set(key, m);
  });
  const title = (v: string) => v.toLowerCase().replace(/(^|[\s'-])([a-z])/g, (x, p, c) => p + c.toUpperCase());
  return new Map(
    [...spellings.entries()].map(([key, m]) => {
      const best = [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0];
      return [key, title(best)];
    }),
  );
}

export type SexCount = { male: number; female: number; unspecified: number; total: number };
export type SexBreakdownRow = SexCount & { key: string; label: string; sort?: number };

export const emptyCount = (): SexCount => ({ male: 0, female: 0, unspecified: 0, total: 0 });

export const addToCount = (count: SexCount, sex: PersonnelRow['sex']) => {
  if (sex === 'Male') count.male++;
  else if (sex === 'Female') count.female++;
  else count.unspecified++;
  count.total++;
  return count;
};

/** groups rows by key (keyOf returns [key, label, sort]); rows with a null key are left out */
export function breakdown(rows: PersonnelRow[], keyOf: (row: PersonnelRow) => [string, string, number?] | null): SexBreakdownRow[] {
  const groups = new Map<string, SexBreakdownRow>();
  for (const row of rows) {
    const key = keyOf(row);
    if (!key) continue;
    if (!groups.has(key[0])) groups.set(key[0], { key: key[0], label: key[1], sort: key[2] ?? 0, ...emptyCount() });
    addToCount(groups.get(key[0]), row.sex);
  }
  return [...groups.values()].sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0) || a.label.localeCompare(b.label));
}

/** age in whole years on a date */
export function ageOn(birthDate: Date | string | null, on = new Date()): number | null {
  if (!birthDate) return null;
  const born = new Date(birthDate);
  if (isNaN(born.getTime())) return null;
  let age = on.getFullYear() - born.getFullYear();
  const beforeBirthday = on.getMonth() < born.getMonth() || (on.getMonth() === born.getMonth() && on.getDate() < born.getDate());
  if (beforeBirthday) age--;
  return age;
}

export const AGE_BRACKETS: [string, number, number][] = [
  ['Below 20', 0, 19],
  ['20-29', 20, 29],
  ['30-39', 30, 39],
  ['40-49', 40, 49],
  ['50-59', 50, 59],
  ['60 and above', 60, 200],
];

export function ageBracketOf(birthDate: Date | string | null, on = new Date()): [string, string, number] {
  const age = ageOn(birthDate, on);
  if (age === null) return ['none', 'No birth date', 99];
  const index = AGE_BRACKETS.findIndex(([, from, to]) => age >= from && age <= to);
  return index < 0 ? ['none', 'No birth date', 99] : [AGE_BRACKETS[index][0], AGE_BRACKETS[index][0], index];
}

/**
 * Position level (CSC): First Level SG 1-10, Second Level SG 11-23, Managerial SG 24 and up
 * (Division Manager and higher); Job Order / no salary grade.
 */
export function positionLevelOf(row: Pick<PersonnelRow, 'natureOfAppointment' | 'salaryGrade'>): [string, string, number] {
  const sg = row.salaryGrade === null || row.salaryGrade === undefined ? null : Number(row.salaryGrade);
  if (row.natureOfAppointment === 'job order' || sg === null || isNaN(sg) || sg <= 0) return ['jo', 'Job Order / no salary grade', 3];
  if (sg <= 10) return ['first', 'First Level (SG 1-10)', 0];
  if (sg <= 23) return ['second', 'Second Level (SG 11-23)', 1];
  return ['managerial', 'Managerial (SG 24 and up)', 2];
}

export const NATURE_ORDER = ['permanent', 'casual', 'job order'];

export const capitalize = (value: string | null | undefined) =>
  String(value ?? '')
    .split(' ')
    .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : w))
    .join(' ');

/**
 * Officers-in-charge of managerial positions (GM, AGM, Department / Division Manager), separated employees left out.
 * The office / department / division is the unit they are OIC of.
 */
export const OIC_MANAGERIAL_SQL = (portal: string) => `
  SELECT oic.employee_id_fk employeeId,
         get_employee_fullname2(oic.employee_id_fk) employeeName,
         get_role_by_org_position_id(COALESCE(oic.office_positions_id_fk, oic.department_positions_id_fk, oic.division_positions_id_fk)) oicPosition,
         get_org_name_by_org_position_id(COALESCE(oic.office_positions_id_fk, oic.department_positions_id_fk, oic.division_positions_id_fk)) oicOrgName,
         COALESCE(op.office_id_fk, d1.office_id_fk, d2.office_id_fk) officeId,
         COALESCE(dp.department_id_fk, dv.department_id_fk) departmentId,
         vp.division_id_fk divisionId,
         CASE WHEN pe.sex IN ('Male', 'Female') THEN pe.sex ELSE 'Unspecified' END sex
    FROM officer_in_charge oic
    LEFT JOIN office_positions op ON op._id = oic.office_positions_id_fk
    LEFT JOIN department_positions dp ON dp._id = oic.department_positions_id_fk
    LEFT JOIN departments d1 ON d1._id = dp.department_id_fk
    LEFT JOIN division_positions vp ON vp._id = oic.division_positions_id_fk
    LEFT JOIN divisions dv ON dv._id = vp.division_id_fk
    LEFT JOIN departments d2 ON d2._id = dv.department_id_fk
    LEFT JOIN ${portal}employees pe ON pe.user_id_fk = oic.employee_id_fk
   WHERE COALESCE((SELECT n.status FROM nosi_nosa n
                    WHERE n.employee_id_fk = oic.employee_id_fk AND n.effectivity_date <= CURDATE()
                    ORDER BY n.effectivity_date DESC, n.created_at DESC LIMIT 1), '') <> 'inactive'`;

export type OicRow = Pick<PersonnelRow, 'employeeId' | 'officeId' | 'departmentId' | 'divisionId' | 'sex'> & {
  employeeName: string;
  oicPosition: string | null;
  oicOrgName: string | null;
};

/** OIC position order: General Manager, Assistant General Manager, Department Manager, Division Manager */
export function oicPositionOf(position: string | null): [string, string, number] {
  const label = position || 'OIC';
  const order = ['general manager', 'assistant general manager', 'department manager', 'division manager'];
  const lower = label.toLowerCase();
  const index = order.findIndex((o) => lower.includes(o) && !(o === 'general manager' && lower.includes('assistant')));
  return [label, label, index < 0 ? 9 : index];
}
