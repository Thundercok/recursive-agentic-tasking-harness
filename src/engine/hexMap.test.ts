import assert from 'node:assert/strict';
import test from 'node:test';
import { HEX, nextPiece, cutMiddle, linksWithin, pinSpots, combSpots, nameWidth, ROOT, landOf, snap, atWork, buildHexTree, comb, computeChangeImpact, inside, layFilesLevel, layLevel, loopOf, pathTo, shortLines, territoryChats, undercurrentLinks, visibleLinksAtLevel, type HexBox, type RepoGraphPayload } from './hexMap';
import type { WorkNode } from './workGraph';

const part = (id: string, parent: string | null, files: number, about = 'What it is for in a few words') => ({
  id, parent, label: id || 'app', about, fileCount: files, last: { subject: '', at: 100 },
  files: Array.from({ length: files }, (_, i): [string, number, number] => [`${id ? `${id}/` : ''}f${i}.py`, 100 - i, 2]),
});
const GRAPH: RepoGraphPayload = {
  available: true, project: 'app', about: 'An app.',
  parts: [part('', null, 3), part('core', '', 2), ...['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'].map((k) => part(`core/${k}`, 'core', 4)), part('docs', '', 12), part('tests', '', 60), part('web', '', 1), part('tools', '', 8)],
};
const chat = (id: string, over: Partial<WorkNode> = {}): { node: WorkNode } => ({
  node: { id, repoId: 'app', title: id, summary: '', parentIds: [], files: [], status: 'done', step: 'you', agent: 'claude', updatedMinutesAgo: 1, createdOrder: 0, ...over } as WorkNode,
});
const build = (chats: Array<{ node: WorkNode }> = [], from: Record<string, string> = {}) => buildHexTree(GRAPH, {}, chats, from, 1000);

function assertNoOverlap(boxes: HexBox[]): void {
  for (const [i, a] of boxes.entries())
    for (const b of boxes.slice(i + 1)) {
      const w = Math.min(a.box.left + a.box.width, b.box.left + b.box.width) - Math.max(a.box.left, b.box.left);
      const h = Math.min(a.box.top + a.box.height, b.box.top + b.box.height) - Math.max(a.box.top, b.box.top);
      assert.ok(w < 2 || h < 2 || (a.hub && b.hub), `${a.node.label} and ${b.node.label} overlap by ${w} x ${h}`);
    }
}

test('on every level nothing lies on anything else, and the same tree gives the same map', () => {
  const tree = build([chat('c-1'), chat('c-2')]);
  for (const id of [ROOT, 'part:core', 'part:docs', 'part:tests', 'part:web', 'chat:c-1']) {
    assertNoOverlap(layLevel(tree, id));
    assert.deepEqual(layLevel(tree, id), layLevel(tree, id));
  }
});

test('a folder of folders is drawn open, and its parts are joined to it', () => {
  const boxes = layLevel(build(), ROOT);
  assert.equal(boxes.filter((b) => b.joined === 'part:core').length, 9);
  assert.deepEqual(boxes.filter((b) => b.hub).map((b) => b.node.id), [ROOT, 'part:core']);
  assert.ok(boxes.some((b) => b.node.id === 'part:docs' && b.joined === ROOT));
  assert.equal(boxes[0].piece, false); // the project is not a piece: it is what goes around them
});

test('a chat hangs under the chat that opened it, where it was sent from, or where it changed most', () => {
  const tree = build(
    [
      chat('c-1', { files: [{ path: 'docs/f1.py' }, { path: 'docs/f2.py' }, { path: 'web/f0.py' }] }),
      chat('c-2', { openedBy: 'c-1' }),
      chat('c-3', { parentIds: ['c-2'] }),
      chat('c-4'),
      chat('c-5', { files: [{ path: 'core/a/deep/new.py' }] }),
      chat('c-6'),
    ],
    { 'c-4': 'part:core/b' }
  );
  const parent = (id: string) => tree.get(`chat:${id}`)?.parent;
  assert.deepEqual(['c-1', 'c-2', 'c-3', 'c-4', 'c-5', 'c-6'].map(parent), ['part:docs', 'chat:c-1', 'chat:c-2', 'part:core/b', 'part:core/a', ROOT]);
  assert.deepEqual(pathTo(tree, 'chat:c-3').map((n) => n.label), ['app', 'docs', 'c-1', 'c-2', 'c-3']);
});

