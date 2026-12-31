/**
 * What the Desk can attach, checked before upload so that a refused file says why instead of vanishing.
 * Mirrors the server: rat.desk.archive ALLOWED for files, and the upload routes' size limits
 * (server/ratDiagnosticsArchiveRoutes.ts: images 10 MB, files 8 MB).
 */
export const ALLOWED_DOC_EXTS = [
  '.doc',
  '.docx',
  '.pdf',
  '.xlsx',
  '.xls',
  '.csv',
  '.tsv',
  '.txt',
  '.md',
  '.json',
  '.rtf',
  '.odt',
] as const;

/** Photos the browser may not type as image/* (HEIC on Windows comes as application/octet-stream); rat converts them. */
export const CONVERTED_IMAGE_EXTS = ['.heic', '.heif', '.tif', '.tiff'] as const;

/** An image by its type, or a photo rat converts by its extension. */
export function isImageCandidate(file: { name?: string; type?: string }): boolean {
  if ((file.type || '').startsWith('image/')) return true;
  const lower = (file.name || '').toLowerCase();
  return CONVERTED_IMAGE_EXTS.some((ext) => lower.endsWith(ext));
}

/** The file picker's accept list: the same types the check takes. */
export const ATTACH_ACCEPT = ['image/*', ...CONVERTED_IMAGE_EXTS, ...ALLOWED_DOC_EXTS].join(',');

const MB = 1024 * 1024;
export const MAX_IMAGE_BYTES = 10 * MB;
export const MAX_FILE_BYTES = 8 * MB;

export interface AttachCandidate {
  name: string;
  type: string;
  size: number;
}

export interface RefusedAttachment {
  name: string;
  reason: string;
}

function extOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot).toLowerCase() : '';
}

/** Rounded up to 0.1 MB, so that a file just over a limit never reads as the limit itself. */
function megabytes(bytes: number): string {
  return `${(Math.ceil((bytes / MB) * 10) / 10).toFixed(1).replace(/\.0$/, '')} MB`;
}

/** Splits files into the ones to upload and the ones refused, each refusal with a plain reason. */
export function sortAttachments<T extends AttachCandidate>(files: readonly T[]): {
  accepted: T[];
  refused: RefusedAttachment[];
} {
  const accepted: T[] = [];
  const refused: RefusedAttachment[] = [];
  for (const file of files) {
    const name = file.name || 'file';
    const isImage = isImageCandidate(file);
    const ext = extOf(name);
    if (!isImage && !(ALLOWED_DOC_EXTS as readonly string[]).includes(ext)) {
      refused.push({ name, reason: `${ext || 'this kind of file'} is not a type the Desk can attach` });
      continue;
    }
    const limit = isImage ? MAX_IMAGE_BYTES : MAX_FILE_BYTES;
    if (file.size > limit) {
      refused.push({
        name,
        reason: `${megabytes(file.size)} is over the ${megabytes(limit)} limit for ${isImage ? 'images' : 'files'}`,
      });
      continue;
    }
    accepted.push(file);
  }
  return { accepted, refused };
}

/** One toast line for the refused files, or '' when none was refused. */
export function refusedAttachmentsMessage(refused: readonly RefusedAttachment[]): string {
  if (refused.length === 0) return '';
  const allowed = 'images (HEIC and TIFF included), PDF, Word, Excel, CSV/TSV, text, Markdown, JSON, RTF, ODT';
  const shown = refused.slice(0, 2).map((r) => `"${r.name}": ${r.reason}`);
  const more = refused.length > 2 ? `; and ${refused.length - 2} more` : '';
  const typeNote = refused.some((r) => r.reason.includes('not a type')) ? ` (allowed: ${allowed})` : '';
  return `Can't attach ${shown.join('; ')}${more}${typeNote}.`;
}
