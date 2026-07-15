import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { executeSlashCommand } from './slashCommands.ts';
import { deriveConversationTitle } from './workspaceStore.ts';
import { DEFAULT_EXTERNAL_TOOLS, matchExternalToolSlashCommand } from '../tools/registry.ts';

const doc = (id: string, name: string) =>
  ({ id, name, kind: 'pdf', sizeBytes: 1000, category: 'x', pages: [] }) as never;

describe('/rat dedup', () => {
  it('does not strip v<digits> inside a word (nov2024, dev1)', () => {
    const r = executeSlashCommand(
      '/rat dedup',
      [doc('1', 'invoice_nov2024.pdf'), doc('2', 'invoice_nov2025.pdf'), doc('3', 'dev1-notes.md'), doc('4', 'dev2-notes.md')],
      [],
    );
    assert.match(r.summary, /No duplicate documents/);
  });

  it('still groups real version copies', () => {
    const r = executeSlashCommand('/rat dedup', [doc('1', 'plan v2.pdf'), doc('2', 'plan v3.pdf'), doc('3', 'plan (1).pdf')], []);
    assert.match(r.summary, /Detected 1 duplicate group/);
  });
});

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

describe('tool slash commands', () => {
  it('/note followed by a new line goes to Notes, not to a paid agent turn', () => {
    const m = matchExternalToolSlashCommand('/note\nbuy milk tomorrow', DEFAULT_EXTERNAL_TOOLS, ['notes']);
    assert.equal(m?.toolId, 'notes');
    assert.equal(m?.arg, 'buy milk tomorrow');
  });
});
