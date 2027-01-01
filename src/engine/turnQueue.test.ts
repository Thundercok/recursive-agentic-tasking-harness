import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TurnQueue } from './turnQueue';

test('follow-ups start in order, while unrelated chats do not wait', async () => {
  const queue = new TurnQueue();
  const a = queue.reserve('project:chat');
  const b = queue.reserve('project:chat');
  const c = queue.reserve('project:chat');
  const other = queue.reserve('project:other');
  assert.equal(a.previous, undefined);
  assert.equal(other.previous, undefined);
  let next = false;
  let last = false;
  void b.previous?.then(() => { next = true; });
  void c.previous?.then(() => { last = true; });
  a.release();
  await b.previous;
  assert.equal(next, true);
  assert.equal(last, false);
  b.release();
  await c.previous;
  assert.equal(last, true);
  c.release();
  other.release();
  assert.equal(queue.reserve('project:chat').previous, undefined);
});
