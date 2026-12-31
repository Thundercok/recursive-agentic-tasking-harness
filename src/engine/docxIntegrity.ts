/**
 * Pure document preview helpers, CSV/TSV parser, Markdown outline extractor,
 * and `.docx` Content Integrity Verification engine (proving zero unauthorized body text edits).
 */

import { attachmentDisplayName } from './attachmentName.ts'; // .ts: the server loads this file with Node's type stripping
export interface DocxOutlineItem {
  id: string;
  level: 1 | 2 | 3;
  text: string;
  paragraphIndex: number;
}

export interface DocxParagraph {
  index: number;
  text: string;
  headingLevel?: 1 | 2 | 3;
  style?: string;
}

export interface DocxTableData {
  headers: string[];
  rows: string[][];
}

export interface DocxAlteredParagraph {
  index: number;
  before: string;
  after: string;
  similarity: number;
}

export interface DocxIntegrityReport {
  inputName: string;
  outputName: string;
  inputWordCount: number;
  outputWordCount: number;
  wordDelta: number;
  wordDeltaPct: number;
  unchangedParagraphPct: number;
  unchangedCount: number;
  totalBodyParagraphs: number;
  newHeadingsCount: number;
  hasAutoToc: boolean;
  hasAbbreviationsTable: boolean;
  citationsCount: number;
  alteredBodyParagraphs: DocxAlteredParagraph[];
}

export interface ArtifactPreviewPayload {
  ok: boolean;
  kind: 'docx' | 'pdf' | 'markdown' | 'csv' | 'code' | 'image';
  path: string;
  name: string;
  ext: string;
  sizeBytes?: number;
  isSampleFallback?: boolean;
  /** Code / Markdown text content */
  text?: string;
  language?: string;
  lineCount?: number;
  /** Markdown / DOCX outline */
  outline?: DocxOutlineItem[];
  /** DOCX structured view */
  docx?: {
    wordCount: number;
    estimatedPages: number;
    hasAutoToc: boolean;
    hasAbbreviationsTable: boolean;
    abbreviations: Array<{ term: string; expansion: string }>;
    citationsCount: number;
    paragraphs: DocxParagraph[];
    tables: DocxTableData[];
    renderedPages?: Array<{ page: number; imageDataUrl?: string; textExcerpt?: string }>;
  };
  /** Optional `.docx` input->output integrity comparison */
  integrity?: DocxIntegrityReport | null;
  /** PDF page viewer payload */
  pdf?: {
    pageCount: number;
    currentPage: number;
    pages: Array<{ page: number; imageDataUrl?: string; text: string }>;
  };
  /** CSV / TSV / XLSX tabular payload */
  table?: {
    headers: string[];
    rows: string[][];
    totalRows: number;
  };
  /** Image preview payload */
  imageDataUrl?: string;
  error?: string;
}

const normalizeWs = (s: string): string => s.replace(/\s+/g, ' ').trim();

export function countWords(text: string): number {
  const cleaned = normalizeWs(text);
  if (!cleaned) return 0;
  return cleaned.split(' ').length;
}

/** Word-level Jaccard similarity in [0, 1] for detecting subtly altered body paragraphs. */
function paragraphSimilarity(a: string, b: string): number {
  const wa = new Set(normalizeWs(a).toLowerCase().split(' ').filter(Boolean));
  const wb = new Set(normalizeWs(b).toLowerCase().split(' ').filter(Boolean));
  if (wa.size === 0 && wb.size === 0) return 1;
  if (wa.size === 0 || wb.size === 0) return 0;
  let inter = 0;
  for (const w of wa) if (wb.has(w)) inter++;
  return inter / (wa.size + wb.size - inter);
}

/**
 * Computes a deterministic Content Integrity Report comparing an input `.doc`/`.docx`
 * against a generated output `.docx`, flagging any unintended body paragraph edits.
 */
