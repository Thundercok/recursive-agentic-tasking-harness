import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ACTIVE_HISTORY_MESSAGE_WINDOW,
  computeWorkspaceContextHealth,
  estimateTextTokens,
  formatTokenCount,
} from './contextHealth';
import type { ConversationMessage } from './workspaceStore';

function makeMsg(id: string, role: 'user' | 'assistant', content: string): ConversationMessage {
  return {
    id,
    role,
    content,
    createdAt: '2026-12-04T00:00:00.000Z',
  };
}

describe('contextHealth', () => {
  it('returns fresh state when conversation has no messages or attachments', () => {
    const snap = computeWorkspaceContextHealth({ messages: [] });
    assert.equal(snap.level, 'fresh');
    assert.equal(snap.estimatedTokens, 0);
    assert.equal(snap.usagePct, 0);
    assert.equal(snap.messageCount, 0);
    assert.equal(snap.turnCount, 0);
    assert.equal(snap.trimmedMessages, 0);
  });

  it('estimates tokens and tracks active history window depth cleanly', () => {
    const messages = [
      makeMsg('u1', 'user', 'Check the workspace index and architecture boundaries.'),
      makeMsg('a1', 'assistant', 'Indexed 2 local documents with 12 searchable pages.'),
      makeMsg('u2', 'user', 'Summarize the verification pipeline.'),
      makeMsg('a2', 'assistant', 'Deterministic verifier separates exit code from claim support.'),
    ];
    const snap = computeWorkspaceContextHealth({ messages, windowLimitTokens: 4000 });
    assert.equal(snap.level, 'healthy');
    assert.equal(snap.turnCount, 2);
    assert.equal(snap.messageCount, 4);
    assert.equal(snap.activeWindowMessages, 4);
    assert.equal(snap.trimmedMessages, 0);
    assert.equal(snap.historyDepthPct, 40);
    assert.ok(snap.estimatedTokens > 20);
  });

  it('flags warming and heavy levels as session depth exceeds the 10-message rolling window or token budget grows', () => {
    const longMessages: ConversationMessage[] = [];
    for (let i = 0; i < 12; i += 1) {
      longMessages.push(makeMsg(`m${i}`, i % 2 === 0 ? 'user' : 'assistant', 'hello world '.repeat(40)));
    }
    const warming = computeWorkspaceContextHealth({ messages: longMessages });
    assert.equal(warming.level, 'warming');
    assert.equal(warming.activeWindowMessages, ACTIVE_HISTORY_MESSAGE_WINDOW);
    assert.equal(warming.trimmedMessages, 2);

    const heavy = computeWorkspaceContextHealth({
      messages: [makeMsg('big', 'assistant', 'a'.repeat(100_000))],
      windowLimitTokens: 32_000,
    });
    assert.equal(heavy.level, 'heavy');
    assert.ok(heavy.usagePct >= 75);
  });

  it('formats token counts and estimates image attachments cleanly', () => {
    assert.equal(estimateTextTokens(''), 0);
    assert.equal(formatTokenCount(0), '0');
    assert.equal(formatTokenCount(850), '850');
    assert.equal(formatTokenCount(1460), '1.5k');
    assert.equal(formatTokenCount(1_250_000), '1.3M');

    const withImage = computeWorkspaceContextHealth({
      messages: [],
      attachments: [
        {
          id: 'att1',
          name: 'shot.png',
          kind: 'image',
          mimeType: 'image/png',
          sizeBytes: 1024,
        },
      ],
    });
    assert.equal(withImage.estimatedTokens, 280);
    assert.equal(withImage.level, 'healthy');
  });
});
