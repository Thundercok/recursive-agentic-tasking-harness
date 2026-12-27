import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  computeYakShaveBreadcrumb,
  getRepoTone,
  type ChatNode,
  type ChatRelationEdge,
  type FoldBackRecord,
  type SpawnChatSpec,
} from '../engine/chatRelationGraph';
import { SAMPLE_CHAT_TURNS } from '../engine/chatRelationSample';
import type { WorkspaceConversation } from '../engine/workspaceStore';
import { DiffPreview } from './DiffPreview';
import { MarkdownPreview } from './MarkdownPreview';

export interface VibeLiveChatPaneProps {
  chat: ChatNode;
  anchor: ChatNode;
  allNodes: readonly ChatNode[];
  edges: readonly ChatRelationEdge[];
  foldBacks: readonly FoldBackRecord[];
  acknowledgedHandoffIds: ReadonlySet<string>;
  conversation?: WorkspaceConversation;
  spawnTriggerNonce?: number;
  onSelectChat: (chatId: string) => void;
  onSpawnChild: (parentChat: ChatNode, spec: SpawnChatSpec) => void;
  onFoldBack: (sourceChat: ChatNode, targetAnchor: ChatNode, note: string) => void;
  onGraduate: (chat: ChatNode) => void;
  onTogglePark: (chat: ChatNode) => void;
  onInjectHandoffNote: (targetChat: ChatNode, handoffNote: string, edgeId: string) => void;
  onAnswerNeedsYou: (chat: ChatNode, answer: string) => void;
  onOpenFullThread: (chat: ChatNode) => void;
  renderInlineChatComposer: (
    chat: ChatNode,
    conversation: WorkspaceConversation | undefined
  ) => ReactNode;
}

