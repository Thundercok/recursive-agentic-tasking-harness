import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  applySubsystemBrief,
  buildFallbackProjectMap,
  matchNodesForSubsystem,
  normalizeProjectMapPayload,
} from './projectMap';
import { SAMPLE_WORK_GRAPH_REPOS } from './workGraphSample';

describe('projectMap engine (0-token)', () => {
  it('builds a deterministic fallback subsystem map from sample Work Graph nodes', () => {
    const ratRepo = SAMPLE_WORK_GRAPH_REPOS.find((r) => r.repoId === 'rat');
    assert.ok(ratRepo, 'expected sample rat repo');

    const map = buildFallbackProjectMap(ratRepo);
    assert.equal(map.available, true);
    assert.equal(map.source, 'fallback');
    assert.equal(map.project, 'rat');
    assert.ok(map.subsystems.length >= 2, 'expected multiple subsystems (rat, tests, etc.)');

    const ratSub = map.subsystems.find((s) => s.id === 'rat');
    assert.ok(ratSub, 'expected rat subsystem');
    assert.equal(ratSub.label, 'RAT Core');
    assert.ok(ratSub.sampleFiles.includes('rat/cli.py'));
    assert.ok(ratSub.chats.length >= 2, 'expected nodes linked to rat subsystem');
  });

  it('normalizes live /api/rat/project-map JSON payloads safely', () => {
    const normalized = normalizeProjectMapPayload({
      available: true,
      project: 'rat',
      path: '/tmp/rat',
      head: 'dcfa8ad',
      dirtyFiles: 2,
      checkCmd: 'pytest',
      totalChats: 11,
      recentCommits: [{ hash: 'dcfa8ad', subject: 'Polish Work Graph', age: '2h ago' }],
      subsystems: [
        {
          id: 'rat',
          label: 'RAT Core',
          description: 'Python CLI & store',
          fileCount: 18,
          sampleFiles: ['rat/cli.py', 'rat/store.py'],
          commits: [{ hash: 'dcfa8ad', subject: 'Fix exit codes', age: '1h ago' }],
          chats: [{ source: 'rat', id: 'c1', title: 'Audit CLI exit codes', updated_at: 100, archive_key: 'k1', status: 'needs_you', archived: false }],
          brief: 'Done: exit codes audited.',
          briefUpdatedAt: '2026-12-28T00:00:00Z',
        },
      ],
      unassignedChats: [],
    });

    assert.ok(normalized);
    assert.equal(normalized.source, 'live');
    assert.equal(normalized.head, 'dcfa8ad');
    assert.equal(normalized.subsystems.length, 1);
    assert.equal(normalized.subsystems[0].brief, 'Done: exit codes audited.');
    assert.equal(normalizeProjectMapPayload({ available: false }), null);
  });

  it('matches Work Graph nodes to subsystems and applies briefs immutably', () => {
    const ratRepo = SAMPLE_WORK_GRAPH_REPOS.find((r) => r.repoId === 'rat')!;
    const map = buildFallbackProjectMap(ratRepo);
    const ratSub = map.subsystems.find((s) => s.id === 'rat')!;

    const matched = matchNodesForSubsystem(ratSub, ratRepo.nodes);
    assert.ok(matched.length >= 2);
    assert.ok(matched.some((n) => n.files.some((f) => f.path === 'rat/cli.py')));

    const updated = applySubsystemBrief(map, 'rat', 'Done: clean.', '2026-12-28T01:00:00Z');
    assert.equal(updated.subsystems.find((s) => s.id === 'rat')?.brief, 'Done: clean.');
    assert.equal(map.subsystems.find((s) => s.id === 'rat')?.brief, null);
  });
});
