import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { saveApiToken } from './engine/apiToken';
import {
  createProject,
  renameProject,
  setConversationArchived,
  switchProject,
} from './engine/workspaceStore';
import type { PaletteItem, PaletteScope } from './engine/commandPalette';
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
import { leafCount, treeRoute, type TreeData } from './engine/treeView';
import { useRatCore } from './hooks/useRatCore';
import { useRuns } from './hooks/useRuns';
import { useTurnExecution, type RightDrawerState } from './hooks/useTurnExecution';
import { useWorkspacePersistence } from './hooks/useWorkspacePersistence';
import { CommandPalette } from './components/CommandPalette';
import { ErrorBoundary } from './components/ErrorBoundary';
import { GraphCanvas } from './components/GraphCanvas';
import { GraphNodeInspector } from './components/GraphNodeInspector';
import { NeedsYouReplyForm } from './components/NeedsYouReplyForm';
import { PromptInput } from './components/PromptInput';
import { RunTextView } from './components/RunTextView';
import { SettingsView } from './components/SettingsView';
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

function RatApp() {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [focusNewProject, setFocusNewProject] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [offlineDetailsOpen, setOfflineDetailsOpen] = useState(false);
  const [tokenDraft, setTokenDraft] = useState('');
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteScope, setPaletteScope] = useState<PaletteScope>('all');
  const [stubMode, setStubMode] = useState(false);
  const [serverModel, setServerModel] = useState('gemini-2.5-flash');
  const [toast, setToast] = useState<ToastState | null>(null);
  const [unseenOutcome, setUnseenOutcome] = useState<UnseenRunOutcome>(null);

  const toastTimerRef = useRef<number | null>(null);
  const promptRef = useRef<HTMLTextAreaElement | null>(null);
  const prevRunStatusesRef = useRef<Map<string, string>>(new Map());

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
    void fetch('/api/health')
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

  // Support deep link #/trees/<id>
  useEffect(() => {
    const applyHash = () => {
      const id = treeRoute(window.location.hash);
      if (id) {
        setSettingsOpen(false);
        runs.selectRun(`tree:${id}`);
      }
    };
    applyHash();
    window.addEventListener('hashchange', applyHash);
    return () => window.removeEventListener('hashchange', applyHash);
  }, [runs.selectRun]);

  // Right panel is closed by default whenever switching runs
  useEffect(() => {
    setSelectedNodeId(null);
  }, [runs.selectedRunId]);

  // Global ⌘K shortcut + Escape to dismiss mobile drawer
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape' && mobileMenuOpen) {
        e.preventDefault();
        setMobileMenuOpen(false);
        return;
      }
      if (isPrimaryModifier(e, onApplePlatform()) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteScope('all');
        setPaletteOpen((prev) => !prev);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileMenuOpen]);

  const handleSaveApiToken = useCallback(
    (e: FormEvent) => {
      e.preventDefault();
      const saved = saveApiToken(tokenDraft);
      if (!saved) return;
      setTokenDraft('');
      runs.refreshTrees();
      void ratCore.refreshStatusAndVitals();
      void fetch('/api/health')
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
      const resp = await fetch('/api/stub-mode', {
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
      setFocusNewProject(false);
      setMobileMenuOpen(false);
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
      setFocusNewProject(false);
      notify('Run restored.');
    },
    [notify, runs, setWorkspace]
  );

  const handleNewRun = useCallback(() => {
    runs.selectRun(null);
    setSelectedNodeId(null);
    setSettingsOpen(false);
    setFocusNewProject(false);
    setMobileMenuOpen(false);
    window.setTimeout(() => promptRef.current?.focus(), 20);
  }, [runs]);

  const handleSelectRun = useCallback(
    (id: string) => {
      runs.selectRun(id);
      setSelectedNodeId(null);
      setSettingsOpen(false);
      setFocusNewProject(false);
      setMobileMenuOpen(false);
    },
    [runs]
  );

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
    setFocusNewProject(false);

    void turn.handleSendMessage({
      targetConversationId: target.conversationId,
      conversationMessages: target.createdNew ? [] : undefined,
    });
  }, [activeProject?.id, runs, setWorkspace, turn, workspace]);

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

  const isRunningThisChat = Boolean(
    selectedConversationId && turn.runningConversationId === selectedConversationId
  );
  const isAnyRunActive = turn.isBusy || turn.isStreaming || Boolean(turn.runningConversationId);

  const handlePaletteExecute = useCallback(
    (item: PaletteItem) => {
      switch (item.action.type) {
        case 'select-project':
          handleSelectProject(item.action.projectId);
          return;
        case 'create-project':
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
          setFocusNewProject(false);
          void turn.handleRunTrim(target.conversationId);
          return;
        }
        case 'manage-tools':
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
      handleToggleStubMode,
      ratCore,
      runs,
      setWorkspace,
      turn,
      workspace,
    ]
  );

  const sidebarProps = {
    projects: workspace.projects,
    activeProjectId: activeProject?.id ?? '',
    runs: runs.runs,
    selectedRunId: settingsOpen ? null : runs.selectedRunId,
    settingsOpen,
    onSelectProject: handleSelectProject,
    onNewRun: handleNewRun,
    onSelectRun: handleSelectRun,
    onOpenSettings: () => {
      setFocusNewProject(false);
      setSettingsOpen((prev) => !prev);
      setMobileMenuOpen(false);
    },
  };

  return (
    <div className="flex h-dvh w-full overflow-hidden bg-[var(--bg)] text-[var(--ink)]">
      {/* Desktop sidebar: fixed 240px */}
      <div className="hidden h-full md:block">
        <WorkspaceSidebar {...sidebarProps} />
      </div>

      {/* Mobile sidebar drawer (< 768px) */}
      {mobileMenuOpen && (
        <div
          id="mobile-runs-drawer"
          role="dialog"
          aria-modal="true"
          aria-label="Runs navigation"
          className="fixed inset-0 z-40 flex bg-black/30 md:hidden"
          onClick={(e) => {
            if (e.target === e.currentTarget) setMobileMenuOpen(false);
          }}
        >
          <div className="h-svh shadow-lg">
            <WorkspaceSidebar {...sidebarProps} />
          </div>
        </div>
      )}

      {/* Main area */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* Mobile header bar (< 768px) */}
        <div className="rat-safe-top flex min-h-11 shrink-0 items-center justify-between gap-2 border-b border-[var(--border)] py-1 md:hidden">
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
            {activeProject?.name || 'RAT'}
          </span>
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              data-testid="mobile-palette-btn"
              aria-label="Search runs, models, and commands"
              onClick={() => {
                setPaletteScope('all');
                setPaletteOpen(true);
              }}
              className="rounded-[6px] px-2.5 py-1 text-[13px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] cursor-pointer"
            >
              Search
            </button>
            <button
              type="button"
              data-testid="mobile-new-run-btn"
              onClick={handleNewRun}
              className="rounded-[6px] px-2.5 py-1 text-[13px] font-medium text-[var(--accent)] hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              New
            </button>
          </div>
        </div>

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
              onToggleStubMode={() => void handleToggleStubMode()}
              onExportWorkspace={persistence.exportWorkspace}
              onImportWorkspace={(file) => void persistence.importWorkspaceFromFile(file)}
            />
          </main>
        ) : !runs.selectedRun ? (
          /* Empty state / New run: centered input + one "View a sample run" link */
          <main
            data-testid="empty-run-view"
            className="flex min-h-0 flex-1 flex-col items-center justify-center px-4 py-8"
          >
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
          </main>
        ) : (
          /* Selected run view */
          <>
            {headerMeta && (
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
                </div>
              </header>
            )}

            {/* Open needs_you question banner shown in full above the graph with inline reply */}
            {openTreeQuestion && (
              <div
                role="status"
                data-testid="needs-you-banner"
                className="shrink-0 border-b border-[var(--warning)]/40 bg-[var(--bg-subtle)] px-5 py-3"
              >
                <div className="mx-auto max-w-[760px] space-y-1">
                  <div className="text-[12px] font-medium text-[var(--warning)]">Needs you</div>
                  <p className="whitespace-pre-wrap text-[14px] leading-[1.5] text-[var(--ink)]">
                    {openTreeQuestion.question}
                  </p>
                  <NeedsYouReplyForm
                    nodeId={openTreeQuestion.nodeId}
                    onSubmitAnswer={handleAnswerNeedsYou}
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
                    selectedNodeId={selectedNodeId}
                    onSelectNode={setSelectedNodeId}
                  />
                ) : runs.loadingTree && runs.selectedRun.kind === 'tree' ? (
                  <div className="flex h-full items-center justify-center text-[13px] text-[var(--muted)]">
                    Loading run…
                  </div>
                ) : (
                  <RunTextView
                    conversation={selectedConversation}
                    tree={runs.selectedTree}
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

              {/* Right panel: closed by default, opens when clicking a graph node, Esc closes */}
              {graphTree && selectedNode && (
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
                      openQuestion={selectedNodeQuestion?.question ?? null}
                      onAnswerQuestion={handleAnswerNeedsYou}
                      onClose={() => setSelectedNodeId(null)}
                    />
                  </div>
                </div>
              )}
            </main>

            {/* Bottom input: always present */}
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
          </>
        )}
      </div>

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

      {/* ⌘K Command Palette */}
      <CommandPalette
        open={paletteOpen}
        initialScope={paletteScope}
        onClose={() => setPaletteOpen(false)}
        onExecute={handlePaletteExecute}
        projects={workspace.projects}
        activeProjectId={activeProject?.id ?? ''}
        conversations={workspace.conversations}
        activeConversationId={selectedConversationId ?? ''}
        pinnedLane={ratCore.pinnedLane}
        status={ratCore.status}
        stubMode={stubMode}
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
