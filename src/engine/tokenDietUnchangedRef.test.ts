import test from 'node:test';
import assert from 'node:assert/strict';
import { optimizeChatTurnForCacheAndDiet } from './tokenDiet.ts';

test('"[unchanged since turn #N]" points at the turn that carried the same content, not the last same-named file', () => {
  const v1 = Array.from({ length: 40 }, (_, i) => `limit_${i} = ${i * 10} requests per minute for tenant alpha`).join('\n');
  const v2 = Array.from({ length: 40 }, (_, i) => `limit_${i} = ${i * 99} requests per minute for tenant BETA`).join('\n');
  const att = (q: string, body: string) => `${q}\n\n[Attached context]\nFile: limits.txt\n${body}`;
  const res = optimizeChatTurnForCacheAndDiet({
    messages: [
      { role: 'user', content: att('Here is v1 of the limits', v1) }, // turn #1: v1
      { role: 'model', content: 'ok' },
      { role: 'user', content: att('Now v2', v2) }, // turn #3: v2
      { role: 'model', content: 'ok' },
      { role: 'user', content: att('Back to v1, check it', v1) }, // turn #5: v1 again
    ],
    projectName: 'p',
    mode: 'ask',
    docSummary: 'none',
  });
  const turn3 = res.contents[2].parts.map((p) => ('text' in p ? p.text : '')).join('\n');
  assert.ok(turn3.includes('BETA'), 'turn #3 keeps v2 in full');
  const last = res.contents[4].parts.map((p) => ('text' in p ? p.text : '')).join('\n');
  const m = last.match(/\[unchanged since turn #(\d+) · ref:\w+ · ~(\d+) tok omitted\]/);
  assert.ok(m, 'v1 re-attached is deduped');
  assert.equal(m[1], '1');
});
