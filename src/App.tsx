import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  createConversation,
  createProject,
  switchProject,
  type WorkspaceConversation,
} from './engine/workspaceStore';
import type { PaletteItem, PaletteScope } from './engine/commandPalette';
import { isPrimaryModifier, onApplePlatform } from './engine/keyboardShortcuts';
import {
  conversationHasMultiStepGraph,
  formatStepsSummary,
  formatStatusWord,
  formatTreeDataSpend,
  resolveTreeRunStatus,
  shouldRenderTreeAsGraph,
} from './engine/runsModel';
import { leafCount, treeRoute, type TreeData } from './engine/treeView';
import { useRatCore } from './hooks/useRatCore';
import { useRuns } from './hooks/useRuns';
import { useTurnExecution, type RightDrawerState } from './hooks/useTurnExecution';
import { useWorkspacePersistence } from './hooks/useWorkspacePersistence';
import { DEFAULT_EXTERNAL_TOOLS, getEnabledToolManifests } from './tools/registry';
import { CommandPalette } from './components/CommandPalette';
import { ErrorBoundary } from './components/ErrorBoundary';
import { GraphCanvas } from './components/GraphCanvas';
import { GraphNodeInspector } from './components/GraphNodeInspector';
import { PromptInput } from './components/PromptInput';
import { RunTextView } from './components/RunTextView';
import { SettingsView } from './components/SettingsView';
import { WorkspaceSidebar } from './components/WorkspaceSidebar';

function conversationToMultiStepTree(conv: WorkspaceConversation): TreeData | null {
  const msg = [...conv.messages]
    .reverse()
    .find((m) => Array.isArray(m.coreRun?.candidates) && m.coreRun.candidates.length >= 2);
  const candidates = msg?.coreRun?.candidates;
  if (!candidates || candidates.length < 2) return null;

  const nodes = candidates.map((c, idx) => {
    const failed = c.exit_code !== 0 || c.verdict === 'rejected';
    return {
      id: `step-${idx + 1}`,
      goal: c.version ? `${c.agent} (${c.version})` : c.agent,
      status: failed ? 'failed' : 'done',
      lane: c.agent,
      model: c.version || undefined,
      seconds: c.seconds,
      tokens: c.tokens ?? undefined,
      result: c.response || '',
      error_lines: failed && c.unsupported_claims.length > 0 ? c.unsupported_claims : undefined,
      check: c.verdict === 'verified' ? 'verified' : undefined,
    };
  });

  const anyFailed = nodes.some((n) => n.status === 'failed');
  const anyVerified = candidates.some((c) => c.verdict === 'verified');
  const status = anyFailed ? 'failed' : anyVerified ? 'done' : 'unverified';
  const totalTokens = candidates.reduce((sum, c) => sum + (c.tokens || 0), 0);

  return {
    id: conv.id,
    goal: conv.title || 'Multi-step run',
    status,
    root: {
      id: 'root',
      goal: conv.title || 'Multi-step run',
      status: anyFailed ? 'failed' : 'done',
      result: msg?.coreRun?.winner?.response || '',
    },
    nodes,
    budget: {
      max_usd: 0,
      max_tokens: 0,
      spent_usd: 0,
      spent_tokens: totalTokens,
      calls: candidates.length,
    },
  };
}

function headerStatusColor(status: string): string {
  if (status === 'needs_you') return 'text-[var(--warning)]';
  if (status === 'failed') return 'text-[var(--danger)]';
  return 'text-[var(--muted)]';
}

