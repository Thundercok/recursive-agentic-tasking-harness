import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveMessageStamp } from './rubberStamp.ts';
import { executeSlashCommand } from './slashCommands.ts';

test('a browser-side /rat search with no hits is not stamped "verified"', () => {
  const spec = executeSlashCommand('/rat search nothing-here', [{ id: 'd', name: 'a.md', kind: 'md', category: 'x', sizeBytes: 1, pages: [{ pageNumber: 1, text: 'hello world' }] } as never], []);
  const stamp = resolveMessageStamp({ id: 'm', role: 'assistant', content: spec.summary, createdAt: '', commandSpec: spec });
  assert.notEqual(stamp.variant, 'verified');
});

test('a real RAT CLI result with exit 0 is still stamped verified', () => {
  const stamp = resolveMessageStamp({
    id: 'm',
    role: 'assistant',
    content: 'ok',
    createdAt: '',
    commandSpec: { command: '/rat doctor', title: 't', summary: 's', columns: [], rows: [], source: 'python-cli', exitCode: 0 },
  });
  assert.equal(stamp.variant, 'verified');
});

test('the trace of a browser-side /rat lookup is not marked verified either', async () => {
  const { cliVerification } = await import('../hooks/turnExecutionHelpers.ts');
  assert.equal(cliVerification({ exitCode: 0, source: 'browser-fallback' }).status, 'low');
  assert.equal(cliVerification({ exitCode: 0, source: 'python-cli' }).status, 'verified');
  assert.equal(cliVerification({ exitCode: 2, source: 'python-cli' }).status, 'unverified');
});
