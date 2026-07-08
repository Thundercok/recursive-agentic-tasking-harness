import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  createConversation,
  createProject,
  deleteConversation,
  renameConversation,
  setConversationArchived,
  switchProject,
  toggleMessageSigned,
} from './engine/workspaceStore';
import {
  DEFAULT_DESK_POSTURE,
  normalizeDeskPosture,
  type DeskPostureMode,
  type DeskPostureState,
} from './engine/deskPosture';
import {
  formatQuotaCompact,
  resolveActiveRuntime,
  type AgentPCoreAgentName,
} from './engine/agentPCoreBridge';
import type { PaletteItem, PaletteScope } from './engine/commandPalette';
import { computeWorkspaceContextHealth } from './engine/contextHealth';
import type { ShortcutActionId } from './engine/keyboardShortcuts';
import { parseYouDecide } from './engine/youDecide';
import { useAgentPCore } from './hooks/useAgentPCore';
import { useWorkspacePersistence } from './hooks/useWorkspacePersistence';
import {
  computeRouteHint,
  useTurnExecution,
  type RightDrawerState,
} from './hooks/useTurnExecution';
import {
  DEFAULT_EXTERNAL_TOOLS,
  getEnabledToolManifests,
  getEnabledToolSlashHints,
  type ExternalToolId,
  type ToolHostBridge,
} from './tools/registry';
import { WorkspaceSidebar } from './components/WorkspaceSidebar';
import { ConversationView } from './components/ConversationView';
import { MessageComposer } from './components/MessageComposer';
import type { ServerHealthInfo } from './components/DiagnosticsView';
import { QuietStatusBar } from './components/QuietStatusBar';
import { CompanionCardSurface } from './components/CompanionCardSurface';
import { DeskDrawerStack } from './components/DeskDrawerStack';
import { ErrorBoundary } from './components/ErrorBoundary';

const STORAGE_THEME_KEY = 'rat_theme_v3';
const STORAGE_POSTURE_KEY = 'rat_desk_posture_v1';

