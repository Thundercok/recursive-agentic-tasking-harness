import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chatMessages, endedCopies, ownWords } from './chatLog';
import { buildWorkNodeHandoffPrompt, type RawLogEntry, type WorkNode } from './workGraph';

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

test('my message is shown as I wrote it, without the repo the desk puts in front', () => {
  assert.equal(ownWords('[beauty] make it fair', 'beauty'), 'make it fair');
  assert.equal(ownWords('[beauty] [Docs] make it fair', 'beauty'), '[Docs] make it fair');
  assert.equal(ownWords('[todo] make it fair', 'beauty'), '[todo] make it fair');
  const parent = { id: 'c-1', repoId: 'beauty', parentIds: [], title: 'Scores', summary: 'Done.', status: 'done', files: [] } as unknown as WorkNode;
  const sent = buildWorkNodeHandoffPrompt({ repoId: 'beauty', prompt: 'now the tests\n\nNext step:\nnone', parents: [parent] });
  assert.equal(ownWords(sent, 'beauty'), 'now the tests\n\nNext step:\nnone');
  assert.equal(ownWords('Inherited context is hard', 'beauty'), 'Inherited context is hard');
});

test('a turn has ended when its copy is gone', () => {
  assert.deepEqual(endedCopies(new Map([['a', turn], ['b', turn]]), new Map([['b', turn]])), [['a', turn]]);
  assert.deepEqual(endedCopies(new Map(), new Map([['b', turn]])), []);
});
