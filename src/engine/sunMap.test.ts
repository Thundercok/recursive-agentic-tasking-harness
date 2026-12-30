import assert from 'node:assert/strict';
import test from 'node:test';
import type { RepoGraphPayload } from './hexMap';
import { litTiles, sunMap, sunNames } from './sunMap';

const part = (id: string, count: number, files = [`${id}/a.ts`]) => ({ id, label: id || 'app', parent: '', about: '', fileCount: count, files: files.map((f): [string, number, number] => [f, 1, 0]), last: { subject: '', at: 1 } });
const GRAPH: RepoGraphPayload = { available: true, project: 'app', parts: [part('', 3, ['a.ts', 'b.ts', 'c.ts']), part('src', 5), part('src/engine', 160), part('src/components', 40), part('tests', 369), part('docs', 38), part('tools', 14)] };
const SUN = { cx: 1445, cy: 370, r: 460 };
const VIEW = { left: 0, top: 0, right: 1220, bottom: 900 };
const USE = { left: 0, top: 78, right: 1200, bottom: 690 };
const WORDS = { left: 1050, top: 290, right: 1220, bottom: 480 };
const at = (graph: RepoGraphPayload | null = GRAPH, use = USE) => sunMap(graph, SUN, VIEW, use, WORDS);

test('every part has ground on the sun, more for more files, and none under the words', () => {
  const map = at();
  assert.ok(map.parts.length >= 5);
  for (const p of map.parts) assert.ok(p.tiles.length >= 2, p.label);
  const size = (id: string) => map.parts.find((p) => p.id === id)!.tiles.length;
  assert.ok(size('tests') > size('docs') && size('docs') > size('tools'));
  const all = map.parts.flatMap((p) => p.tiles);
  assert.equal(new Set(all).size, all.length);
  for (const i of all) {
    const t = map.tiles[i];
    assert.ok(Math.hypot(t.x - SUN.cx, t.y - SUN.cy) < SUN.r && t.y > USE.top && t.y < USE.bottom);
    assert.ok(!(t.x > WORDS.left && t.y > WORDS.top && t.y < WORDS.bottom));
  }
  assert.deepEqual(at(), map); // the same project always looks the same
});

test('one hexagon for each file, in its own part, also for a file that is new', () => {
  const map = at();
  const lit = litTiles(map, ['src/engine/a.ts', 'src/engine/new.ts', 'tests/a.ts', 'server.ts', './tests/a.ts']);
  const parts = [...lit].map(([tile, path]) => [path, map.parts[map.tiles[tile].part].id]).sort();
  assert.equal(lit.size, 4);
  assert.deepEqual(parts.filter(([p]) => p.startsWith('tests')).map((p) => p[1]), ['tests']);
  assert.deepEqual(parts.find(([p]) => p === 'server.ts')?.[1], '');
  assert.ok(parts.filter(([p]) => p.startsWith('src/engine')).every(([, id]) => 'src/engine'.startsWith(id) && id !== ''));
  assert.equal(litTiles(map, ['elsewhere/x.ts']).size, 0);
});

test('names lie on the sun and on nothing else', () => {
  const map = at();
  const lit = new Set(litTiles(map, ['src/engine/a.ts', 'src/engine/b.ts', 'tests/a.ts', 'docs/a.md', 'tools/x.py', 'a.ts']).keys());
  const names = sunNames(map, lit, map.parts.map((_, k) => k).filter((k) => map.parts[k].tiles.some((i) => lit.has(i))), SUN, USE, WORDS);
  assert.ok(names.length >= 4);
  const areas = names.map((n) => ({ l: n.x - n.label.length * 3.35, r: n.x + n.label.length * 3.35, t: n.y - 11, b: n.y + 4 }));
  areas.forEach((a, i) => {
    assert.ok(Math.hypot(a.l - SUN.cx, a.t - SUN.cy) < SUN.r, names[i].label);
    areas.slice(i + 1).forEach((o) => assert.ok(!(a.l < o.r && a.r > o.l && a.t < o.b && a.b > o.t), names[i].label));
    for (const t of lit) assert.ok(!(map.tiles[t].x > a.l && map.tiles[t].x < a.r && map.tiles[t].y > a.t && map.tiles[t].y < a.b), names[i].label);
  });
});

test('a project without files, and a sun without room, have no map', () => {
  assert.deepEqual(at(null).parts, []);
  assert.deepEqual(at({ available: true, project: 'x', parts: [] }).parts, []);
  assert.deepEqual(at(GRAPH, { ...USE, top: 285, bottom: 300 }).parts, []);
  assert.equal(at({ available: true, project: 'x', parts: [part('src', 1)] }).parts.length, 1);
});
