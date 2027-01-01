import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TreeItem } from './chatTree';
import { computeUniverseLayout, NAME, systemSays } from './universeLayout';
import type { WorkNode } from './workGraph';

const node = (id: string, status: WorkNode['status'] = 'done'): WorkNode => ({
  id, repoId: 'r', parentIds: [], title: id, summary: '', status, step: 'you', agent: 'claude', files: [], updatedMinutesAgo: 1, createdOrder: 0,
});
const chat = (id: string, status?: WorkNode['status'], inside: TreeItem[] = []): TreeItem => ({ key: `chat:${id}`, kind: 'chat', repoId: 'r', label: id, node: node(id, status), inside });
const project = (id: string, inside: TreeItem[]): TreeItem => ({ key: `project:${id}`, kind: 'project', repoId: id, label: id, node: node(`home-${id}`), inside });
const universe = (...inside: TreeItem[]): TreeItem => ({ key: 'projects', kind: 'projects', repoId: 'Github', label: 'Projects', inside });
const ROOM = { left: 20, top: 40, right: 20, bottom: 170 };

for (const [n, w, h] of [[1, 950, 900], [2, 1220, 900], [5, 1500, 860], [8, 1220, 900], [12, 1220, 760], [20, 1700, 1000]]) {
  test(`${n} projects on ${w}×${h} go around one sun, in the picture and not on each other`, () => {
    const inside = Array.from({ length: n }, (_, i) => project(`p${i}`, Array.from({ length: i % 8 }, (_, k) => chat(`c${i}-${k}`))));
    const { planets, sun, arcs } = computeUniverseLayout(universe(...inside), w, h, ROOM);
    assert.equal(planets.length, n);
    planets.forEach((a, i) => {
      assert.ok(a.x - a.r * 1.7 >= 0 && a.y - a.r >= 0 && a.y + a.r + NAME.below <= h - ROOM.bottom, `${i} is out of sight`);
      const far = Math.hypot(a.x - sun.cx, a.y - sun.cy);
      assert.ok(far - a.r * 1.7 > sun.r, `${i} is in the sun`);
      assert.ok(arcs.some((r) => Math.abs(r - far) < 1), `${i} is on no orbit`);
      for (const b of planets.slice(i + 1)) {
        const apart = Math.abs(a.x - b.x) > (a.r + b.r) * 1.7 || (a.y < b.y ? a.y + a.r + 40 < b.y - b.r : b.y + b.r + 40 < a.y - a.r);
        assert.ok(apart, `${a.item.label} and ${b.item.label} touch`);
      }
    });
    if (n <= 4) assert.equal(new Set(planets.map((s) => Math.round(Math.hypot(s.x - sun.cx, s.y - sun.cy)))).size, n, 'each has an orbit of its own');
  });
}

test('the ring of a project has a piece for each chat, those that press first', () => {
  const chats = [chat('d1'), chat('bad', 'red'), chat('holds', 'done', [chat('b', 'needs_you')]), chat('run', 'running')];
  const [p] = computeUniverseLayout(universe(project('p', chats)), 950, 900, ROOM).planets;
  assert.deepEqual(p.ring, ['now', 'now', 'bad', 'ok']);
  assert.deepEqual([p.mark, p.says], ['waiting', 'Needs you']);
});

test('a project says how many chats it has when nothing presses, and that there is none', () => {
  assert.equal(systemSays(project('p', [chat('a', 'done', [chat('b')])])), '2 chats');
  assert.equal(systemSays(project('p', [])), 'no chats yet');
});

test('the chats of Projects itself have the orbit furthest out, and the sun counts everything', () => {
  const got = computeUniverseLayout(universe(project('p', Array.from({ length: 11 }, (_, i) => chat(`c${i}`))), chat('own')), 1220, 900, ROOM);
  const [own] = got.own;
  assert.ok(Math.abs(Math.hypot(own.x - got.sun.cx, own.y - got.sun.cy) - Math.max(...got.arcs)) < 1);
  assert.ok(own.x < got.planets[0].x - got.planets[0].r);
  assert.equal(got.says.join(' · '), '1 project · 12 chats');
});
