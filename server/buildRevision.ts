import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

/** Stable fingerprint of the executable backend sources, not timestamps, caches or user data. */
export function backendRevision(root: string): string {
  const files = ['server.ts'];
  const visit = (dir: string) => {
    for (const entry of readdirSync(path.join(root, dir), { withFileTypes: true })) {
      if (entry.name.startsWith('.') || entry.name === '__pycache__') continue;
      const relative = path.join(dir, entry.name);
      if (entry.isDirectory()) visit(relative);
      else if (entry.isFile() && /\.(ts|py)$/.test(entry.name) && !/\.test\.ts$/.test(entry.name)) files.push(relative);
    }
  };
  visit('server');
  visit('rat');
  const hash = createHash('sha256');
  for (const file of files.sort()) hash.update(file).update('\0').update(readFileSync(path.join(root, file))).update('\0');
  return hash.digest('hex').slice(0, 16);
}
