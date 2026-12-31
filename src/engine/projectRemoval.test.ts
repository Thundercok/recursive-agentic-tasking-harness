import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  deleteConfirmText,
  deleteToast,
  planProjectRemoval,
  removeProjectConfirmText,
  removeProjectToast,
  transcriptAlsoTrashKeys,
  transcriptTrashKey,
  unbinToast,
} from './projectRemoval';
import { mapLineJobToWorkNode } from './workGraph';

test('a chat is trashed by its archive key, else by its log key from the line, never by a worknode key', () => {
  assert.equal(transcriptTrashKey({ archiveKey: 'claude:abc', conversationId: 'x' }), 'claude:abc');
  assert.equal(transcriptTrashKey({ conversationId: 'gemini:42' }), 'gemini:42');
  // A RAT chat's log is sessions/<folder>_<hash>/<chat>.jsonl: the Desk's own "conv-…" id names no file
  assert.equal(transcriptTrashKey({ conversationId: 'conv-mjx1a2-abcde' }), null);
  assert.equal(
    transcriptTrashKey({
      conversationId: 'conv-mjx1a2-abcde',
      transcriptKey: 'rat_state:sessions/proj_ff6d1255/c-1a2b3c.jsonl',
    }),
    'rat_state:sessions/proj_ff6d1255/c-1a2b3c.jsonl'
  );
  assert.equal(transcriptTrashKey({}), null);
});

test("the line's transcriptKey reaches the chat's node, so Delete sends it", () => {
  const node = mapLineJobToWorkNode(
    {
      id: 'c-1a2b3c',
      project: 'proj',
      title: 'Fix the flaky test',
      agent: 'rat',
      step: 'you',
      state: 'finished',
      note: '',
      summary: '',
      minutes: 3,
      transcriptKey: 'rat_state:sessions/proj_ff6d1255/c-1a2b3c.jsonl',
    },
    0
  );
  assert.equal(transcriptTrashKey(node), 'rat_state:sessions/proj_ff6d1255/c-1a2b3c.jsonl');
});

test('unbin says what became of a transcript Delete had moved to the Trash', () => {
  assert.equal(unbinToast('A'), 'Unbinned "A".');
  assert.match(unbinToast('A', 'restored'), /back from the Trash/);
  assert.match(unbinToast('A', 'gone'), /no longer in the Trash/);
  assert.match(unbinToast('A', 'kept'), /copy in the Trash stays/);
  assert.match(unbinToast('A', 'nowhere'), /no longer there, so it stays in the Trash/);
});

test('removing a project hides and unpins it, trashes its chats and opens another project', () => {
  const nodes = [
    { id: 'a', title: 'A', repoId: 'p1', conversationId: 'c1' },
    { id: 'stack', title: '3 steps', repoId: 'p1', isCollapsedStack: true },
  ];
  const plan = planProjectRemoval({
    repoId: 'p1',
    nodes,
    hiddenRepos: ['old'],
    pinnedPlates: ['p1', 'p2'],
    activeRepoId: 'p1',
    repoIds: ['_inbox', 'Github', 'p1', 'old', 'p2'],
  });
  assert.deepEqual(plan.nodes.map((n) => n.id), ['a']);
  assert.deepEqual(plan.hiddenRepos, ['old', 'p1']);
  assert.deepEqual(plan.pinnedPlates, ['p2']);
  assert.equal(plan.nextActiveRepoId, 'p2');
});

test('removing a project that is not open leaves the view alone; with nothing left it opens Projects', () => {
  const base = { nodes: [], hiddenRepos: [], pinnedPlates: [], repoIds: ['p1', 'p2'] };
  assert.equal(planProjectRemoval({ ...base, repoId: 'p1', activeRepoId: 'p2' }).nextActiveRepoId, null);
  assert.equal(
    planProjectRemoval({ ...base, repoId: 'p1', activeRepoId: 'p1', repoIds: ['_inbox', 'p1'] }).nextActiveRepoId,
    'Github'
  );
});

test('the question says the chats go to the Trash and the repo files stay', () => {
  const text = removeProjectConfirmText('rat', 2);
  assert.match(text, /Remove "rat" from the Desk\?/);
  assert.match(text, /2 chats move to the Trash/);
  assert.match(text, /repo's own files stay untouched/);
  assert.match(removeProjectConfirmText('x', 1), /Its 1 chat moves to the Trash/);
  assert.match(
    removeProjectConfirmText('x', 3, [undefined, 'claude', 'antigravity']),
    /Its 3 chats move to the Trash, with the Claude Code transcripts and Antigravity conversations' folders\. The repo/
  );
  assert.equal(removeProjectToast('rat', 2, 1), 'Removed "rat" from the Desk; 2 chats moved to the Trash; 1 chat binned, transcript not moved.');
  assert.equal(removeProjectToast('rat', 0, 0), 'Removed "rat" from the Desk.');
});

test('the project menu offers "Remove project from Desk…"', () => {
  const src = fs.readFileSync(path.resolve(import.meta.dirname, '..', 'hooks', 'useWorkspaceTreeNav.ts'), 'utf8');
  assert.match(src, /label: 'Remove project from Desk…'/);
  assert.match(src, /removeProjectFromDesk\(item\.repoId, item\.label\)/);
});

test("a Claude Code or Antigravity chat is trashed by its transcript's key from the line, with its other transcripts", () => {
  const node = mapLineJobToWorkNode(
    {
      id: 'claude:25482047-aaaa',
      project: 'app',
      title: 'Fix the view',
      agent: 'Claude Code',
      step: 'you',
      state: 'finished',
      note: '',
      summary: '',
      minutes: 3,
      archived: true,
      source: 'claude',
      transcriptKey: 'claude:-home-u-app--claude-worktrees-x/25482047-aaaa.jsonl',
      transcriptAlsoKeys: ['claude:-home-u-app/25482047-aaaa.jsonl'],
    },
    0
  );
  assert.equal(transcriptTrashKey(node), 'claude:-home-u-app--claude-worktrees-x/25482047-aaaa.jsonl');
  assert.deepEqual(transcriptAlsoTrashKeys(node), ['claude:-home-u-app/25482047-aaaa.jsonl']);
  assert.deepEqual(transcriptAlsoTrashKeys({}), []);
});

test("Delete's question names the app whose transcript moves, and its toast never says an app chat has none", () => {
  assert.match(deleteConfirmText({ title: 'A' }), /The chat leaves the Desk and moves to the Trash/);
  assert.match(deleteConfirmText({ title: 'A', source: 'claude' }), /This moves the Claude Code transcript to the Trash/);
  assert.match(deleteConfirmText({ title: 'A', source: 'antigravity' }), /This moves the Antigravity conversation's folder to the Trash/);
  assert.equal(deleteToast({ title: 'A' }, { moved: true }), 'Moved "A" to Trash.');
  assert.equal(deleteToast({ title: 'A', source: 'claude' }, { moved: true }), 'Moved "A" to Trash, with its Claude Code transcript.');
  assert.match(deleteToast({ title: 'A' }, { moved: false, reason: 'no_transcript' }), /has no transcript yet/);
  const app = deleteToast({ title: 'A', source: 'claude' }, { moved: false, reason: 'no_transcript' });
  assert.doesNotMatch(app, /has no transcript/);
  assert.match(app, /Claude Code transcript was not found/);
  assert.match(deleteToast({ title: 'A' }, { moved: false, reason: 'unreachable' }), /could not be reached/);
  assert.match(deleteToast({ title: 'A' }, { moved: false, reason: 'HTTP 503' }), /transcript stays: HTTP 503/);
});
