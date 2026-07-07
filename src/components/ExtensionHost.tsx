import { useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  BookmarkPlus,
  Bot,
  Check,
  FolderOpen,
  Loader2,
  Paperclip,
  Puzzle,
  ShieldCheck,
  ShieldX,
  Terminal,
} from 'lucide-react';
import type { WorkspaceDocument, WorkspaceTab } from '../types';
import type {
  DeskExtension,
  ExtensionActionItem,
  ExtensionRunResult,
} from '../engine/extensions';
import { formatVerifierLabel } from '../engine/caseContract';
import { MarkdownPreview } from './MarkdownPreview';

interface ExtensionHostProps {
  extension: DeskExtension | null;
  runResult: ExtensionRunResult | null;
  loading: boolean;
  error: string | null;
  documents: WorkspaceDocument[];
  compactHeader?: boolean;
  onUploadClick: () => void;
  onOpenLibrary?: () => void;
  onSaveNote?: (title: string, content: string, tags?: string[]) => void;
  onRunCommand?: (command: string) => void;
  onOpenTab?: (tab: WorkspaceTab) => void;
}

export function ExtensionHost({
  extension,
  runResult,
  loading,
  error,
  documents,
  compactHeader = false,
  onUploadClick,
  onOpenLibrary,
  onSaveNote,
  onRunCommand,
  onOpenTab,
}: ExtensionHostProps) {
  const [completedActionIds, setCompletedActionIds] = useState<Set<string>>(new Set());

  const activeId = runResult?.extensionId ?? extension?.id ?? 'extension';
  const activeLabel = runResult?.extensionLabel ?? extension?.label ?? activeId;
  const viewSpec = runResult?.viewSpec ?? null;

  function handleActionClick(action: ExtensionActionItem) {
    if (action.kind === 'save_note' && onSaveNote) {
      onSaveNote(
        action.noteTitle || viewSpec?.title || 'Ghi chú từ agent',
        action.noteContent || viewSpec?.actionCard?.outcome || '',
        ['Bàn giao']
      );
      setCompletedActionIds((prev) => new Set(prev).add(action.id));
    } else if (action.kind === 'run_command' && action.command && onRunCommand) {
      onRunCommand(action.command);
    } else if (action.kind === 'open_view' && action.tab && onOpenTab) {
      onOpenTab(action.tab);
    }
  }

  const actionCard = viewSpec?.actionCard ?? null;
  const caseReport = actionCard?.caseReport ?? null;
  const showActionCardLoading = loading && activeId === 'harness' && !actionCard;

  // When embedded inside AgentWorkbench with no active harness result yet, stay silent
  if (compactHeader && !loading && !error && !viewSpec) {
    return null;
  }

  return (
    <section
      aria-label="Khung mở rộng động của RAT"
      data-testid="extension-host"
      data-extension-id={activeId}
      className="space-y-3"
    >
      {/* Quiet unboxed extension header line (hidden when embedded in AgentWorkbench) */}
      {!compactHeader && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--hairline)] pb-2">
          <div className="flex items-center gap-2 text-xs text-[var(--muted)]">
            <Puzzle className="h-3.5 w-3.5 text-[var(--accent)]" />
            <span
              data-testid="active-extension-badge"
              className="font-mono-tabular text-[11px] font-medium text-[var(--accent)]"
            >
              {activeId}
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-sans text-[12px] text-[var(--ink)]">{activeLabel}</span>
          </div>

          {loading && (
            <span className="inline-flex items-center gap-1.5 font-sans text-[11px] text-[var(--muted)]">
              <Loader2 className="h-3 w-3 animate-spin text-[var(--accent)]" />
              <span>đang xử lý…</span>
            </span>
          )}
        </div>
      )}

      {/* Dynamic View Rendering by ViewSpec */}
      {viewSpec?.kind === 'action_card' || showActionCardLoading ? (
        <div data-testid="extension-action-card" className="space-y-3 pt-0.5">
          {/* Clean 1-line contract metadata bar (Agent · Verifier Verdict · Cost · Case ID) */}
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 font-mono-tabular text-[11px] text-[var(--muted)]">
            <div className="flex flex-wrap items-center gap-2">
              <span
                data-testid="handoff-agent-badge"
                className="inline-flex items-center gap-1 font-medium text-[var(--ink)]"
              >
                <Bot className="h-3.5 w-3.5 text-[var(--accent)]" />
                <span>{actionCard?.targetAgent ?? 'rat_core'}</span>
              </span>

              <span aria-hidden="true">·</span>

              <span
                data-testid="handoff-status-badge"
                data-verdict={caseReport?.verifier_verdict.status ?? 'pending'}
                className={`inline-flex items-center gap-1 font-medium ${
                  loading || actionCard?.status === 'running'
                    ? 'text-[var(--ink)]'
                    : caseReport?.verifier_verdict.status === 'verified'
                      ? 'text-[var(--ok)]'
                      : caseReport?.verifier_verdict.status === 'rejected'
                        ? 'text-[var(--danger)]'
                        : 'text-[var(--warn)]'
                }`}
              >
                {loading || actionCard?.status === 'running' ? (
                  <>
                    <Loader2 className="h-3 w-3 animate-spin" />
                    <span>running</span>
                  </>
                ) : caseReport ? (
                  <>
                    {caseReport.verifier_verdict.status === 'verified' ? (
                      <ShieldCheck className="h-3.5 w-3.5" />
                    ) : caseReport.verifier_verdict.status === 'rejected' ? (
                      <ShieldX className="h-3.5 w-3.5" />
                    ) : (
                      <AlertTriangle className="h-3.5 w-3.5" />
                    )}
                    <span>{formatVerifierLabel(caseReport.verifier_verdict.status)}</span>
                  </>
                ) : (
                  <>
                    <Check className="h-3 w-3 text-[var(--ok)]" />
                    <span>{actionCard?.status ?? 'completed'}</span>
                  </>
                )}
              </span>

              {caseReport && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>
                    {caseReport.cost.tokens > 0 ? `${caseReport.cost.tokens} tok · ` : ''}
                    {caseReport.cost.seconds}s
                  </span>
                </>
              )}
            </div>

            {caseReport ? (
              <span data-testid="handoff-case-id" className="text-[10.5px] opacity-80">
                {caseReport.case_id}
              </span>
            ) : (
              viewSpec?.subtitle && (
                <span className="text-[10.5px] opacity-80">{viewSpec.subtitle}</span>
              )
            )}
          </div>

          {loading ? (
            <div className="space-y-2 py-1" aria-live="polite">
              <div className="h-3.5 w-3/4 animate-pulse rounded-full bg-[color-mix(in_srgb,var(--line)_12%,transparent)]" />
              <div className="h-3 w-1/2 animate-pulse rounded-full bg-[color-mix(in_srgb,var(--line)_9%,transparent)]" />
            </div>
          ) : actionCard ? (
            <>
              <p
                data-testid="handoff-outcome"
                className="font-sans text-[13.5px] leading-[1.6] text-[var(--ink)]"
              >
                {actionCard.outcome}
              </p>

              {/* Grounded claims with evidence_refs from case_report */}
              {caseReport && caseReport.claims.length > 0 ? (
                <ul
                  data-testid="handoff-claims-list"
                  className="space-y-1.5 border-t border-[var(--hairline)] pt-2 font-sans text-[12px] text-[var(--ink)]"
                >
                  {caseReport.claims.map((claim, idx) => (
                    <li key={idx} className="flex flex-wrap items-baseline justify-between gap-2">
                      <span className="leading-relaxed">{claim.text}</span>
                      <span className="font-mono-tabular text-[10.5px] text-[var(--accent)]">
                        {claim.evidence_refs[0]}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                actionCard.rationale &&
                actionCard.rationale.length > 0 && (
                  <ul className="list-disc space-y-1 pl-4 font-sans text-[12px] leading-relaxed text-[var(--muted)] marker:text-[var(--accent)]">
                    {actionCard.rationale.map((line, idx) => (
                      <li key={idx}>{line}</li>
                    ))}
                  </ul>
                )
              )}

              {/* Zero-trust verifier note when unsupported claims exist */}
              {caseReport && caseReport.verifier_verdict.unsupported_claims.length > 0 && (
                <div
                  data-testid="handoff-verifier-note"
                  className="rounded-[10px] border border-[color-mix(in_srgb,var(--warn)_40%,transparent)] bg-[color-mix(in_srgb,var(--warn)_8%,var(--sticker))] px-3 py-2 font-sans text-[11.5px] leading-relaxed text-[var(--ink)]"
                >
                  <span className="font-medium text-[var(--warn)]">Kiểm chứng: </span>
                  {caseReport.verifier_verdict.unsupported_claims.join(' · ')}
                </div>
              )}

              {actionCard.actions.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 border-t border-[var(--hairline)] pt-2.5 font-hand">
                  {actionCard.actions.map((act) => {
                    const isDone = completedActionIds.has(act.id);
                    return (
                      <button
                        key={act.id}
                        type="button"
                        data-testid={`handoff-action-${act.kind}`}
                        title={act.description || act.label}
                        onClick={() => handleActionClick(act)}
                        className={`inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap px-3 py-1 text-[14.5px] ${
                          act.kind === 'save_note' && !isDone
                            ? 'die-cut die-cut-active rounded-full'
                            : 'rat-hand-btn'
                        }`}
                      >
                        {act.kind === 'save_note' ? (
                          isDone ? (
                            <Check className="h-3.5 w-3.5 text-[var(--ok)]" />
                          ) : (
                            <BookmarkPlus className="h-3.5 w-3.5" />
                          )
                        ) : act.kind === 'run_command' ? (
                          <Terminal className="h-3.5 w-3.5 text-[var(--accent)]" />
                        ) : (
                          <ArrowUpRight className="h-3.5 w-3.5 text-[var(--accent)]" />
                        )}
                        <span>{isDone && act.kind === 'save_note' ? 'đã lưu sổ tay' : act.label}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </>
          ) : null}
        </div>
      ) : (
        <div className="space-y-3">
          {(error ?? runResult?.error) && (
            <div className="rounded-xl border border-[var(--danger)] bg-[color-mix(in_srgb,var(--danger)_10%,var(--sticker))] px-3.5 py-2.5 text-xs text-[var(--danger)]">
              {error ?? runResult?.error}
            </div>
          )}

          {viewSpec ? (
            <div className="space-y-2.5">
              <div>
                <h2 className="font-hand text-[22px] font-normal leading-tight text-[var(--ink)]">
                  {viewSpec.title}
                </h2>
                {viewSpec.subtitle && (
                  <p className="mt-0.5 text-xs text-[var(--muted)]">{viewSpec.subtitle}</p>
                )}
              </div>

              {viewSpec.kind === 'markdown' && (
                <div className="rounded-[14px] border border-[var(--hairline)] bg-[var(--sticker)] p-3.5">
                  <MarkdownPreview content={viewSpec.markdown ?? ''} />
                </div>
              )}

              {viewSpec.kind === 'cards' && Array.isArray(viewSpec.cards) && (
                <div className="grid gap-2.5 sm:grid-cols-2">
                  {viewSpec.cards.map((card, idx) => (
                    <article
                      key={idx}
                      className="rounded-[13px] border border-[var(--hairline)] bg-[var(--sticker)] p-3"
                    >
                      <h3 className="text-xs font-semibold text-[var(--ink)]">{card.title}</h3>
                      <p className="mt-1 text-xs leading-relaxed text-[var(--muted)]">
                        {card.body}
                      </p>
                      {card.meta && (
                        <div className="mt-1.5 font-mono-tabular text-[10.5px] text-[var(--accent)]">
                          {card.meta}
                        </div>
                      )}
                    </article>
                  ))}
                </div>
              )}

              {viewSpec.kind === 'table' &&
                Array.isArray(viewSpec.columns) &&
                Array.isArray(viewSpec.rows) && (
                  <div className="max-h-[260px] overflow-auto rounded-xl border border-[var(--hairline)] bg-[var(--sticker)]">
                    <table className="w-full border-collapse text-left text-xs">
                      <thead>
                        <tr className="border-b border-[var(--hairline)] text-[var(--muted)]">
                          {viewSpec.columns.map((col) => (
                            <th key={col} className="whitespace-nowrap px-3 py-2 font-semibold">
                              {col}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {viewSpec.rows.map((row, rIdx) => (
                          <tr
                            key={rIdx}
                            className="border-b border-[var(--hairline)] last:border-b-0"
                          >
                            {row.cells.map((cell, cIdx) => (
                              <td key={cIdx} className="px-3 py-2 text-[var(--ink)]">
                                {cell}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

              {activeId === 'library' && (
                <div className="flex flex-wrap items-center gap-2 border-t border-[var(--hairline)] pt-2.5 font-hand">
                  <button
                    type="button"
                    data-testid="library-ext-upload-btn"
                    onClick={onUploadClick}
                    className="die-cut die-cut-active inline-flex cursor-pointer items-center gap-1.5 rounded-full px-3.5 py-1 text-[14.5px]"
                  >
                    <Paperclip className="h-3.5 w-3.5" />
                    <span>đính kèm tệp</span>
                  </button>
                  {onOpenLibrary && (
                    <button
                      type="button"
                      data-testid="library-ext-drawer-btn"
                      onClick={onOpenLibrary}
                      className="rat-hand-btn px-3 py-1 text-[14.5px]"
                    >
                      <FolderOpen className="h-3.5 w-3.5 text-[var(--accent)]" />
                      <span>mở ngăn quản lý ({documents.length})</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          ) : (
            <p className="py-6 text-center font-hand text-[19px] text-[var(--muted)]">
              tiện ích đã sẵn sàng — nhắn lệnh để chạy nhé.
            </p>
          )}
        </div>
      )}
    </section>
  );
}
