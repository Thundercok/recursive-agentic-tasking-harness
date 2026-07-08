import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  BookOpen,
  Languages,
  Loader2,
  Maximize2,
  Puzzle,
  StickyNote,
} from 'lucide-react';
import {
  createConversation,
  createProject,
  deleteConversation,
  renameConversation,
  setConversationArchived,
  switchProject,
} from './engine/workspaceStore';
import {
  formatQuotaCompact,
  resolveActiveRuntime,
  type RatCoreAgentName,
} from './engine/ratCoreBridge';
import type { PaletteItem, PaletteScope } from './engine/commandPalette';
import { computeWorkspaceContextHealth } from './engine/contextHealth';
import { useRatCore } from './hooks/useRatCore';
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
import { ExecutionInspector } from './components/ExecutionInspector';
import { ActivityDrawer } from './components/ActivityDrawer';
import type { ServerHealthInfo } from './components/DiagnosticsView';
import { QuietStatusBar } from './components/QuietStatusBar';
import { CommandPalette } from './components/CommandPalette';
import { QuietSlideDrawer } from './components/QuietSlideDrawer';
import { SunMoonToggle } from './components/SunMoonToggle';
import { PaperTearTransition } from './components/PaperTearTransition';
import { ErrorBoundary } from './components/ErrorBoundary';

// Lazy-loaded External Tool Panels (zero startup cost until opened)
const DocumentsToolPanel = lazy(() =>
  import('./tools/DocumentsToolPanel').then((m) => ({ default: m.DocumentsToolPanel }))
);
const NotesToolPanel = lazy(() =>
  import('./tools/NotesToolPanel').then((m) => ({ default: m.NotesToolPanel }))
);
const TranslateToolPanel = lazy(() =>
  import('./tools/TranslateToolPanel').then((m) => ({ default: m.TranslateToolPanel }))
);
const ToolModulesManager = lazy(() =>
  import('./tools/ToolModulesManager').then((m) => ({ default: m.ToolModulesManager }))
);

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

