import assert from 'node:assert/strict';
import test from 'node:test';
import { buildPlanetWrapRing, ellipsePoint } from './planetRingGeometry';

test('buildPlanetWrapRing splits tilted elliptical segments cleanly into back and front depth arcs', () => {
  const ring = buildPlanetWrapRing(22, ['ok', 'ok', 'now'], { round: 1 });
  assert.ok(ring.rx > 22 * 1.5, 'ring major radius extends noticeably beyond planet sphere');
  assert.ok(ring.ry < ring.rx * 0.45, 'ring is tilted elliptically like a Saturn illustration');
  assert.ok(ring.backTrackPath.startsWith('M') && ring.frontTrackPath.startsWith('M'));
  assert.equal(ring.outerHalo, null, 'single-round chat omits multi-round outer dashed halo');
  assert.equal(ring.segments.length, 3);

  const hasBack = ring.segments.some((s) => s.backPath !== null);
  const hasFront = ring.segments.some((s) => s.frontPath !== null);
  assert.ok(hasBack && hasFront, 'segments span both behind and in front of the planet');

  const runningSeg = ring.segments[2];
  assert.equal(runningSeg.state, 'now');
  assert.ok(runningSeg.leadingDot !== null, 'running segment exposes leading dot coordinates');
});

test('buildPlanetWrapRing adds whisper-thin outer halo and badge coordinates for multi-round chats', () => {
  const ring = buildPlanetWrapRing(20, ['ok', 'bad'], { round: 3, needsYou: true });
  assert.ok(ring.outerHalo !== null, 'multi-round chat generates outer halo');
  assert.ok(ring.outerHalo!.rx > ring.rx, 'outer halo sits cleanly outside primary ring');
  assert.equal(ring.segments[1].state, 'attn', 'needsYou flags active segment with terracotta attn state');

  const p0 = ellipsePoint(ring.rx, ring.ry, 0, ring.tiltDeg);
  assert.ok(Number.isFinite(p0.x) && Number.isFinite(p0.y));
});
