import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ESCAPE_PRIORITY } from '../engine/escapeStack';
import { useEscapeLayer } from '../hooks/useEscapeLayer';
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  BookOpen,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Copy,
  Download,
  FileCode2,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  Image as ImageIcon,
  Layers,
  Paperclip,
  RefreshCw,
  Search,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  buildSampleArtifactPreview,
  type ArtifactPreviewPayload,
} from '../engine/docxIntegrity';
import { apiFetch } from '../engine/apiToken';
import { compareDocs } from '../hooks/useDocxIntegrity';
import { DocxIntegrityCard } from './DocxIntegrityCard';
import { attachmentDisplayName } from '../engine/attachmentName';

export interface ArtifactViewerRequest {
  filePath: string;
  displayName?: string;
  project?: string;
  diffText?: string;
  /** For a Word file the agent made: the documents it may come from. */
  compareInputs?: string[];
}

export interface ArtifactViewerProps {
  request: ArtifactViewerRequest | null;
  liveAvailable?: boolean;
  onClose: () => void;
  onAttachToReply?: (filePath: string) => void;
}

interface ParsedDiffHunk {
  header: string;
  lines: Array<{
    type: 'ctx' | 'add' | 'del';
    oldLine: number | null;
    newLine: number | null;
    text: string;
  }>;
}

function parseUnifiedDiff(diffText: string): ParsedDiffHunk[] {
  const hunks: ParsedDiffHunk[] = [];
  const rawLines = diffText.replace(/\r\n/g, '\n').split('\n');
  let cur: ParsedDiffHunk | null = null;
  let oldNum = 1;
  let newNum = 1;

  for (const line of rawLines) {
    if (line.startsWith('@@')) {
      const m = /@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
      oldNum = m ? Number(m[1]) : 1;
      newNum = m ? Number(m[2]) : 1;
      cur = { header: line, lines: [] };
      hunks.push(cur);
      continue;
    }
    if (line.startsWith('diff --git') || line.startsWith('index ') || line.startsWith('--- ') || line.startsWith('+++ ')) {
      continue;
    }
    if (!cur) {
      cur = { header: '@@ -1 +1 @@', lines: [] };
      hunks.push(cur);
    }
    if (line.startsWith('+')) {
      cur.lines.push({ type: 'add', oldLine: null, newLine: newNum++, text: line.slice(1) });
    } else if (line.startsWith('-')) {
      cur.lines.push({ type: 'del', oldLine: oldNum++, newLine: null, text: line.slice(1) });
    } else {
      const txt = line.startsWith(' ') ? line.slice(1) : line;
      cur.lines.push({ type: 'ctx', oldLine: oldNum++, newLine: newNum++, text: txt });
    }
  }
  return hunks.filter((h) => h.lines.length > 0);
}

