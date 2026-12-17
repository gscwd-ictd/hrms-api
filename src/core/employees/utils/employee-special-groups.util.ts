import { HttpException, HttpStatus } from '@nestjs/common';

type SpecialGroupInput = {
  isIndigenous?: boolean | string | number | null;
  indigenousGroup?: string | null;
  isPwd?: boolean | string | number | null;
  pwdIdNumber?: string | null;
  pwdIdExpirationDate?: string | null;
  isSoloParent?: boolean | string | number | null;
  soloParentIdNumber?: string | null;
  soloParentIdIssuanceDate?: string | null;
  soloParentIdExpirationDate?: string | null;
};

const yes = (v: unknown) => v === true || v === 1 || v === '1' || v === 'true';
const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const date = (v: unknown, label: string) => {
  const d = text(v);
  if (!d) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new HttpException(`${label} is not a valid date.`, HttpStatus.BAD_REQUEST);
  return d;
};

/**
 * Indigenous group, PWD and Solo Parent of an employee.
 * - pds: PDS question 40 a/b/c (portal pds_indigenous_pwd_soloparent): the flags and ID numbers ('' when No, as the PDS form saves).
 * - dates: kept in hris employees (the PDS has no field for them): PWD ID expiration, Solo Parent ID issuance and expiry.
 * Indigenous needs the group; PWD needs an ID number; the dates are optional. Unchecked: details cleared.
 */
export function employeeSpecialGroupValues(input: SpecialGroupInput) {
  const isPwd = yes(input.isPwd);
  const isSoloParent = yes(input.isSoloParent);
  const isIndigenous = yes(input.isIndigenous);
  const indigenousGroup = isIndigenous ? text(input.indigenousGroup) : '';
  if (isIndigenous && !indigenousGroup) throw new HttpException('Indigenous group is required for a member of an indigenous group.', HttpStatus.BAD_REQUEST);
  const pwdIdNumber = isPwd ? text(input.pwdIdNumber) : '';
  if (isPwd && !pwdIdNumber) throw new HttpException('PWD ID number is required for a PWD.', HttpStatus.BAD_REQUEST);
  const soloParentIdIssuanceDate = isSoloParent ? date(input.soloParentIdIssuanceDate, 'Solo Parent ID issuance date') : null;
  const soloParentIdExpirationDate = isSoloParent ? date(input.soloParentIdExpirationDate, 'Solo Parent ID expiry date') : null;
  if (soloParentIdIssuanceDate && soloParentIdExpirationDate && soloParentIdExpirationDate < soloParentIdIssuanceDate)
    throw new HttpException('Solo Parent ID expiry date must be on or after the issuance date.', HttpStatus.BAD_REQUEST);
  return {
    pds: {
      isIndigenous,
      indigenousGroup,
      isPwd,
      pwdIdNumber,
      isSoloParent,
      soloParentIdNumber: isSoloParent ? text(input.soloParentIdNumber) : '',
    },
    dates: {
      pwdIdExpirationDate: isPwd ? date(input.pwdIdExpirationDate, 'PWD ID expiration date') : null,
      soloParentIdIssuanceDate,
      soloParentIdExpirationDate,
    },
  };
}
