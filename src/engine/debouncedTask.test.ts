import test from 'node:test';
import assert from 'node:assert/strict';
import { createDebouncedTask } from './debouncedTask.ts';

function fakeTimers() {
  let next = 1;
  const pending = new Map<number, () => void>();
  return {
    setTimeout: (fn: () => void) => {
      const id = next++;
      pending.set(id, fn);
      return id;
    },
    clearTimeout: (id: number) => void pending.delete(id),
    runAll: () => {
      for (const [id, fn] of [...pending]) {
        pending.delete(id);
        fn();
      }
    },
  };
}

test('600 streaming updates cause one browser-storage write, with the last value', () => {
  const timers = fakeTimers();
  const writes: number[] = [];
  const task = createDebouncedTask<number>((v) => writes.push(v), 400, timers);
  for (let i = 1; i <= 600; i += 1) task.schedule(i);
  assert.deepEqual(writes, []);
  timers.runAll();
  assert.deepEqual(writes, [600]);
});

test('flush (page hide) writes the pending value at once and only once', () => {
  const timers = fakeTimers();
  const writes: string[] = [];
  const task = createDebouncedTask<string>((v) => writes.push(v), 400, timers);
  task.schedule('a');
  task.flush();
  timers.runAll();
  task.flush();
  assert.deepEqual(writes, ['a']);
});
