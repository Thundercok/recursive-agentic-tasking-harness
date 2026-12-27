import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SAMPLE_LINE_DATA,
  buildHarnessDiagnosis,
  buildRepoRailItems,
  buildStepSignals,
  countLiveByStep,
  describeStep,
  emptyCounts,
  extractWaitsFor,
  filterProjects,
  formatMinutes,
  groupJobsByRepo,
  isLimitHot,
  isNoProofHot,
  normalizeCounts,
  orderJobs,
  pickInitialJobId,
  selectScopedView,
  sumCounts,
  summarizeScopeSubtitle,
  type LineJob,
  type LineProject,
} from './line';

function makeJob(overrides: Partial<LineJob> & { id: string }): LineJob {
  return {
    project: 'rat',
    title: overrides.id,
    agent: 'claude',
    step: 'do',
    state: 'running',
    note: 'now',
    summary: 'Working on task.',
    minutes: 2,
    ...overrides,
  };
}

test('sumCounts adds all projects cleanly and handles missing/empty counts', () => {
  const total = sumCounts(SAMPLE_LINE_DATA.projects);
  assert.deepEqual(total, {
    turns: 22,
    limit: 11,
    stopped: 4,
    toRules: 15,
    toCheck: 16,
    red: 1,
    toProve: 6,
    noProof: 9,
    proven: 6,
  });

  assert.deepEqual(sumCounts([]), emptyCounts());
  assert.deepEqual(normalizeCounts({ turns: -5, red: Number.NaN, proven: 3.8 }), {
    ...emptyCounts(),
    proven: 3,
  });
});

test('filterProjects and selectScopedView filter counts and jobs by repo', () => {
  assert.equal(filterProjects(SAMPLE_LINE_DATA.projects, null).length, 6);
  assert.equal(filterProjects(SAMPLE_LINE_DATA.projects, 'agent-p').length, 1);

  const scoped = selectScopedView(SAMPLE_LINE_DATA.projects, 'agent-p');
  assert.equal(scoped.counts.turns, 7);
  assert.equal(scoped.counts.red, 1);
  assert.equal(scoped.counts.proven, 6);
  assert.deepEqual(
    scoped.jobs.map((j) => j.id),
    ['sample-4']
  );
});

test('orderJobs puts needs_you longest-waiting first at You, keeps queued under its blocker, and caps finished to 3', () => {
  const jobs: LineJob[] = [
    makeJob({ id: 'fin-1', step: 'you', state: 'finished', minutes: 10 }),
    makeJob({ id: 'fin-2', step: 'you', state: 'finished', minutes: 2 }),
    makeJob({ id: 'fin-3', step: 'you', state: 'finished', minutes: 25 }),
    makeJob({ id: 'fin-4', step: 'you', state: 'finished', minutes: 5 }),
    makeJob({ id: 'ask-short', step: 'you', state: 'needs_you', minutes: 3, question: 'Short?' }),
    makeJob({ id: 'ask-long', step: 'you', state: 'needs_you', minutes: 19, question: 'Long?' }),
    makeJob({ id: 'do-q', title: 'Write docs', step: 'do', state: 'queued', note: 'waits for Build core', minutes: 4 }),
    makeJob({ id: 'do-r', title: 'Build core', step: 'do', state: 'running', minutes: 1 }),
    makeJob({ id: 'chk', step: 'check', state: 'running', minutes: 2 }),
  ];

  const ordered = orderJobs(jobs);
  const atYou = ordered.filter((j) => j.step === 'you');
  assert.deepEqual(
    atYou.map((j) => j.id),
    ['ask-long', 'ask-short', 'fin-2', 'fin-4', 'fin-1']
  );

  const atDo = ordered.filter((j) => j.step === 'do');
  assert.deepEqual(
    atDo.map((j) => j.id),
    ['do-r', 'do-q']
  );
  assert.equal(extractWaitsFor(jobs[6]), 'Build core');
  assert.equal(extractWaitsFor(jobs[7]), null);
  assert.equal(ordered[0].id, 'ask-long');
  assert.equal(pickInitialJobId(ordered), 'ask-long');
});

test('groupJobsByRepo groups parallel tasks by repo and collapses all-finished repos at the bottom', () => {
  const grouped = groupJobsByRepo(SAMPLE_LINE_DATA.projects, { kind: 'everything' });
  assert.deepEqual(
    grouped.activeGroups.map((g) => g.project),
    ['beauty', 'discrete-messenger', 'rat', 'agent-p', 'tool-lm']
  );
  assert.deepEqual(
    grouped.quietGroups.map((g) => ({ project: g.project, summary: g.finishedSummary })),
    [{ project: 'tempotec', summary: '1 proven' }]
  );

  // Inside rat, queued job is ordered directly beneath the job it waits for
  const ratGroup = grouped.activeGroups.find((g) => g.project === 'rat')!;
  assert.deepEqual(
    ratGroup.jobs.map((j) => j.id),
    ['sample-7', 'sample-1', 'sample-2']
  );

  // Waiting scope shows only repos with needs_you jobs
  const waiting = groupJobsByRepo(SAMPLE_LINE_DATA.projects, { kind: 'waiting' });
  assert.deepEqual(
    waiting.activeGroups.map((g) => g.project),
    ['beauty', 'discrete-messenger']
  );
  assert.equal(waiting.quietGroups.length, 0);

  // Selecting tempotec directly expands it instead of collapsing
  const tempotecOnly = groupJobsByRepo(SAMPLE_LINE_DATA.projects, { kind: 'repo', project: 'tempotec' });
  assert.equal(tempotecOnly.activeGroups.length, 1);
  assert.equal(tempotecOnly.quietGroups.length, 0);
});

