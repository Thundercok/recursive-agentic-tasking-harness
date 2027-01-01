import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { newChatId, readRepoTurn, type RepoTurnView } from './repoTurn';

/** The body in pieces that cut frames, and letters, anywhere. */
function body(text: string, size = 7): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(text);
  return new ReadableStream({
    start(c) {
      for (let i = 0; i < bytes.length; i += size) c.enqueue(bytes.slice(i, i + size));
      c.close();
    },
  });
}
const frame = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

describe('readRepoTurn', () => {
  it('shows what happens and ends with the saved reply', async () => {
    const seen: RepoTurnView[] = [];
    const out = await readRepoTurn(
      body(
        frame('chat_id', { chatId: 'c-1' }) +
          ': ping\n\n' +
          frame('queued', {}) +
          frame('route', { agent: 'claude' }) +
          frame('tool', { verb: 'Edit', detail: 'a.py' }) +
          frame('delta', { text: 'Đã ' }) +
          frame('delta', { text: 'sửa' }) +
          frame('result', { ok: true, outcome: { response: 'Đã sửa xong.', agent: 'claude' } })
      ),
      (v) => seen.push(v)
    );
    assert.deepEqual(
      { ok: out.ok, saved: out.saved, text: out.text, agent: out.agent },
      { ok: true, saved: true, text: 'Đã sửa xong.', agent: 'claude' }
    );
    assert.ok(seen.some((v) => v.note.startsWith('Waiting')));
    assert.ok(seen.some((v) => v.note === 'Edit a.py'));
    assert.equal(seen.at(-1)?.text, 'Đã sửa');
  });

  it('tells a refused turn, a server error and a cut connection apart from a reply', async () => {
    for (const [text, error] of [
      [frame('result', { ok: false, error: 'no such repo' }), 'no such repo'],
      [frame('error', { ok: false, error: 'timed out' }), 'timed out'],
      [frame('delta', { text: 'half' }), 'The connection ended before the turn did.'],
      ['event: result\ndata: {"ok":tr', 'The connection ended before the turn did.'],
    ]) {
      const out = await readRepoTurn(body(text), () => {});
      assert.equal(out.saved, false);
      assert.equal(out.error, error);
    }
  });
});

it('new steps get chat ids shaped like RAT makes them', () => {
  assert.equal(newChatId(() => 0), 'c-000000');
  assert.match(newChatId(), /^c-[0-9a-f]{6}$/);
});

it('after Stop, the prompt goes back in the box only when the turn is not in the chat', async () => {
  const { stoppedTurnStored } = await import('./repoTurn');
  assert.equal(stoppedTurnStored(true, null, 'add a line'), true);
  assert.equal(stoppedTurnStored(false, 'add a line', 'add a line'), false);
  // The server could not tell: the chat read again decides.
  assert.equal(stoppedTurnStored(null, '[repo0] add a line', 'add a line'), true);
  assert.equal(stoppedTurnStored(null, 'an older message', 'add a line'), false);
  assert.equal(stoppedTurnStored(null, null, 'add a line'), false);
});

it('lists the smaller chats as they run, before the joined answer', async () => {
  const seen: RepoTurnView[] = [];
  const out = await readRepoTurn(
    body(
      frame('delta', { text: 'Two parts.' }) +
        frame('family', { name: 'cart', wakes: false, ended: 0, total: 2 }) +
        frame('family', { name: 'search', wakes: false, ended: 1, total: 2 }) +
        frame('family', { name: '', wakes: true, ended: 2, total: 2 }) +
        frame('delta', { text: 'All joined.' }) +
        frame('result', { ok: true, outcome: { response: 'All joined.' } })
    ),
    (v) => seen.push(v)
  );
  const last = seen.at(-1)!;
  assert.equal(last.text, 'Two parts.\n\n↳ cart (1 of 2)…\n\n↳ search (2 of 2)…\n\n↳ joining the parts…\n\nAll joined.');
  assert.equal(last.familySteps, 3);
  assert.equal(out.text, 'All joined.');
});
