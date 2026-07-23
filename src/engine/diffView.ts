export type DiffLineKind = 'file' | 'hunk' | 'add' | 'del' | 'context';

export interface DiffLine {
  kind: DiffLineKind;
  text: string;
}

export interface ParsedUnifiedDiff {
  files: number;
  additions: number;
  deletions: number;
  lines: DiffLine[];
}

/**
 * Parses a unified git diff into structured lines and summary stats for clean rendering.
 */
export function parseUnifiedDiff(diff: string): ParsedUnifiedDiff {
  if (!diff || !diff.trim()) {
    return { files: 0, additions: 0, deletions: 0, lines: [] };
  }

  const rawLines = diff.replace(/\r\n/g, '\n').split('\n');
  // Drop a single trailing empty line produced by trailing newline
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === '') {
    rawLines.pop();
  }

  let files = 0;
  let additions = 0;
  let deletions = 0;
  const lines: DiffLine[] = [];

  for (const text of rawLines) {
    if (text.startsWith('diff --git ')) {
      files += 1;
      lines.push({ kind: 'file', text });
    } else if (
      text.startsWith('index ') ||
      text.startsWith('--- ') ||
      text.startsWith('+++ ') ||
      text.startsWith('new file mode') ||
      text.startsWith('deleted file mode')
    ) {
      lines.push({ kind: 'file', text });
    } else if (text.startsWith('@@')) {
      lines.push({ kind: 'hunk', text });
    } else if (text.startsWith('+')) {
      additions += 1;
      lines.push({ kind: 'add', text });
    } else if (text.startsWith('-')) {
      deletions += 1;
      lines.push({ kind: 'del', text });
    } else {
      lines.push({ kind: 'context', text });
    }
  }

  if (files === 0 && (additions > 0 || deletions > 0)) {
    files = 1;
  }

  return { files, additions, deletions, lines };
}
