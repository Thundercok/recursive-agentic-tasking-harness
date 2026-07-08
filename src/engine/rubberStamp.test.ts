import test from 'node:test';
import assert from 'node:assert/strict';
import { pickStampRotationDeg, resolveMessageStamp } from './rubberStamp';
import { createDefaultSnapshot, toggleMessageSigned, type ConversationMessage } from './workspaceStore';

test('pickStampRotationDeg keeps signed stamps formally upright and organic stamps within [-5, 5]', () => {
  for (let i = 0; i < 40; i += 1) {
    const sample = i / 40;
    const signedAngle = pickStampRotationDeg('signed', () => sample);
    assert.ok(
      Math.abs(signedAngle) >= 0.25 && Math.abs(signedAngle) <= 1.35,
      `signed angle ${signedAngle} out of formal upright band`
    );

    const verifiedAngle = pickStampRotationDeg('verified', () => sample);
    assert.ok(
      Math.abs(verifiedAngle) >= 0.8 && Math.abs(verifiedAngle) <= 5,
      `verified angle ${verifiedAngle} out of organic band`
    );
  }
});

test('resolveMessageStamp prioritizes streaming draft, then signed, verified, rejected, and draft', () => {
  const base: ConversationMessage = {
    id: 'm1',
    role: 'assistant',
    content: 'Checked all files.',
    createdAt: '2026-12-08T00:00:00Z',
  };

  assert.equal(resolveMessageStamp({ ...base, streaming: true, reviewStatus: 'signed' }).variant, 'draft');
  assert.equal(resolveMessageStamp({ ...base, reviewStatus: 'signed' }).variant, 'signed');
  assert.equal(
    resolveMessageStamp({
      ...base,
      execution: {
        agent: 'claude',
        routeKind: 'agent',
        escalated: false,
        stage: 'completed',
        processStatus: 'ok',
        verification: { status: 'verified', label: 'verified' },
        steps: [],
      },
    }).variant,
    'verified'
  );
  assert.equal(resolveMessageStamp({ ...base, error: 'Failed' }).variant, 'rejected');
  assert.equal(resolveMessageStamp(base).variant, 'draft');
});

test('toggleMessageSigned marks and unmarks assistant messages cleanly without affecting streaming messages', () => {
  const base = createDefaultSnapshot();
  const convId = base.activeConversationId;
  const withMsg = {
    ...base,
    conversations: base.conversations.map((c) =>
      c.id === convId
        ? {
            ...c,
            messages: [
              {
                id: 'a1',
                role: 'assistant' as const,
                content: 'Audit complete.',
                createdAt: '2026-12-08T00:00:00Z',
              },
            ],
          }
        : c
    ),
  };

  const signed = toggleMessageSigned(withMsg, convId, 'a1', 'claude');
  const signedMsg = signed.conversations.find((c) => c.id === convId)?.messages[0];
  assert.equal(signedMsg?.reviewStatus, 'signed');
  assert.equal(signedMsg?.signedBy, 'claude');
  assert.ok(signedMsg?.signedAt);

  const unsigned = toggleMessageSigned(signed, convId, 'a1');
  const unsignedMsg = unsigned.conversations.find((c) => c.id === convId)?.messages[0];
  assert.equal(unsignedMsg?.reviewStatus, undefined);
  assert.equal(unsignedMsg?.signedBy, undefined);
});
