import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { apiFetch, saveApiToken } from './engine/apiToken';
import {
  createProject,
  makeId,
  renameProject,
  setConversationArchived,
  switchProject,
  type WorkspaceConversation,
  type ConversationMessage,
} from './engine/workspaceStore';
import type { PaletteItem, PaletteScope } from './engine/commandPalette';
import { patchGraphSnapshot, readGraphSnapshot } from './engine/graphCache';
import { SAMPLE_LINE_DATA, type LineData } from './engine/line';
import type { RepoTurnRequest } from './engine/repoTurn';
import { STOPPED, stopRepoTurns, useRepoTurns } from './hooks/useRepoTurns';
import { isPrimaryModifier, onApplePlatform } from './engine/keyboardShortcuts';
import {
  deriveConversationIdFromRun,
  findOpenNeedsYouQuestion,
  formatDocumentTitle,
  formatStepsSummary,
  formatStatusWord,
  formatTreeDataSpend,
  resolveSendTarget,
  shouldRenderTreeAsGraph,
  type UnseenRunOutcome,
} from './engine/runsModel';
import {
  readKeepAwakePref,
  writeKeepAwakePref,
} from './engine/pwaHelpers';
import {
  createCustomTaskTemplate,
  mergeTaskTemplates,
  readCustomTaskTemplates,
  writeCustomTaskTemplates,
  type QuickTaskTemplate,
} from './engine/taskTemplates';
import { leafCount, treeRoute, type TreeData } from './engine/treeView';
import {
  computeAttentionCount,
  inferNeedsYouGateKind,
  pickNextAttentionRun,
  resolveInitialUiMode,
  writeSavedUiMode,
  type UiMode,
} from './engine/uiMode';
import { useRatCore, type RatCoreSessionMode } from './hooks/useRatCore';
import {
  useRuns,
  type DecideNeedsYouParams,
  type UpdateNodeParams,
} from './hooks/useRuns';
import { useTurnExecution, type RightDrawerState } from './hooks/useTurnExecution';
import { useWakeLock } from './hooks/useWakeLock';
import { useWorkspacePersistence } from './hooks/useWorkspacePersistence';
import { CommandPalette } from './components/CommandPalette';
import { ErrorBoundary } from './components/ErrorBoundary';
import { GraphCanvas } from './components/GraphCanvas';
import { GraphNodeInspector } from './components/GraphNodeInspector';
import { WorkGraphWorkspace, type DispatchWorkStep } from './components/WorkGraphWorkspace';
import type { UsagePool } from './engine/usage';
import { NeedsYouReplyForm } from './components/NeedsYouReplyForm';
import {
  applyArchiveMutationToOverlay,
  applyArchiveMutationToState,
  createEmptyArchiveState,
  createEmptyWorkGraphOverlay,
  putAwayUnsentCopy,
  settleStepInOverlay,
  unsentStepInOverlay,
  type ArchiveEntryRecord,
  type ArchiveStateData,
  type ArchiveStateMutation,
  type BoardProjectPayload,
  type WorkGraphOverlay,
  type WorkNode,
} from './engine/workGraph';
import { OfflineIndicator } from './components/PWAInstallControl';
import { PromptInput } from './components/PromptInput';
import { RunTextView } from './components/RunTextView';
import { SettingsView } from './components/SettingsView';
import { TaskLaunchSheet } from './components/TaskLaunchSheet';
import { TouchBottomSheet } from './components/TouchBottomSheet';
import { WorkspaceSidebar } from './components/WorkspaceSidebar';

interface ToastState {
  message: string;
  actionLabel?: string;
  onAction?: () => void;
}

function headerStatusColor(status: string): string {
  if (status === 'needs_you') return 'text-[var(--warning)]';
  if (status === 'failed') return 'text-[var(--danger)]';
  return 'text-[var(--muted)]';
}

function readViewportWidth(): number {
  return typeof window === 'undefined' ? 1280 : window.innerWidth;
}

function readInitialMode(): UiMode {
  if (typeof window === 'undefined') return 'author';
  const coarsePointer =
    typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
  return resolveInitialUiMode(
    { coarsePointer, viewportWidth: window.innerWidth },
    window.localStorage
  );
}

