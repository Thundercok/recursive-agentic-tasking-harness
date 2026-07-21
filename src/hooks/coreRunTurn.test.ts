import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCoreRunPrompt, coreRunPromptProblem, describeRunFailure } from './turnExecutionHelpers.ts';
import type { MessageAttachment } from '../engine/workspaceStore.ts';

const doc: MessageAttachment = {
  id: 'a1',
  kind: 'document',
  name: 'parser.py',
  mimeType: 'text/x-python',
  sizeBytes: 20,
  textExcerpt: 'def parse(x):\n    return x',
};
const img: MessageAttachment = { id: 'a2', kind: 'image', name: 'shot.png', mimeType: 'image/png', sizeBytes: 9, base64Data: 'AAAA' };

test('a pinned-lane or race run carries the attached file text, as a chat turn does', () => {
  const prompt = buildCoreRunPrompt('why does parse fail?', [doc]);
  assert.ok(prompt.startsWith('why does parse fail?'));
  assert.ok(prompt.includes('File: parser.py\ndef parse(x):'));
  assert.equal(buildCoreRunPrompt('hello', []), 'hello');
  assert.ok(buildCoreRunPrompt('', [doc]).includes('File: parser.py'));
});

test('files with no prompt on a pinned lane are checked before the draft is cleared, with a sentence that fits', () => {
  // Images alone on a pinned lane go to chat; a document alone is enough of a prompt.
  assert.equal(coreRunPromptProblem({ rawInput: '', attachments: [img], raceMode: false, pinnedLane: 'claude' }), null);
  assert.equal(coreRunPromptProblem({ rawInput: '', attachments: [doc], raceMode: false, pinnedLane: 'claude' }), null);
  assert.equal(coreRunPromptProblem({ rawInput: 'fix it', attachments: [], raceMode: true, pinnedLane: 'auto' }), null);
  assert.equal(coreRunPromptProblem({ rawInput: '', attachments: [img], raceMode: false, pinnedLane: 'auto' }), null);
  const race = coreRunPromptProblem({ rawInput: '', attachments: [img], raceMode: true, pinnedLane: 'auto' });
  assert.ok(race && !race.includes('/race'), race ?? '');
  const raw = coreRunPromptProblem({ rawInput: '/raw', attachments: [img], raceMode: true, pinnedLane: 'auto' });
  assert.ok(raw);
});

test('a run that cannot reach the server says so in a sentence, and Stop is not an error', () => {
  assert.deepEqual(describeRunFailure(new TypeError('Failed to fetch')), {
    aborted: false,
    reason: 'Could not reach the Web Desk server. Check that it is still running, then send again.',
  });
  const abort = new DOMException('The user aborted a request.', 'AbortError');
  assert.equal(describeRunFailure(abort).aborted, true);
  assert.equal(describeRunFailure(new Error('rat exploded')).reason, 'rat exploded');
});
