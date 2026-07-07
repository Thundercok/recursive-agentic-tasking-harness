import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookmarkPlus,
  Check,
  CheckCircle2,
  ChevronRight,
  Copy,
  FileText,
  Image as ImageIcon,
  Layers,
  Loader2,
  Terminal,
  XCircle,
} from 'lucide-react';
import type { ConversationMessage } from '../engine/workspaceStore';
import { MarkdownPreview } from './MarkdownPreview';

interface ConversationViewProps {
  projectName: string;
  messages: ConversationMessage[];
  selectedTraceMessageId: string | null;
  onInspectMessage: (messageId: string) => void;
  onSaveToNote: (title: string, content: string, tags?: string[]) => void;
  onOpenPage: (docId: string, pageNumber: number, highlightTerms?: string[]) => void;
  onRunQuickPrompt: (prompt: string) => void;
  onOpenWorkbench: () => void;
  onOpenKnowledge: (tab?: 'documents' | 'notes' | 'translate') => void;
  hasGeminiKey: boolean;
  docCount: number;
}

export function ConversationView({
  projectName,
  messages,
  selectedTraceMessageId,
  onInspectMessage,
  onSaveToNote,
  onOpenPage,
  onRunQuickPrompt,
  onOpenWorkbench,
  onOpenKnowledge,
  hasGeminiKey,
  docCount,
}: ConversationViewProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const userScrolledUpRef = useRef(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [savedId, setSavedId] = useState<string | null>(null);

  const lastMessage = messages[messages.length - 1];
  const scrollSignal = `${messages.length}-${lastMessage?.content.length ?? 0}-${lastMessage?.streaming ? '1' : '0'}`;

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || userScrolledUpRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [scrollSignal]);

  function handleScroll() {
    const el = scrollRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    userScrolledUpRef.current = distanceFromBottom > 120;
  }

  function handleCopy(msg: ConversationMessage) {
    navigator.clipboard?.writeText(msg.content).catch(() => {});
    setCopiedId(msg.id);
    window.setTimeout(() => setCopiedId((prev) => (prev === msg.id ? null : prev)), 1500);
  }

  function handleSave(msg: ConversationMessage) {
    const firstLine = msg.content.split('\n').find((l) => l.trim()) || 'Workspace note';
    const title = firstLine.replace(/^#+\s*/, '').slice(0, 60);
    onSaveToNote(title, msg.content, ['Workspace']);
    setSavedId(msg.id);
    window.setTimeout(() => setSavedId((prev) => (prev === msg.id ? null : prev)), 1800);
  }

  /* Calm, clean handmade idle surface — warm paper, sage accent, zero visual clutter */
  if (messages.length === 0) {
    return (
      <div
        ref={scrollRef}
        className="overflow-y-auto px-5 py-5 sm:px-6 sm:py-5"
      >
        <div className="space-y-4">
          <div className="space-y-1.5">
            <p className="text-[12px] text-[var(--muted)]">
              Chuột · {hasGeminiKey ? 'Local + Gemini ready' : 'Local mode'}
              {projectName ? ` · ${projectName}` : ''}
              {docCount > 0 ? ` · ${docCount} doc${docCount === 1 ? '' : 's'} ready` : ''}
            </p>

            <h1 className="flex items-center gap-2 font-hand text-[24px] text-[var(--ink)] sm:text-[26px]">
              <svg
                width="18"
                height="18"
                viewBox="0 0 20 20"
                fill="none"
                aria-hidden="true"
                className="shrink-0"
              >
                <path
                  d="M10 2 L11.9 7.6 L17.5 10 L11.9 12.4 L10 18 L8.1 12.4 L2.5 10 L8.1 7.6 Z"
                  fill="var(--accent-subtle)"
                  stroke="var(--accent)"
                  strokeWidth="1.5"
                  strokeLinejoin="round"
                />
              </svg>
              <span>Chuột is ready to open the right tool for you</span>
            </h1>

            <p className="max-w-[64ch] text-[13.5px] leading-[1.65] text-[var(--ink-secondary)]">
              Open the Agent workbench (rat_core) to inspect quotas, run diffs, or race lanes; type{' '}
              <code className="font-mono-tabular text-[12px] text-[var(--ink)]">ghi chú: ...</code>,{' '}
              <code className="font-mono-tabular text-[12px] text-[var(--ink)]">dịch: ...</code>,{' '}
              <code className="font-mono-tabular text-[12px] text-[var(--ink)]">/rat status</code>,{' '}
              <code className="font-mono-tabular text-[12px] text-[var(--ink)]">/handoff</code>, or drop PDF/MD/TXT files here.
            </p>
          </div>

          {/* Clean single row of level handmade warm-paper oval pills */}
          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            <button
              type="button"
              onClick={onOpenWorkbench}
              className="rat-hand-btn rat-hand-btn-soft px-4 py-1.5 font-hand text-[15.5px]"
            >
              open agent (rat_core)
            </button>
            <button
              type="button"
              onClick={() => onRunQuickPrompt('/rat status')}
              className="rat-hand-btn px-4 py-1.5 font-hand text-[15.5px]"
            >
              run /rat status
            </button>
            <button
              type="button"
              onClick={() => onOpenKnowledge('notes')}
              className="rat-hand-btn px-4 py-1.5 font-hand text-[15.5px]"
            >
              open notes
            </button>
            <button
              type="button"
              onClick={() => onOpenKnowledge('documents')}
              className="rat-hand-btn px-4 py-1.5 font-hand text-[15.5px]"
            >
              add PDF / MD / TXT
            </button>
            <button
              type="button"
              onClick={() => onOpenKnowledge('translate')}
              className="rat-hand-btn px-4 py-1.5 font-hand text-[15.5px]"
            >
              translate
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      ref={scrollRef}
      onScroll={handleScroll}
      data-testid="conversation-stream"
      className="min-h-0 flex-1 overflow-y-auto px-5 py-4 sm:px-6 sm:py-5"
    >
      <div className="space-y-5">
        {messages.map((msg) => {
          if (msg.role === 'user') {
            return (
              <div key={msg.id} className="workspace-fade-in space-y-2">
                {msg.attachments && msg.attachments.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {msg.attachments.map((att) =>
                      att.kind === 'image' && att.previewDataUrl ? (
                        <div
                          key={att.id}
                          className="overflow-hidden rounded-2xl border border-[var(--border-ink)] bg-[var(--sticker)]"
                        >
                          <img
                            src={att.previewDataUrl}
                            alt={att.name}
                            className="h-24 w-auto max-w-[200px] object-cover"
                          />
                          <div className="truncate px-2.5 py-1 font-mono-tabular text-[10.5px] text-[var(--muted)]">
                            {att.name}
                          </div>
                        </div>
                      ) : (
                        <div
                          key={att.id}
                          className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-ink)] bg-[var(--sticker)] px-3 py-1 text-[11.5px] text-[var(--ink-secondary)]"
                        >
                          {att.kind === 'image' ? (
                            <ImageIcon className="h-3.5 w-3.5 text-[var(--muted)]" />
                          ) : (
                            <FileText className="h-3.5 w-3.5 text-[var(--accent)]" />
                          )}
                          <span className="max-w-[200px] truncate">{att.name}</span>
                          {att.pageCount ? (
                            <span className="font-mono-tabular text-[10.5px] text-[var(--muted)]">
                              · {att.pageCount}p
                            </span>
                          ) : null}
                        </div>
                      )
                    )}
                  </div>
                )}

                {/* Signature dashed-border query strip */}
                <div className="flex items-start gap-2.5">
                  <div className="min-w-0 flex-1 rounded-2xl border border-dashed border-[var(--border-ink)] bg-[var(--sticker)]/75 px-3.5 py-2 text-[13.5px] leading-relaxed text-[var(--ink)]">
                    <span className="mr-2.5 font-mono-tabular text-[10.5px] font-medium uppercase tracking-wider text-[var(--accent)]">
                      ASK
                    </span>
                    <span className="whitespace-pre-wrap break-words">{msg.content}</span>
                  </div>
                </div>
              </div>
            );
          }

          const exec = msg.execution;
          const isInspected = selectedTraceMessageId === msg.id;
          const verStatus = exec?.verification.status ?? 'unverified';
          const verTone =
            verStatus === 'verified'
              ? 'text-[var(--ok)]'
              : verStatus === 'rejected'
                ? 'text-[var(--danger)]'
                : verStatus === 'low'
                  ? 'text-[var(--warn)]'
                  : 'text-[var(--muted)]';

          return (
            <article
              key={msg.id}
              data-testid={`assistant-message-${msg.id}`}
              className="workspace-fade-in group space-y-2.5 border-b border-[var(--border)] pb-5 last:border-b-0 last:pb-1"
            >
              {/* Quiet unboxed execution metadata line */}
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
                <div className="flex flex-wrap items-center gap-1.5 font-mono-tabular text-[var(--muted)]">
                  <span className="font-medium text-[var(--ink)]">
                    {exec?.agent || 'Chuột'}
                  </span>
                  {exec?.escalated && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="text-[var(--warn)]">escalated</span>
                    </>
                  )}
                  {exec && exec.stage !== 'completed' && msg.streaming && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="inline-flex items-center gap-1 text-[var(--accent)]">
                        <Loader2 className="h-3 w-3 animate-spin" />
                        <span>{exec.stage}</span>
                      </span>
                    </>
                  )}
                  {exec && !msg.streaming && verStatus !== 'unverified' && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className={`inline-flex items-center gap-1 ${verTone}`}>
                        {verStatus === 'verified' ? (
                          <CheckCircle2 className="h-3 w-3" />
                        ) : verStatus === 'rejected' ? (
                          <XCircle className="h-3 w-3" />
                        ) : (
                          <AlertTriangle className="h-3 w-3" />
                        )}
                        <span>{exec.verification.label}</span>
                      </span>
                    </>
                  )}
                  {exec?.seconds != null && !msg.streaming && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>{exec.seconds}s</span>
                    </>
                  )}
                </div>

                <div className="flex items-center gap-1.5">
                  {!msg.streaming && msg.content && (
                    <button
                      type="button"
                      onClick={() => handleCopy(msg)}
                      className="rat-hand-btn h-7 px-2.5 font-hand text-[14px]"
                    >
                      {copiedId === msg.id ? (
                        <>
                          <Check className="h-3 w-3 text-[var(--ok)]" />
                          <span>copied</span>
                        </>
                      ) : (
                        <>
                          <Copy className="h-3 w-3" />
                          <span>copy</span>
                        </>
                      )}
                    </button>
                  )}

                  {exec && (
                    <button
                      type="button"
                      data-testid="inspect-execution-btn"
                      onClick={() => onInspectMessage(msg.id)}
                      className={`rat-hand-btn h-7 px-2.5 font-hand text-[14px] ${
                        isInspected ? 'rat-hand-btn-primary' : ''
                      }`}
                    >
                      <Layers className="h-3 w-3" />
                      <span>{isInspected ? 'trace open' : 'trace'}</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Error banner if failed */}
              {msg.error && (
                <div
                  role="alert"
                  className="rounded-2xl border border-[var(--danger)]/35 bg-[var(--danger-subtle)] px-3.5 py-2 text-[12.5px] text-[var(--ink)]"
                >
                  {msg.error}
                </div>
              )}

              {/* Primary Markdown answer */}
              {msg.content && (
                <div className="min-w-0">
                  <MarkdownPreview content={msg.content} />
                  {msg.streaming && (
                    <span
                      aria-hidden="true"
                      className="ml-1 inline-block h-4 w-1.5 animate-pulse rounded-xs bg-[var(--accent)] align-middle"
                    />
                  )}
                </div>
              )}

              {/* Structured CLI ViewSpec Table (when /rat command ran) */}
              {msg.commandSpec && (
                <div className="space-y-2 rounded-2xl border border-[var(--border)] bg-[var(--sticker)] p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
                    <span className="inline-flex items-center gap-1.5 font-mono-tabular font-medium text-[var(--ink)]">
                      <Terminal className="h-3.5 w-3.5 text-[var(--accent)]" />
                      <span>{msg.commandSpec.command}</span>
                    </span>
                    <span className="font-mono-tabular text-[11px] text-[var(--muted)]">
                      {msg.commandSpec.source === 'python-cli' ? 'python-cli' : 'browser-fallback'}
                      {typeof msg.commandSpec.exitCode === 'number'
                        ? ` · exit ${msg.commandSpec.exitCode}`
                        : ''}
                      {typeof msg.commandSpec.latencyMs === 'number'
                        ? ` · ${msg.commandSpec.latencyMs}ms`
                        : ''}
                    </span>
                  </div>

                  {msg.commandSpec.refusalNote && (
                    <p className="rounded-xl border border-[var(--warn)]/35 bg-[var(--warn-subtle)] px-2.5 py-1.5 text-[12px] text-[var(--ink)]">
                      {msg.commandSpec.refusalNote}
                    </p>
                  )}

                  {msg.commandSpec.columns.length > 0 && msg.commandSpec.rows.length > 0 && (
                    <div className="overflow-x-auto">
                      <table className="w-full border-collapse text-left font-mono-tabular text-[11.5px]">
                        <thead>
                          <tr className="border-b border-[var(--border)] text-[var(--muted)]">
                            {msg.commandSpec.columns.map((col, idx) => (
                              <th key={idx} className="py-1.5 pr-3 font-medium">
                                {col}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--border)]">
                          {msg.commandSpec.rows.map((row, rIdx) => (
                            <tr key={rIdx}>
                              {row.map((cell, cIdx) => (
                                <td key={cIdx} className="py-1.5 pr-3 text-[var(--ink)]">
                                  {cell}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {msg.commandSpec.actions && msg.commandSpec.actions.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {msg.commandSpec.actions.map((act) => (
                        <button
                          key={act.command}
                          type="button"
                          onClick={() => onRunQuickPrompt(act.command)}
                          className="rounded-full border border-[var(--border-ink)] bg-[var(--bg-elevated)] px-2.5 py-0.5 font-mono-tabular text-[11px] text-[var(--ink-secondary)] transition-colors hover:border-[var(--line)] hover:text-[var(--ink)] cursor-pointer"
                        >
                          {act.label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Hybrid Search Hits (clickable to open exact page) */}
              {msg.searchHits && msg.searchHits.length > 0 && (
                <div className="divide-y divide-[var(--border)] overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--sticker)]">
                  {msg.searchHits.map((hit) => (
                    <button
                      key={`${hit.docId}-${hit.pageNumber}`}
                      type="button"
                      onClick={() => onOpenPage(hit.docId, hit.pageNumber, hit.matchedTerms)}
                      className="flex w-full items-start justify-between gap-3 px-3.5 py-2.5 text-left transition-colors hover:bg-[var(--bg-elevated)] cursor-pointer"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex items-center gap-2 text-[12px]">
                          <span className="truncate font-medium text-[var(--ink)]">
                            {hit.docName}
                          </span>
                          <span className="font-mono-tabular text-[11px] text-[var(--muted)]">
                            p.{hit.pageNumber}
                          </span>
                        </div>
                        <p className="line-clamp-2 text-[12px] text-[var(--muted)]">
                          {hit.snippet}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-1 font-mono-tabular text-[11px] text-[var(--accent)]">
                        <span>{Math.min(100, Math.round(hit.score * 100))}%</span>
                        <ChevronRight className="h-3.5 w-3.5" />
                      </div>
                    </button>
                  ))}
                </div>
              )}

              {/* Grounded Citations */}
              {msg.citations && msg.citations.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 pt-0.5 text-[11.5px]">
                  <span className="text-[var(--muted)]">Sources:</span>
                  {msg.citations.map((src, idx) => (
                    <button
                      key={`${src.docId}-${src.pageNumber}-${idx}`}
                      type="button"
                      onClick={() => onOpenPage(src.docId, src.pageNumber)}
                      className="inline-flex items-center gap-1 rounded-full border border-[var(--border-ink)] bg-[var(--sticker)] px-2.5 py-0.5 font-mono-tabular text-[11px] text-[var(--ink-secondary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--ink)] cursor-pointer"
                    >
                      <span>{src.docName}</span>
                      <span className="text-[var(--muted)]">p.{src.pageNumber}</span>
                    </button>
                  ))}
                </div>
              )}

              {/* Quiet save-to-note action */}
              {!msg.streaming && msg.content && (
                <div className="flex items-center gap-2 pt-0.5 text-[11.5px] text-[var(--muted)]">
                  <button
                    type="button"
                    onClick={() => handleSave(msg)}
                    className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--ink)] cursor-pointer"
                  >
                    {savedId === msg.id ? (
                      <>
                        <Check className="h-3 w-3 text-[var(--ok)]" />
                        <span className="text-[var(--ok)]">Saved to notes</span>
                      </>
                    ) : (
                      <>
                        <BookmarkPlus className="h-3 w-3" />
                        <span>Save note</span>
                      </>
                    )}
                  </button>
                </div>
              )}
            </article>
          );
        })}
      </div>
    </div>
  );
}
