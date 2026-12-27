import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
} from 'react';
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
import { buildHarnessDiagnosis, type LineData, type Step } from '../engine/line';
import {
  addWorkNodeInOverlay,
  buildBezierPath,
  buildWorkGraphWorkspace,
  buildWorkNodeHandoffPrompt,
  clearRepoPositionsInOverlay,
  computeDagLayout,
  computeLineageSet,
  createEmptyWorkGraphOverlay,
  deriveCleanNodeTitle,
  deriveDistilledSummary,
  formatFileStat,
  formatNodeEvidence,
  formatShortAge,
  getWaitingNodesAcrossRepos,
  linkNodesInOverlay,
  NODE_HEIGHT,
  NODE_WIDTH,
  patchWorkNodeInOverlay,
  RANK_STEP_X,
  setNodePositionInOverlay,
  WORK_STEPS,
  WORK_STEP_LABELS,
  type BoardProjectPayload,
  type NodePosition,
  type PositionedNode,
  type RepoWorkGraph,
  type WorkGraphOverlay,
  type WorkNode,
} from '../engine/workGraph';
import { SAMPLE_WORK_GRAPH_REPOS } from '../engine/workGraphSample';
import type { WorkspaceConversation, WorkspaceProject } from '../engine/workspaceStore';
import { DiffPreview } from './DiffPreview';

export interface WorkGraphWorkspaceProps {
  lineData: LineData;
  boardPayloads?: readonly BoardProjectPayload[];
  conversations: readonly WorkspaceConversation[];
  projects: readonly WorkspaceProject[];
  savedOverlay?: WorkGraphOverlay;
  onChangeOverlay: (overlay: WorkGraphOverlay) => void;
  liveAvailable: boolean;
  loading: boolean;
  onRefresh: () => void;
  onDispatchWorkStep: (params: {
    repoId: string;
    title: string;
    prompt: string;
    agent: string;
  }) => string;
  onAnswerWorkStep: (node: WorkNode, reply: string) => string;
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
    case 'done':
      return '#4E8D68';
    default:
      return 'var(--muted)';
  }
}

function statusChipBorder(status: WorkNode['status']): string {
  if (status === 'needs_you') return 'border-[1.5px] border-[var(--accent)]';
  if (status === 'red') return 'border-[1.5px] border-[var(--danger)]';
  return 'border border-[var(--border)]';
}

