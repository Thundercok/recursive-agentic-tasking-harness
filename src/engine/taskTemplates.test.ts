import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildContextualFollowUps,
  createCustomTaskTemplate,
  DEFAULT_TASK_TEMPLATES,
  mergeTaskTemplates,
  readCustomTaskTemplates,
  writeCustomTaskTemplates,
} from './taskTemplates';
import type { WorkspaceConversation } from './workspaceStore';

function makeConv(overrides: Partial<WorkspaceConversation> = {}): WorkspaceConversation {
  return {
    id: 'c1',
    projectId: 'p1',
    title: 'Fix test',
    createdAt: '2026-12-26T00:00:00Z',
    updatedAt: '2026-12-26T00:00:00Z',
    archived: false,
    messages: [],
    ...overrides,
  };
}

test('custom task templates validate, persist, and merge ahead of built-ins', () => {
  const store = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
  };

  assert.equal(createCustomTaskTemplate({ label: '   ', mode: 'ask', prompt: 'hello' }), null);
  assert.equal(createCustomTaskTemplate({ label: 'Check', mode: 'ask', prompt: '   ' }), null);

  const created = createCustomTaskTemplate({
    label: 'Audit auth routes',
    subtitle: 'Scan Express middleware',
    mode: 'ask',
    prompt: 'Audit all Express auth routes for missing validation.',
  });
  assert.ok(created);
  assert.equal(created.custom, true);

  writeCustomTaskTemplates([created, ...DEFAULT_TASK_TEMPLATES], mockStorage);
  const loaded = readCustomTaskTemplates(mockStorage);
  assert.equal(loaded.length, 1);
  assert.equal(loaded[0].label, 'Audit auth routes');

  const merged = mergeTaskTemplates(loaded);
  assert.equal(merged[0].id, created.id);
  assert.equal(merged.length, 1 + DEFAULT_TASK_TEMPLATES.length);
});

test('buildContextualFollowUps adapts to failed runs, edited diffs, and plain Q&A', () => {
  const failedConv = makeConv({
    messages: [
      { id: 'u1', role: 'user', content: 'Run tests', createdAt: '2026-12-26T00:00:00Z' },
      { id: 'a1', role: 'assistant', content: 'Failed', error: 'AssertionError', createdAt: '2026-12-26T00:00:01Z' },
    ],
  });
  const failedActions = buildContextualFollowUps(failedConv);
  assert.ok(failedActions.some((a) => a.id === 'followup-fix-error'));
  assert.ok(failedActions.some((a) => a.id === 'followup-explain-error'));

  const diffConv = makeConv({
    messages: [
      { id: 'u1', role: 'user', content: 'Fix bug', createdAt: '2026-12-26T00:00:00Z' },
      {
        id: 'a1',
        role: 'assistant',
        content: 'Updated file.',
        createdAt: '2026-12-26T00:00:01Z',
        coreRun: {
          ok: true,
          available: true,
          mode: 'single',
          winner: {
            task_id: 't1',
            agent: 'claude',
            version: 'sonnet',
            exit_code: 0,
            seconds: 2,
            tokens: 500,
            verdict: 'verified',
            diff: 'diff --git a/x.ts b/x.ts\n+1',
            response: 'Updated file.',
            unsupported_claims: [],
            is_winner: true,
          },
        },
      },
    ],
  });
  const diffActions = buildContextualFollowUps(diffConv);
  assert.ok(diffActions.some((a) => a.id === 'followup-review-diff'));
  assert.ok(diffActions.some((a) => a.id === 'followup-tighten'));

  const qaConv = makeConv({
    messages: [
      { id: 'u1', role: 'user', content: 'Explain auth', createdAt: '2026-12-26T00:00:00Z' },
      { id: 'a1', role: 'assistant', content: 'Auth uses bearer tokens.', createdAt: '2026-12-26T00:00:01Z' },
    ],
  });
  const qaActions = buildContextualFollowUps(qaConv);
  assert.ok(qaActions.some((a) => a.id === 'followup-apply-fix'));
});