function formatFileSize(bytes?: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function renderSafeMarkdownBlocks(text: string): Array<{ key: string; kind: 'h1' | 'h2' | 'h3' | 'ul' | 'code' | 'p'; content: string; items?: string[]; headingId?: string }> {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const blocks: Array<{ key: string; kind: 'h1' | 'h2' | 'h3' | 'ul' | 'code' | 'p'; content: string; items?: string[]; headingId?: string }> = [];
  let inCode = false;
  let codeBuf: string[] = [];
  let listBuf: string[] = [];

  const flushList = (idx: number) => {
    if (listBuf.length > 0) {
      blocks.push({ key: `ul-${idx}`, kind: 'ul', content: '', items: [...listBuf] });
      listBuf = [];
    }
  };

  lines.forEach((raw, idx) => {
    const line = raw.trimEnd();
    if (/^\s*```/.test(line)) {
      flushList(idx);
      if (inCode) {
        blocks.push({ key: `code-${idx}`, kind: 'code', content: codeBuf.join('\n') });
        codeBuf = [];
        inCode = false;
      } else {
        inCode = true;
      }
      return;
    }
    if (inCode) {
      codeBuf.push(raw);
      return;
    }
    const hm = /^(#{1,3})\s+(.+?)\s*#*$/.exec(line.trim());
    if (hm) {
      flushList(idx);
      const lvl = hm[1].length;
      blocks.push({
        key: `h-${idx}`,
        kind: lvl === 1 ? 'h1' : lvl === 2 ? 'h2' : 'h3',
        content: hm[2].trim(),
        headingId: `md-h-${idx}`,
      });
      return;
    }
    const lm = /^\s*[-*•]\s+(.+)$/.exec(line);
    if (lm) {
      listBuf.push(lm[1]);
      return;
    }
    flushList(idx);
    if (line.trim()) {
      blocks.push({ key: `p-${idx}`, kind: 'p', content: line.trim() });
    }
  });
  flushList(lines.length);
  if (inCode && codeBuf.length > 0) {
    blocks.push({ key: `code-end`, kind: 'code', content: codeBuf.join('\n') });
  }
  return blocks;
}

/** Safe inline formatting for bold (`**x**`) and inline code (`` `x` ``) using React nodes only. */
function renderInlineText(text: string) {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.map((part, i) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <strong key={i} className="font-semibold text-[var(--ink)]">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <code
          key={i}
          className="rounded-[4px] bg-[var(--bg-subtle)] px-1 py-0.5 font-mono text-[12.5px] text-[var(--ink)] border border-[var(--border)]"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    return <span key={i}>{part}</span>;
  });
}

export function ArtifactViewer({
  request,
  liveAvailable = true,
  onClose,
  onAttachToReply,
}: ArtifactViewerProps) {
  const [payload, setPayload] = useState<ArtifactPreviewPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedPath, setCopiedPath] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const [revealStatus, setRevealStatus] = useState<string | null>(null);

  // View modes
  const [docxMode, setDocxMode] = useState<'structure' | 'pages'>('structure');
  const [showAbbr, setShowAbbr] = useState(false);
  const [mdMode, setMdMode] = useState<'preview' | 'source'>('preview');
  const [diffMode, setDiffMode] = useState<'unified' | 'split' | 'file'>('unified');
  const [collapsedHunks, setCollapsedHunks] = useState<Record<number, boolean>>({});
  const [pdfPage, setPdfPage] = useState(1);
  const [pdfZoom, setPdfZoom] = useState(100);
  const [pdfQuery, setPdfQuery] = useState('');
  const [csvQuery, setCsvQuery] = useState('');
  const [csvSortCol, setCsvSortCol] = useState<number | null>(null);
  const [csvSortAsc, setCsvSortAsc] = useState(true);
  const [imgZoom, setImgZoom] = useState<'fit' | '100' | '150'>('fit');

  const bodyRef = useRef<HTMLDivElement | null>(null);
  const copyPathTimerRef = useRef<number | null>(null);
  const copyCodeTimerRef = useRef<number | null>(null);
  const revealTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyPathTimerRef.current !== null) window.clearTimeout(copyPathTimerRef.current);
      if (copyCodeTimerRef.current !== null) window.clearTimeout(copyCodeTimerRef.current);
      if (revealTimerRef.current !== null) window.clearTimeout(revealTimerRef.current);
    };
  }, []);

  const loadPreview = useCallback(async (req: ArtifactViewerRequest) => {
    setLoading(true);
    setError(null);
    setPayload(null);
    setPdfPage(1);
    setCsvQuery('');
    setCsvSortCol(null);
    setCollapsedHunks({});
    setDiffMode(req.diffText ? 'unified' : 'file');

    if (!liveAvailable) {
      setPayload(buildSampleArtifactPreview(req.filePath, req.diffText));
      setLoading(false);
      return;
    }

    // A file that cannot be read is said to be so: a sample in its place looked like the file itself
    try {
      const qs = new URLSearchParams({ path: req.filePath, project: req.project ?? '' });
      const res = await apiFetch(`/api/rat/preview?${qs.toString()}`);
      const data = (await res.json().catch(() => null)) as ArtifactPreviewPayload | null;
      if (res.ok && data?.ok) {
        setPayload(data);
        if (data.kind === 'docx' && req.compareInputs?.length) {
          const integrity = await compareDocs(req.filePath, req.compareInputs, req.project);
          if (integrity) setPayload({ ...data, integrity });
        }
      } else if (req.diffText?.trim()) {
        setPayload({ ...buildSampleArtifactPreview(req.filePath, req.diffText), isSampleFallback: false }); // the diff itself
      } else {
        setError(data?.error || 'This file could not be read.');
      }
    } catch {
      setError('Could not reach RAT.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!request) return;
    void loadPreview(request);
  }, [request, loadPreview]);

  useEscapeLayer(Boolean(request), ESCAPE_PRIORITY.artifactViewer, onClose);

  const parsedHunks = useMemo(
    () => (request?.diffText ? parseUnifiedDiff(request.diffText) : []),
    [request?.diffText]
  );

  const sortedCsvRows = useMemo(() => {
    const tbl = payload?.table;
    if (!tbl) return [];
    const q = csvQuery.trim().toLowerCase();
    let rows = q
      ? tbl.rows.filter((r) => r.some((cell) => cell.toLowerCase().includes(q)))
      : [...tbl.rows];
    if (csvSortCol !== null) {
      const col = csvSortCol;
      rows.sort((a, b) => {
        const av = a[col] ?? '';
        const bv = b[col] ?? '';
        const an = Number(av.replace(/[%,$]/g, ''));
        const bn = Number(bv.replace(/[%,$]/g, ''));
        const cmp =
          Number.isFinite(an) && Number.isFinite(bn) && av !== '' && bv !== ''
            ? an - bn
            : av.localeCompare(bv);
        return csvSortAsc ? cmp : -cmp;
      });
    }
    return rows;
  }, [payload?.table, csvQuery, csvSortCol, csvSortAsc]);

  const jumpToElement = (elId: string) => {
    const root = bodyRef.current;
    if (!root) return;
    const target = root.querySelector(`[data-jump-id="${elId}"]`);
    if (target) {
      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  if (!request) return null;

  const displayName =
    request.displayName ||
    // rat puts a hash (older: the time and a number) in front of an attached file's name
    attachmentDisplayName(payload?.name || request.filePath);

  const handleCopyPath = async () => {
    try {
      await navigator.clipboard.writeText(request.filePath);
      setCopiedPath(true);
      if (copyPathTimerRef.current !== null) window.clearTimeout(copyPathTimerRef.current);
      copyPathTimerRef.current = window.setTimeout(() => setCopiedPath(false), 1600);
    } catch {
      // clipboard blocked in restricted iframe
    }
  };

  const handleCopyCode = async () => {
    const content = request.diffText && diffMode !== 'file' ? request.diffText : payload?.text ?? '';
    if (!content) return;
    try {
      await navigator.clipboard.writeText(content);
      setCopiedCode(true);
      if (copyCodeTimerRef.current !== null) window.clearTimeout(copyCodeTimerRef.current);
      copyCodeTimerRef.current = window.setTimeout(() => setCopiedCode(false), 1600);
    } catch {
      // ignore
    }
  };

  const handleDownload = async () => {
    if (payload?.isSampleFallback && payload.text) {
      const blob = new Blob([payload.text], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = displayName;
      a.click();
      URL.revokeObjectURL(url);
      return;
    }
    const qs = new URLSearchParams({ path: request.filePath });
    if (request.project) qs.set('project', request.project);
    // A plain link would leave out the API token
    const res = await apiFetch(`/api/rat/download?${qs.toString()}`).catch(() => null);
    if (!res?.ok) {
      setRevealStatus('Could not download the file');
      return;
    }
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement('a');
    a.href = url;
    a.download = displayName;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleReveal = async () => {
    setRevealStatus(null);
    try {
      const res = await apiFetch('/api/rat/reveal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: request.filePath, project: request.project }),
      });
      if (res.ok) {
        setRevealStatus('Revealed in folder');
      } else {
        setRevealStatus('Path copied (local file not on host)');
        void handleCopyPath();
      }
    } catch {
      setRevealStatus('Unavailable in browser preview');
    }
    if (revealTimerRef.current !== null) window.clearTimeout(revealTimerRef.current);
    revealTimerRef.current = window.setTimeout(() => setRevealStatus(null), 2400);
  };

  const kindIcon = () => {
    switch (payload?.kind) {
      case 'docx':
        return <FileText size={15} className="text-[#5B8DEF]" />;
      case 'pdf':
        return <BookOpen size={15} className="text-[#E06C65]" />;
      case 'csv':
        return <FileSpreadsheet size={15} className="text-[#6FB592]" />;
      case 'image':
        return <ImageIcon size={15} className="text-[#D97757]" />;
      default:
        return <FileCode2 size={15} className="text-[var(--accent)]" />;
    }
  };

  const outlineItems = payload?.outline ?? [];

  return (
    <div
      className="fixed inset-0 z-60 flex justify-end bg-black/45 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label={`Artifact viewer: ${displayName}`}
      onClick={onClose}
    >
      <aside
        onClick={(e) => e.stopPropagation()}
        className="flex h-full w-full max-w-[820px] flex-col border-l border-[var(--border)] bg-[var(--bg)] text-[var(--ink)] shadow-2xl"
      >
        {/* Top Header */}
        <header className="flex items-start justify-between gap-3 border-b border-[var(--border)] px-5 py-3.5">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 min-w-0">
              {kindIcon()}
              <h2 className="truncate text-[14px] font-semibold tracking-[-0.01em] text-[var(--ink)]">
                {displayName}
              </h2>
              {payload?.ext ? (
                <span className="shrink-0 rounded-[4px] border border-[var(--border)] bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[11px] font-semibold text-[var(--ink-secondary)]">
                  {payload.ext}
                </span>
              ) : null}
              {payload?.sizeBytes ? (
                <span className="shrink-0 font-mono text-[11px] text-[var(--muted)] tabular-nums">
                  {formatFileSize(payload.sizeBytes)}
                </span>
              ) : null}
            </div>
            <div className="mt-0.5 flex items-center gap-2 text-[11px] text-[var(--muted)]">
              <span className="truncate font-mono">{request.filePath}</span>
              {payload?.isSampleFallback ? (
                <span className="shrink-0 rounded-[4px] bg-[var(--accent)]/12 px-1.5 py-0.5 text-[11px] font-medium text-[var(--accent)]">
                  Sample preview
                </span>
              ) : null}
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close artifact viewer"
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[6px] border border-[var(--border)] bg-[var(--bg-subtle)] text-[var(--muted)] hover:text-[var(--ink)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            <X size={14} />
          </button>
        </header>

        {/* File Operations Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--bg-subtle)] px-5 py-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={handleDownload}
              className="inline-flex h-7 items-center gap-1.5 rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-2.5 text-[12.5px] font-medium text-[var(--ink)] hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              <Download size={12.5} />
              Download
            </button>
            <button
              type="button"
              onClick={() => void handleReveal()}
              className="inline-flex h-7 items-center gap-1.5 rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-2.5 text-[12.5px] font-medium text-[var(--ink)] hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              <FolderOpen size={12.5} />
              Reveal in Finder
            </button>
            <button
              type="button"
              onClick={() => void handleCopyPath()}
              className="inline-flex h-7 items-center gap-1.5 rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-2.5 text-[12.5px] font-medium text-[var(--ink)] hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              {copiedPath ? <Check size={12.5} className="text-[var(--ok)]" /> : <Copy size={12.5} />}
              {copiedPath ? 'Copied path' : 'Copy path'}
            </button>
            {onAttachToReply ? (
              <button
                type="button"
                onClick={() => {
                  onAttachToReply(request.filePath);
                  onClose();
                }}
                className="inline-flex h-7 items-center gap-1.5 rounded-[6px] border border-[var(--accent)]/40 bg-[var(--accent)]/12 px-2.5 text-[12.5px] font-medium text-[var(--accent)] hover:bg-[var(--accent)]/20 cursor-pointer"
              >
                <Paperclip size={12.5} />
                Attach to reply
              </button>
            ) : null}
          </div>

          <div className="flex items-center gap-2">
            {revealStatus ? (
              <span className="text-[11px] text-[var(--muted)]">{revealStatus}</span>
            ) : null}

            {/* Kind-specific mode toggles */}
            {payload?.kind === 'docx' ? (
              <div className="inline-flex rounded-[6px] border border-[var(--border)] bg-[var(--bg)] p-0.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => setDocxMode('structure')}
                  className={`rounded-[4px] px-2 py-0.5 font-medium cursor-pointer ${
                    docxMode === 'structure'
                      ? 'bg-[var(--btn-primary)] text-[var(--btn-primary-ink)]'
                      : 'text-[var(--muted)] hover:text-[var(--ink)]'
                  }`}
                >
                  Structure
                </button>
                <button
                  type="button"
                  onClick={() => setDocxMode('pages')}
                  className={`rounded-[4px] px-2 py-0.5 font-medium cursor-pointer ${
                    docxMode === 'pages'
                      ? 'bg-[var(--btn-primary)] text-[var(--btn-primary-ink)]'
                      : 'text-[var(--muted)] hover:text-[var(--ink)]'
                  }`}
                >
                  Pages
                </button>
              </div>
            ) : null}

            {payload?.kind === 'markdown' ? (
              <div className="inline-flex rounded-[6px] border border-[var(--border)] bg-[var(--bg)] p-0.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => setMdMode('preview')}
                  className={`rounded-[4px] px-2 py-0.5 font-medium cursor-pointer ${
                    mdMode === 'preview'
                      ? 'bg-[var(--btn-primary)] text-[var(--btn-primary-ink)]'
                      : 'text-[var(--muted)] hover:text-[var(--ink)]'
                  }`}
                >
                  Preview
                </button>
                <button
                  type="button"
                  onClick={() => setMdMode('source')}
                  className={`rounded-[4px] px-2 py-0.5 font-medium cursor-pointer ${
                    mdMode === 'source'
                      ? 'bg-[var(--btn-primary)] text-[var(--btn-primary-ink)]'
                      : 'text-[var(--muted)] hover:text-[var(--ink)]'
                  }`}
                >
                  Source
                </button>
              </div>
            ) : null}

            {payload?.kind === 'code' && parsedHunks.length > 0 ? (
              <div className="inline-flex rounded-[6px] border border-[var(--border)] bg-[var(--bg)] p-0.5 text-[11px]">
                {(['unified', 'split', 'file'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setDiffMode(m)}
                    className={`rounded-[4px] px-2 py-0.5 font-medium capitalize cursor-pointer ${
                      diffMode === m
                        ? 'bg-[var(--btn-primary)] text-[var(--btn-primary-ink)]'
                        : 'text-[var(--muted)] hover:text-[var(--ink)]'
                    }`}
                  >
                    {m === 'split' ? 'Side-by-Side' : m}
                  </button>
                ))}
              </div>
            ) : null}

            {payload?.kind === 'code' || payload?.kind === 'markdown' ? (
              <button
                type="button"
                onClick={() => void handleCopyCode()}
                className="inline-flex h-7 items-center gap-1 rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-2 text-[11px] font-medium text-[var(--ink-secondary)] hover:text-[var(--ink)] cursor-pointer"
              >
                {copiedCode ? <Check size={12} className="text-[var(--ok)]" /> : <Copy size={12} />}
                {copiedCode ? 'Copied' : 'Copy'}
              </button>
            ) : null}
          </div>
        </div>

        {/* Body */}
        <div className="flex min-h-0 flex-1 overflow-hidden">
          {/* Loading Skeleton */}
          {loading ? (
            <div className="flex-1 space-y-4 p-6">
              <div className="h-5 w-2/5 animate-pulse rounded bg-[var(--bg-subtle)]" />
              <div className="h-24 w-full animate-pulse rounded-[8px] bg-[var(--bg-subtle)]" />
              <div className="space-y-2.5">
                <div className="h-3.5 w-full animate-pulse rounded bg-[var(--bg-subtle)]" />
                <div className="h-3.5 w-11/12 animate-pulse rounded bg-[var(--bg-subtle)]" />
                <div className="h-3.5 w-4/5 animate-pulse rounded bg-[var(--bg-subtle)]" />
              </div>
            </div>
          ) : error ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
              <AlertCircle size={22} className="text-[var(--danger)]" />
              <div className="text-[14px] font-medium text-[var(--ink)]">{error}</div>
              <button
                type="button"
                onClick={() => void loadPreview(request)}
                className="inline-flex h-8 items-center gap-1.5 rounded-[6px] bg-[var(--btn-primary)] px-3 text-[12.5px] font-medium text-[var(--btn-primary-ink)] hover:opacity-90 cursor-pointer"
              >
                <RefreshCw size={13} />
                Retry preview
              </button>
            </div>
          ) : payload ? (
            <>
              {/* Optional Outline Sidebar for DOCX & Markdown */}
              {((payload.kind === 'docx' && docxMode === 'structure') ||
                (payload.kind === 'markdown' && mdMode === 'preview')) &&
              outlineItems.length > 0 ? (
                <nav
                  aria-label="Document outline"
                  className="hidden sm:flex w-[210px] shrink-0 flex-col border-r border-[var(--border)] bg-[var(--bg-subtle)]/40 overflow-y-auto px-3 py-3.5"
                >
                  <div className="mb-2 px-1.5 text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--muted)]">
                    Outline
                  </div>
                  <div className="space-y-0.5">
                    {outlineItems.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => jumpToElement(item.id)}
                        className={`block w-full truncate rounded-[5px] py-1 pr-2 text-left text-[12.5px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] cursor-pointer ${
                          item.level === 1
                            ? 'pl-1.5 font-medium text-[var(--ink)]'
                            : item.level === 2
                              ? 'pl-4'
                              : 'pl-6 text-[11px] text-[var(--muted)]'
                        }`}
                        title={item.text}
                      >
                        {item.text}
                      </button>
                    ))}
                  </div>
                </nav>
              ) : null}

              {/* Main Scrollable Viewport */}
              <div ref={bodyRef} className="min-w-0 flex-1 overflow-y-auto p-5">
                {/* DOCX RENDERER */}
                {payload.kind === 'docx' && payload.docx ? (
                  <div className="space-y-4">
                    {/* Docx Summary Strip */}
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-[8px] border border-[var(--border)] bg-[var(--bg-subtle)] px-3.5 py-2 text-[12.5px] text-[var(--ink-secondary)]">
                      <span className="font-mono tabular-nums">
                        <strong className="font-semibold text-[var(--ink)]">
                          {payload.docx.wordCount.toLocaleString()}
                        </strong>{' '}
                        words
                      </span>
                      <span className="font-mono tabular-nums">
                        ~<strong className="font-semibold text-[var(--ink)]">{payload.docx.estimatedPages}</strong>{' '}
                        pages
                      </span>
                      {/* Of an old .doc only the text can be read, so nothing is said about the rest */}
                      {payload.ext !== 'DOC' && <><span>
                        Auto TOC:{' '}
                        <strong className={payload.docx.hasAutoToc ? 'text-[var(--ok)]' : 'text-[var(--warning)]'}>
                          {payload.docx.hasAutoToc ? '✓ Present' : '✕ Missing'}
                        </strong>
                      </span>
                      <span>
                        Abbreviations:{' '}
                        <strong className={payload.docx.hasAbbreviationsTable ? 'text-[var(--ok)]' : 'text-[var(--muted)]'}>
                          {payload.docx.hasAbbreviationsTable ? `✓ ${payload.docx.abbreviations.length || ''}` : 'None'}
                        </strong>
                      </span></>}
                    </div>

                    {/* Content Integrity Verification Card */}
                    {payload.integrity ? (
                      <DocxIntegrityCard
                        report={payload.integrity}
                        onJumpParagraph={(pIdx) => jumpToElement(`docx-p-${pIdx}`)}
                      />
                    ) : null}

                    {/* Collapsible Abbreviations Table */}
                    {payload.docx.abbreviations.length > 0 ? (
                      <div className="rounded-[8px] border border-[var(--border)] bg-[var(--bg)] overflow-hidden">
                        <button
                          type="button"
                          onClick={() => setShowAbbr((v) => !v)}
                          className="flex w-full items-center justify-between px-3.5 py-2 text-[12.5px] font-medium text-[var(--ink)] hover:bg-[var(--bg-hover)] cursor-pointer"
                        >
                          <span className="inline-flex items-center gap-1.5">
                            {showAbbr ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                            Abbreviations ({payload.docx.abbreviations.length})
                          </span>
                          <span className="text-[11px] text-[var(--muted)]">
                            {payload.docx.citationsCount} citations detected
                          </span>
                        </button>
                        {showAbbr ? (
                          <div className="border-t border-[var(--border)] px-3.5 py-2">
                            <table className="w-full text-left text-[12.5px]">
                              <tbody>
                                {payload.docx.abbreviations.map((ab) => (
                                  <tr key={ab.term} className="border-b border-[var(--border)]/50 last:border-b-0">
                                    <td className="py-1.5 pr-4 font-mono font-semibold text-[var(--ink)] w-[90px]">
                                      {ab.term}
                                    </td>
                                    <td className="py-1.5 text-[var(--ink-secondary)]">{ab.expansion}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        ) : null}
                      </div>
                    ) : null}

                    {docxMode === 'structure' ? (
                      <article className="space-y-3 rounded-[9px] border border-[var(--border)] bg-[var(--bg)] p-5">
                        {payload.docx.paragraphs.map((p) => {
                          const headingJumpId = p.headingLevel ? `docx-h-${p.index}` : undefined;
                          const bodyJumpId = `docx-p-${p.index}`;
                          if (p.headingLevel === 1) {
                            return (
                              <h3
                                key={p.index}
                                data-jump-id={headingJumpId}
                                className="pt-2 first:pt-0 text-[16px] font-semibold tracking-[-0.015em] text-[var(--ink)]"
                              >
                                {p.text}
                              </h3>
                            );
                          }
                          if (p.headingLevel === 2) {
                            return (
                              <h4
                                key={p.index}
                                data-jump-id={headingJumpId}
                                className="pt-1.5 text-[14px] font-semibold text-[var(--ink)]"
                              >
                                {p.text}
                              </h4>
                            );
                          }
                          if (p.headingLevel === 3) {
                            return (
                              <h5
                                key={p.index}
                                data-jump-id={headingJumpId}
                                className="pt-1 text-[12.5px] font-semibold text-[var(--ink-secondary)]"
                              >
                                {p.text}
                              </h5>
                            );
                          }
                          return (
                            <p
                              key={p.index}
                              data-jump-id={bodyJumpId}
                              className="text-[12.5px] leading-[1.68] text-[var(--ink-secondary)]"
                            >
                              {p.text}
                            </p>
                          );
                        })}

                        {payload.docx.tables.map((tbl, tIdx) => (
                          <div key={tIdx} className="mt-4 overflow-x-auto rounded-[7px] border border-[var(--border)]">
                            <table className="w-full border-collapse text-left text-[12.5px]">
                              {tbl.headers.length > 0 ? (
                                <thead className="bg-[var(--bg-subtle)] text-[var(--ink)]">
                                  <tr>
                                    {tbl.headers.map((h, i) => (
                                      <th key={i} className="border-b border-[var(--border)] px-3 py-2 font-semibold">
                                        {h}
                                      </th>
                                    ))}
                                  </tr>
                                </thead>
                              ) : null}
                              <tbody>
                                {tbl.rows.map((r, rIdx) => (
                                  <tr key={rIdx} className="border-b border-[var(--border)]/60 last:border-b-0">
                                    {r.map((cell, cIdx) => (
                                      <td
                                        key={cIdx}
                                        className="px-3 py-1.5 text-[var(--ink-secondary)] font-mono first:text-[var(--ink)]"
                                      >
                                        {cell}
                                      </td>
                                    ))}
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        ))}
                      </article>
                    ) : (
                      /* Pages view */
                      <div className="space-y-4">
                        {(payload.docx.renderedPages ?? []).length > 0 ? (
                          payload.docx.renderedPages!.map((pg) => (
                            <div
                              key={pg.page}
                              className="rounded-[9px] border border-[var(--border)] bg-[var(--bg-subtle)]/50 p-4"
                            >
                              <div className="mb-2 flex items-center justify-between text-[11px] font-mono text-[var(--muted)]">
                                <span>Page {pg.page}</span>
                                <span>{displayName}</span>
                              </div>
                              {pg.imageDataUrl ? (
                                <img
                                  src={pg.imageDataUrl}
                                  alt={`Page ${pg.page}`}
                                  className="w-full rounded-[6px] border border-[var(--border)] bg-white"
                                />
                              ) : (
                                <div className="rounded-[6px] border border-[var(--border)] bg-[var(--bg)] p-5 text-[12.5px] leading-relaxed text-[var(--ink-secondary)] min-h-[160px]">
                                  {pg.textExcerpt}
                                </div>
                              )}
                            </div>
                          ))
                        ) : (
                          <div className="rounded-[8px] border border-[var(--border)] bg-[var(--bg-subtle)]/50 p-6 text-center text-[12.5px] text-[var(--muted)]">
                            Install LibreOffice + PyMuPDF locally to render pixel-exact Word pages. Structure mode shows the complete parsed document.
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                ) : null}

                {/* PDF RENDERER */}
                {payload.kind === 'pdf' && payload.pdf ? (
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] border border-[var(--border)] bg-[var(--bg-subtle)] px-3 py-2">
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={pdfPage <= 1}
                          onClick={() => setPdfPage((p) => Math.max(1, p - 1))}
                          className="inline-flex h-7 w-7 items-center justify-center rounded-[5px] border border-[var(--border)] bg-[var(--bg)] disabled:text-[var(--muted)] cursor-pointer"
                          aria-label="Previous page"
                        >
                          <ChevronLeft size={14} />
                        </button>
                        <span className="px-2 font-mono text-[12.5px] tabular-nums">
                          Page {pdfPage} / {payload.pdf.pageCount}
                        </span>
                        <button
                          type="button"
                          disabled={pdfPage >= payload.pdf.pageCount}
                          onClick={() => setPdfPage((p) => Math.min(payload.pdf!.pageCount, p + 1))}
                          className="inline-flex h-7 w-7 items-center justify-center rounded-[5px] border border-[var(--border)] bg-[var(--bg)] disabled:text-[var(--muted)] cursor-pointer"
                          aria-label="Next page"
                        >
                          <ChevronRight size={14} />
                        </button>
                      </div>

                      <div className="flex items-center gap-2">
                        <div className="relative">
                          <Search size={12} className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-[var(--muted)]" />
                          <input
                            type="text"
                            value={pdfQuery}
                            onChange={(e) => setPdfQuery(e.target.value)}
                            placeholder="Find in PDF…"
                            aria-label="Find in PDF"
                            className="h-7 w-[150px] rounded-[5px] border border-[var(--border)] bg-[var(--bg)] pl-6 pr-2 text-[12.5px] text-[var(--ink)] placeholder:text-[var(--muted)] focus:outline-none focus:border-[var(--accent)]"
                          />
                        </div>
                        <button
                          type="button"
                          onClick={() => setPdfZoom((z) => Math.max(75, z - 25))}
                          className="inline-flex h-7 w-7 items-center justify-center rounded-[5px] border border-[var(--border)] bg-[var(--bg)] cursor-pointer"
                          aria-label="Zoom out"
                        >
                          <ZoomOut size={13} />
                        </button>
                        <span className="font-mono text-[11px] tabular-nums w-[38px] text-center">{pdfZoom}%</span>
                        <button
                          type="button"
                          onClick={() => setPdfZoom((z) => Math.min(150, z + 25))}
                          className="inline-flex h-7 w-7 items-center justify-center rounded-[5px] border border-[var(--border)] bg-[var(--bg)] cursor-pointer"
                          aria-label="Zoom in"
                        >
                          <ZoomIn size={13} />
                        </button>
                      </div>
                    </div>

                    {(() => {
                      const activePg =
                        payload.pdf.pages.find((p) => p.page === pdfPage) ?? payload.pdf.pages[0];
                      if (!activePg) return null;
                      const q = pdfQuery.trim().toLowerCase();
                      const matchPages = q
                        ? payload.pdf.pages.filter((p) => p.text.toLowerCase().includes(q)).map((p) => p.page)
                        : [];
                      return (
                        <div className="space-y-2">
                          {q ? (
                            <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--muted)]">
                              <span>
                                Matches on {matchPages.length} page{matchPages.length === 1 ? '' : 's'}:
                              </span>
                              {matchPages.map((pgNum) => (
                                <button
                                  key={pgNum}
                                  type="button"
                                  onClick={() => setPdfPage(pgNum)}
                                  className={`rounded px-1.5 py-0.5 font-mono text-[11px] cursor-pointer ${
                                    pgNum === pdfPage
                                      ? 'bg-[var(--btn-primary)] text-[var(--btn-primary-ink)]'
                                      : 'bg-[var(--bg-subtle)] text-[var(--ink)] hover:bg-[var(--bg-hover)]'
                                  }`}
                                >
                                  p.{pgNum}
                                </button>
                              ))}
                            </div>
                          ) : null}

                          <div
                            className="overflow-auto rounded-[9px] border border-[var(--border)] bg-[var(--bg-subtle)]/40 p-4"
                          >
                            {activePg.imageDataUrl ? (
                              <img
                                src={activePg.imageDataUrl}
                                alt={`PDF page ${activePg.page}`}
                                style={{ width: `${pdfZoom}%` }}
                                className="mx-auto rounded-[6px] border border-[var(--border)] bg-white shadow-sm"
                              />
                            ) : (
                              <pre
                                style={{ fontSize: `${Math.round(13 * (pdfZoom / 100))}px` }}
                                className="whitespace-pre-wrap rounded-[6px] border border-[var(--border)] bg-[var(--bg)] p-5 font-sans leading-[1.7] text-[var(--ink-secondary)]"
                              >
                                {activePg.text}
                              </pre>
                            )}
                          </div>
                        </div>
                      );
                    })()}
                  </div>
                ) : null}

                {/* MARKDOWN RENDERER */}
                {payload.kind === 'markdown' ? (
                  mdMode === 'preview' ? (
                    <article className="space-y-3 rounded-[9px] border border-[var(--border)] bg-[var(--bg)] p-5">
                      {renderSafeMarkdownBlocks(payload.text ?? '').map((b) => {
                        if (b.kind === 'h1') {
                          return (
                            <h3
                              key={b.key}
                              data-jump-id={b.headingId}
                              className="pt-1 text-[17px] font-semibold tracking-[-0.015em] text-[var(--ink)]"
                            >
                              {b.content}
                            </h3>
                          );
                        }
                        if (b.kind === 'h2') {
                          return (
                            <h4
                              key={b.key}
                              data-jump-id={b.headingId}
                              className="pt-2 text-[14px] font-semibold text-[var(--ink)]"
                            >
                              {b.content}
                            </h4>
                          );
                        }
                        if (b.kind === 'h3') {
                          return (
                            <h5
                              key={b.key}
                              data-jump-id={b.headingId}
                              className="pt-1.5 text-[12.5px] font-semibold text-[var(--ink-secondary)]"
                            >
                              {b.content}
                            </h5>
                          );
                        }
                        if (b.kind === 'ul' && b.items) {
                          return (
                            <ul key={b.key} className="list-disc space-y-1 pl-5 text-[12.5px] leading-[1.65] text-[var(--ink-secondary)]">
                              {b.items.map((item, idx) => (
                                <li key={idx}>{renderInlineText(item)}</li>
                              ))}
                            </ul>
                          );
                        }
                        if (b.kind === 'code') {
                          return (
                            <pre
                              key={b.key}
                              className="overflow-x-auto rounded-[7px] border border-[var(--border)] bg-[var(--bg-subtle)] p-3 font-mono text-[12.5px] text-[var(--ink)]"
                            >
                              {b.content}
                            </pre>
                          );
                        }
                        return (
                          <p key={b.key} className="text-[12.5px] leading-[1.68] text-[var(--ink-secondary)]">
                            {renderInlineText(b.content)}
                          </p>
                        );
                      })}
                    </article>
                  ) : (
                    <pre className="overflow-x-auto rounded-[8px] border border-[var(--border)] bg-[var(--bg-subtle)] p-4 font-mono text-[12.5px] leading-relaxed text-[var(--ink)]">
                      {payload.text}
                    </pre>
                  )
                ) : null}

                {/* CSV / TSV RENDERER */}
                {payload.kind === 'csv' && payload.table ? (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="relative flex-1 max-w-[280px]">
                        <Search size={12.5} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--muted)]" />
                        <input
                          type="text"
                          value={csvQuery}
                          onChange={(e) => setCsvQuery(e.target.value)}
                          placeholder="Filter rows…"
                          aria-label="Filter rows"
                          className="h-8 w-full rounded-[6px] border border-[var(--border)] bg-[var(--bg)] pl-8 pr-2.5 text-[12.5px] text-[var(--ink)] placeholder:text-[var(--muted)] focus:outline-none focus:border-[var(--accent)]"
                        />
                      </div>
                      <span className="font-mono text-[11px] text-[var(--muted)] tabular-nums">
                        {sortedCsvRows.length} / {payload.table.totalRows} rows
                      </span>
                    </div>

                    <div className="overflow-x-auto rounded-[8px] border border-[var(--border)]">
                      <table className="w-full border-collapse text-left text-[12.5px]">
                        <thead className="bg-[var(--bg-subtle)] text-[var(--ink)]">
                          <tr>
                            {payload.table.headers.map((h, colIdx) => {
                              const active = csvSortCol === colIdx;
                              return (
                                <th key={colIdx} className="border-b border-[var(--border)] px-3 py-2 font-semibold">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      if (csvSortCol === colIdx) {
                                        setCsvSortAsc((a) => !a);
                                      } else {
                                        setCsvSortCol(colIdx);
                                        setCsvSortAsc(true);
                                      }
                                    }}
                                    className="inline-flex items-center gap-1 hover:text-[var(--accent)] cursor-pointer"
                                  >
                                    <span>{h}</span>
                                    {active ? (
                                      csvSortAsc ? <ArrowUp size={11} /> : <ArrowDown size={11} />
                                    ) : null}
                                  </button>
                                </th>
                              );
                            })}
                          </tr>
                        </thead>
                        <tbody>
                          {sortedCsvRows.map((row, rIdx) => (
                            <tr
                              key={rIdx}
                              className="border-b border-[var(--border)] last:border-b-0 hover:bg-[var(--bg-hover)]"
                            >
                              {row.map((cell, cIdx) => (
                                <td
                                  key={cIdx}
                                  className="px-3 py-1.5 font-mono text-[12.5px] text-[var(--ink-secondary)] tabular-nums first:text-[var(--ink)]"
                                >
                                  {cell}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                ) : null}

                {/* IMAGE LIGHTBOX */}
                {payload.kind === 'image' && payload.imageDataUrl ? (
                  <div className="space-y-3">
                    <div className="flex items-center justify-end gap-1.5">
                      {(['fit', '100', '150'] as const).map((z) => (
                        <button
                          key={z}
                          type="button"
                          onClick={() => setImgZoom(z)}
                          className={`rounded-[5px] border px-2 py-0.5 text-[11px] font-mono cursor-pointer ${
                            imgZoom === z
                              ? 'border-[var(--accent)] bg-[var(--accent)]/15 text-[var(--accent)]'
                              : 'border-[var(--border)] text-[var(--muted)] hover:text-[var(--ink)]'
                          }`}
                        >
                          {z === 'fit' ? 'Fit' : `${z}%`}
                        </button>
                      ))}
                    </div>
                    <div className="overflow-auto rounded-[9px] border border-[var(--border)] bg-[var(--bg-subtle)]/50 p-4 text-center">
                      <img
                        src={payload.imageDataUrl}
                        alt={displayName}
                        className="mx-auto rounded-[6px]"
                        style={
                          imgZoom === 'fit'
                            ? { maxWidth: '100%', height: 'auto' }
                            : { width: `${imgZoom}%`, maxWidth: 'none' }
                        }
                      />
                    </div>
                  </div>
                ) : null}

                {/* CODE & DIFF RENDERER */}
                {payload.kind === 'code' ? (
                  parsedHunks.length > 0 && diffMode !== 'file' ? (
                    <div className="space-y-3">
                      {parsedHunks.map((hunk, hIdx) => {
                        const collapsed = Boolean(collapsedHunks[hIdx]);
                        return (
                          <div
                            key={hIdx}
                            className="overflow-hidden rounded-[8px] border border-[var(--border)] bg-[var(--bg)]"
                          >
                            <button
                              type="button"
                              onClick={() =>
                                setCollapsedHunks((prev) => ({ ...prev, [hIdx]: !prev[hIdx] }))
                              }
                              className="flex w-full items-center justify-between bg-[var(--bg-subtle)] px-3 py-1.5 font-mono text-[11px] text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
                            >
                              <span className="inline-flex items-center gap-1.5">
                                {collapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                                {hunk.header}
                              </span>
                              <span className="inline-flex items-center gap-1 text-[11px]">
                                {diffMode === 'split' ? <Columns2 size={11} /> : <Layers size={11} />}
                                {hunk.lines.length} lines
                              </span>
                            </button>
                            {!collapsed ? (
                              diffMode === 'unified' ? (
                                <div className="overflow-x-auto font-mono text-[12.5px] leading-[1.6]">
                                  {hunk.lines.map((ln, idx) => (
                                    <div
                                      key={idx}
                                      className={`flex px-2 ${
                                        ln.type === 'add'
                                          ? 'bg-[var(--ok)]/12 text-[var(--ok)]'
                                          : ln.type === 'del'
                                            ? 'bg-[var(--danger)]/12 text-[var(--danger)]'
                                            : 'text-[var(--ink-secondary)]'
                                      }`}
                                    >
                                      <span className="w-9 shrink-0 select-none pr-2 text-right text-[11px] text-[var(--muted)] tabular-nums">
                                        {ln.oldLine ?? ''}
                                      </span>
                                      <span className="w-9 shrink-0 select-none pr-2 text-right text-[11px] text-[var(--muted)] tabular-nums">
                                        {ln.newLine ?? ''}
                                      </span>
                                      <span className="w-4 shrink-0 select-none">
                                        {ln.type === 'add' ? '+' : ln.type === 'del' ? '-' : ' '}
                                      </span>
                                      <span className="whitespace-pre">{ln.text}</span>
                                    </div>
                                  ))}
                                </div>
                              ) : (
                                /* Side-by-side diff */
                                <div className="grid grid-cols-2 divide-x divide-[var(--border)] overflow-x-auto font-mono text-[11px] leading-[1.6]">
                                  <div>
                                    {hunk.lines.map((ln, idx) => (
                                      <div
                                        key={idx}
                                        className={`flex px-2 min-h-[19px] ${
                                          ln.type === 'del'
                                            ? 'bg-[var(--danger)]/12 text-[var(--danger)]'
                                            : ln.type === 'add'
                                              ? 'bg-[var(--bg-subtle)]/40 text-transparent'
                                              : 'text-[var(--ink-secondary)]'
                                        }`}
                                      >
                                        <span className="w-8 shrink-0 select-none pr-2 text-right text-[11px] text-[var(--muted)] tabular-nums">
                                          {ln.oldLine ?? ''}
                                        </span>
                                        <span className="whitespace-pre">
                                          {ln.type === 'add' ? ' ' : ln.text}
                                        </span>
                                      </div>
                                    ))}
                                  </div>
                                  <div>
                                    {hunk.lines.map((ln, idx) => (
                                      <div
                                        key={idx}
                                        className={`flex px-2 min-h-[19px] ${
                                          ln.type === 'add'
                                            ? 'bg-[var(--ok)]/12 text-[var(--ok)]'
                                            : ln.type === 'del'
                                              ? 'bg-[var(--bg-subtle)]/40 text-transparent'
                                              : 'text-[var(--ink-secondary)]'
                                        }`}
                                      >
                                        <span className="w-8 shrink-0 select-none pr-2 text-right text-[11px] text-[var(--muted)] tabular-nums">
                                          {ln.newLine ?? ''}
                                        </span>
                                        <span className="whitespace-pre">
                                          {ln.type === 'del' ? ' ' : ln.text}
                                        </span>
                                      </div>
                                    ))}
                                  </div>
                                </div>
                              )
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="overflow-x-auto rounded-[8px] border border-[var(--border)] bg-[var(--bg-subtle)]/40 font-mono text-[12.5px] leading-[1.62]">
                      {(payload.text ?? '').replace(/\r\n/g, '\n').split('\n').map((line, i) => (
                        <div key={i} className="flex px-3 hover:bg-[var(--bg-hover)]/40">
                          <span className="w-10 shrink-0 select-none pr-3 text-right text-[11px] text-[var(--muted)] tabular-nums">
                            {i + 1}
                          </span>
                          <span className="whitespace-pre text-[var(--ink)]">{line}</span>
                        </div>
                      ))}
                    </div>
                  )
                ) : null}
              </div>
            </>
          ) : null}
        </div>
      </aside>
    </div>
  );
}
