import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { apiFetch } from '../engine/apiToken';
import {
  clampScale,
  computeCenterOnNodeTransform,
  computeFocusNodeTransform,
  computePinchTransform,
  computeResponsiveFitViewport,
  computeZoomAroundPoint,
  exceededPanThreshold,
  GRAPH_MAX_SCALE,
  GRAPH_MIN_SCALE_TOUCH,
  type Point2D,
} from '../engine/graphGestures';
import type { ViewportTransform } from '../engine/graphLayout';
import { buildHarnessDiagnosis, type LineData, type Step } from '../engine/line';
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
  WORK_STEPS,
  WORK_STEP_LABELS,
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
  type UnifiedCanvasLens,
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
import { DomainInspectorDrawer } from './DomainInspectorDrawer';
import { ExpandableFileDiffs } from './ExpandableFileDiffs';
import { GraphMinimap } from './GraphMinimap';
import { MarkdownPreview } from './MarkdownPreview';
import { NeedsYouTriageCard } from './NeedsYouTriageCard';
import { SlashCommandMenu } from './SlashCommandMenu';
import { WorkGraphQuickSwitcher } from './WorkGraphQuickSwitcher';

export interface ChatVitalSession {
  source: 'claude' | 'antigravity';
  contextTokens: number;
  contextLimit: number;
  contextPct: number;
  remainingPct: number;
  compactions: number;
  corrections: number;
  level: 'green' | 'yellow' | 'red';
}

export interface ChatVitalsPayload {
  available: boolean;
  reason?: string;
  sessions: ChatVitalSession[];
  fiveHourLeft: string | null;
  sevenDayLeft: string | null;
}

