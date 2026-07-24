import assert from 'node:assert/strict';
import test from 'node:test';
import {
  METRO_STEP_X,
  METRO_TRACK_START_X,
  computeMetroLayout,
  computeScrollLeftForStation,
  countStuckPeers,
  estimateStationLabelBoxes,
  formatStationSubLabel,
  formatTaskLegs,
  resolveInitialSelectedTaskId,
  stationRadius,
  wrapStationLabel,
  type Line,
  type Task,
} from './metroLayout';

const PROTOTYPE_LINES: Line[] = [
  { id: 'tokens', name: 'Tokens', color: '#D85A30' },
  { id: 'screen', name: 'Screen', color: '#1D9E75' },
  { id: 'core', name: 'Core', color: '#7F77DD' },
];

const PROTOTYPE_TASKS: Task[] = [
  {
    id: 't1',
    line: 'tokens',
    name: 'Cheaper default',
    date: '2026-01-05',
    turns: 18,
    status: 'done',
    settled: 'The small model runs unless another is picked.',
    next: '',
    legs: [{ agent: 'claude', effort: 'low' }],
  },
  {
    id: 't2',
    line: 'tokens',
    name: 'Quota in percent',
    date: '2026-01-08',
    turns: 42,
    status: 'done',
    settled: 'Usage is shown as a share of the weekly quota.',
    next: '',
    legs: [
      { agent: 'agy', effort: 'high' },
      { agent: 'claude', effort: 'medium' },
    ],
  },
  {
    id: 't8',
    line: 'core',
    name: 'Safe exit',
    date: '2026-01-13',
    turns: 60,
    status: 'stuck',
    stuck_on: 'install test',
    settled: 'Leaving saves every open chat.',
    next: 'Find why the install test fails.',
    legs: [
      { agent: 'agy', effort: 'high' },
      { agent: 'claude', effort: 'low' },
    ],
  },
  {
    id: 't9',
    line: 'core',
    name: 'Install test',
    date: '2026-01-14',
    turns: 140,
    status: 'stuck',
    stuck_on: 'install test',
    settled: 'The failure was there before the last change.',
    next: 'Read the full output of the failing step.',
    legs: [
      { agent: 'claude', effort: 'low' },
      { agent: 'agy', effort: 'high' },
    ],
  },
];

test('wrapStationLabel keeps short names on one line and splits longer names cleanly', () => {
  assert.deepEqual(wrapStationLabel('Auto mode'), ['Auto mode']);
  assert.deepEqual(wrapStationLabel('Cheaper default'), ['Cheaper', 'default']);
  assert.deepEqual(wrapStationLabel('Quota in percent'), ['Quota in', 'percent']);
  assert.deepEqual(wrapStationLabel('Check runs alone'), ['Check', 'runs alone']);

  const unspaced = wrapStationLabel('SuperLongUnspacedTaskName');
  assert.equal(unspaced.length, 2);
  assert.ok(unspaced.every((line) => line.length <= 14));
});

test('stationRadius scales with turns and caps at 22px', () => {
  assert.equal(stationRadius(0), 7);
  assert.equal(stationRadius(9), 10);
  assert.equal(stationRadius(140), 19);
  assert.equal(stationRadius(400), 22);
  assert.equal(stationRadius(10_000), 22);
});

test('formatStationSubLabel shows stuck, open, or MM-DD for done tasks', () => {
  assert.equal(formatStationSubLabel({ status: 'stuck', date: '2026-01-14' }), 'stuck');
  assert.equal(formatStationSubLabel({ status: 'open', date: '2026-01-09' }), 'open');
  assert.equal(formatStationSubLabel({ status: 'done', date: '2026-01-05' }), '01-05');
});

test('formatTaskLegs and countStuckPeers match brief formatting', () => {
  assert.equal(
    formatTaskLegs([
      { agent: 'claude', effort: 'low' },
      { agent: 'agy', effort: 'high' },
    ]),
    'claude low  →  agy high'
  );
  assert.equal(countStuckPeers(PROTOTYPE_TASKS, PROTOTYPE_TASKS[3]), 1);
  assert.equal(countStuckPeers(PROTOTYPE_TASKS, PROTOTYPE_TASKS[0]), 0);
});

