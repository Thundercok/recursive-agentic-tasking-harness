import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { Check, ChevronDown, ChevronUp, Copy, FileText, PanelLeftOpen, PanelRight, Pin, Search, X } from 'lucide-react';
import { chatMessages, ownWords } from '../engine/chatLog';
import {
  openGraphActions,
  parseGraphChatActions,
  summarizeGraphAction,
  withoutGraphBlocks,
  type GraphChatAction,
} from '../engine/graphChatActions';
import { ESCAPE_PRIORITY } from '../engine/escapeStack';
import { agentName } from '../engine/turnSetup';
import { formatTokenCount } from '../engine/uiDisplay';
import { deriveCleanNodeTitle, withoutNameLine, type RawLogEntry, type WorkNode } from '../engine/workGraph';
import type { ChatLog } from '../hooks/useChatLogs';
import { getStreamingReply, subscribeToStreamingReply } from '../hooks/streamingReplyStore';
import { useEscapeLayer } from '../hooks/useEscapeLayer';
import { ChatHealthBars } from './ChatHealthBars';
import { CosmicChatInspectorRail, extractAttachedDocs } from './CosmicChatInspectorRail';
import { ExpandableFileDiffs } from './ExpandableFileDiffs';
import { MarkdownPreview } from './MarkdownPreview';
import { TurnActivityTimeline } from './TurnActivityTimeline';
import { attachmentDisplayName } from '../engine/attachmentName';
import { OlderTurnsButton } from './OlderTurnsButton';
import { agentLine } from '../engine/agentLine';

const PINNED_TURNS_KEY = 'rat_pinned_turns_v1';

