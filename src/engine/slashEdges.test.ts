import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { deriveConversationTitle } from './workspaceStore.ts';

describe('thread titles', () => {
  it('strip a leading command only when it is the whole word', () => {
    assert.equal(deriveConversationTitle('/private/var/log/app.log keeps growing, why?'), '/private/var/log/app.log keeps growing, why?');
    assert.equal(deriveConversationTitle('/docsite build fails on CI'), '/docsite build fails on CI');
    assert.equal(deriveConversationTitle('/plan migrate the db'), 'migrate the db');
  });

  it('never cut an emoji in half', () => {
    const t = deriveConversationTitle('a'.repeat(51) + '😀 more words here');
    assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(t), `lone surrogate in ${JSON.stringify(t)}`);
    assert.ok(t.endsWith('😀…'));
  });
});
