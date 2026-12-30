import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import { PanelLeftOpen } from 'lucide-react';
import { apiFetch } from '../engine/apiToken';
import { chatMessages } from '../engine/chatLog';
import { chatItems, RECENT_MINUTES, treeRows, type TreeChat, type TreeItem } from '../engine/chatTree';
import {
  createWikiHistory,
  currentWikiTarget,
  pushWikiTarget,
  wikiGoBack,
  wikiGoForward,
} from '../engine/fieldNotes';
import { FIRST_TASKS, type FirstTask } from '../engine/firstTask';
import { patchGraphSnapshot, readGraphSnapshot } from '../engine/graphCache';
import { type GraphChatAction } from '../engine/graphChatActions';
import { ROOT as MAP_ROOT, type HexNode } from '../engine/hexMap';
import { resolveGlobalShortcut } from '../engine/keyboardShortcuts';
import { buildHarnessDiagnosis, type LineData, type LineJob, type Step } from '../engine/line';
import { applyTheme, readTheme } from '../engine/look';
import { describeDockButton } from '../engine/nextAction';
import {
  buildFallbackProjectMap,
  normalizeProjectMapPayload,
  type ProjectMapPayload,
} from '../engine/projectMap';
import { newChatId, type RepoTurnRequest } from '../engine/repoTurn';
import { modeAfterSend } from '../engine/turnSetup';
import { chatNames, isUntangleChat, untangleDraft, untangleTitle } from '../engine/untangle';
import { outOfTurns, type UsagePool } from '../engine/usage';
import {
  addWorkNodeInOverlay,
  applyArchiveMutationToOverlay,
  buildWorkGraphWorkspace,
  buildWorkNodeHandoffPrompt,
  classifyRepoAntiClutter,
  collectBinnedItemsAcrossRepos,
  createEmptyWorkGraphOverlay,
  defaultWorkStatusForNode,
  deriveCleanNodeTitle,
  deriveDistilledSummary,
  getWaitingNodesAcrossRepos,
  isSettledStatus,
  mergeArchiveStates,
  patchWorkNodeInOverlay,
  searchWorkspaceWithDeepArchive,
  splitTaskIntoSubtasks,
  workNodeArchiveKey,
  type ArchiveEntryRecord,
  type ArchiveStateData,
  type ArchiveStateMutation,
  type BoardProjectPayload,
  type LayoutEdge,
  type RawLogEntry,
  type RepoAntiClutterResult,
  type SubtaskDraft,
  type WorkGraphOverlay,
  type WorkNode,
} from '../engine/workGraph';
import {
  CLI_EFFORTS,
  CLI_LANES,
  CLI_MODES,
  parseWorkGraphSlashCommand,
  type CliEffort,
  type CliLane,
  type CliMode,
} from '../engine/workGraphCli';
import { buildForkedTurnNode, getAdjacentNodeLinks } from '../engine/workGraphFocus';
import { autoGroupRepoNodesInOverlay, createGroupInOverlay } from '../engine/workGraphGroups';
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
import { SAMPLE_ARCHIVE_ENTRIES, SAMPLE_WORK_GRAPH_REPOS } from '../engine/workGraphSample';
import {
  pickNextAfterResolve,
  resolveTriageQueue,
  type WaitingQueueItem,
} from '../engine/workGraphTriage';
import type { WorkspaceConversation, WorkspaceProject } from '../engine/workspaceStore';
import { useChatLogs } from '../hooks/useChatLogs';
import { useNextAction } from '../hooks/useNextAction';
import type { ArtifactViewerRequest } from './ArtifactViewer';
import { ChatOrbitView } from './ChatOrbitView';
import { CheckpointItem } from './CheckpointItem';
import type { CliDrawerTab, CliLogItem, CliLoopCounts } from './CliControlDrawer';
import { goCloser } from './closer';
import type { MentionCandidate } from './ComposerMentionPopover';
import { ContextMenu, type ContextMenuState } from './ContextMenu';
import { CosmicStarfield } from './CosmicDefs';
import type { DeepChatStageLayout } from './DeepChatSheet';
import { ErrorBoundary } from './ErrorBoundary';
import { FirstTaskCard } from './FirstTaskCard';

const ArtifactViewer = lazy(() =>
  import('./ArtifactViewer').then((m) => ({ default: m.ArtifactViewer }))
);
const BranchMergePanel = lazy(() =>
  import('./BranchMergePanel').then((m) => ({ default: m.BranchMergePanel }))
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
const WorkGraphQuickSwitcher = lazy(() =>
  import('./WorkGraphQuickSwitcher').then((m) => ({ default: m.WorkGraphQuickSwitcher }))
);
import type { PickedSetup } from './ModelPicker';
import { OutOfTurnsNotice } from './OutOfTurnsNotice';
import { ProjectPicker } from './ProjectPicker';
import {
  WorkspaceLeftRail,
  type WorkspaceBinnedItem,
  type WorkspaceSearchArchiveHit,
} from './WorkspaceLeftRail';
import {
  WorkspacePromptDock,
  type DockAttachmentItem,
  type DockButtonState,
  type ExternalDraftUpdate,
  type WorkspacePromptDockHandle,
} from './WorkspacePromptDock';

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
  /** False while RAT's server does not answer: nothing can be sent then. */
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

type MapViewMode = 'chats' | 'files';

interface ToastState {
  text: string;
  undoOverlay?: WorkGraphOverlay;
  undoLabel?: string;
  onUndo?: () => void;
}

interface DeskMetaState {
  hiddenPlates?: string[];
  pinnedPlates?: string[];
  pinnedChats?: string[];
  titles?: Record<string, string>;
}

const GRAPH_VIEW_KEY = 'rat_graph_view';
const SENT_FROM_KEY = 'rat_sent_from';
const FLIPPED_ROWS_KEY = 'rat_tree_flipped';
const SIDEBAR_KEY = 'rat-sidebar-collapsed-v1';
const HIDDEN_REPOS_KEY = 'rat_hidden_repos';
const ACTIVE_REPO_KEY = 'rat_active_repo';
const SELECTED_AGENT_KEY = 'rat_selected_agent';
const SELECTED_EFFORT_KEY = 'rat_selected_effort';
const SELECTED_MODEL_KEY = 'rat_selected_model';
const DEEP_CHAT_CARD_W = 296;
const RAIL_W = 220;

const ALLOWED_DOC_EXTS = [
  '.doc',
  '.docx',
  '.pdf',
  '.xlsx',
  '.xls',
  '.csv',
  '.tsv',
  '.txt',
  '.md',
  '.json',
  '.rtf',
  '.odt',
];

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
  return saved === 'files' ? 'files' : 'chats';
}

