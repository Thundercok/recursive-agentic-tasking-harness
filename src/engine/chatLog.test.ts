import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chatMessages, endedCopies } from './chatLog';
import type { RawLogEntry } from './workGraph';

const say = (id: string, role: 'user' | 'assistant', content = id): RawLogEntry => ({ id, role, content });
const saved = [say('old question', 'user'), say('old answer', 'assistant')];
const turn = [say('new question', 'user'), say('Starting…', 'assistant')];
const ids = (list: readonly RawLogEntry[]) => list.map((m) => m.id);

test('the chat stays in sight while its agent answers', () => {
  assert.deepEqual(ids(chatMessages({ rawLog: turn, logIsCopy: true }, saved)), ['old question', 'old answer', 'new question', 'Starting…']);
});

test('the answer stays in sight until the saved chat has been read again', () => {
  assert.deepEqual(ids(chatMessages({}, saved, turn)), ['old question', 'old answer', 'new question', 'Starting…']);
  assert.deepEqual(ids(chatMessages({}, [...saved, ...turn])), ['old question', 'old answer', 'new question', 'Starting…']);
});

test('a step whose only log is its own shows that, until RAT has a chat for it', () => {
  assert.deepEqual(ids(chatMessages({ rawLog: turn }, [])), ['new question', 'Starting…']);
  assert.deepEqual(ids(chatMessages({ rawLog: turn }, saved)), ['old question', 'old answer']);
  assert.deepEqual(chatMessages({}, []), []);
});

test('a turn has ended when its copy is gone', () => {
  assert.deepEqual(endedCopies(new Map([['a', turn], ['b', turn]]), new Map([['b', turn]])), [['a', turn]]);
  assert.deepEqual(endedCopies(new Map(), new Map([['b', turn]])), []);
});
