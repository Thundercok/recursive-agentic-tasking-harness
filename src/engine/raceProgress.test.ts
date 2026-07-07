import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildActiveCoreTask,
  formatElapsedSeconds,
  getCorePhaseIndex,
  getCorePhaseLabel,
  getLaneAccent,
} from './raceProgress';

test('buildActiveCoreTask marks 2+ raceAgents as an active multi-agent race', () => {
  const task = buildActiveCoreTask({
    prompt: '  audit auth middleware  ',
    raceAgents: ['agy-claude', 'ollama', 'claude'],
    startedAt: 1000,
  });

  assert.equal(task.isRace, true);
  assert.deepEqual(task.lanes, ['agy-claude', 'ollama', 'claude']);
  assert.equal(task.prompt, 'audit auth middleware');
  assert.equal(task.phase, 'worktree');
  assert.equal(task.startedAt, 1000);
});

test('buildActiveCoreTask defaults to single-lane execution when fewer than 2 race agents', () => {
  const task = buildActiveCoreTask({
    prompt: 'fix build',
    agent: 'ollama',
    startedAt: 2000,
  });

  assert.equal(task.isRace, false);
  assert.deepEqual(task.lanes, ['ollama']);
  assert.equal(task.phase, 'worktree');
});

test('phase helpers and elapsed formatter stay deterministic', () => {
  assert.equal(getCorePhaseIndex('worktree'), 0);
  assert.equal(getCorePhaseIndex('running'), 1);
  assert.equal(getCorePhaseIndex('verifying'), 2);
  assert.equal(getCorePhaseLabel('running', true), 'racing lanes');
  assert.equal(getCorePhaseLabel('verifying', true), 'verifying claims');
  assert.equal(formatElapsedSeconds(1000, 2350), '1.4s');
  assert.equal(formatElapsedSeconds(5000, 4000), '0.0s');
});

test('getLaneAccent cycles safely across storybook palette accents', () => {
  assert.equal(getLaneAccent(0).id, 'lavender');
  assert.equal(getLaneAccent(1).id, 'sage');
  assert.equal(getLaneAccent(2).id, 'marigold');
  assert.equal(getLaneAccent(3).id, 'blush');
  assert.equal(getLaneAccent(4).id, 'lavender');
});