export function computeDocxIntegrity(opts: {
  inputName: string;
  outputName: string;
  inputBodyParagraphs: readonly string[];
  outputBodyParagraphs: readonly string[];
  inputHeadingsCount?: number;
  outputHeadingsCount?: number;
  hasAutoToc: boolean;
  hasAbbreviationsTable: boolean;
  citationsCount?: number;
}): DocxIntegrityReport {
  const inBody = opts.inputBodyParagraphs.map(normalizeWs).filter(Boolean);
  const outBody = opts.outputBodyParagraphs.map(normalizeWs).filter(Boolean);
  const inputWordCount = inBody.reduce((s, p) => s + countWords(p), 0);
  const outputWordCount = outBody.reduce((s, p) => s + countWords(p), 0);
  const wordDelta = outputWordCount - inputWordCount;
  const wordDeltaPct =
    inputWordCount > 0 ? Number(((Math.abs(wordDelta) / inputWordCount) * 100).toFixed(1)) : 0;

  // Counted, not only looked up: a sentence that stood there twice has to be there twice
  const left = new Map<string, number>();
  for (const p of outBody) left.set(p, (left.get(p) ?? 0) + 1);
  let unchangedCount = 0;
  const alteredBodyParagraphs: DocxAlteredParagraph[] = [];

  for (let i = 0; i < inBody.length; i++) {
    const before = inBody[i];
    const copies = left.get(before) ?? 0;
    if (copies > 0) {
      left.set(before, copies - 1);
      unchangedCount++;
      continue;
    }
    // Find best matching output paragraph to show exact before -> after delta
    let bestText = outBody[i] ?? '';
    let bestSim = bestText ? paragraphSimilarity(before, bestText) : 0;
    for (const cand of outBody) {
      const sim = paragraphSimilarity(before, cand);
      if (sim > bestSim) {
        bestSim = sim;
        bestText = cand;
      }
    }
    alteredBodyParagraphs.push({
      index: i + 1,
      before,
      after: bestText || '(removed)',
      similarity: Number(bestSim.toFixed(2)),
    });
  }

  const totalBodyParagraphs = inBody.length;
  const unchangedParagraphPct =
    totalBodyParagraphs > 0 ? Math.round((unchangedCount / totalBodyParagraphs) * 100) : 100;
  const newHeadingsCount = Math.max(0, (opts.outputHeadingsCount ?? 0) - (opts.inputHeadingsCount ?? 0));

  return {
    inputName: opts.inputName,
    outputName: opts.outputName,
    inputWordCount,
    outputWordCount,
    wordDelta,
    wordDeltaPct,
    unchangedParagraphPct,
    unchangedCount,
    totalBodyParagraphs,
    newHeadingsCount,
    hasAutoToc: opts.hasAutoToc,
    hasAbbreviationsTable: opts.hasAbbreviationsTable,
    citationsCount: opts.citationsCount ?? 0,
    alteredBodyParagraphs,
  };
}

/** RFC-4180-safe CSV/TSV parser for clean table previews. */
export function parseCsvPreview(
  raw: string,
  opts: { delimiter?: ',' | '\t'; maxRows?: number } = {}
): { headers: string[]; rows: string[][]; totalRows: number } {
  const text = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
  if (!text) return { headers: [], rows: [], totalRows: 0 };
  const delimiter = opts.delimiter ?? (text.split('\n')[0].includes('\t') ? '\t' : ',');
  const maxRows = opts.maxRows ?? 250;

  const parsed: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field.trim());
      field = '';
    } else if (ch === '\n') {
      row.push(field.trim());
      if (row.some((cell) => cell !== '')) parsed.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  row.push(field.trim());
  if (row.some((cell) => cell !== '')) parsed.push(row);

  if (parsed.length === 0) return { headers: [], rows: [], totalRows: 0 };
  const headers = parsed[0];
  const dataRows = parsed.slice(1);
  return {
    headers,
    rows: dataRows.slice(0, maxRows),
    totalRows: dataRows.length,
  };
}

/** Extracts H1/H2/H3 headings from Markdown text for TOC jump navigation. */
export function extractMarkdownOutline(markdown: string): DocxOutlineItem[] {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const out: DocxOutlineItem[] = [];
  let inFence = false;
  lines.forEach((line, idx) => {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      return;
    }
    if (inFence) return;
    const m = /^(#{1,3})\s+(.+?)\s*#*$/.exec(line.trim());
    if (!m) return;
    const level = m[1].length as 1 | 2 | 3;
    const text = m[2].trim();
    out.push({
      id: `md-h-${idx}`,
      level,
      text,
      paragraphIndex: idx,
    });
  });
  return out;
}