function readPinnedTurnsMap(): Record<string, string[]> {
  try {
    const raw = window.localStorage.getItem(PINNED_TURNS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as Record<string, string[]>;
  } catch {
    return {};
  }
}

function writePinnedTurnsMap(map: Record<string, string[]>): void {
  try {
    window.localStorage.setItem(PINNED_TURNS_KEY, JSON.stringify(map));
  } catch {
    // ignore storage quota/privacy errors
  }
}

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
  sidebarCollapsed: boolean;
  chatIsNarrow: boolean;
  showPinnedRail: boolean;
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
  onOpenSidebar: () => void;
  inactive?: boolean;
  onFreshChat: () => void;
  /** Reads the turns before the first one shown, when a long chat has older ones. */
  onLoadOlder?: () => void;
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
        name: attachmentDisplayName(base),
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

function getStatusPill(status: WorkNode['status']): { label: string; className: string; dotClass?: string } {
  switch (status) {
    case 'running':
      return {
        label: 'Running',
        className: 'border-[var(--accent)]/45 bg-[var(--accent)]/12 text-[var(--accent)]',
        dotClass: 'bg-[var(--accent)] animate-pulse',
      };
    case 'needs_you':
      return {
        label: 'Needs you',
        className: 'border-[var(--warning)]/50 bg-[var(--warning)]/15 text-[var(--warning)]',
        dotClass: 'bg-[var(--warning)]',
      };
    case 'red':
      return {
        label: 'Failed',
        className: 'border-[var(--danger)]/50 bg-[var(--danger)]/15 text-[var(--danger)]',
        dotClass: 'bg-[var(--danger)]',
      };
    case 'proven':
      return {
        label: 'Tests confirm it',
        className: 'border-[var(--ok)]/45 bg-[var(--ok)]/12 text-[var(--ok)]',
      };
    case 'done':
      return {
        label: 'Done',
        className: 'border-[var(--ok)]/45 bg-[var(--ok)]/12 text-[var(--ok)]',
      };
    case 'pinned':
      return {
        label: 'Pinned',
        className: 'border-[var(--border)] bg-[var(--bg-subtle)] text-[var(--ink-secondary)]',
      };
    default:
      return {
        label: 'Queued',
        className: 'border-[var(--border)] bg-[var(--bg-subtle)] text-[var(--muted)]',
      };
  }
}

export const DeepChatSheet = memo(function DeepChatSheet({
  node,
  repoId,
  repoLabel,
  cachedLog,
  keptTurns,
  turnNote,
  sidebarCollapsed,
  chatIsNarrow,
  showPinnedRail,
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
  onOpenSidebar,
  inactive,
  onFreshChat,
  onLoadOlder,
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
  const streamingReplyId = useMemo(() => {
    const log = node.rawLog ?? [];
    for (let i = log.length - 1; i >= 0; i--) {
      if (log[i].role === 'assistant' && getStreamingReply(log[i].id) !== undefined && log[i].content !== 'Waiting for another step to finish…') return log[i].id;
    }
    return [...log].reverse().find((entry) => entry.role === 'assistant')?.id ?? null;
  }, [node.rawLog]);
  const subscribeToReply = useCallback(
    (listener: () => void) => subscribeToStreamingReply(streamingReplyId, listener),
    [streamingReplyId]
  );
  const getReplySnapshot = useCallback(
    () => getStreamingReply(streamingReplyId),
    [streamingReplyId]
  );
  const streamingText = useSyncExternalStore(subscribeToReply, getReplySnapshot, () => undefined);
  const chatNode = useMemo(() => {
    if (!streamingReplyId || streamingText === undefined) return node;
    const rawLog = [...(node.rawLog ?? [])];
    const replyIndex = rawLog.findIndex((entry) => entry.id === streamingReplyId);
    if (replyIndex < 0) return node;
    rawLog[replyIndex] = {
      ...rawLog[replyIndex],
      content: withoutNameLine(streamingText),
    };
    return { ...node, rawLog };
  }, [node, streamingReplyId, streamingText]);
  const messages = useMemo(
    () => chatMessages(chatNode, cachedLog?.messages ?? [], keptTurns),
    [cachedLog?.messages, chatNode, keptTurns]
  );
  const effectiveDiff = node.diff || cachedLog?.latestDiff;
  const hasPerMessageDiff = useMemo(
    () => messages.some((m) => m.diff && m.diff.trim()),
    [messages]
  );

  const localAsideRef = useRef<HTMLElement | null>(null);
  const internalScrollRef = useRef<HTMLDivElement | null>(null);
  const findInputRef = useRef<HTMLInputElement | null>(null);
  const turnRefsRef = useRef<Map<string, HTMLElement>>(new Map());
  const isNearBottomRef = useRef(true);
  const lastNodeIdRef = useRef<string | null>(null);
  const [showJumpLatest, setShowJumpLatest] = useState(false);

  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [findCursor, setFindCursor] = useState(0);
  const [inspectorDrawerOpen, setInspectorDrawerOpen] = useState(false);

  const [copiedTurnId, setCopiedTurnId] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  const [pinnedTurnIds, setPinnedTurnIds] = useState<string[]>(() => readPinnedTurnsMap()[node.id] ?? []);
  const [jumpedTurnId, setJumpedTurnId] = useState<string | null>(null);
  const jumpTimerRef = useRef<number | null>(null);
  const turnCursorRef = useRef<number>(-1);

  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const effectiveDiffRef = useRef(effectiveDiff);
  effectiveDiffRef.current = effectiveDiff;

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      if (jumpTimerRef.current !== null) window.clearTimeout(jumpTimerRef.current);
    };
  }, []);

  const setMergedAsideRef = useCallback(
    (el: HTMLElement | null) => {
      localAsideRef.current = el;
      if (asideRef) {
        (asideRef as React.MutableRefObject<HTMLElement | null>).current = el;
      }
    },
    [asideRef]
  );

  const setMergedScrollRef = useCallback(
    (el: HTMLDivElement | null) => {
      internalScrollRef.current = el;
      if (chatScrollRef) {
        (chatScrollRef as React.MutableRefObject<HTMLDivElement | null>).current = el;
      }
    },
    [chatScrollRef]
  );

  const setTurnRef = useCallback((id: string, el: HTMLElement | null) => {
    if (el) turnRefsRef.current.set(id, el);
    else turnRefsRef.current.delete(id);
  }, []);

  // Reset find, drawer, jump cursor & pinned list when switching chats
  useEffect(() => {
    setFindOpen(false);
    setFindQuery('');
    setFindCursor(0);
    setInspectorDrawerOpen(false);
    setJumpedTurnId(null);
    turnCursorRef.current = -1;
    setPinnedTurnIds(readPinnedTurnsMap()[node.id] ?? []);
    turnRefsRef.current.clear();
  }, [node.id]);

  const scrollToTurnById = useCallback((turnId: string) => {
    const el = turnRefsRef.current.get(turnId);
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setJumpedTurnId(turnId);
    if (jumpTimerRef.current !== null) window.clearTimeout(jumpTimerRef.current);
    jumpTimerRef.current = window.setTimeout(() => {
      setJumpedTurnId((cur) => (cur === turnId ? null : cur));
    }, 1200);
  }, []);

  const togglePinTurn = useCallback(
    (turnId: string) => {
      setPinnedTurnIds((prev) => {
        const next = prev.includes(turnId) ? prev.filter((id) => id !== turnId) : [...prev, turnId];
        const map = readPinnedTurnsMap();
        if (next.length > 0) map[node.id] = next;
        else delete map[node.id];
        writePinnedTurnsMap(map);
        return next;
      });
    },
    [node.id]
  );

  // Keyboard shortcuts: j / k jumps smoothly to next / previous turn when not typing
  useEffect(() => {
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const key = e.key.toLowerCase();
      if (key !== 'j' && key !== 'k') return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable) return;
      const list = messagesRef.current.filter((m) => m.by !== 'rat');
      if (list.length === 0) return;
      e.preventDefault();
      const delta = key === 'j' ? 1 : -1;
      const cur = turnCursorRef.current;
      const nextIdx = cur < 0 ? (delta > 0 ? 0 : list.length - 1) : (cur + delta + list.length) % list.length;
      turnCursorRef.current = nextIdx;
      scrollToTurnById(list[nextIdx].id);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [scrollToTurnById]);

  // Auto-close slide-over drawer when viewport widens enough for the pinned rail
  useEffect(() => {
    if (showPinnedRail && inspectorDrawerOpen) setInspectorDrawerOpen(false);
  }, [inspectorDrawerOpen, showPinnedRail]);

  // Close inspector drawer on Escape before dismissing the whole chat sheet
  useEscapeLayer(inspectorDrawerOpen, ESCAPE_PRIORITY.inspectorDrawer, () => {
    setInspectorDrawerOpen(false);
  });

  // Scoped Cmd/Ctrl + F inside the chat sheet
  useEffect(() => {
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'f') return;
      const aside = localAsideRef.current;
      if (!aside) return;
      const active = document.activeElement;
      const target = e.target as Node | null;
      const inside =
        (active && aside.contains(active)) ||
        (target && aside.contains(target)) ||
        active === document.body ||
        active === document.documentElement;
      if (!inside) return;
      e.preventDefault();
      e.stopPropagation();
      setFindOpen(true);
      window.requestAnimationFrame(() => {
        findInputRef.current?.focus();
        findInputRef.current?.select();
      });
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, []);

  const findMatches = useMemo(() => {
    const q = findQuery.trim().toLowerCase();
    if (!findOpen || !q) return [] as string[];
    const hits: string[] = [];
    for (const entry of messages) {
      let haystack = '';
      if (entry.by === 'rat') {
        haystack = `${entry.content ?? ''} ${entry.detail ?? ''}`;
      } else if (entry.role === 'user') {
        haystack = ownWords(entry.content, node.repoId);
      } else {
        haystack = withoutGraphBlocks(entry.content);
      }
      if (haystack.toLowerCase().includes(q)) hits.push(entry.id);
    }
    return hits;
  }, [findOpen, findQuery, messages, node.repoId]);

  const findMatchSet = useMemo(() => new Set(findMatches), [findMatches]);
  const safeFindCursor =
    findMatches.length > 0 ? ((findCursor % findMatches.length) + findMatches.length) % findMatches.length : 0;
  const activeMatchId = findOpen && findQuery.trim() ? (findMatches[safeFindCursor] ?? null) : null;

  useEffect(() => {
    setFindCursor(0);
  }, [findQuery]);

  useEffect(() => {
    if (!activeMatchId) return;
    const el = turnRefsRef.current.get(activeMatchId);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [activeMatchId, safeFindCursor]);

  const stepFindMatch = useCallback(
    (delta: number) => {
      if (findMatches.length === 0) return;
      setFindCursor((prev) => (prev + delta + findMatches.length) % findMatches.length);
    },
    [findMatches.length]
  );

  const handleOpenMarkdownFile = useCallback(
    (filePath: string) => {
      const matched = messagesRef.current.find(
        (m) => m.diff && m.diff.trim() && (m.content.includes(filePath) || m.diff.includes(filePath))
      );
      onOpenArtifact({
        filePath,
        project: repoId,
        diffText: matched?.diff || effectiveDiffRef.current,
      });
    },
    [onOpenArtifact, repoId]
  );

  const handleCopyTurn = useCallback((turnId: string, text: string) => {
    if (!text) return;
    void navigator.clipboard?.writeText(text).then(() => {
      setCopiedTurnId(turnId);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopiedTurnId(null), 1500);
    });
  }, []);

  const handleTranscriptScroll = useCallback(() => {
    const el = internalScrollRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    const near = distance < 120;
    isNearBottomRef.current = near;
    setShowJumpLatest((prev) => (prev === !near ? prev : !near));
  }, []);

  const scrollToLatest = useCallback((behavior: ScrollBehavior = 'smooth') => {
    const el = internalScrollRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior });
    isNearBottomRef.current = true;
    setShowJumpLatest(false);
  }, []);

  const lastMessageSig = useMemo(() => {
    const last = messages[messages.length - 1];
    return `${messages.length}:${last?.id ?? ''}:${last?.content.length ?? 0}:${node.status}`;
  }, [messages, node.status]);

  // "Older turns": the page goes in front; keep the turn the user was looking at where it was.
  const olderRestoreRef = useRef<{ nodeId: string; firstId: string | undefined; fromBottom: number } | null>(null);
  const skipAutoScrollRef = useRef(false);
  const olderTurns = cachedLog?.firstTurn ?? 0;
  const loadingOlder = Boolean(cachedLog?.loadingOlder);
  const handleLoadOlder = useCallback(() => {
    const el = internalScrollRef.current;
    if (!onLoadOlder || loadingOlder) return;
    olderRestoreRef.current = {
      nodeId: node.id,
      firstId: messagesRef.current[0]?.id,
      fromBottom: el ? el.scrollHeight - el.scrollTop : 0,
    };
    onLoadOlder();
  }, [loadingOlder, node.id, onLoadOlder]);
  useLayoutEffect(() => {
    const pending = olderRestoreRef.current;
    if (!pending) return;
    if (pending.nodeId !== node.id) {
      olderRestoreRef.current = null;
      return;
    }
    const el = internalScrollRef.current;
    if (messages[0]?.id !== pending.firstId) {
      olderRestoreRef.current = null;
      if (el) {
        el.scrollTop = el.scrollHeight - pending.fromBottom;
        skipAutoScrollRef.current = true;
      }
    } else if (!loadingOlder) {
      olderRestoreRef.current = null; // nothing came
    }
  }, [loadingOlder, messages, node.id]);

  // Smart auto-scroll: snap to bottom on chat change; follow stream only when already near bottom.
  useEffect(() => {
    const el = internalScrollRef.current;
    if (!el) return;
    if (skipAutoScrollRef.current && lastNodeIdRef.current === node.id) {
      skipAutoScrollRef.current = false; // older turns went in front: nothing new at the bottom
      return;
    }
    skipAutoScrollRef.current = false;
    if (lastNodeIdRef.current !== node.id) {
      lastNodeIdRef.current = node.id;
      isNearBottomRef.current = true;
      setShowJumpLatest(false);
      el.scrollTop = el.scrollHeight;
      return;
    }
    if (isNearBottomRef.current) {
      el.scrollTop = el.scrollHeight;
      setShowJumpLatest(false);
    } else {
      setShowJumpLatest(true);
    }
  }, [lastMessageSig, node.id]);

  const madeRef = useRef(cachedLog?.made);
  madeRef.current = cachedLog?.made;

  const handleForkLatest = useCallback(() => {
    const msgs = messagesRef.current;
    const lastTurn: RawLogEntry =
      msgs[msgs.length - 1] ?? {
        id: `seed-${node.id}`,
        role: 'assistant',
        agent: node.agent,
        content: node.summary || node.title,
      };
    onForkFromTurn(node, lastTurn);
  }, [node, onForkFromTurn]);

  const handlePreviewFile = useCallback(
    (filePath: string, diffText?: string) => {
      onOpenArtifact({
        filePath,
        project: repoId,
        diffText,
        compareInputs: madeRef.current?.some((f) => f.path === filePath)
          ? extractAttachedDocs(messagesRef.current, repoId)
              .map((d) => d.path)
              .filter((p) => /\.docx?$/i.test(p))
          : undefined,
      });
    },
    [onOpenArtifact, repoId]
  );

  // Single-source-of-truth geometry: mainPane NEVER extends under the pinned right rail
  const leftRailOffset = sidebarCollapsed ? 0 : 220;
  const readingMaxWidthClass = chatExpanded ? 'max-w-[920px]' : 'max-w-[680px]';
  const statusPill = getStatusPill(node.status);
  const inspectorArtifactCount =
    node.files.length + (cachedLog?.made?.length ?? 0) + extractAttachedDocs(messages, repoId).length;

  const mainPaneStyle = useMemo(() => {
    const isDesktop = viewportWidth >= 768;
    if (!isDesktop) {
      return { background: 'color-mix(in srgb, var(--bg) 96%, transparent)', backdropFilter: 'blur(10px)' };
    }
    const reservedRight = showPinnedRail ? railWidthPx + stage.rightInset * 2 : 0;
    const avail = Math.max(320, viewportWidth - leftRailOffset - reservedRight);
    return {
      left: `${leftRailOffset}px`,
      width: `${avail}px`,
      background: 'transparent',
    };
  }, [leftRailOffset, railWidthPx, showPinnedRail, stage.rightInset, viewportWidth]);

  return (
    <aside
      key={node.id}
      ref={setMergedAsideRef}
      aria-label="Chat"
      inert={inactive}
      data-testid="node-inspector-sheet"
      className={`rat-zoom-in pointer-events-none absolute inset-0 ${inspectorDrawerOpen ? 'z-[45]' : 'z-30'} flex items-stretch justify-center text-[var(--ink)] md:justify-start`}
    >
      <div
        className="pointer-events-auto relative flex h-full min-h-0 w-full flex-col overflow-hidden transition-[left,width] duration-200 md:absolute md:inset-y-0"
        style={mainPaneStyle}
      >
        {/* Header with Back-to-Map breadcrumb & Status Pill */}
        <div
          className={`rat-chat-header mx-auto flex w-full ${readingMaxWidthClass} shrink-0 flex-col gap-1 px-4 sm:px-6 pt-3 pb-2 transition-[max-width] duration-200`}
        >
          <div className="flex items-center gap-2">
            <button type="button" aria-label="Show sidebar" onClick={onOpenSidebar} className={`h-8 w-8 shrink-0 items-center justify-center rounded-[6px] hover:bg-[var(--bg-hover)] ${sidebarCollapsed ? 'flex' : 'flex md:hidden'}`}>
              <PanelLeftOpen className="h-4 w-4" />
            </button>
            <button
              type="button"
              data-testid="chat-back-to-map-btn"
              title="Back to map (Esc)"
              onClick={onClose}
              className="inline-flex items-center gap-1 rounded-[5px] px-1.5 py-0.5 text-[11.5px] font-medium text-[var(--muted)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)] cursor-pointer"
            >
              <span aria-hidden="true">←</span>
              <span className="max-w-[180px] truncate">{repoLabel}</span>
            </button>
            <span
              data-testid="chat-status-pill"
              className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 font-mono text-[10.5px] font-medium uppercase tracking-[0.06em] ${statusPill.className}`}
            >
              {statusPill.dotClass && (
                <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${statusPill.dotClass}`} />
              )}
              {statusPill.label}
            </span>
          </div>
          <div className="flex w-full items-center justify-between gap-1.5">
            <div className="min-w-0 flex-1 pr-1">
              <h2
                title={agentLine(node)}
                className="truncate text-[14.5px] font-semibold leading-snug text-[var(--ink)]"
              >
                {agentLine(node)}
              </h2>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {!node.isCollapsedStack && (
                <button
                  type="button"
                  aria-label="More chat actions"
                  data-testid="inspector-more-btn"
                  onClick={(e) => onOpenMoreMenu(e, node)}
                  className="inline-flex h-7 items-center justify-center rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-2 text-[12.5px] leading-none text-[var(--ink-secondary)] hover:border-[var(--ink-secondary)] hover:text-[var(--ink)] cursor-pointer"
                >
                  ⋯
                </button>
              )}
              <button
                type="button"
                aria-label="Find in chat"
                data-testid="chat-find-toggle-btn"
                title="Find in chat (⌘F)"
                onClick={() => {
                  setFindOpen((open) => {
                    const next = !open;
                    if (next) {
                      window.requestAnimationFrame(() => {
                        findInputRef.current?.focus();
                        findInputRef.current?.select();
                      });
                    }
                    return next;
                  });
                }}
                className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[6px] cursor-pointer transition-colors ${
                  findOpen
                    ? 'bg-[var(--bg-hover)] text-[var(--accent)]'
                    : 'text-[var(--muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)]'
                }`}
              >
                <Search className="h-3.5 w-3.5" />
              </button>
              {!showPinnedRail && (
                <button
                  type="button"
                  aria-label="Toggle chat inspector panel"
                  aria-expanded={inspectorDrawerOpen}
                  data-testid="inspector-rail-toggle-btn"
                  title="Chat details & files"
                  onClick={() => setInspectorDrawerOpen((v) => !v)}
                  className={`inline-flex h-7 items-center justify-center gap-1 rounded-[6px] border px-2 text-[11.5px] font-medium cursor-pointer transition-colors ${
                    inspectorDrawerOpen
                      ? 'border-[var(--accent)]/60 bg-[var(--bg-hover)] text-[var(--ink)]'
                      : 'border-[var(--border)] bg-[var(--bg)] text-[var(--ink-secondary)] hover:border-[var(--ink-secondary)] hover:text-[var(--ink)]'
                  }`}
                >
                  <PanelRight className="h-3.5 w-3.5" />
                  {inspectorArtifactCount > 0 && (
                    <span className="font-mono text-[10.5px] tabular-nums">{inspectorArtifactCount}</span>
                  )}
                </button>
              )}
              <button
                type="button"
                aria-label={chatExpanded ? 'Exit wide reading mode' : 'Expand reading width'}
                data-testid="inspector-expand-btn"
                title={chatExpanded ? 'Standard width (680px)' : 'Wide reading mode (920px)'}
                onClick={onToggleExpanded}
                className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[6px] text-[12.5px] cursor-pointer transition-colors ${
                  chatExpanded
                    ? 'bg-[var(--bg-hover)] text-[var(--ink)]'
                    : 'text-[var(--muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)]'
                }`}
              >
                {chatExpanded ? '⤡' : '⤢'}
              </button>
              <button
                type="button"
                aria-label="Close chat" title="Close chat (Esc)"
                data-testid="inspector-close-btn"
                onClick={onClose}
                className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[6px] text-[16px] leading-none text-[var(--muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)] cursor-pointer"
              >
                ×
              </button>
            </div>
          </div>

          {findOpen && (
            <div
              data-testid="chat-find-bar"
              className="mt-1 flex items-center gap-1.5 rounded-[8px] border border-[var(--border)] bg-[var(--bg-subtle)] px-2.5 py-1 text-[12px]"
            >
              <Search className="h-3.5 w-3.5 shrink-0 text-[var(--muted)]" />
              <input
                ref={findInputRef}
                type="text"
                aria-label="Find text in this chat"
                data-testid="chat-find-input"
                value={findQuery}
                onChange={(e) => setFindQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    setFindOpen(false);
                    return;
                  }
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    e.stopPropagation();
                    stepFindMatch(e.shiftKey ? -1 : 1);
                  }
                }}
                placeholder="Find in chat…"
                className="min-w-0 flex-1 bg-transparent text-[12.5px] text-[var(--ink)] placeholder:text-[var(--muted)] outline-none"
              />
              {findQuery.trim() && (
                <span
                  data-testid="chat-find-count"
                  className="shrink-0 font-mono text-[11px] tabular-nums text-[var(--muted)]"
                >
                  {findMatches.length > 0 ? `${safeFindCursor + 1} / ${findMatches.length}` : '0 matches'}
                </span>
              )}
              <button
                type="button"
                aria-label="Previous match"
                title="Previous match (Shift+Enter)"
                disabled={findMatches.length === 0}
                onClick={() => stepFindMatch(-1)}
                className="rounded p-0.5 text-[var(--muted)] hover:bg-[var(--bg)] hover:text-[var(--ink)] disabled:opacity-40 cursor-pointer"
              >
                <ChevronUp className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                aria-label="Next match"
                title="Next match (Enter)"
                disabled={findMatches.length === 0}
                onClick={() => stepFindMatch(1)}
                className="rounded p-0.5 text-[var(--muted)] hover:bg-[var(--bg)] hover:text-[var(--ink)] disabled:opacity-40 cursor-pointer"
              >
                <ChevronDown className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                aria-label="Close find bar"
                title="Close find (Esc)"
                onClick={() => setFindOpen(false)}
                className="rounded p-0.5 text-[var(--muted)] hover:bg-[var(--bg)] hover:text-[var(--ink)] cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {pinnedTurnIds.length > 0 && (() => {
            const pinnedEntries = pinnedTurnIds
              .map((id) => messages.find((m) => m.id === id))
              .filter((m): m is RawLogEntry => Boolean(m));
            if (pinnedEntries.length === 0) return null;
            return (
              <div
                data-testid="chat-pinned-turns-strip"
                className="mt-1 flex items-center gap-1.5 overflow-x-auto pb-0.5 [scrollbar-width:none]"
              >
                <span className="inline-flex shrink-0 items-center gap-1 font-mono text-[10.5px] uppercase tracking-wide text-[var(--accent)]">
                  <Pin className="h-3 w-3" />
                  <span>{pinnedEntries.length}</span>
                </span>
                {pinnedEntries.map((pe) => {
                  const preview = deriveCleanNodeTitle(
                    pe.role === 'user' ? ownWords(pe.content, node.repoId) : withoutGraphBlocks(pe.content),
                    pe.role === 'user' ? 'Your turn' : 'Agent turn'
                  );
                  return (
                    <button
                      key={`pin-${pe.id}`}
                      type="button"
                      data-testid={`pinned-turn-jump-${pe.id}`}
                      title={`Jump to pinned turn: ${preview}`}
                      onClick={() => scrollToTurnById(pe.id)}
                      className="max-w-[180px] shrink-0 truncate rounded-full border border-[var(--border)] bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] text-[var(--ink-secondary)] hover:border-[var(--accent)]/60 hover:text-[var(--ink)] cursor-pointer"
                    >
                      {preview}
                    </button>
                  );
                })}
              </div>
            );
          })()}
        </div>

        {/* Narrow viewport quick health/checkpoint summary only when right rail is not pinned */}
        {chatIsNarrow && !showPinnedRail && (
          <details className="max-h-[45vh] shrink-0 overflow-y-auto border-b border-[var(--border)] px-4 sm:px-6 pb-2">
            <summary className="cursor-pointer py-1 text-[12px] text-[var(--muted)] hover:text-[var(--ink)]">
              {cachedLog?.health ? `On track ${cachedLog.health.onTrackPct}%` : 'About this chat'}
            </summary>
            {cachedLog?.health && (
              <ChatHealthBars health={cachedLog.health} busy={assistBusy} onFreshChat={onFreshChat} />
            )}
            {checkpointSlot}
          </details>
        )}

        {/* Scrollable chat body — thin subtle scrollbar & smart auto-scroll */}
        <div className="relative flex min-h-0 flex-1 flex-col">
          <div
            ref={setMergedScrollRef}
            data-testid="deep-chat-scroll"
            onScroll={handleTranscriptScroll}
            className="rat-thin-scroll min-h-0 flex-1 overflow-y-auto px-4 sm:px-6 pt-3 text-[14px] leading-relaxed"
            style={{ paddingBottom: dockHeight + 52 }}
          >
            <div className={`rat-chat-transcript mx-auto w-full ${readingMaxWidthClass} space-y-2.5 transition-[max-width] duration-200`}>
              {cachedLog?.loading && messages.length === 0 ? (
                <p className="text-[12.5px] text-[var(--muted)]">
                  Loading conversation from terminal logs…
                </p>
              ) : (
                <>
                  {olderTurns > 0 && onLoadOlder && (
                    <OlderTurnsButton olderTurns={olderTurns} loading={loadingOlder} onClick={handleLoadOlder} />
                  )}
                  {messages.length > 0 ? (
                    messages.map((entry) => {
                      const isActiveMatch = activeMatchId === entry.id || jumpedTurnId === entry.id;
                      const isOtherMatch = !isActiveMatch && findMatchSet.has(entry.id);
                      const isPinnedTurn = pinnedTurnIds.includes(entry.id);
                      const matchRingClass = isActiveMatch
                        ? 'ring-1 ring-[var(--accent)]'
                        : isOtherMatch
                          ? 'ring-1 ring-[var(--accent)]/40'
                          : '';

                      if (entry.by === 'rat') {
                        return (
                          <details
                            key={entry.id}
                            ref={(el) => setTurnRef(entry.id, el)}
                            data-testid="rat-note"
                            className={`rounded-[6px] py-1 text-center text-[12.5px] text-[var(--muted)] ${matchRingClass}`}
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
                            ref={(el) => setTurnRef(entry.id, el)}
                            className={`group/turn ml-auto flex w-[min(82%,680px)] flex-col items-end gap-1.5 rounded-[16px] py-0.5 ${matchRingClass}`}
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
                            <div
                              className={`min-w-0 rounded-[14px] rounded-br-[4px] border bg-[var(--bg-subtle)] px-3 py-2 text-[var(--ink)] shadow-sm ${
                                isPinnedTurn ? 'border-[var(--accent)]/60' : 'border-[var(--border)]'
                              }`}
                            >
                              <div className="mb-0.5 flex items-center justify-end gap-2 font-mono text-[11px] uppercase tracking-[0.12em] text-[var(--muted)]">
                                <button
                                  type="button"
                                  data-testid={`pin-turn-btn-${entry.id}`}
                                  aria-label={isPinnedTurn ? 'Unpin turn' : 'Pin turn'}
                                  aria-pressed={isPinnedTurn}
                                  title={isPinnedTurn ? 'Unpin turn' : 'Pin turn'}
                                  onClick={() => togglePinTurn(entry.id)}
                                  className={`inline-flex items-center transition-opacity cursor-pointer ${
                                    isPinnedTurn
                                      ? 'text-[var(--accent)] opacity-100'
                                      : 'opacity-0 hover:text-[var(--accent)] group-hover/turn:opacity-100 focus-visible:opacity-100'
                                  }`}
                                >
                                  <Pin className="h-3 w-3" />
                                </button>
                                {!node.isCollapsedStack && (
                                  <button
                                    type="button"
                                    data-testid={`fork-turn-btn-${entry.id}`}
                                    onClick={() => onForkFromTurn(node, entry)}
                                    title="Fork a new child branch from this turn"
                                    className="font-sans text-[11px] normal-case tracking-normal opacity-0 transition-opacity hover:text-[var(--accent)] group-hover/turn:opacity-100 focus-visible:opacity-100 cursor-pointer"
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
                      const isCopied = copiedTurnId === entry.id;

                      return (
                        <div
                          key={entry.id}
                          ref={(el) => setTurnRef(entry.id, el)}
                          className={`group/turn mr-auto flex w-[min(82%,680px)] items-start gap-2 rounded-[16px] py-0.5 text-[var(--ink)] ${matchRingClass}`}
                        >
                          <span
                            className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-[var(--accent)]/40 bg-[var(--accent)]/12 font-mono text-[11px] font-bold text-[var(--accent)]"
                            aria-hidden="true"
                          >
                            {speakerGlyph}
                          </span>
                          <div
                            className={`min-w-0 flex-1 rounded-[14px] rounded-tl-[4px] border bg-[var(--bg)] px-3 py-2 shadow-sm space-y-1.5 ${
                              isPinnedTurn ? 'border-[var(--accent)]/70' : 'border-[var(--border)]'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <details className="group min-w-0 flex-1">
                                <summary className="flex cursor-pointer list-none items-center gap-2 font-mono text-[11px] uppercase tracking-[0.12em] tabular-nums text-[var(--muted)] hover:text-[var(--ink)]">
                                  <span className="font-semibold text-[var(--accent)]">
                                    {agentName(entry.agent || node.agent)}
                                  </span>
                                  {formatTokenCount(entry.tokens) ? <span>· {formatTokenCount(entry.tokens)}</span> : null}
                                  {(typeof entry.checkPassed === 'boolean' || diffLines > 0) && (
                                    <span className="ml-auto normal-case tracking-normal text-[var(--ink-secondary)]">Run details</span>
                                  )}
                                </summary>
                                {(typeof entry.checkPassed === 'boolean' || diffLines > 0) && (
                                  <div className="mt-2 space-y-2 border-t border-[var(--border)] pt-2 text-[11.5px]">
                                    {typeof entry.checkPassed === 'boolean' && (
                                      <p className={entry.checkPassed ? 'text-[var(--ok)]' : 'text-[var(--danger)]'}>
                                        Verification · {entry.checkPassed ? 'passed' : 'failed'}
                                      </p>
                                    )}
                                    {diffLines > 0 && entry.diff && (
                                      <div>
                                        <p className="mb-1 font-medium text-[var(--ink-secondary)]">Diff &amp; files · {diffLines} lines</p>
                                        <ExpandableFileDiffs
                                          nodeId={`${node.id}-${entry.id}`}
                                          files={[]}
                                          diff={entry.diff}
                                          autoExpandFirst={true}
                                          onPreviewFile={handlePreviewFile}
                                        />
                                      </div>
                                    )}
                                  </div>
                                )}
                              </details>
                              <div className="flex shrink-0 items-center gap-2">
                                <button
                                  type="button"
                                  data-testid={`pin-turn-btn-${entry.id}`}
                                  aria-label={isPinnedTurn ? 'Unpin turn' : 'Pin turn'}
                                  aria-pressed={isPinnedTurn}
                                  title={isPinnedTurn ? 'Unpin turn' : 'Pin turn'}
                                  onClick={() => togglePinTurn(entry.id)}
                                  className={`inline-flex items-center transition-opacity cursor-pointer ${
                                    isPinnedTurn
                                      ? 'text-[var(--accent)] opacity-100'
                                      : 'text-[var(--muted)] opacity-0 hover:text-[var(--accent)] group-hover/turn:opacity-100 focus-visible:opacity-100'
                                  }`}
                                >
                                  <Pin className="h-3 w-3" />
                                </button>
                                {cleanBody && (
                                  <button
                                    type="button"
                                    data-testid={`copy-turn-btn-${entry.id}`}
                                    aria-label={isCopied ? 'Copied response' : 'Copy response'}
                                    title={isCopied ? 'Copied!' : 'Copy response'}
                                    onClick={() => handleCopyTurn(entry.id, cleanBody)}
                                    className={`inline-flex items-center gap-1 text-[11px] transition-opacity cursor-pointer ${
                                      isCopied
                                        ? 'text-[var(--ok)] opacity-100'
                                        : 'text-[var(--muted)] opacity-0 hover:text-[var(--ink)] group-hover/turn:opacity-100 focus-visible:opacity-100'
                                    }`}
                                  >
                                    {isCopied ? (
                                      <>
                                        <Check className="h-3 w-3" />
                                        <span>Copied</span>
                                      </>
                                    ) : (
                                      <>
                                        <Copy className="h-3 w-3" />
                                        <span>Copy</span>
                                      </>
                                    )}
                                  </button>
                                )}
                                {!node.isCollapsedStack && (
                                  <button
                                    type="button"
                                    data-testid={`fork-turn-btn-${entry.id}`}
                                    onClick={() => onForkFromTurn(node, entry)}
                                    title="Fork a new child branch from this turn"
                                    className="shrink-0 text-[11px] text-[var(--muted)] opacity-0 transition-opacity hover:text-[var(--accent)] group-hover/turn:opacity-100 focus-visible:opacity-100 cursor-pointer"
                                  >
                                    ⑂ Fork
                                  </button>
                                )}
                              </div>
                            </div>

                            {cleanBody && (
                              <MarkdownPreview
                                content={cleanBody}
                                onOpenFile={handleOpenMarkdownFile}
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
                    <div className="rounded-[12px] border border-[var(--border)] bg-[var(--bg-subtle)]/50 px-5 py-6 text-center">
                      <p className="font-editorial text-[18px] text-[var(--ink-secondary)]">
                        {node.status === 'running' ? 'Agent is working' : node.status === 'queued' ? 'Waiting to start' : 'Ready to begin'}
                      </p>
                      <p className="mt-1 text-[12.5px] text-[var(--muted)]">
                        {node.status === 'running' ? 'The response will appear here as it becomes available.' : node.status === 'queued' ? 'This task will start when the folder is free.' : <>Describe the next step below, drop a file, or type <span className="font-mono text-[var(--ink-secondary)]">/</span> for CLI commands.</>}
                      </p>
                    </div>
                  )}

                  {node.status === 'running' && (
                    <div
                      role="status"
                      data-testid="chat-running-indicator"
                      className="flex items-center justify-between gap-2 rounded-[10px] border border-[var(--accent)]/30 bg-[var(--accent-subtle)] px-3 py-2 text-[12.5px] text-[var(--ink-secondary)]"
                    >
                      <span className="inline-flex items-center gap-2">
                        <span
                          aria-hidden="true"
                          className="h-2 w-2 rounded-full bg-[var(--accent)] animate-pulse"
                        />
                        <span>Working on turn…</span>
                      </span>
                      {onStopTurn && (
                        <button
                          type="button"
                          onClick={() => onStopTurn(node.id)}
                          className="rounded-[5px] border border-[var(--border)] bg-[var(--bg)] px-2 py-0.5 text-[11.5px] font-medium text-[var(--ink-secondary)] hover:border-[var(--danger)] hover:text-[var(--danger)] cursor-pointer"
                        >
                          Stop
                        </button>
                      )}
                    </div>
                  )}

                  {turnNote && (
                    <p role="status" data-testid="turn-note" className="text-[12.5px] text-[var(--danger)]">
                      {messages.at(-1)?.content === turnNote ? '' : `${turnNote.replace(/[.\s]+$/, '')}. `}
                      Your message is back in the box.
                    </p>
                  )}

                  {effectiveDiff && !node.logIsCopy && !hasPerMessageDiff && !showPinnedRail && (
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

          {/* Floating "↓ Latest" / "↓ Streaming…" pill when scrolled above bottom */}
          {showJumpLatest && (
            <button
              type="button"
              data-testid="jump-latest-btn"
              onClick={() => scrollToLatest('smooth')}
              style={{ bottom: dockHeight + 24 }}
              className="pointer-events-auto absolute left-1/2 z-20 -translate-x-1/2 inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--bg)] px-3 py-1 text-[12px] font-medium text-[var(--ink)] shadow-[0_4px_16px_rgba(0,0,0,0.22)] transition-colors hover:border-[var(--accent)] hover:text-[var(--accent)] cursor-pointer"
            >
              {node.status === 'running' ? '↓ Streaming…' : '↓ Latest'}
            </button>
          )}

          {/* Static 48px bottom fade overlay replacing maskImage */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 bottom-0 h-12"
            style={{
              background: 'linear-gradient(to bottom, transparent, color-mix(in srgb, var(--bg) 35%, transparent))',
            }}
          />
        </div>
      </div>

      {/* Dismissible backdrop when right rail opens as a slide-over drawer */}
      {!showPinnedRail && inspectorDrawerOpen && (
        <div
          aria-hidden="true"
          data-testid="inspector-drawer-backdrop"
          onClick={() => setInspectorDrawerOpen(false)}
          className="pointer-events-auto absolute inset-0 z-40 bg-black/45 backdrop-blur-[1px]"
        />
      )}

      {/* Single Unified Cosmic Right Pane — pinned side-by-side on wide screens, slide-over drawer on compact screens */}
      {(showPinnedRail || inspectorDrawerOpen) && (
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
          asDrawer={!showPinnedRail}
          onCloseDrawer={() => setInspectorDrawerOpen(false)}
        />
      )}
    </aside>
  );
});
