import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chatItems, projectsSky, treeRows, type TreeItem } from './chatTree';
import { emptyCounts, hasChat, type LineJob } from './line';
import { buildWorkGraphWorkspace, formatNodeStatusLabel, getWaitingNodesAcrossRepos, type WorkNode } from './workGraph';

const chat = (id: string, minutes = 0, more: Partial<WorkNode> = {}): { node: WorkNode } => ({
  node: { id, repoId: 'app', parentIds: [], title: id, summary: '', status: 'done', step: 'you', agent: 'claude', files: [], updatedMinutesAgo: minutes, createdOrder: 0, ...more },
});
const project = (inside: TreeItem[], node?: WorkNode): TreeItem => ({ key: 'project:app', kind: 'project', repoId: 'app', label: 'app', node, inside });
const projects = (...inside: TreeItem[]): TreeItem => ({ key: 'projects', kind: 'projects', repoId: 'Github', label: 'Projects', inside });
const show = (root: TreeItem, flipped: string[] = [], all: string[] = []) =>
  treeRows(root, new Set(flipped), new Set(all)).map((r) => `${'  '.repeat(r.depth)}${r.more ? `+${r.more}` : r.item.label}${r.mark ? ` (${r.mark})` : ''}`);

test('chats stand in chats, as deep as they go, and a folded one says what is inside it', () => {
  const chats = [chat('a', 1), chat('b', 2, { openedBy: 'a' }), chat('c', 3, { openedBy: 'b', status: 'needs_you' })];
  const root = projects(project(chatItems(chats)));
  assert.deepEqual(show(root), ['Projects', '  app', '    a (waiting)']);
  assert.deepEqual(show(root, ['chat:app:a', 'chat:app:b']), ['Projects', '  app', '    a', '      b', '        c (waiting)']);
  assert.deepEqual(show(root, ['projects']), ['Projects (waiting)']);
});

test('what waits for the user comes first, then the newest; pinned ones before both', () => {
  const chats = [chat('old', 90), chat('new', 1), chat('asks', 200, { status: 'needs_you' }), chat('kept', 500)];
  assert.deepEqual(chatItems(chats, ['kept']).map((i) => i.label), ['kept', 'asks', 'new', 'old']);
});

test('the parts of a job read in the order they were given', () => {
  const [job] = chatItems([chat('job', 0), chat('second', 1, { openedBy: 'job' }), chat('first', 2, { openedBy: 'job' })]);
  assert.deepEqual(job.inside.map((i) => i.label), ['first', 'second']);
});

test('six chats, then a row for the others that does not hide a running one', () => {
  const chats = Array.from({ length: 8 }, (_, i) => chat(`c${i}`, i, i === 7 ? { status: 'running' } : {}));
  const root = project(chatItems(chats));
  assert.deepEqual(show(root).slice(-2), ['  c5', '  +2 (running)']);
  assert.equal(show(root, [], ['project:app']).length, 9);
});

test('chats that name each other as their opener are still listed, once', () => {
  const items = chatItems([chat('a', 1, { openedBy: 'b' }), chat('b', 2, { openedBy: 'a' })]);
  const names = (list: TreeItem[]): string[] => list.flatMap((i) => [i.label, ...names(i.inside)]);
  assert.deepEqual(names(items).sort(), ['a', 'b']);
});

const job = (id: string, title: string, more: Partial<LineJob & { empty: boolean }> = {}): LineJob & { empty?: boolean } => ({
  id, title, project: 'app', agent: 'claude', step: 'you', state: 'finished', note: '', summary: '', minutes: 1, ...more,
});
const build = (home: LineJob & { empty?: boolean }, conversations: Parameters<typeof buildWorkGraphWorkspace>[0]['conversations'] = []) =>
  buildWorkGraphWorkspace({
    sampleRepos: [],
    liveAvailable: true,
    conversations,
    lineData: { available: true, projects: [{ project: 'app', counts: emptyCounts(), jobs: [job('c-1', 'Fix it')], home }] },
  });

test("a project's own chat is beside its chats, not among them, and its question waits for the user", () => {
  const space = build(job('home-app', 'app', { state: 'needs_you', question: 'Which one?' }));
  assert.deepEqual(space.repos[0].nodes.map((n) => n.id), ['c-1']);
  assert.equal(space.repos[0].home?.needsYouQuestion, 'Which one?');
  assert.deepEqual(getWaitingNodesAcrossRepos(space).map((w) => w.node.id), ['home-app']);
});

test('the talk of another chat in the project is not taken for the home chat', () => {
  const now = new Date().toISOString();
  const talk = { id: 'conv-1', projectId: 'p', title: '[app] Fix it', archived: false, createdAt: now, updatedAt: now,
    messages: [{ id: 'm', role: 'assistant' as const, content: 'x', createdAt: now, streaming: true }] };
  const [repo] = build(job('home-app', 'app', { empty: true }), [talk]).repos;
  assert.equal(repo.home?.status, 'done');
  assert.equal(formatNodeStatusLabel(repo.home!), 'New');
  assert.equal(repo.nodes[0].status, 'running');
});

test("the project's own chat counts as a chat RAT has, also before anything was said in it", () => {
  const line = { available: true, projects: [{ project: 'app', counts: emptyCounts(), jobs: [job('c-1', 'Fix it')], home: job('home-app', 'app', { empty: true }) }] };
  assert.deepEqual(['home-app', 'c-1', 'c-2'].map((id) => hasChat(line, id)), [true, true, false]);
});

test('Projects is drawn with each project as a planet and its most pressing chats around it', () => {
  const inside = [chat('d1', 1), chat('d2', 2), chat('d3', 3), chat('run', 9, { status: 'running', files: [{ path: 'README.md' }] })];
  const home = chat('home-app', 0).node;
  const empty: TreeItem = { ...project([], chat('home-b', 0).node), key: 'project:b', repoId: 'b', label: 'b' };
  const { chats, about, items } = projectsSky(projects(project(chatItems(inside), home), empty, ...chatItems([chat('own', 5)])));
  assert.deepEqual(chats.map((c) => [c.node.title, c.node.openedBy ?? '', c.says ?? '', c.node.status]), [
    ['app', '', '1 running', 'running'], ['run', 'home-app', '', 'running'], ['d1', 'home-app', '', 'done'],
    ['b', '', 'no chats yet', 'done'], ['own', '', '', 'done'],
  ]);
  assert.equal(about, '2 projects · 5 chats');
  assert.ok(chats.every((c) => c.node.files.length === 0));
  assert.equal(items.get('home-app')?.repoId, 'app');
});