test('chats that name each other as parent do not hang the map', () => {
  const tree = build([chat('c-1', { parentIds: ['c-2'] }), chat('c-2', { parentIds: ['c-1'] })]);
  assert.ok(pathTo(tree, 'chat:c-1')[0].id === ROOT && pathTo(tree, 'chat:c-2')[0].id === ROOT);
});

test('everything around a working agent knows of it', () => {
  const work = atWork(build([chat('c-1', { files: [{ path: 'core/a/f0.py' }] }), chat('c-2', { openedBy: 'c-1', status: 'running' })]));
  assert.deepEqual([...work.keys()].sort(), ['chat:c-1', 'chat:c-2', 'part:core', 'part:core/a', ROOT].sort());
});

test('a round ends where something had to be fixed', () => {
  assert.deepEqual(loopOf(['do', 'rules', 'check', 'fix', 'check'], 'running'), { loop: ['ok', 'now'], round: 2 });
  assert.deepEqual(loopOf(['do', 'check'], 'red'), { loop: ['ok', 'bad'], round: 1 });
  assert.deepEqual(loopOf([], 'done'), { loop: ['ok'], round: 1 });
});

test('chats come first, then what was changed last', () => {
  const list = inside(build([chat('c-1', { files: [{ path: 'docs/f1.py' }] })]), 'part:docs');
  assert.equal(list[0].id, 'chat:c-1');
  assert.equal(list[1].id, 'file:docs/f0.py');
});

test('a comb holds as many hexagons as asked, and text is folded evenly or says that there was more', () => {
  for (const n of [1, 2, 7, 19]) assert.equal(comb(n).at.length, n);
  assert.deepEqual(shortLines('Nhận diện vật cản và người quen', 22, 2), ['Nhận diện vật cản', 'và người quen']);
  assert.ok(shortLines('one two three four five six seven eight nine ten eleven', 14, 2)[1].endsWith('…'));
});

test('a chat sent from a part does not repeat the part in its name', () => {
  const tree = build([chat('c-1', { title: '[docs] Read the guide' }), chat('c-2', { title: '[docs]' })]);
  assert.equal(tree.get('chat:c-1')!.label, 'Read the guide');
  assert.equal(tree.get('chat:c-2')!.label, '[docs]');
});

test('files stand on the tiles of the board, and everything on it is seen from the same angle', () => {
  const [u, v] = snap(103.7, -41.2);
  assert.deepEqual(snap(u, v), [u, v]);
  assert.ok(Math.hypot(u - 103.7, v + 41.2) <= HEX);
});

