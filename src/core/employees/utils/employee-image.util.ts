/**
 * Employee photo (Employee Portal: portal employees.photo_url) and signature (hris employees.signature_url) uploads.
 * Files are saved in the image server folder (IMAGE_UPLOAD_DIR, default /var/www/html/images on the .60 server),
 * readable by the web server (mode 0755). The database keeps the file name only, as before
 * (the front ends add REACT_APP_IMAGE_SERVER_URL / the image server URL).
 * Photo: 600 x 600 .jpg named JASSEM-TALIB.jpg; signature: 816 x 838 .png named JASSEM-TALIB-SIGNATURE.png
 * (with the name extension: JUAN-DELA-CRUZ-JR.jpg). The employee's previous file is deleted after the upload.
 */
export const IMAGE_UPLOAD_DIR = () => process.env.IMAGE_UPLOAD_DIR || '/var/www/html/images';
export const IMAGE_FILE_MODE = 0o755;
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

export type EmployeeImageKind = 'photo' | 'signature';

/** image type from the file's first bytes (the file name / mime type sent by the browser is not trusted) */
export function detectImageExtension(buffer: Buffer | undefined | null): 'jpg' | 'png' | null {
  if (!buffer || buffer.length < 12) return null;
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'jpg';
  if (buffer.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  return null;
}

/**
 * Resizes to the saved size. Photo: fills 600 x 600 (centered crop) as JPG on white.
 * Signature: fits inside 816 x 838 without cropping, centered on white, as PNG.
 */
export async function toEmployeeImage(kind: EmployeeImageKind, buffer: Buffer): Promise<Buffer> {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const Jimp = require('jimp');
  const { width, height } = EMPLOYEE_IMAGE_FORMAT[kind];
  const source = await Jimp.read(buffer);
  const canvas = new Jimp(width, height, 0xffffffff);
  if (kind === 'photo') {
    source.cover(width, height, Jimp.HORIZONTAL_ALIGN_CENTER | Jimp.VERTICAL_ALIGN_MIDDLE, Jimp.RESIZE_BICUBIC);
    canvas.composite(source, 0, 0);
    return await canvas.quality(92).getBufferAsync(Jimp.MIME_JPEG);
  }
  source.contain(width, height, Jimp.HORIZONTAL_ALIGN_CENTER | Jimp.VERTICAL_ALIGN_MIDDLE, Jimp.RESIZE_BICUBIC);
  canvas.composite(source, 0, 0);
  return await canvas.getBufferAsync(Jimp.MIME_PNG);
}

const namePart = (value: string | null | undefined) =>
  String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

/** saved size and format: photo 600 x 600 .jpg, signature 816 x 838 .png */
export const EMPLOYEE_IMAGE_FORMAT: Record<EmployeeImageKind, { width: number; height: number; extension: 'jpg' | 'png' }> = {
  photo: { width: 600, height: 600, extension: 'jpg' },
  signature: { width: 816, height: 838, extension: 'png' },
};

/** name extension for the file name (Jr. -> JR, II, III); none / N/A -> '' */
const extensionPart = (value: string | null | undefined) => {
  const ext = namePart(value);
  return ext === 'N-A' || ext === 'NA' ? '' : ext;
};

/**
 * File name: the employee name in capitals, "-" for spaces (first name + last name + name extension):
 * photo JASSEM-TALIB.jpg / JUAN-DELA-CRUZ-JR.jpg, signature JASSEM-TALIB-SIGNATURE.png / JUAN-DELA-CRUZ-III-SIGNATURE.png.
 * A new upload replaces the file.
 */
export function employeeImageFileName(kind: EmployeeImageKind, employee: { firstName?: string | null; lastName?: string | null; nameExtension?: string | null }) {
  const name = [namePart(employee.firstName), namePart(employee.lastName), extensionPart(employee.nameExtension)].filter(Boolean).join('-');
  return `${name}${kind === 'signature' ? '-SIGNATURE' : ''}.${EMPLOYEE_IMAGE_FORMAT[kind].extension}`;
}

/** default images that are shared by many employees and never deleted */
export const SHARED_IMAGE_FILES = ['user.png', 'signature.png'];

/** an earlier file of the employee that can be deleted once the new one is saved (plain file name in the folder only) */
export const isReplaceableImageFile = (previous: string | null | undefined, current: string) => {
  const name = String(previous ?? '')
    .split('?')[0]
    .trim();
  if (!name || name === current) return false;
  if (SHARED_IMAGE_FILES.includes(name.toLowerCase())) return false;
  return /^[^/\\]+\.(jpe?g|png|webp|gif)$/i.test(name) && !name.startsWith('.');
};
