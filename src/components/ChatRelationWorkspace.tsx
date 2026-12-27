import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  CHAT_EDGE_LABELS,
  CHAT_ROLE_LABELS,
  DEFAULT_CHAT_EDGE_VISIBILITY,
  DEFAULT_CHAT_SCOPE_FILTER,
  acceptSuggestionInOverlay,
  addManualRelationEdge,
  buildChatRelationGraph,
  createChatOverlayHistory,
  createEmptyChatRelationOverlay,
  dismissSuggestionInOverlay,
  filterChatRelationGraph,
  foldBackChatInOverlay,
  graduateSpinoffInOverlay,
  groupChatsForFocusBoard,
  layoutDriftLineageTimeline,
  layoutGravityDriftMap,
  pushChatOverlayHistory,
  redoChatOverlayHistory,
  removeRelationEdge,
  reparentChatInOverlay,
  setChatRoleInOverlay,
  setNodeOffsetInOverlay,
  spawnLinkedChatInOverlay,
  toggleAnchorCollapsedInOverlay,
  toggleQuarantineInOverlay,
  undoChatOverlayHistory,
  type BoardProjectPayload,
  type ChatEdgeKind,
  type ChatEdgeVisibility,
  type ChatLensMode,
  type ChatNode,
  type ChatOverlayHistory,
  type ChatRelationEdge,
  type ChatRelationOverlay,
  type ChatRole,
  type ChatScopeFilter,
  type SoftSuggestion,
  type SpawnChatSpec,
} from '../engine/chatRelationGraph';
import { SAMPLE_CHAT_RELATION_GRAPH } from '../engine/chatRelationSample';
import type { LineData } from '../engine/line';
import type { WorkspaceConversation, WorkspaceProject } from '../engine/workspaceStore';
import { ChatFocusBoard } from './ChatFocusBoard';
import { ChatGravityCanvas } from './ChatGravityCanvas';
import {
  ChatRelationInspector,
  type ChatInspectorTab,
} from './ChatRelationInspector';
import { DriftLineageTimeline } from './DriftLineageTimeline';
import { RepoSwimlanesView } from './RepoSwimlanesView';

export interface ChatRelationWorkspaceProps {
  lineData: LineData;
  boardPayloads?: readonly BoardProjectPayload[];
  conversations: readonly WorkspaceConversation[];
  projects: readonly WorkspaceProject[];
  runningConversationId: string | null;
  savedOverlay?: ChatRelationOverlay;
  onChangeOverlay: (overlay: ChatRelationOverlay) => void;
  liveAvailable: boolean;
  loading: boolean;
  onRefresh: () => void;
  onOpenChat: (chat: ChatNode) => void;
  onOpenRuns: () => void;
  onOpenSettings: () => void;
  onSpawnConversation: (parentChat: ChatNode, spec: SpawnChatSpec) => string;
  onSendPromptToChat: (chat: ChatNode, prompt: string) => string;
  onCreateProjectForSpinoff?: (chat: ChatNode) => void;
  renderPromptInput: () => ReactNode;
  renderInlineChatComposer: (
    chat: ChatNode,
    conversation: WorkspaceConversation | undefined
  ) => ReactNode;
}

const LENS_TABS: Array<{ id: ChatLensMode; label: string }> = [
  { id: 'gravity_map', label: 'Map' },
  { id: 'drift_lineage', label: 'Timeline' },
  { id: 'repo_swimlanes', label: 'Repos' },
  { id: 'focus_board', label: 'Board' },
];

