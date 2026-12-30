import assert from 'node:assert/strict';
import test from 'node:test';
import { look, type Approach } from './closer';

const WAY: Approach = { sun: { cx: 1445, cy: 370, r: 460 }, width: 1220, height: 900, map: { x: 600, y: 380 } };

test('it starts at the sun as it is and ends with every file where it is read', () => {
  const start = look(WAY, 0);
  assert.deepEqual([start.cx, start.cy, start.r, start.push].map((n) => Math.round(n * 1000) / 1000 + 0), [1445, 370, 460, 0]);
  const end = look(WAY, 1);
  for (const p of [{ x: 40, y: 80 }, { x: 600, y: 380 }, { x: 1180, y: 700 }]) {
    assert.ok(Math.hypot(end.at(p).x - p.x, end.at(p).y - p.y) < 1e-6);
  }
  for (const [x, y] of [[0, 0], [0, 900], [1220, 0], [1220, 900]]) assert.ok(Math.hypot(x - end.cx, y - end.cy) < end.r, 'the ground fills the picture');
});

test('one goes closer all the way: the rim only moves to the left, the map only grows and stays in order', () => {
  const [left, right] = [{ x: 200, y: 300 }, { x: 1000, y: 300 }];
  let before = look(WAY, 0);
  for (let i = 1; i <= 40; i++) {
    const now = look(WAY, i / 40);
    assert.ok(now.push < before.push && now.r > before.r);
    const wide = now.at(right).x - now.at(left).x;
    assert.ok(wide > before.at(right).x - before.at(left).x, `at ${i}`);
    assert.ok(Math.abs(now.at(left).x - before.at(left).x) < 90, 'no jump');
    before = now;
  }
});

test('the map lies on the sun as soon as it can be seen', () => {
  const now = look(WAY, 0.3);
  for (const p of [{ x: 100, y: 200 }, { x: 1100, y: 650 }]) assert.ok(Math.hypot(now.at(p).x - now.cx, now.at(p).y - now.cy) < now.r);
});
