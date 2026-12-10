/**
 * Register Permanent Employee (HR, 2026-12-10): an applicant who accepted a permanent position.
 *  - Existing employee (internal applicant): new 'approved nosa', the previous permanent position is archived
 *    ("*") and a vacant duplicate takes its place, overtime after the effectivity date gets the new salary.
 *  - New employee (external applicant): Employee No., PDS copied to the Employee Portal, schedule, leave
 *    credits (same as Casual), 'approved nosa', portal account, default photo and signature.
 */
export class RegisterPermanentEmployeeDto {
  postingApplicantId: string;
  /** new employee: Employee Portal login (office email) */
  email?: string;
  /** new employee: schedule */
  scheduleId?: string;
  scheduleDateFrom?: string;
  scheduleDateTo?: string;
  restDays?: Array<number | string>;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** problem with the request, or null. isNewEmployee: external applicant (schedule and email are required). */
export function validatePermanentRegistration(dto: RegisterPermanentEmployeeDto, isNewEmployee: boolean): string | null {
  if (!dto || !dto.postingApplicantId) return 'Please select an applicant.';
  if (!isNewEmployee) return null;
  if (!dto.email || !EMAIL.test(String(dto.email).trim())) return 'Please enter a valid email address.';
  if (!dto.scheduleId) return 'Please select a schedule.';
  if (!dto.scheduleDateFrom || !DATE.test(dto.scheduleDateFrom) || !dto.scheduleDateTo || !DATE.test(dto.scheduleDateTo)) return 'Please set the schedule range.';
  if (dto.scheduleDateFrom > dto.scheduleDateTo) return 'The schedule range start must not be after its end.';
  if (!Array.isArray(dto.restDays) || new Set(dto.restDays.map(String)).size < 2) return 'Select at least 2 rest days.';
  return null;
}

/** archived copy of a position: "OPE-PAM-001" -> "OPE-PAM-001*" (never doubled) */
export function archivedName(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return value ?? null;
  return value.endsWith('*') ? value : `${value}*`;
}

/**
 * Applicant PDS (hris_prod, by external_applicant_id_fk) -> Employee Portal PDS (portal_prod, by user_id_fk).
 * columns: portal column -> hris column. The portal row id column gets a new UUID (portalId null: auto increment).
 * pds_basic_personal_info: birth date, sex and mobile number go to portal employees instead.
 */
export const PDS_COPY_TABLES: { hris: string; portal: string; portalId: string | null; columns: Record<string, string> }[] = [
  {
    hris: 'pds_basic_government_agencies_ids',
    portal: 'pds_basic_government_info',
    portalId: null, // auto increment
    columns: {
      gsis_number: 'gsis_number',
      pagibig_number: 'pagibig_number',
      philhealth_number: 'philhealth_number',
      sss_number: 'sss_number',
      tin_number: 'tin_number',
      agency_number: 'agency_number',
    },
  },
  {
    hris: 'pds_basic_permanent_address',
    portal: 'pds_basic_permanent_address',
    portalId: 'permanent_address_id',
    columns: { house_number: 'house_number', street: 'street', subdivision: 'subdivision', barangay: 'barangay', city: 'city', province: 'province', zip_code: 'zip_code' },
  },
  {
    hris: 'pds_basic_residential_address',
    portal: 'pds_basic_residential_address',
    portalId: 'residential_address_id',
    columns: { house_number: 'house_number', street: 'street', subdivision: 'subdivision', barangay: 'barangay', city: 'city', province: 'province', zip_code: 'zip_code' },
  },
  {
    hris: 'pds_basic_personal_info',
    portal: 'pds_basic_personal_info',
    portalId: 'personal_info_id',
    columns: {
      civil_status: 'civil_status',
      birth_place: 'birth_place',
      country: 'country',
      citizenship: 'citizenship',
      citizenship_type: 'citizenshipType',
      height: 'height',
      weight: 'weight',
      blood_type: 'blood_type',
      telephone_number: 'telephone_number',
    },
  },
  {
    hris: 'pds_candidate_resigned',
    portal: 'pds_candidate_resigned',
    portalId: 'candidate_resigned_id',
    columns: { is_candidate: 'is_candidate', candidateDetails: 'candidateDetails', is_resigned: 'is_resigned', resignedDetails: 'resignedDetails' },
  },
  { hris: 'pds_convicted', portal: 'pds_convicted', portalId: 'convicted_id', columns: { is_convicted: 'is_convicted', details: 'details' } },
  ...(['elementary', 'secondary', 'vocational', 'college', 'graduate'] as const).map((level) => ({
    hris: `pds_education_${level}`,
    portal: `pds_education_${level}`,
    portalId: `${level}_id`,
    columns: {
      school_name: 'school_name',
      ...(level === 'elementary' ? {} : { degree: 'degree' }),
      from: 'from',
      to: 'to',
      year_graduated: 'year_graduated',
      awards: 'awards',
      units: 'units',
    } as Record<string, string>,
  })),
  {
    hris: 'pds_eligibility',
    portal: 'pds_eligibility',
    portalId: 'eligibility_id',
    columns: { name: 'name', rating: 'rating', exam_date: 'exam_date', exam_place: 'exam_place', license_number: 'license_number', validity: 'validity' },
  },
  { hris: 'pds_family_children', portal: 'pds_family_children', portalId: 'child_id', columns: { child_name: 'child_name', birth_date: 'birth_date' } },
  {
    hris: 'pds_family_parents',
    portal: 'pds_family_parents',
    portalId: 'parents_id',
    columns: {
      father_first_name: 'father_first_name',
      father_middle_name: 'father_middle_name',
      father_last_name: 'father_last_name',
      father_name_extension: 'father_name_extension',
      mother_first_name: 'mother_first_name',
      mother_middle_name: 'mother_middle_name',
      mother_last_name: 'mother_last_name',
      mother_maiden_name: 'mother_maiden_name',
    },
  },
  {
    hris: 'pds_family_spouse',
    portal: 'pds_family_spouse',
    portalId: 'spouse_id',
    columns: {
      first_name: 'first_name',
      middle_name: 'middle_name',
      last_name: 'last_name',
      name_extension: 'name_extension',
      occupation: 'occupation',
      employer: 'employer',
      business_address: 'business_address',
      telephone_number: 'telephone_number',
    },
  },
  {
    hris: 'pds_government_issued_id',
    portal: 'pds_government_issued_id',
    portalId: 'government_issued_id',
    columns: { issued_id: 'issued_id', id_number: 'id_number', issue_date: 'issue_date', issue_place: 'issue_place' },
  },
  {
    hris: 'pds_guilty_charged',
    portal: 'pds_guilty_charged',
    portalId: 'convicted_id',
    columns: {
      is_guilty: 'is_guilty',
      guilty_details: 'guilty_details',
      is_charged: 'is_charged',
      charged_date_filed: 'charged_date_filed',
      charged_case_status: 'charged_case_status',
    },
  },
  { hris: 'pds_immigrant', portal: 'pds_immigrant', portalId: 'immigrant_id', columns: { is_immigrant: 'is_immigrant', details: 'details' } },
  {
    hris: 'pds_indigenous_pwd_soloparent',
    portal: 'pds_indigenous_pwd_soloparent',
    portalId: 'indigenous_pwd_soloparent_id',
    columns: {
      is_indigenous_member: 'is_indigenous_member',
      indigenous_member_details: 'indigenous_member_details',
      is_pwd: 'is_pwd',
      pwd_id_number: 'pwd_id_number',
      is_soloparent: 'is_soloparent',
      soloparent_id_number: 'soloparent_id_number',
    },
  },
  {
    hris: 'pds_learning_development',
    portal: 'pds_learning_development',
    portalId: 'learning_development_id',
    columns: { title: 'title', conducted_by: 'conducted_by', type: 'type', from: 'from', to: 'to', number_of_hours: 'number_of_hours' },
  },
  {
    hris: 'pds_office_relation',
    portal: 'pds_office_relation',
    portalId: 'office_relation_id',
    columns: { within_third_degree: 'within_third_degree', within_fourth_degree: 'within_fourth_degree', details: 'details' },
  },
  { hris: 'pds_organization', portal: 'pds_organization', portalId: 'organization_id', columns: { organization: 'organization' } },
  { hris: 'pds_recognition', portal: 'pds_recognition', portalId: 'recognition_id', columns: { recognition: 'recognition' } },
  { hris: 'pds_references', portal: 'pds_references', portalId: 'reference_id', columns: { name: 'name', address: 'address', telephone_number: 'telephone_number' } },
  { hris: 'pds_separated_service', portal: 'pds_separated_service', portalId: 'separated_service_id', columns: { is_separated: 'is_separated', details: 'details' } },
  { hris: 'pds_skills', portal: 'pds_skills', portalId: 'skill_id', columns: { skill: 'skill' } },
  {
    hris: 'pds_voluntary_work',
    portal: 'pds_voluntary_work',
    portalId: 'voluntary_work_id',
    columns: { organization_name: 'organization_name', position: 'position', from: 'from', to: 'to', number_of_hours: 'number_of_hours' },
  },
];

/** pds_work_experience is copied on its own: its work experience sheets (and their duties / accomplishments) follow it */
export const PDS_WORK_EXPERIENCE_COLUMNS: Record<string, string> = {
  position_title: 'position_title',
  company_name: 'company_name',
  monthly_salary: 'monthly_salary',
  appointment_status: 'appointment_status',
  is_government_service: 'is_government_service',
  salary_grade: 'salary_grade',
  from: 'from',
  to: 'to',
};

export const q = (column: string) => `\`${column}\``;
