import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import { ROOT_DIR } from './env.ts';

// `node server.ts` runs the server with Node's type stripping, which refuses TypeScript that needs a compile step
// (parameter properties, enums, namespaces). tsx and tsc accept them, so only starting the server would show it.
test('every file the server loads runs under Node type stripping', () => {
  const files = ['server.ts', ...fs.readdirSync(path.join(ROOT_DIR, 'server')).filter((f) => f.endsWith('.ts')).map((f) => `server/${f}`)];
  const refused: string[] = [];
  for (const f of files) {
    try {
      stripTypeScriptTypes(fs.readFileSync(path.join(ROOT_DIR, f), 'utf8'), { mode: 'strip' });
    } catch (err) {
      refused.push(`${f}: ${(err as Error).message.split('\n')[0]}`);
    }
  }
  assert.deepEqual(refused, []);
});
