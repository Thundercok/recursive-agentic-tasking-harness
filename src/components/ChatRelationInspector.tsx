import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  CHAT_EDGE_LABELS,
  CHAT_ROLE_LABELS,
  DRIFT_BAND_META,
  computeYakShaveBreadcrumb,
  formatMinutesAgoShort,
  getRepoTone,
  type ChatNode,
  type ChatRelationEdge,
  type ChatRole,
  type FoldBackRecord,
  type SoftSuggestion,
  type SpawnChatSpec,
} from '../engine/chatRelationGraph';
import type { WorkspaceConversation } from '../engine/workspaceStore';
import { DiffPreview } from './DiffPreview';
import { MarkdownPreview } from './MarkdownPreview';

export type ChatInspectorTab = 'context' | 'chat' | 'diff';

export interface ChatRelationInspectorProps {
  chat: ChatNode;
  allNodes: readonly ChatNode[];
  edges: readonly ChatRelationEdge[];
  suggestions: readonly SoftSuggestion[];
  foldBacks: readonly FoldBackRecord[];
  conversation?: WorkspaceConversation;
  activeTab: ChatInspectorTab;
  onChangeTab: (tab: ChatInspectorTab) => void;
  onSelectChat: (chatId: string) => void;
  onClose: () => void;
  onOpenFullChat: (chat: ChatNode) => void;
  onFoldBack: (sourceChat: ChatNode, targetAnchor: ChatNode, note: string) => void;
  onSpawnChild: (parentChat: ChatNode, spec: SpawnChatSpec) => void;
  onGraduate: (chat: ChatNode) => void;
  onToggleQuarantine: (chat: ChatNode) => void;
  onChangeRole: (chatId: string, role: ChatRole) => void;
  onRemoveEdge: (edgeId: string) => void;
  onAcceptSuggestion: (suggestion: SoftSuggestion) => void;
  onDismissSuggestion: (suggestionId: string) => void;
  onInjectHandoffNote: (targetChat: ChatNode, handoffNote: string, edgeId: string) => void;
  onAnswerNeedsYou: (chat: ChatNode, answer: string) => void;
  renderInlineChatComposer?: (
    chat: ChatNode,
    conversation: WorkspaceConversation | undefined
  ) => ReactNode;
}

