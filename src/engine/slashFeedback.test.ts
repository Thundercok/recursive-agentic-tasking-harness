import test from 'node:test';
import assert from 'node:assert/strict';
import { executeSlashCommand, parseRatCliEnvelope } from './slashCommands.ts';

test('long CLI output says how many lines were cut and keeps indentation', () => {
  const stdout = ['top', '  nested', ...Array.from({ length: 200 }, (_, i) => `line ${i}`)].join('\n');
  const view = parseRatCliEnvelope(
    { schema: 'rat.cli/1', command: 'doctor', ok: true, exit_code: 0, data: { stdout } },
    '/rat doctor'
  );
  assert.equal(view.rows[1][1], '  nested');
  const last = view.rows[view.rows.length - 1];
  assert.match(last.join(' '), /more lines/);
  assert.ok(view.rows.length < 202);
});

test('a /rat command the browser cannot run says so instead of showing the plain help guide', () => {
  const view = executeSlashCommand('/rat serch foo', [], []);
  assert.match(view.summary, /serch/);
  assert.notEqual(view.exitCode, 0);
});

test('/rat help and bare /rat still show the guide', () => {
  assert.equal(executeSlashCommand('/rat help', [], []).exitCode, 0);
  assert.equal(executeSlashCommand('/rat', [], []).exitCode, 0);
});

test('/rat search with no indexed documents tells you to index some first', () => {
  const view = executeSlashCommand('/rat search worktree', [], []);
  assert.match(view.summary, /\/docs/);
});