test('computeMetroLayout keeps existing station coordinates fixed when a newer task is appended', () => {
  const before = computeMetroLayout(PROTOTYPE_LINES, PROTOTYPE_TASKS);
  const appended: Task = {
    id: 't10',
    line: 'tokens',
    name: 'Cache warmup',
    date: '2026-01-20',
    turns: 15,
    status: 'open',
    settled: 'Warmup hooks are wired.',
    next: 'Measure cold start time.',
    legs: [{ agent: 'claude', effort: 'low' }],
  };
  const after = computeMetroLayout(PROTOTYPE_LINES, [...PROTOTYPE_TASKS, appended]);

  for (const task of PROTOTYPE_TASKS) {
    assert.equal(after.stationsById[task.id].x, before.stationsById[task.id].x);
    assert.equal(after.stationsById[task.id].y, before.stationsById[task.id].y);
  }
  assert.equal(after.stationsById.t10.x, METRO_TRACK_START_X + 2 * METRO_STEP_X);
  assert.equal(after.stationsById.t10.y, before.stationsById.t1.y);
});

test('computeMetroLayout handles lines with zero tasks cleanly without backward rails', () => {
  const layout = computeMetroLayout(PROTOTYPE_LINES, PROTOTYPE_TASKS);
  const screenLine = layout.lines.find((l) => l.line.id === 'screen');
  assert.ok(screenLine);
  assert.equal(screenLine.stations.length, 0);
  assert.equal(screenLine.railEndX, null);
});

test('with 5 lines and 40 tasks, no station labels overlap horizontally or vertically', () => {
  const lines: Line[] = [
    { id: 'l1', name: 'Tokens', color: '#D85A30' },
    { id: 'l2', name: 'Screen', color: '#1D9E75' },
    { id: 'l3', name: 'Core', color: '#7F77DD' },
    { id: 'l4', name: 'Tests', color: '#2563EB' },
    { id: 'l5', name: 'Deploy', color: '#B45309' },
  ];
  const tasks: Task[] = [];
  for (let li = 0; li < lines.length; li += 1) {
    for (let ti = 0; ti < 8; ti += 1) {
      const day = String(ti + 1).padStart(2, '0');
      tasks.push({
        id: `task-${li}-${ti}`,
        line: lines[li].id,
        name: `Authentication step ${ti + 1}`,
        date: `2026-01-${day}`,
        turns: 20 + ti * 30,
        status: ti === 7 ? 'stuck' : ti === 6 ? 'open' : 'done',
        settled: 'Completed milestone.',
        next: ti >= 6 ? 'Verify behavior.' : '',
        legs: [{ agent: 'claude', effort: 'medium' }],
      });
    }
  }

  const layout = computeMetroLayout(lines, tasks);
  assert.equal(Object.keys(layout.stationsById).length, 40);

  const boxes = estimateStationLabelBoxes(layout);
  for (let i = 0; i < boxes.length; i += 1) {
    assert.ok(boxes[i].left >= 0, `Label ${boxes[i].id} clips past left edge: ${boxes[i].left}`);
    assert.ok(boxes[i].top >= 0, `Label ${boxes[i].id} clips past top edge: ${boxes[i].top}`);
    for (let j = i + 1; j < boxes.length; j += 1) {
      const a = boxes[i];
      const b = boxes[j];
      const overlapX = a.left < b.right && b.left < a.right;
      const overlapY = a.top < b.bottom && b.top < a.bottom;
      assert.equal(
        overlapX && overlapY,
        false,
        `Labels ${a.id} and ${b.id} overlap: ${JSON.stringify(a)} vs ${JSON.stringify(b)}`
      );
    }
  }
});

test('resolveInitialSelectedTaskId prefers current and falls back to newest task', () => {
  assert.equal(resolveInitialSelectedTaskId([], 't1'), null);
  assert.equal(resolveInitialSelectedTaskId(PROTOTYPE_TASKS, 't2'), 't2');
  assert.equal(resolveInitialSelectedTaskId(PROTOTYPE_TASKS, 'missing'), 't9');
  assert.equal(resolveInitialSelectedTaskId(PROTOTYPE_TASKS, null), 't9');
});

test('computeScrollLeftForStation centers target station and clamps to track bounds', () => {
  assert.equal(computeScrollLeftForStation(80, 300, 1200), 0);
  assert.equal(computeScrollLeftForStation(600, 300, 1200), 450);
  assert.equal(computeScrollLeftForStation(1150, 300, 1200), 900);
  assert.equal(computeScrollLeftForStation(150, 500, 400), 0);
});