export function WorkGraphWorkspace({
  lineData,
  boardPayloads = [],
  conversations,
  projects,
  savedOverlay,
  onChangeOverlay,
  liveAvailable,
  onDispatchWorkStep,
  onAnswerWorkStep,
  onOpenRawLog,
  onOpenLegacyRuns,
  onOpenSettings,
}: WorkGraphWorkspaceProps) {
  const [overlay, setOverlay] = useState<WorkGraphOverlay>(
    () => savedOverlay ?? createEmptyWorkGraphOverlay()
  );

  useEffect(() => {
    if (savedOverlay && savedOverlay !== overlay) {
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

  const [activeRepoId, setActiveRepoId] = useState<string>(
    () => workspace.repos[0]?.repoId ?? 'rat'
  );
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [inspectedNodeId, setInspectedNodeId] = useState<string | null>(null);
  const [mobileRailOpen, setMobileRailOpen] = useState(false);
  const [harnessOpen, setHarnessOpen] = useState(false);
  const [promptDraft, setPromptDraft] = useState('');
  const [selectedAgent, setSelectedAgent] = useState<'claude' | 'agy'>('claude');
  const [wireDrag, setWireDrag] = useState<WireDragState | null>(null);
  const [pendingSpawn, setPendingSpawn] = useState<PendingSpawnPoint | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);

  // Canvas viewport transform + live drag preview coordinates
  const [transform, setTransform] = useState<ViewportTransform>({ x: 36, y: 48, scale: 1 });
  const [dragPreviewPos, setDragPreviewPos] = useState<Record<string, NodePosition>>({});

  const canvasRef = useRef<HTMLDivElement | null>(null);
  const promptInputRef = useRef<HTMLTextAreaElement | null>(null);
  const toastTimerRef = useRef<number | null>(null);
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

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  const showToast = useCallback((text: string, undoOverlay?: WorkGraphOverlay) => {
    setToast({ text, undoOverlay });
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 3800);
  }, []);

  const commitOverlay = useCallback(
    (
      updater: (prev: WorkGraphOverlay) => WorkGraphOverlay,
      toastText?: string,
      allowUndo = false
    ) => {
      setOverlay((prev) => {
        const next = updater(prev);
        if (next === prev) return prev;
        onChangeOverlay(next);
        if (toastText) showToast(toastText, allowUndo ? prev : undefined);
        return next;
      });
    },
    [onChangeOverlay, showToast]
  );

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

  const waitingItems = useMemo(() => getWaitingNodesAcrossRepos(workspace), [workspace]);

  const mergedPositions = useMemo(
    () => ({ ...overlay.positions, ...dragPreviewPos }),
    [overlay.positions, dragPreviewPos]
  );

  const layout = useMemo(
    () => computeDagLayout(activeRepo.nodes, mergedPositions),
    [activeRepo.nodes, mergedPositions]
  );

  const positionedById = useMemo(
    () => new Map<string, PositionedNode>(layout.nodes.map((p) => [p.node.id, p])),
    [layout.nodes]
  );

  const nodeById = useMemo(
    () => new Map<string, WorkNode>(activeRepo.nodes.map((n) => [n.id, n])),
    [activeRepo.nodes]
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

  const lineage = useMemo(
    () => computeLineageSet(activeRepo.nodes, layout.edges, validSelectedIds),
    [activeRepo.nodes, layout.edges, validSelectedIds]
  );

  // --- Viewport Fit & Smooth Center Helpers ---

  const fitGraphToViewport = useCallback(
    (targetBounds = layout.bounds) => {
      const el = canvasRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (rect.width < 10 || rect.height < 10) return;
      const fitted = computeResponsiveFitViewport(targetBounds, rect.width, rect.height, {
        padding: rect.width < 520 ? 20 : 40,
        minScale: 0.24,
        maxScale: 1.0,
        bottomInset: DOCK_BOTTOM_INSET,
      });
      setTransform(fitted);
    },
    [layout.bounds]
  );

  const centerOnNode = useCallback(
    (nodeId: string, customLayout = layout) => {
      const el = canvasRef.current;
      const pos = customLayout.nodes.find((p) => p.node.id === nodeId);
      if (!el || !pos) return;
      const rect = el.getBoundingClientRect();
      if (rect.width < 10 || rect.height < 10) return;
      const targetScale = clampScale(Math.max(transform.scale, 0.92), GRAPH_MIN_SCALE_TOUCH, 1.05);
      const next = computeCenterOnNodeTransform({
        nodeX: pos.x,
        nodeY: pos.y,
        nodeWidth: pos.width,
        nodeHeight: pos.height,
        viewportWidth: rect.width,
        viewportHeight: rect.height,
        scale: targetScale,
        bottomInset: DOCK_BOTTOM_INSET,
      });
      setTransform(next);
    },
    [layout, transform.scale]
  );

  // Auto-fit whenever switching repos (or center on requested waiting node)
  useEffect(() => {
    const raf = window.requestAnimationFrame(() => {
      if (pendingCenterNodeIdRef.current) {
        const targetId = pendingCenterNodeIdRef.current;
        pendingCenterNodeIdRef.current = null;
        centerOnNode(targetId, layout);
      } else {
        fitGraphToViewport(layout.bounds);
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [activeRepo.repoId]);

  // Global Escape clears selection / closes inspector & harness popover
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (harnessOpen) {
        setHarnessOpen(false);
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
      if (validSelectedIds.length > 0) {
        setSelectedIds([]);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [harnessOpen, inspectedNodeId, pendingSpawn, validSelectedIds.length, wireDrag]);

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

  // --- Canvas Pan / Zoom / Pinch Handlers ---

  const handleCanvasWheel = useCallback((e: ReactWheelEvent<HTMLDivElement>) => {
    e.preventDefault();
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return;
    const focal: Point2D = {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
    };
    const factor = e.deltaY < 0 ? 1.09 : 0.92;
    setTransform((prev) =>
      computeZoomAroundPoint(
        prev,
        prev.scale * factor,
        focal,
        GRAPH_MIN_SCALE_TOUCH,
        GRAPH_MAX_SCALE
      )
    );
  }, []);

  const handleCanvasPointerDown = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      const rect = canvasRef.current?.getBoundingClientRect();
      if (!rect) return;

      activePointersRef.current.set(e.pointerId, {
        x: e.clientX - rect.left,
        y: e.clientY - rect.top,
      });

      if (activePointersRef.current.size === 2) {
        const pts = Array.from(activePointersRef.current.values());
        panDragRef.current = null;
        pinchStartRef.current = {
          transform,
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
        startTransform: transform,
        moved: false,
      };
    },
    [transform]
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

      // 2. Node dragging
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
          setDragPreviewPos({
            [drag.nodeId]: {
              x: Math.round(drag.startX + dx / transform.scale),
              y: Math.round(drag.startY + dy / transform.scale),
            },
          });
        }
        return;
      }

      // 3. Touch pinch-zoom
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
        setTransform(
          computePinchTransform({
            startTransform: pinchStartRef.current.transform,
            startDistance: pinchStartRef.current.distance,
            startMidpoint: pinchStartRef.current.midpoint,
            currentDistance: dist,
            currentMidpoint: mid,
            minScale: GRAPH_MIN_SCALE_TOUCH,
            maxScale: GRAPH_MAX_SCALE,
          })
        );
        return;
      }

      // 4. Empty canvas pan
      if (panDragRef.current && panDragRef.current.pointerId === e.pointerId) {
        const pan = panDragRef.current;
        const dx = e.clientX - pan.startClientX;
        const dy = e.clientY - pan.startClientY;
        if (!pan.moved && exceededPanThreshold(dx, dy, 4)) {
          pan.moved = true;
        }
        if (pan.moved) {
          setTransform({
            scale: pan.startTransform.scale,
            x: Math.round(pan.startTransform.x + dx),
            y: Math.round(pan.startTransform.y + dy),
          });
        }
      }
    },
    [clientToWorld, layout.nodes, transform.scale, wireDrag]
  );

  const handleCanvasPointerUp = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      activePointersRef.current.delete(e.pointerId);
      if (activePointersRef.current.size < 2) {
        pinchStartRef.current = null;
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
        const finalPos = dragPreviewPos[drag.nodeId];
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
        if (wasClick) {
          setSelectedIds([]);
          setPendingSpawn(null);
          setHarnessOpen(false);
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
      setPendingSpawn(null);
      if (e.shiftKey) {
        setSelectedIds((prev) =>
          prev.includes(nodeId) ? prev.filter((id) => id !== nodeId) : [...prev, nodeId]
        );
      } else {
        setSelectedIds([nodeId]);
      }
    },
    []
  );

  const handleNodeDoubleClick = useCallback((e: React.MouseEvent, nodeId: string) => {
    e.stopPropagation();
    setSelectedIds([nodeId]);
    setInspectedNodeId(nodeId);
  }, []);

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
    const cleanLayout = computeDagLayout(activeRepo.nodes, {});
    fitGraphToViewport(cleanLayout.bounds);
    showToast('Tidied graph layout.');
  }, [activeRepo.nodes, fitGraphToViewport, onChangeOverlay, overlay, showToast]);

  const handleResetZoom = useCallback(() => {
    const el = canvasRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    setTransform((prev) =>
      computeZoomAroundPoint(
        prev,
        1.0,
        { x: rect.width / 2, y: (rect.height - DOCK_BOTTOM_INSET) / 2 },
        GRAPH_MIN_SCALE_TOUCH,
        GRAPH_MAX_SCALE
      )
    );
  }, []);

  // --- Dock Submission (Spawn Child / Fork / Merge / Root / Resolve needs_you) ---

  const singleSelectedNeedsYou =
    selectedNodes.length === 1 && selectedNodes[0].status === 'needs_you'
      ? selectedNodes[0]
      : null;

  const handleResolveNeedsYou = useCallback(
    (node: WorkNode, answer: string) => {
      const trimmed = answer.trim();
      if (!trimmed) return;
      const convId = onAnswerWorkStep(node, trimmed);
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
        `Resolved "${node.title}".`,
        true
      );
      setPromptDraft('');
    },
    [commitOverlay, onAnswerWorkStep]
  );

  const handleSubmitDock = useCallback(() => {
    const raw = promptDraft.trim();
    if (!raw) return;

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

  const handleDockKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
        e.preventDefault();
        handleSubmitDock();
      }
    },
    [handleSubmitDock]
  );

  // --- Rail Selection Handlers ---

  const handleSelectRepo = useCallback((repoId: string) => {
    setActiveRepoId(repoId);
    setSelectedIds([]);
    setInspectedNodeId(null);
    setPendingSpawn(null);
    setMobileRailOpen(false);
  }, []);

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

  // --- Single 196px Left Rail ---

  const renderLeftRail = () => (
    <aside
      aria-label="Work Graph repositories"
      className="relative flex h-full w-[196px] shrink-0 flex-col border-r border-[var(--border)] bg-[var(--bg-sidebar)] text-[var(--ink)] select-none"
    >
      <div className="flex items-baseline justify-between px-3.5 pt-4 pb-2.5">
        <span className="font-editorial text-[15.5px] font-medium tracking-[-0.01em] text-[var(--ink)]">
          Work Graph
        </span>
        {workspace.source === 'sample' && (
          <span className="text-[11px] text-[var(--muted)]">Sample</span>
        )}
      </div>

      {/* Top Section: Waiting on you (1-3 cross-repo needs_you nodes) */}
      <div className="px-3.5 pt-1 pb-1 text-[11px] font-medium text-[var(--muted)]">
        Waiting on you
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
                onClick={() => handleJumpToWaitingNode(repoId, node.id)}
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
          const hasNeedsYou = repo.nodes.some((n) => n.status === 'needs_you');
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
                  {repo.nodes.length}
                </span>
              </span>
            </button>
          );
        })}
      </nav>

      {/* Bottom of Rail: Harness Stats Popover + Legacy chats + Settings */}
      <div className="relative shrink-0 border-t border-[var(--border)] px-2 py-2 space-y-0.5 text-[12px]">
        <button
          type="button"
          data-testid="harness-stats-toggle"
          aria-expanded={harnessOpen}
          onClick={() => setHarnessOpen((v) => !v)}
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
            aria-label="Harness loop statistics"
            className="absolute bottom-[106px] left-2.5 z-40 w-[264px] rounded-[8px] border border-[var(--border)] bg-[var(--bg)] p-3 text-[12px] text-[var(--ink)]"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium">
                Harness loop ({workspace.totalCounts.turns} turns)
              </span>
              <button
                type="button"
                onClick={() => setHarnessOpen(false)}
                className="text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
              >
                ×
              </button>
            </div>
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
    <div className="relative flex h-full min-h-0 flex-1 overflow-hidden bg-[var(--bg)] text-[var(--ink)]">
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
          onWheel={handleCanvasWheel}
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
          {/* Quiet Top-Left Canvas Title (Mobile Menu + Repo Title) */}
          <div
            onPointerDown={(e) => e.stopPropagation()}
            className="pointer-events-auto absolute top-3.5 left-4 z-20 flex items-center gap-2.5"
          >
            <button
              type="button"
              data-testid="mobile-workgraph-menu"
              onClick={() => setMobileRailOpen(true)}
              className="rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[12.5px] font-medium text-[var(--ink)] hover:bg-[var(--bg-subtle)] md:hidden cursor-pointer"
            >
              Repos
            </button>
            <h1 className="font-editorial text-[19px] font-normal tracking-[-0.01em] text-[var(--ink)]">
              {activeRepo.repoId}
            </h1>
            <span className="hidden sm:inline font-mono text-[11.5px] tabular-nums text-[var(--muted)]">
              {activeRepo.nodes.length} nodes
            </span>
          </div>

          {/* Quiet Top-Right Canvas Pill Bar (Tidy · Fit · 100%) */}
          <div
            onPointerDown={(e) => e.stopPropagation()}
            className="pointer-events-auto absolute top-3.5 right-4 z-20 flex items-center rounded-[7px] border border-[var(--border)] bg-[var(--bg)] text-[12px] text-[var(--ink-secondary)]"
          >
            <button
              type="button"
              data-testid="canvas-tidy-btn"
              onClick={handleTidy}
              className="px-2.5 py-1 hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)] rounded-l-[6px] whitespace-nowrap cursor-pointer"
            >
              Tidy
            </button>
            <span className="h-3.5 w-px bg-[var(--border)]" aria-hidden="true" />
            <button
              type="button"
              data-testid="canvas-fit-btn"
              onClick={() => fitGraphToViewport(layout.bounds)}
              className="px-2.5 py-1 hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)] whitespace-nowrap cursor-pointer"
            >
              Fit
            </button>
            <span className="h-3.5 w-px bg-[var(--border)]" aria-hidden="true" />
            <button
              type="button"
              data-testid="canvas-zoom-reset-btn"
              onClick={handleResetZoom}
              className="px-2.5 py-1 font-mono text-[11.5px] tabular-nums hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)] rounded-r-[6px] whitespace-nowrap cursor-pointer"
            >
              {Math.round(transform.scale * 100)}%
            </button>
          </div>

          {/* Transformed 2D World Layer */}
          <div
            style={{
              transform: `translate3d(${transform.x}px, ${transform.y}px, 0) scale(${transform.scale})`,
              transformOrigin: '0 0',
            }}
            className="pointer-events-none absolute top-0 left-0 will-change-transform"
          >
            {/* SVG Cubic Bezier Edge Layer Underneath Nodes */}
            <svg
              width={Math.max(4000, layout.bounds.maxX + 1200)}
              height={Math.max(3000, layout.bounds.maxY + 1200)}
              className="pointer-events-none absolute top-0 left-0 overflow-visible"
              aria-hidden="true"
            >
              <defs>
                <marker
                  id="wg-arrow-default"
                  viewBox="0 0 10 10"
                  refX="8"
                  refY="5"
                  markerWidth="6"
                  markerHeight="6"
                  orient="auto-start-reverse"
                >
                  <path d="M 1 2 L 8 5 L 1 8 z" fill="var(--muted)" fillOpacity="0.65" />
                </marker>
                <marker
                  id="wg-arrow-active"
                  viewBox="0 0 10 10"
                  refX="8"
                  refY="5"
                  markerWidth="6"
                  markerHeight="6"
                  orient="auto-start-reverse"
                >
                  <path d="M 1 2 L 8 5 L 1 8 z" fill="var(--accent)" />
                </marker>
              </defs>

              {layout.edges.map((edge) => {
                const hasSelection = validSelectedIds.length > 0;
                const isLineage = lineage.edgeIds.has(edge.id);
                return (
                  <path
                    key={edge.id}
                    data-testid={edge.id}
                    d={edge.path}
                    fill="none"
                    stroke={isLineage ? 'var(--accent)' : 'var(--muted)'}
                    strokeOpacity={hasSelection ? (isLineage ? 0.95 : 0.24) : 0.55}
                    strokeWidth={isLineage ? 2 : 1.4}
                    markerEnd={
                      isLineage ? 'url(#wg-arrow-active)' : 'url(#wg-arrow-default)'
                    }
                  />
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
              const dimmed =
                validSelectedIds.length > 0 && !lineage.nodeIds.has(node.id);

              return (
                <div
                  key={node.id}
                  role="button"
                  tabIndex={0}
                  data-testid={`graph-node-${node.id}`}
                  aria-label={`${node.title}, ${WORK_STEP_LABELS[node.step]}, ${node.agent}`}
                  aria-pressed={isSelected}
                  onPointerDown={(e) => handleNodePointerDown(e, p)}
                  onClick={(e) => handleNodeClick(e, node.id)}
                  onDoubleClick={(e) => handleNodeDoubleClick(e, node.id)}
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
                    opacity: dimmed ? 0.48 : 1,
                  }}
                  className={`group pointer-events-auto absolute top-0 left-0 flex flex-col justify-between rounded-[8px] bg-[var(--bg)] px-3.5 py-2.5 text-left select-none transition-opacity cursor-pointer ${statusChipBorder(
                    node.status
                  )} ${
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

                  {/* Top Micro-Line (11px tabular mono): dot + loop stage + agent */}
                  <div className="flex items-center justify-between gap-2 font-mono text-[11px] tabular-nums text-[var(--muted)]">
                    <span className="inline-flex items-center gap-1.5">
                      <span
                        className="h-[6px] w-[6px] shrink-0 rounded-full"
                        style={{ backgroundColor: statusDotColor(node.status) }}
                        aria-hidden="true"
                      />
                      <span className="text-[var(--ink-secondary)]">
                        {WORK_STEP_LABELS[node.step]}
                      </span>
                    </span>
                    <span>{node.agent}</span>
                  </div>

                  {/* Middle (13.5px medium, line-clamp-2): clean short title */}
                  <div className="line-clamp-2 text-[13.5px] font-medium leading-[1.28] text-[var(--ink)]">
                    {node.title}
                  </div>

                  {/* Bottom Micro-Line (11px mono --muted): compact outcome / evidence */}
                  <div className="truncate font-mono text-[11px] tabular-nums text-[var(--muted)]">
                    {formatNodeEvidence(node)}
                  </div>
                </div>
              );
            })}
          </div>

          {/* ONE Floating Bottom Prompt Dock (The ONLY Input on Screen) */}
          <div
            onPointerDown={(e) => e.stopPropagation()}
            className="pointer-events-none absolute inset-x-0 bottom-4 z-30 flex justify-center px-3 sm:px-5"
          >
            <div
              data-testid="floating-prompt-dock"
              className="pointer-events-auto w-full max-w-[660px] rounded-[12px] border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2.5"
            >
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
                          onClick={() => setInspectedNodeId(singleSelectedNeedsYou.id)}
                          className="text-[var(--muted)] hover:text-[var(--ink)] hover:underline cursor-pointer"
                        >
                          Inspect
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
                        Merging {selectedNodes.length} branches:
                      </span>{' '}
                      {selectedNodes.map((n) => n.title).join(' + ')}
                    </span>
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
                        data-testid="dock-inspect-btn"
                        onClick={() => setInspectedNodeId(selectedNodes[0].id)}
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
                        ? 'Combine selected branches (Enter)…'
                        : selectedNodes.length === 1
                          ? 'Next step or paste external AI notes…'
                          : 'Describe a task or paste external AI notes…'
                  }
                  className="max-h-28 min-h-[38px] min-w-0 flex-1 resize-none bg-transparent py-1.5 text-[13.5px] leading-snug text-[var(--ink)] placeholder:text-[var(--muted)] outline-none"
                />

                {pastedLineCount >= 3 && (
                  <span className="shrink-0 pb-2 font-mono text-[11px] tabular-nums text-[var(--muted)]">
                    {pastedLineCount}L
                  </span>
                )}

                {!singleSelectedNeedsYou && (
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedAgent((a) => (a === 'claude' ? 'agy' : 'claude'))
                    }
                    title="Switch agent"
                    className="shrink-0 rounded-[6px] border border-[var(--border)] bg-[var(--bg-subtle)] px-2 py-1.5 font-mono text-[11.5px] text-[var(--ink-secondary)] hover:text-[var(--ink)] cursor-pointer"
                  >
                    {selectedAgent}
                  </button>
                )}

                <button
                  type="button"
                  data-testid="dock-send-btn"
                  disabled={!promptDraft.trim()}
                  onClick={handleSubmitDock}
                  className="shrink-0 rounded-[7px] bg-[var(--btn-primary)] px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--btn-primary-ink)] hover:opacity-90 disabled:opacity-35 whitespace-nowrap cursor-pointer"
                >
                  {singleSelectedNeedsYou ? 'Answer' : 'Run'}
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* LangGraph-Studio Style Slide-Over Inspector (340px, Double-Click / Inspect Only) */}
      {inspectedNode && (
        <aside
          aria-label="Node checkpoint inspector"
          data-testid="node-inspector-sheet"
          className="fixed inset-y-0 right-0 z-40 flex h-full w-full max-w-[340px] shrink-0 flex-col border-l border-[var(--border)] bg-[var(--bg)] text-[var(--ink)] md:static md:w-[340px]"
        >
          <div className="flex items-start justify-between gap-3 border-b border-[var(--border)] px-4 py-3.5">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 font-mono text-[11px] text-[var(--muted)]">
                <span
                  className="h-[6px] w-[6px] rounded-full"
                  style={{ backgroundColor: statusDotColor(inspectedNode.status) }}
                  aria-hidden="true"
                />
                <span>{inspectedNode.agent}</span>
                <span>·</span>
                <span>{formatShortAge(inspectedNode.updatedMinutesAgo)}</span>
              </div>
              <h2 className="mt-1 text-[15px] font-medium leading-snug text-[var(--ink)]">
                {inspectedNode.title}
              </h2>
            </div>
            <button
              type="button"
              aria-label="Close inspector"
              data-testid="inspector-close-btn"
              onClick={() => setInspectedNodeId(null)}
              className="shrink-0 rounded-[5px] px-2 py-0.5 text-[15px] text-[var(--muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)] cursor-pointer"
            >
              ×
            </button>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 space-y-5 text-[13px]">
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
                          isCurrent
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

            {/* Touched Files & DiffPreview */}
            {(inspectedNode.files.length > 0 || inspectedNode.diff) && (
              <div className="space-y-2">
                <div className="text-[11px] font-medium text-[var(--muted)]">
                  Touched files
                </div>
                {inspectedNode.files.length > 0 && (
                  <ul className="space-y-1 font-mono text-[12px] tabular-nums text-[var(--ink-secondary)]">
                    {inspectedNode.files.map((f) => (
                      <li key={f.path} className="truncate">
                        {formatFileStat(f)}
                      </li>
                    ))}
                  </ul>
                )}
                {inspectedNode.diff && <DiffPreview diff={inspectedNode.diff} />}
              </div>
            )}

            {/* Fork from Checkpoint Action */}
            <div className="border-t border-[var(--border)] pt-3.5">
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
        </aside>
      )}

      {/* Subtle Toast */}
      {toast && (
        <div
          role="status"
          data-testid="workgraph-toast"
          className="fixed top-14 right-4 z-50 flex items-center gap-3 rounded-[7px] border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-[12px] text-[var(--ink)]"
        >
          <span>{toast.text}</span>
          {toast.undoOverlay && (
            <button
              type="button"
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
          )}
        </div>
      )}
    </div>
  );
}

export default WorkGraphWorkspace;
