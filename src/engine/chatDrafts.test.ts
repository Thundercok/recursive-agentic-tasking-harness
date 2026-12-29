import assert from 'node:assert/strict';
import { test } from 'node:test';
import { giveBackDraft, NEW_TASK, setDraft } from './chatDrafts';

test('what is typed for one chat stays with it', () => {
  const drafts = setDraft(setDraft({}, 'c-a', 'yes, but shorter'), NEW_TASK, 'a new task');
  assert.equal(drafts['c-a'], 'yes, but shorter');
  assert.equal(drafts[NEW_TASK], 'a new task');
  assert.equal(drafts['c-b'], undefined);
});

test('a message that was not delivered goes back to its own chat only', () => {
  const drafts = giveBackDraft({ 'c-next': '' }, 'c-a', '1');
  assert.equal(drafts['c-a'], '1');
  assert.equal(drafts['c-next'], '');
});

test('it never replaces something typed since', () => {
  const drafts = { 'c-a': 'new words' };
  assert.equal(giveBackDraft(drafts, 'c-a', 'old words'), drafts);
});

test('sending empties the box, and nothing changed keeps the same object', () => {
  assert.deepEqual(setDraft({ 'c-a': 'x', 'c-b': 'y' }, 'c-a', ''), { 'c-b': 'y' });
  const drafts = { 'c-a': 'x' };
  assert.equal(setDraft(drafts, 'c-a', 'x'), drafts);
  assert.equal(setDraft(drafts, 'c-b', ''), drafts);
});
