/**
 * Pure engine for the "Field Notes" living inline wiki reader across Projects, Files (HexMap),
 * Territories, and Chats.
 * - Zero-token first: extracts real README intros, Python/TS/MD docstrings, symbol outlines,
 *   inline code snippets, and import relationships immediately without spending LLM tokens.
 * - Immutable wiki navigation history stack (`← Back`, `→ Forward`, clickable breadcrumb trail).
 * - Sample fallbacks so sample/demo workspaces also read like a genuine living codebase wiki.
 */
import { resolveChatHealth } from './chatHealth';
import type { RepoGraphPayload } from './hexMap';
import type { ChatHealth } from './usage';
import type { WorkNode } from './workGraph';

export type FieldNoteKind = 'project' | 'territory' | 'file' | 'chat';

export interface FieldNoteTarget {
  kind: FieldNoteKind;
  repoId: string;
  /** Territory id (`partId`) when kind === 'territory'. */
  partId?: string;
  /** Relative file path when kind === 'file'. */
  filePath?: string;
  /** Chat/node id when kind === 'chat'. */
  chatId?: string;
  /** Optional display label hint before payload resolves. */
  label?: string;
}

export interface FieldNoteOutlineItem {
  id: string;
  kind: 'class' | 'function' | 'heading';
  name: string;
  line: number;
  doc?: string;
  snippet?: string;
}

export interface FieldNoteLinkChip {
  label: string;
  target: FieldNoteTarget;
  count?: number;
}

export interface FieldNoteCommit {
  hash: string;
  when: string;
  subject: string;
}

export interface FieldNoteKeyFile {
  path: string;
  name: string;
  purpose: string;
  target: FieldNoteTarget;
}

export interface FieldNotePulse {
  running: number;
  waiting: number;
  failed: number;
  done: number;
  dirty: number;
  ahead: number;
  totalTokens: number;
  estCostUsd: number;
}

export interface FieldNoteData {
  target: FieldNoteTarget;
  title: string;
  eyebrow: string;
  summary: string;
  /** True when a folder or file has no real docstring/README explanation yet (shows `Explain (cheap)`). */
  needsExplain: boolean;
  /** Optional rendered README intro markdown (for projects & documented folders). */
  readmeIntro?: string;
  pulse?: FieldNotePulse;
  hotTerritories?: FieldNoteLinkChip[];
  keyFiles?: FieldNoteKeyFile[];
  outline?: FieldNoteOutlineItem[];
  uses?: FieldNoteLinkChip[];
  usedBy?: FieldNoteLinkChip[];
  commits?: FieldNoteCommit[];
  relatedChats?: Array<{
    id: string;
    title: string;
    status: WorkNode['status'];
    target: FieldNoteTarget;
  }>;
  touchedFiles?: Array<{
    path: string;
    name: string;
    added?: number;
    removed?: number;
    target: FieldNoteTarget;
  }>;
  health?: ChatHealth | null;
}

export interface WikiHistoryState {
  stack: FieldNoteTarget[];
  index: number;
}

export function fieldNoteKey(t: FieldNoteTarget): string {
  return `${t.kind}:${t.repoId}:${t.partId ?? ''}:${t.filePath ?? ''}:${t.chatId ?? ''}`;
}

export function createWikiHistory(initial?: FieldNoteTarget | null): WikiHistoryState {
  if (!initial) return { stack: [], index: -1 };
  return { stack: [initial], index: 0 };
}

export function pushWikiTarget(state: WikiHistoryState, target: FieldNoteTarget): WikiHistoryState {
  const cur = state.index >= 0 ? state.stack[state.index] : null;
  if (cur && fieldNoteKey(cur) === fieldNoteKey(target)) {
    return state;
  }
  const truncated = state.stack.slice(0, state.index + 1);
  const nextStack = [...truncated, target].slice(-30);
  return {
    stack: nextStack,
    index: nextStack.length - 1,
  };
}

export function wikiGoBack(state: WikiHistoryState): WikiHistoryState {
  if (state.index <= 0) return state;
  return { ...state, index: state.index - 1 };
}

export function wikiGoForward(state: WikiHistoryState): WikiHistoryState {
  if (state.index < 0 || state.index >= state.stack.length - 1) return state;
  return { ...state, index: state.index + 1 };
}

export function currentWikiTarget(state: WikiHistoryState): FieldNoteTarget | null {
  return state.index >= 0 && state.index < state.stack.length ? state.stack[state.index] : null;
}

