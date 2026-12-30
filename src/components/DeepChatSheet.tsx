import { memo, useMemo, type MouseEvent, type ReactNode, type RefObject } from 'react';
import { FileText } from 'lucide-react';
import { chatMessages, ownWords } from '../engine/chatLog';
import {
  openGraphActions,
  parseGraphChatActions,
  summarizeGraphAction,
  withoutGraphBlocks,
  type GraphChatAction,
} from '../engine/graphChatActions';
import { agentName } from '../engine/turnSetup';
import { deriveCleanNodeTitle, type RawLogEntry, type WorkNode } from '../engine/workGraph';
import type { ChatLog } from '../hooks/useChatLogs';
import { ChatHealthBars } from './ChatHealthBars';
import { CosmicChatInspectorRail, extractAttachedDocs } from './CosmicChatInspectorRail';
import { ExpandableFileDiffs } from './ExpandableFileDiffs';
import { MarkdownPreview } from './MarkdownPreview';
import { TurnActivityTimeline } from './TurnActivityTimeline';

export interface DeepChatStageLayout {
  chatLeft: number;
  chatWidth: number;
  panelTop: number;
  rightInset: number;
}

export interface ArtifactViewerTarget {
  filePath: string;
  displayName?: string;
  project: string;
  diffText?: string;
  compareInputs?: string[];
}

export interface DeepChatSheetProps {
  node: WorkNode;
  repoId: string;
  repoLabel: string;
  cachedLog?: ChatLog;
  keptTurns?: readonly RawLogEntry[];
  turnNote?: string;
  chatIsNarrow: boolean;
  viewportWidth: number;
  stage: DeepChatStageLayout;
  railWidthPx: number;
  dockHeight: number;
  chatExpanded: boolean;
  assistBusy: boolean;
  visibleNodes: ReadonlyMap<string, WorkNode>;
  shelvedIds: ReadonlySet<string>;
  parents: readonly WorkNode[];
  childrenNodes: readonly WorkNode[];
  siblings: readonly WorkNode[];
  asideRef?: RefObject<HTMLElement | null>;
  chatScrollRef?: RefObject<HTMLDivElement | null>;

  checkpointSlot: ReactNode;
  onOpenMoreMenu: (e: MouseEvent<HTMLButtonElement>, node: WorkNode) => void;
  onToggleExpanded: () => void;
  onClose: () => void;
  onFreshChat: () => void;
  onForkFromTurn: (node: WorkNode, entry: RawLogEntry) => void;
  onStopTurn?: (chatId: string) => void;
  onApplyGraphActions: (actions: GraphChatAction[]) => void;
  onOpenArtifact: (target: ArtifactViewerTarget) => void;
  onJumpToNode: (node: WorkNode) => void;
  getHoverProps?: (node: WorkNode) => Record<string, unknown>;
  onOpenFileInMap?: (filePath: string) => void;
  onOpenFilesMap?: () => void;
  onAttachToReply?: (filePath: string) => void;
  onRevealFile?: (filePath: string) => void;
  onResolveConflict?: (sharedFile: string) => void;
}

function splitLeadingAttachments(rawWords: string): {
  attachedFiles: Array<{ path: string; name: string; ext: string }>;
  words: string;
} {
  const attachedFiles: Array<{ path: string; name: string; ext: string }> = [];
  const textLines: string[] = [];
  let readingLeadingPaths = true;
  for (const line of rawWords.replace(/\r\n/g, '\n').split('\n')) {
    const trimmed = line.trim();
    const isAttachmentPath =
      readingLeadingPaths &&
      /^\/[^\n]+\.(doc|docx|pdf|xlsx|xls|csv|tsv|txt|md|json|rtf|odt|png|jpe?g|gif|webp|bmp)$/i.test(
        trimmed
      );
    if (isAttachmentPath) {
      const base = trimmed.slice(trimmed.lastIndexOf('/') + 1);
      const dot = base.lastIndexOf('.');
      attachedFiles.push({
        path: trimmed,
        name: base.replace(/^\d{8}-\d{6}-[a-f0-9]{8}-/i, ''),
        ext: dot >= 0 ? base.slice(dot + 1).toUpperCase() : 'FILE',
      });
    } else if (readingLeadingPaths && trimmed === '' && attachedFiles.length > 0) {
      continue;
    } else {
      readingLeadingPaths = false;
      textLines.push(line);
    }
  }
  return { attachedFiles, words: textLines.join('\n').trim() };
}

