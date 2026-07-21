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
import { HardwareLed } from './HardwareOrnaments';
import { MarkdownPreview } from './MarkdownPreview';
import { RubberStamp } from './RubberStamp';
import { YouDecideBox } from './YouDecideBox';
import { copyTextToClipboard } from '../engine/clipboard';
import { deriveNoteTitle } from '../engine/noteSorting';
import { formatShortcutLabel, onApplePlatform } from '../engine/keyboardShortcuts';
const keyLabel = (s: string) => formatShortcutLabel(s, onApplePlatform());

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
  stubMode?: boolean;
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
  onCheckUndoPatch,
  onApplyUndoPatch,
  onToggleSignMessage,
  hasGeminiKey,
  stubMode = false,
}: ConversationViewProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const userScrolledUpRef = useRef(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [copyFailedId, setCopyFailedId] = useState<string | null>(null);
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
    void copyTextToClipboard(cleanText).then((ok) => {
      if (ok) {
        setCopyFailedId(null);
        setCopiedId(msg.id);
        window.setTimeout(() => setCopiedId((prev) => (prev === msg.id ? null : prev)), 1500);
      } else {
        setCopiedId(null);
        setCopyFailedId(msg.id);
        window.setTimeout(() => setCopyFailedId((prev) => (prev === msg.id ? null : prev)), 3000);
      }
    });
  }

  function handleSave(msg: ConversationMessage) {
    const cleanText = msg.role === 'assistant' ? formatPlainReply(msg.content) : msg.content;
    const title = deriveNoteTitle(cleanText);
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
        <div className="rat-reply-slip mx-auto w-full max-w-[660px] space-y-5 p-6 sm:p-8">
          <div className="space-y-3">
            <span className="block text-[12px] font-medium text-[var(--muted)]">
              {projectName || 'Local Workspace'} ·{' '}
              <span className="text-[var(--accent)]">
                {stubMode ? 'Stubs Mode · 0 paid API' : hasGeminiKey ? 'Local + Gemini' : 'Local-first'}
              </span>
            </span>

            <h1 className="font-display text-[24px] font-extrabold leading-[1.18] tracking-[-0.025em] text-[var(--ink)] sm:text-[28px]">
              Ready when you are.
            </h1>

            <p className="max-w-[58ch] text-[13.5px] leading-[1.65] text-[var(--ink-secondary)]">
              Ask a question, edit code in <span className="font-semibold text-[var(--ink)]">build</span> mode, or compare multiple agents side-by-side with <span className="font-semibold text-[var(--ink)]">Race</span>.
            </p>
          </div>

          <div className="owca-seam-t flex flex-wrap items-center gap-2.5 pt-4">
            <button
              type="button"
              onClick={onOpenPalette}
              className="rat-hand-btn rat-hand-btn-primary h-9 px-4 text-[13px]"
            >
              <kbd className="font-mono-tabular text-[11px] opacity-90">{keyLabel('⌘K')}</kbd>
              <span>Command Palette</span>
            </button>
            <button
              type="button"
              onClick={onToggleRaceMode}
              className={`rat-hand-btn h-9 px-3.5 text-[13px] ${
                raceMode ? 'owca-btn-amber' : ''
              }`}
            >
              <span>{raceMode ? 'Race Armed' : 'Parallel Race'}</span>
            </button>
            <button
              type="button"
              onClick={() => onRunQuickPrompt('/rat status')}
              className="rat-hand-btn h-9 px-3.5 font-mono-tabular text-[12px]"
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
                          className="overflow-hidden rounded-xl border border-[var(--border-ink)] bg-[var(--bg-surface)]"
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
                          className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11.5px] text-[var(--ink-secondary)]"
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

                {/* Recessed Prompt Slip */}
                <div className="flex items-start gap-2.5">
                  <div
                    data-testid="user-ask-slip"
                    className="rat-ask-slip min-w-0 flex-1 px-4 py-3 text-[14px] leading-relaxed text-[var(--ink)]"
                  >
                    <span className="mr-2.5 inline-flex items-center rounded-[5px] border border-[#592504] bg-[#f58220] px-1.5 py-0.5 align-baseline font-mono-tabular text-[10.5px] font-extrabold uppercase tracking-[0.06em] text-[#1e0d02] shadow-[0_1.5px_0_#6e2f05]">
                      You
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
            ? `Officially reviewed & signed by ${msg.signedBy || exec?.agent || 'RAT'}`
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
              className="rat-reply-slip workspace-fade-in group space-y-3 px-4 py-3.5 sm:px-5 sm:py-4"
            >
              {/* Embossed O.W.C.A. dossier header + security rubber stamp */}
              <div className="owca-seam-b flex flex-wrap items-center justify-between gap-2 pb-2.5">
                <div className="flex flex-wrap items-center gap-2 text-[var(--muted)]">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <HardwareLed
                      tone={msg.streaming ? 'teal' : msg.error ? 'red' : 'green'}
                      size="xs"
                      pulse={Boolean(msg.streaming)}
                    />
                    <span className="rat-engraved-text font-display text-[13.5px] font-bold text-[var(--ink)]">
                      {exec?.agent || 'RAT'}
                    </span>
                    {exec?.escalated && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="text-[12px] font-medium text-[var(--warn)]">
                          escalated
                        </span>
                      </>
                    )}
                    {exec && exec.stage !== 'completed' && msg.streaming && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="inline-flex items-center gap-1 text-[12px] font-medium text-[var(--accent)]">
                          <Loader2 className="h-3 w-3 animate-spin" />
                          <span>{exec.stage}</span>
                        </span>
                      </>
                    )}
                    {exec?.verification.label === 'stopped' && !msg.streaming && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="text-[12px] font-medium text-[var(--warn)]">stopped</span>
                      </>
                    )}
                    {exec?.seconds != null && !msg.streaming && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono-tabular text-[11px]">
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
                      className={`rat-sticker-btn h-7 px-2.5 text-[11.5px] ${
                        isSigned ? 'rat-hand-btn-signed' : ''
                      }`}
                    >
                      <Feather className="h-3 w-3" />
                      <span>{isSigned ? 'Signed' : 'Sign'}</span>
                    </button>
                  )}

                  {!msg.streaming && msg.content && (
                    <button
                      type="button"
                      onClick={() => handleCopy(msg)}
                      className="rat-sticker-btn h-7 px-2.5 text-[11.5px]"
                    >
                      {copiedId === msg.id ? (
                        <>
                          <Check className="h-3 w-3 text-[var(--ok)]" />
                          <span>Copied</span>
                        </>
                      ) : (
                        <>
                          <Copy className="h-3 w-3" />
                          <span>{copyFailedId === msg.id ? 'Copy failed' : 'Copy'}</span>
                        </>
                      )}
                    </button>
                  )}

                  {exec && (
                    <button
                      type="button"
                      data-testid="inspect-execution-btn"
                      onClick={() => onInspectMessage(msg.id)}
                      className={`rat-sticker-btn h-7 px-2.5 text-[11.5px] ${
                        isInspected ? 'rat-hand-btn-soft' : ''
                      }`}
                    >
                      <Layers className="h-3 w-3" />
                      <span>{isInspected ? 'Trace open' : 'Trace'}</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Error banner if failed */}
              {msg.error && (
                <div
                  role="alert"
                  className="rounded-lg border border-[var(--danger)]/40 bg-[var(--danger-subtle)] px-3.5 py-2 text-[12.5px] text-[var(--ink)]"
                >
                  {msg.error}
                </div>
              )}

              {/* Primary Markdown answer */}
              {renderedBody && (!msg.error || renderedBody.trim() !== msg.error.trim()) && (
                <div className="min-w-0">
                  <MarkdownPreview content={renderedBody} />
                  {msg.streaming && (
                    <span
                      aria-hidden="true"
                      className="stream-caret"
                    />
                  )}
                </div>
              )}

              {/* Decision box for agent <ask> prompts */}
              {parsedDecide.ask && !msg.streaming && (
                <YouDecideBox
                  ask={parsedDecide.ask}
                  isPending={isLatestPendingAsk}
                  disabled={Boolean(activeTask)}
                  onPickOption={onRunQuickPrompt}
                />
              )}

              {/* Inline Verified Run & Diff Card */}
              {msg.coreRun && !msg.streaming && (
                <InlineVerifiedDiffCard
                  messageId={msg.id}
                  run={msg.coreRun}
                  undoState={msg.undoState}
                  onCheckUndoPatch={onCheckUndoPatch}
                  onApplyUndoPatch={onApplyUndoPatch}
                />
              )}

              {/* Structured CLI ViewSpec Table (Feel 2 Blueprint Bay when /rat command ran) */}
              {msg.commandSpec && (
                <div className="owca-code-bay overflow-hidden">
                  <div className="owca-code-bay-header flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 text-[11.5px]">
                    <span className="inline-flex items-center gap-2 font-mono-tabular font-semibold text-[#d9f4f2]">
                      <Terminal className="h-3.5 w-3.5 text-[#38e0dc]" />
                      <span>{msg.commandSpec.command}</span>
                    </span>
                    <span className="inline-flex items-center gap-2 font-mono-tabular text-[11px] text-[#8dbec2]">
                      <span>
                        {msg.commandSpec.source === 'python-cli' ? 'python-cli' : 'browser-fallback'}
                        {typeof msg.commandSpec.exitCode === 'number'
                          ? ` · exit ${msg.commandSpec.exitCode}`
                          : ''}
                        {typeof msg.commandSpec.latencyMs === 'number'
                          ? ` · ${msg.commandSpec.latencyMs}ms`
                          : ''}
                      </span>
                    </span>
                  </div>

                  <div className="space-y-2.5 p-3.5 text-[var(--code-ink)]">
                    {msg.commandSpec.refusalNote && (
                      <p className="rounded-lg border border-[#f5b44c]/40 bg-[#f5b44c]/15 px-2.5 py-1.5 text-[12px] text-[#fde4b8]">
                        {msg.commandSpec.refusalNote}
                      </p>
                    )}

                    {msg.commandSpec.columns.length > 0 && msg.commandSpec.rows.length > 0 && (
                      <div className="overflow-x-auto">
                        <table className="w-full border-collapse text-left font-mono-tabular text-[11.5px]">
                          <thead>
                            <tr className="border-b border-[#253a46] text-[#8db2c0]">
                              {msg.commandSpec.columns.map((col, idx) => (
                                <th key={idx} className="py-1.5 pr-3 font-semibold">
                                  {col}
                                </th>
                              ))}
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[#1e313c]">
                            {msg.commandSpec.rows.map((row, rIdx) => (
                              <tr key={rIdx}>
                                {row.map((cell, cIdx) => (
                                  <td key={cIdx} className="py-1.5 pr-3 text-[var(--code-ink)]">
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
                            className="inline-flex items-center rounded-[6px] border border-[#2d4452] bg-gradient-to-b from-[#253844] to-[#16242d] px-2.5 py-1 text-[11.5px] font-medium text-[#d2e6ec] shadow-[inset_0_1px_0_rgba(255,255,255,0.12),0_1px_2px_rgba(0,0,0,0.45)] transition-all hover:border-[#38e0dc] hover:brightness-110 active:translate-y-[1px] cursor-pointer"
                          >
                            {act.label}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Hybrid Search Hits (clickable to open exact page) */}
              {msg.searchHits && msg.searchHits.length > 0 && (
                <div className="divide-y divide-[var(--border)] overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--bg-surface)]">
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
                      <div className="flex shrink-0 items-center gap-1 font-mono-tabular text-[11px] font-medium text-[var(--accent)]">
                        <span>{Math.min(100, Math.round(hit.score * 100))}%</span>
                        <ChevronRight className="h-3.5 w-3.5" />
                      </div>
                    </button>
                  ))}
                </div>
              )}

              {/* Grounded Citations */}
              {msg.citations && msg.citations.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 pt-0.5 text-[11.5px]">
                  <span className="text-[11.5px] font-medium text-[var(--muted)]">
                    Sources:
                  </span>
                  {msg.citations.map((src, idx) => (
                    <button
                      key={`${src.docId}-${src.pageNumber}-${idx}`}
                      type="button"
                      onClick={() => onOpenPage(src.docId, src.pageNumber)}
                      className="inline-flex items-center gap-1 rounded-md border border-[var(--border-ink)] bg-[var(--bg-elevated)]/60 px-2 py-0.5 font-mono-tabular text-[11px] text-[var(--ink-secondary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--ink)] cursor-pointer"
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
                    className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[12px] font-medium transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--ink)] cursor-pointer"
                  >
                    {savedId === msg.id ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-[var(--ok)]" />
                        <span className="text-[var(--ok)]">Saved to notes</span>
                      </>
                    ) : (
                      <>
                        <BookmarkPlus className="h-3.5 w-3.5" />
                        <span>Save note</span>
                      </>
                    )}
                  </button>
                </div>
              )}
            </article>
          );
        })}

        {/* Live Multi-Agent Race / Worktree Execution Card */}
        {activeTask && <InlineLiveRaceCard task={activeTask} />}
      </div>
    </div>
  );
}
