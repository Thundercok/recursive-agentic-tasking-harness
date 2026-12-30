import assert from 'node:assert/strict';
import test from 'node:test';
import { barSpot, chatsOnMap, createTints, shortName, TINTS } from './hexChats';
import { buildHexTree, layLevel, ROOT, type RepoGraphPayload } from './hexMap';
import type { WorkNode } from './workGraph';

const files = (dir: string, count: number): Array<[string, number, number]> => Array.from({ length: count }, (_, i) => [`${dir}/f${i}.ts`, 1000 - i, 0]);
const GRAPH: RepoGraphPayload = {
  available: true,
  project: 'app',
  parts: [
    { id: 'src', label: 'Src', parent: '', about: '', fileCount: 3, files: files('src', 3), last: { subject: '', at: 1 } },
    { id: 'lib', label: 'Lib', parent: '', about: '', fileCount: 90, files: files('lib', 90), last: { subject: '', at: 1 } },
  ],
};
const chat = (id: string, status: WorkNode['status'], paths: string[]): { node: WorkNode } => ({
  node: { id, repoId: 'app', parentIds: [], title: id, summary: '', status, step: 'do', agent: 'claude', files: paths.map((path) => ({ path })), updatedMinutesAgo: 0, createdOrder: 0 } as WorkNode,
});
const plan = (cells: string[], ...chats: Array<{ node: WorkNode }>) => chatsOnMap(buildHexTree(GRAPH, {}, chats, {}, 2000), cells, createTints());

test('every file a running chat changes takes its colour, and only of a running one', () => {
  const got = plan(['file:src/f0.ts', 'file:src/f1.ts', 'file:src/f2.ts'], chat('a', 'running', ['src/f0.ts', 'src/f2.ts']), chat('b', 'done', ['src/f1.ts']));
  assert.deepEqual(got.chats.map((c) => [c.id, [...c.cells.keys()]]), [['a', [0, 2]]]);
  assert.deepEqual([...got.tints.keys()], [0, 2]);
  assert.deepEqual(got.shared, []);
});

test('a file that two running chats change has both colours and stands out', () => {
  const got = plan(['file:src/f0.ts', 'file:src/f1.ts'], chat('a', 'running', ['src/f0.ts', 'src/f1.ts']), chat('b', 'running', ['src/f1.ts']), chat('c', 'done', ['src/f0.ts']));
  assert.equal(got.tints.get(0)?.length, 1);
  assert.equal(got.tints.get(1)?.length, 2);
  assert.deepEqual(got.shared, [{ path: 'src/f1.ts', chats: ['a', 'b'], cell: 1 }]);
});

test('a chat that failed or waits still counts on a shared file, without a colour', () => {
  const got = plan(['file:src/f0.ts'], chat('a', 'running', ['src/f0.ts']), chat('b', 'red', ['src/f0.ts']));
  assert.deepEqual(got.shared, [{ path: 'src/f0.ts', chats: ['a', 'b'], cell: 0 }]);
  assert.deepEqual([got.chats.length, got.tints.get(0)?.length], [1, 1]);
});

test('a file that is not drawn by itself colours what holds it, always the same hexagon of a pile', () => {
  const cells = ['file:src/f0.ts', ...Array.from({ length: 5 }, () => 'more:part:lib')];
  const a = plan(cells, chat('a', 'running', ['lib/f80.ts', 'lib/f81.ts', 'lib/f82.ts']));
  const total = [...a.chats[0].cells.values()].reduce((s, n) => s + n, 0);
  assert.equal(total, 3);
  assert.ok([...a.chats[0].cells.keys()].every((i) => i >= 1));
  assert.deepEqual([...plan(cells, chat('a', 'running', ['lib/f80.ts'])).chats[0].cells.keys()].every((i) => a.chats[0].cells.has(i)), true);
});

test('a file that a chat changes has a hexagon of its own in its part, also where most files have none', () => {
  const far = ['lib/f70.ts', 'lib/f88.ts'];
  const lib = (...chats: Array<{ node: WorkNode }>) => layLevel(buildHexTree(GRAPH, {}, chats, {}, 2000), ROOT).find((b) => b.node.id === 'part:lib')!.cells;
  assert.equal(lib().some((n) => n.id === 'file:lib/f88.ts'), false);
  const cells = lib(chat('a', 'running', far));
  assert.equal(cells.length, lib().length);
  assert.equal(new Set(cells.map((n) => n.id)).size, cells.length);
  for (const f of far) assert.ok(cells.some((n) => n.id === `file:${f}`), f);
  const painted = [...plan(cells.map((n) => n.id), chat('a', 'running', far)).chats[0].cells.values()];
  assert.equal(painted.filter((files) => files === 1).length, 2); // and its own hexagon, which stands for no file
  assert.equal(lib(chat('a', 'done', far)).some((n) => n.id === 'file:lib/f88.ts'), false);
});

test('a chat whose files are all new is not painted anywhere it does not belong', () => {
  assert.deepEqual(plan(['file:src/f0.ts'], chat('a', 'running', ['src/new.ts'])).chats, []);
});

test('a chat keeps its colour when another one ends, and two at once never look the same', () => {
  const tints = createTints();
  const first = tints(['a', 'b', 'c']);
  assert.equal(new Set(first.values()).size, 3);
  assert.equal(tints(['b', 'c', 'd']).get('b'), first.get('b'));
  const many = tints(Array.from({ length: TINTS }, (_, i) => `x${i}`));
  assert.equal(new Set(many.values()).size, TINTS);
});

test('a bar keeps clear of names and of other staffs, and stays on the map', () => {
  const within = { x: 0, y: 0, r: 500, b: 500 };
  const text = [{ x: 180, y: 230, r: 320, b: 270 }];
  const spot = barSpot([[{ x: 250, y: 300 }]], 120, { text, tiles: [], staffs: [] }, within)!;
  assert.ok(spot.area.b <= 230 || spot.area.y >= 270 || spot.area.x >= 320 || spot.area.r <= 180);
  const beside = barSpot([[{ x: 250, y: 300 }, { x: 300, y: 300 }]], 80, { text: [], tiles: [], staffs: [250] }, within)!;
  assert.equal(beside.foot.x, 300);
  assert.equal(barSpot([], 80, { text: [], tiles: [], staffs: [] }, within), null);
});

test('a name is shortened between words', () => {
  assert.equal(shortName('GUI audit và trải nghiệm người dùng'), 'GUI audit và trải nghiệm…');
  assert.equal(shortName('Project next steps'), 'Project next steps');
  assert.equal(shortName('recursive-agentic-tasking-harness'), 'recursive-agentic-taski…');
});