function buildLineVersionSignature(lineData: LineData, repoId: string): string {
  const match = lineData.projects.find((p) => p.project === repoId);
  if (!match) return `${lineData.available ? 'live' : 'off'}:${lineData.projects.length}:${repoId}`;
  const jobsSig = match.jobs
    .map((j) => `${j.id}:${j.state}:${j.step}:${j.files?.length ?? 0}`)
    .join('|');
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
    const a = group[0];
    const b = group[1];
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

function nodeToMarkdown(node: WorkNode, messages: readonly RawLogEntry[]): string {
  const lines: string[] = [
    `# ${node.title}`,
    '',
    `- Repo: \`${node.repoId}\``,
    `- Status: ${node.status}`,
    `- Agent: ${node.agent}`,
    '',
  ];
  if (node.summary) lines.push(node.summary, '');
  if (node.files.length > 0) {
    lines.push('## Files', ...node.files.map((f) => `- \`${f.path}\``), '');
  }
  if (messages.length > 0) {
    lines.push('## Conversation', '');
    for (const m of messages) {
      lines.push(`### ${m.role === 'user' ? 'You' : m.agent || node.agent}`, '', m.content, '');
    }
  }
  return lines.join('\n');
}

function triggerMarkdownDownload(filename: string, body: string): void {
  const blob = new Blob([body], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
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
  reachable,
  loading,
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
  useEffect(() => {
    if (savedOverlay) setOverlay(savedOverlay);
  }, [savedOverlay]);
  const undoPastRef = useRef<WorkGraphOverlay[]>([]);

  // --- UI & Navigation State ---
  const [previewSample, setPreviewSample] = useState(false);
  const [picking, setPicking] = useState(false);
  const [justPicked, setJustPicked] = useState<string[]>([]);
  const [openWhenListed, setOpenWhenListed] = useState<string | null>(null);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => readLocal(SIDEBAR_KEY) === '1');
  const [mobileRailOpen, setMobileRailOpen] = useState(false);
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
  const [binnedDrawerOpen, setBinnedDrawerOpen] = useState(false);
  const [flippedRows, setFlippedRows] = useState<Set<string>>(
    () => new Set(readJsonLocal<string[]>(FLIPPED_ROWS_KEY, []))
  );
  const [fullRows, setFullRows] = useState<Set<string>>(() => new Set());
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
  const [artifactViewer, setArtifactViewer] = useState<ArtifactViewerRequest | null>(null);
  const [reading, setReading] = useState(() => createWikiHistory());
  const [projectMapByRepo, setProjectMapByRepo] = useState<Record<string, ProjectMapPayload>>({});
  const [loadedArchiveText, setLoadedArchiveText] = useState<
    Record<string, { content: string; messages?: RawLogEntry[]; loading: boolean }>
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
  const [cliDrawerTab, setCliDrawerTab] = useState<CliDrawerTab>('session');
  const [cliLogs, setCliLogs] = useState<CliLogItem[]>([]);
  const [dockImages, setDockImages] = useState<DockAttachmentItem[]>([]);
  const [uploadingImage, setUploadingImage] = useState(false);
  const [externalDraft, setExternalDraft] = useState<ExternalDraftUpdate | null>(null);
  const [dockUndelivered, setDockUndelivered] = useState<{
    key: string;
    text: string;
    token: number;
  } | null>(null);
  const draftTokenRef = useRef(0);
  const [dockHeight, setDockHeight] = useState(148);
  const [toast, setToast] = useState<ToastState | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const [confirmingPush, setConfirmingPush] = useState<{
    command: string;
    upstream: string;
  } | null>(null);
  const [canvasSize, setCanvasSize] = useState({ width: 1200, height: 760 });
  const workspaceContainerRef = useRef<HTMLDivElement | null>(null);
  const canvasHostRef = useRef<HTMLDivElement | null>(null);
  const dockRef = useRef<HTMLDivElement | null>(null);
  const dockHandleRef = useRef<WorkspacePromptDockHandle | null>(null);
  const restTimerRef = useRef<number | undefined>(undefined);
  const lastUndeliveredRef = useRef<typeof undelivered>(null);

  // --- Toast Helper ---
  const showToast = useCallback(
    (
      text: string,
      opts?: { undoOverlay?: WorkGraphOverlay; undoLabel?: string; onUndo?: () => void }
    ) => {
      setToast({
        text,
        undoOverlay: opts?.undoOverlay,
        undoLabel: opts?.undoLabel,
        onUndo: opts?.onUndo,
      });
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = window.setTimeout(() => setToast(null), opts?.onUndo || opts?.undoOverlay ? 5200 : 2800);
    },
    []
  );

  // --- Overlay Mutation Helper ---
  const commitOverlay = useCallback(
    (
      updater: (prev: WorkGraphOverlay) => WorkGraphOverlay,
      toastText?: string,
      recordUndo = false
    ) => {
      setOverlay((prev) => {
        const next = updater(prev);
        if (next === prev) return prev;
        if (recordUndo) {
          undoPastRef.current.push(prev);
          if (undoPastRef.current.length > 30) undoPastRef.current.shift();
        }
        onChangeOverlay(next);
        if (toastText) {
          showToast(toastText, recordUndo ? { undoOverlay: prev } : undefined);
        }
        return next;
      });
    },
    [onChangeOverlay, showToast]
  );

  const appendCliLog = useCallback(
    (command: string, summary: string, output: string, ok = true) => {
      const at = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      setCliLogs((prev) => [
        { id: `cli-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, command, summary, output, ok, at },
        ...prev.slice(0, 39),
      ]);
    },
    []
  );

  // --- Persist Desk Meta ---
  const persistDeskMeta = useCallback((patch: DeskMetaState) => {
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
        const data = (await res.json()) as DeskMetaState;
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

  // --- Measure canvas height ---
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

  // --- Workspace Data Derivation ---
  const effectiveLive = liveAvailable && !previewSample;
  const effectiveArchiveEntries = useMemo(
    () => (effectiveLive ? archiveEntries : SAMPLE_ARCHIVE_ENTRIES),
    [archiveEntries, effectiveLive]
  );

  const workspace = useMemo(
    () =>
      buildWorkGraphWorkspace({
        sampleRepos: SAMPLE_WORK_GRAPH_REPOS,
        lineData,
        boardPayloads,
        conversations,
        projects,
        liveAvailable: effectiveLive,
        overlay,
      }),
    [boardPayloads, conversations, effectiveLive, lineData, overlay, projects]
  );

  const hasRealLiveProjects = useMemo(
    () => lineData.available && lineData.projects.some((p) => p.chosen !== false),
    [lineData.available, lineData.projects]
  );

  const foundProjects = useMemo(
    () => lineData.projects.filter((p) => p.chosen === false && !justPicked.includes(p.project)),
    [justPicked, lineData.projects]
  );

  useEffect(() => {
    if (!openWhenListed) return;
    if (workspace.repos.some((r) => r.repoId === openWhenListed)) {
      setActiveRepoId(openWhenListed);
      setOpenWhenListed(null);
    }
  }, [openWhenListed, workspace.repos]);

  // Ensure activeRepo always points to a valid repo
  const activeRepo = useMemo(() => {
    const found = workspace.repos.find((r) => r.repoId === activeRepoId);
    if (found) return found;
    return workspace.repos.find((r) => r.repoId !== '_inbox' && r.repoId !== 'Github') ?? workspace.repos[0];
  }, [activeRepoId, workspace.repos]);

  const activeRepoName = plateTitles[activeRepo.repoId] || activeRepo.repoId;
  useEffect(() => {
    setHexReady(true);
  }, [activeRepo.repoId]);
  const activeLineProject = useMemo(
    () => lineData.projects.find((p) => p.project === activeRepo.repoId) ?? null,
    [activeRepo.repoId, lineData.projects]
  );

  // Stable string signature so periodic polls don't trigger spurious refetches/re-renders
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
      }).map((it) => ({
        key: it.key,
        title: it.title,
        repoId: it.repoId,
        source: it.source,
      })),
    [archiveState, effectiveArchiveEntries, overlay, workspace]
  );

  const allShelvedAcrossRepos = useMemo(() => {
    const out = new Map<string, (typeof repoAntiClutter.allShelvedItems)[number]>();
    for (const res of classifiedByRepo.values()) {
      for (const item of res.allShelvedItems) out.set(item.key, item);
    }
    return out;
  }, [classifiedByRepo]);

  // --- Chat Logs (lazy zero-token read) ---
  const { logs: loadedLogs, kept: keptTurns, load: loadChat } = useChatLogs(effectiveLive, allNodesFlat);

  // Hover prefetch raised from 90ms -> 450ms for smoother panning/scrolling
  const readOnRest = useCallback(
    (node: WorkNode) => ({
      onPointerEnter: () => {
        window.clearTimeout(restTimerRef.current);
        restTimerRef.current = window.setTimeout(() => {
          loadChat(node, 60_000);
        }, 450);
      },
      onPointerLeave: () => window.clearTimeout(restTimerRef.current),
    }),
    [loadChat]
  );

  // --- Active Inspected & Selected Nodes ---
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

  // Load chat transcript when inspectedNode opens
  useEffect(() => {
    if (inspectedNode) loadChat(inspectedNode, 5_000);
  }, [inspectedNode, loadChat]);

  const validSelectedIds = useMemo(
    () => selectedIds.filter((id) => visibleNodesMap.has(id)),
    [selectedIds, visibleNodesMap]
  );

  const selectedNodes = useMemo(
    () =>
      validSelectedIds
        .map((id) => visibleNodesMap.get(id))
        .filter((n): n is WorkNode => Boolean(n)),
    [validSelectedIds, visibleNodesMap]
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
    homeChat && !inspectedNode && selectedNodes.length === 0 && newChatIn !== activeRepo.repoId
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
      inspectedNode
        ? getAdjacentNodeLinks(visibleRepoNodes, inspectedNode.id)
        : { parents: [], children: [] },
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

  // --- Shared-file edges (lightweight, replaces DAG layout) ---
  const activeSharedEdges = useMemo(() => computeSharedEdges(visibleRepoNodes), [visibleRepoNodes]);

  // --- Next Action hook ---
  const nextActionHook = useNextAction({
    live: effectiveLive,
    repoId: activeRepo.repoId,
    dataVersion: activeVersionSig,
  });
  const nextAction = nextActionHook.action;

  // --- Harness summary & Loop counts (merged into CliControlDrawer) ---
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

  // --- Project Tree for Left Rail & UniverseView ---
  const chatTree = useMemo(() => {
    const pastKeys = new Set<string>();
    const projectItems: TreeItem[] = [];
    let quietCount = 0;

    const projectRepos = workspace.repos
      .filter((r) => r.repoId !== '_inbox' && r.repoId !== 'Github')
      .filter((r) => showHiddenRepos || !hiddenRepos.includes(r.repoId));

    const ordered = [...projectRepos].sort((a, b) => {
      const aPin = pinnedPlates.includes(a.repoId) ? 0 : 1;
      const bPin = pinnedPlates.includes(b.repoId) ? 0 : 1;
      if (aPin !== bPin) return aPin - bPin;
      const aFg = classifiedByRepo.get(a.repoId)?.foregroundNodes.length ?? 0;
      const bFg = classifiedByRepo.get(b.repoId)?.foregroundNodes.length ?? 0;
      if ((aFg > 0 ? 0 : 1) !== (bFg > 0 ? 0 : 1)) return aFg > 0 ? -1 : 1;
      return a.repoId.localeCompare(b.repoId);
    });

    for (const repo of ordered) {
      const cls = classifiedByRepo.get(repo.repoId);
      const fg = cls?.foregroundNodes ?? [];
      const recentArchived: TreeChat[] = (cls?.allShelvedItems ?? [])
        .filter((it) => it.node && it.updatedMinutesAgo <= RECENT_MINUTES)
        .map((it) => {
          pastKeys.add(it.key);
          return { node: it.node!, pastKey: it.key };
        });

      const isQuiet = fg.length === 0 && recentArchived.length === 0 && !pinnedPlates.includes(repo.repoId);
      if (isQuiet && repo.repoId !== activeRepo.repoId) {
        quietCount += 1;
        if (!showQuietPlates) continue;
      }

      const chats: TreeChat[] = [
        ...fg.map((node) => ({ node })),
        ...recentArchived,
      ];

      projectItems.push({
        key: `repo:${repo.repoId}`,
        kind: 'project',
        repoId: repo.repoId,
        label: plateTitles[repo.repoId] || repo.repoId,
        node: repo.home,
        inside: chatItems(chats, pinnedChats),
      });
    }

    const root: TreeItem = {
      key: 'projects',
      kind: 'projects',
      repoId: 'Github',
      label: 'Projects',
      inside: projectItems,
    };
    return { root, quietCount, pastKeys };
  }, [
    activeRepo.repoId,
    classifiedByRepo,
    hiddenRepos,
    pinnedChats,
    pinnedPlates,
    plateTitles,
    showHiddenRepos,
    showQuietPlates,
    workspace.repos,
  ]);

  const railTreeRows = useMemo(
    () => treeRows(chatTree.root, flippedRows, fullRows),
    [chatTree.root, flippedRows, fullRows]
  );

  const openRowKey = useMemo(() => {
    if (inspectedNode) return `chat:${inspectedNode.repoId}:${inspectedNode.id}`;
    return `repo:${activeRepo.repoId}`;
  }, [activeRepo.repoId, inspectedNode]);

  // --- Chats list for ChatOrbitView, HexMap, InboxConstellation, FieldNoteDrawer ---
  const mapChats = useMemo(() => {
    const activeEntries = visibleRepoNodes.map((node) => ({ node }));
    const recentPast = repoAntiClutter.allShelvedItems
      .filter((it) => it.node && it.updatedMinutesAgo <= RECENT_MINUTES)
      .map((it) => ({ node: it.node!, pastKey: it.key }));
    return [...activeEntries, ...recentPast];
  }, [repoAntiClutter.allShelvedItems, visibleRepoNodes]);

  const olderArchiveEntries = useMemo(() => {
    const scoped =
      workspace.source !== 'sample'
        ? (activeRepo.repoId === 'Github'
            ? [...allShelvedAcrossRepos.values()]
            : repoAntiClutter.allShelvedItems
          )
            .filter((item) => item.node)
            .sort((a, b) => a.updatedMinutesAgo - b.updatedMinutesAgo)
        : activeRepo.repoId === 'Github'
          ? effectiveArchiveEntries
          : effectiveArchiveEntries.filter((e) => !e.repo || e.repo === activeRepo.repoId);
    return scoped.filter((item) => !chatTree.pastKeys.has(item.key));
  }, [
    activeRepo.repoId,
    allShelvedAcrossRepos,
    chatTree.pastKeys,
    effectiveArchiveEntries,
    repoAntiClutter.allShelvedItems,
    workspace.source,
  ]);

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

  // --- View Display Flags (TRUE UNMOUNT when chat is open!) ---
  const showPicker = picking || (!hasRealLiveProjects && !previewSample && effectiveLive);
  const showUniverse = activeRepo.repoId === 'Github' && !inspectedNode && !showPicker;
  const showInboxSky = activeRepo.repoId === '_inbox' && !inspectedNode && !showPicker;
  const showMap =
    activeRepo.repoId !== 'Github' &&
    activeRepo.repoId !== '_inbox' &&
    !inspectedNode &&
    !showPicker;
  const starsOnly = Boolean(inspectedNode);
  const showFirstTask =
    showMap && graphView === 'chats' && visibleRepoNodes.length === 0 && !activeRepo.home?.summary;
  const chatIsNarrow = canvasSize.width < 1040;
  const deepChatStage = useMemo<DeepChatStageLayout>(() => {
    const rightInset = 18;
    const avail = Math.max(360, canvasSize.width - DEEP_CHAT_CARD_W - rightInset * 2 - 20);
    const chatWidth = Math.min(720, Math.max(420, avail));
    const chatLeft = Math.max(16, Math.round((avail - chatWidth) / 2));
    return { chatLeft, chatWidth, panelTop: 56, rightInset };
  }, [canvasSize.width]);

  const mapRoom = useMemo(
    () => ({ left: 20, top: 64, right: 20, bottom: dockHeight + 36 }),
    [dockHeight]
  );

  // --- Archive / Shelve / Bin ---
  const mutateArchive = useCallback(
    (mutation: ArchiveStateMutation) => {
      if (onMutateArchiveState) {
        void onMutateArchiveState(mutation);
      } else {
        commitOverlay((prev) => applyArchiveMutationToOverlay(prev, mutation), undefined, false);
      }
    },
    [commitOverlay, onMutateArchiveState]
  );

  const handleShelveNode = useCallback(
    (node: WorkNode) => {
      const key = workNodeArchiveKey(node.repoId, node.id);
      mutateArchive({ key, visibility: 'shelved', title: node.title });
      if (inspectedNodeId === node.id) setInspectedNodeId(null);
      showToast(`Shelved "${node.title}".`);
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
      const key = workNodeArchiveKey(node.repoId, node.id);
      mutateArchive({ action: 'bin', key });
      if (inspectedNodeId === node.id) setInspectedNodeId(null);
      showToast(`Binned "${node.title}".`);
    },
    [inspectedNodeId, mutateArchive, showToast]
  );

  const hardDeleteNode = useCallback(
    (node: WorkNode) => {
      const key = workNodeArchiveKey(node.repoId, node.id);
      mutateArchive({ action: 'bin', key });
      void apiFetch('/api/rat/archive/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key, confirm: true }),
      }).catch(() => {});
      if (inspectedNodeId === node.id) setInspectedNodeId(null);
      showToast(`Moved "${node.title}" to Trash.`);
    },
    [inspectedNodeId, mutateArchive, showToast]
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
      mutateArchive({ action: 'unbin', key: item.key });
      showToast(`Unbinned "${item.title}".`);
    },
    [mutateArchive, showToast]
  );

  // --- Past Chat Viewer fetch ---
  const inspectedShelvedItem = useMemo(
    () => (inspectedShelvedKey ? allShelvedAcrossRepos.get(inspectedShelvedKey) ?? null : null),
    [allShelvedAcrossRepos, inspectedShelvedKey]
  );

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
        const data = res.ok ? ((await res.json()) as { available?: boolean; content?: string }) : {};
        setLoadedArchiveText((prev) => ({
          ...prev,
          [targetKey]: { content: data.available ? data.content || '' : '', loading: false },
        }));
      } catch {
        setLoadedArchiveText((prev) => ({ ...prev, [targetKey]: { content: '', loading: false } }));
      }
    })();
  }, [inspectedShelvedItem, liveAvailable, loadedArchiveText]);

  // --- Draft Injection Helper ---
  const pushExternalDraft = useCallback((text: string, append = false) => {
    draftTokenRef.current += 1;
    setExternalDraft({ token: draftTokenRef.current, text, append });
  }, []);

  // Forward undelivered text from App.tsx into WorkspacePromptDock once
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

  const draftKey = inspectedNode ? inspectedNode.id : activeRepo.repoId;

  // --- Repo / Tree Navigation ---
  const handleSelectRepo = useCallback((repoId: string) => {
    setMobileRailOpen(false);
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

  const toggleHideRepo = useCallback(
    (repoId: string, hide: boolean) => {
      setHiddenRepos((prev) => {
        const next = hide ? Array.from(new Set([...prev, repoId])) : prev.filter((id) => id !== repoId);
        writeLocal(HIDDEN_REPOS_KEY, JSON.stringify(next));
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
      const nextName = window.prompt('Rename project:', currentName)?.trim();
      if (!nextName) return;
      setPlateTitles((prev) => {
        const next = { ...prev, [repoId]: nextName };
        persistDeskMeta({ titles: next });
        return next;
      });
      showToast(`Renamed to "${nextName}".`);
    },
    [persistDeskMeta, showToast]
  );

  const renameNode = useCallback(
    (node: WorkNode) => {
      const nextName = window.prompt('Rename chat:', node.title)?.trim();
      if (!nextName) return;
      commitOverlay(
        (prev) => patchWorkNodeInOverlay(prev, node.id, { title: nextName }),
        `Renamed to "${nextName}".`,
        true
      );
      if (!node.source && !node.isCollapsedStack) {
        void apiFetch('/api/rat/cli-action', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'rename', title: nextName, project: node.repoId, chatId: node.id }),
        }).catch(() => {});
      }
    },
    [commitOverlay]
  );

  const copyNodeMarkdown = useCallback(
    (node: WorkNode) => {
      const cached = loadedLogs[node.id];
      const text = nodeToMarkdown(node, chatMessages(node, cached?.messages ?? [], keptTurns[node.id]));
      void navigator.clipboard?.writeText(text).then(() => showToast('Copied markdown.'));
    },
    [keptTurns, loadedLogs, showToast]
  );

  const exportNodeMarkdown = useCallback(
    (node: WorkNode) => {
      const cached = loadedLogs[node.id];
      const text = nodeToMarkdown(node, chatMessages(node, cached?.messages ?? [], keptTurns[node.id]));
      const safe = node.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40) || node.id;
      triggerMarkdownDownload(`${safe}.md`, text);
      showToast('Exported .md file.');
    },
    [keptTurns, loadedLogs, showToast]
  );

  const handleOpenTreeItem = useCallback(
    (item: TreeItem) => {
      setMobileRailOpen(false);
      if (item.kind === 'projects') {
        handleSelectRepo('Github');
        return;
      }
      if (item.kind === 'project') {
        handleSelectRepo(item.repoId);
        return;
      }
      if (item.pastKey) {
        setInspectedNodeId(null);
        setInspectedShelvedKey(item.pastKey);
        return;
      }
      if (item.node) {
        if (item.repoId !== activeRepo.repoId) setActiveRepoId(item.repoId);
        setInspectedShelvedKey(null);
        setSelectedIds([item.node.id]);
        setInspectedNodeId(item.node.id);
      }
    },
    [activeRepo.repoId, handleSelectRepo]
  );

  const handleToggleTreeRow = useCallback((item: TreeItem) => {
    setFlippedRows((prev) => {
      const next = new Set(prev);
      if (next.has(item.key)) next.delete(item.key);
      else next.add(item.key);
      writeLocal(FLIPPED_ROWS_KEY, JSON.stringify([...next]));
      return next;
    });
  }, []);

  const handleShowAllTreeRow = useCallback((item: TreeItem) => {
    setFullRows((prev) => new Set(prev).add(item.key));
  }, []);

  const startNewChat = useCallback((repoId: string) => {
    setActiveRepoId(repoId);
    setInspectedNodeId(null);
    setInspectedShelvedKey(null);
    setSelectedIds([]);
    setNewChatIn(repoId);
    dockHandleRef.current?.focus();
  }, []);

  const openTreeMenu = useCallback(
    (e: ReactMouseEvent, item: TreeItem) => {
      e.preventDefault();
      e.stopPropagation();
      if (item.kind === 'projects') {
        setContextMenu({
          x: e.clientX,
          y: e.clientY,
          header: 'Projects',
          items: [
            { id: 'open-universe', label: 'Open Universe', onSelect: () => handleSelectRepo('Github') },
            ...(liveAvailable
              ? [{ id: 'add-project', label: 'Add a project', onSelect: () => setPicking(true) }]
              : []),
          ],
        });
        return;
      }
      if (item.kind === 'project') {
        const isPinned = pinnedPlates.includes(item.repoId);
        const isHidden = hiddenRepos.includes(item.repoId);
        setContextMenu({
          x: e.clientX,
          y: e.clientY,
          header: item.label,
          items: [
            { id: 'open', label: 'Open project', onSelect: () => handleSelectRepo(item.repoId) },
            { id: 'new-chat', label: 'New chat', onSelect: () => startNewChat(item.repoId) },
            { id: 'read-notes', label: 'Read Field Note', onSelect: () => setReading((prev) => pushWikiTarget(prev, { kind: 'project', repoId: item.repoId })) },
            { id: 'pin', label: isPinned ? 'Unpin project' : 'Pin project', dividerBefore: true, onSelect: () => togglePinPlate(item.repoId) },
            { id: 'rename', label: 'Rename', onSelect: () => renamePlate(item.repoId, item.label) },
            { id: 'hide', label: isHidden ? 'Unhide' : 'Hide', dividerBefore: true, onSelect: () => toggleHideRepo(item.repoId, !isHidden) },
          ],
        });
        return;
      }
      const node = item.node;
      if (!node) return;
      setContextMenu({
        x: e.clientX,
        y: e.clientY,
        header: node.title,
        items: [
          {
            id: 'open',
            label: 'Open chat',
            onSelect: () => {
              if (item.pastKey) {
                setInspectedNodeId(null);
                setInspectedShelvedKey(item.pastKey);
              } else {
                setInspectedShelvedKey(null);
                setInspectedNodeId(node.id);
              }
            },
          },
          {
            id: 'field-note',
            label: 'Read Field Note',
            onSelect: () => setReading((prev) => pushWikiTarget(prev, { kind: 'project', repoId: node.repoId, label: node.title })),
          },
          { id: 'pin', label: pinnedChats.includes(node.id) ? 'Unpin chat' : 'Pin chat', dividerBefore: true, onSelect: () => togglePinChat(node.id) },
          { id: 'rename', label: 'Rename', onSelect: () => renameNode(node) },
          { id: 'copy', label: 'Copy markdown', onSelect: () => copyNodeMarkdown(node) },
          { id: 'export', label: 'Export .md', onSelect: () => exportNodeMarkdown(node) },
          ...(!isSettledStatus(node.status)
            ? [{ id: 'done', label: 'Mark done', dividerBefore: true, onSelect: () => handleMarkNodeDone(node) }]
            : []),
          { id: 'shelve', label: 'Shelve', dividerBefore: isSettledStatus(node.status), onSelect: () => handleShelveNode(node) },
          { id: 'bin', label: 'Bin (soft)', onSelect: () => handleBinNode(node) },
          { id: 'delete', label: 'Move to Trash…', danger: true, dividerBefore: true, onSelect: () => hardDeleteNode(node) },
        ],
      });
    },
    [
      copyNodeMarkdown,
      exportNodeMarkdown,
      handleBinNode,
      handleMarkNodeDone,
      handleSelectRepo,
      handleShelveNode,
      hardDeleteNode,
      hiddenRepos,
      liveAvailable,
      pinnedChats,
      pinnedPlates,
      renameNode,
      renamePlate,
      startNewChat,
      toggleHideRepo,
      togglePinChat,
      togglePinPlate,
    ]
  );

  // --- Mode Switch (with closer transition) ---
  const switchMapView = useCallback(
    (next: MapViewMode) => {
      if (next === graphView) return;
      void goCloser(canvasHostRef.current, next);
      setGraphView(next);
      writeLocal(GRAPH_VIEW_KEY, next);
    },
    [graphView]
  );

  // --- Core Actions: Send, Resolve, Fork, Split, Merge, Handoff, Untangle ---
  const laneSettings = useMemo(
    () => ({
      ...(selectedAgent !== 'auto' ? { agent: selectedAgent } : {}),
      ...(selectedModel ? { model: selectedModel } : {}),
      mode: selectedMode,
      effort: selectedEffort,
    }),
    [selectedAgent, selectedEffort, selectedMode, selectedModel]
  );

  const handleResolveNeedsYou = useCallback(
    (node: WorkNode, answer: string) => {
      const trimmed = answer.trim();
      if (!trimmed || !reachable) return;
      const convId = onAnswerWorkStep(node, trimmed, laneSettings);
      commitOverlay(
        (prev) =>
          patchWorkNodeInOverlay(prev, node.id, {
            status: 'running',
            step: 'do',
            needsYouQuestion: null,
            conversationId: convId,
            updatedMinutesAgo: 0,
          }),
        undefined,
        false
      );
      const remaining = waitingItems.filter((w) => w.node.id !== node.id);
      const next = pickNextAfterResolve(remaining, node.id);
      if (next && inspectedNodeId === node.id) {
        setActiveRepoId(next.repoId);
        setInspectedNodeId(next.node.id);
      }
    },
    [commitOverlay, inspectedNodeId, laneSettings, onAnswerWorkStep, reachable, waitingItems]
  );

  const handleOpenTriageItem = useCallback((item: WaitingQueueItem) => {
    setMobileRailOpen(false);
    setInspectedShelvedKey(null);
    setActiveRepoId(item.repoId);
    setSelectedIds([item.node.id]);
    setInspectedNodeId(item.node.id);
  }, []);

  const handleOpenSplitForNode = useCallback((node: WorkNode) => {
    setInspectedNodeId(node.id);
    setCheckpointFor(node.id);
    setSplitDrafts(splitTaskIntoSubtasks(node.rawInput || node.summary || node.title));
  }, []);

  const handleSpawnSplitTasks = useCallback(
    (parentNode: WorkNode, drafts: readonly SubtaskDraft[]) => {
      const valid = drafts.filter((d) => d.title.trim() || d.prompt.trim());
      if (valid.length === 0) return;
      for (const d of valid) {
        const prompt = d.prompt.trim() || d.title.trim();
        const newId = newChatId();
        const convId = onDispatchWorkStep({
          repoId: parentNode.repoId,
          chatId: newId,
          title: d.title.trim() || deriveCleanNodeTitle(prompt),
          prompt,
          beside: [parentNode.id],
          ...laneSettings,
        });
        const childNode: WorkNode = {
          id: newId,
          repoId: parentNode.repoId,
          parentIds: [parentNode.id],
          title: d.title.trim() || deriveCleanNodeTitle(prompt),
          summary: deriveDistilledSummary(prompt),
          status: 'running',
          step: 'do',
          agent: selectedAgent,
          files: [],
          rawInput: prompt,
          conversationId: convId,
          updatedMinutesAgo: 0,
          createdOrder: activeRepo.nodes.length + 1,
        };
        commitOverlay((prev) => addWorkNodeInOverlay(prev, childNode), undefined, false);
      }
      setSplitDrafts(null);
      showToast(`Spawned ${valid.length} parallel task(s).`);
    },
    [activeRepo.nodes.length, commitOverlay, laneSettings, onDispatchWorkStep, selectedAgent, showToast]
  );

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
          }),
        });
        const data = (await res.json()) as { ok?: boolean; tasks?: SubtaskDraft[] };
        if (data.ok && Array.isArray(data.tasks) && data.tasks.length > 0) {
          setSplitDrafts(data.tasks);
          setCheckpointFor(node.id);
        } else {
          handleOpenSplitForNode(node);
        }
      } catch {
        handleOpenSplitForNode(node);
      } finally {
        setAssistBusy(null);
      }
    },
    [assistBusy, handleOpenSplitForNode]
  );

  const handleForkFromTurn = useCallback(
    (parentNode: WorkNode, turn: RawLogEntry) => {
      const newId = newChatId();
      const forked = buildForkedTurnNode({
        parentNode,
        turn,
        newId,
        createdOrder: activeRepo.nodes.length + 1,
      });
      commitOverlay((prev) => addWorkNodeInOverlay(prev, forked), `Forked "${forked.title}".`, true);
      setSelectedIds([newId]);
      setInspectedNodeId(newId);
    },
    [activeRepo.nodes.length, commitOverlay]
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
        const data = (await res.json()) as { ok?: boolean; engine?: string; handoff?: string };
        if (data.ok && data.handoff) {
          setSelectedIds([node.id]);
          setInspectedNodeId(null);
          pushExternalDraft(data.handoff, false);
          showToast(`Prepared handoff (${data.engine || 'local'}).`);
        }
      } catch {
        showToast('Smart handoff failed.');
      } finally {
        setAssistBusy(null);
      }
    },
    [assistBusy, pushExternalDraft, showToast]
  );

  const handleUntangleGraph = useCallback(() => {
    const existing = visibleRepoNodes.find((n) => isUntangleChat(n));
    const titleMap = new Map<string, Pick<WorkNode, 'title'>>();
    for (const w of waitingItems) titleMap.set(w.node.id, w.node);
    for (const n of visibleRepoNodes) titleMap.set(n.id, n);
    const names = chatNames(titleMap);
    const draft = untangleDraft({
      repoId: activeRepo.repoId,
      waiting: waitingItems.map((w) => w.node),
      open: visibleRepoNodes,
      names,
    });
    if (existing) {
      setInspectedNodeId(existing.id);
      pushExternalDraft(draft, false);
      return;
    }
    setInspectedNodeId(null);
    setSelectedIds([]);
    pushExternalDraft(`${untangleTitle(activeRepo.repoId)}\n\n${draft}`, false);
  }, [activeRepo.repoId, pushExternalDraft, visibleRepoNodes, waitingItems]);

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

  const handleGroupSelectedNodes = useCallback(
    (customTitle?: string) => {
      if (selectedNodes.length < 2) {
        showToast('Select at least 2 chats to group.');
        return;
      }
      commitOverlay(
        (prev) =>
          createGroupInOverlay(
            prev,
            activeRepo.repoId,
            selectedNodes.map((n) => n.id),
            { title: customTitle, repoNodes: activeRepo.nodes }
          ).overlay,
        `Grouped ${selectedNodes.length} chats.`,
        true
      );
    },
    [activeRepo.nodes, activeRepo.repoId, commitOverlay, selectedNodes, showToast]
  );

  const handleAutoGroupRepo = useCallback(() => {
    const res = autoGroupRepoNodesInOverlay(overlay, activeRepo.repoId, activeRepo.nodes);
    commitOverlay(
      () => res.overlay,
      res.createdGroups.length > 0
        ? `Auto-grouped ${res.createdGroups.length} cluster(s).`
        : 'Already neatly grouped.',
      true
    );
  }, [activeRepo.nodes, activeRepo.repoId, commitOverlay, overlay]);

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

  const applyGraphChatActions = useCallback(
    (actions: GraphChatAction[]) => {
      commitOverlay((prev) => {
        let next = prev;
        for (const act of actions) {
          if (act.action === 'rename') {
            next = patchWorkNodeInOverlay(next, act.nodeId, { title: act.title });
          } else if (act.action === 'done') {
            next = patchWorkNodeInOverlay(next, act.nodeId, { status: 'done', step: 'prove' });
          } else if (act.action === 'reopen') {
            next = patchWorkNodeInOverlay(next, act.nodeId, { status: 'queued', step: 'do' });
          } else if (act.action === 'group') {
            next = createGroupInOverlay(next, activeRepo.repoId, act.nodeIds, {
              title: act.title,
              repoNodes: activeRepo.nodes,
            }).overlay;
          } else if (act.action === 'shelve' || act.action === 'bin') {
            const key = workNodeArchiveKey(activeRepo.repoId, act.nodeId);
            next = applyArchiveMutationToOverlay(
              next,
              act.action === 'bin'
                ? { action: 'bin', key }
                : { key, visibility: 'shelved' }
            );
          }
        }
        return next;
      }, 'Applied graph changes.', true);
    },
    [activeRepo.nodes, activeRepo.repoId, commitOverlay]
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
      pushExternalDraft(`@${filePath} `, true);
      showToast(`Referenced ${filePath.slice(filePath.lastIndexOf('/') + 1)} in composer.`);
    },
    [pushExternalDraft, showToast]
  );

  const handleAttachDockImages = useCallback(
    async (files: File[]) => {
      const accepted = files.filter((f) => {
        const lower = (f.name || '').toLowerCase();
        return f.type.startsWith('image/') || ALLOWED_DOC_EXTS.some((ext) => lower.endsWith(ext));
      });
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
          setDockImages((prev) => [
            ...prev,
            { path: data.path!, name: data.name || file.name || 'file', preview: isImg ? dataUrl : '' },
          ]);
        }
      } catch {
        showToast('Could not attach file.');
      } finally {
        setUploadingImage(false);
      }
    },
    [showToast]
  );

  const handleRemoveAttachment = useCallback((idx: number) => {
    setDockImages((prev) => prev.filter((_, i) => i !== idx));
  }, []);

  // --- Slash Commands ---
  const handleRunSlashCommand = useCallback(
    async (rawInput: string) => {
      const parsed = parseWorkGraphSlashCommand(rawInput);
      if (!parsed) return;
      const { command, args, rawArg } = parsed;
      const focusedNode = inspectedNode ?? (selectedNodes.length === 1 ? selectedNodes[0] : null);

      if ((CLI_MODES as readonly string[]).includes(command)) {
        const nextMode = command as CliMode;
        setSelectedMode(nextMode);
        appendCliLog(`/${command}`, `Switched mode to /${nextMode}`, `mode = ${nextMode}`);
        showToast(nextMode === 'build' ? 'Mode set to /build.' : `/${nextMode} for the next message.`);
        return;
      }
      if (command === 'effort') {
        const target = (args[0] || '').toLowerCase();
        if ((CLI_EFFORTS as readonly string[]).includes(target)) {
          setSelectedEffort(target as CliEffort);
          appendCliLog(rawInput, `Effort set to ${target}`, `effort = ${target}`);
          showToast(`Reasoning effort: ${target}.`);
        } else {
          setCliDrawerTab('routing');
          setCliDrawerOpen(true);
        }
        return;
      }
      if (command === 'agent') {
        const target = (args[0] || '').toLowerCase();
        if ((CLI_LANES as readonly string[]).includes(target)) {
          setSelectedAgent(target as CliLane);
          setSelectedModel('');
          appendCliLog(rawInput, `Active lane set to ${target}`, `lane = ${target}`);
          showToast(`Agent: ${target}.`);
        } else {
          setCliDrawerTab('routing');
          setCliDrawerOpen(true);
        }
        return;
      }
      if (command === 'model') {
        if (rawArg) {
          const nextModel = rawArg === 'auto' || rawArg === 'clear' ? '' : rawArg;
          setSelectedModel(nextModel);
          showToast(nextModel ? `Pinned model ${nextModel}.` : 'Model reset to auto.');
        } else {
          setModelPickerOpen(true);
        }
        return;
      }
      if (command === 'race') {
        const l1 = (args[0] || '').toLowerCase();
        const l2 = (args[1] || '').toLowerCase();
        const body = args.slice(2).join(' ').trim();
        if (
          (CLI_LANES as readonly string[]).includes(l1) &&
          (CLI_LANES as readonly string[]).includes(l2) &&
          body
        ) {
          handleLaunchRace(l1 as CliLane, l2 as CliLane, body);
        } else {
          setCliDrawerTab('routing');
          setCliDrawerOpen(true);
        }
        return;
      }
      if (command === 'group') {
        handleGroupSelectedNodes(rawArg || undefined);
        return;
      }
      if (command === 'autogroup') {
        handleAutoGroupRepo();
        return;
      }
      if (command === 'merge') {
        if (selectedNodes.length >= 2) handleOpenBranchMerge(selectedNodes[0].id, selectedNodes[1].id);
        else showToast('Select 2 branches first, then run /merge.');
        return;
      }
      if (command === 'split') {
        if (focusedNode) handleOpenSplitForNode(focusedNode);
        else showToast('Select a chat first, then run /split.');
        return;
      }
      if (command === 'clear') {
        setSelectedIds([]);
        setInspectedNodeId(null);
        setActiveCollision(null);
        setPendingMergePair(null);
        showToast('Cleared active selection.');
        return;
      }
      if (command === 'branch') {
        const newId = newChatId();
        const title = rawArg || `Branch from ${focusedNode?.title || activeRepo.repoId}`;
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
        return;
      }
      if (command === 'rewind') {
        const prevOverlay = undoPastRef.current.pop();
        if (prevOverlay) {
          setOverlay(prevOverlay);
          onChangeOverlay(prevOverlay);
          showToast('Rewound last edit.');
        } else {
          showToast('Nothing to rewind.');
        }
        return;
      }
      if (command === 'retry') {
        if (!focusedNode) {
          showToast('Pick a chat to retry.');
          return;
        }
        const retryMsg = rawArg || 'Retry this step cleanly and run verification checks.';
        const convId = sendToNode(focusedNode, retryMsg, laneSettings);
        commitOverlay(
          (prev) =>
            patchWorkNodeInOverlay(prev, focusedNode.id, {
              status: 'running',
              step: 'do',
              needsYouQuestion: null,
              conversationId: convId,
              updatedMinutesAgo: 0,
            }),
          `Retrying "${focusedNode.title}".`,
          true
        );
        return;
      }
      if (command === 'steer') {
        if (!focusedNode || !rawArg) {
          showToast('Pick a chat, then: /steer <instruction>');
          return;
        }
        sendToNode(focusedNode, `[STEER] ${rawArg}`, laneSettings);
        showToast(`Steered "${focusedNode.title}".`);
        return;
      }
      if (command === 'queue') {
        if (!focusedNode || !rawArg) {
          showToast('Pick a chat, then: /queue <prompt>');
          return;
        }
        const newId = newChatId();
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
        commitOverlay((prev) => addWorkNodeInOverlay(prev, queuedNode), `Queued "${queuedNode.title}".`, true);
        return;
      }
      if (command === 'diff') {
        if (focusedNode) {
          setInspectedNodeId(focusedNode.id);
          setCheckpointFor(focusedNode.id);
        } else {
          showToast('Pick a chat to see its changes.');
        }
        return;
      }
      if (command === 'rename') {
        if (!rawArg || !focusedNode) {
          showToast('Usage: select a chat, then /rename <new title>');
          return;
        }
        commitOverlay((prev) => patchWorkNodeInOverlay(prev, focusedNode.id, { title: rawArg }), `Renamed to "${rawArg}".`, true);
        if (!focusedNode.source && !focusedNode.isCollapsedStack) {
          void apiFetch('/api/rat/cli-action', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'rename', title: rawArg, project: focusedNode.repoId, chatId: focusedNode.id }),
          }).catch(() => {});
        }
        return;
      }
      if (command === 'shelve') {
        if (focusedNode) handleShelveNode(focusedNode);
        return;
      }
      if (command === 'pin') {
        if (focusedNode) {
          commitOverlay((prev) => patchWorkNodeInOverlay(prev, focusedNode.id, { status: 'pinned', step: 'you' }), `Pinned "${focusedNode.title}".`, true);
        }
        return;
      }
      if (command === 'projects' || command === 'help') {
        if (command === 'projects') {
          appendCliLog(
            '/projects',
            `${workspace.repos.length} repositories discovered`,
            workspace.repos.map((r) => `${r.repoId} (${r.nodes.length} chats)`).join('\n')
          );
        }
        setCliDrawerTab('console');
        setCliDrawerOpen(true);
        return;
      }
      if (command === 'handoff' || command === 'compact' || command === 'trim' || command === 'undo') {
        if (!focusedNode || focusedNode.source || focusedNode.isCollapsedStack) {
          showToast(`Open a RAT chat first: /${command} acts on that chat.`);
          return;
        }
        const url =
          command === 'trim'
            ? '/api/rat-core/trim'
            : command === 'undo'
              ? '/api/rat/chat/undo'
              : '/api/rat-core/handoff';
        try {
          const res = await apiFetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ project: focusedNode.repoId, chatId: focusedNode.id }),
          });
          const data = (await res.json().catch(() => ({}))) as {
            ok?: boolean;
            summary?: string;
            reason?: string;
            error?: string;
            saved?: number;
            files?: string[];
            tokens_before?: number;
            tokens_after?: number;
          };
          const ok = res.ok && data.ok === true;
          const msg = !ok
            ? data.reason || data.error || `/${command} failed.`
            : command === 'trim'
              ? (data.saved ?? 0) > 0
                ? `Trimmed ${data.saved} tokens.`
                : 'Chat already clean.'
              : command === 'undo'
                ? `Undid last turn: ${(data.files ?? []).join(', ') || 'no files'}.`
                : `Handoff done (${data.tokens_before ?? 0} → ${data.tokens_after ?? 0} tokens).`;
          appendCliLog(rawInput, msg, JSON.stringify(data, null, 2), ok);
          showToast(msg);
        } catch {
          if (command === 'handoff' || command === 'compact') void handleSmartHandoff(focusedNode);
          else showToast(`/${command} failed: backend offline.`);
        }
        return;
      }
      if (command === 'status' || command === 'vitals' || command === 'efficiency' || command === 'history') {
        try {
          const res = await apiFetch(`/api/rat/exec?cmd=${encodeURIComponent(command)}`);
          const data = (await res.json().catch(() => ({}))) as { ok?: boolean; output?: string; error?: string };
          appendCliLog(`/${command}`, `rat ${command}`, data.output || data.error || '', Boolean(data.ok !== false));
        } catch {
          appendCliLog(`/${command}`, 'Offline', 'Could not reach backend.', false);
        }
        setCliDrawerTab('console');
        setCliDrawerOpen(true);
        return;
      }

      const mappedAction = command === 'health' ? 'doctor' : command === 'ps' ? 'jobs' : command;
      const boolValue = args[0]?.toLowerCase() === 'on' ? true : args[0]?.toLowerCase() === 'off' ? false : null;
      const numericBudget = mappedAction === 'budget' && args[0] !== undefined ? Number(args[0]) : undefined;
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
        appendCliLog(rawInput, `Unknown or offline CLI command: /${command}`, 'Open Console tab for commands.', false);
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
      handleOpenSplitForNode,
      handleShelveNode,
      handleSmartHandoff,
      inspectedNode,
      laneSettings,
      onChangeOverlay,
      selectedAgent,
      selectedNodes,
      sendToNode,
      showToast,
      workspace.repos,
    ]
  );

  // --- Prompt Dock Submit & Pin Note ---
  const handleSubmitDraft = useCallback(
    (draft: string) => {
      const text = draft.trim();
      const imgPrefix = dockImages.map((img) => img.path).join('\n');
      const raw = [imgPrefix, text].filter(Boolean).join('\n\n');
      if (!raw || !reachable) return;

      if (text.startsWith('/') && dockImages.length === 0) {
        void handleRunSlashCommand(text);
        return;
      }

      const targetChat = inspectedNode ?? toHomeChat;
      if (targetChat) {
        const convId = sendToNode(targetChat, raw, laneSettings);
        if (!inspectedNode) setInspectedNodeId(targetChat.id);
        commitOverlay(
          (prev) =>
            patchWorkNodeInOverlay(prev, targetChat.id, {
              status: 'running',
              step: 'do',
              needsYouQuestion: null,
              conversationId: convId,
              updatedMinutesAgo: 0,
            }),
          undefined,
          false
        );
        setDockImages([]);
        setSelectedMode((m) => modeAfterSend(m));
        return;
      }

      if (singleSelectedNeedsYou) {
        handleResolveNeedsYou(singleSelectedNeedsYou, raw);
        setDockImages([]);
        return;
      }

      const task = mapPartLabel && selectedNodes.length === 0 ? `[${mapPartLabel}] ${raw}` : raw;
      const parentNodes = selectedNodes;
      const parentIds = parentNodes.map((p) => p.id);
      const newId = newChatId();
      const title = deriveCleanNodeTitle(task);
      const summary = deriveDistilledSummary(task);
      const prompt = buildWorkNodeHandoffPrompt({
        repoId: activeRepo.repoId,
        prompt: task,
        parents: parentNodes,
      });

      const convId = onDispatchWorkStep({
        repoId: activeRepo.repoId,
        chatId: newId,
        title,
        prompt,
        beside: parentIds,
        ...laneSettings,
      });

      const nextNode: WorkNode = {
        id: newId,
        repoId: activeRepo.repoId,
        parentIds,
        title,
        summary,
        status: 'running',
        step: 'do',
        agent: selectedAgent,
        files: [],
        rawInput: task,
        conversationId: convId,
        updatedMinutesAgo: 0,
        createdOrder: activeRepo.nodes.length + 1,
      };
      commitOverlay((prev) => addWorkNodeInOverlay(prev, nextNode), undefined, false);
      if (hexFocusNode && hexFocusNode.id !== MAP_ROOT) {
        setSentFrom((prev) => {
          const next = { ...prev, [newId]: hexFocusNode.id };
          writeLocal(SENT_FROM_KEY, JSON.stringify(next));
          return next;
        });
      }
      setDockImages([]);
      setNewChatIn(null);
      setSelectedIds([newId]);
      setInspectedNodeId(newId);
      setSelectedMode((m) => modeAfterSend(m));
    },
    [
      activeRepo.nodes.length,
      activeRepo.repoId,
      commitOverlay,
      dockImages,
      handleResolveNeedsYou,
      handleRunSlashCommand,
      hexFocusNode,
      inspectedNode,
      laneSettings,
      mapPartLabel,
      onDispatchWorkStep,
      reachable,
      selectedAgent,
      selectedNodes,
      sendToNode,
      singleSelectedNeedsYou,
      toHomeChat,
    ]
  );

  const handlePinNote = useCallback(
    (draft: string) => {
      const text = draft.trim();
      if (!text) return;
      const newId = `note-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
      const noteNode: WorkNode = {
        id: newId,
        repoId: activeRepo.repoId,
        parentIds: selectedNodes.map((n) => n.id),
        title: deriveCleanNodeTitle(text, 'Pinned note'),
        summary: deriveDistilledSummary(text) || text,
        status: 'pinned',
        step: 'you',
        agent: 'note',
        files: [],
        rawInput: text,
        updatedMinutesAgo: 0,
        createdOrder: activeRepo.nodes.length + 1,
      };
      commitOverlay((prev) => addWorkNodeInOverlay(prev, noteNode), 'Pinned note.', true);
    },
    [activeRepo.nodes.length, activeRepo.repoId, commitOverlay, selectedNodes]
  );

  const getDockButtonState = useCallback(
    (draft: string): DockButtonState => {
      const d = describeDockButton({
        draft,
        action: nextAction,
        busy: nextActionHook.busy,
        questionNodeId: answeredNode?.id ?? null,
        targetNodeId: inspectedNode?.id ?? null,
        activeRepoId: activeRepo.repoId,
        selectedIds: validSelectedIds,
        confirmingKey: confirmingPush ? nextAction?.key ?? null : null,
      });
      return { label: d.label, title: d.title || d.label, disabled: d.disabled };
    },
    [activeRepo.repoId, answeredNode?.id, confirmingPush, inspectedNode?.id, nextAction, nextActionHook.busy, validSelectedIds]
  );

  const handlePressDockButtonWhenEmpty = useCallback(() => {
    if (!nextAction) return;
    if (nextAction.kind === 'push' && !confirmingPush) {
      setConfirmingPush({ command: nextAction.command, upstream: nextAction.upstream });
      return;
    }
    setConfirmingPush(null);
    void nextActionHook.run(nextAction).then((res) => {
      if (res.message) showToast(res.message);
    });
  }, [confirmingPush, nextAction, nextActionHook, showToast]);

  const handleDockExtraKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
      if (confirmingPush && e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        handlePressDockButtonWhenEmpty();
        return true;
      }
      return false;
    },
    [confirmingPush, handlePressDockButtonWhenEmpty]
  );

  // --- Mention candidates ---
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
      out.push({
        id: `chat:${n.id}`,
        kind: 'chat',
        label: n.title,
        value: n.id,
        subtitle: n.status,
      });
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
    if (!nodeA || !nodeB) return null;
    return { nodeA, nodeB };
  }, [activeRepo.nodes, pendingMergePair]);

  // Measure dock height only when dock mount/unmount conditions change (avoids forced reflow on every render).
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
  }, [resolvedCollisionPair, resolvedPendingMerge, showPicker]);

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
          setInspectedNodeId(null);
          if (activeRepo.repoId === '_inbox' || activeRepo.repoId === 'Github') {
            const first = workspace.repos.find((r) => r.repoId !== '_inbox' && r.repoId !== 'Github');
            if (first) setActiveRepoId(first.repoId);
          }
          switchMapView('chats');
        } else if (entry.commandId === 'view_files') {
          setInspectedNodeId(null);
          setSelectedIds([]);
          setPickedFilePath(null);
          setPickedPartId(null);
          setHexResetTick((n) => n + 1);
          if (activeRepo.repoId === '_inbox' || activeRepo.repoId === 'Github') {
            const first = workspace.repos.find((r) => r.repoId !== '_inbox' && r.repoId !== 'Github');
            if (first) setActiveRepoId(first.repoId);
          }
          switchMapView('files');
        } else if (entry.commandId === 'view_inbox') {
          handleSelectRepo('_inbox');
        } else if (entry.commandId === 'toggle_theme') {
          const cur = readTheme(window.localStorage);
          applyTheme(cur === 'dark' ? 'light' : 'dark');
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
        if (entry.repoId !== activeRepo.repoId) setActiveRepoId(entry.repoId);
        handleOpenCollision(entry.collision);
        return;
      }
      if (entry.nodeId) {
        setInspectedShelvedKey(null);
        setActiveCollision(null);
        setSelectedIds([entry.nodeId]);
        if (entry.repoId !== activeRepo.repoId) setActiveRepoId(entry.repoId);
        setInspectedNodeId(entry.nodeId);
      }
    },
    [activeRepo.repoId, handleOpenCollision, handleSelectRepo, switchMapView, workspace.repos]
  );

  // --- Global Keyboard Shortcuts (Q / WeaponWheel removed!) ---
  const toggleSidebar = useCallback(() => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      writeLocal(SIDEBAR_KEY, next ? '1' : '0');
      return next;
    });
  }, []);

  const readTarget = currentWikiTarget(reading);
  const stopReading = useCallback(() => setReading(createWikiHistory()), []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inTextInput =
        Boolean(target) &&
        (target!.tagName === 'INPUT' || target!.tagName === 'TEXTAREA' || target!.isContentEditable);

      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        toggleSidebar();
        return;
      }

      if (e.altKey && !e.metaKey && !e.ctrlKey && !e.isComposing && triageQueue.items.length > 0) {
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
        setInspectedNodeId(null);
        switchMapView('chats');
      } else if (action === 'view_files') {
        e.preventDefault();
        setInspectedNodeId(null);
        switchMapView('files');
      } else if (action === 'view_inbox') {
        e.preventDefault();
        handleSelectRepo('_inbox');
      } else if (action === 'shortcuts_help') {
        e.preventDefault();
        setShortcutsOpen(true);
      } else if (action === 'escape') {
        if (artifactViewer) setArtifactViewer(null);
        else if (contextMenu) setContextMenu(null);
        else if (quickSwitcherOpen) setQuickSwitcherOpen(false);
        else if (shortcutsOpen) setShortcutsOpen(false);
        else if (cliDrawerOpen) setCliDrawerOpen(false);
        else if (readTarget) stopReading();
        else if (pendingMergePair) setPendingMergePair(null);
        else if (activeCollision) setActiveCollision(null);
        else if (inspectedShelvedKey) setInspectedShelvedKey(null);
        else if (inspectedNodeId) {
          setInspectedNodeId(null);
          setSplitDrafts(null);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    activeCollision,
    artifactViewer,
    cliDrawerOpen,
    contextMenu,
    handleOpenTriageItem,
    handleSelectRepo,
    inspectedNodeId,
    inspectedShelvedKey,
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

  // --- First Task Card pick ---
  const pickFirstTask = useCallback(
    (task: FirstTask) => {
      setSelectedMode(task.mode);
      pushExternalDraft(task.prompt, false);
    },
    [pushExternalDraft]
  );

  // --- Out-of-turns notice ---
  const dryState = useMemo(() => outOfTurns(usage, selectedAgent, new Date()), [selectedAgent, usage]);
  const dryNotice = dryState ? (
    <OutOfTurnsNotice
      dry={dryState}
      onSwitch={(nextAgent) => {
        setSelectedAgent(nextAgent);
        setSelectedModel('');
      }}
    />
  ) : null;

  // --- Checkpoint Slot ---
  const renderCheckpoint = useCallback(
    (node: WorkNode) => (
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
              <span className="text-[12.5px] font-medium text-[var(--ink)]">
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
                          prev ? prev.map((it, i) => (i === idx ? { ...it, title: val } : it)) : prev
                        );
                      }}
                      placeholder="Subtask title"
                      className="w-full rounded-[5px] border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-[12.5px] font-medium text-[var(--ink)] outline-none focus:border-[var(--accent)]"
                    />
                    <input
                      type="text"
                      aria-label={`Subtask ${idx + 1} prompt`}
                      value={draft.prompt}
                      onChange={(e) => {
                        const val = e.target.value;
                        setSplitDrafts((prev) =>
                          prev ? prev.map((it, i) => (i === idx ? { ...it, prompt: val } : it)) : prev
                        );
                      }}
                      placeholder="Prompt sent to worker"
                      className="w-full rounded-[5px] border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-[12.5px] text-[var(--ink-secondary)] outline-none focus:border-[var(--accent)]"
                    />
                  </div>
                  <button
                    type="button"
                    aria-label="Remove subtask"
                    onClick={() =>
                      setSplitDrafts((prev) => (prev ? prev.filter((_, i) => i !== idx) : prev))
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
                  setSplitDrafts((prev) => [...(prev ?? []), { title: 'New subtask', prompt: '' }])
                }
                className="text-[12.5px] text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
              >
                + Add task
              </button>
              <button
                type="button"
                data-testid="spawn-split-btn"
                onClick={() => handleSpawnSplitTasks(node, splitDrafts)}
                className="rounded-[6px] bg-[var(--btn-primary)] px-3 py-1 text-[12.5px] font-medium text-[var(--btn-primary-ink)] hover:opacity-90 cursor-pointer"
              >
                Spawn {splitDrafts.length} tasks
              </button>
            </div>
          </div>
        )}
      </CheckpointItem>
    ),
    [
      assistBusy,
      checkpointFor,
      copyNodeMarkdown,
      exportNodeMarkdown,
      handleAiSplitNode,
      handleOpenSplitForNode,
      handleRunSlashCommand,
      handleSmartHandoff,
      handleSpawnSplitTasks,
      loadedLogs,
      splitDrafts,
    ]
  );

  const openChatMoreMenu = useCallback(
    (e: ReactMouseEvent<HTMLButtonElement>, node: WorkNode) => {
      const r = e.currentTarget.getBoundingClientRect();
      setContextMenu({
        x: r.left,
        y: r.bottom + 4,
        header: node.title,
        items: [
          { id: 'retry', label: 'Retry', onSelect: () => void handleRunSlashCommand('/retry') },
          { id: 'handoff', label: 'Handoff context', onSelect: () => void handleSmartHandoff(node) },
          ...(isHomeOpen
            ? []
            : [
                {
                  id: 'pin',
                  label: pinnedChats.includes(node.id) ? 'Unpin chat' : 'Pin chat',
                  dividerBefore: true,
                  onSelect: () => togglePinChat(node.id),
                },
                { id: 'rename', label: 'Rename', onSelect: () => renameNode(node) },
              ]),
          { id: 'copy', label: 'Copy markdown', onSelect: () => copyNodeMarkdown(node) },
          { id: 'export', label: 'Export .md', onSelect: () => exportNodeMarkdown(node) },
          ...(!isSettledStatus(node.status)
            ? [{ id: 'done', label: 'Mark done', dividerBefore: true, onSelect: () => handleMarkNodeDone(node) }]
            : []),
          ...(isHomeOpen
            ? []
            : [
                { id: 'shelve', label: 'Shelve', dividerBefore: isSettledStatus(node.status), onSelect: () => handleShelveNode(node) },
                { id: 'bin', label: 'Bin (soft)', onSelect: () => handleBinNode(node) },
                { id: 'delete', label: 'Move to Trash…', danger: true, dividerBefore: true, onSelect: () => hardDeleteNode(node) },
              ]),
        ],
      });
    },
    [
      copyNodeMarkdown,
      exportNodeMarkdown,
      handleBinNode,
      handleMarkNodeDone,
      handleRunSlashCommand,
      handleShelveNode,
      handleSmartHandoff,
      hardDeleteNode,
      isHomeOpen,
      pinnedChats,
      renameNode,
      togglePinChat,
    ]
  );

  // --- Shared callbacks for Left Rail ---
  const inboxRepo = useMemo(
    () => workspace.repos.find((r) => r.repoId === '_inbox') ?? null,
    [workspace.repos]
  );
  const showInboxRow = Boolean(inboxRepo && (!hiddenRepos.includes('_inbox') || showHiddenRepos));
  const inboxCount = classifiedByRepo.get('_inbox')?.foregroundNodes.length ?? inboxRepo?.nodes.length ?? 0;

  const handleOpenControls = useCallback(() => {
    setCliDrawerTab('session');
    setCliDrawerOpen(true);
  }, []);

  const handleOpenProjectPicker = useCallback(() => {
    setPicking(true);
    setMobileRailOpen(false);
  }, []);

  const handleSelectActiveSearchHit = useCallback((repoId: string, nodeId: string) => {
    setSearchQuery('');
    setInspectedShelvedKey(null);
    setActiveRepoId(repoId);
    setSelectedIds([nodeId]);
    setInspectedNodeId(nodeId);
  }, []);

  const handleSelectArchiveSearchHit = useCallback((repoId: string, key: string) => {
    setSearchQuery('');
    setActiveRepoId(repoId);
    setInspectedNodeId(null);
    setInspectedShelvedKey(key);
  }, []);

  const handleRestoreSearchHit = useCallback(
    (key: string) => {
      setSearchQuery('');
      handleRestoreShelvedKey(key);
    },
    [handleRestoreShelvedKey]
  );

  const handleInboxContextMenu = useCallback(
    (e: ReactMouseEvent<HTMLButtonElement>) => {
      e.preventDefault();
      e.stopPropagation();
      const name = plateTitles['_inbox'] || 'Inbox';
      setContextMenu({
        x: e.clientX,
        y: e.clientY,
        header: name,
        items: [
          { id: 'open', label: 'Open Inbox', onSelect: () => handleSelectRepo('_inbox') },
          { id: 'rename', label: 'Rename', onSelect: () => renamePlate('_inbox', name) },
          { id: 'hide', label: 'Hide', dividerBefore: true, onSelect: () => toggleHideRepo('_inbox', true) },
        ],
      });
    },
    [handleSelectRepo, plateTitles, renamePlate, toggleHideRepo]
  );

  const railSharedProps = {
    isSample: workspace.source === 'sample',
    hasRealLiveProjects,
    onExitSamplePreview: useCallback(() => setPreviewSample(false), []),
    onToggleSidebar: toggleSidebar,
    searchQuery,
    onSearchQueryChange: setSearchQuery,
    onOpenQuickSwitcher: useCallback(() => setQuickSwitcherOpen(true), []),
    activeSearchHits: searchResults.activeHits,
    deepArchiveSearchHits,
    onSelectActiveSearchHit: handleSelectActiveSearchHit,
    onSelectArchiveSearchHit: handleSelectArchiveSearchHit,
    onRestoreArchiveSearchHit: handleRestoreSearchHit,
    waitingItems,
    inspectedNodeId,
    onOpenTriageItem: handleOpenTriageItem,
    onUntangleGraph: handleUntangleGraph,
    showInboxRow,
    inboxActive: activeRepo.repoId === '_inbox',
    inboxDisplayName: plateTitles['_inbox'] || 'Inbox',
    inboxCount,
    onSelectInbox: useCallback(() => handleSelectRepo('_inbox'), [handleSelectRepo]),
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
    onToggleQuietPlates: useCallback(() => setShowQuietPlates((v) => !v), []),
    hiddenProjectsCount: workspace.repos.filter((r) => hiddenRepos.includes(r.repoId)).length,
    showHiddenRepos,
    onToggleHiddenRepos: useCallback(() => setShowHiddenRepos((v) => !v), []),
    liveAvailable,
    onOpenProjectPicker: handleOpenProjectPicker,
    olderArchiveEntries,
    showArchivedChats,
    onToggleArchivedChats: useCallback(() => setShowArchivedChats((v) => !v), []),
    onOpenArchivedEntry: useCallback((key: string) => {
      setInspectedNodeId(null);
      setInspectedShelvedKey(key);
    }, []),
    usage,
    activePool: selectedAgent,
    onRefreshUsage,
    binnedItems,
    binnedDrawerOpen,
    onToggleBinnedDrawer: useCallback(() => setBinnedDrawerOpen((v) => !v), []),
    onCloseBinnedDrawer: useCallback(() => setBinnedDrawerOpen(false), []),
    onUnbinItem: handleUnbinItem,
    noWorkYet: workspace.totalCounts.turns === 0 && visibleRepoNodes.length === 0,
    totalTurns: workspace.totalCounts.turns,
    onOpenControls: handleOpenControls,
    onOpenSettings,
  };

  // --- Map callbacks (stable for memoized HexMap / ChatOrbitView) ---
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
    if (pastKey) {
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

  const stoppableNode = inspectedNode?.status === 'running' ? inspectedNode : selectedNodes.length === 1 && selectedNodes[0].status === 'running' ? selectedNodes[0] : null;
  const fullViewportWidth = canvasSize.width + (sidebarCollapsed ? 0 : RAIL_W);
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
    const leftOffset = sidebarCollapsed ? 0 : RAIL_W;
    if (chatExpanded) {
      const showRightRail = fullViewportWidth >= 1500;
      const reservedRight = showRightRail ? DEEP_CHAT_CARD_W + deepChatStage.rightInset * 2 : 0;
      const avail = Math.max(420, fullViewportWidth - leftOffset - reservedRight);
      const panelWidth = showRightRail ? Math.min(avail, 976) : avail;
      const panelLeft = leftOffset + Math.max(0, Math.round((avail - panelWidth) / 2));
      return {
        left: `${panelLeft}px`,
        width: `${panelWidth}px`,
        right: 'auto',
        paddingInline: '24px',
      };
    }
    return {
      left: `${leftOffset + deepChatStage.chatLeft}px`,
      width: `${deepChatStage.chatWidth}px`,
      right: 'auto',
    };
  }, [
    chatExpanded,
    deepChatStage.chatLeft,
    deepChatStage.chatWidth,
    deepChatStage.rightInset,
    fullViewportWidth,
    inspectedNode,
    sidebarCollapsed,
  ]);

  return (
    <div
      ref={workspaceContainerRef}
      className="relative flex h-full min-h-0 flex-1 overflow-hidden bg-[var(--bg)] text-[var(--ink)]"
    >
      {/* Desktop Single Left Rail */}
      {!sidebarCollapsed && <WorkspaceLeftRail {...railSharedProps} />}

      {/* Mobile Slide-Over Rail */}
      {mobileRailOpen && (
        <WorkspaceLeftRail
          {...railSharedProps}
          mobileOpen
          onCloseMobile={() => setMobileRailOpen(false)}
        />
      )}

      {/* Main Cosmic Canvas Area */}
      <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden">
        <div
          ref={canvasHostRef}
          className="relative min-h-0 flex-1 overflow-hidden bg-[var(--bg)]"
          onClick={() => {
            setContextMenu(null);
            setBinnedDrawerOpen(false);
          }}
        >
          {/* Floating Sidebar Toggle (when collapsed on desktop, or always on mobile) */}
          <button
            type="button"
            aria-label="Show sidebar"
            data-testid="sidebar-expand-btn"
            onClick={() => {
              if (window.innerWidth < 768) setMobileRailOpen(true);
              else toggleSidebar();
            }}
            className={`absolute top-3.5 left-4 z-30 flex h-8 w-8 items-center justify-center rounded-[7px] border border-[var(--border)] bg-[var(--bg)] text-[var(--ink-secondary)] hover:text-[var(--ink)] cursor-pointer ${
              sidebarCollapsed ? 'flex' : 'md:hidden'
            }`}
          >
            <PanelLeftOpen className="h-4 w-4" />
          </button>

          {/* Top-Left Project Breadcrumb on Canvas */}
          {!inspectedNode && !inspectedShelvedItem && !showPicker && (showMap || showInboxSky) && (
            <nav
              aria-label="Project breadcrumb"
              data-testid="canvas-project-breadcrumb"
              onPointerDown={(e) => e.stopPropagation()}
              className={`pointer-events-auto absolute top-3.5 z-30 flex h-8 max-w-[min(360px,calc(100vw-240px))] items-center gap-1.5 rounded-[7px] border border-[var(--border)] bg-[var(--bg)] px-2.5 text-[12.5px] shadow-[0_1px_2px_rgba(20,20,19,0.05)] ${
                sidebarCollapsed ? 'left-14' : 'left-14 md:left-4'
              }`}
            >
              <button
                type="button"
                data-testid="canvas-breadcrumb-projects"
                title="All projects (Universe)"
                onClick={() => handleSelectRepo('Github')}
                className="shrink-0 text-[var(--muted)] hover:text-[var(--ink)] hover:underline cursor-pointer"
              >
                Projects
              </button>
              <span aria-hidden="true" className="text-[var(--muted)]">
                ›
              </span>
              <span className="min-w-0 truncate font-medium text-[var(--ink)]">
                {activeRepoName}
              </span>
              {repoRunningCount > 0 && (
                <span
                  title={`${repoRunningCount} running`}
                  className="ml-0.5 inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--accent)]/14 px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-[var(--accent)] tabular-nums"
                >
                  <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-[var(--accent)] animate-pulse" />
                  {repoRunningCount}
                </span>
              )}
              {repoNeedsYouCount > 0 && (
                <span
                  title={`${repoNeedsYouCount} need your answer`}
                  className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--warning)]/16 px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-[var(--warning)] tabular-nums"
                >
                  ?{repoNeedsYouCount}
                </span>
              )}
            </nav>
          )}

          {/* UNIVERSE VIEW (Projects Solar System — GithubMetaMap removed) */}
          {showUniverse && (
            <ErrorBoundary compact scopeLabel="Universe">
              <Suspense fallback={null}>
                <UniverseView
                  root={chatTree.root}
                  room={mapRoom}
                  onEnter={(proj) => handleSelectRepo(proj.repoId)}
                  onOpenChat={(chat) => {
                    if (chat.node) {
                      setActiveRepoId(chat.repoId);
                      handleOpenChatFromMap(chat.node.id, chat.pastKey);
                    }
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

          {/* PROJECT MAP (TRUE UNMOUNT when a chat is open!) */}
          {showMap && (
            <div className="absolute inset-0 cursor-default">
              {graphView === 'files' ? (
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
                  <ChatOrbitView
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
                    onPreviewFile={(fp, owner) =>
                      setArtifactViewer({
                        filePath: fp,
                        project: activeRepo.repoId,
                        diffText: owner.diff || loadedLogs[owner.id]?.latestDiff,
                      })
                    }
                    onForkChat={handleOrbitFork}
                    onStopChat={handleOrbitStop}
                    onResolveConflict={(fp) => handleResolveSharedFile(fp)}
                  />
                </ErrorBoundary>
              )}
            </div>
          )}

          {/* INBOX CONSTELLATION SKY (TRUE UNMOUNT when a chat is open!) */}
          {showInboxSky && (
            <div className="absolute inset-0 cursor-default">
              <ErrorBoundary compact scopeLabel="Inbox">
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
            </div>
          )}

          {/* Lightweight starfield backdrop when a chat is open */}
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

          {/* First Task Card (empty project) */}
          {showFirstTask && (
            <FirstTaskCard
              project={activeRepo.repoId}
              onPick={pickFirstTask}
              earlierChats={repoAntiClutter.allShelvedItems.length}
              onShowEarlier={() => setShowArchivedChats(true)}
            />
          )}

          {/* First-Run / Add Project Picker */}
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
              onCancel={hasRealLiveProjects || previewSample ? () => setPicking(false) : undefined}
              onPreviewSample={() => {
                setPreviewSample(true);
                setPicking(false);
                setActiveRepoId('rat');
              }}
            />
          )}

          {/* Quiet Top-Right Canvas Bar (Chats | Files · Read · Controls · ?) */}
          <div
            onPointerDown={(e) => e.stopPropagation()}
            className={`pointer-events-auto absolute top-3.5 right-4 z-30 items-center gap-2 ${
              inspectedNode && chatIsNarrow ? 'hidden' : 'flex'
            }`}
          >
            {showMap && (
              <div
                role="tablist"
                aria-label="Map mode"
                data-testid="map-mode-switcher"
                className="flex items-center rounded-[8px] border border-[var(--border)] bg-[var(--bg)] p-0.5 text-[12.5px] shadow-[0_1px_2px_rgba(20,20,19,0.05)]"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={graphView === 'chats'}
                  data-testid="mode-chats-orbit-btn"
                  onClick={() => switchMapView('chats')}
                  className={`rounded-[6px] px-2.5 py-1 transition-colors cursor-pointer ${
                    graphView === 'chats'
                      ? 'bg-[var(--bg-hover)] font-medium text-[var(--ink)]'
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
                  disabled={!hexReady && graphView !== 'files'}
                  onClick={() => switchMapView('files')}
                  className={`rounded-[6px] px-2.5 py-1 transition-colors cursor-pointer disabled:opacity-45 ${
                    graphView === 'files'
                      ? 'bg-[var(--bg-hover)] font-medium text-[var(--ink)]'
                      : 'text-[var(--muted)] hover:text-[var(--ink)]'
                  }`}
                >
                  Files
                </button>
              </div>
            )}

            {showMap && (
              <button
                type="button"
                data-testid="field-note-open-btn"
                title={`Read ${activeRepoName} Field Notes`}
                onClick={() =>
                  setReading((prev) => pushWikiTarget(prev, { kind: 'project', repoId: activeRepo.repoId }))
                }
                className="rounded-[7px] border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[12.5px] text-[var(--ink-secondary)] hover:text-[var(--ink)] cursor-pointer"
              >
                Notes
              </button>
            )}

            <button
              type="button"
              data-testid="top-controls-btn"
              onClick={handleOpenControls}
              className="rounded-[7px] border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[12.5px] text-[var(--ink-secondary)] hover:text-[var(--ink)] cursor-pointer"
            >
              Controls
            </button>

            <button
              type="button"
              aria-label="Keyboard shortcuts"
              title="Keyboard shortcuts (?)"
              onClick={() => setShortcutsOpen(true)}
              className="flex h-7 w-7 items-center justify-center rounded-[7px] border border-[var(--border)] bg-[var(--bg)] font-mono text-[12px] text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
            >
              ?
            </button>
          </div>

          {/* Subtle Toast */}
          {toast && (
            <div
              role="status"
              data-testid="workgraph-toast"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
              className="pointer-events-auto absolute top-14 right-4 z-50 flex items-center gap-3 rounded-[7px] border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-[12.5px] text-[var(--ink)] shadow-[0_4px_14px_rgba(20,20,19,0.08)]"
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

          {/* Universal Floating Bottom Prompt Dock (isolated localDraft state) */}
          {!resolvedCollisionPair && !resolvedPendingMerge && !showPicker && (
            <WorkspacePromptDock
              ref={dockHandleRef}
              draftKey={draftKey}
              externalDraft={externalDraft}
              undelivered={dockUndelivered}
              onConsumeUndelivered={() => setDockUndelivered(null)}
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
              onCancelConfirmingPush={() => setConfirmingPush(null)}
              triagePosition={Math.max(0, triageQueue.currentIndex) + 1}
              triageTotal={triageQueue.items.length}
              triagePrev={triageQueue.prev}
              triageNext={triageQueue.next}
              onJumpToTriageItem={handleOpenTriageItem}
              onResolveNeedsYou={handleResolveNeedsYou}
              onOpenAnsweredChat={(n) => {
                setInspectedShelvedKey(null);
                setInspectedNodeId(n.id);
              }}
              onReviewAnsweredDiff={(n) => {
                setInspectedShelvedKey(null);
                setInspectedNodeId(n.id);
                setCheckpointFor(n.id);
              }}
              onCloseInspectedOrSelection={() => {
                if (inspectedNode) {
                  setInspectedNodeId(null);
                  setSplitDrafts(null);
                } else {
                  setSelectedIds([]);
                }
              }}
              onClearDomain={() => {}}
              onOpenMerge={handleOpenBranchMerge}
              onGroupSelected={() => handleGroupSelectedNodes()}
              onClearSelection={() => setSelectedIds([])}
              onSplitNode={handleOpenSplitForNode}
              onOpenNodeChat={(n) => setInspectedNodeId(n.id)}
              onInspectNode={(n) => {
                setInspectedNodeId(n.id);
                setCheckpointFor(n.id);
              }}
              onToggleHomeOrNewChat={() => setNewChatIn(toHomeChat ? activeRepo.repoId : null)}
              attachments={dockImages}
              uploadingImage={uploadingImage}
              onAttachFiles={handleAttachDockImages}
              onRemoveAttachment={handleRemoveAttachment}
              dryNotice={dryNotice}
              mentionCandidatesPool={mentionCandidatesPool}
              reachable={reachable}
              stoppable={Boolean(stoppableNode && onStopTurn)}
              onStopTurn={() => {
                if (stoppableNode) onStopTurn?.(stoppableNode.id);
              }}
              onSubmitDraft={handleSubmitDraft}
              onRunSlashCommand={handleRunSlashCommand}
              onPinNote={handlePinNote}
              onPressDockButtonWhenEmpty={handlePressDockButtonWhenEmpty}
              getDockButtonState={getDockButtonState}
              selectedAgent={selectedAgent}
              selectedModel={selectedModel}
              selectedMode={selectedMode}
              selectedEffort={selectedEffort}
              onChangeMode={setSelectedMode}
              onChangeSetup={(next: PickedSetup) => {
                setSelectedAgent(next.agent);
                setSelectedModel(next.model);
                setSelectedEffort(next.effort);
              }}
              onOpenLoadout={() => {
                setCliDrawerTab('routing');
                setCliDrawerOpen(true);
              }}
              modelPickerOpen={modelPickerOpen}
              onToggleModelPicker={() => setModelPickerOpen((v) => !v)}
              onCloseModelPicker={() => setModelPickerOpen(false)}
              onExtraKeyDown={handleDockExtraKeyDown}
            />
          )}
        </div>
      </div>

      {/* Deep Chat Sheet (Unified CosmicChatInspectorRail on desktop >= 768px) */}
      {inspectedNode && (
        <Suspense fallback={null}>
          <DeepChatSheet
            node={inspectedNode}
            repoId={activeRepo.repoId}
            repoLabel={activeRepoName}
            cachedLog={loadedLogs[inspectedNode.id]}
            keptTurns={keptTurns[inspectedNode.id]}
            turnNote={turnNotes[inspectedNode.id]}
            sidebarCollapsed={sidebarCollapsed}
            chatIsNarrow={chatIsNarrow}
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
            checkpointSlot={renderCheckpoint(inspectedNode)}
            onOpenMoreMenu={openChatMoreMenu}
            onToggleExpanded={() => setChatExpanded((v) => !v)}
            onClose={() => {
              setInspectedNodeId(null);
              setSplitDrafts(null);
            }}
            onFreshChat={() => void handleSmartHandoff(inspectedNode)}
            onForkFromTurn={handleForkFromTurn}
            onStopTurn={onStopTurn}
            onApplyGraphActions={applyGraphChatActions}
            onOpenArtifact={(target) => setArtifactViewer(target)}
            onJumpToNode={(target) => {
              setSelectedIds([target.id]);
              setInspectedNodeId(target.id);
            }}
            getHoverProps={readOnRest}
            onOpenFileInMap={
              activeRepo.repoId !== '_inbox'
                ? (fp) => {
                    setInspectedNodeId(null);
                    setSplitDrafts(null);
                    setPickedFilePath(fp);
                    switchMapView('files');
                  }
                : undefined
            }
            onOpenFilesMap={
              activeRepo.repoId !== '_inbox' && activeRepo.repoId !== 'Github'
                ? () => {
                    setInspectedNodeId(null);
                    setSplitDrafts(null);
                    setPickedFilePath(null);
                    switchMapView('files');
                  }
                : undefined
            }
            onAttachToReply={handleAttachPathToReply}
            onRevealFile={(fp) => void revealFile(fp)}
            onResolveConflict={(sf) => handleResolveSharedFile(sf)}
          />
        </Suspense>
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
            title={inspectedShelvedItem.title || inspectedShelvedItem.entryId}
            about={`${inspectedShelvedItem.source} · ${inspectedShelvedItem.repoId}`}
            messages={loadedArchiveText[inspectedShelvedItem.key]?.messages ?? []}
            text={inspectedShelvedItem.content || loadedArchiveText[inspectedShelvedItem.key]?.content || ''}
            empty={loadedArchiveText[inspectedShelvedItem.key]?.loading ? 'Loading chat…' : 'No transcript stored.'}
            agent={inspectedShelvedItem.source}
            files={inspectedShelvedItem.node?.files.map((f) => f.path) ?? []}
            onClose={() => setInspectedShelvedKey(null)}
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
                    mutateArchive({ action: 'bin', key: inspectedShelvedItem.key });
                    setInspectedShelvedKey(null);
                    showToast(`Binned "${inspectedShelvedItem.title}".`);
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

      {/* Unified CLI Controls & Harness Loops Drawer (truly lazy-loaded on open) */}
      {cliDrawerOpen && (
        <Suspense fallback={null}>
          <CliControlDrawer
            open={cliDrawerOpen}
            initialTab={cliDrawerTab}
            activeMode={selectedMode}
            activeEffort={selectedEffort}
            activeLane={selectedAgent}
            activeModel={selectedModel}
            focusedNodeTitle={inspectedNode?.title ?? (selectedNodes.length === 1 ? selectedNodes[0].title : null)}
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
            onUntangle={handleUntangleGraph}
          />
        </Suspense>
      )}
    </div>
  );
}

export default WorkGraphWorkspace;
