import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { emptyCounts, type LineData, type LineJob } from './line';
import { buildWorkGraphWorkspace, classifyRepoAntiClutter, liesBack } from './workGraph';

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
});

it('a chat of another app that is at work right now does not lie in the background', () => {
  assert.equal(liesBack('claude:s1', 'done'), true);
  assert.equal(liesBack('claude:s1', 'running'), false);
  assert.equal(liesBack(undefined, 'done'), false);
});