export const DeepChatSheet = memo(function DeepChatSheet({
  node,
  repoId,
  repoLabel,
  cachedLog,
  keptTurns,
  turnNote,
  chatIsNarrow,
  viewportWidth,
  stage,
  railWidthPx,
  dockHeight,
  chatExpanded,
  assistBusy,
  visibleNodes,
  shelvedIds,
  parents,
  childrenNodes,
  siblings,
  asideRef,
  chatScrollRef,
  checkpointSlot,
  onOpenMoreMenu,
  onToggleExpanded,
  onClose,
  onFreshChat,
  onForkFromTurn,
  onStopTurn,
  onApplyGraphActions,
  onOpenArtifact,
  onJumpToNode,
  getHoverProps,
  onOpenFileInMap,
  onOpenFilesMap,
  onAttachToReply,
  onRevealFile,
  onResolveConflict,
}: DeepChatSheetProps) {
  const messages = useMemo(
    () => chatMessages(node, cachedLog?.messages ?? [], keptTurns),
    [cachedLog?.messages, keptTurns, node]
  );
  const effectiveDiff = node.diff || cachedLog?.latestDiff;
  const hasPerMessageDiff = useMemo(
    () => messages.some((m) => m.diff && m.diff.trim()),
    [messages]
  );

  const handleForkLatest = () => {
    const lastTurn: RawLogEntry =
      messages[messages.length - 1] ?? {
        id: `seed-${node.id}`,
        role: 'assistant',
        agent: node.agent,
        content: node.summary || node.title,
      };
    onForkFromTurn(node, lastTurn);
  };

  const handlePreviewFile = (filePath: string, diffText?: string) => {
    onOpenArtifact({
      filePath,
      project: repoId,
      diffText,
      compareInputs: cachedLog?.made?.some((f) => f.path === filePath)
        ? extractAttachedDocs(messages, repoId)
            .map((d) => d.path)
            .filter((p) => /\.docx?$/i.test(p))
        : undefined,
    });
  };

  return (
    <aside
      key={node.id}
      ref={asideRef}
      aria-label="Chat"
      data-testid="node-inspector-sheet"
      className="rat-zoom-in pointer-events-none fixed inset-0 z-30 flex items-stretch justify-center text-[var(--ink)] md:justify-start"
    >
      <div
        className="pointer-events-auto relative flex h-full min-h-0 w-full flex-col overflow-hidden transition-[left,width] duration-200 md:fixed md:inset-y-0"
        style={{
          ...(chatIsNarrow
            ? viewportWidth >= 768
              ? { left: '220px', width: 'calc(100vw - 220px)' }
              : {}
            : {
                left: `${220 + stage.chatLeft - 28}px`,
                width: `${stage.chatWidth + 56}px`,
              }),
          background: chatIsNarrow
            ? 'var(--bg)'
            : 'linear-gradient(to right, transparent 0%, color-mix(in srgb, var(--bg) 78%, transparent) 10%, color-mix(in srgb, var(--bg) 96%, transparent) 18%, color-mix(in srgb, var(--bg) 96%, transparent) 82%, color-mix(in srgb, var(--bg) 78%, transparent) 90%, transparent 100%)',
        }}
      >
        {/* Header */}
        <div className="mx-auto flex w-full max-w-[680px] shrink-0 items-center justify-between px-6 pt-3 pb-2">
          <div className="flex w-full items-center justify-between gap-2">
            <div className="min-w-0 flex-1">
              <h2
                title={node.title}
                className="mt-1 truncate text-[14px] font-medium leading-snug text-[var(--ink)]"
              >
                {node.title}
              </h2>
            </div>
            {!node.isCollapsedStack && (
              <button
                type="button"
                aria-label="More chat actions"
                data-testid="inspector-more-btn"
                onClick={(e) => onOpenMoreMenu(e, node)}
                className="rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-2 py-0.5 text-[12.5px] leading-none text-[var(--ink-secondary)] hover:border-[var(--ink-secondary)] hover:text-[var(--ink)] cursor-pointer"
              >
                ⋯
              </button>
            )}
            <button
              type="button"
              aria-label={chatExpanded ? 'Shrink chat height' : 'Expand chat height'}
              title={chatExpanded ? 'Shrink (44vh)' : 'Expand for long logs (78vh)'}
              onClick={onToggleExpanded}
              className="shrink-0 rounded-[5px] px-2 py-0.5 text-[12.5px] text-[var(--muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)] cursor-pointer"
            >
              {chatExpanded ? '⤡' : '⤢'}
            </button>
            <button
              type="button"
              aria-label="Close inspector"
              data-testid="inspector-close-btn"
              onClick={onClose}
              className="shrink-0 rounded-[5px] px-2 py-0.5 text-[15px] text-[var(--muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)] cursor-pointer"
            >
              ×
            </button>
          </div>
        </div>

        {/* Narrow viewport collapsible health + checkpoint */}
        {chatIsNarrow && (
          <details className="max-h-[45vh] shrink-0 overflow-y-auto border-b border-[var(--border)] px-6 pb-2">
            <summary className="cursor-pointer text-[12.5px] text-[var(--muted)] hover:text-[var(--ink)]">
              {cachedLog?.health ? `On track ${cachedLog.health.onTrackPct}%` : 'About this chat'}
            </summary>
            {cachedLog?.health && (
              <ChatHealthBars health={cachedLog.health} busy={assistBusy} onFreshChat={onFreshChat} />
            )}
            {checkpointSlot}
          </details>
        )}

        {/* Scrollable chat body — no maskImage for smooth GPU compositing */}
        <div className="relative flex min-h-0 flex-1 flex-col">
          <div
            ref={chatScrollRef}
            data-testid="deep-chat-scroll"
            className="min-h-0 flex-1 overflow-y-auto px-6 pt-5 text-[14px] leading-relaxed [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            style={{ paddingBottom: dockHeight + 60 }}
          >
            <div className="mx-auto w-full max-w-[680px] space-y-3.5">
              {cachedLog?.loading && messages.length === 0 ? (
                <p className="text-[12.5px] text-[var(--muted)]">
                  Loading conversation from terminal logs…
                </p>
              ) : (
                <>
                  {messages.length > 0 ? (
                    messages.map((entry) => {
                      if (entry.by === 'rat') {
                        return (
                          <details
                            key={entry.id}
                            data-testid="rat-note"
                            className="py-1 text-center text-[12.5px] text-[var(--muted)]"
                          >
                            <summary
                              className={`list-none ${
                                entry.detail ? 'cursor-pointer hover:text-[var(--ink)]' : 'pointer-events-none'
                              }`}
                            >
                              {entry.content}
                            </summary>
                            {entry.detail && <p className="mx-auto mt-1 max-w-[520px]">{entry.detail}</p>}
                          </details>
                        );
                      }

                      if (entry.role === 'user') {
                        const rawWords = ownWords(entry.content, node.repoId);
                        const { attachedFiles, words } = splitLeadingAttachments(rawWords);
                        const pasteLines = words ? words.replace(/\r\n/g, '\n').trim().split('\n').length : 0;
                        const isLongPaste = pasteLines >= 5;

                        return (
                          <div
                            key={entry.id}
                            className="group/turn ml-auto flex max-w-[82%] flex-col items-end gap-1.5 py-0.5"
                          >
                            {attachedFiles.length > 0 && (
                              <div className="flex flex-wrap justify-end gap-1.5">
                                {attachedFiles.map((af) => (
                                  <button
                                    key={af.path}
                                    type="button"
                                    title={`Preview ${af.path}`}
                                    onClick={() =>
                                      onOpenArtifact({
                                        filePath: af.path,
                                        displayName: af.name,
                                        project: repoId,
                                      })
                                    }
                                    className="inline-flex items-center gap-1.5 rounded-[8px] border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[11px] text-[var(--ink-secondary)] hover:border-[var(--accent)]/60 hover:text-[var(--ink)] cursor-pointer transition-colors"
                                  >
                                    <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                                    <span className="max-w-[200px] truncate">{af.name}</span>
                                    <span className="rounded bg-[var(--bg-subtle)] px-1 py-0.5 font-mono text-[11px] text-[var(--muted)]">
                                      {af.ext}
                                    </span>
                                  </button>
                                ))}
                              </div>
                            )}
                            <div className="min-w-0 rounded-[16px] rounded-br-[4px] border border-[var(--border)] bg-[var(--bg-subtle)] px-3.5 py-2 text-[var(--ink)] shadow-sm">
                              <div className="mb-0.5 flex items-center justify-end gap-2 font-mono text-[11px] uppercase tracking-[0.12em] text-[var(--muted)]">
                                {!node.isCollapsedStack && (
                                  <button
                                    type="button"
                                    data-testid={`fork-turn-btn-${entry.id}`}
                                    onClick={() => onForkFromTurn(node, entry)}
                                    title="Fork a new child branch from this turn"
                                    className="font-sans text-[11px] normal-case tracking-normal opacity-0 transition-opacity hover:text-[var(--accent)] group-hover/turn:opacity-100 cursor-pointer"
                                  >
                                    ⑂ Fork
                                  </button>
                                )}
                                <span>You</span>
                              </div>
                              {!words ? (
                                <span className="text-[12.5px] text-[var(--muted)]">
                                  Attached {attachedFiles.length} file{attachedFiles.length === 1 ? '' : 's'}
                                </span>
                              ) : isLongPaste ? (
                                <details>
                                  <summary className="cursor-pointer text-[12.5px] text-[var(--ink-secondary)] hover:text-[var(--ink)]">
                                    <span className="font-mono text-[11px] text-[var(--muted)]">
                                      Pasted · {pasteLines} lines —{' '}
                                    </span>
                                    {deriveCleanNodeTitle(words, 'Long note')}
                                  </summary>
                                  <pre className="mt-2 max-h-60 overflow-auto whitespace-pre-wrap rounded-[6px] border border-[var(--border)] bg-[var(--bg)] p-2.5 font-mono text-[12.5px] text-[var(--ink-secondary)]">
                                    {words}
                                  </pre>
                                </details>
                              ) : (
                                <MarkdownPreview content={words} />
                              )}
                            </div>
                          </div>
                        );
                      }

                      const diffLines =
                        entry.diff && entry.diff.trim() ? entry.diff.split('\n').length : 0;
                      const speaker = (entry.agent || node.agent || 'agent').toLowerCase();
                      const speakerGlyph = speaker.includes('gemini')
                        ? 'G'
                        : speaker.includes('claude')
                          ? 'C'
                          : speaker.includes('ollama')
                            ? 'L'
                            : 'R';
                      const cleanBody = withoutGraphBlocks(entry.content);
                      const proposed = entry.content ? parseGraphChatActions(entry.content) : [];
                      const openActions =
                        proposed.length > 0 ? openGraphActions(proposed, visibleNodes, shelvedIds) : [];

                      return (
                        <div
                          key={entry.id}
                          className="group/turn mr-auto flex max-w-[88%] items-start gap-2 py-0.5 text-[var(--ink)]"
                        >
                          <span
                            className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-[var(--accent)]/40 bg-[var(--accent)]/12 font-mono text-[11px] font-bold text-[var(--accent)]"
                            aria-hidden="true"
                          >
                            {speakerGlyph}
                          </span>
                          <div className="min-w-0 flex-1 rounded-[16px] rounded-tl-[4px] border border-[var(--accent)]/30 bg-[var(--bg)] px-3.5 py-2 shadow-sm space-y-1.5">
                            <div className="flex items-center justify-between gap-2">
                              <details className="group min-w-0 flex-1">
                                <summary className="flex cursor-pointer list-none items-center gap-2 font-mono text-[11px] uppercase tracking-[0.12em] tabular-nums text-[var(--muted)] hover:text-[var(--ink)]">
                                  <span className="font-semibold text-[var(--accent)]">
                                    {agentName(entry.agent || node.agent)}
                                  </span>
                                  {entry.tokens ? <span>· {Math.round(entry.tokens / 1000)}k</span> : null}
                                  {entry.checkPassed === true && (
                                    <span className="text-[var(--ok)]">· ✓</span>
                                  )}
                                  {entry.checkPassed === false && (
                                    <span className="text-[var(--danger)]">· ✕</span>
                                  )}
                                  {diffLines > 0 && <span>· diff {diffLines}L</span>}
                                </summary>
                                {diffLines > 0 && entry.diff && (
                                  <div className="mt-2">
                                    <ExpandableFileDiffs
                                      nodeId={`${node.id}-${entry.id}`}
                                      files={[]}
                                      diff={entry.diff}
                                      autoExpandFirst={true}
                                    />
                                  </div>
                                )}
                              </details>
                              {!node.isCollapsedStack && (
                                <button
                                  type="button"
                                  data-testid={`fork-turn-btn-${entry.id}`}
                                  onClick={() => onForkFromTurn(node, entry)}
                                  title="Fork a new child branch from this turn"
                                  className="shrink-0 text-[11px] text-[var(--muted)] opacity-0 transition-opacity hover:text-[var(--accent)] group-hover/turn:opacity-100 cursor-pointer"
                                >
                                  ⑂ Fork
                                </button>
                              )}
                            </div>

                            {cleanBody && (
                              <MarkdownPreview
                                content={cleanBody}
                                onOpenFile={(filePath) =>
                                  onOpenArtifact({
                                    filePath,
                                    project: repoId,
                                    diffText: entry.diff,
                                  })
                                }
                              />
                            )}

                            {diffLines > 0 || entry.checkPassed !== undefined ? (
                              <TurnActivityTimeline
                                entry={entry}
                                files={node.files.map((f) => f.path)}
                                isRunning={
                                  node.status === 'running' &&
                                  entry.id === messages[messages.length - 1]?.id
                                }
                                onStop={onStopTurn ? () => onStopTurn(node.id) : undefined}
                                onPreviewFile={(filePath, diffText) =>
                                  onOpenArtifact({
                                    filePath,
                                    project: repoId,
                                    diffText: diffText || entry.diff || effectiveDiff,
                                  })
                                }
                              />
                            ) : null}

                            {proposed.length > 0 && (
                              <div
                                data-testid="graph-actions-card"
                                className="rounded-[9px] border border-[var(--accent)]/40 bg-[var(--bg-subtle)] p-3 text-[12.5px]"
                              >
                                <div className="mb-2 flex items-center justify-between gap-2">
                                  <span className="font-medium text-[var(--ink)]">
                                    {openActions.length > 0
                                      ? `Proposed graph changes (${openActions.length})`
                                      : 'Graph changes'}
                                  </span>
                                  {openActions.length > 0 && (
                                    <button
                                      type="button"
                                      data-testid="apply-graph-actions-btn"
                                      onClick={() => onApplyGraphActions(proposed)}
                                      className="rounded-[6px] bg-[var(--btn-primary)] px-2.5 py-1 text-[12.5px] font-medium text-[var(--btn-primary-ink)] hover:opacity-90 cursor-pointer"
                                    >
                                      Apply to graph
                                    </button>
                                  )}
                                </div>
                                <ul className="space-y-0.5 font-mono text-[11px] text-[var(--ink-secondary)]">
                                  {openActions.map((act, i) => (
                                    <li key={i}>· {summarizeGraphAction(act, visibleNodes)}</li>
                                  ))}
                                  {openActions.length === 0 && (
                                    <li>Nothing left to change: these chats are done or gone.</li>
                                  )}
                                </ul>
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })
                  ) : node.rawInput ? (
                    <div className="rounded-[10px] border border-[var(--border)] bg-[var(--bg-subtle)] p-3">
                      <div className="mb-1 font-mono text-[11px] uppercase tracking-wide text-[var(--muted)]">
                        Initial input
                      </div>
                      <pre className="whitespace-pre-wrap font-mono text-[12.5px] text-[var(--ink-secondary)]">
                        {node.rawInput}
                      </pre>
                    </div>
                  ) : (
                    <p className="text-[12.5px] text-[var(--muted)]">No messages yet.</p>
                  )}

                  {turnNote && (
                    <p role="status" data-testid="turn-note" className="text-[12.5px] text-[var(--danger)]">
                      {messages.at(-1)?.content === turnNote ? '' : `${turnNote.replace(/[.\s]+$/, '')}. `}
                      Your message is back in the box.
                    </p>
                  )}

                  {effectiveDiff && !node.logIsCopy && !hasPerMessageDiff && (
                    <div className="pt-2">
                      <ExpandableFileDiffs
                        nodeId={`${node.id}-chat-diff`}
                        files={node.files}
                        diff={effectiveDiff}
                        autoExpandFirst={true}
                      />
                    </div>
                  )}
                </>
              )}
            </div>
          </div>

          {/* Static 48px bottom fade overlay replacing maskImage */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 bottom-0 h-12"
            style={{
              background: 'linear-gradient(to bottom, transparent, var(--bg))',
            }}
          />
        </div>
      </div>

      {/* Single Unified Cosmic Right Pane on desktop >= 768px */}
      {viewportWidth >= 768 && (
        <CosmicChatInspectorRail
          node={node}
          repoId={repoId}
          repoLabel={repoLabel}
          messages={messages}
          effectiveDiff={effectiveDiff}
          health={cachedLog?.health ?? null}
          tokens={cachedLog?.tokens ?? null}
          made={cachedLog?.made}
          handoffBusy={assistBusy}
          onFreshChat={onFreshChat}
          checkpointSlot={checkpointSlot}
          parents={parents}
          childrenNodes={childrenNodes}
          siblings={siblings}
          onJumpToNode={onJumpToNode}
          getHoverProps={getHoverProps}
          onOpenFileInMap={onOpenFileInMap}
          onPreviewFile={handlePreviewFile}
          onAttachToReply={onAttachToReply}
          onRevealFile={onRevealFile}
          onResolveConflict={onResolveConflict}
          onOpenFilesMap={onOpenFilesMap}
          onForkSubchat={handleForkLatest}
          widthPx={railWidthPx}
          rightInsetPx={stage.rightInset}
        />
      )}
    </aside>
  );
});
