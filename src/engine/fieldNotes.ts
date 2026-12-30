/**
 * What a project, a part of it or a file says about itself: README, docstring, outline, imports and last commits.
 * Read from the files and from git, without a model; what is not written anywhere is left out.
 */
import type { RepoGraphPayload } from './hexMap';
import type { WorkNode } from './workGraph';

export type FieldNoteKind = 'project' | 'territory' | 'file';

export interface FieldNoteTarget {
  kind: FieldNoteKind;
  repoId: string;
  /** The part, also of a file. */
  partId?: string;
  filePath?: string;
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

export interface FieldNoteCommit {
  hash: string;
  when: string;
  subject: string;
}

export interface FieldNoteLink {
  label: string;
  about?: string;
  count?: number;
  target: FieldNoteTarget;
}

export interface FieldNote {
  title: string;
  about: string;
  parts: FieldNoteLink[];
  files: FieldNoteLink[];
  uses: FieldNoteLink[];
  usedBy: FieldNoteLink[];
  chats: Array<Pick<WorkNode, 'id' | 'title' | 'status'>>;
}

export interface WikiHistoryState {
  stack: FieldNoteTarget[];
  index: number;
}

export function fieldNoteKey(t: FieldNoteTarget): string {
  return `${t.kind}:${t.repoId}:${t.partId ?? ''}:${t.filePath ?? ''}`;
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
      } else if (!firstPara && line.trim() && !/^\s*(<|!\[|\[!\[|[-=|>*]{1,3}(\s|$))/.test(line)) {
        firstPara = line.trim().replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`]/g, '');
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

/** The line on the map is often the start of the docstring: what is said twice stands once, in its longer form. */
export function saysOnce(texts: ReadonlyArray<string | undefined>): string[] {
  const out: string[] = [];
  for (const text of texts.map((t) => t?.trim() ?? '').filter(Boolean)) {
    const start = (t: string) => t.replace(/[.…]+$/, '');
    const same = out.findIndex((o) => o.startsWith(start(text)) || text.startsWith(start(o)));
    if (same < 0) out.push(text);
    else if (text.length > out[same].length) out[same] = text;
  }
  return out;
}

const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

/** What the map already knows about it; the text of the file and its commits are read when somebody opens it. */
export function buildFieldNote(target: FieldNoteTarget, repoLabel: string, graph: RepoGraphPayload | null | undefined, nodes: readonly WorkNode[]): FieldNote {
  const parts = graph?.parts ?? [];
  const partOf = new Map(parts.flatMap((p) => p.files.map((f) => [f[0], p] as const)));
  const toPart = (p: (typeof parts)[number], count: number): FieldNoteLink => ({ label: p.label, count, target: { kind: 'territory', repoId: target.repoId, partId: p.id, label: p.label } });
  const toFile = (path: string, about?: string): FieldNoteLink => ({
    label: baseName(path),
    about,
    target: { kind: 'file', repoId: target.repoId, filePath: path, partId: partOf.get(path)?.id, label: baseName(path) },
  });
  const chatsOn = (has: (path: string) => boolean) => nodes.filter((n) => n.files.some((f) => has(f.path))).slice(0, 6).map(({ id, title, status }) => ({ id, title, status }));
  const empty = { parts: [], files: [], uses: [], usedBy: [] };

  if (target.kind === 'project') {
    const largest = parts.filter((p) => p.id).sort((a, b) => b.fileCount - a.fileCount);
    return { ...empty, title: repoLabel, about: graph?.about ?? '', parts: largest.map((p) => toPart(p, p.fileCount)), chats: [] };
  }

  if (target.kind === 'territory') {
    const part = parts.find((p) => p.id === target.partId);
    const other = (from: 0 | 1): FieldNoteLink[] => {
      const count = new Map<string, number>();
      for (const link of graph?.links ?? []) {
        const [here, there] = [partOf.get(link[from]), partOf.get(link[1 - from])];
        if (here?.id === target.partId && there && there !== here) count.set(there.id, (count.get(there.id) ?? 0) + 1);
      }
      return [...count].sort((a, b) => b[1] - a[1]).map(([id, n]) => toPart(parts.find((p) => p.id === id)!, n));
    };
    return {
      ...empty,
      title: part?.label ?? target.label ?? target.partId ?? '',
      about: part?.about ?? '',
      files: (part?.files ?? []).slice(0, 12).map((f) => toFile(f[0], f[3])),
      uses: other(0),
      usedBy: other(1),
      chats: chatsOn((path) => part !== undefined && partOf.get(path) === part),
    };
  }

  const path = target.filePath ?? '';
  const linked = (from: 0 | 1) => [...new Set((graph?.links ?? []).filter((l) => l[from] === path).map((l) => l[1 - from]))].map((p) => toFile(p));
  return {
    ...empty,
    title: baseName(path),
    about: partOf.get(path)?.files.find((f) => f[0] === path)?.[3] ?? '',
    uses: linked(0),
    usedBy: linked(1),
    chats: chatsOn((p) => p === path),
  };
}