function RatApp() {
  const [uiMode, setUiMode] = useState<UiMode>(readInitialMode);
  const [viewportWidth, setViewportWidth] = useState<number>(readViewportWidth);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [lineOpen, setLineOpen] = useState<boolean>(() =>
    typeof window === 'undefined' ? true : !treeRoute(window.location.hash)
  );
  // Open on the graph as it was last seen; the refresh below replaces it within seconds
  const [remembered] = useState(() => readGraphSnapshot<LineData>());
  const [lineData, setLineData] = useState<LineData>(remembered?.line ?? SAMPLE_LINE_DATA);
  const [boardPayloads, setBoardPayloads] = useState<BoardProjectPayload[]>(remembered?.boards ?? []);
  const [archiveState, setArchiveState] = useState<ArchiveStateData>(createEmptyArchiveState);
  const [archiveEntries, setArchiveEntries] = useState<ArchiveEntryRecord[]>([]);
  const [usage, setUsage] = useState<UsagePool[] | null>(null);
  const [lineIsSample, setLineIsSample] = useState(!remembered?.line);
  // False until the first answer, so sample data is never shown while real data is on its way
  const [lineSettled, setLineSettled] = useState(Boolean(remembered?.line));
  const [lineLoading, setLineLoading] = useState(false);
  const refreshInFlightRef = useRef(false);
  const [focusNewProject, setFocusNewProject] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [superviseRunsOpen, setSuperviseRunsOpen] = useState(false);
  const [launchSheetOpen, setLaunchSheetOpen] = useState(false);
  const [offlineDetailsOpen, setOfflineDetailsOpen] = useState(false);
  const [tokenDraft, setTokenDraft] = useState('');
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteScope, setPaletteScope] = useState<PaletteScope>('all');
  const [stubMode, setStubMode] = useState(false);
  const [serverModel, setServerModel] = useState('gemini-2.5-flash');
  const [toast, setToast] = useState<ToastState | null>(null);
  const [unseenOutcome, setUnseenOutcome] = useState<UnseenRunOutcome>(null);
  const [lifecycleBusy, setLifecycleBusy] = useState(false);
  const [customTemplates, setCustomTemplates] = useState<QuickTaskTemplate[]>(() =>
    typeof window === 'undefined' ? [] : readCustomTaskTemplates(window.localStorage)
  );
  const [keepAwakeEnabled, setKeepAwakeEnabled] = useState<boolean>(() =>
    typeof window === 'undefined' ? true : readKeepAwakePref(window.localStorage)
  );

  const toastTimerRef = useRef<number | null>(null);
  const promptRef = useRef<HTMLTextAreaElement | null>(null);
  const prevRunStatusesRef = useRef<Map<string, string>>(new Map());

  const isSuperviseMode = uiMode === 'supervise';
  const isCompactViewport = viewportWidth < 768;
  const isTabletLandscape = viewportWidth >= 1024;

  useEffect(() => {
    const onResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const handleSetUiMode = useCallback((next: UiMode) => {
    setUiMode(next);
    if (typeof window !== 'undefined') {
      writeSavedUiMode(next, window.localStorage);
    }
    setMobileMenuOpen(false);
    setSuperviseRunsOpen(false);
    setLaunchSheetOpen(false);
  }, []);

  const showToast = useCallback((next: ToastState, durationMs = 3000) => {
    setToast(next);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), durationMs);
  }, []);

  const notify = useCallback(
    (msg: string) => {
      showToast({ message: msg }, 2600);
    },
    [showToast]
  );

  const persistence = useWorkspacePersistence(notify);
  const { workspace, setWorkspace, notes, enabledToolIds, syncState } = persistence;
  const ratCore = useRatCore(true);

  const activeProject = useMemo(
    () => workspace.projects.find((p) => p.id === workspace.activeProjectId) ?? workspace.projects[0],
    [workspace.activeProjectId, workspace.projects]
  );

  // Single source of truth for what is selected; runningConversationId comes from turn execution.
  const [runningConversationIdState, setRunningConversationIdState] = useState<string | null>(null);

  const runs = useRuns({
    conversations: workspace.conversations,
    activeProjectId: activeProject?.id ?? '',
    runningConversationId: runningConversationIdState,
  });

  const attentionCount = useMemo(() => computeAttentionCount(runs.runs), [runs.runs]);
  const nextAttentionRun = useMemo(
    () => pickNextAttentionRun(runs.runs, runs.selectedRunId),
    [runs.runs, runs.selectedRunId]
  );
  const allTemplates = useMemo(
    () => mergeTaskTemplates(customTemplates),
    [customTemplates]
  );

  // Derive the active conversation strictly from the single selectedRunId source of truth
  const selectedConversationId = useMemo(
    () => deriveConversationIdFromRun(runs.selectedRunId),
    [runs.selectedRunId]
  );

  const selectedConversation = useMemo(() => {
    if (!selectedConversationId) return null;
    return workspace.conversations.find((c) => c.id === selectedConversationId) ?? null;
  }, [selectedConversationId, workspace.conversations]);

  const archivedConversations = useMemo(
    () =>
      workspace.conversations
        .filter((c) => c.archived && c.messages.length > 0)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    [workspace.conversations]
  );

  const noopSetDrawer = useCallback((_next: RightDrawerState | ((p: RightDrawerState) => RightDrawerState)) => {}, []);
  const noopSetExpanded = useCallback((_next: boolean | ((v: boolean) => boolean)) => {}, []);

  const turn = useTurnExecution({
    workspace,
    setWorkspace,
    activeProject,
    draftScopeId: runs.selectedRunId ?? 'empty',
    notes,
    enabledToolIds,
    syncState,
    ratCore,
    raceMode: false,
    raceLanes: ['agy-claude', 'ollama'],
    serverModel,
    setExpanded: noopSetExpanded,
    setDrawer: noopSetDrawer,
    handleCreateNote: persistence.handleCreateNote,
    notify,
  });

  useEffect(() => {
    setRunningConversationIdState(turn.runningConversationId);
  }, [turn.runningConversationId]);

  // Keep workspace.activeConversationId synced from the single selectedRunId source of truth
  useEffect(() => {
    if (selectedConversationId && workspace.activeConversationId !== selectedConversationId) {
      setWorkspace((prev) =>
        prev.activeConversationId === selectedConversationId
          ? prev
          : { ...prev, activeConversationId: selectedConversationId }
      );
    }
  }, [selectedConversationId, setWorkspace, workspace.activeConversationId]);

  // Browser tab title badge (no sounds or popups): flag needs_you, running, or unseen completion while hidden
  useEffect(() => {
    const prev = prevRunStatusesRef.current;
    const isHidden = typeof document !== 'undefined' && document.hidden;
    for (const run of runs.runs) {
      if (run.isSample) continue;
      const before = prev.get(run.id);
      if (isHidden && before === 'running' && run.status !== 'running') {
        if (run.status === 'failed') {
          setUnseenOutcome('failed');
        } else if (run.status === 'done' || run.status === 'unverified') {
          setUnseenOutcome((cur) => (cur === 'failed' ? 'failed' : 'done'));
        }
      }
    }
    const nextMap = new Map<string, string>();
    for (const run of runs.runs) {
      if (!run.isSample) nextMap.set(run.id, run.status);
    }
    prevRunStatusesRef.current = nextMap;
  }, [runs.runs]);

  useEffect(() => {
    const clearIfVisible = () => {
      if (!document.hidden) setUnseenOutcome(null);
    };
    document.addEventListener('visibilitychange', clearIfVisible);
    window.addEventListener('focus', clearIfVisible);
    return () => {
      document.removeEventListener('visibilitychange', clearIfVisible);
      window.removeEventListener('focus', clearIfVisible);
    };
  }, []);

  useEffect(() => {
    document.title = formatDocumentTitle({
      runs: runs.runs,
      unseenOutcome,
    });
  }, [runs.runs, unseenOutcome]);

  // Load initial health & stub mode flag
  useEffect(() => {
    let cancelled = false;
    void apiFetch('/api/health')
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { stubMode?: boolean; model?: string } | null) => {
        if (cancelled || !data) return;
        if (typeof data.stubMode === 'boolean') setStubMode(data.stubMode);
        if (typeof data.model === 'string' && data.model) setServerModel(data.model);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const refreshUsage = useCallback(async (opts?: { sync?: boolean }) => {
    try {
      const vr = opts?.sync
        ? await apiFetch('/api/rat/vitals/sync', { method: 'POST' })
        : await apiFetch('/api/rat/vitals');
      if (!vr.ok) return;
      const data = (await vr.json()) as { available?: boolean; usage?: UsagePool[] };
      if (data.available && Array.isArray(data.usage)) setUsage(data.usage);
    } catch {
      // Keep the last reading when core is temporarily unreachable.
    }
  }, []);

  const refreshArchiveData = useCallback(async () => {
    try {
      const [stateRes, entriesRes] = await Promise.all([
        apiFetch('/api/rat/archive/state'),
        apiFetch('/api/rat/archive/entries?includeDeep=1'),
      ]);
      if (stateRes.ok) {
        const sPayload = (await stateRes.json()) as Partial<ArchiveStateData>;
        if (sPayload && typeof sPayload.available === 'boolean') {
          setArchiveState({
            available: sPayload.available,
            items: sPayload.items ?? {},
            binnedIds: Array.isArray(sPayload.binnedIds) ? sPayload.binnedIds : [],
          });
        }
      }
      if (entriesRes.ok) {
        const ePayload = (await entriesRes.json()) as {
          available?: boolean;
          entries?: ArchiveEntryRecord[];
        };
        if (ePayload?.available && Array.isArray(ePayload.entries)) {
          setArchiveEntries(ePayload.entries);
        }
      }
    } catch {
      // Keep previous archive data silently when core is offline.
    }
  }, []);

  const refreshLineData = useCallback(async (opts?: { light?: boolean }) => {
    // A timed refresh may be skipped; one after a finished turn may not, or its result stays hidden
    while (refreshInFlightRef.current) {
      if (opts?.light) return;
      await new Promise((r) => window.setTimeout(r, 150));
    }
    refreshInFlightRef.current = true;
    const isLight = opts?.light === true;
    if (!isLight) setLineLoading(true);
    void refreshUsage();
    if (!isLight) void refreshArchiveData();
    try {
      const res = await apiFetch(`/api/rat/line?archived=1${isLight ? '' : '&boards=10'}`);
      if (!res.ok) {
        if (!isLight) {
          setLineData(SAMPLE_LINE_DATA);
          setLineIsSample(true);
        }
        return;
      }
      const payload = (await res.json()) as Partial<LineData> & { available?: boolean; boards?: BoardProjectPayload[] };
      if (payload && payload.available && Array.isArray(payload.projects)) {
        setLineData({ available: true, projects: payload.projects });
        setLineIsSample(false);
        setLineSettled(true);
        patchGraphSnapshot({ line: { available: true, projects: payload.projects } });
        // A background tick leaves the boards out: they are most of the work and change with a turn, not with time
        if (!isLight) {
          const boards = (payload.boards ?? []).filter((b) => b.available);
          setBoardPayloads(boards);
          patchGraphSnapshot({ boards });
        }
      } else if (!isLight) {
        setLineData(SAMPLE_LINE_DATA);
        setBoardPayloads([]);
        setLineIsSample(true);
      }
    } catch {
      if (!isLight) {
        setLineData(SAMPLE_LINE_DATA);
        setBoardPayloads([]);
        setLineIsSample(true);
      }
    } finally {
      refreshInFlightRef.current = false;
      setLineSettled(true);
      if (!isLight) setLineLoading(false);
    }
  }, [refreshArchiveData, refreshUsage]);

  useEffect(() => {
    void refreshLineData();
  }, [refreshLineData]);

  // Support deep link #/trees/<id>
  useEffect(() => {
    const applyHash = () => {
      const id = treeRoute(window.location.hash);
      if (id) {
        setSettingsOpen(false);
        setLineOpen(false);
        runs.selectRun(`tree:${id}`);
      }
    };
    applyHash();
    window.addEventListener('hashchange', applyHash);
    return () => window.removeEventListener('hashchange', applyHash);
  }, [runs.selectRun]);

  // Right panel / bottom sheet is closed by default whenever switching runs
  useEffect(() => {
    setSelectedNodeId(null);
  }, [runs.selectedRunId]);

  // Global ⌘K shortcut + Escape to dismiss drawers
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        if (mobileMenuOpen) {
          e.preventDefault();
          setMobileMenuOpen(false);
          return;
        }
        if (superviseRunsOpen) {
          e.preventDefault();
          setSuperviseRunsOpen(false);
          return;
        }
      }
      if (
        (!lineOpen || settingsOpen) &&
        isPrimaryModifier(e, onApplePlatform()) &&
        !e.shiftKey &&
        !e.altKey &&
        e.key.toLowerCase() === 'k'
      ) {
        e.preventDefault();
        setPaletteScope('all');
        setPaletteOpen((prev) => !prev);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lineOpen, mobileMenuOpen, settingsOpen, superviseRunsOpen]);

  const handleSaveApiToken = useCallback(
    (e: FormEvent) => {
      e.preventDefault();
      const saved = saveApiToken(tokenDraft);
      if (!saved) return;
      setTokenDraft('');
      runs.refreshTrees();
      void ratCore.refreshStatusAndVitals();
      void apiFetch('/api/health')
        .then((r) => (r.ok ? r.json() : null))
        .then((data: { stubMode?: boolean; model?: string } | null) => {
          if (!data) return;
          if (typeof data.stubMode === 'boolean') setStubMode(data.stubMode);
          if (typeof data.model === 'string' && data.model) setServerModel(data.model);
        })
        .catch(() => {});
      notify('API token saved.');
    },
    [notify, ratCore, runs, tokenDraft]
  );

  const handleToggleStubMode = useCallback(async () => {
    const next = !stubMode;
    try {
      const resp = await apiFetch('/api/stub-mode', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: next }),
      });
      const data = (await resp.json()) as { ok?: boolean; enabled?: boolean; error?: string };
      if (!resp.ok || !data.ok) {
        notify(data.error || 'Could not update stubs setting.');
        return;
      }
      setStubMode(Boolean(data.enabled));
      notify(data.enabled ? 'Stubs turned on.' : 'Stubs turned off.');
    } catch {
      notify('Could not reach server.');
    }
  }, [notify, stubMode]);

  const handleSelectProject = useCallback(
    (projectId: string) => {
      setWorkspace((prev) => switchProject(prev, projectId));
      // Clear selection so sending after switching project always starts a fresh chat in the new project
      runs.selectRun(null);
      setSelectedNodeId(null);
      setSettingsOpen(false);
      setLineOpen(false);
      setFocusNewProject(false);
      setMobileMenuOpen(false);
      setSuperviseRunsOpen(false);
    },
    [runs, setWorkspace]
  );

  const handleCreateProject = useCallback(
    (name: string) => {
      const trimmed = name.trim();
      if (!trimmed) return;
      setWorkspace((prev) => createProject(prev, trimmed));
      runs.selectRun(null);
      notify(`Created project "${trimmed}".`);
    },
    [notify, runs, setWorkspace]
  );

  const handleRenameProject = useCallback(
    (projectId: string, nextName: string) => {
      const trimmed = nextName.trim();
      if (!trimmed) return;
      setWorkspace((prev) => renameProject(prev, projectId, trimmed));
      notify(`Renamed project to "${trimmed}".`);
    },
    [notify, setWorkspace]
  );

  const handleArchiveConversation = useCallback(
    (conversationId: string) => {
      const target = workspace.conversations.find((c) => c.id === conversationId);
      if (!target) return;
      setWorkspace((prev) => setConversationArchived(prev, conversationId, true));
      if (runs.selectedRunId === `chat:${conversationId}`) {
        runs.selectRun(null);
      }
      showToast(
        {
          message: 'Run archived.',
          actionLabel: 'Undo',
          onAction: () => {
            setWorkspace((prev) => setConversationArchived(prev, conversationId, false));
            runs.selectRun(`chat:${conversationId}`);
            setToast(null);
          },
        },
        4500
      );
    },
    [runs, setWorkspace, showToast, workspace.conversations]
  );

  const handleRestoreConversation = useCallback(
    (conversationId: string) => {
      setWorkspace((prev) => setConversationArchived(prev, conversationId, false));
      runs.selectRun(`chat:${conversationId}`);
      setSettingsOpen(false);
      setLineOpen(false);
      setFocusNewProject(false);
      notify('Run restored.');
    },
    [notify, runs, setWorkspace]
  );

  const handleNewRun = useCallback(() => {
    setMobileMenuOpen(false);
    setSuperviseRunsOpen(false);
    if (isSuperviseMode) {
      setSettingsOpen(false);
      setLineOpen(false);
      setFocusNewProject(false);
      setLaunchSheetOpen(true);
      return;
    }
    runs.selectRun(null);
    setSelectedNodeId(null);
    setSettingsOpen(false);
    setLineOpen(false);
    setFocusNewProject(false);
    window.setTimeout(() => promptRef.current?.focus(), 20);
  }, [isSuperviseMode, runs]);

  const handleSelectRun = useCallback(
    (id: string) => {
      runs.selectRun(id);
      setSelectedNodeId(null);
      setSettingsOpen(false);
      setLineOpen(false);
      setFocusNewProject(false);
      setMobileMenuOpen(false);
      setSuperviseRunsOpen(false);
    },
    [runs]
  );

  const handleEnsureConversationForWorkNode = useCallback(
    (node: WorkNode): string => {
      if (node.conversationId) {
        const existing = workspace.conversations.find((c) => c.id === node.conversationId);
        if (existing) return existing.id;
      }
      const now = new Date().toISOString();
      const convId = makeId('conv');
      const projectId = activeProject?.id ?? workspace.activeProjectId;
      const created: WorkspaceConversation = {
        id: convId,
        projectId,
        title: `[${node.repoId}] ${node.title}`,
        archived: false,
        createdAt: now,
        updatedAt: now,
        messages: [],
      };
      setWorkspace((prev) => ({
        ...prev,
        conversations: [created, ...prev.conversations],
      }));
      return convId;
    },
    [activeProject?.id, setWorkspace, workspace.activeProjectId, workspace.conversations]
  );

  const handleOpenRawLogFromGraph = useCallback(
    (node: WorkNode) => {
      const match = runs.runs.find(
        (r) =>
          r.id === node.id ||
          r.id === node.conversationId ||
          r.id === `chat:${node.conversationId ?? ''}` ||
          r.id === `tree:${node.id}`
      );
      if (match) {
        handleSelectRun(match.id);
        return;
      }
      const convId = handleEnsureConversationForWorkNode(node);
      handleSelectRun(`chat:${convId}`);
    },
    [handleEnsureConversationForWorkNode, handleSelectRun, runs.runs]
  );

  const startRepoTurn = useRepoTurns();
  const [undelivered, setUndelivered] = useState<{ nodeId: string; text: string } | null>(null);
  /** Why the last message of a chat came to nothing; shown in that chat until the next one. */
  const [turnNotes, setTurnNotes] = useState<Record<string, string>>({});

  // The step's own chat, in its own repo. The conversation here only shows the turn while it runs: once RAT has
  // saved the turn, the chat on the canvas is the real one and this copy goes away.
  const runStepTurn = useCallback(
    async (convId: string, request: RepoTurnRequest) => {
      const now = new Date().toISOString();
      const replyId = makeId('msg');
      const note = (text: string) => setTurnNotes(({ [request.chatId]: _old, ...rest }) => (text ? { ...rest, [request.chatId]: text } : rest));
      note('');
      const patchReply = (patch: Partial<ConversationMessage>) =>
        setWorkspace((prev) => ({
          ...prev,
          conversations: prev.conversations.map((c) =>
            c.id === convId
              ? { ...c, messages: c.messages.map((m) => (m.id === replyId ? { ...m, ...patch } : m)) }
              : c
          ),
        }));
      setWorkspace((prev) => ({
        ...prev,
        conversations: prev.conversations.map((c) =>
          c.id === convId
            ? {
                ...c,
                updatedAt: now,
                messages: [
                  ...c.messages,
                  { id: makeId('msg'), role: 'user' as const, content: request.prompt, createdAt: now },
                  { id: replyId, role: 'assistant' as const, content: 'Starting…', createdAt: now, streaming: true },
                ],
              }
            : c
        ),
      }));
      const done = await startRepoTurn(request, (view) => patchReply({ content: view.text || view.note, steps: view.steps }));
      if (!done.saved || done.refused) setUndelivered({ nodeId: request.chatId, text: request.prompt });
      if (!done.saved) {
        patchReply({ content: done.text || done.error, error: done.error, streaming: false });
        setWorkspace((prev) => ({
          ...prev,
          conversations: putAwayUnsentCopy(prev.conversations, prev.workGraphOverlay, convId, request.chatId, done.text),
          ...(prev.workGraphOverlay
            ? { workGraphOverlay: unsentStepInOverlay(prev.workGraphOverlay, request.chatId, done.error) }
            : {}),
        }));
        note(done.error);
        if (done.error !== STOPPED) notify(`${request.title || 'The turn'}: ${done.error}`);
        return;
      }
      if (done.refused) {
        note('Not delivered: the agent is out of turns.');
        notify("Not delivered: the agent is out of turns. Your message is back in that chat's box.");
      }
      if (!done.refused && !done.text.trim()) {
        note('The agent ended without an answer.');
        setUndelivered({ nodeId: request.chatId, text: request.prompt });
      }
      await refreshLineData();
      setWorkspace((prev) => {
        const conv = prev.conversations.find((c) => c.id === convId);
        // Another answer to the same step is still running: it cleans up when it ends
        if (conv?.messages.some((m) => m.streaming && m.id !== replyId)) {
          return {
            ...prev,
            conversations: prev.conversations.map((c) =>
              c.id === convId
                ? {
                    ...c,
                    messages: c.messages.map((m) =>
                      m.id === replyId ? { ...m, content: done.text, streaming: false } : m
                    ),
                  }
                : c
            ),
          };
        }
        return {
          ...prev,
          conversations: prev.conversations.filter((c) => c.id !== convId),
          workGraphOverlay: prev.workGraphOverlay
            ? settleStepInOverlay(prev.workGraphOverlay, request.chatId)
            : prev.workGraphOverlay,
        };
      });
    },
    [notify, refreshLineData, setWorkspace, startRepoTurn]
  );

  const handleDispatchWorkStep = useCallback(
    (params: DispatchWorkStep): string => {
      const now = new Date().toISOString();
      const convId = makeId('conv');
      const projectId = activeProject?.id ?? workspace.activeProjectId;
      const created: WorkspaceConversation = {
        id: convId,
        projectId,
        title: `[${params.repoId}] ${params.title}`,
        archived: false,
        createdAt: now,
        updatedAt: now,
        messages: [],
      };
      setWorkspace((prev) => ({
        ...prev,
        conversations: [created, ...prev.conversations],
      }));
      if (lineIsSample) {
        // No RAT here: the demo steps can only be chatted about
        void turn.handleSendMessage({
          targetConversationId: convId,
          conversationMessages: [],
          overrideInput: params.prompt,
          clearDraftOnAccept: false,
        });
        return convId;
      }
      const { repoId, ...request } = params;
      void runStepTurn(convId, { ...request, project: repoId });
      return convId;
    },
    [activeProject?.id, lineIsSample, runStepTurn, setWorkspace, turn, workspace.activeProjectId]
  );

  const handleAnswerWorkStep = useCallback(
    (
      node: WorkNode,
      reply: string,
      lane?: {
        agent?: string;
        mode?: string;
        effort?: string;
        model?: string;
      }
    ): string => {
      const trimmed = reply.trim();
      const existingConv = node.conversationId
        ? workspace.conversations.find((c) => c.id === node.conversationId)
        : undefined;
      const targetConvId = existingConv?.id ?? handleEnsureConversationForWorkNode(node);
      if (!trimmed) return targetConvId;
      if (lineIsSample) {
        void turn.handleSendMessage({
          targetConversationId: targetConvId,
          conversationMessages: existingConv ? undefined : [],
          overrideInput: trimmed,
          clearDraftOnAccept: false,
        });
        return targetConvId;
      }
      void runStepTurn(targetConvId, {
        project: node.repoId,
        chatId: node.id,
        title: node.title,
        prompt: trimmed,
        beside: node.parentIds,
        ...(lane?.agent ? { agent: lane.agent as Parameters<typeof runStepTurn>[1]['agent'] } : {}),
        ...(lane?.mode ? { mode: lane.mode as Parameters<typeof runStepTurn>[1]['mode'] } : {}),
        ...(lane?.effort ? { effort: lane.effort as Parameters<typeof runStepTurn>[1]['effort'] } : {}),
        ...(lane?.model ? { model: lane.model } : {}),
      });
      return targetConvId;
    },
    [handleEnsureConversationForWorkNode, lineIsSample, runStepTurn, turn, workspace.conversations]
  );

  const handleChangeWorkGraphOverlay = useCallback(
    (nextOverlay: WorkGraphOverlay) => {
      setWorkspace((prev) =>
        prev.workGraphOverlay === nextOverlay
          ? prev
          : { ...prev, workGraphOverlay: { ...nextOverlay, updatedAt: new Date().toISOString() } }
      );
    },
    [setWorkspace]
  );

  const handleMutateArchiveState = useCallback(
    async (mutation: ArchiveStateMutation) => {
      // Optimistically update local archive state
      setArchiveState((prev) => applyArchiveMutationToState(prev, mutation));
      // Mirror into local overlay when backend archive API isn't live so offline/sample persists
      if (!archiveState.available) {
        setWorkspace((prev) => {
          const baseOverlay = prev.workGraphOverlay ?? createEmptyWorkGraphOverlay();
          const nextOverlay = applyArchiveMutationToOverlay(baseOverlay, mutation);
          return {
            ...prev,
            workGraphOverlay: { ...nextOverlay, updatedAt: new Date().toISOString() },
          };
        });
        return;
      }
      try {
        const res = await apiFetch('/api/rat/archive/state', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(mutation),
        });
        if (res.ok) {
          const data = (await res.json()) as {
            ok?: boolean;
            items?: ArchiveStateData['items'];
            binnedIds?: string[];
          };
          if (data.ok && data.items && Array.isArray(data.binnedIds)) {
            setArchiveState({
              available: true,
              items: data.items,
              binnedIds: data.binnedIds,
            });
          }
        }
      } catch {
        // Optimistic state stays applied; next refresh reconciles.
      }
    },
    [archiveState.available, setWorkspace]
  );

  const handleSelectNode = useCallback(
    (nodeId: string) => {
      setSelectedNodeId(nodeId);
      // In landscape Supervise Mode, auto-collapse the left Runs rail so the graph retains >= 60% width
      if (isSuperviseMode) {
        setSuperviseRunsOpen(false);
      }
    },
    [isSuperviseMode]
  );

  const handleToggleSuperviseRuns = useCallback(() => {
    setSuperviseRunsOpen((prev) => {
      const next = !prev;
      if (next && isTabletLandscape && viewportWidth < 1280) {
        setSelectedNodeId(null);
      }
      return next;
    });
  }, [isTabletLandscape, viewportWidth]);

  const handleSubmitPrompt = useCallback(() => {
    if (!turn.validateInputBeforeSend()) return;

    const projectId = activeProject?.id ?? workspace.activeProjectId;
    if (!projectId) return;

    const target = resolveSendTarget({
      workspace,
      selectedRunId: runs.selectedRunId,
      activeProjectId: projectId,
    });

    if (target.workspace !== workspace) {
      setWorkspace(target.workspace);
    }
    runs.selectRun(target.runId);
    setSettingsOpen(false);
    setLineOpen(false);
    setFocusNewProject(false);
    setLaunchSheetOpen(false);

    void turn.handleSendMessage({
      targetConversationId: target.conversationId,
      conversationMessages: target.createdNew ? [] : undefined,
    });
  }, [activeProject?.id, runs, setWorkspace, turn, workspace]);

  const handleRunTemplate = useCallback(
    (promptText: string, mode: RatCoreSessionMode) => {
      const projectId = activeProject?.id ?? workspace.activeProjectId;
      if (!projectId) return;

      const target = resolveSendTarget({
        workspace,
        selectedRunId: runs.selectedRunId,
        activeProjectId: projectId,
      });

      if (target.workspace !== workspace) {
        setWorkspace(target.workspace);
      }
      runs.selectRun(target.runId);
      setSettingsOpen(false);
      setLineOpen(false);
      setFocusNewProject(false);
      setLaunchSheetOpen(false);

      void turn.handleSendMessage({
        targetConversationId: target.conversationId,
        conversationMessages: target.createdNew ? [] : undefined,
        overrideInput: promptText,
        clearDraftOnAccept: false,
        mode,
      });
    },
    [activeProject?.id, runs, setWorkspace, turn, workspace]
  );

  const handleAnswerNeedsYou = useCallback(
    async (nodeId: string, answer: string) => {
      const res = await runs.answerNeedsYou(nodeId, answer);
      if (res.ok) {
        notify('Answer sent.');
      }
      return res;
    },
    [notify, runs]
  );

  const handleDecideNeedsYou = useCallback(
    async (params: DecideNeedsYouParams) => {
      const res = await runs.decideNeedsYou(params);
      if (res.ok) {
        notify(params.decision === 'approve' ? 'Approved and continuing.' : 'Declined and paused.');
      }
      return res;
    },
    [notify, runs]
  );

  const handleUpdateNode = useCallback(
    async (params: UpdateNodeParams) => {
      const res = await runs.updateNode(params);
      if (res.ok) {
        if (params.retry) {
          notify(params.lane ? `Retrying on ${params.lane}.` : 'Step queued for retry.');
        } else if (params.status === 'skipped') {
          notify('Step skipped.');
        } else if (params.status === 'waiting') {
          notify('Step restored to queue.');
        } else {
          notify('Step instructions updated.');
        }
      }
      return res;
    },
    [notify, runs]
  );

  const handleTreePauseOrResume = useCallback(
    async (action: 'pause' | 'resume') => {
      if (lifecycleBusy) return;
      setLifecycleBusy(true);
      const res = action === 'pause' ? await runs.cancelTree('pause') : await runs.resumeTree();
      setLifecycleBusy(false);
      if (res.ok) {
        notify(action === 'pause' ? 'Run paused.' : 'Run resumed.');
      } else {
        notify(res.error || `Could not ${action} run.`);
      }
    },
    [lifecycleBusy, notify, runs]
  );

  const handleTreeCancel = useCallback(async () => {
    if (lifecycleBusy) return;
    setLifecycleBusy(true);
    const res = await runs.cancelTree('cancel');
    setLifecycleBusy(false);
    if (res.ok) {
      notify('Run cancelled.');
    } else {
      notify(res.error || 'Could not cancel run.');
    }
  }, [lifecycleBusy, notify, runs]);

  const handleAddTemplate = useCallback(
    (input: {
      label: string;
      subtitle?: string;
      mode: RatCoreSessionMode;
      prompt: string;
    }) => {
      const created = createCustomTaskTemplate(input);
      if (!created) return;
      setCustomTemplates((prev) => {
        const next = [created, ...prev];
        if (typeof window !== 'undefined') {
          writeCustomTaskTemplates(next, window.localStorage);
        }
        return next;
      });
      notify(`Saved template "${created.label}".`);
    },
    [notify]
  );

  const handleDeleteTemplate = useCallback(
    (templateId: string) => {
      setCustomTemplates((prev) => {
        const next = prev.filter((tpl) => tpl.id !== templateId);
        if (typeof window !== 'undefined') {
          writeCustomTaskTemplates(next, window.localStorage);
        }
        return next;
      });
      notify('Template removed.');
    },
    [notify]
  );

  // Graphs are ONLY for task trees with 2+ steps; chats always render as readable text.
  const graphTree: TreeData | null = useMemo(() => {
    if (runs.selectedTree && shouldRenderTreeAsGraph(runs.selectedTree)) {
      return runs.selectedTree;
    }
    return null;
  }, [runs.selectedTree]);

  const selectedNode = useMemo(() => {
    if (!graphTree || !selectedNodeId) return null;
    if (graphTree.root.id === selectedNodeId) return graphTree.root;
    return graphTree.nodes.find((n) => n.id === selectedNodeId) ?? null;
  }, [graphTree, selectedNodeId]);

  const openTreeQuestion = useMemo(
    () => (runs.selectedTree ? findOpenNeedsYouQuestion(runs.selectedEvents) : null),
    [runs.selectedEvents, runs.selectedTree]
  );

  const selectedNodeQuestion = useMemo(
    () =>
      selectedNode ? findOpenNeedsYouQuestion(runs.selectedEvents, selectedNode.id) : null,
    [runs.selectedEvents, selectedNode]
  );

  // Single canonical header metadata: tree status matches the server value shown in the sidebar
  const headerMeta = useMemo(() => {
    if (!runs.selectedRun) return null;
    const status = runs.selectedTree ? runs.selectedTree.status : runs.selectedRun.status;
    const statusLabel = formatStatusWord(status);
    const counts = runs.selectedTree
      ? leafCount(runs.selectedTree)
      : { done: runs.selectedRun.stepsDone, total: runs.selectedRun.stepsTotal };
    const stepsText = formatStepsSummary(counts.done, counts.total);
    const spendText = runs.selectedTree
      ? formatTreeDataSpend(runs.selectedTree)
      : runs.selectedRun.spendText;

    return {
      title: runs.selectedTree?.goal || runs.selectedRun.title,
      status,
      statusLabel,
      stepsText,
      spendText,
      isSample: runs.selectedRun.isSample,
      canArchive: runs.selectedRun.kind === 'chat' && Boolean(selectedConversation),
    };
  }, [runs.selectedRun, runs.selectedTree, selectedConversation]);

  const treeLifecycleAction: 'pause' | 'resume' | null = useMemo(() => {
    if (!runs.selectedTree) return null;
    const st = runs.selectedTree.status;
    if (st === 'running' || runs.webManagedRunning) return 'pause';
    if (st === 'paused' || st === 'failed' || st === 'stopped' || st === 'cancelled') {
      return 'resume';
    }
    return null;
  }, [runs.selectedTree, runs.webManagedRunning]);

  const isRunningThisChat = Boolean(
    selectedConversationId && turn.runningConversationId === selectedConversationId
  );
  const isAnyRunActive = turn.isBusy || turn.isStreaming || Boolean(turn.runningConversationId);
  const hasActiveSuperviseRun = useMemo(
    () =>
      isAnyRunActive ||
      runs.runs.some((r) => !r.isSample && (r.status === 'running' || r.status === 'needs_you')),
    [isAnyRunActive, runs.runs]
  );

  const wakeLock = useWakeLock({
    superviseMode: isSuperviseMode,
    keepAwakeEnabled,
    hasActiveRun: hasActiveSuperviseRun,
  });

  const handleToggleKeepAwake = useCallback(() => {
    setKeepAwakeEnabled((prev) => {
      const next = !prev;
      if (typeof window !== 'undefined') {
        writeKeepAwakePref(next, window.localStorage);
      }
      return next;
    });
  }, []);

  const handlePaletteExecute = useCallback(
    (item: PaletteItem) => {
      switch (item.action.type) {
        case 'select-project':
          handleSelectProject(item.action.projectId);
          return;
        case 'create-project':
          setLineOpen(false);
          setSettingsOpen(true);
          setFocusNewProject(true);
          return;
        case 'select-thread':
          handleSelectRun(`chat:${item.action.conversationId}`);
          return;
        case 'create-thread':
          handleNewRun();
          return;
        case 'select-lane':
          ratCore.setPinnedLane(item.action.lane);
          return;
        case 'toggle-ui-mode':
          handleSetUiMode(uiMode === 'supervise' ? 'author' : 'supervise');
          return;
        case 'toggle-stub-mode':
          void handleToggleStubMode();
          return;
        case 'run-handoff': {
          const target = resolveSendTarget({
            workspace,
            selectedRunId: runs.selectedRunId,
            activeProjectId: activeProject?.id ?? workspace.activeProjectId,
          });
          if (target.workspace !== workspace) setWorkspace(target.workspace);
          runs.selectRun(target.runId);
          setSettingsOpen(false);
          setLineOpen(false);
          setFocusNewProject(false);
          void turn.handleRunHandoff(target.conversationId);
          return;
        }
        case 'run-trim': {
          const target = resolveSendTarget({
            workspace,
            selectedRunId: runs.selectedRunId,
            activeProjectId: activeProject?.id ?? workspace.activeProjectId,
          });
          if (target.workspace !== workspace) setWorkspace(target.workspace);
          runs.selectRun(target.runId);
          setSettingsOpen(false);
          setLineOpen(false);
          setFocusNewProject(false);
          void turn.handleRunTrim(target.conversationId);
          return;
        }
        case 'manage-tools':
          setLineOpen(false);
          setFocusNewProject(false);
          setSettingsOpen(true);
          return;
        default: {
          const _exhaustive: never = item.action;
          return _exhaustive;
        }
      }
    },
    [
      activeProject?.id,
      handleNewRun,
      handleSelectProject,
      handleSelectRun,
      handleSetUiMode,
      handleToggleStubMode,
      ratCore,
      runs,
      setWorkspace,
      turn,
      uiMode,
      workspace,
    ]
  );

  const sidebarProps = {
    projects: workspace.projects,
    activeProjectId: activeProject?.id ?? '',
    runs: runs.runs,
    selectedRunId: settingsOpen || lineOpen ? null : runs.selectedRunId,
    settingsOpen,
    lineOpen,
    superviseMode: isSuperviseMode,
    onSelectProject: handleSelectProject,
    onNewRun: handleNewRun,
    onSelectRun: handleSelectRun,
    onOpenLine: () => {
      setSettingsOpen(false);
      setFocusNewProject(false);
      setLineOpen(true);
      void refreshLineData();
      setMobileMenuOpen(false);
      setSuperviseRunsOpen(false);
    },
    onOpenSettings: () => {
      setFocusNewProject(false);
      setLineOpen(false);
      setSettingsOpen((prev) => !prev);
      setMobileMenuOpen(false);
      setSuperviseRunsOpen(false);
    },
  };

  // Single segmented mode toggle — conditionally placed so only ONE exists in the DOM at any time
  const renderModeToggle = (compact = false) => (
    <div
      role="group"
      aria-label="Interface mode"
      data-testid="ui-mode-toggle"
      className="flex shrink-0 items-center rounded-[7px] border border-[var(--border)] bg-[var(--bg-subtle)] p-0.5"
    >
      <button
        type="button"
        data-testid="mode-author-btn"
        aria-pressed={uiMode === 'author'}
        onClick={() => handleSetUiMode('author')}
        className={`${
          isSuperviseMode ? 'min-h-[44px] px-3 text-[13px]' : compact ? 'h-7 px-2 text-[12px]' : 'h-7 px-2.5 text-[12px]'
        } rounded-[5px] font-medium transition-colors cursor-pointer ${
          uiMode === 'author'
            ? 'bg-[var(--bg)] text-[var(--ink)] shadow-xs'
            : 'text-[var(--muted)] hover:text-[var(--ink)]'
        }`}
      >
        Author
      </button>
      <button
        type="button"
        data-testid="mode-supervise-btn"
        aria-pressed={uiMode === 'supervise'}
        onClick={() => handleSetUiMode('supervise')}
        className={`${
          isSuperviseMode ? 'min-h-[44px] px-3 text-[13px]' : compact ? 'h-7 px-2 text-[12px]' : 'h-7 px-2.5 text-[12px]'
        } rounded-[5px] font-medium transition-colors cursor-pointer ${
          uiMode === 'supervise'
            ? 'bg-[var(--bg)] text-[var(--ink)] shadow-xs'
            : 'text-[var(--muted)] hover:text-[var(--ink)]'
        }`}
      >
        Supervise
      </button>
    </div>
  );

  return (
    <div
      data-ui-mode={uiMode}
      className="flex h-dvh w-full overflow-hidden bg-[var(--bg)] text-[var(--ink)]"
    >
      {/* Author Mode desktop sidebar: permanent 240px (hidden while Line view renders its own single 208px rail) */}
      {!isSuperviseMode && !isCompactViewport && (!lineOpen || settingsOpen) && (
        <div className="h-full shrink-0">
          <WorkspaceSidebar {...sidebarProps} />
        </div>
      )}

      {/* Supervise Mode landscape collapsible left rail */}
      {isSuperviseMode && isTabletLandscape && superviseRunsOpen && (
        <div data-testid="supervise-runs-rail" className="h-full shrink-0">
          <WorkspaceSidebar {...sidebarProps} />
        </div>
      )}

      {/* Author Mode mobile drawer (< 768px) */}
      {!isSuperviseMode && isCompactViewport && mobileMenuOpen && (
        <div
          id="mobile-runs-drawer"
          role="dialog"
          aria-modal="true"
          aria-label="Runs navigation"
          className="fixed inset-0 z-40 flex bg-black/30"
          onClick={(e) => {
            if (e.target === e.currentTarget) setMobileMenuOpen(false);
          }}
        >
          <div className="h-svh shadow-lg">
            <WorkspaceSidebar {...sidebarProps} />
          </div>
        </div>
      )}

      {/* Supervise Mode portrait/compact slide-over Runs drawer (< 1024px) */}
      {isSuperviseMode && !isTabletLandscape && superviseRunsOpen && (
        <div
          id="supervise-runs-drawer"
          role="dialog"
          aria-modal="true"
          aria-label="Runs navigation"
          data-testid="supervise-runs-drawer"
          className="fixed inset-0 z-40 flex bg-black/30"
          onClick={(e) => {
            if (e.target === e.currentTarget) setSuperviseRunsOpen(false);
          }}
        >
          <div className="h-dvh shadow-lg">
            <WorkspaceSidebar {...sidebarProps} />
          </div>
        </div>
      )}

      {/* Main area */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* Supervise Mode Top Supervision Bar */}
        {isSuperviseMode && (
          <header
            data-testid="supervise-header"
            className="rat-safe-top flex min-h-14 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--bg)] py-1.5"
          >
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <button
                type="button"
                data-testid="supervise-runs-btn"
                aria-expanded={superviseRunsOpen}
                aria-controls={isTabletLandscape ? undefined : 'supervise-runs-drawer'}
                onClick={handleToggleSuperviseRuns}
                className="flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-[7px] border border-[var(--border)] bg-[var(--bg)] px-3 text-[13px] font-medium text-[var(--ink)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <span>Runs</span>
                {attentionCount > 0 && (
                  <span
                    data-testid="supervise-attention-badge"
                    className="inline-flex min-w-[20px] items-center justify-center rounded-full bg-[var(--warning)]/20 px-1.5 py-0.5 text-[11px] font-semibold text-[var(--warning)]"
                  >
                    {attentionCount}
                  </span>
                )}
              </button>

              {headerMeta && !settingsOpen && !lineOpen ? (
                <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
                  <h1 className="truncate text-[14px] font-semibold text-[var(--ink)]">
                    {headerMeta.title}
                  </h1>
                  <span
                    data-testid="run-header-status"
                    className={`shrink-0 text-[12px] font-medium ${headerStatusColor(headerMeta.status)}`}
                  >
                    {headerMeta.statusLabel}
                  </span>
                  {headerMeta.stepsText && (
                    <span className="hidden shrink-0 text-[12px] text-[var(--muted)] sm:inline">
                      {headerMeta.stepsText}
                    </span>
                  )}
                </div>
              ) : (
                <span className="truncate text-[14px] font-semibold text-[var(--ink)]">
                  {settingsOpen ? 'Settings' : lineOpen ? 'Line' : activeProject?.name || 'RAT'}
                </span>
              )}
            </div>

            <div className="flex shrink-0 flex-wrap items-center gap-1.5">
              {nextAttentionRun && !settingsOpen && !lineOpen && (
                <button
                  type="button"
                  data-testid="supervise-next-attention-btn"
                  onClick={() => handleSelectRun(nextAttentionRun.id)}
                  className="min-h-[44px] whitespace-nowrap rounded-[7px] border border-[var(--warning)]/50 bg-[var(--warning)]/10 px-3 text-[13px] font-medium text-[var(--warning)] hover:bg-[var(--warning)]/15 cursor-pointer"
                >
                  Next blocked
                </button>
              )}

              {treeLifecycleAction && !settingsOpen && !lineOpen && (
                <button
                  type="button"
                  disabled={lifecycleBusy}
                  data-testid={
                    treeLifecycleAction === 'pause'
                      ? 'supervise-pause-btn'
                      : 'supervise-resume-btn'
                  }
                  onClick={() => void handleTreePauseOrResume(treeLifecycleAction)}
                  className={`min-h-[44px] whitespace-nowrap rounded-[7px] px-3.5 text-[13px] font-medium cursor-pointer disabled:opacity-40 ${
                    treeLifecycleAction === 'resume'
                      ? 'bg-[var(--btn-primary)] text-white hover:opacity-90'
                      : 'border border-[var(--border)] bg-[var(--bg)] text-[var(--ink)] hover:bg-[var(--bg-hover)]'
                  }`}
                >
                  {treeLifecycleAction === 'pause' ? 'Pause' : 'Resume'}
                </button>
              )}

              {headerMeta?.canArchive && selectedConversation && !isRunningThisChat && !settingsOpen && !lineOpen && (
                <button
                  type="button"
                  data-testid="archive-run-btn"
                  onClick={() => handleArchiveConversation(selectedConversation.id)}
                  className="min-h-[44px] whitespace-nowrap rounded-[7px] border border-[var(--border)] bg-[var(--bg)] px-3 text-[13px] font-medium text-[var(--muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] cursor-pointer"
                >
                  Archive
                </button>
              )}

              <button
                type="button"
                data-testid="supervise-actions-btn"
                onClick={() => {
                  setPaletteScope('all');
                  setPaletteOpen(true);
                }}
                className="min-h-[44px] rounded-[7px] border border-[var(--border)] bg-[var(--bg)] px-3 text-[13px] font-medium text-[var(--ink)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                Actions
              </button>

              <button
                type="button"
                data-testid="supervise-new-task-btn"
                onClick={() => setLaunchSheetOpen(true)}
                className="min-h-[44px] rounded-[7px] bg-[var(--accent-subtle)] px-3 text-[13px] font-medium text-[var(--accent)] hover:opacity-90 cursor-pointer"
              >
                New / Ask
              </button>

              {renderModeToggle()}
            </div>
          </header>
        )}

        {/* Author Mode compact mobile header bar (< 768px — hidden when Work Graph renders its own mobile bar) */}
        {!isSuperviseMode && isCompactViewport && (!lineOpen || settingsOpen) && (
          <div className="rat-safe-top flex min-h-[44px] shrink-0 items-center justify-between gap-2 border-b border-[var(--border)] py-1">
            <button
              type="button"
              data-testid="mobile-runs-btn"
              aria-expanded={mobileMenuOpen}
              aria-controls="mobile-runs-drawer"
              onClick={() => setMobileMenuOpen(true)}
              className="rounded-[6px] px-2.5 py-1 text-[13px] font-medium text-[var(--ink)] hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              Runs
            </button>
            <span className="min-w-0 truncate text-[13px] font-medium text-[var(--muted)]">
              {settingsOpen ? 'Settings' : lineOpen ? 'Line' : activeProject?.name || 'RAT'}
            </span>
            <div className="flex shrink-0 items-center gap-1">
              {renderModeToggle(true)}
              <button
                type="button"
                data-testid="mobile-palette-btn"
                aria-label="Search runs, models, and commands"
                onClick={() => {
                  setPaletteScope('all');
                  setPaletteOpen(true);
                }}
                className="rounded-[6px] px-2 py-1 text-[13px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] cursor-pointer"
              >
                Search
              </button>
              <button
                type="button"
                data-testid="mobile-new-run-btn"
                onClick={handleNewRun}
                className="rounded-[6px] px-2 py-1 text-[13px] font-medium text-[var(--accent)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                New
              </button>
            </div>
          </div>
        )}

        {/* Offline connectivity notice */}
        <OfflineIndicator />

        {/* Remote API token prompt when 401 is returned */}
        {runs.authRequired && (
          <div
            role="status"
            data-testid="api-token-banner"
            className="shrink-0 border-b border-[var(--warning)]/40 bg-[var(--bg-subtle)] px-4 py-2.5 text-[13px] text-[var(--ink-secondary)]"
          >
            <form
              onSubmit={handleSaveApiToken}
              className="mx-auto flex max-w-[760px] flex-wrap items-center justify-between gap-2"
            >
              <span className="font-medium text-[var(--ink)]">
                Enter your RAT_API_TOKEN to connect this browser.
              </span>
              <div className="flex flex-1 items-center justify-end gap-2 sm:flex-initial">
                <input
                  type="password"
                  value={tokenDraft}
                  onChange={(e) => setTokenDraft(e.target.value)}
                  placeholder="Paste API token…"
                  aria-label="API token"
                  autoComplete="off"
                  data-testid="api-token-input"
                  className="h-8 min-w-0 flex-1 rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-2.5 text-[16px] text-[var(--ink)] placeholder:text-[var(--muted)] outline-none focus:border-[var(--accent)] sm:w-52 sm:flex-initial sm:text-[13px]"
                />
                <button
                  type="submit"
                  disabled={tokenDraft.trim().length === 0}
                  data-testid="api-token-submit"
                  className="h-8 shrink-0 rounded-[6px] bg-[var(--btn-primary)] px-3 text-[13px] font-medium text-white hover:opacity-90 disabled:opacity-40 cursor-pointer disabled:cursor-default"
                >
                  Connect
                </button>
              </div>
            </form>
          </div>
        )}

        {/* RAT core offline notice: one line with raw error behind Details */}
        {runs.coreOffline && (
          <div
            role="status"
            data-testid="core-offline-banner"
            className="shrink-0 border-b border-[var(--border)] bg-[var(--bg-subtle)] px-4 py-2 text-[13px] text-[var(--ink-secondary)]"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>RAT core is offline. Run uv sync, then reload.</span>
              {runs.coreErrorDetail && (
                <button
                  type="button"
                  onClick={() => setOfflineDetailsOpen((prev) => !prev)}
                  aria-expanded={offlineDetailsOpen}
                  data-testid="core-offline-details-toggle"
                  className="text-[12px] font-medium text-[var(--accent)] hover:underline cursor-pointer"
                >
                  {offlineDetailsOpen ? 'Hide details' : 'Details'}
                </button>
              )}
            </div>
            {offlineDetailsOpen && runs.coreErrorDetail && (
              <pre
                data-testid="core-offline-error"
                className="mt-2 overflow-x-auto rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-3 py-2 font-mono text-[12px] text-[var(--ink-secondary)]"
              >
                {runs.coreErrorDetail}
              </pre>
            )}
          </div>
        )}

        {/* Settings view */}
        {settingsOpen ? (
          <main className="min-h-0 flex-1 overflow-hidden">
            <SettingsView
              onBack={() => {
                setSettingsOpen(false);
                setFocusNewProject(false);
              }}
              projects={workspace.projects}
              activeProjectId={activeProject?.id ?? ''}
              onCreateProject={handleCreateProject}
              onRenameProject={handleRenameProject}
              archivedConversations={archivedConversations}
              onRestoreConversation={handleRestoreConversation}
              focusNewProject={focusNewProject}
              stubMode={stubMode}
              superviseMode={isSuperviseMode}
              keepAwakeEnabled={keepAwakeEnabled}
              wakeLockSupported={wakeLock.supported}
              onToggleKeepAwake={handleToggleKeepAwake}
              onToggleStubMode={() => void handleToggleStubMode()}
              onExportWorkspace={persistence.exportWorkspace}
              onImportWorkspace={(file) => void persistence.importWorkspaceFromFile(file)}
            />
          </main>
        ) : lineOpen && !lineSettled ? (
          <main
            role="status"
            data-testid="work-graph-first-load"
            className="flex min-w-0 flex-1 items-center justify-center bg-[var(--bg)] text-[14px] text-[var(--muted)]"
          >
            Loading your repos…
          </main>
        ) : lineOpen ? (
          /* Interactive 2D Work Graph Workspace */
          <WorkGraphWorkspace
            lineData={lineData}
            boardPayloads={boardPayloads}
            archiveState={archiveState}
            archiveEntries={archiveEntries}
            onMutateArchiveState={handleMutateArchiveState}
            conversations={workspace.conversations}
            projects={workspace.projects}
            usage={usage}
            undelivered={undelivered}
            turnNotes={turnNotes}
            onStopTurn={stopRepoTurns}
            onRefreshUsage={() => void refreshUsage({ sync: true })}
            savedOverlay={workspace.workGraphOverlay}
            onChangeOverlay={handleChangeWorkGraphOverlay}
            liveAvailable={!lineIsSample}
            loading={lineLoading}
            onRefresh={(opts?: { light?: boolean }) => void refreshLineData(opts)}
            onDispatchWorkStep={handleDispatchWorkStep}
            onAnswerWorkStep={handleAnswerWorkStep}
            onSendNodeChat={handleAnswerWorkStep}
            onOpenRawLog={handleOpenRawLogFromGraph}
            onOpenLegacyRuns={() => {
              setLineOpen(false);
              setSettingsOpen(false);
            }}
            onOpenSettings={() => {
              setLineOpen(false);
              setSettingsOpen(true);
              setFocusNewProject(false);
            }}
          />
        ) : !runs.selectedRun ? (
          /* Empty state / New run */
          <main
            data-testid="empty-run-view"
            className="relative flex min-h-0 flex-1 flex-col items-center justify-center px-4 py-8"
          >
            {!isSuperviseMode && !isCompactViewport && (
              <div className="absolute top-3 right-5">{renderModeToggle()}</div>
            )}

            {isSuperviseMode ? (
              <div className="w-full max-w-[580px] space-y-5">
                <div className="space-y-1">
                  <h1 className="text-[20px] font-semibold text-[var(--ink)]">
                    Nothing needs you right now
                  </h1>
                  <p className="text-[14px] text-[var(--muted)]">
                    Pick a quick action or open a sample run to supervise.
                  </p>
                </div>

                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {allTemplates.slice(0, 4).map((tpl) => (
                    <button
                      key={tpl.id}
                      type="button"
                      disabled={isAnyRunActive}
                      onClick={() => handleRunTemplate(tpl.prompt, tpl.mode)}
                      className="flex min-h-[54px] flex-col items-start justify-center rounded-[8px] border border-[var(--border)] bg-[var(--bg-subtle)] px-3.5 py-2.5 text-left hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer"
                    >
                      <span className="text-[14px] font-medium text-[var(--ink)]">{tpl.label}</span>
                      <span className="text-[12px] text-[var(--muted)]">{tpl.subtitle}</span>
                    </button>
                  ))}
                </div>

                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={() => setLaunchSheetOpen(true)}
                    className="min-h-[44px] rounded-[7px] border border-[var(--border)] bg-[var(--bg)] px-4 text-[14px] font-medium text-[var(--ink)] hover:bg-[var(--bg-hover)] cursor-pointer"
                  >
                    Custom prompt…
                  </button>
                  {!runs.showSample && (
                    <button
                      type="button"
                      onClick={runs.openSample}
                      data-testid="view-sample-run-link"
                      className="min-h-[44px] rounded-[7px] px-3 text-[14px] font-medium text-[var(--accent)] hover:bg-[var(--bg-hover)] cursor-pointer"
                    >
                      View a sample run
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div className="w-full max-w-[560px] space-y-4">
                <h1 className="text-[20px] font-semibold text-[var(--ink)]">
                  What should RAT do?
                </h1>

                <PromptInput
                  centered
                  textareaRef={promptRef}
                  value={turn.composerText}
                  onChange={turn.setComposerText}
                  onSubmit={handleSubmitPrompt}
                  onStop={turn.handleStopStreaming}
                  isRunningThisChat={false}
                  isAnyRunActive={isAnyRunActive}
                  sessionMode={ratCore.sessionMode}
                  onChangeMode={ratCore.setSessionMode}
                  pinnedLane={ratCore.pinnedLane}
                  onSelectLane={ratCore.setPinnedLane}
                  availableModels={ratCore.availableModels}
                  selectedModel={ratCore.selectedModel}
                  onSelectModel={ratCore.setSelectedModel}
                />

                {!runs.showSample && (
                  <div>
                    <button
                      type="button"
                      onClick={runs.openSample}
                      data-testid="view-sample-run-link"
                      className="text-[13px] text-[var(--accent)] hover:underline cursor-pointer"
                    >
                      View a sample run
                    </button>
                  </div>
                )}
              </div>
            )}
          </main>
        ) : (
          /* Selected run view */
          <>
            {!isSuperviseMode && headerMeta && (
              <header
                data-testid="run-header"
                className="flex min-h-12 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] px-3.5 py-2 sm:flex-nowrap sm:gap-4 sm:px-5"
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <h1 className="truncate text-[14px] font-semibold text-[var(--ink)]">
                    {headerMeta.title}
                  </h1>
                  {headerMeta.isSample && (
                    <span className="shrink-0 text-[12px] text-[var(--muted)]">Sample</span>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-3 text-[12px]">
                  <span
                    data-testid="run-header-status"
                    className={`font-medium ${headerStatusColor(headerMeta.status)}`}
                  >
                    {headerMeta.statusLabel}
                  </span>
                  {headerMeta.stepsText && (
                    <span className="text-[var(--muted)]">{headerMeta.stepsText}</span>
                  )}
                  {headerMeta.spendText && (
                    <span className="text-[var(--muted)]">{headerMeta.spendText}</span>
                  )}
                  {headerMeta.canArchive && selectedConversation && !isRunningThisChat && (
                    <button
                      type="button"
                      data-testid="archive-run-btn"
                      onClick={() => handleArchiveConversation(selectedConversation.id)}
                      className="rounded-[6px] px-2 py-1 text-[12px] text-[var(--muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] cursor-pointer"
                    >
                      Archive
                    </button>
                  )}
                  {!isCompactViewport && renderModeToggle()}
                </div>
              </header>
            )}

            {/* Open needs_you question banner shown in full above the graph with one-tap approve/decline */}
            {openTreeQuestion && (
              <div
                role="status"
                data-testid="needs-you-banner"
                className="shrink-0 border-b border-[var(--warning)]/40 bg-[var(--bg-subtle)] px-4 py-3 sm:px-5"
              >
                <div className="mx-auto max-w-[760px] space-y-1">
                  <div className="text-[12px] font-medium text-[var(--warning)]">Needs you</div>
                  <p className="whitespace-pre-wrap text-[14px] leading-[1.5] text-[var(--ink)]">
                    {openTreeQuestion.question}
                  </p>
                  <NeedsYouReplyForm
                    nodeId={openTreeQuestion.nodeId}
                    gateKind={inferNeedsYouGateKind(openTreeQuestion.question)}
                    onSubmitAnswer={handleAnswerNeedsYou}
                    onDecide={handleDecideNeedsYou}
                    superviseMode={isSuperviseMode}
                    testIdPrefix="banner-needs-you-reply"
                  />
                </div>
              </div>
            )}

            <main className="relative flex min-h-0 flex-1 overflow-hidden">
              <div className="min-h-0 min-w-0 flex-1 overflow-hidden">
                {graphTree ? (
                  <GraphCanvas
                    tree={graphTree}
                    events={runs.selectedEvents}
                    selectedNodeId={selectedNodeId}
                    onSelectNode={handleSelectNode}
                    onClearSelection={() => setSelectedNodeId(null)}
                    superviseMode={isSuperviseMode}
                  />
                ) : runs.loadingTree && runs.selectedRun.kind === 'tree' ? (
                  <div className="flex h-full items-center justify-center text-[13px] text-[var(--muted)]">
                    Loading run…
                  </div>
                ) : (
                  <RunTextView
                    conversation={selectedConversation}
                    tree={runs.selectedTree}
                    superviseMode={isSuperviseMode}
                    isAnyRunActive={isAnyRunActive}
                    onRunFollowUp={handleRunTemplate}
                    onOpenLaunchSheet={() => setLaunchSheetOpen(true)}
                    onCheckUndo={(conversationId, messageId, diff) => {
                      void turn.handleCheckUndoPatch(conversationId, messageId, diff);
                    }}
                    onConfirmUndo={(conversationId, messageId, diff) => {
                      void turn.handleApplyUndoPatch(conversationId, messageId, diff);
                    }}
                    onCancelUndo={turn.handleCancelUndoPatch}
                  />
                )}
              </div>

              {/* Node inspector: TouchBottomSheet on portrait Supervise Mode; docked 340px panel otherwise */}
              {graphTree && selectedNode && (
                isSuperviseMode && !isTabletLandscape ? (
                  <TouchBottomSheet
                    open
                    onClose={() => setSelectedNodeId(null)}
                    ariaLabel="Step details"
                    initialDetent="peek"
                    testId="node-inspector-sheet"
                  >
                    <GraphNodeInspector
                      node={selectedNode}
                      tree={graphTree}
                      openQuestion={selectedNodeQuestion?.question ?? null}
                      onAnswerQuestion={handleAnswerNeedsYou}
                      onDecideQuestion={handleDecideNeedsYou}
                      onUpdateNode={handleUpdateNode}
                      onPauseRun={() => handleTreePauseOrResume('pause')}
                      onCancelRun={handleTreeCancel}
                      onSelectNode={handleSelectNode}
                      runtimes={ratCore.status?.runtimes ?? []}
                      superviseMode
                      embeddedInSheet
                      onClose={() => setSelectedNodeId(null)}
                    />
                  </TouchBottomSheet>
                ) : (
                  <div
                    className="fixed inset-0 z-40 flex justify-end bg-black/30 lg:static lg:z-auto lg:w-[340px] lg:shrink-0 lg:bg-transparent"
                    onClick={(e) => {
                      if (e.target === e.currentTarget) setSelectedNodeId(null);
                    }}
                  >
                    <div className="h-full w-[340px] max-w-[90vw] shadow-lg lg:max-w-none lg:shadow-none">
                      <GraphNodeInspector
                        node={selectedNode}
                        tree={graphTree}
                        openQuestion={
                          isSuperviseMode &&
                          openTreeQuestion?.nodeId === selectedNode.id
                            ? null
                            : selectedNodeQuestion?.question ?? null
                        }
                        onAnswerQuestion={handleAnswerNeedsYou}
                        onDecideQuestion={handleDecideNeedsYou}
                        onUpdateNode={handleUpdateNode}
                        onPauseRun={() => handleTreePauseOrResume('pause')}
                        onCancelRun={handleTreeCancel}
                        onSelectNode={handleSelectNode}
                        runtimes={ratCore.status?.runtimes ?? []}
                        superviseMode={isSuperviseMode}
                        onClose={() => setSelectedNodeId(null)}
                      />
                    </div>
                  </div>
                )
              )}
            </main>

            {/* Bottom input: docked in Author Mode, replaced by TaskLaunchSheet in Supervise Mode */}
            {!isSuperviseMode && (
              <footer className="rat-safe-bottom shrink-0 border-t border-[var(--border)] bg-[var(--bg)] pt-2.5 sm:px-4 sm:py-3">
                <PromptInput
                  textareaRef={promptRef}
                  value={turn.composerText}
                  onChange={turn.setComposerText}
                  onSubmit={handleSubmitPrompt}
                  onStop={turn.handleStopStreaming}
                  isRunningThisChat={isRunningThisChat}
                  isAnyRunActive={isAnyRunActive}
                  sessionMode={ratCore.sessionMode}
                  onChangeMode={ratCore.setSessionMode}
                  pinnedLane={ratCore.pinnedLane}
                  onSelectLane={ratCore.setPinnedLane}
                  availableModels={ratCore.availableModels}
                  selectedModel={ratCore.selectedModel}
                  onSelectModel={ratCore.setSelectedModel}
                />
              </footer>
            )}
          </>
        )}
      </div>

      {/* Supervise Mode Task Launch Sheet (one-tap templates + optional custom prompt) */}
      <TaskLaunchSheet
        open={launchSheetOpen}
        useBottomSheet={!isTabletLandscape}
        onClose={() => setLaunchSheetOpen(false)}
        templates={allTemplates}
        onAddTemplate={handleAddTemplate}
        onDeleteTemplate={handleDeleteTemplate}
        onRunTemplate={handleRunTemplate}
        composerText={turn.composerText}
        onChangeComposerText={turn.setComposerText}
        onSubmitCustom={handleSubmitPrompt}
        onStop={turn.handleStopStreaming}
        isAnyRunActive={isAnyRunActive}
        sessionMode={ratCore.sessionMode}
        onChangeMode={ratCore.setSessionMode}
        pinnedLane={ratCore.pinnedLane}
        onSelectLane={ratCore.setPinnedLane}
        availableModels={ratCore.availableModels}
        selectedModel={ratCore.selectedModel}
        onSelectModel={ratCore.setSelectedModel}
      />

      {/* Transient toast message (with optional Undo action) */}
      {toast && (
        <div
          role="status"
          data-testid="toast-message"
          className="rat-safe-toast fixed z-50 flex items-center gap-3 rounded-[8px] border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2 text-[13px] text-[var(--ink)] shadow-md"
        >
          <span>{toast.message}</span>
          {toast.actionLabel && toast.onAction && (
            <button
              type="button"
              data-testid="toast-undo-btn"
              onClick={toast.onAction}
              className="font-medium text-[var(--accent)] hover:underline cursor-pointer"
            >
              {toast.actionLabel}
            </button>
          )}
        </div>
      )}

      {/* ⌘K / Actions Command Palette */}
      <CommandPalette
        open={paletteOpen}
        initialScope={paletteScope}
        suppressAutoFocus={isSuperviseMode}
        superviseMode={isSuperviseMode}
        onClose={() => setPaletteOpen(false)}
        onExecute={handlePaletteExecute}
        projects={workspace.projects}
        activeProjectId={activeProject?.id ?? ''}
        conversations={workspace.conversations}
        activeConversationId={selectedConversationId ?? ''}
        pinnedLane={ratCore.pinnedLane}
        status={ratCore.status}
        stubMode={stubMode}
        uiMode={uiMode}
      />
    </div>
  );
}

export function App() {
  return (
    <ErrorBoundary scopeLabel="RAT">
      <RatApp />
    </ErrorBoundary>
  );
}

export default App;
