import assert from 'node:assert/strict';
import test from 'node:test';
import { buildWorkGraphWorkspace } from './workGraph';
import { SAMPLE_WORK_GRAPH_REPOS } from './workGraphSample';
import { emptyCounts, type LineData } from './line';
import type { WorkspaceConversation } from './workspaceStore';

function conversation(id: string, title: string): WorkspaceConversation {
  return {
    id,
    projectId: 'p',
    title,
    archived: false,
    createdAt: '2026-12-27T00:00:00.000Z',
    updatedAt: '2026-12-27T00:00:00.000Z',
    messages: [{ id: `${id}-m1`, role: 'user', content: `asked in ${title}` }] as WorkspaceConversation['messages'],
  };
}

function lineWithJob(title: string): LineData {
  return {
    available: true,
    projects: [
      {
        project: 'rat',
        counts: { ...emptyCounts(), turns: 1 },
        jobs: [
          { id: 'j1', project: 'rat', title, agent: 'claude', step: 'do', state: 'running', note: '', summary: '', minutes: 1 },
        ],
      },
    ],
  } as LineData;
}

// A job's conversation was found by `conversation title includes job title`; every title includes "".
test('a line job with an empty title is not linked to the first conversation', () => {
  const ws = buildWorkGraphWorkspace({
    sampleRepos: SAMPLE_WORK_GRAPH_REPOS,
    lineData: lineWithJob(''),
    conversations: [conversation('c-unrelated', 'Plan the holiday trip')],
    liveAvailable: true,
  });
  const node = ws.repos[0].nodes[0];
  assert.equal(node.conversationId, undefined);
});

test('a line job is still linked to the conversation whose title names it', () => {
  const ws = buildWorkGraphWorkspace({
    sampleRepos: SAMPLE_WORK_GRAPH_REPOS,
    lineData: lineWithJob('Fix retry loop'),
    conversations: [conversation('c-other', 'Plan the holiday trip'), conversation('c-fix', 'Fix retry loop in tree runs')],
    liveAvailable: true,
  });
  assert.equal(ws.repos[0].nodes[0].conversationId, 'c-fix');
});
