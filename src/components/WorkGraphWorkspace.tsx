import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { apiFetch } from '../engine/apiToken';
import {
  clampScale,
  computeCenterOnNodeTransform,
  computePinchTransform,
  computeResponsiveFitViewport,
  computeZoomAroundPoint,
  exceededPanThreshold,
  GRAPH_MAX_SCALE,
  GRAPH_MIN_SCALE_TOUCH,
  type Point2D,
} from '../engine/graphGestures';
import type { ViewportTransform } from '../engine/graphLayout';
import { giveBackDraft, NEW_TASK, setDraft, type ChatDrafts } from '../engine/chatDrafts';
import { buildHarnessDiagnosis, type LineData } from '../engine/line';
import {
  addWorkNodeInOverlay,
  applyArchiveMutationToOverlay,
  applyCollapsedGroups,
  buildBezierPath,
  buildWorkGraphWorkspace,
  buildWorkNodeHandoffPrompt,
  classifyRepoAntiClutter,
  clearRepoPositionsInOverlay,
  collapseGroupsInOverlay,
  collectBinnedItemsAcrossRepos,
  computeDagLayout,
  computeLineageSet,
  createEmptyWorkGraphOverlay,
  defaultWorkStatusForNode,
  mergeArchiveStates,
  deriveCleanNodeTitle,
  deriveDistilledSummary,
  expandStackInOverlay,
  findCollapsibleSettledGroups,
  formatNodeEvidence,
  formatNodeStatusLabel,
  formatShortAge,
  getWaitingNodesAcrossRepos,
  isSettledStatus,
  linkNodesInOverlay,
  NODE_HEIGHT,
  NODE_WIDTH,
  patchWorkNodeInOverlay,
  RANK_STEP_X,
  ROW_STEP_Y,
  searchWorkspaceWithDeepArchive,
  setNodePositionInOverlay,
  splitTaskIntoSubtasks,
  unlinkNodesInOverlay,
  workNodeArchiveKey,
  type ArchiveEntryRecord,
  type ArchiveStateData,
  type ArchiveStateMutation,
  type BoardProjectPayload,
  type LayoutEdge,
  type NodePosition,
  type PositionedNode,
  type RawLogEntry,
  type RepoWorkGraph,
  type ShelvedDisplayItem,
  type SubtaskDraft,
  type WorkGraphOverlay,
  type WorkNode,
} from '../engine/workGraph';
import {
  buildForkedTurnNode,
  clampSplitChatWidth,
  getAdjacentNodeLinks,
  loadSavedSplitChatWidth,
  saveSplitChatWidth,
} from '../engine/workGraphFocus';
import {
  filterRepoNodesForView,
  pickNextAfterResolve,
  resolveTriageQueue,
  type CanvasViewMode,
  type WaitingQueueItem,
} from '../engine/workGraphTriage';
import {
  applySubsystemBrief,
  buildFallbackProjectMap,
  normalizeProjectMapPayload,
  type ProjectMapPayload,
  type ProjectMapSubsystem,
} from '../engine/projectMap';
import {
  buildQuickJumpEntries,
  queueNodeBehindInOverlay,
  resolveCollisionPair,
  type CollisionPair,
  type CollisionRef,
  type QuickJumpEntry,
} from '../engine/workGraphQuickJump';
import {
  createRafTransformScheduler,
  formatCssTransform3d,
  normalizeWheelGesture,
  type RafTransformScheduler,
} from '../engine/canvasViewport';
import {
  applyCollapsedCanvasGroups,
  autoGroupRepoNodesInOverlay,
  computeCanvasGroupFrames,
  createGroupInOverlay,
  deleteGroupInOverlay,
  groupIdFromProxyNodeId,
  renameGroupInOverlay,
  toggleGroupCollapsedInOverlay,
} from '../engine/workGraphGroups';
import {
  buildConfirmedMergeInOverlay,
  type BranchMergeStrategy,
  type CombinedDiffSummary,
} from '../engine/workGraphMerge';
import {
  CLI_EFFORTS,
  CLI_LANES,
  CLI_MODES,
  filterCliCommands,
  parseWorkGraphSlashCommand,
  type CliEffort,
  type CliLane,
  type CliMode,
  type WorkGraphCliCommandDef,
} from '../engine/workGraphCli';
import {
  buildFallbackCapabilityGraph,
  normalizeCapabilityGraphPayload,
  type CapabilityGraphPayload,
  type CapabilityNode,
} from '../engine/capabilityGraph';
import {
  computeUnifiedGraphLayout,
  type PastChat,
  type UnifiedGraphLayout,
} from '../engine/unifiedGraph';
import { SAMPLE_ARCHIVE_ENTRIES, SAMPLE_WORK_GRAPH_REPOS } from '../engine/workGraphSample';
import type { WorkspaceConversation, WorkspaceProject } from '../engine/workspaceStore';
import { BranchMergePanel } from './BranchMergePanel';
import {
  CliControlDrawer,
  type CliDrawerTab,
  type CliLogItem,
} from './CliControlDrawer';
import { CollisionResolverPanel } from './CollisionResolverPanel';
import { AnswerChoices } from './AnswerChoices';
import { AreaCard } from './AreaCard';
import { APP_NAMES, AreaLayer } from './AreaLayer';
import { FirstTaskCard } from './FirstTaskCard';
import { describeDockButton } from '../engine/nextAction';
import { ROOT as MAP_ROOT, type HexNode } from '../engine/hexMap';
import { areasWithWork, type FirstTask } from '../engine/firstTask';
import { chatMessages, ownWords } from '../engine/chatLog';
import { useChatLogs } from '../hooks/useChatLogs';
import { useNextAction } from '../hooks/useNextAction';
import { newChatId, type RepoTurnRequest } from '../engine/repoTurn';
import { patchGraphSnapshot, readGraphSnapshot } from '../engine/graphCache';
import { ExpandableFileDiffs } from './ExpandableFileDiffs';
import { GraphMinimap } from './GraphMinimap';
import { FileText, PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { HexMap } from './HexMap';
import { ChatOrbitView } from './ChatOrbitView';
import { InboxConstellation } from './InboxConstellation';
import { NowPlayingPill } from './NowPlayingPill';
import { CosmicChatInspectorRail, extractAttachedDocs } from './CosmicChatInspectorRail';
import { ArtifactViewer, type ArtifactViewerRequest } from './ArtifactViewer';
import { FieldNoteDrawer } from './FieldNoteDrawer';
import { resolveChatHealth } from '../engine/chatHealth';
import {
  createWikiHistory,
  currentWikiTarget,
  fieldNoteKey,
  pushWikiTarget,
  wikiGoBack,
  wikiGoForward,
  type FieldNoteTarget,
  type WikiHistoryState,
} from '../engine/fieldNotes';
import { useProjectRepoGraph } from '../engine/useProjectRepoGraph';
import { ErrorBoundary } from './ErrorBoundary';
import { ShortcutsModal } from './ShortcutsModal';
import { TurnActivityTimeline } from './TurnActivityTimeline';
import {
  ComposerMentionPopover,
  InboxTemplateStrip,
  extractActiveMentionQuery,
  type MentionCandidate,
} from './ComposerMentionPopover';
import { resolveGlobalShortcut } from '../engine/keyboardShortcuts';
import { applyTheme, readTheme } from '../engine/look';
import { MarkdownPreview } from './MarkdownPreview';
import { ProjectPicker } from './ProjectPicker';
import { PastChatView } from './PastChatView';
import { SlashCommandMenu } from './SlashCommandMenu';
import { WorkGraphQuickSwitcher } from './WorkGraphQuickSwitcher';
import { UsageCard } from './UsageCard';
import { OutOfTurnsNotice } from './OutOfTurnsNotice';
import { ChatHealthBars } from './ChatHealthBars';
import { CheckpointItem } from './CheckpointItem';
import { ModelPicker } from './ModelPicker';
import { SetupLine } from './SetupLine';
import { ChatTree } from './ChatTree';
import { UniverseView } from './UniverseView';
import { chatItems, RECENT_MINUTES, treeRows, type TreeChat, type TreeItem } from '../engine/chatTree';
import { WeaponWheel } from './WeaponWheel';
import { ContextMenu, type ContextMenuState } from './ContextMenu';
import { GithubMetaMap } from './GithubMetaMap';
import { openGraphActions, parseGraphChatActions, summarizeGraphAction, withoutGraphBlocks, type GraphChatAction } from '../engine/graphChatActions';
import { outOfTurns, type UsagePool } from '../engine/usage';
import { agentName, modeAfterSend } from '../engine/turnSetup';

/** A new step: which chat it becomes, and in which repo. */
export type DispatchWorkStep = Omit<RepoTurnRequest, 'project'> & { repoId: string };

export interface WorkGraphWorkspaceProps {
  lineData: LineData;
  boardPayloads?: readonly BoardProjectPayload[];
  archiveState?: ArchiveStateData;
  archiveEntries?: readonly ArchiveEntryRecord[];
  onMutateArchiveState?: (mutation: ArchiveStateMutation) => void | Promise<void>;
  conversations: readonly WorkspaceConversation[];
  projects: readonly WorkspaceProject[];
  usage?: readonly UsagePool[] | null;
  /** A message that never reached its agent; it goes back into the box. */
  undelivered?: { nodeId: string; text: string } | null;
  /** Why the last message of a chat came to nothing, by chat. */
  turnNotes?: Record<string, string>;
  onStopTurn?: (chatId: string) => void;
  onRefreshUsage?: () => void;
  savedOverlay?: WorkGraphOverlay;
  onChangeOverlay: (overlay: WorkGraphOverlay) => void;
  liveAvailable: boolean;
  loading: boolean;
  onRefresh: (opts?: { light?: boolean }) => void;
  onDispatchWorkStep: (params: DispatchWorkStep) => string;
  onAnswerWorkStep: (node: WorkNode, reply: string, lane?: Pick<RepoTurnRequest, 'agent' | 'mode' | 'effort' | 'model'>) => string;
  onSendNodeChat?: (node: WorkNode, message: string, lane?: Pick<RepoTurnRequest, 'agent' | 'mode' | 'effort' | 'model'>) => string;
  onOpenSettings: () => void;
}

interface WireDragState {
  fromId: string;
  startX: number;
  startY: number;
  currWorldX: number;
  currWorldY: number;
  hoverTargetId: string | null;
}

interface PendingSpawnPoint {
  parentId: string;
  x: number;
  y: number;
}

interface ToastState {
  text: string;
  undoOverlay?: WorkGraphOverlay;
  undoLabel?: string;
  onUndo?: () => void;
}

const DOCK_BOTTOM_INSET = 132;
/** The area card (300px) and the space beside it. */
const AREA_CARD_ROOM = 332;
/** Below this zoom the 13.5px step titles are too small to read. */
const READABLE_SCALE = 0.62;

const GRAPH_VIEW_KEY = 'rat_graph_view';
const SENT_FROM_KEY = 'rat_sent_from';
const FLIPPED_ROWS_KEY = 'rat_tree_flipped';

function readLocal(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null; // storage can be blocked by the browser
  }
}

function writeLocal(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // not kept, then
  }
}

/** RAT works on it, here or by itself; chats of the other apps cannot be stopped from here. */
const isAtWork = (n: WorkNode) => !n.source && (n.status === 'running' || (n.status === 'queued' && Boolean(n.queueNote)));
const isWorkingOrWaiting = (n: WorkNode) => n.status === 'running' || n.status === 'needs_you' || n.status === 'queued';
const shownRepoName = (repoId: string) => (repoId === '_inbox' ? 'Inbox' : repoId === 'Github' ? 'Projects' : repoId);

function readFlippedRows(): ReadonlySet<string> {
  try {
    const kept: unknown = JSON.parse(readLocal(FLIPPED_ROWS_KEY) ?? '[]');
    return new Set(Array.isArray(kept) ? kept.filter((k): k is string => typeof k === 'string') : []);
  } catch {
    return new Set();
  }
}

function readSentFrom(): Record<string, string> {
  try {
    const kept: unknown = JSON.parse(readLocal(SENT_FROM_KEY) ?? '{}');
    return kept && typeof kept === 'object' && !Array.isArray(kept) ? (kept as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function statusDotColor(status: WorkNode['status']): string {
  switch (status) {
    case 'needs_you':
      return 'var(--accent)';
    case 'red':
      return 'var(--danger)';
    case 'running':
      return 'var(--ink)'; // the accent is kept for what waits for you
    case 'proven':
      return 'var(--ok)';
    case 'done':
      return '#4E8D68';
    case 'pinned':
      return 'var(--ink-secondary)';
    default:
      return 'var(--muted)';
  }
}

function statusChipBorder(status: WorkNode['status']): string {
  if (status === 'needs_you') return 'border-[1.5px] border-[var(--accent)]';
  if (status === 'red') return 'border-[1.5px] border-[var(--danger)]';
  if (status === 'pinned') return 'border border-dashed border-[var(--ink-secondary)]/55';
  return 'border border-[var(--border)]';
}

const DEEP_CHAT_SCALE = 1.32;
const DEEP_CHAT_CARD_W = Math.round(NODE_WIDTH * DEEP_CHAT_SCALE); // 327
const DEEP_CHAT_CARD_H = Math.round(NODE_HEIGHT * DEEP_CHAT_SCALE); // 121
const DEEP_CHAT_COL_W = 680;
const DEEP_CHAT_GAP = 116;

function computeDeepChatStage(viewportWidth: number, viewportHeight: number) {
  const totalW = DEEP_CHAT_COL_W + DEEP_CHAT_GAP + DEEP_CHAT_CARD_W;
  const fitsComfortably = viewportWidth >= totalW + 48;
  const sideMargin = Math.max(24, Math.round((viewportWidth - totalW) / 2));
  const cardTop = Math.round(Math.max(165, Math.min(290, viewportHeight * 0.28)));
  const panelTop = cardTop + DEEP_CHAT_CARD_H + 12;
  const chatWidth = fitsComfortably
    ? DEEP_CHAT_COL_W
    : Math.max(420, viewportWidth - DEEP_CHAT_CARD_W - 96);
  const rightInset = fitsComfortably ? sideMargin : 24;
  const chatLeft = fitsComfortably ? sideMargin : 24;
  return { cardTop, panelTop, chatLeft, chatWidth, rightInset };
}

export function WorkGraphWorkspace({
  lineData,
  boardPayloads = [],
  archiveState,
  archiveEntries = [],
  onMutateArchiveState,
  conversations,
  projects,
  usage = null,
  undelivered = null,
  turnNotes = {},
  onStopTurn,
  onRefreshUsage,
  savedOverlay,
  onChangeOverlay,
  liveAvailable,
  loading,
  onRefresh,
  onDispatchWorkStep: dispatchStep,
  onAnswerWorkStep: answerStep,
  onSendNodeChat: sendNodeChat,
  onOpenSettings,
}: WorkGraphWorkspaceProps) {
  const [overlay, setOverlay] = useState<WorkGraphOverlay>(
    () => savedOverlay ?? createEmptyWorkGraphOverlay()
  );
  const overlayRef = useRef<WorkGraphOverlay>(overlay);
  overlayRef.current = overlay;

  useEffect(() => {
    if (savedOverlay && savedOverlay !== overlay) {
      overlayRef.current = savedOverlay;
      setOverlay(savedOverlay);
    }
  }, [savedOverlay]);

  // The user's own projects; those RAT only found on the disk are offered when they pick one
  const [justPicked, setJustPicked] = useState<string[]>([]);
  const [picking, setPicking] = useState(false);
  const [previewSample, setPreviewSample] = useState(false);
  const ownLine = useMemo<LineData>(
    () => ({ ...lineData, projects: lineData.projects.filter((p) => p.chosen !== false || justPicked.includes(p.project)) }),
    [justPicked, lineData]
  );
  const hasRealLiveProjects = useMemo(
    () => liveAvailable && ownLine.projects.some((p) => p.project !== '_inbox'),
    [liveAvailable, ownLine.projects]
  );
  const effectiveLive = liveAvailable && hasRealLiveProjects && !previewSample;
  const workspace = useMemo(
    () =>
      buildWorkGraphWorkspace({
        sampleRepos: SAMPLE_WORK_GRAPH_REPOS,
        lineData: ownLine,
        boardPayloads,
        conversations,
        projects,
        liveAvailable: effectiveLive,
        overlay,
      }),
    [ownLine, boardPayloads, conversations, projects, effectiveLive, overlay]
  );

  const effectiveArchiveEntries = useMemo<readonly ArchiveEntryRecord[]>(
    () => (workspace.source === 'sample' ? SAMPLE_ARCHIVE_ENTRIES : archiveEntries),
    [archiveEntries, workspace.source]
  );

  const [activeRepoId, setActiveRepoId] = useState<string>(
    () => {
      const last = readGraphSnapshot()?.activeRepoId;
      return workspace.repos.find((r) => r.repoId === last)?.repoId ?? workspace.repos[0]?.repoId ?? 'rat';
    }
  );
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [inspectedNodeId, setInspectedNodeId] = useState<string | null>(null);
  const [inspectedShelvedKey, setInspectedShelvedKey] = useState<string | null>(null);
  const [activeCollision, setActiveCollision] = useState<CollisionRef | null>(null);
  const [selectedDomainId, setSelectedDomainId] = useState<string | null>(null);
  const [areaCardSide, setAreaCardSide] = useState<'left' | 'right'>('right');
  const [capGraphByRepo, setCapGraphByRepo] = useState<Record<string, CapabilityGraphPayload>>(
    () => readGraphSnapshot()?.capability ?? {}
  );
  const [projectMapByRepo, setProjectMapByRepo] = useState<Record<string, ProjectMapPayload>>({});
  const [briefLoadingId, setBriefLoadingId] = useState<string | null>(null);
  const [quickSwitcherOpen, setQuickSwitcherOpen] = useState(false);
  const [artifactViewer, setArtifactViewer] = useState<ArtifactViewerRequest | null>(null);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [openGhostAnchor, setOpenGhostAnchor] = useState<string | null>(null);
  const [binnedDrawerOpen, setBinnedDrawerOpen] = useState(false);
  const everyNode = useMemo(() => workspace.repos.flatMap((r) => (r.home ? [r.home, ...r.nodes] : r.nodes)), [workspace.repos]);
  const { logs: loadedLogs, kept: keptTurns, load: loadChat } = useChatLogs(liveAvailable, everyNode);
  const [loadedArchiveText, setLoadedArchiveText] = useState<
    Record<string, { content: string; messages?: WorkNode['rawLog']; loading?: boolean }>
  >({});
  // The chat whose checkpoint is unfolded
  const [checkpointFor, setCheckpointFor] = useState<string | null>(null);
  const [liveWatch, setLiveWatch] = useState(false);
  const [canvasViewMode, setCanvasViewMode] = useState<CanvasViewMode>('all');
  const [minimapVisible, setMinimapVisible] = useState(false);
  const [canvasMenuOpen, setCanvasMenuOpen] = useState(false);
  const [canvasSize, setCanvasSize] = useState<{ width: number; height: number }>({
    width: 1080,
    height: 720,
  });
  const [assistBusy, setAssistBusy] = useState<string | null>(null);
  const [zoomRootId, setZoomRootId] = useState<string | null>(null);
  const [splitDrafts, setSplitDrafts] = useState<SubtaskDraft[] | null>(null);
  const [mobileRailOpen, setMobileRailOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('rat-sidebar-collapsed-v1') === '1';
    } catch {
      return false;
    }
  });
  const toggleSidebarCollapsed = useCallback(() => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem('rat-sidebar-collapsed-v1', next ? '1' : '0');
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }, []);
  const [harnessOpen, setHarnessOpen] = useState(false);
  const [loadoutOpen, setLoadoutOpen] = useState(false);
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const closeModelPicker = useCallback(() => setModelPickerOpen(false), []);
  const [chatExpanded, setChatExpanded] = useState(false);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [pinnedChats, setPinnedChats] = useState<string[]>([]);
  const [pinnedPlates, setPinnedPlates] = useState<string[]>([]);
  const [plateTitles, setPlateTitles] = useState<Record<string, string>>({});
  /** Rows of the chat tree that the user folded or unfolded, against how they start. */
  const [flippedRows, setFlippedRows] = useState<ReadonlySet<string>>(readFlippedRows);
  const [fullRows, setFullRows] = useState<ReadonlySet<string>>(new Set());
  /** The project where the next message starts another chat instead of going to the project's own. */
  const [newChatIn, setNewChatIn] = useState<string | null>(null);
  const [showQuietPlates, setShowQuietPlates] = useState(false);
  const [showArchivedChats, setShowArchivedChats] = useState(false);
  const [hiddenRepos, setHiddenRepos] = useState<string[]>(() => {
    try {
      const raw = window.localStorage.getItem('rat_hidden_repos');
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return [];
    }
  });
  const [showHiddenRepos, setShowHiddenRepos] = useState(false);
  const commitOverlayRef = useRef<(updater: (prev: WorkGraphOverlay) => WorkGraphOverlay, toastMessage?: string, allowUndo?: boolean) => void>(() => {});
  const handleBinNodeRef = useRef<(node: WorkNode) => void>(() => {});

  const persistDeskMeta = useCallback(
    (patch: {
      titles?: Record<string, string>;
      pinnedChats?: string[];
      pinnedPlates?: string[];
      hiddenPlates?: string[];
    }) => {
      void apiFetch('/api/rat/chat/meta', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      }).catch(() => {});
    },
    []
  );

  useEffect(() => {
    let cancelled = false;
    void apiFetch('/api/rat/chat/meta')
      .then((r) => (r.ok ? r.json() : null))
      .then(
        (
          d: {
            titles?: Record<string, string>;
            pinnedChats?: string[];
            pinnedPlates?: string[];
            hiddenPlates?: string[];
          } | null
        ) => {
          if (cancelled || !d) return;
          if (d.titles && typeof d.titles === 'object') setPlateTitles(d.titles);
          if (Array.isArray(d.pinnedChats)) setPinnedChats(d.pinnedChats);
          if (Array.isArray(d.pinnedPlates)) setPinnedPlates(d.pinnedPlates);
          if (Array.isArray(d.hiddenPlates)) setHiddenRepos(d.hiddenPlates);
        }
      )
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const toggleHideRepo = useCallback(
    (repoId: string, hide: boolean) => {
      setHiddenRepos((prev) => {
        const next = hide ? Array.from(new Set([...prev, repoId])) : prev.filter((id) => id !== repoId);
        try {
          window.localStorage.setItem('rat_hidden_repos', JSON.stringify(next));
        } catch {
          // ignore storage errors
        }
        persistDeskMeta({ hiddenPlates: next });
        return next;
      });
    },
    [persistDeskMeta]
  );

  const togglePinPlate = useCallback(
    (repoId: string) => {
      setPinnedPlates((prev) => {
        const next = prev.includes(repoId) ? prev.filter((id) => id !== repoId) : [repoId, ...prev];
        persistDeskMeta({ pinnedPlates: next });
        return next;
      });
    },
    [persistDeskMeta]
  );

  const togglePinChat = useCallback(
    (nodeId: string) => {
      setPinnedChats((prev) => {
        const next = prev.includes(nodeId) ? prev.filter((id) => id !== nodeId) : [nodeId, ...prev];
        persistDeskMeta({ pinnedChats: next });
        return next;
      });
    },
    [persistDeskMeta]
  );

  const renamePlate = useCallback(
    (repoId: string, currentName: string) => {
      const nextName = window.prompt('Rename plate:', currentName)?.trim();
      if (!nextName) return;
      setPlateTitles((prev) => {
        const next = { ...prev, [repoId]: nextName };
        persistDeskMeta({ titles: next });
        return next;
      });
      showToast(`Renamed plate to "${nextName}".`);
    },
    [persistDeskMeta]
  );

  const deletePlate = useCallback(
    (repoId: string, displayName: string, nodes: readonly WorkNode[]) => {
      const ok = window.confirm(
        `Remove "${displayName}" from the Desk?\n\nIts ${nodes.length} chat(s) move to the Trash. The repo's own files stay untouched.`
      );
      if (!ok) return;
      for (const n of nodes) {
        handleBinNodeRef.current(n);
        if (n.conversationId) {
          const key = n.conversationId.includes(':')
            ? n.conversationId
            : `rat_state:${n.conversationId}`;
          void apiFetch('/api/rat/archive/delete', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ key, confirm: true }),
          }).catch(() => {});
        }
      }
      setHiddenRepos((prev) => {
        const next = Array.from(new Set([...prev, repoId]));
        try {
          window.localStorage.setItem('rat_hidden_repos', JSON.stringify(next));
        } catch {
          // ignore
        }
        persistDeskMeta({ hiddenPlates: next });
        return next;
      });
      setPinnedPlates((prev) => {
        const next = prev.filter((id) => id !== repoId);
        persistDeskMeta({ pinnedPlates: next });
        return next;
      });
      if (activeRepoIdRef.current === repoId) {
        const fallback = workspace.repos.find((r) => r.repoId !== repoId && !hiddenRepos.includes(r.repoId));
        if (fallback) setActiveRepoId(fallback.repoId);
      }
      showToast(`Deleted plate "${displayName}".`);
    },
    [hiddenRepos, persistDeskMeta, workspace.repos]
  );

  const renameNode = useCallback(
    (node: WorkNode) => {
      const nextTitle = window.prompt('Rename chat:', node.title)?.trim();
      if (!nextTitle || nextTitle === node.title) return;
      commitOverlayRef.current(
        (prev) => patchWorkNodeInOverlay(prev, node.id, { title: nextTitle }),
        `Renamed to "${nextTitle}".`,
        true
      );
    },
    []
  );

  const buildNodeMarkdown = useCallback(
    (node: WorkNode) => {
      const loaded = loadedLogs[node.id]?.messages;
      const msgs = loaded && loaded.length > 0 ? loaded : node.rawLog ?? [];
      const header = `# ${node.title}\n\n- Repo: ${node.repoId}\n- Agent: ${node.agent}\n- Status: ${node.status}\n\n---\n\n`;
      const body = msgs
        .map((m) => `### ${(m as RawLogEntry).by === 'rat' ? 'RAT' : m.role === 'user' ? 'You' : (m as { agent?: string }).agent || node.agent}\n\n${m.content}\n`)
        .join('\n');
      return header + body;
    },
    [loadedLogs]
  );

  const copyNodeMarkdown = useCallback(
    (node: WorkNode) => {
      const md = buildNodeMarkdown(node);
      void navigator.clipboard
        ?.writeText(md)
        .then(() => showToast('Copied chat as Markdown.'))
        .catch(() => showToast('Could not access clipboard.'));
    },
    [buildNodeMarkdown]
  );

  const exportNodeMarkdown = useCallback(
    (node: WorkNode) => {
      const md = buildNodeMarkdown(node);
      const slug = node.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || node.id;
      const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${slug}.md`;
      a.click();
      URL.revokeObjectURL(url);
      showToast(`Exported ${slug}.md`);
    },
    [buildNodeMarkdown]
  );

  const moveNodeToPlate = useCallback(
    (node: WorkNode) => {
      const candidates = workspace.repos
        .filter((r) => r.repoId !== '_inbox' && r.repoId !== 'Github')
        .map((r) => r.repoId);
      const target = window
        .prompt(`Move "${node.title}" to which plate?\n\nAvailable: ${candidates.slice(0, 12).join(', ')}`, candidates[0] || '')
        ?.trim();
      if (!target) return;
      if (!workspace.repos.some((r) => r.repoId === target)) {
        showToast(`Plate "${target}" not found.`);
        return;
      }
      const movedNode: WorkNode = { ...node, repoId: target, parentIds: [] };
      handleBinNodeRef.current(node);
      commitOverlayRef.current(
        (prev) => addWorkNodeInOverlay(prev, movedNode),
        `Moved "${node.title}" → ${target}.`,
        true
      );
      setActiveRepoId(target);
    },
    [workspace.repos]
  );

  const hardDeleteNode = useCallback(
    (node: WorkNode) => {
      const ok = window.confirm(
        `Delete "${node.title}"?\n\nThe chat leaves the Desk and moves to the Trash.`
      );
      if (!ok) return;
      handleBinNodeRef.current(node);
      if (inspectedNodeId === node.id) setInspectedNodeId(null);
      const key = node.archiveKey ?? (node.conversationId?.includes(':')
        ? node.conversationId
        : node.conversationId
          ? `rat_state:${node.conversationId}`
          : null);
      if (key) {
        void apiFetch('/api/rat/archive/delete', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ key, confirm: true }),
        }).catch(() => {});
      }
      showToast(`Deleted "${node.title}".`);
    },
    [inspectedNodeId]
  );
  const [wheelAnchor, setWheelAnchor] = useState<{ x: number; y: number } | null>(null);
  const cursorPosRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const [dockImages, setDockImages] = useState<Array<{ path: string; name: string; preview: string }>>([]);
  const [uploadingImage, setUploadingImage] = useState(false);
  const dockImageInputRef = useRef<HTMLInputElement>(null);
  const [drafts, setDrafts] = useState<ChatDrafts>({});
  const draftKeyRef = useRef(NEW_TASK);
  const setPromptDraft = useCallback(
    (text: string, chatId = draftKeyRef.current) => setDrafts((prev) => setDraft(prev, chatId, text)),
    []
  );
  useEffect(() => {
    if (!undelivered) return;
    const repoId = everyNode.find((n) => n.id === undelivered.nodeId)?.repoId ?? activeRepoId;
    setDrafts((prev) => giveBackDraft(prev, undelivered.nodeId, ownWords(undelivered.text, repoId)));
  }, [undelivered]);
  const [selectedAgent, setSelectedAgent] = useState<CliLane>(() => {
    try {
      const saved = window.localStorage.getItem('rat_selected_agent');
      if (saved) return saved as CliLane;
    } catch {
      // ignore
    }
    return 'agy-gemini';
  });
  const [selectedMode, setSelectedMode] = useState<CliMode>('build');
  const [selectedEffort, setSelectedEffort] = useState<CliEffort>(() => {
    try {
      const saved = window.localStorage.getItem('rat_selected_effort');
      if (saved) return saved as CliEffort;
    } catch {
      // ignore
    }
    return 'high';
  });
  const [selectedModel, setSelectedModel] = useState<string>(() => {
    try {
      return window.localStorage.getItem('rat_selected_model') ?? '';
    } catch {
      return '';
    }
  });
  useEffect(() => {
    try {
      window.localStorage.setItem('rat_selected_agent', selectedAgent);
      window.localStorage.setItem('rat_selected_effort', selectedEffort);
      window.localStorage.setItem('rat_selected_model', selectedModel);
    } catch {
      // ignore
    }
  }, [selectedAgent, selectedEffort, selectedModel]);
  // What the dock shows is what a new step runs with
  const laneSettings = useMemo(
    () => ({ agent: selectedAgent, mode: selectedMode, effort: selectedEffort, model: selectedModel || undefined }),
    [selectedAgent, selectedEffort, selectedMode, selectedModel]
  );
  // Every message goes out through these three; a read-only mode ends with the message it was picked for
  const messageSent = useCallback(<T,>(chat: T): T => {
    setSelectedMode(modeAfterSend);
    return chat;
  }, []);
  const onDispatchWorkStep = useCallback((...a: Parameters<typeof dispatchStep>) => messageSent(dispatchStep(...a)), [dispatchStep, messageSent]);
  const onAnswerWorkStep = useCallback((...a: Parameters<typeof answerStep>) => messageSent(answerStep(...a)), [answerStep, messageSent]);
  const onSendNodeChat = useCallback(
    (...a: Parameters<typeof answerStep>) => messageSent((sendNodeChat ?? answerStep)(...a)),
    [answerStep, messageSent, sendNodeChat]
  );
  const [pendingMergePair, setPendingMergePair] = useState<{
    nodeAId: string;
    nodeBId: string;
  } | null>(null);
  const [cliDrawerOpen, setCliDrawerOpen] = useState(false);
  const [cliDrawerTab, setCliDrawerTab] = useState<CliDrawerTab>('session');
  const [cliLogs, setCliLogs] = useState<CliLogItem[]>([]);
  const [dockSlashIndex, setDockSlashIndex] = useState(0);
  const [editingGroupId, setEditingGroupId] = useState<string | null>(null);
  const [editingGroupTitle, setEditingGroupTitle] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [harnessTab, setHarnessTab] = useState<'loops' | 'status' | 'history'>('loops');
  const [execCache, setExecCache] = useState<Record<string, { text: string; loading?: boolean }>>({});
  const [wireDrag, setWireDrag] = useState<WireDragState | null>(null);
  const [pendingSpawn, setPendingSpawn] = useState<PendingSpawnPoint | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);
  const undoPastRef = useRef<WorkGraphOverlay[]>([]);
  const undoFutureRef = useRef<WorkGraphOverlay[]>([]);

  // Canvas viewport transform + GPU-composited rAF scheduler + live drag preview coordinates
  const [transform, setTransform] = useState<ViewportTransform>({ x: 36, y: 48, scale: 1 });
  const transformRef = useRef<ViewportTransform>(transform);
  transformRef.current = transform;
  const cameraLockedRef = useRef(false);
  cameraLockedRef.current = Boolean(inspectedNodeId);
  const worldLayerRef = useRef<HTMLDivElement | null>(null);
  const rafSchedulerRef = useRef<RafTransformScheduler | null>(null);
  const nodeDragRafRef = useRef<number | null>(null);
  const pendingNodeDragPosRef = useRef<Record<string, NodePosition> | null>(null);
  const [cameraAnimating, setCameraAnimating] = useState(false);
  const [customChatWidthPx, setCustomChatWidthPx] = useState<number | null>(() =>
    loadSavedSplitChatWidth()
  );
  const [isResizingSplit, setIsResizingSplit] = useState(false);
  const [dragPreviewPos, setDragPreviewPos] = useState<Record<string, NodePosition>>({});

  const workspaceContainerRef = useRef<HTMLDivElement | null>(null);
  const inspectorAsideRef = useRef<HTMLElement | null>(null);
  const splitDragRef = useRef<{ startX: number; startWidth: number; pointerId: number } | null>(
    null
  );
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const answerRef = useRef<(node: WorkNode, answer: string) => void>(() => {});
  // The message box, with the answers of a question above it: the graph and the chat keep clear of it
  const [dockHeight, setDockHeight] = useState(DOCK_BOTTOM_INSET);
  const mapRoom = useMemo(() => ({ left: 16, top: 52, right: 16, bottom: dockHeight + 6 }), [dockHeight]);
  const dockObserverRef = useRef<ResizeObserver | null>(null);
  const dockRef = useCallback((el: HTMLDivElement | null) => {
    dockObserverRef.current?.disconnect();
    dockObserverRef.current = null;
    if (!el || typeof ResizeObserver === 'undefined') return;
    dockObserverRef.current = new ResizeObserver(() => setDockHeight(Math.round(el.offsetHeight) + 16));
    dockObserverRef.current.observe(el);
  }, []);
  const promptInputRef = useRef<HTMLTextAreaElement | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const cameraAnimTimerRef = useRef<number | null>(null);
  const prevInspectedNodeIdRef = useRef<string | null>(null);
  const activePointersRef = useRef<Map<number, Point2D>>(new Map());
  const pinchStartRef = useRef<{
    transform: ViewportTransform;
    distance: number;
    midpoint: Point2D;
  } | null>(null);
  const panDragRef = useRef<{
    pointerId: number;
    startClientX: number;
    startClientY: number;
    startTransform: ViewportTransform;
    moved: boolean;
  } | null>(null);
  const nodeDragRef = useRef<{
    nodeId: string;
    pointerId: number;
    startClientX: number;
    startClientY: number;
    startX: number;
    startY: number;
    moved: boolean;
  } | null>(null);
  const suppressNextNodeClickRef = useRef<string | null>(null);
  const pendingCenterNodeIdRef = useRef<string | null>(null);

  const applyTransformToDom = useCallback((next: ViewportTransform) => {
    transformRef.current = next;
    const worldEl = worldLayerRef.current;
    if (worldEl) {
      worldEl.style.transform = formatCssTransform3d(next);
    }
    const canvasEl = canvasRef.current;
    if (canvasEl) {
      const gridStep = Math.max(10, Math.round(22 * next.scale * 100) / 100);
      canvasEl.style.backgroundSize = `${gridStep}px ${gridStep}px`;
      canvasEl.style.backgroundPosition = `${next.x}px ${next.y}px`;
    }
  }, []);

  if (!rafSchedulerRef.current) {
    rafSchedulerRef.current = createRafTransformScheduler({
      onFrame: (next) => applyTransformToDom(next),
      onCommit: (next) => {
        transformRef.current = next;
        setTransform(next);
      },
      commitDebounceMs: 85,
    });
  }

  const commitTransform = useCallback(
    (next: ViewportTransform) => {
      transformRef.current = next;
      rafSchedulerRef.current?.commitNow(next);
    },
    []
  );

  const triggerCameraAnimation = useCallback(() => {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return; // jump straight there
    setCameraAnimating(true);
    if (cameraAnimTimerRef.current) window.clearTimeout(cameraAnimTimerRef.current);
    cameraAnimTimerRef.current = window.setTimeout(() => {
      setCameraAnimating(false);
      cameraAnimTimerRef.current = null;
    }, 320);
  }, []);

  const cancelCameraAnimation = useCallback(() => {
    if (cameraAnimTimerRef.current) {
      window.clearTimeout(cameraAnimTimerRef.current);
      cameraAnimTimerRef.current = null;
    }
    setCameraAnimating(false);
  }, []);

  useEffect(() => {
    const scheduler = rafSchedulerRef.current;
    return () => {
      scheduler?.cancel();
      if (nodeDragRafRef.current !== null) window.cancelAnimationFrame(nodeDragRafRef.current);
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
      if (cameraAnimTimerRef.current) window.clearTimeout(cameraAnimTimerRef.current);
    };
  }, []);

  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const syncSize = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 10 && rect.height > 10) {
        setCanvasSize({ width: Math.round(rect.width), height: Math.round(rect.height) });
      }
    };
    syncSize();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', syncSize);
      return () => window.removeEventListener('resize', syncSize);
    }
    const observer = new ResizeObserver(syncSize);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const showToast = useCallback(
    (
      text: string,
      undoOverlay?: WorkGraphOverlay,
      undoAction?: { label: string; run: () => void }
    ) => {
      setToast({
        text,
        undoOverlay,
        undoLabel: undoAction?.label,
        onUndo: undoAction?.run,
      });
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = window.setTimeout(() => setToast(null), 4600);
    },
    []
  );

  const mutateArchive = useCallback(
    (
      mutation: ArchiveStateMutation,
      toastText?: string,
      undoAction?: { label: string; run: () => void }
    ) => {
      if (onMutateArchiveState) {
        void onMutateArchiveState(mutation);
      } else {
        const next = applyArchiveMutationToOverlay(overlayRef.current, mutation);
        overlayRef.current = next;
        setOverlay(next);
        onChangeOverlay(next);
      }
      if (toastText) {
        showToast(toastText, undefined, undoAction);
      }
    },
    [onChangeOverlay, onMutateArchiveState, showToast]
  );

  const commitOverlay = useCallback(
    (
      updater: (prev: WorkGraphOverlay) => WorkGraphOverlay,
      toastText?: string,
      allowUndo = false
    ) => {
      const prev = overlayRef.current;
      const next = updater(prev);
      if (next === prev) return;
      undoPastRef.current = [...undoPastRef.current.slice(-30), prev];
      undoFutureRef.current = [];
      overlayRef.current = next;
      setOverlay(next);
      onChangeOverlay(next);
      if (toastText) showToast(toastText, allowUndo ? prev : undefined);
    },
    [onChangeOverlay, showToast]
  );

  const handleUndo = useCallback(() => {
    const past = undoPastRef.current;
    if (past.length === 0) return;
    const prev = past[past.length - 1];
    undoPastRef.current = past.slice(0, -1);
    undoFutureRef.current = [...undoFutureRef.current, overlay];
    setOverlay(prev);
    onChangeOverlay(prev);
    showToast('Undid last change.');
  }, [onChangeOverlay, overlay, showToast]);

  const handleRedo = useCallback(() => {
    const future = undoFutureRef.current;
    if (future.length === 0) return;
    const next = future[future.length - 1];
    undoFutureRef.current = future.slice(0, -1);
    undoPastRef.current = [...undoPastRef.current, overlay];
    setOverlay(next);
    onChangeOverlay(next);
    showToast('Redid change.');
  }, [onChangeOverlay, overlay, showToast]);

  const listedRepos = useMemo(
    () => workspace.repos.filter((r) => showHiddenRepos || !hiddenRepos.includes(r.repoId)),
    [hiddenRepos, showHiddenRepos, workspace.repos]
  );
  const showPicker = liveAvailable && picking;
  const foundProjects = useMemo(() => {
    const listed = new Set(listedRepos.map((r) => r.repoId));
    return lineData.projects
      .filter((p) => p.path && p.project !== '_inbox' && !listed.has(p.project))
      .sort((a, b) => (b.touched ?? 0) - (a.touched ?? 0));
  }, [lineData.projects, listedRepos]);
  const activeRepo: RepoWorkGraph = useMemo(() => {
    return (
      listedRepos.find((r) => r.repoId === activeRepoId) ??
      listedRepos[0] ?? {
        repoId: '',
        counts: workspace.totalCounts,
        nodes: [],
      }
    );
  }, [activeRepoId, listedRepos, workspace.totalCounts]);

  const waitingItems = useMemo(
    () => getWaitingNodesAcrossRepos(workspace, archiveState, overlay),
    [archiveState, overlay, workspace]
  );

  const classifiedByRepo = useMemo(() => {
    const map = new Map<string, ReturnType<typeof classifyRepoAntiClutter>>();
    for (const repo of workspace.repos) {
      map.set(
        repo.repoId,
        classifyRepoAntiClutter({
          repo,
          archiveEntries: effectiveArchiveEntries,
          archiveState,
          overlay,
        })
      );
    }
    return map;
  }, [archiveState, effectiveArchiveEntries, overlay, workspace.repos]);

  const repoAntiClutter = useMemo(
    () =>
      classifiedByRepo.get(activeRepo.repoId) ??
      classifyRepoAntiClutter({
        repo: activeRepo,
        archiveEntries: effectiveArchiveEntries,
        archiveState,
        overlay,
      }),
    [activeRepo, archiveState, classifiedByRepo, effectiveArchiveEntries, overlay]
  );

  const binnedItems = useMemo(
    () =>
      collectBinnedItemsAcrossRepos({
        workspace,
        archiveEntries: effectiveArchiveEntries,
        archiveState,
        overlay,
      }),
    [archiveState, effectiveArchiveEntries, overlay, workspace]
  );

  const allShelvedAcrossRepos = useMemo(() => {
    const map = new Map<string, ShelvedDisplayItem>();
    for (const classified of classifiedByRepo.values()) {
      for (const item of classified.allShelvedItems) {
        map.set(item.key, item);
      }
    }
    return map;
  }, [classifiedByRepo]);

  const inspectedShelvedItem = useMemo(
    () => (inspectedShelvedKey ? allShelvedAcrossRepos.get(inspectedShelvedKey) ?? null : null),
    [allShelvedAcrossRepos, inspectedShelvedKey]
  );

  const foregroundCountByRepo = useMemo(() => {
    const counts = new Map<string, { count: number; hasNeedsYou: boolean }>();
    for (const [repoId, classified] of classifiedByRepo.entries()) {
      counts.set(repoId, {
        count: classified.foregroundNodes.length,
        hasNeedsYou: classified.foregroundNodes.some((n) => n.status === 'needs_you'),
      });
    }
    return counts;
  }, [classifiedByRepo]);

  const mergedPositions = useMemo(
    () => ({ ...overlay.positions, ...dragPreviewPos }),
    [overlay.positions, dragPreviewPos]
  );

  const activeBoardCouplings = useMemo(() => {
    const bp = boardPayloads.find(
      (b) => b.project && b.project.toLowerCase() === activeRepo.repoId.toLowerCase()
    );
    return bp?.couplings ?? [];
  }, [activeRepo.repoId, boardPayloads]);

  const userEdgeKeys = useMemo(
    () => new Set(overlay.addedEdges.map((e) => `${e.fromId}->${e.toId}`)),
    [overlay.addedEdges]
  );

  // Foreground tier only (+ optional recursive drill-down when zoomed into a task node)
  const zoomScopedRepoNodes = useMemo(() => {
    const fg = repoAntiClutter.foregroundNodes;
    if (!zoomRootId) return fg;
    const exists = fg.some((n) => n.id === zoomRootId);
    if (!exists) return fg;
    const included = new Set<string>([zoomRootId]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const n of fg) {
        if (!included.has(n.id) && n.parentIds.some((pid) => included.has(pid))) {
          included.add(n.id);
          changed = true;
        }
      }
    }
    return fg.filter((n) => included.has(n.id));
  }, [repoAntiClutter.foregroundNodes, zoomRootId]);

  const frontierFilter = useMemo(
    () =>
      filterRepoNodesForView(
        zoomScopedRepoNodes,
        canvasViewMode,
        inspectedNodeId ? [inspectedNodeId] : []
      ),
    [canvasViewMode, inspectedNodeId, zoomScopedRepoNodes]
  );

  const visibleRepoNodes = frontierFilter.nodes;
  const frontierHiddenCount = frontierFilter.hiddenSettledCount;

  const triageQueue = useMemo(
    () => resolveTriageQueue(waitingItems, inspectedNodeId ?? selectedIds[0] ?? null, activeRepo.repoId),
    [activeRepo.repoId, inspectedNodeId, selectedIds, waitingItems]
  );

  const childCountById = useMemo(() => {
    const counts = new Map<string, number>();
    for (const n of repoAntiClutter.foregroundNodes) {
      for (const pid of n.parentIds) {
        counts.set(pid, (counts.get(pid) ?? 0) + 1);
      }
    }
    return counts;
  }, [repoAntiClutter.foregroundNodes]);

  const zoomBreadcrumb = useMemo(() => {
    if (!zoomRootId) return [] as WorkNode[];
    const byId = new Map(activeRepo.nodes.map((n) => [n.id, n]));
    const trail: WorkNode[] = [];
    const seen = new Set<string>();
    let curr: WorkNode | undefined = byId.get(zoomRootId);
    while (curr && !seen.has(curr.id)) {
      seen.add(curr.id);
      trail.unshift(curr);
      const nextParent = curr.parentIds.find((pid) => byId.has(pid));
      curr = nextParent ? byId.get(nextParent) : undefined;
    }
    return trail;
  }, [activeRepo.nodes, zoomRootId]);

  const collapsibleGroups = useMemo(
    () => findCollapsibleSettledGroups(visibleRepoNodes),
    [visibleRepoNodes]
  );

  const collapsedView = useMemo(
    () => applyCollapsedGroups(visibleRepoNodes, overlay.collapsedGroups ?? []),
    [visibleRepoNodes, overlay.collapsedGroups]
  );

  const activeRepoGroups = useMemo(
    () => (overlay.groups ?? []).filter((g) => g.repoId === activeRepo.repoId),
    [activeRepo.repoId, overlay.groups]
  );

  const groupedDisplayNodes = useMemo(
    () => applyCollapsedCanvasGroups(collapsedView.nodes, activeRepoGroups),
    [activeRepoGroups, collapsedView.nodes]
  );

  const activeRepoHasCollapsed = Object.keys(collapsedView.stackToMembers).length > 0;

  const fallbackCapabilityGraph = useMemo<CapabilityGraphPayload>(
    () => buildFallbackCapabilityGraph(activeRepo.repoId, activeRepo.nodes),
    [activeRepo.nodes, activeRepo.repoId]
  );

  const activeCapabilityGraph = useMemo<CapabilityGraphPayload>(() => {
    const live = capGraphByRepo[activeRepo.repoId];
    if (live && live.available && live.nodes.length > 0) {
      return live;
    }
    // Real areas are on their way: show the steps alone rather than areas guessed from folder names
    if (liveAvailable && !live) return { ...fallbackCapabilityGraph, nodes: [], edges: [] };
    return fallbackCapabilityGraph;
  }, [activeRepo.repoId, capGraphByRepo, fallbackCapabilityGraph, liveAvailable]);

  // Past chats of every app: RAT's archived ones, Claude Code's and Antigravity's
  const pastChats = useMemo<PastChat[]>(
    () =>
      zoomRootId
        ? []
        : repoAntiClutter.allShelvedItems.flatMap((item) => (item.node ? [{ key: item.key, node: item.node }] : [])),
    [repoAntiClutter.allShelvedItems, zoomRootId]
  );
  const areasLoading = liveAvailable && !capGraphByRepo[activeRepo.repoId];
  // Before a project's first step its map would hold only earlier chats: the question comes first, they open from there
  const [pastMapOpenIn, setPastMapOpenIn] = useState<string | null>(null);
  // Separate menus: `chats` = planetary orbits (OrbitMap), `files` = interlocking hexagon map (HexMap), `cards` = legacy card graph
  const [graphView, setGraphView] = useState<'files' | 'chats' | 'cards'>(() => {
    const saved = readLocal(GRAPH_VIEW_KEY);
    if (saved === 'cards') return 'cards';
    if (saved === 'files') return 'files';
    return 'chats';
  });
  const [mapFailedFor, setMapFailedFor] = useState<string | null>(null);
  const [mapPlace, setMapPlace] = useState<HexNode | null>(null);
  const [pickedFilePath, setPickedFilePath] = useState<string | null>(null);
  const [pickedPartId, setPickedPartId] = useState<string | null>(null);
  const [hexResetTick, setHexResetTick] = useState(0);
  const [sentFrom, setSentFrom] = useState<Record<string, string>>(readSentFrom);
  const [fieldNoteOpen, setFieldNoteOpen] = useState(false);
  const [wikiHistory, setWikiHistory] = useState<WikiHistoryState>(() => createWikiHistory());
  const [fieldNoteCache, setFieldNoteCache] = useState<Record<string, string>>({});
  const fieldNoteTarget = currentWikiTarget(wikiHistory);
  const openFieldNote = useCallback((target: FieldNoteTarget) => {
    setWikiHistory((prev) => pushWikiTarget(prev, target));
    setFieldNoteOpen(true);
  }, []);
  const closeFieldNote = useCallback(() => setFieldNoteOpen(false), []);
  useEffect(() => {
    if (!fieldNoteOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setFieldNoteOpen(false);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [fieldNoteOpen]);
  const mapOn =
    graphView !== 'cards' &&
    !showPicker &&
    !zoomRootId &&
    !['', '_inbox', mapFailedFor].includes(activeRepo.repoId) &&
    (activeRepo.repoId !== 'Github' || Boolean(activeRepo.home)); // the sample's Projects has no chat of its own
  const mapChats = useMemo(
    () => [...repoAntiClutter.foregroundNodes.map((node) => ({ node })), ...pastChats.map((p) => ({ node: p.node, pastKey: p.key }))],
    [pastChats, repoAntiClutter.foregroundNodes]
  );
  const fieldNoteRepoId = fieldNoteTarget?.repoId ?? activeRepo.repoId;
  const fieldNoteGraph = useProjectRepoGraph({
    project: fieldNoteOpen && fieldNoteRepoId && fieldNoteRepoId !== '_inbox' && fieldNoteRepoId !== 'Github' ? fieldNoteRepoId : '',
    version: lineData,
    chats: mapChats,
    liveAvailable: effectiveLive,
    explain: false,
  });
  const handleExplainFieldNote = useCallback(
    async (target: FieldNoteTarget, keyFileNames?: string[]) => {
      try {
        const res = await apiFetch('/api/rat/field-note/explain', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            project: target.repoId,
            kind: target.kind,
            path: target.filePath,
            partId: target.partId,
            title: target.label,
            keyFileNames,
          }),
        });
        const data = (await res.json()) as { ok?: boolean; explanation?: string };
        if (data.ok && data.explanation) {
          const k = fieldNoteKey(target);
          setFieldNoteCache((prev) => ({ ...prev, [k]: data.explanation! }));
        }
      } catch {
        showToast('Could not generate explanation right now.');
      }
    },
    [showToast]
  );
  /** The part, file or function one is in on the map; a chat there is one of the picked steps instead. */
  const mapPart = mapOn && mapPlace && mapPlace.kind !== 'chat' && mapPlace.kind !== 'root' ? mapPlace : null;
  useEffect(() => {
    setMapPlace(null);
    setPickedFilePath(null);
  }, [activeRepo.repoId]);
  const beforeFirstTask =
    Boolean(lineData) &&
    activeRepo.repoId !== '_inbox' &&
    activeRepo.repoId !== 'Github' &&
    !zoomRootId &&
    (foregroundCountByRepo.get(activeRepo.repoId)?.count ?? activeRepo.nodes.length) === 0 &&
    pastMapOpenIn !== activeRepo.repoId;
  const pastOnMap = useMemo(() => (beforeFirstTask ? [] : pastChats), [beforeFirstTask, pastChats]);
  const workedAreas = useMemo(
    () => areasWithWork(activeCapabilityGraph.nodes, groupedDisplayNodes, pastOnMap.map((p) => p.node)),
    [activeCapabilityGraph.nodes, groupedDisplayNodes, pastOnMap]
  );

  // Areas and work steps share one layout. A repo without area data yet falls back to steps only.
  const unifiedLayout = useMemo<UnifiedGraphLayout | null>(
    () =>
      workedAreas.length === 0 && (areasLoading || pastOnMap.length === 0 || groupedDisplayNodes.length > 0)
        ? null
        : computeUnifiedGraphLayout({
            domains: workedAreas,
            domainEdges: [], // what imports what is about the code, not about the work
            workNodes: groupedDisplayNodes,
            pastChats: pastOnMap,
            groups: activeRepoGroups,
            customPositions: mergedPositions,
            userEdgeKeys,
            explicitCouplings: activeBoardCouplings,
          }),
    [
      activeBoardCouplings,
      activeRepoGroups,
      areasLoading,
      groupedDisplayNodes,
      mergedPositions,
      pastOnMap,
      userEdgeKeys,
      workedAreas,
    ]
  );

  const layout = useMemo(
    () =>
      unifiedLayout ??
      computeDagLayout(groupedDisplayNodes, mergedPositions, userEdgeKeys, activeBoardCouplings),
    [activeBoardCouplings, groupedDisplayNodes, mergedPositions, unifiedLayout, userEdgeKeys]
  );

  const selectedDomain = useMemo<CapabilityNode | null>(
    () =>
      selectedDomainId
        ? activeCapabilityGraph.nodes.find((d) => d.id === selectedDomainId) ?? null
        : null,
    [activeCapabilityGraph.nodes, selectedDomainId]
  );

  const groupFrames = useMemo(
    () => computeCanvasGroupFrames(activeRepoGroups, layout.nodes),
    [activeRepoGroups, layout.nodes]
  );

  const positionedById = useMemo(
    () => new Map<string, PositionedNode>(layout.nodes.map((p) => [p.node.id, p])),
    [layout.nodes]
  );

  const nodeById = useMemo(
    () => new Map<string, WorkNode>(groupedDisplayNodes.map((n) => [n.id, n])),
    [groupedDisplayNodes]
  );

  const validSelectedIds = useMemo(
    () => selectedIds.filter((id) => nodeById.has(id)),
    [selectedIds, nodeById]
  );

  const selectedNodes = useMemo(
    () =>
      validSelectedIds
        .map((id) => nodeById.get(id))
        .filter((n): n is WorkNode => Boolean(n)),
    [validSelectedIds, nodeById]
  );

  const activeRepoName = plateTitles[activeRepo.repoId] || shownRepoName(activeRepo.repoId);

  const homeChat = activeRepo.home;
  const inspectedNode = useMemo(
    () =>
      !inspectedNodeId
        ? null
        : inspectedNodeId === homeChat?.id
          ? { ...homeChat, title: activeRepoName }
          : nodeById.get(inspectedNodeId) ?? null,
    [activeRepoName, homeChat, inspectedNodeId, nodeById]
  );
  const isHomeOpen = Boolean(inspectedNode) && inspectedNode?.id === homeChat?.id;

  // 0-token Live Auto-Reload: gently polls lightweight line/usage + open chat every 30s when enabled & visible
  // A chat at work in another app does not tell when it ends, so it is looked at again while one is
  const appChatWorks = useMemo(() => everyNode.some((n) => n.source && n.status === 'running'), [everyNode]);
  useEffect(() => {
    if (!liveAvailable) return;
    let left = 0;
    const onSight = () => {
      if (document.visibilityState !== 'visible') left = Date.now();
      else if (left && Date.now() - left > 15_000) onRefresh({ light: true });
    };
    document.addEventListener('visibilitychange', onSight);
    return () => document.removeEventListener('visibilitychange', onSight);
  }, [liveAvailable, onRefresh]);
  useEffect(() => {
    if (!(liveWatch || appChatWorks) || !liveAvailable) return;
    const id = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      if (panDragRef.current || nodeDragRef.current || wireDrag) return;
      onRefresh({ light: true });
      if (inspectedNode) loadChat(inspectedNode, 0);
    }, 30000);
    return () => window.clearInterval(id);
  }, [appChatWorks, inspectedNode, liveAvailable, liveWatch, loadChat, onRefresh, wireDrag]);

  // A smaller chat goes on and ends without this page: while one is at work, look again more often than for the other apps
  const runsElsewhere = useMemo(() => everyNode.some((n) => !n.logIsCopy && isAtWork(n)), [everyNode]);
  const openForLook = useRef(inspectedNode);
  openForLook.current = inspectedNode;
  useEffect(() => {
    if (!runsElsewhere || !liveAvailable) return;
    const id = window.setInterval(() => {
      if (document.visibilityState !== 'visible' || panDragRef.current || nodeDragRef.current) return;
      onRefresh({ light: true });
      if (openForLook.current && !openForLook.current.logIsCopy) loadChat(openForLook.current, 0);
    }, 8000);
    return () => window.clearInterval(id);
  }, [liveAvailable, loadChat, onRefresh, runsElsewhere]);

  // The chat the next message would go to: the open one, or the question picked on the canvas
  const answeredNode =
    inspectedNode ??
    (selectedNodes.length === 1 && selectedNodes[0].status === 'needs_you' ? selectedNodes[0] : null);
  draftKeyRef.current = answeredNode?.id ?? NEW_TASK;
  const promptDraft = drafts[draftKeyRef.current] ?? '';

  // Read the chat as soon as its step is picked, so that it is there when a second click opens it
  const pickedNode = inspectedNode ?? (selectedNodes.length === 1 ? selectedNodes[0] : null);
  const pickedId = pickedNode?.id;
  useEffect(() => {
    if (pickedNode) loadChat(pickedNode);
  }, [pickedId, loadChat]);
  // With nothing typed, the button of a chat whose agent works stops it
  const stoppable = pickedNode && isAtWork(pickedNode) && !promptDraft.trim() && dockImages.length === 0 && Boolean(onStopTurn);
  // A pointer that rests on a chat is about to open it
  const restTimerRef = useRef(0);
  const readOnRest = (node: WorkNode) => ({
    onPointerEnter: () => {
      window.clearTimeout(restTimerRef.current);
      restTimerRef.current = window.setTimeout(() => loadChat(node, 60_000), 90);
    },
    onPointerLeave: () => window.clearTimeout(restTimerRef.current),
  });

  // Lazily fetch external archive transcript (0 tokens) when previewing a live archive entry
  useEffect(() => {
    if (!inspectedShelvedItem) return;
    if (inspectedShelvedItem.content || loadedArchiveText[inspectedShelvedItem.key]) return;
    if (!liveAvailable) return;

    const targetKey = inspectedShelvedItem.key;
    const src = inspectedShelvedItem.source;
    const id = inspectedShelvedItem.entryId;
    setLoadedArchiveText((prev) => ({ ...prev, [targetKey]: { content: '', loading: true } }));
    void (async () => {
      try {
        if (inspectedShelvedItem.node) {
          const chat = await apiFetch(
            `/api/rat/chat?project=${encodeURIComponent(inspectedShelvedItem.repoId)}&chatId=${encodeURIComponent(id)}`
          );
          const data = chat.ok ? ((await chat.json()) as { messages?: WorkNode['rawLog'] }) : {};
          setLoadedArchiveText((prev) => ({
            ...prev,
            [targetKey]: { content: '', messages: data.messages ?? [], loading: false },
          }));
          return;
        }
        const res = await apiFetch(
          `/api/rat/archive/read?source=${encodeURIComponent(src)}&id=${encodeURIComponent(id)}&maxChars=8000`
        );
        if (!res.ok) {
          setLoadedArchiveText((prev) => ({ ...prev, [targetKey]: { content: '', loading: false } }));
          return;
        }
        const data = (await res.json()) as { available?: boolean; content?: string };
        setLoadedArchiveText((prev) => ({
          ...prev,
          [targetKey]: { content: data.available ? data.content || '' : '', loading: false },
        }));
      } catch {
        setLoadedArchiveText((prev) => ({ ...prev, [targetKey]: { content: '', loading: false } }));
      }
    })();
  }, [inspectedShelvedItem, liveAvailable, loadedArchiveText]);

  // --- Shelve / Done / Restore / Bin Actions (Orthogonal State) ---

  const handleShelveNode = useCallback(
    (node: WorkNode) => {
      const key = node.archiveKey ?? workNodeArchiveKey(node.repoId, node.id);
      const fgParent = node.parentIds.find((pid) =>
        repoAntiClutter.foregroundNodes.some((n) => n.id === pid && n.id !== node.id)
      );
      const nextWorkStatus = defaultWorkStatusForNode(node);
      mutateArchive(
        {
          key,
          visibility: 'shelved',
          workStatus: nextWorkStatus,
          relatedNodeId: fgParent ?? null,
          repo: node.repoId,
          title: node.title,
        },
        `Shelved "${node.title}".`,
        {
          label: 'Restore',
          run: () =>
            mutateArchive(
              { key, visibility: 'active', repo: node.repoId, title: node.title },
              `Restored "${node.title}".`
            ),
        }
      );
      setSelectedIds((prev) => prev.filter((id) => id !== node.id));
      if (inspectedNodeId === node.id) setInspectedNodeId(null);
    },
    [inspectedNodeId, mutateArchive, repoAntiClutter.foregroundNodes]
  );

  const handleMarkNodeDone = useCallback(
    (node: WorkNode) => {
      const key = node.archiveKey ?? workNodeArchiveKey(node.repoId, node.id);
      const prevStatus = node.status;
      const prevStep = node.step;
      const prevWorkStatus = defaultWorkStatusForNode(node);
      commitOverlay((prev) =>
        patchWorkNodeInOverlay(prev, node.id, {
          status: 'done',
          step: 'you',
          needsYouQuestion: null,
        })
      );
      mutateArchive(
        {
          key,
          visibility: 'active',
          workStatus: 'done',
          repo: node.repoId,
          title: node.title,
        },
        `Marked "${node.title}" done.`,
        {
          label: 'Undo',
          run: () => {
            commitOverlay((prev) =>
              patchWorkNodeInOverlay(prev, node.id, {
                status: prevStatus,
                step: prevStep,
              })
            );
            mutateArchive({
              key,
              visibility: 'active',
              workStatus: prevWorkStatus,
              repo: node.repoId,
              title: node.title,
            });
          },
        }
      );
    },
    [commitOverlay, mutateArchive]
  );

  const handleBinNode = useCallback(
    (node: WorkNode) => {
      const key = node.archiveKey ?? workNodeArchiveKey(node.repoId, node.id);
      mutateArchive(
        {
          key,
          action: 'bin',
          repo: node.repoId,
          title: node.title,
        },
        `Binned "${node.title}".`,
        {
          label: 'Unbin',
          run: () =>
            mutateArchive(
              { key, action: 'unbin', repo: node.repoId, title: node.title },
              `Unbinned "${node.title}".`
            ),
        }
      );
      setSelectedIds((prev) => prev.filter((id) => id !== node.id));
      if (inspectedNodeId === node.id) setInspectedNodeId(null);
    },
    [inspectedNodeId, mutateArchive]
  );

  const handleRestoreShelvedItem = useCallback(
    (item: ShelvedDisplayItem) => {
      const prevVis = item.visibility;
      const prevWs = item.workStatus;
      mutateArchive(
        {
          key: item.key,
          visibility: 'active',
          workStatus: item.workStatus === 'abandoned' ? 'open' : item.workStatus,
          relatedNodeId: item.relatedNodeId,
          repo: item.repoId,
          title: item.title,
        },
        `Restored "${item.title}".`,
        {
          label: 'Undo',
          run: () =>
            mutateArchive({
              key: item.key,
              visibility: prevVis,
              workStatus: prevWs,
              relatedNodeId: item.relatedNodeId,
              repo: item.repoId,
              title: item.title,
            }),
        }
      );
      setOpenGhostAnchor(null);
      if (inspectedShelvedKey === item.key) setInspectedShelvedKey(null);
      if (item.repoId !== activeRepo.repoId) {
        setActiveRepoId(item.repoId);
      }
    },
    [activeRepo.repoId, inspectedShelvedKey, mutateArchive]
  );

  commitOverlayRef.current = commitOverlay;
  handleBinNodeRef.current = handleBinNode;

  const handleMarkShelvedDone = useCallback(
    (item: ShelvedDisplayItem) => {
      const prevWs = item.workStatus;
      mutateArchive(
        {
          key: item.key,
          visibility: 'shelved',
          workStatus: 'done',
          relatedNodeId: item.relatedNodeId,
          repo: item.repoId,
          title: item.title,
        },
        `Marked "${item.title}" done (moved to Deep archive).`,
        {
          label: 'Undo',
          run: () =>
            mutateArchive({
              key: item.key,
              visibility: 'shelved',
              workStatus: prevWs,
              relatedNodeId: item.relatedNodeId,
              repo: item.repoId,
              title: item.title,
            }),
        }
      );
    },
    [mutateArchive]
  );

  const handleBinShelvedItem = useCallback(
    (item: ShelvedDisplayItem) => {
      mutateArchive(
        {
          key: item.key,
          action: 'bin',
          repo: item.repoId,
          title: item.title,
        },
        `Binned "${item.title}".`,
        {
          label: 'Unbin',
          run: () =>
            mutateArchive(
              { key: item.key, action: 'unbin', repo: item.repoId, title: item.title },
              `Unbinned "${item.title}".`
            ),
        }
      );
      if (inspectedShelvedKey === item.key) setInspectedShelvedKey(null);
    },
    [inspectedShelvedKey, mutateArchive]
  );

  const handleUnbinKey = useCallback(
    (key: string, title: string, repoId: string) => {
      mutateArchive(
        { key, action: 'unbin', repo: repoId, title },
        `Unbinned "${title}".`
      );
    },
    [mutateArchive]
  );

  const lineage = useMemo(
    () => computeLineageSet(collapsedView.nodes, layout.edges, validSelectedIds),
    [collapsedView.nodes, layout.edges, validSelectedIds]
  );

  // Other steps fade only while one is open or several are picked, not for a mere highlight
  const isReading = Boolean(inspectedNodeId) || validSelectedIds.length > 1;

  // --- Viewport Fit & Smooth Center Helpers ---

  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  // Until the user pans or zooms, the camera keeps the graph in view while data arrives.
  const cameraOwnedByUserRef = useRef(false);
  const activeRepoIdRef = useRef(activeRepo.repoId);
  activeRepoIdRef.current = activeRepo.repoId;

  const fitGraphToViewport = useCallback(
    (targetBounds = layout.bounds, animate = false) => {
      const el = canvasRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (rect.width < 10 || rect.height < 10) return;
      const fitted = computeResponsiveFitViewport(targetBounds, rect.width, rect.height, {
        padding: rect.width < 520 ? 20 : 56, // room for the coast around the areas
        minScale: 0.24,
        maxScale: 1.0,
        bottomInset: inspectedNodeId ? 0 : dockHeight,
      });
      if (animate) triggerCameraAnimation();
      commitTransform(fitted);
    },
    [commitTransform, dockHeight, inspectedNodeId, layout.bounds, triggerCameraAnimation]
  );

  const focusOnNode = useCallback(
    (nodeId: string, customLayout = layoutRef.current) => {
      const el = canvasRef.current;
      const pos = customLayout.nodes.find((p) => p.node.id === nodeId);
      if (!el || !pos) return;
      const rect = el.getBoundingClientRect();
      if (rect.width < 10 || rect.height < 10) return;
      // When Deep chat is open, frame the REAL live graph node + chat column together
      // as one centered hero pair (like inspecting a selected character next to dialogue).
      const stage = computeDeepChatStage(rect.width, rect.height);
      const next = {
        scale: DEEP_CHAT_SCALE,
        x: Math.round(rect.width - stage.rightInset - (pos.x + pos.width) * DEEP_CHAT_SCALE),
        y: Math.round(stage.cardTop - pos.y * DEEP_CHAT_SCALE),
      };
      triggerCameraAnimation();
      commitTransform(next);
    },
    [commitTransform, triggerCameraAnimation]
  );

  const unifiedLayoutRef = useRef(unifiedLayout);
  unifiedLayoutRef.current = unifiedLayout;

  // Shows a whole area, whatever its size
  const focusOnDomain = useCallback(
    (domainId: string) => {
      const region = unifiedLayoutRef.current?.regionById[domainId];
      const el = canvasRef.current;
      if (!el || !region) return;
      const rect = el.getBoundingClientRect();
      if (rect.width < 10 || rect.height < 10) return;
      triggerCameraAnimation();
      commitTransform(
        computeResponsiveFitViewport(
          {
            minX: region.x,
            minY: region.y,
            maxX: region.x + region.width,
            maxY: region.y + region.height,
            width: region.width,
            height: region.height,
          },
          rect.width,
          rect.height,
          { padding: 56, minScale: 0.24, maxScale: 1.0, bottomInset: dockHeight }
        )
      );
    },
    [commitTransform, dockHeight, triggerCameraAnimation]
  );

  const openPastChat = useCallback((key: string) => {
    setSelectedDomainId(null);
    setInspectedNodeId(null);
    setSelectedIds([]); // the message box is about no other step meanwhile
    setInspectedShelvedKey(key);
  }, []);

  const handleSelectDomain = useCallback(
    (domainId: string) => {
      setCanvasMenuOpen(false);
      setOpenGhostAnchor(null);
      setInspectedNodeId(null);
      setInspectedShelvedKey(null);
      setActiveCollision(null);
      setPendingMergePair(null);
      setSelectedEdgeId(null);
      setSelectedIds([]);
      setSelectedDomainId(domainId);
      cameraOwnedByUserRef.current = true;
      const box = unifiedLayoutRef.current?.regionById[domainId];
      const view = canvasRef.current?.getBoundingClientRect();
      if (!box || !view) return;
      const onScreen = () => {
        const { x, y, scale } = transformRef.current;
        const left = box.x * scale + x;
        const top = box.y * scale + y;
        return { left, top, right: left + box.width * scale, bottom: top + box.height * scale };
      };
      // The graph moves only for an area that is out of view, such as one picked from a list
      let at = onScreen();
      if (at.left < 0 || at.top < 0 || at.right > view.width || at.bottom > view.height - dockHeight) {
        focusOnDomain(domainId);
        at = onScreen();
      }
      setAreaCardSide(at.right > view.width - AREA_CARD_ROOM && at.left > AREA_CARD_ROOM ? 'left' : 'right');
    },
    [dockHeight, focusOnDomain]
  );

  const centerOnNode = useCallback(
    (nodeId: string, customLayout = layout) => {
      const el = canvasRef.current;
      const pos = customLayout.nodes.find((p) => p.node.id === nodeId);
      if (!el || !pos) return;
      const rect = el.getBoundingClientRect();
      if (rect.width < 10 || rect.height < 10) return;
      const targetScale = clampScale(Math.max(transformRef.current.scale, 0.92), GRAPH_MIN_SCALE_TOUCH, 1.05);
      const next = computeCenterOnNodeTransform({
        nodeX: pos.x,
        nodeY: pos.y,
        nodeWidth: pos.width,
        nodeHeight: pos.height,
        viewportWidth: rect.width,
        viewportHeight: rect.height,
        scale: targetScale,
        bottomInset: inspectedNodeId ? 0 : dockHeight,
      });
      triggerCameraAnimation();
      commitTransform(next);
    },
    [commitTransform, dockHeight, inspectedNodeId, layout, triggerCameraAnimation]
  );

  // The open chat's card stands right above its vitals. Put it there again whenever the window or the graph changes:
  // placed only once, it stayed where it was and the chat covered it
  const openCard = inspectedNodeId ? positionedById.get(inspectedNodeId) : undefined;
  const openCardX = openCard?.x;
  const openCardY = openCard?.y;
  useEffect(() => {
    if (!inspectedNodeId || openCardX === undefined || openCardY === undefined) return;
    const raf = window.requestAnimationFrame(() => focusOnNode(inspectedNodeId, layoutRef.current));
    return () => window.cancelAnimationFrame(raf);
  }, [canvasSize.width, canvasSize.height, focusOnNode, inspectedNodeId, openCardX, openCardY]);

  // Through a ref: a new fit function must not cancel the glide that is about to start
  const fitRef = useRef(fitGraphToViewport);
  fitRef.current = fitGraphToViewport;

  // Ready to type once a chat is open, and glide back to the full graph on close
  useEffect(() => {
    const prevId = prevInspectedNodeIdRef.current;
    if (prevId === inspectedNodeId) return;
    prevInspectedNodeIdRef.current = inspectedNodeId;

    if (inspectedNodeId) {
      let innerRaf = 0;
      const outerRaf = window.requestAnimationFrame(() => {
        innerRaf = window.requestAnimationFrame(() => {
          if (
            typeof window !== 'undefined' &&
            window.matchMedia?.('(pointer: fine)').matches
          ) {
            promptInputRef.current?.focus({ preventScroll: true });
          }
        });
      });
      return () => {
        window.cancelAnimationFrame(outerRaf);
        if (innerRaf) window.cancelAnimationFrame(innerRaf);
      };
    }

    if (prevId && !inspectedNodeId) {
      let innerRaf = 0;
      const outerRaf = window.requestAnimationFrame(() => {
        innerRaf = window.requestAnimationFrame(() => {
          fitRef.current(layoutRef.current.bounds, true);
        });
      });
      return () => {
        window.cancelAnimationFrame(outerRaf);
        if (innerRaf) window.cancelAnimationFrame(innerRaf);
      };
    }
    return undefined;
  }, [inspectedNodeId]);

  // Opening a repo: pick the step that has waited longest, so its question is ready in the dock
  useEffect(() => {
    cameraOwnedByUserRef.current = false;
    setSelectedDomainId(null);
    patchGraphSnapshot({ activeRepoId: activeRepo.repoId });
    if (pendingCenterNodeIdRef.current) return;
    const waiting = activeRepo.nodes
      .filter((n) => n.status === 'needs_you')
      .sort((a, b) => b.updatedMinutesAgo - a.updatedMinutesAgo);
    if (waiting.length > 0) setSelectedIds([waiting[0].id]);
  }, [activeRepo.repoId]);

  // Frame the graph on open and again whenever its size changes, unless the user moved the camera
  const { minX, minY, maxX, maxY } = layout.bounds;
  const framedOnStepRef = useRef(false);
  useEffect(() => {
    if (inspectedNodeId || selectedDomainId || cameraOwnedByUserRef.current) return;
    if (nodeDragRef.current || wireDrag) return;
    const raf = window.requestAnimationFrame(() => {
      const target = pendingCenterNodeIdRef.current;
      if (target && layoutRef.current.nodes.some((p) => p.node.id === target)) {
        pendingCenterNodeIdRef.current = null;
        cameraOwnedByUserRef.current = true;
        centerOnNode(target, layoutRef.current);
        return;
      }
      fitGraphToViewport(layoutRef.current.bounds);
      framedOnStepRef.current = false;
      // A big graph fitted whole is unreadable: go to the step that needs an answer instead.
      const waitingId = selectedIds[0];
      if (transformRef.current.scale < READABLE_SCALE && waitingId) {
        framedOnStepRef.current = true;
        centerOnNode(waitingId, layoutRef.current);
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [activeRepo.repoId, canvasSize.width, canvasSize.height, minX, minY, maxX, maxY]);

  // A question makes the message box taller: move the whole graph clear of it, but not on every line typed into the box
  const questionInDock = answeredNode?.status === 'needs_you' && dockHeight > DOCK_BOTTOM_INSET + 16;
  useEffect(() => {
    if (inspectedNodeId || selectedDomainId || cameraOwnedByUserRef.current || framedOnStepRef.current) return;
    const raf = window.requestAnimationFrame(() => fitRef.current(layoutRef.current.bounds));
    return () => window.cancelAnimationFrame(raf);
  }, [questionInDock]);

  useEffect(() => {
    cameraOwnedByUserRef.current = false;
    const raf = window.requestAnimationFrame(() => {
      fitGraphToViewport(layoutRef.current.bounds, true);
    });
    return () => window.cancelAnimationFrame(raf);
  }, [canvasViewMode]);

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      cursorPosRef.current = { x: e.clientX, y: e.clientY };
    };
    window.addEventListener('mousemove', onMove, { passive: true });
    return () => window.removeEventListener('mousemove', onMove);
  }, []);

  // Global keyboard shortcuts: Cmd/Ctrl+K quick jump, Cmd/Ctrl+1/2/3 view switching, Cmd/Ctrl+/ shortcuts, Escape, Cmd/Ctrl+Z undo/redo
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput =
        target?.tagName === 'TEXTAREA' ||
        target?.tagName === 'INPUT' ||
        target?.tagName === 'SELECT' ||
        target?.isContentEditable;

      const shortcut = resolveGlobalShortcut(
        {
          key: e.key,
          metaKey: e.metaKey,
          ctrlKey: e.ctrlKey,
          shiftKey: e.shiftKey,
          altKey: e.altKey,
          isComposing: e.isComposing,
        },
        { inTextInput: Boolean(inInput) }
      );

      if (shortcut === 'quick_jump') {
        e.preventDefault();
        setQuickSwitcherOpen((prev) => !prev);
        return;
      }

      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'b' && !e.isComposing) {
        e.preventDefault();
        toggleSidebarCollapsed();
        return;
      }

      if (shortcut === 'shortcuts_help') {
        e.preventDefault();
        setShortcutsOpen((prev) => !prev);
        return;
      }

      if (shortcut === 'view_chats') {
        e.preventDefault();
        setInspectedNodeId(null);
        setPickedFilePath(null);
        setPickedPartId(null);
        if (activeRepo.repoId === '_inbox') {
          const firstRepo = workspace.repos.find((r) => r.repoId !== '_inbox');
          if (firstRepo) setActiveRepoId(firstRepo.repoId);
        }
        setGraphView('chats');
        writeLocal(GRAPH_VIEW_KEY, 'chats');
        return;
      }

      if (shortcut === 'view_files') {
        e.preventDefault();
        setInspectedNodeId(null);
        setSelectedIds([]);
        setPickedFilePath(null);
        setPickedPartId(null);
        setHexResetTick((n) => n + 1);
        if (activeRepo.repoId === '_inbox') {
          const firstRepo = workspace.repos.find((r) => r.repoId !== '_inbox');
          if (firstRepo) setActiveRepoId(firstRepo.repoId);
        }
        setGraphView('files');
        writeLocal(GRAPH_VIEW_KEY, 'files');
        return;
      }

      if (shortcut === 'view_inbox') {
        e.preventDefault();
        setInspectedNodeId(null);
        setActiveRepoId('_inbox');
        return;
      }

      if (e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.code === 'KeyN') {
        e.preventDefault();
        handleUntangleGraphRef.current();
        return;
      }

      if (!inInput && !e.metaKey && !e.ctrlKey && !e.altKey && (e.key === 'q' || e.key === 'Q' || e.key === '`')) {
        e.preventDefault();
        setWheelAnchor(cursorPosRef.current.x || cursorPosRef.current.y ? { ...cursorPosRef.current } : null);
        setLoadoutOpen((prev) => !prev);
        return;
      }

      if (e.key === 'Escape') {
        if (artifactViewer) {
          setArtifactViewer(null);
          return;
        }
        if (shortcutsOpen) {
          setShortcutsOpen(false);
          return;
        }
        if (quickSwitcherOpen) {
          setQuickSwitcherOpen(false);
          return;
        }
        if (canvasMenuOpen) {
          setCanvasMenuOpen(false);
          return;
        }
        if (openGhostAnchor) {
          setOpenGhostAnchor(null);
          return;
        }
        if (binnedDrawerOpen) {
          setBinnedDrawerOpen(false);
          return;
        }
        if (harnessOpen) {
          setHarnessOpen(false);
          return;
        }
        if (splitDrafts) {
          setSplitDrafts(null);
          return;
        }
        if (activeCollision) {
          setActiveCollision(null);
          return;
        }
        if (selectedDomainId) {
          setSelectedDomainId(null);
          return;
        }
        if (inspectedShelvedKey) {
          setInspectedShelvedKey(null);
          return;
        }
        if (inspectedNodeId) {
          setInspectedNodeId(null);
          return;
        }
        if (wireDrag) {
          setWireDrag(null);
          return;
        }
        if (pendingSpawn) {
          setPendingSpawn(null);
        }
        if (selectedEdgeId) {
          setSelectedEdgeId(null);
          return;
        }
        if (validSelectedIds.length > 0) {
          setSelectedIds([]);
        }
        return;
      }

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z' && !inInput) {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }

      if (inInput) return;

      // The number on an answer card picks it when a needs_you node is selected
      if (/^[0-9]$/.test(e.key) && validSelectedIds.length === 1) {
        const cur = nodeById.get(validSelectedIds[0]);
        if (cur?.status === 'needs_you') {
          const match = (cur.quickActions ?? []).find((a) => a.key === e.key);
          if (match) {
            e.preventDefault();
            answerRef.current(cur, match.prompt);
          }
          return;
        }
      }

      // Delete/Backspace removes selected wire or selected node
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (selectedEdgeId && selectedEdgeId.startsWith('edge:')) {
          const raw = selectedEdgeId.slice('edge:'.length);
          const [fromId, toId] = raw.split('->');
          if (fromId && toId) {
            e.preventDefault();
            commitOverlay(
              (prev) => unlinkNodesInOverlay(prev, fromId, toId),
              'Removed connection.',
              true
            );
            setSelectedEdgeId(null);
          }
          return;
        }
        if (validSelectedIds.length === 1) {
          const node = nodeById.get(validSelectedIds[0]);
          if (node && !node.isCollapsedStack) {
            e.preventDefault();
            handleBinNode(node);
          }
          return;
        }
      }

      // Arrow-key graph navigation along edges & depth columns
      if (
        ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key) &&
        layout.nodes.length > 0
      ) {
        e.preventDefault();
        const currId = validSelectedIds[0] ?? layout.nodes[0].node.id;
        const currPos = positionedById.get(currId);
        if (!currPos) return;
        let nextId: string | null = null;
        if (e.key === 'ArrowRight') {
          const child = layout.nodes.find((p) => p.node.parentIds.includes(currId));
          nextId = child?.node.id ?? null;
        } else if (e.key === 'ArrowLeft') {
          const pid = currPos.node.parentIds.find((id) => positionedById.has(id));
          nextId = pid ?? null;
        } else {
          const col = layout.nodes
            .filter((p) => p.depth === currPos.depth)
            .sort((a, b) => a.y - b.y);
          const idx = col.findIndex((p) => p.node.id === currId);
          if (idx >= 0) {
            const nxt = e.key === 'ArrowDown' ? col[idx + 1] : col[idx - 1];
            nextId = nxt?.node.id ?? null;
          }
        }
        if (nextId) {
          setSelectedIds([nextId]);
          setSelectedEdgeId(null);
          centerOnNode(nextId);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    activeCollision,
    activeRepo.nodes,
    activeRepo.repoId,
    artifactViewer,
    binnedDrawerOpen,
    canvasMenuOpen,
    centerOnNode,
    commitOverlay,
    handleBinNode,
    handleRedo,
    handleUndo,
    harnessOpen,
    selectedDomainId,
    shortcutsOpen,
    quickSwitcherOpen,
    inspectedNodeId,
    inspectedShelvedKey,
    laneSettings,
    layout.nodes,
    nodeById,
    onAnswerWorkStep,
    openGhostAnchor,
    pendingSpawn,
    positionedById,
    selectedEdgeId,
    splitDrafts,
    validSelectedIds,
    waitingItems,
    wireDrag,
    workspace.repos,
  ]);

  // --- Screen <-> World Coordinate Conversion ---

  const clientToWorld = useCallback(
    (clientX: number, clientY: number): Point2D => {
      const rect = canvasRef.current?.getBoundingClientRect();
      if (!rect) return { x: 0, y: 0 };
      const vx = clientX - rect.left;
      const vy = clientY - rect.top;
      return {
        x: (vx - transform.x) / transform.scale,
        y: (vy - transform.y) / transform.scale,
      };
    },
    [transform]
  );

  // --- Hardware-Accelerated rAF-Debounced Canvas Pan / Zoom / Pinch Handlers ---

  // Attach native non-passive wheel listener so preventDefault() cleanly suppresses browser pinch-zoom without passive listener warnings
  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;

    const handleNativeWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (cameraLockedRef.current) return;
      cancelCameraAnimation();
      const rect = el.getBoundingClientRect();
      if (!rect.width && !rect.height) return;
      const focal: Point2D = {
        x: e.clientX - rect.left,
        y: e.clientY - rect.top,
      };
      const base = rafSchedulerRef.current?.getLatest() ?? transformRef.current;
      const gesture = normalizeWheelGesture(
        base,
        {
          deltaX: e.deltaX,
          deltaY: e.deltaY,
          deltaMode: e.deltaMode,
          ctrlKey: e.ctrlKey,
          metaKey: e.metaKey,
          shiftKey: e.shiftKey,
          focal,
        },
        {
          minScale: GRAPH_MIN_SCALE_TOUCH,
          maxScale: GRAPH_MAX_SCALE,
        }
      );
      transformRef.current = gesture.nextTransform;
      cameraOwnedByUserRef.current = true;
      rafSchedulerRef.current?.schedule(gesture.nextTransform);
    };

    el.addEventListener('wheel', handleNativeWheel, { passive: false });
    return () => {
      el.removeEventListener('wheel', handleNativeWheel);
    };
  }, [cancelCameraAnimation]);

  const handleCanvasPointerDown = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      if (cameraLockedRef.current) return;
      cancelCameraAnimation();
      const rect = canvasRef.current?.getBoundingClientRect();
      if (!rect) return;

      activePointersRef.current.set(e.pointerId, {
        x: e.clientX - rect.left,
        y: e.clientY - rect.top,
      });

      const liveTransform = rafSchedulerRef.current?.getLatest() ?? transformRef.current;

      if (activePointersRef.current.size === 2) {
        const pts = Array.from(activePointersRef.current.values());
        panDragRef.current = null;
        pinchStartRef.current = {
          transform: liveTransform,
          distance: Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y),
          midpoint: { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 },
        };
        return;
      }

      e.currentTarget.setPointerCapture(e.pointerId);
      panDragRef.current = {
        pointerId: e.pointerId,
        startClientX: e.clientX,
        startClientY: e.clientY,
        startTransform: liveTransform,
        moved: false,
      };
    },
    [cancelCameraAnimation]
  );

  const handleCanvasPointerMove = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      const rect = canvasRef.current?.getBoundingClientRect();
      if (!rect) return;

      // 1. Live wire drag from output port
      if (wireDrag) {
        const world = clientToWorld(e.clientX, e.clientY);
        let hoverTargetId: string | null = null;
        for (const p of layout.nodes) {
          if (p.node.id === wireDrag.fromId) continue;
          const hitPad = 14;
          if (
            world.x >= p.x - hitPad &&
            world.x <= p.x + p.width + hitPad &&
            world.y >= p.y - hitPad &&
            world.y <= p.y + p.height + hitPad
          ) {
            hoverTargetId = p.node.id;
            break;
          }
        }
        setWireDrag((prev) =>
          prev
            ? {
                ...prev,
                currWorldX: world.x,
                currWorldY: world.y,
                hoverTargetId,
              }
            : null
        );
        return;
      }

      // 2. rAF-coalesced node dragging
      if (nodeDragRef.current && nodeDragRef.current.pointerId === e.pointerId) {
        const drag = nodeDragRef.current;
        const dx = e.clientX - drag.startClientX;
        const dy = e.clientY - drag.startClientY;
        if (!drag.moved && exceededPanThreshold(dx, dy, 5)) {
          drag.moved = true;
          try {
            canvasRef.current?.setPointerCapture(e.pointerId);
          } catch {
            // Pointer may no longer be active
          }
        }
        if (drag.moved) {
          const liveScale = transformRef.current.scale || 1;
          pendingNodeDragPosRef.current = {
            [drag.nodeId]: {
              x: Math.round(drag.startX + dx / liveScale),
              y: Math.round(drag.startY + dy / liveScale),
            },
          };
          if (nodeDragRafRef.current === null) {
            nodeDragRafRef.current = window.requestAnimationFrame(() => {
              nodeDragRafRef.current = null;
              if (pendingNodeDragPosRef.current) {
                setDragPreviewPos(pendingNodeDragPosRef.current);
              }
            });
          }
        }
        return;
      }

      // 3. Hardware-accelerated two-finger touch pinch-zoom (coalesced via rAF)
      if (activePointersRef.current.has(e.pointerId)) {
        activePointersRef.current.set(e.pointerId, {
          x: e.clientX - rect.left,
          y: e.clientY - rect.top,
        });
      }

      if (pinchStartRef.current && activePointersRef.current.size === 2) {
        if (cameraLockedRef.current) return;
        const pts = Array.from(activePointersRef.current.values());
        const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        const mid = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
        const nextTransform = computePinchTransform({
          startTransform: pinchStartRef.current.transform,
          startDistance: pinchStartRef.current.distance,
          startMidpoint: pinchStartRef.current.midpoint,
          currentDistance: dist,
          currentMidpoint: mid,
          minScale: GRAPH_MIN_SCALE_TOUCH,
          maxScale: GRAPH_MAX_SCALE,
        });
        transformRef.current = nextTransform;
        cameraOwnedByUserRef.current = true;
        rafSchedulerRef.current?.schedule(nextTransform);
        return;
      }

      // 4. Hardware-accelerated empty canvas pan (coalesced via rAF)
      if (panDragRef.current && panDragRef.current.pointerId === e.pointerId) {
        if (cameraLockedRef.current) return;
        const pan = panDragRef.current;
        const dx = e.clientX - pan.startClientX;
        const dy = e.clientY - pan.startClientY;
        if (!pan.moved && exceededPanThreshold(dx, dy, 4)) {
          pan.moved = true;
        }
        if (pan.moved) {
          const nextTransform: ViewportTransform = {
            scale: pan.startTransform.scale,
            x: Math.round(pan.startTransform.x + dx),
            y: Math.round(pan.startTransform.y + dy),
          };
          transformRef.current = nextTransform;
          cameraOwnedByUserRef.current = true;
          rafSchedulerRef.current?.schedule(nextTransform);
        }
      }
    },
    [clientToWorld, layout.nodes, wireDrag]
  );

  const handleCanvasPointerUp = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      activePointersRef.current.delete(e.pointerId);
      if (activePointersRef.current.size < 2 && pinchStartRef.current) {
        pinchStartRef.current = null;
        rafSchedulerRef.current?.commitNow();
      }

      // Finish wire drag
      if (wireDrag) {
        if (wireDrag.hoverTargetId) {
          const result = linkNodesInOverlay(
            overlay,
            activeRepo.nodes,
            wireDrag.fromId,
            wireDrag.hoverTargetId
          );
          if (result.ok) {
            commitOverlay(() => result.overlay, 'Connected nodes.', true);
          } else {
            showToast(result.reason ?? 'Cannot connect those nodes.');
          }
        } else {
          // Dropped on empty canvas -> select source as parent, mark spawn point, focus dock
          setSelectedIds([wireDrag.fromId]);
          setPendingSpawn({
            parentId: wireDrag.fromId,
            x: Math.round(wireDrag.currWorldX),
            y: Math.round(wireDrag.currWorldY - NODE_HEIGHT / 2),
          });
          window.setTimeout(() => promptInputRef.current?.focus(), 20);
        }
        setWireDrag(null);
        return;
      }

      // Finish node drag
      if (nodeDragRef.current && nodeDragRef.current.pointerId === e.pointerId) {
        const drag = nodeDragRef.current;
        nodeDragRef.current = null;
        if (nodeDragRafRef.current !== null) {
          window.cancelAnimationFrame(nodeDragRafRef.current);
          nodeDragRafRef.current = null;
        }
        const finalPos = pendingNodeDragPosRef.current?.[drag.nodeId] ?? dragPreviewPos[drag.nodeId];
        pendingNodeDragPosRef.current = null;
        setDragPreviewPos({});
        if (drag.moved) {
          suppressNextNodeClickRef.current = drag.nodeId;
          window.setTimeout(() => {
            if (suppressNextNodeClickRef.current === drag.nodeId) {
              suppressNextNodeClickRef.current = null;
            }
          }, 0);
          try {
            if (canvasRef.current?.hasPointerCapture(e.pointerId)) {
              canvasRef.current.releasePointerCapture(e.pointerId);
            }
          } catch {
            // ignore
          }
          if (finalPos) {
            commitOverlay((prev) => setNodePositionInOverlay(prev, drag.nodeId, finalPos));
          }
        }
        return;
      }

      // Finish empty canvas click/pan
      if (panDragRef.current && panDragRef.current.pointerId === e.pointerId) {
        const wasClick = !panDragRef.current.moved;
        panDragRef.current = null;
        if (!wasClick) {
          rafSchedulerRef.current?.commitNow();
        } else {
          setSelectedIds([]);
          setSelectedDomainId(null);
          setInspectedNodeId(null);
          setSplitDrafts(null);
          setPendingSpawn(null);
          setHarnessOpen(false);
          setCanvasMenuOpen(false);
          setOpenGhostAnchor(null);
          setBinnedDrawerOpen(false);
        }
      }
    },
    [activeRepo.nodes, commitOverlay, dragPreviewPos, overlay, showToast, wireDrag]
  );

  // --- Node Interaction Handlers ---

  const handleNodePointerDown = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>, p: PositionedNode) => {
      e.stopPropagation();
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      nodeDragRef.current = {
        nodeId: p.node.id,
        pointerId: e.pointerId,
        startClientX: e.clientX,
        startClientY: e.clientY,
        startX: p.x,
        startY: p.y,
        moved: false,
      };
    },
    []
  );

  const openNodeChat = useCallback(
    (nodeId: string) => {
      setSelectedIds([nodeId]);
      setSelectedDomainId(null);
      setInspectedShelvedKey(null);
      setPendingMergePair(null);
      if (inspectedNodeId === nodeId) focusOnNode(nodeId, layoutRef.current);
      else setInspectedNodeId(nodeId);
    },
    [focusOnNode, inspectedNodeId]
  );

  const handleNodeClick = useCallback(
    (e: React.MouseEvent, nodeId: string) => {
      e.stopPropagation();
      if (suppressNextNodeClickRef.current === nodeId) {
        suppressNextNodeClickRef.current = null;
        return;
      }
      const clicked = nodeById.get(nodeId);
      const collapsedGroupId = groupIdFromProxyNodeId(nodeId);
      if (collapsedGroupId) {
        commitOverlay(
          (prev) => toggleGroupCollapsedInOverlay(prev, collapsedGroupId),
          'Expanded group.',
          true
        );
        return;
      }
      if (clicked?.isCollapsedStack && clicked.stackedNodeIds) {
        commitOverlay(
          (prev) => expandStackInOverlay(prev, clicked.stackedNodeIds!),
          `Expanded ${clicked.stackedNodeIds.length} steps.`,
          true
        );
        return;
      }
      setPendingSpawn(null);
      setSelectedEdgeId(null);
      setOpenGhostAnchor(null);
      setCanvasMenuOpen(false);
      if (e.shiftKey) {
        setSelectedIds((prev) =>
          prev.includes(nodeId) ? prev.filter((id) => id !== nodeId) : [...prev, nodeId]
        );
      } else if (inspectedNodeId) {
        openNodeChat(nodeId); // a chat is open: go straight to the other one
      } else {
        // One click picks the step and a double click opens its chat. The graph must not move in between
        cameraOwnedByUserRef.current = true;
        setSelectedDomainId(null);
        setInspectedShelvedKey(null);
        setPendingMergePair(null);
        setSelectedIds([nodeId]);
      }
    },
    [commitOverlay, inspectedNodeId, nodeById, openNodeChat]
  );

  const handleNodeDoubleClick = useCallback(
    (e: React.MouseEvent, nodeId: string) => {
      e.stopPropagation();
      const collapsedGroupId = groupIdFromProxyNodeId(nodeId);
      if (collapsedGroupId) {
        commitOverlay(
          (prev) => toggleGroupCollapsedInOverlay(prev, collapsedGroupId),
          'Expanded group.',
          true
        );
        return;
      }
      const clicked = nodeById.get(nodeId);
      if (clicked?.isCollapsedStack && clicked.stackedNodeIds) {
        commitOverlay(
          (prev) => expandStackInOverlay(prev, clicked.stackedNodeIds!),
          `Expanded ${clicked.stackedNodeIds.length} steps.`,
          true
        );
        return;
      }
      if (!e.shiftKey) openNodeChat(nodeId);
    },
    [commitOverlay, nodeById, openNodeChat]
  );

  const handleOutputPortPointerDown = useCallback(
    (e: ReactPointerEvent<HTMLButtonElement>, p: PositionedNode) => {
      e.stopPropagation();
      e.preventDefault();
      canvasRef.current?.setPointerCapture(e.pointerId);
      const startX = p.x + p.width;
      const startY = p.y + Math.round(p.height / 2);
      setWireDrag({
        fromId: p.node.id,
        startX,
        startY,
        currWorldX: startX + 24,
        currWorldY: startY,
        hoverTargetId: null,
      });
    },
    []
  );

  // --- Top-Right Canvas Controls (Tidy · Fit · 100%) ---

  const handleTidy = useCallback(() => {
    const repoNodeIds = activeRepo.nodes.map((n) => n.id);
    const nextOverlay = clearRepoPositionsInOverlay(overlay, repoNodeIds);
    setOverlay(nextOverlay);
    onChangeOverlay(nextOverlay);
    cameraOwnedByUserRef.current = false;
    window.requestAnimationFrame(() => fitGraphToViewport(layoutRef.current.bounds, true));
    showToast('Tidied graph layout.');
  }, [
    activeRepo.nodes,
    fitGraphToViewport,
    onChangeOverlay,
    overlay,
    showToast,
  ]);

  const handleCollapseOrExpand = useCallback(() => {
    if (activeRepoHasCollapsed) {
      commitOverlay(
        (prev) => {
          let next = prev;
          for (const members of Object.values(collapsedView.stackToMembers)) {
            next = expandStackInOverlay(next, members);
          }
          return next;
        },
        'Expanded settled history.',
        true
      );
      return;
    }
    if (collapsibleGroups.length === 0) {
      showToast('No contiguous settled chains to collapse yet.');
      return;
    }
    commitOverlay(
      (prev) => collapseGroupsInOverlay(prev, collapsibleGroups),
      `Collapsed ${collapsibleGroups.reduce((s, g) => s + g.length, 0)} settled steps.`,
      true
    );
  }, [activeRepoHasCollapsed, collapsedView.stackToMembers, collapsibleGroups, commitOverlay, showToast]);

  const handleResetZoom = useCallback(() => {
    const el = canvasRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const base = rafSchedulerRef.current?.getLatest() ?? transformRef.current;
    commitTransform(
      computeZoomAroundPoint(
        base,
        1.0,
        { x: rect.width / 2, y: (rect.height - DOCK_BOTTOM_INSET) / 2 },
        GRAPH_MIN_SCALE_TOUCH,
        GRAPH_MAX_SCALE
      )
    );
  }, [commitTransform]);

  // --- Dock Submission (Spawn Child / Fork / Merge / Root / Resolve needs_you) ---

  const singleSelectedNeedsYou =
    selectedNodes.length === 1 && selectedNodes[0].status === 'needs_you'
      ? selectedNodes[0]
      : null;

  const handleOpenTriageItem = useCallback(
    (item: WaitingQueueItem) => {
      setMobileRailOpen(false);
      setInspectedShelvedKey(null);
      setPendingSpawn(null);
      setSelectedEdgeId(null);
      setOpenGhostAnchor(null);
      setSelectedIds([item.node.id]);
      setInspectedNodeId(item.node.id);
      if (item.repoId === activeRepo.repoId) {
        centerOnNode(item.node.id);
      } else {
        pendingCenterNodeIdRef.current = item.node.id;
        setActiveRepoId(item.repoId);
      }
    },
    [activeRepo.repoId, centerOnNode]
  );

  /** The same as opening a waiting question, but it stays on the canvas. */
  const handleShowTriageItem = useCallback(
    (item: WaitingQueueItem) => {
      setSelectedIds([item.node.id]);
      if (item.repoId === activeRepo.repoId) {
        centerOnNode(item.node.id);
      } else {
        pendingCenterNodeIdRef.current = item.node.id;
        setActiveRepoId(item.repoId);
      }
    },
    [activeRepo.repoId, centerOnNode]
  );

  const handleResolveNeedsYou = useCallback(
    (node: WorkNode, answer: string) => {
      const trimmed = answer.trim();
      if (!trimmed) return;
      const convId = onAnswerWorkStep(node, trimmed, laneSettings);
      const nextWaiting = pickNextAfterResolve(waitingItems, node.id);
      const wasInspecting = inspectedNodeId === node.id;
      commitOverlay(
        (prev) =>
          patchWorkNodeInOverlay(prev, node.id, {
            status: 'running',
            step: 'do',
            needsYouQuestion: null,
            summary: `Answered: "${trimmed.slice(0, 120)}". Continuing run.`,
            conversationId: convId, // this turn's copy; the one before is gone
            updatedMinutesAgo: 0,
          }),
        nextWaiting
          ? `Resolved "${node.title}". Next: ${nextWaiting.node.title}`
          : `Resolved "${node.title}". All caught up — 0 waiting.`,
        true
      );
      setPromptDraft('');
      if (nextWaiting && wasInspecting) {
        handleOpenTriageItem(nextWaiting);
      } else if (nextWaiting) {
        handleShowTriageItem(nextWaiting);
      }
    },
    [
      commitOverlay,
      handleOpenTriageItem,
      handleShowTriageItem,
      inspectedNodeId,
      laneSettings,
      onAnswerWorkStep,
      waitingItems,
    ]
  );

  answerRef.current = handleResolveNeedsYou;
  const runSlashRef = useRef<(cmd: string) => Promise<void> | void>(() => {});
  const dockSlashSuggestionsRef = useRef<WorkGraphCliCommandDef[]>([]);

  const handleAttachDockImages = useCallback(async (files: File[]) => {
    const allowedDocExts = ['.doc', '.docx', '.pdf', '.xlsx', '.xls', '.csv', '.tsv', '.txt', '.md', '.json', '.rtf', '.odt'];
    const isAllowedDoc = (f: File) => {
      const lower = (f.name || '').toLowerCase();
      return allowedDocExts.some((ext) => lower.endsWith(ext));
    };
    const accepted = files.filter((f) => f.type.startsWith('image/') || isAllowedDoc(f));
    if (accepted.length === 0) return;
    setUploadingImage(true);
    try {
      for (const file of accepted) {
        const isImg = file.type.startsWith('image/');
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || ''));
          reader.onerror = () => reject(new Error('Could not read file.'));
          reader.readAsDataURL(file);
        });
        const endpoint = isImg ? '/api/rat/images' : '/api/rat/files';
        const res = await apiFetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ dataUrl, filename: file.name || (isImg ? 'pasted.png' : 'document') }),
        });
        const data = (await res.json()) as { ok?: boolean; path?: string; name?: string; error?: string };
        if (!res.ok || !data.ok || !data.path) {
          showToast(data.error || (isImg ? 'Could not attach image.' : 'Could not attach file.'));
          continue;
        }
        setDockImages((prev) => [
          ...prev,
          { path: data.path!, name: data.name || file.name || (isImg ? 'image' : 'file'), preview: isImg ? dataUrl : '' },
        ]);
      }
    } catch {
      showToast('Could not attach file.');
    } finally {
      setUploadingImage(false);
    }
  }, []);

  /** A new step says which area it is for. */
  const inArea = useCallback(
    (text: string) =>
      mapPart && selectedIds.length === 0
        ? `[${mapPart.id.replace(/^\w+:/, '').replaceAll('#', ' ')}] ${text}`
        : selectedDomain
          ? `[${selectedDomain.label}] ${text}`
          : text,
    [mapPart, selectedDomain, selectedIds.length]
  );

  /** Where a message goes with nothing picked: the project's own chat, unless another chat was asked for. */
  const toHomeChat =
    homeChat && !inspectedNode && selectedNodes.length === 0 && !mapPart && !selectedDomain && newChatIn !== activeRepo.repoId
      ? homeChat
      : null;
  const handleSubmitDock = useCallback(() => {
    const text = promptDraft.trim();
    const imgPrefix = dockImages.map((img) => img.path).join('\n');
    const raw = [imgPrefix, text].filter(Boolean).join('\n\n');
    if (!raw) return;

    // Intercept RAT CLI slash commands (/build, /plan, /effort, /agent, /race, /group, /autogroup, /merge, /quota, /diet, /lean, /doctor, /handoff, /trim, /undo, etc.)
    if (text.startsWith('/') && dockImages.length === 0) {
      setPromptDraft('');
      void runSlashRef.current(text);
      return;
    }

    // Universal single input box: when a Deep chat is open, send straight into that conversation using the currently selected lane/model.
    // With nothing picked the message is for the project itself, which then opens.
    const into = inspectedNode ?? toHomeChat;
    if (into) {
      const convId = onSendNodeChat(into, raw, laneSettings);
      if (!inspectedNode) setInspectedNodeId(into.id);
      commitOverlay(
        (prev) =>
          patchWorkNodeInOverlay(prev, into.id, {
            status: 'running',
            step: 'do',
            needsYouQuestion: null,
            conversationId: convId, // this turn's copy; the one before is gone
            updatedMinutesAgo: 0,
          }),
        undefined,
        false
      );
      setPromptDraft('');
      setDockImages([]);
      return;
    }

    // Answering a selected needs_you node resolves it in place without spawning clutter
    if (singleSelectedNeedsYou) {
      handleResolveNeedsYou(singleSelectedNeedsYou, raw);
      return;
    }

    const task = inArea(raw);
    const parentNodes = selectedNodes;
    const parentIds = parentNodes.map((p) => p.id);
    const title = deriveCleanNodeTitle(task);
    const summary = deriveDistilledSummary(task);
    const handoffPrompt = buildWorkNodeHandoffPrompt({
      repoId: activeRepo.repoId,
      prompt: task,
      parents: parentNodes,
    });

    const newId = newChatId();
    const convId = onDispatchWorkStep({
      repoId: activeRepo.repoId,
      chatId: newId,
      title,
      prompt: handoffPrompt,
      beside: parentIds,
      ...laneSettings,
    });

    const newNode: WorkNode = {
      id: newId,
      repoId: activeRepo.repoId,
      parentIds,
      title,
      summary: summary || title,
      status: 'running',
      step: 'do',
      agent: selectedAgent,
      files: [],
      rawInput: task,
      rawLog: [
        {
          id: `log-${Date.now().toString(36)}`,
          role: 'user',
          content: handoffPrompt,
        },
      ],
      conversationId: convId,
      updatedMinutesAgo: 0,
      createdOrder: activeRepo.nodes.length + 1,
    };

    // Optional explicit spawn coordinates if dropped from a port onto empty canvas
    let explicitPos: NodePosition | undefined;
    if (pendingSpawn && parentIds.length === 1 && parentIds[0] === pendingSpawn.parentId) {
      explicitPos = { x: pendingSpawn.x, y: pendingSpawn.y };
    } else if (Object.keys(overlay.positions).length > 0 && parentNodes.length > 0) {
      const parentPos = parentNodes
        .map((p) => positionedById.get(p.id))
        .filter((p): p is PositionedNode => Boolean(p));
      if (parentPos.length > 0) {
        const maxX = Math.max(...parentPos.map((p) => p.x));
        const avgY =
          parentPos.reduce((s, p) => s + p.y, 0) / parentPos.length;
        explicitPos = { x: maxX + RANK_STEP_X, y: Math.round(avgY) };
      }
    }

    commitOverlay(
      (prev) => addWorkNodeInOverlay(prev, newNode, explicitPos),
      parentIds.length > 1
        ? `Merged ${parentIds.length} branches into "${title}".`
        : parentIds.length === 1
          ? `Branched "${title}".`
          : `Started "${title}".`,
      true
    );

    setPromptDraft('');
    setDockImages([]);
    setPendingSpawn(null);
    setSelectedDomainId(null);
    if (mapPart && parentIds.length === 0) {
      setSentFrom((prev) => {
        const next = Object.fromEntries([...Object.entries(prev), [newId, mapPart.id]].slice(-400));
        writeLocal(SENT_FROM_KEY, JSON.stringify(next));
        return next;
      });
    }
    setNewChatIn(null);
    if (!mapOn) setSelectedIds([newId]); // on the map one stays where one is, and the chat grows there
  }, [
    mapOn,
    mapPart,
    activeRepo.nodes.length,
    activeRepo.repoId,
    commitOverlay,
    dockImages,
    handleResolveNeedsYou,
    inArea,
    inspectedNode,
    laneSettings,
    onAnswerWorkStep,
    onDispatchWorkStep,
    onSendNodeChat,
    overlay.positions,
    pendingSpawn,
    positionedById,
    promptDraft,
    selectedAgent,
    selectedNodes,
    singleSelectedNeedsYou,
    toHomeChat,
  ]);

  /** Every step in sight, in all projects: what is in the bin is gone for the agent's proposals too. */
  const [visibleNodes, shelvedIds] = useMemo(() => {
    const { binnedIds, items } = mergeArchiveStates(archiveState, overlay);
    const keyOf = (n: WorkNode) => n.archiveKey ?? workNodeArchiveKey(n.repoId, n.id);
    const seen = workspace.repos.flatMap((r) => r.nodes).filter((n) => !binnedIds.has(keyOf(n)));
    const shelved = seen.filter((n) => items[keyOf(n)]?.visibility === 'shelved');
    return [new Map(seen.map((n) => [n.id, n])), new Set(shelved.map((n) => n.id))] as const;
  }, [archiveState, overlay, workspace.repos]);

  const applyGraphChatActions = useCallback(
    (proposed: readonly GraphChatAction[]) => {
      const actions = openGraphActions(proposed, visibleNodes, shelvedIds);
      if (actions.length === 0) {
        showToast('Nothing left to change: these steps are done or gone.');
        return;
      }
      const before = overlayRef.current;
      const undo: Array<() => void> = [];
      const archive = (node: WorkNode, to: Partial<ArchiveStateMutation>, back: Partial<ArchiveStateMutation>) => {
        const at = { key: node.archiveKey ?? workNodeArchiveKey(node.repoId, node.id), repo: node.repoId, title: node.title };
        mutateArchive({ ...at, ...to } as ArchiveStateMutation);
        undo.push(() => mutateArchive({ ...at, ...back } as ArchiveStateMutation));
      };
      commitOverlay((prev) => {
        let next = prev;
        for (const act of actions) {
          if (act.action === 'group') {
            const ids = act.nodeIds.filter((id) => activeRepo.nodes.some((n) => n.id === id));
            if (ids.length === 0) continue;
            next = createGroupInOverlay(next, activeRepo.repoId, ids, { title: act.title, repoNodes: activeRepo.nodes }).overlay;
            // Clear stale positions so the new group lays out cleanly.
            const cleaned = { ...(next.positions ?? {}) };
            for (const id of ids) delete cleaned[id];
            next = { ...next, positions: cleaned };
          } else if (act.action === 'rename') {
            next = patchWorkNodeInOverlay(next, act.nodeId, { title: act.title });
          } else if (act.action === 'done') {
            next = patchWorkNodeInOverlay(next, act.nodeId, { status: 'done', step: 'you', needsYouQuestion: null });
          } else if (act.action === 'reopen') {
            next = patchWorkNodeInOverlay(next, act.nodeId, { status: 'running' });
          }
        }
        return next;
      });
      const changedOverlay = overlayRef.current !== before;
      for (const act of actions) {
        if (act.action === 'group') continue;
        const node = visibleNodes.get(act.nodeId)!;
        if (act.action === 'bin') archive(node, { action: 'bin' }, { action: 'unbin' });
        else if (act.action === 'shelve') archive(node, { visibility: 'shelved' }, { visibility: 'active' });
        else if (act.action === 'done') {
          archive(node, { visibility: 'active', workStatus: 'done' }, { visibility: 'active', workStatus: defaultWorkStatusForNode(node) });
        }
      }
      const what = actions.map((a) => summarizeGraphAction(a, visibleNodes));
      showToast(what.length === 1 ? `${what[0]}: done.` : `${what.length} changes made.`, undefined, {
        label: 'Undo',
        run: () => {
          if (changedOverlay) commitOverlay(() => before);
          undo.forEach((back) => back());
        },
      });
    },
    [activeRepo.nodes, activeRepo.repoId, commitOverlay, mutateArchive, shelvedIds, showToast, visibleNodes]
  );

  const handleUntangleGraph = useCallback(() => {
    const waitingLines = waitingItems.filter((item) => visibleNodes.has(item.node.id)).slice(0, 12).map(
      (item, i) =>
        `${i + 1}. [id=${item.node.id}] [${item.repoId}] ${item.node.title}${item.node.needsYouQuestion ? ` — "${item.node.needsYouQuestion}"` : ''}`
    );
    const activeLines = activeRepo.nodes
      .filter((n) => n.status !== 'done' && visibleNodes.has(n.id))
      .slice(0, 16)
      .map((n, i) => {
        const files = (n.files ?? []).slice(0, 2).join(', ');
        return `${i + 1}. [id=${n.id}] (${n.status}) ${n.title}${files ? ` · files: ${files}` : ''}`;
      });
    const prompt = [
      `Help me untangle "${activeRepo.repoId}" and organize the graph cleanly (prefer grouping by folder or clear responsibility like Model / View / Controller when requested).`,
      waitingLines.length > 0
        ? `\nWaiting on me:\n${waitingLines.join('\n')}`
        : '\nWaiting on me: none.',
      activeLines.length > 0
        ? `\nOpen nodes in ${activeRepo.repoId}:\n${activeLines.join('\n')}`
        : '',
      '\nExplain briefly what to clear first. When proposing canvas updates, include a fenced ```rat-graph JSON array using only valid node IDs above:',
      '```rat-graph',
      '[{"action":"group","title":"Folder or Layer","nodeIds":["id1","id2"]},{"action":"done","nodeId":"id3"}]',
      '```',
      'Supported actions: group (title, nodeIds), rename (nodeId, title), done (nodeId), reopen (nodeId), shelve (nodeId), bin (nodeId).',
    ]
      .filter(Boolean)
      .join('\n');

    const title = `Next & untangle · ${activeRepo.repoId}`;
    const newId = newChatId();
    const convId = onDispatchWorkStep({
      repoId: activeRepo.repoId,
      chatId: newId,
      title,
      prompt,
      beside: [],
      ...laneSettings,
    });
    const newNode: WorkNode = {
      id: newId,
      repoId: activeRepo.repoId,
      parentIds: [],
      title,
      summary: 'Untangling stuck nodes and proposing graph cleanup.',
      status: 'running',
      step: 'do',
      agent: selectedAgent,
      files: [],
      rawInput: prompt,
      rawLog: [{ id: `lg-${newId}`, role: 'user', content: prompt }],
      conversationId: convId,
      updatedMinutesAgo: 0,
      createdOrder: activeRepo.nodes.length + 1,
    };
    commitOverlay(
      (prev) => addWorkNodeInOverlay(prev, newNode),
      'Started untangle chat.',
      true
    );
    setSelectedIds([newId]);
    setInspectedNodeId(newId);
  }, [
    activeRepo.nodes,
    activeRepo.repoId,
    commitOverlay,
    laneSettings,
    onDispatchWorkStep,
    overlay.positions,
    positionedById,
    selectedAgent,
    waitingItems, visibleNodes]);
  const handleUntangleGraphRef = useRef(handleUntangleGraph);
  handleUntangleGraphRef.current = handleUntangleGraph;

  const handlePinNote = useCallback(() => {
    if (!promptDraft.trim()) return;
    const raw = inArea(promptDraft.trim());
    const parentNodes = selectedNodes.filter((n) => !n.isCollapsedStack);
    const parentIds = parentNodes.map((p) => p.id);
    const title = deriveCleanNodeTitle(raw, 'Pinned note');
    const summary = deriveDistilledSummary(raw) || title;
    const newId = `note-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const noteNode: WorkNode = {
      id: newId,
      repoId: activeRepo.repoId,
      parentIds,
      title,
      summary,
      status: 'pinned',
      step: 'you',
      agent: 'note',
      files: [],
      rawInput: raw,
      updatedMinutesAgo: 0,
      createdOrder: activeRepo.nodes.length + 1,
    };

    let explicitPos: NodePosition | undefined;
    if (pendingSpawn && parentIds.length === 1 && parentIds[0] === pendingSpawn.parentId) {
      explicitPos = { x: pendingSpawn.x, y: pendingSpawn.y };
    } else if (Object.keys(overlay.positions).length > 0 && parentNodes.length > 0) {
      const parentPos = parentNodes
        .map((p) => positionedById.get(p.id))
        .filter((p): p is PositionedNode => Boolean(p));
      if (parentPos.length > 0) {
        const maxX = Math.max(...parentPos.map((p) => p.x));
        const avgY = parentPos.reduce((s, p) => s + p.y, 0) / parentPos.length;
        explicitPos = { x: maxX + RANK_STEP_X, y: Math.round(avgY) };
      }
    }

    commitOverlay(
      (prev) => addWorkNodeInOverlay(prev, noteNode, explicitPos),
      `Pinned note "${title}" (0 tokens).`,
      true
    );
    setPromptDraft('');
    setPendingSpawn(null);
    setSelectedDomainId(null);
    setSelectedIds([newId]);
  }, [
    inArea,
    activeRepo.nodes.length,
    activeRepo.repoId,
    commitOverlay,
    overlay.positions,
    pendingSpawn,
    positionedById,
    promptDraft,
    selectedNodes,
  ]);

  const handleOpenSplitForNode = useCallback(
    (node: WorkNode) => {
      const sourceText = node.rawInput || node.summary || node.title;
      setSplitDrafts(splitTaskIntoSubtasks(sourceText, 5));
      setSelectedIds([node.id]);
      setInspectedNodeId(node.id);
      setCheckpointFor(node.id);
    },
    []
  );

  const handleSpawnSplitTasks = useCallback(
    (parentNode: WorkNode, drafts: SubtaskDraft[]) => {
      const cleanDrafts = drafts
        .map((d) => ({ title: d.title.trim(), prompt: d.prompt.trim() }))
        .filter((d) => d.title.length > 0 && d.prompt.length > 0);
      if (cleanDrafts.length === 0) return;

      const parentPos = positionedById.get(parentNode.id);
      const startY = parentPos
        ? parentPos.y - Math.round(((cleanDrafts.length - 1) * ROW_STEP_Y) / 2)
        : 64;
      const baseX = parentPos ? parentPos.x + RANK_STEP_X : RANK_STEP_X;
      const useExplicit = Object.keys(overlay.positions).length > 0;

      const createdNodes: Array<{ node: WorkNode; pos?: NodePosition }> = cleanDrafts.map(
        (d, idx) => {
          const handoffPrompt = buildWorkNodeHandoffPrompt({
            repoId: activeRepo.repoId,
            prompt: d.prompt,
            parents: [parentNode],
          });
          const newId = newChatId();
          const convId = onDispatchWorkStep({
            repoId: activeRepo.repoId,
            chatId: newId,
            title: d.title,
            prompt: handoffPrompt,
            beside: [parentNode.id],
            ...laneSettings,
          });
          return {
            node: {
              id: newId,
              repoId: activeRepo.repoId,
              parentIds: [parentNode.id],
              title: deriveCleanNodeTitle(d.title),
              summary: deriveDistilledSummary(d.prompt) || d.title,
              status: 'running' as const,
              step: 'do' as const,
              agent: selectedAgent,
              files: [],
              rawInput: d.prompt,
              rawLog: [{ id: `lg-${newId}`, role: 'user' as const, content: handoffPrompt }],
              conversationId: convId,
              updatedMinutesAgo: 0,
              createdOrder: activeRepo.nodes.length + idx + 1,
            },
            pos: useExplicit ? { x: baseX, y: Math.round(startY + idx * ROW_STEP_Y) } : undefined,
          };
        }
      );

      commitOverlay(
        (prev) => {
          let next = prev;
          for (const item of createdNodes) {
            next = addWorkNodeInOverlay(next, item.node, item.pos);
          }
          return next;
        },
        `Split into ${createdNodes.length} parallel tasks.`,
        true
      );
      setSplitDrafts(null);
      setSelectedIds(createdNodes.map((c) => c.node.id));
    },
    [
      activeRepo.nodes.length,
      activeRepo.repoId,
      commitOverlay,
      laneSettings,
      onDispatchWorkStep,
      overlay.positions,
      positionedById,
      selectedAgent,
    ]
  );

  const adjacentNodes = useMemo(
    () =>
      inspectedNode
        ? getAdjacentNodeLinks(activeRepo.nodes, inspectedNode.id)
        : { parents: [], children: [] },
    [activeRepo.nodes, inspectedNode]
  );

  const handleJumpToAdjacentNode = useCallback(
    (targetNode: WorkNode) => {
      setSelectedIds([targetNode.id]);
      setInspectedShelvedKey(null);
      setInspectedNodeId(targetNode.id);
    },
    []
  );

  const handleForkFromTurn = useCallback(
    (parentNode: WorkNode, turn: RawLogEntry) => {
      const newId = `fork-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
      const forkedNode: WorkNode = {
        ...buildForkedTurnNode({
          parentNode,
          turn,
          newId,
          createdOrder: activeRepo.nodes.length + 1,
        }),
        openedBy: parentNode.id,
      };

      let explicitPos: NodePosition | undefined;
      if (Object.keys(overlay.positions).length > 0) {
        const parentPos = positionedById.get(parentNode.id);
        if (parentPos) {
          const siblingCount = activeRepo.nodes.filter((n) =>
            n.parentIds.includes(parentNode.id)
          ).length;
          explicitPos = {
            x: parentPos.x + RANK_STEP_X,
            y: parentPos.y + siblingCount * ROW_STEP_Y,
          };
        }
      }

      commitOverlay(
        (prev) => addWorkNodeInOverlay(prev, forkedNode, explicitPos),
        `Forked "${forkedNode.title}" from turn (0 tokens).`,
        true
      );
      setSelectedIds([newId]);
      setInspectedShelvedKey(null);
      setInspectedNodeId(newId);
    },
    [activeRepo.nodes, commitOverlay, overlay.positions, positionedById]
  );

  const getAvailableSplitWidth = useCallback(() => {
    const total =
      workspaceContainerRef.current?.getBoundingClientRect().width ?? window.innerWidth;
    const railWidth = typeof window !== 'undefined' && window.innerWidth >= 768 ? 196 : 0;
    return Math.max(660, total - railWidth);
  }, []);

  const handleSplitPointerDown = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      e.preventDefault();
      e.stopPropagation();
      cancelCameraAnimation();
      const currentWidth =
        inspectorAsideRef.current?.getBoundingClientRect().width ?? customChatWidthPx ?? 640;
      e.currentTarget.setPointerCapture(e.pointerId);
      splitDragRef.current = {
        startX: e.clientX,
        startWidth: currentWidth,
        pointerId: e.pointerId,
      };
      setIsResizingSplit(true);
    },
    [cancelCameraAnimation, customChatWidthPx]
  );

  const handleSplitPointerMove = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      const drag = splitDragRef.current;
      if (!drag || drag.pointerId !== e.pointerId) return;
      const deltaLeft = drag.startX - e.clientX;
      const nextWidth = clampSplitChatWidth(drag.startWidth + deltaLeft, getAvailableSplitWidth());
      setCustomChatWidthPx(nextWidth);
    },
    [getAvailableSplitWidth]
  );

  const handleSplitPointerUp = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      const drag = splitDragRef.current;
      if (!drag || drag.pointerId !== e.pointerId) return;
      splitDragRef.current = null;
      setIsResizingSplit(false);
      try {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      } catch {
        // ignore
      }
      const deltaLeft = drag.startX - e.clientX;
      const finalWidth = clampSplitChatWidth(
        drag.startWidth + deltaLeft,
        getAvailableSplitWidth()
      );
      setCustomChatWidthPx(finalWidth);
      saveSplitChatWidth(finalWidth);
      if (inspectedNodeId) {
        window.requestAnimationFrame(() => focusOnNode(inspectedNodeId, layoutRef.current));
      }
    },
    [focusOnNode, getAvailableSplitWidth, inspectedNodeId]
  );

  const handleSplitDoubleClick = useCallback(() => {
    setCustomChatWidthPx(null);
    saveSplitChatWidth(null);
    if (inspectedNodeId) {
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => focusOnNode(inspectedNodeId, layoutRef.current));
      });
    }
  }, [focusOnNode, inspectedNodeId]);

  const handleSplitKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLDivElement>) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'Home') return;
      e.preventDefault();
      if (e.key === 'Home') {
        handleSplitDoubleClick();
        return;
      }
      const currentWidth =
        inspectorAsideRef.current?.getBoundingClientRect().width ?? customChatWidthPx ?? 640;
      const step = e.key === 'ArrowLeft' ? 40 : -40;
      const nextWidth = clampSplitChatWidth(currentWidth + step, getAvailableSplitWidth());
      setCustomChatWidthPx(nextWidth);
      saveSplitChatWidth(nextWidth);
      if (inspectedNodeId) {
        window.requestAnimationFrame(() => focusOnNode(inspectedNodeId, layoutRef.current));
      }
    },
    [customChatWidthPx, focusOnNode, getAvailableSplitWidth, handleSplitDoubleClick, inspectedNodeId]
  );

  // --- Before the first task ---

  const noWorkYet =
    workspace.totalCounts.turns === 0 && [...foregroundCountByRepo.values()].every((c) => c.count === 0);
  const showMap = mapOn && !inspectedNode && !inspectedShelvedItem;
  const inboxSkyOn = activeRepo.repoId === '_inbox' && graphView !== 'cards' && !showPicker && !zoomRootId;
  const showInboxSky = inboxSkyOn && !inspectedNode && !inspectedShelvedItem;
  const cosmicSplitChat = Boolean(inspectedNode) && (mapOn || inboxSkyOn);
  const handleMapFocus = (n: HexNode) => {
    setMapPlace(n);
    setSelectedDomainId(null);
    setSelectedIds(n.kind === 'chat' && !n.pastKey ? [n.id.slice('chat:'.length)] : []);
  };
  const handleMapPick = (n: HexNode) => {
    if (n.kind !== 'chat') return handleMapFocus(n);
    if (n.pastKey) return openPastChat(n.pastKey);
    setSelectedIds([n.id.slice('chat:'.length)]);
    setInspectedNodeId(n.id.slice('chat:'.length));
  };
  const showFirstTask = !mapOn && !showPicker && beforeFirstTask && !inspectedNode && !inspectedShelvedItem;
  const pickFirstTask = (task: FirstTask) => {
    setPromptDraft(task.prompt);
    setSelectedMode(task.mode);
    promptInputRef.current?.focus();
  };

  // --- The one next thing (Run button with an empty box) ---

  const next = useNextAction({ live: liveAvailable, repoId: activeRepo.repoId, dataVersion: lineData });
  const nextSettled = next.settled;
  const [confirmingPushKey, setConfirmingPushKey] = useState<string | null>(null);
  const nextRepo = next.action ? workspace.repos.find((r) => r.repoId === next.action?.repo) : undefined;
  const nextWaitingItem =
    next.action?.kind === 'answer'
      ? // The server does not know which steps were binned here, so the desk's own waiting list has the last word
        waitingItems.find((w) => w.repoId === next.action?.repo && w.node.id === next.action?.chatId) ??
        waitingItems.find((w) => w.repoId === activeRepo.repoId) ??
        waitingItems[0]
      : undefined;
  const nextAction = !next.action
    ? null
    : next.action.kind === 'answer'
      ? nextWaitingItem
        ? { ...next.action, repo: nextWaitingItem.repoId, title: nextWaitingItem.node.title }
        : null
      : nextRepo
        ? next.action
        : null;
  const nextTargetId =
    nextWaitingItem?.node.id ??
    (nextAction?.chatId &&
    (nextAction.repo === activeRepo.repoId
      ? nodeById.has(nextAction.chatId)
      : nextRepo?.nodes.some((n) => n.id === nextAction.chatId))
      ? nextAction.chatId
      : null);
  const dry = outOfTurns(usage, selectedAgent, new Date());
  const dryNotice = dry && (
    <OutOfTurnsNotice
      dry={dry}
      onSwitch={(agent) => {
        setSelectedAgent(agent);
        setSelectedModel(''); // the old agent's model means nothing to the new one
      }}
    />
  );
  // A chat opens at its last message and stays there while the text or the box below grows, until the user scrolls up
  const chatScrollRef = useRef<HTMLDivElement>(null);
  const openChatId = inspectedNode?.id;
  useLayoutEffect(() => {
    const box = chatScrollRef.current;
    const content = box?.firstElementChild;
    if (!box || !content) return;
    let atEnd = true;
    const onScroll = () => {
      atEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
    };
    const toEnd = () => {
      if (atEnd) box.scrollTop = box.scrollHeight;
    };
    const watch = new ResizeObserver(toEnd);
    watch.observe(content);
    box.addEventListener('scroll', onScroll, { passive: true });
    toEnd();
    return () => {
      watch.disconnect();
      box.removeEventListener('scroll', onScroll);
    };
  }, [openChatId]);
  const isReplyingInDeepChat = Boolean(inspectedNode);
  const chatIsNarrow = canvasSize.width < 768; // the chat then fills the canvas
  const deepChatStage = useMemo(
    () => computeDeepChatStage(canvasSize.width, canvasSize.height),
    [canvasSize.width, canvasSize.height]
  );
  const dockButton = describeDockButton({
    draft: promptDraft,
    questionNodeId: singleSelectedNeedsYou?.id ?? null,
    action: selectedDomain ? null : nextAction, // with an area picked the box is for a new step there
    targetNodeId: nextTargetId,
    activeRepoId: activeRepo.repoId,
    selectedIds: validSelectedIds,
    confirmingKey: confirmingPushKey,
    busy: next.busy,
  });
  const confirmingPush =
    !isReplyingInDeepChat && dockButton.click === 'do' && nextAction?.kind === 'push'
      ? nextAction
      : null;

  useEffect(() => {
    setConfirmingPushKey(null);
  }, [activeRepo.repoId, next.action?.key, promptDraft]);

  const handleDockButton = () => {
    if (isReplyingInDeepChat || dockButton.click === 'send') {
      handleSubmitDock();
      return;
    }
    if (!nextAction || dockButton.click === 'none') return;
    if (dockButton.click === 'go') {
      if (nextWaitingItem) handleOpenTriageItem(nextWaitingItem);
      else if (nextTargetId) handleJumpToWaitingNode(nextAction.repo, nextTargetId);
      else handleSelectRepo(nextAction.repo);
      return;
    }
    if (dockButton.click === 'ask') {
      setConfirmingPushKey(nextAction.key);
      promptInputRef.current?.focus();
      return;
    }
    setConfirmingPushKey(null);
    void next.run(nextAction).then((done) => {
      showToast(done.message);
      if (done.ok) onRefresh();
    });
  };
  const handleDockButtonRef = useRef(handleDockButton);
  handleDockButtonRef.current = handleDockButton;

  const activeMention = useMemo(() => extractActiveMentionQuery(promptDraft), [promptDraft]);

  const mentionCandidates = useMemo<MentionCandidate[]>(() => {
    if (!activeMention) return [];
    const q = activeMention.query.toLowerCase();
    const out: MentionCandidate[] = [];
    const seen = new Set<string>();

    // 1. Attached documents in current inspected chat or active repo
    const sourceNodes = inspectedNode ? [inspectedNode, ...activeRepo.nodes] : activeRepo.nodes;
    for (const n of sourceNodes) {
      if (n.isCollapsedStack) continue;
      for (const doc of extractAttachedDocs(n.rawLog ?? [], activeRepo.repoId)) {
        if (seen.has(`doc:${doc.path}`)) continue;
        seen.add(`doc:${doc.path}`);
        if (!q || doc.name.toLowerCase().includes(q) || doc.ext.toLowerCase().includes(q)) {
          out.push({
            id: `doc:${doc.path}`,
            kind: 'doc',
            label: doc.name,
            value: doc.path,
            subtitle: doc.ext,
          });
        }
      }
    }

    // 2. Touched files in active repo
    for (const n of activeRepo.nodes) {
      if (n.isCollapsedStack) continue;
      for (const f of n.files) {
        if (seen.has(`file:${f.path}`)) continue;
        seen.add(`file:${f.path}`);
        if (!q || f.path.toLowerCase().includes(q)) {
          out.push({
            id: `file:${f.path}`,
            kind: 'file',
            label: f.path,
            value: f.path,
            subtitle: 'file',
          });
        }
      }
    }

    // 3. Active project chats
    for (const n of activeRepo.nodes) {
      if (n.isCollapsedStack) continue;
      if (!q || n.title.toLowerCase().includes(q)) {
        out.push({
          id: `chat:${n.id}`,
          kind: 'chat',
          label: n.title,
          value: n.title,
          subtitle: n.status,
        });
      }
    }

    return out.slice(0, 8);
  }, [activeMention, activeRepo.nodes, activeRepo.repoId, inspectedNode]);

  const handleSelectMention = useCallback(
    (candidate: MentionCandidate) => {
      if (!activeMention) return;
      const prefix = promptDraft.slice(0, activeMention.startIndex);
      setPromptDraft(`${prefix}@${candidate.value} `);
      setMentionIndex(0);
      promptInputRef.current?.focus();
    },
    [activeMention, promptDraft, setPromptDraft]
  );

  const revealFile = useCallback(
    async (filePath: string) => {
      const res = await apiFetch('/api/rat/reveal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: filePath, project: activeRepo.repoId }),
      }).catch(() => null);
      const data = (await res?.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
      if (!data?.ok) showToast(data?.error || 'Could not show the file.');
    },
    [activeRepo.repoId, showToast]
  );

  const handleAttachPathToReply = useCallback(
    (filePath: string) => {
      const next = promptDraft.trim() ? `${promptDraft.trimEnd()} @${filePath} ` : `@${filePath} `;
      setPromptDraft(next);
      promptInputRef.current?.focus();
      showToast(`Referenced ${filePath.slice(filePath.lastIndexOf('/') + 1)} in composer.`);
    },
    [promptDraft, setPromptDraft, showToast]
  );

  const handleDockKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
      if (activeMention && mentionCandidates.length > 0 && !e.nativeEvent.isComposing) {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          setMentionIndex((idx) => (idx + 1) % mentionCandidates.length);
          return;
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          setMentionIndex((idx) => (idx - 1 + mentionCandidates.length) % mentionCandidates.length);
          return;
        }
        if (e.key === 'Tab' || e.key === 'Enter') {
          e.preventDefault();
          const picked = mentionCandidates[Math.min(mentionIndex, mentionCandidates.length - 1)];
          if (picked) handleSelectMention(picked);
          return;
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          setPromptDraft(promptDraft.slice(0, activeMention.startIndex));
          return;
        }
      }
      const suggestions = dockSlashSuggestionsRef.current;
      if (promptDraft.startsWith('/') && suggestions.length > 0 && !e.nativeEvent.isComposing) {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          setDockSlashIndex((idx) => (idx + 1) % suggestions.length);
          return;
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          setDockSlashIndex((idx) => (idx - 1 + suggestions.length) % suggestions.length);
          return;
        }
        if (e.key === 'Tab') {
          e.preventDefault();
          const picked = suggestions[Math.min(dockSlashIndex, suggestions.length - 1)];
          if (picked) {
            const needsArg = picked.usage.includes('<') || picked.usage.includes('[');
            setPromptDraft(needsArg ? `/${picked.name} ` : `/${picked.name}`);
          }
          return;
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          setPromptDraft('');
          return;
        }
      }
      if (e.key === 'Enter' && e.altKey && !e.nativeEvent.isComposing) {
        e.preventDefault();
        handlePinNote();
        return;
      }
      if (e.key === 'Escape' && confirmingPushKey) {
        e.preventDefault();
        e.stopPropagation();
        setConfirmingPushKey(null);
        return;
      }
      if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
        e.preventDefault();
        // In an empty box Enter does the shown thing: never from a held key, nor for one that appeared this instant
        if (stoppable || (!promptDraft.trim() && (e.repeat || !nextSettled()))) return; // Enter never stops an agent
        handleDockButtonRef.current();
      }
    },
    [
      activeMention,
      confirmingPushKey,
      dockSlashIndex,
      handlePinNote,
      handleSelectMention,
      mentionCandidates,
      mentionIndex,
      nextSettled,
      promptDraft,
      setPromptDraft,
      stoppable,
    ]
  );

  // --- Rail Selection Handlers ---

  const handleSelectRepo = useCallback((repoId: string) => {
    setPicking(false);
    setActiveRepoId(repoId);
    // Clicking the open repo reframes it and keeps the picked step
    if (repoId === activeRepoIdRef.current) {
      cameraOwnedByUserRef.current = false;
      window.requestAnimationFrame(() => fitGraphToViewport(layoutRef.current.bounds, true));
    } else {
      setSelectedIds([]);
    }
    setZoomRootId(null);
    setInspectedNodeId(null);
    setInspectedShelvedKey(null);
    setOpenGhostAnchor(null);
    setPendingSpawn(null);
    setMobileRailOpen(false);
  }, [fitGraphToViewport]);

  // --- The sidebar's tree of chats ---

  const chatTree = useMemo(() => {
    const { items } = mergeArchiveStates(archiveState, overlay);
    const pastKeys = new Set<string>();
    const nameOf = (repoId: string) => plateTitles[repoId] || shownRepoName(repoId);
    const chatsOf = (repoId: string): TreeItem[] => {
      const all = classifiedByRepo.get(repoId);
      const recent = (all?.allShelvedItems ?? []).flatMap((it): TreeChat[] =>
        it.node?.source && it.node.updatedMinutesAgo <= RECENT_MINUTES && items[it.key]?.visibility !== 'shelved'
          ? [{ node: it.node, pastKey: it.key }]
          : []
      );
      recent.forEach((c) => pastKeys.add(c.pastKey!));
      return chatItems([...(all?.foregroundNodes ?? []).map((node) => ({ node })), ...recent], pinnedChats);
    };
    const projects = workspace.repos
      .filter((r) => r.repoId !== '_inbox' && r.repoId !== 'Github' && (showHiddenRepos || !hiddenRepos.includes(r.repoId)))
      .map((r): TreeItem => ({
        key: `project:${r.repoId}`,
        kind: 'project',
        repoId: r.repoId,
        label: nameOf(r.repoId),
        node: r.home,
        inside: chatsOf(r.repoId),
      }))
      .sort((a, b) => Number(pinnedPlates.includes(b.repoId)) - Number(pinnedPlates.includes(a.repoId)));
    const busy = projects.filter(
      (p) =>
        p.inside.length > 0 || (p.node && isWorkingOrWaiting(p.node)) || pinnedPlates.includes(p.repoId) || p.repoId === activeRepo.repoId
    );
    // Folded away only when there is enough else to see: after a fresh start every project was behind "Quiet"
    const quiet = busy.length >= 5 ? projects.filter((p) => !busy.includes(p)) : [];
    const root: TreeItem = {
      key: 'projects',
      kind: 'projects',
      repoId: 'Github',
      label: nameOf('Github'),
      node: workspace.repos.find((r) => r.repoId === 'Github')?.home,
      inside: [...(quiet.length > 0 ? [...busy, ...(showQuietPlates ? quiet : [])] : projects), ...chatsOf('Github')],
    };
    return { root, quietCount: quiet.length, pastKeys };
  }, [
    activeRepo.repoId, archiveState, classifiedByRepo, hiddenRepos, overlay, pinnedChats, pinnedPlates, plateTitles,
    showHiddenRepos, showQuietPlates, workspace.repos,
  ]);

  const openRowKey = inspectedShelvedItem?.node
    ? `chat:${inspectedShelvedItem.repoId}:${inspectedShelvedItem.node.id}`
    : !inspectedNode
      ? null
      : !isHomeOpen
        ? `chat:${activeRepo.repoId}:${inspectedNode.id}`
        : activeRepo.repoId === 'Github'
          ? 'projects'
          : `project:${activeRepo.repoId}`;

  const toggleTreeRow = (item: TreeItem) =>
    setFlippedRows((prev) => {
      const next = new Set(prev);
      if (!next.delete(item.key)) next.add(item.key);
      writeLocal(FLIPPED_ROWS_KEY, JSON.stringify([...next].slice(-400)));
      return next;
    });

  const openTreeItem = (item: TreeItem) => {
    handleSelectRepo(item.repoId);
    setNewChatIn(null);
    if (item.pastKey) return openPastChat(item.pastKey);
    if (!item.node) return;
    setSelectedIds(item.kind === 'chat' ? [item.node.id] : []);
    setInspectedNodeId(item.node.id);
  };

  const startNewChat = (repoId: string) => {
    handleSelectRepo(repoId);
    setSelectedIds([]);
    setNewChatIn(repoId);
    window.requestAnimationFrame(() => promptInputRef.current?.focus());
  };

  const openTreeMenu = (e: React.MouseEvent, item: TreeItem) => {
    e.preventDefault();
    e.stopPropagation();
    const chat = item.kind === 'chat' ? item.node : undefined;
    const { repoId, label } = item;
    const isHidden = hiddenRepos.includes(repoId);
    const open = { id: 'open', label: 'Open chat', onSelect: () => openTreeItem(item) };
    const newChat = effectiveLive ? [{ id: 'new', label: 'New chat', onSelect: () => startNewChat(repoId) }] : [];
    const items = item.pastKey
      ? [open]
      : chat
        ? [
            open,
            { id: 'pin', label: pinnedChats.includes(chat.id) ? 'Unpin' : 'Pin', onSelect: () => togglePinChat(chat.id) },
            { id: 'rename', label: 'Rename', onSelect: () => renameNode(chat) },
            { id: 'bin', label: 'Bin', dividerBefore: true, onSelect: () => handleBinNode(chat) },
            { id: 'delete', label: 'Move to Trash…', danger: true, onSelect: () => hardDeleteNode(chat) },
          ]
        : item.kind === 'projects'
          ? [open, ...newChat, { id: 'rename', label: 'Rename', onSelect: () => renamePlate(repoId, label) }]
          : [
              open,
              ...newChat,
              { id: 'pin', label: pinnedPlates.includes(repoId) ? 'Unpin plate' : 'Pin plate', onSelect: () => togglePinPlate(repoId) },
              { id: 'rename', label: 'Rename plate', onSelect: () => renamePlate(repoId, label) },
              {
                id: 'untangle',
                label: 'Untangle graph',
                shortcut: '⌥N',
                dividerBefore: true,
                onSelect: () => {
                  handleSelectRepo(repoId);
                  setTimeout(() => handleUntangleGraphRef.current(), 0);
                },
              },
              {
                id: 'toggle-hide',
                label: isHidden ? 'Restore to list' : 'Hide from list',
                dividerBefore: true,
                onSelect: () => {
                  toggleHideRepo(repoId, !isHidden);
                  if (!isHidden) showToast(`Hidden "${label}" (click Hidden to restore).`);
                },
              },
              {
                id: 'delete-plate',
                label: 'Delete plate…',
                danger: true,
                onSelect: () => deletePlate(repoId, label, workspace.repos.find((r) => r.repoId === repoId)?.nodes ?? []),
              },
            ];
    setContextMenu({ x: e.clientX, y: e.clientY, header: label, items });
  };

  // An added project opens as soon as the refreshed list has it
  const [openWhenListed, setOpenWhenListed] = useState<string | null>(null);
  useEffect(() => {
    if (!openWhenListed || !workspace.repos.some((r) => r.repoId === openWhenListed)) return;
    setOpenWhenListed(null);
    handleSelectRepo(openWhenListed);
  }, [handleSelectRepo, openWhenListed, workspace.repos]);

  const handleAiSimplifyRepo = useCallback(async () => {
    if (activeRepo.nodes.length === 0 || assistBusy) return;
    setAssistBusy('simplify');
    try {
      const res = await apiFetch('/api/rat/assist', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'simplify',
          nodes: activeRepo.nodes.slice(0, 20).map((n) => ({
            id: n.id,
            title: n.title,
            summary: n.summary,
          })),
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        engine?: string;
        updates?: Array<{ id: string; title?: string; summary?: string }>;
      };
      if (data.ok && Array.isArray(data.updates) && data.updates.length > 0) {
        commitOverlay(
          (prev) => {
            let next = prev;
            for (const u of data.updates!) {
              next = patchWorkNodeInOverlay(next, u.id, {
                ...(u.title ? { title: u.title } : {}),
                ...(u.summary ? { summary: u.summary } : {}),
              });
            }
            return next;
          },
          `Simplified ${data.updates.length} nodes (${data.engine || 'local'}).`,
          true
        );
      }
    } catch {
      showToast('Simplify failed — check core connection.');
    } finally {
      setAssistBusy(null);
    }
  }, [activeRepo.nodes, assistBusy, commitOverlay, showToast]);

  const handleAiSplitNode = useCallback(
    async (node: WorkNode) => {
      if (assistBusy) return;
      setAssistBusy('split');
      try {
        const res = await apiFetch('/api/rat/assist', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            mode: 'split',
            title: node.title,
            text: node.rawInput || node.summary,
            files: node.files.map((f) => f.path),
          }),
        });
        const data = (await res.json()) as {
          ok?: boolean;
          engine?: string;
          subtasks?: SubtaskDraft[];
        };
        if (data.ok && Array.isArray(data.subtasks) && data.subtasks.length > 0) {
          setSplitDrafts(data.subtasks);
          setInspectedNodeId(node.id);
          setCheckpointFor(node.id);
          showToast(`Drafted ${data.subtasks.length} subtasks (${data.engine || 'local'}).`);
        }
      } catch {
        showToast('AI Split failed — using local split.');
      } finally {
        setAssistBusy(null);
      }
    },
    [assistBusy, showToast]
  );

  const handleSmartHandoff = useCallback(
    async (node: WorkNode) => {
      if (assistBusy) return;
      setAssistBusy('handoff');
      try {
        const res = await apiFetch('/api/rat/assist', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            mode: 'handoff',
            title: node.title,
            text: node.summary,
            files: node.files.map((f) => f.path),
          }),
        });
        const data = (await res.json()) as {
          ok?: boolean;
          engine?: string;
          handoff?: string;
        };
        if (data.ok && data.handoff) {
          setSelectedIds([node.id]);
          setPendingSpawn(null);
          setInspectedNodeId(null);
          setPromptDraft(data.handoff, node.status === 'needs_you' ? node.id : NEW_TASK);
          showToast(`Prepared 3-line handoff (${data.engine || 'local'}).`);
          window.setTimeout(() => promptInputRef.current?.focus(), 30);
        }
      } catch {
        showToast('Smart handoff failed.');
      } finally {
        setAssistBusy(null);
      }
    },
    [assistBusy, showToast]
  );

  const handleJumpToWaitingNode = useCallback(
    (repoId: string, nodeId: string) => {
      setMobileRailOpen(false);
      setInspectedNodeId(null);
      setPendingSpawn(null);
      setSelectedIds([nodeId]);
      if (repoId === activeRepo.repoId) {
        centerOnNode(nodeId);
      } else {
        pendingCenterNodeIdRef.current = nodeId;
        setActiveRepoId(repoId);
      }
    },
    [activeRepo.repoId, centerOnNode]
  );

  // --- Harness Stats Diagnosis ---

  const harnessSummary = useMemo(
    () =>
      buildHarnessDiagnosis(workspace.totalCounts, {
        do: [],
        rules: [],
        check: [],
        prove: [],
        you: [],
      }),
    [workspace.totalCounts]
  );

  const pastedLineCount = useMemo(() => {
    if (!promptDraft.includes('\n')) return 0;
    return promptDraft.replace(/\r\n/g, '\n').trim().split('\n').length;
  }, [promptDraft]);

  // Load live `rat status` / `rat history` via existing allowlisted /api/rat/exec (argv array format)
  const loadExecTab = useCallback(async (cmd: 'status' | 'history' | 'vitals' | 'efficiency') => {
    setExecCache((prev) => ({ ...prev, [cmd]: { text: prev[cmd]?.text ?? '', loading: true } }));
    try {
      const res = await apiFetch('/api/rat/exec', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ argv: cmd === 'history' ? ['history', '--limit', '8'] : [cmd] }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        stdout?: string;
        stderr?: string;
        error?: string;
        envelope?: { stdout?: string; stderr?: string; summary?: string };
      };
      const text = (
        data.envelope?.stdout ||
        data.stdout ||
        data.envelope?.stderr ||
        data.stderr ||
        data.error ||
        'No output'
      ).trim();
      setExecCache((prev) => ({ ...prev, [cmd]: { text, loading: false } }));
      return { ok: Boolean(data.ok !== false), text };
    } catch {
      const fallback = 'Failed to reach RAT core.';
      setExecCache((prev) => ({ ...prev, [cmd]: { text: fallback, loading: false } }));
      return { ok: false, text: fallback };
    }
  }, []);

  // --- Visual Grouping, 2-into-1 Branch Merge, Race, and Full CLI Slash Dispatcher ---

  const appendCliLog = useCallback((command: string, summary: string, output: string, ok = true) => {
    const at = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    setCliLogs((prev) => [
      {
        id: `cli-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
        command,
        summary,
        output,
        ok,
        at,
      },
      ...prev.slice(0, 39),
    ]);
  }, []);

  const handleGroupSelectedNodes = useCallback(
    (customTitle?: string) => {
      const eligibleIds = validSelectedIds.filter((id) => !groupIdFromProxyNodeId(id));
      if (eligibleIds.length < 2) {
        showToast('Shift+Click 2 or more nodes to group them.');
        return;
      }
      const res = createGroupInOverlay(overlay, activeRepo.repoId, eligibleIds, {
        title: customTitle,
        repoNodes: activeRepo.nodes,
      });
      if (!res.group) return;
      commitOverlay(() => res.overlay, `Grouped ${eligibleIds.length} nodes into "${res.group!.title}".`, true);
    },
    [activeRepo.nodes, activeRepo.repoId, commitOverlay, overlay, showToast, validSelectedIds]
  );

  const handleAutoGroupRepo = useCallback(() => {
    const res = autoGroupRepoNodesInOverlay(overlay, activeRepo.repoId, visibleRepoNodes);
    if (res.createdGroups.length === 0) {
      showToast('No ungrouped node clusters found to auto-group.');
      return;
    }
    commitOverlay(
      () => res.overlay,
      `Auto-grouped into ${res.createdGroups.length} cluster${res.createdGroups.length === 1 ? '' : 's'}.`,
      true
    );
  }, [activeRepo.repoId, commitOverlay, overlay, showToast, visibleRepoNodes]);

  const handleOpenBranchMerge = useCallback(
    (nodeAId: string, nodeBId: string) => {
      if (nodeAId === nodeBId) return;
      setCanvasMenuOpen(false);
      setOpenGhostAnchor(null);
      setInspectedNodeId(null);
      setInspectedShelvedKey(null);
      setActiveCollision(null);
      setSelectedDomainId(null);
      setSelectedEdgeId(null);
      setSelectedIds([nodeAId, nodeBId]);
      setPendingMergePair({ nodeAId, nodeBId });
    },
    []
  );

  const resolvedPendingMerge = useMemo(() => {
    if (!pendingMergePair) return null;
    const nodeA = activeRepo.nodes.find((n) => n.id === pendingMergePair.nodeAId);
    const nodeB = activeRepo.nodes.find((n) => n.id === pendingMergePair.nodeBId);
    if (!nodeA || !nodeB) return null;
    return { nodeA, nodeB };
  }, [activeRepo.nodes, pendingMergePair]);

  const handleConfirmBranchMerge = useCallback(
    (payload: {
      summary: CombinedDiffSummary;
      title: string;
      strategy: BranchMergeStrategy;
      note: string;
    }) => {
      let createdNodeId: string | null = null;
      commitOverlay(
        (prev) => {
          const res = buildConfirmedMergeInOverlay({
            overlay: prev,
            repoId: activeRepo.repoId,
            summary: payload.summary,
            title: payload.title,
            strategy: payload.strategy,
            note: payload.note,
          });
          createdNodeId = res.mergedNode.id;
          return res.overlay;
        },
        `Merged 2 branches → "${payload.title}" (${payload.summary.totalFiles} files).`,
        true
      );
      setPendingMergePair(null);
      if (createdNodeId) {
        const targetId = createdNodeId;
        setSelectedIds([targetId]);
        setInspectedNodeId(targetId);
        window.requestAnimationFrame(() => focusOnNode(targetId));
      }
    },
    [activeRepo.repoId, commitOverlay, focusOnNode]
  );

  const handleLaunchRace = useCallback(
    (laneA: CliLane, laneB: CliLane, prompt: string) => {
      const cleanPrompt = prompt.trim();
      if (!cleanPrompt) return;
      const parentNodes = selectedNodes.filter((n) => !n.isCollapsedStack);
      const parentIds = parentNodes.map((p) => p.id);
      const baseTitle = deriveCleanNodeTitle(cleanPrompt);
      const lanes: CliLane[] = [laneA, laneB];
      const createdIds: string[] = [];

      const raceNodes: WorkNode[] = lanes.map((lane, idx) => {
        const title = `${baseTitle} [${lane}]`;
        const handoffPrompt = buildWorkNodeHandoffPrompt({
          repoId: activeRepo.repoId,
          prompt: `[race:${lane} · mode:${selectedMode} · effort:${selectedEffort}] ${cleanPrompt}`,
          parents: parentNodes,
        });
        const newId = newChatId();
        const convId = onDispatchWorkStep({
          repoId: activeRepo.repoId,
          chatId: newId,
          title,
          prompt: handoffPrompt,
          beside: parentIds,
          ...laneSettings,
          agent: lane,
          worktree: true, // both lanes edit at once, so each gets its own copy
        });
        createdIds.push(newId);
        return {
          id: newId,
          repoId: activeRepo.repoId,
          parentIds,
          title,
          summary: `Racing ${lane} vs ${lanes[1 - idx]} — ${deriveDistilledSummary(cleanPrompt) || cleanPrompt}`,
          status: 'running',
          step: 'do',
          agent: lane,
          files: [],
          rawInput: cleanPrompt,
          rawLog: [{ id: `lg-${newId}`, role: 'user', content: handoffPrompt }],
          conversationId: convId,
          updatedMinutesAgo: 0,
          createdOrder: activeRepo.nodes.length + idx + 1,
        };
      });

      commitOverlay(
        (prev) => {
          let next = prev;
          for (const node of raceNodes) {
            next = addWorkNodeInOverlay(next, node);
          }
          const grp = createGroupInOverlay(next, activeRepo.repoId, createdIds, {
            title: `Race: ${laneA} vs ${laneB}`,
            tone: 'amber',
            repoNodes: [...activeRepo.nodes, ...raceNodes],
          });
          return grp.overlay;
        },
        `Started /race (${laneA} vs ${laneB}) — 2 sibling branches spawned.`,
        true
      );
      setSelectedIds(createdIds);
      setCliDrawerOpen(false);
      appendCliLog(`/race ${laneA} ${laneB}`, `Spawned 2 parallel branches`, raceNodes.map((n) => `- ${n.title}`).join('\n'));
    },
    [
      activeRepo.nodes,
      activeRepo.repoId,
      appendCliLog,
      commitOverlay,
      laneSettings,
      onDispatchWorkStep,
      selectedEffort,
      selectedMode,
      selectedNodes,
    ]
  );

  const handleRunSlashCommand = useCallback(
    async (rawInput: string) => {
      const parsed = parseWorkGraphSlashCommand(rawInput);
      if (!parsed) return;
      const { command, args, rawArg } = parsed;
      const focusedNode = inspectedNode ?? (selectedNodes.length === 1 ? selectedNodes[0] : null);

      // 1. Modes: /build /plan /architect /ask
      if ((CLI_MODES as readonly string[]).includes(command)) {
        const nextMode = command as CliMode;
        setSelectedMode(nextMode);
        appendCliLog(`/${command}`, `Switched mode to /${nextMode}`, `mode = ${nextMode}`);
        showToast(nextMode === 'build' ? 'Mode set to /build.' : `/${nextMode} for the next message.`);
        return;
      }

      // 2. Effort: /effort <level>
      if (command === 'effort') {
        const target = (args[0] || '').toLowerCase();
        if ((CLI_EFFORTS as readonly string[]).includes(target)) {
          setSelectedEffort(target as CliEffort);
          appendCliLog(rawInput, `Effort set to ${target}`, `effort = ${target}`);
          showToast(`Reasoning effort: ${target}.`);
        } else {
          setCliDrawerTab('routing');
          setCliDrawerOpen(true);
          appendCliLog(rawInput, `Current effort: ${selectedEffort}`, `Valid levels: ${CLI_EFFORTS.join(', ')}`);
        }
        return;
      }

      // 3. Agent / Lane: /agent <lane>
      if (command === 'agent') {
        const target = (args[0] || '').toLowerCase();
        if ((CLI_LANES as readonly string[]).includes(target)) {
          setSelectedAgent(target as CliLane);
          setSelectedModel('');
          appendCliLog(rawInput, `Active lane set to ${target}`, `lane = ${target}`);
          showToast(`Execution lane: ${target}.`);
        } else {
          setCliDrawerTab('routing');
          setCliDrawerOpen(true);
          appendCliLog(rawInput, `Current lane: ${selectedAgent}`, `Available lanes: ${CLI_LANES.join(', ')}`);
        }
        return;
      }

      // 4. Model pin: /model [slug]
      if (command === 'model') {
        if (rawArg) {
          const nextModel = rawArg === 'auto' || rawArg === 'clear' ? '' : rawArg;
          setSelectedModel(nextModel);
          appendCliLog(rawInput, nextModel ? `Pinned model: ${nextModel}` : 'Reset model to auto', `model = ${nextModel || 'auto'}`);
          showToast(nextModel ? `Pinned model ${nextModel}.` : 'Model reset to auto.');
        } else {
          setModelPickerOpen(true);
        }
        return;
      }

      // 5. Race: /race <lane1> <lane2> <prompt>
      if (command === 'race') {
        const l1 = (args[0] || '').toLowerCase();
        const l2 = (args[1] || '').toLowerCase();
        const raceBody = args.slice(2).join(' ').trim();
        if (
          (CLI_LANES as readonly string[]).includes(l1) &&
          (CLI_LANES as readonly string[]).includes(l2) &&
          raceBody
        ) {
          handleLaunchRace(l1 as CliLane, l2 as CliLane, raceBody);
        } else {
          setCliDrawerTab('routing');
          setCliDrawerOpen(true);
          showToast('Pick 2 lanes & prompt in Routing & Race.');
        }
        return;
      }

      // 6. Graph commands: /group, /autogroup, /merge, /branch, /rewind
      if (command === 'group') {
        handleGroupSelectedNodes(rawArg || undefined);
        appendCliLog(rawInput, 'Grouped selected nodes', rawArg || 'Auto-titled group');
        return;
      }
      if (command === 'autogroup') {
        handleAutoGroupRepo();
        appendCliLog('/autogroup', 'Auto-grouped active repo nodes', 'Clustered by subsystem & lifecycle');
        return;
      }
      if (command === 'merge') {
        if (selectedNodes.length >= 2) {
          handleOpenBranchMerge(selectedNodes[0].id, selectedNodes[1].id);
          appendCliLog('/merge', `Opened 2→1 merge for "${selectedNodes[0].title}" + "${selectedNodes[1].title}"`, '');
        } else {
          showToast('Shift+Click 2 branches first, then run /merge.');
        }
        return;
      }
      if (command === 'branch') {
        const title = rawArg || `Branch from ${focusedNode?.title || activeRepo.repoId}`;
        const newId = `branch-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
        const branchNode: WorkNode = {
          id: newId,
          repoId: activeRepo.repoId,
          parentIds: focusedNode ? [focusedNode.id] : [],
          title: deriveCleanNodeTitle(title),
          summary: `Branched via /branch${focusedNode ? ` from "${focusedNode.title}"` : ''}.`,
          status: 'queued',
          step: 'do',
          agent: selectedAgent,
          files: [],
          updatedMinutesAgo: 0,
          createdOrder: activeRepo.nodes.length + 1,
        };
        commitOverlay((prev) => addWorkNodeInOverlay(prev, branchNode), `Branched "${branchNode.title}".`, true);
        setSelectedIds([newId]);
        appendCliLog(rawInput, `Created branch "${branchNode.title}"`, '');
        return;
      }
      if (command === 'rewind') {
        const prevOverlay = undoPastRef.current.pop();
        if (prevOverlay) {
          undoFutureRef.current.push(overlay);
          setOverlay(prevOverlay);
          onChangeOverlay(prevOverlay);
          showToast('Rewound last canvas edit.');
          appendCliLog('/rewind', 'Rewound last canvas edit', '');
        } else {
          showToast('Nothing to rewind.');
        }
        return;
      }

      // 7. Node-scoped actions: /retry, /steer, /queue, /diff, /rename, /shelve, /unarchive, /pin
      if (command === 'retry') {
        if (!focusedNode) {
          showToast('Select a node to retry.');
          return;
        }
        const retryMsg = rawArg || 'Retry this step cleanly and run verification checks.';
        const sender = onSendNodeChat;
        const convId = sender(focusedNode, retryMsg, laneSettings);
        commitOverlay(
          (prev) =>
            patchWorkNodeInOverlay(prev, focusedNode.id, {
              status: 'running',
              step: 'do',
              needsYouQuestion: null,
              conversationId: convId, // this turn's copy; the one before is gone
              updatedMinutesAgo: 0,
            }),
          `Retrying "${focusedNode.title}".`,
          true
        );
        appendCliLog('/retry', `Retried "${focusedNode.title}"`, retryMsg);
        return;
      }
      if (command === 'steer') {
        if (!focusedNode || !rawArg) {
          showToast('Select a node and provide steering text: /steer <instruction>');
          return;
        }
        const sender = onSendNodeChat;
        sender(focusedNode, `[STEER] ${rawArg}`, laneSettings);
        showToast(`Steered "${focusedNode.title}".`);
        appendCliLog(rawInput, `Sent steering instruction to "${focusedNode.title}"`, rawArg);
        return;
      }
      if (command === 'queue') {
        if (!focusedNode || !rawArg) {
          showToast('Select a node and provide follow-up text: /queue <prompt>');
          return;
        }
        const newId = `queued-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
        const queuedNode: WorkNode = {
          id: newId,
          repoId: activeRepo.repoId,
          parentIds: [focusedNode.id],
          title: deriveCleanNodeTitle(rawArg),
          summary: `Queued behind "${focusedNode.title}": ${deriveDistilledSummary(rawArg) || rawArg}`,
          status: 'queued',
          step: 'do',
          agent: selectedAgent,
          files: [],
          rawInput: rawArg,
          updatedMinutesAgo: 0,
          createdOrder: activeRepo.nodes.length + 1,
        };
        commitOverlay((prev) => addWorkNodeInOverlay(prev, queuedNode), `Queued "${queuedNode.title}" behind "${focusedNode.title}".`, true);
        setSelectedIds([newId]);
        appendCliLog(rawInput, `Queued behind "${focusedNode.title}"`, rawArg);
        return;
      }
      if (command === 'diff') {
        if (focusedNode) {
          setInspectedNodeId(focusedNode.id);
          setCheckpointFor(focusedNode.id);
          showToast(`Opened diffs for "${focusedNode.title}".`);
        } else {
          showToast('Select a node to inspect its diff.');
        }
        return;
      }
      if (command === 'rename') {
        if (!rawArg) {
          showToast('Usage: /rename <new title>');
          return;
        }
        if (focusedNode) {
          commitOverlay(
            (prev) => patchWorkNodeInOverlay(prev, focusedNode.id, { title: rawArg }),
            `Renamed to "${rawArg}".`,
            true
          );
        }
        try {
          await apiFetch('/api/rat/cli-action', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'rename', title: rawArg }),
          });
        } catch {
          // Local rename already committed
        }
        appendCliLog(rawInput, `Renamed to "${rawArg}"`, '');
        return;
      }
      if (command === 'shelve') {
        if (focusedNode) {
          handleShelveNode(focusedNode);
          appendCliLog('/shelve', `Shelved "${focusedNode.title}"`, '');
        } else {
          showToast('Select a node to shelve.');
        }
        return;
      }
      if (command === 'unarchive') {
        setOpenGhostAnchor('repo');
        appendCliLog('/unarchive', 'Opened shelved items drawer', '');
        return;
      }
      if (command === 'pin') {
        if (focusedNode) {
          commitOverlay(
            (prev) => patchWorkNodeInOverlay(prev, focusedNode.id, { status: 'pinned', step: 'you' }),
            `Pinned "${focusedNode.title}".`,
            true
          );
          appendCliLog('/pin', `Pinned "${focusedNode.title}"`, '');
        } else {
          showToast('Select a node to pin.');
        }
        return;
      }
      if (command === 'cancel') {
        showToast('Cancelled active prompt draft.');
        appendCliLog('/cancel', 'Cancellation signal noted', 'Stopped pending draft/selection');
        return;
      }
      if (command === 'projects') {
        const list = workspace.repos.map((r) => `${r.repoId} (${r.nodes.length} nodes)`).join('\n');
        appendCliLog('/projects', `${workspace.repos.length} repositories discovered`, list);
        setCliDrawerTab('console');
        setCliDrawerOpen(true);
        return;
      }
      if (command === 'help') {
        setCliDrawerTab('console');
        setCliDrawerOpen(true);
        return;
      }

      // 8. Handoff / Compact / Trim / Undo -> real /api/rat-core/* endpoints
      if (command === 'handoff' || command === 'compact') {
        try {
          const res = await apiFetch('/api/rat-core/handoff', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({}),
          });
          const data = (await res.json()) as { ok?: boolean; summary?: string; error?: string; tokens_saved?: number };
          const msg = data.summary || data.error || 'Handoff brief generated.';
          appendCliLog(`/${command}`, msg, JSON.stringify(data, null, 2), Boolean(res.ok));
          showToast(msg);
        } catch {
          if (focusedNode) {
            void handleSmartHandoff(focusedNode);
          } else {
            showToast('Handoff prepared locally.');
          }
        }
        return;
      }
      if (command === 'trim') {
        try {
          const res = await apiFetch('/api/rat-core/trim', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({}),
          });
          const data = (await res.json()) as { ok?: boolean; summary?: string; error?: string };
          const msg = data.summary || data.error || 'Trimmed bloated turns.';
          appendCliLog('/trim', msg, JSON.stringify(data, null, 2), Boolean(res.ok));
          showToast(msg);
        } catch {
          showToast('Trim failed — RAT backend offline.');
        }
        return;
      }
      if (command === 'undo') {
        const applyNow = args[0]?.toLowerCase() === 'apply';
        try {
          const res = await apiFetch('/api/rat-core/undo', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ apply: applyNow }),
          });
          const data = (await res.json()) as { ok?: boolean; summary?: string; error?: string; can_undo?: boolean };
          const msg = data.summary || data.error || (applyNow ? 'Applied reverse patch.' : 'Undo dry-run checked.');
          appendCliLog(rawInput, msg, JSON.stringify(data, null, 2), Boolean(res.ok));
          setCliDrawerTab('console');
          setCliDrawerOpen(true);
          showToast(msg);
        } catch {
          showToast('Undo check unavailable while RAT backend is offline.');
        }
        return;
      }

      // 9. Read-only /api/rat/exec subcommands
      if (command === 'status' || command === 'vitals' || command === 'efficiency' || command === 'history') {
        const res = await loadExecTab(command);
        appendCliLog(`/${command}`, `rat ${command}`, res.text, res.ok);
        setCliDrawerTab('console');
        setCliDrawerOpen(true);
        return;
      }

      // 10. Backend CLI Parity Actions: /lean, /diet, /assist, /budget, /health, /quota, /cost, /router, /ladder, /ps, /skills, /env, /check
      const mappedAction =
        command === 'health' ? 'doctor' : command === 'ps' ? 'jobs' : command;
      const boolValue =
        args[0]?.toLowerCase() === 'on'
          ? true
          : args[0]?.toLowerCase() === 'off'
            ? false
            : null;
      const numericBudget =
        mappedAction === 'budget' && args[0] !== undefined ? Number(args[0]) : undefined;

      try {
        const res = await apiFetch('/api/rat/cli-action', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: mappedAction,
            value: mappedAction === 'budget' ? numericBudget : boolValue,
          }),
        });
        const data = (await res.json()) as { ok?: boolean; summary?: string; output?: string; error?: string };
        const summary = data.summary || data.error || `/${command} complete`;
        appendCliLog(rawInput, summary, data.output || summary, Boolean(data.ok !== false));
        showToast(summary);
        if (['quota', 'cost', 'router', 'ladder', 'doctor', 'jobs', 'skills', 'env', 'check'].includes(mappedAction)) {
          setCliDrawerTab('console');
          setCliDrawerOpen(true);
        }
      } catch {
        appendCliLog(rawInput, `Unknown or offline CLI command: /${command}`, 'Open CLI Console for available commands.', false);
        showToast(`Could not run /${command}.`);
      }
    },
    [
      activeRepo.nodes.length,
      activeRepo.repoId,
      appendCliLog,
      commitOverlay,
      handleAutoGroupRepo,
      handleGroupSelectedNodes,
      handleLaunchRace,
      handleOpenBranchMerge,
      handleShelveNode,
      handleSmartHandoff,
      inspectedNode,
      laneSettings,
      loadExecTab,
      onAnswerWorkStep,
      onChangeOverlay,
      onSendNodeChat,
      overlay,
      selectedAgent,
      selectedEffort,
      selectedNodes,
      showToast,
      workspace.repos,
    ]
  );

  const dockSlashSuggestions = useMemo<WorkGraphCliCommandDef[]>(() => {
    if (!promptDraft.startsWith('/')) return [];
    return filterCliCommands(promptDraft, 9);
  }, [promptDraft]);

  runSlashRef.current = handleRunSlashCommand;
  dockSlashSuggestionsRef.current = dockSlashSuggestions;

  useEffect(() => {
    setDockSlashIndex(0);
  }, [promptDraft]);

  const searchResults = useMemo(
    () =>
      searchWorkspaceWithDeepArchive({
        workspace,
        archiveEntries: effectiveArchiveEntries,
        archiveState,
        overlay,
        query: searchQuery,
      }),
    [archiveState, effectiveArchiveEntries, overlay, searchQuery, workspace]
  );

  // Keep right pane mutually exclusive: opening a node inspector closes Collision Resolver, Merge Panel & Domain Inspector
  useEffect(() => {
    if (inspectedNodeId) {
      setActiveCollision(null);
      setPendingMergePair(null);
      setSelectedDomainId(null);
    }
  }, [inspectedNodeId]);

  const pendingCollisionRef = useRef<CollisionRef | null>(null);
  useEffect(() => {
    if (pendingCollisionRef.current) {
      const next = pendingCollisionRef.current;
      pendingCollisionRef.current = null;
      setActiveCollision(next);
      setSelectedIds([next.fromId, next.toId]);
    } else {
      setActiveCollision(null);
    }
    setSelectedDomainId(null);
  }, [activeRepo.repoId]);

  const resolvedCollisionPair = useMemo<CollisionPair | null>(() => {
    if (!activeCollision) return null;
    return resolveCollisionPair(activeRepo.nodes, activeCollision);
  }, [activeCollision, activeRepo.nodes]);

  const fallbackProjectMap = useMemo(
    () => buildFallbackProjectMap(activeRepo),
    [activeRepo]
  );

  const effectiveProjectMap = useMemo<ProjectMapPayload>(() => {
    const cached = projectMapByRepo[activeRepo.repoId];
    if (cached && cached.available && cached.subsystems.length > 0) {
      return cached;
    }
    return fallbackProjectMap;
  }, [activeRepo.repoId, fallbackProjectMap, projectMapByRepo]);

  const projectMapInFlightRef = useRef<Set<string>>(new Set());
  const projectMapCacheRef = useRef<Record<string, ProjectMapPayload>>({});
  projectMapCacheRef.current = projectMapByRepo;

  const capGraphByRepoRef = useRef(capGraphByRepo);
  capGraphByRepoRef.current = capGraphByRepo;
  const capGraphInFlightRef = useRef<Set<string>>(new Set());
  // A remembered graph shows at once but is still refreshed once per visit
  const capGraphFetchedRef = useRef<Set<string>>(new Set());

  const fetchCapabilityGraph = useCallback(
    async (repoId: string, force = false) => {
      if (!liveAvailable || !repoId) return;
      if (capGraphInFlightRef.current.has(repoId)) return;
      if (!force && capGraphFetchedRef.current.has(repoId)) return;
      capGraphInFlightRef.current.add(repoId);
      capGraphFetchedRef.current.add(repoId);
      let graph: CapabilityGraphPayload | null = null;
      try {
        const res = await apiFetch(
          `/api/rat/capability-graph?project=${encodeURIComponent(repoId)}`
        );
        if (res.ok) graph = normalizeCapabilityGraphPayload(await res.json());
      } catch {
        // Handled below: no graph means the folder-based areas are used.
      } finally {
        capGraphInFlightRef.current.delete(repoId);
      }
      if (graph && graph.nodes.length > 0) {
        const loaded = graph;
        setCapGraphByRepo((prev) => ({ ...prev, [repoId]: loaded }));
        patchGraphSnapshot({ capability: { [repoId]: loaded } });
        return;
      }
      setCapGraphByRepo((prev) =>
        prev[repoId]
          ? prev
          : {
              ...prev,
              [repoId]: { available: false, source: 'live', project: repoId, head: '', nodes: [], edges: [] },
            }
      );
    },
    [liveAvailable]
  );

  const fetchProjectMap = useCallback(
    async (repoId: string, force = false) => {
      if (!liveAvailable) return;
      if (projectMapInFlightRef.current.has(repoId)) return;
      if (!force && projectMapCacheRef.current[repoId]) return;
      projectMapInFlightRef.current.add(repoId);
      try {
        const res = await apiFetch(
          `/api/rat/project-map?project=${encodeURIComponent(repoId)}`
        );
        if (!res.ok) return;
        const data: unknown = await res.json();
        const normalized = normalizeProjectMapPayload(data);
        if (normalized) {
          setProjectMapByRepo((prev) => ({ ...prev, [repoId]: normalized }));
        }
      } catch {
        // Offline / sample fallback stays active seamlessly
      } finally {
        projectMapInFlightRef.current.delete(repoId);
      }
    },
    [liveAvailable]
  );

  // Zero-token live architectural capability graph fetch on repo switch (ref-cached, 0 polling)
  useEffect(() => {
    if (!liveAvailable) return;
    void fetchCapabilityGraph(activeRepo.repoId, false);
  }, [activeRepo.repoId, fetchCapabilityGraph, liveAvailable]);

  // Load the areas of the other working repos in advance, one at a time, so switching is instant
  const reposWithWork = workspace.repos
    .filter((r) => r.nodes.length > 0)
    .map((r) => r.repoId)
    .slice(0, 8)
    .join('\n');
  useEffect(() => {
    if (!liveAvailable || !reposWithWork) return;
    let stopped = false;
    const timer = window.setTimeout(() => {
      void (async () => {
        for (const repoId of reposWithWork.split('\n')) {
          if (stopped) return;
          // One remembered from the last visit will do until the repo is opened
          if (!capGraphByRepoRef.current[repoId]) await fetchCapabilityGraph(repoId, false);
        }
      })();
    }, 1500);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [fetchCapabilityGraph, liveAvailable, reposWithWork]);

  // Zero-token Project Map brief cache fetch when inspecting a domain or opening Quick Switcher
  useEffect(() => {
    if (!liveAvailable) return;
    if (!selectedDomainId && !quickSwitcherOpen) return;
    void fetchProjectMap(activeRepo.repoId, false);
  }, [activeRepo.repoId, fetchProjectMap, liveAvailable, quickSwitcherOpen, selectedDomainId]);

  const handleGenerateSubsystemBrief = useCallback(
    async (sub: ProjectMapSubsystem) => {
      setBriefLoadingId(sub.id);
      const repoId = activeRepo.repoId;
      try {
        let text = '';
        let updatedAt = new Date().toISOString();
        if (liveAvailable && effectiveProjectMap.source === 'live') {
          const res = await apiFetch('/api/rat/project-map/brief', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              project: repoId,
              subsystemId: sub.id,
              label: sub.label,
              head: effectiveProjectMap.head,
              commits: sub.commits,
              chats: sub.chats,
              sampleFiles: sub.sampleFiles,
            }),
          });
          if (res.ok) {
            const data = (await res.json()) as { ok?: boolean; text?: string; updatedAt?: string };
            if (data.ok && data.text) {
              text = data.text;
              if (data.updatedAt) updatedAt = data.updatedAt;
            }
          }
        }
        if (!text) {
          const latest = sub.commits[0]?.subject || `Tracks ${sub.fileCount} files in ${sub.id}/.`;
          text = [
            `Done: ${latest}`,
            `Active: ${sub.chats.length} linked branch(es) touching ${sub.sampleFiles.slice(0, 3).join(', ') || `${sub.id}/`}.`,
            `Next: Click any linked node below to jump straight into its chat.`,
          ].join('\n');
        }
        setProjectMapByRepo((prev) => {
          const base = prev[repoId] ?? effectiveProjectMap;
          return {
            ...prev,
            [repoId]: applySubsystemBrief(base, sub.id, text, updatedAt),
          };
        });
      } finally {
        setBriefLoadingId(null);
      }
    },
    [activeRepo.repoId, effectiveProjectMap, liveAvailable]
  );

  const handleOpenCollision = useCallback(
    (ref: CollisionRef) => {
      setCanvasMenuOpen(false);
      setOpenGhostAnchor(null);
      setInspectedNodeId(null);
      setInspectedShelvedKey(null);
      setSelectedDomainId(null);
      setSelectedEdgeId(null);
      setSelectedIds([ref.fromId, ref.toId]);
      setActiveCollision(ref);
      // Frame the colliding pair cleanly after the right-pane resize settles
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => {
          focusOnNode(ref.fromId);
        });
      });
    },
    [focusOnNode]
  );

  const handleResolveSharedFile = useCallback(
    (sharedFile: string, chatIds?: string[]) => {
      const ids = chatIds && chatIds.length >= 2
        ? chatIds
        : activeRepo.nodes
            .filter((n) => !n.isCollapsedStack && n.files.some((f) => f.path === sharedFile))
            .map((n) => n.id);
      if (ids.length >= 2) {
        handleOpenCollision({ fromId: ids[0], toId: ids[1], filePath: sharedFile });
      } else {
        setArtifactViewer({ filePath: sharedFile, project: activeRepo.repoId });
      }
    },
    [activeRepo.nodes, activeRepo.repoId, handleOpenCollision]
  );

  const handleQueueCollisionBehind = useCallback(
    (firstNode: WorkNode, queuedNode: WorkNode, filePath: string) => {
      commitOverlay(
        (prev) => queueNodeBehindInOverlay(prev, activeRepo.nodes, firstNode, queuedNode, filePath),
        `Queued "${queuedNode.title}" behind "${firstNode.title}" — conflict cleared.`,
        true
      );
      setActiveCollision(null);
      setSelectedIds([queuedNode.id]);
    },
    [activeRepo.nodes, commitOverlay]
  );

  const handleMergeCollisionBranches = useCallback(
    (pair: CollisionPair) => {
      // Open explicit 2-into-1 branch merge confirmation with combined diff summary
      handleOpenBranchMerge(pair.nodeA.id, pair.nodeB.id);
    },
    [handleOpenBranchMerge]
  );

  const quickJumpEntries = useMemo(
    () =>
      buildQuickJumpEntries({
        repos: workspace.repos,
        activeRepoId: activeRepo.repoId,
        projectMap: effectiveProjectMap,
        activeSharedEdges: layout.edges,
      }),
    [activeRepo.repoId, effectiveProjectMap, layout.edges, workspace.repos]
  );

  const handleSelectQuickJump = useCallback(
    (entry: QuickJumpEntry) => {
      setQuickSwitcherOpen(false);
      setMobileRailOpen(false);
      setCanvasMenuOpen(false);

      if (entry.kind === 'command') {
        if (entry.commandId === 'view_chats') {
          setInspectedNodeId(null);
          if (activeRepo.repoId === '_inbox') {
            const first = workspace.repos.find((r) => r.repoId !== '_inbox');
            if (first) setActiveRepoId(first.repoId);
          }
          setGraphView('chats');
          writeLocal(GRAPH_VIEW_KEY, 'chats');
        } else if (entry.commandId === 'view_files') {
          setInspectedNodeId(null);
          setSelectedIds([]);
          setPickedFilePath(null);
          setPickedPartId(null);
          setHexResetTick((n) => n + 1);
          if (activeRepo.repoId === '_inbox') {
            const first = workspace.repos.find((r) => r.repoId !== '_inbox');
            if (first) setActiveRepoId(first.repoId);
          }
          setGraphView('files');
          writeLocal(GRAPH_VIEW_KEY, 'files');
        } else if (entry.commandId === 'view_inbox') {
          setInspectedNodeId(null);
          setActiveRepoId('_inbox');
        } else if (entry.commandId === 'toggle_theme') {
          const cur = readTheme(window.localStorage);
          applyTheme(cur === 'dark' ? 'light' : 'dark');
        } else if (entry.commandId === 'shortcuts_help') {
          setShortcutsOpen(true);
        }
        return;
      }

      if (entry.kind === 'artifact' && entry.filePath) {
        setArtifactViewer({
          filePath: entry.filePath,
          displayName: entry.title,
          project: entry.repoId,
        });
        return;
      }

      if (entry.kind === 'repo') {
        setInspectedNodeId(null);
        setInspectedShelvedKey(null);
        setActiveCollision(null);
        if (entry.repoId !== activeRepo.repoId) {
          setActiveRepoId(entry.repoId);
        } else {
          fitGraphToViewport(layout.bounds, true);
        }
        return;
      }

      if (entry.kind === 'subsystem') {
        const matchedDomain =
          activeCapabilityGraph.nodes.find((d) => d.id === entry.subsystemId) ??
          activeCapabilityGraph.nodes[0];
        if (matchedDomain) {
          handleSelectDomain(matchedDomain.id);
        }
        return;
      }

      if (entry.kind === 'file' && entry.collision) {
        setInspectedNodeId(null);
        setInspectedShelvedKey(null);
        setSelectedDomainId(null);
        if (entry.repoId !== activeRepo.repoId) {
          pendingCollisionRef.current = entry.collision;
          setActiveRepoId(entry.repoId);
        } else {
          handleOpenCollision(entry.collision);
        }
        return;
      }

      if (entry.nodeId) {
        setInspectedShelvedKey(null);
        setActiveCollision(null);
        setSelectedDomainId(null);
        setSelectedIds([entry.nodeId]);
        setInspectedNodeId(entry.nodeId);
        if (entry.repoId !== activeRepo.repoId) {
          pendingCenterNodeIdRef.current = entry.nodeId;
          setActiveRepoId(entry.repoId);
        } else {
          focusOnNode(entry.nodeId);
        }
      }
    },
    [
      activeCapabilityGraph.nodes,
      activeRepo.repoId,
      fitGraphToViewport,
      focusOnNode,
      handleOpenCollision,
      handleSelectDomain,
      layout.bounds,
      workspace.repos,
    ]
  );

  // Reusable inline popover for node-attached and repo-level "+N shelved" ghost badges
  // One line under the open chat's vitals: what it changed, and what can be done from here
  const renderCheckpoint = (node: WorkNode) => (
    <CheckpointItem
      nodeId={node.id}
      summary={node.summary}
      files={node.files}
      diff={node.diff || loadedLogs[node.id]?.latestDiff}
      open={checkpointFor === node.id}
      onToggle={() => setCheckpointFor((cur) => (cur === node.id ? null : node.id))}
      actions={
        node.isCollapsedStack
          ? []
          : [
              { label: 'Retry', onRun: () => void handleRunSlashCommand('/retry') },
              { label: 'Handoff', onRun: () => void handleSmartHandoff(node) },
              { label: 'Copy .md', onRun: () => copyNodeMarkdown(node) },
              { label: 'Export', onRun: () => exportNodeMarkdown(node) },
              {
                label: 'Fork',
                testId: 'inspector-fork-btn',
                onRun: () => {
                  setSelectedIds([node.id]);
                  setPendingSpawn(null);
                  setInspectedNodeId(null);
                  window.setTimeout(() => promptInputRef.current?.focus(), 20);
                },
              },
              {
                label: 'Zoom subtree',
                testId: 'inspector-zoom-btn',
                onRun: () => {
                  setZoomRootId(node.id);
                  setSelectedIds([node.id]);
                },
              },
              { label: 'Split tasks', testId: 'inspector-split-btn', onRun: () => handleOpenSplitForNode(node) },
              {
                label: assistBusy === 'split' ? 'Splitting…' : 'AI Split',
                testId: 'inspector-ai-split-btn',
                disabled: assistBusy === 'split',
                onRun: () => void handleAiSplitNode(node),
              },
            ]
      }
    >
      {splitDrafts && (
        <div
          data-testid="split-tasks-panel"
          className="space-y-2.5 rounded-[8px] border border-[var(--border)] bg-[var(--bg-subtle)] p-3"
        >
          <div className="flex items-center justify-between">
            <span className="text-[11.5px] font-medium text-[var(--ink)]">
              Split into parallel tasks (0 tok preview)
            </span>
            <button
              type="button"
              onClick={() => setSplitDrafts(null)}
              className="text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
            >
              ×
            </button>
          </div>
          <div className="space-y-2">
            {splitDrafts.map((draft, idx) => (
              <div key={idx} className="flex items-start gap-1.5">
                <div className="min-w-0 flex-1 space-y-1">
                  <input
                    type="text"
                    aria-label={`Subtask ${idx + 1} title`}
                    value={draft.title}
                    onChange={(e) => {
                      const val = e.target.value;
                      setSplitDrafts((prev) =>
                        prev
                          ? prev.map((item, i) => (i === idx ? { ...item, title: val } : item))
                          : prev
                      );
                    }}
                    placeholder="Subtask title"
                    className="w-full rounded-[5px] border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-[12px] font-medium text-[var(--ink)] outline-none focus:border-[var(--accent)]"
                  />
                  <input
                    type="text"
                    aria-label={`Subtask ${idx + 1} prompt`}
                    value={draft.prompt}
                    onChange={(e) => {
                      const val = e.target.value;
                      setSplitDrafts((prev) =>
                        prev
                          ? prev.map((item, i) => (i === idx ? { ...item, prompt: val } : item))
                          : prev
                      );
                    }}
                    placeholder="Prompt sent to worker"
                    className="w-full rounded-[5px] border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-[11.5px] text-[var(--ink-secondary)] outline-none focus:border-[var(--accent)]"
                  />
                </div>
                <button
                  type="button"
                  aria-label="Remove subtask"
                  onClick={() =>
                    setSplitDrafts((prev) =>
                      prev ? prev.filter((_, i) => i !== idx) : prev
                    )
                  }
                  className="mt-1 px-1 text-[var(--muted)] hover:text-[var(--danger)] cursor-pointer"
                >
                  ×
                </button>
              </div>
            ))}
          </div>
          <div className="flex items-center justify-between gap-2 pt-1">
            <button
              type="button"
              onClick={() =>
                setSplitDrafts((prev) => [
                  ...(prev ?? []),
                  { title: 'New subtask', prompt: '' },
                ])
              }
              className="text-[11.5px] text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
            >
              + Add task
            </button>
            <button
              type="button"
              data-testid="spawn-split-btn"
              onClick={() => handleSpawnSplitTasks(node, splitDrafts)}
              className="rounded-[6px] bg-[var(--btn-primary)] px-3 py-1 text-[12px] font-medium text-[var(--btn-primary-ink)] hover:opacity-90 cursor-pointer"
            >
              Spawn {splitDrafts.length} tasks
            </button>
          </div>
        </div>
      )}
    </CheckpointItem>
  );

  const renderGhostPopover = (items: readonly ShelvedDisplayItem[], anchorKey: string) => (
    <div
      role="dialog"
      aria-label="Shelved items"
      data-testid={`ghost-popover-${anchorKey}`}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      className="pointer-events-auto z-40 w-[308px] rounded-[9px] border border-[var(--border)] bg-[var(--bg)] p-2 text-left text-[12px] text-[var(--ink)] shadow-[0_8px_24px_rgba(20,20,19,0.12)]"
    >
      <div className="mb-1.5 flex items-center justify-between px-1.5 pb-1 border-b border-[var(--border)]/70">
        <span className="font-mono text-[10.5px] uppercase tracking-wide text-[var(--muted)]">
          Shelved ({items.length}) · off-canvas
        </span>
        <button
          type="button"
          aria-label="Close shelved popover"
          onClick={() => setOpenGhostAnchor(null)}
          className="px-1 text-[13px] text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
        >
          ×
        </button>
      </div>
      <div className="max-h-60 space-y-1 overflow-y-auto">
        {items.map((item) => (
          <div
            key={item.key}
            data-testid={`ghost-item-${item.entryId}`}
            className="rounded-[7px] border border-[var(--border)]/70 bg-[var(--bg-subtle)]/55 px-2.5 py-2 hover:border-[var(--ink-secondary)]/50 transition-colors"
          >
            <button
              type="button"
              onClick={() => {
                setInspectedNodeId(null);
                setInspectedShelvedKey(item.key);
                setOpenGhostAnchor(null);
              }}
              className="block w-full text-left cursor-pointer"
            >
              <div className="flex items-center justify-between gap-2 font-mono text-[10.5px] text-[var(--muted)]">
                <span className="capitalize">
                  {item.workStatus} · {item.source}
                </span>
                <span>{formatShortAge(item.updatedMinutesAgo)}</span>
              </div>
              <div className="mt-0.5 line-clamp-2 text-[12.5px] font-medium leading-snug text-[var(--ink)]">
                {item.title}
              </div>
              <p className="mt-0.5 line-clamp-1 text-[11px] text-[var(--muted)]">
                {item.summary}
              </p>
            </button>
            <div className="mt-2 flex items-center gap-1.5">
              <button
                type="button"
                data-testid={`ghost-restore-${item.entryId}`}
                onClick={() => handleRestoreShelvedItem(item)}
                className="rounded-[5px] border border-[var(--border)] bg-[var(--bg)] px-2 py-0.5 text-[11px] font-medium text-[var(--ink)] hover:border-[var(--ink-secondary)] cursor-pointer"
              >
                Restore
              </button>
              <button
                type="button"
                data-testid={`ghost-done-${item.entryId}`}
                onClick={() => handleMarkShelvedDone(item)}
                className="rounded-[5px] border border-[var(--border)] bg-[var(--bg)] px-2 py-0.5 text-[11px] text-[var(--ink-secondary)] hover:border-[var(--ink-secondary)] hover:text-[var(--ink)] cursor-pointer"
              >
                Done
              </button>
              <button
                type="button"
                data-testid={`ghost-bin-${item.entryId}`}
                onClick={() => handleBinShelvedItem(item)}
                className="ml-auto rounded-[5px] border border-[var(--border)] bg-[var(--bg)] px-2 py-0.5 text-[11px] text-[var(--danger)] hover:border-[var(--danger)] cursor-pointer"
              >
                Bin
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );

  // --- Single 196px Left Rail ---

  const renderLeftRail = () => (
    <aside
      aria-label="Work Graph repositories"
      className="relative flex h-full w-[220px] shrink-0 flex-col border-r border-[var(--border)] bg-[var(--bg-sidebar)] text-[var(--ink)] select-none"
    >
      <div className="flex items-center justify-between gap-2 px-3.5 pt-4 pb-2">
        <span className="font-editorial text-[15.5px] font-medium tracking-[-0.01em] text-[var(--ink)]">
          Work Graph
        </span>
        <div className="flex items-center gap-1.5">
          {workspace.source === 'sample' && (
            hasRealLiveProjects ? (
              <button
                type="button"
                onClick={() => setPreviewSample(false)}
                className="text-[11px] text-[var(--accent)] hover:underline cursor-pointer"
              >
                Sample · Live
              </button>
            ) : (
              <span className="text-[11px] text-[var(--muted)]">Sample</span>
            )
          )}
          <button
            type="button"
            data-testid="sidebar-collapse-btn"
            onClick={toggleSidebarCollapsed}
            title="Collapse sidebar (⌘B)"
            aria-label="Collapse sidebar"
            className="hidden md:flex h-6 w-6 items-center justify-center rounded-[5px] text-[var(--muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] cursor-pointer"
          >
            <PanelLeftClose className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Cross-repo quick search (/switch · ⌘K) */}
      <div className="px-2.5 pb-2">
        <div className="relative flex items-center">
          <input
            type="search"
            aria-label="Search nodes across repositories"
            data-testid="rail-search-input"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search… (/switch)"
            className="w-full rounded-[6px] border border-[var(--border)] bg-[var(--bg)] pl-2.5 pr-9 py-1 text-[12px] text-[var(--ink)] placeholder:text-[var(--muted)] outline-none focus:border-[var(--accent)]"
          />
          <button
            type="button"
            data-testid="rail-quick-jump-btn"
            title="Quick jump (⌘K)"
            aria-label="Open quick jump modal"
            onClick={() => setQuickSwitcherOpen(true)}
            className="absolute right-1.5 rounded-[4px] border border-[var(--border)] bg-[var(--bg-subtle)] px-1 py-0.5 font-mono text-[9.5px] leading-none text-[var(--muted)] hover:border-[var(--ink-secondary)] hover:text-[var(--ink)] cursor-pointer"
          >
            ⌘K
          </button>
        </div>
        {searchQuery.trim() && (
          <div
            data-testid="rail-search-results"
            className="mt-1 space-y-1 max-h-64 overflow-y-auto rounded-[6px] border border-[var(--border)] bg-[var(--bg)] p-1"
          >
            {searchResults.activeHits.length === 0 && searchResults.deepArchiveHits.length === 0 ? (
              <div className="px-2 py-1 text-[11px] text-[var(--muted)]">No matches</div>
            ) : (
              <>
                {searchResults.activeHits.map(({ repoId, node }) => (
                  <button
                    key={`${repoId}:${node.id}`}
                    type="button"
                    data-testid={`search-active-hit-${node.id}`}
                    onClick={() => {
                      setSearchQuery('');
                      setInspectedShelvedKey(null);
                      handleJumpToWaitingNode(repoId, node.id);
                      setInspectedNodeId(node.id);
                    }}
                    className="flex w-full flex-col rounded-[5px] px-2 py-1 text-left hover:bg-[var(--bg-subtle)] cursor-pointer"
                  >
                    <span className="truncate text-[11.5px] font-medium text-[var(--ink)]">
                      {node.title}
                    </span>
                    <span className="truncate font-mono text-[10px] text-[var(--muted)]">
                      {repoId}
                    </span>
                  </button>
                ))}
                {searchResults.deepArchiveHits.length > 0 && (
                  <div
                    data-testid="search-deep-archive-group"
                    className={
                      searchResults.activeHits.length > 0
                        ? 'border-t border-[var(--border)]/70 pt-1'
                        : ''
                    }
                  >
                    <div className="px-2 py-0.5 font-mono text-[10px] uppercase tracking-wide text-[var(--muted)]">
                      Deep archive
                    </div>
                    {searchResults.deepArchiveHits.map((item) => (
                      <div
                        key={item.key}
                        className="flex items-center gap-1 rounded-[5px] px-2 py-1 hover:bg-[var(--bg-subtle)]"
                      >
                        <button
                          type="button"
                          data-testid={`search-archive-hit-${item.entryId}`}
                          onClick={() => {
                            setSearchQuery('');
                            if (item.repoId !== activeRepo.repoId) {
                              setActiveRepoId(item.repoId);
                            }
                            setInspectedNodeId(null);
                            setInspectedShelvedKey(item.key);
                          }}
                          className="min-w-0 flex-1 text-left cursor-pointer"
                        >
                          <div className="truncate text-[11.5px] font-medium text-[var(--ink-secondary)]">
                            {item.title}
                          </div>
                          <div className="truncate font-mono text-[10px] text-[var(--muted)]">
                            {item.repoId} · {item.workStatus}
                          </div>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setSearchQuery('');
                            handleRestoreShelvedItem(item);
                          }}
                          className="shrink-0 rounded-[4px] border border-[var(--border)] px-1.5 py-0.5 text-[10px] text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
                        >
                          Restore
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </div>

      {/* Top Section: Waiting on you (1-3 cross-repo needs_you nodes + 1-click Triage flow) */}
      {!noWorkYet && (
        <>
      <div className="flex items-center justify-between gap-2 px-3.5 pt-1 pb-1 text-[11px] font-medium text-[var(--muted)]">
        <span>Waiting on you</span>
        {waitingItems.length > 0 && (
        <button
          type="button"
          data-testid="rail-triage-btn"
          title="Ask the model to untangle and update the graph (Alt+N)"
          onClick={handleUntangleGraph}
          className="whitespace-nowrap font-mono text-[10.5px] font-medium text-[var(--accent)] hover:underline cursor-pointer"
        >
          {`Untangle (${waitingItems.length})`}
        </button>
        )}
      </div>
      <div className="px-2 pb-2 space-y-0.5">
        {waitingItems.length === 0 ? (
          <div className="px-2 py-1 text-[12px] text-[var(--muted)]">All clear</div>
        ) : (
          waitingItems.slice(0, 4).map(({ repoId, node }) => {
            const isActive =
              activeRepo.repoId === repoId && validSelectedIds.includes(node.id);
            return (
              <button
                key={`${repoId}:${node.id}`}
                type="button"
                data-testid={`waiting-jump-${repoId}-${node.id}`}
                onClick={() => handleOpenTriageItem({ repoId, node })}
                className={`flex w-full flex-col rounded-[6px] px-2 py-1.5 text-left transition-colors cursor-pointer ${
                  isActive
                    ? 'bg-[var(--bg-hover)] text-[var(--ink)]'
                    : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)]/70 hover:text-[var(--ink)]'
                }`}
              >
                <span className="flex items-center gap-1.5 text-[12px] font-medium leading-snug text-[var(--ink)]">
                  <span
                    className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent)]"
                    aria-hidden="true"
                  />
                  <span className="truncate">{node.title}</span>
                </span>
                {node.id !== workspace.repos.find((r) => r.repoId === repoId)?.home?.id && (
                  <span className="pl-3 text-[11px] text-[var(--muted)] truncate">
                    {plateTitles[repoId] || shownRepoName(repoId)}
                  </span>
                )}
              </button>
            );
          })
        )}
      </div>
        </>
      )}

      {/* Recursive Tree: Inbox (no-project notes) + Github ▸ active plates ▸ quiet folded */}
      <nav aria-label="Workspace tree" className="min-h-0 flex-1 overflow-y-auto px-2 pt-2 pb-2 space-y-0.5">
        {(() => {
          const inboxRepo = workspace.repos.find((r) => r.repoId === '_inbox');
          if (!inboxRepo || (hiddenRepos.includes('_inbox') && !showHiddenRepos)) return null;
          const isCurrent = activeRepo.repoId === '_inbox';
          const displayName = plateTitles['_inbox'] || 'Inbox';
          const fgCount = foregroundCountByRepo.get('_inbox')?.count ?? inboxRepo.nodes.length;
          return (
            <button
              type="button"
              data-testid="rail-repo-_inbox"
              onClick={() => handleSelectRepo('_inbox')}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setContextMenu({
                  x: e.clientX,
                  y: e.clientY,
                  header: displayName,
                  items: [
                    { id: 'open', label: 'Open Inbox', onSelect: () => handleSelectRepo('_inbox') },
                    { id: 'rename', label: 'Rename', onSelect: () => renamePlate('_inbox', displayName) },
                    { id: 'hide', label: 'Hide', dividerBefore: true, onSelect: () => toggleHideRepo('_inbox', true) },
                  ],
                });
              }}
              className={`flex w-full items-center justify-between gap-2 rounded-[6px] px-2 py-1.5 text-left text-[12.5px] transition-colors cursor-pointer ${
                isCurrent
                  ? 'bg-[var(--bg-hover)] font-medium text-[var(--ink)]'
                  : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)]/60 hover:text-[var(--ink)]'
              }`}
            >
              <span className="truncate">
                {displayName}
                <span className="ml-1.5 text-[10px] font-normal text-[var(--muted)]">notes</span>
              </span>
              {fgCount > 0 && (
                <span className="font-mono text-[10.5px] tabular-nums text-[var(--muted)]">{fgCount}</span>
              )}
            </button>
          );
        })()}

        {(() => {
          return (
            <div className="pt-1">
              <ChatTree
                rows={treeRows(chatTree.root, flippedRows, fullRows)}
                openKey={openRowKey}
                faded={(item) => item.kind === 'project' && hiddenRepos.includes(item.repoId)}
                onOpen={openTreeItem}
                onToggle={toggleTreeRow}
                onShowAll={(item) => setFullRows((prev) => new Set(prev).add(item.key))}
                onNewChat={effectiveLive ? (item) => startNewChat(item.repoId) : undefined}
                onMenu={openTreeMenu}
                hoverProps={readOnRest}
              />
              <div className="pl-3">
                  {chatTree.quietCount > 0 && (
                    <button
                      type="button"
                      onClick={() => setShowQuietPlates((v) => !v)}
                      className="flex w-full items-center gap-1.5 rounded-[5px] px-2 py-1 text-left text-[11px] text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
                    >
                      <span>{showQuietPlates ? '▾' : '▸'}</span>
                      <span>More projects ({chatTree.quietCount})</span>
                    </button>
                  )}
                  {hiddenRepos.some((id) => workspace.repos.some((r) => r.repoId === id)) && (
                    <button
                      type="button"
                      onClick={() => setShowHiddenRepos((v) => !v)}
                      className="flex w-full items-center gap-1.5 rounded-[5px] px-2 py-1 text-left text-[11px] text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
                    >
                      <span>{showHiddenRepos ? 'Hide hidden' : `Hidden (${workspace.repos.filter((r) => hiddenRepos.includes(r.repoId)).length})`}</span>
                    </button>
                  )}
                  {liveAvailable && (
                    <button
                      type="button"
                      data-testid="add-project-open"
                      onClick={() => {
                        setPicking(true);
                        setMobileRailOpen(false);
                      }}
                      className="flex w-full items-center gap-1.5 rounded-[6px] px-2 py-1.5 text-left text-[12.5px] text-[var(--muted)] hover:bg-[var(--bg-hover)]/60 hover:text-[var(--ink)] cursor-pointer"
                    >
                      <span aria-hidden="true">+</span> Add a project
                    </button>
                  )}
              </div>

              {/* All archived / shelved conversations (Antigravity, Claude Code, RAT) — always accessible */}
              {effectiveArchiveEntries.length > 0 && (() => {
                const scoped = workspace.source !== 'sample'
                  ? (activeRepo.repoId === 'Github' ? [...allShelvedAcrossRepos.values()] : repoAntiClutter.allShelvedItems)
                      .filter((item) => item.node)
                      .sort((a, b) => a.updatedMinutesAgo - b.updatedMinutesAgo)
                  : activeRepo.repoId === 'Github'
                  ? effectiveArchiveEntries
                  : effectiveArchiveEntries.filter((e) => !e.repo || e.repo === activeRepo.repoId);
                const older = scoped.filter((item) => !chatTree.pastKeys.has(item.key));
                if (older.length === 0) return null;
                return (
                  <div className="mt-2 border-t border-[var(--border)]/60 pt-1.5">
                    <button
                      type="button"
                      data-testid="rail-archived-toggle"
                      onClick={() => setShowArchivedChats((v) => !v)}
                      className="flex w-full items-center justify-between rounded-[6px] px-2 py-1 text-left text-[11px] font-medium text-[var(--muted)] hover:bg-[var(--bg-hover)]/60 hover:text-[var(--ink)] cursor-pointer"
                    >
                      <span>{showArchivedChats ? '▾' : '▸'} Archived ({older.length})</span>
                    </button>
                    {showArchivedChats && (
                      <div className="ml-2 mt-0.5 max-h-48 space-y-0.5 overflow-y-auto border-l border-[var(--border)] pl-2">
                        {older.map((entry) => (
                          <button
                            key={entry.key}
                            type="button"
                            title={`${entry.source} · ${entry.title}`}
                            onClick={() => {
                              setInspectedNodeId(null);
                              setInspectedShelvedKey(entry.key);
                            }}
                            className="flex w-full items-center justify-between gap-1.5 rounded-[5px] px-1.5 py-1 text-left text-[11.5px] text-[var(--muted)] hover:bg-[var(--bg-hover)]/60 hover:text-[var(--ink)] cursor-pointer"
                          >
                            <span className="min-w-0 flex-1 truncate">{entry.title || entry.key}</span>
                            <span className="shrink-0 font-mono text-[9px] uppercase text-[var(--muted)]">
                              {entry.key.includes('antigravity:') ? 'agy' : entry.key.includes('claude:') ? 'cl' : 'rat'}
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })()}
            </div>
          );
        })()}
      </nav>

      {/* Bottom of Rail: Turns left + Harness Stats Popover + Settings */}
      <div className="relative shrink-0 border-t border-[var(--border)] px-2 py-2 space-y-1 text-[12px]">
        <UsageCard pools={usage} activePool={selectedAgent} onRefresh={onRefreshUsage} />

        {/* Subtle Binned (N) recovery list (hidden from canvas & search, reversible anytime) */}
        {binnedItems.length > 0 && (
          <div className="relative">
            <button
              type="button"
              data-testid="rail-binned-toggle"
              aria-expanded={binnedDrawerOpen}
              onClick={() => {
                setHarnessOpen(false);
                setBinnedDrawerOpen((v) => !v);
              }}
              className="flex w-full items-center justify-between rounded-[6px] px-2 py-1.5 text-left text-[var(--muted)] hover:bg-[var(--bg-hover)]/70 hover:text-[var(--ink)] cursor-pointer"
            >
              <span>Binned</span>
              <span className="font-mono text-[11px] tabular-nums">({binnedItems.length})</span>
            </button>
            {binnedDrawerOpen && (
              <div
                role="dialog"
                aria-label="Binned items recovery"
                data-testid="rail-binned-popover"
                className="absolute bottom-9 left-0 z-40 w-[276px] rounded-[8px] border border-[var(--border)] bg-[var(--bg)] p-2.5 text-[12px] text-[var(--ink)] shadow-[0_6px_20px_rgba(20,20,19,0.12)]"
              >
                <div className="mb-1.5 flex items-center justify-between border-b border-[var(--border)]/70 pb-1">
                  <span className="font-mono text-[10.5px] uppercase tracking-wide text-[var(--muted)]">
                    Binned ({binnedItems.length})
                  </span>
                  <button
                    type="button"
                    aria-label="Close binned list"
                    onClick={() => setBinnedDrawerOpen(false)}
                    className="px-1 text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
                  >
                    ×
                  </button>
                </div>
                <div className="max-h-52 space-y-1 overflow-y-auto">
                  {binnedItems.map((item) => (
                    <div
                      key={item.key}
                      className="flex items-center justify-between gap-2 rounded-[6px] border border-[var(--border)]/70 bg-[var(--bg-subtle)]/50 px-2 py-1.5"
                    >
                      <div className="min-w-0">
                        <div className="truncate text-[12px] font-medium text-[var(--ink-secondary)]">
                          {item.title}
                        </div>
                        <div className="truncate font-mono text-[10px] text-[var(--muted)]">
                          {item.repoId} · {item.source}
                        </div>
                      </div>
                      <button
                        type="button"
                        data-testid={`unbin-btn-${item.key}`}
                        onClick={() => handleUnbinKey(item.key, item.title, item.repoId)}
                        className="shrink-0 rounded-[5px] border border-[var(--border)] bg-[var(--bg)] px-2 py-0.5 text-[11px] font-medium text-[var(--accent)] hover:border-[var(--accent)] cursor-pointer"
                      >
                        Unbin
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {!noWorkYet && (
        <button
          type="button"
          data-testid="harness-stats-toggle"
          aria-expanded={harnessOpen}
          onClick={() => {
            setBinnedDrawerOpen(false);
            setHarnessOpen((v) => !v);
          }}
          className="flex w-full items-center justify-between rounded-[6px] px-2 py-1.5 text-left text-[var(--muted)] hover:bg-[var(--bg-hover)]/70 hover:text-[var(--ink)] cursor-pointer"
        >
          <span>Harness stats</span>
          <span className="font-mono text-[11px] tabular-nums">
            {workspace.totalCounts.turns}t
          </span>
        </button>
        )}

        {harnessOpen && (
          <div
            role="dialog"
            aria-label="Terminal diagnostics (status, history, loops)"
            className="absolute bottom-[106px] left-2.5 z-40 w-[340px] rounded-[8px] border border-[var(--border)] bg-[var(--bg)] p-3 text-[12px] text-[var(--ink)] shadow-[0_6px_20px_rgba(20,20,19,0.10)]"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="inline-flex rounded-[5px] border border-[var(--border)] bg-[var(--bg-subtle)] p-0.5 text-[11px]">
                {(['loops', 'status', 'history'] as const).map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => {
                      setHarnessTab(tab);
                      if (tab === 'status' || tab === 'history') void loadExecTab(tab);
                    }}
                    className={`rounded-[4px] px-2 py-0.5 capitalize cursor-pointer ${
                      harnessTab === tab
                        ? 'bg-[var(--bg)] font-medium text-[var(--ink)]'
                        : 'text-[var(--muted)] hover:text-[var(--ink)]'
                    }`}
                  >
                    {tab}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => setHarnessOpen(false)}
                className="text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
              >
                ×
              </button>
            </div>

            {harnessTab === 'loops' ? (
              <>
                <div className="mt-2 grid grid-cols-5 gap-1 border-y border-[var(--border)] py-2 text-center font-mono text-[11px] tabular-nums">
                  <div>
                    <div className="text-[var(--muted)]">Do</div>
                    <div className="font-medium text-[var(--ink)]">
                      {workspace.totalCounts.turns}
                    </div>
                  </div>
                  <div>
                    <div className="text-[var(--muted)]">Rules</div>
                    <div className="font-medium text-[var(--ink)]">
                      {workspace.totalCounts.toRules}
                    </div>
                  </div>
                  <div>
                    <div className="text-[var(--muted)]">Check</div>
                    <div className="font-medium text-[var(--ink)]">
                      {workspace.totalCounts.toCheck}
                    </div>
                  </div>
                  <div>
                    <div className="text-[var(--muted)]">Prove</div>
                    <div className="font-medium text-[var(--ink)]">
                      {workspace.totalCounts.proven}
                    </div>
                  </div>
                  <div>
                    <div className="text-[var(--muted)]">You</div>
                    <div className="font-medium text-[var(--accent)]">
                      {waitingItems.length}
                    </div>
                  </div>
                </div>
                <p className="mt-2 text-[11.5px] leading-relaxed text-[var(--ink-secondary)]">
                  {harnessSummary}
                </p>
              </>
            ) : (
              <pre className="mt-2 max-h-56 overflow-auto rounded-[6px] border border-[var(--border)] bg-[var(--bg-subtle)] p-2 font-mono text-[10.5px] leading-relaxed text-[var(--ink-secondary)] whitespace-pre-wrap">
                {execCache[harnessTab]?.loading
                  ? `Running rat ${harnessTab}…`
                  : execCache[harnessTab]?.text || `No ${harnessTab} data yet.`}
              </pre>
            )}
          </div>
        )}

        <button
          type="button"
          onClick={onOpenSettings}
          className="flex w-full items-center rounded-[6px] px-2 py-1.5 text-left text-[var(--muted)] hover:bg-[var(--bg-hover)]/70 hover:text-[var(--ink)] cursor-pointer"
        >
          Settings
        </button>
      </div>
    </aside>
  );

  return (
    <div
      ref={workspaceContainerRef}
      className={`relative flex h-full min-h-0 flex-1 overflow-hidden bg-[var(--bg)] text-[var(--ink)] ${
        isResizingSplit ? 'select-none cursor-col-resize' : ''
      }`}
    >
      {/* Desktop Single Left Rail (collapsible via button or ⌘B so the cosmic canvas fills the screen) */}
      {!sidebarCollapsed && <div className="hidden h-full md:flex">{renderLeftRail()}</div>}

      {/* Mobile Slide-Over Rail (< 768px) */}
      {mobileRailOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Repositories navigation"
          className="fixed inset-0 z-40 flex bg-black/35 md:hidden"
          onClick={(e) => {
            if (e.target === e.currentTarget) setMobileRailOpen(false);
          }}
        >
          <div className="h-full">{renderLeftRail()}</div>
        </div>
      )}

      {/* Full-Bleed 2D Interactive Dot-Grid Canvas */}
      <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden md:order-2">
        {/* Nothing shows through behind an open chat */}
        {activeRepo.repoId === 'Github' && !mapOn && !inspectedNode && !inspectedShelvedItem && (
          <GithubMetaMap
            title={plateTitles['Github'] || 'Projects'}
            repos={workspace.repos
              .filter((r) => r.repoId !== 'Github' && r.repoId !== '_inbox' && !hiddenRepos.includes(r.repoId))
              .map((repo) => {
                const fg = foregroundCountByRepo.get(repo.repoId);
                return {
                  repoId: repo.repoId,
                  displayName: plateTitles[repo.repoId] || repo.repoId,
                  nodes: repo.nodes,
                  activeCount: fg?.count ?? repo.nodes.length,
                  needsYou: fg?.hasNeedsYou ?? false,
                  pinned: pinnedPlates.includes(repo.repoId),
                  agents: Array.from(new Set(repo.nodes.map((n) => n.agent).filter(Boolean))) as string[],
                };
              })}
            onOpenRepo={(repoId) => handleSelectRepo(repoId)}
            onContextMenuRepo={(e, repo) => {
              e.preventDefault();
              e.stopPropagation();
              setContextMenu({
                x: e.clientX,
                y: e.clientY,
                header: repo.displayName,
                items: [
                  { id: 'open', label: 'Open plate', onSelect: () => handleSelectRepo(repo.repoId) },
                  { id: 'pin', label: pinnedPlates.includes(repo.repoId) ? 'Unpin' : 'Pin', onSelect: () => togglePinPlate(repo.repoId) },
                  { id: 'rename', label: 'Rename plate', onSelect: () => renamePlate(repo.repoId, repo.displayName) },
                  { id: 'hide', label: 'Hide from list', dividerBefore: true, onSelect: () => toggleHideRepo(repo.repoId, true) },
                  { id: 'delete', label: 'Delete plate…', danger: true, onSelect: () => deletePlate(repo.repoId, repo.displayName, repo.nodes) },
                ],
              });
            }}
          />
        )}
        <div
          ref={canvasRef}
          data-testid="work-graph-canvas"
          onPointerDown={handleCanvasPointerDown}
          onContextMenu={(e) => {
            e.preventDefault();
            const cx = e.clientX;
            const cy = e.clientY;
            setContextMenu({
              x: cx,
              y: cy,
              header: activeRepo.repoId,
              items: [
                {
                  id: 'wheel',
                  label: 'Radial menu',
                  shortcut: 'Q',
                  onSelect: () => {
                    setWheelAnchor({ x: cx, y: cy });
                    setLoadoutOpen(true);
                  },
                },
                {
                  id: 'untangle',
                  label: 'Untangle graph',
                  shortcut: '⌥N',
                  onSelect: () => handleUntangleGraph(),
                },
                {
                  id: 'autogroup',
                  label: 'Group by folder',
                  onSelect: () => void runSlashRef.current('/autogroup'),
                },
                {
                  id: 'sync',
                  label: 'Sync quota',
                  dividerBefore: true,
                  onSelect: () => onRefreshUsage?.(),
                },
                {
                  id: 'fit',
                  label: 'Fit graph',
                  onSelect: () => fitGraphToViewport(layout.bounds, true),
                },
              ],
            });
          }}
          onPointerMove={handleCanvasPointerMove}
          onPointerUp={handleCanvasPointerUp}
          onPointerCancel={handleCanvasPointerUp}
          style={{
            backgroundImage:
              'radial-gradient(var(--border) 1px, transparent 1px)',
            backgroundSize: `${Math.max(10, 22 * transform.scale)}px ${Math.max(
              10,
              22 * transform.scale
            )}px`,
            backgroundPosition: `${transform.x}px ${transform.y}px`,
            touchAction: 'none',
          }}
          className="relative h-full w-full flex-1 overflow-clip bg-[var(--bg)] cursor-grab active:cursor-grabbing"
        >
          {/* Quiet Top-Left Canvas Breadcrumb (Project / Recursive Task / Sub-task) */}
          <div
            onPointerDown={(e) => e.stopPropagation()}
            className={`pointer-events-auto absolute top-3.5 left-4 z-20 flex max-w-[calc(100%-196px)] flex-wrap items-center gap-1.5 ${
              inspectedNode || showInboxSky ? 'invisible' : '' /* open chat & Inbox sky render their own titles */
            }`}
          >
            {sidebarCollapsed && (
              <button
                type="button"
                data-testid="sidebar-expand-btn"
                onClick={toggleSidebarCollapsed}
                title="Expand sidebar (⌘B)"
                aria-label="Expand sidebar"
                className="mr-0.5 hidden md:flex h-7 w-7 items-center justify-center rounded-[7px] border border-[var(--border)] bg-[var(--bg)]/88 text-[var(--ink-secondary)] shadow-sm backdrop-blur-md transition-colors hover:border-[var(--accent)]/60 hover:text-[var(--ink)] cursor-pointer"
              >
                <PanelLeftOpen className="h-3.5 w-3.5" />
              </button>
            )}
            <button
              type="button"
              data-testid="mobile-workgraph-menu"
              onClick={() => setMobileRailOpen(true)}
              aria-label={`Repositories, now ${activeRepoName}`}
              className="max-w-full truncate rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[12.5px] font-medium text-[var(--ink)] hover:bg-[var(--bg-subtle)] md:hidden cursor-pointer"
            >
              {activeRepoName} ▾
            </button>
            <button
              type="button"
              onClick={() => setZoomRootId(null)}
              title={activeRepoName}
              className={`hidden min-w-0 max-w-full truncate rounded-[6px] ${showMap ? 'bg-transparent' : 'bg-[var(--bg)]'} font-editorial md:inline text-[19px] font-normal tracking-[-0.01em] cursor-pointer ${
                zoomBreadcrumb.length > 0
                  ? 'text-[var(--muted)] hover:text-[var(--ink)]'
                  : 'text-[var(--ink)]'
              }`}
            >
              {activeRepoName}
            </button>
            {zoomBreadcrumb.map((crumb, idx) => (
              <span key={crumb.id} className="inline-flex items-center gap-1.5">
                <span className="text-[var(--muted)]">/</span>
                <button
                  type="button"
                  onClick={() => setZoomRootId(crumb.id)}
                  className={`max-w-[160px] truncate text-[13.5px] cursor-pointer ${
                    idx === zoomBreadcrumb.length - 1
                      ? 'font-medium text-[var(--ink)]'
                      : 'text-[var(--muted)] hover:text-[var(--ink)]'
                  }`}
                >
                  {crumb.title}
                </button>
              </span>
            ))}
            <span className={`ml-1 hidden rounded-[6px] ${showMap ? 'bg-transparent' : 'bg-[var(--bg)]'} font-mono text-[11.5px] tabular-nums text-[var(--muted)] sm:inline`}>
              {visibleRepoNodes.length > 0 && `${visibleRepoNodes.length} step${visibleRepoNodes.length === 1 ? '' : 's'}`}
              {frontierHiddenCount > 0 && (
                <>
                  {' '}
                  · {frontierHiddenCount} settled hidden{' '}
                  <button
                    type="button"
                    data-testid="breadcrumb-show-all-btn"
                    onClick={() => setCanvasViewMode('all')}
                    className="text-[var(--accent)] hover:underline cursor-pointer"
                  >
                    Show all
                  </button>
                </>
              )}
            </span>
            {repoAntiClutter.repoGhostItems.length > 0 && !beforeFirstTask && !unifiedLayout?.pastRows.length && (
              <div className="relative ml-1">
                <button
                  type="button"
                  data-testid="repo-ghost-badge"
                  aria-expanded={openGhostAnchor === 'repo'}
                  onClick={(e) => {
                    e.stopPropagation();
                    setOpenGhostAnchor((cur) => (cur === 'repo' ? null : 'repo'));
                  }}
                  className="whitespace-nowrap rounded-[6px] border border-dashed border-[var(--border)] bg-[var(--bg-subtle)]/85 px-2 py-0.5 font-mono text-[11px] tabular-nums text-[var(--muted)] hover:border-[var(--ink-secondary)] hover:text-[var(--ink)] cursor-pointer"
                >
                  +{repoAntiClutter.repoGhostItems.length} shelved
                </button>
                {openGhostAnchor === 'repo' && (
                  <div className="absolute top-full left-0 mt-1.5 z-40">
                    {renderGhostPopover(repoAntiClutter.repoGhostItems, 'repo')}
                  </div>
                )}
              </div>
            )}
          </div>

          {mapOn && (
            <div
              onPointerDown={showMap ? (e) => e.stopPropagation() : undefined}
              className={
                showMap
                  ? 'cursor-default'
                  : cosmicSplitChat
                    ? 'pointer-events-none opacity-35 transition-opacity duration-200'
                    : 'hidden'
              }
            >
              {activeRepo.repoId === 'Github' ? (
                <ErrorBoundary compact scopeLabel="Projects">
                  <UniverseView
                    root={chatTree.root}
                    room={mapRoom}
                    dimmed={cosmicSplitChat}
                    onEnter={(item) => handleSelectRepo(item.repoId)}
                    onOpenChat={openTreeItem}
                    onMenu={openTreeMenu}
                  />
                </ErrorBoundary>
              ) : graphView === 'files' ? (
                <ErrorBoundary compact scopeLabel="Files HexMap">
                  <HexMap
                    key={`hex-${activeRepo.repoId}`}
                    project={activeRepo.repoId}
                    version={lineData}
                    chats={mapChats}
                    sentFrom={sentFrom}
                    pickedChatId={pickedFilePath || pickedPartId ? null : validSelectedIds.length === 1 ? validSelectedIds[0] : null}
                    pickedFilePath={pickedFilePath}
                    pickedPartId={pickedPartId}
                    resetTick={hexResetTick}
                    liveAvailable={effectiveLive}
                    room={mapRoom}
                    onFocus={handleMapFocus}
                    onPick={handleMapPick}
                    onOpenChat={(chatId, pastKey) => {
                      if (pastKey) return openPastChat(pastKey);
                      setSelectedIds([chatId]);
                      setInspectedNodeId(chatId);
                    }}
                    onPreviewFile={(filePath) =>
                      setArtifactViewer({ filePath, project: activeRepo.repoId })
                    }
                    onReadNode={(hexNode) => {
                      if (hexNode.kind === 'part') {
                        openFieldNote({
                          kind: 'territory',
                          repoId: activeRepo.repoId,
                          partId: hexNode.id.replace(/^part:/, ''),
                          label: hexNode.label,
                        });
                      } else if (hexNode.kind === 'file') {
                        openFieldNote({
                          kind: 'file',
                          repoId: activeRepo.repoId,
                          filePath: hexNode.id.replace(/^file:/, ''),
                          label: hexNode.label,
                        });
                      } else {
                        openFieldNote({ kind: 'project', repoId: activeRepo.repoId, label: activeRepoName });
                      }
                    }}
                    onResolveConflict={(filePath, chatIds) => {
                      // A chat of another app can be looked at here, but not queued or merged
                      if (activeRepo.nodes.some((n) => n.source && chatIds.includes(n.id))) setArtifactViewer({ filePath, project: activeRepo.repoId });
                      else handleResolveSharedFile(filePath, chatIds);
                    }}
                    onReady={(ready) => setMapFailedFor(ready ? null : activeRepo.repoId)}
                  />
                </ErrorBoundary>
              ) : (
                <ErrorBoundary compact scopeLabel="Chats Orbit">
                  <ChatOrbitView
                    key={`chatorbit-${activeRepo.repoId}`}
                    project={activeRepo.repoId}
                    version={lineData}
                    chats={mapChats}
                    pickedChatId={validSelectedIds.length === 1 ? validSelectedIds[0] : null}
                    liveAvailable={effectiveLive}
                    room={mapRoom}
                    dimmed={cosmicSplitChat}
                    onOpenChat={(chatId, pastKey) => {
                      if (pastKey) return openPastChat(pastKey);
                      setSelectedIds([chatId]);
                      setInspectedNodeId(chatId);
                    }}
                    onOpenFiles={() => {
                      setSelectedIds([]);
                      setPickedFilePath(null);
                      setPickedPartId(null);
                      setHexResetTick((n) => n + 1);
                      setGraphView('files');
                      writeLocal(GRAPH_VIEW_KEY, 'files');
                    }}
                    onOpenTerritory={(partId) => {
                      setSelectedIds([]);
                      setPickedFilePath(null);
                      setPickedPartId(partId);
                      setGraphView('files');
                      writeLocal(GRAPH_VIEW_KEY, 'files');
                    }}
                    onOpenFile={(filePath, partId) => {
                      setSelectedIds([]);
                      setPickedFilePath(filePath);
                      setPickedPartId(partId ?? null);
                      setGraphView('files');
                      writeLocal(GRAPH_VIEW_KEY, 'files');
                    }}
                    onPreviewFile={(filePath, ownerNode) => {
                      setArtifactViewer({
                        filePath,
                        project: activeRepo.repoId,
                        diffText: ownerNode.diff || loadedLogs[ownerNode.id]?.latestDiff,
                      });
                    }}
                    onForkChat={(target) => {
                      const seedTurn: RawLogEntry = {
                        id: `fork-seed-${target.id}`,
                        role: 'assistant',
                        agent: target.agent,
                        content: target.summary || target.title,
                      };
                      handleForkFromTurn(target, seedTurn);
                    }}
                    onStopChat={onStopTurn ? (target) => onStopTurn(target.id) : undefined}
                    onResolveConflict={(filePath) => handleResolveSharedFile(filePath)}
                    onOpenProjectOverview={() =>
                      openFieldNote({ kind: 'project', repoId: activeRepo.repoId, label: activeRepoName })
                    }
                    onReadChat={(target) =>
                      openFieldNote({ kind: 'chat', repoId: activeRepo.repoId, chatId: target.id, label: target.title })
                    }
                    onFreshChat={(target) => void handleSmartHandoff(target)}
                  />
                </ErrorBoundary>
              )}
            </div>
          )}

          {inboxSkyOn && (
            <div
              onPointerDown={showInboxSky ? (e) => e.stopPropagation() : undefined}
              className={
                showInboxSky
                  ? 'cursor-default'
                  : cosmicSplitChat
                    ? 'pointer-events-none opacity-35 transition-opacity duration-200'
                    : 'hidden'
              }
            >
              <ErrorBoundary compact scopeLabel="Inbox Constellation">
                <InboxConstellation
                  chats={mapChats}
                  pickedChatId={validSelectedIds.length === 1 ? validSelectedIds[0] : null}
                  room={mapRoom}
                  dimmed={cosmicSplitChat}
                  onOpenChat={(chatId, pastKey) => {
                    if (pastKey) return openPastChat(pastKey);
                    setSelectedIds([chatId]);
                    setInspectedNodeId(chatId);
                  }}
                  onPreviewArtifact={(filePath, _chatId, diffText) =>
                    setArtifactViewer({
                      filePath,
                      project: activeRepo.repoId,
                      diffText,
                    })
                  }
                  onReadChat={(target) =>
                    openFieldNote({ kind: 'chat', repoId: '_inbox', chatId: target.id, label: target.title })
                  }
                  onFreshChat={(target) => void handleSmartHandoff(target)}
                />
              </ErrorBoundary>
            </div>
          )}

          {showFirstTask && (
            <FirstTaskCard
              project={activeRepo.repoId}
              onPick={pickFirstTask}
              earlierChats={pastChats.length}
              onShowEarlier={() => setPastMapOpenIn(activeRepo.repoId)}
            />
          )}

          {showPicker && (
            <ProjectPicker
              found={foundProjects}
              onPicked={(project) => {
                setJustPicked((prev) => [...prev, project]);
                setPreviewSample(false);
                toggleHideRepo(project, false);
                setOpenWhenListed(project);
                setPicking(false);
                onRefresh();
              }}
              onCancel={listedRepos.length > 0 ? () => setPicking(false) : undefined}
              onPreviewSample={() => {
                setPreviewSample(true);
                setPicking(false);
                setActiveRepoId('rat');
              }}
            />
          )}

          {/* Quiet Top-Right Canvas Bar (Now Playing · Files | Chats · CLI · ⋯) */}
          <div
            onPointerDown={(e) => e.stopPropagation()}
            className={`pointer-events-auto absolute top-3.5 right-4 z-30 items-center gap-2 ${inspectedNode && chatIsNarrow ? 'hidden' : 'flex'}`}
          >
            <NowPlayingPill />
            {showMap && activeRepo.repoId !== 'Github' && (
              <div
                role="tablist"
                aria-label="Map mode"
                data-testid="map-mode-switcher"
                className="flex items-center rounded-[8px] border border-[var(--border)] bg-[var(--bg)] p-0.5 text-[11.5px] shadow-[0_1px_2px_rgba(20,20,19,0.05)]"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={graphView === 'chats'}
                  data-testid="mode-chats-orbit-btn"
                  onClick={() => {
                    setGraphView('chats');
                    writeLocal(GRAPH_VIEW_KEY, 'chats');
                  }}
                  className={`rounded-[6px] px-2.5 py-0.5 transition-colors cursor-pointer ${
                    graphView === 'chats'
                      ? 'bg-[var(--accent-subtle)] font-medium text-[var(--ink)]'
                      : 'text-[var(--muted)] hover:text-[var(--ink)]'
                  }`}
                >
                  Chats
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={graphView === 'files'}
                  data-testid="mode-files-hex-btn"
                  onClick={() => {
                    setSelectedIds([]);
                    setPickedFilePath(null);
                    setPickedPartId(null);
                    setHexResetTick((n) => n + 1);
                    setGraphView('files');
                    writeLocal(GRAPH_VIEW_KEY, 'files');
                  }}
                  className={`rounded-[6px] px-2.5 py-0.5 transition-colors cursor-pointer ${
                    graphView === 'files'
                      ? 'bg-[var(--accent-subtle)] font-medium text-[var(--ink)]'
                      : 'text-[var(--muted)] hover:text-[var(--ink)]'
                  }`}
                >
                  Files
                </button>
              </div>
            )}
            <div className="flex items-center rounded-[8px] border border-[var(--border)] bg-[var(--bg)] shadow-[0_1px_2px_rgba(20,20,19,0.05)] text-[12px] text-[var(--ink-secondary)]">
              <button
                type="button"
                data-testid="canvas-cli-btn"
                onClick={() => {
                  setCanvasMenuOpen(false);
                  setCliDrawerOpen((v) => !v);
                }}
                title="Open RAT CLI Command & Control Center"
                className={`px-2.5 py-1 rounded-l-[7px] font-mono text-[11.5px] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)] whitespace-nowrap cursor-pointer ${
                  cliDrawerOpen ? 'bg-[var(--bg-subtle)] font-medium text-[var(--ink)]' : ''
                }`}
              >
                CLI
              </button>
              <span className="h-3.5 w-px bg-[var(--border)]" aria-hidden="true" />
              {!showMap && !showInboxSky && !cosmicSplitChat && (
                <>
              <button
                type="button"
                data-testid="canvas-fit-btn"
                onClick={() => {
                  setCanvasMenuOpen(false);
                  fitGraphToViewport(layout.bounds, true);
                }}
                className="px-2.5 py-1 hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)] whitespace-nowrap cursor-pointer"
              >
                Fit
              </button>
              <span className="h-3.5 w-px bg-[var(--border)]" aria-hidden="true" />
              <button
                type="button"
                data-testid="canvas-zoom-reset-btn"
                onClick={() => {
                  setCanvasMenuOpen(false);
                  handleResetZoom();
                }}
                className="px-2.5 py-1 font-mono text-[11.5px] tabular-nums hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)] whitespace-nowrap cursor-pointer"
              >
                {Math.round(transform.scale * 100)}%
              </button>
              <span className="h-3.5 w-px bg-[var(--border)]" aria-hidden="true" />
                </>
              )}
              <button
                type="button"
                data-testid="canvas-more-btn"
                aria-label="Canvas options"
                aria-haspopup="menu"
                aria-expanded={canvasMenuOpen}
                onClick={() => setCanvasMenuOpen((v) => !v)}
                className={`relative px-2.5 py-1 rounded-r-[7px] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)] whitespace-nowrap cursor-pointer ${
                  canvasMenuOpen ? 'bg-[var(--bg-subtle)] text-[var(--ink)]' : ''
                }`}
              >
                <span aria-hidden="true" className="tracking-wider font-medium">
                  ⋯
                </span>
                {(canvasViewMode === 'frontier' || activeRepoHasCollapsed || !liveWatch) && (
                  <span
                    aria-hidden="true"
                    className="absolute top-1.5 right-1.5 h-1.5 w-1.5 rounded-full bg-[var(--accent)]"
                  />
                )}
              </button>
            </div>

            {canvasMenuOpen && (
              <div
                role="menu"
                data-testid="canvas-more-menu"
                aria-label="Canvas options"
                className="absolute top-full right-0 mt-1.5 z-40 w-[212px] rounded-[10px] border border-[var(--border)] bg-[var(--bg)] py-1 shadow-[0_6px_20px_rgba(20,20,19,0.1)] text-[12.5px] text-[var(--ink-secondary)]"
              >
                <button
                  type="button"
                  role="menuitem"
                  data-testid="canvas-view-toggle"
                  onClick={() => {
                    const next = graphView === 'cards' ? 'chats' : 'cards';
                    setGraphView(next);
                    writeLocal(GRAPH_VIEW_KEY, next);
                    setCanvasMenuOpen(false);
                  }}
                  className="flex w-full items-center justify-between px-3 py-1.5 text-left hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)] cursor-pointer"
                >
                  {graphView === 'cards' ? 'Show the cosmic map' : 'Show steps as cards'}
                </button>
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={liveWatch}
                  data-testid="canvas-live-toggle"
                  onClick={() => setLiveWatch((v) => !v)}
                  className="flex w-full items-center justify-between px-3 py-1.5 text-left hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)] cursor-pointer"
                >
                  <span className="inline-flex items-center gap-2">
                    <span
                      aria-hidden="true"
                      className={`h-1.5 w-1.5 rounded-full ${
                        liveWatch ? 'bg-[var(--ok)]' : 'bg-[var(--muted)]/50'
                      }`}
                    />
                    Live sync
                  </span>
                  <span className="font-mono text-[11px] text-[var(--muted)]">
                    {liveWatch ? 'On' : 'Off'}
                  </span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  data-testid="canvas-refresh-btn"
                  onClick={() => {
                    onRefresh();
                    setCanvasMenuOpen(false);
                  }}
                  className="flex w-full items-center justify-between px-3 py-1.5 text-left hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)] cursor-pointer"
                >
                  <span>Refresh from terminal</span>
                  <span className="font-mono text-[12px] text-[var(--muted)]">
                    {loading ? '…' : '↻'}
                  </span>
                </button>
                <div className="my-1 h-px bg-[var(--border)]" />
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={canvasViewMode === 'frontier'}
                  data-testid="canvas-frontier-toggle"
                  onClick={() => {
                    setCanvasViewMode((m) => (m === 'frontier' ? 'all' : 'frontier'));
                    setCanvasMenuOpen(false);
                  }}
                  className="flex w-full items-center justify-between px-3 py-1.5 text-left hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)] cursor-pointer"
                >
                  <span>Frontier only</span>
                  <span
                    className={`font-mono text-[11px] ${
                      canvasViewMode === 'frontier' ? 'text-[var(--accent)] font-medium' : 'text-[var(--muted)]'
                    }`}
                  >
                    {canvasViewMode === 'frontier' ? 'On' : 'Off'}
                  </span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  data-testid="canvas-collapse-btn"
                  onClick={() => {
                    handleCollapseOrExpand();
                    setCanvasMenuOpen(false);
                  }}
                  className="flex w-full items-center justify-between px-3 py-1.5 text-left hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)] cursor-pointer"
                >
                  <span>{activeRepoHasCollapsed ? 'Expand done' : 'Collapse done'}</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  data-testid="canvas-simplify-btn"
                  disabled={assistBusy === 'simplify'}
                  onClick={() => {
                    setCanvasMenuOpen(false);
                    void handleAiSimplifyRepo();
                  }}
                  className="flex w-full items-center justify-between px-3 py-1.5 text-left hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)] disabled:opacity-45 cursor-pointer"
                >
                  <span>{assistBusy === 'simplify' ? 'Simplifying…' : 'Simplify titles'}</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  data-testid="canvas-autogroup-btn"
                  onClick={() => {
                    handleAutoGroupRepo();
                    setCanvasMenuOpen(false);
                  }}
                  className="flex w-full items-center justify-between px-3 py-1.5 text-left hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)] cursor-pointer"
                >
                  <span>Auto-group nodes</span>
                  <span className="font-mono text-[10.5px] text-[var(--muted)]">
                    {activeRepoGroups.length > 0 ? `${activeRepoGroups.length}` : '0t'}
                  </span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  data-testid="canvas-tidy-btn"
                  onClick={() => {
                    handleTidy();
                    setCanvasMenuOpen(false);
                  }}
                  className="flex w-full items-center justify-between px-3 py-1.5 text-left hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)] cursor-pointer"
                >
                  <span>Tidy layout</span>
                </button>
                <div className="my-1 h-px bg-[var(--border)]" />
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={minimapVisible || layout.nodes.length > 15}
                  data-testid="canvas-minimap-toggle"
                  onClick={() => {
                    setMinimapVisible((v) => !v);
                    setCanvasMenuOpen(false);
                  }}
                  className="flex w-full items-center justify-between px-3 py-1.5 text-left hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)] cursor-pointer"
                >
                  <span>Minimap</span>
                  <span className="font-mono text-[11px] text-[var(--muted)]">
                    {minimapVisible ? 'On' : layout.nodes.length > 15 ? 'Auto' : 'Off'}
                  </span>
                </button>
              </div>
            )}
          </div>

          {/* Floating Canvas Multi-Selection Bar (Group N · Merge 2→1) */}
          {validSelectedIds.length >= 2 && !resolvedPendingMerge && (
            <div
              data-testid="canvas-selection-bar"
              onPointerDown={(e) => e.stopPropagation()}
              className="pointer-events-auto absolute top-3.5 left-1/2 z-30 flex -translate-x-1/2 items-center gap-2 rounded-[9px] border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-[12px] shadow-[0_6px_20px_rgba(20,20,19,0.10)]"
            >
              <span className="font-mono text-[11.5px] tabular-nums text-[var(--ink)]">
                {validSelectedIds.length} selected
              </span>
              <span className="h-3.5 w-px bg-[var(--border)]" aria-hidden="true" />
              {selectedNodes.length === 2 && (
                <button
                  type="button"
                  data-testid="canvas-merge-2-into-1-btn"
                  onClick={() => handleOpenBranchMerge(selectedNodes[0].id, selectedNodes[1].id)}
                  className="rounded-[6px] bg-[var(--accent)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--btn-primary-ink)] hover:opacity-92 cursor-pointer whitespace-nowrap"
                >
                  Merge 2→1
                </button>
              )}
              <button
                type="button"
                data-testid="canvas-group-selected-btn"
                onClick={() => handleGroupSelectedNodes()}
                className="rounded-[6px] border border-[var(--border)] bg-[var(--bg-subtle)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--ink)] hover:border-[var(--ink-secondary)] cursor-pointer whitespace-nowrap"
              >
                Group {validSelectedIds.length}
              </button>
              <button
                type="button"
                aria-label="Clear selection"
                onClick={() => setSelectedIds([])}
                className="px-1 text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
              >
                ×
              </button>
            </div>
          )}

          {/* Transformed 2D World Layer (GPU translate3d + rAF debounced) — hidden in cosmic split chat */}
          <div
            ref={worldLayerRef}
            data-testid="work-graph-world-layer"
            style={{
              transform: formatCssTransform3d(transform),
              transformOrigin: '0 0',
            }}
            className={`pointer-events-none absolute top-0 left-0 will-change-transform ${
              cosmicSplitChat ? 'hidden' : ''
            } ${
              cameraAnimating
                ? 'transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]'
                : ''
            }`}
          >
            {/* Visual Canvas Group Enclosures (behind edges and node cards) */}
            {groupFrames.map((frame) => {
              const { group } = frame;
              const isEditing = editingGroupId === group.id;
              const toneStyles: Record<string, string> = {
                stone: 'border-[var(--border)] bg-[var(--bg-subtle)]/55',
                sage: 'border-[var(--ok)]/30 bg-[var(--ok)]/[0.045]',
                amber: 'border-[var(--warning)]/35 bg-[var(--warning)]/[0.055]',
                terracotta: 'border-[var(--accent)]/35 bg-[var(--accent-subtle)]/55',
                slate: 'border-[#4B5563]/30 bg-[#4B5563]/[0.05]',
              };
              const toneClass = toneStyles[group.tone ?? 'stone'] ?? toneStyles.stone;
              const isNarrowFrame = frame.width < 360;
              return (
                <div
                  key={group.id}
                  data-testid={`canvas-group-${group.id}`}
                  style={{
                    transform: `translate3d(${frame.x}px, ${frame.y}px, 0)`,
                    width: frame.width,
                    height: frame.height,
                    opacity: inspectedNode ? 0.22 : 1,
                  }}
                  className={`pointer-events-none absolute top-0 left-0 rounded-[14px] border border-dashed transition-opacity duration-200 ${toneClass}`}
                >
                  <div
                    onPointerDown={(e) => e.stopPropagation()}
                    className="pointer-events-auto flex items-center justify-between gap-2 px-3 pt-2 pb-1 text-[11.5px]"
                  >
                    <div className="min-w-0 flex-1 flex items-center gap-1.5">
                      {isEditing ? (
                        <input
                          type="text"
                          aria-label="Rename group"
                          data-testid={`group-rename-input-${group.id}`}
                          autoFocus
                          value={editingGroupTitle}
                          onChange={(e) => setEditingGroupTitle(e.target.value)}
                          onBlur={() => {
                            if (editingGroupTitle.trim()) {
                              commitOverlay(
                                (prev) => renameGroupInOverlay(prev, group.id, editingGroupTitle),
                                `Renamed group to "${editingGroupTitle.trim()}".`,
                                true
                              );
                            }
                            setEditingGroupId(null);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.currentTarget.blur();
                            } else if (e.key === 'Escape') {
                              setEditingGroupId(null);
                            }
                          }}
                          className="w-36 max-w-full rounded-[5px] border border-[var(--ink-secondary)] bg-[var(--bg)] px-1.5 py-0.5 text-[11.5px] font-medium text-[var(--ink)] outline-none"
                        />
                      ) : (
                        <button
                          type="button"
                          onDoubleClick={() => {
                            setEditingGroupId(group.id);
                            setEditingGroupTitle(group.title);
                          }}
                          onClick={() => setSelectedIds(group.nodeIds)}
                          title={`${group.title} · Click to select group · Double-click to rename`}
                          className="min-w-0 truncate text-left font-medium text-[var(--ink)] hover:underline cursor-pointer"
                        >
                          {group.title}
                        </button>
                      )}
                      <span
                        className="shrink-0 font-mono text-[10.5px] tabular-nums text-[var(--muted)]"
                        title={`${frame.memberCount} nodes${frame.needsYouCount > 0 ? ` · ${frame.needsYouCount} waiting` : ''}`}
                      >
                        {isNarrowFrame
                          ? `${frame.memberCount}${frame.needsYouCount > 0 ? ` · ${frame.needsYouCount}!` : ''}`
                          : `${frame.memberCount} nodes${frame.needsYouCount > 0 ? ` · ${frame.needsYouCount} waiting` : ''}`}
                      </span>
                    </div>
                    <div className="flex shrink-0 items-center gap-1 font-mono text-[10.5px] text-[var(--muted)]">
                      <button
                        type="button"
                        data-testid={`group-collapse-${group.id}`}
                        aria-label={`Collapse ${group.title}`}
                        title="Collapse group"
                        onClick={() =>
                          commitOverlay(
                            (prev) => toggleGroupCollapsedInOverlay(prev, group.id),
                            `Collapsed "${group.title}".`,
                            true
                          )
                        }
                        className="rounded-[5px] px-1.5 py-0.5 hover:bg-[var(--bg)] hover:text-[var(--ink)] cursor-pointer"
                      >
                        {isNarrowFrame ? '−' : 'Collapse'}
                      </button>
                      <button
                        type="button"
                        data-testid={`group-ungroup-${group.id}`}
                        aria-label={`Ungroup ${group.title}`}
                        title="Ungroup"
                        onClick={() =>
                          commitOverlay(
                            (prev) => deleteGroupInOverlay(prev, group.id),
                            `Ungrouped "${group.title}".`,
                            true
                          )
                        }
                        className="rounded-[5px] px-1.5 py-0.5 hover:bg-[var(--bg)] hover:text-[var(--danger)] cursor-pointer"
                      >
                        {isNarrowFrame ? '×' : 'Ungroup'}
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
            {unifiedLayout && (
              <div
                className={`transition-opacity duration-200 ${
                  inspectedNode ? 'opacity-[0.16]' : 'opacity-100'
                }`}
              >
                <AreaLayer
                  layout={unifiedLayout}
                  selectedAreaId={selectedDomainId}
                  activeAreaId={
                    inspectedNodeId ? unifiedLayout.domainIdByWorkNodeId[inspectedNodeId] ?? null : null
                  }
                  onSelectArea={handleSelectDomain}
                  showPast={!inspectedNode}
                  openPastKey={inspectedShelvedKey}
                  onOpenPast={openPastChat}
                />
              </div>
            )}

            {/* SVG Cubic Bezier Edge Layer Underneath Nodes (tight bounds to avoid 48M px Retina GPU raster) */}
            <svg
              width={Math.max(800, Math.round(layout.bounds.maxX - Math.min(0, layout.bounds.minX) + 320))}
              height={Math.max(600, Math.round(layout.bounds.maxY - Math.min(0, layout.bounds.minY) + 320))}
              className="pointer-events-none absolute top-0 left-0 overflow-visible"
              aria-hidden="true"
            >
              <defs>
                <marker
                  id="wg-arrow-default"
                  viewBox="0 0 10 10"
                  refX="8.5"
                  refY="5"
                  markerWidth="6.5"
                  markerHeight="6.5"
                  orient="auto-start-reverse"
                >
                  <path d="M 1 1.75 L 8.5 5 L 1 8.25 z" fill="var(--ink-secondary)" fillOpacity="0.62" />
                </marker>
                <marker
                  id="wg-arrow-queued"
                  viewBox="0 0 10 10"
                  refX="8.5"
                  refY="5"
                  markerWidth="6"
                  markerHeight="6"
                  orient="auto-start-reverse"
                >
                  <path d="M 1 1.75 L 8.5 5 L 1 8.25 z" fill="var(--muted)" fillOpacity="0.58" />
                </marker>
                <marker
                  id="wg-arrow-dim"
                  viewBox="0 0 10 10"
                  refX="8.5"
                  refY="5"
                  markerWidth="6"
                  markerHeight="6"
                  orient="auto-start-reverse"
                >
                  <path d="M 1 1.75 L 8.5 5 L 1 8.25 z" fill="var(--muted)" fillOpacity="0.2" />
                </marker>
                <marker
                  id="wg-arrow-active"
                  viewBox="0 0 10 10"
                  refX="8.5"
                  refY="5"
                  markerWidth="6.5"
                  markerHeight="6.5"
                  orient="auto-start-reverse"
                >
                  <path d="M 1 1.75 L 8.5 5 L 1 8.25 z" fill="var(--accent)" />
                </marker>
              </defs>

              {layout.edges.map((edge: LayoutEdge) => {
                const isShared = edge.kind === 'shared_file';
                const isQueued = edge.kind === 'queued';
                const isEdgeSelected = selectedEdgeId === edge.id;
                const inDeepChat = Boolean(inspectedNode);
                const hasSelection = isReading || inDeepChat;
                const isLineage = lineage.edgeIds.has(edge.id);
                const isSharedOnLineage =
                  isShared &&
                  (lineage.nodeIds.has(edge.fromId) || lineage.nodeIds.has(edge.toId));
                const isDimmed = hasSelection && !isLineage && !isSharedOnLineage;
                const stroke = isShared
                  ? 'var(--warning)'
                  : isEdgeSelected
                    ? 'var(--danger)'
                    : isLineage
                      ? 'var(--accent)'
                      : isQueued
                        ? 'var(--muted)'
                        : 'var(--ink-secondary)';
                const strokeOpacity = isShared
                  ? isDimmed
                    ? 0.24
                    : 0.92
                  : hasSelection
                    ? isLineage
                      ? 0.96
                      : 0.16
                    : isQueued
                      ? 0.65
                      : 0.48;
                const dash = isShared ? '4 3' : isQueued ? '5 4' : undefined;
                const markerEnd = isShared
                  ? undefined
                  : isLineage
                    ? 'url(#wg-arrow-active)'
                    : isDimmed
                      ? 'url(#wg-arrow-dim)'
                      : isQueued
                        ? 'url(#wg-arrow-queued)'
                        : 'url(#wg-arrow-default)';

                return (
                  <g key={edge.id}>
                    <path
                      data-testid={edge.id}
                      d={edge.path}
                      fill="none"
                      stroke={stroke}
                      strokeOpacity={strokeOpacity}
                      strokeWidth={isEdgeSelected ? 2.4 : isLineage ? 2.2 : isShared ? 1.7 : isQueued ? 1.5 : 1.65}
                      strokeDasharray={dash}
                      strokeLinecap="round"
                      className="transition-[stroke,stroke-opacity,stroke-width] duration-150"
                      markerEnd={markerEnd}
                    />
                    {isShared ? (
                      <path
                        d={edge.path}
                        fill="none"
                        stroke="transparent"
                        strokeWidth={16}
                        className="pointer-events-auto cursor-pointer"
                        onClick={(ev) => {
                          ev.stopPropagation();
                          handleOpenCollision({
                            fromId: edge.fromId,
                            toId: edge.toId,
                            filePath: edge.label || '',
                          });
                        }}
                      />
                    ) : (
                      <path
                        d={edge.path}
                        fill="none"
                        stroke="transparent"
                        strokeWidth={14}
                        className="pointer-events-auto cursor-pointer"
                        onClick={(ev) => {
                          ev.stopPropagation();
                          setSelectedIds([]);
                          setSelectedEdgeId((cur) => (cur === edge.id ? null : edge.id));
                        }}
                      />
                    )}
                    {isShared && edge.label && !edge.labelHidden && edge.midX !== undefined && edge.midY !== undefined && (() => {
                      const displayLabel =
                        edge.label.length > 18 ? `${edge.label.slice(0, 15)}…` : edge.label;
                      const pillW = Math.max(50, displayLabel.length * 6.4 + 16);
                      const isActive = Boolean(
                        activeCollision &&
                          ((activeCollision.fromId === edge.fromId && activeCollision.toId === edge.toId) ||
                            (activeCollision.fromId === edge.toId && activeCollision.toId === edge.fromId))
                      );
                      return (
                      <g
                        role="button"
                        tabIndex={0}
                        aria-label={`Resolve shared file collision on ${edge.label}`}
                        data-testid={`shared-edge-pill-${edge.label}`}
                        transform={`translate(${edge.midX}, ${edge.midY})`}
                        opacity={isDimmed ? 0.35 : 1}
                        className="pointer-events-auto cursor-pointer transition-opacity duration-150"
                        onPointerDown={(ev) => ev.stopPropagation()}
                        onClick={(ev) => {
                          ev.stopPropagation();
                          handleOpenCollision({
                            fromId: edge.fromId,
                            toId: edge.toId,
                            filePath: edge.label || '',
                          });
                        }}
                        onKeyDown={(ev) => {
                          if (ev.key === 'Enter' || ev.key === ' ') {
                            ev.preventDefault();
                            handleOpenCollision({
                              fromId: edge.fromId,
                              toId: edge.toId,
                              filePath: edge.label || '',
                            });
                          }
                        }}
                      >
                        <title>{edge.label}</title>
                        <rect
                          x={-pillW / 2}
                          y={-9}
                          width={pillW}
                          height={18}
                          rx={9}
                          fill={isActive ? 'var(--accent-subtle)' : 'var(--bg)'}
                          stroke="var(--warning)"
                          strokeWidth={isActive ? 1.8 : 1.15}
                          strokeOpacity={0.95}
                        />
                        <text
                          textAnchor="middle"
                          dominantBaseline="central"
                          fill="var(--warning)"
                          fontSize={9.5}
                          fontWeight="600"
                          fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                        >
                          {displayLabel}
                        </text>
                      </g>
                      );
                    })()}
                    {isEdgeSelected && !isShared && edge.midX !== undefined && edge.midY !== undefined && (
                      <g
                        transform={`translate(${edge.midX}, ${edge.midY})`}
                        className="pointer-events-auto cursor-pointer"
                        onClick={(ev) => {
                          ev.stopPropagation();
                          commitOverlay(
                            (prev) => unlinkNodesInOverlay(prev, edge.fromId, edge.toId),
                            'Removed connection.',
                            true
                          );
                          setSelectedEdgeId(null);
                        }}
                      >
                        <circle r={9} fill="var(--bg)" stroke="var(--danger)" strokeWidth={1.4} />
                        <text
                          textAnchor="middle"
                          dominantBaseline="central"
                          fill="var(--danger)"
                          fontSize={12}
                          fontWeight="600"
                        >
                          ×
                        </text>
                      </g>
                    )}
                  </g>
                );
              })}

              {/* Pending spawn preview wire when dropped onto empty canvas */}
              {pendingSpawn && positionedById.has(pendingSpawn.parentId) && (() => {
                const parent = positionedById.get(pendingSpawn.parentId)!;
                const sx = parent.x + parent.width;
                const sy = parent.y + Math.round(parent.height / 2);
                const tx = pendingSpawn.x;
                const ty = pendingSpawn.y + Math.round(NODE_HEIGHT / 2);
                return (
                  <g>
                    <path
                      d={buildBezierPath(sx, sy, tx, ty)}
                      fill="none"
                      stroke="var(--accent)"
                      strokeWidth="1.6"
                      strokeDasharray="5 4"
                    />
                    <circle cx={tx} cy={ty} r="4" fill="var(--accent)" />
                  </g>
                );
              })()}

              {/* Live dashed Bezier wire while dragging from output port */}
              {wireDrag && (
                <path
                  d={buildBezierPath(
                    wireDrag.startX,
                    wireDrag.startY,
                    wireDrag.currWorldX,
                    wireDrag.currWorldY
                  )}
                  fill="none"
                  stroke="var(--accent)"
                  strokeWidth="1.8"
                  strokeDasharray="5 4"
                  markerEnd="url(#wg-arrow-active)"
                />
              )}
            </svg>

            {/* Compact 248x92px Node Chips (ZERO Forms Inside Nodes) */}
            {layout.nodes.map((p) => {
              const { node } = p;
              const isSelected = validSelectedIds.includes(node.id);
              const isWireTarget = wireDrag?.hoverTargetId === node.id;
              const isSettled = isSettledStatus(node.status);
              const isChatTarget = inspectedNode?.id === node.id;
              const dimmed =
                inspectedNode
                  ? !isChatTarget && !lineage.nodeIds.has(node.id)
                  : isReading && !lineage.nodeIds.has(node.id);

              return (
                <div
                  key={node.id}
                  role="button"
                  tabIndex={0}
                  data-testid={`graph-node-${node.id}`}
                  aria-label={`${node.title}, ${formatNodeStatusLabel(node)}, ${node.agent}`}
                  aria-pressed={isSelected}
                  {...readOnRest(node)}
                  onPointerDown={(e) => handleNodePointerDown(e, p)}
                  onClick={(e) => handleNodeClick(e, node.id)}
                  onDoubleClick={(e) => handleNodeDoubleClick(e, node.id)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setSelectedIds([node.id]);
                    setContextMenu({
                      x: e.clientX,
                      y: e.clientY,
                      header: node.title,
                      items: [
                        {
                          id: 'chat',
                          label: 'Open chat',
                          onSelect: () => {
                            setInspectedNodeId(node.id);
                          },
                        },
                        {
                          id: 'pin',
                          label: pinnedChats.includes(node.id) ? 'Unpin chat' : 'Pin chat',
                          onSelect: () => togglePinChat(node.id),
                        },
                        {
                          id: 'rename',
                          label: 'Rename',
                          onSelect: () => renameNode(node),
                        },
                        {
                          id: 'copy',
                          label: 'Copy markdown',
                          onSelect: () => copyNodeMarkdown(node),
                        },
                        {
                          id: 'export',
                          label: 'Export .md',
                          onSelect: () => exportNodeMarkdown(node),
                        },
                        {
                          id: 'done',
                          label: node.status === 'done' ? 'Reopen step' : 'Mark done',
                          dividerBefore: true,
                          onSelect: () => {
                            commitOverlay(
                              (prev) =>
                                patchWorkNodeInOverlay(prev, node.id, {
                                  status: node.status === 'done' ? 'running' : 'done',
                                }),
                              node.status === 'done' ? 'Reopened step.' : 'Marked done.',
                              true
                            );
                          },
                        },
                        {
                          id: 'shelve',
                          label: 'Shelve',
                          onSelect: () => handleShelveNode(node),
                        },
                        ...(activeRepo.repoId === '_inbox'
                          ? [
                              {
                                id: 'move-plate',
                                label: 'Move to plate…',
                                onSelect: () => moveNodeToPlate(node),
                              },
                            ]
                          : []),
                        {
                          id: 'bin',
                          label: 'Bin (soft)',
                          dividerBefore: true,
                          onSelect: () => handleBinNode(node),
                        },
                        {
                          id: 'delete',
                          label: 'Move to Trash…',
                          danger: true,
                          onSelect: () => hardDeleteNode(node),
                        },
                      ],
                    });
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      setSelectedIds([node.id]);
                      setInspectedNodeId(node.id);
                    } else if (e.key === ' ') {
                      e.preventDefault();
                      setSelectedIds([node.id]);
                    }
                  }}
                  style={{
                    transform: `translate3d(${p.x}px, ${p.y}px, 0)`,
                    width: NODE_WIDTH,
                    height: NODE_HEIGHT,
                    opacity: dimmed ? (inspectedNode ? 0.16 : 0.36) : 1,
                    pointerEvents: undefined,
                    boxShadow: isChatTarget
                      ? '0 0 0 2px var(--accent), 0 10px 28px rgba(20, 20, 19, 0.14)'
                      : node.isCollapsedStack
                        ? '4px 4px 0 -1px var(--bg-subtle), 4px 4px 0 0 var(--border), 8px 8px 0 -1px var(--bg-subtle), 8px 8px 0 0 var(--border)'
                        : undefined,
                  }}
                  className={`group pointer-events-auto absolute top-0 left-0 flex flex-col justify-between rounded-[10px] px-3.5 py-2.5 text-left select-none transition-all cursor-pointer ${
                    isSettled
                      ? 'bg-[var(--bg-subtle)]/90'
                      : 'bg-white dark:bg-[#1E1E1C] shadow-[0_1px_4px_rgba(20,20,19,0.06)]'
                  } ${statusChipBorder(node.status)} ${
                    isSelected
                      ? 'ring-2 ring-[var(--ink)]'
                      : isWireTarget
                        ? 'ring-2 ring-[var(--accent)]'
                        : 'hover:border-[var(--ink-secondary)]'
                  }`}
                >
                  {/* Left Input Port (8px circle) */}
                  <span
                    aria-hidden="true"
                    className={`pointer-events-none absolute top-1/2 -left-[5px] h-[8px] w-[8px] -translate-y-1/2 rounded-full border transition-colors ${
                      isWireTarget
                        ? 'border-[var(--accent)] bg-[var(--accent)]'
                        : p.hasIncoming
                          ? 'border-[var(--ink-secondary)] bg-[var(--ink-secondary)]'
                          : 'border-[var(--border)] bg-[var(--bg)]'
                    }`}
                  />

                  {/* Right Output Port (8px circle, draggable to pull live Bezier wire) */}
                  <button
                    type="button"
                    aria-label={`Drag connection from ${node.title}`}
                    data-testid={`port-out-${node.id}`}
                    onPointerDown={(e) => handleOutputPortPointerDown(e, p)}
                    onClick={(e) => e.stopPropagation()}
                    className={`absolute top-1/2 -right-[5px] h-[9px] w-[9px] -translate-y-1/2 rounded-full border transition-colors cursor-crosshair ${
                      p.hasOutgoing
                        ? 'border-[var(--ink-secondary)] bg-[var(--ink-secondary)] group-hover:border-[var(--accent)] group-hover:bg-[var(--accent)]'
                        : 'border-[var(--border)] bg-[var(--bg)] group-hover:border-[var(--accent)] group-hover:bg-[var(--accent)]'
                    }`}
                  />

                  {/* Top Micro-Line (11px tabular mono): semantic status label + agent */}
                  <div className="flex items-center justify-between gap-2 font-mono text-[11px] tabular-nums text-[var(--muted)]">
                    <span
                      className={`shrink-0 whitespace-nowrap ${
                        node.status === 'needs_you'
                          ? 'font-medium text-[var(--accent)]'
                          : node.status === 'red'
                            ? 'font-medium text-[var(--danger)]'
                            : node.status === 'proven'
                              ? 'text-[var(--ok)]'
                              : 'text-[var(--ink-secondary)]'
                      }`}
                    >
                      {formatNodeStatusLabel(node)}
                    </span>
                    <span className="min-w-0 truncate">{node.agent}</span>
                  </div>

                  {/* Middle (13.5px medium, line-clamp-2): clean short title */}
                  <div className="line-clamp-2 text-[13.5px] font-medium leading-[1.28] text-[var(--ink)]">
                    {node.title}
                  </div>

                  {/* Bottom Micro-Line (11px mono --muted): compact outcome / evidence + subtask count */}
                  <div className="flex items-center justify-between gap-2 font-mono text-[11px] tabular-nums text-[var(--muted)]">
                    <span className="truncate">{formatNodeEvidence(node)}</span>
                    {(childCountById.get(node.id) ?? 0) > 0 && (
                      <span className="shrink-0 text-[var(--ink-secondary)]">
                        {childCountById.get(node.id)}↘
                      </span>
                    )}
                  </div>
                </div>
              );
            })}

            {/* Tier 2: Dimmed "+N shelved" ghost badges anchored cleanly beside related foreground nodes */}
            {layout.nodes.map((p) => {
              const ghostItems = repoAntiClutter.ghostByNodeId[p.node.id];
              // Past chats have a line of their own on this canvas
              if (!ghostItems || ghostItems.length === 0 || unifiedLayout?.pastRows.length) return null;
              const anchorKey = `node:${p.node.id}`;
              const isOpen = openGhostAnchor === anchorKey;
              return (
                <div
                  key={`ghost-${p.node.id}`}
                  style={{
                    transform: `translate3d(${p.x}px, ${p.y + NODE_HEIGHT + 5}px, 0)`,
                    opacity: inspectedNode ? 0.16 : 1,
                  }}
                  className="pointer-events-auto absolute top-0 left-0 z-20 transition-opacity duration-200"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    data-testid={`ghost-badge-${p.node.id}`}
                    aria-expanded={isOpen}
                    onClick={() => setOpenGhostAnchor((cur) => (cur === anchorKey ? null : anchorKey))}
                    className={`whitespace-nowrap rounded-[6px] border border-dashed px-2 py-0.5 font-mono text-[10.5px] tabular-nums transition-colors cursor-pointer ${
                      isOpen
                        ? 'border-[var(--ink-secondary)] bg-[var(--bg)] text-[var(--ink)]'
                        : 'border-[var(--border)] bg-[var(--bg-subtle)]/90 text-[var(--muted)] hover:border-[var(--ink-secondary)] hover:text-[var(--ink)]'
                    }`}
                  >
                    +{ghostItems.length} shelved
                  </button>
                </div>
              );
            })}
          </div>

          {/* Screen-Space Node Ghost Popover (z-40, always unobstructed above bottom dock & clamped to canvas) */}
          {openGhostAnchor && openGhostAnchor.startsWith('node:') && (() => {
            const anchorNodeId = openGhostAnchor.slice('node:'.length);
            const anchorPos = positionedById.get(anchorNodeId);
            const ghostItems = repoAntiClutter.ghostByNodeId[anchorNodeId];
            if (!anchorPos || !ghostItems || ghostItems.length === 0) return null;
            const canvasW = canvasRef.current?.clientWidth || 960;
            const canvasH = canvasRef.current?.clientHeight || 640;
            const rawLeft = anchorPos.x * transform.scale + transform.x;
            const clampedLeft = Math.max(12, Math.min(rawLeft, Math.max(12, canvasW - 320)));
            const belowTop = (anchorPos.y + NODE_HEIGHT + 30) * transform.scale + transform.y;
            const estimatedHeight = Math.min(290, 56 + ghostItems.length * 102);
            const openAbove = belowTop + estimatedHeight > canvasH - DOCK_BOTTOM_INSET;
            const anchorTopScreen = anchorPos.y * transform.scale + transform.y;
            const style: React.CSSProperties = openAbove
              ? {
                  left: clampedLeft,
                  bottom: Math.max(
                    DOCK_BOTTOM_INSET + 12,
                    Math.min(canvasH - 64, canvasH - (anchorTopScreen - 8))
                  ),
                }
              : {
                  left: clampedLeft,
                  top: Math.max(52, belowTop),
                };
            return (
              <div
                style={style}
                className="pointer-events-auto absolute z-40"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => e.stopPropagation()}
              >
                {renderGhostPopover(ghostItems, anchorNodeId)}
              </div>
            );
          })()}

          {/* ONE Universal Floating Bottom Prompt Dock (shared by Graph & centered Deep Chat; hidden only for collision resolver or merge panel) */}
          {!resolvedCollisionPair && !resolvedPendingMerge && !showPicker && (
          <div
            onPointerDown={(e) => e.stopPropagation()}
            style={
              isReplyingInDeepChat && canvasSize.width >= 768
                ? { left: `${220 + deepChatStage.chatLeft}px`, width: `${deepChatStage.chatWidth}px`, right: 'auto' }
                : undefined
            }
            className={`pointer-events-none fixed bottom-4 z-40 flex justify-center ${
              isReplyingInDeepChat && canvasSize.width >= 768
                ? 'px-0'
                : 'inset-x-0 px-3 sm:px-5 md:left-[220px]'
            }`}
          >
            <div
              ref={dockRef}
              data-testid="floating-prompt-dock"
              className="pointer-events-auto w-full max-w-[680px]"
            >
              {promptDraft.startsWith('/') && dockSlashSuggestions.length > 0 && (
                <SlashCommandMenu
                  commands={dockSlashSuggestions}
                  activeIndex={Math.min(dockSlashIndex, dockSlashSuggestions.length - 1)}
                  onHover={setDockSlashIndex}
                  onSelect={(cmd) => {
                    const needsArg = cmd.usage.includes('<') || cmd.usage.includes('[');
                    if (needsArg) {
                      setPromptDraft(`/${cmd.name} `);
                      promptInputRef.current?.focus();
                    } else {
                      setPromptDraft('');
                      void handleRunSlashCommand(`/${cmd.name}`);
                    }
                  }}
                />
              )}
              <div className="rounded-[12px] border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2.5">
              {/* Context Header Strip inside top of dock: the question that waits, or what the message goes to */}
              {answeredNode?.status === 'needs_you' ? (
              <AnswerChoices
                node={answeredNode}
                position={Math.max(0, triageQueue.currentIndex) + 1}
                total={triageQueue.items.length}
                prevItem={triageQueue.prev}
                nextItem={triageQueue.next}
                onJumpToItem={inspectedNode ? handleOpenTriageItem : handleShowTriageItem}
                onAnswer={handleResolveNeedsYou}
              >
                {!inspectedNode && (
                  <button
                    type="button"
                    data-testid="dock-open-chat-btn"
                    onClick={() => {
                      setInspectedShelvedKey(null);
                      setInspectedNodeId(answeredNode.id);
                    }}
                    className="whitespace-nowrap text-[var(--accent)] hover:underline cursor-pointer"
                  >
                    Read the answer
                  </button>
                )}
                {!inspectedNode && answeredNode.files.length > 0 && (
                  <button
                    type="button"
                    data-testid="dock-review-diff-btn"
                    onClick={() => {
                      setInspectedShelvedKey(null);
                      setInspectedNodeId(answeredNode.id);
                      setCheckpointFor(answeredNode.id);
                    }}
                    className="whitespace-nowrap text-[var(--accent)] hover:underline cursor-pointer"
                  >
                    Review diff
                  </button>
                )}
                <button
                  type="button"
                  aria-label={inspectedNode ? 'Close chat' : 'Clear selection'}
                  onClick={() => {
                    if (inspectedNode) {
                      setInspectedNodeId(null);
                      setSplitDrafts(null);
                    } else {
                      setSelectedIds([]);
                    }
                  }}
                  className="hover:text-[var(--ink)] cursor-pointer"
                >
                  ×
                </button>
              </AnswerChoices>
              ) : (
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)]/70 pb-2 text-[12px]">
                {inspectedNode ? (
                  <>
                    <span className="min-w-0 truncate text-[var(--ink-secondary)]">
                      <span className="text-[var(--muted)]">Replying to</span>{' '}
                      <span className="font-medium text-[var(--ink)]">
                        {inspectedNode.title}
                      </span>
                    </span>
                    <div className="flex shrink-0 items-center gap-2.5">
                      <button
                        type="button"
                        aria-label="Close chat"
                        onClick={() => {
                          setInspectedNodeId(null);
                          setSplitDrafts(null);
                        }}
                        className="text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
                      >
                        ×
                      </button>
                    </div>
                  </>
                ) : mapPart && selectedIds.length === 0 ? (
                  <span className="min-w-0 truncate text-[var(--muted)]">
                    New task in <span className="font-medium text-[var(--ink)]">{mapPart.label}</span>
                  </span>
                ) : selectedDomain ? (
                  <>
                    <span className="min-w-0 truncate text-[var(--ink-secondary)]">
                      <span className="text-[var(--muted)]">New step in</span>{' '}
                      <span className="font-medium text-[var(--ink)]">{selectedDomain.label}</span>
                    </span>
                    <button
                      type="button"
                      aria-label="Clear area"
                      onClick={() => setSelectedDomainId(null)}
                      className="text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
                    >
                      ×
                    </button>
                  </>
                ) : selectedNodes.length >= 2 ? (
                  <>
                    <span className="min-w-0 truncate text-[var(--ink-secondary)]">
                      <span className="font-medium text-[var(--ink)]">
                        {selectedNodes.length} branches selected:
                      </span>{' '}
                      {selectedNodes.map((n) => n.title).join(' + ')}
                    </span>
                    <div className="flex shrink-0 items-center gap-2">
                      {selectedNodes.length === 2 && (
                        <button
                          type="button"
                          data-testid="dock-open-merge-btn"
                          onClick={() => handleOpenBranchMerge(selectedNodes[0].id, selectedNodes[1].id)}
                          className="rounded-[5px] bg-[var(--accent)] px-2 py-0.5 text-[11.5px] font-medium text-[var(--btn-primary-ink)] hover:opacity-92 cursor-pointer whitespace-nowrap"
                        >
                          Review &amp; Merge 2→1
                        </button>
                      )}
                      <button
                        type="button"
                        data-testid="dock-group-btn"
                        onClick={() => handleGroupSelectedNodes()}
                        className="rounded-[5px] border border-[var(--border)] bg-[var(--bg-subtle)] px-2 py-0.5 text-[11.5px] text-[var(--ink)] hover:border-[var(--ink-secondary)] cursor-pointer whitespace-nowrap"
                      >
                        Group
                      </button>
                      <button
                        type="button"
                        aria-label="Clear selected branches"
                        onClick={() => {
                          setSelectedIds([]);
                          setPendingSpawn(null);
                        }}
                        className="shrink-0 text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
                      >
                        ×
                      </button>
                    </div>
                  </>
                ) : selectedNodes.length === 1 ? (
                  <>
                    <span className="min-w-0 truncate text-[var(--ink-secondary)]">
                      <span className="text-[var(--muted)]">From:</span>{' '}
                      <span className="font-medium text-[var(--ink)]">
                        {selectedNodes[0].title}
                      </span>
                    </span>
                    <div className="flex shrink-0 items-center gap-2.5">
                      <button
                        type="button"
                        data-testid="dock-split-btn"
                        onClick={() => handleOpenSplitForNode(selectedNodes[0])}
                        className="text-[11.5px] text-[var(--muted)] hover:text-[var(--ink)] hover:underline whitespace-nowrap cursor-pointer"
                      >
                        Split
                      </button>
                      <button
                        type="button"
                        data-testid="dock-chat-btn"
                        onClick={() => {
                          setInspectedNodeId(selectedNodes[0].id);
                        }}
                        className="text-[11.5px] font-medium text-[var(--accent)] hover:underline whitespace-nowrap cursor-pointer"
                      >
                        Open chat
                      </button>
                      <button
                        type="button"
                        data-testid="dock-inspect-btn"
                        onClick={() => {
                          setInspectedNodeId(selectedNodes[0].id);
                          setCheckpointFor(selectedNodes[0].id);
                        }}
                        className="text-[11.5px] text-[var(--muted)] hover:text-[var(--ink)] hover:underline whitespace-nowrap cursor-pointer"
                      >
                        Inspect
                      </button>
                      <button
                        type="button"
                        aria-label="Clear selected parent"
                        onClick={() => {
                          setSelectedIds([]);
                          setPendingSpawn(null);
                        }}
                        className="text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
                      >
                        ×
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    <span className="min-w-0 truncate text-[var(--muted)]">
                      {toHomeChat ? 'To' : homeChat ? 'New chat in' : 'New task in'}{' '}
                      <span className="font-medium text-[var(--ink)]">
                        {activeRepoName}
                      </span>
                      {visibleRepoNodes.length > 0 && activeRepo.repoId !== 'Github' && (
                        <span className="ml-2 hidden sm:inline text-[11px]">· Click a step to go on from it</span>
                      )}
                    </span>
                    {homeChat && (
                      <button
                        type="button"
                        data-testid="dock-new-chat-btn"
                        onClick={() => setNewChatIn(toHomeChat ? activeRepo.repoId : null)}
                        className="shrink-0 whitespace-nowrap text-[11.5px] text-[var(--muted)] hover:text-[var(--ink)] hover:underline cursor-pointer"
                      >
                        {toHomeChat ? 'New chat' : `To ${activeRepoName} instead`}
                      </button>
                    )}
                  </>
                )}
              </div>
              )}

              {dockImages.length > 0 && (
                <div data-testid="dock-image-strip" className="flex flex-wrap items-center gap-2 pb-1">
                  {dockImages.map((img, idx) => (
                    <div
                      key={`${img.path}-${idx}`}
                      className="group relative flex items-center gap-1.5 rounded-[7px] border border-[var(--border)] bg-[var(--bg-subtle)] p-1 pr-2 text-[11px] text-[var(--ink-secondary)]"
                    >
                      {img.preview ? (
                        <img src={img.preview} alt={img.name} className="h-8 w-8 rounded-[4px] object-cover" />
                      ) : (
                        <span className="flex h-8 w-8 items-center justify-center rounded-[4px] bg-[var(--bg)] text-[var(--accent)]">
                          <FileText className="h-4 w-4" />
                        </span>
                      )}
                      <span className="max-w-[160px] truncate">{img.name}</span>
                      <button
                        type="button"
                        aria-label={`Remove ${img.name}`}
                        onClick={() => setDockImages((prev) => prev.filter((_, i) => i !== idx))}
                        className="ml-0.5 rounded px-1 text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
                      >
                        ×
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {dryNotice}

              {activeRepo.repoId === '_inbox' && !promptDraft.trim() ? (
                <InboxTemplateStrip
                  onApplyTemplate={(tpl) => {
                    setPromptDraft(tpl);
                    promptInputRef.current?.focus();
                  }}
                />
              ) : null}

              {/* Single Prompt Textarea + @Mention Autocomplete + Agent Toggle + Send */}
              <div className="relative flex items-end gap-2">
                {activeMention && mentionCandidates.length > 0 ? (
                  <ComposerMentionPopover
                    query={activeMention.query}
                    candidates={mentionCandidates}
                    selectedIndex={Math.min(mentionIndex, mentionCandidates.length - 1)}
                    onSelect={handleSelectMention}
                  />
                ) : null}
                <input
                  ref={dockImageInputRef}
                  type="file"
                  accept="image/*,.doc,.docx,.pdf,.xlsx,.xls,.csv,.tsv,.txt,.md,.json,.rtf,.odt"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    const files = Array.from(e.target.files ?? []);
                    if (files.length > 0) void handleAttachDockImages(files);
                    e.target.value = '';
                  }}
                />
                <button
                  type="button"
                  data-testid="dock-image-btn"
                  disabled={uploadingImage}
                  onClick={() => dockImageInputRef.current?.click()}
                  title="Attach file or image (Cmd+V)"
                  aria-label="Attach file or image"
                  className="mb-0.5 flex h-[32px] w-[32px] shrink-0 items-center justify-center rounded-[7px] border border-[var(--border)] text-[14px] text-[var(--ink-secondary)] hover:border-[var(--ink-secondary)] hover:text-[var(--ink)] disabled:opacity-35 cursor-pointer"
                >
                  {uploadingImage ? '…' : '+'}
                </button>

                <textarea
                  ref={promptInputRef}
                  rows={1}
                  aria-label={
                    inspectedNode
                      ? `Reply to ${inspectedNode.title}`
                      : singleSelectedNeedsYou
                        ? `Reply to ${singleSelectedNeedsYou.title}`
                        : selectedNodes.length > 1
                          ? 'Prompt to merge selected branches'
                          : selectedNodes.length === 1
                            ? `Branch next step from ${selectedNodes[0].title}`
                            : toHomeChat
                              ? `Message to ${activeRepoName}`
                              : `New chat in ${activeRepoName}`
                  }
                  data-testid="dock-prompt-input"
                  value={promptDraft}
                  onChange={(e) => setPromptDraft(e.target.value)}
                  onKeyDown={handleDockKeyDown}
                  onPaste={(e) => {
                    const files: File[] = [];
                    for (const item of Array.from(e.clipboardData?.items ?? [])) {
                      if (item.type.startsWith('image/')) {
                        const f = item.getAsFile();
                        if (f) files.push(f);
                      }
                    }
                    if (files.length > 0) {
                      e.preventDefault();
                      void handleAttachDockImages(files);
                    }
                  }}
                  onDragOver={(e) => {
                    if (Array.from(e.dataTransfer?.items ?? []).some((i) => i.kind === 'file')) {
                      e.preventDefault();
                    }
                  }}
                  onDrop={(e) => {
                    const files = Array.from(e.dataTransfer?.files ?? []);
                    if (files.length > 0) {
                      e.preventDefault();
                      void handleAttachDockImages(files);
                    }
                  }}
                  placeholder={
                    inspectedNode
                      ? `Reply to "${inspectedNode.title}"…`
                      : confirmingPush
                      ? `${confirmingPush.command} → ${confirmingPush.upstream} · Enter runs it, Esc cancels`
                      : singleSelectedNeedsYou
                      ? singleSelectedNeedsYou.quickActions?.length
                        ? 'Or type your own answer…'
                        : 'Type your answer…'
                      : nextAction || showFirstTask
                      ? 'Describe a task…'
                      : selectedNodes.length > 1
                        ? 'Combine selected branches or type /merge, /group…'
                        : selectedNodes.length === 1
                          ? 'Next step, paste notes, or type / for CLI commands…'
                          : 'Describe a task, paste notes, or type / for RAT CLI…'
                  }
                  className="max-h-28 min-h-[38px] min-w-0 flex-1 resize-none bg-transparent py-1.5 text-[13.5px] leading-snug text-[var(--ink)] placeholder:text-[var(--muted)] outline-none"
                />

                {pastedLineCount >= 3 && (
                  <span className="shrink-0 pb-2 font-mono text-[11px] tabular-nums text-[var(--muted)]">
                    {pastedLineCount}L
                  </span>
                )}

                {stoppable ? (
                <button
                  type="button"
                  data-testid="dock-stop-btn"
                  title="Stops the agent. What it already changed in the files stays."
                  onClick={() => onStopTurn?.(pickedNode!.id)}
                  className="shrink-0 rounded-[7px] border border-[var(--border)] px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--ink)] hover:border-[var(--danger)] hover:text-[var(--danger)] cursor-pointer"
                >
                  Stop
                </button>
                ) : (
                <button
                  type="button"
                  data-testid="dock-send-btn"
                  disabled={
                    isReplyingInDeepChat
                      ? !promptDraft.trim() && dockImages.length === 0
                      : dockButton.disabled
                  }
                  title={isReplyingInDeepChat ? 'Send message (Enter)' : dockButton.title}
                  onClick={handleDockButton}
                  className="max-w-[240px] shrink-0 truncate rounded-[7px] bg-[var(--btn-primary)] px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--btn-primary-ink)] hover:opacity-90 disabled:opacity-35 whitespace-nowrap cursor-pointer"
                >
                  {isReplyingInDeepChat ? 'Send' : dockButton.label}
                </button>
                )}
              </div>
              <div className="flex items-center justify-between gap-2">
                  <div className="relative min-w-0">
                    <SetupLine
                      setup={{ agent: selectedAgent, model: selectedModel, mode: selectedMode, effort: selectedEffort }}
                      onNextMode={() =>
                        setSelectedMode((m) => CLI_MODES[(CLI_MODES.indexOf(m) + 1) % CLI_MODES.length])
                      }
                      onChange={() => {
                        setWheelAnchor(cursorPosRef.current.x || cursorPosRef.current.y ? { ...cursorPosRef.current } : null);
                        setLoadoutOpen(true);
                      }}
                      onPickModel={() => setModelPickerOpen((v) => !v)}
                    />
                    {modelPickerOpen && (
                      <ModelPicker
                        agent={selectedAgent}
                        model={selectedModel}
                        effort={selectedEffort}
                        onClose={closeModelPicker}
                        onPick={(next, done) => {
                          setSelectedAgent(next.agent);
                          setSelectedModel(next.model);
                          setSelectedEffort(next.effort);
                          if (!done) return;
                          closeModelPicker();
                          promptInputRef.current?.focus();
                        }}
                      />
                    )}
                  </div>
                {!singleSelectedNeedsYou && !isReplyingInDeepChat && promptDraft.trim() && (
                  <button
                    type="button"
                    data-testid="dock-pin-btn"
                    onClick={handlePinNote}
                    title="Save to graph as context without running a model (Alt+Enter)"
                    className="shrink-0 mt-2 text-[11.5px] text-[var(--muted)] hover:text-[var(--ink)] whitespace-nowrap cursor-pointer"
                  >
                    Pin note
                  </button>
                )}
              </div>
              </div>
            </div>
          </div>
          )}

          {/* Interactive 2D Overview Minimap (only on card-graph view; never float over OrbitMap or Inbox sky) */}
          {(minimapVisible || layout.nodes.length > 15) && !inspectedNode && !showMap && !showInboxSky && (
            <GraphMinimap
              nodes={layout.nodes}
              areas={unifiedLayout}
              bounds={layout.bounds}
              transform={transform}
              viewportWidth={canvasSize.width}
              viewportHeight={canvasSize.height}
              selectedIds={validSelectedIds}
              liftedAboveDock={
                !inspectedNode && (Boolean(inspectedShelvedItem) || canvasSize.width < 1080)
              }
              onPanToTransform={commitTransform}
            />
          )}

          {/* Subtle Toast (anchored inside canvas below top-right toolbar so it never overlaps controls) */}
          {toast && (
            <div
              role="status"
              data-testid="workgraph-toast"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
              className="pointer-events-auto absolute top-14 right-4 z-50 flex items-center gap-3 rounded-[7px] border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-[12px] text-[var(--ink)] shadow-[0_4px_14px_rgba(20,20,19,0.08)]"
            >
              <span>{toast.text}</span>
              {toast.onUndo ? (
                <button
                  type="button"
                  data-testid="workgraph-toast-undo"
                  onClick={() => {
                    const run = toast.onUndo!;
                    setToast(null);
                    run();
                  }}
                  className="font-medium text-[var(--accent)] hover:underline cursor-pointer"
                >
                  {toast.undoLabel || 'Undo'}
                </button>
              ) : toast.undoOverlay ? (
                <button
                  type="button"
                  data-testid="workgraph-toast-undo"
                  onClick={() => {
                    const target = toast.undoOverlay!;
                    setOverlay(target);
                    onChangeOverlay(target);
                    setToast({ text: 'Undid last change.' });
                  }}
                  className="font-medium text-[var(--accent)] hover:underline cursor-pointer"
                >
                  Undo
                </button>
              ) : null}
            </div>
          )}
        </div>
      </div>

      {/* Draggable Split Divider (Desktop >= md, hidden during centered floating Deep Chat) */}
      {(resolvedCollisionPair || resolvedPendingMerge) && (
        <div
          role="separator"
          tabIndex={0}
          aria-orientation="vertical"
          aria-label="Resize graph and chat split width"
          aria-valuenow={customChatWidthPx ?? undefined}
          data-testid="split-resize-handle"
          title="Drag to resize · Double-click to reset width"
          onPointerDown={handleSplitPointerDown}
          onPointerMove={handleSplitPointerMove}
          onPointerUp={handleSplitPointerUp}
          onPointerCancel={handleSplitPointerUp}
          onDoubleClick={handleSplitDoubleClick}
          onKeyDown={handleSplitKeyDown}
          className="group relative z-50 hidden w-[9px] -ml-[4px] -mr-[4px] shrink-0 cursor-col-resize items-center justify-center md:flex"
        >
          <span
            aria-hidden="true"
            className={`h-full w-px transition-colors ${
              isResizingSplit
                ? 'bg-[var(--accent)]'
                : 'bg-[var(--border)] group-hover:bg-[var(--accent)]/70'
            }`}
          />
          <span
            aria-hidden="true"
            className={`pointer-events-none absolute top-1/2 h-9 w-[3px] -translate-y-1/2 rounded-full transition-colors ${
              isResizingSplit
                ? 'bg-[var(--accent)]'
                : 'bg-[var(--border)] group-hover:bg-[var(--accent)]'
            }`}
          />
        </div>
      )}

      {/* Centered Floating Deep Chat seamlessly over live Work Graph */}
      {inspectedNode && (
        <aside
          key={inspectedNode.id}
          ref={inspectorAsideRef}
          aria-label="Node deep chat"
          data-testid="node-inspector-sheet"
          className="rat-zoom-in pointer-events-none fixed inset-0 z-30 flex items-stretch justify-center text-[var(--ink)] md:justify-start"
        >
          <div
            className="pointer-events-auto relative flex h-full min-h-0 w-full flex-col overflow-hidden transition-[left,width] duration-200 md:fixed md:inset-y-0"
            style={{
              ...(chatIsNarrow
                ? window.innerWidth >= 768
                  ? { left: '220px', width: 'calc(100vw - 220px)' } // beside the sidebar, not over it
                  : {}
                : {
                    left: `${220 + deepChatStage.chatLeft - 28}px`,
                    width: `${deepChatStage.chatWidth + 56}px`,
                  }),
              background: chatIsNarrow
                ? 'var(--bg)'
                : 'linear-gradient(to right, transparent 0%, color-mix(in srgb, var(--bg) 78%, transparent) 10%, color-mix(in srgb, var(--bg) 96%, transparent) 18%, color-mix(in srgb, var(--bg) 96%, transparent) 82%, color-mix(in srgb, var(--bg) 78%, transparent) 90%, transparent 100%)',
            }}
          >
          <div
            className="mx-auto flex w-full max-w-[680px] shrink-0 items-center justify-between px-6 pt-3 pb-2"
          >
            <div className="flex w-full items-center justify-between gap-2">
            <div className="min-w-0 flex-1">
              <h2
                className="mt-1 truncate text-[14px] font-medium leading-snug text-[var(--ink)]"
              >
                {inspectedNode.title}
              </h2>
            </div>
                {!inspectedNode.isCollapsedStack && (
                  <button
                    type="button"
                    aria-label="More chat actions"
                    data-testid="inspector-more-btn"
                    onClick={(e) => {
                      const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                      setContextMenu({
                        x: r.left,
                        y: r.bottom + 4,
                        header: inspectedNode.title,
                        items: [
                          { id: 'retry', label: 'Retry step', onSelect: () => void handleRunSlashCommand('/retry') },
                          { id: 'handoff', label: 'Handoff context', onSelect: () => void handleSmartHandoff(inspectedNode) },
                          // A project's own chat is as lasting as the project: it cannot be put away
                          ...(isHomeOpen
                            ? []
                            : [
                                { id: 'pin', label: pinnedChats.includes(inspectedNode.id) ? 'Unpin chat' : 'Pin chat', dividerBefore: true, onSelect: () => togglePinChat(inspectedNode.id) },
                                { id: 'rename', label: 'Rename', onSelect: () => renameNode(inspectedNode) },
                              ]),
                          { id: 'copy', label: 'Copy markdown', onSelect: () => copyNodeMarkdown(inspectedNode) },
                          { id: 'export', label: 'Export .md', onSelect: () => exportNodeMarkdown(inspectedNode) },
                          ...(!isSettledStatus(inspectedNode.status)
                            ? [{ id: 'done', label: 'Mark done', dividerBefore: true, onSelect: () => handleMarkNodeDone(inspectedNode) }]
                            : []),
                          ...(isHomeOpen
                            ? []
                            : [
                                { id: 'shelve', label: 'Shelve', dividerBefore: isSettledStatus(inspectedNode.status), onSelect: () => handleShelveNode(inspectedNode) },
                                { id: 'bin', label: 'Bin (soft)', onSelect: () => handleBinNode(inspectedNode) },
                                { id: 'delete', label: 'Move to Trash…', danger: true, dividerBefore: true, onSelect: () => hardDeleteNode(inspectedNode) },
                              ]),
                        ],
                      });
                    }}
                    className="rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-2 py-0.5 text-[12px] leading-none text-[var(--ink-secondary)] hover:border-[var(--ink-secondary)] hover:text-[var(--ink)] cursor-pointer"
                  >
                    ⋯
                  </button>
                )}
              <button
                type="button"
                aria-label={chatExpanded ? 'Shrink chat height' : 'Expand chat height'}
                title={chatExpanded ? 'Shrink (44vh)' : 'Expand for long logs (78vh)'}
                onClick={() => setChatExpanded((v) => !v)}
                className="shrink-0 rounded-[5px] px-2 py-0.5 text-[13px] text-[var(--muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)] cursor-pointer"
              >
                {chatExpanded ? '⤡' : '⤢'}
              </button>
            <button
              type="button"
              aria-label="Close inspector"
              data-testid="inspector-close-btn"
              onClick={() => {
                setInspectedNodeId(null);
                setSplitDrafts(null);
              }}
              className="shrink-0 rounded-[5px] px-2 py-0.5 text-[15px] text-[var(--muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)] cursor-pointer"
            >
              ×
            </button>
            </div>
          </div>

              {chatIsNarrow && (() => {
                const narrowHealth = resolveChatHealth(inspectedNode, loadedLogs[inspectedNode.id]?.health ?? null);
                return (
                  <details className="max-h-[45vh] shrink-0 overflow-y-auto border-b border-[var(--border)] px-6 pb-2">
                    <summary className="cursor-pointer text-[12px] text-[var(--muted)] hover:text-[var(--ink)]">
                      {`On track ${narrowHealth.onTrackPct}%`}
                    </summary>
                    <ChatHealthBars
                      health={narrowHealth}
                      busy={assistBusy === 'handoff'}
                      onFreshChat={() => void handleSmartHandoff(inspectedNode)}
                    />
                    {renderCheckpoint(inspectedNode)}
                  </details>
                );
              })()}
            <div className="flex min-h-0 flex-1 flex-col">
              <div
                ref={chatScrollRef}
                data-testid="deep-chat-scroll"
                className="min-h-0 flex-1 overflow-y-auto px-6 pt-5 text-[13.5px] leading-relaxed [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
                style={{
                  // The message box floats over the end of the chat: fade out behind it, so no text shows below it
                  maskImage: `linear-gradient(to bottom, black calc(100% - ${dockHeight - 20}px), transparent calc(100% - ${dockHeight - 55}px))`,
                  paddingBottom: dockHeight + 60,
                }}
              >
                <div className="mx-auto w-full max-w-[680px] space-y-3.5">
                {/* Full conversation thread (local or fetched live from /api/rat/chat) */}
                {(() => {
                  const cached = loadedLogs[inspectedNode.id];
                  const messages = chatMessages(inspectedNode, cached?.messages ?? [], keptTurns[inspectedNode.id]);
                  const effectiveDiff = inspectedNode.diff || cached?.latestDiff;

                  if (cached?.loading && messages.length === 0) {
                    return (
                      <p className="text-[12.5px] text-[var(--muted)]">
                        Loading conversation from terminal logs…
                      </p>
                    );
                  }

                  return (
                    <>
                      {messages.length > 0 ? (
                        messages.map((entry) => {
                          if (entry.by === 'rat') {
                            return (
                              <details key={entry.id} data-testid="rat-note" className="py-1 text-center text-[12px] text-[var(--muted)]">
                                <summary className={`list-none ${entry.detail ? 'cursor-pointer hover:text-[var(--ink)]' : 'pointer-events-none'}`}>
                                  {entry.content}
                                </summary>
                                {entry.detail && <p className="mx-auto mt-1 max-w-[520px]">{entry.detail}</p>}
                              </details>
                            );
                          }
                          const rawWords = entry.role === 'user' ? ownWords(entry.content, inspectedNode.repoId) : '';
                          // Separate attached file/image paths from chat prose so user bubbles never dump raw paths
                          const attachedFiles: Array<{ path: string; name: string; ext: string }> = [];
                          const textLines: string[] = [];
                          if (entry.role === 'user') {
                            let readingLeadingPaths = true;
                            for (const line of rawWords.replace(/\r\n/g, '\n').split('\n')) {
                              const trimmed = line.trim();
                              const isAttachmentPath =
                                readingLeadingPaths &&
                                /^\/[^\n]+\.(doc|docx|pdf|xlsx|xls|csv|tsv|txt|md|json|rtf|odt|png|jpe?g|gif|webp|bmp)$/i.test(trimmed);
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
                          }
                          const words = entry.role === 'user' ? textLines.join('\n').trim() : rawWords;
                          const pasteLines = words.replace(/\r\n/g, '\n').trim().split('\n').length;
                          const isLongPaste = pasteLines >= 5;
                          const diffLines =
                            entry.diff && entry.diff.trim() ? entry.diff.split('\n').length : 0;

                          if (entry.role === 'user') {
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
                                          setArtifactViewer({
                                            filePath: af.path,
                                            displayName: af.name,
                                            project: activeRepo.repoId,
                                          })
                                        }
                                        className="inline-flex items-center gap-1.5 rounded-[8px] border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[11px] text-[var(--ink-secondary)] hover:border-[var(--accent)]/60 hover:text-[var(--ink)] cursor-pointer transition-colors"
                                      >
                                        <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                                        <span className="max-w-[200px] truncate">{af.name}</span>
                                        <span className="rounded bg-[var(--bg-subtle)] px-1 py-0.5 font-mono text-[9px] text-[var(--muted)]">
                                          {af.ext}
                                        </span>
                                      </button>
                                    ))}
                                  </div>
                                )}
                                <div className="min-w-0 rounded-[16px] rounded-br-[4px] border border-[var(--border)] bg-[var(--bg-subtle)] px-3.5 py-2 text-[var(--ink)] shadow-sm">
                                  <div className="mb-0.5 flex items-center justify-end gap-2 font-mono text-[9.5px] uppercase tracking-[0.12em] text-[var(--muted)]">
                                    {!inspectedNode.isCollapsedStack && (
                                      <button
                                        type="button"
                                        data-testid={`fork-turn-btn-${entry.id}`}
                                        onClick={() => handleForkFromTurn(inspectedNode, entry)}
                                        title="Fork a new child branch from this turn"
                                        className="font-sans text-[10px] normal-case tracking-normal opacity-0 transition-opacity hover:text-[var(--accent)] group-hover/turn:opacity-100 cursor-pointer"
                                      >
                                        ⑂ Fork
                                      </button>
                                    )}
                                    <span>You</span>
                                  </div>
                                  {!words ? (
                                    <span className="text-[12px] text-[var(--muted)]">Attached {attachedFiles.length} file{attachedFiles.length === 1 ? '' : 's'}</span>
                                  ) : isLongPaste ? (
                                    <details>
                                      <summary className="cursor-pointer text-[12.5px] text-[var(--ink-secondary)] hover:text-[var(--ink)]">
                                        <span className="font-mono text-[11px] text-[var(--muted)]">
                                          Pasted · {pasteLines} lines —{' '}
                                        </span>
                                        {deriveCleanNodeTitle(words, 'Long note')}
                                      </summary>
                                      <pre className="mt-2 max-h-60 overflow-auto whitespace-pre-wrap rounded-[6px] border border-[var(--border)] bg-[var(--bg)] p-2.5 font-mono text-[11.5px] text-[var(--ink-secondary)]">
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

                          const speaker = (entry.agent || inspectedNode.agent || 'agent').toLowerCase();
                          const speakerGlyph = speaker.includes('gemini')
                            ? 'G'
                            : speaker.includes('claude')
                              ? 'C'
                              : speaker.includes('ollama')
                                ? 'L'
                                : 'R';

                          return (
                            <div key={entry.id} className="group/turn mr-auto flex max-w-[88%] items-start gap-2 py-0.5 text-[var(--ink)]">
                              <span
                                className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-[var(--accent)]/40 bg-[var(--accent)]/12 font-mono text-[10px] font-bold text-[var(--accent)]"
                                aria-hidden="true"
                              >
                                {speakerGlyph}
                              </span>
                              <div className="min-w-0 flex-1 rounded-[16px] rounded-tl-[4px] border border-[var(--accent)]/30 bg-[var(--bg)] px-3.5 py-2 shadow-sm space-y-1.5">
                              {/* Quiet inline speaker line (click to expand diff) + hover Fork */}
                              <div className="flex items-center justify-between gap-2">
                                <details className="group min-w-0 flex-1">
                                  <summary className="flex cursor-pointer list-none items-center gap-2 font-mono text-[10px] uppercase tracking-[0.12em] tabular-nums text-[var(--muted)] hover:text-[var(--ink)]">
                                    <span className="font-semibold text-[var(--accent)]">{agentName(entry.agent || inspectedNode.agent)}</span>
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
                                        nodeId={`${inspectedNode.id}-${entry.id}`}
                                        files={[]}
                                        diff={entry.diff}
                                        autoExpandFirst={true}
                                      />
                                    </div>
                                  )}
                                </details>
                                {!inspectedNode.isCollapsedStack && (
                                  <button
                                    type="button"
                                    data-testid={`fork-turn-btn-${entry.id}`}
                                    onClick={() => handleForkFromTurn(inspectedNode, entry)}
                                    title="Fork a new child branch from this turn"
                                    className="shrink-0 text-[10.5px] text-[var(--muted)] opacity-0 transition-opacity hover:text-[var(--accent)] group-hover/turn:opacity-100 cursor-pointer"
                                  >
                                    ⑂ Fork
                                  </button>
                                )}
                              </div>
                              {withoutGraphBlocks(entry.content) && (
                                <MarkdownPreview
                                  content={withoutGraphBlocks(entry.content)}
                                  onOpenFile={(filePath) => setArtifactViewer({ filePath, project: activeRepo.repoId, diffText: entry.diff })}
                                />
                              )}
                              {(diffLines > 0 || entry.checkPassed !== undefined) ? (
                                <TurnActivityTimeline
                                  entry={entry}
                                  files={inspectedNode.files.map((f) => f.path)}
                                  isRunning={
                                    inspectedNode.status === 'running' &&
                                    entry.id === messages[messages.length - 1]?.id
                                  }
                                  onStop={onStopTurn ? () => onStopTurn(inspectedNode.id) : undefined}
                                  onPreviewFile={(filePath, diffText) =>
                                    setArtifactViewer({
                                      filePath,
                                      project: activeRepo.repoId,
                                      diffText: diffText || entry.diff || effectiveDiff,
                                    })
                                  }
                                />
                              ) : null}
                              {(() => {
                                const proposed = entry.content ? parseGraphChatActions(entry.content) : [];
                                if (proposed.length === 0) return null;
                                const open = openGraphActions(proposed, visibleNodes, shelvedIds);
                                return (
                                  <div
                                    data-testid="graph-actions-card"
                                    className="rounded-[9px] border border-[var(--accent)]/40 bg-[var(--bg-subtle)] p-3 text-[12px]"
                                  >
                                    <div className="mb-2 flex items-center justify-between gap-2">
                                      <span className="font-medium text-[var(--ink)]">
                                        {open.length > 0 ? `Proposed graph changes (${open.length})` : 'Graph changes'}
                                      </span>
                                      {open.length > 0 && <button
                                        type="button"
                                        data-testid="apply-graph-actions-btn"
                                        onClick={() => applyGraphChatActions(proposed)}
                                        className="rounded-[6px] bg-[var(--btn-primary)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--btn-primary-ink)] hover:opacity-90 cursor-pointer"
                                      >
                                        Apply to graph
                                      </button>}
                                    </div>
                                    <ul className="space-y-0.5 font-mono text-[11px] text-[var(--ink-secondary)]">
                                      {open.map((act, i) => (
                                        <li key={i}>· {summarizeGraphAction(act, visibleNodes)}</li>
                                      ))}
                                      {open.length === 0 && <li>Nothing left to change: these steps are done or gone.</li>}
                                    </ul>
                                  </div>
                                );
                              })()}
                              </div>
                            </div>
                          );
                        })
                      ) : inspectedNode.rawInput ? (
                        <div className="rounded-[10px] border border-[var(--border)] bg-[var(--bg-subtle)] p-3">
                          <div className="mb-1 font-mono text-[10.5px] uppercase tracking-wide text-[var(--muted)]">
                            Initial input
                          </div>
                          <pre className="whitespace-pre-wrap font-mono text-[12px] text-[var(--ink-secondary)]">
                            {inspectedNode.rawInput}
                          </pre>
                        </div>
                      ) : (
                        <p className="text-[12.5px] text-[var(--muted)]">
                          No messages recorded yet. Type below to start chatting on this node.
                        </p>
                      )}

                      {turnNotes[inspectedNode.id] && (
                        <p role="status" data-testid="turn-note" className="text-[12.5px] text-[var(--danger)]">
                          {messages.at(-1)?.content === turnNotes[inspectedNode.id] ? '' : `${turnNotes[inspectedNode.id].replace(/[.\s]+$/, '')}. `}
                          Your message is back in the box.
                        </p>
                      )}

                      {effectiveDiff && !inspectedNode.logIsCopy && !messages.some((m) => m.diff && m.diff.trim()) && (
                        <div className="pt-2">
                          <ExpandableFileDiffs
                            nodeId={`${inspectedNode.id}-chat-diff`}
                            files={inspectedNode.files}
                            diff={effectiveDiff}
                            autoExpandFirst={true}
                          />
                        </div>
                      )}
                    </>
                  );
                })()}
                </div>
              </div>
            </div>
          </div>

          {/* Unified Cosmic Right Pane (Planet/Star Identity · Artifacts & Files · Vitals · Recursive Lineage) */}
          {canvasSize.width >= 768 && (
            cosmicSplitChat ? (() => {
              const cached = loadedLogs[inspectedNode.id];
              const messages = chatMessages(inspectedNode, cached?.messages ?? [], keptTurns[inspectedNode.id]);
              const effectiveDiff = inspectedNode.diff || cached?.latestDiff;
              const linkedIds = new Set([
                inspectedNode.id,
                ...adjacentNodes.parents.map((n) => n.id),
                ...adjacentNodes.children.map((n) => n.id),
              ]);
              const siblings =
                activeRepo.repoId === '_inbox'
                  ? []
                  : (classifiedByRepo.get(activeRepo.repoId)?.foregroundNodes ?? [])
                      .filter((n) => !linkedIds.has(n.id))
                      .slice(0, 6);
              return (
                <CosmicChatInspectorRail
                  node={inspectedNode}
                  repoId={activeRepo.repoId}
                  repoLabel={activeRepoName}
                  messages={messages}
                  effectiveDiff={effectiveDiff}
                  health={cached?.health ?? null}
                  tokens={cached?.tokens ?? null}
                  made={cached?.made}
                  handoffBusy={assistBusy === 'handoff'}
                  onFreshChat={() => void handleSmartHandoff(inspectedNode)}
                  checkpointSlot={renderCheckpoint(inspectedNode)}
                  parents={adjacentNodes.parents}
                  childrenNodes={adjacentNodes.children}
                  siblings={siblings}
                  onJumpToNode={handleJumpToAdjacentNode}
                  getHoverProps={readOnRest}
                  onOpenFileInMap={
                    activeRepo.repoId !== '_inbox'
                      ? (filePath) => {
                          setInspectedNodeId(null);
                          setSplitDrafts(null);
                          setPickedFilePath(filePath);
                          setGraphView('files');
                          writeLocal(GRAPH_VIEW_KEY, 'files');
                        }
                      : undefined
                  }
                  onPreviewFile={(filePath, diffText) =>
                    setArtifactViewer({
                      filePath,
                      project: activeRepo.repoId,
                      diffText,
                      compareInputs: cached?.made?.some((f) => f.path === filePath)
                        ? extractAttachedDocs(messages, activeRepo.repoId).map((d) => d.path).filter((p) => /\.docx?$/i.test(p))
                        : undefined,
                    })
                  }
                  onAttachToReply={handleAttachPathToReply}
                  onRevealFile={(filePath) => void revealFile(filePath)}
                  onResolveConflict={(sharedFile) => handleResolveSharedFile(sharedFile)}
                  onOpenFilesMap={
                    activeRepo.repoId !== '_inbox' && activeRepo.repoId !== 'Github'
                      ? () => {
                          setInspectedNodeId(null);
                          setSplitDrafts(null);
                          setPickedFilePath(null);
                          setGraphView('files');
                          writeLocal(GRAPH_VIEW_KEY, 'files');
                        }
                      : undefined
                  }
                  onForkSubchat={() => {
                    const lastTurn: RawLogEntry =
                      messages[messages.length - 1] ?? {
                        id: `seed-${inspectedNode.id}`,
                        role: 'assistant',
                        agent: inspectedNode.agent,
                        content: inspectedNode.summary || inspectedNode.title,
                      };
                    handleForkFromTurn(inspectedNode, lastTurn);
                  }}
                  onReadFieldNote={() =>
                    openFieldNote({
                      kind: 'chat',
                      repoId: activeRepo.repoId,
                      chatId: inspectedNode.id,
                      label: inspectedNode.title,
                    })
                  }
                  widthPx={DEEP_CHAT_CARD_W}
                  rightInsetPx={deepChatStage.rightInset}
                />
              );
            })() : (
              <div
                data-testid="chat-right-focus-panel"
                onPointerDown={(e) => e.stopPropagation()}
                style={{
                  top: `${deepChatStage.panelTop}px`,
                  right: `${deepChatStage.rightInset}px`,
                  width: `${DEEP_CHAT_CARD_W}px`,
                  maxHeight: `calc(100vh - ${deepChatStage.panelTop + 20}px)`,
                }}
                className="pointer-events-auto fixed z-40 hidden flex-col md:flex"
              >
                <div className="flex flex-col divide-y divide-[var(--border)]/70 overflow-y-auto rounded-[10px] border border-[var(--border)] bg-[var(--bg)] px-3.5 py-3 text-[12px] shadow-[0_6px_22px_rgba(20,20,19,0.08)]">
                  <section className="pb-3">
                    <div className="mb-1.5 font-mono text-[10px] uppercase tracking-[0.1em] text-[var(--muted)]">
                      Vitals
                    </div>
                    <ChatHealthBars
                      health={resolveChatHealth(inspectedNode, loadedLogs[inspectedNode.id]?.health ?? null)}
                      busy={assistBusy === 'handoff'}
                      onFreshChat={() => void handleSmartHandoff(inspectedNode)}
                    />
                    {renderCheckpoint(inspectedNode)}
                  </section>

                  <section className="pt-3">
                    <div className="mb-1.5 font-mono text-[10px] uppercase tracking-[0.1em] text-[var(--muted)]">
                      Related chats
                    </div>
                    {(() => {
                      const linkedIds = new Set([
                        inspectedNode.id,
                        ...adjacentNodes.parents.map((n) => n.id),
                        ...adjacentNodes.children.map((n) => n.id),
                      ]);
                      const siblings =
                        activeRepo.repoId === '_inbox'
                          ? []
                          : (classifiedByRepo.get(activeRepo.repoId)?.foregroundNodes ?? [])
                              .filter((n) => !linkedIds.has(n.id))
                              .slice(0, 6);
                      if (
                        adjacentNodes.parents.length === 0 &&
                        adjacentNodes.children.length === 0 &&
                        siblings.length === 0
                      ) {
                        return <p className="text-[11.5px] text-[var(--muted)]">No related chats.</p>;
                      }
                      return (
                        <div className="space-y-1">
                          {adjacentNodes.parents.map((p) => (
                            <button
                              key={`side-parent-${p.id}`}
                              type="button"
                              {...readOnRest(p)}
                              onClick={() => handleJumpToAdjacentNode(p)}
                              className="flex w-full items-center gap-1.5 rounded-[6px] px-1.5 py-1 text-left text-[11.5px] text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)] cursor-pointer"
                            >
                              <span className="font-mono text-[10.5px] text-[var(--muted)]">←</span>
                              <span
                                className="h-1.5 w-1.5 shrink-0 rounded-full"
                                style={{ backgroundColor: statusDotColor(p.status) }}
                              />
                              <span className="min-w-0 flex-1 truncate">{p.title}</span>
                            </button>
                          ))}
                          {adjacentNodes.children.map((c) => (
                            <button
                              key={`side-child-${c.id}`}
                              type="button"
                              {...readOnRest(c)}
                              onClick={() => handleJumpToAdjacentNode(c)}
                              className="flex w-full items-center gap-1.5 rounded-[6px] px-1.5 py-1 text-left text-[11.5px] text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)] cursor-pointer"
                            >
                              <span
                                className="h-1.5 w-1.5 shrink-0 rounded-full"
                                style={{ backgroundColor: statusDotColor(c.status) }}
                              />
                              <span className="min-w-0 flex-1 truncate">{c.title}</span>
                              <span className="font-mono text-[10.5px] text-[var(--muted)]">→</span>
                            </button>
                          ))}
                          {siblings.length > 0 && (
                            <div className={adjacentNodes.parents.length + adjacentNodes.children.length > 0 ? 'mt-2 border-t border-[var(--border)]/60 pt-2 space-y-0.5' : 'space-y-0.5'}>
                              {adjacentNodes.parents.length + adjacentNodes.children.length > 0 && (
                                <div className="mb-1 px-1.5 font-mono text-[9.5px] uppercase tracking-[0.08em] text-[var(--muted)]">
                                  Same plate
                                </div>
                              )}
                              {siblings.map((s) => (
                                <button
                                  key={`side-sibling-${s.id}`}
                                  type="button"
                                  {...readOnRest(s)}
                                  onClick={() => handleJumpToAdjacentNode(s)}
                                  className="flex w-full items-center gap-1.5 rounded-[6px] px-1.5 py-1 text-left text-[11.5px] text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)] cursor-pointer"
                                >
                                  <span
                                    className="h-1.5 w-1.5 shrink-0 rounded-full"
                                    style={{ backgroundColor: statusDotColor(s.status) }}
                                  />
                                  <span className="min-w-0 flex-1 truncate">{s.title}</span>
                                  <span className="shrink-0 font-mono text-[10px] text-[var(--muted)]">
                                    {formatShortAge(s.updatedMinutesAgo)}
                                  </span>
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })()}
                  </section>
                </div>
              </div>
            )
          )}

        </aside>
      )}

      {/* Explicit 2-into-1 Branch Merge Confirmation Panel */}
      {!inspectedNode && resolvedPendingMerge && (
        <BranchMergePanel
          nodeA={resolvedPendingMerge.nodeA}
          nodeB={resolvedPendingMerge.nodeB}
          diffA={loadedLogs[resolvedPendingMerge.nodeA.id]?.latestDiff}
          diffB={loadedLogs[resolvedPendingMerge.nodeB.id]?.latestDiff}
          customWidthPx={customChatWidthPx}
          onConfirmMerge={handleConfirmBranchMerge}
          onSwapParents={() =>
            setPendingMergePair((prev) =>
              prev ? { nodeAId: prev.nodeBId, nodeBId: prev.nodeAId } : null
            )
          }
          onOpenNodeChat={(nodeId) => {
            setPendingMergePair(null);
            setSelectedIds([nodeId]);
            setInspectedNodeId(nodeId);
            focusOnNode(nodeId);
          }}
          onCancel={() => setPendingMergePair(null)}
        />
      )}

      {/* Right Preview Drawer for Shared-File Collisions */}
      {!inspectedNode && !resolvedPendingMerge && resolvedCollisionPair && (
        <CollisionResolverPanel
          pair={resolvedCollisionPair}
          diffA={loadedLogs[resolvedCollisionPair.nodeA.id]?.latestDiff}
          diffB={loadedLogs[resolvedCollisionPair.nodeB.id]?.latestDiff}
          customWidthPx={customChatWidthPx}
          onMergeBranches={handleMergeCollisionBranches}
          onQueueBehind={handleQueueCollisionBehind}
          onOpenNodeChat={(nodeId) => {
            setActiveCollision(null);
            setSelectedIds([nodeId]);
            setInspectedNodeId(nodeId);
            focusOnNode(nodeId);
          }}
          onClose={() => setActiveCollision(null)}
        />
      )}

      {!inspectedNode && !resolvedPendingMerge && !resolvedCollisionPair && selectedDomain && (
        <AreaCard
          key={selectedDomain.id}
          domain={selectedDomain}
          graph={activeCapabilityGraph}
          workNodes={
            unifiedLayout?.regionById[selectedDomain.id]?.workNodeIds
              .map((id) => nodeById.get(id))
              .filter((n): n is WorkNode => Boolean(n)) ?? []
          }
          subsystemBrief={
            effectiveProjectMap.subsystems.find((s) => s.id === selectedDomain.id) ?? null
          }
          briefLoadingId={briefLoadingId}
          side={areaCardSide}
          bottomInset={dockHeight}
          onSelectDomain={(nextId) => handleSelectDomain(nextId)}
          onJumpToWorkNode={(nodeId) => {
            setSelectedDomainId(null);
            if (nodeById.has(nodeId)) {
              setSelectedIds([nodeId]);
              setInspectedNodeId(nodeId);
              window.requestAnimationFrame(() => {
                window.requestAnimationFrame(() => {
                  focusOnNode(nodeId, layoutRef.current);
                });
              });
              return;
            }
            const archivedHit = repoAntiClutter.allShelvedItems.find(
              (item) => item.entryId === nodeId || item.key === nodeId
            );
            if (archivedHit) {
              setInspectedNodeId(null);
              setInspectedShelvedKey(archivedHit.key);
              return;
            }
            showToast(`Chat "${nodeId}" is archived outside the active canvas.`);
          }}
          onGenerateBrief={(sub) => void handleGenerateSubsystemBrief(sub)}
          onRefreshGraph={() => {
            void fetchCapabilityGraph(activeRepo.repoId, true);
            void fetchProjectMap(activeRepo.repoId, true);
          }}
          onClose={() => setSelectedDomainId(null)}
        />
      )}

      {!inspectedNode && !resolvedPendingMerge && !resolvedCollisionPair && !selectedDomain && inspectedShelvedItem && (
        <PastChatView
          key={inspectedShelvedItem.key}
          title={inspectedShelvedItem.title}
          about={[
            inspectedShelvedItem.node?.source ? APP_NAMES[inspectedShelvedItem.node.source] : 'RAT',
            formatShortAge(inspectedShelvedItem.updatedMinutesAgo),
            ...(inspectedShelvedItem.workStatus === 'done'
              ? []
              : [inspectedShelvedItem.node?.status === 'running' ? 'at work now' : inspectedShelvedItem.workStatus]),
          ].join(' · ')}
          messages={
            loadedArchiveText[inspectedShelvedItem.key]?.messages?.length
              ? loadedArchiveText[inspectedShelvedItem.key].messages!
              : inspectedShelvedItem.node?.rawLog ?? []
          }
          text={inspectedShelvedItem.content || loadedArchiveText[inspectedShelvedItem.key]?.content || (inspectedShelvedItem.node ? '' : inspectedShelvedItem.summary)}
          empty={loadedArchiveText[inspectedShelvedItem.key]?.loading ? 'Reading the chat…' : 'Nothing was kept of this chat.'}
          agent={inspectedShelvedItem.node?.agent ?? inspectedShelvedItem.source}
          files={inspectedShelvedItem.files}
          style={{
            bottom: dockHeight + 12,
            ...(canvasSize.width >= 768 ? { left: 220 + deepChatStage.chatLeft, width: deepChatStage.chatWidth, right: 'auto' } : {}),
          }}
          onClose={() => setInspectedShelvedKey(null)}
          actions={
            <>
              {/* A chat of another app can be read here, not answered */}
              {!inspectedShelvedItem.node?.source && (
                <button type="button" data-testid="past-chat-restore" onClick={() => handleRestoreShelvedItem(inspectedShelvedItem)} className="font-medium text-[var(--accent)] hover:underline cursor-pointer">
                  Go on with it
                </button>
              )}
              {inspectedShelvedItem.workStatus !== 'done' && (
                <button type="button" data-testid="past-chat-done" onClick={() => handleMarkShelvedDone(inspectedShelvedItem)} className="hover:text-[var(--ink)] cursor-pointer">
                  Mark done
                </button>
              )}
              <button type="button" data-testid="past-chat-bin" onClick={() => handleBinShelvedItem(inspectedShelvedItem)} className="hover:text-[var(--danger)] cursor-pointer">
                Bin
              </button>
            </>
          }
        />
      )}

      <WeaponWheel
        open={loadoutOpen}
        anchor={wheelAnchor}
        selectedAgent={selectedAgent}
        selectedMode={selectedMode}
        selectedEffort={selectedEffort}
        pools={usage}
        onSelectAgent={(agent) => {
          setSelectedAgent(agent);
          setSelectedModel('');
        }}
        onSelectMode={(mode) => setSelectedMode(mode)}
        onSelectEffort={(effort) => setSelectedEffort(effort)}
        onUntangle={handleUntangleGraph}
        onAutoGroup={() => void runSlashRef.current('/autogroup')}
        onSyncQuota={() => onRefreshUsage?.()}
        onFitView={() => fitGraphToViewport(layout.bounds, true)}
        onClose={() => setLoadoutOpen(false)}
        onOpenControls={(tab) => {
          setCliDrawerTab(tab);
          setCliDrawerOpen(true);
        }}
      />

      <ContextMenu menu={contextMenu} onClose={() => setContextMenu(null)} />

      <WorkGraphQuickSwitcher
        open={quickSwitcherOpen}
        entries={quickJumpEntries}
        activeRepoId={activeRepo.repoId}
        onSelect={handleSelectQuickJump}
        onClose={() => setQuickSwitcherOpen(false)}
      />

      <ShortcutsModal open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />

      {artifactViewer ? (
        <ErrorBoundary compact scopeLabel="Artifact Viewer" onReset={() => setArtifactViewer(null)}>
          <ArtifactViewer
            request={artifactViewer}
            liveAvailable={effectiveLive}
            onClose={() => setArtifactViewer(null)}
            onAttachToReply={handleAttachPathToReply}
          />
        </ErrorBoundary>
      ) : null}

      <ErrorBoundary compact scopeLabel="Field Note Reader" onReset={closeFieldNote}>
        <FieldNoteDrawer
          open={fieldNoteOpen}
          target={fieldNoteTarget}
          repoLabel={
            fieldNoteTarget
              ? plateTitles[fieldNoteTarget.repoId] || shownRepoName(fieldNoteTarget.repoId)
              : activeRepoName
          }
          isCurrentRepoActive={!fieldNoteTarget || fieldNoteTarget.repoId === activeRepo.repoId}
          graph={fieldNoteGraph}
          nodes={
            fieldNoteTarget
              ? workspace.repos.find((r) => r.repoId === fieldNoteTarget.repoId)?.nodes ?? activeRepo.nodes
              : activeRepo.nodes
          }
          liveAvailable={effectiveLive}
          cachedExplanations={fieldNoteCache}
          canGoBack={wikiHistory.index > 0}
          canGoForward={wikiHistory.index >= 0 && wikiHistory.index < wikiHistory.stack.length - 1}
          onBack={() => setWikiHistory((prev) => wikiGoBack(prev))}
          onForward={() => setWikiHistory((prev) => wikiGoForward(prev))}
          onNavigate={openFieldNote}
          onClose={closeFieldNote}
          onExplain={handleExplainFieldNote}
          onStartNewChat={(repoId) => {
            closeFieldNote();
            if (repoId !== activeRepo.repoId) handleSelectRepo(repoId);
            setInspectedNodeId(null);
            setSelectedIds([]);
            window.setTimeout(() => promptInputRef.current?.focus(), 40);
          }}
          onOpenFilesMap={(repoId, partId) => {
            closeFieldNote();
            if (repoId !== activeRepo.repoId) handleSelectRepo(repoId);
            setInspectedNodeId(null);
            setSelectedIds([]);
            setPickedFilePath(null);
            setPickedPartId(partId ?? null);
            setGraphView('files');
            writeLocal(GRAPH_VIEW_KEY, 'files');
          }}
          onEnterProject={(repoId) => {
            closeFieldNote();
            handleSelectRepo(repoId);
          }}
          onOpenChat={(chatId, repoId) => {
            closeFieldNote();
            if (repoId !== activeRepo.repoId) handleSelectRepo(repoId);
            setSelectedIds([chatId]);
            setInspectedNodeId(chatId);
          }}
          onPreviewFile={(filePath) => {
            setArtifactViewer({ filePath, project: fieldNoteTarget?.repoId ?? activeRepo.repoId });
          }}
          onFreshChat={(node) => {
            closeFieldNote();
            void handleSmartHandoff(node);
          }}
          handoffBusy={assistBusy === 'handoff'}
          liveHealthForChat={
            fieldNoteTarget?.kind === 'chat' && fieldNoteTarget.chatId
              ? loadedLogs[fieldNoteTarget.chatId]?.health ?? null
              : null
          }
          waitingCount={waitingItems.length}
          firstWaitingTitle={waitingItems[0]?.node.title}
          onJumpToWaiting={
            waitingItems[0]
              ? () => {
                  closeFieldNote();
                  handleJumpToWaitingNode(waitingItems[0].repoId, waitingItems[0].node.id);
                }
              : undefined
          }
        />
      </ErrorBoundary>

      <CliControlDrawer
        open={cliDrawerOpen}
        initialTab={cliDrawerTab}
        activeMode={selectedMode}
        activeEffort={selectedEffort}
        activeLane={selectedAgent}
        activeModel={selectedModel}
        focusedNodeTitle={inspectedNode?.title ?? (selectedNodes.length === 1 ? selectedNodes[0].title : null)}
        logs={cliLogs}
        onClose={() => setCliDrawerOpen(false)}
        onChangeMode={(m) => {
          setSelectedMode(m);
          showToast(m === 'build' ? 'Mode set to /build.' : `/${m} for the next message.`);
        }}
        onChangeEffort={(ef) => {
          setSelectedEffort(ef);
          showToast(`Effort set to ${ef}.`);
        }}
        onChangeLane={(lane) => {
          setSelectedAgent(lane);
          setSelectedModel(''); // the old agent's model means nothing to the new one
          showToast(`Execution lane set to ${lane}.`);
        }}
        onChangeModel={(model) => {
          setSelectedModel(model);
          showToast(model ? `Pinned model ${model}.` : 'Model reset to auto.');
        }}
        onRunSlashCommand={handleRunSlashCommand}
        onLaunchRace={handleLaunchRace}
        onUntangle={handleUntangleGraph}
      />
    </div>
  );
}

export default WorkGraphWorkspace;
