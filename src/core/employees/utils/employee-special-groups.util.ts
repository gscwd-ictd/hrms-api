import { HttpException, HttpStatus } from '@nestjs/common';

type SpecialGroupInput = {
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
 * PWD and Solo Parent details of an employee (hris employees columns).
 * PWD: ID number and expiration date required. Solo Parent: ID number (default empty), issuance and expiry dates optional.
 * Unchecked: details cleared.
 */
export function employeeSpecialGroupValues(input: SpecialGroupInput) {
  const isPwd = yes(input.isPwd);
  const isSoloParent = yes(input.isSoloParent);
  const pwdIdNumber = isPwd ? text(input.pwdIdNumber) : '';
  const pwdIdExpirationDate = isPwd ? date(input.pwdIdExpirationDate, 'PWD ID expiration date') : null;
  if (isPwd && (!pwdIdNumber || !pwdIdExpirationDate)) throw new HttpException('PWD ID number and expiration date are required for a PWD.', HttpStatus.BAD_REQUEST);
  const soloParentIdIssuanceDate = isSoloParent ? date(input.soloParentIdIssuanceDate, 'Solo Parent ID issuance date') : null;
  const soloParentIdExpirationDate = isSoloParent ? date(input.soloParentIdExpirationDate, 'Solo Parent ID expiry date') : null;
  if (soloParentIdIssuanceDate && soloParentIdExpirationDate && soloParentIdExpirationDate < soloParentIdIssuanceDate)
    throw new HttpException('Solo Parent ID expiry date must be on or after the issuance date.', HttpStatus.BAD_REQUEST);
  return {
    isPwd,
    pwdIdNumber: isPwd ? pwdIdNumber : null,
    pwdIdExpirationDate,
    isSoloParent,
    soloParentIdNumber: isSoloParent ? text(input.soloParentIdNumber) : '',
    soloParentIdIssuanceDate,
    soloParentIdExpirationDate,
  };
}
