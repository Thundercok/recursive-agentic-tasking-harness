import fs from 'node:fs';
import path from 'node:path';
import { ROOT_DIR } from './env.ts';

/** rat's one version: the `version` line of pyproject.toml. package.json carries the same number (a test checks it). */
export function readAppVersion(root: string = ROOT_DIR): string {
  try {
    const text = fs.readFileSync(path.join(root, 'pyproject.toml'), 'utf8');
    const m = /^version\s*=\s*"([^"]+)"/m.exec(text);
    if (m) return m[1];
  } catch {
    // fall through to package.json
  }
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { version?: unknown };
    if (typeof pkg.version === 'string' && pkg.version) return pkg.version;
  } catch {
    // no version known
  }
  return '0.0.0';
}

export const APP_VERSION = readAppVersion();
