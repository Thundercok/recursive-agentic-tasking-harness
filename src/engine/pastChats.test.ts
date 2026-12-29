import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { CapabilityNode } from './capabilityGraph';
import { emptyCounts, type LineData, type LineJob } from './line';
import { computeUnifiedGraphLayout, PAST_ROW_H, type PastChat } from './unifiedGraph';
import { buildWorkGraphWorkspace, classifyRepoAntiClutter, liesBack, type WorkNode } from './workGraph';
import { SAMPLE_WORK_GRAPH_REPOS } from './workGraphSample';

const job = (id: string, over: Partial<LineJob> = {}): LineJob => ({
  id,
  project: 'app',
  title: `title of ${id}`,
  agent: 'claude',
  step: 'you',
  state: 'finished',
  note: '',
  summary: 'done',
  minutes: 5,
  ...over,
});
const JOBS = [
  job('c-1'),
  job('c-2', { archived: true }),
  job('claude:s1', { archived: true, source: 'claude', files: ['ui/a.py'] }),
  job('antigravity:a1', { archived: true, source: 'antigravity' }),
];

function repo() {
  const lineData: LineData = { available: true, projects: [{ project: 'app', counts: emptyCounts(), jobs: JOBS }] };
  return buildWorkGraphWorkspace({ sampleRepos: [], lineData, liveAvailable: true }).repos.find((r) => r.repoId === 'app')!;
}

const area = (id: string): CapabilityNode => ({ id, label: id, files: [`${id}/a.py`], fileCount: 1, commits: [], chats: [] });
const past = (id: string, file?: string): PastChat => ({
  key: `worknode:app:${id}`,
  node: { ...SAMPLE_WORK_GRAPH_REPOS[0].nodes[0], id, parentIds: [], sharedFile: undefined, files: file ? [{ path: file }] : [] } as WorkNode,
});

describe('past chats of every app', () => {
  it('keeps the app and the files a chat wrote', () => {
    const node = repo().nodes.find((n) => n.id === 'claude:s1')!;
    assert.equal(node.source, 'claude');
    assert.deepEqual(node.files, [{ path: 'ui/a.py' }]);
  });

  it('puts them beside the work of now, not between it', () => {
    const got = classifyRepoAntiClutter({ repo: repo() });
    assert.deepEqual(got.foregroundNodes.map((n) => n.id), ['c-1']);
    assert.deepEqual(got.allShelvedItems.map((i) => i.node?.id).sort(), ['antigravity:a1', 'c-2', 'claude:s1']);
  });

  it('does not show a chat and its archive entry as two', () => {
    const entry = { visibility: 'shelved', work_status: 'open', repo: 'app', title: 't', updated_at: '2026-12-27T00:00:00Z' } as const;
    const got = classifyRepoAntiClutter({
      repo: repo(),
      archiveEntries: [
        { ...entry, source: 'claude', id: '-x-app/s1.jsonl', key: 'claude:-x-app/s1.jsonl' },
        { ...entry, source: 'antigravity', id: 'a1/.system_generated/logs/transcript.jsonl', key: 'antigravity:a1/t' },
        { ...entry, source: 'claude', id: '-x-app/s9.jsonl', key: 'claude:-x-app/s9.jsonl' },
      ],
    });
    assert.deepEqual(got.allShelvedItems.filter((i) => !i.node).map((i) => i.entryId), ['-x-app/s9.jsonl']);
  });

  it('draws each once, in the area it changed, inside its box', () => {
    const chats = [
      ...Array.from({ length: 30 }, (_, i) => past(`ui-${i}`, 'ui/a.py')),
      ...Array.from({ length: 9 }, (_, i) => past(`none-${i}`)),
    ];
    const layout = computeUnifiedGraphLayout({ domains: [area('ui'), area('core')], domainEdges: [], workNodes: [], pastChats: chats });
    assert.equal(new Set(layout.pastRows.map((r) => r.key)).size, 39);
    assert.equal(layout.loosePast?.count, 9);
    const boxOf = (id: string) => (id.startsWith('ui') ? layout.regionById.ui : layout.loosePast!);
    for (const r of layout.pastRows) {
      const b = boxOf(r.node.id);
      assert.ok(r.x >= b.x && r.x + r.width <= b.x + b.width && r.y >= b.y && r.y + PAST_ROW_H <= b.y + b.height, r.node.id);
    }
    const spots = new Set(layout.pastRows.map((r) => `${r.x},${r.y}`));
    assert.equal(spots.size, 39);
    const ui = layout.regionById.ui;
    assert.ok(ui.y + ui.height < layout.loosePast!.y);
    assert.ok(layout.bounds.maxY >= layout.loosePast!.y + layout.loosePast!.height);
  });

  it('shows the chats of a repo that has no areas', () => {
    const layout = computeUnifiedGraphLayout({ domains: [], domainEdges: [], workNodes: [], pastChats: [past('a'), past('b')] });
    assert.equal(layout.pastRows.length, 2);
  });

  it('keeps clear of the cards above them', () => {
    const work = { ...past('now', 'ui/a.py').node };
    const layout = computeUnifiedGraphLayout({ domains: [area('ui')], domainEdges: [], workNodes: [work], pastChats: [past('old', 'ui/a.py')] });
    const card = layout.nodes[0];
    assert.ok(layout.pastRows[0].y >= card.y + card.height);
  });
});

it('a chat of another app that is at work right now does not lie in the background', () => {
  assert.equal(liesBack('claude:s1', 'done'), true);
  assert.equal(liesBack('claude:s1', 'running'), false);
  assert.equal(liesBack(undefined, 'done'), false);
});
