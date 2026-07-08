import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  createConversation,
  createDefaultSnapshot,
  createProject,
  deleteConversation,
  deriveConversationTitle,
  renameConversation,
  setConversationArchived,
  switchProject,
} from './workspaceStore';
import { parseMarkdownBlocks, tokenizeCodeLine } from './markdownPreview';

describe('workspaceStore', () => {
  it('creates and switches projects cleanly while preserving per-project conversations', () => {
    const initial = createDefaultSnapshot('2026-12-04T12:00:00.000Z');
    assert.equal(initial.projects.length, 1);
    assert.equal(initial.conversations.length, 1);

    const withSecond = createProject(initial, 'Agent-P Core', 'Multi-agent harness');
    assert.equal(withSecond.projects.length, 2);
    assert.equal(withSecond.activeProjectId, withSecond.projects[0].id);

    const backToFirst = switchProject(withSecond, initial.activeProjectId);
    assert.equal(backToFirst.activeProjectId, initial.activeProjectId);
    assert.equal(backToFirst.activeConversationId, initial.activeConversationId);
  });

  it('renames, archives, restores, and deletes conversations without leaving an empty active thread', () => {
    let snap = createDefaultSnapshot('2026-12-04T12:00:00.000Z');
    const firstId = snap.activeConversationId;
    snap = renameConversation(snap, firstId, 'Refactor verifier pipeline');
    assert.equal(
      snap.conversations.find((c) => c.id === firstId)?.title,
      'Refactor verifier pipeline'
    );

    snap = setConversationArchived(snap, firstId, true);
    assert.equal(snap.conversations.find((c) => c.id === firstId)?.archived, true);
    assert.notEqual(snap.activeConversationId, firstId);

    const extra = createConversation(snap);
    const extraId = extra.activeConversationId;
    const afterDelete = deleteConversation(extra, extraId);
    assert.equal(afterDelete.conversations.some((c) => c.id === extraId), false);
    assert.ok(afterDelete.conversations.some((c) => c.id === afterDelete.activeConversationId));
  });

  it('derives clean titles by stripping routing prefixes', () => {
    assert.equal(deriveConversationTitle('agent: inspect worktree diff'), 'inspect worktree diff');
    assert.equal(deriveConversationTitle('@claude audit server routes'), 'audit server routes');
    assert.equal(deriveConversationTitle('   '), 'Untitled thread');
  });
});

describe('markdownPreview tables and syntax tokenizer', () => {
  it('parses markdown tables alongside fenced code blocks', () => {
    const md = [
      '| Agent | Status |',
      '| --- | --- |',
      '| ollama | ready |',
      '',
      '```ts',
      'const count = 42; // answer',
      '```',
    ].join('\n');
    const blocks = parseMarkdownBlocks(md);
    assert.equal(blocks[0].type, 'table');
    if (blocks[0].type === 'table') {
      assert.equal(blocks[0].headers.length, 2);
      assert.equal(blocks[0].rows.length, 1);
    }
    assert.equal(blocks[1].type, 'code');
  });

  it('tokenizes keywords, numbers, and comments in code lines', () => {
    const tokens = tokenizeCodeLine('const x = 42; // ok', 'ts');
    assert.ok(tokens.some((t) => t.kind === 'keyword' && t.text === 'const'));
    assert.ok(tokens.some((t) => t.kind === 'number' && t.text === '42'));
    assert.ok(tokens.some((t) => t.kind === 'comment' && t.text.includes('ok')));
  });
});
