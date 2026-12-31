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

const turnMsgs = (chat: string, from: number, to: number): RawLogEntry[] =>
  Array.from({ length: to - from }, (_, k) => [say(`${chat}-u-${from + k}`, 'user'), say(`${chat}-a-${from + k}`, 'assistant')]).flat();

test('a saved message names its place in the whole chat', async () => {
  const { turnOf } = await import('./chatLog');
  assert.equal(turnOf('c-long01-u-560'), 560);
  assert.equal(turnOf('c-long01-a-0'), 0);
  assert.equal(turnOf('Starting…'), null);
});

test('older turns the user opened stay in front when the last page is read again', async () => {
  const { withOlderPages, prependOlderPage } = await import('./chatLog');
  const last = { messages: turnMsgs('c', 60, 100), firstTurn: 60, turnCount: 100 };
  const opened = { messages: prependOlderPage(last.messages, 60, turnMsgs('c', 20, 60)), firstTurn: 20, turnCount: 100 };
  assert.equal(opened.messages[0].id, 'c-u-20');
  assert.equal(opened.messages.length, 160);
  // the chat grew by one turn: the last page now starts at 61
  const grown = withOlderPages(opened, { messages: turnMsgs('c', 61, 101), firstTurn: 61, turnCount: 101 });
  assert.equal(grown.firstTurn, 20);
  assert.deepEqual(ids(grown.messages).slice(0, 2), ['c-u-20', 'c-a-20']);
  assert.deepEqual(ids(grown.messages).slice(-2), ['c-u-100', 'c-a-100']);
  assert.equal(new Set(ids(grown.messages)).size, grown.messages.length);
  assert.equal(grown.messages.length, 162);
  // nothing older was opened: the page as it is
  assert.deepEqual(withOlderPages(last, last), { messages: last.messages, firstTurn: 60 });
  // the chat got shorter (trimmed): only the new page
  const trimmed = withOlderPages(opened, { messages: turnMsgs('c', 0, 10), firstTurn: 0, turnCount: 10 });
  assert.equal(trimmed.messages.length, 20);
  // an older page never repeats a turn already shown
  assert.equal(prependOlderPage(last.messages, 60, turnMsgs('c', 50, 70)).length, 80 + 20);
});

test('the older-turns button says how many are hidden and how many one press shows', async () => {
  const { olderTurnsLabel } = await import('./chatLog');
  assert.equal(olderTurnsLabel(1, false), '1 older turn · show 1 more');
  assert.equal(olderTurnsLabel(1234, false), `${(1234).toLocaleString()} older turns · show 40 more`);
  assert.equal(olderTurnsLabel(5, true), 'Loading older turns…');
});
