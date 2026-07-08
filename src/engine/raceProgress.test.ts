import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyRaceProgressEvent,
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
  assert.equal(task.completedLanes, 0);
  assert.equal(task.totalLanes, 3);
  assert.equal(task.liveFeedback, false);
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

test('applyRaceProgressEvent syncs live agent_p_core lane feedback and advances progressRatio monotonically', () => {
  const initial = buildActiveCoreTask({
    prompt: 'optimize cache',
    raceAgents: ['agy-orch', 'ollama'],
    startedAt: 1000,
  });

  const running = applyRaceProgressEvent(initial, {
    phase: 'running',
    lane: 'agy-orch',
    laneStatus: 'running',
    detail: 'agy-orch: inspecting agent_p_core/engine.py',
    completedLanes: 0,
    totalLanes: 2,
  });

  assert.equal(running.liveFeedback, true);
  assert.equal(running.phase, 'running');
  assert.equal(running.laneStates['agy-orch']?.status, 'running');
  assert.equal(running.phaseDetail, 'agy-orch: inspecting agent_p_core/engine.py');
  assert.ok(running.progressRatio > initial.progressRatio);

  const oneDone = applyRaceProgressEvent(running, {
    phase: 'running',
    lane: 'ollama',
    laneStatus: 'done',
    verdict: 'verified',
    seconds: 1.8,
    detail: 'ollama: verified',
    completedLanes: 1,
    totalLanes: 2,
  });

  assert.equal(oneDone.completedLanes, 1);
  assert.equal(oneDone.laneStates['ollama']?.status, 'done');
  assert.equal(oneDone.laneStates['ollama']?.verdict, 'verified');
  assert.ok(oneDone.progressRatio > running.progressRatio);

  const verifying = applyRaceProgressEvent(oneDone, {
    phase: 'verifying',
    lane: 'agy-orch',
    laneStatus: 'done',
    verdict: 'verified',
    completedLanes: 2,
    totalLanes: 2,
    detail: 'scoring verified candidates',
  });

  assert.equal(verifying.phase, 'verifying');
  assert.equal(verifying.completedLanes, 2);
  assert.equal(verifying.progressRatio, 0.92);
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
