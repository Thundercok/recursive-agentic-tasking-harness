import { useEffect, useRef, useState } from 'react';
import {
  ArrowUpRight,
  BookOpen,
  FileText,
  Loader2,
  Search,
  Send,
  Trash2,
  Upload,
} from 'lucide-react';
import type { CitationSource, PageReaderState, WorkspaceDocument } from '../types';
import { hybridSearchPages, verifyAnswerAgainstEvidence } from '../engine/hybridSearch';
import { formatQaSourceLabel, requestDocumentAnswer } from '../engine/qaBridge';
import { pageTextForTranslation } from '../engine/translateBridge';
import { addUploadedDocs, buildQaPassages, parseUploadedFile, saveDocsToStorage } from '../engine/pdfParser';
import { PageReaderPane } from '../components/PageReaderPane';
import type { ToolHostBridge } from './registry';

const STORAGE_DOCS_KEY = 'rat_desk_custom_docs_v1';

function loadDocs(): WorkspaceDocument[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_DOCS_KEY);
    return raw ? (JSON.parse(raw) as WorkspaceDocument[]) : [];
  } catch {
    return [];
  }
}

interface DocumentsToolPanelProps {
  initialQuery?: string;
  host: ToolHostBridge;
  onDocCountChange?: (count: number) => void;
}

