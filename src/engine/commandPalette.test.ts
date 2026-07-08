import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPaletteItems,
  filterPaletteItems,
  scoreFuzzyMatch,
} from './commandPalette';
import { computeDiffStats } from './agentPCoreBridge';
import { createDefaultSnapshot } from './workspaceStore';

test('scoreFuzzyMatch prioritizes exact prefix over substring over ordered subsequence', () => {
  const exact = scoreFuzzyMatch('claude', 'claude');
  const prefix = scoreFuzzyMatch('cla', 'claude-code');
  const sub = scoreFuzzyMatch('claude', 'Lane: agy-claude');
  const seq = scoreFuzzyMatch('ac', 'agy-claude');
  const miss = scoreFuzzyMatch('zzz', 'agy-claude');

  assert.ok(exact > prefix);
  assert.ok(prefix > sub);
  assert.ok(sub > seq);
  assert.ok(seq > 0);
  assert.equal(miss, -1);
});

test('buildPaletteItems and filterPaletteItems respect scopes and live lane quotas', () => {
  const snap = createDefaultSnapshot('2026-12-05T00:00:00Z');
  const items = buildPaletteItems({
    projects: snap.projects,
    activeProjectId: snap.activeProjectId,
    conversations: snap.conversations,
    activeConversationId: snap.activeConversationId,
    pinnedLane: 'auto',
    status: {
      available: true,
      auto_triage: true,
      local_model: 'qwen2.5:7b',
      credits: null,
      route: { agent: 'agy-claude', reason: 'best quota', triaged_local: false },
      runtimes: [
        {
          name: 'agy-claude',
          available: true,
          healthy: true,
          note: 'ready',
          d7_rem: 82,
          h5_rem: 95,
          quota_source: 'exact',
          quota_age_seconds: 12,
        },
      ],
    },
    raceMode: false,
    raceLanes: ['agy-claude', 'ollama'],
    sheetOpen: false,
    theme: 'light',
    docCount: 2,
    noteCount: 3,
  });

  const lanesOnly = filterPaletteItems(items, 'agy-claude', 'lanes');
  assert.ok(lanesOnly.length >= 1);
  assert.equal(lanesOnly[0].id, 'lane-agy-claude');
  assert.match(lanesOnly[0].badge ?? '', /7d 82%/);

  const projectsOnly = filterPaletteItems(items, 'local', 'projects');
  assert.ok(projectsOnly.some((i) => i.id === `proj-${snap.activeProjectId}`));

  const handoffMatch = filterPaletteItems(items, 'handoff', 'all');
  assert.equal(handoffMatch[0].id, 'act-handoff');
});

test('computeDiffStats counts changed files, additions, and deletions accurately', () => {
  const diff = [
    'diff --git a/src/foo.ts b/src/foo.ts',
    '--- a/src/foo.ts',
    '+++ b/src/foo.ts',
    '@@ -1,3 +1,4 @@',
    ' const a = 1;',
    '-const b = 2;',
    '+const b = 3;',
    '+const c = 4;',
    'diff --git a/src/bar.ts b/src/bar.ts',
    '--- a/src/bar.ts',
    '+++ b/src/bar.ts',
    '@@ -1 +1 @@',
    '-old()',
    '+new()',
  ].join('\n');

  const stats = computeDiffStats(diff);
  assert.equal(stats.files, 2);
  assert.equal(stats.additions, 3);
  assert.equal(stats.deletions, 2);
});
