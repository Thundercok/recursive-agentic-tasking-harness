import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookmarkPlus,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  FileDiff,
  FileText,
  Image as ImageIcon,
  Layers,
  Loader2,
  RotateCcw,
  Swords,
  Terminal,
  Trophy,
  XCircle,
} from 'lucide-react';
import { computeDiffStats, type RatCoreRunResponse } from '../engine/ratCoreBridge';
import {
  CORE_TASK_PHASES,
  formatElapsedSeconds,
  getCorePhaseShort,
  getLaneAccent,
  type ActiveCoreTask,
} from '../engine/raceProgress';
import type { ConversationMessage, MessageUndoState } from '../engine/workspaceStore';
import { MarkdownPreview } from './MarkdownPreview';

interface ConversationViewProps {
  projectName: string;
  messages: ConversationMessage[];
  activeTask: ActiveCoreTask | null;
  raceMode: boolean;
  selectedTraceMessageId: string | null;
  onInspectMessage: (messageId: string) => void;
  onSaveToNote: (title: string, content: string, tags?: string[]) => void;
  onOpenPage: (docId: string, pageNumber: number, highlightTerms?: string[]) => void;
  onRunQuickPrompt: (prompt: string) => void;
  onOpenPalette: () => void;
  onToggleRaceMode: () => void;
  onOpenVitals: () => void;
  onOpenKnowledge: (tab?: 'documents' | 'notes' | 'translate') => void;
  onCheckUndoPatch: (messageId: string, patch: string) => void;
  onApplyUndoPatch: (messageId: string, patch: string) => void;
  hasGeminiKey: boolean;
  docCount: number;
}

