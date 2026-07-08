import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildChatStreamPayload,
  buildCoreRunExecutionTrace,
  computeRouteHint,
  consumeChatSseStream,
} from './turnExecutionHelpers.ts';

test('computeRouteHint classifies slash commands, race mode, external tools, and default mode', () => {
  assert.equal(computeRouteHint('', 'build', false, 2, ['documents', 'notes', 'translate']), null);
  assert.equal(
    computeRouteHint('', 'build', true, 3, ['documents']),
    'rat_core · parallel race (3 lanes)'
  );
  assert.equal(
    computeRouteHint('/architect design modular split', 'build', false, 2, []),
    'rat_core · mode architect'
  );
  assert.equal(computeRouteHint('/trim', 'build', false, 2, []), 'rat_core · /trim (0 quota)');
  assert.equal(computeRouteHint('/handoff', 'build', false, 2, []), 'rat_core · /handoff (0 quota)');
  assert.equal(computeRouteHint('/vitals', 'build', false, 2, []), 'drawer · health & quotas');
  assert.equal(computeRouteHint('/evolve', 'build', false, 2, []), 'drawer · evolve');
  assert.equal(computeRouteHint('/history', 'build', false, 2, []), 'drawer · run history');
  assert.equal(
    computeRouteHint('/race refactor auth', 'build', false, 2, []),
    'rat_core · parallel race (2 lanes)'
  );
  assert.equal(computeRouteHint('/rat status', 'build', false, 2, []), 'local CLI bridge');
  assert.equal(computeRouteHint('/p status', 'build', false, 2, []), 'local CLI bridge');
  assert.equal(
    computeRouteHint('/translate bonjour', 'build', false, 2, ['translate']),
    'external tool · Translate'
  );
  // Disabled external tool falls back to rat_core session mode
  assert.equal(
    computeRouteHint('/translate bonjour', 'plan', false, 2, ['documents']),
    'rat_core · plan'
  );
});

test('buildCoreRunExecutionTrace builds verified winner and failed fallback traces cleanly', () => {
  const verified = buildCoreRunExecutionTrace({
    runRes: {
      ok: true,
      available: true,
      mode: 'race',
      winner: {
        agent: 'claude',
        version: '4.5',
        response: 'Split complete.',
        verdict: 'verified',
        unsupported_claims: [],
        exit_code: 0,
        tokens: 1420,
        seconds: 4.2,
        task_id: 'task_123',
        diff: '+10 -2',
        is_winner: true,
      },
    },
    shouldRunRace: true,
    raceLanes: ['claude', 'gemini'],
    pinnedLane: 'auto',
    sessionMode: 'build',
  });
  assert.equal(verified.answer, 'Split complete.');
  assert.equal(verified.trace.stage, 'completed');
  assert.equal(verified.trace.processStatus, 'ok');
  assert.equal(verified.trace.agent, 'claude');
  assert.equal(verified.trace.verification.status, 'verified');
  assert.equal(verified.trace.tokens, 1420);
  assert.match(verified.trace.routeReason ?? '', /claude vs gemini/);

  const failed = buildCoreRunExecutionTrace({
    runRes: {
      ok: false,
      available: false,
      mode: 'single',
      reason: 'Bridge unavailable.',
    },
    shouldRunRace: false,
    raceLanes: ['claude', 'ollama'],
    pinnedLane: 'ollama',
    sessionMode: 'ask',
  });
  assert.equal(failed.answer, 'Bridge unavailable.');
  assert.equal(failed.trace.stage, 'failed');
  assert.equal(failed.trace.processStatus, 'error');
  assert.equal(failed.trace.exitCode, 1);
  assert.equal(failed.trace.verification.status, 'unverified');
});

test('buildChatStreamPayload caps history to 10 messages, appends doc excerpts, and filters images', () => {
  const previousMessages = Array.from({ length: 14 }, (_, idx) => ({
    id: `m_${idx}`,
    role: (idx % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
    content: `msg-${idx}`,
    createdAt: '2026-01-01T00:00:00Z',
  }));

  const payload = buildChatStreamPayload({
    previousMessages,
    rawInput: 'Summarize attached notes',
    attachments: [
      {
        id: 'doc-1',
        name: 'spec.md',
        kind: 'document',
        mimeType: 'text/markdown',
        sizeBytes: 120,
        textExcerpt: 'Section 1: Overview',
      },
      {
        id: 'img-1',
        name: 'diagram.png',
        kind: 'image',
        mimeType: 'image/png',
        sizeBytes: 4096,
        base64Data: 'iVBORw0KGgo=',
      },
      {
        id: 'img-empty',
        name: 'broken.png',
        kind: 'image',
        mimeType: 'image/png',
        sizeBytes: 0,
      },
    ],
  });

  // Last 10 history entries + 1 current user turn = 11 messages
  assert.equal(payload.messages.length, 11);
  assert.equal(payload.messages[0].content, 'msg-4');
  assert.match(payload.messages[10].content, /Summarize attached notes/);
  assert.match(payload.messages[10].content, /File: spec\.md/);
  assert.deepEqual(payload.images, [{ mimeType: 'image/png', data: 'iVBORw0KGgo=' }]);
});

test('consumeChatSseStream parses split chunks, delta/done/error events, and ignores malformed JSON', async () => {
  const encoder = new TextEncoder();
  const chunks = [
    'event: delta\ndata: {"type":"delta","text":"Hello ","model":"gemini-3-flash"}\n\n',
    'data: not-valid-json\n\n',
    'event: delta\ndata: {"type":"delta","delta":"world!"}\n\n',
    'event: done\ndata: {"type":"done","tokens":88}\n\n',
  ];
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });

  const deltas: string[] = [];
  const errors: string[] = [];
  const result = await consumeChatSseStream(stream, 'fallback-model', {
    onDelta: (acc) => deltas.push(acc),
    onError: (msg) => errors.push(msg),
  });

  assert.equal(result.accumulated, 'Hello world!');
  assert.equal(result.finalModel, 'gemini-3-flash');
  assert.equal(result.finalTokens, 88);
  assert.equal(result.streamError, null);
  assert.deepEqual(deltas, ['Hello ', 'Hello world!']);
  assert.deepEqual(errors, []);

  // Error event stream
  const errStream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(
        encoder.encode('event: error\ndata: {"type":"error","message":"Rate limit reached"}\n\n')
      );
      controller.close();
    },
  });
  const errEvents: string[] = [];
  const errResult = await consumeChatSseStream(errStream, 'default-model', {
    onDelta: () => {},
    onError: (msg) => errEvents.push(msg),
  });
  assert.equal(errResult.streamError, 'Rate limit reached');
  assert.deepEqual(errEvents, ['Rate limit reached']);
});