test('buildRepoRailItems, countLiveByStep, and summarizeScopeSubtitle reflect live work accurately', () => {
  const rail = buildRepoRailItems(SAMPLE_LINE_DATA.projects);
  const beauty = rail.find((r) => r.project === 'beauty')!;
  const rat = rail.find((r) => r.project === 'rat')!;
  const tempotec = rail.find((r) => r.project === 'tempotec')!;
  assert.equal(beauty.waitingCount, 1);
  assert.equal(rat.activeCount, 3);
  assert.equal(tempotec.allFinished, true);

  const all = selectScopedView(SAMPLE_LINE_DATA.projects, null);
  const live = countLiveByStep(all.jobs);
  assert.equal(live.do.live, 2);
  assert.equal(live.rules.live, 0);
  assert.equal(live.check.live, 2);
  assert.equal(live.prove.live, 2);
  assert.equal(live.you.needsYou, 2);

  assert.equal(
    summarizeScopeSubtitle(SAMPLE_LINE_DATA.projects, { kind: 'everything' }),
    '2 waiting on you · 5 running · 1 queued across 5 repositories'
  );
  assert.equal(
    summarizeScopeSubtitle(SAMPLE_LINE_DATA.projects, { kind: 'waiting' }),
    '2 jobs need your answer across 2 repositories'
  );
});

test('pickInitialJobId returns null when no job waits for the person', () => {
  const jobs: LineJob[] = [
    makeJob({ id: 'r1', step: 'do', state: 'running', minutes: 5 }),
    makeJob({ id: 'f1', step: 'you', state: 'finished', minutes: 12 }),
  ];
  assert.equal(pickInitialJobId(jobs), null);
  assert.equal(pickInitialJobId([]), null);
});

test('describeStep and buildHarnessDiagnosis handle zero turns and real bottleneck counts clearly', () => {
  const zero = emptyCounts();
  assert.equal(describeStep('do', zero, []).headline, 'No turns recorded yet.');
  assert.equal(describeStep('rules', zero, []).headline, 'No turns recorded yet.');
  assert.equal(describeStep('check', zero, []).headline, 'No turns recorded yet.');
  assert.equal(describeStep('prove', zero, []).headline, 'No turns recorded yet.');
  assert.equal(describeStep('you', zero, []).headline, 'Nothing waiting for you right now.');

  const all = selectScopedView(SAMPLE_LINE_DATA.projects, null);
  assert.equal(isLimitHot(all.counts), true);
  assert.equal(isNoProofHot(all.counts), true);

  assert.equal(
    buildHarnessDiagnosis(all.counts, all.jobsByStep),
    '11 of 22 turns hit the token limit at Do, and 4 stopped · 9 passed without proof · 1 red check.'
  );
  assert.equal(
    buildHarnessDiagnosis(all.counts, all.jobsByStep, 'do'),
    '11 of 22 turns hit the limit here, and 4 stopped for good.'
  );

  const checkDesc = describeStep('check', all.counts, all.jobsByStep.check);
  assert.equal(checkDesc.headline, '15 green, 1 sent back to Do after a red check.');
  assert.equal(checkDesc.tone, 'danger');

  const proveDesc = describeStep('prove', all.counts, all.jobsByStep.prove);
  assert.equal(proveDesc.headline, '6 proven; 9 ended green without a proof test.');
  assert.equal(proveDesc.tone, 'warning');

  const youDesc = describeStep('you', all.counts, all.jobsByStep.you);
  assert.equal(youDesc.headline, '2 jobs are waiting for your answer.');
  assert.equal(youDesc.tone, 'warning');
});

test('buildStepSignals surfaces bottlenecks for each step and handles empty projects', () => {
  const emptyProject: LineProject = { project: 'empty', counts: emptyCounts(), jobs: [] };
  const emptyScoped = selectScopedView([emptyProject], null);
  const emptySignals = buildStepSignals(emptyScoped.counts, emptyScoped.jobsByStep);
  assert.equal(emptySignals.length, 5);
  assert.equal(emptySignals[0].metric, 'no turns');
  assert.equal(emptySignals[4].metric, 'clear');

  const all = selectScopedView(SAMPLE_LINE_DATA.projects, null);
  const signals = buildStepSignals(all.counts, all.jobsByStep);
  assert.equal(signals[0].tone, 'warning'); // Do: 11 limit · 4 stopped
  assert.equal(signals[2].tone, 'danger');  // Check: 1 red
  assert.equal(signals[3].tone, 'warning'); // Prove: 9 skipped
  assert.equal(signals[4].tone, 'accent');  // You: 2 waiting
});

test('formatMinutes formats ages concisely without negative values', () => {
  assert.equal(formatMinutes(-3), 'now');
  assert.equal(formatMinutes(0), 'now');
  assert.equal(formatMinutes(6), '6 min');
  assert.equal(formatMinutes(90), '1 hr');
  assert.equal(formatMinutes(60 * 30), '1 d');
});