export function ConversationView({
  projectName,
  messages,
  activeTask,
  raceMode,
  selectedTraceMessageId,
  onInspectMessage,
  onSaveToNote,
  onOpenPage,
  onRunQuickPrompt,
  onOpenPalette,
  onToggleRaceMode,
  onOpenVitals,
  onOpenKnowledge,
  onCheckUndoPatch,
  onApplyUndoPatch,
  hasGeminiKey,
  docCount,
}: ConversationViewProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const userScrolledUpRef = useRef(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [savedId, setSavedId] = useState<string | null>(null);

  const lastMessage = messages[messages.length - 1];
  const scrollSignal = `${messages.length}-${lastMessage?.content.length ?? 0}-${lastMessage?.streaming ? '1' : '0'}-${activeTask ? activeTask.phase : 'idle'}`;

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

  if (messages.length === 0 && !activeTask) {
    return (
      <div
        ref={scrollRef}
        className="flex min-h-0 flex-1 flex-col justify-center overflow-y-auto px-5 py-8 sm:px-8"
      >
        <div className="mx-auto w-full max-w-[740px] space-y-5">
          <div className="space-y-2">
            <p className="flex flex-wrap items-baseline gap-1.5 text-[var(--muted)]">
              <span className="font-hand text-[16px] leading-none text-[var(--ink-secondary)]">
                desk
              </span>
              <span aria-hidden="true">·</span>
              <span className="font-hand text-[16px] leading-none">
                {projectName || 'Local Workspace'}
              </span>
              <span aria-hidden="true">·</span>
              <span className="font-hand text-[15px] leading-none text-[var(--ok)]">
                {hasGeminiKey ? 'local + gemini ready' : 'local-first'}
              </span>
            </p>

            <h1 className="font-hand text-[32px] leading-[1.12] text-[var(--ink)] sm:text-[36px]">
              one calm desk for agents, races, and verified diffs
            </h1>

            <p className="max-w-[64ch] text-[14px] leading-[1.65] text-[var(--ink-secondary)]">
              Switch modes with{' '}
              <kbd className="font-mono-tabular text-[12px] text-[var(--ink)]">Shift+Tab</kbd>, toggle{' '}
              <code className="font-mono-tabular text-[12px] text-[var(--ink)]">race</code> for isolated git worktrees, press{' '}
              <kbd className="font-mono-tabular text-[12px] text-[var(--ink)]">⌘K</kbd> to jump anywhere, or open modular external tools from the sidebar.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 pt-0.5">
            <button
              type="button"
              onClick={onOpenPalette}
              className="rat-hand-btn rat-hand-btn-soft px-4 py-1.5"
            >
              <kbd className="font-mono-tabular text-[11px] opacity-80">⌘K</kbd>
              <span className="font-hand text-[15.5px] leading-none">Jump &amp; Commands</span>
            </button>
            <button
              type="button"
              onClick={onToggleRaceMode}
              className="rat-hand-btn px-4 py-1.5"
            >
              <span className="font-hand text-[15.5px] leading-none">
                {raceMode ? 'Race Armed' : 'Parallel Race'}
              </span>
            </button>
            <button
              type="button"
              onClick={() => onRunQuickPrompt('/rat status')}
              className="rat-hand-btn px-4 py-1.5 font-mono-tabular text-[12px]"
            >
              /rat status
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
      className="min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-6"
    >
      <div className="mx-auto w-full max-w-[820px] space-y-5">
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

                {/* Signature dashed-border ASK stationery slip */}
                <div className="flex items-start gap-2.5">
                  <div
                    data-testid="user-ask-slip"
                    className="rat-ask-slip min-w-0 flex-1 px-4 py-3 text-[14px] leading-relaxed text-[var(--ink)]"
                  >
                    <span className="mr-2.5 inline-block font-hand text-[15px] leading-none tracking-wide text-[var(--accent)]">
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
              className="rat-reply-slip workspace-fade-in group space-y-3 px-4 py-3.5 sm:px-5 sm:py-4"
            >
              {/* Hand-labeled execution metadata header inside the dashed reply slip */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-dashed border-[var(--border-ink)]/50 pb-2">
                <div className="flex flex-wrap items-baseline gap-1.5 text-[var(--muted)]">
                  <span className="font-hand text-[17.5px] leading-none text-[var(--ink)]">
                    {exec?.agent || 'rat desk'}
                  </span>
                  {exec?.escalated && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-hand text-[14px] leading-none text-[var(--warn)]">
                        escalated
                      </span>
                    </>
                  )}
                  {exec && exec.stage !== 'completed' && msg.streaming && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="inline-flex items-center gap-1 font-hand text-[14.5px] leading-none text-[var(--accent)]">
                        <Loader2 className="h-3 w-3 animate-spin" />
                        <span>{exec.stage}</span>
                      </span>
                    </>
                  )}
                  {exec && !msg.streaming && verStatus !== 'unverified' && (
                    <>
                      <span aria-hidden="true">·</span>
                      {verStatus === 'verified' ? (
                        <span className="rat-verified-stamp font-hand text-[13.5px] leading-none">
                          <CheckCircle2 className="h-3 w-3" />
                          <span>{exec.verification.label}</span>
                        </span>
                      ) : (
                        <span
                          className={`inline-flex items-center gap-1 font-hand text-[14px] leading-none ${verTone}`}
                        >
                          {verStatus === 'rejected' ? (
                            <XCircle className="h-3 w-3" />
                          ) : (
                            <AlertTriangle className="h-3 w-3" />
                          )}
                          <span>{exec.verification.label}</span>
                        </span>
                      )}
                    </>
                  )}
                  {exec?.seconds != null && !msg.streaming && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono-tabular text-[11px]">{exec.seconds}s</span>
                    </>
                  )}
                </div>

                <div className="flex items-center gap-1.5">
                  {!msg.streaming && msg.content && (
                    <button
                      type="button"
                      onClick={() => handleCopy(msg)}
                      className="rat-sticker-btn h-6 px-2.5"
                    >
                      {copiedId === msg.id ? (
                        <>
                          <Check className="h-3 w-3 text-[var(--ok)]" />
                          <span className="font-hand text-[13.5px] leading-none">copied</span>
                        </>
                      ) : (
                        <>
                          <Copy className="h-3 w-3" />
                          <span className="font-hand text-[13.5px] leading-none">copy</span>
                        </>
                      )}
                    </button>
                  )}

                  {exec && (
                    <button
                      type="button"
                      data-testid="inspect-execution-btn"
                      onClick={() => onInspectMessage(msg.id)}
                      className={`rat-sticker-btn h-6 px-2.5 ${
                        isInspected ? 'rat-hand-btn-soft' : ''
                      }`}
                    >
                      <Layers className="h-3 w-3" />
                      <span className="font-hand text-[13.5px] leading-none">
                        {isInspected ? 'trace open' : 'trace'}
                      </span>
                    </button>
                  )}
                </div>
              </div>

              {/* Error banner if failed */}
              {msg.error && (
                <div
                  role="alert"
                  className="rounded-xl border border-dashed border-[var(--danger)]/50 bg-[var(--danger-subtle)] px-3.5 py-2 text-[12.5px] text-[var(--ink)]"
                >
                  {msg.error}
                </div>
              )}

              {/* Primary Markdown answer (skip duplicating identical error copy) */}
              {msg.content && (!msg.error || msg.content.trim() !== msg.error.trim()) && (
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

              {/* Inline Verified Run & Diff Card (when a rat_core coding task or race ran in flow) */}
              {msg.coreRun && !msg.streaming && (
                <InlineVerifiedDiffCard
                  messageId={msg.id}
                  run={msg.coreRun}
                  undoState={msg.undoState}
                  onCheckUndoPatch={onCheckUndoPatch}
                  onApplyUndoPatch={onApplyUndoPatch}
                />
              )}

              {/* Structured CLI ViewSpec Table (when /rat command ran) */}
              {msg.commandSpec && (
                <div className="space-y-2 rounded-xl border border-dashed border-[var(--border-ink)] bg-[var(--bg-surface)]/80 p-3.5">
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
                          className="rounded-full border border-[var(--border-ink)] bg-[var(--bg-elevated)] px-2.5 py-0.5 font-hand text-[14px] leading-snug text-[var(--ink-secondary)] transition-colors hover:border-[var(--line)] hover:text-[var(--ink)] cursor-pointer"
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
                <div className="divide-y divide-[var(--border)] overflow-hidden rounded-xl border border-dashed border-[var(--border-ink)] bg-[var(--bg-surface)]/80">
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
                  <span className="font-hand text-[14.5px] leading-none text-[var(--muted)]">
                    Sources:
                  </span>
                  {msg.citations.map((src, idx) => (
                    <button
                      key={`${src.docId}-${src.pageNumber}-${idx}`}
                      type="button"
                      onClick={() => onOpenPage(src.docId, src.pageNumber)}
                      className="inline-flex items-center gap-1 rounded-full border border-[var(--border-ink)] bg-[var(--bg-surface)] px-2.5 py-0.5 font-mono-tabular text-[11px] text-[var(--ink-secondary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--ink)] cursor-pointer"
                    >
                      <span>{src.docName}</span>
                      <span className="text-[var(--muted)]">p.{src.pageNumber}</span>
                    </button>
                  ))}
                </div>
              )}

              {/* Quiet save-to-note action */}
              {!msg.streaming && msg.content && (
                <div className="flex items-center gap-2 pt-0.5 text-[var(--muted)]">
                  <button
                    type="button"
                    onClick={() => handleSave(msg)}
                    className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--ink)] cursor-pointer"
                  >
                    {savedId === msg.id ? (
                      <>
                        <Check className="h-3 w-3 text-[var(--ok)]" />
                        <span className="font-hand text-[14px] leading-none text-[var(--ok)]">
                          Saved to notes
                        </span>
                      </>
                    ) : (
                      <>
                        <BookmarkPlus className="h-3 w-3" />
                        <span className="font-hand text-[14px] leading-none">Save note</span>
                      </>
                    )}
                  </button>
                </div>
              )}
            </article>
          );
        })}

        {/* Live Multi-Agent Race / Worktree Execution Card inline in the single-flow stream */}
        {activeTask && <InlineLiveRaceCard task={activeTask} />}
      </div>
    </div>
  );
}