export function ChatRelationWorkspace({
  lineData,
  boardPayloads = [],
  conversations,
  projects,
  runningConversationId,
  savedOverlay,
  onChangeOverlay,
  liveAvailable,
  loading,
  onRefresh,
  onOpenChat,
  onOpenRuns,
  onOpenSettings,
  onSpawnConversation,
  onSendPromptToChat,
  onCreateProjectForSpinoff,
  renderPromptInput,
  renderInlineChatComposer,
}: ChatRelationWorkspaceProps) {
  const [lens, setLens] = useState<ChatLensMode>('gravity_map');
  const [history, setHistory] = useState<ChatOverlayHistory>(() =>
    createChatOverlayHistory(savedOverlay ?? createEmptyChatRelationOverlay())
  );
  const [scope, setScope] = useState<ChatScopeFilter>(DEFAULT_CHAT_SCOPE_FILTER);
  const [edgeVisibility, setEdgeVisibility] = useState<ChatEdgeVisibility>(
    DEFAULT_CHAT_EDGE_VISIBILITY
  );
  const [showAllCrossLinks, setShowAllCrossLinks] = useState(false);
  const [selectedChatId, setSelectedChatId] = useState<string | null>(null);
  const [selectedChatIds, setSelectedChatIds] = useState<Set<string>>(new Set());
  const [inspectorTab, setInspectorTab] = useState<ChatInspectorTab>('context');
  const [openPopover, setOpenPopover] = useState<'none' | 'filters' | 'suggestions'>('none');
  const [composerOpen, setComposerOpen] = useState(false);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  useEffect(() => {
    if (savedOverlay && savedOverlay !== history.present) {
      setHistory(createChatOverlayHistory(savedOverlay));
    }
  }, [savedOverlay]);

  const commitOverlay = useCallback(
    (updater: (prev: ChatRelationOverlay) => ChatRelationOverlay) => {
      setHistory((prev) => {
        const nextOverlay = updater(prev.present);
        if (nextOverlay === prev.present) return prev;
        onChangeOverlay(nextOverlay);
        return pushChatOverlayHistory(prev, nextOverlay);
      });
    },
    [onChangeOverlay]
  );

  const handleUndo = useCallback(() => {
    setHistory((prev) => {
      const next = undoChatOverlayHistory(prev);
      if (next !== prev) onChangeOverlay(next.present);
      return next;
    });
  }, [onChangeOverlay]);

  const handleRedo = useCallback(() => {
    setHistory((prev) => {
      const next = redoChatOverlayHistory(prev);
      if (next !== prev) onChangeOverlay(next.present);
      return next;
    });
  }, [onChangeOverlay]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inField =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);

      if (e.key === 'Escape') {
        setSelectedChatId(null);
        setSelectedChatIds(new Set());
        setOpenPopover('none');
        return;
      }

      if (inField) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleRedo, handleUndo]);

  const overlay = history.present;

  const fullGraph = useMemo(
    () =>
      buildChatRelationGraph({
        sampleGraph: SAMPLE_CHAT_RELATION_GRAPH,
        lineData,
        boardPayloads,
        conversations,
        projects,
        liveAvailable,
        runningConversationId,
        overlay,
      }),
    [
      lineData,
      boardPayloads,
      conversations,
      projects,
      liveAvailable,
      runningConversationId,
      overlay,
    ]
  );

  const filteredGraph = useMemo(
    () =>
      filterChatRelationGraph(fullGraph, scope, overlay.collapsedAnchorIds),
    [fullGraph, scope, overlay.collapsedAnchorIds]
  );

  const nodeById = useMemo(
    () => new Map(fullGraph.nodes.map((n) => [n.id, n])),
    [fullGraph.nodes]
  );

  const convById = useMemo(
    () => new Map(conversations.map((c) => [c.id, c])),
    [conversations]
  );

  const selectedChat = selectedChatId ? nodeById.get(selectedChatId) ?? null : null;
  const selectedConversation = selectedChat?.conversationId
    ? convById.get(selectedChat.conversationId)
    : undefined;

  const gravityLayout = useMemo(
    () => layoutGravityDriftMap(filteredGraph, overlay.nodeOffsets),
    [filteredGraph, overlay.nodeOffsets]
  );

  const lineageLayout = useMemo(
    () => layoutDriftLineageTimeline(filteredGraph),
    [filteredGraph]
  );

  const focusColumns = useMemo(
    () => groupChatsForFocusBoard(filteredGraph),
    [filteredGraph]
  );

  const allRepos = useMemo(
    () => Array.from(new Set(fullGraph.nodes.map((n) => n.repoId))).sort(),
    [fullGraph.nodes]
  );

  const activeFilterCount =
    (scope.repoId ? 1 : 0) +
    (scope.roleFilter !== 'all' ? 1 : 0) +
    (scope.hideMargin ? 1 : 0) +
    (scope.query.trim() ? 1 : 0) +
    (showAllCrossLinks ? 1 : 0);

  const flashNotice = useCallback((msg: string) => {
    setStatusNotice(msg);
    window.setTimeout(() => {
      setStatusNotice((curr) => (curr === msg ? null : curr));
    }, 3200);
  }, []);

  const handleSelectChat = useCallback((chatId: string, additive = false) => {
    setSelectedChatId(chatId);
    setOpenPopover('none');
    setSelectedChatIds((prev) => {
      if (!additive) return new Set([chatId]);
      const next = new Set(prev);
      if (next.has(chatId)) next.delete(chatId);
      else next.add(chatId);
      return next;
    });
  }, []);

  const handleFoldBack = useCallback(
    (sourceChat: ChatNode, targetAnchor?: ChatNode, customNote?: string) => {
      const anchor = targetAnchor ?? nodeById.get(sourceChat.anchorId);
      if (!anchor || anchor.id === sourceChat.id) return;
      const filesPart =
        sourceChat.touchedFiles.length > 0
          ? ` Files: ${sourceChat.touchedFiles.slice(0, 3).join(', ')}.`
          : '';
      const note =
        customNote?.trim() ||
        `Fold-back from "${sourceChat.title}" (${sourceChat.repoId}, check: ${sourceChat.checkVerdict}): ${sourceChat.summary}${filesPart}`;

      const targetConvId = onSendPromptToChat(anchor, note);
      commitOverlay((prev) => {
        const next = foldBackChatInOverlay(prev, sourceChat, anchor.id, note);
        return {
          ...next,
          nodePatches: {
            ...next.nodePatches,
            [anchor.id]: {
              ...next.nodePatches[anchor.id],
              conversationId: anchor.conversationId ?? targetConvId,
            },
          },
        };
      });
      flashNotice(`Folded "${sourceChat.title}" back into Chat 0.`);
    },
    [commitOverlay, flashNotice, nodeById, onSendPromptToChat]
  );

  const handleGraduateSpinoff = useCallback(
    (chat: ChatNode) => {
      commitOverlay((prev) => graduateSpinoffInOverlay(prev, chat));
      onCreateProjectForSpinoff?.(chat);
      flashNotice(`Graduated "${chat.title}" into its own Chat 0 project.`);
    },
    [commitOverlay, flashNotice, onCreateProjectForSpinoff]
  );

  const handleToggleQuarantine = useCallback(
    (chat: ChatNode) => {
      const nextState = !chat.quarantined;
      commitOverlay((prev) => toggleQuarantineInOverlay(prev, [chat.id], nextState));
      flashNotice(
        nextState
          ? `Parked "${chat.title}" to quiet margin.`
          : `Restored "${chat.title}".`
      );
    },
    [commitOverlay, flashNotice]
  );

  const handleSpawnChild = useCallback(
    (parentChat: ChatNode, spec: SpawnChatSpec) => {
      const convId = onSpawnConversation(parentChat, spec);
      const newId = `chat-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      commitOverlay((prev) =>
        spawnLinkedChatInOverlay(
          prev,
          parentChat,
          { ...spec, conversationId: convId },
          newId
        )
      );
      setSelectedChatId(newId);
      setInspectorTab('chat');
      flashNotice(`Spawned "${spec.title}".`);
    },
    [commitOverlay, flashNotice, onSpawnConversation]
  );

  const handleInjectHandoffNote = useCallback(
    (targetChat: ChatNode, handoffNote: string, edgeId: string) => {
      const convId = onSendPromptToChat(targetChat, handoffNote);
      commitOverlay((prev) => ({
        ...prev,
        acknowledgedHandoffIds: Array.from(
          new Set([...prev.acknowledgedHandoffIds, edgeId])
        ),
        nodePatches: {
          ...prev.nodePatches,
          [targetChat.id]: {
            ...prev.nodePatches[targetChat.id],
            conversationId: targetChat.conversationId ?? convId,
          },
        },
      }));
      flashNotice(`Injected 24h file handoff note into "${targetChat.title}".`);
    },
    [commitOverlay, flashNotice, onSendPromptToChat]
  );

  const handleAcceptSuggestion = useCallback(
    (suggestion: SoftSuggestion) => {
      if (
        suggestion.kind === 'inject_handoff' &&
        suggestion.targetChatId &&
        suggestion.handoffNote
      ) {
        const target = nodeById.get(suggestion.targetChatId);
        if (target) {
          handleInjectHandoffNote(
            target,
            suggestion.handoffNote,
            `auto-handoff-${suggestion.sourceChatId}-${suggestion.targetChatId}`
          );
          return;
        }
      }
      if (suggestion.kind === 'promote_spinoff') {
        const src = nodeById.get(suggestion.sourceChatId);
        if (src) {
          handleGraduateSpinoff(src);
          return;
        }
      }
      commitOverlay((prev) => acceptSuggestionInOverlay(prev, suggestion, fullGraph));
      flashNotice('Confirmed relationship.');
    },
    [
      commitOverlay,
      flashNotice,
      fullGraph,
      handleGraduateSpinoff,
      handleInjectHandoffNote,
      nodeById,
    ]
  );

  const handleAcceptSoftEdge = useCallback(
    (edge: ChatRelationEdge) => {
      const matchingSug = fullGraph.suggestions.find(
        (s) => `soft-${s.id}` === edge.id
      );
      if (matchingSug) {
        handleAcceptSuggestion(matchingSug);
      } else {
        commitOverlay((prev) =>
          addManualRelationEdge(prev, edge.fromId, edge.toId, edge.kind, edge.label)
        );
      }
    },
    [commitOverlay, fullGraph.suggestions, handleAcceptSuggestion]
  );

  const handleDismissSoftEdge = useCallback(
    (edge: ChatRelationEdge) => {
      const sugId = edge.id.startsWith('soft-') ? edge.id.slice(5) : edge.id;
      commitOverlay((prev) => dismissSuggestionInOverlay(prev, sugId));
    },
    [commitOverlay]
  );

  const handleAnswerNeedsYou = useCallback(
    (chat: ChatNode, answer: string) => {
      const convId = onSendPromptToChat(chat, answer);
      commitOverlay((prev) => ({
        ...prev,
        nodePatches: {
          ...prev.nodePatches,
          [chat.id]: {
            ...prev.nodePatches[chat.id],
            status: 'running',
            needsYouQuestion: undefined,
            conversationId: chat.conversationId ?? convId,
          },
        },
      }));
      flashNotice(`Sent decision to "${chat.title}".`);
    },
    [commitOverlay, flashNotice, onSendPromptToChat]
  );

  const handleBatchFoldBack = useCallback(() => {
    const selected = Array.from(selectedChatIds)
      .map((id) => nodeById.get(id))
      .filter((n): n is ChatNode => Boolean(n && n.role !== 'anchor'));
    if (selected.length === 0) return;
    selected.forEach((chat) => handleFoldBack(chat));
    setSelectedChatIds(new Set());
  }, [handleFoldBack, nodeById, selectedChatIds]);

  const handleBatchQuarantine = useCallback(
    (quarantined: boolean) => {
      const ids = Array.from(selectedChatIds).filter(
        (id) => nodeById.get(id)?.role !== 'anchor'
      );
      if (ids.length === 0) return;
      commitOverlay((prev) => toggleQuarantineInOverlay(prev, ids, quarantined));
      setSelectedChatIds(new Set());
      flashNotice(
        quarantined
          ? `Parked ${ids.length} chats to quiet margin.`
          : `Restored ${ids.length} chats.`
      );
    },
    [commitOverlay, flashNotice, nodeById, selectedChatIds]
  );

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-[var(--bg)] text-[var(--ink)]">
      {/* Single Calm Editorial Header — 90% of screen stays pure canvas */}
      <header className="relative z-30 flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] px-5 py-2.5">
        {/* Zone 1: Title + Chat 0 Scope Selector */}
        <div className="flex min-w-0 items-center gap-3">
          <h1 className="font-editorial text-lg font-medium tracking-tight text-[var(--ink)] whitespace-nowrap shrink-0">
            Chats
          </h1>

          <select
            aria-label="Focus on a specific Chat 0 anchor"
            value={scope.anchorId ?? ''}
            onChange={(e) =>
              setScope((s) => ({ ...s, anchorId: e.target.value || null }))
            }
            className="max-w-[200px] truncate rounded border border-[var(--border)] bg-[var(--bg-subtle)] px-2.5 py-1 text-xs text-[var(--ink)]"
          >
            <option value="">All Chat 0 ({fullGraph.clusters.length})</option>
            {fullGraph.clusters.map((c) => (
              <option key={c.anchorId} value={c.anchorId}>
                {c.title}
              </option>
            ))}
          </select>

          {fullGraph.source === 'sample' && (
            <span className="hidden md:inline text-xs text-[var(--muted)] whitespace-nowrap shrink-0">
              Sample
            </span>
          )}
        </div>

        {/* Zone 2: Clean 4-Lens Switcher */}
        <nav
          aria-label="Visualization lens"
          className="flex items-center gap-0.5 rounded-md border border-[var(--border)] bg-[var(--bg-subtle)] p-0.5 text-xs"
        >
          {LENS_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setLens(tab.id)}
              className={`rounded px-3 py-1 transition-colors whitespace-nowrap shrink-0 ${
                lens === tab.id
                  ? 'bg-[var(--bg)] font-medium text-[var(--ink)] shadow-2xs'
                  : 'text-[var(--muted)] hover:text-[var(--ink)]'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </nav>

        {/* Zone 3: Quiet Controls (Suggestions, Filter popover, New Chat 0) */}
        <div className="flex items-center gap-2 text-xs">
          {fullGraph.suggestions.length > 0 && (
            <button
              type="button"
              onClick={() =>
                setOpenPopover((p) => (p === 'suggestions' ? 'none' : 'suggestions'))
              }
              className={`rounded px-2.5 py-1 font-mono tabular-nums transition-colors whitespace-nowrap shrink-0 ${
                openPopover === 'suggestions'
                  ? 'bg-[var(--accent-subtle)] text-[var(--accent)] font-medium'
                  : 'text-[var(--accent)] hover:bg-[var(--accent-subtle)]'
              }`}
            >
              {fullGraph.suggestions.length} suggested
            </button>
          )}

          <button
            type="button"
            onClick={() =>
              setOpenPopover((p) => (p === 'filters' ? 'none' : 'filters'))
            }
            className={`rounded border px-2.5 py-1 transition-colors whitespace-nowrap shrink-0 ${
              openPopover === 'filters' || activeFilterCount > 0
                ? 'border-[var(--ink)] bg-[var(--bg-subtle)] text-[var(--ink)]'
                : 'border-[var(--border)] text-[var(--ink-secondary)] hover:text-[var(--ink)]'
            }`}
          >
            Filter{activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}
          </button>

          <button
            type="button"
            onClick={() => {
              setOpenPopover('none');
              setComposerOpen((v) => !v);
            }}
            className="rounded bg-[var(--btn-primary)] px-3 py-1 font-medium text-[var(--btn-primary-ink)] hover:opacity-90 whitespace-nowrap shrink-0"
          >
            {composerOpen ? 'Close' : 'New chat'}
          </button>
        </div>

        {/* Clean On-Demand Filters & Utilities Popover */}
        {openPopover === 'filters' && (
          <div className="absolute right-5 top-full z-40 mt-2 w-80 rounded-lg border border-[var(--border)] bg-[var(--bg)] p-4 text-xs shadow-md">
            <div className="space-y-3">
              <div>
                <label className="mb-1 block text-[11px] text-[var(--muted)]">
                  Search chats or files
                </label>
                <input
                  type="search"
                  aria-label="Filter chats by title, file, or summary"
                  value={scope.query}
                  onChange={(e) =>
                    setScope((s) => ({ ...s, query: e.target.value }))
                  }
                  placeholder="Title, repo, or file path..."
                  className="w-full rounded border border-[var(--border)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-xs text-[var(--ink)]"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="mb-1 block text-[11px] text-[var(--muted)]">
                    Repository
                  </label>
                  <select
                    aria-label="Filter by repository"
                    value={scope.repoId ?? ''}
                    onChange={(e) =>
                      setScope((s) => ({ ...s, repoId: e.target.value || null }))
                    }
                    className="w-full rounded border border-[var(--border)] bg-[var(--bg-subtle)] px-2 py-1.5 text-xs text-[var(--ink)]"
                  >
                    <option value="">All repos</option>
                    {allRepos.map((repo) => (
                      <option key={repo} value={repo}>
                        {repo}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-[var(--muted)]">
                    Role
                  </label>
                  <select
                    aria-label="Filter by behavioral chat role"
                    value={scope.roleFilter}
                    onChange={(e) =>
                      setScope((s) => ({
                        ...s,
                        roleFilter: e.target.value as ChatRole | 'all',
                      }))
                    }
                    className="w-full rounded border border-[var(--border)] bg-[var(--bg-subtle)] px-2 py-1.5 text-xs text-[var(--ink)]"
                  >
                    <option value="all">All roles</option>
                    {(Object.keys(CHAT_ROLE_LABELS) as ChatRole[]).map((r) => (
                      <option key={r} value={r}>
                        {CHAT_ROLE_LABELS[r]}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="space-y-1.5 border-t border-[var(--border)] pt-2.5">
                <label className="flex cursor-pointer items-center justify-between">
                  <span className="text-[var(--ink)]">Hide quiet margin (tangents &amp; dead ends)</span>
                  <input
                    type="checkbox"
                    aria-label="Hide quiet margin chats"
                    checked={scope.hideMargin}
                    onChange={(e) =>
                      setScope((s) => ({ ...s, hideMargin: e.target.checked }))
                    }
                  />
                </label>
                <label className="flex cursor-pointer items-center justify-between">
                  <span className="text-[var(--ink)]">Always show 24h file &amp; cross-links</span>
                  <input
                    type="checkbox"
                    aria-label="Always show cross-links and 24h file contact wires"
                    checked={showAllCrossLinks}
                    onChange={(e) => setShowAllCrossLinks(e.target.checked)}
                  />
                </label>
              </div>

              <div className="border-t border-[var(--border)] pt-2.5">
                <div className="mb-1.5 text-[11px] text-[var(--muted)]">
                  Relationship wires
                </div>
                <div className="grid grid-cols-2 gap-x-3 gap-y-1">
                  {(Object.keys(CHAT_EDGE_LABELS) as ChatEdgeKind[]).map((kind) => (
                    <label
                      key={kind}
                      className="flex cursor-pointer items-center justify-between text-[11.5px] text-[var(--ink-secondary)]"
                    >
                      <span className="truncate">{CHAT_EDGE_LABELS[kind]}</span>
                      <input
                        type="checkbox"
                        aria-label={`Toggle ${CHAT_EDGE_LABELS[kind]} wires`}
                        checked={edgeVisibility[kind]}
                        onChange={(e) =>
                          setEdgeVisibility((prev) => ({
                            ...prev,
                            [kind]: e.target.checked,
                          }))
                        }
                      />
                    </label>
                  ))}
                </div>
              </div>

              {/* Utilities Footer */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] pt-2.5">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={history.past.length === 0}
                    onClick={handleUndo}
                    className="text-[var(--ink-secondary)] hover:text-[var(--ink)] disabled:opacity-35 whitespace-nowrap shrink-0"
                  >
                    Undo
                  </button>
                  <button
                    type="button"
                    disabled={history.future.length === 0}
                    onClick={handleRedo}
                    className="text-[var(--ink-secondary)] hover:text-[var(--ink)] disabled:opacity-35 whitespace-nowrap shrink-0"
                  >
                    Redo
                  </button>
                  <button
                    type="button"
                    onClick={onRefresh}
                    disabled={loading}
                    className="text-[var(--muted)] hover:text-[var(--ink)] whitespace-nowrap shrink-0"
                  >
                    {loading ? 'Syncing...' : 'Refresh'}
                  </button>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={onOpenRuns}
                    className="text-[var(--muted)] hover:text-[var(--ink)] whitespace-nowrap shrink-0"
                  >
                    Threads
                  </button>
                  <button
                    type="button"
                    onClick={onOpenSettings}
                    className="text-[var(--muted)] hover:text-[var(--ink)] whitespace-nowrap shrink-0"
                  >
                    Settings
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Clean On-Demand Suggestions Review Popover */}
        {openPopover === 'suggestions' && fullGraph.suggestions.length > 0 && (
          <div className="absolute right-5 top-full z-40 mt-2 w-[420px] max-w-[calc(100vw-2rem)] rounded-lg border border-[var(--border)] bg-[var(--bg)] p-4 text-xs shadow-md">
            <div className="mb-2.5 flex items-baseline justify-between">
              <span className="font-editorial text-sm font-medium text-[var(--ink)]">
                Inferred chat signals
              </span>
              <button
                type="button"
                onClick={() => setOpenPopover('none')}
                className="text-[var(--muted)] hover:text-[var(--ink)] whitespace-nowrap shrink-0"
              >
                Close
              </button>
            </div>
            <div className="max-h-80 divide-y divide-[var(--border)] overflow-y-auto">
              {fullGraph.suggestions.map((sug) => (
                <div key={sug.id} className="py-2.5">
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedChatId(sug.sourceChatId);
                      setOpenPopover('none');
                    }}
                    className="text-left text-[var(--ink)] hover:text-[var(--accent)]"
                  >
                    {sug.reason}
                  </button>
                  <div className="mt-2 flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleAcceptSuggestion(sug)}
                      className="rounded bg-[var(--btn-primary)] px-2.5 py-1 text-[11px] font-medium text-[var(--btn-primary-ink)] whitespace-nowrap shrink-0"
                    >
                      {sug.kind === 'promote_spinoff'
                        ? 'Graduate project'
                        : sug.kind === 'quarantine_tangent'
                          ? 'Park to margin'
                          : sug.kind === 'inject_handoff'
                            ? 'Inject 24h note'
                            : 'Confirm link'}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        commitOverlay((prev) =>
                          dismissSuggestionInOverlay(prev, sug.id)
                        )
                      }
                      className="px-2 py-1 text-[11px] text-[var(--muted)] hover:text-[var(--ink)] whitespace-nowrap shrink-0"
                    >
                      Dismiss
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </header>

      {/* Collapsible New Chat 0 Prompt Bar */}
      {composerOpen && (
        <div className="border-b border-[var(--border)] bg-[var(--bg-subtle)] px-5 py-3">
          <div className="mx-auto max-w-2xl">{renderPromptInput()}</div>
        </div>
      )}

      {/* Multi-Select Batch Bar (only appears when 2+ cards selected) */}
      {selectedChatIds.size > 1 && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--accent-subtle)] px-5 py-2 text-xs">
          <span className="font-mono tabular-nums font-medium text-[var(--ink)]">
            {selectedChatIds.size} selected
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleBatchFoldBack}
              className="rounded bg-[var(--btn-primary)] px-2.5 py-1 text-[11px] font-medium text-[var(--btn-primary-ink)] whitespace-nowrap shrink-0"
            >
              Fold back to Chat 0
            </button>
            <button
              type="button"
              onClick={() => handleBatchQuarantine(true)}
              className="rounded border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[11px] text-[var(--ink)] whitespace-nowrap shrink-0"
            >
              Park
            </button>
            <button
              type="button"
              onClick={() => setSelectedChatIds(new Set())}
              className="px-2 py-1 text-[11px] text-[var(--muted)] hover:text-[var(--ink)] whitespace-nowrap shrink-0"
            >
              Clear
            </button>
          </div>
        </div>
      )}

      {/* Subtle Transient Notice */}
      {statusNotice && (
        <div
          role="status"
          className="border-b border-[var(--border)] bg-[var(--bg-subtle)] px-5 py-1.5 text-xs text-[var(--ink-secondary)]"
        >
          {statusNotice}
        </div>
      )}

      {/* Main Workspace Viewport + On-Demand Inline Inspector */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div className="min-w-0 flex-1 overflow-hidden">
          {lens === 'gravity_map' && (
            <ChatGravityCanvas
              layout={gravityLayout}
              edges={filteredGraph.edges}
              edgeVisibility={edgeVisibility}
              showAllCrossLinks={showAllCrossLinks}
              selectedChatId={selectedChatId}
              selectedChatIds={selectedChatIds}
              collapsedAnchorIds={new Set(overlay.collapsedAnchorIds)}
              onSelectChat={handleSelectChat}
              onSelectMultiple={(ids) => {
                setSelectedChatIds(new Set(ids));
                if (ids.length > 0) setSelectedChatId(ids[0]);
              }}
              onClearSelection={() => {
                setSelectedChatId(null);
                setSelectedChatIds(new Set());
                setOpenPopover('none');
              }}
              onMoveChat={(chatId, dx, dy) =>
                commitOverlay((prev) => {
                  const curr = prev.nodeOffsets[chatId] ?? { dx: 0, dy: 0 };
                  return setNodeOffsetInOverlay(prev, chatId, curr.dx + dx, curr.dy + dy);
                })
              }
              onCreateEdge={(fromId, toId, kind) => {
                commitOverlay((prev) => addManualRelationEdge(prev, fromId, toId, kind));
                flashNotice(`Linked chats (${CHAT_EDGE_LABELS[kind]}).`);
              }}
              onReparentChat={(chatId, newParentId) => {
                const res = reparentChatInOverlay(overlay, fullGraph, chatId, newParentId);
                if (!res.ok) {
                  flashNotice(res.error ?? 'Could not reparent chat.');
                  return;
                }
                commitOverlay(() => res.overlay);
                flashNotice('Reparented chat.');
              }}
              onToggleCollapseAnchor={(anchorId) =>
                commitOverlay((prev) => toggleAnchorCollapsedInOverlay(prev, anchorId))
              }
              onAcceptSoftEdge={handleAcceptSoftEdge}
              onDismissSoftEdge={handleDismissSoftEdge}
              onOpenChat={onOpenChat}
            />
          )}

          {lens === 'drift_lineage' && (
            <DriftLineageTimeline
              lineage={lineageLayout}
              edges={filteredGraph.edges}
              edgeVisibility={edgeVisibility}
              showAllCrossLinks={showAllCrossLinks}
              selectedChatId={selectedChatId}
              onSelectChat={(id) => handleSelectChat(id, false)}
            />
          )}

          {lens === 'repo_swimlanes' && (
            <RepoSwimlanesView
              nodes={filteredGraph.nodes}
              edges={filteredGraph.edges}
              nodeById={nodeById}
              selectedChatId={selectedChatId}
              onSelectChat={(id) => handleSelectChat(id, false)}
              onInjectHandoffNote={handleInjectHandoffNote}
            />
          )}

          {lens === 'focus_board' && (
            <ChatFocusBoard
              columns={focusColumns}
              nodeById={nodeById}
              selectedChatId={selectedChatId}
              onSelectChat={(id) => handleSelectChat(id, false)}
              onFoldBack={(chat) => handleFoldBack(chat)}
              onGraduate={handleGraduateSpinoff}
              onToggleQuarantine={handleToggleQuarantine}
            />
          )}
        </div>

        {selectedChat && (
          <ChatRelationInspector
            chat={selectedChat}
            allNodes={fullGraph.nodes}
            edges={fullGraph.edges}
            suggestions={fullGraph.suggestions}
            foldBacks={fullGraph.foldBacks}
            conversation={selectedConversation}
            activeTab={inspectorTab}
            onChangeTab={setInspectorTab}
            onSelectChat={(id) => setSelectedChatId(id)}
            onClose={() => setSelectedChatId(null)}
            onOpenFullChat={onOpenChat}
            onFoldBack={(src, target, note) => handleFoldBack(src, target, note)}
            onSpawnChild={handleSpawnChild}
            onGraduate={handleGraduateSpinoff}
            onToggleQuarantine={handleToggleQuarantine}
            onChangeRole={(chatId, role) => {
              commitOverlay((prev) => setChatRoleInOverlay(prev, chatId, role));
              flashNotice(`Updated role to ${CHAT_ROLE_LABELS[role]}.`);
            }}
            onRemoveEdge={(edgeId) => {
              commitOverlay((prev) => removeRelationEdge(prev, edgeId));
              flashNotice('Removed relationship link.');
            }}
            onAcceptSuggestion={handleAcceptSuggestion}
            onDismissSuggestion={(id) =>
              commitOverlay((prev) => dismissSuggestionInOverlay(prev, id))
            }
            onInjectHandoffNote={handleInjectHandoffNote}
            onAnswerNeedsYou={handleAnswerNeedsYou}
            renderInlineChatComposer={renderInlineChatComposer}
          />
        )}
      </div>
    </div>
  );
}

export default ChatRelationWorkspace;
