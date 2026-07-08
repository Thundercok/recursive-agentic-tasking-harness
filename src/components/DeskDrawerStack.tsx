import { lazy, Suspense, useState } from 'react';
import {
  Activity,
  BookOpen,
  Languages,
  Loader2,
  Puzzle,
  StickyNote,
  Terminal,
} from 'lucide-react';
import type { AgentPCoreAgentName } from '../engine/agentPCoreBridge';
import type { PaletteItem, PaletteScope } from '../engine/commandPalette';
import type { DeskPostureMode } from '../engine/deskPosture';
import type { ShortcutActionId } from '../engine/keyboardShortcuts';
import type {
  ConversationMessage,
  WorkspaceConversation,
  WorkspaceProject,
} from '../engine/workspaceStore';
import type { SmartNote } from '../types';
import type { UseAgentPCoreReturn } from '../hooks/useAgentPCore';
import type { RightDrawerState } from '../hooks/useTurnExecution';
import {
  DEFAULT_EXTERNAL_TOOLS,
  type ExternalToolId,
  type ExternalToolManifest,
  type ToolHostBridge,
} from '../tools/registry';
import { ActivityDrawer } from './ActivityDrawer';
import { CommandPalette } from './CommandPalette';
import type { ServerHealthInfo } from './DiagnosticsView';
import { ErrorBoundary } from './ErrorBoundary';
import { ExecutionInspector } from './ExecutionInspector';
import { KeyboardShortcutsModal } from './KeyboardShortcutsModal';
import { QuietSlideDrawer } from './QuietSlideDrawer';

// Lazy-loaded External Tool Panels (zero startup cost until opened)
const DocumentsToolPanel = lazy(() =>
  import('../tools/DocumentsToolPanel').then((m) => ({ default: m.DocumentsToolPanel }))
);
const NotesToolPanel = lazy(() =>
  import('../tools/NotesToolPanel').then((m) => ({ default: m.NotesToolPanel }))
);
const TranslateToolPanel = lazy(() =>
  import('../tools/TranslateToolPanel').then((m) => ({ default: m.TranslateToolPanel }))
);
const ToolModulesManager = lazy(() =>
  import('../tools/ToolModulesManager').then((m) => ({ default: m.ToolModulesManager }))
);

// Development-only Debug Terminal — statically dead-code-eliminated in production Vite builds
const DebugTerminalDrawer = import.meta.env.DEV
  ? lazy(() =>
      import('./DebugTerminalDrawer').then((m) => ({ default: m.DebugTerminalDrawer }))
    )
  : null;

interface DeskDrawerStackProps {
  drawer: RightDrawerState;
  setDrawer: (next: RightDrawerState) => void;
  agentPCore: UseAgentPCoreReturn;
  serverHealth: ServerHealthInfo | null;
  loadingHealth: boolean;
  onRefreshAll: () => void;
  notes: SmartNote[];
  onCreateNote: (title: string, content: string, tags?: string[]) => void;
  onUpdateNote: (id: string, title: string, content: string) => void;
  onDeleteNote: (id: string) => void;
  enabledToolIds: ExternalToolId[];
  enabledTools: ExternalToolManifest[];
  onToggleTool: (toolId: ExternalToolId) => void;
  toolHostBridge: ToolHostBridge;
  onDocCountChange: (count: number) => void;
  onLoadPromptIntoComposer: (prompt: string) => void;
  notify: (msg: string) => void;
  inspectedMessage: ConversationMessage | null;
  paletteOpen: boolean;
  paletteScope: PaletteScope;
  onClosePalette: () => void;
  onExecutePaletteItem: (item: PaletteItem) => void;
  shortcutsOpen: boolean;
  onCloseShortcuts: () => void;
  onTriggerShortcutAction: (actionId: ShortcutActionId) => void;
  projects: WorkspaceProject[];
  activeProjectId: string;
  conversations: WorkspaceConversation[];
  activeConversationId: string;
  raceMode: boolean;
  raceLanes: AgentPCoreAgentName[];
  postureMode: DeskPostureMode;
  theme: 'dark' | 'light';
  docCount: number;
  debugTerminalAvailable: boolean;
}

