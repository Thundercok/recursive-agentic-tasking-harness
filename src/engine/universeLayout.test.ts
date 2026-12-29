import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TreeItem } from './chatTree';
import { computeUniverseLayout, FLAT, nameBox, systemSays } from './universeLayout';
import type { WorkNode } from './workGraph';

const node = (id: string, status: WorkNode['status'] = 'done'): WorkNode => ({
  id, repoId: 'r', parentIds: [], title: id, summary: '', status, step: 'you', agent: 'claude', files: [], updatedMinutesAgo: 1, createdOrder: 0,
});
const chat = (id: string, status?: WorkNode['status'], inside: TreeItem[] = []): TreeItem => ({ key: `chat:${id}`, kind: 'chat', repoId: 'r', label: id, node: node(id, status), inside });
const project = (id: string, inside: TreeItem[]): TreeItem => ({ key: `project:${id}`, kind: 'project', repoId: id, label: id, node: node(`home-${id}`), inside });
const universe = (...inside: TreeItem[]): TreeItem => ({ key: 'projects', kind: 'projects', repoId: 'Github', label: 'Projects', inside });
const ROOM = { left: 20, top: 40, right: 20, bottom: 170 };

for (const [n, w, h] of [[1, 950, 900], [2, 950, 900], [5, 1500, 860], [12, 1100, 760], [20, 1700, 1000]]) {
  test(`${n} systems on ${w}×${h} lie inside the universe and not on each other`, () => {
    const inside = Array.from({ length: n }, (_, i) => project(`p${i}`, Array.from({ length: i % 8 }, (_, k) => chat(`c${i}-${k}`))));
    const { systems, edge } = computeUniverseLayout(universe(...inside), w, h, ROOM);
    assert.equal(systems.length, n);
    const reach = (s: (typeof systems)[number]) => Math.max(s.sunR, ...s.orbits);
    systems.forEach((a, i) => {
      assert.ok(a.x - reach(a) >= 0 && a.x + reach(a) <= w && a.y - reach(a) * FLAT >= 0 && a.labelY + 16 <= edge.cy + edge.ry + 24, `${i} is out of sight`);
      for (const b of systems.slice(i + 1)) {
        const d = Math.hypot((a.x - b.x) / (reach(a) + reach(b)), (a.y - b.y) / ((reach(a) + reach(b)) * FLAT));
        assert.ok(d > 0.97, `${a.item.label} and ${b.item.label} touch (${d.toFixed(2)})`);
      }
    });
  });
}

test('what presses is nearest the sun, and a chat that holds others has them as moons', () => {
  const deep = chat('holds', 'done', [chat('a', 'done', [chat('b', 'needs_you')])]);
  const chats = [chat('d1'), chat('d2'), chat('d3'), chat('d4'), deep, chat('run', 'running')];
  const [s] = computeUniverseLayout(universe(project('p', chats)), 950, 900, ROOM).systems;
  assert.deepEqual(s.planets.slice(0, 2).map((p) => [p.item.label, p.mark]), [['holds', 'waiting'], ['run', 'running']]);
  assert.deepEqual(s.planets[0].moons.map((m) => m.mark), ['', 'waiting']);
  assert.equal(s.says, 'needs you');
});

test('a project says how many chats it has when nothing presses, and that there is none', () => {
  assert.equal(systemSays(project('p', [chat('a', 'done', [chat('b')])])), '2 chats');
  assert.equal(systemSays(project('p', [])), 'no chats yet');
});

test('chats without a planet are counted, and the chats of Projects itself are on its edge', () => {
  const many = project('p', Array.from({ length: 11 }, (_, i) => chat(`c${i}`)));
  const got = computeUniverseLayout(universe(many, chat('own')), 950, 900, ROOM);
  assert.deepEqual([got.systems[0].planets.length, got.systems[0].more], [8, 3]);
  const [own] = got.drifting;
  const { cx, cy, rx, ry } = got.edge;
  assert.ok(Math.abs(Math.hypot((own.x - cx) / rx, (own.y - cy) / ry) - 1) < 0.01);
});

test('names lie on nothing and end inside the picture; the chat that waits has its name', () => {
  const chats = Array.from({ length: 8 }, (_, i) => chat(`a rather long name number ${i}`, i === 5 ? 'needs_you' : 'done'));
  const got = computeUniverseLayout(universe(project('p', chats), project('q', chats), chat('own')), 950, 900, ROOM);
  const named = got.systems.flatMap((s) => s.planets).filter((p) => p.named);
  assert.equal(named.filter((p) => p.mark === 'waiting').length, 2);
  named.map((p) => nameBox(p)).forEach((a, i, all) => {
    assert.ok(a.l >= 0 && a.r <= 950);
    for (const b of all.slice(i + 1)) assert.ok(a.r <= b.l || b.r <= a.l || a.b <= b.t || b.b <= a.t);
  });
});
