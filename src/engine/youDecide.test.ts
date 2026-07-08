import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatAskComposerPlaceholder,
  formatPlainReply,
  hideAskBlocks,
  parseYouDecide,
} from './youDecide';

test('parses tagged <ask> block with numbered options and trailing * recommendation', () => {
  const reply = [
    'Checked the Colima socket — daemon is stopped.',
    '',
    '<ask>',
    'Restart Colima and retry kit check?',
    '1. Yes, run it *',
    "2. No, I'll do it myself",
    '</ask>',
  ].join('\n');

  const { body, ask } = parseYouDecide(reply);
  assert.equal(body, 'Checked the Colima socket — daemon is stopped.');
  assert.ok(ask);
  assert.equal(ask.tagged, true);
  assert.equal(ask.question, 'Restart Colima and retry kit check?');
  assert.deepEqual(ask.options, ['Yes, run it', "No, I'll do it myself"]);
  assert.equal(ask.recommended, 0);
});

test('supports (recommended), ← recommended, bullet options, and caps at 9 options', () => {
  const reply = [
    'Two branches found.',
    '<ASK>',
    'Which branch should **Agent-P** merge?',
    '- Keep `main`',
    '- Rebase onto release (recommended)',
    '- Cherry-pick only ← recommended',
    '</ASK>',
  ].join('\n');

  const { ask } = parseYouDecide(reply);
  assert.ok(ask);
  assert.equal(ask.question, 'Which branch should Agent-P merge?');
  assert.deepEqual(ask.options, [
    'Keep main',
    'Rebase onto release',
    'Cherry-pick only',
  ]);
  // First recommended marker wins, matching agent_p_core/ask.py
  assert.equal(ask.recommended, 1);

  const manyLines = [
    '<ask>',
    'Pick one?',
    ...Array.from({ length: 12 }, (_, i) => `${i + 1}. Option ${i + 1}`),
    '</ask>',
  ].join('\n');
  const parsedMany = parseYouDecide(manyLines);
  assert.equal(parsedMany.ask?.options.length, 9);
});

test('uses last <ask> block when multiple blocks appear and handles open-ended <ask>', () => {
  const reply = [
    'Drafted summary.',
    '<ask>\nFirst question?\n1. A\n</ask>',
    'Wait, better check first.',
    '<ask>\nWhat target folder should I use?\n</ask>',
  ].join('\n');

  const { body, ask } = parseYouDecide(reply);
  assert.equal(body, 'Drafted summary.\n\nWait, better check first.');
  assert.ok(ask);
  assert.equal(ask.question, 'What target folder should I use?');
  assert.deepEqual(ask.options, []);
  assert.equal(ask.recommended, null);
});

test('hideAskBlocks suppresses unclosed trailing <ask> tags while streaming', () => {
  const streaming = 'Fixed the migration script.\n\n<ask>\nRun pytest now?\n1. Yes';
  assert.equal(hideAskBlocks(streaming), 'Fixed the migration script.');

  const normal = 'Just a normal update with no ask tags.';
  assert.equal(hideAskBlocks(normal), normal);
});

test('falls back to trailing ? line without inventing options, and ignores ? inside fenced code', () => {
  const trailing = 'Built the bundle cleanly.\n\n**Should I restart the preview server?**';
  const { body, ask } = parseYouDecide(trailing);
  assert.equal(body, 'Built the bundle cleanly.');
  assert.ok(ask);
  assert.equal(ask.tagged, false);
  assert.equal(ask.question, 'Should I restart the preview server?');
  assert.deepEqual(ask.options, []);

  const fenced = '```ts\nconst ok = ready ? true : false;\n// still waiting?\n```';
  const fencedRes = parseYouDecide(fenced);
  assert.equal(fencedRes.ask, null);
  assert.equal(fencedRes.body, fenced);

  const unclosedFence = '```bash\n# should this be parsed?';
  const unclosedRes = parseYouDecide(unclosedFence);
  assert.equal(unclosedRes.ask, null);
});

test('formatPlainReply and formatAskComposerPlaceholder produce clean human strings', () => {
  const raw = 'Done.\n<ask>\nApply patch?\n1. Apply *\n2. Skip\n</ask>';
  assert.equal(formatPlainReply(raw), 'Done.\nAsked: Apply patch? (Apply / Skip)');

  const { ask } = parseYouDecide(raw);
  assert.equal(
    formatAskComposerPlaceholder(ask),
    'press 1–2 to answer · or type a reply…'
  );
  assert.equal(
    formatAskComposerPlaceholder({
      question: 'Continue?',
      options: ['Yes'],
      recommended: 0,
      tagged: true,
    }),
    'press 1 to answer · or type a reply…'
  );
  assert.equal(
    formatAskComposerPlaceholder({
      question: 'Which path?',
      options: [],
      recommended: null,
      tagged: false,
    }),
    'Answer the question above, or type / for commands…'
  );
  assert.equal(formatAskComposerPlaceholder(null), null);
});
