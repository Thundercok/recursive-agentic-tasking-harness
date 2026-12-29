import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { describeDockButton, parseNextAction, type DockButtonInput, type NextAction } from './nextAction';

const base = { key: 'k1', repo: 'app', folder: '/g/app', chatId: 'c-1', title: 'login' };
const fix: NextAction = { ...base, kind: 'fix', prompt: 'the check failed' };
const commit: NextAction = { ...base, kind: 'commit', files: ['a.py', 'b.py'] };
const push: NextAction = { ...base, chatId: '', title: '', kind: 'push', ahead: 3, upstream: 'origin/main', command: 'git push' };
const answer: NextAction = { ...base, kind: 'answer' };

const button = (over: Partial<DockButtonInput>) =>
  describeDockButton({
    draft: '',
    questionNodeId: null,
    action: null,
    targetNodeId: null,
    activeRepoId: 'app',
    selectedIds: [],
    confirmingKey: null,
    busy: false,
    ...over,
  });
const onStep = { targetNodeId: 'c-1', selectedIds: ['c-1'] };

describe('the dock button with an empty box', () => {
  it('is grey when nothing is left to do', () => {
    assert.deepEqual(button({}), { label: 'Run', disabled: true, click: 'none' });
  });

  it('names each of the four things', () => {
    assert.equal(button({ action: fix, ...onStep }).label, 'Fix the red check');
    assert.equal(button({ action: commit, ...onStep }).label, 'Commit 2 files');
    assert.equal(button({ action: push }).label, 'Push 3 commits');
    assert.equal(button({ action: answer, targetNodeId: 'c-1' }).label, '→ Answer: login');
  });

  it('does a fix or a commit only when its step is on screen', () => {
    for (const action of [fix, commit]) {
      assert.equal(button({ action, ...onStep }).click, 'do');
      assert.equal(button({ action, targetNodeId: 'c-1' }).click, 'go');
      assert.equal(button({ action, targetNodeId: 'c-1', selectedIds: ['c-1', 'c-2'] }).click, 'none');
    }
  });

  it('says nothing about another repo', () => {
    for (const action of [fix, commit, push, answer]) {
      assert.deepEqual(button({ action, targetNodeId: 'c-1', activeRepoId: 'lib' }), { label: 'Run', disabled: true, click: 'none' });
    }
  });

  it('says nothing about another step while one is picked', () => {
    for (const action of [fix, commit, push, answer]) {
      assert.equal(button({ action, targetNodeId: 'c-1', selectedIds: ['c-2'] }).disabled, true);
    }
  });

  it('shows the push command before it runs it', () => {
    assert.equal(button({ action: push }).click, 'ask');
    const sure = button({ action: push, confirmingKey: 'k1' });
    assert.equal(sure.click, 'do');
    assert.match(sure.label, /git push/);
    assert.equal(button({ action: push, confirmingKey: 'an older push' }).click, 'ask');
    assert.equal(button({ action: push, confirmingKey: 'k1', activeRepoId: 'lib' }).click, 'none');
  });

  it('is grey while something runs', () => {
    const b = button({ action: commit, ...onStep, busy: true });
    assert.equal(b.disabled, true);
    assert.equal(b.click, 'none');
  });

  it('leaves an open question to its 1/2/0 buttons', () => {
    const b = button({ action: answer, targetNodeId: 'c-1', questionNodeId: 'c-1', selectedIds: ['c-1'] });
    assert.deepEqual(b, { label: 'Answer', disabled: true, click: 'none' });
    const other = button({ action: push, questionNodeId: 'c-1', selectedIds: ['c-1'] });
    assert.deepEqual(other, { label: 'Answer', disabled: true, click: 'none' });
  });

  it('is grey when the asking step is not on the desk', () => {
    assert.equal(button({ action: answer }).disabled, true);
  });
});

describe('the dock button with text in the box', () => {
  it('is the old Run button, whatever is next', () => {
    for (const action of [null, fix, commit, push, answer]) {
      assert.deepEqual(button({ draft: 'add a test', action, ...onStep }), { label: 'Run', disabled: false, click: 'send' });
    }
    assert.equal(button({ draft: '/build', action: fix }).label, 'Run CLI');
    assert.equal(button({ draft: 'yes', questionNodeId: 'c-1', action: fix }).label, 'Answer');
    assert.equal(button({ draft: '   ', action: fix, ...onStep }).click, 'do'); // only spaces is an empty box
  });
});

describe('parseNextAction', () => {
  it('reads the four things and turns anything unsure into nothing', () => {
    for (const action of [fix, commit, push, answer]) {
      assert.deepEqual(parseNextAction({ available: true, action }), action);
    }
    for (const raw of [
      null,
      'x',
      { available: true, action: null },
      { available: false, action: fix },
      { available: true, action: { ...fix, prompt: '' } },
      { available: true, action: { ...commit, files: [] } },
      { available: true, action: { ...push, ahead: 0 } },
      { available: true, action: { ...answer, chatId: '' } },
      { available: true, action: { ...answer, key: '' } },
      { available: true, action: { ...base, kind: 'delete' } },
    ]) {
      assert.equal(parseNextAction(raw), null, JSON.stringify(raw));
    }
  });
});