function loadStoredJson<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function AgentPDeskApp() {
  // Theme (Warm Linen default / Evening Parchment dark)
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    try {
      return window.localStorage.getItem(STORAGE_THEME_KEY) === 'dark' ? 'dark' : 'light';
    } catch {
      return 'light';
    }
  });

  // Three-state single-surface posture:
  // 'companion' (Ask-only card) <-> 'sheet' (Floating Desk Sheet) <-> 'workbench' (Full-Screen)
  const [posture, setPosture] = useState<DeskPostureState>(() =>
    normalizeDeskPosture(loadStoredJson(STORAGE_POSTURE_KEY, DEFAULT_DESK_POSTURE))
  );
  const postureMode = posture.mode;
  const expanded = postureMode !== 'companion';
  const sidebarOpen = posture.sidebarOpen;
  const setPostureMode = useCallback(
    (next: DeskPostureMode | ((m: DeskPostureMode) => DeskPostureMode)) => {
      setPosture((prev) => ({
        ...prev,
        mode: typeof next === 'function' ? next(prev.mode) : next,
      }));
    },
    []
  );

  // Backwards-compatible expansion helper: unfolds from Ask-only into the Floating Desk Sheet,
  // preserving Full-Screen Workbench if already active.
  const setExpanded = useCallback((next: boolean | ((v: boolean) => boolean)) => {
    setPosture((prev) => {
      const currentlyExpanded = prev.mode !== 'companion';
      const targetExpanded = typeof next === 'function' ? next(currentlyExpanded) : next;
      if (!targetExpanded) {
        return { ...prev, mode: 'companion' };
      }
      return {
        ...prev,
        mode: prev.mode === 'companion' ? 'sheet' : prev.mode,
      };
    });
  }, []);

  const setSidebarOpen = useCallback((next: boolean | ((v: boolean) => boolean)) => {
    setPosture((prev) => ({
      ...prev,
      sidebarOpen: typeof next === 'function' ? next(prev.sidebarOpen) : next,
    }));
  }, []);

  // Toast notifications
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const notify = useCallback((msg: string) => {
    setToastMessage(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToastMessage(null), 2600);
  }, []);

  // Right slide-over drawer, Command Palette & Keyboard Shortcuts modal
  const [drawer, setDrawer] = useState<RightDrawerState>({ kind: 'none' });
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteScope, setPaletteScope] = useState<PaletteScope>('all');
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [selectedTraceMessageId, setSelectedTraceMessageId] = useState<string | null>(null);

  // Server-backed workspace persistence (projects, threads, notes, enabled tools)
  const persistence = useWorkspacePersistence(notify);
  const { workspace, setWorkspace, notes, enabledToolIds, syncState } = persistence;

  const enabledTools = useMemo(
    () => getEnabledToolManifests(DEFAULT_EXTERNAL_TOOLS, enabledToolIds),
    [enabledToolIds]
  );
  const toolSlashHints = useMemo(
    () => getEnabledToolSlashHints(DEFAULT_EXTERNAL_TOOLS, enabledToolIds),
    [enabledToolIds]
  );

  const [docCount, setDocCount] = useState<number>(() => {
    const stored = loadStoredJson<unknown[]>('rat_desk_custom_docs_v1', []);
    return Array.isArray(stored) ? stored.length : 0;
  });

  // Multi-agent race & one-turn token diet bypass state
  const [raceMode, setRaceMode] = useState(false);
  const [raceLanes, setRaceLanes] = useState<AgentPCoreAgentName[]>(['agy-claude', 'ollama']);
  const [bypassDietNextTurn, setBypassDietNextTurn] = useState(false);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);

  // Server health & Stubs Mode (zero paid API testing)
  const [serverHealth, setServerHealth] = useState<ServerHealthInfo | null>(null);
  const [loadingHealth, setLoadingHealth] = useState(false);
  const [stubMode, setStubMode] = useState(false);
  const debugTerminalAvailable = import.meta.env.DEV && Boolean(serverHealth?.debugTerminalEnabled);

  // agent_p_core runtime hook
  const agentPCore = useAgentPCore(expanded);

  // Persist theme & posture locally
  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    try {
      window.localStorage.setItem(STORAGE_THEME_KEY, theme);
    } catch {
      // ignore
    }
  }, [theme]);

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_POSTURE_KEY, JSON.stringify(posture));
    } catch {
      // ignore
    }
  }, [posture]);

  const fetchServerHealth = useCallback(async () => {
    setLoadingHealth(true);
    try {
      const resp = await fetch('/api/health');
      if (resp.ok) {
        const data = (await resp.json()) as ServerHealthInfo;
        setServerHealth(data);
        if (typeof data.stubMode === 'boolean') {
          setStubMode(data.stubMode);
        }
      }
    } catch {
      setServerHealth(null);
    } finally {
      setLoadingHealth(false);
    }
  }, []);

  const handleToggleStubMode = useCallback(async () => {
    const next = !stubMode;
    try {
      const resp = await fetch('/api/stub-mode', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: next }),
      });
      const data = (await resp.json()) as { ok?: boolean; enabled?: boolean; error?: string };
      if (!resp.ok || !data.ok) {
        notify(data.error || 'Could not update Stubs Mode.');
        return;
      }
      const enabled = Boolean(data.enabled);
      setStubMode(enabled);
      setServerHealth((prev) => (prev ? { ...prev, stubMode: enabled } : prev));
      void agentPCore.refreshStatusAndVitals();
      notify(
        enabled
          ? 'Stubs Mode ON — all chat, race, Q&A & terminal calls use local stubs (0 paid API).'
          : 'Stubs Mode OFF — switched back to live runtimes.'
      );
    } catch {
      notify('Could not reach server to toggle Stubs Mode.');
    }
  }, [agentPCore, notify, stubMode]);

  useEffect(() => {
    void fetchServerHealth();
  }, [fetchServerHealth]);

  // Global keyboard shortcuts (⌘K palette, ⌘P projects, ⌘O threads, ⌘B sidebar, ⌘I inspector, ⌘/ shortcuts)
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (debugTerminalAvailable && e.ctrlKey && e.key === '`') {
        e.preventDefault();
        setShortcutsOpen(false);
        setPaletteOpen(false);
        setDrawer((prev) =>
          prev.kind === 'debug-terminal' ? { kind: 'none' } : { kind: 'debug-terminal' }
        );
        return;
      }
      // When the real interactive Debug Terminal is open, let all terminal control keys
      // (Ctrl+P, Ctrl+O, Ctrl+K, Ctrl+B, Ctrl+I, Ctrl+/, Ctrl+A, Ctrl+C, Esc, etc.) pass straight to xterm.
      if (drawer.kind === 'debug-terminal') {
        return;
      }
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key === '/') {
        e.preventDefault();
        setPaletteOpen(false);
        setShortcutsOpen((v) => !v);
        return;
      }
      if (shortcutsOpen) {
        return;
      }
      if (mod && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setShortcutsOpen(false);
        setPaletteScope('all');
        setPaletteOpen((v) => !v);
        return;
      }
      if (mod && !e.shiftKey && e.key.toLowerCase() === 'p') {
        e.preventDefault();
        setShortcutsOpen(false);
        setPaletteScope('projects');
        setPaletteOpen(true);
        return;
      }
      if (mod && !e.shiftKey && e.key.toLowerCase() === 'o') {
        e.preventDefault();
        setShortcutsOpen(false);
        setPaletteScope('threads');
        setPaletteOpen(true);
        return;
      }
      if (mod && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        setShortcutsOpen(false);
        if (postureMode !== 'workbench') {
          setPostureMode('workbench');
          setSidebarOpen(true);
        } else {
          setSidebarOpen((v) => !v);
        }
        return;
      }
      if (mod && e.key.toLowerCase() === 'i') {
        e.preventDefault();
        setShortcutsOpen(false);
        setExpanded(true);
        setDrawer((prev) => (prev.kind === 'inspector' ? { kind: 'none' } : { kind: 'inspector' }));
        return;
      }
      if (e.key === 'Escape' && drawer.kind !== 'none' && !paletteOpen && !shortcutsOpen) {
        setDrawer({ kind: 'none' });
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    debugTerminalAvailable,
    drawer.kind,
    paletteOpen,
    postureMode,
    setExpanded,
    setPostureMode,
    setSidebarOpen,
    shortcutsOpen,
  ]);

  // Derived active project, thread & inspected message
  const activeProject = useMemo(
    () => workspace.projects.find((p) => p.id === workspace.activeProjectId) ?? workspace.projects[0],
    [workspace.activeProjectId, workspace.projects]
  );

  const activeConversation = useMemo(
    () =>
      workspace.conversations.find((c) => c.id === workspace.activeConversationId) ??
      workspace.conversations[0],
    [workspace.activeConversationId, workspace.conversations]
  );

  const inspectedMessage = useMemo(() => {
    if (!activeConversation) return null;
    if (selectedTraceMessageId) {
      const found = activeConversation.messages.find((m) => m.id === selectedTraceMessageId);
      if (found) return found;
    }
    const assistants = activeConversation.messages.filter((m) => m.role === 'assistant');
    return assistants[assistants.length - 1] ?? null;
  }, [activeConversation, selectedTraceMessageId]);

  const activeThreadCount = useMemo(
    () => workspace.conversations.filter((c) => !c.archived && c.messages.length > 0).length,
    [workspace.conversations]
  );

  const resetBypassDietNextTurn = useCallback(() => {
    setBypassDietNextTurn(false);
  }, []);

  // Unified turn execution pipeline
  const execution = useTurnExecution({
    workspace,
    setWorkspace,
    activeProject,
    activeConversation,
    notes,
    enabledToolIds,
    syncState,
    agentPCore,
    raceMode,
    raceLanes,
    serverModel: serverHealth?.model ?? 'gemini-4-hydrogen',
    bypassDietNextTurn,
    onResetBypassDiet: resetBypassDietNextTurn,
    setExpanded,
    setDrawer,
    handleCreateNote: persistence.handleCreateNote,
    notify,
  });

  const contextHealth = useMemo(
    () =>
      computeWorkspaceContextHealth({
        messages: activeConversation?.messages ?? [],
        attachments: execution.attachments,
        hostSession: agentPCore.vitals?.sessions?.[0] ?? null,
      }),
    [activeConversation?.messages, execution.attachments, agentPCore.vitals]
  );

  const handleToggleRaceLane = useCallback((lane: AgentPCoreAgentName) => {
    setRaceLanes((prev) => {
      if (prev.includes(lane)) {
        return prev.length <= 2 ? prev : prev.filter((l) => l !== lane);
      }
      return [...prev, lane].slice(0, 4);
    });
  }, []);

  // Typed External Tool Host Bridge
  const toolHostBridge: ToolHostBridge = useMemo(
    () => ({
      sendToThread: (prompt: string) => {
        setExpanded(true);
        execution.setComposerText((prev) => (prev.trim() ? `${prev}\n\n${prompt}` : prompt));
        window.setTimeout(() => composerRef.current?.focus(), 60);
      },
      saveQuickNote: (title: string, content: string, tags?: string[]) => {
        persistence.handleCreateNote(title, content, tags ?? []);
      },
      openTool: (toolId: ExternalToolId, initialQuery?: string) => {
        setExpanded(true);
        setDrawer({ kind: 'tool', toolId, initialQuery });
      },
      closeTool: () => setDrawer({ kind: 'none' }),
      notify,
    }),
    [execution, notify, persistence, setExpanded]
  );

  // Command Palette execution handler
  const handleExecutePaletteItem = useCallback(
    (item: PaletteItem) => {
      const action = item.action;
      switch (action.type) {
        case 'select-project':
          setWorkspace((prev) => switchProject(prev, action.projectId));
          setExpanded(true);
          break;
        case 'create-project':
          setPostureMode('workbench');
          setSidebarOpen(true);
          break;
        case 'select-thread': {
          const target = workspace.conversations.find((c) => c.id === action.conversationId);
          if (target) {
            setWorkspace((prev) => ({
              ...prev,
              activeProjectId: target.projectId,
              activeConversationId: target.id,
            }));
            setExpanded(true);
          }
          break;
        }
        case 'create-thread':
          setWorkspace((prev) => createConversation(prev, prev.activeProjectId));
          setExpanded(true);
          break;
        case 'select-lane':
          agentPCore.setPinnedLane(action.lane);
          notify(`Lane set to ${action.lane}.`);
          break;
        case 'toggle-race':
          setRaceMode((v) => !v);
          break;
        case 'toggle-stub-mode':
          void handleToggleStubMode();
          break;
        case 'run-handoff':
          void execution.handleRunHandoff();
          break;
        case 'run-trim':
          void execution.handleRunTrim();
          break;
        case 'set-posture':
          setPostureMode(action.mode);
          break;
        case 'toggle-sheet':
          setPostureMode((m) => (m === 'workbench' ? 'companion' : 'workbench'));
          break;
        case 'toggle-theme':
          setTheme((t) => (t === 'light' ? 'dark' : 'light'));
          break;
        case 'open-shortcuts':
          setShortcutsOpen(true);
          break;
        case 'open-tool':
          setExpanded(true);
          setDrawer({ kind: 'tool', toolId: action.toolId });
          break;
        case 'manage-tools':
          setExpanded(true);
          setDrawer({ kind: 'manage-tools' });
          break;
        case 'open-drawer':
          if (action.drawer === 'notebooks') {
            setPostureMode('workbench');
            setSidebarOpen((v) => !v);
          } else if (action.drawer === 'inspector') {
            setExpanded(true);
            setDrawer({ kind: 'inspector' });
          } else if (action.drawer === 'vitals') {
            setExpanded(true);
            if (action.subTab === 'history') {
              setDrawer({ kind: 'activity', tab: 'history' });
              void agentPCore.refreshHistory();
            } else if (action.subTab === 'evolve') {
              setDrawer({ kind: 'activity', tab: 'evolve' });
              void agentPCore.refreshEvolve();
            } else {
              setDrawer({ kind: 'activity', tab: 'health' });
              void agentPCore.refreshStatusAndVitals();
            }
          } else if (action.drawer === 'debug-terminal' && debugTerminalAvailable) {
            setDrawer({ kind: 'debug-terminal' });
          }
          break;
      }
    },
    [
      debugTerminalAvailable,
      execution,
      handleToggleStubMode,
      notify,
      agentPCore,
      setExpanded,
      setPostureMode,
      setSidebarOpen,
      setWorkspace,
      workspace.conversations,
    ]
  );

  const handleToggleSignMessage = useCallback(
    (messageId: string, signer?: string) => {
      if (!activeConversation) return;
      const existing = activeConversation.messages.find((m) => m.id === messageId);
      const willSign = existing?.reviewStatus !== 'signed';
      setWorkspace((prev) =>
        toggleMessageSigned(prev, activeConversation.id, messageId, signer)
      );
      notify(willSign ? 'Marked as officially signed.' : 'Removed official signed stamp.');
    },
    [activeConversation, notify, setWorkspace]
  );

  const handleTriggerShortcutAction = useCallback(
    (actionId: ShortcutActionId) => {
      switch (actionId) {
        case 'open-palette':
          setPaletteScope('all');
          setPaletteOpen(true);
          break;
        case 'open-projects':
          setPaletteScope('projects');
          setPaletteOpen(true);
          break;
        case 'open-threads':
          setPaletteScope('threads');
          setPaletteOpen(true);
          break;
        case 'toggle-sidebar':
          if (postureMode !== 'workbench') {
            setPostureMode('workbench');
            setSidebarOpen(true);
          } else {
            setSidebarOpen((v) => !v);
          }
          break;
        case 'toggle-inspector':
          setExpanded(true);
          setDrawer((prev) => (prev.kind === 'inspector' ? { kind: 'none' } : { kind: 'inspector' }));
          break;
        case 'cycle-mode': {
          const next = agentPCore.cycleSessionMode();
          notify(`Mode: ${next}`);
          break;
        }
        case 'toggle-race':
          setRaceMode((v) => {
            const next = !v;
            notify(next ? 'Parallel race mode armed.' : 'Parallel race mode disarmed.');
            return next;
          });
          break;
        case 'open-vitals':
          setExpanded(true);
          setDrawer({ kind: 'activity', tab: 'health' });
          void agentPCore.refreshStatusAndVitals();
          break;
        case 'toggle-theme':
          setTheme((t) => (t === 'light' ? 'dark' : 'light'));
          break;
        case 'focus-composer':
          window.setTimeout(() => composerRef.current?.focus(), 40);
          break;
      }
    },
    [notify, postureMode, agentPCore, setExpanded, setPostureMode, setSidebarOpen]
  );

  const routeHint = useMemo(
    () =>
      computeRouteHint(
        execution.composerText,
        agentPCore.sessionMode,
        raceMode,
        raceLanes.length,
        enabledToolIds
      ),
    [enabledToolIds, execution.composerText, raceLanes.length, raceMode, agentPCore.sessionMode]
  );

  const activeRuntime = resolveActiveRuntime(agentPCore.status, agentPCore.pinnedLane);
  const companionRuntimeName = activeRuntime
    ? activeRuntime.name
    : agentPCore.pinnedLane === 'auto'
      ? agentPCore.status?.route?.agent || 'auto'
      : agentPCore.pinnedLane;
  const companionRuntimeQuota = activeRuntime
    ? formatQuotaCompact(activeRuntime) === 'off'
      ? 'offline'
      : formatQuotaCompact(activeRuntime)
    : null;

  const pendingAsk = useMemo(() => {
    if (execution.isBusy || execution.isStreaming || agentPCore.activeTask) return null;
    const msgs = activeConversation?.messages;
    if (!msgs || msgs.length === 0) return null;
    const last = msgs[msgs.length - 1];
    if (last.role !== 'assistant' || last.streaming || !last.content) return null;
    return parseYouDecide(last.content).ask;
  }, [activeConversation?.messages, execution.isBusy, execution.isStreaming, agentPCore.activeTask]);

  const sharedComposer = (variant: 'companion' | 'docked') => (
    <MessageComposer
      value={execution.composerText}
      onChange={execution.setComposerText}
      onSubmit={() => void execution.handleSendMessage()}
      onStopStreaming={execution.handleStopStreaming}
      isBusy={execution.isBusy}
      isStreaming={execution.isStreaming}
      attachments={execution.attachments}
      onAttachFiles={(files) => void execution.handleAttachFiles(files)}
      onRemoveAttachment={(id) =>
        execution.setAttachments((prev) => prev.filter((a) => a.id !== id))
      }
      routeHint={routeHint}
      sessionMode={agentPCore.sessionMode}
      onChangeMode={agentPCore.setSessionMode}
      onCycleMode={() => {
        const next = agentPCore.cycleSessionMode();
        notify(`Mode: ${next}`);
      }}
      pinnedLane={agentPCore.pinnedLane}
      onSelectLane={agentPCore.setPinnedLane}
      selectedModel={agentPCore.selectedModel}
      availableModels={agentPCore.availableModels}
      onSelectModel={agentPCore.setSelectedModel}
      effort={agentPCore.effort}
      onSelectEffort={agentPCore.setEffort}
      raceMode={raceMode}
      raceLanes={raceLanes}
      runtimes={agentPCore.status?.runtimes ?? []}
      onToggleRaceMode={() => setRaceMode((v) => !v)}
      onToggleRaceLane={handleToggleRaceLane}
      toolSlashHints={toolSlashHints}
      onOpenPalette={() => {
        setPaletteScope('all');
        setPaletteOpen(true);
      }}
      textareaRef={composerRef}
      variant={variant}
      pendingAsk={variant === 'docked' ? pendingAsk : null}
      onPickAskOption={(text) => void execution.handleSendMessage(text)}
      bypassDietNextTurn={bypassDietNextTurn}
      dietPaused={Boolean(agentPCore.dietLedger?.diet_paused)}
      onToggleBypassDiet={() => setBypassDietNextTurn((v) => !v)}
      onResumeDiet={() => void agentPCore.mutateDietSettings({ dietPaused: false })}
    />
  );

  const sharedStatusBar = (
    <QuietStatusBar
      projectName={activeProject?.name ?? 'Local Workspace'}
      postureMode={postureMode}
      onChangePosture={setPostureMode}
      sidebarOpen={sidebarOpen}
      onToggleSidebar={() => setSidebarOpen((v) => !v)}
      status={agentPCore.status}
      pinnedLane={agentPCore.pinnedLane}
      prepaidQuota={agentPCore.prepaidQuota}
      loadingQuota={agentPCore.loadingQuota}
      quotaError={agentPCore.quotaError}
      onMutatePrepaidQuota={agentPCore.mutatePrepaidQuota}
      dietLedger={agentPCore.dietLedger}
      loadingDiet={agentPCore.loadingDiet}
      bypassNextTurn={bypassDietNextTurn}
      onToggleBypassNextTurn={() => setBypassDietNextTurn((v) => !v)}
      onToggleDietPaused={async (paused) => {
        await agentPCore.mutateDietSettings({ dietPaused: paused });
        notify(paused ? 'Token diet paused for this session.' : 'Token diet resumed automatically.');
      }}
      onResetDietStats={async () => {
        await agentPCore.mutateDietSettings({ resetStats: true });
        notify('Token diet counters reset.');
      }}
      contextHealth={contextHealth}
      activeTask={agentPCore.activeTask}
      lastRun={agentPCore.lastRun}
      runningHandoff={agentPCore.runningHandoff}
      runningTrim={agentPCore.runningTrim}
      refreshing={agentPCore.loadingStatus || loadingHealth}
      theme={theme}
      onSetTheme={setTheme}
      onOpenPalette={() => {
        setPaletteScope('all');
        setPaletteOpen(true);
      }}
      onOpenShortcuts={() => setShortcutsOpen(true)}
      onOpenDebugTerminal={
        debugTerminalAvailable ? () => setDrawer({ kind: 'debug-terminal' }) : undefined
      }
      onOpenVitals={() => {
        setDrawer({ kind: 'activity', tab: 'health' });
        void agentPCore.refreshStatusAndVitals();
      }}
      onOpenAgentRun={() => {
        setDrawer({ kind: 'activity', tab: 'history' });
        void agentPCore.refreshHistory();
      }}
      onRunHandoff={() => void execution.handleRunHandoff()}
      onRunTrim={() => void execution.handleRunTrim()}
      onRefresh={() => {
        void agentPCore.refreshStatusAndVitals();
        void agentPCore.refreshHistory();
        void fetchServerHealth();
      }}
      onNewConversation={() =>
        setWorkspace((prev) => createConversation(prev, prev.activeProjectId))
      }
      stubMode={stubMode}
      onToggleStubMode={() => void handleToggleStubMode()}
    />
  );

  const sharedConversationMain = (
    <main className="agent-p-notebook-paper flex min-h-0 flex-1 flex-col overflow-hidden">
      <ConversationView
        projectName={activeProject?.name ?? 'Local Workspace'}
        messages={activeConversation?.messages ?? []}
        activeTask={agentPCore.activeTask}
        raceMode={raceMode}
        selectedTraceMessageId={selectedTraceMessageId}
        onInspectMessage={(messageId) => {
          setSelectedTraceMessageId(messageId);
          setDrawer({ kind: 'inspector' });
        }}
        onSaveToNote={(title, content, tags) => {
          persistence.handleCreateNote(title, content, tags);
          notify('Saved to Notes tool.');
        }}
        onOpenPage={() => {
          if (enabledToolIds.includes('documents')) {
            setDrawer({ kind: 'tool', toolId: 'documents' });
          }
        }}
        onRunQuickPrompt={(prompt) => void execution.handleSendMessage(prompt)}
        onOpenPalette={() => {
          setPaletteScope('all');
          setPaletteOpen(true);
        }}
        onToggleRaceMode={() => setRaceMode((v) => !v)}
        onOpenVitals={() => setDrawer({ kind: 'activity', tab: 'health' })}
        onOpenKnowledge={(tab) => {
          const targetTool: ExternalToolId = tab ?? 'documents';
          if (enabledToolIds.includes(targetTool)) {
            setDrawer({ kind: 'tool', toolId: targetTool });
          } else {
            setDrawer({ kind: 'manage-tools' });
          }
        }}
        onCheckUndoPatch={(id, patch) => void execution.handleCheckUndoPatch(id, patch)}
        onApplyUndoPatch={(id, patch) => void execution.handleApplyUndoPatch(id, patch)}
        onToggleSignMessage={handleToggleSignMessage}
        hasGeminiKey={Boolean(serverHealth?.hasGeminiKey)}
        stubMode={stubMode}
        docCount={docCount}
      />
    </main>
  );

  return (
    <div
      data-posture={postureMode}
      className="agent-p-desk-backdrop relative flex h-dvh w-full overflow-hidden text-[var(--ink)]"
    >
      {/* STATE 1: Ask-Only Centered Handcrafted Companion Card */}
      {postureMode === 'companion' ? (
        <CompanionCardSurface
          runtimeName={companionRuntimeName}
          runtimeQuota={companionRuntimeQuota}
          prepaidQuota={agentPCore.prepaidQuota}
          activeThreadCount={activeThreadCount}
          theme={theme}
          onChangeTheme={setTheme}
          onOpenShortcuts={() => setShortcutsOpen(true)}
          onOpenDebugTerminal={
            debugTerminalAvailable ? () => setDrawer({ kind: 'debug-terminal' }) : undefined
          }
          onOpenSheet={() => setPostureMode('sheet')}
          onExpand={() => setPostureMode('workbench')}
          stubMode={stubMode}
          onToggleStubMode={() => void handleToggleStubMode()}
        >
          {sharedComposer('companion')}
        </CompanionCardSurface>
      ) : postureMode === 'sheet' ? (
        /* STATE 2: Restored Middle Mode — Centered Floating Desk Sheet over Warm Linen Desk */
        <div className="flex h-full w-full items-center justify-center overflow-hidden p-2.5 sm:p-5 md:p-7">
          <div
            data-testid="floating-sheet"
            className="agent-p-floating-sheet agent-p-surface-expand flex h-full max-h-[840px] w-full max-w-[940px] flex-col overflow-hidden"
          >
            {sharedStatusBar}
            {sharedConversationMain}
            {sharedComposer('docked')}
          </div>
        </div>
      ) : (
        /* STATE 3: Unified Full-Height Workbench (100dvh + Sidebar) */
        <div
          data-testid="expanded-workbench"
          className="agent-p-workbench-unfold flex h-full w-full overflow-hidden bg-[var(--bg-canvas)]"
        >
          <WorkspaceSidebar
            open={sidebarOpen}
            onCollapse={() => setSidebarOpen(false)}
            projects={workspace.projects}
            activeProject={activeProject}
            onSelectProject={(projectId) => setWorkspace((prev) => switchProject(prev, projectId))}
            onCreateProject={(name) => setWorkspace((prev) => createProject(prev, name))}
            conversations={workspace.conversations}
            activeConversationId={activeConversation?.id ?? ''}
            onSelectConversation={(conversationId) =>
              setWorkspace((prev) => ({ ...prev, activeConversationId: conversationId }))
            }
            onCreateConversation={() =>
              setWorkspace((prev) => createConversation(prev, prev.activeProjectId))
            }
            onRenameConversation={(conversationId, title) =>
              setWorkspace((prev) => renameConversation(prev, conversationId, title))
            }
            onArchiveConversation={(conversationId, archived) =>
              setWorkspace((prev) => setConversationArchived(prev, conversationId, archived))
            }
            onDeleteConversation={(conversationId) =>
              setWorkspace((prev) => deleteConversation(prev, conversationId))
            }
            recentRuns={agentPCore.history?.entries ?? []}
            onInspectRun={(taskId) => {
              setDrawer({ kind: 'activity', tab: 'history' });
              void agentPCore.inspectRawLog(taskId);
            }}
            enabledTools={enabledTools}
            activeToolId={
              drawer.kind === 'tool'
                ? drawer.toolId
                : drawer.kind === 'manage-tools'
                  ? 'manage'
                  : null
            }
            onOpenTool={(toolId) => setDrawer({ kind: 'tool', toolId })}
            onManageTools={() => setDrawer({ kind: 'manage-tools' })}
            docCount={docCount}
            noteCount={notes.length}
            syncState={syncState}
            onExportWorkspace={persistence.exportWorkspace}
            onImportWorkspace={(file) => void persistence.importWorkspaceFromFile(file)}
          />

          <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
            {sharedStatusBar}
            {sharedConversationMain}
            {sharedComposer('docked')}
          </div>
        </div>
      )}

      {/* Consolidated Slide-Over Drawers, Lazy Tool Panels, Inspector & Palette */}
      <DeskDrawerStack
        drawer={drawer}
        setDrawer={setDrawer}
        agentPCore={agentPCore}
        serverHealth={serverHealth}
        loadingHealth={loadingHealth}
        onRefreshAll={() => {
          void agentPCore.refreshStatusAndVitals();
          void agentPCore.refreshHistory();
          void fetchServerHealth();
        }}
        notes={notes}
        onCreateNote={persistence.handleCreateNote}
        onUpdateNote={persistence.handleUpdateNote}
        onDeleteNote={persistence.handleDeleteNote}
        enabledToolIds={enabledToolIds}
        enabledTools={enabledTools}
        onToggleTool={persistence.handleToggleTool}
        toolHostBridge={toolHostBridge}
        onDocCountChange={setDocCount}
        onLoadPromptIntoComposer={(prompt) => {
          setExpanded(true);
          setDrawer({ kind: 'none' });
          execution.setComposerText(prompt);
          window.setTimeout(() => composerRef.current?.focus(), 60);
          notify('Loaded task prompt into composer.');
        }}
        notify={notify}
        inspectedMessage={inspectedMessage}
        paletteOpen={paletteOpen}
        paletteScope={paletteScope}
        onClosePalette={() => setPaletteOpen(false)}
        onExecutePaletteItem={handleExecutePaletteItem}
        shortcutsOpen={shortcutsOpen}
        onCloseShortcuts={() => setShortcutsOpen(false)}
        onTriggerShortcutAction={handleTriggerShortcutAction}
        projects={workspace.projects}
        activeProjectId={workspace.activeProjectId}
        conversations={workspace.conversations}
        activeConversationId={workspace.activeConversationId}
        raceMode={raceMode}
        raceLanes={raceLanes}
        postureMode={postureMode}
        theme={theme}
        docCount={docCount}
        debugTerminalAvailable={debugTerminalAvailable}
        stubMode={stubMode}
      />

      {/* Subtle completion toast */}
      {toastMessage && (
        <div
          role="status"
          aria-live="polite"
          data-testid="desk-toast"
          className="agent-p-paper-sheet agent-p-popover-in fixed bottom-5 right-5 z-50 inline-flex items-center gap-2 rounded-[10px] px-3.5 py-2 text-[12px] font-medium text-[var(--ink)]"
        >
          <span
            aria-hidden="true"
            className="h-2 w-2 shrink-0 rounded-full bg-[var(--accent)] shadow-[0_0_6px_var(--accent-glow)]"
          />
          <span>{toastMessage}</span>
        </div>
      )}

    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary scopeLabel="Agent-P Desk">
      <AgentPDeskApp />
    </ErrorBoundary>
  );
}
