import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildFieldNote,
  buildWikiBreadcrumbs,
  createWikiHistory,
  currentWikiTarget,
  extractCodeOutlineAndDocstring,
  pushWikiTarget,
  saysOnce,
  wikiGoBack,
  wikiGoForward,
} from './fieldNotes';
import type { RepoGraphPayload } from './hexMap';
import type { WorkNode } from './workGraph';

test('extractCodeOutlineAndDocstring extracts Python, TypeScript, and Markdown outlines at 0 tokens', () => {
  const py = `"""Retry scheduler with fake clock."""

class RetryPolicy:
    """Bounded exponential backoff."""
    def compute_delay(self, attempt: int) -> float:
        return 1.0

def should_retry(code: int) -> bool:
    """Skip OOM 137."""
    return code == 124
`;
  const pyRes = extractCodeOutlineAndDocstring(py, 'rat/retry.py');
  assert.match(pyRes.docstring, /Retry scheduler/);
  assert.equal(pyRes.outline.length, 2);
  assert.equal(pyRes.outline[0].name, 'RetryPolicy');
  assert.equal(pyRes.outline[0].kind, 'class');
  assert.equal(pyRes.outline[1].name, 'should_retry');
  assert.match(pyRes.outline[1].snippet ?? '', /def should_retry/);

  const md = `# Architecture

Overview paragraph here.

## Worker Loop
Runs do, check, fix, prove.

### Collision Guard
Blocks parallel edits to the same file.
`;
  const mdRes = extractCodeOutlineAndDocstring(md, 'README.md');
  assert.equal(mdRes.docstring, 'Overview paragraph here.');
  assert.equal(mdRes.outline.length, 3);
  assert.equal(mdRes.outline[1].name, 'Worker Loop');
  assert.equal(mdRes.outline[1].doc, 'Runs do, check, fix, prove.');
});

test('wiki navigation history supports push, dedupe, back, forward, and breadcrumbs', () => {
  let h = createWikiHistory({ kind: 'project', repoId: 'rat', label: 'rat' });
  h = pushWikiTarget(h, { kind: 'file', repoId: 'rat', filePath: 'rat/retry.py', partId: 'rat', label: 'retry.py' });
  // Consecutive duplicate is ignored
  h = pushWikiTarget(h, { kind: 'file', repoId: 'rat', filePath: 'rat/retry.py', partId: 'rat', label: 'retry.py' });
  assert.equal(h.stack.length, 2);

  h = pushWikiTarget(h, { kind: 'file', repoId: 'rat', filePath: 'tests/test_retry.py', partId: 'tests' });
  assert.equal(h.index, 2);

  h = wikiGoBack(h);
  assert.equal(currentWikiTarget(h)?.filePath, 'rat/retry.py');
  const crumbs = buildWikiBreadcrumbs(currentWikiTarget(h)!, 'rat');
  assert.deepEqual(
    crumbs.map((c) => c.label),
    ['rat', 'rat', 'retry.py']
  );

  h = wikiGoForward(h);
  assert.equal(currentWikiTarget(h)?.filePath, 'tests/test_retry.py');
});

test('badges and pictures at the top of a README are not what it says', () => {
  const md = '<p align="center"><img src="a.png"></p>\n\n# RAT\n\n[![CI](x.svg)](y)\n\n> [!NOTE]\n\nA harness for [agents](https://example.com).\n';
  assert.equal(extractCodeOutlineAndDocstring(md, 'README.md').docstring, 'A harness for agents.');
});

test('what is said twice stands once, and never not at all', () => {
  assert.deepEqual(saysOnce(['Sends the prompt', 'Sends the prompt.', undefined]), ['Sends the prompt.']);
  assert.deepEqual(saysOnce(['Sends the prompt…', 'Sends the prompt and waits.', 'A README.']), ['Sends the prompt and waits.', 'A README.']);
  assert.deepEqual(saysOnce(['', undefined]), []);
});

test('a note holds only what the project says: nothing is filled in', () => {
  const graph: RepoGraphPayload = {
    available: true,
    project: 'app',
    parts: [
      { id: 'src', label: 'Src', parent: '', about: 'The page.', fileCount: 2, files: [['src/a.ts', 1, 0, 'Starts it.'], ['src/b.ts', 1, 0]], last: { subject: '', at: 1 } },
      { id: 'lib', label: 'Lib', parent: '', about: '', fileCount: 1, files: [['lib/c.ts', 1, 0]], last: { subject: '', at: 1 } },
    ],
    links: [['src/a.ts', 'lib/c.ts'], ['src/b.ts', 'lib/c.ts'], ['src/a.ts', 'src/b.ts']],
  };
  const chat = { id: 'c1', title: 'Fix it', status: 'running', files: [{ path: 'src/a.ts' }] } as unknown as WorkNode;
  const src = buildFieldNote({ kind: 'territory', repoId: 'app', partId: 'src' }, 'app', graph, [chat]);
  assert.equal(src.about, 'The page.');
  assert.deepEqual(src.uses.map((l) => [l.label, l.count]), [['Lib', 2]]);
  assert.deepEqual(src.usedBy, []);
  assert.deepEqual(src.chats.map((c) => c.title), ['Fix it']);
  const lib = buildFieldNote({ kind: 'territory', repoId: 'app', partId: 'lib' }, 'app', graph, [chat]);
  assert.equal(lib.about, '');
  assert.deepEqual([lib.usedBy.map((l) => l.label), lib.chats], [['Src'], []]);
  const a = buildFieldNote({ kind: 'file', repoId: 'app', filePath: 'src/a.ts' }, 'app', graph, [chat]);
  assert.deepEqual([a.about, a.uses.map((l) => l.label)], ['Starts it.', ['c.ts', 'b.ts']]);
  assert.equal(buildFieldNote({ kind: 'file', repoId: 'app', filePath: 'src/b.ts' }, 'app', graph, []).about, '');
});
