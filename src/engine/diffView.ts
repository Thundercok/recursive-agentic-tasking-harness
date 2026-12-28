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

export interface DiffFileSection {
  path: string;
  additions: number;
  deletions: number;
  lines: DiffLine[];
  rawDiff: string;
}

function extractDiffFilePath(headerLine: string): string | null {
  const gitMatch = /^diff --git a\/(.+?) b\/(.+)$/.exec(headerLine.trim());
  if (gitMatch) return gitMatch[2];
  const plusMatch = /^\+\+\+\s+(?:b\/)?(.+)$/.exec(headerLine.trim());
  if (plusMatch && plusMatch[1] !== '/dev/null') return plusMatch[1];
  const minusMatch = /^---\s+(?:a\/)?(.+)$/.exec(headerLine.trim());
  if (minusMatch && minusMatch[1] !== '/dev/null') return minusMatch[1];
  return null;
}

/**
 * Splits a unified git diff into per-file sections so inspectors can render
 * expandable per-file diffs with accurate +/- counts.
 */
export function splitUnifiedDiffByFile(
  diff: string,
  fallbackPath = 'Changes'
): DiffFileSection[] {
  if (!diff || !diff.trim()) return [];

  const rawLines = diff.replace(/\r\n/g, '\n').split('\n');
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === '') {
    rawLines.pop();
  }

  const chunks: string[][] = [];
  let current: string[] = [];

  for (const line of rawLines) {
    if (line.startsWith('diff --git ') && current.length > 0) {
      chunks.push(current);
      current = [line];
    } else {
      current.push(line);
    }
  }
  if (current.length > 0) {
    chunks.push(current);
  }

  return chunks
    .map((chunkLines) => {
      const rawDiff = chunkLines.join('\n');
      const parsed = parseUnifiedDiff(rawDiff);
      let filePath: string | null = null;
      for (const line of chunkLines) {
        const extracted = extractDiffFilePath(line);
        if (extracted) {
          filePath = extracted;
          if (line.startsWith('diff --git ') || line.startsWith('+++ ')) break;
        }
      }
      return {
        path: filePath || fallbackPath,
        additions: parsed.additions,
        deletions: parsed.deletions,
        lines: parsed.lines,
        rawDiff,
      };
    })
    .filter((section) => section.lines.length > 0);
}