test('each island owns a disjoint pad, and separate islands keep a clean sea gap', () => {
  for (const id of [ROOT, 'part:tests', 'part:web']) {
    const boxes = layLevel(build([chat('c-1')]), id);
    const pieces = landOf(boxes);
    assert.deepEqual(pieces.map((p) => p.box.node.id).sort(), boxes.filter((b) => b.piece).map((b) => b.node.id).sort());
    const owned = pieces.flatMap((p) => p.tiles.map((t) => t.join()));
    assert.equal(new Set(owned).size, owned.length);
    for (const piece of pieces) {
      assert.ok(piece.tiles.length > 0, `${piece.box.node.label} has no land`);
      const outer = piece.edges.filter((e) => e.beside === null);
      assert.ok(outer.length >= 6, `${piece.box.node.label} has no island outline`);
    }
    for (const [i, a] of pieces.entries())
      for (const b of pieces.slice(i + 1)) {
        const gapX = Math.max(a.box.box.left, b.box.box.left) < Math.min(a.box.box.left + a.box.box.width, b.box.box.left + b.box.box.width)
          ? 0
          : Math.max(a.box.box.left, b.box.box.left) - Math.min(a.box.box.left + a.box.box.width, b.box.box.left + b.box.box.width);
        const gapY = Math.max(a.box.box.top, b.box.box.top) < Math.min(a.box.box.top + a.box.box.height, b.box.box.top + b.box.box.height)
          ? 0
          : Math.max(a.box.box.top, b.box.box.top) - Math.min(a.box.box.top + a.box.box.height, b.box.box.top + b.box.box.height);
        assert.ok(gapX > 8 || gapY > 8, `${a.box.node.label} and ${b.box.node.label} have no sea between them`);
      }
  }
});

test('territories scale proportionally to real file count instead of stretching 1-file parts to match large folders', () => {
  const richGraph: RepoGraphPayload = {
    available: true,
    project: 'app',
    about: 'Proportional test',
    parts: [
      part('audio', null, 1, 'Very long audio subsystem description that should wrap instead of bloating this tiny territory'),
      part('haptics', null, 2, 'Haptic driver and feedback curves'),
      part('tests', null, 19, 'Full integration suite'),
      part('android', null, 34, 'Android app'),
    ],
  };
  const boxes = layLevel(buildHexTree(richGraph, {}, [], {}, 1000), ROOT);
  const byId = new Map(boxes.map((b) => [b.node.id, b]));
  const audio = byId.get('part:audio')!;
  const haptics = byId.get('part:haptics')!;
  const testsPart = byId.get('part:tests')!;
  const android = byId.get('part:android')!;

  assert.ok(audio.box.width < testsPart.box.width, `1-file part (${audio.box.width}) must be narrower than 19-file part (${testsPart.box.width})`);
  assert.ok(haptics.box.width < android.box.width, `2-file part (${haptics.box.width}) must be narrower than 34-file part (${android.box.width})`);
  assert.ok(testsPart.comb.at.length === 19, '19-file part renders 19 hexes');
  assert.ok(android.comb.at.length === 34, '34-file part renders 34 hexes (beyond old 19 cap)');
  assert.ok(audio.lines.length <= 1, 'tiny 1-file part keeps about text compact to 1 line');
  assertNoOverlap(boxes);
});

test('territoryChats resolves status-colored live chat pins onto every touched territory and file', () => {
  const tree = build([
    chat('c-run', { status: 'running', files: [{ path: 'docs/f0.py' }] }),
    chat('c-ask', { status: 'needs_you', openedBy: 'c-run', files: [{ path: 'docs/f1.py' }, { path: 'tests/f0.py' }] }),
    chat('c-red', { status: 'red', files: [{ path: 'tests/f0.py' }] }),
    chat('c-done', { status: 'done', files: [{ path: 'web/f0.py' }] }),
  ]);
  const boxes = layLevel(tree, ROOT);
  const pins = territoryChats(tree, boxes);

  const docsPins = pins.get('part:docs') ?? [];
  assert.equal(docsPins.length, 2);
  assert.equal(docsPins[0].chatId, 'c-run');
  assert.equal(docsPins[0].pulsing, true);
  assert.equal(docsPins[1].chatId, 'c-ask');
  assert.equal(docsPins[1].color, '#D97757');

  const testPins = pins.get('part:tests') ?? [];
  assert.equal(testPins.length, 2);
  assert.equal(testPins[0].chatId, 'c-ask');
  assert.equal(testPins[1].chatId, 'c-red');
  assert.equal(testPins[1].color, '#E06C65');
  assert.equal(pins.get('part:web')?.[0].color, '#6FB592');

  // Inside tests territory, cross-territory chat c-ask pins directly onto file:tests/f0.py (c-red is already a box on this level)
  const testFiles = layLevel(tree, 'part:tests');
  const filePins = territoryChats(tree, testFiles);
  assert.deepEqual(filePins.get('file:tests/f0.py')?.map((p) => p.chatId), ['c-ask']);
});