export interface WorkGraphWorkspaceProps {
  lineData: LineData;
  boardPayloads?: readonly BoardProjectPayload[];
  archiveState?: ArchiveStateData;
  archiveEntries?: readonly ArchiveEntryRecord[];
  onMutateArchiveState?: (mutation: ArchiveStateMutation) => void | Promise<void>;
  conversations: readonly WorkspaceConversation[];
  projects: readonly WorkspaceProject[];
  vitals?: ChatVitalsPayload | null;
  onRefreshVitals?: () => void;
  savedOverlay?: WorkGraphOverlay;
  onChangeOverlay: (overlay: WorkGraphOverlay) => void;
  liveAvailable: boolean;
  loading: boolean;
  onRefresh: (opts?: { light?: boolean }) => void;
  onDispatchWorkStep: (params: {
    repoId: string;
    title: string;
    prompt: string;
    agent: string;
  }) => string;
  onAnswerWorkStep: (node: WorkNode, reply: string) => string;
  onSendNodeChat?: (node: WorkNode, message: string) => string;
  onOpenRawLog: (node: WorkNode) => void;
  onOpenLegacyRuns: () => void;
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

function statusDotColor(status: WorkNode['status']): string {
  switch (status) {
    case 'needs_you':
      return 'var(--accent)';
    case 'red':
      return 'var(--danger)';
    case 'running':
      return 'var(--accent)';
    case 'proven':
      return '#2E6B4E';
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

function vitalColor(level: ChatVitalSession['level']): string {
  if (level === 'red') return 'var(--danger)';
  if (level === 'yellow') return 'var(--warning)';
  return '#2E6B4E';
}

export function WorkGraphWorkspace({
  lineData,
  boardPayloads = [],
  archiveState,
  archiveEntries = [],
  onMutateArchiveState,
  conversations,
  projects,
  vitals,
  onRefreshVitals,
  savedOverlay,
  onChangeOverlay,
  liveAvailable,
  loading,
  onRefresh,
  onDispatchWorkStep,
  onAnswerWorkStep,
  onSendNodeChat,
  onOpenRawLog,
  onOpenLegacyRuns,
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

  const workspace = useMemo(
    () =>
      buildWorkGraphWorkspace({
        sampleRepos: SAMPLE_WORK_GRAPH_REPOS,
        lineData,
        boardPayloads,
        conversations,
        projects,
        liveAvailable,
        overlay,
      }),
    [lineData, boardPayloads, conversations, projects, liveAvailable, overlay]
  );

  const effectiveArchiveEntries = useMemo<readonly ArchiveEntryRecord[]>(
    () => (workspace.source === 'sample' ? SAMPLE_ARCHIVE_ENTRIES : archiveEntries),
    [archiveEntries, workspace.source]
  );

  const [activeRepoId, setActiveRepoId] = useState<string>(
    () => workspace.repos[0]?.repoId ?? 'rat'
  );
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [inspectedNodeId, setInspectedNodeId] = useState<string | null>(null);
  const [inspectedShelvedKey, setInspectedShelvedKey] = useState<string | null>(null);
  const [activeCollision, setActiveCollision] = useState<CollisionRef | null>(null);
  const [canvasLens, setCanvasLens] = useState<UnifiedCanvasLens>('unified');
  const [selectedDomainId, setSelectedDomainId] = useState<string | null>(null);
  const [hoveredDomainId, setHoveredDomainId] = useState<string | null>(null);
  const [capGraphByRepo, setCapGraphByRepo] = useState<Record<string, CapabilityGraphPayload>>({});
  const [projectMapByRepo, setProjectMapByRepo] = useState<Record<string, ProjectMapPayload>>({});
  const [briefLoadingId, setBriefLoadingId] = useState<string | null>(null);
  const [quickSwitcherOpen, setQuickSwitcherOpen] = useState(false);
  const [openGhostAnchor, setOpenGhostAnchor] = useState<string | null>(null);
  const [binnedDrawerOpen, setBinnedDrawerOpen] = useState(false);
  const [loadedArchiveText, setLoadedArchiveText] = useState<
    Record<string, { content: string; loading?: boolean }>
  >({});
  const [inspectorTab, setInspectorTab] = useState<'checkpoint' | 'chat'>('checkpoint');
  const [deepChatDraft, setDeepChatDraft] = useState('');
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
  const [loadedLogs, setLoadedLogs] = useState<Record<string, { messages: WorkNode['rawLog']; latestDiff?: string; loading?: boolean }>>({});
  const [splitDrafts, setSplitDrafts] = useState<SubtaskDraft[] | null>(null);
  const [mobileRailOpen, setMobileRailOpen] = useState(false);
  const [harnessOpen, setHarnessOpen] = useState(false);
  const [promptDraft, setPromptDraft] = useState('');
  const [selectedAgent, setSelectedAgent] = useState<CliLane>('claude');
  const [selectedMode, setSelectedMode] = useState<CliMode>('build');
  const [selectedEffort, setSelectedEffort] = useState<CliEffort>('high');
  const [selectedModel, setSelectedModel] = useState<string>('');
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
  const promptInputRef = useRef<HTMLTextAreaElement | null>(null);
  const deepChatInputRef = useRef<HTMLTextAreaElement | null>(null);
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

  const activeRepo: RepoWorkGraph = useMemo(() => {
    return (
      workspace.repos.find((r) => r.repoId === activeRepoId) ??
      workspace.repos[0] ?? {
        repoId: 'rat',
        counts: workspace.totalCounts,
        nodes: [],
      }
    );
  }, [activeRepoId, workspace.repos, workspace.totalCounts]);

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
    return fallbackCapabilityGraph;
  }, [activeRepo.repoId, capGraphByRepo, fallbackCapabilityGraph]);

  const dagLayout = useMemo(
    () =>
      computeDagLayout(
        groupedDisplayNodes,
        mergedPositions,
        userEdgeKeys,
        activeBoardCouplings
      ),
    [activeBoardCouplings, groupedDisplayNodes, mergedPositions, userEdgeKeys]
  );

  const unifiedLayout = useMemo<UnifiedGraphLayout | null>(() => {
    if (canvasLens === 'work' || activeCapabilityGraph.nodes.length === 0) return null;
    return computeUnifiedGraphLayout({
      lens: canvasLens,
      domains: activeCapabilityGraph.nodes,
      domainEdges: activeCapabilityGraph.edges,
      workNodes: groupedDisplayNodes,
      customPositions: mergedPositions,
      userEdgeKeys,
      explicitCouplings: activeBoardCouplings,
    });
  }, [
    activeBoardCouplings,
    activeCapabilityGraph.edges,
    activeCapabilityGraph.nodes,
    canvasLens,
    groupedDisplayNodes,
    mergedPositions,
    userEdgeKeys,
  ]);

  const layout = useMemo(
    () =>
      unifiedLayout
        ? {
            nodes: unifiedLayout.nodes,
            edges: unifiedLayout.edges,
            bounds: unifiedLayout.bounds,
          }
        : dagLayout,
    [dagLayout, unifiedLayout]
  );

  const selectedDomain = useMemo<CapabilityNode | null>(
    () =>
      selectedDomainId
        ? activeCapabilityGraph.nodes.find((d) => d.id === selectedDomainId) ?? null
        : null,
    [activeCapabilityGraph.nodes, selectedDomainId]
  );

  const groupFrames = useMemo(
    () =>
      canvasLens === 'work'
        ? computeCanvasGroupFrames(activeRepoGroups, layout.nodes)
        : [],
    [activeRepoGroups, canvasLens, layout.nodes]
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

  const inspectedNode = useMemo(
    () => (inspectedNodeId ? nodeById.get(inspectedNodeId) ?? null : null),
    [inspectedNodeId, nodeById]
  );

  // 0-token Live Auto-Reload: gently polls lightweight line/vitals + open chat every 30s when enabled & visible
  useEffect(() => {
    if (!liveWatch || !liveAvailable) return;
    const id = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      if (panDragRef.current || nodeDragRef.current || wireDrag) return;
      onRefresh({ light: true });
      if (inspectedNode && !inspectedNode.isCollapsedStack && inspectedNode.status !== 'pinned') {
        const targetId = inspectedNode.id;
        const targetRepo = inspectedNode.repoId;
        void (async () => {
          try {
            const res = await apiFetch(
              `/api/rat/chat?project=${encodeURIComponent(targetRepo)}&chatId=${encodeURIComponent(targetId)}`
            );
            if (!res.ok) return;
            const data = (await res.json()) as {
              available?: boolean;
              messages?: WorkNode['rawLog'];
              latestDiff?: string;
            };
            if (data.available && Array.isArray(data.messages)) {
              setLoadedLogs((prev) => ({
                ...prev,
                [targetId]: {
                  messages: data.messages,
                  latestDiff: data.latestDiff || undefined,
                  loading: false,
                },
              }));
            }
          } catch {
            // Keep existing messages silently during transient reload hiccups.
          }
        })();
      }
    }, 30000);
    return () => window.clearInterval(id);
  }, [inspectedNode, liveAvailable, liveWatch, onRefresh, wireDrag]);

  // Auto-fetch real terminal chat history (0 tokens) whenever a node drawer opens
  useEffect(() => {
    if (!inspectedNode || inspectedNode.isCollapsedStack || inspectedNode.status === 'pinned') return;
    if (inspectedNode.rawLog && inspectedNode.rawLog.length > 0) return;
    if (loadedLogs[inspectedNode.id]) return;
    if (!liveAvailable) return;

    const targetId = inspectedNode.id;
    const targetRepo = inspectedNode.repoId;
    setLoadedLogs((prev) => ({ ...prev, [targetId]: { messages: [], loading: true } }));
    void (async () => {
      try {
        const res = await apiFetch(
          `/api/rat/chat?project=${encodeURIComponent(targetRepo)}&chatId=${encodeURIComponent(targetId)}`
        );
        if (!res.ok) {
          setLoadedLogs((prev) => ({ ...prev, [targetId]: { messages: [], loading: false } }));
          return;
        }
        const data = (await res.json()) as {
          available?: boolean;
          messages?: WorkNode['rawLog'];
          latestDiff?: string;
        };
        setLoadedLogs((prev) => ({
          ...prev,
          [targetId]: {
            messages: data.available && Array.isArray(data.messages) ? data.messages : [],
            latestDiff: data.latestDiff || undefined,
            loading: false,
          },
        }));
      } catch {
        setLoadedLogs((prev) => ({ ...prev, [targetId]: { messages: [], loading: false } }));
      }
    })();
  }, [inspectedNode, liveAvailable, loadedLogs]);

  // Lazily fetch external archive transcript (0 tokens) when previewing a live archive entry
  useEffect(() => {
    if (!inspectedShelvedItem || inspectedShelvedItem.kind !== 'archive') return;
    if (inspectedShelvedItem.content || loadedArchiveText[inspectedShelvedItem.key]) return;
    if (!liveAvailable) return;

    const targetKey = inspectedShelvedItem.key;
    const src = inspectedShelvedItem.source;
    const id = inspectedShelvedItem.entryId;
    setLoadedArchiveText((prev) => ({ ...prev, [targetKey]: { content: '', loading: true } }));
    void (async () => {
      try {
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

  // --- Viewport Fit & Smooth Center Helpers ---

  const layoutRef = useRef(layout);
  layoutRef.current = layout;

  const fitGraphToViewport = useCallback(
    (targetBounds = layout.bounds, animate = false) => {
      const el = canvasRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (rect.width < 10 || rect.height < 10) return;
      const fitted = computeResponsiveFitViewport(targetBounds, rect.width, rect.height, {
        padding: rect.width < 520 ? 20 : 40,
        minScale: 0.24,
        maxScale: 1.0,
        bottomInset: inspectedNodeId ? 0 : DOCK_BOTTOM_INSET,
      });
      if (animate) triggerCameraAnimation();
      commitTransform(fitted);
    },
    [commitTransform, inspectedNodeId, layout.bounds, triggerCameraAnimation]
  );

  const focusOnNode = useCallback(
    (nodeId: string, customLayout = layoutRef.current) => {
      const el = canvasRef.current;
      const pos = customLayout.nodes.find((p) => p.node.id === nodeId);
      if (!el || !pos) return;
      const rect = el.getBoundingClientRect();
      if (rect.width < 10 || rect.height < 10) return;
      const next = computeFocusNodeTransform({
        nodeX: pos.x,
        nodeY: pos.y,
        nodeWidth: pos.width,
        nodeHeight: pos.height,
        viewportWidth: rect.width,
        viewportHeight: rect.height,
        bottomInset: 0,
      });
      triggerCameraAnimation();
      commitTransform(next);
    },
    [commitTransform, triggerCameraAnimation]
  );

  const unifiedLayoutRef = useRef(unifiedLayout);
  unifiedLayoutRef.current = unifiedLayout;

  const focusOnDomain = useCallback(
    (domainId: string, customUnified = unifiedLayoutRef.current) => {
      const el = canvasRef.current;
      const region = customUnified?.regionById[domainId];
      if (!el || !region) return;
      const rect = el.getBoundingClientRect();
      if (rect.width < 10 || rect.height < 10) return;
      const next = computeFocusNodeTransform({
        nodeX: region.x,
        nodeY: region.y,
        nodeWidth: region.width,
        nodeHeight: region.height,
        viewportWidth: rect.width,
        viewportHeight: rect.height,
        bottomInset: 0,
      });
      triggerCameraAnimation();
      commitTransform(next);
    },
    [commitTransform, triggerCameraAnimation]
  );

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
      if (canvasLens === 'work') {
        setCanvasLens('unified');
      }
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => {
          focusOnDomain(domainId, unifiedLayoutRef.current);
        });
      });
    },
    [canvasLens, focusOnDomain]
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
        bottomInset: inspectedNodeId || selectedDomainId ? 0 : DOCK_BOTTOM_INSET,
      });
      triggerCameraAnimation();
      commitTransform(next);
    },
    [commitTransform, inspectedNodeId, layout, selectedDomainId, triggerCameraAnimation]
  );

  // Smoothly zoom onto clicked node once the wide chat/inspector layout settles, and glide back to full graph on close
  useEffect(() => {
    const prevId = prevInspectedNodeIdRef.current;
    if (prevId === inspectedNodeId) return;
    prevInspectedNodeIdRef.current = inspectedNodeId;

    if (inspectedNodeId) {
      let innerRaf = 0;
      const outerRaf = window.requestAnimationFrame(() => {
        innerRaf = window.requestAnimationFrame(() => {
          focusOnNode(inspectedNodeId, layoutRef.current);
          if (
            inspectorTab === 'chat' &&
            typeof window !== 'undefined' &&
            window.matchMedia?.('(pointer: fine)').matches
          ) {
            deepChatInputRef.current?.focus({ preventScroll: true });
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
          fitGraphToViewport(layoutRef.current.bounds, true);
        });
      });
      return () => {
        window.cancelAnimationFrame(outerRaf);
        if (innerRaf) window.cancelAnimationFrame(innerRaf);
      };
    }
    return undefined;
  }, [fitGraphToViewport, focusOnNode, inspectedNodeId, inspectorTab]);

  // Auto-fit whenever switching repos (and auto-select longest-waiting needs_you node)
  useEffect(() => {
    const waiting = activeRepo.nodes
      .filter((n) => n.status === 'needs_you')
      .sort((a, b) => b.updatedMinutesAgo - a.updatedMinutesAgo);
    if (!pendingCenterNodeIdRef.current && waiting.length > 0) {
      setSelectedIds([waiting[0].id]);
    }
    const raf = window.requestAnimationFrame(() => {
      if (pendingCenterNodeIdRef.current) {
        const targetId = pendingCenterNodeIdRef.current;
        pendingCenterNodeIdRef.current = null;
        if (inspectedNodeId === targetId) {
          focusOnNode(targetId, layout);
        } else {
          centerOnNode(targetId, layout);
        }
      } else {
        fitGraphToViewport(layout.bounds);
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [activeRepo.repoId]);

  useEffect(() => {
    const raf = window.requestAnimationFrame(() => {
      fitGraphToViewport(layoutRef.current.bounds, true);
    });
    return () => window.cancelAnimationFrame(raf);
  }, [canvasLens, canvasViewMode]);

  // Global keyboard shortcuts: Cmd/Ctrl+K quick jump, Escape, Cmd/Ctrl+Z undo/redo, 1/2/0 quick answers, arrows, Delete
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setQuickSwitcherOpen((prev) => !prev);
        return;
      }

      const target = e.target as HTMLElement | null;
      const inInput =
        target?.tagName === 'TEXTAREA' ||
        target?.tagName === 'INPUT' ||
        target?.tagName === 'SELECT' ||
        target?.isContentEditable;

      if (e.key === 'Escape') {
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

      // 1 / 2 / 0 quick answers when a needs_you node is selected
      if (['1', '2', '0'].includes(e.key) && validSelectedIds.length === 1) {
        const cur = nodeById.get(validSelectedIds[0]);
        if (cur?.status === 'needs_you') {
          const actions = cur.quickActions ?? [
            { key: '1', label: 'Option 1', prompt: '1' },
            { key: '2', label: 'Option 2', prompt: '2' },
            ...(cur.offersGoOnOrder === false
              ? []
              : [{ key: '0' as const, label: 'Go on until proven', prompt: '0' }]),
          ];
          const match = actions.find((a) => a.key === e.key);
          if (match) {
            e.preventDefault();
            const convId = onAnswerWorkStep(cur, match.prompt);
            const nextWaiting = pickNextAfterResolve(waitingItems, cur.id);
            const wasInspecting = inspectedNodeId === cur.id;
            commitOverlay(
              (prev) =>
                patchWorkNodeInOverlay(prev, cur.id, {
                  status: 'running',
                  step: 'do',
                  needsYouQuestion: null,
                  summary: `Answered: "${match.prompt.slice(0, 120)}". Continuing run.`,
                  conversationId: cur.conversationId ?? convId,
                  updatedMinutesAgo: 0,
                }),
              nextWaiting
                ? `Resolved "${cur.title}". Next: ${nextWaiting.node.title}`
                : `Resolved "${cur.title}". All caught up — 0 waiting.`,
              true
            );
            if (nextWaiting && wasInspecting) {
              setSelectedIds([nextWaiting.node.id]);
              setInspectedNodeId(nextWaiting.node.id);
              setInspectorTab('checkpoint');
              if (nextWaiting.repoId === activeRepo.repoId) {
                centerOnNode(nextWaiting.node.id);
              } else {
                pendingCenterNodeIdRef.current = nextWaiting.node.id;
                setActiveRepoId(nextWaiting.repoId);
              }
            } else if (nextWaiting && nextWaiting.repoId === activeRepo.repoId) {
              setSelectedIds([nextWaiting.node.id]);
              centerOnNode(nextWaiting.node.id);
            }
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
    binnedDrawerOpen,
    canvasMenuOpen,
    centerOnNode,
    commitOverlay,
    handleBinNode,
    handleRedo,
    handleUndo,
    harnessOpen,
    selectedDomainId,
    quickSwitcherOpen,
    inspectedNodeId,
    inspectedShelvedKey,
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
        rafSchedulerRef.current?.schedule(nextTransform);
        return;
      }

      // 4. Hardware-accelerated empty canvas pan (coalesced via rAF)
      if (panDragRef.current && panDragRef.current.pointerId === e.pointerId) {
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
      } else {
        setSelectedIds([nodeId]);
        // Single click opens spacious focused chat (or checkpoint triage for needs_you / pinned) and zooms onto the clicked node
        setInspectedShelvedKey(null);
        setPendingMergePair(null);
        const alreadyFocused = inspectedNodeId === nodeId;
        setInspectedNodeId(nodeId);
        setInspectorTab(
          clicked?.status === 'pinned' || clicked?.status === 'needs_you' ? 'checkpoint' : 'chat'
        );
        if (alreadyFocused) {
          focusOnNode(nodeId, layoutRef.current);
        }
      }
    },
    [commitOverlay, focusOnNode, inspectedNodeId, nodeById]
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
      setSelectedIds([nodeId]);
      setInspectedNodeId(nodeId);
      setInspectorTab(clicked?.status === 'pinned' ? 'checkpoint' : 'chat');
    },
    [commitOverlay, nodeById]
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
    const cleanLayout = computeDagLayout(collapsedView.nodes, {}, userEdgeKeys, activeBoardCouplings);
    fitGraphToViewport(cleanLayout.bounds);
    showToast('Tidied graph layout.');
  }, [
    activeBoardCouplings,
    activeRepo.nodes,
    collapsedView.nodes,
    fitGraphToViewport,
    onChangeOverlay,
    overlay,
    showToast,
    userEdgeKeys,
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
      setInspectorTab('checkpoint');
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
      const convId = onAnswerWorkStep(node, trimmed);
      const nextWaiting = pickNextAfterResolve(waitingItems, node.id);
      const wasInspecting = inspectedNodeId === node.id;
      commitOverlay(
        (prev) =>
          patchWorkNodeInOverlay(prev, node.id, {
            status: 'running',
            step: 'do',
            needsYouQuestion: null,
            summary: `Answered: "${trimmed.slice(0, 120)}". Continuing run.`,
            conversationId: node.conversationId ?? convId,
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
      } else if (nextWaiting && nextWaiting.repoId === activeRepo.repoId) {
        setSelectedIds([nextWaiting.node.id]);
        centerOnNode(nextWaiting.node.id);
      }
    },
    [
      activeRepo.repoId,
      centerOnNode,
      commitOverlay,
      handleOpenTriageItem,
      inspectedNodeId,
      onAnswerWorkStep,
      waitingItems,
    ]
  );

  const runSlashRef = useRef<(cmd: string) => Promise<void> | void>(() => {});
  const dockSlashSuggestionsRef = useRef<WorkGraphCliCommandDef[]>([]);

  const handleSubmitDock = useCallback(() => {
    const raw = promptDraft.trim();
    if (!raw) return;

    // Intercept RAT CLI slash commands (/build, /plan, /effort, /agent, /race, /group, /autogroup, /merge, /quota, /diet, /lean, /doctor, /handoff, /trim, /undo, etc.)
    if (raw.startsWith('/')) {
      setPromptDraft('');
      void runSlashRef.current(raw);
      return;
    }

    // Answering a selected needs_you node resolves it in place without spawning clutter
    if (singleSelectedNeedsYou) {
      handleResolveNeedsYou(singleSelectedNeedsYou, raw);
      return;
    }

    const parentNodes = selectedNodes;
    const parentIds = parentNodes.map((p) => p.id);
    const title = deriveCleanNodeTitle(raw);
    const summary = deriveDistilledSummary(raw);
    const handoffPrompt = buildWorkNodeHandoffPrompt({
      repoId: activeRepo.repoId,
      prompt: raw,
      parents: parentNodes,
    });

    const convId = onDispatchWorkStep({
      repoId: activeRepo.repoId,
      title,
      prompt: handoffPrompt,
      agent: selectedAgent,
    });

    const newId = `node-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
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
      rawInput: raw,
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
          : `Added root "${title}".`,
      true
    );

    setPromptDraft('');
    setPendingSpawn(null);
    setSelectedIds([newId]);
  }, [
    activeRepo.nodes.length,
    activeRepo.repoId,
    commitOverlay,
    handleResolveNeedsYou,
    onDispatchWorkStep,
    overlay.positions,
    pendingSpawn,
    positionedById,
    promptDraft,
    selectedAgent,
    selectedNodes,
    singleSelectedNeedsYou,
  ]);

  const handlePinNote = useCallback(() => {
    const raw = promptDraft.trim();
    if (!raw) return;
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
    setSelectedIds([newId]);
  }, [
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
      setInspectorTab('checkpoint');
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
          const convId = onDispatchWorkStep({
            repoId: activeRepo.repoId,
            title: d.title,
            prompt: handoffPrompt,
            agent: selectedAgent,
          });
          const newId = `split-${Date.now().toString(36)}-${idx}-${Math.random().toString(36).slice(2, 5)}`;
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
      onDispatchWorkStep,
      overlay.positions,
      positionedById,
      selectedAgent,
    ]
  );

  const handleSendDeepChat = useCallback(
    (node: WorkNode) => {
      const msg = deepChatDraft.trim();
      if (!msg) return;
      if (msg.startsWith('/')) {
        setDeepChatDraft('');
        void runSlashRef.current(msg);
        return;
      }
      const sender = onSendNodeChat ?? onAnswerWorkStep;
      const convId = sender(node, msg);
      commitOverlay(
        (prev) =>
          patchWorkNodeInOverlay(prev, node.id, {
            status: 'running',
            step: 'do',
            needsYouQuestion: null,
            conversationId: node.conversationId ?? convId,
            updatedMinutesAgo: 0,
          }),
        undefined,
        false
      );
      setDeepChatDraft('');
    },
    [commitOverlay, deepChatDraft, onAnswerWorkStep, onSendNodeChat]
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
      if (targetNode.status === 'pinned') {
        setInspectorTab('checkpoint');
      } else if (inspectorTab === 'checkpoint' && targetNode.status !== 'needs_you') {
        setInspectorTab('chat');
      }
    },
    [inspectorTab]
  );

  const handleForkFromTurn = useCallback(
    (parentNode: WorkNode, turn: RawLogEntry) => {
      const newId = `fork-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
      const forkedNode = buildForkedTurnNode({
        parentNode,
        turn,
        newId,
        createdOrder: activeRepo.nodes.length + 1,
      });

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
      setInspectorTab('chat');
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

  const handleDockKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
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
      if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
        e.preventDefault();
        handleSubmitDock();
      }
    },
    [dockSlashIndex, handlePinNote, handleSubmitDock, promptDraft]
  );

  // --- Rail Selection Handlers ---

  const handleSelectRepo = useCallback((repoId: string) => {
    setActiveRepoId(repoId);
    setSelectedIds([]);
    setZoomRootId(null);
    setInspectedNodeId(null);
    setInspectedShelvedKey(null);
    setOpenGhostAnchor(null);
    setPendingSpawn(null);
    setMobileRailOpen(false);
  }, []);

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
          setInspectorTab('checkpoint');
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
          setPromptDraft(data.handoff);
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
    setCanvasLens('work');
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
        setInspectorTab('chat');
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
        const convId = onDispatchWorkStep({
          repoId: activeRepo.repoId,
          title,
          prompt: handoffPrompt,
          agent: lane,
        });
        const newId = `race-${Date.now().toString(36)}-${idx}-${Math.random().toString(36).slice(2, 5)}`;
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
        showToast(`Mode set to /${nextMode}.`);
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
          setCliDrawerTab('routing');
          setCliDrawerOpen(true);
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
        const sender = onSendNodeChat ?? onAnswerWorkStep;
        const convId = sender(focusedNode, retryMsg);
        commitOverlay(
          (prev) =>
            patchWorkNodeInOverlay(prev, focusedNode.id, {
              status: 'running',
              step: 'do',
              needsYouQuestion: null,
              conversationId: focusedNode.conversationId ?? convId,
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
        const sender = onSendNodeChat ?? onAnswerWorkStep;
        sender(focusedNode, `[STEER] ${rawArg}`);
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
          setInspectorTab('checkpoint');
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
    setHoveredDomainId(null);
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

  const capGraphInFlightRef = useRef<Set<string>>(new Set());
  const capGraphCacheRef = useRef<Record<string, CapabilityGraphPayload>>({});
  capGraphCacheRef.current = capGraphByRepo;

  const fetchCapabilityGraph = useCallback(
    async (repoId: string, force = false) => {
      if (!liveAvailable || !repoId) return;
      if (capGraphInFlightRef.current.has(repoId)) return;
      if (!force && capGraphCacheRef.current[repoId]) return;
      capGraphInFlightRef.current.add(repoId);
      try {
        const res = await apiFetch(
          `/api/rat/capability-graph?project=${encodeURIComponent(repoId)}`
        );
        if (!res.ok) return;
        const data: unknown = await res.json();
        const normalized = normalizeCapabilityGraphPayload(data);
        if (normalized && normalized.nodes.length > 0) {
          setCapGraphByRepo((prev) => ({ ...prev, [repoId]: normalized }));
        }
      } catch {
        // Offline / sample fallback stays active seamlessly
      } finally {
        capGraphInFlightRef.current.delete(repoId);
      }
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
        if (canvasLens === 'architecture') {
          setCanvasLens('unified');
        }
        setSelectedIds([entry.nodeId]);
        setInspectedNodeId(entry.nodeId);
        setInspectorTab('chat');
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
      canvasLens,
      fitGraphToViewport,
      focusOnNode,
      handleOpenCollision,
      handleSelectDomain,
      layout.bounds,
    ]
  );

  // Reusable inline popover for node-attached and repo-level "+N shelved" ghost badges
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
      <div className="flex items-baseline justify-between px-3.5 pt-4 pb-2">
        <span className="font-editorial text-[15.5px] font-medium tracking-[-0.01em] text-[var(--ink)]">
          Work Graph
        </span>
        {workspace.source === 'sample' && (
          <span className="text-[11px] text-[var(--muted)]">Sample</span>
        )}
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
                      setInspectorTab('chat');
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
      <div className="flex items-center justify-between gap-2 px-3.5 pt-1 pb-1 text-[11px] font-medium text-[var(--muted)]">
        <span>Waiting on you</span>
        {waitingItems.length > 0 && (
          <button
            type="button"
            data-testid="rail-triage-btn"
            onClick={() => handleOpenTriageItem(triageQueue.current ?? waitingItems[0])}
            className="whitespace-nowrap font-mono text-[10.5px] font-medium text-[var(--accent)] hover:underline cursor-pointer"
          >
            Triage ({waitingItems.length})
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
                key={node.id}
                type="button"
                data-testid={`waiting-jump-${node.id}`}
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
                <span className="pl-3 text-[11px] text-[var(--muted)] truncate">
                  {repoId}
                </span>
              </button>
            );
          })
        )}
      </div>

      {/* Repositories List */}
      <div className="mt-1 border-t border-[var(--border)]/70 px-3.5 pt-3 pb-1 text-[11px] font-medium text-[var(--muted)]">
        Repositories
      </div>
      <nav
        aria-label="Repositories"
        className="min-h-0 flex-1 overflow-y-auto px-2 space-y-0.5"
      >
        {workspace.repos.map((repo) => {
          const isCurrent = activeRepo.repoId === repo.repoId;
          const fgStats = foregroundCountByRepo.get(repo.repoId);
          const hasNeedsYou = fgStats?.hasNeedsYou ?? false;
          const fgCount = fgStats?.count ?? repo.nodes.length;
          return (
            <button
              key={repo.repoId}
              type="button"
              data-testid={`rail-repo-${repo.repoId}`}
              onClick={() => handleSelectRepo(repo.repoId)}
              className={`flex w-full items-center justify-between gap-2 rounded-[6px] px-2 py-1.5 text-left text-[12.5px] transition-colors cursor-pointer ${
                isCurrent
                  ? 'bg-[var(--bg-hover)] font-medium text-[var(--ink)]'
                  : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)]/70 hover:text-[var(--ink)]'
              }`}
            >
              <span className="min-w-0 truncate">{repo.repoId}</span>
              <span className="flex shrink-0 items-center gap-1.5">
                {hasNeedsYou && (
                  <span
                    className="h-1.5 w-1.5 rounded-full bg-[var(--accent)]"
                    title="Needs your answer"
                    aria-hidden="true"
                  />
                )}
                <span className="font-mono text-[11px] tabular-nums text-[var(--muted)]">
                  {fgCount}
                </span>
              </span>
            </button>
          );
        })}
      </nav>

      {/* Bottom of Rail: Live Chat Vitals + Harness Stats Popover + Legacy chats + Settings */}
      <div className="relative shrink-0 border-t border-[var(--border)] px-2 py-2 space-y-1 text-[12px]">
        {/* Chat Vitals — mirrors `rat vitals` clearly (status dot + remaining% + bar + used/limit + c/f + Claude quota) */}
        <div
          data-testid="rail-chat-vitals"
          className="rounded-[8px] border border-[var(--border)] bg-[var(--bg)] px-2.5 py-2 space-y-2.5"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-[0.04em] text-[var(--muted)] whitespace-nowrap">
              Vitals
            </span>
            {onRefreshVitals && (
              <button
                type="button"
                title="Refresh vitals (0 tokens)"
                onClick={onRefreshVitals}
                className="rounded-[4px] px-1 text-[12px] leading-none text-[var(--muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)] cursor-pointer"
              >
                ↻
              </button>
            )}
          </div>

          {vitals?.sessions && vitals.sessions.length > 0 ? (
            <div className="space-y-2.5">
              {vitals.sessions.map((s) => {
                const usedK = s.contextTokens >= 1000 ? `${Math.round(s.contextTokens / 1000)}k` : `${s.contextTokens}`;
                const limK = s.contextLimit >= 1_000_000 ? '1M' : `${Math.round(s.contextLimit / 1000)}k`;
                const remPct = Math.round(s.remainingPct);
                const glyph = s.level === 'green' ? '●' : s.level === 'yellow' ? '◐' : '✕';
                const label = s.source === 'claude' ? 'Claude' : 'Agy';
                return (
                  <div key={s.source} className="space-y-1">
                    <div className="flex items-baseline justify-between gap-2 whitespace-nowrap">
                      <span className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--ink)]">
                        <span
                          style={{ color: vitalColor(s.level) }}
                          className="text-[10px] leading-none"
                          aria-hidden="true"
                        >
                          {glyph}
                        </span>
                        <span>{label}</span>
                      </span>
                      <span
                        className="font-mono text-[12px] font-semibold tabular-nums"
                        style={{ color: vitalColor(s.level) }}
                      >
                        {remPct}%
                      </span>
                    </div>
                    <div className="h-[5px] w-full overflow-hidden rounded-full bg-[var(--border)]">
                      <div
                        className="h-full rounded-full transition-all"
                        style={{
                          width: `${Math.max(4, Math.min(100, s.remainingPct))}%`,
                          backgroundColor: vitalColor(s.level),
                        }}
                      />
                    </div>
                    <div className="flex items-center justify-between gap-2 font-mono text-[11px] tabular-nums text-[var(--muted)] whitespace-nowrap">
                      <span>{usedK}/{limK}</span>
                      <span>
                        comp {s.compactions} · fix {s.corrections}
                      </span>
                    </div>
                    {s.source === 'claude' && (vitals.fiveHourLeft || vitals.sevenDayLeft) && (
                      <div className="flex items-center gap-1.5 pt-0.5 font-mono text-[11px] tabular-nums whitespace-nowrap">
                        {vitals.fiveHourLeft && (
                          <span className="rounded-[4px] border border-[var(--border)] bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[var(--ink-secondary)]">
                            5h {vitals.fiveHourLeft}
                          </span>
                        )}
                        {vitals.sevenDayLeft && (
                          <span
                            className={`rounded-[4px] border px-1.5 py-0.5 font-medium ${
                              parseFloat(vitals.sevenDayLeft) <= 15
                                ? 'border-[var(--danger)]/45 bg-[var(--danger)]/10 text-[var(--danger)]'
                                : 'border-[var(--border)] bg-[var(--bg-subtle)] text-[var(--ink-secondary)]'
                            }`}
                          >
                            7d {vitals.sevenDayLeft}
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="font-mono text-[11px] text-[var(--muted)]">
              {vitals?.available === false ? 'Core offline' : 'No active logs'}
            </div>
          )}
        </div>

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
          onClick={onOpenLegacyRuns}
          className="flex w-full items-center rounded-[6px] px-2 py-1.5 text-left text-[var(--muted)] hover:bg-[var(--bg-hover)]/70 hover:text-[var(--ink)] cursor-pointer"
        >
          Legacy chats
        </button>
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
      {/* Desktop Single 196px Left Rail */}
      <div className="hidden h-full md:flex">{renderLeftRail()}</div>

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
      <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden">
        <div
          ref={canvasRef}
          data-testid="work-graph-canvas"
          onPointerDown={handleCanvasPointerDown}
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
          className="relative h-full w-full flex-1 overflow-hidden bg-[var(--bg)] cursor-grab active:cursor-grabbing"
        >
          {/* Quiet Top-Left Canvas Breadcrumb (Project / Recursive Task / Sub-task) */}
          <div
            onPointerDown={(e) => e.stopPropagation()}
            className="pointer-events-auto absolute top-3.5 left-4 z-20 flex flex-wrap items-center gap-1.5"
          >
            <button
              type="button"
              data-testid="mobile-workgraph-menu"
              onClick={() => setMobileRailOpen(true)}
              className="rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[12.5px] font-medium text-[var(--ink)] hover:bg-[var(--bg-subtle)] md:hidden cursor-pointer"
            >
              Repos
            </button>
            <button
              type="button"
              onClick={() => setZoomRootId(null)}
              className={`font-editorial text-[19px] font-normal tracking-[-0.01em] cursor-pointer ${
                zoomBreadcrumb.length > 0
                  ? 'text-[var(--muted)] hover:text-[var(--ink)]'
                  : 'text-[var(--ink)]'
              }`}
            >
              {activeRepo.repoId}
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
            <span className="hidden sm:inline font-mono text-[11.5px] tabular-nums text-[var(--muted)] ml-1">
              {activeCapabilityGraph.nodes.length > 0 && canvasLens !== 'work'
                ? `${activeCapabilityGraph.nodes.length} areas · ${visibleRepoNodes.length} nodes`
                : `${visibleRepoNodes.length} nodes`}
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
            {repoAntiClutter.repoGhostItems.length > 0 && (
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
            {/* Unified Canvas Lens: Unified (Map + Work) · Map (Architecture) · Work (Task DAG) */}
            {activeCapabilityGraph.nodes.length > 0 && (
              <div
                role="group"
                aria-label="Graph view lens"
                data-testid="canvas-lens-switcher"
                className="ml-1.5 inline-flex items-center rounded-[7px] border border-[var(--border)] bg-[var(--bg-subtle)]/90 p-0.5 text-[11.5px]"
              >
                {(
                  [
                    { id: 'unified', label: 'Unified', title: 'Architecture domains + active work branches together' },
                    { id: 'architecture', label: 'Map', title: 'High-altitude subsystem architecture and AST import graph' },
                    { id: 'work', label: 'Work', title: 'Pure work branch DAG and custom groups' },
                  ] as const
                ).map((item) => {
                  const active = canvasLens === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      data-testid={`canvas-lens-${item.id}`}
                      aria-pressed={active}
                      title={item.title}
                      onClick={() => {
                        setCanvasLens(item.id);
                        if (item.id === 'work') {
                          setSelectedDomainId(null);
                        }
                        if (item.id === 'architecture') {
                          setInspectedNodeId(null);
                        }
                      }}
                      className={`whitespace-nowrap shrink-0 rounded-[5px] px-2 py-0.5 transition-colors cursor-pointer ${
                        active
                          ? 'bg-[var(--bg)] font-medium text-[var(--ink)] shadow-[0_1px_2px_rgba(20,20,19,0.06)]'
                          : 'text-[var(--muted)] hover:text-[var(--ink)]'
                      }`}
                    >
                      {item.label}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Quiet Top-Right Canvas Bar (CLI · Fit · 100% · ⋯) */}
          <div
            onPointerDown={(e) => e.stopPropagation()}
            className="pointer-events-auto absolute top-3.5 right-4 z-30 flex items-center"
          >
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
                        liveWatch ? 'bg-[#2E6B4E] dark:bg-[#58A87F]' : 'bg-[var(--muted)]/50'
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
                <button
                  type="button"
                  role="menuitem"
                  data-testid="canvas-menu-lens-cycle-btn"
                  onClick={() => {
                    setCanvasMenuOpen(false);
                    setCanvasLens((prev) =>
                      prev === 'unified'
                        ? 'architecture'
                        : prev === 'architecture'
                          ? 'work'
                          : 'unified'
                    );
                  }}
                  className="flex w-full items-center justify-between px-3 py-1.5 text-left hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)] cursor-pointer"
                >
                  <span>Canvas lens</span>
                  <span className="font-mono text-[11px] text-[var(--muted)] capitalize">
                    {canvasLens === 'architecture' ? 'Map' : canvasLens}
                  </span>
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

          {/* Transformed 2D World Layer (GPU translate3d + rAF debounced) */}
          <div
            ref={worldLayerRef}
            data-testid="work-graph-world-layer"
            style={{
              transform: formatCssTransform3d(transform),
              transformOrigin: '0 0',
            }}
            className={`pointer-events-none absolute top-0 left-0 will-change-transform ${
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
                sage: 'border-[#2E6B4E]/30 bg-[#2E6B4E]/[0.045]',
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
                  }}
                  className={`pointer-events-none absolute top-0 left-0 rounded-[14px] border border-dashed ${toneClass}`}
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
            {/* Unified Architectural Domain Regions (Real RAT / Repo Subsystems on the SAME 2D Canvas) */}
            {unifiedLayout &&
              unifiedLayout.regions.map((region) => {
                const { domain } = region;
                const focusDomainId =
                  hoveredDomainId ??
                  selectedDomainId ??
                  (inspectedNodeId ? unifiedLayout.domainIdByWorkNodeId[inspectedNodeId] ?? null : null);
                const isSelected = selectedDomainId === domain.id;
                const isConnected =
                  !focusDomainId ||
                  Boolean(unifiedLayout.connectedDomainsById[focusDomainId]?.has(domain.id));
                const isDimmed = Boolean(focusDomainId) && !isConnected;
                const tierBorder: Record<typeof region.tier, string> = {
                  surface: 'border-[var(--border)] bg-[var(--bg-subtle)]/50',
                  orchestration: 'border-[var(--border)] bg-[var(--bg-subtle)]/60',
                  execution: 'border-[var(--border)] bg-[var(--bg-subtle)]/45',
                  foundation: 'border-[var(--ink-secondary)]/25 bg-[var(--bg-subtle)]/75',
                };

                if (!region.isExpanded) {
                  // Compact Architectural Domain Tile (0 active work nodes in Unified, or all domains in Map lens)
                  const topSample = domain.files[0] ?? '';
                  return (
                    <button
                      key={`domain-tile-${domain.id}`}
                      type="button"
                      data-testid={`unified-domain-${domain.id}`}
                      aria-pressed={isSelected}
                      onPointerDown={(e) => e.stopPropagation()}
                      onMouseEnter={() => setHoveredDomainId(domain.id)}
                      onMouseLeave={() => setHoveredDomainId((cur) => (cur === domain.id ? null : cur))}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleSelectDomain(domain.id);
                      }}
                      style={{
                        transform: `translate3d(${region.x}px, ${region.y}px, 0)`,
                        width: region.width,
                        height: region.height,
                      }}
                      className={`pointer-events-auto absolute top-0 left-0 flex flex-col justify-between rounded-[12px] border px-3.5 py-2.5 text-left transition-[border-color,opacity,background-color] duration-150 cursor-pointer ${
                        isSelected
                          ? 'border-[1.5px] border-[var(--accent)] bg-[var(--bg)] shadow-[0_6px_18px_rgba(20,20,19,0.08)]'
                          : isConnected && focusDomainId
                            ? 'border-[var(--ink-secondary)]/55 bg-[var(--bg)]'
                            : 'border-[var(--border)] bg-[var(--bg)]/92 hover:border-[var(--ink-secondary)]'
                      } ${isDimmed ? 'opacity-40' : 'opacity-100'}`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate font-mono text-[10.5px] tabular-nums text-[var(--muted)]">
                          {domain.id} · {domain.fileCount} files
                        </span>
                        {region.workNodeIds.length > 0 && (
                          <span
                            className={`shrink-0 font-mono text-[10.5px] tabular-nums ${
                              region.needsYouCount > 0
                                ? 'font-medium text-[var(--accent)]'
                                : region.redCount > 0
                                  ? 'font-medium text-[var(--danger)]'
                                  : 'text-[var(--ink-secondary)]'
                            }`}
                          >
                            {region.workNodeIds.length} work
                            {region.needsYouCount > 0 ? ` · ${region.needsYouCount} waiting` : ''}
                          </span>
                        )}
                      </div>
                      <div className="truncate text-[13.5px] font-medium leading-snug text-[var(--ink)]">
                        {domain.label}
                      </div>
                      <div className="truncate font-mono text-[10.5px] text-[var(--muted)]">
                        {topSample || `${domain.fileCount} modules`}
                        {domain.commits.length > 0 ? ` · ${domain.commits.length} recent` : ''}
                      </div>
                    </button>
                  );
                }

                // Expanded Architectural Domain Region enclosing its active Work Graph cards
                return (
                  <div
                    key={`domain-region-${domain.id}`}
                    data-testid={`unified-domain-${domain.id}`}
                    style={{
                      transform: `translate3d(${region.x}px, ${region.y}px, 0)`,
                      width: region.width,
                      height: region.height,
                    }}
                    className={`pointer-events-none absolute top-0 left-0 rounded-[14px] border transition-[border-color,opacity] duration-150 ${
                      isSelected
                        ? 'border-[1.5px] border-[var(--accent)] bg-[var(--accent-subtle)]/25'
                        : tierBorder[region.tier]
                    } ${isDimmed ? 'opacity-45' : 'opacity-100'}`}
                  >
                    <button
                      type="button"
                      data-testid={`unified-domain-header-${domain.id}`}
                      aria-label={`Inspect ${domain.label} (${domain.fileCount} files)`}
                      onPointerDown={(e) => e.stopPropagation()}
                      onMouseEnter={() => setHoveredDomainId(domain.id)}
                      onMouseLeave={() => setHoveredDomainId((cur) => (cur === domain.id ? null : cur))}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleSelectDomain(domain.id);
                      }}
                      className="pointer-events-auto flex w-full items-center justify-between gap-2 rounded-t-[13px] px-3.5 pt-2.5 pb-1.5 text-left hover:bg-[var(--bg)]/60 cursor-pointer"
                    >
                      <div className="min-w-0 flex items-baseline gap-1.5">
                        <span className="truncate text-[12px] font-medium text-[var(--ink)]">
                          {domain.label}
                        </span>
                        <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-[var(--muted)]">
                          {domain.fileCount}f
                        </span>
                      </div>
                      <span className="shrink-0 font-mono text-[10.5px] text-[var(--muted)]">
                        {region.needsYouCount > 0
                          ? `${region.needsYouCount} waiting`
                          : region.redCount > 0
                            ? `${region.redCount} red`
                            : 'Inspect →'}
                      </span>
                    </button>
                  </div>
                );
              })}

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
                  id="wg-arrow-arch"
                  viewBox="0 0 10 10"
                  refX="8.5"
                  refY="5"
                  markerWidth="5.5"
                  markerHeight="5.5"
                  orient="auto-start-reverse"
                >
                  <path d="M 1 2 L 8.5 5 L 1 8 z" fill="var(--muted)" fillOpacity="0.48" />
                </marker>
                <marker
                  id="wg-arrow-arch-active"
                  viewBox="0 0 10 10"
                  refX="8.5"
                  refY="5"
                  markerWidth="6"
                  markerHeight="6"
                  orient="auto-start-reverse"
                >
                  <path d="M 1 2 L 8.5 5 L 1 8 z" fill="var(--accent)" />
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

              {/* Architectural AST Dependency Edges between Capability Domains */}
              {unifiedLayout &&
                unifiedLayout.domainEdges.map((dEdge) => {
                  const focusDomainId =
                    hoveredDomainId ??
                    selectedDomainId ??
                    (inspectedNodeId ? unifiedLayout.domainIdByWorkNodeId[inspectedNodeId] ?? null : null);
                  const isFocused = Boolean(
                    focusDomainId &&
                      unifiedLayout.domainEdgeIdsByDomainId[focusDomainId]?.has(dEdge.id)
                  );
                  // Keep default canvas super calm: only primary backbone edges unless a domain is hovered/selected
                  if (!focusDomainId && !dEdge.isPrimary && canvasLens !== 'architecture') {
                    return null;
                  }
                  if (!focusDomainId && !dEdge.isPrimary && dEdge.weight < 5) {
                    return null;
                  }
                  const isOutgoingFromFocus = Boolean(focusDomainId && dEdge.from === focusDomainId);
                  const stroke = isFocused
                    ? isOutgoingFromFocus
                      ? 'var(--accent)'
                      : 'var(--ink-secondary)'
                    : 'var(--muted)';
                  const strokeOpacity = focusDomainId
                    ? isFocused
                      ? 0.78
                      : 0.08
                    : canvasLens === 'architecture'
                      ? dEdge.isPrimary
                        ? 0.42
                        : 0.2
                      : 0.24;
                  return (
                    <g key={dEdge.id}>
                      <path
                        data-testid={dEdge.id}
                        d={dEdge.path}
                        fill="none"
                        stroke={stroke}
                        strokeOpacity={strokeOpacity}
                        strokeWidth={isFocused ? Math.max(1.7, dEdge.strokeWidth) : dEdge.strokeWidth}
                        strokeDasharray={dEdge.isBackEdge ? '4 4' : '2 3'}
                        markerEnd={
                          isFocused && isOutgoingFromFocus
                            ? 'url(#wg-arrow-arch-active)'
                            : 'url(#wg-arrow-arch)'
                        }
                      />
                      {isFocused && (
                        <g transform={`translate(${dEdge.midX}, ${dEdge.midY})`}>
                          <rect
                            x={-13}
                            y={-9}
                            width={26}
                            height={18}
                            rx={5}
                            fill="var(--bg)"
                            stroke={isOutgoingFromFocus ? 'var(--accent)' : 'var(--border)'}
                            strokeWidth={1}
                          />
                          <text
                            textAnchor="middle"
                            dominantBaseline="central"
                            fontSize={10}
                            fontFamily="var(--font-mono)"
                            fill={isOutgoingFromFocus ? 'var(--accent)' : 'var(--ink-secondary)'}
                          >
                            {dEdge.weight}
                          </text>
                        </g>
                      )}
                    </g>
                  );
                })}

              {layout.edges.map((edge: LayoutEdge) => {
                const isShared = edge.kind === 'shared_file';
                const isQueued = edge.kind === 'queued';
                const isEdgeSelected = selectedEdgeId === edge.id;
                const hasSelection = validSelectedIds.length > 0;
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
                    {isShared && edge.label && edge.midX !== undefined && edge.midY !== undefined && (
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
                        <rect
                          x={-Math.max(28, edge.label.length * 3.7 + 12)}
                          y={-11}
                          width={Math.max(56, edge.label.length * 7.4 + 24)}
                          height={22}
                          rx={11}
                          fill={
                            activeCollision &&
                            ((activeCollision.fromId === edge.fromId && activeCollision.toId === edge.toId) ||
                              (activeCollision.fromId === edge.toId && activeCollision.toId === edge.fromId))
                              ? 'var(--accent-subtle)'
                              : 'var(--bg)'
                          }
                          stroke="var(--warning)"
                          strokeWidth={
                            activeCollision &&
                            ((activeCollision.fromId === edge.fromId && activeCollision.toId === edge.toId) ||
                              (activeCollision.fromId === edge.toId && activeCollision.toId === edge.fromId))
                              ? 1.8
                              : 1.15
                          }
                          strokeOpacity={0.9}
                        />
                        <text
                          textAnchor="middle"
                          dominantBaseline="central"
                          fill="var(--warning)"
                          fontSize={10.5}
                          fontWeight="600"
                          fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                        >
                          {edge.label}
                        </text>
                      </g>
                    )}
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
              const dimmed =
                validSelectedIds.length > 0 && !lineage.nodeIds.has(node.id);

              return (
                <div
                  key={node.id}
                  role="button"
                  tabIndex={0}
                  data-testid={`graph-node-${node.id}`}
                  aria-label={`${node.title}, ${formatNodeStatusLabel(node)}, ${node.agent}`}
                  aria-pressed={isSelected}
                  onPointerDown={(e) => handleNodePointerDown(e, p)}
                  onClick={(e) => handleNodeClick(e, node.id)}
                  onDoubleClick={(e) => handleNodeDoubleClick(e, node.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      setSelectedIds([node.id]);
                      setInspectedNodeId(node.id);
                      setInspectorTab(node.status === 'pinned' ? 'checkpoint' : 'chat');
                    } else if (e.key === ' ') {
                      e.preventDefault();
                      setSelectedIds([node.id]);
                    }
                  }}
                  style={{
                    transform: `translate3d(${p.x}px, ${p.y}px, 0)`,
                    width: NODE_WIDTH,
                    height: NODE_HEIGHT,
                    opacity: dimmed ? 0.45 : 1,
                    boxShadow: node.isCollapsedStack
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
                              ? 'text-[#2E6B4E] dark:text-[#58A87F]'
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
              if (!ghostItems || ghostItems.length === 0) return null;
              const anchorKey = `node:${p.node.id}`;
              const isOpen = openGhostAnchor === anchorKey;
              return (
                <div
                  key={`ghost-${p.node.id}`}
                  style={{
                    transform: `translate3d(${p.x}px, ${p.y + NODE_HEIGHT + 5}px, 0)`,
                  }}
                  className="pointer-events-auto absolute top-0 left-0 z-20"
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

          {/* ONE Floating Bottom Prompt Dock (hidden while right pane inspector, collision resolver, merge panel, or domain inspector is open) */}
          {!inspectedNode && !resolvedCollisionPair && !resolvedPendingMerge && !selectedDomain && (
          <div
            onPointerDown={(e) => e.stopPropagation()}
            className="pointer-events-none absolute inset-x-0 bottom-4 z-30 flex justify-center px-3 sm:px-5"
          >
            <div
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
              {/* Context Header Strip inside top of dock */}
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)]/70 pb-2 text-[12px]">
                {singleSelectedNeedsYou ? (
                  <div className="min-w-0 flex-1 space-y-2">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="font-medium text-[var(--accent)]">
                        {singleSelectedNeedsYou.title}:{' '}
                        <span className="font-normal text-[var(--ink)]">
                          {singleSelectedNeedsYou.needsYouQuestion ||
                            'Needs your direction to continue.'}
                        </span>
                      </span>
                      <div className="flex shrink-0 items-center gap-2 text-[11.5px]">
                        <button
                          type="button"
                          data-testid="dock-review-diff-btn"
                          onClick={() => {
                            setInspectedShelvedKey(null);
                            setInspectedNodeId(singleSelectedNeedsYou.id);
                            setInspectorTab('checkpoint');
                          }}
                          className="whitespace-nowrap font-medium text-[var(--accent)] hover:underline cursor-pointer"
                        >
                          Review diff
                        </button>
                        <button
                          type="button"
                          aria-label="Clear selection"
                          onClick={() => setSelectedIds([])}
                          className="text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
                        >
                          ×
                        </button>
                      </div>
                    </div>

                    {/* 1 / 2 / 0 Quick-Pick Buttons inside Dock */}
                    <div className="flex flex-wrap items-center gap-1.5">
                      {(
                        singleSelectedNeedsYou.quickActions ?? [
                          { key: '1', label: 'Option 1', prompt: '1' },
                          { key: '2', label: 'Option 2', prompt: '2' },
                          { key: '0', label: 'Go on until proven', prompt: '0' },
                        ]
                      ).map((opt) => (
                        <button
                          key={opt.key}
                          type="button"
                          data-testid={`dock-quick-${opt.key}`}
                          onClick={() =>
                            handleResolveNeedsYou(singleSelectedNeedsYou, opt.prompt)
                          }
                          className="rounded-[6px] border border-[var(--border)] bg-[var(--bg-subtle)] px-2.5 py-1 text-[12px] text-[var(--ink)] hover:border-[var(--ink-secondary)] whitespace-nowrap cursor-pointer"
                        >
                          <span className="mr-1.5 font-mono text-[11px] text-[var(--accent)]">
                            {opt.key}
                          </span>
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>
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
                      <span className="ml-2 hidden sm:inline text-[11px] text-[var(--muted)]">
                        (Shift+Click another to merge)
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
                          setInspectorTab('chat');
                        }}
                        className="text-[11.5px] font-medium text-[var(--accent)] hover:underline whitespace-nowrap cursor-pointer"
                      >
                        Deep chat
                      </button>
                      <button
                        type="button"
                        data-testid="dock-inspect-btn"
                        onClick={() => {
                          setInspectedNodeId(selectedNodes[0].id);
                          setInspectorTab('checkpoint');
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
                  <span className="min-w-0 truncate text-[var(--muted)]">
                    New root in{' '}
                    <span className="font-medium text-[var(--ink)]">
                      {activeRepo.repoId}
                    </span>
                    <span className="ml-2 hidden sm:inline text-[11px]">
                      · Click any node to branch, or paste external notes directly
                    </span>
                  </span>
                )}
              </div>

              {/* Single Prompt Textarea + Agent Toggle + Send */}
              <div className="flex items-end gap-2">
                <textarea
                  ref={promptInputRef}
                  rows={1}
                  aria-label={
                    singleSelectedNeedsYou
                      ? `Reply to ${singleSelectedNeedsYou.title}`
                      : selectedNodes.length > 1
                        ? 'Prompt to merge selected branches'
                        : selectedNodes.length === 1
                          ? `Branch next step from ${selectedNodes[0].title}`
                          : `New root step in ${activeRepo.repoId}`
                  }
                  data-testid="dock-prompt-input"
                  value={promptDraft}
                  onChange={(e) => setPromptDraft(e.target.value)}
                  onKeyDown={handleDockKeyDown}
                  placeholder={
                    singleSelectedNeedsYou
                      ? 'Reply or pick 1 / 2 / 0 above…'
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

                {!singleSelectedNeedsYou && (
                  <>
                    <button
                      type="button"
                      onClick={() =>
                        setSelectedMode((m) => {
                          const idx = CLI_MODES.indexOf(m);
                          return CLI_MODES[(idx + 1) % CLI_MODES.length];
                        })
                      }
                      title="Switch mode (/build · /plan · /architect · /ask)"
                      className={`shrink-0 rounded-[6px] border border-[var(--border)] px-2 py-1.5 font-mono text-[11.5px] cursor-pointer ${
                        selectedMode === 'build'
                          ? 'bg-[var(--bg-subtle)] text-[var(--ink-secondary)]'
                          : 'bg-[var(--accent-subtle)] text-[var(--accent)] border-[var(--accent)]/40'
                      }`}
                    >
                      /{selectedMode}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setCliDrawerTab('routing');
                        setCliDrawerOpen(true);
                      }}
                      title="Configure execution lane, model & effort in CLI Controls"
                      className="shrink-0 rounded-[6px] border border-[var(--border)] bg-[var(--bg-subtle)] px-2 py-1.5 font-mono text-[11.5px] text-[var(--ink-secondary)] hover:text-[var(--ink)] cursor-pointer"
                    >
                      {selectedAgent}
                    </button>
                    <button
                      type="button"
                      data-testid="dock-pin-btn"
                      disabled={!promptDraft.trim()}
                      onClick={handlePinNote}
                      title="Save to graph as context without running a model (0 tokens · Alt+Enter)"
                      className="shrink-0 rounded-[7px] border border-[var(--border)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-[12px] text-[var(--ink-secondary)] hover:border-[var(--ink-secondary)] hover:text-[var(--ink)] disabled:opacity-35 whitespace-nowrap cursor-pointer"
                    >
                      Pin note
                    </button>
                  </>
                )}

                <button
                  type="button"
                  data-testid="dock-send-btn"
                  disabled={!promptDraft.trim()}
                  onClick={handleSubmitDock}
                  className="shrink-0 rounded-[7px] bg-[var(--btn-primary)] px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--btn-primary-ink)] hover:opacity-90 disabled:opacity-35 whitespace-nowrap cursor-pointer"
                >
                  {promptDraft.trim().startsWith('/')
                    ? 'Run CLI'
                    : singleSelectedNeedsYou
                      ? 'Answer'
                      : 'Run'}
                </button>
              </div>
              </div>
            </div>
          </div>
          )}

          {/* Interactive 2D Overview Minimap (hidden by default; shown when enabled in ⋯ menu or >15 nodes) */}
          {(minimapVisible || layout.nodes.length > 15) && (
            <GraphMinimap
              nodes={layout.nodes}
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

      {/* Draggable Split Divider (Desktop >= md) */}
      {(inspectedNode || resolvedCollisionPair || resolvedPendingMerge || selectedDomain) && (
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

      {/* Slide-Over Focus Panel: Generous Deep Chat OR Checkpoint Inspector */}
      {inspectedNode && (
        <aside
          ref={inspectorAsideRef}
          aria-label={inspectorTab === 'chat' ? 'Node deep chat' : 'Node checkpoint inspector'}
          data-testid="node-inspector-sheet"
          style={
            customChatWidthPx
              ? ({ '--wg-chat-w': `${customChatWidthPx}px` } as CSSProperties)
              : undefined
          }
          className={`fixed inset-y-0 right-0 z-40 flex h-full w-full shrink-0 flex-col border-l border-[var(--border)] bg-[var(--bg)] text-[var(--ink)] shadow-[-8px_0_28px_rgba(20,20,19,0.06)] md:static md:z-10 md:border-l-0 ${
            customChatWidthPx
              ? 'max-w-[920px] md:w-[var(--wg-chat-w)]'
              : inspectorTab === 'chat'
                ? 'max-w-[820px] md:w-[52%] lg:w-[56%] xl:w-[58%]'
                : inspectedNode.status === 'needs_you' ||
                    Boolean(inspectedNode.diff || loadedLogs[inspectedNode.id]?.latestDiff)
                  ? 'max-w-[560px] md:w-[44%] lg:w-[46%]'
                  : 'max-w-[440px] md:w-[38%]'
          }`}
        >
          <div
            className={`flex items-start justify-between gap-3 border-b border-[var(--border)] ${
              inspectorTab === 'chat' ? 'px-6 py-3.5' : 'px-4 py-3'
            }`}
          >
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 font-mono text-[11px] text-[var(--muted)]">
                <span style={{ color: statusDotColor(inspectedNode.status) }}>
                  {formatNodeStatusLabel(inspectedNode)}
                </span>
                <span>·</span>
                <span>{inspectedNode.agent}</span>
                <span>·</span>
                <span>{formatShortAge(inspectedNode.updatedMinutesAgo)}</span>
              </div>
              <h2
                className={`mt-1 font-medium leading-snug text-[var(--ink)] ${
                  inspectorTab === 'chat' ? 'text-[16px]' : 'text-[15px]'
                }`}
              >
                {inspectedNode.title}
              </h2>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <div className="inline-flex rounded-[6px] border border-[var(--border)] bg-[var(--bg-subtle)] p-0.5 text-[11.5px]">
                  <button
                    type="button"
                    data-testid="inspector-tab-checkpoint"
                    onClick={() => setInspectorTab('checkpoint')}
                    className={`rounded-[5px] px-2.5 py-0.5 cursor-pointer ${
                      inspectorTab === 'checkpoint'
                        ? 'bg-[var(--bg)] font-medium text-[var(--ink)]'
                        : 'text-[var(--muted)] hover:text-[var(--ink)]'
                    }`}
                  >
                    Checkpoint
                  </button>
                  <button
                    type="button"
                    data-testid="inspector-tab-chat"
                    onClick={() => setInspectorTab('chat')}
                    className={`rounded-[5px] px-2.5 py-0.5 cursor-pointer ${
                      inspectorTab === 'chat'
                        ? 'bg-[var(--bg)] font-medium text-[var(--ink)]'
                        : 'text-[var(--muted)] hover:text-[var(--ink)]'
                    }`}
                  >
                    Deep chat
                  </button>
                </div>

                {!inspectedNode.isCollapsedStack && (
                  <div className="flex flex-wrap items-center gap-1 text-[11.5px]">
                    <button
                      type="button"
                      data-testid="inspector-retry-btn"
                      onClick={() => void handleRunSlashCommand('/retry')}
                      title="Retry this step (/retry)"
                      className="rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-2 py-0.5 text-[var(--ink-secondary)] hover:border-[var(--ink-secondary)] hover:text-[var(--ink)] cursor-pointer"
                    >
                      Retry
                    </button>
                    <button
                      type="button"
                      data-testid="inspector-handoff-btn"
                      onClick={() => void handleSmartHandoff(inspectedNode)}
                      title="Prepare 3-line context handoff (/handoff)"
                      className="rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-2 py-0.5 text-[var(--ink-secondary)] hover:border-[var(--ink-secondary)] hover:text-[var(--ink)] cursor-pointer"
                    >
                      Handoff
                    </button>
                    <button
                      type="button"
                      data-testid="inspector-shelve-btn"
                      onClick={() => handleShelveNode(inspectedNode)}
                      title="Move off-canvas without marking done"
                      className="rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-2 py-0.5 text-[var(--ink-secondary)] hover:border-[var(--ink-secondary)] hover:text-[var(--ink)] cursor-pointer"
                    >
                      Shelve
                    </button>
                    {!isSettledStatus(inspectedNode.status) && (
                      <button
                        type="button"
                        data-testid="inspector-done-btn"
                        onClick={() => handleMarkNodeDone(inspectedNode)}
                        className="rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-2 py-0.5 text-[#2E6B4E] dark:text-[#58A87F] hover:border-[#2E6B4E] cursor-pointer"
                      >
                        Mark done
                      </button>
                    )}
                    <button
                      type="button"
                      data-testid="inspector-bin-btn"
                      onClick={() => handleBinNode(inspectedNode)}
                      title="Hide from canvas and search (reversible via Undo or Binned)"
                      className="rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-2 py-0.5 text-[var(--danger)] hover:border-[var(--danger)] cursor-pointer"
                    >
                      Bin
                    </button>
                  </div>
                )}
              </div>

              {/* Clickable Parent & Child Spatial Jump Strip */}
              {(adjacentNodes.parents.length > 0 || adjacentNodes.children.length > 0) && (
                <div
                  data-testid="inspector-adjacent-nav"
                  aria-label="Adjacent graph steps"
                  className="mt-2.5 flex flex-wrap items-center gap-1.5"
                >
                  {adjacentNodes.parents.map((p) => (
                    <button
                      key={`parent-${p.id}`}
                      type="button"
                      data-testid={`jump-parent-${p.id}`}
                      onClick={() => handleJumpToAdjacentNode(p)}
                      title={`Jump to parent: ${p.title}`}
                      className="inline-flex max-w-[200px] items-center gap-1.5 rounded-[6px] border border-[var(--border)] bg-[var(--bg-subtle)]/75 px-2 py-0.5 text-[11.5px] text-[var(--ink-secondary)] transition-colors hover:border-[var(--ink-secondary)]/60 hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)] cursor-pointer"
                    >
                      <span aria-hidden="true" className="font-mono text-[10.5px] text-[var(--muted)]">
                        ←
                      </span>
                      <span
                        aria-hidden="true"
                        className="h-1.5 w-1.5 shrink-0 rounded-full"
                        style={{ backgroundColor: statusDotColor(p.status) }}
                      />
                      <span className="truncate">{p.title}</span>
                    </button>
                  ))}
                  {adjacentNodes.children.map((c) => (
                    <button
                      key={`child-${c.id}`}
                      type="button"
                      data-testid={`jump-child-${c.id}`}
                      onClick={() => handleJumpToAdjacentNode(c)}
                      title={`Jump to child: ${c.title}`}
                      className="inline-flex max-w-[200px] items-center gap-1.5 rounded-[6px] border border-[var(--border)] bg-[var(--bg-subtle)]/75 px-2 py-0.5 text-[11.5px] text-[var(--ink-secondary)] transition-colors hover:border-[var(--accent)]/60 hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)] cursor-pointer"
                    >
                      <span
                        aria-hidden="true"
                        className="h-1.5 w-1.5 shrink-0 rounded-full"
                        style={{ backgroundColor: statusDotColor(c.status) }}
                      />
                      <span className="truncate">{c.title}</span>
                      <span aria-hidden="true" className="font-mono text-[10.5px] text-[var(--muted)]">
                        →
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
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

          {inspectorTab === 'chat' ? (
            <div className="flex min-h-0 flex-1 flex-col">
              <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5 text-[14px] leading-relaxed">
                <div className="mx-auto w-full max-w-[680px] space-y-5">
                {/* Distilled context header */}
                <div className="rounded-[9px] border border-[var(--border)] bg-[var(--bg-subtle)] p-3.5 text-[13px] text-[var(--ink-secondary)]">
                  <div className="font-mono text-[10.5px] uppercase tracking-wide text-[var(--muted)]">
                    Current outcome
                  </div>
                  <p className="mt-1 leading-relaxed">{inspectedNode.summary}</p>
                </div>

                {/* Full conversation thread (local or fetched live from /api/rat/chat) */}
                {(() => {
                  const cached = loadedLogs[inspectedNode.id];
                  const messages =
                    inspectedNode.rawLog && inspectedNode.rawLog.length > 0
                      ? inspectedNode.rawLog
                      : cached?.messages ?? [];
                  const effectiveDiff = inspectedNode.diff || cached?.latestDiff;

                  if (cached?.loading) {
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
                          const isLongPaste =
                            entry.role === 'user' &&
                            entry.content.replace(/\r\n/g, '\n').trim().split('\n').length >= 5;
                          const pasteLines = isLongPaste
                            ? entry.content.replace(/\r\n/g, '\n').trim().split('\n').length
                            : 0;
                          const diffLines =
                            entry.diff && entry.diff.trim() ? entry.diff.split('\n').length : 0;

                          if (entry.role === 'user') {
                            return (
                              <div
                                key={entry.id}
                                className="group/turn ml-8 rounded-[12px] bg-[var(--bg-subtle)] border border-[var(--border)]/80 px-3.5 py-2.5 text-[var(--ink)]"
                              >
                                <div className="mb-1 flex items-center justify-between gap-2 font-mono text-[10.5px] uppercase tracking-wide text-[var(--muted)]">
                                  <span>You</span>
                                  {!inspectedNode.isCollapsedStack && (
                                    <button
                                      type="button"
                                      data-testid={`fork-turn-btn-${entry.id}`}
                                      onClick={() => handleForkFromTurn(inspectedNode, entry)}
                                      title="Fork a new child branch from this turn (0 tokens)"
                                      className="rounded-[5px] px-1.5 py-0.5 font-sans text-[11px] normal-case tracking-normal text-[var(--muted)] opacity-75 transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--accent)] group-hover/turn:opacity-100 cursor-pointer"
                                    >
                                      ⑂ Fork branch
                                    </button>
                                  )}
                                </div>
                                {isLongPaste ? (
                                  <details>
                                    <summary className="cursor-pointer text-[12.5px] text-[var(--ink-secondary)] hover:text-[var(--ink)]">
                                      <span className="font-mono text-[11px] text-[var(--muted)]">
                                        Pasted · {pasteLines} lines —{' '}
                                      </span>
                                      {deriveCleanNodeTitle(entry.content, 'Long note')}
                                    </summary>
                                    <pre className="mt-2 max-h-60 overflow-auto whitespace-pre-wrap rounded-[6px] border border-[var(--border)] bg-[var(--bg)] p-2.5 font-mono text-[11.5px] text-[var(--ink-secondary)]">
                                      {entry.content}
                                    </pre>
                                  </details>
                                ) : (
                                  <MarkdownPreview content={entry.content} />
                                )}
                              </div>
                            );
                          }

                          return (
                            <div key={entry.id} className="group/turn py-1 space-y-2.5">
                              {/* Progressive-disclosure 1-line turn trace + 1-click Fork Branch */}
                              <div className="flex items-center gap-2">
                                <details className="group min-w-0 flex-1">
                                  <summary className="flex cursor-pointer list-none items-center gap-2 rounded-[6px] border border-[var(--border)]/70 bg-[var(--bg-subtle)]/60 px-2.5 py-1 font-mono text-[11px] tabular-nums text-[var(--muted)] hover:border-[var(--ink-secondary)]/40 hover:text-[var(--ink)]">
                                    <span className="transition-transform group-open:rotate-90">▸</span>
                                    <span>{entry.agent || inspectedNode.agent}</span>
                                    {entry.tokens ? <span>· {Math.round(entry.tokens / 1000)}k tok</span> : null}
                                    {entry.checkPassed === true && (
                                      <span className="text-[#2E6B4E] dark:text-[#58A87F]">· check ✓</span>
                                    )}
                                    {entry.checkPassed === false && (
                                      <span className="text-[var(--danger)]">· check ✕</span>
                                    )}
                                    {diffLines > 0 && <span>· Diff {diffLines}L</span>}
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
                                    title="Fork a new child branch from this turn (0 tokens)"
                                    className="shrink-0 rounded-[6px] border border-[var(--border)]/80 bg-[var(--bg)] px-2 py-1 text-[11.5px] text-[var(--muted)] transition-colors hover:border-[var(--accent)]/60 hover:text-[var(--accent)] cursor-pointer"
                                  >
                                    ⑂ Fork branch
                                  </button>
                                )}
                              </div>
                              {entry.content && <MarkdownPreview content={entry.content} />}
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

                      {effectiveDiff && !messages.some((m) => m.diff && m.diff.trim()) && (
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

              <div className="shrink-0 border-t border-[var(--border)] bg-[var(--bg)] px-6 py-3.5">
                <div className="mx-auto w-full max-w-[680px] space-y-2">
                {/* Q1=A: Suggest clean 3-line handoff branch when session context is yellow/red */}
                {(() => {
                  const highVital = vitals?.sessions?.find(
                    (s) =>
                      (inspectedNode.agent.toLowerCase().includes('claude') && s.source === 'claude' && s.level !== 'green') ||
                      (inspectedNode.agent.toLowerCase().includes('agy') && s.source === 'antigravity' && s.level !== 'green')
                  );
                  if (!highVital) return null;
                  return (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-[7px] border border-[var(--warning)]/40 bg-[var(--accent-subtle)]/60 px-2.5 py-1.5 text-[11.5px]">
                      <span className="text-[var(--ink-secondary)]">
                        Context <span className="font-mono font-medium text-[var(--warning)]">{Math.round(highVital.contextPct)}%</span> used
                        {highVital.compactions > 0 ? ` · ${highVital.compactions} comp` : ''}
                      </span>
                      <button
                        type="button"
                        data-testid="deep-chat-branch-handoff"
                        disabled={assistBusy === 'handoff'}
                        onClick={() => void handleSmartHandoff(inspectedNode)}
                        className="font-medium text-[var(--accent)] hover:underline cursor-pointer disabled:opacity-45"
                      >
                        {assistBusy === 'handoff'
                          ? 'Summarizing…'
                          : 'Smart handoff to fresh node →'}
                      </button>
                    </div>
                  );
                })()}
                <div className="flex items-end gap-2.5 rounded-[10px] border border-[var(--border)] bg-[var(--bg-subtle)] px-3.5 py-2.5 transition-colors focus-within:border-[var(--ink-secondary)]/60">
                  <textarea
                    ref={deepChatInputRef}
                    rows={2}
                    aria-label={`Deep chat message for ${inspectedNode.title}`}
                    data-testid="deep-chat-input"
                    value={deepChatDraft}
                    onChange={(e) => setDeepChatDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        handleSendDeepChat(inspectedNode);
                      }
                    }}
                    placeholder={`Continue chatting on "${inspectedNode.title}"…`}
                    className="max-h-40 min-h-[48px] min-w-0 flex-1 resize-none bg-transparent text-[14px] leading-relaxed text-[var(--ink)] placeholder:text-[var(--muted)] outline-none"
                  />
                  <button
                    type="button"
                    data-testid="deep-chat-send-btn"
                    disabled={!deepChatDraft.trim()}
                    onClick={() => handleSendDeepChat(inspectedNode)}
                    className="shrink-0 rounded-[7px] bg-[var(--btn-primary)] px-3.5 py-1.5 text-[13px] font-medium text-[var(--btn-primary-ink)] hover:opacity-90 disabled:opacity-35 cursor-pointer"
                  >
                    Send
                  </button>
                </div>
                <div className="mt-1.5 flex items-center justify-between text-[11px] text-[var(--muted)]">
                  <span>Enter to send · Shift+Enter newline · Esc to return to graph</span>
                  {inspectedNode.conversationId && (
                    <button
                      type="button"
                      onClick={() => onOpenRawLog(inspectedNode)}
                      className="text-[var(--accent)] hover:underline cursor-pointer"
                    >
                      Open full thread ↗
                    </button>
                  )}
                </div>
                </div>
              </div>
            </div>
          ) : (
            <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 space-y-5 text-[13px]">
              {/* Cross-repo Needs-you Decision Card (directly adjacent to expandable file diffs) */}
              {inspectedNode.status === 'needs_you' && (
                <NeedsYouTriageCard
                  node={inspectedNode}
                  repoId={inspectedNode.repoId}
                  queueIndex={Math.max(0, triageQueue.currentIndex)}
                  queueTotal={triageQueue.items.length}
                  prevItem={triageQueue.prev}
                  nextItem={triageQueue.next}
                  onJumpToItem={handleOpenTriageItem}
                  onResolve={handleResolveNeedsYou}
                />
              )}

              {/* Expandable Per-File Diffs (auto-expands first file for Needs-you triage) */}
              {(inspectedNode.files.length > 0 ||
                inspectedNode.diff ||
                loadedLogs[inspectedNode.id]?.latestDiff) && (
                <ExpandableFileDiffs
                  nodeId={inspectedNode.id}
                  files={inspectedNode.files}
                  diff={inspectedNode.diff || loadedLogs[inspectedNode.id]?.latestDiff}
                  autoExpandFirst={inspectedNode.status === 'needs_you'}
                />
              )}

              {/* Loop Path */}
              <div>
                <div className="text-[11px] font-medium text-[var(--muted)]">Loop path</div>
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5 font-mono text-[11.5px]">
                  {WORK_STEPS.map((s: Step, idx: number) => {
                    const isCurrent = s === inspectedNode.step;
                    const passed =
                      WORK_STEPS.indexOf(s) < WORK_STEPS.indexOf(inspectedNode.step) ||
                      inspectedNode.status === 'proven' ||
                      inspectedNode.status === 'done';
                    return (
                      <span key={s} className="inline-flex items-center gap-1.5">
                        {idx > 0 && <span className="text-[var(--muted)]">→</span>}
                        <span
                          className={
                            isCurrent && !isSettledStatus(inspectedNode.status)
                              ? 'font-semibold text-[var(--accent)]'
                              : passed
                                ? 'text-[var(--ink)]'
                                : 'text-[var(--muted)]'
                          }
                        >
                          {WORK_STEP_LABELS[s]}
                        </span>
                      </span>
                    );
                  })}
                </div>
              </div>

              {/* Full Outcome Summary */}
              <div>
                <div className="text-[11px] font-medium text-[var(--muted)]">
                  Outcome summary
                </div>
                <p className="mt-1.5 leading-relaxed text-[var(--ink-secondary)]">
                  {inspectedNode.summary}
                </p>
              </div>

              {/* Split into Parallel Tasks (0-token preview) */}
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
                      onClick={() => handleSpawnSplitTasks(inspectedNode, splitDrafts)}
                      className="rounded-[6px] bg-[var(--btn-primary)] px-3 py-1 text-[12px] font-medium text-[var(--btn-primary-ink)] hover:opacity-90 cursor-pointer"
                    >
                      Spawn {splitDrafts.length} tasks
                    </button>
                  </div>
                </div>
              )}

              {/* Actions: Fork / Split / Delete */}
              <div className="space-y-2 border-t border-[var(--border)] pt-3.5">
                <button
                  type="button"
                  data-testid="inspector-fork-btn"
                  onClick={() => {
                    setSelectedIds([inspectedNode.id]);
                    setPendingSpawn(null);
                    setInspectedNodeId(null);
                    window.setTimeout(() => promptInputRef.current?.focus(), 20);
                  }}
                  className="w-full rounded-[7px] border border-[var(--border)] bg-[var(--bg-subtle)] px-3 py-2 text-[12.5px] font-medium text-[var(--ink)] hover:border-[var(--ink-secondary)] cursor-pointer"
                >
                  Fork from this checkpoint
                </button>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    data-testid="inspector-split-btn"
                    onClick={() => handleOpenSplitForNode(inspectedNode)}
                    className="rounded-[7px] border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-[12px] text-[var(--ink-secondary)] hover:border-[var(--ink-secondary)] hover:text-[var(--ink)] cursor-pointer"
                  >
                    Split tasks
                  </button>
                  <button
                    type="button"
                    data-testid="inspector-ai-split-btn"
                    disabled={assistBusy === 'split'}
                    onClick={() => void handleAiSplitNode(inspectedNode)}
                    className="rounded-[7px] border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-[12px] text-[var(--accent)] hover:border-[var(--accent)] cursor-pointer disabled:opacity-45"
                  >
                    {assistBusy === 'split' ? 'Splitting…' : 'AI Split'}
                  </button>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    data-testid="inspector-zoom-btn"
                    onClick={() => {
                      setZoomRootId(inspectedNode.id);
                      setSelectedIds([inspectedNode.id]);
                    }}
                    className="rounded-[7px] border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-[12px] text-[var(--ink-secondary)] hover:border-[var(--ink-secondary)] hover:text-[var(--ink)] cursor-pointer"
                  >
                    Zoom subtree ↘
                  </button>
                  <button
                    type="button"
                    onClick={() => handleShelveNode(inspectedNode)}
                    className="rounded-[7px] border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-[12px] text-[var(--ink-secondary)] hover:border-[var(--ink-secondary)] hover:text-[var(--ink)] cursor-pointer"
                  >
                    Shelve off-canvas
                  </button>
                </div>
              </div>

              {/* Collapsed Raw Transcript / Pasted Input */}
              <details className="border-t border-[var(--border)] pt-3">
                <summary className="cursor-pointer text-[12px] font-medium text-[var(--muted)] hover:text-[var(--ink)]">
                  Raw transcript / pasted input
                </summary>
                <div className="mt-2.5 space-y-2.5 text-[12px]">
                  {inspectedNode.rawInput && (
                    <pre className="max-h-56 overflow-auto rounded-[6px] border border-[var(--border)] bg-[var(--bg-subtle)] p-2.5 whitespace-pre-wrap font-mono text-[11.5px] text-[var(--ink-secondary)]">
                      {inspectedNode.rawInput}
                    </pre>
                  )}
                  {inspectedNode.rawLog && inspectedNode.rawLog.length > 0 ? (
                    inspectedNode.rawLog.map((entry) => (
                      <div key={entry.id} className="text-[var(--ink-secondary)]">
                        <span className="font-mono text-[11px] text-[var(--muted)]">
                          {entry.role === 'user' ? 'you' : entry.agent || inspectedNode.agent}:{' '}
                        </span>
                        <span className="whitespace-pre-wrap">{entry.content}</span>
                      </div>
                    ))
                  ) : !inspectedNode.rawInput ? (
                    <p className="text-[var(--muted)]">No raw transcript captured yet.</p>
                  ) : null}

                  {inspectedNode.conversationId && (
                    <button
                      type="button"
                      onClick={() => onOpenRawLog(inspectedNode)}
                      className="text-[12px] text-[var(--accent)] hover:underline cursor-pointer"
                    >
                      Open legacy thread ↗
                    </button>
                  )}
                </div>
              </details>
            </div>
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
            setInspectorTab('chat');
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
            setInspectorTab('chat');
            focusOnNode(nodeId);
          }}
          onClose={() => setActiveCollision(null)}
        />
      )}

      {!inspectedNode && !resolvedPendingMerge && !resolvedCollisionPair && selectedDomain && (
        <DomainInspectorDrawer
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
          customWidthPx={customChatWidthPx}
          onSelectDomain={(nextId) => handleSelectDomain(nextId)}
          onJumpToWorkNode={(nodeId) => {
            setSelectedDomainId(null);
            if (canvasLens === 'architecture') {
              setCanvasLens('unified');
            }
            if (nodeById.has(nodeId)) {
              setSelectedIds([nodeId]);
              setInspectedNodeId(nodeId);
              setInspectorTab('chat');
              window.requestAnimationFrame(() => {
                window.requestAnimationFrame(() => {
                  focusOnNode(nodeId, layoutRef.current);
                });
              });
              return;
            }
            const archivedHit = repoAntiClutter.repoGhostItems.find(
              (item) => item.entryId === nodeId || item.key === nodeId
            );
            if (archivedHit) {
              setInspectedNodeId(null);
              setInspectedShelvedKey(archivedHit.key);
              return;
            }
            showToast(`Chat "${nodeId}" is archived outside the active canvas.`);
          }}
          onStartTaskInDomain={(dom) => {
            setSelectedDomainId(null);
            if (canvasLens === 'architecture') {
              setCanvasLens('unified');
            }
            setPromptDraft(`[${dom.label}] `);
            window.requestAnimationFrame(() => {
              dockInputRef.current?.focus();
            });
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
        <aside
          aria-label="Shelved item preview"
          data-testid="shelved-preview-drawer"
          className="fixed inset-y-0 right-0 z-40 flex h-full w-full max-w-[400px] shrink-0 flex-col border-l border-[var(--border)] bg-[var(--bg)] text-[var(--ink)] md:static md:w-[372px]"
        >
          <div className="flex items-start justify-between gap-3 border-b border-[var(--border)] px-4 py-3">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 font-mono text-[11px] text-[var(--muted)]">
                <span>
                  {inspectedShelvedItem.tier === 'deep_background' ? 'Deep archive' : 'Shelved'}
                </span>
                <span>·</span>
                <span className="capitalize">{inspectedShelvedItem.workStatus}</span>
                <span>·</span>
                <span>{inspectedShelvedItem.source}</span>
                <span>·</span>
                <span>{formatShortAge(inspectedShelvedItem.updatedMinutesAgo)}</span>
              </div>
              <h2 className="mt-1 text-[15px] font-medium leading-snug text-[var(--ink)]">
                {inspectedShelvedItem.title}
              </h2>
              <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-[12px]">
                <button
                  type="button"
                  data-testid="shelved-drawer-restore-btn"
                  onClick={() => handleRestoreShelvedItem(inspectedShelvedItem)}
                  className="rounded-[6px] bg-[var(--btn-primary)] px-2.5 py-1 font-medium text-[var(--btn-primary-ink)] hover:opacity-90 cursor-pointer"
                >
                  Restore to canvas
                </button>
                {inspectedShelvedItem.workStatus !== 'done' && (
                  <button
                    type="button"
                    data-testid="shelved-drawer-done-btn"
                    onClick={() => handleMarkShelvedDone(inspectedShelvedItem)}
                    className="rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[var(--ink-secondary)] hover:border-[var(--ink-secondary)] hover:text-[var(--ink)] cursor-pointer"
                  >
                    Mark done
                  </button>
                )}
                <button
                  type="button"
                  data-testid="shelved-drawer-bin-btn"
                  onClick={() => handleBinShelvedItem(inspectedShelvedItem)}
                  className="rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[var(--danger)] hover:border-[var(--danger)] cursor-pointer"
                >
                  Bin
                </button>
              </div>
            </div>
            <button
              type="button"
              aria-label="Close shelved preview"
              data-testid="shelved-drawer-close-btn"
              onClick={() => setInspectedShelvedKey(null)}
              className="shrink-0 rounded-[5px] px-2 py-0.5 text-[15px] text-[var(--muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)] cursor-pointer"
            >
              ×
            </button>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 space-y-4 text-[13px]">
            <div>
              <div className="text-[11px] font-medium text-[var(--muted)]">Summary</div>
              <p className="mt-1.5 leading-relaxed text-[var(--ink-secondary)]">
                {inspectedShelvedItem.summary}
              </p>
            </div>

            {inspectedShelvedItem.files.length > 0 && (
              <div>
                <div className="text-[11px] font-medium text-[var(--muted)]">Related files</div>
                <ul className="mt-1.5 space-y-1 font-mono text-[12px] text-[var(--ink-secondary)]">
                  {inspectedShelvedItem.files.map((fp) => (
                    <li key={fp} className="truncate">
                      {fp}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div className="border-t border-[var(--border)] pt-3">
              <div className="text-[11px] font-medium text-[var(--muted)]">
                Transcript / notes preview
              </div>
              {(() => {
                const fetched = loadedArchiveText[inspectedShelvedItem.key];
                const body = inspectedShelvedItem.content || fetched?.content || '';
                if (fetched?.loading) {
                  return (
                    <p className="mt-2 text-[12px] text-[var(--muted)]">
                      Loading archive content…
                    </p>
                  );
                }
                if (body) {
                  return (
                    <pre className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap rounded-[7px] border border-[var(--border)] bg-[var(--bg-subtle)] p-3 font-mono text-[11.5px] leading-relaxed text-[var(--ink-secondary)]">
                      {body}
                    </pre>
                  );
                }
                if (inspectedShelvedItem.node?.rawLog && inspectedShelvedItem.node.rawLog.length > 0) {
                  return (
                    <div className="mt-2 space-y-2 text-[12px]">
                      {inspectedShelvedItem.node.rawLog.map((entry) => (
                        <div key={entry.id} className="text-[var(--ink-secondary)]">
                          <span className="font-mono text-[11px] text-[var(--muted)]">
                            {entry.role === 'user' ? 'you' : entry.agent || inspectedShelvedItem.source}:{' '}
                          </span>
                          <span className="whitespace-pre-wrap">{entry.content}</span>
                        </div>
                      ))}
                    </div>
                  );
                }
                return (
                  <p className="mt-2 text-[12px] text-[var(--muted)]">
                    No raw transcript stored for this archive entry.
                  </p>
                );
              })()}
            </div>
          </div>
        </aside>
      )}

      <WorkGraphQuickSwitcher
        open={quickSwitcherOpen}
        entries={quickJumpEntries}
        activeRepoId={activeRepo.repoId}
        onSelect={handleSelectQuickJump}
        onClose={() => setQuickSwitcherOpen(false)}
      />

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
          showToast(`Mode set to /${m}.`);
        }}
        onChangeEffort={(ef) => {
          setSelectedEffort(ef);
          showToast(`Effort set to ${ef}.`);
        }}
        onChangeLane={(lane) => {
          setSelectedAgent(lane);
          showToast(`Execution lane set to ${lane}.`);
        }}
        onChangeModel={(model) => {
          setSelectedModel(model);
          showToast(model ? `Pinned model ${model}.` : 'Model reset to auto.');
        }}
        onRunSlashCommand={handleRunSlashCommand}
        onLaunchRace={handleLaunchRace}
      />
    </div>
  );
}

export default WorkGraphWorkspace;
