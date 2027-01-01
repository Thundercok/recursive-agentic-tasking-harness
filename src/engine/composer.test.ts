import assert from 'node:assert/strict';
import { test } from 'node:test';
import { composerButton, composerKey, updateUploads } from './composer';
import type { NextAction } from './nextAction';

const push: NextAction = {
  key: 'head-1', kind: 'push', repo: 'app', folder: '/app', chatId: '', title: '',
  command: 'git push', ahead: 2, upstream: 'origin/main',
};
const button = (overrides: Partial<Parameters<typeof composerButton>[0]>) => composerButton({
  activeRepoId: 'app', action: push, selectedIds: [], targetNodeId: null,
  draft: '', confirmingKey: null, questionNodeId: null, busy: false,
  replying: false, toHome: false, uploading: false, attached: false,
  reachable: true, live: true, running: false, ...overrides,
});

test('empty Enter names the action and requires confirmation of the same push', () => {
  assert.equal(button({}).label, 'Push 2 commits');
  assert.equal(button({ confirmingKey: 'old' }).click, 'ask');
  assert.equal(button({ confirmingKey: push.key }).click, 'do');
  for (const context of [
    { activeRepoId: 'other' }, { selectedIds: ['different'] }, { questionNodeId: 'q' },
    { replying: true }, { busy: true }, { uploading: true }, { reachable: false },
    { live: false }, { running: true, replying: true },
  ]) {
    const result = button({ ...context, confirmingKey: push.key });
    assert.equal(result.disabled, true);
    assert.equal(result.click, 'none');
  }
});

test('text and attachments take precedence over a pending push, even in the home chat', () => {
  for (const draft of [{ draft: 'hello' }, { attached: true }, { draft: '/path', attached: true }]) {
    const result = button({ ...draft, toHome: true, confirmingKey: push.key });
    assert.equal(result.click, 'send');
    assert.equal(result.label, 'Send');
  }
  assert.equal(button({ draft: 'hello', uploading: true }).click, 'none');
  assert.equal(button({ draft: 'hello', running: true, replying: true }).label, 'Queue next');
  assert.equal(button({ draft: 'hello', running: true, replying: true }).click, 'send');
  assert.equal(button({ draft: '/steer wait', running: true }).label, 'Run CLI');
  assert.equal(button({ draft: '/retry', reachable: false }).click, 'none');
  assert.equal(button({ draft: 'hello', live: false }).click, 'none');
  assert.equal(button({ draft: 'hello', live: false }).label, 'Sample only');
});

test('a chat action first selects its visible target and cannot act on a different chat', () => {
  const action: NextAction = { ...push, kind: 'commit', files: ['main.py'], chatId: 'c' };
  assert.equal(button({ action }).click, 'none');
  assert.equal(button({ action, targetNodeId: 'c' }).click, 'go');
  assert.equal(button({ action, targetNodeId: 'c', selectedIds: ['other'] }).click, 'none');
  assert.equal(button({ action, targetNodeId: 'c', selectedIds: ['c'] }).click, 'do');
  assert.equal(button({ action: { ...action, kind: 'answer' }, targetNodeId: 'c' }).click, 'go');
});

test('answers share drafts with the same open chat, separate from new tasks and branches', () => {
  const reply = composerKey('app', 'chat', ['chat']);
  assert.equal(reply, composerKey('app', 'chat', []));
  const keys = [reply, composerKey('app', undefined, []), composerKey('app', 'home', []),
    composerKey('app', undefined, ['chat']), composerKey('app', undefined, ['chat', 'two'])];
  assert.equal(new Set(keys).size, keys.length);
});

test('overlapping pastes finish in the original chat, independent of the active draft', () => {
  const file = { name: 'notes.md', path: '/tmp/notes.md' };
  let state = updateUploads(new Map(), { type: 'start', key: 'a' });
  state = updateUploads(state, { type: 'start', key: 'a' });
  state = updateUploads(state, { type: 'add', key: 'b', file });
  state = updateUploads(state, { type: 'add', key: 'a', file });
  state = updateUploads(state, { type: 'finish', key: 'a' });
  assert.equal(state.get('a')?.pending, 1);
  state = updateUploads(state, { type: 'clear', key: 'b' });
  assert.equal(state.has('b'), false);
  assert.deepEqual(state.get('a')?.files, [file]);
  state = updateUploads(state, { type: 'finish', key: 'a' });
  state = updateUploads(state, { type: 'remove', key: 'a', index: 0 });
  assert.equal(state.size, 0);
});