function RatApp() {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [offlineDetailsOpen, setOfflineDetailsOpen] = useState(false);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteScope, setPaletteScope] = useState<PaletteScope>('all');
  const [stubMode, setStubMode] = useState(false);
  const [serverModel, setServerModel] = useState('gemini-2.5-flash');
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const toastTimerRef = useRef<number | null>(null);
  const promptRef = useRef<HTMLTextAreaElement | null>(null);

  const notify = useCallback((msg: string) => {
    setToastMessage(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToastMessage(null), 2600);
  }, []);

  const persistence = useWorkspacePersistence(notify);
  const { workspace, setWorkspace, notes, enabledToolIds, syncState } = persistence;
  const ratCore = useRatCore(true);

  const activeProject = useMemo(
    () => workspace.projects.find((p) => p.id === workspace.activeProjectId) ?? workspace.projects[0],
    [workspace.activeProjectId, workspace.projects]
  );

  const activeConversation = useMemo(
    () =>
      workspace.conversations.find((c) => c.id === workspace.activeConversationId) ??
      workspace.conversations.find((c) => c.projectId === activeProject?.id && !c.archived) ??
      workspace.conversations[0],
    [activeProject?.id, workspace.activeConversationId, workspace.conversations]
  );

  const noopSetDrawer = useCallback((_next: RightDrawerState | ((p: RightDrawerState) => RightDrawerState)) => {}, []);
  const noopSetExpanded = useCallback((_next: boolean | ((v: boolean) => boolean)) => {}, []);

  const turn = useTurnExecution({
    workspace,
    setWorkspace,
    activeProject,
    activeConversation,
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

  const runs = useRuns({
    conversations: workspace.conversations,
    activeProjectId: activeProject?.id ?? '',
    activeConversationId: activeConversation?.id ?? '',
    hasActiveTask: ratCore.runningTask || turn.isBusy || turn.isStreaming,
  });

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

  // Global ⌘K shortcut
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (isPrimaryModifier(e, onApplePlatform()) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteScope('all');
        setPaletteOpen((prev) => !prev);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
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
      setSettingsOpen(false);
      setMobileMenuOpen(false);
    },
    [setWorkspace]
  );

  const handleNewRun = useCallback(() => {
    const projectId = activeProject?.id;
    if (projectId) {
      setWorkspace((prev) => createConversation(prev, projectId));
    }
    runs.selectRun(null);
    setSelectedNodeId(null);
    setSettingsOpen(false);
    setMobileMenuOpen(false);
    window.setTimeout(() => promptRef.current?.focus(), 20);
  }, [activeProject?.id, runs, setWorkspace]);

  const handleSelectRun = useCallback(
    (id: string) => {
      const target = runs.runs.find((r) => r.id === id);
      if (target?.kind === 'chat' && target.conversationId) {
        setWorkspace((prev) => ({ ...prev, activeConversationId: target.conversationId! }));
      }
      runs.selectRun(id);
      setSelectedNodeId(null);
      setSettingsOpen(false);
      setMobileMenuOpen(false);
    },
    [runs, setWorkspace]
  );

  const handleSubmitPrompt = useCallback(() => {
    const trimmed = turn.composerText.trim();
    if (!trimmed || turn.isBusy) return;

    // If viewing a sample or read-only tree, start a fresh conversation run so the reply appears cleanly
    if (runs.selectedRun && runs.selectedRun.kind !== 'chat' && activeProject?.id) {
      const nextSnap = createConversation(workspace, activeProject.id);
      setWorkspace(nextSnap);
      runs.selectRun(`chat:${nextSnap.activeConversationId}`);
    } else if (!runs.selectedRun && activeConversation?.id) {
      runs.selectRun(`chat:${activeConversation.id}`);
    }

    setSettingsOpen(false);
    void turn.handleSendMessage(trimmed);
  }, [activeConversation?.id, activeProject?.id, runs, setWorkspace, turn, workspace]);

  const selectedConversation = useMemo(() => {
    if (!runs.selectedRun || runs.selectedRun.kind !== 'chat' || !runs.selectedRun.conversationId) {
      return null;
    }
    return (
      workspace.conversations.find((c) => c.id === runs.selectedRun?.conversationId) ?? null
    );
  }, [runs.selectedRun, workspace.conversations]);

  // Determine active multi-step graph (2+ steps ONLY)
  const graphTree: TreeData | null = useMemo(() => {
    if (runs.selectedTree && shouldRenderTreeAsGraph(runs.selectedTree)) {
      return runs.selectedTree;
    }
    if (selectedConversation && conversationHasMultiStepGraph(selectedConversation)) {
      return conversationToMultiStepTree(selectedConversation);
    }
    return null;
  }, [runs.selectedTree, selectedConversation]);

  const selectedNode = useMemo(() => {
    if (!graphTree || !selectedNodeId) return null;
    if (graphTree.root.id === selectedNodeId) return graphTree.root;
    return graphTree.nodes.find((n) => n.id === selectedNodeId) ?? null;
  }, [graphTree, selectedNodeId]);

  // Single canonical header metadata derived from the selected run / loaded tree
  const headerMeta = useMemo(() => {
    if (!runs.selectedRun) return null;
    const status = runs.selectedTree
      ? resolveTreeRunStatus(runs.selectedTree)
      : runs.selectedRun.status;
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
    };
  }, [runs.selectedRun, runs.selectedTree]);

  const enabledTools = useMemo(
    () => getEnabledToolManifests(DEFAULT_EXTERNAL_TOOLS, enabledToolIds),
    [enabledToolIds]
  );

  const handlePaletteExecute = useCallback(
    (item: PaletteItem) => {
      switch (item.action.type) {
        case 'select-project':
          handleSelectProject(item.action.projectId);
          break;
        case 'create-project':
          setWorkspace((prev) => createProject(prev, `Project ${prev.projects.length + 1}`));
          break;
        case 'select-thread':
          handleSelectRun(`chat:${item.action.conversationId}`);
          break;
        case 'create-thread':
          handleNewRun();
          break;
        case 'select-lane':
          ratCore.setPinnedLane(item.action.lane);
          break;
        case 'toggle-stub-mode':
          void handleToggleStubMode();
          break;
        case 'run-handoff':
          void turn.handleRunHandoff();
          break;
        case 'run-trim':
          void turn.handleRunTrim();
          break;
        case 'manage-tools':
          setSettingsOpen(true);
          break;
        default:
          break;
      }
    },
    [handleNewRun, handleSelectProject, handleSelectRun, handleToggleStubMode, ratCore, setWorkspace, turn]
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
          className="fixed inset-0 z-40 flex bg-black/30 md:hidden"
          onClick={(e) => {
            if (e.target === e.currentTarget) setMobileMenuOpen(false);
          }}
        >
          <div className="h-full shadow-lg">
            <WorkspaceSidebar {...sidebarProps} />
          </div>
        </div>
      )}

      {/* Main area */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* Mobile header bar (< 768px) */}
        <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-[var(--border)] px-3 md:hidden">
          <button
            type="button"
            data-testid="mobile-runs-btn"
            onClick={() => setMobileMenuOpen(true)}
            className="h-7 rounded-[6px] px-2 text-[13px] font-medium text-[var(--ink)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            Runs
          </button>
          <span className="text-[13px] font-medium text-[var(--muted)]">RAT</span>
        </div>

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
              onBack={() => setSettingsOpen(false)}
              stubMode={stubMode}
              onToggleStubMode={() => void handleToggleStubMode()}
              onExportWorkspace={persistence.exportWorkspace}
              onImportWorkspace={(file) => void persistence.importWorkspaceFromFile(file)}
              tools={DEFAULT_EXTERNAL_TOOLS}
              enabledToolIds={enabledToolIds}
              onToggleTool={persistence.handleToggleTool}
              onOpenTool={() => setSettingsOpen(false)}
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
                isBusy={turn.isBusy}
                isStreaming={turn.isStreaming}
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
                className="flex h-12 shrink-0 items-center justify-between gap-4 border-b border-[var(--border)] px-5"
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
                </div>
              </header>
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
                    onUndoDiff={(messageId, diff) => {
                      void turn.handleApplyUndoPatch(messageId, diff);
                    }}
                  />
                )}
              </div>

              {/* Right panel: closed by default, opens when clicking a graph node, Esc closes */}
              {graphTree && selectedNode && (
                <>
                  <div className="hidden h-full w-[340px] shrink-0 lg:block">
                    <GraphNodeInspector
                      node={selectedNode}
                      tree={graphTree}
                      onClose={() => setSelectedNodeId(null)}
                    />
                  </div>
                  <div
                    className="fixed inset-0 z-40 flex justify-end bg-black/30 lg:hidden"
                    onClick={(e) => {
                      if (e.target === e.currentTarget) setSelectedNodeId(null);
                    }}
                  >
                    <div className="h-full max-w-[90vw] shadow-lg">
                      <GraphNodeInspector
                        node={selectedNode}
                        tree={graphTree}
                        onClose={() => setSelectedNodeId(null)}
                      />
                    </div>
                  </div>
                </>
              )}
            </main>

            {/* Bottom input: always present */}
            <footer className="shrink-0 border-t border-[var(--border)] bg-[var(--bg)] px-4 py-3">
              <PromptInput
                textareaRef={promptRef}
                value={turn.composerText}
                onChange={turn.setComposerText}
                onSubmit={handleSubmitPrompt}
                onStop={turn.handleStopStreaming}
                isBusy={turn.isBusy}
                isStreaming={turn.isStreaming}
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

      {/* Transient toast message */}
      {toastMessage && (
        <div
          role="status"
          className="fixed bottom-4 right-4 z-50 rounded-[8px] border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2 text-[13px] text-[var(--ink)] shadow-md"
        >
          {toastMessage}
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
        activeConversationId={activeConversation?.id ?? ''}
        pinnedLane={ratCore.pinnedLane}
        status={ratCore.status}
        raceMode={false}
        raceLanes={['agy-claude', 'ollama']}
        sheetOpen={false}
        postureMode="workbench"
        theme="light"
        docCount={0}
        noteCount={notes.length}
        enabledTools={enabledTools}
        debugTerminalEnabled={false}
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