export interface WikiBreadcrumbItem {
  label: string;
  target: FieldNoteTarget;
  isCurrent: boolean;
}

export function buildWikiBreadcrumbs(target: FieldNoteTarget, repoLabel?: string): WikiBreadcrumbItem[] {
  const projectLabel = repoLabel || target.repoId;
  const projectTarget: FieldNoteTarget = { kind: 'project', repoId: target.repoId, label: projectLabel };
  if (target.kind === 'project') {
    return [{ label: projectLabel, target: projectTarget, isCurrent: true }];
  }
  const items: WikiBreadcrumbItem[] = [{ label: projectLabel, target: projectTarget, isCurrent: false }];
  if (target.kind === 'territory') {
    items.push({ label: target.label || target.partId || 'Area', target, isCurrent: true });
    return items;
  }
  if (target.kind === 'file') {
    if (target.partId) {
      items.push({
        label: target.partId,
        target: { kind: 'territory', repoId: target.repoId, partId: target.partId, label: target.partId },
        isCurrent: false,
      });
    }
    const base = target.filePath ? target.filePath.split('/').pop() || target.filePath : target.label || 'File';
    items.push({ label: base, target, isCurrent: true });
    return items;
  }
  items.push({ label: target.label || target.chatId || 'Chat', target, isCurrent: true });
  return items;
}

/**
 * Zero-token parser extracting module docstring/header comment and navigable outline
 * (classes, functions, Markdown headings + inline snippets) from source code.
 */
