/**
 * Deterministic stub RepoGraph payloads, file symbol trees (`InsideFile`), and static import
 * edges (`links`) so the Files HexMap works richly out of the box when RAT core is offline
 * or when browsing sample projects. Live `/api/rat/repo-graph` data always takes precedence.
 */
import type { InsideFile, RepoGraphPayload } from './hexMap';
import type { WorkNode } from './workGraph';

interface StubProjectBundle {
  graph: (nowSec: number) => RepoGraphPayload;
  insides: Record<string, readonly InsideFile[]>;
}

const hoursAgo = (nowSec: number, h: number) => Math.round(nowSec - h * 3600);

const STUB_PROJECTS: Record<string, StubProjectBundle> = {
  rat: {
    graph: (now) => ({
      available: true,
      project: 'rat',
      about: 'Recursive agentic tasking harness — CLI engine, retry policy, AST token diet, and worktree runner.',
      explained: true,
      parts: [
        {
          id: 'rat',
          label: 'rat',
          parent: null,
          about: 'Core harness engine, CLI entry, retry policy & AST token diet',
          fileCount: 7,
          files: [
            ['rat/cli.py', hoursAgo(now, 0.2), 5, 'Main CLI dispatch, argument parsing, and exit code gate'],
            ['rat/retry.py', hoursAgo(now, 0.4), 4, 'Exit-124 jittered retry vs OOM-137 compact recovery policy'],
            ['rat/exit_codes.py', hoursAgo(now, 0.8), 3, 'Deterministic exit code contract (0 ok, 2 usage, 3 rule gate)'],
            ['rat/context.py', hoursAgo(now, 2.1), 4, 'Sliding prompt replay window and context cap manager'],
            ['rat/slicer.py', hoursAgo(now, 2.5), 4, 'AST symbol outliner that trims untouched files for token diet'],
            ['rat/worktree.py', hoursAgo(now, 14), 3, 'Isolated git worktree sandbox manager and lock cleanup'],
            ['rat/repo_graph.py', hoursAgo(now, 1.4), 4, 'Static import graph builder and folder-level file inventory'],
          ],
          last: { subject: 'Split exit-124 retry from OOM-137 recovery', at: hoursAgo(now, 0.2) },
        },
        {
          id: 'tests',
          label: 'tests',
          parent: null,
          about: 'Proof suites for retry timing, CLI exit codes & repo graph',
          fileCount: 3,
          files: [
            ['tests/test_retry.py', hoursAgo(now, 0.5), 3, 'Injected-clock deterministic tests for RetryPolicy (<20ms)'],
            ['tests/test_cli_exit.py', hoursAgo(now, 0.9), 2, 'Verifies exit 2 for invalid flags and exit 3 for rule gates'],
            ['tests/test_repo_graph.py', hoursAgo(now, 4), 2, 'Static AST import extraction and part grouping assertions'],
          ],
          last: { subject: 'Add deterministic RetryPolicy clock proof test', at: hoursAgo(now, 0.5) },
        },
        {
          id: 'docs',
          label: 'docs',
          parent: null,
          about: 'Queue architecture, exit contracts & developer guides',
          fileCount: 2,
          files: [
            ['docs/queue.md', hoursAgo(now, 1.8), 2, 'Worktree queues, file-collision ordering & retry recovery'],
            ['README.md', hoursAgo(now, 26), 2, 'Quickstart, agent lanes, and zero-token rule gates'],
          ],
          last: { subject: 'Document worktree queue and exit-124 recovery', at: hoursAgo(now, 1.8) },
        },
        {
          id: 'bench',
          label: 'bench',
          parent: null,
          about: 'Token-diet prompt compression benchmarks across 14 repos',
          fileCount: 1,
          files: [
            ['bench/token_diet.py', hoursAgo(now, 96), 2, 'Measures AST outline savings across reference repositories'],
          ],
          last: { subject: 'Record 58% median prompt reduction across 14 repos', at: hoursAgo(now, 96) },
        },
      ],
      links: [
        ['rat/cli.py', 'rat/retry.py'],
        ['rat/cli.py', 'rat/exit_codes.py'],
        ['rat/cli.py', 'rat/context.py'],
        ['rat/cli.py', 'rat/worktree.py'],
        ['rat/context.py', 'rat/slicer.py'],
        ['rat/retry.py', 'rat/context.py'],
        ['rat/repo_graph.py', 'rat/slicer.py'],
        ['tests/test_retry.py', 'rat/retry.py'],
        ['tests/test_cli_exit.py', 'rat/exit_codes.py'],
        ['tests/test_cli_exit.py', 'rat/cli.py'],
        ['tests/test_repo_graph.py', 'rat/repo_graph.py'],
        ['bench/token_diet.py', 'rat/slicer.py'],
        ['bench/token_diet.py', 'rat/context.py'],
      ],
    }),
    insides: {
      'rat/cli.py': [
        { id: 'rat/cli.py:main', parent: 'rat/cli.py', label: 'main', about: 'Entry point parsing argv and dispatching agent turns' },
        { id: 'rat/cli.py:run_command', parent: 'rat/cli.py', label: 'run_command', about: 'Executes a turn inside a worktree with RetryPolicy' },
        { id: 'rat/cli.py:handle_oom_recovery', parent: 'rat/cli.py', label: 'handle_oom_recovery', about: 'Compacts context on SIGKILL (137) without blind sleep' },
        { id: 'rat/cli.py:format_gate_report', parent: 'rat/cli.py', label: 'format_gate_report', about: 'Prints rule-gate failures before returning exit 3' },
        { id: 'rat/cli.py:build_parser', parent: 'rat/cli.py', label: 'build_parser', about: 'CLI flags for lane, mode, effort, and check-only runs' },
      ],
      'rat/retry.py': [
        { id: 'rat/retry.py:RetryPolicy', parent: 'rat/retry.py', label: 'RetryPolicy', about: 'Controls transient timeout retry vs OOM bailout' },
        { id: 'rat/retry.py:RetryPolicy.should_retry', parent: 'rat/retry.py:RetryPolicy', label: 'should_retry', about: 'Retries exit 124 once; rejects exit 137 immediately' },
        { id: 'rat/retry.py:RetryPolicy.sleep_delay', parent: 'rat/retry.py:RetryPolicy', label: 'sleep_delay', about: 'Computes 1.5s * attempt using injected clock jitter' },
        { id: 'rat/retry.py:default_clock', parent: 'rat/retry.py', label: 'default_clock', about: 'Production sleep clock replaced by fake clock in tests' },
      ],
      'rat/exit_codes.py': [
        { id: 'rat/exit_codes.py:resolve_exit_code', parent: 'rat/exit_codes.py', label: 'resolve_exit_code', about: 'Maps TurnResult to 0, 1, 2 (usage), or 3 (rule gate)' },
        { id: 'rat/exit_codes.py:EXIT_RULE_GATE', parent: 'rat/exit_codes.py', label: 'EXIT_RULE_GATE', about: 'Constant 3 signalling deterministic rule gate stop' },
        { id: 'rat/exit_codes.py:EXIT_USAGE', parent: 'rat/exit_codes.py', label: 'EXIT_USAGE', about: 'Constant 2 reserved for invalid CLI arguments' },
      ],
      'rat/context.py': [
        { id: 'rat/context.py:ContextWindow', parent: 'rat/context.py', label: 'ContextWindow', about: 'Caps replay turns and triggers AST outline compaction' },
        { id: 'rat/context.py:trim_replay_history', parent: 'rat/context.py', label: 'trim_replay_history', about: 'Keeps recent turns verbatim and distills older context' },
        { id: 'rat/context.py:estimate_tokens', parent: 'rat/context.py', label: 'estimate_tokens', about: 'Zero-network token budget estimator for turn payloads' },
        { id: 'rat/context.py:compact_after_oom', parent: 'rat/context.py', label: 'compact_after_oom', about: 'Reduces untouched files to <35k outline budget' },
      ],
      'rat/slicer.py': [
        { id: 'rat/slicer.py:outline_python_ast', parent: 'rat/slicer.py', label: 'outline_python_ast', about: 'Extracts class and function signatures via stdlib ast' },
        { id: 'rat/slicer.py:slice_symbol_range', parent: 'rat/slicer.py', label: 'slice_symbol_range', about: 'Returns only touched line spans with surrounding context' },
        { id: 'rat/slicer.py:extract_imports', parent: 'rat/slicer.py', label: 'extract_imports', about: 'Resolves local module imports for the static repo graph' },
        { id: 'rat/slicer.py:SurgicalDiet', parent: 'rat/slicer.py', label: 'SurgicalDiet', about: 'Orchestrates 58% median prompt compression' },
      ],
      'rat/worktree.py': [
        { id: 'rat/worktree.py:WorktreePool', parent: 'rat/worktree.py', label: 'WorktreePool', about: 'Creates per-branch isolated worktrees under .rat/' },
        { id: 'rat/worktree.py:acquire_file_lock', parent: 'rat/worktree.py', label: 'acquire_file_lock', about: 'Detects colliding edits on shared files like rat/cli.py' },
        { id: 'rat/worktree.py:prune_stale_trees', parent: 'rat/worktree.py', label: 'prune_stale_trees', about: 'Sweeps unlocked sandboxes older than 7 days' },
      ],
      'rat/repo_graph.py': [
        { id: 'rat/repo_graph.py:build_repo_graph', parent: 'rat/repo_graph.py', label: 'build_repo_graph', about: 'Scans repo folders, timestamps, and static imports' },
        { id: 'rat/repo_graph.py:inspect_file_symbols', parent: 'rat/repo_graph.py', label: 'inspect_file_symbols', about: 'Parses classes and functions inside a selected file' },
        { id: 'rat/repo_graph.py:resolve_import_links', parent: 'rat/repo_graph.py', label: 'resolve_import_links', about: 'Builds [from, to] static dependency edges' },
        { id: 'rat/repo_graph.py:group_parts', parent: 'rat/repo_graph.py', label: 'group_parts', about: 'Rolls nested folders into navigable hexagon parts' },
      ],
      'tests/test_retry.py': [
        { id: 'tests/test_retry.py:test_timeout_retries_once', parent: 'tests/test_retry.py', label: 'test_timeout_retries_once', about: 'Verifies exit 124 retries with injected jitter clock' },
        { id: 'tests/test_retry.py:test_oom_no_backoff', parent: 'tests/test_retry.py', label: 'test_oom_no_backoff', about: 'Ensures exit 137 skips sleep and triggers compaction' },
        { id: 'tests/test_retry.py:FakeClock', parent: 'tests/test_retry.py', label: 'FakeClock', about: 'Zero-latency clock double for deterministic timing assertions' },
      ],
      'tests/test_cli_exit.py': [
        { id: 'tests/test_cli_exit.py:test_rule_gate_exit_code', parent: 'tests/test_cli_exit.py', label: 'test_rule_gate_exit_code', about: 'Asserts check-only rule gate returns exit code 3' },
        { id: 'tests/test_cli_exit.py:test_argparse_error_stays_exit_2', parent: 'tests/test_cli_exit.py', label: 'test_argparse_error_stays_exit_2', about: 'Guards POSIX exit 2 on unknown CLI flags' },
      ],
    },
  },

  'beauty-ai-consultant': {
    graph: (now) => ({
      available: true,
      project: 'beauty-ai-consultant',
      about: 'INCI skincare ingredient resolver, literature citation engine, and cosmetic claim compliance rules.',
      explained: true,
      parts: [
        {
          id: 'src/inci',
          label: 'inci',
          parent: null,
          about: 'INCI dictionary lookup and trade synonym normalization',
          fileCount: 2,
          files: [
            ['src/inci/resolver.ts', hoursAgo(now, 2), 3, 'Deterministic INCI resolver with synonym fallback'],
            ['src/inci/resolver.test.ts', hoursAgo(now, 2.2), 2, 'Unit assertions for EU CosIng ingredient lookups'],
          ],
          last: { subject: 'Validate deterministic INCI synonym fallback', at: hoursAgo(now, 2) },
        },
        {
          id: 'src/routine',
          label: 'routine',
          parent: null,
          about: 'Routine builder and verifiable literature footnote renderer',
          fileCount: 2,
          files: [
            ['src/routine/citations.ts', hoursAgo(now, 1.1), 3, 'Attaches peer-reviewed citations to routine cards'],
            ['src/routine/builder.ts', hoursAgo(now, 18), 2, 'Assembles AM/PM cosmetic routine steps'],
          ],
          last: { subject: 'Attach verifiable literature citations', at: hoursAgo(now, 1.1) },
        },
        {
          id: 'rules',
          label: 'rules',
          parent: null,
          about: 'Zero-token claim lint definitions rejecting medical phrasing',
          fileCount: 1,
          files: [
            ['rules/claims.json', hoursAgo(now, 1.4), 2, 'Disallowed clinical cure terms and approved cosmetic phrasing'],
          ],
          last: { subject: 'Block unverified medical claims', at: hoursAgo(now, 1.4) },
        },
        {
          id: 'docs',
          label: 'docs',
          parent: null,
          about: 'Public cosmetic claims boundary and README policy',
          fileCount: 2,
          files: [
            ['docs/claims.md', hoursAgo(now, 0.3), 2, 'Permitted cosmetic appearance claims vs clinical boundaries'],
            ['README.md', hoursAgo(now, 0.3), 2, 'Project overview and INCI citation summary'],
          ],
          last: { subject: 'Update cosmetic claims documentation', at: hoursAgo(now, 0.3) },
        },
      ],
      links: [
        ['src/routine/citations.ts', 'src/inci/resolver.ts'],
        ['src/routine/builder.ts', 'src/inci/resolver.ts'],
        ['src/routine/builder.ts', 'src/routine/citations.ts'],
        ['src/routine/citations.ts', 'rules/claims.json'],
        ['src/inci/resolver.test.ts', 'src/inci/resolver.ts'],
      ],
    }),
    insides: {
      'src/inci/resolver.ts': [
        { id: 'src/inci/resolver.ts:resolveInciName', parent: 'src/inci/resolver.ts', label: 'resolveInciName', about: 'Normalizes trade names to canonical INCI entries' },
        { id: 'src/inci/resolver.ts:lookupCosIng', parent: 'src/inci/resolver.ts', label: 'lookupCosIng', about: 'Looks up EU CosIng safety and function metadata' },
        { id: 'src/inci/resolver.ts:InciEntry', parent: 'src/inci/resolver.ts', label: 'InciEntry', about: 'Typed record for ingredient concentration & notes' },
      ],
      'src/routine/citations.ts': [
        { id: 'src/routine/citations.ts:attachCitations', parent: 'src/routine/citations.ts', label: 'attachCitations', about: 'Wires verifiable footnotes onto routine recommendations' },
        { id: 'src/routine/citations.ts:lintCosmeticClaims', parent: 'src/routine/citations.ts', label: 'lintCosmeticClaims', about: 'Enforces rules/claims.json before output' },
      ],
    },
  },

  'discrete-messenger': {
    graph: (now) => ({
      available: true,
      project: 'discrete-messenger',
      about: 'End-to-end encrypted double-ratchet messaging engine with offline replay and reconnect resilience.',
      explained: true,
      parts: [
        {
          id: 'crypto',
          label: 'crypto',
          parent: null,
          about: 'Double-ratchet session state and signed prekey rotation',
          fileCount: 2,
          files: [
            ['crypto/session.ts', hoursAgo(now, 0.1), 4, 'Ratchet chain preservation across reconnects & epoch rotation'],
            ['crypto/prekeys.ts', hoursAgo(now, 9), 3, '24h signed prekey generation and per-device expiry jitter'],
          ],
          last: { subject: 'Verify ratchet key rotation on reconnect', at: hoursAgo(now, 0.1) },
        },
        {
          id: 'tests',
          label: 'tests',
          parent: null,
          about: 'Offline queue replay and 500-drop reconnect soak suites',
          fileCount: 2,
          files: [
            ['tests/offline_replay.test.ts', hoursAgo(now, 0.2), 2, 'Verifies queued messages decrypt cleanly after reconnect'],
            ['tests/soak_reconnect.test.ts', hoursAgo(now, 0.3), 2, 'Simulates 500 rapid socket drops without key desync'],
          ],
          last: { subject: 'Add offline queue replay proof test', at: hoursAgo(now, 0.2) },
        },
      ],
      links: [
        ['crypto/session.ts', 'crypto/prekeys.ts'],
        ['tests/offline_replay.test.ts', 'crypto/session.ts'],
        ['tests/soak_reconnect.test.ts', 'crypto/session.ts'],
      ],
    }),
    insides: {
      'crypto/session.ts': [
        { id: 'crypto/session.ts:onSocketReconnect', parent: 'crypto/session.ts', label: 'onSocketReconnect', about: 'Rotates signed prekey only on epoch expiry or decrypt error' },
        { id: 'crypto/session.ts:RatchetSession', parent: 'crypto/session.ts', label: 'RatchetSession', about: 'Holds root, sending, and receiving chain keys' },
        { id: 'crypto/session.ts:decryptQueuedEnvelope', parent: 'crypto/session.ts', label: 'decryptQueuedEnvelope', about: 'Replays out-of-order offline frames safely' },
      ],
    },
  },
};