export function VibeLiveChatPane({
  chat,
  anchor,
  allNodes,
  edges,
  foldBacks,
  acknowledgedHandoffIds,
  conversation,
  spawnTriggerNonce = 0,
  onSelectChat,
  onSpawnChild,
  onFoldBack,
  onGraduate,
  onTogglePark,
  onInjectHandoffNote,
  onAnswerNeedsYou,
  onOpenFullThread,
  renderInlineChatComposer,
}: VibeLiveChatPaneProps) {
  const isSideChat = chat.id !== anchor.id && chat.role !== 'anchor';
  const isParked = chat.quarantined || chat.driftBand === 'margin';
  const isSpinoffCandidate = isSideChat && !isParked && chat.driftScore >= 65 && chat.role !== 'tangent';
  const tone = getRepoTone(chat.repoId);

  const nodeById = useMemo(
    () => new Map(allNodes.map((n) => [n.id, n])),
    [allNodes]
  );

  const breadcrumb = useMemo(
    () => computeYakShaveBreadcrumb(chat.id, nodeById),
    [chat.id, nodeById]
  );

  const defaultMergeNote = useMemo(() => {
    const files =
      chat.touchedFiles.length > 0
        ? ` (${chat.touchedFiles.slice(0, 2).join(', ')})`
        : '';
    return `Merged from "${chat.title}"${files}: ${chat.summary}`;
  }, [chat]);

  const [showBranchForm, setShowBranchForm] = useState(false);
  const [branchTitle, setBranchTitle] = useState('');
  const [branchRepo, setBranchRepo] = useState(chat.repoId);
  const [showMergeForm, setShowMergeForm] = useState(false);
  const [mergeNote, setMergeNote] = useState(defaultMergeNote);
  const [showDiff, setShowDiff] = useState(false);
  const [answerDraft, setAnswerDraft] = useState('');

  useEffect(() => {
    setShowBranchForm(false);
    setShowMergeForm(false);
    setShowDiff(false);
    setBranchRepo(chat.repoId);
    setMergeNote(defaultMergeNote);
    setAnswerDraft('');
  }, [chat.id, chat.repoId, defaultMergeNote]);

  // Allow clicking "+ Branch" on the tree to immediately focus the inline branch input here
  useEffect(() => {
    if (spawnTriggerNonce > 0) {
      setShowBranchForm(true);
      setShowMergeForm(false);
    }
  }, [spawnTriggerNonce]);

  const activeHandoff = useMemo(() => {
    return edges.find(
      (e) =>
        e.kind === 'file_handoff_24h' &&
        e.toId === chat.id &&
        Boolean(e.handoffNote) &&
        !acknowledgedHandoffIds.has(e.id)
    );
  }, [edges, chat.id, acknowledgedHandoffIds]);

  const receivedMerges = useMemo(
    () => foldBacks.filter((f) => f.toChatId === chat.id),
    [foldBacks, chat.id]
  );

  const sampleTurns = SAMPLE_CHAT_TURNS[chat.id] ?? [];

  const handleBranchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const title = branchTitle.trim();
    if (!title) return;
    onSpawnChild(chat, {
      title,
      repoId: branchRepo.trim() || chat.repoId,
      role: 'helper',
    });
    setBranchTitle('');
    setShowBranchForm(false);
  };

  return (
    <section
      aria-label="Active chat conversation"
      className="flex h-full min-h-0 flex-col bg-[var(--bg)]"
    >
      {/* Focused Thread Header with Lineage Breadcrumb & 3 Simple Actions */}
      <div className="shrink-0 border-b border-[var(--border)] px-5 py-3">
        {/* Clickable lineage path from Chat 0 */}
        <div className="flex flex-wrap items-center gap-1.5 text-[11.5px] text-[var(--muted)]">
          <span className="inline-flex items-center gap-1.5 font-mono text-[var(--ink-secondary)]">
            <span
              className="h-2 w-2 shrink-0 rounded-[2px]"
              style={{ backgroundColor: tone.border }}
              aria-hidden="true"
            />
            <span>{chat.repoId}</span>
          </span>
          {breadcrumb.length > 1 ? (
            breadcrumb.slice(0, -1).map((step) => (
              <span key={step.id} className="inline-flex items-center gap-1">
                <span aria-hidden="true">→</span>
                <button
                  type="button"
                  onClick={() => onSelectChat(step.id)}
                  className="max-w-[150px] truncate hover:text-[var(--ink)] hover:underline cursor-pointer"
                >
                  {step.title}
                </button>
              </span>
            ))
          ) : (
            <>
              <span aria-hidden="true">·</span>
              <span>Main chat</span>
            </>
          )}
        </div>

        {/* Title */}
        <h2 className="mt-1 font-editorial text-[18px] font-medium leading-snug text-[var(--ink)]">
          {chat.title}
        </h2>

        {/* Clean Action Strip: Only the 3 essential branch actions (+ Diff when available) */}
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-xs">
          {isSideChat ? (
            <>
              <button
                type="button"
                onClick={() => {
                  setShowMergeForm((v) => !v);
                  setShowBranchForm(false);
                }}
                className="rounded-md bg-[var(--btn-primary)] px-3 py-1 font-medium text-[var(--btn-primary-ink)] hover:opacity-90 whitespace-nowrap shrink-0 cursor-pointer"
              >
                Merge back
              </button>
              <button
                type="button"
                onClick={() => onGraduate(chat)}
                className={`rounded-md border px-2.5 py-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  isSpinoffCandidate
                    ? 'border-[var(--accent)] bg-[var(--accent-subtle)] font-medium text-[var(--accent)]'
                    : 'border-[var(--border)] text-[var(--ink-secondary)] hover:border-[var(--ink-secondary)] hover:text-[var(--ink)]'
                }`}
              >
                Split project
              </button>
              <button
                type="button"
                onClick={() => onTogglePark(chat)}
                className="rounded-md px-2.5 py-1 text-[var(--muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] whitespace-nowrap shrink-0 cursor-pointer"
              >
                {isParked ? 'Restore' : 'Park'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowBranchForm((v) => !v);
                  setShowMergeForm(false);
                }}
                className="rounded-md px-2 py-1 text-[var(--muted)] hover:text-[var(--ink)] whitespace-nowrap shrink-0 cursor-pointer"
              >
                + Branch
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => setShowBranchForm((v) => !v)}
              className="rounded-md border border-[var(--border)] px-3 py-1 font-medium text-[var(--ink)] hover:bg-[var(--bg-hover)] whitespace-nowrap shrink-0 cursor-pointer"
            >
              + Branch side chat
            </button>
          )}

          {chat.diffPreview && (
            <button
              type="button"
              onClick={() => setShowDiff((v) => !v)}
              className={`ml-auto rounded-md border px-2.5 py-1 whitespace-nowrap shrink-0 cursor-pointer ${
                showDiff
                  ? 'border-[var(--ink)] bg-[var(--bg-subtle)] font-medium text-[var(--ink)]'
                  : 'border-[var(--border)] text-[var(--ink-secondary)] hover:text-[var(--ink)]'
              }`}
            >
              {showDiff ? 'Hide diff' : 'Diff'}
            </button>
          )}
        </div>

        {/* Inline 1-Step Branch Off Form */}
        {showBranchForm && (
          <form
            onSubmit={handleBranchSubmit}
            className="mt-3 space-y-2 rounded-lg border border-[var(--border)] bg-[var(--bg-subtle)] p-2.5 text-xs"
          >
            <div className="flex gap-2">
              <input
                type="text"
                autoFocus
                aria-label="Goal for new branched chat"
                value={branchTitle}
                onChange={(e) => setBranchTitle(e.target.value)}
                placeholder="What should this side branch solve?"
                className="min-w-0 flex-1 rounded-md border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-[13px] text-[var(--ink)] outline-none focus:border-[var(--accent)]"
              />
              <input
                type="text"
                aria-label="Repo for new branched chat"
                value={branchRepo}
                onChange={(e) => setBranchRepo(e.target.value)}
                placeholder="repo"
                className="w-28 shrink-0 rounded-md border border-[var(--border)] bg-[var(--bg)] px-2 py-1.5 font-mono text-xs text-[var(--ink)] outline-none focus:border-[var(--accent)]"
              />
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowBranchForm(false)}
                className="px-2 py-1 text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={!branchTitle.trim()}
                className="rounded-md bg-[var(--btn-primary)] px-3 py-1 font-medium text-[var(--btn-primary-ink)] disabled:opacity-40 cursor-pointer"
              >
                Branch &amp; chat
              </button>
            </div>
          </form>
        )}

        {/* Inline 1-Step Merge Back Form */}
        {showMergeForm && isSideChat && (
          <div className="mt-3 rounded-lg border border-[var(--border)] bg-[var(--bg-subtle)] p-2.5 text-xs">
            <div className="mb-1.5 text-[var(--muted)]">
              Send takeaway back into{' '}
              <span className="font-medium text-[var(--ink)]">{anchor.title}</span>
            </div>
            <textarea
              aria-label="Summary to merge back into main chat"
              rows={2}
              value={mergeNote}
              onChange={(e) => setMergeNote(e.target.value)}
              className="w-full rounded-md border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-[13px] text-[var(--ink)] outline-none focus:border-[var(--accent)]"
            />
            <div className="mt-2 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowMergeForm(false)}
                className="px-2 py-1 text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  if (!mergeNote.trim()) return;
                  onFoldBack(chat, anchor, mergeNote.trim());
                  setShowMergeForm(false);
                }}
                className="rounded-md bg-[var(--btn-primary)] px-3 py-1 font-medium text-[var(--btn-primary-ink)] cursor-pointer"
              >
                Merge into main
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Scrollable Live Conversation Stream */}
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 space-y-4">
        {/* Waiting on You Callout */}
        {chat.needsYouQuestion && (
          <div className="rounded-lg border border-[var(--warning)]/45 bg-[var(--bg-subtle)] p-3.5 text-xs">
            <div className="font-medium text-[var(--warning)]">Waiting on you</div>
            <p className="mt-1 text-[13.5px] leading-snug text-[var(--ink)]">
              {chat.needsYouQuestion}
            </p>
            {chat.quickReplies && chat.quickReplies.length > 0 && (
              <div className="mt-2.5 flex flex-wrap gap-1.5">
                {chat.quickReplies.map((reply) => (
                  <button
                    key={reply}
                    type="button"
                    onClick={() => onAnswerNeedsYou(chat, reply)}
                    className="rounded-md border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 font-medium text-[var(--ink)] hover:border-[var(--ink)] whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {reply}
                  </button>
                ))}
              </div>
            )}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!answerDraft.trim()) return;
                onAnswerNeedsYou(chat, answerDraft.trim());
                setAnswerDraft('');
              }}
              className="mt-2.5 flex gap-1.5"
            >
              <input
                type="text"
                aria-label="Reply to waiting question"
                value={answerDraft}
                onChange={(e) => setAnswerDraft(e.target.value)}
                placeholder="Type your reply…"
                className="min-w-0 flex-1 rounded-md border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-xs text-[var(--ink)] outline-none focus:border-[var(--accent)]"
              />
              <button
                type="submit"
                className="rounded-md bg-[var(--btn-primary)] px-3 py-1 font-medium text-[var(--btn-primary-ink)] whitespace-nowrap shrink-0 cursor-pointer"
              >
                Send
              </button>
            </form>
          </div>
        )}

        {/* Code Diff Preview (toggled on demand) */}
        {showDiff && chat.diffPreview && (
          <div className="rounded-lg border border-[var(--border)] bg-[var(--bg-subtle)] p-3 text-xs">
            <DiffPreview diff={chat.diffPreview} />
          </div>
        )}

        {/* Live Messages (or Realistic Sample Turns so the thread is immediately alive) */}
        {conversation && conversation.messages.length > 0 ? (
          <div className="space-y-4">
            {conversation.messages.map((msg) => {
              const isUser = msg.role === 'user';
              const msgDiff = msg.coreRun?.winner?.diff || msg.execution?.diff;
              return (
                <div
                  key={msg.id}
                  className={
                    isUser
                      ? 'ml-auto max-w-[88%] rounded-xl bg-[var(--bg-subtle)] px-3.5 py-2.5 text-[13.5px] text-[var(--ink)]'
                      : 'space-y-1.5 text-[14px] leading-relaxed text-[var(--ink)]'
                  }
                >
                  {!isUser && (
                    <div className="text-[11px] font-mono text-[var(--muted)]">
                      {msg.execution?.agent || chat.agent}
                    </div>
                  )}
                  <MarkdownPreview content={msg.content} />
                  {msgDiff && (
                    <details className="mt-2 rounded-md border border-[var(--border)] bg-[var(--bg-subtle)] px-3 py-2 text-xs">
                      <summary className="cursor-pointer font-mono text-[var(--ink-secondary)]">
                        View diff
                      </summary>
                      <div className="mt-2">
                        <DiffPreview diff={msgDiff} />
                      </div>
                    </details>
                  )}
                </div>
              );
            })}
          </div>
        ) : sampleTurns.length > 0 ? (
          <div className="space-y-4">
            {sampleTurns.map((turn) => (
              <div
                key={turn.id}
                className={
                  turn.role === 'user'
                    ? 'ml-auto max-w-[88%] rounded-xl bg-[var(--bg-subtle)] px-3.5 py-2.5 text-[13.5px] text-[var(--ink)]'
                    : 'space-y-1.5 text-[14px] leading-relaxed text-[var(--ink)]'
                }
              >
                {turn.role === 'assistant' && (
                  <div className="text-[11px] font-mono text-[var(--muted)]">
                    {turn.agent || chat.agent}
                  </div>
                )}
                <MarkdownPreview content={turn.content} />
              </div>
            ))}
          </div>
        ) : (
          <p className="text-[14px] leading-relaxed text-[var(--ink-secondary)]">
            {chat.summary}
          </p>
        )}

        {/* Merged-back results received by Chat 0 */}
        {receivedMerges.length > 0 && (
          <div className="border-t border-[var(--border)] pt-3.5 space-y-2">
            <div className="text-[11.5px] font-medium text-[var(--accent)]">
              ↩ Merged back from side branches
            </div>
            {receivedMerges.map((fb) => (
              <div
                key={fb.id}
                className="rounded-lg border border-[var(--border)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
              >
                <div className="font-medium text-[var(--ink)]">
                  {nodeById.get(fb.fromChatId)?.title ?? 'Side branch'}
                </div>
                <p className="mt-0.5 text-[var(--ink-secondary)]">{fb.note}</p>
              </div>
            ))}
          </div>
        )}

        {/* Quiet touched files footer */}
        {chat.touchedFiles.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)]/70 pt-3 text-[11px] font-mono text-[var(--muted)]">
            <span className="truncate">
              Files: {chat.touchedFiles.slice(0, 3).join(' · ')}
            </span>
            {chat.conversationId && (
              <button
                type="button"
                onClick={() => onOpenFullThread(chat)}
                className="font-sans text-[var(--accent)] hover:underline whitespace-nowrap shrink-0 cursor-pointer"
              >
                Full log ↗
              </button>
            )}
          </div>
        )}
      </div>

      {/* Bottom Live Prompt Composer + Optional 1-Line 24h Shared-File Context Whisper */}
      <div className="shrink-0 border-t border-[var(--border)] px-5 py-3">
        <div className="space-y-2">
          {activeHandoff && activeHandoff.handoffNote && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-[var(--bg-subtle)] px-3 py-1.5 text-xs text-[var(--ink-secondary)]">
              <span className="min-w-0 truncate">
                Recent chat edited{' '}
                <span className="font-mono text-[var(--ink)]">
                  {(activeHandoff.sharedFiles ?? []).slice(0, 2).join(', ')}
                </span>
              </span>
              <button
                type="button"
                onClick={() =>
                  onInjectHandoffNote(chat, activeHandoff.handoffNote!, activeHandoff.id)
                }
                className="font-medium text-[var(--accent)] hover:underline whitespace-nowrap shrink-0 cursor-pointer"
              >
                Share context
              </button>
            </div>
          )}

          {renderInlineChatComposer(chat, conversation)}
        </div>
      </div>
    </section>
  );
}
