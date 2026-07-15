import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// A Python child that exits before reading its stdin (an import error) used to take the whole
// server down with an unhandled EPIPE when the payload was bigger than the pipe buffer.
const here = path.dirname(fileURLToPath(import.meta.url));
const runner = `
import { createRatCoreExecutors } from ${JSON.stringify(path.join(here, 'ratCoreExecutors.ts'))};
const ex = createRatCoreExecutors({ bin: 'python3', baseArgs: [], label: 'x' }, true);
const r = await ex.runRatCorePython('import sys; sys.exit(1)', { patch: 'x'.repeat(2 * 1024 * 1024) }, 10000);
console.log('RESULT ' + JSON.stringify({ ok: r.ok }));
`;

test('a child that exits before reading a big stdin payload fails the request, not the server', () => {
  const out = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', runner], {
    encoding: 'utf8',
    timeout: 30_000,
  });
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /RESULT \{"ok":false\}/);
});
