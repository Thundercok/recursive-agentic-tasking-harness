import test from 'node:test';
import assert from 'node:assert/strict';
import { rewriteComposerPrefix, checkSlashCommand } from './turnExecutionHelpers.ts';
import { resolveComposerShortcuts } from '../engine/composerShortcuts.ts';

test('note:, ghi chú:, dịch:, tìm: prefixes become the tool commands the composer hint promises', () => {
  assert.equal(rewriteComposerPrefix('note: buy milk'), '/note buy milk');
  assert.equal(rewriteComposerPrefix('Ghi chú: họp lúc 3h'), '/note họp lúc 3h');
  assert.equal(rewriteComposerPrefix('ghi chú: NFD'), '/note NFD');
  assert.equal(rewriteComposerPrefix('dịch: hello world'), '/translate hello world');
  assert.equal(rewriteComposerPrefix('translate: xin chào'), '/translate xin chào');
  assert.equal(rewriteComposerPrefix('tìm: worktree'), '/docs worktree');
  assert.equal(rewriteComposerPrefix('search: worktree'), '/docs worktree');
  assert.equal(rewriteComposerPrefix('note:'), '/notes');
  assert.equal(rewriteComposerPrefix('why does note: fail'), 'why does note: fail');
});

test('the agent: prefix no longer promises a "Delegate task" action that never happens', () => {
  const ctx = resolveComposerShortcuts({
    value: 'agent: fix the build',
    isStreaming: false,
    raceMode: false,
    raceLaneCount: 2,
    attachmentCount: 0,
    slashMenuOpen: false,
  });
  assert.notEqual(ctx.primaryActionLabel, 'Delegate task');
});

const known = ['/build', '/plan', '/history', '/vitals', '/trim', '/race', '/docs', '/notes', '/note'];

test('a mistyped command is caught with a suggestion instead of going to the agent', () => {
  assert.deepEqual(checkSlashCommand('/histroy', known, []), { kind: 'typo', suggestion: '/history' });
  assert.deepEqual(checkSlashCommand('/vitls now', known, []), { kind: 'typo', suggestion: '/vitals' });
});

test('a command of a disabled tool is reported, paths and real commands pass through', () => {
  assert.deepEqual(checkSlashCommand('/translate hi', known, ['/translate']), {
    kind: 'disabled',
    command: '/translate',
  });
  assert.equal(checkSlashCommand('/plan x', known, []), null);
  assert.equal(checkSlashCommand('/tmp is full, why?', known, []), null);
  assert.equal(checkSlashCommand('/usr/local/bin/node crashes', known, []), null);
  assert.equal(checkSlashCommand('hello', known, []), null);
});