export function ChatRelationInspector({
  chat,
  allNodes,
  edges,
  suggestions,
  foldBacks,
  conversation,
  activeTab,
  onChangeTab,
  onSelectChat,
  onClose,
  onOpenFullChat,
  onFoldBack,
  onSpawnChild,
  onGraduate,
  onToggleQuarantine,
  onChangeRole,
  onRemoveEdge,
  onAcceptSuggestion,
  onDismissSuggestion,
  onInjectHandoffNote,
  onAnswerNeedsYou,
  renderInlineChatComposer,
}: ChatRelationInspectorProps) {
  const nodeById = useMemo(
    () => new Map(allNodes.map((n) => [n.id, n])),
    [allNodes]
  );

  const breadcrumb = useMemo(
    () => computeYakShaveBreadcrumb(chat.id, nodeById),
    [chat.id, nodeById]
  );

  const anchor = nodeById.get(chat.anchorId) ?? chat;
  const repoTone = getRepoTone(chat.repoId);

  const relatedEdges = useMemo(
    () => edges.filter((e) => e.fromId === chat.id || e.toId === chat.id),
    [edges, chat.id]
  );

  const handoffEdges = useMemo(
    () => relatedEdges.filter((e) => e.kind === 'file_handoff_24h'),
    [relatedEdges]
  );

  const relevantSuggestions = useMemo(
    () =>
      suggestions.filter(
        (s) => s.sourceChatId === chat.id || s.targetChatId === chat.id
      ),
    [suggestions, chat.id]
  );

  const relatedFoldBacks = useMemo(
    () =>
      foldBacks.filter(
        (f) => f.fromChatId === chat.id || f.toChatId === chat.id
      ),
    [foldBacks, chat.id]
  );

  const defaultFoldNote = useMemo(() => {
    const files =
      chat.touchedFiles.length > 0
        ? ` Files: ${chat.touchedFiles.slice(0, 3).join(', ')}.`
        : '';
    return `Findings from "${chat.title}" (${chat.repoId}, check: ${chat.checkVerdict}): ${chat.summary}${files}`;
  }, [chat]);

  const [foldDraft, setFoldDraft] = useState(defaultFoldNote);
  const [showFoldForm, setShowFoldForm] = useState(false);
  const [showSpawnForm, setShowSpawnForm] = useState(false);
  const [spawnTitle, setSpawnTitle] = useState('');
  const [spawnRepo, setSpawnRepo] = useState(chat.repoId);
  const [spawnRole, setSpawnRole] = useState<SpawnChatSpec['role']>('helper');
  const [answerDraft, setAnswerDraft] = useState('');

  useEffect(() => {
    setFoldDraft(defaultFoldNote);
    setSpawnRepo(chat.repoId);
    setShowFoldForm(false);
    setShowSpawnForm(false);
    setAnswerDraft('');
  }, [chat.id, chat.repoId, defaultFoldNote]);

  return (
    <aside
      aria-label="Chat relationship inspector"
      className="flex h-full w-full flex-col border-l border-[var(--border)] bg-[var(--bg)] md:w-[410px] shrink-0"
    >
      {/* Header */}
      <div className="border-b border-[var(--border)] px-4 py-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-mono tabular-nums text-[var(--muted)]">
              <span style={{ color: repoTone.ink }}>{chat.repoId}</span>
              <span aria-hidden="true">·</span>
              <span>{CHAT_ROLE_LABELS[chat.role]}</span>
              {chat.role !== 'anchor' && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className={chat.driftScore >= 65 ? 'text-[var(--accent)] font-medium' : ''}>
                    {chat.driftScore}% drift
                  </span>
                </>
              )}
            </div>
            <h2 className="mt-1 font-editorial text-lg font-medium leading-snug text-[var(--ink)]">
              {chat.title}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close inspector"
            className="rounded px-2 py-1 text-xs text-[var(--muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] whitespace-nowrap shrink-0"
          >
            Close
          </button>
        </div>

        {/* Yak-shave breadcrumb from Chat 0 */}
        {breadcrumb.length > 1 && (
          <nav
            aria-label="Yak-shave path from Chat 0"
            className="mt-2 flex flex-wrap items-center gap-1 text-[11px] text-[var(--muted)]"
          >
            <span>Path:</span>
            {breadcrumb.map((step, idx) => (
              <span key={step.id} className="inline-flex items-center gap-1">
                {idx > 0 && <span aria-hidden="true">→</span>}
                <button
                  type="button"
                  onClick={() => onSelectChat(step.id)}
                  className={`max-w-[140px] truncate hover:text-[var(--ink)] ${
                    step.id === chat.id ? 'font-medium text-[var(--ink)]' : 'underline-offset-2 hover:underline'
                  }`}
                >
                  {idx === 0 ? `Chat 0: ${step.title}` : step.title}
                </button>
              </span>
            ))}
            {chat.yakShaveDepth >= 2 && (
              <span className="ml-1 font-mono text-[var(--warning)]">
                (depth {chat.yakShaveDepth})
              </span>
            )}
          </nav>
        )}

        {/* Segmented inspector tabs */}
        <div className="mt-3 flex items-center gap-1 border-t border-[var(--border)] pt-2.5 text-xs">
          {(
            [
              ['context', 'Context & Actions'],
              ['chat', `Chat (${conversation?.messages.length ?? chat.messageCount})`],
              ['diff', `Diff & 24h (${handoffEdges.length})`],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => onChangeTab(id)}
              className={`rounded px-2.5 py-1 transition-colors whitespace-nowrap shrink-0 ${
                activeTab === id
                  ? 'bg-[var(--bg-subtle)] font-medium text-[var(--ink)]'
                  : 'text-[var(--muted)] hover:text-[var(--ink)]'
              }`}
            >
              {label}
            </button>
          ))}
          <button
            type="button"
            onClick={() => onOpenFullChat(chat)}
            className="ml-auto text-[11.5px] text-[var(--accent)] hover:underline whitespace-nowrap shrink-0"
          >
            Full thread ↗
          </button>
        </div>
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 overflow-y-auto px-4 py-3.5 text-xs">
        {activeTab === 'context' && (
          <div className="space-y-5">
            {/* Waiting on you inline decision */}
            {chat.needsYouQuestion && (
              <section className="rounded-md border border-[var(--warning)]/40 bg-[var(--bg-subtle)] p-3">
                <div className="text-[11px] font-medium text-[var(--warning)]">
                  Waiting for your call
                </div>
                <p className="mt-1 text-[13px] leading-snug text-[var(--ink)]">
                  {chat.needsYouQuestion}
                </p>
                {chat.quickReplies && chat.quickReplies.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {chat.quickReplies.map((reply) => (
                      <button
                        key={reply}
                        type="button"
                        onClick={() => onAnswerNeedsYou(chat, reply)}
                        className="rounded border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[11.5px] text-[var(--ink)] hover:border-[var(--ink)] whitespace-nowrap shrink-0"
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
                  className="mt-2 flex gap-1.5"
                >
                  <input
                    type="text"
                    aria-label="Reply to this chat question"
                    value={answerDraft}
                    onChange={(e) => setAnswerDraft(e.target.value)}
                    placeholder="Type custom answer..."
                    className="min-w-0 flex-1 rounded border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-xs text-[var(--ink)]"
                  />
                  <button
                    type="submit"
                    className="rounded bg-[var(--btn-primary)] px-3 py-1 text-xs font-medium text-[var(--btn-primary-ink)] whitespace-nowrap shrink-0"
                  >
                    Send
                  </button>
                </form>
              </section>
            )}

            {/* Primary Behavioral Actions */}
            <section>
              <div className="mb-2 text-[11px] font-medium text-[var(--muted)]">
                Behavioral actions
              </div>
              <div className="flex flex-wrap gap-2">
                {chat.role !== 'anchor' && (
                  <button
                    type="button"
                    onClick={() => {
                      setShowFoldForm((v) => !v);
                      setShowSpawnForm(false);
                    }}
                    className="rounded border border-[var(--ink)] bg-[var(--btn-primary)] px-3 py-1.5 text-xs font-medium text-[var(--btn-primary-ink)] hover:opacity-90 whitespace-nowrap shrink-0"
                  >
                    Fold back to Chat 0
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => {
                    setShowSpawnForm((v) => !v);
                    setShowFoldForm(false);
                  }}
                  className="rounded border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-xs text-[var(--ink)] hover:border-[var(--ink)] whitespace-nowrap shrink-0"
                >
                  Spawn child chat
                </button>

                {chat.role !== 'anchor' && (
                  <button
                    type="button"
                    onClick={() => onGraduate(chat)}
                    className="rounded border border-[var(--accent)]/60 bg-[var(--accent-subtle)] px-3 py-1.5 text-xs font-medium text-[var(--accent)] hover:border-[var(--accent)] whitespace-nowrap shrink-0"
                  >
                    Graduate to own project
                  </button>
                )}

                {chat.role !== 'anchor' && (
                  <button
                    type="button"
                    onClick={() => onToggleQuarantine(chat)}
                    className="rounded border border-[var(--border)] px-3 py-1.5 text-xs text-[var(--muted)] hover:text-[var(--ink)] whitespace-nowrap shrink-0"
                  >
                    {chat.quarantined ? 'Restore from margin' : 'Park to quiet margin'}
                  </button>
                )}
              </div>

              {/* Fold-back editable synthesis composer */}
              {showFoldForm && chat.role !== 'anchor' && (
                <div className="mt-3 rounded border border-[var(--border)] bg-[var(--bg-subtle)] p-3">
                  <div className="mb-1.5 text-[11px] text-[var(--muted)]">
                    Send synthesis into <strong className="text-[var(--ink)]">Chat 0: {anchor.title}</strong>
                  </div>
                  <textarea
                    aria-label="Synthesis note to fold back into Chat 0"
                    rows={3}
                    value={foldDraft}
                    onChange={(e) => setFoldDraft(e.target.value)}
                    className="w-full rounded border border-[var(--border)] bg-[var(--bg)] p-2 text-xs text-[var(--ink)]"
                  />
                  <div className="mt-2 flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setShowFoldForm(false)}
                      className="px-2 py-1 text-xs text-[var(--muted)] hover:text-[var(--ink)] whitespace-nowrap shrink-0"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (!foldDraft.trim()) return;
                        onFoldBack(chat, anchor, foldDraft.trim());
                        setShowFoldForm(false);
                      }}
                      className="rounded bg-[var(--btn-primary)] px-3 py-1 text-xs font-medium text-[var(--btn-primary-ink)] whitespace-nowrap shrink-0"
                    >
                      Send &amp; link fold-back
                    </button>
                  </div>
                </div>
              )}

              {/* Spawn linked child chat form */}
              {showSpawnForm && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!spawnTitle.trim()) return;
                    onSpawnChild(chat, {
                      title: spawnTitle.trim(),
                      repoId: spawnRepo.trim() || chat.repoId,
                      role: spawnRole,
                    });
                    setSpawnTitle('');
                    setShowSpawnForm(false);
                  }}
                  className="mt-3 space-y-2 rounded border border-[var(--border)] bg-[var(--bg-subtle)] p-3"
                >
                  <div className="text-[11px] text-[var(--muted)]">
                    Spawn new conversation linked to <strong className="text-[var(--ink)]">{chat.title}</strong>
                  </div>
                  <input
                    type="text"
                    aria-label="New child chat goal or title"
                    value={spawnTitle}
                    onChange={(e) => setSpawnTitle(e.target.value)}
                    placeholder="What should this chat solve?"
                    className="w-full rounded border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-xs text-[var(--ink)]"
                  />
                  <div className="grid grid-cols-2 gap-2">
                    <select
                      aria-label="Behavioral role for spawned chat"
                      value={spawnRole}
                      onChange={(e) =>
                        setSpawnRole(e.target.value as SpawnChatSpec['role'])
                      }
                      className="rounded border border-[var(--border)] bg-[var(--bg)] px-2 py-1.5 text-xs text-[var(--ink)]"
                    >
                      <option value="helper">Helper (serves this chat)</option>
                      <option value="continuation">Context-cap handoff</option>
                      <option value="retry">Fresh retry (supersedes)</option>
                      <option value="competitor">A/B parallel approach</option>
                    </select>
                    <input
                      type="text"
                      aria-label="Repository name for spawned chat"
                      value={spawnRepo}
                      onChange={(e) => setSpawnRepo(e.target.value)}
                      placeholder="Repo name"
                      className="rounded border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 font-mono text-xs text-[var(--ink)]"
                    />
                  </div>
                  <div className="flex justify-end gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setShowSpawnForm(false)}
                      className="px-2 py-1 text-xs text-[var(--muted)] hover:text-[var(--ink)] whitespace-nowrap shrink-0"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      className="rounded bg-[var(--btn-primary)] px-3 py-1 text-xs font-medium text-[var(--btn-primary-ink)] whitespace-nowrap shrink-0"
                    >
                      Spawn &amp; open
                    </button>
                  </div>
                </form>
              )}
            </section>

            {/* Drift & Role Calibration */}
            <section className="border-t border-[var(--border)] pt-4">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-[var(--muted)]">
                  Drift &amp; role relative to Chat 0
                </span>
                <select
                  aria-label="Change behavioral role of this chat"
                  value={chat.role}
                  onChange={(e) => onChangeRole(chat.id, e.target.value as ChatRole)}
                  className="rounded border border-[var(--border)] bg-[var(--bg-subtle)] px-2 py-0.5 text-[11.5px] text-[var(--ink)]"
                >
                  {(Object.keys(CHAT_ROLE_LABELS) as ChatRole[]).map((r) => (
                    <option key={r} value={r}>
                      {CHAT_ROLE_LABELS[r]}
                    </option>
                  ))}
                </select>
              </div>

              <div className="mt-2 flex items-baseline justify-between text-xs">
                <span className="font-medium text-[var(--ink)]">
                  {DRIFT_BAND_META[chat.driftBand].label}
                </span>
                <span className="font-mono tabular-nums text-[var(--ink)]">
                  {chat.driftScore}%
                </span>
              </div>
              <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-hover)]">
                <div
                  className="h-full rounded-full"
                  style={{
                    width: `${Math.max(4, chat.driftScore)}%`,
                    backgroundColor:
                      chat.driftScore >= 65
                        ? 'var(--accent)'
                        : chat.driftScore >= 31
                          ? 'var(--warning)'
                          : 'var(--ink-secondary)',
                  }}
                />
              </div>
              <ul className="mt-2 space-y-1 text-[11.5px] text-[var(--ink-secondary)]">
                {chat.driftSignals.map((sig) => (
                  <li key={sig}>· {sig}</li>
                ))}
              </ul>
            </section>

            {/* Relevant Soft Suggestions */}
            {relevantSuggestions.length > 0 && (
              <section className="border-t border-[var(--border)] pt-4">
                <div className="mb-2 text-[11px] font-medium text-[var(--muted)]">
                  Inferred suggestions
                </div>
                <div className="space-y-2">
                  {relevantSuggestions.map((sug) => (
                    <div
                      key={sug.id}
                      className="rounded border border-[var(--border)] bg-[var(--bg-subtle)] p-2.5"
                    >
                      <p className="text-xs text-[var(--ink)]">{sug.reason}</p>
                      <div className="mt-2 flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => onAcceptSuggestion(sug)}
                          className="rounded bg-[var(--btn-primary)] px-2.5 py-1 text-[11px] font-medium text-[var(--btn-primary-ink)] whitespace-nowrap shrink-0"
                        >
                          Accept
                        </button>
                        <button
                          type="button"
                          onClick={() => onDismissSuggestion(sug.id)}
                          className="px-2 py-1 text-[11px] text-[var(--muted)] hover:text-[var(--ink)] whitespace-nowrap shrink-0"
                        >
                          Dismiss
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* Connected Chat Relationships */}
            <section className="border-t border-[var(--border)] pt-4">
              <div className="mb-2 text-[11px] font-medium text-[var(--muted)]">
                Connected chats ({relatedEdges.length})
              </div>
              {relatedEdges.length === 0 ? (
                <p className="text-[var(--muted)]">
                  No links yet. Drag from the port on the card to connect it to another chat.
                </p>
              ) : (
                <div className="divide-y divide-[var(--border)]">
                  {relatedEdges.map((edge) => {
                    const otherId = edge.fromId === chat.id ? edge.toId : edge.fromId;
                    const other = nodeById.get(otherId);
                    const dir = edge.fromId === chat.id ? '→' : '←';
                    return (
                      <div
                        key={edge.id}
                        className="flex items-center justify-between gap-2 py-2"
                      >
                        <button
                          type="button"
                          onClick={() => onSelectChat(otherId)}
                          className="min-w-0 flex-1 text-left hover:text-[var(--accent)]"
                        >
                          <div className="text-[11px] font-mono text-[var(--muted)]">
                            {CHAT_EDGE_LABELS[edge.kind]} {!edge.confirmed ? '(suggested)' : ''} {dir}
                          </div>
                          <div className="truncate text-xs font-medium text-[var(--ink)]">
                            {other?.title ?? otherId}
                          </div>
                        </button>
                        <button
                          type="button"
                          onClick={() => onRemoveEdge(edge.id)}
                          className="text-[11px] text-[var(--muted)] hover:text-[var(--danger)] whitespace-nowrap shrink-0"
                        >
                          Cut
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            {/* Fold-back log */}
            {relatedFoldBacks.length > 0 && (
              <section className="border-t border-[var(--border)] pt-4">
                <div className="mb-2 text-[11px] font-medium text-[var(--muted)]">
                  Fold-back history
                </div>
                <div className="space-y-2">
                  {relatedFoldBacks.map((fb) => (
                    <div key={fb.id} className="text-[11.5px] text-[var(--ink-secondary)]">
                      <span className="font-medium text-[var(--ink)]">
                        {nodeById.get(fb.fromChatId)?.title ?? fb.fromChatId}
                      </span>{' '}
                      →{' '}
                      <span className="font-medium text-[var(--ink)]">
                        {nodeById.get(fb.toChatId)?.title ?? fb.toChatId}
                      </span>
                      <p className="mt-0.5 text-[var(--muted)]">{fb.note}</p>
                    </div>
                  ))}
                </div>
              </section>
            )}
          </div>
        )}

        {activeTab === 'chat' && (
          <div className="flex h-full flex-col">
            <div className="flex-1 space-y-3 pb-4">
              {conversation && conversation.messages.length > 0 ? (
                conversation.messages.slice(-12).map((msg) => (
                  <div
                    key={msg.id}
                    className={`rounded-md border px-3 py-2 ${
                      msg.role === 'user'
                        ? 'border-[var(--border)] bg-[var(--bg-subtle)]'
                        : 'border-[var(--border)] bg-[var(--bg)]'
                    }`}
                  >
                    <div className="mb-1 text-[10.5px] font-mono text-[var(--muted)]">
                      {msg.role === 'user' ? 'You' : msg.execution?.agent || 'Assistant'}
                    </div>
                    <div className="text-xs text-[var(--ink)]">
                      <MarkdownPreview content={msg.content} />
                    </div>
                  </div>
                ))
              ) : (
                <div className="rounded border border-[var(--border)] bg-[var(--bg-subtle)] p-3 text-[var(--ink-secondary)]">
                  <p className="font-medium text-[var(--ink)]">Summary</p>
                  <p className="mt-1">{chat.summary}</p>
                  <p className="mt-2 text-[11px] text-[var(--muted)]">
                    Send a message below to start or continue a real RAT conversation for this node.
                  </p>
                </div>
              )}
            </div>
            {renderInlineChatComposer && (
              <div className="border-t border-[var(--border)] pt-3">
                {renderInlineChatComposer(chat, conversation)}
              </div>
            )}
          </div>
        )}

        {activeTab === 'diff' && (
          <div className="space-y-5">
            {/* 24-Hour File Handoff Contacts */}
            <section>
              <div className="mb-2 flex items-baseline justify-between">
                <span className="text-[11px] font-medium text-[var(--muted)]">
                  24h Cross-Chat File Contacts
                </span>
                <span className="font-mono text-[11px] text-[var(--muted)]">
                  {handoffEdges.length} detected
                </span>
              </div>
              {handoffEdges.length === 0 ? (
                <p className="text-[var(--muted)]">
                  No other chat edited the same files within 24 hours.
                </p>
              ) : (
                <div className="space-y-2.5">
                  {handoffEdges.map((edge) => {
                    const prior = nodeById.get(edge.fromId);
                    const later = nodeById.get(edge.toId);
                    return (
                      <div
                        key={edge.id}
                        className="rounded border border-[var(--warning)]/40 bg-[var(--bg-subtle)] p-3"
                      >
                        <div className="text-[11px] font-mono text-[var(--warning)]">
                          {(edge.sharedFiles ?? []).join(', ')} · {edge.hoursApart ?? 0}h apart
                        </div>
                        <p className="mt-1 text-xs text-[var(--ink)]">
                          {edge.handoffNote || edge.reason}
                        </p>
                        <div className="mt-2 flex flex-wrap items-center gap-2">
                          {edge.handoffNote && later && (
                            <button
                              type="button"
                              onClick={() =>
                                onInjectHandoffNote(later, edge.handoffNote!, edge.id)
                              }
                              className="rounded bg-[var(--btn-primary)] px-2.5 py-1 text-[11px] font-medium text-[var(--btn-primary-ink)] whitespace-nowrap shrink-0"
                            >
                              Inject 1-line note into &ldquo;{later.title.slice(0, 22)}&rdquo;
                            </button>
                          )}
                          {prior && (
                            <button
                              type="button"
                              onClick={() => onSelectChat(prior.id)}
                              className="text-[11px] text-[var(--muted)] hover:text-[var(--ink)] whitespace-nowrap shrink-0"
                            >
                              Inspect prior chat
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            {/* Touched Files */}
            <section className="border-t border-[var(--border)] pt-4">
              <div className="mb-2 text-[11px] font-medium text-[var(--muted)]">
                Touched files ({chat.touchedFiles.length})
              </div>
              {chat.touchedFiles.length === 0 ? (
                <p className="text-[var(--muted)]">No file edits recorded yet.</p>
              ) : (
                <ul className="space-y-1 font-mono text-[11.5px] text-[var(--ink-secondary)]">
                  {chat.touchedFiles.map((f) => (
                    <li key={f} className="truncate">
                      {f}
                    </li>
                  ))}
                </ul>
              )}
            </section>

            {/* Diff Preview */}
            <section className="border-t border-[var(--border)] pt-4">
              <div className="mb-2 flex items-baseline justify-between">
                <span className="text-[11px] font-medium text-[var(--muted)]">
                  Latest diff
                </span>
                <span className="font-mono text-[11px] tabular-nums text-[var(--muted)]">
                  {formatMinutesAgoShort(chat.lastActiveMinutesAgo)}
                </span>
              </div>
              {chat.diffPreview ? (
                <DiffPreview diff={chat.diffPreview} />
              ) : (
                <p className="text-[var(--muted)]">
                  No diff captured yet for this chat.
                </p>
              )}
            </section>
          </div>
        )}
      </div>
    </aside>
  );
}
