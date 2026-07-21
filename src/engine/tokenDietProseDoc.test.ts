import test from 'node:test';
import assert from 'node:assert/strict';
import { looksLikeLogText, optimizeChatTurnForCacheAndDiet } from './tokenDiet.ts';

function designDoc(): string {
  const lines: string[] = [];
  for (let i = 0; i < 100; i += 1) {
    lines.push(
      i % 20 === 0
        ? `## Part ${i}`
        : `Section ${i} explains how the service handles a request when the upstream call failed and retries it with backoff.`
    );
  }
  return `Please review this design doc and tell me what is missing in part 60.\n\n${lines.join('\n')}`;
}

test('a pasted design doc that talks about failures is not cut like a log', () => {
  const doc = designDoc();
  assert.equal(looksLikeLogText(doc), false);
  const r = optimizeChatTurnForCacheAndDiet({
    messages: [{ role: 'user', content: doc }],
    projectName: 'p',
    mode: 'build',
    docSummary: 'none',
  });
  const sent = (r.contents[0].parts.at(-1) as { text: string }).text;
  assert.ok(sent.includes('## Part 60'));
  assert.ok(!/omitted/.test(sent));
});

test('a real test log is still recognised', () => {
  const log = Array.from({ length: 60 }, (_, i) =>
    i % 10 === 0 ? `FAIL src/a${i}.test.ts` : `  ✓ case ${i} (3 ms)`
  ).join('\n');
  assert.equal(looksLikeLogText(`${log}\n${'x'.repeat(400)}`), true);
});
