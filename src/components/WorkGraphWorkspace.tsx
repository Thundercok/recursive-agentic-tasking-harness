import { ESCAPE_PRIORITY } from '../engine/escapeStack';
import { useEscapeLayer } from '../hooks/useEscapeLayer';
import {
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  useReducer,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import { MoreHorizontal, PanelLeftOpen, Upload } from 'lucide-react';
import { apiFetch } from '../engine/apiToken';
import { formatRepoDisplayName, UI_LAYER } from '../engine/uiDisplay';
import { RECENT_MINUTES } from '../engine/chatTree';
import { openChatFor } from '../engine/openChat';
import { createWikiHistory, currentWikiTarget, pushWikiTarget, wikiGoBack, wikiGoForward } from '../engine/fieldNotes';
import type { FirstTask } from '../engine/firstTask';
import { patchGraphSnapshot, readGraphSnapshot } from '../engine/graphCache';
import { ROOT as MAP_ROOT, type HexNode } from '../engine/hexMap';
import { resolveGlobalShortcut } from '../engine/keyboardShortcuts';
import { resolveGraphKey } from '../engine/graphKeys';
import {
  deleteConfirmText,
  deleteToast,
  transcriptAlsoTrashKeys,
  transcriptTrashKey,
  unbinToast,
} from '../engine/projectRemoval';
import {
  deskRedoStep,
  deskUndoStep,
  emptyDeskUndo,
  newestDeskStep,
  recordAction,
  recordOverlayChange,
  undoBarrier,
  withoutDeskStep,
  type DeskUndoAction,
  type DeskUndoEntry,
  type DeskUndoHistory,
} from '../engine/deskUndo';
import { buildHarnessDiagnosis, type LineData, type LineJob, type Step } from '../engine/line';
import { agentLine } from '../engine/agentLine';
import { applyTheme, readTheme } from '../engine/look';
import { composerButton, composerKey, updateUploads } from '../engine/composer';
import type { DockButton } from '../engine/nextAction';
import {
  buildFallbackProjectMap,
  normalizeProjectMapPayload,
  type ProjectMapPayload,
} from '../engine/projectMap';
import { newChatId, type RepoTurnRequest } from '../engine/repoTurn';
import { outOfTurns, type UsagePool } from '../engine/usage';
import {
  addWorkNodeInOverlay,
  applyArchiveMutationToOverlay,
  buildWorkGraphWorkspace,
  classifyRepoAntiClutter,
  collectBinnedItemsAcrossRepos,
  createEmptyWorkGraphOverlay,
  deriveCleanNodeTitle,
  deriveDistilledSummary,
  getWaitingNodesAcrossRepos,
  isSettledStatus,
  patchWorkNodeInOverlay,
  searchWorkspaceWithDeepArchive,
  splitTaskIntoSubtasks,
  workNodeArchiveKey,
  type ArchiveEntryRecord,
  type ArchiveStateData,
  type ArchiveStateMutation,
  type BoardProjectPayload,
  type LayoutEdge,
  type RepoAntiClutterResult,
  type RepoWorkGraph,
  type SubtaskDraft,
  type WorkGraphOverlay,
  type WorkNode,
} from '../engine/workGraph';
import { CLI_EFFORTS, CLI_LANES, type CliEffort, type CliLane, type CliMode } from '../engine/workGraphCli';
import { getAdjacentNodeLinks } from '../engine/workGraphFocus';
import {
  buildConfirmedMergeInOverlay,
  type BranchMergeStrategy,
  type CombinedDiffSummary,
} from '../engine/workGraphMerge';
import {
  buildQuickJumpEntries,
  queueNodeBehindInOverlay,
  resolveCollisionPair,
  type CollisionPair,
  type CollisionRef,
  type QuickJumpEntry,
} from '../engine/workGraphQuickJump';
import { resolveTriageQueue, type WaitingQueueItem } from '../engine/workGraphTriage';
import type { WorkspaceConversation, WorkspaceProject } from '../engine/workspaceStore';
import { useChatLogs } from '../hooks/useChatLogs';
import { useNextAction } from '../hooks/useNextAction';
import { useWorkspaceSlashAndActions } from '../hooks/useWorkspaceSlashAndActions';
import { useWorkspaceTreeNav, type DeskMetaPatch } from '../hooks/useWorkspaceTreeNav';
import { NowPlayingPill } from './NowPlayingPill';
import type { ArtifactViewerRequest } from './ArtifactViewer';
import { CheckpointSplitSlot } from './CheckpointSplitSlot';
import type { CliDrawerTab, CliLogItem, CliLoopCounts } from './CliControlDrawer';
import { goCloser } from './closer';
import type { MentionCandidate } from './ComposerMentionPopover';
import { ContextMenu, type ContextMenuState } from './ContextMenu';
import { CosmicStarfield } from './CosmicDefs';
import type { DeepChatStageLayout } from './DeepChatSheet';
import { ErrorBoundary } from './ErrorBoundary';
import type { PickedSetup } from './ModelPicker';
import {
  WorkspaceLeftRail,
  type WorkspaceBinnedItem,
  type WorkspaceSearchArchiveHit,
} from './WorkspaceLeftRail';
import {
  WorkspacePromptDock,
  type ExternalDraftUpdate,
  type WorkspacePromptDockHandle,
} from './WorkspacePromptDock';
import { isImageCandidate, refusedAttachmentsMessage, sortAttachments } from '../engine/attachCheck';
import { WorkspaceChatList } from './WorkspaceChatList';

const ArtifactViewer = lazy(() =>
  import('./ArtifactViewer').then((m) => ({ default: m.ArtifactViewer }))
);
const BranchMergePanel = lazy(() =>
  import('./BranchMergePanel').then((m) => ({ default: m.BranchMergePanel }))
);
const ChatOrbitView = lazy(() =>
  import('./ChatOrbitView').then((m) => ({ default: m.ChatOrbitView }))
);
const CliControlDrawer = lazy(() =>
  import('./CliControlDrawer').then((m) => ({ default: m.CliControlDrawer }))
);
const CollisionResolverPanel = lazy(() =>
  import('./CollisionResolverPanel').then((m) => ({ default: m.CollisionResolverPanel }))
);
const DeepChatSheet = lazy(() =>
  import('./DeepChatSheet').then((m) => ({ default: m.DeepChatSheet }))
);
const FieldNoteDrawer = lazy(() =>
  import('./FieldNoteDrawer').then((m) => ({ default: m.FieldNoteDrawer }))
);
const HexMap = lazy(() =>
  import('./HexMap').then((m) => ({ default: m.HexMap }))
);
const InboxConstellation = lazy(() =>
  import('./InboxConstellation').then((m) => ({ default: m.InboxConstellation }))
);
const PastChatView = lazy(() =>
  import('./PastChatView').then((m) => ({ default: m.PastChatView }))
);
const ShortcutsModal = lazy(() =>
  import('./ShortcutsModal').then((m) => ({ default: m.ShortcutsModal }))
);
const UniverseView = lazy(() =>
  import('./UniverseView').then((m) => ({ default: m.UniverseView }))
);
const FirstTaskCard = lazy(() =>
  import('./FirstTaskCard').then((m) => ({ default: m.FirstTaskCard }))
);
const OutOfTurnsNotice = lazy(() =>
  import('./OutOfTurnsNotice').then((m) => ({ default: m.OutOfTurnsNotice }))
);
const ProjectPicker = lazy(() =>
  import('./ProjectPicker').then((m) => ({ default: m.ProjectPicker }))
);
const WorkGraphQuickSwitcher = lazy(() =>
  import('./WorkGraphQuickSwitcher').then((m) => ({ default: m.WorkGraphQuickSwitcher }))
);

/** A new step: which chat it becomes, and in which repo. */
export type DispatchWorkStep = Omit<RepoTurnRequest, 'project'> & { repoId: string };

export interface WorkGraphWorkspaceProps {
  lineData: LineData;
  boardPayloads?: readonly BoardProjectPayload[];
  archiveState?: ArchiveStateData;
  archiveEntries?: readonly ArchiveEntryRecord[];
  /** "Load more (N left)" while the archive has pages the Desk has not read; null when it has read them all. */
  archiveLoadMore?: string | null;
  archiveLoadingMore?: boolean;
  onLoadMoreArchive?: () => void;
  /** Answers with what the server did, when it answered: `transcript` says how an Unbin brought a trashed file back. */
  onMutateArchiveState?: (mutation: ArchiveStateMutation) => void | Promise<void | { transcript?: string }>;
  conversations: readonly WorkspaceConversation[];
  projects: readonly WorkspaceProject[];
  usage?: readonly UsagePool[] | null;
  undelivered?: { nodeId: string; text: string } | null;
  turnNotes?: Record<string, string>;
  onStopTurn?: (chatId: string) => void;
  onRefreshUsage?: () => void;
  savedOverlay?: WorkGraphOverlay;
  onChangeOverlay: (overlay: WorkGraphOverlay) => void;
  liveAvailable: boolean;
  stubMode?: boolean;
  reachable: boolean;
  loading: boolean;
  onRefresh: (opts?: { light?: boolean }) => void;
  onDispatchWorkStep: (params: DispatchWorkStep) => string;
  onAnswerWorkStep: (
    node: WorkNode,
    reply: string,
    lane?: Pick<RepoTurnRequest, 'agent' | 'mode' | 'effort' | 'model'>
  ) => string;
  onSendNodeChat?: (
    node: WorkNode,
    message: string,
    lane?: Pick<RepoTurnRequest, 'agent' | 'mode' | 'effort' | 'model'>
  ) => string;
  onOpenSettings: () => void;
}

type MapViewMode = 'list' | 'chats' | 'files';

interface ToastState {
  text: string;
  undoOverlay?: WorkGraphOverlay;
  undoLabel?: string;
  onUndo?: () => void;
}

const GRAPH_VIEW_KEY = 'rat_graph_view_v2';
const SENT_FROM_KEY = 'rat_sent_from';
const SIDEBAR_KEY = 'rat-sidebar-collapsed-v1';
const HIDDEN_REPOS_KEY = 'rat_hidden_repos';
const ACTIVE_REPO_KEY = 'rat_active_repo';
const SELECTED_AGENT_KEY = 'rat_selected_agent';
const SELECTED_EFFORT_KEY = 'rat_selected_effort';
const SELECTED_MODEL_KEY = 'rat_selected_model';
const DEEP_CHAT_CARD_W = 288;
const RIGHT_RAIL_INSET = 16;
const RAIL_W = 220;

function readLocal(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeLocal(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // ignore storage errors
  }
}

function readJsonLocal<T>(key: string, fallback: T): T {
  const raw = readLocal(key);
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function initialMapView(): MapViewMode {
  const saved = readLocal(GRAPH_VIEW_KEY);
  if (saved === 'files' || saved === 'chats' || saved === 'list') return saved;
  return 'list';
}

const EMPTY_LINE_COUNTS = {
  turns: 0,
  limit: 0,
  stopped: 0,
  toRules: 0,
  toCheck: 0,
  red: 0,
  toProve: 0,
  noProof: 0,
  proven: 0,
};

function hasDraggedFiles(e: ReactDragEvent): boolean {
  const types = e.dataTransfer?.types;
  if (!types) return false;
  return Array.from(types).includes('Files');
}

function buildLineVersionSignature(lineData: LineData, repoId: string): string {
  const match = lineData.projects.find((p) => p.project === repoId);
  if (!match) return `${lineData.available ? 'live' : 'off'}:${lineData.projects.length}:${repoId}`;
  const jobsSig = match.jobs.map((j) => `${j.id}:${j.state}:${j.step}:${j.files?.length ?? 0}`).join('|');
  const homeSig = match.home ? `${match.home.id}:${match.home.state}:${match.home.step}` : '';
  return `${match.project}|${match.touched ?? 0}|${match.counts.turns}|${match.counts.toRules}|${match.counts.toCheck}|${match.counts.proven}|${homeSig}|${jobsSig}`;
}

function computeSharedEdges(nodes: readonly WorkNode[]): LayoutEdge[] {
  const byPath = new Map<string, WorkNode[]>();
  for (const node of nodes) {
    if (node.isCollapsedStack || isSettledStatus(node.status)) continue;
    const seen = new Set<string>();
    for (const file of node.files) {
      const key = file.path.replace(/^\.?\//, '').toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const list = byPath.get(key) ?? [];
      list.push(node);
      byPath.set(key, list);
    }
  }
  const out: LayoutEdge[] = [];
  for (const [pathKey, group] of byPath.entries()) {
    if (group.length < 2) continue;
    const [a, b] = group;
    out.push({
      id: `shared:${pathKey}:${a.id}:${b.id}`,
      fromId: a.id,
      toId: b.id,
      kind: 'shared_file',
      label: pathKey.split('/').pop() ?? pathKey,
      path: pathKey,
      x1: 0,
      y1: 0,
      x2: 0,
      y2: 0,
    });
  }
  return out;
}

export const WorkGraphWorkspace = memo(function WorkGraphWorkspace({
  lineData,
  boardPayloads = [],
  archiveState,
  archiveEntries = [],
  archiveLoadMore = null,
  archiveLoadingMore = false,
  onLoadMoreArchive,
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
  stubMode = false,
  reachable,
  onRefresh,
  onDispatchWorkStep,
  onAnswerWorkStep,
  onSendNodeChat,
  onOpenSettings,
}: WorkGraphWorkspaceProps) {
  const sendToNode = onSendNodeChat ?? onAnswerWorkStep;

  // --- Persisted Overlay + Undo stack ---
  const [overlay, setOverlay] = useState<WorkGraphOverlay>(
    () => savedOverlay ?? createEmptyWorkGraphOverlay()
  );
  // The overlay as of the last change, read by commitOverlay and undo outside any state updater
  const overlayRef = useRef(overlay);
  useEffect(() => {
    const next = savedOverlay ?? createEmptyWorkGraphOverlay();
    overlayRef.current = next;
    setOverlay(next);
  }, [savedOverlay]);
  // One stack for every change Cmd+Z can undo: overlay changes, and Bin, Shelve and Delete (deskUndo.ts)
  const undoHistoryRef = useRef<DeskUndoHistory<WorkGraphOverlay>>(emptyDeskUndo());

  // --- UI & Navigation State ---
  const [previewSample, setPreviewSample] = useState(false);
  const [picking, setPicking] = useState(false);
  const [justPicked, setJustPicked] = useState<string[]>([]);
  const [openWhenListed, setOpenWhenListed] = useState<string | null>(null);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => readLocal(SIDEBAR_KEY) === '1');
  const [mobileRailOpen, setMobileRailOpen] = useState(false);
  useEffect(() => {
    const media = window.matchMedia('(min-width: 768px)');
    const close = () => { if (media.matches) setMobileRailOpen(false); };
    media.addEventListener('change', close);
    return () => media.removeEventListener('change', close);
  }, []);
  const closeMobileRail = useCallback(() => {
    setMobileRailOpen(false);
    requestAnimationFrame(() => {
      const button = Array.from(document.querySelectorAll<HTMLElement>('[aria-label="Show sidebar"]')).find((el) => el.getClientRects().length > 0);
      button?.focus({ preventScroll: true });
    });
  }, []);
  useEscapeLayer(mobileRailOpen, ESCAPE_PRIORITY.mobileRail, closeMobileRail);
  const [graphView, setGraphView] = useState<MapViewMode>(initialMapView);
  const [activeRepoId, setActiveRepoId] = useState<string>(() => {
    const saved = readLocal(ACTIVE_REPO_KEY);
    if (saved) return saved;
    const snap = readGraphSnapshot<LineData>();
    return snap?.activeRepoId || snap?.line?.projects?.[0]?.project || lineData.projects[0]?.project || 'rat';
  });
  const [searchQuery, setSearchQuery] = useState('');
  const [showQuietPlates, setShowQuietPlates] = useState(false);
  const [showHiddenRepos, setShowHiddenRepos] = useState(false);
  const [showArchivedChats, setShowArchivedChats] = useState(false);
  const [untanglePreviewOpen, setUntanglePreviewOpen] = useState(false);
  const handleOpenUntanglePreview = useCallback(() => setUntanglePreviewOpen(true), []);
  const untangleDialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (untanglePreviewOpen) untangleDialog.current?.showModal();
    else untangleDialog.current?.close();
  }, [untanglePreviewOpen]);
  const [binnedDrawerOpen, setBinnedDrawerOpen] = useState(false);
  const [hiddenRepos, setHiddenRepos] = useState<string[]>(() =>
    readJsonLocal<string[]>(HIDDEN_REPOS_KEY, [])
  );
  const [pinnedPlates, setPinnedPlates] = useState<string[]>([]);
  const [pinnedChats, setPinnedChats] = useState<string[]>([]);
  const [plateTitles, setPlateTitles] = useState<Record<string, string>>({});
  const [sentFrom, setSentFrom] = useState<Record<string, string>>(() =>
    readJsonLocal<Record<string, string>>(SENT_FROM_KEY, {})
  );

  // --- Selection / Inspection / Modals ---
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [inspectedNodeId, setInspectedNodeId] = useState<string | null>(null);
  const [inspectedShelvedKey, setInspectedShelvedKey] = useState<string | null>(null);
  const [newChatIn, setNewChatIn] = useState<string | null>(null);
  const [checkpointFor, setCheckpointFor] = useState<string | null>(null);
  const [chatExpanded, setChatExpanded] = useState(false);
  const [assistBusy, setAssistBusy] = useState<'handoff' | 'split' | null>(null);
  const [splitDrafts, setSplitDrafts] = useState<SubtaskDraft[] | null>(null);
  const [pickedFilePath, setPickedFilePath] = useState<string | null>(null);
  const [pickedPartId, setPickedPartId] = useState<string | null>(null);
  const [hexFocusNode, setHexFocusNode] = useState<HexNode | null>(null);
  const [hexResetTick, setHexResetTick] = useState(0);
  const [hexReady, setHexReady] = useState(true);
  const [activeCollision, setActiveCollision] = useState<CollisionRef | null>(null);
  const [pendingMergePair, setPendingMergePair] = useState<[string, string] | null>(null);
  const [quickSwitcherOpen, setQuickSwitcherOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [projectHandoff, setProjectHandoff] = useState<WorkNode | null>(null);
  const [handoffDestination, setHandoffDestination] = useState('');
  const handoffDialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = handoffDialog.current;
    if (projectHandoff && dialog && !dialog.open) dialog.showModal();
    if (!projectHandoff && dialog?.open) dialog.close();
  }, [projectHandoff]);
  const [artifactViewer, setArtifactViewer] = useState<ArtifactViewerRequest | null>(null);
  const [reading, setReading] = useState(() => createWikiHistory());
  const [projectMapByRepo, setProjectMapByRepo] = useState<Record<string, ProjectMapPayload>>({});
  const [loadedArchiveText, setLoadedArchiveText] = useState<
    Record<string, { content: string; loading: boolean }>
  >({});

  // --- Composer / Setup / CLI Drawer (persisted across F5) ---
  const [selectedAgent, setSelectedAgent] = useState<CliLane>(() => {
    const saved = readLocal(SELECTED_AGENT_KEY);
    return saved && (CLI_LANES as readonly string[]).includes(saved) ? (saved as CliLane) : 'auto';
  });
  const [selectedModel, setSelectedModel] = useState(() => readLocal(SELECTED_MODEL_KEY) ?? '');
  const [selectedMode, setSelectedMode] = useState<CliMode>('build');
  const [selectedEffort, setSelectedEffort] = useState<CliEffort>(() => {
    const saved = readLocal(SELECTED_EFFORT_KEY);
    return saved && (CLI_EFFORTS as readonly string[]).includes(saved) ? (saved as CliEffort) : 'medium';
  });
  useEffect(() => {
    writeLocal(ACTIVE_REPO_KEY, activeRepoId);
    patchGraphSnapshot({ activeRepoId });
  }, [activeRepoId]);
  useEffect(() => {
    writeLocal(SELECTED_AGENT_KEY, selectedAgent);
  }, [selectedAgent]);
  useEffect(() => {
    writeLocal(SELECTED_EFFORT_KEY, selectedEffort);
  }, [selectedEffort]);
  useEffect(() => {
    writeLocal(SELECTED_MODEL_KEY, selectedModel);
  }, [selectedModel]);

  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [cliDrawerOpen, setCliDrawerOpen] = useState(false);
  const [mobileOverflowOpen, setMobileOverflowOpen] = useState(false);
  const [cliDrawerTab, setCliDrawerTab] = useState<CliDrawerTab>('session');
  const [cliLogs, setCliLogs] = useState<CliLogItem[]>([]);
  const [uploads, dispatchUpload] = useReducer(updateUploads, new Map());
  const [externalDraft, setExternalDraft] = useState<ExternalDraftUpdate | null>(null);
  const [dockUndelivered, setDockUndelivered] = useState<{
    key: string;
    text: string;
    token: number;
  } | null>(null);
  const [dockHeight, setDockHeight] = useState(148);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [confirmingKey, setConfirmingKey] = useState<string | null>(null);
  const [canvasSize, setCanvasSize] = useState({ width: 1200, height: 760 });
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);

  const dragCounterRef = useRef(0);
  const draftTokenRef = useRef(0);
  const toastTimerRef = useRef<number | null>(null);
  const workspaceContainerRef = useRef<HTMLDivElement | null>(null);
  const canvasHostRef = useRef<HTMLDivElement | null>(null);
  const dockRef = useRef<HTMLDivElement | null>(null);
  const dockHandleRef = useRef<WorkspacePromptDockHandle | null>(null);
  const restTimerRef = useRef<number | undefined>(undefined);
  const lastUndeliveredRef = useRef<typeof undelivered>(null);

  // --- Toast & Overlay helpers ---
  const showToast = useCallback(
    (
      text: string,
      opts?: { undoOverlay?: WorkGraphOverlay; undoLabel?: string; onUndo?: () => void }
    ) => {
      setToast({ text, undoOverlay: opts?.undoOverlay, undoLabel: opts?.undoLabel, onUndo: opts?.onUndo });
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = window.setTimeout(
        () => setToast(null),
        opts?.onUndo || opts?.undoOverlay ? 5200 : 2800
      );
    },
    []
  );

  const applyOverlay = useCallback(
    (next: WorkGraphOverlay) => {
      overlayRef.current = next;
      setOverlay(next);
      onChangeOverlay(next);
    },
    [onChangeOverlay]
  );

  // No setOverlay(updater): StrictMode runs an updater twice, which pushed every undo entry, save and toast twice
  const commitOverlay = useCallback(
    (updater: (prev: WorkGraphOverlay) => WorkGraphOverlay, toastText?: string, undoable = false) => {
      const prev = overlayRef.current;
      const next = updater(prev);
      if (next === prev) return;
      // A change that cannot be undone is a barrier: Cmd+Z never reaches past it to undo an older change
      undoHistoryRef.current = undoable
        ? recordOverlayChange(undoHistoryRef.current, prev)
        : undoBarrier(undoHistoryRef.current);
      applyOverlay(next);
      if (toastText) showToast(toastText, undoable ? { undoOverlay: prev } : undefined);
    },
    [applyOverlay, showToast]
  );

  /** Cmd/Ctrl+Z, /rewind and the toast's Undo. False when there was nothing to undo. */
  const undoLastChange = useCallback(
    (toastText = 'Undid last change.') => {
      const step = deskUndoStep(undoHistoryRef.current, overlayRef.current);
      if (!step) return false;
      undoHistoryRef.current = step.history;
      if (step.effect.kind === 'overlay') {
        applyOverlay(step.effect.overlay);
        showToast(toastText);
      } else {
        showToast(step.effect.label || toastText);
        step.effect.run();
      }
      return true;
    },
    [applyOverlay, showToast]
  );

  const redoLastChange = useCallback(() => {
    const step = deskRedoStep(undoHistoryRef.current, overlayRef.current);
    if (!step) return false;
    undoHistoryRef.current = step.history;
    if (step.effect.kind === 'overlay') applyOverlay(step.effect.overlay);
    showToast('Redid change.');
    if (step.effect.kind === 'action') step.effect.run();
    return true;
  }, [applyOverlay, showToast]);

  /** A toast's Undo: the step on the stack when it is still the newest (so Shift+Cmd+Z can redo it), else just it. */
  const undoDeskEntry = useCallback(
    (entry: DeskUndoEntry<WorkGraphOverlay>) => {
      if (newestDeskStep(undoHistoryRef.current) === entry) {
        undoLastChange();
        return;
      }
      if (!undoHistoryRef.current.past.includes(entry)) return; // undone already
      undoHistoryRef.current = withoutDeskStep(undoHistoryRef.current, entry);
      if (entry.kind === 'overlay') {
        applyOverlay(entry.overlay);
        showToast('Undid last change.');
      } else {
        showToast(entry.label);
        entry.undo();
      }
    },
    [applyOverlay, showToast, undoLastChange]
  );

  /** Bin, Shelve and Delete go on the same stack as overlay changes; this records one and gives the toast's Undo. */
  const recordDeskAction = useCallback(
    (action: Omit<DeskUndoAction, 'kind'>) => {
      undoHistoryRef.current = recordAction(undoHistoryRef.current, action);
      const entry = newestDeskStep(undoHistoryRef.current)!;
      return () => undoDeskEntry(entry);
    },
    [undoDeskEntry]
  );

  const markUndoBarrier = useCallback(() => {
    undoHistoryRef.current = undoBarrier(undoHistoryRef.current);
  }, []);

  const appendCliLog = useCallback((command: string, summary: string, output: string, ok = true) => {
    const at = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    setCliLogs((prev) => [
      { id: `cli-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, command, summary, output, ok, at },
      ...prev.slice(0, 39),
    ]);
  }, []);

  const persistDeskMeta = useCallback((patch: DeskMetaPatch) => {
    void apiFetch('/api/rat/chat/meta', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    }).catch(() => {});
  }, []);

  useEffect(() => {
    if (!liveAvailable) return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await apiFetch('/api/rat/chat/meta');
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as DeskMetaPatch;
        if (cancelled) return;
        if (Array.isArray(data.hiddenPlates)) setHiddenRepos(data.hiddenPlates);
        if (Array.isArray(data.pinnedPlates)) setPinnedPlates(data.pinnedPlates);
        if (Array.isArray(data.pinnedChats)) setPinnedChats(data.pinnedChats);
        if (data.titles && typeof data.titles === 'object') setPlateTitles(data.titles);
      } catch {
        // ignore offline meta
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [liveAvailable]);

  useEffect(() => {
    const el = canvasHostRef.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        setCanvasSize({ width: Math.round(r.width), height: Math.round(r.height) });
      }
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Reset full-window drag state on window dragend / blur so overlay never sticks.
  useEffect(() => {
    const resetDrag = () => {
      dragCounterRef.current = 0;
      setIsDraggingFiles(false);
    };
    window.addEventListener('dragend', resetDrag);
    window.addEventListener('blur', resetDrag);
    return () => {
      window.removeEventListener('dragend', resetDrag);
      window.removeEventListener('blur', resetDrag);
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
      if (restTimerRef.current !== undefined) window.clearTimeout(restTimerRef.current);
    };
  }, []);

  // --- Workspace Data Derivation (sample fixture lazy-loaded only when offline/preview) ---
  const effectiveLive = liveAvailable && !previewSample;
  const [sampleBundle, setSampleBundle] = useState<{
    repos: readonly RepoWorkGraph[];
    archive: readonly ArchiveEntryRecord[];
  }>({ repos: [], archive: [] });

  useEffect(() => {
    if (effectiveLive || sampleBundle.repos.length > 0) return;
    let cancelled = false;
    void import('../engine/workGraphSample').then((m) => {
      if (!cancelled) {
        setSampleBundle({
          repos: m.SAMPLE_WORK_GRAPH_REPOS,
          archive: m.SAMPLE_ARCHIVE_ENTRIES,
        });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [effectiveLive, sampleBundle.repos.length]);

  const effectiveArchiveEntries = useMemo(
    () => (effectiveLive ? archiveEntries : sampleBundle.archive),
    [archiveEntries, effectiveLive, sampleBundle.archive]
  );

  const workspace = useMemo(
    () =>
      buildWorkGraphWorkspace({
        sampleRepos: sampleBundle.repos,
        lineData,
        boardPayloads,
        conversations,
        projects,
        liveAvailable: effectiveLive,
        overlay,
      }),
    [boardPayloads, conversations, effectiveLive, lineData, overlay, projects, sampleBundle.repos]
  );

  const hasRealLiveProjects = useMemo(
    () => lineData.available && (justPicked.length > 0 || lineData.projects.some((p) => p.chosen !== false)),
    [justPicked, lineData.available, lineData.projects]
  );

  const unpickedRepoIds = useMemo(() => new Set(
    effectiveLive ? lineData.projects.filter((p) => p.chosen === false && !p.jobs.length && !justPicked.includes(p.project)).map((p) => p.project) : []
  ), [effectiveLive, lineData.projects, justPicked]);

  const foundProjects = useMemo(
    () =>
      lineData.projects.filter(
        (p) =>
          p.chosen === false &&
          !justPicked.includes(p.project) &&
          p.project !== 'Github' &&
          p.project !== '_inbox'
      ),
    [justPicked, lineData.projects]
  );

  useEffect(() => {
    if (!openWhenListed) return;
    if (workspace.repos.some((r) => r.repoId === openWhenListed)) {
      setActiveRepoId(openWhenListed);
      setOpenWhenListed(null);
    }
  }, [openWhenListed, workspace.repos]);

  const activeRepo = useMemo<RepoWorkGraph>(() => {
    const found = workspace.repos.find((r) => r.repoId === activeRepoId);
    if (found) return found;
    if (activeRepoId === 'Github' || activeRepoId === '_inbox') return { repoId: activeRepoId, counts: EMPTY_LINE_COUNTS, nodes: [] };
    return (
      workspace.repos.find((r) => r.repoId !== '_inbox' && r.repoId !== 'Github') ??
      workspace.repos[0] ?? {
        repoId: activeRepoId || 'rat',
        counts: EMPTY_LINE_COUNTS,
        nodes: [],
      }
    );
  }, [activeRepoId, workspace.repos]);

  useEffect(() => {
    if (!workspace.repos.length || openWhenListed || justPicked.includes(activeRepoId)) return;
    if (activeRepoId === 'Github' || activeRepoId === '_inbox') return;
    if (workspace.repos.some((r) => r.repoId === activeRepoId) && (!effectiveLive ||
      lineData.projects.some((p) => p.project === activeRepoId && (p.chosen !== false || p.jobs.length > 0)))) return;
    const first = effectiveLive
      ? lineData.projects.find((p) => p.chosen !== false && p.project !== 'Github' && p.project !== '_inbox')?.project
      : workspace.repos.find((r) => r.repoId !== '_inbox' && r.repoId !== 'Github')?.repoId;
    if (first && first !== activeRepoId) {
      setActiveRepoId(first);
      setSelectedIds([]);
      setInspectedNodeId(null);
      setInspectedShelvedKey(null);
    }
  }, [activeRepoId, effectiveLive, justPicked, lineData.projects, openWhenListed, workspace.repos]);

  const activeRepoName = formatRepoDisplayName(activeRepo.repoId, plateTitles);
  useEffect(() => {
    setHexReady(true);
  }, [activeRepo.repoId]);

  const activeVersionSig = useMemo(
    () => buildLineVersionSignature(lineData, activeRepo.repoId),
    [activeRepo.repoId, lineData]
  );

  // --- Anti-clutter classification across repos ---
  const classifiedByRepo = useMemo(() => {
    const map = new Map<string, RepoAntiClutterResult>();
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

  const repoAntiClutter = useMemo<RepoAntiClutterResult>(
    () =>
      classifiedByRepo.get(activeRepo.repoId) ?? {
        foregroundNodes: [],
        ghostByNodeId: {},
        repoGhostItems: [],
        deepBackgroundItems: [],
        binnedItems: [],
        allShelvedItems: [],
      },
    [activeRepo.repoId, classifiedByRepo]
  );

  const visibleRepoNodes = repoAntiClutter.foregroundNodes;
  const visibleNodesMap = useMemo(() => {
    const map = new Map<string, WorkNode>();
    for (const n of visibleRepoNodes) map.set(n.id, n);
    if (activeRepo.home) map.set(activeRepo.home.id, activeRepo.home);
    return map;
  }, [activeRepo.home, visibleRepoNodes]);

  const shelvedIds = useMemo(
    () => new Set(repoAntiClutter.allShelvedItems.map((it) => it.entryId)),
    [repoAntiClutter.allShelvedItems]
  );

  const allNodesFlat = useMemo(() => {
    const list: WorkNode[] = [];
    for (const repo of workspace.repos) {
      if (repo.home) list.push(repo.home);
      for (const n of repo.nodes) list.push(n);
    }
    return list;
  }, [workspace.repos]);

  const waitingItems = useMemo(
    () => getWaitingNodesAcrossRepos(workspace, archiveState, overlay),
    [archiveState, overlay, workspace]
  );

  const binnedItems = useMemo<WorkspaceBinnedItem[]>(
    () =>
      collectBinnedItemsAcrossRepos({
        workspace,
        archiveEntries: effectiveArchiveEntries,
        archiveState,
        overlay,
      }).map((it) => ({ key: it.key, title: it.title, repoId: it.repoId, source: it.source })),
    [archiveState, effectiveArchiveEntries, overlay, workspace]
  );

  const allShelvedAcrossRepos = useMemo(() => {
    const out = new Map<string, (typeof repoAntiClutter.allShelvedItems)[number]>();
    for (const res of classifiedByRepo.values()) {
      for (const item of res.allShelvedItems) out.set(item.key, item);
    }
    return out;
  }, [classifiedByRepo]);

  // --- Lazy Chat Logs ---
  const {
    logs: loadedLogs,
    kept: keptTurns,
    load: loadChat,
    loadOlder: loadOlderTurns,
    read: readChat,
  } = useChatLogs(effectiveLive, allNodesFlat);

  const readOnRest = useCallback(
    (node: WorkNode) => ({
      onPointerEnter: () => {
        window.clearTimeout(restTimerRef.current);
        restTimerRef.current = window.setTimeout(() => loadChat(node, 60_000), 450);
      },
      onPointerLeave: () => window.clearTimeout(restTimerRef.current),
    }),
    [loadChat]
  );

  // --- Inspected & Selected Nodes ---
  const inspectedNode = useMemo<WorkNode | null>(() => {
    if (!inspectedNodeId) return null;
    if (activeRepo.home?.id === inspectedNodeId) return activeRepo.home;
    const inActive = visibleRepoNodes.find((n) => n.id === inspectedNodeId);
    if (inActive) return inActive;
    for (const repo of workspace.repos) {
      if (repo.home?.id === inspectedNodeId) return repo.home;
      const found = repo.nodes.find((n) => n.id === inspectedNodeId);
      if (found) return found;
    }
    return null;
  }, [activeRepo.home, inspectedNodeId, visibleRepoNodes, workspace.repos]);

  const isHomeOpen = Boolean(inspectedNode && activeRepo.home?.id === inspectedNode.id);

  useEffect(() => {
    if (inspectedNode) loadChat(inspectedNode, 5_000);
  }, [inspectedNode, loadChat]);

  const validSelectedIds = useMemo(
    () => selectedIds.filter((id) => visibleNodesMap.has(id)),
    [selectedIds, visibleNodesMap]
  );

  const selectedNodes = useMemo(
    () => validSelectedIds.map((id) => visibleNodesMap.get(id)).filter((n): n is WorkNode => Boolean(n)),
    [validSelectedIds, visibleNodesMap]
  );

  // The chat the drawer's status, skills and doctor read; the server's own folder is not the user's chat.
  const openChat = useMemo(
    () => openChatFor(inspectedNode ?? (selectedNodes.length === 1 ? selectedNodes[0] : null), activeRepo.repoId),
    [activeRepo.repoId, inspectedNode, selectedNodes]
  );

  const singleSelectedNeedsYou = useMemo(
    () =>
      !inspectedNode && selectedNodes.length === 1 && selectedNodes[0].status === 'needs_you'
        ? selectedNodes[0]
        : null,
    [inspectedNode, selectedNodes]
  );

  const answeredNode = useMemo(
    () => (inspectedNode?.status === 'needs_you' ? inspectedNode : singleSelectedNeedsYou),
    [inspectedNode, singleSelectedNeedsYou]
  );

  const homeChat = activeRepo.home ?? null;
  const toHomeChat =
    homeChat && activeRepoId !== 'Github' && !inspectedNode && selectedNodes.length === 0 && newChatIn !== activeRepo.repoId
      ? homeChat
      : null;

  const mapPartLabel = useMemo(() => {
    if (!hexFocusNode || hexFocusNode.id === MAP_ROOT) return null;
    return hexFocusNode.label || hexFocusNode.id;
  }, [hexFocusNode]);

  const triageQueue = useMemo(
    () => resolveTriageQueue(waitingItems, answeredNode?.id ?? inspectedNodeId, activeRepo.repoId),
    [activeRepo.repoId, answeredNode?.id, inspectedNodeId, waitingItems]
  );

  const adjacentNodes = useMemo(
    () =>
      inspectedNode ? getAdjacentNodeLinks(visibleRepoNodes, inspectedNode.id) : { parents: [], children: [] },
    [inspectedNode, visibleRepoNodes]
  );

  const inspectedSiblings = useMemo(() => {
    if (!inspectedNode || activeRepo.repoId === '_inbox') return [];
    const linked = new Set([
      inspectedNode.id,
      ...adjacentNodes.parents.map((n) => n.id),
      ...adjacentNodes.children.map((n) => n.id),
    ]);
    return visibleRepoNodes.filter((n) => !linked.has(n.id)).slice(0, 6);
  }, [activeRepo.repoId, adjacentNodes.children, adjacentNodes.parents, inspectedNode, visibleRepoNodes]);

  const activeSharedEdges = useMemo(() => computeSharedEdges(visibleRepoNodes), [visibleRepoNodes]);

  const nextActionHook = useNextAction({
    live: effectiveLive,
    repoId: activeRepo.repoId,
    dataVersion: activeVersionSig,
  });
  const nextAction = nextActionHook.action;

  const loopCounts = useMemo<CliLoopCounts>(
    () => ({
      turns: workspace.totalCounts.turns,
      toRules: workspace.totalCounts.toRules,
      toCheck: workspace.totalCounts.toCheck,
      proven: workspace.totalCounts.proven,
      waiting: waitingItems.length,
    }),
    [
      waitingItems.length,
      workspace.totalCounts.proven,
      workspace.totalCounts.toCheck,
      workspace.totalCounts.toRules,
      workspace.totalCounts.turns,
    ]
  );

  const harnessSummary = useMemo(() => {
    const empty: Record<Step, LineJob[]> = { do: [], rules: [], check: [], prove: [], you: [] };
    return buildHarnessDiagnosis(workspace.totalCounts, empty, null);
  }, [workspace.totalCounts]);

  // --- Archive / Shelve / Bin ---
  /** Sends a change of the archive (to the server, or into the overlay offline); the undo stack is not touched. */
  const sendArchive = useCallback(
    (mutation: ArchiveStateMutation): Promise<void | { transcript?: string }> => {
      if (onMutateArchiveState) return Promise.resolve(onMutateArchiveState(mutation));
      applyOverlay(applyArchiveMutationToOverlay(overlayRef.current, mutation));
      return Promise.resolve();
    },
    [applyOverlay, onMutateArchiveState]
  );

  /**
   * Changes the archive. With `undo` (what puts it back, and what the toast then says) the change goes on the undo
   * stack and the returned function is its toast's Undo; without it the change is a barrier for Cmd+Z.
   */
  const mutateArchive = useCallback(
    (mutation: ArchiveStateMutation, undo?: { inverse: ArchiveStateMutation; label: string }) => {
      void sendArchive(mutation);
      if (!undo) {
        markUndoBarrier();
        return undefined;
      }
      return recordDeskAction({
        label: undo.label,
        undo: () => void sendArchive(undo.inverse),
        redo: () => void sendArchive(mutation),
      });
    },
    [markUndoBarrier, recordDeskAction, sendArchive]
  );

  const handleShelveNode = useCallback(
    (node: WorkNode) => {
      // A chat restored from the archive is known by its archive key ("claude:…"), not by a worknode key
      const key = node.archiveKey ?? workNodeArchiveKey(node.repoId, node.id);
      const onUndo = mutateArchive(
        { key, visibility: 'shelved', title: node.title },
        { inverse: { key, visibility: 'active' }, label: `Put "${node.title}" back on the canvas.` }
      );
      if (inspectedNodeId === node.id) setInspectedNodeId(null);
      showToast(`Shelved "${node.title}".`, { onUndo });
    },
    [inspectedNodeId, mutateArchive, showToast]
  );

  const handleMarkNodeDone = useCallback(
    (node: WorkNode) => {
      commitOverlay(
        (prev) => patchWorkNodeInOverlay(prev, node.id, { status: 'done', step: 'prove', needsYouQuestion: null }),
        `Marked "${node.title}" done.`,
        true
      );
    },
    [commitOverlay]
  );

  const handleBinNode = useCallback(
    (node: WorkNode) => {
      const key = node.archiveKey ?? workNodeArchiveKey(node.repoId, node.id);
      const onUndo = mutateArchive(
        { action: 'bin', key },
        { inverse: { action: 'unbin', key }, label: `Unbinned "${node.title}".` }
      );
      if (inspectedNodeId === node.id) setInspectedNodeId(null);
      showToast(`Binned "${node.title}".`, { onUndo });
    },
    [inspectedNodeId, mutateArchive, showToast]
  );

  /** Bin the chat and move its transcript to the Trash; no question, no toast, no undo step (the caller's). */
  const moveNodeToTrash = useCallback(
    async (node: WorkNode): Promise<{ moved: boolean; reason?: string }> => {
      const binKey = node.archiveKey ?? workNodeArchiveKey(node.repoId, node.id);
      void sendArchive({ action: 'bin', key: binKey });
      setInspectedNodeId((cur) => (cur === node.id ? null : cur));
      // The server trashes a transcript by its archive key; a "worknode:" key names none, and it refused every one.
      const key = transcriptTrashKey(node);
      if (!key) return { moved: false, reason: 'no_transcript' };
      try {
        const alsoKeys = transcriptAlsoTrashKeys(node);
        const res = await apiFetch('/api/rat/archive/delete', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          // binKey: Unbin goes by the key the chat was binned under, and brings the transcript back by it
          body: JSON.stringify({
            key,
            confirm: true,
            ...(binKey !== key ? { binKey } : {}),
            ...(alsoKeys.length ? { alsoKeys } : {}),
          }),
        });
        const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
        return res.ok && data.ok !== false ? { moved: true } : { moved: false, reason: data.error || `HTTP ${res.status}` };
      } catch {
        return { moved: false, reason: 'unreachable' };
      }
    },
    [sendArchive]
  );

  /** Unbin a key; a chat Delete moved to the Trash comes back from it, and the toast says whether its transcript did. */
  const unbinWithToast = useCallback(
    (key: string, title: string) => {
      void sendArchive({ action: 'unbin', key }).then((answer) => {
        const transcript = answer ? answer.transcript : undefined;
        showToast(unbinToast(title, transcript));
        if (transcript === 'restored') onRefresh();
      });
    },
    [onRefresh, sendArchive, showToast]
  );

  const hardDeleteNode = useCallback(
    (node: WorkNode) => {
      if (!window.confirm(deleteConfirmText(node))) return;
      const binKey = node.archiveKey ?? workNodeArchiveKey(node.repoId, node.id);
      // Cmd+Z (or the toast's Undo) unbins it, which brings its transcript back from the Trash; once the move is done,
      // so that an Undo pressed at once is not overtaken by it
      let moving: Promise<unknown> = Promise.resolve();
      const trash = () =>
        (moving = moveNodeToTrash(node).then((outcome) => showToast(deleteToast(node, outcome), { onUndo })));
      const onUndo = recordDeskAction({
        label: `Bringing "${node.title}" back from the Trash…`,
        undo: () => void moving.then(() => unbinWithToast(binKey, node.title)),
        redo: () => void trash(),
      });
      void trash();
    },
    [moveNodeToTrash, recordDeskAction, showToast, unbinWithToast]
  );

  const handleRestoreShelvedKey = useCallback(
    (key: string) => {
      mutateArchive({ key, visibility: 'active', workStatus: 'open' });
      setInspectedShelvedKey(null);
      showToast('Restored chat.');
    },
    [mutateArchive, showToast]
  );

  const handleUnbinItem = useCallback(
    (item: WorkspaceBinnedItem) => {
      markUndoBarrier(); // a transcript put back from the Trash cannot be undone here
      unbinWithToast(item.key, item.title);
    },
    [markUndoBarrier, unbinWithToast]
  );

  const inspectedShelvedItem = useMemo(
    () => (inspectedShelvedKey ? allShelvedAcrossRepos.get(inspectedShelvedKey) ?? null : null),
    [allShelvedAcrossRepos, inspectedShelvedKey]
  );

  // A shelved rat chat is read like an open one (its last 40 turns, then "N older turns" a page at a time).
  const shelvedChatId = inspectedShelvedItem?.node ? inspectedShelvedItem.entryId : null;
  const shelvedChatRepo = inspectedShelvedItem?.node ? inspectedShelvedItem.repoId : null;
  useEffect(() => {
    if (!shelvedChatId || shelvedChatRepo === null || !liveAvailable) return;
    void readChat(shelvedChatId, shelvedChatRepo);
  }, [liveAvailable, readChat, shelvedChatId, shelvedChatRepo]);
  const handleLoadOlderShelved = useCallback(() => {
    if (shelvedChatId && shelvedChatRepo !== null) void loadOlderTurns(shelvedChatId, shelvedChatRepo);
  }, [loadOlderTurns, shelvedChatId, shelvedChatRepo]);
  const shelvedChatLog = shelvedChatId ? loadedLogs[shelvedChatId] : undefined;

  useEffect(() => {
    if (!inspectedShelvedItem || inspectedShelvedItem.node) return;
    if (inspectedShelvedItem.content || loadedArchiveText[inspectedShelvedItem.key]) return;
    if (!effectiveLive) return;
    const targetKey = inspectedShelvedItem.key;
    const src = inspectedShelvedItem.source;
    const id = inspectedShelvedItem.entryId;
    setLoadedArchiveText((prev) => ({ ...prev, [targetKey]: { content: '', loading: true } }));
    void (async () => {
      try {
        const res = await apiFetch(
          `/api/rat/archive/read?source=${encodeURIComponent(src)}&id=${encodeURIComponent(id)}&maxChars=8000`
        );
        const data = res.ok ? ((await res.json()) as { available?: boolean; content?: string }) : {};
        setLoadedArchiveText((prev) => ({
          ...prev,
          [targetKey]: { content: data.available ? data.content || '' : '', loading: false },
        }));
      } catch {
        setLoadedArchiveText((prev) => ({ ...prev, [targetKey]: { content: '', loading: false } }));
      }
    })();
  }, [inspectedShelvedItem, effectiveLive, loadedArchiveText]);

  // --- Draft injection & navigation helpers ---
  const pushExternalDraft = useCallback((text: string, append = false) => {
    draftTokenRef.current += 1;
    setExternalDraft({ token: draftTokenRef.current, text, append });
  }, []);

  useEffect(() => {
    if (!undelivered || undelivered === lastUndeliveredRef.current) return;
    lastUndeliveredRef.current = undelivered;
    draftTokenRef.current += 1;
    setDockUndelivered({
      key: undelivered.nodeId || activeRepo.repoId,
      text: undelivered.text,
      token: draftTokenRef.current,
    });
  }, [activeRepo.repoId, undelivered]);

  const replyTarget = inspectedNode ?? singleSelectedNeedsYou ?? toHomeChat;
  const destination = composerKey(activeRepo.repoId, replyTarget?.id, validSelectedIds);
  const draftKey = effectiveLive ? destination : `sample:${destination}`;
  const dockImages = uploads.get(draftKey)?.files ?? [];
  const uploadingImage = Boolean(uploads.get(draftKey)?.pending);
  const clearDockImages = useCallback(() => dispatchUpload({ key: draftKey, type: 'clear' }), [draftKey]);
  const confirmingPush = nextAction?.kind === 'push' && nextAction.key === confirmingKey &&
    nextAction.repo === activeRepo.repoId && !inspectedNode && !validSelectedIds.length ? nextAction : null;

  useEffect(() => {
    setConfirmingKey(null);
  }, [draftKey, nextAction?.key, uploadingImage, picking]);

  const handleSelectRepo = useCallback((repoId: string) => {
    setMobileRailOpen(false);
    setPicking(false);
    setSearchQuery('');
    setReading(createWikiHistory());
    setContextMenu(null);
    setSplitDrafts(null);
    setCheckpointFor(null);
    setConfirmingKey(null);
    setArtifactViewer(null);
    setInspectedNodeId(null);
    setInspectedShelvedKey(null);
    setSelectedIds([]);
    setActiveCollision(null);
    setPendingMergePair(null);
    setNewChatIn(null);
    setPickedFilePath(null);
    setPickedPartId(null);
    setActiveRepoId(repoId);
  }, []);

  const startNewChat = useCallback((repoId: string) => {
    handleSelectRepo(repoId);
    setNewChatIn(repoId);
    requestAnimationFrame(() => dockHandleRef.current?.focus());
  }, [handleSelectRepo]);

  const switchMapView = useCallback(
    (next: MapViewMode) => {
      if (next === graphView) return;
      if (next !== 'list' && graphView !== 'list') {
        void goCloser(canvasHostRef.current, next === 'files' ? 'files' : 'chats');
      }
      setGraphView(next);
      writeLocal(GRAPH_VIEW_KEY, next);
    },
    [graphView]
  );

  const laneSettings = useMemo(
    () => ({
      agent: selectedAgent,
      ...(selectedModel ? { model: selectedModel } : {}),
      mode: selectedMode,
      effort: selectedEffort,
    }),
    [selectedAgent, selectedEffort, selectedMode, selectedModel]
  );

  const handleOpenTriageItem = useCallback((item: WaitingQueueItem) => {
    handleSelectRepo(item.repoId);
    setSelectedIds([item.node.id]);
    setInspectedNodeId(item.node.id);
  }, [handleSelectRepo]);

  const handleOpenSplitForNode = useCallback((node: WorkNode) => {
    setInspectedNodeId(node.id);
    setCheckpointFor(node.id);
    setSplitDrafts(splitTaskIntoSubtasks(node.rawInput || node.summary || node.title));
  }, []);

  const handleOpenBranchMerge = useCallback((firstId: string, secondId: string) => {
    setInspectedNodeId(null);
    setActiveCollision(null);
    setPendingMergePair([firstId, secondId]);
  }, []);

  const handleConfirmBranchMerge = useCallback(
    (payload: {
      summary: CombinedDiffSummary;
      title: string;
      strategy: BranchMergeStrategy;
      note: string;
    }) => {
      const { overlay: nextOverlay, mergedNode } = buildConfirmedMergeInOverlay({
        overlay,
        repoId: activeRepo.repoId,
        summary: payload.summary,
        title: payload.title,
        strategy: payload.strategy,
        note: payload.note,
      });
      commitOverlay(() => nextOverlay, `Merged into "${mergedNode.title}".`, true);
      setPendingMergePair(null);
      setSelectedIds([mergedNode.id]);
      setInspectedNodeId(mergedNode.id);
    },
    [activeRepo.repoId, commitOverlay, overlay]
  );

  const handleLaunchRace = useCallback(
    (laneA: CliLane, laneB: CliLane, prompt: string) => {
      for (const lane of [laneA, laneB]) {
        const newId = newChatId();
        const convId = onDispatchWorkStep({
          repoId: activeRepo.repoId,
          chatId: newId,
          title: `[${lane}] ${deriveCleanNodeTitle(prompt)}`,
          prompt,
          agent: lane === 'auto' ? undefined : lane,
          mode: selectedMode,
          effort: selectedEffort,
        });
        const raceNode: WorkNode = {
          id: newId,
          repoId: activeRepo.repoId,
          parentIds: [],
          title: `[${lane}] ${deriveCleanNodeTitle(prompt)}`,
          summary: deriveDistilledSummary(prompt),
          status: 'running',
          step: 'do',
          agent: lane,
          files: [],
          rawInput: prompt,
          conversationId: convId,
          updatedMinutesAgo: 0,
          createdOrder: activeRepo.nodes.length + 1,
        };
        commitOverlay((prev) => addWorkNodeInOverlay(prev, raceNode), undefined, false);
      }
      setCliDrawerOpen(false);
      showToast(`Started race: ${laneA} vs ${laneB}.`);
    },
    [activeRepo.nodes.length, activeRepo.repoId, commitOverlay, onDispatchWorkStep, selectedEffort, selectedMode, showToast]
  );

  const handleRecordSentFrom = useCallback(
    (newId: string) => {
      if (!hexFocusNode || hexFocusNode.id === MAP_ROOT) return;
      setSentFrom((prev) => {
        const next = { ...prev, [newId]: hexFocusNode.id };
        writeLocal(SENT_FROM_KEY, JSON.stringify(next));
        return next;
      });
    },
    [hexFocusNode]
  );

  // --- Extracted Slash Commands & Node Actions Hook ---
  const {
    copyNodeMarkdown,
    exportNodeMarkdown,
    handleResolveNeedsYou,
    handleSpawnSplitTasks,
    handleAiSplitNode,
    handleForkFromTurn,
    handleSmartHandoff,
    handleUntangleGraph,
    applyGraphChatActions,
    handleRunSlashCommand,
    handleSubmitDraft,
    handlePinNote,
  } = useWorkspaceSlashAndActions({
    workspace,
    activeRepo,
    visibleRepoNodes,
    waitingItems,
    inspectedNode,
    inspectedNodeId,
    selectedNodes,
    singleSelectedNeedsYou,
    toHomeChat,
    mapPartLabel,
    reachable: reachable && effectiveLive,
    selectedAgent,
    setSelectedAgent,
    selectedModel,
    setSelectedModel,
    selectedMode,
    setSelectedMode,
    selectedEffort,
    setSelectedEffort,
    laneSettings,
    dockImages,
    clearDockImages,
    loadedLogs,
    keptTurns,
    assistBusy,
    setAssistBusy,
    undoLastChange,
    commitOverlay,
    setActiveRepoId,
    setInspectedNodeId,
    setSelectedIds,
    setCheckpointFor,
    setSplitDrafts,
    setNewChatIn,
    setModelPickerOpen,
    setCliDrawerTab,
    setCliDrawerOpen,
    setActiveCollision,
    setPendingMergePair,
    onRecordSentFrom: handleRecordSentFrom,
    onDispatchWorkStep,
    onAnswerWorkStep,
    sendToNode,
    handleOpenSplitForNode,
    handleOpenBranchMerge,
    handleShelveNode,
    handleLaunchRace,
    pushExternalDraft,
    appendCliLog,
    showToast,
  });

  // --- Extracted Project Tree Navigation & Menus Hook ---
  const {
    chatTree,
    railTreeRows,
    openRowKey,
    handleOpenTreeItem,
    handleToggleTreeRow,
    handleShowAllTreeRow,
    toggleHideRepo,
    openTreeMenu,
    openChatMoreMenu,
    handleInboxContextMenu,
  } = useWorkspaceTreeNav({
    workspace,
    activeRepoId: activeRepo.repoId,
    inspectedNode,
    inspectedShelvedKey,
    isHomeOpen,
    unpickedRepoIds,
    classifiedByRepo,
    liveAvailable,
    hiddenRepos,
    setHiddenRepos,
    pinnedPlates,
    setPinnedPlates,
    pinnedChats,
    setPinnedChats,
    plateTitles,
    setPlateTitles,
    showHiddenRepos,
    showQuietPlates,
    persistDeskMeta,
    commitOverlay,
    setContextMenu,
    setMobileRailOpen,
    setPicking,
    setReading,
    setInspectedNodeId,
    setInspectedShelvedKey,
    setSelectedIds,
    setActiveRepoId,
    handleSelectRepo,
    startNewChat,
    copyNodeMarkdown,
    exportNodeMarkdown,
    handleMarkNodeDone,
    handleShelveNode,
    handleBinNode,
    hardDeleteNode,
    moveNodeToTrash,
    markUndoBarrier,
    handleRunSlashCommand,
    handleSmartHandoff,
    onSendToProject: (node) => { setHandoffDestination(''); setProjectHandoff(node); },
    showToast,
  });

  // --- Files / Reveal / Attachments ---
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
      pushExternalDraft(`@${filePath} `, true);
      showToast(`Referenced ${filePath.slice(filePath.lastIndexOf('/') + 1)} in composer.`);
    },
    [pushExternalDraft, showToast]
  );

  const handleAttachDockImages = useCallback(
    async (files: File[]) => {
      // A file the Desk can't take (type, size) says so by name, for a drop and for the file picker alike.
      const { accepted, refused } = sortAttachments(files);
      if (refused.length > 0) showToast(refusedAttachmentsMessage(refused));
      if (accepted.length === 0) return;
      dispatchUpload({ type: 'start', key: draftKey });
      try {
        for (const file of accepted) {
          const isImg = isImageCandidate(file);
          const dataUrl = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result || ''));
            reader.onerror = () => reject(new Error('Could not read file.'));
            reader.readAsDataURL(file);
          });
          const res = await apiFetch(isImg ? '/api/rat/images' : '/api/rat/files', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ dataUrl, filename: file.name || (isImg ? 'pasted.png' : 'document') }),
          });
          const data = (await res.json()) as { ok?: boolean; path?: string; name?: string; error?: string };
          if (!res.ok || !data.ok || !data.path) {
            showToast(data.error || 'Could not attach file.');
            continue;
          }
          dispatchUpload({
            type: 'add', key: draftKey,
            file: { path: data.path, name: data.name || file.name || 'file', preview: isImg ? dataUrl : '' },
          });
        }
      } catch {
        showToast('Could not attach file.');
      } finally {
        dispatchUpload({ type: 'finish', key: draftKey });
      }
    },
    [draftKey, showToast]
  );

  const handleRemoveAttachment = useCallback((index: number) => {
    dispatchUpload({ type: 'remove', key: draftKey, index });
  }, [draftKey]);

  // --- Map Chat & Archive Lists ---
  const mapChats = useMemo(() => {
    const activeEntries = visibleRepoNodes.map((node) => ({ node }));
    const recentPast = repoAntiClutter.allShelvedItems
      .filter((it) => it.node && it.updatedMinutesAgo <= RECENT_MINUTES)
      .map((it) => ({ node: it.node!, pastKey: it.key }));
    return [...activeEntries, ...recentPast];
  }, [repoAntiClutter.allShelvedItems, visibleRepoNodes]);

  // The sidebar is a cross-project navigator. Its archive follows the same rule,
  // and only shows records that can actually be opened by the archive viewer.
  const olderArchiveEntries = useMemo(() =>
    [...allShelvedAcrossRepos.values()]
      .filter((item) => !chatTree.pastKeys.has(item.key))
      .sort((a, b) => a.updatedMinutesAgo - b.updatedMinutesAgo),
    [allShelvedAcrossRepos, chatTree.pastKeys]
  );

  // --- Search ---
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

  const deepArchiveSearchHits = useMemo<WorkspaceSearchArchiveHit[]>(
    () =>
      searchResults.deepArchiveHits.map((it) => ({
        key: it.key,
        entryId: it.entryId,
        repoId: it.repoId,
        title: it.title,
        workStatus: it.workStatus,
      })),
    [searchResults.deepArchiveHits]
  );

  // --- View Display Flags ---
  const showPicker = picking || (!hasRealLiveProjects && !previewSample && effectiveLive);
  const chatOpen = Boolean(inspectedNode || inspectedShelvedItem);
  const showUniverse = activeRepoId === 'Github' && !chatOpen && !showPicker;
  const showInboxSky = activeRepoId === '_inbox' && !showPicker;
  const showMap =
    activeRepoId !== 'Github' &&
    activeRepoId !== '_inbox' &&
    !showPicker;
  const chatGraphBackdrop = Boolean(inspectedNode && showMap);
  const starsOnly = Boolean(inspectedNode && !showMap && (!showInboxSky || graphView !== 'chats'));
  const homeIdle =
    !activeRepo.home ||
    Boolean(activeRepo.home.untouched) ||
    !activeRepo.home.summary.trim() ||
    activeRepo.home.summary === 'Working in repository.';
  const showFirstTask =
    showMap && graphView === 'list' && visibleRepoNodes.length === 0 && homeIdle;
  const chatIsNarrow = canvasSize.width < 960;
  const deepChatStage = useMemo<DeepChatStageLayout>(() => {
    const rightInset = RIGHT_RAIL_INSET;
    const avail = Math.max(320, canvasSize.width - DEEP_CHAT_CARD_W - rightInset * 2);
    const chatWidth = Math.min(680, Math.max(320, avail));
    const chatLeft = Math.max(16, Math.round((avail - chatWidth) / 2));
    return { chatLeft, chatWidth, panelTop: 52, rightInset };
  }, [canvasSize.width]);

  const mapRoom = useMemo(
    () => ({ left: 20, top: 64, right: 20, bottom: dockHeight + 36 }),
    [dockHeight]
  );

  // --- Full-Window Drag & Drop File Overlay handlers ---
  const handleWindowDragEnter = useCallback(
    (e: ReactDragEvent<HTMLDivElement>) => {
      if (!hasDraggedFiles(e)) return;
      e.preventDefault();
      if (!dockRef.current || !effectiveLive || !reachable) return;
      dragCounterRef.current += 1;
      setIsDraggingFiles(true);
    },
    [effectiveLive, reachable]
  );

  const handleWindowDragOver = useCallback(
    (e: ReactDragEvent<HTMLDivElement>) => {
      if (!hasDraggedFiles(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = dockRef.current && effectiveLive && reachable ? 'copy' : 'none';
    },
    [effectiveLive, reachable]
  );

  const handleWindowDragLeave = useCallback((e: ReactDragEvent<HTMLDivElement>) => {
    if (!hasDraggedFiles(e)) return;
    dragCounterRef.current = Math.max(0, dragCounterRef.current - 1);
    if (dragCounterRef.current === 0) setIsDraggingFiles(false);
  }, []);

  const handleWindowDrop = useCallback(
    (e: ReactDragEvent<HTMLDivElement>) => {
      dragCounterRef.current = 0;
      setIsDraggingFiles(false);
      const files = Array.from(e.dataTransfer?.files ?? []);
      if (files.length === 0) return;
      e.preventDefault();
      if (!dockRef.current || !effectiveLive || !reachable) {
        showToast('Open a connected project to attach files.');
        return;
      }
      void handleAttachDockImages(files);
    },
    [effectiveLive, handleAttachDockImages, reachable, showToast]
  );

  // --- Dock button & keydown ---
  const actionTarget = nextAction?.chatId ? visibleNodesMap.get(nextAction.chatId) : undefined;
  const stoppableNode = replyTarget;
  const running = stoppableNode?.status === 'running';
  const getDockButtonState = (draft: string): DockButton => selectedAgent === 'codex' && selectedMode !== 'build' && (draft.trim() || dockImages.length) && !draft.startsWith('/')
    ? { label: 'Build mode required', title: 'Codex currently supports Build only. Select Build or another agent for read-only work.', disabled: true, click: 'none' }
    : composerButton({
    draft,
    action: nextAction,
    busy: nextActionHook.busy,
    questionNodeId: answeredNode?.id ?? null,
    targetNodeId: actionTarget?.id ?? null,
    activeRepoId: activeRepo.repoId,
    selectedIds: validSelectedIds,
    confirmingKey: confirmingPush?.key ?? null,
    replying: Boolean(inspectedNode),
    toHome: Boolean(toHomeChat),
    attached: dockImages.length > 0,
    uploading: uploadingImage,
    reachable,
    live: effectiveLive,
    running,
  });

  const handlePressDockButtonWhenEmpty = (keyboard: boolean) => {
    if (!nextAction || (keyboard && !nextActionHook.settled())) return;
    const { click } = getDockButtonState('');
    if (click === 'go' && actionTarget) {
      setSelectedIds([actionTarget.id]);
      if (nextAction.kind === 'answer') setInspectedNodeId(actionTarget.id);
      else showToast(`Selected “${actionTarget.title}”. Review it before continuing.`);
    } else if (click === 'ask') {
      setConfirmingKey(nextAction.key);
      dockHandleRef.current?.focus();
    } else if (click === 'do') {
      setConfirmingKey(null);
      void nextActionHook.run(nextAction).then((res) => {
        if (res.message) showToast(res.message);
      });
    }
  };

  const mentionCandidatesPool = useMemo<MentionCandidate[]>(() => {
    const out: MentionCandidate[] = [];
    const seen = new Set<string>();
    for (const n of visibleRepoNodes) {
      for (const f of n.files) {
        if (seen.has(f.path)) continue;
        seen.add(f.path);
        const name = f.path.split('/').pop() || f.path;
        out.push({
          id: `file:${f.path}`,
          kind: /\.(docx?|pdf|xlsx?|csv)$/i.test(name) ? 'doc' : 'file',
          label: name,
          value: f.path,
          subtitle: f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/')) : undefined,
        });
      }
      out.push({ id: `chat:${n.id}`, kind: 'chat', label: n.title, value: n.id, subtitle: n.status });
    }
    return out;
  }, [visibleRepoNodes]);

  // --- Collisions & Merge panels ---
  const handleOpenCollision = useCallback((ref: CollisionRef) => {
    setInspectedNodeId(null);
    setInspectedShelvedKey(null);
    setPendingMergePair(null);
    setSelectedIds([ref.fromId, ref.toId]);
    setActiveCollision(ref);
  }, []);

  const handleResolveSharedFile = useCallback(
    (sharedFile: string, chatIds?: string[]) => {
      const ids =
        chatIds && chatIds.length >= 2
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

  const resolvedCollisionPair = useMemo<CollisionPair | null>(
    () => (activeCollision ? resolveCollisionPair(activeRepo.nodes, activeCollision) : null),
    [activeCollision, activeRepo.nodes]
  );

  const resolvedPendingMerge = useMemo(() => {
    if (!pendingMergePair) return null;
    const nodeA = activeRepo.nodes.find((n) => n.id === pendingMergePair[0]);
    const nodeB = activeRepo.nodes.find((n) => n.id === pendingMergePair[1]);
    return nodeA && nodeB ? { nodeA, nodeB } : null;
  }, [activeRepo.nodes, pendingMergePair]);

  useEffect(() => {
    const el = dockRef.current;
    if (!el) return;
    const measure = () => {
      const h = el.getBoundingClientRect().height;
      if (h > 40) setDockHeight(Math.round(h));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [resolvedCollisionPair, resolvedPendingMerge, showPicker, showUniverse]);

  // --- Project Map fetch only for Quick Switcher ---
  const effectiveProjectMap = useMemo<ProjectMapPayload>(() => {
    const cached = projectMapByRepo[activeRepo.repoId];
    return cached && cached.available ? cached : buildFallbackProjectMap(activeRepo);
  }, [activeRepo, projectMapByRepo]);

  useEffect(() => {
    if (!liveAvailable || !quickSwitcherOpen) return;
    if (projectMapByRepo[activeRepo.repoId]) return;
    void (async () => {
      try {
        const res = await apiFetch(`/api/rat/project-map?project=${encodeURIComponent(activeRepo.repoId)}`);
        if (!res.ok) return;
        const norm = normalizeProjectMapPayload(await res.json());
        if (norm) setProjectMapByRepo((prev) => ({ ...prev, [activeRepo.repoId]: norm }));
      } catch {
        // fallback stays active
      }
    })();
  }, [activeRepo.repoId, liveAvailable, projectMapByRepo, quickSwitcherOpen]);

  const quickJumpEntries = useMemo(
    () =>
      buildQuickJumpEntries({
        repos: workspace.repos,
        activeRepoId: activeRepo.repoId,
        projectMap: effectiveProjectMap,
        activeSharedEdges,
      }),
    [activeRepo.repoId, activeSharedEdges, effectiveProjectMap, workspace.repos]
  );

  const handleSelectQuickJump = useCallback(
    (entry: QuickJumpEntry) => {
      setQuickSwitcherOpen(false);
      setMobileRailOpen(false);
      if (entry.kind === 'command') {
        if (entry.commandId === 'view_chats') {
          handleSelectRepo(activeRepo.repoId);
          if (activeRepo.repoId === '_inbox' || activeRepo.repoId === 'Github') {
            const first = workspace.repos.find((r) => r.repoId !== '_inbox' && r.repoId !== 'Github');
            if (first) setActiveRepoId(first.repoId);
          }
          switchMapView('chats');
        } else if (entry.commandId === 'view_files') {
          handleSelectRepo(activeRepo.repoId);
          setPickedFilePath(null);
          setPickedPartId(null);
          setHexResetTick((n) => n + 1);
          if (activeRepo.repoId === '_inbox' || activeRepo.repoId === 'Github') {
            const first = workspace.repos.find((r) => r.repoId !== '_inbox' && r.repoId !== 'Github');
            if (first) setActiveRepoId(first.repoId);
          }
          switchMapView('files');
        } else if (entry.commandId === 'view_list') {
          handleSelectRepo(activeRepo.repoId);
          if (activeRepo.repoId === '_inbox' || activeRepo.repoId === 'Github') {
            const first = workspace.repos.find((r) => r.repoId !== '_inbox' && r.repoId !== 'Github');
            if (first) setActiveRepoId(first.repoId);
          }
          switchMapView('list');
        } else if (entry.commandId === 'view_inbox') {
          handleSelectRepo('_inbox');
        } else if (entry.commandId === 'toggle_theme') {
          applyTheme(readTheme(window.localStorage) === 'dark' ? 'light' : 'dark');
        } else if (entry.commandId === 'shortcuts_help') {
          setShortcutsOpen(true);
        }
        return;
      }
      if (entry.kind === 'artifact' && entry.filePath) {
        setArtifactViewer({ filePath: entry.filePath, displayName: entry.title, project: entry.repoId });
        return;
      }
      if (entry.kind === 'repo') {
        handleSelectRepo(entry.repoId);
        return;
      }
      if (entry.kind === 'file' && entry.collision) {
        handleSelectRepo(entry.repoId);
        handleOpenCollision(entry.collision);
        return;
      }
      if (entry.nodeId) {
        handleSelectRepo(entry.repoId);
        setSelectedIds([entry.nodeId]);
        setInspectedNodeId(entry.nodeId);
      }
    },
    [activeRepo.repoId, handleOpenCollision, handleSelectRepo, switchMapView, workspace.repos]
  );

  // --- Global Keyboard Shortcuts ---
  const toggleSidebar = useCallback(() => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      writeLocal(SIDEBAR_KEY, next ? '1' : '0');
      return next;
    });
  }, []);

  const openSidebar = useCallback(() => {
    if (window.innerWidth < 768) setMobileRailOpen(true);
    else setSidebarCollapsed(false);
    if (window.innerWidth >= 768) writeLocal(SIDEBAR_KEY, '0');
  }, []);
  const closeChat = useCallback(() => {
    const id = inspectedNodeId;
    setInspectedNodeId(null);
    setInspectedShelvedKey(null);
    setSelectedIds([]);
    setSplitDrafts(null);
    setCheckpointFor(null);
    setConfirmingKey(null);
    requestAnimationFrame(() => {
      const root = workspaceContainerRef.current;
      const candidates = root?.querySelectorAll<HTMLElement>('[data-testid]');
      const match = Array.from(candidates ?? []).find((el) =>
        (el.dataset.testid === `workspace-list-chat-${id}` || el.dataset.testid === `rail-chat-${id}`) && el.getClientRects().length > 0 && !el.closest('[inert]') && getComputedStyle(el).visibility !== 'hidden');
      (match ?? root?.querySelector<HTMLElement>('[data-testid="canvas-breadcrumb-projects"]'))?.focus({ preventScroll: true });
    });
  }, [inspectedNodeId]);
  const readTarget = currentWikiTarget(reading);
  const stopReading = useCallback(() => setReading(createWikiHistory()), []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // Handled already (the composer's @ or / list took the Esc), or still composing (Vietnamese and other IMEs)
      if (e.defaultPrevented || e.isComposing || untanglePreviewOpen) return;
      const target = e.target as HTMLElement | null;
      const inTextInput =
        Boolean(target) &&
        (target!.tagName === 'INPUT' ||
          target!.tagName === 'TEXTAREA' ||
          target!.tagName === 'SELECT' ||
          target!.isContentEditable);

      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        if (window.innerWidth < 768) setMobileRailOpen((v) => !v);
        else toggleSidebar();
        return;
      }

      // Not while typing: on a Mac ⌥[ and ⌥] type “ and ‘, and on a German layout ⌥5 and ⌥6 type [ and ]
      if (!inTextInput && e.altKey && !e.metaKey && !e.ctrlKey && !e.isComposing && triageQueue.items.length > 0) {
        if ((e.key === ']' || e.code === 'BracketRight') && triageQueue.next) {
          e.preventDefault();
          handleOpenTriageItem(triageQueue.next);
          return;
        }
        if ((e.key === '[' || e.code === 'BracketLeft') && triageQueue.prev) {
          e.preventDefault();
          handleOpenTriageItem(triageQueue.prev);
          return;
        }
      }

      const graphKey = resolveGraphKey(e, {
        inTextInput,
        selected: selectedNodes,
        answering: answeredNode,
        homeId: activeRepo.home?.id ?? null,
      });
      if (graphKey) {
        e.preventDefault();
        if (graphKey.kind === 'undo') undoLastChange();
        else if (graphKey.kind === 'redo') redoLastChange();
        else if (graphKey.kind === 'untangle') handleOpenUntanglePreview();
        else if (graphKey.kind === 'answer') {
          if (answeredNode?.id === graphKey.nodeId) handleResolveNeedsYou(answeredNode, graphKey.prompt);
        } else if (graphKey.kind === 'trash') {
          const node = selectedNodes.find((n) => n.id === graphKey.nodeId);
          if (node) hardDeleteNode(node);
        }
        return;
      }

      const action = resolveGlobalShortcut(
        {
          key: e.key,
          metaKey: e.metaKey,
          ctrlKey: e.ctrlKey,
          shiftKey: e.shiftKey,
          altKey: e.altKey,
          isComposing: e.isComposing,
        },
        { inTextInput }
      );
      if (!action) return;

      if (action === 'quick_jump') {
        e.preventDefault();
        setQuickSwitcherOpen((v) => !v);
      } else if (action === 'view_chats') {
        e.preventDefault();
        closeChat();
        if (activeRepoId === 'Github') {
          const first = workspace.repos.find((r) => r.repoId !== 'Github' && r.repoId !== '_inbox');
          if (first) handleSelectRepo(first.repoId);
        }
        switchMapView('chats');
      } else if (action === 'view_files') {
        e.preventDefault();
        closeChat();
        if (activeRepoId === 'Github' || activeRepoId === '_inbox') {
          const first = workspace.repos.find((r) => r.repoId !== 'Github' && r.repoId !== '_inbox');
          if (first) handleSelectRepo(first.repoId);
        }
        switchMapView('files');
      } else if (action === 'view_list') {
        e.preventDefault();
        closeChat();
        if (activeRepoId === 'Github' || activeRepoId === '_inbox') {
          const first = workspace.repos.find((r) => r.repoId !== 'Github' && r.repoId !== '_inbox');
          if (first) handleSelectRepo(first.repoId);
        }
        switchMapView('list');
      } else if (action === 'view_inbox') {
        e.preventDefault();
        handleSelectRepo('_inbox');
      } else if (action === 'shortcuts_help') {
        e.preventDefault();
        setShortcutsOpen(true);
      } else if (action === 'escape') {
        if (artifactViewer) setArtifactViewer(null);
        else if (mobileOverflowOpen) setMobileOverflowOpen(false);
        else if (mobileRailOpen) setMobileRailOpen(false);
        else if (contextMenu) setContextMenu(null);
        else if (quickSwitcherOpen) setQuickSwitcherOpen(false);
        else if (shortcutsOpen) setShortcutsOpen(false);
        else if (cliDrawerOpen) setCliDrawerOpen(false);
        else if (readTarget) stopReading();
        else if (pendingMergePair) setPendingMergePair(null);
        else if (activeCollision) setActiveCollision(null);
        else if (inspectedShelvedKey || inspectedNodeId) { e.preventDefault(); closeChat(); }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    untanglePreviewOpen,
    mobileRailOpen,
    activeCollision,
    activeRepo.home?.id,
    activeRepoId,
    workspace.repos,
    answeredNode,
    handleResolveNeedsYou,
    handleOpenUntanglePreview,
    hardDeleteNode,
    redoLastChange,
    selectedNodes,
    undoLastChange,
    artifactViewer,
    cliDrawerOpen,
    closeChat,
    contextMenu,
    handleOpenTriageItem,
    handleSelectRepo,
    inspectedNodeId,
    inspectedShelvedKey,
    mobileOverflowOpen,
    pendingMergePair,
    quickSwitcherOpen,
    readTarget,
    shortcutsOpen,
    stopReading,
    switchMapView,
    toggleSidebar,
    triageQueue.items.length,
    triageQueue.next,
    triageQueue.prev,
  ]);

  const pickFirstTask = useCallback(
    (task: FirstTask) => {
      setSelectedMode(task.mode);
      pushExternalDraft(task.prompt, false);
    },
    [pushExternalDraft]
  );

  const handleSwitchDryAgent = useCallback((nextAgent: CliLane) => {
    setSelectedAgent(nextAgent);
    setSelectedModel('');
  }, []);

  const dryState = useMemo(() => outOfTurns(usage, selectedAgent, new Date()), [selectedAgent, usage]);
  const dryNotice = useMemo(
    () =>
      dryState ? (
        <Suspense fallback={null}>
          <OutOfTurnsNotice dry={dryState} onSwitch={handleSwitchDryAgent} />
        </Suspense>
      ) : null,
    [dryState, handleSwitchDryAgent]
  );

  // --- Shared callbacks for Left Rail ---
  const inboxRepo = useMemo(
    () => workspace.repos.find((r) => r.repoId === '_inbox') ?? null,
    [workspace.repos]
  );
  const showInboxRow = Boolean(inboxRepo && (!hiddenRepos.includes('_inbox') || showHiddenRepos));
  const inboxCount = classifiedByRepo.get('_inbox')?.foregroundNodes.length ?? inboxRepo?.nodes.length ?? 0;
  const hiddenProjectsCount = useMemo(
    () => workspace.repos.filter((r) => hiddenRepos.includes(r.repoId)).length,
    [hiddenRepos, workspace.repos]
  );

  const handleOpenControls = useCallback(() => {
    setMobileRailOpen(false);
    setCliDrawerTab('session');
    setCliDrawerOpen(true);
  }, []);
  const handleOpenProjectPicker = useCallback(() => {
    closeChat();
    setPicking(true);
    setMobileRailOpen(false);
  }, [closeChat]);
  const handleSelectActiveSearchHit = useCallback((repoId: string, nodeId: string) => {
    setSearchQuery('');
    handleSelectRepo(repoId);
    setSelectedIds([nodeId]);
    setInspectedNodeId(nodeId);
  }, [handleSelectRepo]);
  const handleSelectArchiveSearchHit = useCallback((repoId: string, key: string) => {
    setSearchQuery('');
    handleSelectRepo(repoId);
    setInspectedShelvedKey(key);
  }, [handleSelectRepo]);
  const handleRestoreSearchHit = useCallback(
    (key: string) => {
      setSearchQuery('');
      handleRestoreShelvedKey(key);
    },
    [handleRestoreShelvedKey]
  );
  const handleExitSamplePreview = useCallback(() => setPreviewSample(false), []);
  const handleOpenQuickSwitcher = useCallback(() => { setMobileRailOpen(false); setQuickSwitcherOpen(true); }, []);
  const handleSelectInbox = useCallback(() => handleSelectRepo('_inbox'), [handleSelectRepo]);
  const handleToggleQuietPlates = useCallback(() => setShowQuietPlates((v) => !v), []);
  const handleToggleHiddenRepos = useCallback(() => setShowHiddenRepos((v) => !v), []);
  const handleToggleArchivedChats = useCallback(() => setShowArchivedChats((v) => !v), []);
  const handleOpenArchivedEntry = useCallback((key: string) => {
    handleSelectRepo(allShelvedAcrossRepos.get(key)?.repoId ?? activeRepo.repoId);
    setInspectedShelvedKey(key);
  }, [allShelvedAcrossRepos, activeRepo.repoId, handleSelectRepo]);
  const handleToggleBinnedDrawer = useCallback(() => setBinnedDrawerOpen((v) => !v), []);
  const handleCloseBinnedDrawer = useCallback(() => setBinnedDrawerOpen(false), []);

  const railSharedProps = useMemo(
    () => ({
      isSample: workspace.source === 'sample',
      hasRealLiveProjects: liveAvailable && hasRealLiveProjects,
      onExitSamplePreview: handleExitSamplePreview,
      onToggleSidebar: toggleSidebar,
      searchQuery,
      onSearchQueryChange: setSearchQuery,
      onOpenQuickSwitcher: handleOpenQuickSwitcher,
      activeSearchHits: searchResults.activeHits,
      deepArchiveSearchHits,
      onSelectActiveSearchHit: handleSelectActiveSearchHit,
      onSelectArchiveSearchHit: handleSelectArchiveSearchHit,
      onRestoreArchiveSearchHit: handleRestoreSearchHit,
      waitingItems,
      inspectedNodeId,
      onOpenTriageItem: handleOpenTriageItem,
      onUntangleGraph: handleOpenUntanglePreview,
      showInboxRow,
      inboxActive: activeRepo.repoId === '_inbox',
      inboxDisplayName: plateTitles['_inbox'] || 'Inbox',
      inboxCount,
      onSelectInbox: handleSelectInbox,
      onInboxContextMenu: handleInboxContextMenu,
      treeRows: railTreeRows,
      openRowKey,
      hiddenRepos,
      onOpenTreeItem: handleOpenTreeItem,
      onToggleTreeRow: handleToggleTreeRow,
      onShowAllTreeRow: handleShowAllTreeRow,
      onNewChatInRepo: effectiveLive ? startNewChat : undefined,
      onOpenTreeMenu: openTreeMenu,
      hoverProps: readOnRest,
      quietProjectsCount: chatTree.quietCount,
      showQuietPlates,
      onToggleQuietPlates: handleToggleQuietPlates,
      hiddenProjectsCount,
      showHiddenRepos,
      onToggleHiddenRepos: handleToggleHiddenRepos,
      liveAvailable,
      onOpenProjectPicker: handleOpenProjectPicker,
      olderArchiveEntries,
      archiveLoadMore: effectiveLive && onLoadMoreArchive ? archiveLoadMore : null,
      archiveLoadingMore,
      onLoadMoreArchive,
      showArchivedChats,
      onToggleArchivedChats: handleToggleArchivedChats,
      onOpenArchivedEntry: handleOpenArchivedEntry,
      usage,
      activePool: selectedAgent,
      onRefreshUsage,
      binnedItems,
      binnedDrawerOpen,
      onToggleBinnedDrawer: handleToggleBinnedDrawer,
      onCloseBinnedDrawer: handleCloseBinnedDrawer,
      onUnbinItem: handleUnbinItem,
      noWorkYet: workspace.totalCounts.turns === 0 && visibleRepoNodes.length === 0,
      totalTurns: workspace.totalCounts.turns,
      onOpenControls: handleOpenControls,
      onOpenSettings: () => { setMobileRailOpen(false); onOpenSettings(); },
    }),
    [
      activeRepo.repoId,
      archiveLoadMore,
      archiveLoadingMore,
      onLoadMoreArchive,
      binnedDrawerOpen,
      binnedItems,
      chatTree.quietCount,
      deepArchiveSearchHits,
      effectiveLive,
      handleCloseBinnedDrawer,
      hasRealLiveProjects,
      handleExitSamplePreview,
      handleInboxContextMenu,
      handleOpenArchivedEntry,
      handleOpenControls,
      handleOpenProjectPicker,
      handleOpenQuickSwitcher,
      handleOpenTreeItem,
      handleOpenTriageItem,
      handleOpenUntanglePreview,
      handleRestoreSearchHit,
      handleSelectActiveSearchHit,
      handleSelectArchiveSearchHit,
      handleSelectInbox,
      handleShowAllTreeRow,
      handleToggleArchivedChats,
      handleToggleBinnedDrawer,
      handleToggleHiddenRepos,
      handleToggleQuietPlates,
      handleToggleTreeRow,
      handleUnbinItem,
      hiddenProjectsCount,
      hiddenRepos,
      inboxCount,
      inspectedNodeId,
      liveAvailable,
      olderArchiveEntries,
      onOpenSettings,
      onRefreshUsage,
      openRowKey,
      openTreeMenu,
      plateTitles,
      railTreeRows,
      readOnRest,
      searchQuery,
      searchResults.activeHits,
      selectedAgent,
      showArchivedChats,
      showHiddenRepos,
      showInboxRow,
      showQuietPlates,
      startNewChat,
      toggleSidebar,
      usage,
      visibleRepoNodes.length,
      waitingItems,
      workspace.source,
      workspace.totalCounts.turns,
    ]
  );

  // --- Stable Dock / Sheet / Orbit Callbacks (preserve React.memo) ---
  const loadedLogsRef = useRef(loadedLogs);
  loadedLogsRef.current = loadedLogs;
  const stoppableNodeIdRef = useRef<string | null>(null);
  const inspectedNodeRef = useRef(inspectedNode);
  inspectedNodeRef.current = inspectedNode;

  const handleOrbitPreviewFile = useCallback(
    (fp: string, owner: WorkNode) => {
      setArtifactViewer({
        filePath: fp,
        project: activeRepo.repoId,
        diffText: owner.diff || loadedLogsRef.current[owner.id]?.latestDiff,
      });
    },
    [activeRepo.repoId]
  );
  const handleOrbitResolveConflict = useCallback(
    (fp: string) => handleResolveSharedFile(fp),
    [handleResolveSharedFile]
  );
  const handleConsumeUndelivered = useCallback(() => setDockUndelivered(null), []);
  const handleCancelConfirmingPush = useCallback(() => setConfirmingKey(null), []);
  const handleConsumeExternalDraft = useCallback(() => setExternalDraft(null), []);
  const handleOpenAnsweredChat = useCallback((n: WorkNode) => {
    setInspectedShelvedKey(null);
    setInspectedNodeId(n.id);
  }, []);
  const handleReviewAnsweredDiff = useCallback((n: WorkNode) => {
    setInspectedShelvedKey(null);
    setInspectedNodeId(n.id);
    setCheckpointFor(n.id);
  }, []);
  const handleCloseInspectedOrSelection = useCallback(() => {
    if (inspectedNodeRef.current) closeChat();
    else setSelectedIds([]);
  }, [closeChat]);
  const handleNoopClearDomain = useCallback(() => {}, []);
  const handleClearSelection = useCallback(() => setSelectedIds([]), []);
  const handleOpenNodeChat = useCallback((n: WorkNode) => {
    setSelectedIds([n.id]);
    setInspectedNodeId(n.id);
  }, []);
  const handleInspectNode = useCallback((n: WorkNode) => {
    setInspectedNodeId(n.id);
    setCheckpointFor(n.id);
  }, []);
  const handleToggleHomeOrNewChat = useCallback(() => {
    setNewChatIn((prev) => (prev ? null : activeRepo.repoId));
  }, [activeRepo.repoId]);
  const handleStopActiveTurn = useCallback(() => {
    if (stoppableNodeIdRef.current) onStopTurn?.(stoppableNodeIdRef.current);
  }, [onStopTurn]);
  const handleChangeSetup = useCallback((next: PickedSetup) => {
    setSelectedAgent(next.agent);
    setSelectedModel(next.model);
    setSelectedEffort(next.effort);
  }, []);
  const handleOpenLoadout = useCallback(() => {
    setCliDrawerTab('routing');
    setCliDrawerOpen(true);
  }, []);
  const handleToggleModelPicker = useCallback(() => setModelPickerOpen((v) => !v), []);
  const handleCloseModelPicker = useCallback(() => setModelPickerOpen(false), []);
  const handleToggleChatExpanded = useCallback(() => setChatExpanded((v) => !v), []);
  const inspectedChatId = inspectedNode?.id;
  const inspectedChatRepo = inspectedNode?.repoId;
  const handleLoadOlderTurns = useCallback(() => {
    if (inspectedChatId && inspectedChatRepo !== undefined) void loadOlderTurns(inspectedChatId, inspectedChatRepo);
  }, [inspectedChatId, inspectedChatRepo, loadOlderTurns]);

  const handleCloseDeepChat = closeChat;
  const handleFreshDeepChat = useCallback(() => {
    if (inspectedNodeRef.current) void handleSmartHandoff(inspectedNodeRef.current);
  }, [handleSmartHandoff]);
  const handleOpenArtifactTarget = useCallback((target: ArtifactViewerRequest) => {
    setArtifactViewer(target);
  }, []);
  const handleJumpToNode = useCallback((target: WorkNode) => {
    setSelectedIds([target.id]);
    setInspectedNodeId(target.id);
  }, []);
  const handleOpenFileInMap = useCallback(
    (fp: string) => {
      setInspectedNodeId(null);
      setSplitDrafts(null);
      setPickedFilePath(fp);
      switchMapView('files');
    },
    [switchMapView]
  );
  const handleOpenFilesMap = useCallback(() => {
    setInspectedNodeId(null);
    setSplitDrafts(null);
    setPickedFilePath(null);
    switchMapView('files');
  }, [switchMapView]);
  const handleRevealFileCb = useCallback((fp: string) => void revealFile(fp), [revealFile]);
  const handleResolveConflictCb = useCallback((sf: string) => handleResolveSharedFile(sf), [handleResolveSharedFile]);

  // --- Map Callbacks ---
  const handleOpenFilesFromOrbit = useCallback(() => {
    setSelectedIds([]);
    setPickedFilePath(null);
    setPickedPartId(null);
    setHexResetTick((n) => n + 1);
    switchMapView('files');
  }, [switchMapView]);

  const handleOpenTerritoryFromOrbit = useCallback(
    (partId: string) => {
      setSelectedIds([]);
      setPickedFilePath(null);
      setPickedPartId(partId);
      switchMapView('files');
    },
    [switchMapView]
  );

  const handleOpenFileFromOrbit = useCallback(
    (filePath: string, partId?: string | null) => {
      setSelectedIds([]);
      setPickedFilePath(filePath);
      setPickedPartId(partId ?? null);
      switchMapView('files');
    },
    [switchMapView]
  );

  const handleOpenChatFromMap = useCallback((chatId: string, pastKey?: string) => {
    setNewChatIn(null);
    setSplitDrafts(null);
    setCheckpointFor(null);
    if (pastKey) {
      setSelectedIds([]);
      setInspectedNodeId(null);
      setInspectedShelvedKey(pastKey);
      return;
    }
    setInspectedShelvedKey(null);
    setSelectedIds([chatId]);
    setInspectedNodeId(chatId);
  }, []);

  const handleOrbitMenu = useCallback(
    (e: ReactMouseEvent, node: WorkNode, pastKey?: string) => {
      openTreeMenu(e, {
        key: `chat:${node.repoId}:${node.id}`,
        kind: 'chat',
        repoId: node.repoId,
        label: node.title,
        node,
        pastKey,
        inside: [],
      });
    },
    [openTreeMenu]
  );

  const handleOrbitFork = useCallback(
    (target: WorkNode) => {
      handleForkFromTurn(target, {
        id: `fork-seed-${target.id}`,
        role: 'assistant',
        agent: target.agent,
        content: target.summary || target.title,
      });
    },
    [handleForkFromTurn]
  );

  const handleOrbitStop = useMemo(
    () => (onStopTurn ? (target: WorkNode) => onStopTurn(target.id) : undefined),
    [onStopTurn]
  );

  const handleHexReadNode = useCallback(
    (hexNode: HexNode) => {
      if (hexNode.id === MAP_ROOT) {
        setReading((prev) => pushWikiTarget(prev, { kind: 'project', repoId: activeRepo.repoId }));
      } else if (hexNode.kind === 'file') {
        setReading((prev) =>
          pushWikiTarget(prev, {
            kind: 'file',
            repoId: activeRepo.repoId,
            filePath: hexNode.id.replace(/^file:/, ''),
            label: hexNode.label,
          })
        );
      } else {
        setReading((prev) =>
          pushWikiTarget(prev, {
            kind: 'territory',
            repoId: activeRepo.repoId,
            partId: hexNode.id.replace(/^part:/, ''),
            label: hexNode.label,
          })
        );
      }
    },
    [activeRepo.repoId]
  );

  const handleToggleCheckpoint = useCallback(() => {
    if (!inspectedNode) return;
    setCheckpointFor((cur) => (cur === inspectedNode.id ? null : inspectedNode.id));
  }, [inspectedNode]);

  const handleRetryCheckpoint = useCallback(() => {
    void handleRunSlashCommand('/retry');
  }, [handleRunSlashCommand]);

  const handleCloseSplit = useCallback(() => setSplitDrafts(null), []);

  stoppableNodeIdRef.current = running ? stoppableNode.id : null;
  const fullViewportWidth = workspaceContainerRef.current?.clientWidth || canvasSize.width;
  const showPinnedRightRail =
    fullViewportWidth >= 768 && (!chatExpanded ? canvasSize.width >= 960 : fullViewportWidth >= 1460);
  const repoRunningCount = useMemo(
    () => visibleRepoNodes.filter((n) => n.status === 'running').length,
    [visibleRepoNodes]
  );
  const repoNeedsYouCount = useMemo(
    () => visibleRepoNodes.filter((n) => n.status === 'needs_you').length,
    [visibleRepoNodes]
  );
  const dockStyle = useMemo(() => {
    if (!inspectedNode || fullViewportWidth < 768) return undefined;
    const reservedRight = showPinnedRightRail ? DEEP_CHAT_CARD_W + RIGHT_RAIL_INSET * 2 : 0;
    const avail = Math.max(320, canvasSize.width - reservedRight);
    return {
      left: 0,
      width: `${avail}px`,
      right: 'auto',
      paddingInline: '24px',
    };
  }, [fullViewportWidth, canvasSize.width, inspectedNode, showPinnedRightRail]);

  return (
    <div
      ref={workspaceContainerRef}
      onDragEnter={handleWindowDragEnter}
      onDragOver={handleWindowDragOver}
      onDragLeave={handleWindowDragLeave}
      onDrop={handleWindowDrop}
      className="relative flex h-full min-h-0 flex-1 overflow-hidden bg-[var(--bg)] text-[var(--ink)]"
    >
      {/* Full-Window Drag & Drop File Overlay */}
      {isDraggingFiles && !showPicker && (
        <div
          data-testid="full-window-drop-overlay"
          className="pointer-events-none fixed inset-0 z-[90] flex items-center justify-center bg-[var(--bg)]/80 backdrop-blur-xs"
        >
          <div className="flex flex-col items-center gap-2 rounded-[16px] border-2 border-dashed border-[var(--accent)] bg-[var(--bg)] px-10 py-8 text-center shadow-[0_12px_40px_rgba(0,0,0,0.2)]">
            <Upload className="h-8 w-8 text-[var(--accent)]" />
            <p className="text-[15px] font-medium text-[var(--ink)]">Drop files or images to attach</p>
            <p className="text-[12.5px] text-[var(--muted)]">
              Images, PDF, DOCX, CSV, TXT, MD, JSON
            </p>
          </div>
        </div>
      )}

      {/* Desktop Left Rail */}
      {!sidebarCollapsed && <WorkspaceLeftRail {...railSharedProps} />}

      {/* Mobile Slide-Over Rail */}
      {mobileRailOpen && (
        <WorkspaceLeftRail
          {...railSharedProps}
          mobileOpen
          onCloseMobile={closeMobileRail}
        />
      )}

      {/* Main Canvas Area */}
      <div inert={mobileRailOpen} className="relative flex min-w-0 flex-1 flex-col overflow-hidden">
        {(!effectiveLive || stubMode) && (
          <div
            role="status"
            data-testid="desk-preview-banner"
            className="shrink-0 border-b border-[var(--border)] bg-[var(--bg-subtle)] px-4 py-2 text-[12.5px] text-[var(--ink-secondary)]"
          >
            {!effectiveLive
              ? 'These projects are a sample. Nothing is sent, and RAT does not save a chat.'
              : 'Stubs are on: replies are placeholders, no agent ran, and RAT saves nothing. Turn stubs off in Settings to keep chats.'}
          </div>
        )}
        <div
          ref={canvasHostRef}
          className="relative min-h-0 flex-1 overflow-hidden bg-[var(--bg)]"
          onClick={() => {
            setContextMenu(null);
            setBinnedDrawerOpen(false);
            setMobileOverflowOpen(false);
          }}
        >
          {/* Floating Sidebar Toggle */}
          {(!chatOpen || Boolean(inspectedShelvedItem)) && <button
            type="button"
            aria-label="Show sidebar"
            data-testid="sidebar-expand-btn"
            onClick={openSidebar}
            className={`absolute top-3.5 left-4 z-[45] flex h-8 w-8 items-center justify-center rounded-[7px] border border-[var(--border)] bg-[var(--bg)] text-[var(--ink-secondary)] hover:text-[var(--ink)] cursor-pointer ${
              sidebarCollapsed ? 'flex' : 'md:hidden'
            }`}
          >
            <PanelLeftOpen className="h-4 w-4" />
          </button>}

          {/* Top-Left Project Breadcrumb */}
          {!inspectedNode && !inspectedShelvedItem && !showPicker && (showMap || showInboxSky) && (
            <nav
              aria-label="Project breadcrumb"
              data-testid="canvas-project-breadcrumb"
              onPointerDown={(e) => e.stopPropagation()}
              className={`pointer-events-auto absolute top-3.5 ${UI_LAYER.chrome} flex h-8 max-w-[calc(100%-270px)] items-center gap-1.5 rounded-[7px] border border-[var(--border)] bg-[var(--bg)] px-2.5 text-[12.5px] shadow-[0_1px_2px_rgba(20,20,19,0.05)] md:max-w-[min(360px,calc(100%-330px))] ${
                sidebarCollapsed ? 'left-14' : 'left-14 md:left-4'
              }`}
            >
              <button
                type="button"
                data-testid="canvas-breadcrumb-projects"
                title="All projects (Universe)"
                onClick={() => handleSelectRepo('Github')}
                className="hidden shrink-0 text-[var(--muted)] hover:text-[var(--ink)] hover:underline sm:inline cursor-pointer"
              >
                Projects
              </button>
              <span aria-hidden="true" className="hidden text-[var(--muted)] sm:inline">
                ›
              </span>
              <span className="min-w-0 truncate font-medium text-[var(--ink)]">{activeRepoName}</span>
              {repoRunningCount > 0 && (
                <span
                  title={`${repoRunningCount} running`}
                  className="ml-0.5 hidden sm:inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--accent)]/15 px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-[var(--accent)] tabular-nums"
                >
                  <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-[var(--accent)] animate-pulse" />
                  {repoRunningCount}
                </span>
              )}
              {repoNeedsYouCount > 0 && (
                <span
                  title={`${repoNeedsYouCount} need your answer`}
                  className="hidden sm:inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--warning)]/15 px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-[var(--warning)] tabular-nums"
                >
                  ?{repoNeedsYouCount}
                </span>
              )}
            </nav>
          )}

          {/* UNIVERSE VIEW */}
          {showUniverse && (
            <ErrorBoundary compact scopeLabel="Universe">
              <Suspense fallback={null}>
                <UniverseView
                  root={chatTree.root}
                  room={mapRoom}
                  onEnter={(proj) => handleSelectRepo(proj.repoId)}
                  onOpenChat={(chat) => {
                    handleOpenTreeItem(chat);
                  }}
                  onOpenFiles={(proj) => {
                    setActiveRepoId(proj.repoId);
                    switchMapView('files');
                  }}
                  onMenu={openTreeMenu}
                  menuOpen={contextMenu !== null}
                />
              </Suspense>
            </ErrorBoundary>
          )}

          {/* PROJECT MAP (Lazy-loaded ChatOrbitView & HexMap) */}
          {showMap && (
            <div inert={chatOpen} className={`absolute inset-0 cursor-default ${chatOpen ? (chatGraphBackdrop && graphView === 'chats' ? 'rat-chat-graph-backdrop' : 'invisible') : ''}`}>
              {showFirstTask ? null : graphView === 'list' ? (
                <WorkspaceChatList
                  key={activeRepo.repoId}
                  dockHeight={dockHeight}
                  project={activeRepoName}
                  nodes={visibleRepoNodes}
                  selectedId={validSelectedIds.length === 1 ? validSelectedIds[0] : null}
                  waitingOrderIds={waitingItems.map((item) => item.node.id)}
                  onOpenChat={(id) => handleOpenChatFromMap(id)}
                />
              ) : graphView === 'files' ? (
                <ErrorBoundary compact scopeLabel="Files map">
                  <Suspense fallback={null}>
                    <HexMap
                      project={activeRepo.repoId}
                      version={activeVersionSig}
                      chats={mapChats}
                      sentFrom={sentFrom}
                      pickedChatId={validSelectedIds.length === 1 ? validSelectedIds[0] : null}
                      pickedFilePath={pickedFilePath}
                      pickedPartId={pickedPartId}
                      resetTick={hexResetTick}
                      liveAvailable={effectiveLive}
                      room={mapRoom}
                      onFocus={setHexFocusNode}
                      onPick={setHexFocusNode}
                      onOpenChat={handleOpenChatFromMap}
                      onPreviewFile={(fp) => setArtifactViewer({ filePath: fp, project: activeRepo.repoId })}
                      onReadNode={handleHexReadNode}
                      onResolveConflict={(fp, ids) => handleResolveSharedFile(fp, ids)}
                      onReady={setHexReady}
                    />
                  </Suspense>
                </ErrorBoundary>
              ) : (
                <ErrorBoundary compact scopeLabel="Chats map">
                  <Suspense fallback={null}>
                    <ChatOrbitView
                      key={activeRepo.repoId}
                      project={activeRepo.repoId}
                      version={activeVersionSig}
                      chats={mapChats}
                      pickedChatId={validSelectedIds.length === 1 ? validSelectedIds[0] : null}
                      liveAvailable={effectiveLive}
                      room={mapRoom}
                      onOpenChat={handleOpenChatFromMap}
                      onMenu={handleOrbitMenu}
                      menuOpen={contextMenu !== null}
                      onOpenFiles={handleOpenFilesFromOrbit}
                      onOpenTerritory={handleOpenTerritoryFromOrbit}
                      onOpenFile={handleOpenFileFromOrbit}
                      onPreviewFile={handleOrbitPreviewFile}
                      onForkChat={handleOrbitFork}
                      onStopChat={handleOrbitStop}
                      onResolveConflict={handleOrbitResolveConflict}
                    />
                  </Suspense>
                </ErrorBoundary>
              )}
            </div>
          )}

          {chatGraphBackdrop && graphView !== 'chats' && (
            <div inert className="rat-chat-graph-backdrop absolute inset-0 pointer-events-none">
              <ErrorBoundary compact scopeLabel="Chat graph backdrop">
                <Suspense fallback={null}>
                  <ChatOrbitView
                    key={activeRepo.repoId}
                    project={activeRepo.repoId}
                    version={activeVersionSig}
                    chats={mapChats}
                    pickedChatId={inspectedNode?.id ?? null}
                    liveAvailable={effectiveLive}
                    room={mapRoom}
                    onOpenChat={handleOpenChatFromMap}
                    onMenu={handleOrbitMenu}
                    menuOpen={false}
                    onOpenFiles={handleOpenFilesFromOrbit}
                    onOpenTerritory={handleOpenTerritoryFromOrbit}
                    onOpenFile={handleOpenFileFromOrbit}
                    onPreviewFile={handleOrbitPreviewFile}
                    onForkChat={handleOrbitFork}
                    onStopChat={handleOrbitStop}
                    onResolveConflict={handleOrbitResolveConflict}
                  />
                </Suspense>
              </ErrorBoundary>
            </div>
          )}

          {/* INBOX SKY */}
          {showInboxSky && (
            <div inert={chatOpen} className={`absolute inset-0 cursor-default ${chatOpen ? (graphView === 'chats' ? 'rat-chat-graph-backdrop' : 'invisible') : ''}`}>
              {graphView === 'chats' ? (
                <ErrorBoundary compact scopeLabel="Inbox map">
                  <Suspense fallback={null}>
                    <InboxConstellation
                      chats={mapChats}
                      pickedChatId={validSelectedIds.length === 1 ? validSelectedIds[0] : null}
                      room={mapRoom}
                      onOpenChat={handleOpenChatFromMap}
                      onPreviewArtifact={(fp, _chatId, diffText) =>
                        setArtifactViewer({ filePath: fp, project: activeRepo.repoId, diffText })
                      }
                    />
                  </Suspense>
                </ErrorBoundary>
              ) : (
                <WorkspaceChatList
                  key={activeRepo.repoId}
                  dockHeight={dockHeight}
                  project="Inbox"
                  nodes={visibleRepoNodes}
                  selectedId={validSelectedIds.length === 1 ? validSelectedIds[0] : null}
                  waitingOrderIds={waitingItems.map((item) => item.node.id)}
                  onOpenChat={(id) => handleOpenChatFromMap(id)}
                />
              )}
            </div>
          )}

          {/* Starfield backdrop when a chat is open */}
          {starsOnly && (
            <div
              className="cosmic-canvas pointer-events-none absolute inset-0 z-10"
              data-testid="chat-stars"
              aria-hidden="true"
            >
              <svg width={canvasSize.width} height={canvasSize.height}>
                <CosmicStarfield width={canvasSize.width} height={canvasSize.height} />
              </svg>
            </div>
          )}

          {/* First Task Card */}
          {showFirstTask && !chatOpen && (
            <Suspense fallback={null}>
              <FirstTaskCard
                project={activeRepo.repoId}
                onPick={pickFirstTask}
                earlierChats={repoAntiClutter.allShelvedItems.length}
                onShowEarlier={() => setShowArchivedChats(true)}
              />
            </Suspense>
          )}

          {/* Project Picker */}
          {showPicker && (
            <Suspense fallback={null}>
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
                onCancel={hasRealLiveProjects || previewSample ? () => setPicking(false) : undefined}
                onPreviewSample={() => {
                  setPreviewSample(true);
                  setPicking(false);
                  setActiveRepoId('rat');
                }}
              />
            </Suspense>
          )}

          {/* Top-Right Canvas Bar: what plays · map mode (hidden when a chat is open so controls never float orphaned over chat) */}
          {!inspectedNode && !inspectedShelvedItem && !showPicker && (
            <div
              onPointerDown={(e) => e.stopPropagation()}
              className={`pointer-events-auto absolute top-3.5 right-4 ${UI_LAYER.chrome} flex items-center gap-2`}
            >
              <div className="hidden xl:contents"><NowPlayingPill /></div>
              {(showMap || showInboxSky) && (
                <div
                  role="tablist"
                  aria-label="Workspace view"
                  data-testid="map-mode-switcher"
                  className="flex items-center rounded-[8px] border border-[var(--border)] bg-[var(--bg)] p-0.5 text-[12.5px] shadow-[0_1px_2px_rgba(20,20,19,0.05)]"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={graphView === 'list' || (showInboxSky && graphView === 'files')}
                    data-testid="view-list-btn"
                    onClick={() => switchMapView('list')}
                    className={`rounded-[6px] px-2.5 py-1 whitespace-nowrap transition-colors cursor-pointer ${
                      graphView === 'list' || (showInboxSky && graphView === 'files')
                        ? 'bg-[var(--bg-hover)] font-medium text-[var(--ink)]'
                        : 'text-[var(--muted)] hover:text-[var(--ink)]'
                    }`}
                  >
                    List
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={graphView === 'chats'}
                    data-testid="mode-chats-orbit-btn"
                    onClick={() => switchMapView('chats')}
                    className={`rounded-[6px] px-2.5 py-1 whitespace-nowrap transition-colors cursor-pointer ${
                      graphView === 'chats'
                        ? 'bg-[var(--bg-hover)] font-medium text-[var(--ink)]'
                        : 'text-[var(--muted)] hover:text-[var(--ink)]'
                    }`}
                  >
                    Graph
                  </button>
                  {showMap && <button
                    type="button"
                    role="tab"
                    aria-selected={graphView === 'files'}
                    data-testid="mode-files-hex-btn"
                    disabled={!hexReady && graphView !== 'files'}
                    onClick={() => switchMapView('files')}
                    className={`rounded-[6px] px-2.5 py-1 whitespace-nowrap transition-colors cursor-pointer disabled:opacity-45 ${
                      graphView === 'files'
                        ? 'bg-[var(--bg-hover)] font-medium text-[var(--ink)]'
                        : 'text-[var(--muted)] hover:text-[var(--ink)]'
                    }`}
                  >
                    Files
                  </button>}
                </div>
              )}

              {showMap && (
                <button
                  type="button"
                  data-testid="field-note-open-btn"
                  title={`Read ${activeRepoName} docs & field notes`}
                  onClick={() =>
                    setReading((prev) => pushWikiTarget(prev, { kind: 'project', repoId: activeRepo.repoId }))
                  }
                  className="hidden h-8 items-center rounded-[7px] border border-[var(--border)] bg-[var(--bg)] px-2.5 text-[12.5px] whitespace-nowrap text-[var(--ink-secondary)] hover:text-[var(--ink)] md:inline-flex cursor-pointer"
                >
                  Docs
                </button>
              )}

              <button
                type="button"
                aria-label="Keyboard shortcuts"
                title="Keyboard shortcuts (?)"
                onClick={() => setShortcutsOpen(true)}
                className="hidden h-8 w-8 items-center justify-center rounded-[7px] border border-[var(--border)] bg-[var(--bg)] font-mono text-[12px] text-[var(--muted)] hover:text-[var(--ink)] md:flex cursor-pointer"
              >
                ?
              </button>

              {/* Mobile overflow menu keeps top chrome to a single crisp row on narrow screens */}
              <div className="relative md:hidden">
                <button
                  type="button"
                  aria-label="More workspace actions"
                  aria-expanded={mobileOverflowOpen}
                  data-testid="mobile-canvas-more-btn"
                  onClick={(e) => {
                    e.stopPropagation();
                    setMobileOverflowOpen((v) => !v);
                  }}
                  className="flex h-8 w-8 items-center justify-center rounded-[7px] border border-[var(--border)] bg-[var(--bg)] text-[var(--ink-secondary)] hover:text-[var(--ink)] cursor-pointer"
                >
                  <MoreHorizontal className="h-4 w-4" />
                </button>
                {mobileOverflowOpen && (
                  <div
                    role="menu"
                    aria-label="More workspace actions"
                    className={`absolute top-full right-0 mt-1.5 w-44 rounded-[9px] border border-[var(--border)] bg-[var(--bg)] p-1 text-[12.5px] shadow-[0_8px_24px_rgba(0,0,0,0.3)] ${UI_LAYER.popover}`}
                  >
                    {showMap && (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setMobileOverflowOpen(false);
                          setReading((prev) =>
                            pushWikiTarget(prev, { kind: 'project', repoId: activeRepo.repoId })
                          );
                        }}
                        className="flex w-full items-center rounded-[6px] px-2.5 py-2 text-left text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] cursor-pointer"
                      >
                        Docs &amp; field notes
                      </button>
                    )}
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMobileOverflowOpen(false);
                        handleOpenControls();
                      }}
                      className="flex w-full items-center rounded-[6px] px-2.5 py-2 text-left text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] cursor-pointer"
                    >
                      Controls &amp; stats
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMobileOverflowOpen(false);
                        setShortcutsOpen(true);
                      }}
                      className="flex w-full items-center rounded-[6px] px-2.5 py-2 text-left text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] cursor-pointer"
                    >
                      Keyboard shortcuts
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Toast */}
          {toast && (
            <div
              role="status"
              data-testid="workgraph-toast"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
              className={`pointer-events-auto absolute top-14 right-4 ${UI_LAYER.toast} flex items-center gap-3 rounded-[7px] border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-[12.5px] text-[var(--ink)] shadow-[0_4px_14px_rgba(20,20,19,0.08)]`}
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
                    // The toast's change is still the latest: undo it on the stack, so Shift+Cmd+Z can redo it
                    const newest = newestDeskStep(undoHistoryRef.current);
                    if (newest?.kind === 'overlay' && newest.overlay === target) {
                      undoLastChange();
                      return;
                    }
                    // A newer change came after it: put the overlay back, and nothing older can be undone past this
                    markUndoBarrier();
                    applyOverlay(target);
                    setToast({ text: 'Undid last change.' });
                  }}
                  className="font-medium text-[var(--accent)] hover:underline cursor-pointer"
                >
                  Undo
                </button>
              ) : null}
            </div>
          )}

          {/* Universal Floating Bottom Prompt Dock */}
          {!resolvedCollisionPair && !resolvedPendingMerge && !showPicker && !inspectedShelvedItem && (
            <WorkspacePromptDock
              ref={dockHandleRef}
              draftKey={draftKey}
              externalDraft={externalDraft}
              undelivered={dockUndelivered}
              onConsumeUndelivered={handleConsumeUndelivered}
              dockRef={dockRef}
              sidebarCollapsed={sidebarCollapsed}
              wideReading={chatExpanded}
              positionedStyle={dockStyle}
              isReplyingInDeepChat={Boolean(inspectedNode)}
              activeRepoId={activeRepo.repoId}
              activeRepoName={activeRepoName}
              hereName={activeRepoName}
              homeChat={Boolean(homeChat)}
              toHomeChat={Boolean(toHomeChat)}
              hasVisibleRepoNodes={visibleRepoNodes.length > 0}
              inspectedNode={inspectedNode}
              answeredNode={answeredNode}
              selectedNodes={selectedNodes}
              selectedDomainLabel={null}
              mapPartLabel={mapPartLabel}
              singleSelectedNeedsYou={singleSelectedNeedsYou}
              showFirstTask={showFirstTask}
              hasNextAction={Boolean(nextAction)}
              confirmingPush={confirmingPush}
              onCancelConfirmingPush={handleCancelConfirmingPush}
              triagePosition={Math.max(0, triageQueue.currentIndex) + 1}
              triageTotal={triageQueue.items.length}
              triagePrev={triageQueue.prev}
              triageNext={triageQueue.next}
              onJumpToTriageItem={handleOpenTriageItem}
              onResolveNeedsYou={handleResolveNeedsYou}
              onOpenAnsweredChat={handleOpenAnsweredChat}
              onReviewAnsweredDiff={handleReviewAnsweredDiff}
              onCloseInspectedOrSelection={handleCloseInspectedOrSelection}
              onClearDomain={handleNoopClearDomain}
              onOpenMerge={handleOpenBranchMerge}
              onClearSelection={handleClearSelection}
              onSplitNode={handleOpenSplitForNode}
              onOpenNodeChat={handleOpenNodeChat}
              onInspectNode={handleInspectNode}
              onToggleHomeOrNewChat={handleToggleHomeOrNewChat}
              attachments={dockImages}
              uploadingImage={uploadingImage}
              onAttachFiles={handleAttachDockImages}
              onRemoveAttachment={handleRemoveAttachment}
              dryNotice={dryNotice}
              mentionCandidatesPool={mentionCandidatesPool}
              reachable={reachable && effectiveLive}
              stoppable={Boolean(running && onStopTurn && effectiveLive)}
              onStopTurn={handleStopActiveTurn}
              onSubmitDraft={handleSubmitDraft}
              projectTargets={showUniverse ? workspace.repos.filter((r) => r.repoId !== 'Github' && r.repoId !== '_inbox' && !unpickedRepoIds.has(r.repoId)).map((r) => ({ id: r.repoId, name: formatRepoDisplayName(r.repoId) })) : undefined}
              onChooseProject={(id) => {
                const draft = dockHandleRef.current?.getDraft() ?? '';
                if (dockImages.length || uploadingImage) { showToast('Remove attachments before switching the destination.'); return; }
                startNewChat(id);
                if (draft.trim()) pushExternalDraft('\n\n' + draft, true);
              }}
              onRunSlashCommand={handleRunSlashCommand}
              onPinNote={handlePinNote}
              onPressDockButtonWhenEmpty={handlePressDockButtonWhenEmpty}
              getDockButtonState={getDockButtonState}
              selectedAgent={selectedAgent}
              selectedModel={selectedModel}
              selectedMode={selectedMode}
              selectedEffort={selectedEffort}
              onChangeMode={setSelectedMode}
              onChangeSetup={handleChangeSetup}
              onOpenLoadout={handleOpenLoadout}
              modelPickerOpen={modelPickerOpen}
              onToggleModelPicker={handleToggleModelPicker}
              onCloseModelPicker={handleCloseModelPicker}
              onConsumeExternalDraft={handleConsumeExternalDraft}
            />
          )}
        </div>
      </div>

      {/* Deep Chat Sheet */}
      {inspectedNode && (
        <ErrorBoundary compact scopeLabel="Chat">
        <Suspense fallback={<div className="absolute inset-y-0 right-0 z-30 flex items-center justify-center bg-[var(--bg)] text-[var(--muted)]" style={{left: fullViewportWidth >= 768 && !sidebarCollapsed ? RAIL_W : 0}}>
          <div className="space-y-3 text-center text-sm"><p>Opening chat…</p><button type="button" onClick={closeChat} className="rounded border border-[var(--border)] px-3 py-2">Back to project</button></div>
        </div>}>
          <DeepChatSheet
            key={inspectedNode.id}
            onOpenSidebar={openSidebar}
            inactive={mobileRailOpen}
            node={inspectedNode}
            repoId={activeRepo.repoId}
            repoLabel={activeRepoName}
            cachedLog={loadedLogs[inspectedNode.id]}
            keptTurns={keptTurns[inspectedNode.id]}
            onLoadOlder={handleLoadOlderTurns}
            turnNote={turnNotes[inspectedNode.id]}
            sidebarCollapsed={sidebarCollapsed}
            chatIsNarrow={chatIsNarrow}
            showPinnedRail={showPinnedRightRail}
            viewportWidth={fullViewportWidth}
            stage={deepChatStage}
            railWidthPx={DEEP_CHAT_CARD_W}
            dockHeight={dockHeight}
            chatExpanded={chatExpanded}
            assistBusy={assistBusy === 'handoff'}
            visibleNodes={visibleNodesMap}
            shelvedIds={shelvedIds}
            parents={adjacentNodes.parents}
            childrenNodes={adjacentNodes.children}
            siblings={inspectedSiblings}
            checkpointSlot={
              <CheckpointSplitSlot
                node={inspectedNode}
                latestDiff={loadedLogs[inspectedNode.id]?.latestDiff}
                open={checkpointFor === inspectedNode.id}
                assistBusy={assistBusy}
                splitDrafts={splitDrafts}
                onToggleOpen={handleToggleCheckpoint}
                onRetry={handleRetryCheckpoint}
                onHandoff={handleSmartHandoff}
                onCopyMarkdown={copyNodeMarkdown}
                onExportMarkdown={exportNodeMarkdown}
                onOpenSplit={handleOpenSplitForNode}
                onAiSplit={handleAiSplitNode}
                onChangeSplitDrafts={setSplitDrafts}
                onCloseSplit={handleCloseSplit}
                onSpawnSplitTasks={handleSpawnSplitTasks}
              />
            }
            onOpenMoreMenu={openChatMoreMenu}
            onToggleExpanded={handleToggleChatExpanded}
            onClose={handleCloseDeepChat}
            onFreshChat={handleFreshDeepChat}
            onForkFromTurn={handleForkFromTurn}
            onStopTurn={effectiveLive && reachable ? onStopTurn : undefined}
            onApplyGraphActions={applyGraphChatActions}
            onOpenArtifact={handleOpenArtifactTarget}
            onJumpToNode={handleJumpToNode}
            getHoverProps={readOnRest}
            onOpenFileInMap={activeRepo.repoId !== '_inbox' ? handleOpenFileInMap : undefined}
            onOpenFilesMap={
              activeRepo.repoId !== '_inbox' && activeRepo.repoId !== 'Github' ? handleOpenFilesMap : undefined
            }
            onAttachToReply={handleAttachPathToReply}
            onRevealFile={handleRevealFileCb}
            onResolveConflict={handleResolveConflictCb}
          />
        </Suspense>
        </ErrorBoundary>
      )}

      {/* Collision Resolver Panel */}
      {resolvedCollisionPair && (
        <Suspense fallback={null}>
          <CollisionResolverPanel
            pair={resolvedCollisionPair}
            diffA={loadedLogs[resolvedCollisionPair.nodeA.id]?.latestDiff}
            diffB={loadedLogs[resolvedCollisionPair.nodeB.id]?.latestDiff}
            onMergeBranches={(pair) => handleOpenBranchMerge(pair.nodeA.id, pair.nodeB.id)}
            onQueueBehind={(first, queued, filePath) => {
              commitOverlay(
                (prev) => queueNodeBehindInOverlay(prev, activeRepo.nodes, first, queued, filePath),
                `Queued "${queued.title}" behind "${first.title}".`,
                true
              );
              setActiveCollision(null);
            }}
            onOpenNodeChat={(nodeId) => {
              setActiveCollision(null);
              setInspectedNodeId(nodeId);
            }}
            onClose={() => setActiveCollision(null)}
          />
        </Suspense>
      )}

      {/* Branch Merge Panel */}
      {resolvedPendingMerge && (
        <Suspense fallback={null}>
          <BranchMergePanel
            nodeA={resolvedPendingMerge.nodeA}
            nodeB={resolvedPendingMerge.nodeB}
            diffA={loadedLogs[resolvedPendingMerge.nodeA.id]?.latestDiff}
            diffB={loadedLogs[resolvedPendingMerge.nodeB.id]?.latestDiff}
            onConfirmMerge={handleConfirmBranchMerge}
            onSwapParents={() => setPendingMergePair((prev) => (prev ? [prev[1], prev[0]] : null))}
            onOpenNodeChat={(nodeId) => {
              setPendingMergePair(null);
              setInspectedNodeId(nodeId);
            }}
            onCancel={() => setPendingMergePair(null)}
          />
        </Suspense>
      )}

      {/* Past Chat Viewer */}
      {inspectedShelvedItem && (
        <Suspense fallback={null}>
          <PastChatView
            inactive={mobileRailOpen}
            style={{ left: fullViewportWidth >= 768 && !sidebarCollapsed ? `calc(50% + ${RAIL_W / 2}px)` : '50%', maxWidth: `min(960px, calc(100% - ${fullViewportWidth >= 768 && !sidebarCollapsed ? RAIL_W + 32 : 32}px))` }}
            title={inspectedShelvedItem.title || inspectedShelvedItem.entryId}
            about={`${inspectedShelvedItem.source} · ${inspectedShelvedItem.repoId}`}
            messages={shelvedChatLog?.messages ?? []}
            text={inspectedShelvedItem.content || loadedArchiveText[inspectedShelvedItem.key]?.content || ''}
            empty={
              (shelvedChatId ? shelvedChatLog?.loading ?? liveAvailable : loadedArchiveText[inspectedShelvedItem.key]?.loading)
                ? 'Loading chat…'
                : 'No transcript stored.'
            }
            olderTurns={shelvedChatLog?.firstTurn ?? 0}
            loadingOlder={Boolean(shelvedChatLog?.loadingOlder)}
            onLoadOlder={shelvedChatId ? handleLoadOlderShelved : undefined}
            agent={inspectedShelvedItem.source}
            files={inspectedShelvedItem.files}
            onClose={closeChat}
            actions={
              <>
                <button
                  type="button"
                  data-testid="past-chat-restore"
                  onClick={() => handleRestoreShelvedKey(inspectedShelvedItem.key)}
                  className="text-[var(--accent)] hover:underline cursor-pointer"
                >
                  Restore
                </button>
                <button
                  type="button"
                  data-testid="past-chat-bin"
                  onClick={() => {
                    const { key, title } = inspectedShelvedItem;
                    const onUndo = mutateArchive(
                      { action: 'bin', key },
                      { inverse: { action: 'unbin', key }, label: `Unbinned "${title}".` }
                    );
                    setInspectedShelvedKey(null);
                    showToast(`Binned "${title}".`, { onUndo });
                  }}
                  className="hover:text-[var(--danger)] cursor-pointer"
                >
                  Bin
                </button>
              </>
            }
          />
        </Suspense>
      )}

      <dialog
        ref={untangleDialog}
        aria-labelledby="untangle-preview-title"
        aria-describedby="untangle-preview-description"
        onCancel={() => setUntanglePreviewOpen(false)}
        onMouseDown={(e) => { if (e.target === e.currentTarget) setUntanglePreviewOpen(false); }}
        className="m-auto w-[calc(100%-2rem)] max-w-[520px] rounded-[14px] border border-[var(--border)] bg-[var(--bg)] text-[var(--ink)] shadow-2xl backdrop:bg-black/45 backdrop:backdrop-blur-[2px]"
      >
          <section className="p-5">
            <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-[var(--warning)]">Triage preview</p>
            <h2 id="untangle-preview-title" className="mt-1 text-[17px] font-semibold text-[var(--ink)]">Ask RAT to help prioritize</h2>
            <p id="untangle-preview-description" className="mt-1 text-[12.5px] text-[var(--muted)]">This puts a draft in the composer. Nothing runs until you review it and press Run.</p>
            <div className="mt-4 max-h-[36vh] space-y-2 overflow-y-auto rounded-[9px] border border-[var(--border)] bg-[var(--bg-subtle)] p-3">
              {waitingItems.length > 0 ? waitingItems.map((item, i) => (
                <div key={`${item.repoId}:${item.node.id}`} className="flex gap-2 text-[12px]">
                  <span className="w-5 shrink-0 font-mono text-[var(--warning)]">{i + 1}.</span>
                  <span className="min-w-0">
                    <span className="block font-medium text-[var(--ink)]">{item.node.title}</span>
                    <span className="mt-0.5 block text-[var(--muted)]">{item.node.needsYouQuestion || 'Waiting for your direction.'}</span>
                  </span>
                </div>
              )) : <p className="text-[12px] text-[var(--muted)]">No questions are waiting right now.</p>}
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" onClick={() => setUntanglePreviewOpen(false)} className="rounded-[7px] border border-[var(--border)] px-3 py-1.5 text-[12.5px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer">Cancel</button>
              <button type="button" disabled={waitingItems.length === 0} onClick={() => { setUntanglePreviewOpen(false); handleUntangleGraph(); }} className="rounded-[7px] bg-[var(--btn-primary)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--btn-primary-ink)] enabled:hover:opacity-90 disabled:opacity-50 cursor-pointer">Load draft</button>
            </div>
          </section>
      </dialog>

      <dialog ref={handoffDialog} onCancel={() => setProjectHandoff(null)} onClick={(e) => { if (e.target === e.currentTarget) setProjectHandoff(null); }} aria-labelledby="project-handoff-title" className="m-auto w-[calc(100%-2rem)] max-w-[440px] rounded-xl border border-[var(--border)] bg-[var(--bg)] p-5 text-[var(--ink)] shadow-2xl backdrop:bg-black/50">
        {projectHandoff && <>
          <h2 id="project-handoff-title" className="text-base font-semibold">Continue in another project</h2>
          <p className="mt-2 text-sm text-[var(--muted)]">Start a new chat with context from “{projectHandoff.title}”. The original conversation and files stay where they are.</p>
          <label htmlFor="handoff-project" className="mt-4 block text-xs font-medium">Destination project</label>
          <select id="handoff-project" value={handoffDestination} onChange={(e) => setHandoffDestination(e.target.value)} className="mt-1 w-full rounded border border-[var(--border)] bg-[var(--bg)] p-2 text-sm"><option value="">Choose a project</option>{workspace.repos.filter((r) => r.repoId !== projectHandoff.repoId && r.repoId !== 'Github' && r.repoId !== '_inbox' && !unpickedRepoIds.has(r.repoId)).map((r) => <option key={r.repoId} value={r.repoId}>{formatRepoDisplayName(r.repoId)}</option>)}</select>
          <div className="mt-4 flex justify-end gap-2"><button type="button" onClick={() => setProjectHandoff(null)} className="rounded border border-[var(--border)] px-3 py-2 text-sm">Cancel</button><button type="button" disabled={!handoffDestination} onClick={() => {
            const node = projectHandoff;
            const recent = [...(loadedLogs[node.id]?.messages ?? []), ...(node.rawLog ?? [])].slice(-8).map((m) => m.role + ': ' + m.content.slice(0, 2400)).join('\n\n');
            startNewChat(handoffDestination);
            pushExternalDraft('\n\nContinue from ' + node.repoId + ' / ' + node.title + ':\n' + (node.summary || '') + (recent ? '\n\nRecent context:\n' + recent : '') + '\n\nNext step: ', true);
            setProjectHandoff(null);
          }} className="rounded bg-[var(--btn-primary)] px-3 py-2 text-sm font-medium text-[var(--btn-primary-ink)] disabled:opacity-40">Review draft</button></div>
        </>}
      </dialog>
      <ContextMenu menu={contextMenu} onClose={() => setContextMenu(null)} />

      {quickSwitcherOpen && (
        <Suspense fallback={null}>
          <WorkGraphQuickSwitcher
            open={quickSwitcherOpen}
            entries={quickJumpEntries}
            activeRepoId={activeRepo.repoId}
            onSelect={handleSelectQuickJump}
            onClose={() => setQuickSwitcherOpen(false)}
          />
        </Suspense>
      )}

      {shortcutsOpen && (
        <Suspense fallback={null}>
          <ShortcutsModal open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
        </Suspense>
      )}

      {/* Field Notes Wiki Reader Drawer */}
      {readTarget && readTarget.repoId === activeRepo.repoId && !inspectedNode && (
        <ErrorBoundary compact scopeLabel="Reader" onReset={stopReading}>
          <Suspense fallback={null}>
            <FieldNoteDrawer
              target={readTarget}
              repoLabel={activeRepoName}
              chats={mapChats}
              version={activeVersionSig}
              liveAvailable={effectiveLive}
              onBack={reading.index > 0 ? () => setReading(wikiGoBack) : undefined}
              onForward={reading.index < reading.stack.length - 1 ? () => setReading(wikiGoForward) : undefined}
              onNavigate={(t) => setReading((prev) => pushWikiTarget(prev, t))}
              onClose={stopReading}
              onOpenChat={(chatId, pastKey) => {
                stopReading();
                handleOpenChatFromMap(chatId, pastKey);
              }}
              onPreviewFile={(filePath) => setArtifactViewer({ filePath, project: readTarget.repoId })}
            />
          </Suspense>
        </ErrorBoundary>
      )}

      {/* Artifact Viewer */}
      {artifactViewer && (
        <ErrorBoundary compact scopeLabel="Artifact Viewer" onReset={() => setArtifactViewer(null)}>
          <Suspense fallback={null}>
            <ArtifactViewer
              request={artifactViewer}
              liveAvailable={effectiveLive}
              onClose={() => setArtifactViewer(null)}
              onAttachToReply={handleAttachPathToReply}
            />
          </Suspense>
        </ErrorBoundary>
      )}

      {/* CLI Controls Drawer */}
      {cliDrawerOpen && (
        <Suspense fallback={null}>
          <CliControlDrawer
            open={cliDrawerOpen}
            initialTab={cliDrawerTab}
            activeMode={selectedMode}
            activeEffort={selectedEffort}
            activeLane={selectedAgent}
            activeModel={selectedModel}
            focusedNodeTitle={inspectedNode ? agentLine(inspectedNode) : selectedNodes.length === 1 ? agentLine(selectedNodes[0]) : null}
            openProject={openChat.project}
            openChatId={openChat.chatId}
            loopCounts={loopCounts}
            harnessSummary={harnessSummary}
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
              setSelectedModel('');
              showToast(`Agent set to ${lane}.`);
            }}
            onChangeModel={(model) => {
              setSelectedModel(model);
              showToast(model ? `Pinned model ${model}.` : 'Model reset to auto.');
            }}
            onRunSlashCommand={handleRunSlashCommand}
            onLaunchRace={handleLaunchRace}
            onUntangle={handleOpenUntanglePreview}
          />
        </Suspense>
      )}
    </div>
  );
});

export default WorkGraphWorkspace;