/** Rich deterministic fallback preview when inspecting sample/demo artifacts not present on local disk. */
export function buildSampleArtifactPreview(filePath: string, diffText?: string): ArtifactPreviewPayload {
  const cleanPath = filePath.trim();
  const base = attachmentDisplayName(cleanPath) || cleanPath;
  const dot = base.lastIndexOf('.');
  const ext = dot >= 0 ? base.slice(dot + 1).toLowerCase() : 'txt';

  if (ext === 'docx' || ext === 'doc') {
    const paragraphs: DocxParagraph[] = [
      { index: 0, text: '1. Executive Scope & Agentic Harness Contract', headingLevel: 1, style: 'Heading 1' },
      {
        index: 1,
        text: 'RAT Desk orchestrates isolated git worktrees across concurrent agent branches while preserving deterministic exit contracts and zero-token local navigation.',
      },
      { index: 2, text: '1.1 Worktree Concurrency & Shared-File Guardrails', headingLevel: 2, style: 'Heading 2' },
      {
        index: 3,
        text: 'At most four active worktree lanes may execute simultaneously per repository. Any overlapping write to rat/cli.py or rat/retry.py raises a shared-file conflict banner before merge.',
      },
      { index: 4, text: '1.2 Exit Code & Retry Semantics', headingLevel: 2, style: 'Heading 2' },
      {
        index: 5,
        text: 'Transient worker timeouts (exit 124) retry once with jittered backoff; OOM kills (exit 137) trigger context compaction instead of blind retry; deterministic rule-gate halts return exit code 3.',
      },
      { index: 6, text: '2. Document Attachment & Integrity Verification', headingLevel: 1, style: 'Heading 1' },
      {
        index: 7,
        text: 'Uploaded .doc and .docx reports are parsed structurally with heading outline extraction, automated TOC field detection, and paragraph-by-paragraph body integrity diffs.',
      },
      { index: 8, text: '2.1 Abbreviations & Reference Normalization', headingLevel: 2, style: 'Heading 2' },
      {
        index: 9,
        text: 'All technical abbreviations (RAT, AST, TOC, OOM, API) are reconciled in the generated Abbreviations table without mutating approved prose paragraphs [1, 2].',
      },
    ];
    const outline: DocxOutlineItem[] = paragraphs
      .filter((p) => p.headingLevel)
      .map((p) => ({
        id: `docx-h-${p.index}`,
        level: p.headingLevel!,
        text: p.text,
        paragraphIndex: p.index,
      }));
    const bodyTexts = paragraphs.filter((p) => !p.headingLevel).map((p) => p.text);
    const inputBody = [...bodyTexts];
    // Simulate 1 subtle wording edit on paragraph 2 so the amber verification callout is demonstrable
    inputBody[1] =
      'At most three active worktree lanes may execute simultaneously per repository. Any overlapping write to rat/cli.py or rat/retry.py raises a shared-file conflict banner before merge.';
    const integrity = computeDocxIntegrity({
      inputName: base.replace(/\.docx$/i, '_draft.doc'),
      outputName: base,
      inputBodyParagraphs: inputBody,
      outputBodyParagraphs: bodyTexts,
      inputHeadingsCount: 1,
      outputHeadingsCount: outline.length,
      hasAutoToc: true,
      hasAbbreviationsTable: true,
      citationsCount: 2,
    });

    return {
      ok: true,
      kind: 'docx',
      path: cleanPath,
      name: base,
      ext: ext.toUpperCase(),
      sizeBytes: 48_320,
      isSampleFallback: true,
      outline,
      docx: {
        wordCount: paragraphs.reduce((s, p) => s + countWords(p.text), 0),
        estimatedPages: 3,
        hasAutoToc: true,
        hasAbbreviationsTable: true,
        abbreviations: [
          { term: 'RAT', expansion: 'Recursive Agentic Tasking Harness' },
          { term: 'AST', expansion: 'Abstract Syntax Tree' },
          { term: 'TOC', expansion: 'Table of Contents (Word auto-field)' },
          { term: 'OOM', expansion: 'Out-of-Memory Signal (Exit 137)' },
        ],
        citationsCount: 2,
        paragraphs,
        tables: [
          {
            headers: ['Exit Code', 'Meaning', 'Retry Strategy'],
            rows: [
              ['0', 'Verified clean pass', 'None'],
              ['2', 'CLI usage / argparse error', 'Halt immediately'],
              ['3', 'Deterministic rule-gate stop', 'Surface to user'],
              ['124', 'Transient subprocess timeout', 'Retry once (1.5s jitter)'],
              ['137', 'Worker SIGKILL / OOM', 'Compact context + fresh turn'],
            ],
          },
        ],
        renderedPages: [
          {
            page: 1,
            textExcerpt:
              '1. Executive Scope & Agentic Harness Contract — RAT Desk orchestrates isolated git worktrees across concurrent agent branches...',
          },
          {
            page: 2,
            textExcerpt:
              '1.2 Exit Code & Retry Semantics — Transient worker timeouts (exit 124) retry once with jittered backoff; OOM kills (exit 137)...',
          },
          {
            page: 3,
            textExcerpt:
              '2. Document Attachment & Integrity Verification — Table of Contents (Auto) · Abbreviations (RAT, AST, TOC, OOM)...',
          },
        ],
      },
      integrity,
    };
  }

  if (ext === 'pdf') {
    return {
      ok: true,
      kind: 'pdf',
      path: cleanPath,
      name: base,
      ext: 'PDF',
      sizeBytes: 312_400,
      isSampleFallback: true,
      pdf: {
        pageCount: 3,
        currentPage: 1,
        pages: [
          {
            page: 1,
            text: `${base} — Page 1\n\nSystem Architecture Overview\n• Browser Workspace (React 19 + SVG Cosmic Canvas + HexMap)\n• Local Node/Express Bridge (/api/rat/* with strict localhost & path confinement)\n• Isolated Python RAT Core workers running in dedicated git worktrees.`,
          },
          {
            page: 2,
            text: `${base} — Page 2\n\nWorktree Lifecycle & Conflict Resolution\n• Each active chat operates on its own branch worktree.\n• Shared file mutations are flagged via the Conflict Radar before merge.\n• Rule-gate checks run deterministically before marking any node Proven.`,
          },
          {
            page: 3,
            text: `${base} — Page 3\n\nAppendix: Attachment & Preview Pipeline\n• .docx / .doc structural outline & integrity diffing\n• .pdf page rendering via PyMuPDF (fitz)\n• .csv / .tsv sortable table inspection`,
          },
        ],
      },
    };
  }

  if (ext === 'csv' || ext === 'tsv') {
    const sampleCsv = [
      'benchmark,tokens_before,tokens_after,savings_pct,status',
      'rat/cli.py,18400,6900,62.5%,pass',
      'rat/retry.py,11200,4300,61.6%,pass',
      'tests/test_retry.py,9400,3800,59.6%,pass',
      'docs/queue.md,6100,2900,52.5%,pass',
    ].join('\n');
    return {
      ok: true,
      kind: 'csv',
      path: cleanPath,
      name: base,
      ext: ext.toUpperCase(),
      isSampleFallback: true,
      text: sampleCsv,
      table: parseCsvPreview(sampleCsv),
    };
  }

  if (ext === 'md' || ext === 'markdown') {
    const md = `# ${base.replace(/\.md$/i, '')}\n\n## Reconciled Decisions\n- Keep worktree concurrency capped at **4 active lanes** per repository.\n- Reserve **exit code 3** for deterministic rule-gate halts; keep **exit code 2** for invalid CLI flags.\n- Enforce **15 MB** attachment cap with strict path confinement on preview/download.\n\n## Open Follow-Ups\n- Verify automated Word TOC refresh after report merge.\n- Confirm shared-file conflict queue ordering for \`rat/retry.py\`.`;
    return {
      ok: true,
      kind: 'markdown',
      path: cleanPath,
      name: base,
      ext: 'MD',
      isSampleFallback: true,
      text: md,
      outline: extractMarkdownOutline(md),
      lineCount: md.split('\n').length,
    };
  }

  const code =
    diffText && diffText.trim()
      ? diffText
      : `# ${cleanPath}\nclass RetryPolicy:\n    def __init__(self, clock_jitter):\n        self.clock_jitter = clock_jitter\n\n    def should_retry(self, exit_code: int) -> bool:\n        if exit_code == 137:\n            return False\n        return exit_code == 124\n\n    def sleep_delay(self, attempt: int) -> float:\n        return self.clock_jitter(1.5 * attempt)\n`;

  return {
    ok: true,
    kind: 'code',
    path: cleanPath,
    name: base,
    ext: ext.toUpperCase(),
    isSampleFallback: true,
    text: code,
    language: ext === 'py' ? 'python' : ext === 'ts' || ext === 'tsx' ? 'typescript' : ext,
    lineCount: code.split('\n').length,
  };
}
