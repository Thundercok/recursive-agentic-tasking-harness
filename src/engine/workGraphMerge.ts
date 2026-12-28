import { splitUnifiedDiffByFile } from './diffView';
import {
  addWorkNodeInOverlay,
  type TouchedFileStat,
  type WorkGraphOverlay,
  type WorkNode,
} from './workGraph';
import { basenameOfPath } from './workGraphQuickJump';

export type BranchMergeStrategy = 'combine' | 'prefer_a' | 'prefer_b';

export interface CombinedFileDiffEntry {
  path: string;
  inA: boolean;
  inB: boolean;
  conflict: boolean;
  addedA: number;
  removedA: number;
  addedB: number;
  removedB: number;
  totalAdded: number;
  totalRemoved: number;
  diffA?: string;
  diffB?: string;
}

export interface CombinedDiffSummary {
  nodeA: WorkNode;
  nodeB: WorkNode;
  files: CombinedFileDiffEntry[];
  conflictingFiles: string[];
  totalFiles: number;
  totalAdded: number;
  totalRemoved: number;
  combinedDiffText: string;
}

function normPath(p: string): string {
  return p.replace(/^\.?\//, '').trim();
}

function indexDiffByPath(rawDiff?: string): Map<string, { raw: string; added: number; removed: number }> {
  const out = new Map<string, { raw: string; added: number; removed: number }>();
  if (!rawDiff || !rawDiff.trim()) return out;
  const parsed = splitUnifiedDiffByFile(rawDiff);
  for (const file of parsed) {
    const key = normPath(file.path);
    if (!key) continue;
    out.set(key.toLowerCase(), {
      raw: file.rawDiff,
      added: file.additions,
      removed: file.deletions,
    });
  }
  return out;
}

/**
 * Computes an explicit 2-into-1 combined diff summary across two parent branches,
 * highlighting overlapping files, line delta totals, and a merged unified diff preview.
 */
export function computeCombinedDiffSummary(
  nodeA: WorkNode,
  nodeB: WorkNode,
  diffA?: string,
  diffB?: string
): CombinedDiffSummary {
  const effectiveDiffA = diffA?.trim() || nodeA.diff?.trim() || '';
  const effectiveDiffB = diffB?.trim() || nodeB.diff?.trim() || '';

  const parsedA = indexDiffByPath(effectiveDiffA);
  const parsedB = indexDiffByPath(effectiveDiffB);

  const fileOrder: string[] = [];
  const canonicalByLower = new Map<string, string>();

  const registerPath = (p: string): string | null => {
    const clean = normPath(p);
    if (!clean) return null;
    const lower = clean.toLowerCase();
    if (!canonicalByLower.has(lower)) {
      canonicalByLower.set(lower, clean);
      fileOrder.push(lower);
    }
    return lower;
  };

  const statsA = new Map<string, TouchedFileStat>();
  for (const f of nodeA.files) {
    const lower = registerPath(f.path);
    if (lower) statsA.set(lower, f);
  }
  for (const lower of parsedA.keys()) {
    registerPath(lower);
  }

  const statsB = new Map<string, TouchedFileStat>();
  for (const f of nodeB.files) {
    const lower = registerPath(f.path);
    if (lower) statsB.set(lower, f);
  }
  for (const lower of parsedB.keys()) {
    registerPath(lower);
  }

  const entries: CombinedFileDiffEntry[] = [];
  for (const lower of fileOrder) {
    const path = canonicalByLower.get(lower)!;
    const statA = statsA.get(lower);
    const statB = statsB.get(lower);
    const dA = parsedA.get(lower);
    const dB = parsedB.get(lower);

    const inA = Boolean(statA || dA);
    const inB = Boolean(statB || dB);
    const addedA = statA?.added ?? dA?.added ?? 0;
    const removedA = statA?.removed ?? dA?.removed ?? 0;
    const addedB = statB?.added ?? dB?.added ?? 0;
    const removedB = statB?.removed ?? dB?.removed ?? 0;

    entries.push({
      path,
      inA,
      inB,
      conflict: inA && inB,
      addedA,
      removedA,
      addedB,
      removedB,
      totalAdded: addedA + addedB,
      totalRemoved: removedA + removedB,
      diffA: dA?.raw,
      diffB: dB?.raw,
    });
  }

  // Sort conflicting files to the top for immediate visual confirmation
  entries.sort((a, b) => {
    if (a.conflict !== b.conflict) return a.conflict ? -1 : 1;
    return a.path.localeCompare(b.path);
  });

  const conflictingFiles = entries.filter((e) => e.conflict).map((e) => e.path);
  const totalAdded = entries.reduce((sum, e) => sum + e.totalAdded, 0);
  const totalRemoved = entries.reduce((sum, e) => sum + e.totalRemoved, 0);

  // Build combined unified diff text
  const combinedParts: string[] = [];
  for (const entry of entries) {
    if (entry.diffA && entry.diffB) {
      combinedParts.push(entry.diffA);
      combinedParts.push(entry.diffB);
    } else if (entry.diffA) {
      combinedParts.push(entry.diffA);
    } else if (entry.diffB) {
      combinedParts.push(entry.diffB);
    }
  }
  const combinedDiffText =
    combinedParts.length > 0
      ? combinedParts.join('\n')
      : [effectiveDiffA, effectiveDiffB].filter(Boolean).join('\n');

  return {
    nodeA,
    nodeB,
    files: entries,
    conflictingFiles,
    totalFiles: entries.length,
    totalAdded,
    totalRemoved,
    combinedDiffText,
  };
}

function truncateWords(text: string, maxLen: number): string {
  const clean = text.trim().replace(/\s+/g, ' ');
  if (clean.length <= maxLen) return clean;
  const sliced = clean.slice(0, maxLen);
  const lastSpace = sliced.lastIndexOf(' ');
  const candidate = lastSpace >= Math.floor(maxLen * 0.5) ? sliced.slice(0, lastSpace) : sliced;
  return candidate.replace(/[\s&+\-:,./]+$/, '').trim() || clean.slice(0, maxLen).trim();
}

export function defaultMergedBranchTitle(summary: CombinedDiffSummary): string {
  if (summary.conflictingFiles.length === 1) {
    return `Merge ${basenameOfPath(summary.conflictingFiles[0])} changes`;
  }
  if (summary.conflictingFiles.length > 1) {
    return `Merge ${basenameOfPath(summary.conflictingFiles[0])} + ${summary.conflictingFiles.length - 1} files`;
  }
  const aShort = truncateWords(summary.nodeA.title, 22);
  const bShort = truncateWords(summary.nodeB.title, 22);
  return `Merge: ${aShort} + ${bShort}`;
}

export function buildConfirmedMergeInOverlay(params: {
  overlay: WorkGraphOverlay;
  repoId: string;
  summary: CombinedDiffSummary;
  title?: string;
  strategy: BranchMergeStrategy;
  note?: string;
  now?: number;
}): { overlay: WorkGraphOverlay; mergedNode: WorkNode } {
  const { overlay, repoId, summary, strategy, note } = params;
  const { nodeA, nodeB } = summary;
  const now = params.now ?? Date.now();
  const id = `merge-${Math.abs(now).toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const title = params.title?.trim() || defaultMergedBranchTitle(summary);

  const strategyLine =
    strategy === 'combine'
      ? `Combined edits from "${nodeA.title}" and "${nodeB.title}"`
      : strategy === 'prefer_a'
        ? `Prioritized "${nodeA.title}" and rebased "${nodeB.title}"`
        : `Prioritized "${nodeB.title}" and rebased "${nodeA.title}"`;

  const deltaLine = `${summary.totalFiles} file${summary.totalFiles === 1 ? '' : 's'} (+${summary.totalAdded} −${summary.totalRemoved})${
    summary.conflictingFiles.length > 0
      ? `, ${summary.conflictingFiles.length} shared file${summary.conflictingFiles.length === 1 ? '' : 's'} (${summary.conflictingFiles.map(basenameOfPath).join(', ')})`
      : ''
  }`;

  const mergedFiles: TouchedFileStat[] = summary.files.map((f) => ({
    path: f.path,
    ...(f.totalAdded > 0 ? { added: f.totalAdded } : {}),
    ...(f.totalRemoved > 0 ? { removed: f.totalRemoved } : {}),
  }));

  const trimmedNote = note?.trim();

  const mergedNode: WorkNode = {
    id,
    repoId,
    title,
    parentIds: [nodeA.id, nodeB.id],
    step: nodeA.step === 'check' || nodeB.step === 'check' ? 'check' : 'do',
    status: 'needs_you',
    agent: nodeA.agent || nodeB.agent || 'rat',
    updatedMinutesAgo: 0,
    createdOrder: Math.max(nodeA.createdOrder, nodeB.createdOrder) + 1,
    summary: `${strategyLine} · ${deltaLine}.${trimmedNote ? ` ${trimmedNote}` : ''}`,
    needsYouQuestion: `Merged diff ready (${deltaLine}). Run verification checks or continue?`,
    offersGoOnOrder: true,
    quickActions: [
      {
        key: '1',
        label: 'Run checks on merged branch',
        prompt: `Verify merged changes across ${summary.files.map((f) => f.path).join(', ') || 'both branches'} (${strategyLine}) and run tests.`,
      },
      {
        key: '2',
        label: 'Inspect conflicts & refine',
        prompt: `Review overlapping edits in ${summary.conflictingFiles.join(', ') || 'merged files'} and resolve any subtle conflicts.`,
      },
      { key: '0', label: 'Go on until proven', prompt: '0' },
    ],
    files: mergedFiles,
    diff: summary.combinedDiffText || undefined,
    rawLog: [
      {
        id: `${id}-merge-seed`,
        role: 'assistant',
        agent: 'RAT',
        content: [
          `2→1 Branch Merge Confirmed (${strategy})`,
          `Parent A: ${nodeA.title} (${nodeA.files.length} files)`,
          `Parent B: ${nodeB.title} (${nodeB.files.length} files)`,
          `Combined diff: ${deltaLine}`,
          ...(trimmedNote ? [`Merge note: ${trimmedNote}`] : []),
        ].join('\n'),
        diff: summary.combinedDiffText || undefined,
      },
    ],
  };

  return {
    overlay: addWorkNodeInOverlay(overlay, mergedNode),
    mergedNode,
  };
}
