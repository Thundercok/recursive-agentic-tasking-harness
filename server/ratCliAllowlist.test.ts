import test from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeArgv } from './ratCoreExecutors.ts';
import { executeSlashCommandWithBridge } from '../src/engine/slashCommands.ts';

// `python -m rat` only has these subcommands (rat/cli.py); anything else is an argparse error.
test('/api/rat/exec allowlist only lets through subcommands the Python CLI actually has', () => {
  for (const cmd of ['search', 'ask-file', 'papers', 'runs', 'label', 'labels', 'tool', 'tasks', 'review', 'native-sync', 'doctor']) {
    const parsed = sanitizeArgv([cmd, 'x']);
    assert.equal(parsed.ok, false, `${cmd} should not be sent to the Python CLI`);
  }
  for (const cmd of ['status', 'vitals', 'efficiency', 'history']) {
    assert.equal(sanitizeArgv([cmd]).ok, true, `${cmd} is a real read-only CLI subcommand`);
  }
});

test('/rat search runs the in-browser hybrid search without calling the Python bridge', async () => {
  let fetchCalls = 0;
  const fetchImpl = (async () => {
    fetchCalls += 1;
    throw new Error('should not reach /api/rat/exec');
  }) as typeof fetch;
  const docs = [
    { id: 'd1', name: 'notes.md', kind: 'md', sizeBytes: 10, category: 'x', pages: [{ pageNumber: 1, text: 'worktree isolation keeps agents apart' }] },
  ] as any;
  const view = await executeSlashCommandWithBridge('/rat search worktree', docs, [], fetchImpl);
  assert.equal(fetchCalls, 0);
  assert.equal(view.source, 'browser-fallback');
  assert.equal(view.exitCode, 0);
  assert.equal(view.rows[0][0], 'notes.md');
});

// "Invalid or empty argument." did not say which argument or what was wrong with it.
test('sanitizeArgv says which argument it refuses and why', () => {
  const long = sanitizeArgv(['history', 'x'.repeat(600)]);
  assert.equal(long.ok, false);
  assert.match(!long.ok ? long.error : '', /argument 2.*600 characters.*512/i);
  const empty = sanitizeArgv(['history', '  ']);
  assert.match(!empty.ok ? empty.error : '', /argument 2 is empty/i);
  const nul = sanitizeArgv(['status', 'a\0b']);
  assert.match(!nul.ok ? nul.error : '', /argument 2/i);
});
