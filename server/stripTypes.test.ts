import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as nodeModule from 'node:module';
import { ROOT_DIR } from './env.ts';

const stripTypeScriptTypes = (
  nodeModule as {
    stripTypeScriptTypes?: (code: string, options?: { mode?: 'strip' | 'transform' }) => string;
  }
).stripTypeScriptTypes;

// `node server.ts` runs the server with Node's type stripping, which refuses TypeScript that needs a compile step
// (parameter properties, enums, namespaces). tsx and tsc accept them, so only starting the server would show it.
test('every file the server loads runs under Node type stripping', () => {
  const files = ['server.ts', ...fs.readdirSync(path.join(ROOT_DIR, 'server')).filter((f) => f.endsWith('.ts')).map((f) => `server/${f}`)];
  const refused: string[] = [];
  for (const f of files) {
    const code = fs.readFileSync(path.join(ROOT_DIR, f), 'utf8');
    if (typeof stripTypeScriptTypes === 'function') {
      try {
        stripTypeScriptTypes(code, { mode: 'strip' });
      } catch (err) {
        refused.push(`${f}: ${(err as Error).message.split('\n')[0]}`);
      }
    } else {
      // Node < 22.7 fallback: reject parameter properties, enums, and namespaces statically
      if (/\bconstructor\s*\([^)]*\b(?:private|public|protected|readonly)\s+[A-Za-z_$]/.test(code)) {
        refused.push(`${f}: TypeScript parameter properties are not supported in strip-only mode`);
      }
      if (/^\s*(?:export\s+)?(?:const\s+)?enum\s+[A-Za-z_$]/m.test(code)) {
        refused.push(`${f}: TypeScript enums are not supported in strip-only mode`);
      }
      if (/^\s*(?:export\s+)?namespace\s+[A-Za-z_$]/m.test(code)) {
        refused.push(`${f}: TypeScript namespaces are not supported in strip-only mode`);
      }
    }
  }
  assert.deepEqual(refused, []);
});
