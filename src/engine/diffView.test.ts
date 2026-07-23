import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { parseUnifiedDiff } from './diffView';
import { DiffPreview } from '../components/DiffPreview';
import { RunTextView } from '../components/RunTextView';
import type { WorkspaceConversation } from './workspaceStore';

test('parseUnifiedDiff classifies file headers, hunks, additions, deletions, and context', () => {
  const diff = [
    'diff --git a/src/auth.ts b/src/auth.ts',
    'index 1111111..2222222 100644',
    '--- a/src/auth.ts',
    '+++ b/src/auth.ts',
    '@@ -10,3 +10,4 @@ export function retry() {',
    ' const retries = 2;',
    '-const timeout = 1000;',
    '+const timeout = 2500;',
    '+const abortable = true;',
  ].join('\n');

  const parsed = parseUnifiedDiff(diff);
  assert.equal(parsed.files, 1);
  assert.equal(parsed.additions, 2);
  assert.equal(parsed.deletions, 1);
  assert.equal(parsed.lines[0].kind, 'file');
  assert.equal(parsed.lines[4].kind, 'hunk');
  assert.equal(parsed.lines[5].kind, 'context');
  assert.equal(parsed.lines[6].kind, 'del');
  assert.equal(parsed.lines[7].kind, 'add');
  assert.equal(parsed.lines[8].kind, 'add');

  assert.deepEqual(parseUnifiedDiff('   '), {
    files: 0,
    additions: 0,
    deletions: 0,
    lines: [],
  });
});

test('DiffPreview and RunTextView render collapsible diff toggle beside Undo change', () => {
  const diff = [
    'diff --git a/src/auth.ts b/src/auth.ts',
    '--- a/src/auth.ts',
    '+++ b/src/auth.ts',
    '@@ -1,2 +1,2 @@',
    '-oldLine()',
    '+newLine()',
  ].join('\n');

  const previewHtml = renderToStaticMarkup(createElement(DiffPreview, { diff }));
  assert.match(previewHtml, /data-testid="diff-preview"/);
  assert.match(previewHtml, /1 file changed/);
  assert.match(previewHtml, /\+1 -1/);

  const conv: WorkspaceConversation = {
    id: 'c-diff',
    projectId: 'p1',
    title: 'Fix auth',
    archived: false,
    createdAt: '2026-12-25T00:00:00Z',
    updatedAt: '2026-12-25T00:00:00Z',
    messages: [
      { id: 'u1', role: 'user', content: 'fix auth', createdAt: '2026-12-25T00:00:00Z' },
      {
        id: 'a1',
        role: 'assistant',
        content: 'Updated auth.',
        createdAt: '2026-12-25T00:00:02Z',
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
            diff,
            response: 'Updated auth.',
            unsupported_claims: [],
            is_winner: true,
          },
        },
      },
    ],
  };

  const chatHtml = renderToStaticMarkup(
    createElement(RunTextView, {
      conversation: conv,
      onCheckUndo: () => {},
    })
  );
  assert.match(chatHtml, /data-testid="toggle-diff-btn"/);
  assert.match(chatHtml, /View diff \(\+1 -1\)/);
  assert.match(chatHtml, /data-testid="undo-check-btn"/);
});