test('no file is left out in silence: what does not fit is one step further, and counted', () => {
  const files = Array.from({ length: 362 }, (_, i): [string, number, number] => [i === 361 ? 'big/x.py' : `big/test_${String(i).padStart(3, '0')}.py`, 1000 - i, 0]);
  const graph: RepoGraphPayload = {
    available: true, project: 'app', about: '',
    parts: [
      { ...part('', null, 3) },
      { id: 'big', label: 'Big', parent: '', about: '', fileCount: 362, files, last: { subject: '', at: 1 } },
      part('small', '', 40),
    ],
  };
  const tree = buildHexTree(graph, {}, [chat('c-1', { files: [{ path: 'big/test_000.py' }] } as Partial<WorkNode>)], {}, 2000);
  const shown = (id: string) => layLevel(tree, id).filter((b) => b.piece).map((b) => b.node);
  // Every file can be reached by going in, and no level is too full to read
  for (const [id, count] of [['part:big', 362], ['part:small', 40], [ROOT, 3 + 362 + 40]] as const) {
    const found = new Set<string>();
    const walk = (at: string) => {
      const nodes = shown(at);
      assert.ok(nodes.length <= 40, `${at} draws ${nodes.length}`);
      for (const n of nodes) {
        if (n.kind === 'file') found.add(n.id);
        else if (n.kind === 'part' || n.kind === 'more') walk(n.id);
      }
    };
    walk(id);
    assert.equal(found.size, count, id);
  }
  const big = shown('part:big');
  const more = big.find((n) => n.kind === 'more')!;
  assert.equal(big[big.length - 1], more); // after everything else
  assert.equal(more.label, `+${more.inside} files`);
  assert.equal(more.inside + big.filter((n) => n.kind === 'file').length, 362);
  assert.equal(big.find((n) => n.kind === 'file')!.id, 'file:big/test_000.py'); // the latest stay in front
  assert.ok(!shown('part:small').some((n) => n.kind === 'more'));
  assert.equal(shown(ROOT).find((n) => n.kind === 'more')?.label, '3 files');
  assert.equal(tree.get('part:big')!.inside, 362);
  // The groups stand in the order of the names, and leave out what nearly all names begin with
  const groups = shown(more.id).map((n) => n.label);
  assert.deepEqual(groups, [...groups].sort());
  assert.equal(groups[0], '038 – 073'); // a chat and 38 files stand in front
});

test('the name of a part is never cut, and a long file name keeps its end', () => {
  const names = ['Kinematics', 'Arbitration', 'Telemetry', 'Sign language 2026', 'Ui'];
  const graph: RepoGraphPayload = {
    available: true, project: 'app', about: '',
    parts: [part('', null, 0), ...names.map((n, i) => ({ ...part(`p${i}`, '', 1 + i * 9), label: n })), part('src', '', 0), part('hooks', '', 1)],
  };
  graph.parts![graph.parts!.length - 1].files = [['hooks/turnExecutionHelpers.test.ts', 1, 0], ['hooks/turnExecutionHelpers.ts', 1, 0]];
  graph.parts![graph.parts!.length - 1].fileCount = 2;
  const tree = buildHexTree(graph, {}, [], {}, 1000);
  for (const b of layLevel(tree, ROOT).filter((x) => x.piece && x.node.kind === 'part')) {
    assert.equal(b.label, b.node.label);
    assert.ok(b.box.width >= nameWidth(b.label), `${b.label} does not fit in ${b.box.width}`);
  }
  const files = layLevel(tree, 'part:hooks').filter((b) => b.piece).map((b) => b.label);
  assert.equal(new Set(files).size, 2);
  assert.ok(files.some((f) => f.endsWith('…test.ts')) && files.every((f) => f.length <= 24), files.join());
  assert.equal(cutMiddle('short.ts', 24), 'short.ts');
});

