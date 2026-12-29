import assert from 'node:assert/strict';
import test from 'node:test';
import type { CapabilityNode } from './capabilityGraph';
import { FIRST_TASKS, areasWithWork } from './firstTask';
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

test('next to steps that do have an area, one without files still gets a place', () => {
  const ids = areasWithWork(AREAS, [step('talk', []), step('a', ['docs/guide.md'])], []).map((d) => d.id);
  assert.ok(ids.includes('docs') && ids.length === 2);
});

test('the first suggested task only reads, so trying it can break nothing', () => {
  assert.equal(FIRST_TASKS[0].mode, 'ask');
  for (const t of FIRST_TASKS) assert.ok(t.label && t.note && t.prompt.length > 20);
});