export function DeskDrawerStack({
  drawer,
  setDrawer,
  agentPCore,
  serverHealth,
  loadingHealth,
  onRefreshAll,
  notes,
  onCreateNote,
  onUpdateNote,
  onDeleteNote,
  enabledToolIds,
  enabledTools,
  onToggleTool,
  toolHostBridge,
  onDocCountChange,
  onLoadPromptIntoComposer,
  notify,
  inspectedMessage,
  paletteOpen,
  paletteScope,
  onClosePalette,
  onExecutePaletteItem,
  shortcutsOpen,
  onCloseShortcuts,
  onTriggerShortcutAction,
  projects,
  activeProjectId,
  conversations,
  activeConversationId,
  raceMode,
  raceLanes,
  postureMode,
  theme,
  docCount,
  debugTerminalAvailable,
}: DeskDrawerStackProps) {
  const [debugTerminalFullWidth, setDebugTerminalFullWidth] = useState(false);

  const activeToolDrawerMeta =
    drawer.kind === 'tool'
      ? DEFAULT_EXTERNAL_TOOLS.find((t) => t.id === drawer.toolId) ?? null
      : null;

  return (
    <>
      {/* Consolidated Activity Drawer (Health & Quotas · Run History · Evolve) */}
      <QuietSlideDrawer
        open={drawer.kind === 'activity'}
        title="Activity & Telemetry"
        subtitle="agent_p_core"
        icon={<Activity className="h-4 w-4 text-[var(--accent)]" />}
        testId="vitals-drawer"
        onClose={() => setDrawer({ kind: 'none' })}
      >
        <ErrorBoundary scopeLabel="Activity Drawer" compact onReset={() => setDrawer({ kind: 'none' })}>
          <ActivityDrawer
            activeTab={drawer.kind === 'activity' ? drawer.tab : 'health'}
            onSelectTab={(tab) => setDrawer({ kind: 'activity', tab })}
            core={agentPCore}
            health={serverHealth}
            loadingHealth={loadingHealth}
            onRefreshAll={onRefreshAll}
            onSaveToNote={(title, content, tags) => {
              onCreateNote(title, content, tags);
              notify('Saved to Notes tool.');
            }}
            onLoadPromptIntoComposer={onLoadPromptIntoComposer}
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
                onDocCountChange={onDocCountChange}
              />
            )}
            {drawer.kind === 'tool' && drawer.toolId === 'notes' && (
              <NotesToolPanel
                notes={notes}
                onCreateNote={onCreateNote}
                onUpdateNote={onUpdateNote}
                onDeleteNote={onDeleteNote}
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
              onToggleTool={onToggleTool}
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
        status={agentPCore.status}
        pinnedLane={agentPCore.pinnedLane}
        rawPreview={agentPCore.rawPreview}
        loadingRaw={agentPCore.loadingRaw}
        onFetchRawLog={(taskId) => void agentPCore.inspectRawLog(taskId)}
      />

      {/* Development-Only Debug Terminal Drawer (omitted in production builds) */}
      {import.meta.env.DEV && debugTerminalAvailable && DebugTerminalDrawer && (
        <QuietSlideDrawer
          open={drawer.kind === 'debug-terminal'}
          title="Debug Terminal"
          subtitle="dev only · interactive PTY"
          icon={<Terminal className="h-4 w-4 text-[var(--accent)]" />}
          testId="debug-terminal-drawer"
          maxWidthClassName={debugTerminalFullWidth ? 'max-w-none' : 'max-w-[980px]'}
          onClose={() => setDrawer({ kind: 'none' })}
        >
          <ErrorBoundary
            scopeLabel="Debug Terminal"
            compact
            onReset={() => setDrawer({ kind: 'none' })}
          >
            <Suspense
              fallback={
                <div className="flex flex-1 items-center justify-center gap-2 text-[12.5px] text-[var(--muted)]">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>Loading debug terminal…</span>
                </div>
              }
            >
              <DebugTerminalDrawer
                onNotify={notify}
                expandedWidth={debugTerminalFullWidth}
                onToggleExpandWidth={() => setDebugTerminalFullWidth((v) => !v)}
              />
            </Suspense>
          </ErrorBoundary>
        </QuietSlideDrawer>
      )}

      {/* Global Command Palette (⌘K) */}
      <CommandPalette
        open={paletteOpen}
        initialScope={paletteScope}
        onClose={onClosePalette}
        onExecute={onExecutePaletteItem}
        projects={projects}
        activeProjectId={activeProjectId}
        conversations={conversations}
        activeConversationId={activeConversationId}
        pinnedLane={agentPCore.pinnedLane}
        status={agentPCore.status}
        raceMode={raceMode}
        raceLanes={raceLanes}
        sheetOpen={postureMode !== 'companion'}
        postureMode={postureMode}
        theme={theme}
        docCount={docCount}
        noteCount={notes.length}
        enabledTools={enabledTools}
        debugTerminalEnabled={debugTerminalAvailable}
      />

      {/* Interactive Keyboard Shortcut Reference Modal (⌘/) */}
      <KeyboardShortcutsModal
        open={shortcutsOpen}
        onClose={onCloseShortcuts}
        onTriggerAction={onTriggerShortcutAction}
      />
    </>
  );
}
