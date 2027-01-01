import assert from 'node:assert/strict';
import test from 'node:test';
import { litCells, outOfTurns, memoryTone, onTrackTone, roundTurns, usageRows, type UsagePool } from './usage.ts';

const now = new Date(2026, 11, 28, 20, 0);
const at = (day: number, hour: number) => new Date(2026, 11, day, hour, 0).getTime() / 1000;
const pool = (over: Partial<UsagePool>): UsagePool => ({
  pool: 'claude',
  status: 'ok',
  nowTurns: 62,
  nowPct: 81,
  weekTurns: 377,
  weekPct: 60,
  fiveHourPct: 81,
  refillAt: at(28, 23),
  ageSeconds: 30,
  paidUsd: 0,
  creditsLeft: null,
  ...over,
});
const one = (over: Partial<UsagePool>) => usageRows([pool(over)], now)[0];

test('turns now are the large number and the week stands beside it', () => {
  assert.deepEqual(one({}), {
    name: 'Claude',
    now: '60',
    week: '375',
    note: '5h 81% · wk 60% · Back at 23:00',
    label: 'Claude: about 60 turns left now, 375 this week (5h 81%, wk 60%)',
    cells: 8,
    tone: 'ok',
  });
});

test('another day is named, and an old reading says so', () => {
  assert.equal(one({ refillAt: at(29, 9), ageSeconds: 2 * 86400 }).note, '5h 81% · wk 60% · Back at Tue 09:00 · read 2d ago');
});

test('money shows only past an empty limit, in place of the turns', () => {
  const empty = { status: 'blocked' as const, nowTurns: 0, nowPct: 0 };
  assert.deepEqual([one(empty).now, one(empty).note], ['0', 'Back at 23:00']);
  const paid = one({ ...empty, paidUsd: 1.2 });
  assert.deepEqual([paid.now, paid.week, paid.note], ['$1.20', '', 'Your own money · Back at 23:00']);
  assert.equal(one({ paidUsd: 1.2 }).now, '60');
  assert.equal(one({ ...empty, creditsLeft: 1200, refillAt: null }).note, '1,200 credits left · Refill time unknown');
});

test('without an estimate both numbers are percentages; without a reading nothing is claimed', () => {
  const row = one({ nowTurns: null, weekTurns: null });
  assert.deepEqual([row.now, row.week, row.note], ['81%', '60%', '5h 81% · wk 60% · Back at 23:00']);
  assert.equal(one({ status: 'unsynced', nowPct: null, nowTurns: null }).note, 'Not measured yet');
  assert.deepEqual(usageRows([], now), []);
});

test('each Antigravity model family shows its own row and status', () => {
  const rows = usageRows(
    [
      pool({}),
      pool({ pool: 'agy-claude', nowPct: 0, nowTurns: 0, status: 'blocked' }),
      pool({ pool: 'agy-gemini', nowPct: 70, nowTurns: null }),
    ],
    now
  );
  assert.deepEqual(
    rows.map((r) => [r.name, r.now, r.tone]),
    [
      ['Claude', '60', 'ok'],
      ['Antigravity · Gemini', '70%', 'ok'],
      ['Antigravity · Claude', '0', 'empty'],
    ]
  );
});

test('large estimates are rounded, and a small rest keeps one cell lit', () => {
  assert.deepEqual([77, 23, 19, 3].map(roundTurns), [75, 25, 19, 3]);
  assert.deepEqual([0, 2, 50, 100].map(litCells), [0, 1, 5, 10]);
  assert.equal(one({ nowTurns: 6, nowPct: 40 }).tone, 'low');
});

test('the chat bars warn where the terminal does', () => {
  assert.deepEqual([80, 35, 15].map(memoryTone), ['ok', 'low', 'empty']);
  assert.deepEqual([100, 74, 39].map(onTrackTone), ['ok', 'low', 'empty']);
});

test('an empty limit is said before sending, with an agent that still has turns', () => {
  const dry = pool({ status: 'blocked', nowPct: 0, nowTurns: 0 });
  const gemini = pool({ pool: 'agy-gemini', nowPct: 7, status: 'low' });
  const opus = pool({ pool: 'agy-claude', nowPct: 0, status: 'blocked' });
  assert.deepEqual(outOfTurns([dry, gemini, opus], 'claude', now), {
    text: 'Claude is out of turns · back at 23:00',
    other: { agent: 'agy-gemini', name: 'Antigravity · Gemini' },
  });
  assert.equal(outOfTurns([dry, opus], 'claude', now)?.other, null);
  assert.deepEqual(outOfTurns([dry, gemini], 'agy-cheap', now), {
    text: 'Antigravity · Gemini is low · 7% left in its tightest window · back at 23:00',
    other: null,
  });
  assert.equal(outOfTurns([pool({ status: 'ok', nowPct: 70 })], 'claude', now), null);
  assert.equal(outOfTurns([dry], 'auto', now), null); // RAT picks one that has turns
  assert.equal(outOfTurns([dry], 'ollama', now), null);
  assert.equal(outOfTurns(null, 'claude', now), null);
});
