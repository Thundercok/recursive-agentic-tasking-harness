import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readLook } from './look';
import { layTerritories, type TerritoryBox } from './territory';

const box = (id: string, x: number, y: number, width = 280, height = 160): TerritoryBox => ({ id, x, y, width, height });
const tiles = (tones: readonly string[]) => tones.join('').split('Z').filter(Boolean);
const middle = (tile: string) => {
  const p = tile.slice(1).split('L').map((c) => c.split(' ').map(Number));
  return [p.reduce((s, c) => s + c[0], 0) / 6, p.reduce((s, c) => s + c[1], 0) / 6];
};

describe('the land under the areas', () => {
  it('reaches under all of its area', () => {
    const [land] = layTerritories([box('a', 40, 40)]);
    const mids = tiles(land.tones).map(middle);
    assert.equal(mids.length, land.tileCount);
    for (let x = 40; x <= 320; x += 20) {
      for (let y = 40; y <= 200; y += 20) {
        assert.ok(mids.some(([cx, cy]) => Math.hypot(cx - x, cy - y) <= 30.2), `no land at ${x},${y}`);
      }
    }
  });

  it('never gives a tile to two areas, and neighbours meet', () => {
    const [a, b] = layTerritories([box('a', 0, 0), box('b', 0, 186)]);
    const own = new Set(tiles(a.tones));
    assert.ok(tiles(b.tones).every((t) => !own.has(t)));
    const edges = (d: string) => new Set(d.split('M').filter(Boolean).map((e) => e.split('L').sort().join('|')));
    const ea = edges(a.border);
    assert.ok([...edges(b.border)].some((e) => ea.has(e)), 'they share a border');
  });

  it('draws the same coast every time', () => {
    const boxes = [box('a', 13, 7), box('b', 400, 90)];
    assert.deepEqual(layTerritories(boxes), layTerritories(boxes));
  });

  it('closes every coast: each corner on it has an even number of edges', () => {
    const [land] = layTerritories([box('a', 0, 0, 500, 300)]);
    const seen = new Map<string, number>();
    for (const edge of land.border.split('M').filter(Boolean)) {
      for (const c of edge.split('L')) {
        const key = c.split(' ').map((v) => Math.round(Number(v))).join(',');
        seen.set(key, (seen.get(key) ?? 0) + 1);
      }
    }
    assert.ok([...seen.values()].every((n) => n % 2 === 0));
  });

  it('is quick for a large repo', () => {
    const many = Array.from({ length: 40 }, (_, i) => box(`r${i}`, (i % 8) * 340, Math.floor(i / 8) * 260));
    const start = performance.now();
    layTerritories(many);
    assert.ok(performance.now() - start < 200);
  });
});

describe('the look', () => {
  it('is the map unless paper was chosen', () => {
    assert.equal(readLook(null), 'map');
    assert.equal(readLook({ getItem: () => 'paper' }), 'paper');
    assert.equal(readLook({ getItem: () => { throw new Error('blocked'); } }), 'map');
  });
});