export function DocumentsToolPanel({
  initialQuery = '',
  host,
  onDocCountChange,
}: DocumentsToolPanelProps) {
  const [documents, setDocuments] = useState<WorkspaceDocument[]>(loadDocs);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState(initialQuery);
  const [qaQuery, setQaQuery] = useState('');
  const [qaLoading, setQaLoading] = useState(false);
  const [qaResult, setQaResult] = useState<{
    answer: string;
    sourceLabel: string;
    citations: CitationSource[];
    verified: boolean;
  } | null>(null);
  const [qaError, setQaError] = useState<string | null>(null);
  const [pageReader, setPageReader] = useState<PageReaderState | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!saveDocsToStorage(window.localStorage, documents, STORAGE_DOCS_KEY) && documents.length > 0) {
      setUploadError(
        'Browser storage is full: this library will not survive a reload. Remove large documents to keep the rest.'
      );
    }
    onDocCountChange?.(documents.length);
  }, [documents, onDocCountChange]);

  useEffect(() => {
    if (initialQuery) setSearchQuery(initialQuery);
  }, [initialQuery]);

  async function handleUploadFiles(files: FileList) {
    setUploading(true);
    setUploadError(null);
    const added: WorkspaceDocument[] = [];
    const errors: string[] = [];
    for (const file of Array.from(files)) {
      try {
        const { doc, notice } = await parseUploadedFile(file);
        added.push(doc);
        if (notice) errors.push(notice);
      } catch (err) {
        errors.push(`${file.name}: ${err instanceof Error ? err.message : 'parse failed'}`);
      }
    }
    if (added.length > 0) {
      const { skipped } = addUploadedDocs(documents, added);
      setDocuments((prev) => addUploadedDocs(prev, added).documents);
      const count = added.length - skipped.length;
      if (count > 0) host.notify(`Indexed ${count} document${count === 1 ? '' : 's'}.`);
      if (skipped.length > 0) errors.push(`Already indexed, not added again: ${skipped.join(', ')}`);
    }
    if (errors.length > 0) {
      setUploadError(errors.join(' · '));
    }
    setUploading(false);
  }

  function handleDeleteDoc(id: string) {
    setDocuments((prev) => prev.filter((d) => d.id !== id));
    if (pageReader?.docId === id) {
      setPageReader(null);
    }
  }

  const hits = searchQuery.trim()
    ? hybridSearchPages(documents, searchQuery.trim(), { limit: 6 })
    : [];

  async function handleAskDocs(e: React.FormEvent) {
    e.preventDefault();
    const q = qaQuery.trim();
    if (!q || documents.length === 0 || qaLoading) return;
    setQaLoading(true);
    setQaError(null);
    try {
      const passages = hybridSearchPages(documents, q, { limit: 5 });
      if (passages.length === 0) {
        setQaResult({
          answer: 'No relevant passages found in indexed documents for that question.',
          sourceLabel: 'local index',
          citations: [],
          verified: false,
        });
        return;
      }

      const qaPassages = buildQaPassages(passages, documents);
      const result = await requestDocumentAnswer({
        query: q,
        passages: qaPassages,
      });

      const bulletText = result.bullets
        .map((b) => (b.term ? `• ${b.term}: ${b.detail}` : `• ${b.detail}`))
        .join('\n');
      const answerText = result.found
        ? [result.title, bulletText].filter(Boolean).join('\n\n') || 'Grounded answer returned.'
        : 'Indexed passages did not contain enough evidence to answer directly.';

      const verified = verifyAnswerAgainstEvidence(
        answerText,
        qaPassages.map((p) => p.text)
      );
      const baseSource = formatQaSourceLabel(result.source);
      const sourceLabel = result.model ? `${baseSource} · ${result.model}` : baseSource;

      setQaResult({
        answer: answerText,
        sourceLabel,
        citations: passages.slice(0, 3).map((p) => ({
          docId: p.docId,
          docName: p.docName,
          pageNumber: p.pageNumber,
          section: p.heading || `Page ${p.pageNumber}`,
          excerpt: p.snippet,
        })),
        verified: verified.passed,
      });
    } catch (err) {
      setQaError(err instanceof Error ? err.message : 'Document Q&A failed.');
    } finally {
      setQaLoading(false);
    }
  }

  const activeReaderDoc = pageReader
    ? documents.find((d) => d.id === pageReader.docId) ?? null
    : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-4 space-y-4">
      {/* Upload & Local Library Header */}
      <div className="flex items-center justify-between gap-3 border-b border-[var(--hairline)] pb-3">
        <div>
          <p className="text-[13px] font-medium text-[var(--ink)]">
            Local Document Library
          </p>
          <p className="font-mono-tabular text-[11.5px] text-[var(--muted)]">
            {documents.length} indexed · PDF, MD, TXT, JSON
          </p>
        </div>

        <div>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept=".pdf,.md,.txt,.json,.csv"
            className="hidden"
            onChange={(e) => {
              if (e.target.files && e.target.files.length > 0) {
                void handleUploadFiles(e.target.files);
                e.target.value = '';
              }
            }}
          />
          <button
            type="button"
            disabled={uploading}
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3 py-1.5 text-[12px] font-medium text-[var(--accent-fg)] transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-50 cursor-pointer whitespace-nowrap"
          >
            {uploading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Upload className="h-3.5 w-3.5" />
            )}
            <span>Add files</span>
          </button>
        </div>
      </div>

      {uploadError && (
        <div className="rounded-lg border border-[var(--danger)]/35 bg-[var(--danger-subtle)] px-3 py-2 text-[12px] text-[var(--danger)]">
          {uploadError}
        </div>
      )}

      {/* Hybrid Search */}
      <div className="space-y-2">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted)]" />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search indexed pages…"
            aria-label="Search documents"
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg-surface)] py-1.5 pl-8 pr-3 text-[12.5px] text-[var(--ink)] placeholder:text-[var(--muted)] outline-none focus:border-[var(--accent)]"
          />
        </div>

        {searchQuery.trim() && (
          <div className="space-y-1.5">
            {hits.length === 0 ? (
              <p className="text-[12px] text-[var(--muted)]">
                No matching passages found.
              </p>
            ) : (
              hits.map((hit) => (
                <div
                  key={`${hit.docId}-${hit.pageNumber}`}
                  className="rounded-lg border border-[var(--border)] bg-[var(--bg-surface)] p-2.5 text-[12px]"
                >
                  <div className="mb-1 flex items-center justify-between gap-2">
                    <span className="truncate font-medium text-[var(--ink)]">
                      {hit.docName} · p.{hit.pageNumber}
                    </span>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          setPageReader({
                            docId: hit.docId,
                            pageNumber: hit.pageNumber,
                            highlightTerms: searchQuery.trim().split(/\s+/),
                          })
                        }
                        className="text-[11px] font-medium text-[var(--accent)] hover:underline cursor-pointer"
                      >
                        Read
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          host.sendToThread(
                            `Using this excerpt from ${hit.docName} (p.${hit.pageNumber}):\n\n> ${hit.snippet}\n\n`
                          );
                          host.closeTool();
                        }}
                        className="inline-flex items-center gap-0.5 text-[11px] text-[var(--ink-secondary)] hover:text-[var(--ink)] cursor-pointer"
                      >
                        <span>To thread</span>
                        <ArrowUpRight className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                  <p className="line-clamp-2 text-[var(--ink-secondary)]">
                    {hit.snippet}
                  </p>
                </div>
              ))
            )}
          </div>
        )}
      </div>

      {/* Document Q&A */}
      {documents.length > 0 && (
        <form onSubmit={handleAskDocs} className="space-y-2 border-t border-[var(--hairline)] pt-3">
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={qaQuery}
              onChange={(e) => setQaQuery(e.target.value)}
              placeholder="Ask a grounded question across indexed docs…"
              aria-label="Question about indexed documents"
              className="min-w-0 flex-1 rounded-lg border border-[var(--border)] bg-[var(--bg-surface)] px-3 py-1.5 text-[12.5px] text-[var(--ink)] placeholder:text-[var(--muted)] outline-none focus:border-[var(--accent)]"
            />
            <button
              type="submit"
              disabled={!qaQuery.trim() || qaLoading}
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-ink)] bg-[var(--bg-elevated)] px-3 py-1.5 text-[12px] font-medium text-[var(--ink)] transition-colors hover:border-[var(--accent)] disabled:opacity-45 cursor-pointer"
            >
              {qaLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
              <span>Ask</span>
            </button>
          </div>
          {qaError && (
            <p className="text-[12px] text-[var(--danger)]">{qaError}</p>
          )}
          {qaResult && (
            <div className="space-y-2 rounded-lg border border-[var(--border)] bg-[var(--bg-surface)] p-3 text-[12.5px]">
              <div className="flex items-center justify-between gap-2 font-mono-tabular text-[11px] text-[var(--muted)]">
                <span>
                  {qaResult.sourceLabel} · {qaResult.verified ? 'verified' : 'unverified'}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    host.sendToThread(`Follow up on document answer:\n\n${qaResult.answer}`);
                    host.closeTool();
                  }}
                  className="text-[var(--accent)] hover:underline cursor-pointer"
                >
                  Send to thread
                </button>
              </div>
              <p className="whitespace-pre-wrap leading-relaxed text-[var(--ink)]">
                {qaResult.answer}
              </p>
            </div>
          )}
        </form>
      )}

      {/* Document List */}
      <div className="space-y-1.5 border-t border-[var(--hairline)] pt-3">
        <p className="text-[11.5px] font-medium text-[var(--muted)]">Indexed files</p>
        {documents.length === 0 ? (
          <div className="rounded-xl border border-[var(--border)] bg-[var(--bg-surface)]/70 px-4 py-8 text-center">
            <BookOpen className="mx-auto mb-2 h-5 w-5 text-[var(--muted)]" />
            <p className="text-[13px] text-[var(--ink)]">No documents indexed yet</p>
            <p className="mt-1 text-[12px] text-[var(--muted)]">
              Add PDF, Markdown, or text files to search pages and pull excerpts into any agent thread.
            </p>
          </div>
        ) : (
          documents.map((doc) => (
            <div
              key={doc.id}
              className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--bg-surface)] px-3 py-2 text-[12.5px]"
            >
              <button
                type="button"
                onClick={() =>
                  setPageReader({
                    docId: doc.id,
                    pageNumber: 1,
                    highlightTerms: [],
                  })
                }
                className="flex min-w-0 flex-1 items-center gap-2 text-left cursor-pointer"
              >
                <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                <span className="truncate font-medium text-[var(--ink)]">{doc.name}</span>
                <span className="shrink-0 font-mono-tabular text-[11px] text-[var(--muted)]">
                  · {doc.pages.length}p
                </span>
              </button>
              {/* One click used to drop an indexed document for good; ask first, as threads and notes do. */}
              {confirmDeleteId === doc.id ? (
                <span className="inline-flex shrink-0 items-center gap-1.5 text-[11.5px]">
                  <button
                    type="button"
                    onClick={() => {
                      handleDeleteDoc(doc.id);
                      setConfirmDeleteId(null);
                    }}
                    className="font-medium text-[var(--danger)] hover:underline cursor-pointer"
                  >
                    Delete
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteId(null)}
                    className="text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
                  >
                    Cancel
                  </button>
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmDeleteId(doc.id)}
                  aria-label={`Delete ${doc.name}`}
                  className="rounded p-1 text-[var(--muted)] hover:text-[var(--danger)] cursor-pointer"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          ))
        )}
      </div>

      {pageReader && activeReaderDoc && (
        <PageReaderPane
          document={activeReaderDoc}
          pageNumber={pageReader.pageNumber}
          highlightTerms={pageReader.highlightTerms}
          onClose={() => setPageReader(null)}
          onChangePage={(page) =>
            setPageReader((prev) => (prev ? { ...prev, pageNumber: page } : null))
          }
          onAskAboutPage={(doc, pNum) => {
            setQaQuery(`Summarize key points on page ${pNum} of ${doc.name}`);
            setPageReader(null);
          }}
          onTranslatePage={(text) => {
            setPageReader(null);
            const prepared = pageTextForTranslation(text);
            host.openTool('translate', prepared.text);
            if (prepared.cut) host.notify('This page is long: only its first 12,000 characters were put in Translate.');
          }}
          onSaveExcerpt={(docName, pNum, heading, text) => {
            const title = heading ? `${docName} p.${pNum} — ${heading}` : `${docName} p.${pNum}`;
            host.saveQuickNote(title, text, ['Documents']);
            host.notify('Saved excerpt to Notes.');
          }}
        />
      )}
    </div>
  );
}