function InlineLiveRaceCard({ task }: { task: ActiveCoreTask }) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const currentIdx = CORE_TASK_PHASES.indexOf(task.phase);

  useEffect(() => {
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 200);
    return () => window.clearInterval(id);
  }, [task.startedAt]);

  return (
    <section
      data-testid="inline-live-race-card"
      aria-live="polite"
      className="workspace-fade-in space-y-3 rounded-2xl border-[1.5px] border-[var(--line)] bg-[var(--sticker)] p-3.5 shadow-[0_2px_0_rgba(58,49,39,0.1)]"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="relative inline-flex h-2.5 w-2.5 shrink-0 items-center justify-center">
            <span className="rat-verify-ripple absolute inset-0 rounded-full bg-[var(--accent)]" />
            <span className="relative h-2 w-2 rounded-full border border-[var(--line)] bg-[var(--marigold)]" />
          </span>
          <Swords className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" aria-hidden="true" />
          <span className="font-hand text-[18px] leading-none text-[var(--ink)]">
            {task.isRace
              ? `Live Multi-Agent Race (${task.lanes.length} lanes)`
              : `Running ${task.lanes[0]}`}
          </span>
        </div>

        <div className="flex items-center gap-2 font-mono-tabular text-[11px] text-[var(--ink-secondary)]">
          <span>{getCorePhaseShort(task.phase)}…</span>
          <span>·</span>
          <span>{formatElapsedSeconds(task.startedAt, nowMs)}</span>
        </div>
      </div>

      {/* 3-stage pipeline */}
      <div className="flex flex-wrap items-center gap-2 font-mono-tabular text-[10.5px]">
        {CORE_TASK_PHASES.map((phase, idx) => {
          const isDone = idx < currentIdx;
          const isCurrent = idx === currentIdx;
          return (
            <div key={phase} className="inline-flex items-center gap-2">
              <span
                className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 ${
                  isCurrent
                    ? 'border-[var(--line)] bg-[var(--accent-subtle)] font-medium text-[var(--ink)]'
                    : isDone
                      ? 'border-[var(--ok)]/45 bg-[var(--ok-subtle)] text-[var(--ok)]'
                      : 'border-[var(--border)] bg-[var(--bg-surface)] text-[var(--muted)]'
                }`}
              >
                <span>{idx + 1}.</span>
                <span>{getCorePhaseShort(phase)}</span>
              </span>
              {idx < CORE_TASK_PHASES.length - 1 && (
                <span aria-hidden="true" className="text-[var(--muted)]">
                  →
                </span>
              )}
            </div>
          );
        })}
      </div>

      {/* Per-lane wavy racing rails */}
      <div className="space-y-1.5">
        {task.lanes.map((lane, idx) => {
          const accent = getLaneAccent(idx);
          return (
            <div
              key={lane}
              className="flex items-center gap-2.5 rounded-xl border border-[var(--border)] bg-[var(--bg-surface)] px-3 py-1.5 font-mono-tabular text-[11px]"
            >
              <span className="inline-flex w-24 shrink-0 items-center gap-1.5 truncate font-medium text-[var(--ink)]">
                <span
                  aria-hidden="true"
                  className="h-2 w-2 shrink-0 rounded-full border border-[var(--line)]/65"
                  style={{ backgroundColor: accent.dot }}
                />
                <span className="truncate">{lane}</span>
              </span>
              <div className="relative h-3.5 flex-1 overflow-hidden" aria-hidden="true">
                <svg
                  viewBox="0 0 180 14"
                  preserveAspectRatio="none"
                  className="h-full w-full"
                  fill="none"
                >
                  <line
                    x1="2"
                    y1="7"
                    x2="178"
                    y2="7"
                    stroke="var(--border-ink)"
                    strokeWidth="1.8"
                    strokeDasharray="2 7"
                  />
                  <path
                    d="M 2 7 Q 12 2, 22 7 T 42 7 T 62 7 T 82 7 T 102 7 T 122 7 T 142 7 T 162 7 T 178 7"
                    stroke={accent.stroke}
                    strokeWidth="2.1"
                    strokeLinecap="round"
                    className="rat-wave-flow"
                    style={{ animationDelay: `${idx * 220}ms` }}
                  />
                </svg>
                <div
                  className="rat-race-beacon pointer-events-none absolute inset-y-0 left-1 right-6 flex items-center"
                  style={{ animationDelay: `${idx * 220}ms` }}
                >
                  <span
                    className="h-2.5 w-2.5 rounded-full border border-[var(--line)]"
                    style={{ backgroundColor: accent.stroke }}
                  />
                </div>
              </div>
              <span className="shrink-0 text-[10.5px]" style={{ color: accent.badgeText }}>
                {getCorePhaseShort(task.phase)}…
              </span>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function InlineVerifiedDiffCard({
  messageId,
  run,
  undoState,
  onCheckUndoPatch,
  onApplyUndoPatch,
}: {
  messageId: string;
  run: RatCoreRunResponse;
  undoState?: MessageUndoState;
  onCheckUndoPatch: (messageId: string, patch: string) => void;
  onApplyUndoPatch: (messageId: string, patch: string) => void;
}) {
  const [diffExpanded, setDiffExpanded] = useState(true);
  const diffText = run.winner?.diff ?? '';
  const stats = computeDiffStats(diffText);
  const hasDiff = Boolean(diffText.trim());
  const status = undoState?.status ?? 'idle';

  return (
    <div
      data-testid="inline-verified-diff-card"
      className="space-y-2.5 rounded-2xl border border-[var(--border-ink)] bg-[var(--sticker)] p-3.5 text-[12px]"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 font-mono-tabular">
          <Trophy className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden="true" />
          <span className="font-medium text-[var(--ink)]">
            {run.winner?.agent || run.candidates?.[0]?.agent || 'rat_core'}
          </span>
          {run.winner?.verdict && (
            <span
              className={
                run.winner.verdict === 'verified'
                  ? 'text-[var(--ok)]'
                  : run.winner.verdict === 'rejected'
                    ? 'text-[var(--danger)]'
                    : 'text-[var(--warn)]'
              }
            >
              · {run.winner.verdict}
            </span>
          )}
          {hasDiff && (
            <span className="text-[var(--muted)]">
              · {stats.files}f{' '}
              <span className="text-[var(--ok)]">+{stats.additions}</span>{' '}
              <span className="text-[var(--danger)]">-{stats.deletions}</span>
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {hasDiff && (
            <button
              type="button"
              onClick={() => setDiffExpanded((v) => !v)}
              className="rat-soft-chip inline-flex items-center gap-1 px-2.5 py-0.5 font-mono-tabular text-[11px] text-[var(--ink-secondary)] hover:text-[var(--ink)] cursor-pointer"
            >
              <FileDiff className="h-3 w-3 text-[var(--accent)]" />
              <span>{diffExpanded ? 'hide diff' : 'show diff'}</span>
              <ChevronDown
                className={`h-3 w-3 transition-transform ${diffExpanded ? 'rotate-180' : ''}`}
              />
            </button>
          )}

          {hasDiff && status !== 'reverted' && (
            status === 'confirm' ? (
              <button
                type="button"
                data-testid="confirm-undo-patch-btn"
                onClick={() => onApplyUndoPatch(messageId, diffText)}
                className="rat-hand-btn rat-hand-btn-primary h-7 px-3 font-mono-tabular text-[11px]"
              >
                <RotateCcw className="h-3 w-3" />
                <span>Confirm Undo</span>
              </button>
            ) : (
              <button
                type="button"
                data-testid="check-undo-patch-btn"
                disabled={status === 'checking'}
                onClick={() => onCheckUndoPatch(messageId, diffText)}
                className="rat-hand-btn h-7 px-3 font-mono-tabular text-[11px]"
              >
                {status === 'checking' ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <RotateCcw className="h-3 w-3 text-[var(--accent)]" />
                )}
                <span>Undo patch</span>
              </button>
            )
          )}

          {status === 'reverted' && (
            <span className="inline-flex items-center gap-1 font-mono-tabular text-[11px] text-[var(--ok)]">
              <Check className="h-3 w-3" />
              <span>reverted</span>
            </span>
          )}
        </div>
      </div>

      {/* Candidate summary strip when multi-agent race ran */}
      {run.candidates && run.candidates.length > 1 && (
        <div className="flex flex-wrap items-center gap-2 font-mono-tabular text-[11px] text-[var(--muted)]">
          <span>lanes:</span>
          {run.candidates.map((c, idx) => (
            <span
              key={c.task_id || `${c.agent}-${idx}`}
              className={c.is_winner ? 'font-medium text-[var(--ink)]' : ''}
            >
              {c.agent} ({c.verdict}){idx < run.candidates!.length - 1 ? ' ·' : ''}
            </span>
          ))}
        </div>
      )}

      {undoState?.message && (
        <p
          className={`rounded-xl border px-2.5 py-1.5 font-mono-tabular text-[11px] ${
            status === 'conflict'
              ? 'border-[var(--danger)]/35 bg-[var(--danger-subtle)] text-[var(--danger)]'
              : status === 'reverted'
                ? 'border-[var(--ok)]/35 bg-[var(--ok-subtle)] text-[var(--ok)]'
                : 'border-[var(--border)] bg-[var(--bg-surface)] text-[var(--ink-secondary)]'
          }`}
        >
          {undoState.message}
        </p>
      )}

      {hasDiff && diffExpanded && (
        <div className="max-h-[260px] overflow-auto rounded-xl border border-[var(--border)] bg-[var(--bg-code)]">
          <MarkdownPreview content={`\`\`\`diff\n${diffText}\n\`\`\``} />
        </div>
      )}
    </div>
  );
}
