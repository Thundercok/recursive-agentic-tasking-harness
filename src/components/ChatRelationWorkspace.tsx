import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  buildChatRelationGraph,
  createChatOverlayHistory,
  createEmptyChatRelationOverlay,
  foldBackChatInOverlay,
  graduateSpinoffInOverlay,
  pushChatOverlayHistory,
  redoChatOverlayHistory,
  spawnLinkedChatInOverlay,
  toggleQuarantineInOverlay,
  undoChatOverlayHistory,
  type BoardProjectPayload,
  type ChatNode,
  type ChatOverlayHistory,
  type ChatRelationOverlay,
  type SpawnChatSpec,
} from '../engine/chatRelationGraph';
import { SAMPLE_CHAT_RELATION_GRAPH } from '../engine/chatRelationSample';
import type { LineData } from '../engine/line';
import type { WorkspaceConversation, WorkspaceProject } from '../engine/workspaceStore';
import { VibeBranchTree, type BranchFocusFilter } from './VibeBranchTree';
import { VibeLiveChatPane } from './VibeLiveChatPane';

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

type MobilePane = 'tree' | 'chat';

interface UndoToastState {
  message: string;
  canUndo: boolean;
}

export function ChatRelationWorkspace({
  lineData,
  boardPayloads = [],
  conversations,
  projects,
  runningConversationId,
  savedOverlay,
  onChangeOverlay,
  liveAvailable,
  onOpenChat,
  onSpawnConversation,
  onSendPromptToChat,
  onCreateProjectForSpinoff,
  renderPromptInput,
  renderInlineChatComposer,
}: ChatRelationWorkspaceProps) {
  const [history, setHistory] = useState<ChatOverlayHistory>(() =>
    createChatOverlayHistory(savedOverlay ?? createEmptyChatRelationOverlay())
  );
  const [selectedChatId, setSelectedChatId] = useState<string | null>(null);
  const [focusFilter, setFocusFilter] = useState<BranchFocusFilter>('all');
  const [mobilePane, setMobilePane] = useState<MobilePane>('tree');
  const [spawnTriggerNonce, setSpawnTriggerNonce] = useState(0);
  const [newProjectOpen, setNewProjectOpen] = useState(false);
  const [toast, setToast] = useState<UndoToastState | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (savedOverlay && savedOverlay !== history.present) {
      setHistory(createChatOverlayHistory(savedOverlay));
    }
  }, [savedOverlay]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  const showToast = useCallback((message: string, canUndo = false) => {
    setToast({ message, canUndo });
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 4200);
  }, []);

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
      if (next !== prev) {
        onChangeOverlay(next.present);
        setToast({ message: 'Undid last change.', canUndo: false });
      }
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

  // Quiet keyboard shortcuts: Escape closes new-project drawer; Cmd/Ctrl+Z undoes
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
        setNewProjectOpen(false);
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

  const nodeById = useMemo(
    () => new Map(fullGraph.nodes.map((n) => [n.id, n])),
    [fullGraph.nodes]
  );

  const convById = useMemo(
    () => new Map(conversations.map((c) => [c.id, c])),
    [conversations]
  );

  const anchors = useMemo(
    () =>
      fullGraph.nodes
        .filter((n) => n.role === 'anchor')
        .sort((a, b) => Number(Boolean(a.originAnchorId)) - Number(Boolean(b.originAnchorId))),
    [fullGraph.nodes]
  );

  const resolvedChat = useMemo(() => {
    if (selectedChatId) {
      const found = nodeById.get(selectedChatId);
      if (found) return found;
    }
    return anchors[0] ?? fullGraph.nodes[0] ?? null;
  }, [selectedChatId, nodeById, anchors, fullGraph.nodes]);

  const resolvedAnchor = useMemo(() => {
    if (!resolvedChat) return anchors[0] ?? null;
    if (resolvedChat.role === 'anchor') return resolvedChat;
    return nodeById.get(resolvedChat.anchorId) ?? anchors[0] ?? resolvedChat;
  }, [resolvedChat, nodeById, anchors]);

  const activeConversation = resolvedChat?.conversationId
    ? convById.get(resolvedChat.conversationId)
    : undefined;

  const acknowledgedSet = useMemo(
    () => new Set(overlay.acknowledgedHandoffIds),
    [overlay.acknowledgedHandoffIds]
  );

  const handleSelectChat = useCallback((chatId: string) => {
    setSelectedChatId(chatId);
    setMobilePane('chat');
  }, []);

  const handleRequestBranchFromTree = useCallback((parentChat: ChatNode) => {
    setSelectedChatId(parentChat.id);
    setSpawnTriggerNonce((n) => n + 1);
    setMobilePane('chat');
  }, []);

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
      setMobilePane('chat');
      showToast(`Branched "${spec.title}".`, true);
    },
    [commitOverlay, onSpawnConversation, showToast]
  );

  const handleFoldBack = useCallback(
    (sourceChat: ChatNode, targetAnchor: ChatNode, note: string) => {
      const targetConvId = onSendPromptToChat(targetAnchor, note);
      commitOverlay((prev) => {
        const next = foldBackChatInOverlay(prev, sourceChat, targetAnchor.id, note);
        return {
          ...next,
          nodePatches: {
            ...next.nodePatches,
            [targetAnchor.id]: {
              ...next.nodePatches[targetAnchor.id],
              conversationId: targetAnchor.conversationId ?? targetConvId,
            },
          },
        };
      });
      setSelectedChatId(targetAnchor.id);
      showToast(`Merged "${sourceChat.title}" back to main.`, true);
    },
    [commitOverlay, onSendPromptToChat, showToast]
  );

  const handleGraduate = useCallback(
    (chat: ChatNode) => {
      commitOverlay((prev) => graduateSpinoffInOverlay(prev, chat));
      onCreateProjectForSpinoff?.(chat);
      setSelectedChatId(chat.id);
      setMobilePane('chat');
      showToast(`Split "${chat.title}" into its own project.`, true);
    },
    [commitOverlay, onCreateProjectForSpinoff, showToast]
  );

  const handleTogglePark = useCallback(
    (chat: ChatNode) => {
      const nextParked = !(chat.quarantined || chat.driftBand === 'margin');
      commitOverlay((prev) => toggleQuarantineInOverlay(prev, [chat.id], nextParked));
      if (nextParked && chat.anchorId !== chat.id) {
        setSelectedChatId(chat.anchorId);
      }
      showToast(
        nextParked ? `Parked "${chat.title}".` : `Restored "${chat.title}".`,
        true
      );
    },
    [commitOverlay, showToast]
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
      showToast('Shared 24h file context into this chat.');
    },
    [commitOverlay, onSendPromptToChat, showToast]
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
      showToast('Sent reply.');
    },
    [commitOverlay, onSendPromptToChat, showToast]
  );

  return (
    <div className="relative flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-[var(--bg)] text-[var(--ink)]">
      {/* Minimal 1-Row Top Bar (No duplicate project dropdown or tab zoo) */}
      <header className="z-20 flex shrink-0 items-center justify-between gap-3 border-b border-[var(--border)] px-5 py-2.5">
        <div className="flex min-w-0 items-baseline gap-2.5">
          <h1 className="font-editorial text-[16px] font-medium tracking-[-0.01em] text-[var(--ink)] truncate">
            Vibe branches
          </h1>
          {fullGraph.source === 'sample' && (
            <span className="text-xs text-[var(--muted)] whitespace-nowrap shrink-0">
              Sample
            </span>
          )}
        </div>

        {/* Responsive Pane Toggle on narrow screens (< 1024px) */}
        <nav
          aria-label="Switch branch tree or chat pane"
          className="flex items-center gap-0.5 rounded-md border border-[var(--border)] bg-[var(--bg-subtle)] p-0.5 text-xs lg:hidden"
        >
          <button
            type="button"
            onClick={() => setMobilePane('tree')}
            className={`rounded px-2.5 py-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              mobilePane === 'tree'
                ? 'bg-[var(--bg)] font-medium text-[var(--ink)] shadow-2xs'
                : 'text-[var(--muted)] hover:text-[var(--ink)]'
            }`}
          >
            Branches
          </button>
          <button
            type="button"
            onClick={() => setMobilePane('chat')}
            className={`rounded px-2.5 py-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              mobilePane === 'chat'
                ? 'bg-[var(--bg)] font-medium text-[var(--ink)] shadow-2xs'
                : 'text-[var(--muted)] hover:text-[var(--ink)]'
            }`}
          >
            Chat
          </button>
        </nav>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setNewProjectOpen((v) => !v)}
            className="rounded-md bg-[var(--btn-primary)] px-3 py-1.5 text-xs font-medium text-[var(--btn-primary-ink)] hover:opacity-90 whitespace-nowrap shrink-0 cursor-pointer"
          >
            {newProjectOpen ? 'Close' : 'New project'}
          </button>
        </div>
      </header>

      {/* Collapsible New Project Prompt Bar */}
      {newProjectOpen && (
        <div className="shrink-0 border-b border-[var(--border)] bg-[var(--bg-subtle)] px-5 py-3.5">
          <div className="mx-auto max-w-[740px] space-y-1.5">
            <div className="text-xs text-[var(--muted)]">
              Start a fresh main chat (Chat 0) for a new idea or project:
            </div>
            {renderPromptInput()}
          </div>
        </div>
      )}

      {/* Unified Split Desk: Visual Branch Tree (Left) + Live Chat (Right) */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div
          className={`${
            mobilePane === 'tree' ? 'flex' : 'hidden'
          } min-h-0 w-full flex-col lg:flex lg:w-[50%] xl:w-[52%] lg:border-r lg:border-[var(--border)]`}
        >
          <VibeBranchTree
            graph={fullGraph}
            selectedChatId={resolvedChat?.id ?? null}
            focusFilter={focusFilter}
            onChangeFocusFilter={setFocusFilter}
            onSelectChat={handleSelectChat}
            onSpawnChild={handleRequestBranchFromTree}
            onGraduate={handleGraduate}
            onTogglePark={handleTogglePark}
          />
        </div>

        <div
          className={`${
            mobilePane === 'chat' ? 'flex' : 'hidden'
          } min-h-0 w-full flex-col lg:flex lg:w-[50%] xl:w-[48%]`}
        >
          {resolvedChat && resolvedAnchor ? (
            <VibeLiveChatPane
              chat={resolvedChat}
              anchor={resolvedAnchor}
              allNodes={fullGraph.nodes}
              edges={fullGraph.edges}
              foldBacks={fullGraph.foldBacks}
              acknowledgedHandoffIds={acknowledgedSet}
              conversation={activeConversation}
              spawnTriggerNonce={spawnTriggerNonce}
              onSelectChat={handleSelectChat}
              onSpawnChild={handleSpawnChild}
              onFoldBack={handleFoldBack}
              onGraduate={handleGraduate}
              onTogglePark={handleTogglePark}
              onInjectHandoffNote={handleInjectHandoffNote}
              onAnswerNeedsYou={handleAnswerNeedsYou}
              onOpenFullThread={onOpenChat}
              renderInlineChatComposer={renderInlineChatComposer}
            />
          ) : (
            <div className="flex flex-1 items-center justify-center p-6 text-sm text-[var(--muted)]">
              Select a branch on the left or start a new project to begin.
            </div>
          )}
        </div>
      </div>

      {/* Subtle Bottom-Left Toast with 1-Click Undo */}
      {toast && (
        <div
          role="status"
          className="fixed bottom-5 left-5 z-50 flex items-center gap-3 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2 text-xs text-[var(--ink)] shadow-md"
        >
          <span>{toast.message}</span>
          {toast.canUndo && (
            <button
              type="button"
              onClick={handleUndo}
              className="font-medium text-[var(--accent)] hover:underline whitespace-nowrap shrink-0 cursor-pointer"
            >
              Undo
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export default ChatRelationWorkspace;
