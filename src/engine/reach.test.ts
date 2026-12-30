import test from 'node:test';
import assert from 'node:assert/strict';
import { nextAskIn, nextReach, REACHED, serverAnswers } from './reach.ts';

test('one missed answer is not an outage, two in a row are, and the first answer ends it', () => {
  const once = nextReach(REACHED, false);
  assert.equal(once.reachable, true);
  const twice = nextReach(once, false);
  assert.equal(twice.reachable, false);
  assert.equal(nextReach(twice, false).reachable, false);
  assert.deepEqual(nextReach(twice, true), REACHED);
  assert.deepEqual(nextReach(once, true), REACHED);
});

test('nothing changes while the server keeps answering', () => {
  assert.equal(nextReach(REACHED, true), REACHED);
});

test('it is asked again sooner after a miss than while all is well', () => {
  const once = nextReach(REACHED, false);
  assert.ok(nextAskIn(once) < nextAskIn(nextReach(once, false)));
  assert.ok(nextAskIn(nextReach(once, false)) < nextAskIn(REACHED));
});

test('a refusal is an answer; no connection and a gateway without a server are not', async () => {
  const says = (status: number) => async () => ({ status });
  assert.equal(await serverAnswers(says(200)), true);
  assert.equal(await serverAnswers(says(401)), true);
  assert.equal(await serverAnswers(says(502)), false);
  assert.equal(
    await serverAnswers(async () => {
      throw new TypeError('Failed to fetch');
    }),
    false
  );
});
