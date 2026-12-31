/**
 * rat stores an attached file as `<sha256[:16]>-<name><ext>` (round 2) and used to store it as
 * `<yyyymmdd>-<hhmmss>-<8 hex>-<name><ext>`. Both prefixes are rat's, not the user's.
 */
const OLD_PREFIX = /^\d{8}-\d{6}-[a-f0-9]{8}-/i;
const HASH_PREFIX = /^[0-9a-f]{16}-/;

/** The name the user attached, from a stored attachment's path or file name, in either format. */
export function attachmentDisplayName(pathOrName: string): string {
  const base = pathOrName.slice(Math.max(pathOrName.lastIndexOf('/'), pathOrName.lastIndexOf('\\')) + 1);
  const stripped = OLD_PREFIX.test(base) ? base.replace(OLD_PREFIX, '') : base.replace(HASH_PREFIX, '');
  return stripped || base;
}