function formatTokenCompact(n: number): string {
  const v = Math.max(0, Math.round(n));
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`;
  if (v >= 1000) return `${(v / 1000).toFixed(v >= 10_000 ? 0 : 1)}k`;
  return String(v);
}

function RatDeskApp() {
  // Theme (Warm Linen default / Evening Parchment dark)
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    try {
      return window.localStorage.getItem(STORAGE_THEME_KEY) === 'dark' ? 'dark' : 'light';
    } catch {
      return 'light';
    }
  });

  // Two-state single-surface posture: Companion Card (folded) <-> Full-Height Workbench (expanded)
  const [posture, setPosture] = useState<{ expanded: boolean; sidebarOpen: boolean }>(() =>
    loadStoredJson(STORAGE_POSTURE_KEY, { expanded: false, sidebarOpen: true })
  );
  const expanded = posture.expanded;
  const sidebarOpen = posture.sidebarOpen;
  const [paperTearing, setPaperTearing] = useState(false);
  const prevExpandedRef = useRef(expanded);

  useEffect(() => {
    const wasExpanded = prevExpandedRef.current;
    prevExpandedRef.current = expanded;
    if (!wasExpanded && expanded) {
      const prefersReducedMotion =
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (!prefersReducedMotion) {
        setPaperTearing(true);
      }
    } else if (!expanded) {
      setPaperTearing(false);
    }
  }, [expanded]);

  const setExpanded = useCallback((next: boolean | ((v: boolean) => boolean)) => {
    setPosture((prev) => ({
      ...prev,
      expanded: typeof next === 'function' ? next(prev.expanded) : next,
    }));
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

  // Right slide-over drawer & Command Palette
  const [drawer, setDrawer] = useState<RightDrawerState>({ kind: 'none' });
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteScope, setPaletteScope] = useState<PaletteScope>('all');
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

  // Multi-agent race state
  const [raceMode, setRaceMode] = useState(false);
  const [raceLanes, setRaceLanes] = useState<RatCoreAgentName[]>(['agy-claude', 'ollama']);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);

  // Server health
  const [serverHealth, setServerHealth] = useState<ServerHealthInfo | null>(null);
  const [loadingHealth, setLoadingHealth] = useState(false);

  // rat_core runtime hook
  const ratCore = useRatCore(expanded);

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
        setServerHealth((await resp.json()) as ServerHealthInfo);
      }
    } catch {
      setServerHealth(null);
    } finally {
      setLoadingHealth(false);
    }
  }, []);

  useEffect(() => {
    void fetchServerHealth();
  }, [fetchServerHealth]);

  // Global keyboard shortcuts (⌘K palette, ⌘B sidebar, ⌘I inspector)
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteScope('all');
        setPaletteOpen((v) => !v);
        return;
      }
      if (mod && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        if (!expanded) {
          setExpanded(true);
          setSidebarOpen(true);
        } else {
          setSidebarOpen((v) => !v);
        }
        return;
      }
      if (mod && e.key.toLowerCase() === 'i') {
        e.preventDefault();
        setExpanded(true);
        setDrawer((prev) => (prev.kind === 'inspector' ? { kind: 'none' } : { kind: 'inspector' }));
        return;
      }
      if (e.key === 'Escape' && drawer.kind !== 'none' && !paletteOpen) {
        setDrawer({ kind: 'none' });
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [drawer.kind, expanded, paletteOpen, setExpanded, setSidebarOpen]);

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

  // Unified turn execution pipeline
  const execution = useTurnExecution({
    workspace,
    setWorkspace,
    activeProject,
    activeConversation,
    notes,
    enabledToolIds,
    syncState,
    ratCore,
    raceMode,
    raceLanes,
    serverModel: serverHealth?.model ?? 'gemini-4-hydrogen',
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
        hostSession: ratCore.vitals?.sessions?.[0] ?? null,
      }),
    [activeConversation?.messages, execution.attachments, ratCore.vitals]
  );

  const handleToggleRaceLane = useCallback((lane: RatCoreAgentName) => {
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
          setExpanded(true);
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
          ratCore.setPinnedLane(action.lane);
          notify(`Lane set to ${action.lane}.`);
          break;
        case 'toggle-race':
          setRaceMode((v) => !v);
          break;
        case 'run-handoff':
          void execution.handleRunHandoff();
          break;
        case 'run-trim':
          void execution.handleRunTrim();
          break;
        case 'toggle-sheet':
          setExpanded((v) => !v);
          break;
        case 'toggle-theme':
          setTheme((t) => (t === 'light' ? 'dark' : 'light'));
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
          setExpanded(true);
          if (action.drawer === 'notebooks') {
            setSidebarOpen((v) => !v);
          } else if (action.drawer === 'inspector') {
            setDrawer({ kind: 'inspector' });
          } else if (action.drawer === 'vitals') {
            if (action.subTab === 'history') {
              setDrawer({ kind: 'activity', tab: 'history' });
              void ratCore.refreshHistory();
            } else if (action.subTab === 'evolve') {
              setDrawer({ kind: 'activity', tab: 'evolve' });
              void ratCore.refreshEvolve();
            } else {
              setDrawer({ kind: 'activity', tab: 'health' });
              void ratCore.refreshStatusAndVitals();
            }
          }
          break;
      }
    },
    [execution, notify, ratCore, setExpanded, setSidebarOpen, setWorkspace, workspace.conversations]
  );

  const routeHint = useMemo(
    () =>
      computeRouteHint(
        execution.composerText,
        ratCore.sessionMode,
        raceMode,
        raceLanes.length,
        enabledToolIds
      ),
    [enabledToolIds, execution.composerText, raceLanes.length, raceMode, ratCore.sessionMode]
  );

  const activeRuntime = resolveActiveRuntime(ratCore.status, ratCore.pinnedLane);
  const companionRuntimeName = activeRuntime
    ? activeRuntime.name
    : ratCore.pinnedLane === 'auto'
      ? ratCore.status?.route?.agent || 'auto'
      : ratCore.pinnedLane;
  const companionRuntimeQuota = activeRuntime
    ? formatQuotaCompact(activeRuntime) === 'off'
      ? 'offline'
      : formatQuotaCompact(activeRuntime)
    : null;

  const activeToolDrawerMeta =
    drawer.kind === 'tool'
      ? DEFAULT_EXTERNAL_TOOLS.find((t) => t.id === drawer.toolId) ?? null
      : null;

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
      sessionMode={ratCore.sessionMode}
      onChangeMode={ratCore.setSessionMode}
      onCycleMode={() => {
        const next = ratCore.cycleSessionMode();
        notify(`Mode: ${next}`);
      }}
      pinnedLane={ratCore.pinnedLane}
      onSelectLane={ratCore.setPinnedLane}
      selectedModel={ratCore.selectedModel}
      availableModels={ratCore.availableModels}
      onSelectModel={ratCore.setSelectedModel}
      effort={ratCore.effort}
      onSelectEffort={ratCore.setEffort}
      raceMode={raceMode}
      raceLanes={raceLanes}
      runtimes={ratCore.status?.runtimes ?? []}
      onToggleRaceMode={() => setRaceMode((v) => !v)}
      onToggleRaceLane={handleToggleRaceLane}
      toolSlashHints={toolSlashHints}
      onOpenPalette={() => {
        setPaletteScope('all');
        setPaletteOpen(true);
      }}
      textareaRef={composerRef}
      variant={variant}
    />
  );

  return (
    <div className="rat-desk-backdrop relative flex h-dvh w-full overflow-hidden text-[var(--ink)]">
      {/* STATE A: Folded Centered Handcrafted Companion Card */}
      {!expanded ? (
        <div className="flex h-full w-full flex-col items-center justify-center px-4 py-6">
          <div
            onPointerMove={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              const pad = 88;
              const xPct = Math.max(
                14,
                Math.min(86, ((e.clientX - rect.left + pad) / (rect.width + pad * 2)) * 100)
              );
              const yPct = Math.max(
                16,
                Math.min(84, ((e.clientY - rect.top + pad) / (rect.height + pad * 2)) * 100)
              );
              e.currentTarget.style.setProperty('--ink-x', `${xPct.toFixed(1)}%`);
              e.currentTarget.style.setProperty('--ink-y', `${yPct.toFixed(1)}%`);
            }}
            onPointerLeave={(e) => {
              e.currentTarget.style.setProperty('--ink-x', '50%');
              e.currentTarget.style.setProperty('--ink-y', '50%');
            }}
            className="rat-companion-shell rat-surface-expand w-full max-w-[720px]"
          >
            <div aria-hidden="true" className="rat-companion-bleed" />
            <div data-testid="companion-card" className="rat-companion-card w-full p-5 sm:p-6">
              <div className="mb-4 flex items-center justify-between gap-3 border-b border-dashed border-[var(--border-ink)]/65 pb-3.5">
                <div className="flex min-w-0 items-baseline gap-2 whitespace-nowrap">
                  <span className="font-hand text-[24px] leading-normal text-[var(--ink)]">
                    rat desk
                  </span>
                  <span aria-hidden="true" className="text-[var(--border-ink)]">
                    ·
                  </span>
                  <span className="truncate font-hand text-[15.5px] leading-normal text-[var(--ink-secondary)]">
                    {companionRuntimeName}
                    {companionRuntimeQuota ? (
                      <span
                        className={
                          /\d/.test(companionRuntimeQuota)
                            ? ' ml-1.5 font-mono-tabular text-[11px] leading-normal text-[var(--muted)]'
                            : ' ml-1 text-[var(--muted)]'
                        }
                      >
                        {companionRuntimeQuota === 'offline'
                          ? '(offline)'
                          : `· ${companionRuntimeQuota}`}
                      </span>
                    ) : null}
                  </span>
                  {ratCore.prepaidQuota && (
                    <>
                      <span aria-hidden="true" className="hidden text-[var(--border-ink)] sm:inline">
                        ·
                      </span>
                      <span className="hidden items-baseline gap-1.5 sm:inline-flex">
                        <span className="font-hand text-[15.5px] leading-normal text-[var(--ok)]">
                          prepaid
                        </span>
                        <span className="font-mono-tabular text-[11px] leading-normal text-[var(--ok)]">
                          {formatTokenCompact(ratCore.prepaidQuota.usedTokens)}/
                          {formatTokenCompact(ratCore.prepaidQuota.balanceTokens)}
                        </span>
                      </span>
                    </>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  <SunMoonToggle theme={theme} onChange={setTheme} />

                  <button
                    type="button"
                    data-testid="dock-fold-toggle"
                    onClick={() => setExpanded(true)}
                    className="rat-sticker-btn h-8 px-3.5"
                  >
                    <Maximize2 className="h-3 w-3 text-[var(--accent)]" />
                    <span className="inline-flex items-baseline gap-1 font-hand text-[15.5px] leading-normal">
                      <span>Expand</span>
                      {activeThreadCount > 0 ? (
                        <span className="font-mono-tabular text-[11px] leading-normal text-[var(--muted)]">
                          · {activeThreadCount}
                        </span>
                      ) : null}
                    </span>
                  </button>
                </div>
              </div>

              <div className="mb-4 space-y-1">
                <h1 className="font-hand text-[29px] leading-[1.14] text-[var(--ink)] sm:text-[32px]">
                  what should we build or verify next?
                </h1>
                <p className="text-[13px] leading-relaxed text-[var(--muted)]">
                  Submit a prompt to open the full-height workbench, or press{' '}
                  <kbd className="font-mono-tabular text-[11.5px] text-[var(--ink-secondary)]">
                    ⌘K
                  </kbd>{' '}
                  to jump to threads and external tools.
                </p>
              </div>

              {sharedComposer('companion')}
            </div>
          </div>
        </div>
      ) : (
        /* STATE B: Unified Full-Height Workbench (100vh) */
        <div
          data-testid="expanded-workbench"
          className={`${paperTearing ? 'rat-workbench-unfold' : 'rat-surface-expand'} flex h-full w-full overflow-hidden bg-[var(--bg-canvas)]`}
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
            recentRuns={ratCore.history?.entries ?? []}
            onInspectRun={(taskId) => {
              setDrawer({ kind: 'activity', tab: 'history' });
              void ratCore.inspectRawLog(taskId);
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
            <QuietStatusBar
              projectName={activeProject?.name ?? 'Local Workspace'}
              sidebarOpen={sidebarOpen}
              onToggleSidebar={() => setSidebarOpen((v) => !v)}
              status={ratCore.status}
              pinnedLane={ratCore.pinnedLane}
              prepaidQuota={ratCore.prepaidQuota}
              loadingQuota={ratCore.loadingQuota}
              quotaError={ratCore.quotaError}
              onMutatePrepaidQuota={ratCore.mutatePrepaidQuota}
              contextHealth={contextHealth}
              activeTask={ratCore.activeTask}
              lastRun={ratCore.lastRun}
              runningHandoff={ratCore.runningHandoff}
              runningTrim={ratCore.runningTrim}
              refreshing={ratCore.loadingStatus || loadingHealth}
              theme={theme}
              onSetTheme={setTheme}
              onOpenPalette={() => {
                setPaletteScope('all');
                setPaletteOpen(true);
              }}
              onOpenVitals={() => {
                setDrawer({ kind: 'activity', tab: 'health' });
                void ratCore.refreshStatusAndVitals();
              }}
              onOpenAgentRun={() => {
                setDrawer({ kind: 'activity', tab: 'history' });
                void ratCore.refreshHistory();
              }}
              onRunHandoff={() => void execution.handleRunHandoff()}
              onRunTrim={() => void execution.handleRunTrim()}
              onRefresh={() => {
                void ratCore.refreshStatusAndVitals();
                void ratCore.refreshHistory();
                void fetchServerHealth();
              }}
              onNewConversation={() =>
                setWorkspace((prev) => createConversation(prev, prev.activeProjectId))
              }
              onFoldToCompanion={() => setExpanded(false)}
            />

            <main className="rat-notebook-paper flex min-h-0 flex-1 flex-col overflow-hidden">
              <ConversationView
                projectName={activeProject?.name ?? 'Local Workspace'}
                messages={activeConversation?.messages ?? []}
                activeTask={ratCore.activeTask}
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
                hasGeminiKey={Boolean(serverHealth?.hasGeminiKey)}
                docCount={docCount}
              />
            </main>

            {sharedComposer('docked')}
          </div>
        </div>
      )}

      {/* Consolidated Activity Drawer (Health & Quotas · Run History · Evolve) */}
      <QuietSlideDrawer
        open={drawer.kind === 'activity'}
        title="Activity & Telemetry"
        subtitle="rat_core"
        icon={<Activity className="h-4 w-4 text-[var(--accent)]" />}
        testId="vitals-drawer"
        onClose={() => setDrawer({ kind: 'none' })}
      >
        <ErrorBoundary scopeLabel="Activity Drawer" compact onReset={() => setDrawer({ kind: 'none' })}>
          <ActivityDrawer
            activeTab={drawer.kind === 'activity' ? drawer.tab : 'health'}
            onSelectTab={(tab) => setDrawer({ kind: 'activity', tab })}
            core={ratCore}
            health={serverHealth}
            loadingHealth={loadingHealth}
            onRefreshAll={() => {
              void ratCore.refreshStatusAndVitals();
              void ratCore.refreshHistory();
              void fetchServerHealth();
            }}
            onSaveToNote={(title, content, tags) => {
              persistence.handleCreateNote(title, content, tags);
              notify('Saved to Notes tool.');
            }}
            onLoadPromptIntoComposer={(prompt) => {
              setExpanded(true);
              setDrawer({ kind: 'none' });
              execution.setComposerText(prompt);
              window.setTimeout(() => composerRef.current?.focus(), 60);
              notify('Loaded task prompt into composer.');
            }}
          />
        </ErrorBoundary>
      </QuietSlideDrawer>

      {/* Lazy-Loaded External Tool Panel Drawer */}
      <QuietSlideDrawer
        open={drawer.kind === 'tool'}
        title={activeToolDrawerMeta?.name ?? 'External Tool'}
        subtitle="external tool"
        icon={
          drawer.kind === 'tool' && drawer.toolId === 'documents' ? (
            <BookOpen className="h-4 w-4 text-[var(--accent)]" />
          ) : drawer.kind === 'tool' && drawer.toolId === 'notes' ? (
            <StickyNote className="h-4 w-4 text-[var(--accent)]" />
          ) : drawer.kind === 'tool' && drawer.toolId === 'translate' ? (
            <Languages className="h-4 w-4 text-[var(--accent)]" />
          ) : (
            <Puzzle className="h-4 w-4 text-[var(--accent)]" />
          )
        }
        testId="external-tool-drawer"
        onClose={() => setDrawer({ kind: 'none' })}
      >
        <ErrorBoundary
          scopeLabel={activeToolDrawerMeta?.name ?? 'External Tool'}
          compact
          onReset={() => setDrawer({ kind: 'none' })}
        >
          <Suspense
            fallback={
              <div className="flex flex-1 items-center justify-center gap-2 text-[12.5px] text-[var(--muted)]">
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>Loading external tool…</span>
              </div>
            }
          >
            {drawer.kind === 'tool' && drawer.toolId === 'documents' && (
              <DocumentsToolPanel
                initialQuery={drawer.initialQuery}
                host={toolHostBridge}
                onDocCountChange={setDocCount}
              />
            )}
            {drawer.kind === 'tool' && drawer.toolId === 'notes' && (
              <NotesToolPanel
                notes={notes}
                onCreateNote={persistence.handleCreateNote}
                onUpdateNote={persistence.handleUpdateNote}
                onDeleteNote={persistence.handleDeleteNote}
                host={toolHostBridge}
              />
            )}
            {drawer.kind === 'tool' && drawer.toolId === 'translate' && (
              <TranslateToolPanel initialText={drawer.initialQuery} host={toolHostBridge} />
            )}
          </Suspense>
        </ErrorBoundary>
      </QuietSlideDrawer>

      {/* Manage External Tool Modules Drawer */}
      <QuietSlideDrawer
        open={drawer.kind === 'manage-tools'}
        title="External Tools"
        subtitle="modular registry"
        icon={<Puzzle className="h-4 w-4 text-[var(--accent)]" />}
        testId="manage-tools-drawer"
        onClose={() => setDrawer({ kind: 'none' })}
      >
        <ErrorBoundary scopeLabel="Tool Registry" compact onReset={() => setDrawer({ kind: 'none' })}>
          <Suspense
            fallback={
              <div className="flex flex-1 items-center justify-center gap-2 text-[12.5px] text-[var(--muted)]">
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>Loading tool registry…</span>
              </div>
            }
          >
            <ToolModulesManager
              tools={DEFAULT_EXTERNAL_TOOLS}
              enabledIds={enabledToolIds}
              onToggleTool={persistence.handleToggleTool}
              onOpenTool={(toolId) => setDrawer({ kind: 'tool', toolId })}
            />
          </Suspense>
        </ErrorBoundary>
      </QuietSlideDrawer>

      {/* Execution Trace Inspector */}
      <ExecutionInspector
        open={drawer.kind === 'inspector'}
        onClose={() => setDrawer({ kind: 'none' })}
        message={inspectedMessage}
        status={ratCore.status}
        pinnedLane={ratCore.pinnedLane}
        rawPreview={ratCore.rawPreview}
        loadingRaw={ratCore.loadingRaw}
        onFetchRawLog={(taskId) => void ratCore.inspectRawLog(taskId)}
      />

      {/* Global Command Palette (⌘K) */}
      <CommandPalette
        open={paletteOpen}
        initialScope={paletteScope}
        onClose={() => setPaletteOpen(false)}
        onExecute={handleExecutePaletteItem}
        projects={workspace.projects}
        activeProjectId={workspace.activeProjectId}
        conversations={workspace.conversations}
        activeConversationId={workspace.activeConversationId}
        pinnedLane={ratCore.pinnedLane}
        status={ratCore.status}
        raceMode={raceMode}
        raceLanes={raceLanes}
        sheetOpen={expanded}
        theme={theme}
        docCount={docCount}
        noteCount={notes.length}
        enabledTools={enabledTools}
      />

      {/* Subtle completion toast */}
      {toastMessage && (
        <div
          role="status"
          aria-live="polite"
          data-testid="desk-toast"
          className="rat-paper-sheet rat-popover-in fixed bottom-5 right-5 z-50 rounded-lg px-3 py-1.5 text-[12px] text-[var(--ink)]"
        >
          {toastMessage}
        </div>
      )}

      {/* Tactile paper-tear reveal when expanding Companion Card -> Full-Height Workbench */}
      <PaperTearTransition active={paperTearing} onComplete={() => setPaperTearing(false)} />
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary scopeLabel="RAT Desk">
      <RatDeskApp />
    </ErrorBoundary>
  );
}