/**
 * Returns a deterministic stub RepoGraphPayload for known sample projects,
 * or synthesizes a clean folder/file graph directly from a project's chats when offline.
 */
export function getSampleRepoGraph(
  project: string,
  chats: ReadonlyArray<{ node: WorkNode }> = [],
  nowSec = Date.now() / 1000
): RepoGraphPayload | null {
  if (!project || project === '_inbox' || project === 'Github') return null;
  const preset = STUB_PROJECTS[project];
  if (preset) return preset.graph(nowSec);

  // Generic deterministic fallback from the project's chats so any stub/offline repo still renders in Files mode
  const byFolder = new Map<string, Array<{ path: string; at: number }>>();
  const seen = new Set<string>();
  const fileGroups: string[][] = [];

  for (const { node } of chats) {
    const nodePaths: string[] = [];
    for (const f of node.files ?? []) {
      if (!f.path) continue;
      nodePaths.push(f.path);
      if (seen.has(f.path)) continue;
      seen.add(f.path);
      const slash = f.path.lastIndexOf('/');
      const folder = slash > 0 ? f.path.slice(0, slash) : 'root';
      const arr = byFolder.get(folder) ?? [];
      arr.push({ path: f.path, at: Math.round(nowSec - node.updatedMinutesAgo * 60) });
      byFolder.set(folder, arr);
    }
    if (nodePaths.length >= 2) fileGroups.push(nodePaths);
  }

  if (byFolder.size === 0) return null;

  const parts: NonNullable<RepoGraphPayload['parts']> = [];
  for (const [folder, items] of [...byFolder.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const latest = Math.max(...items.map((i) => i.at));
    parts.push({
      id: folder === 'root' ? '' : folder,
      label: folder === 'root' ? project : folder.slice(folder.lastIndexOf('/') + 1),
      parent: null,
      about: `${items.length} tracked file${items.length === 1 ? '' : 's'}`,
      fileCount: items.length,
      files: items.map((i) => [i.path, i.at, 0]),
      last: { subject: 'Recent agent activity', at: latest },
    });
  }

  const links: Array<[string, string]> = [];
  const linkKeys = new Set<string>();
  for (const group of fileGroups) {
    for (let i = 0; i < group.length - 1; i++) {
      const a = group[i];
      const b = group[i + 1];
      const key = `${a}->${b}`;
      if (a !== b && !linkKeys.has(key)) {
        linkKeys.add(key);
        links.push([a, b]);
      }
    }
  }

  return {
    available: true,
    project,
    about: `Sample workspace map for ${project}`,
    explained: true,
    parts,
    links,
  };
}

/** Deterministic stub symbols (`InsideFile[]`) when drilling into a file hexagon offline. */
export function getSampleFileInsides(project: string, filePath: string): readonly InsideFile[] {
  return STUB_PROJECTS[project]?.insides[filePath] ?? [];
}
