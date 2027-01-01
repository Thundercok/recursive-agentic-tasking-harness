import assert from 'node:assert/strict';
import test from 'node:test';
import { buildOrbitMoons } from './planetOrbitMoons';

test('buildOrbitMoons places a moon per step and extra moons for workers', () => {
  const moons = buildOrbitMoons(16, ['ok', 'now'], {
    workers: [{ tone: 'live' }, { tone: 'attn' }],
  });
  assert.equal(moons.moons.filter((m) => m.kind === 'step').length, 2);
  assert.equal(moons.moons.filter((m) => m.kind === 'worker').length, 2);
  assert.ok(moons.workerOrbitR > moons.orbitR);
  assert.ok(moons.orbitR > 16);
});

test('buildOrbitMoons marks the last step as needs-you when the chat is waiting', () => {
  const moons = buildOrbitMoons(14, ['ok', 'ok'], { needsYou: true });
  assert.equal(moons.moons[1]?.state, 'attn');
  assert.equal(moons.moons.filter((m) => m.kind === 'worker').length, 0);
});
