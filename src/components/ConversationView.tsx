import { useEffect, useRef, useState } from 'react';
import {
  BookmarkPlus,
  Check,
  ChevronRight,
  Copy,
  Feather,
  FileText,
  Image as ImageIcon,
  Layers,
  Loader2,
  Terminal,
} from 'lucide-react';
import type { ActiveCoreTask } from '../engine/raceProgress';
import { resolveMessageStamp } from '../engine/rubberStamp';
import { formatPlainReply, hideAskBlocks, parseYouDecide } from '../engine/youDecide';
import type { ConversationMessage } from '../engine/workspaceStore';
import { InlineLiveRaceCard, InlineVerifiedDiffCard } from './ConversationRunCards';
import { MarkdownPreview } from './MarkdownPreview';
import { RubberStamp } from './RubberStamp';
import { YouDecideBox } from './YouDecideBox';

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
  onToggleSignMessage: (messageId: string, signer?: string) => void;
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
  onToggleSignMessage,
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
    const cleanText = msg.role === 'assistant' ? formatPlainReply(msg.content) : msg.content;
    navigator.clipboard?.writeText(cleanText).catch(() => {});
    setCopiedId(msg.id);
    window.setTimeout(() => setCopiedId((prev) => (prev === msg.id ? null : prev)), 1500);
  }

  function handleSave(msg: ConversationMessage) {
    const cleanText = msg.role === 'assistant' ? formatPlainReply(msg.content) : msg.content;
    const firstLine = cleanText.split('\n').find((l) => l.trim()) || 'Workspace note';
    const title = firstLine.replace(/^#+\s*/, '').slice(0, 60);
    onSaveToNote(title, cleanText, ['Workspace']);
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
              className="agent-p-hand-btn agent-p-hand-btn-soft items-baseline px-4 py-1.5"
            >
              <kbd className="font-mono-tabular text-[11px] leading-normal opacity-80">⌘K</kbd>
              <span className="font-hand text-[15.5px] leading-normal">Jump &amp; Commands</span>
            </button>
            <button
              type="button"
              onClick={onToggleRaceMode}
              className="agent-p-hand-btn px-4 py-1.5"
            >
              <span className="font-hand text-[15.5px] leading-normal">
                {raceMode ? 'Race Armed' : 'Parallel Race'}
              </span>
            </button>
            <button
              type="button"
              onClick={() => onRunQuickPrompt('/p status')}
              className="agent-p-hand-btn px-4 py-1.5 font-mono-tabular text-[12px]"
            >
              /p status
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
        {messages.map((msg, msgIndex) => {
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
                    className="agent-p-ask-slip min-w-0 flex-1 px-4 py-3 text-[14px] leading-relaxed text-[var(--ink)]"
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
          const { variant: stampVariant, label: stampLabel } = resolveMessageStamp(msg);
          const isSigned = stampVariant === 'signed';
          const stampTitle = isSigned
            ? `Officially reviewed & signed by ${msg.signedBy || exec?.agent || 'Agent-P desk'}`
            : undefined;
          const parsedDecide = msg.streaming
            ? { body: hideAskBlocks(msg.content), ask: null }
            : parseYouDecide(msg.content);
          const renderedBody = parsedDecide.body;
          const isLatestPendingAsk =
            Boolean(parsedDecide.ask) &&
            msgIndex === messages.length - 1 &&
            !msg.streaming &&
            !activeTask;

          return (
            <article
              key={msg.id}
              data-testid={`assistant-message-${msg.id}`}
              data-rubber-stamped="true"
              className="agent-p-reply-slip workspace-fade-in group space-y-3 px-4 py-3.5 sm:px-5 sm:py-4"
            >
              {/* Hand-labeled execution metadata header + dynamic editorial rubber stamp */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-dashed border-[var(--border-ink)]/50 pb-2.5">
                <div className="flex flex-wrap items-center gap-2 text-[var(--muted)]">
                  <div className="flex flex-wrap items-baseline gap-1.5">
                    <span className="font-hand text-[17.5px] leading-normal text-[var(--ink)]">
                      {exec?.agent || 'Agent-P desk'}
                    </span>
                    {exec?.escalated && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-hand text-[14px] leading-normal text-[var(--warn)]">
                          escalated
                        </span>
                      </>
                    )}
                    {exec && exec.stage !== 'completed' && msg.streaming && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="inline-flex items-center gap-1 font-hand text-[14.5px] leading-normal text-[var(--accent)]">
                          <Loader2 className="h-3 w-3 animate-spin" />
                          <span>{exec.stage}</span>
                        </span>
                      </>
                    )}
                    {exec?.seconds != null && !msg.streaming && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono-tabular text-[11px] leading-normal">
                          {exec.seconds}s
                        </span>
                      </>
                    )}
                  </div>

                  <RubberStamp
                    variant={stampVariant}
                    label={stampLabel}
                    title={stampTitle}
                    compact
                  />
                </div>

                <div className="flex items-center gap-1.5">
                  {!msg.streaming && msg.content && (
                    <button
                      type="button"
                      data-testid="sign-message-btn"
                      aria-pressed={isSigned}
                      aria-label={
                        isSigned
                          ? 'Remove official signed status'
                          : 'Mark message as officially reviewed and signed'
                      }
                      title={
                        isSigned
                          ? 'Officially reviewed — click to remove signed stamp'
                          : 'Mark as officially reviewed by agent (blue signed stamp)'
                      }
                      onClick={() => onToggleSignMessage(msg.id, exec?.agent)}
                      className={`agent-p-sticker-btn h-6 px-2.5 ${
                        isSigned ? 'agent-p-hand-btn-signed' : ''
                      }`}
                    >
                      <Feather className="h-3 w-3" />
                      <span className="font-hand text-[13.5px] leading-none">
                        {isSigned ? 'signed' : 'sign'}
                      </span>
                    </button>
                  )}

                  {!msg.streaming && msg.content && (
                    <button
                      type="button"
                      onClick={() => handleCopy(msg)}
                      className="agent-p-sticker-btn h-6 px-2.5"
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
                      className={`agent-p-sticker-btn h-6 px-2.5 ${
                        isInspected ? 'agent-p-hand-btn-soft' : ''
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
              {renderedBody && (!msg.error || renderedBody.trim() !== msg.error.trim()) && (
                <div className="min-w-0">
                  <MarkdownPreview content={renderedBody} />
                  {msg.streaming && (
                    <span
                      aria-hidden="true"
                      className="ml-1 inline-block h-4 w-1.5 animate-pulse rounded-xs bg-[var(--accent)] align-middle"
                    />
                  )}
                </div>
              )}

              {/* Tactile "You Decide" stationery box for agent <ask> prompts */}
              {parsedDecide.ask && !msg.streaming && (
                <YouDecideBox
                  ask={parsedDecide.ask}
                  isPending={isLatestPendingAsk}
                  disabled={Boolean(activeTask)}
                  onPickOption={onRunQuickPrompt}
                />
              )}

              {/* Inline Verified Run & Diff Card (when a agent_p_core coding task or race ran in flow) */}
              {msg.coreRun && !msg.streaming && (
                <InlineVerifiedDiffCard
                  messageId={msg.id}
                  run={msg.coreRun}
                  undoState={msg.undoState}
                  onCheckUndoPatch={onCheckUndoPatch}
                  onApplyUndoPatch={onApplyUndoPatch}
                />
              )}

              {/* Structured CLI ViewSpec Table (when /p command ran) */}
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
