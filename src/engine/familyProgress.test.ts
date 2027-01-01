import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { familyLines, familyProgress } from './familyProgress';
import type { LineData, LineJob } from './line';

const job = (id: string, state: LineJob['state'], openedBy?: string, title = id): LineJob => ({
  id, project: 'app', title, agent: 'claude', step: 'do', state, note: '', summary: '', minutes: 0,
  ...(openedBy ? { openedBy } : {}),
});
const line = (...jobs: LineJob[]): LineData => ({ available: true, projects: [{ project: 'app', counts: {} as never, jobs }] });

describe('familyProgress', () => {
  it('is null when the chat opened no smaller chats', () => {
    assert.equal(familyProgress(line(job('c-top', 'finished')), 'c-top'), null);
  });

  it('names the smaller chat that runs, with how many have ended', () => {
    const p = familyProgress(
      line(job('c-top', 'finished'), job('s-1', 'finished', 'c-top', '↳ cart'), job('s-2', 'running', 'c-top', '↳ search'),
        job('s-3', 'queued', 'c-top', '↳ pay'), job('s-x', 'running', 'c-other', '↳ elsewhere')),
      'c-top'
    )!;
    assert.deepEqual([p.ended, p.total, p.running, p.joining, p.active], [1, 3, ['search'], false, true]);
    assert.deepEqual(familyLines(p), ['↳ search (2 of 3)…']);
  });

  it('counts smaller chats opened by a smaller chat, and shows the joining', () => {
    const p = familyProgress(
      line(job('c-top', 'running'), job('s-1', 'finished', 'c-top', '↳ cart'), job('s-2', 'finished', 's-1', '↳ tax')),
      'c-top'
    )!;
    assert.deepEqual([p.ended, p.total, p.joining, p.active], [2, 2, true, true]);
    assert.deepEqual(familyLines(p), ['↳ joining the parts…']);
  });

  it('is done once every smaller chat ended and nothing goes on, or one asks the user', () => {
    const done = familyProgress(line(job('c-top', 'finished'), job('s-1', 'finished', 'c-top')), 'c-top')!;
    assert.equal(done.active, false);
    const asks = familyProgress(line(job('c-top', 'finished'), job('s-1', 'needs_you', 'c-top')), 'c-top')!;
    assert.equal(asks.active, false);
  });
});
