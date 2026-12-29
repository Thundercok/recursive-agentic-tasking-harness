import assert from 'node:assert/strict';
import test from 'node:test';
import type { RepoGraphPayload } from './hexMap';
import { createRepoGraphSource, shownGraph } from './repoGraphSource';

const graph = (about: string): RepoGraphPayload => ({
  available: true,
  about,
  explained: true,
  parts: [{ id: 'core', label: 'Core', parent: '', about: '', fileCount: 1, files: [['core/a.py', 1, 0]], last: { subject: '', at: 1 } }],
});

/** A server whose answers come when the test says so. */
function server() {
  const asked: Array<{ project: string; answer: (g: RepoGraphPayload | null) => Promise<void>; fail: () => Promise<void> }> = [];
  const read = (project: string) =>
    new Promise<RepoGraphPayload | null>((resolve, reject) => {
      const settle = () => new Promise<void>((r) => setTimeout(r, 0));
      asked.push({ project, answer: (g) => (resolve(g), settle()), fail: () => (reject(new Error('down')), settle()) });
    });
  return { asked, read };
}

test('one read at a time for a project, however often it is asked for, and the first answer is shown', async () => {
  const { asked, read } = server();
  const source = createRepoGraphSource(read);
  const seen: string[] = [];
  source.watch('app', () => seen.push(source.state('app').graph?.about ?? '-'));
  for (let i = 0; i < 6; i++) source.refresh('app');
  assert.equal(asked.length, 1);
  await asked[0].answer(graph('first'));
  assert.deepEqual(seen, ['first']);
  // Files may have changed after the first read began: one more read, not five
  assert.equal(asked.length, 2);
  await asked[1].answer(graph('second'));
  assert.equal(asked.length, 2);
  assert.equal(source.state('app').graph?.about, 'second');
});

test('an answer is kept even when nobody looks at the project any more', async () => {
  const { asked, read } = server();
  const source = createRepoGraphSource(read);
  const stop = source.watch('app', () => assert.fail('nobody is there'));
  source.refresh('app');
  stop();
  await asked[0].answer(graph('kept'));
  assert.equal(source.state('app').graph?.about, 'kept');
});

test('projects do not wait for each other', () => {
  const { asked, read } = server();
  const source = createRepoGraphSource(read);
  source.refresh('a');
  source.refresh('b');
  assert.deepEqual(asked.map((a) => a.project), ['a', 'b']);
});

test('a read that fails says so, keeps the last map, and can be tried again', async () => {
  const { asked, read } = server();
  const source = createRepoGraphSource(read);
  source.refresh('app');
  await asked[0].fail();
  assert.deepEqual(source.state('app'), { graph: null, failed: true });
  source.refresh('app');
  await asked[1].answer(graph('good'));
  assert.equal(source.state('app').failed, false);
  source.refresh('app');
  await asked[2].answer(null); // the server answered with an error
  assert.equal(source.state('app').failed, true);
  assert.equal(source.state('app').graph?.about, 'good');
});

test('a real project is never drawn from made-up data', () => {
  const sample = () => graph('made up');
  assert.equal(shownGraph({ graph: null, failed: true }, true, sample), null);
  assert.equal(shownGraph({ graph: null, failed: false }, true, sample), null);
  assert.equal(shownGraph({ graph: { available: false }, failed: false }, true, sample), null);
  assert.equal(shownGraph({ graph: graph('real'), failed: true }, true, sample)?.about, 'real');
  assert.equal(shownGraph({ graph: null, failed: false }, false, sample)?.about, 'made up');
});