export function extractCodeOutlineAndDocstring(
  sourceText: string,
  filePath: string
): { docstring: string; outline: FieldNoteOutlineItem[] } {
  const lines = sourceText.replace(/\r\n/g, '\n').split('\n');
  const lower = filePath.toLowerCase();
  const isMd = lower.endsWith('.md') || lower.endsWith('.mdx');
  const isPy = lower.endsWith('.py');

  const snippetAt = (lineIdx: number, maxLines = 10): string =>
    lines.slice(lineIdx, Math.min(lines.length, lineIdx + maxLines)).join('\n').trimEnd();

  if (isMd) {
    const outline: FieldNoteOutlineItem[] = [];
    let firstPara = '';
    let inFence = false;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (/^\s*```/.test(line)) {
        inFence = !inFence;
        continue;
      }
      if (inFence) continue;
      const m = line.match(/^(#{1,3})\s+(.+?)\s*$/);
      if (m) {
        const name = m[2].replace(/#+$/, '').trim();
        let doc = '';
        for (let j = i + 1; j < Math.min(lines.length, i + 6); j++) {
          const next = lines[j].trim();
          if (!next) continue;
          if (next.startsWith('#') || next.startsWith('```')) break;
          doc = next.replace(/[*_`]/g, '');
          break;
        }
        outline.push({
          id: `h-${i + 1}`,
          kind: 'heading',
          name,
          line: i + 1,
          doc: doc.slice(0, 140) || undefined,
          snippet: snippetAt(i, 9),
        });
      } else if (!firstPara && line.trim() && !line.trim().startsWith('<!--') && !line.trim().startsWith('![')) {
        firstPara = line.trim().replace(/[*_`]/g, '');
      }
    }
    return { docstring: firstPara.slice(0, 260), outline: outline.slice(0, 18) };
  }

  let docstring = '';
  if (isPy) {
    // Module triple-quoted docstring near top of file
    const topSlice = lines.slice(0, 25).join('\n');
    const pyDoc = topSlice.match(/^\s*(?:#[^\n]*\n)*\s*(?:"""([\s\S]*?)"""|'''([\s\S]*?)''')/);
    if (pyDoc) {
      docstring = (pyDoc[1] ?? pyDoc[2] ?? '').trim().split('\n\n')[0].replace(/\s+/g, ' ').slice(0, 280);
    }
  } else {
    // Leading /** ... */ JSDoc or // comment block
    const topSlice = lines.slice(0, 24).join('\n');
    const jsDoc = topSlice.match(/^\s*\/\*\*([\s\S]*?)\*\//);
    if (jsDoc) {
      docstring = jsDoc[1]
        .split('\n')
        .map((l) => l.replace(/^\s*\*\s?/, '').trim())
        .filter((l) => l && !l.startsWith('@'))
        .join(' ')
        .slice(0, 280);
    }
  }

  const outline: FieldNoteOutlineItem[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (isPy) {
      const m = line.match(/^(class|async\s+def|def)\s+([A-Za-z_][A-Za-z0-9_]*)\s*(\([^)]*\))?/);
      if (m) {
        const kind = m[1] === 'class' ? 'class' : 'function';
        let doc: string | undefined;
        const nextBlock = lines.slice(i + 1, Math.min(lines.length, i + 7)).join('\n');
        const dm = nextBlock.match(/^\s*(?:"""([\s\S]*?)"""|'''([\s\S]*?)''')/);
        if (dm) {
          doc = (dm[1] ?? dm[2] ?? '').trim().split('\n')[0].trim().slice(0, 140);
        }
        outline.push({
          id: `${kind}-${m[2]}-${i + 1}`,
          kind,
          name: m[2],
          line: i + 1,
          doc,
          snippet: snippetAt(i, 10),
        });
      }
    } else {
      const m = line.match(
        /^(?:export\s+)?(?:default\s+)?(?:async\s+)?(class|function|interface)\s+([A-Za-z_][A-Za-z0-9_]*)/
      );
      if (m) {
        const kind = m[1] === 'function' ? 'function' : 'class';
        let doc: string | undefined;
        // Look immediately above for JSDoc line
        for (let k = i - 1; k >= Math.max(0, i - 4); k--) {
          const prev = lines[k].trim();
          if (prev.startsWith('*/')) continue;
          if (prev.startsWith('/**')) {
            doc = prev.replace(/^\/\*\*\s*/, '').replace(/\*\/\s*$/, '').trim().slice(0, 140);
            break;
          }
          if (prev.startsWith('*')) {
            doc = prev.replace(/^\*\s*/, '').trim().slice(0, 140);
            break;
          }
          if (prev === '') continue;
          break;
        }
        outline.push({
          id: `${kind}-${m[2]}-${i + 1}`,
          kind,
          name: m[2],
          line: i + 1,
          doc,
          snippet: snippetAt(i, 10),
        });
      }
    }
    if (outline.length >= 20) break;
  }

  return { docstring, outline };
}

/** Realistic sample README & file field notes for offline/sample mode so wiki wandering feels alive immediately. */
const SAMPLE_PROJECT_README: Record<string, { summary: string; readmeIntro: string; commits: FieldNoteCommit[] }> = {
  rat: {
    summary: 'Recursive Agentic Tasking harness — coordinates parallel coding agents with worktree isolation, verification loops, and token-budget diets.',
    readmeIntro:
      'RAT runs coding agents in verifiable `do → check → fix → prove` loops across isolated git worktrees. Every task is tracked as a node in the workspace graph with shared-file collision detection and automatic context handoffs.',
    commits: [
      { hash: '9884548', when: '14m ago', subject: 'feat(retry): inject monotonic clock into RetryPolicy backoff' },
      { hash: 'e3d6c9e', when: '1h ago', subject: 'feat(cli): separate exit code 124 timeout from OOM 137 policy' },
      { hash: '7b41a02', when: '3h ago', subject: 'perf(diet): AST-guided context slicer trims prompt tokens by 41%' },
    ],
  },
  'beauty-ai-consultant': {
    summary: 'Clinical skincare formulation advisor & regulatory claims verifier for cosmetic product briefs.',
    readmeIntro:
      'Audits marketing claims against cosmetic ingredient registries, generates structured `.docx` compliance memos, and flags unsupported efficacy statements before review.',
    commits: [
      { hash: '4c19de0', when: '28m ago', subject: 'docs(claims): cross-check niacinamide concentration ceiling' },
      { hash: '1f882b1', when: '2h ago', subject: 'fix(docx): preserve paragraph style runs during redline export' },
    ],
  },
  'discrete-messenger': {
    summary: 'End-to-end encrypted local-first messenger implementing Double Ratchet session rotation.',
    readmeIntro:
      'Zero-knowledge relay protocol with deterministic ratchet state machines, out-of-order skipped key caches, and strict forward-secrecy verification tests.',
    commits: [
      { hash: 'a90f32e', when: '42m ago', subject: 'security(ratchet): bound skipped message key window to 256' },
      { hash: '62d11b4', when: '4h ago', subject: 'test(crypto): add property tests for out-of-order delivery' },
    ],
  },
};

const SAMPLE_FILE_DOCS: Record<
  string,
  { doc: string; outline: FieldNoteOutlineItem[]; commits: FieldNoteCommit[] }
> = {
  'rat/retry.py': {
    doc: 'Deterministic exponential backoff and jitter scheduler with injectable clock for zero-flake retry tests.',
    outline: [
      {
        id: 'class-RetryPolicy-12',
        kind: 'class',
        name: 'RetryPolicy',
        line: 12,
        doc: 'Encapsulates max attempts, base delay, jitter ceiling, and retryable exit-code predicate.',
        snippet:
          'class RetryPolicy:\n    def __init__(self, max_attempts: int = 3, base_delay: float = 0.5, clock=time.monotonic):\n        self.max_attempts = max_attempts\n        self.base_delay = base_delay\n        self.clock = clock',
      },
      {
        id: 'fn-compute_delay-41',
        kind: 'function',
        name: 'compute_delay',
        line: 41,
        doc: 'Returns bounded exponential backoff seconds for attempt N without sleeping.',
        snippet:
          'def compute_delay(self, attempt: int) -> float:\n    raw = self.base_delay * (2 ** max(0, attempt - 1))\n    return min(self.max_delay, raw)',
      },
      {
        id: 'fn-should_retry-58',
        kind: 'function',
        name: 'should_retry',
        line: 58,
        doc: 'Retries transient timeout (124) while aborting immediately on fatal exit 3 or OOM 137.',
        snippet:
          'def should_retry(self, exit_code: int, attempt: int) -> bool:\n    return attempt < self.max_attempts and exit_code in (124, 75)',
      },
    ],
    commits: [
      { hash: '9884548', when: '14m ago', subject: 'feat(retry): inject monotonic clock into RetryPolicy' },
      { hash: 'c209f11', when: '2h ago', subject: 'fix(retry): stop retrying exit code 137 OOM kills' },
      { hash: '8a112de', when: '1d ago', subject: 'refactor(retry): extract RetryPolicy out of runner loop' },
    ],
  },
  'rat/cli.py': {
    doc: 'Primary CLI entrypoint routing commands (`run`, `check`, `diet`, `doctor`, `queue`) and mapping exit codes.',
    outline: [
      {
        id: 'fn-main-18',
        kind: 'function',
        name: 'main',
        line: 18,
        doc: 'Parses subcommands, loads workspace config, and returns canonical exit code.',
        snippet:
          'def main(argv: list[str] | None = None) -> int:\n    args = build_parser().parse_args(argv)\n    return dispatch_command(args)',
      },
      {
        id: 'fn-resolve_exit_code-94',
        kind: 'function',
        name: 'resolve_exit_code',
        line: 94,
        doc: 'Maps rule-gate violations to exit 3 and timeout boundaries to exit 124.',
        snippet:
          'def resolve_exit_code(outcome: RunOutcome) -> int:\n    if outcome.rule_gate_failed:\n        return EXIT_RULE_GATE\n    return outcome.raw_exit_code',
      },
    ],
    commits: [
      { hash: 'e3d6c9e', when: '1h ago', subject: 'feat(cli): split exit-124 timeout vs OOM-137 policy' },
      { hash: '5d223ab', when: '5h ago', subject: 'feat(cli): surface rule-gate failure count in JSON output' },
    ],
  },
  'tests/test_retry.py': {
    doc: 'Fast unit tests verifying RetryPolicy backoff boundaries using a fake deterministic clock.',
    outline: [
      {
        id: 'fn-test_backoff_caps_at_max-14',
        kind: 'function',
        name: 'test_backoff_caps_at_max',
        line: 14,
        doc: 'Asserts exponential delay clamps cleanly at max_delay without wall-clock sleeps.',
        snippet:
          'def test_backoff_caps_at_max():\n    policy = RetryPolicy(max_attempts=5, base_delay=1.0, max_delay=6.0)\n    assert policy.compute_delay(4) == 6.0',
      },
      {
        id: 'fn-test_oom_not_retried-29',
        kind: 'function',
        name: 'test_oom_not_retried',
        line: 29,
        doc: 'Verifies exit code 137 aborts immediately rather than looping.',
        snippet:
          'def test_oom_not_retried():\n    assert RetryPolicy().should_retry(137, attempt=1) is False',
      },
    ],
    commits: [
      { hash: '9884548', when: '14m ago', subject: 'test(retry): add deterministic FakeClock coverage' },
    ],
  },
};

export interface BuildFieldNoteContext {
  repoLabel?: string;
  graph?: RepoGraphPayload | null;
  nodes: readonly WorkNode[];
  cachedExplanations?: Record<string, string>;
}

/** Builds an immediate 0-token Field Note from local repo graph + live chat state + sample fallbacks. */
export function buildZeroTokenFieldNote(target: FieldNoteTarget, ctx: BuildFieldNoteContext): FieldNoteData {
  const repoLabel = ctx.repoLabel || target.repoId;
  const cacheKey = fieldNoteKey(target);
  const cachedNote = ctx.cachedExplanations?.[cacheKey];
  const parts = ctx.graph?.parts ?? [];
  const fileLinks = ctx.graph?.links ?? [];

  // Map filePath -> part for deriving both territory-level and file-level wiki connections
  const fileToPart = new Map<string, (typeof parts)[number]>();
  const fileAboutMap = new Map<string, string>();
  for (const p of parts) {
    for (const entry of p.files ?? []) {
      const fp = entry[0];
      fileToPart.set(fp, p);
      if (entry[3]) fileAboutMap.set(fp, entry[3]);
    }
  }

  if (target.kind === 'project') {
    let running = 0;
    let waiting = 0;
    let failed = 0;
    let done = 0;
    let totalTokens = 0;
    const dirtyFiles = new Set<string>();
    let ahead = 0;
    for (const n of ctx.nodes) {
      if (n.status === 'running' || n.status === 'queued') running++;
      else if (n.status === 'needs_you') waiting++;
      else if (n.status === 'red') failed++;
      else if (n.status === 'done' || n.status === 'proven') {
        done++;
        if (n.updatedMinutesAgo <= 180) ahead++;
      }
      if (['running', 'queued', 'needs_you', 'red'].includes(n.status)) {
        for (const f of n.files) dirtyFiles.add(f.path);
      }
      for (const m of n.rawLog ?? []) {
        if (typeof m.tokens === 'number' && m.tokens > 0) totalTokens += m.tokens;
      }
    }
    const sample = SAMPLE_PROJECT_README[target.repoId];
    const hotTerritories: FieldNoteLinkChip[] = parts
      .slice()
      .sort((a, b) => (b.fileCount || b.files?.length || 0) - (a.fileCount || a.files?.length || 0))
      .slice(0, 6)
      .map((p) => ({
        label: p.label,
        count: p.fileCount || p.files.length,
        target: { kind: 'territory', repoId: target.repoId, partId: p.id, label: p.label },
      }));

    const summary = cachedNote || ctx.graph?.about || sample?.summary || `${repoLabel} workspace repository.`;
    return {
      target,
      title: repoLabel,
      eyebrow: 'PROJECT OVERVIEW',
      summary,
      needsExplain: !cachedNote && !ctx.graph?.about && !sample?.summary,
      readmeIntro: sample?.readmeIntro,
      pulse: {
        running,
        waiting,
        failed,
        done,
        dirty: dirtyFiles.size,
        ahead,
        totalTokens,
        estCostUsd: Number(((totalTokens / 1_000_000) * 5.0).toFixed(2)),
      },
      hotTerritories,
      commits: sample?.commits ?? [],
      relatedChats: ctx.nodes.slice(0, 6).map((n) => ({
        id: n.id,
        title: n.title,
        status: n.status,
        target: { kind: 'chat', repoId: target.repoId, chatId: n.id, label: n.title },
      })),
    };
  }

  if (target.kind === 'territory') {
    const part = parts.find((p) => p.id === target.partId);
    const label = part?.label || target.label || target.partId || 'Area';
    const rawAbout = cachedNote || part?.about || '';
    const partFilePaths = new Set((part?.files ?? []).map((entry) => entry[0]));

    const usesCount = new Map<string, { part: (typeof parts)[number]; count: number }>();
    const usedByCount = new Map<string, { part: (typeof parts)[number]; count: number }>();
    for (const [fromPath, toPath] of fileLinks) {
      const srcPart = fileToPart.get(fromPath);
      const dstPart = fileToPart.get(toPath);
      if (!srcPart || !dstPart || srcPart.id === dstPart.id) continue;
      if (srcPart.id === target.partId) {
        const cur = usesCount.get(dstPart.id);
        usesCount.set(dstPart.id, { part: dstPart, count: (cur?.count ?? 0) + 1 });
      } else if (dstPart.id === target.partId) {
        const cur = usedByCount.get(srcPart.id);
        usedByCount.set(srcPart.id, { part: srcPart, count: (cur?.count ?? 0) + 1 });
      }
    }

    const uses: FieldNoteLinkChip[] = [...usesCount.values()].map(({ part: p, count }) => ({
      label: p.label,
      count,
      target: { kind: 'territory', repoId: target.repoId, partId: p.id, label: p.label },
    }));
    const usedBy: FieldNoteLinkChip[] = [...usedByCount.values()].map(({ part: p, count }) => ({
      label: p.label,
      count,
      target: { kind: 'territory', repoId: target.repoId, partId: p.id, label: p.label },
    }));

    const keyFiles: FieldNoteKeyFile[] = (part?.files ?? []).slice(0, 12).map((entry) => {
      const fp = entry[0];
      const about = entry[3];
      const base = fp.split('/').pop() || fp;
      const sampleDoc = SAMPLE_FILE_DOCS[fp]?.doc;
      return {
        path: fp,
        name: base,
        purpose: about || sampleDoc || `Source module in ${label}`,
        target: { kind: 'file', repoId: target.repoId, filePath: fp, partId: target.partId, label: base },
      };
    });

    const relatedChats = ctx.nodes
      .filter((n) => n.files.some((f) => partFilePaths.has(f.path) || f.path.startsWith(`${target.partId}/`)))
      .slice(0, 5)
      .map((n) => ({
        id: n.id,
        title: n.title,
        status: n.status,
        target: { kind: 'chat' as const, repoId: target.repoId, chatId: n.id, label: n.title },
      }));

    return {
      target,
      title: label,
      eyebrow: `AREA · ${(part?.fileCount || part?.files.length || 0)} FILES`,
      summary: rawAbout,
      needsExplain: !rawAbout.trim(),
      keyFiles,
      uses: uses.slice(0, 8),
      usedBy: usedBy.slice(0, 8),
      relatedChats,
    };
  }

  if (target.kind === 'file') {
    const fp = target.filePath || '';
    const base = fp.split('/').pop() || target.label || fp;
    const sample = SAMPLE_FILE_DOCS[fp];
    const ownerPart = fileToPart.get(fp);
    const uses: FieldNoteLinkChip[] = [];
    const usedBy: FieldNoteLinkChip[] = [];
    const seenUses = new Set<string>();
    const seenUsedBy = new Set<string>();
    for (const [fromPath, toPath] of fileLinks) {
      if (fromPath === fp && !seenUses.has(toPath)) {
        seenUses.add(toPath);
        const name = toPath.split('/').pop() || toPath;
        uses.push({
          label: name,
          target: {
            kind: 'file',
            repoId: target.repoId,
            filePath: toPath,
            partId: fileToPart.get(toPath)?.id,
            label: name,
          },
        });
      }
      if (toPath === fp && !seenUsedBy.has(fromPath)) {
        seenUsedBy.add(fromPath);
        const name = fromPath.split('/').pop() || fromPath;
        usedBy.push({
          label: name,
          target: {
            kind: 'file',
            repoId: target.repoId,
            filePath: fromPath,
            partId: fileToPart.get(fromPath)?.id,
            label: name,
          },
        });
      }
    }
    const relatedChats = ctx.nodes
      .filter((n) => n.files.some((f) => f.path === fp))
      .slice(0, 5)
      .map((n) => ({
        id: n.id,
        title: n.title,
        status: n.status,
        target: { kind: 'chat' as const, repoId: target.repoId, chatId: n.id, label: n.title },
      }));

    const summary = cachedNote || sample?.doc || fileAboutMap.get(fp) || '';
    return {
      target: ownerPart && !target.partId ? { ...target, partId: ownerPart.id } : target,
      title: base,
      eyebrow: fp || 'FILE FIELD NOTE',
      summary,
      needsExplain: !summary.trim(),
      outline: sample?.outline ?? [],
      uses: uses.slice(0, 8),
      usedBy: usedBy.slice(0, 8),
      commits: sample?.commits ?? [],
      relatedChats,
    };
  }

  // kind === 'chat'
  const node = ctx.nodes.find((n) => n.id === target.chatId);
  return {
    target,
    title: node?.title || target.label || 'Chat',
    eyebrow: `CHAT · ${repoLabel.toUpperCase()}`,
    summary: node?.summary || 'No summary recorded for this chat yet.',
    needsExplain: false,
    health: node ? resolveChatHealth(node) : null,
    touchedFiles: (node?.files ?? []).map((f) => {
      const name = f.path.split('/').pop() || f.path;
      return {
        path: f.path,
        name,
        added: f.added,
        removed: f.removed,
        target: { kind: 'file', repoId: target.repoId, filePath: f.path, label: name },
      };
    }),
  };
}