test('the marks of chats stand on their own piece, beside its hexagons and not on any text', () => {
  const tree = build();
  for (const id of [ROOT, 'part:docs', 'part:web']) {
    const boxes = layLevel(tree, id).filter((b) => b.piece);
    for (const b of boxes) {
      const comb = combSpots(b);
      const textTop = Math.max(...comb.map((c) => c[1])) + 29 - 13;
      for (const [x, y] of pinSpots(b, 5)) {
        assert.ok(y + 5 < textTop, `${b.node.label}: a mark lies on its name`);
        assert.ok(comb.every((c) => Math.hypot(c[0] - x, c[1] - y) > 12), `${b.node.label}: a mark lies on a hexagon`);
        for (const o of boxes) {
          if (o === b) continue;
          const oTop = Math.max(...combSpots(o).map((c) => c[1])) + 16;
          const w = nameWidth(o.label) / 2;
          assert.ok(!(Math.abs(o.x - x) < w && y > oTop && y < oTop + 16 + o.lines.length * 16), `${b.node.label}: a mark lies on the text of ${o.node.label}`);
        }
      }
    }
  }
});

test('the number of links is the one of the level that is shown', () => {
  const tree = build();
  const links: Array<[string, string]> = [['docs/f1.py', 'docs/f2.py'], ['docs/f1.py', 'web/f0.py'], ['tests/f1.py', 'core/a/f1.py']];
  assert.equal(linksWithin(tree, links, ROOT), 3);
  assert.equal(linksWithin(tree, links, 'part:docs'), 2);
  assert.equal(linksWithin(tree, links, 'part:core'), 1);
  assert.equal(linksWithin(tree, links, 'part:tools'), 0);
});

test('islands stay separate: sea runs between them, and no flood-fill slab joins the map', () => {
  const tall = { ...part('', null, 0) };
  const graph: RepoGraphPayload = { available: true, project: 'app', about: '', parts: [tall, ...Array.from({ length: 14 }, (_, i) => part(`p${i}`, '', i % 5 === 0 ? 60 : 1))] };
  const boxes = layLevel(buildHexTree(graph, {}, [], {}, 1000), ROOT);
  const pieces = landOf(boxes);
  const owned = pieces.flatMap((p) => p.tiles.map((t) => t.join()));
  assert.equal(new Set(owned).size, owned.length);
  assert.ok(pieces.length >= 8);
  const centres = pieces.map((p) => p.box);
  for (const [i, a] of centres.entries())
    for (const b of centres.slice(i + 1)) {
      const overlapX = Math.min(a.box.left + a.box.width, b.box.left + b.box.width) - Math.max(a.box.left, b.box.left);
      const overlapY = Math.min(a.box.top + a.box.height, b.box.top + b.box.height) - Math.max(a.box.top, b.box.top);
      assert.ok(overlapX < 2 || overlapY < 2, `${a.node.label} and ${b.node.label} merged`);
    }
});

test('computeChangeImpact walks imports, dependents, and a cycle-safe blast radius', () => {
  const links: Array<[string, string]> = [
    ['ui', 'hooks'],
    ['hooks', 'engine'],
    ['engine', 'core'],
    ['tests', 'engine'],
    ['core', 'ui'],
  ];
  const engine = computeChangeImpact(links, 'engine');
  assert.deepEqual(engine.dependencies, ['core']);
  assert.deepEqual(engine.dependents.sort(), ['hooks', 'tests']);
  assert.ok(engine.indirect.includes('ui'));
  assert.deepEqual(computeChangeImpact([], 'engine'), { dependencies: [], dependents: [], indirect: [] });
  const cycle = computeChangeImpact(links, 'core');
  assert.ok(cycle.dependents.includes('engine'));
  assert.ok(!cycle.indirect.includes('core'));
  assert.ok(!cycle.dependencies.includes('core'));
});

