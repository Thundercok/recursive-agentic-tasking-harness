import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildWikiBreadcrumbs,
  buildZeroTokenFieldNote,
  createWikiHistory,
  currentWikiTarget,
  extractCodeOutlineAndDocstring,
  pushWikiTarget,
  wikiGoBack,
  wikiGoForward,
} from './fieldNotes';
import { SAMPLE_WORK_GRAPH_REPOS } from './workGraphSample';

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

test('buildZeroTokenFieldNote builds rich project overview and file notes in sample mode', () => {
  const rat = SAMPLE_WORK_GRAPH_REPOS.find((r) => r.repoId === 'rat')!;
  const projectNote = buildZeroTokenFieldNote(
    { kind: 'project', repoId: 'rat' },
    { repoLabel: 'rat', nodes: rat.nodes }
  );
  assert.equal(projectNote.eyebrow, 'PROJECT OVERVIEW');
  assert.ok(projectNote.readmeIntro && projectNote.readmeIntro.length > 20);
  assert.ok((projectNote.pulse?.running ?? 0) > 0);
  assert.ok((projectNote.commits?.length ?? 0) >= 2);

  const fileNote = buildZeroTokenFieldNote(
    { kind: 'file', repoId: 'rat', filePath: 'rat/retry.py' },
    { repoLabel: 'rat', nodes: rat.nodes }
  );
  assert.ok((fileNote.outline?.length ?? 0) >= 2);
  assert.equal(fileNote.needsExplain, false);
});
