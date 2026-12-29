import assert from 'node:assert/strict';
import test from 'node:test';
import type { CapabilityNode } from './capabilityGraph';
import { FIRST_TASKS, areasWithWork } from './firstTask';
import { WHOLE_PROJECT, assignWorkNodesToDomains } from './unifiedGraph';
import type { WorkNode } from './workGraph';

const area = (id: string, files: string[]): CapabilityNode => ({ id, label: id, files, chats: [] }) as unknown as CapabilityNode;
const step = (id: string, files: string[]): WorkNode =>
  ({ id, title: id, parentIds: [], files: files.map((path) => ({ path })) }) as unknown as WorkNode;
const AREAS = [area('ui', ['app/view.py']), area('core', ['app/engine.py']), area('docs', ['docs/guide.md'])];

test('a project nobody has worked in shows no areas', () => {
  assert.deepEqual(areasWithWork(AREAS, [], []), []);
});

test('an area is drawn once a step has changed a file in it', () => {
  assert.deepEqual(areasWithWork(AREAS, [step('a', ['app/engine.py'])], []).map((d) => d.id), ['core']);
});

test('a past chat counts too, and one that changed no file opens no area', () => {
  const past = [step('p', ['docs/guide.md']), step('talk', [])];
  assert.deepEqual(areasWithWork(AREAS, [], past).map((d) => d.id), ['docs']);
});

test('steps that changed no file are not said to be about some area', () => {
  assert.deepEqual(areasWithWork(AREAS, [step('talk', [])], []), []);
});

test('a step that is in none of the areas stands in one for the whole project, not in a guessed one', () => {
  const steps = [step('talk', []), step('top', ['README.md']), step('a', ['docs/guide.md'])];
  const areas = areasWithWork(AREAS, steps, []);
  assert.deepEqual(areas.map((d) => d.id), ['docs', WHOLE_PROJECT]);
  assert.deepEqual(assignWorkNodesToDomains(steps, areas), { talk: WHOLE_PROJECT, top: WHOLE_PROJECT, a: 'docs' });
});

test('the first suggested task only reads, so trying it can break nothing', () => {
  assert.equal(FIRST_TASKS[0].mode, 'ask');
  for (const t of FIRST_TASKS) assert.ok(t.label && t.note && t.prompt.length > 20);
});