test('undercurrentLinks keeps only the strongest import relationships', () => {
  const tree = build();
  const boxes = layLevel(tree, ROOT);
  const links: Array<[string, string]> = [
    ['docs/f1.py', 'web/f0.py'],
    ['tests/f1.py', 'core/a/f1.py'],
    ['tests/f2.py', 'core/a/f2.py'],
    ['tests/f3.py', 'core/a/f3.py'],
    ['docs/f2.py', 'tools/f1.py'],
  ];
  const edges = visibleLinksAtLevel(tree, boxes, links);
  const under = undercurrentLinks(edges, 2);
  assert.equal(under.length, 2);
  assert.ok(under[0].weight >= under[1].weight);
  assert.equal(under[0].fromId, 'part:tests');
});

test('the arrow keys reach every piece, and lead back', () => {
  for (const id of [ROOT, 'part:tests', 'part:web']) {
    const boxes = layLevel(build([chat('c-1')]), id).filter((b) => b.piece);
    const first = nextPiece(boxes, null, 'right')!;
    const seen = new Set([first]);
    const todo = [first];
    while (todo.length > 0) {
      const at = todo.pop()!;
      for (const way of ['left', 'right', 'up', 'down'] as const) {
        const to = nextPiece(boxes, at, way);
        if (!to || seen.has(to)) continue;
        seen.add(to);
        todo.push(to);
      }
    }
    assert.equal(seen.size, boxes.length, `${id}: ${boxes.filter((b) => !seen.has(b.node.id)).map((b) => b.label)}`);
    const here = boxes.find((b) => b.node.id === first)!;
    const right = nextPiece(boxes, first, 'right');
    if (right) assert.ok(boxes.find((b) => b.node.id === right)!.x > here.x, 'right leads to the right');
  }
});

test('a name in capitals gets the room it needs', () => {
  assert.ok(nameWidth('OVERNIGHT_BENCHMARK.md') > nameWidth('overnight_benchmark.md') * 1.12);
});

test('the Files map keeps a folder of folders as one island, with its parts as terraces', () => {
  const tree = build();
  const boxes = layFilesLevel(tree, ROOT);
  const pieces = boxes.filter((b) => b.piece);
  assert.equal(pieces.some((b) => b.node.id === 'part:core/a'), false);
  const core = pieces.find((b) => b.node.id === 'part:core')!;
  assert.deepEqual(core.terraces?.map((t) => t.node.id).sort(), ['part:core/a', 'part:core/b', 'part:core/c', 'part:core/d', 'part:core/e', 'part:core/f', 'part:core/g', 'part:core/h', 'part:core/i']);
  assert.ok(boxes.some((b) => b.node.id === 'part:docs' && b.joined === ROOT));
  const land = landOf(boxes).find((p) => p.box.node.id === 'part:core')!;
  assert.ok(land.tiles.length > 9, 'the parent island holds every terrace');
  const insideCore = layFilesLevel(tree, 'part:core').filter((b) => b.piece).map((b) => b.node.id);
  assert.ok(insideCore.includes('part:core/a'));
  assert.equal(insideCore.includes('part:docs'), false);
});

test('import arrows on the Files map fold to the visible island', () => {
  const tree = build();
  const boxes = layFilesLevel(tree, ROOT);
  const links: Array<[string, string]> = [['tests/f1.py', 'core/a/f1.py'], ['tests/f2.py', 'core/a/f2.py'], ['docs/f1.py', 'web/f0.py']];
  const edges = visibleLinksAtLevel(tree, boxes, links);
  assert.ok(edges.some((e) => e.fromId === 'part:tests' && e.toId === 'part:core' && e.weight === 2));
  assert.equal(edges.some((e) => e.toId === 'part:core/a'), false);
});

