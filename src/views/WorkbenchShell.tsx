import {
  ArrowUp,
  Layers,
  Moon,
  Paperclip,
  RotateCcw,
  Sun,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { parseUploadedFile } from '../engine/pdfParser';
import { brickRegistry } from '../state/brickRegistry';
import { useChatStore } from '../state/chatStore';
import { useWorkspaceStore } from '../state/useWorkspaceStore';
import { createHarnessViewSpec, runHarnessJob } from '../transport/harnessClient';
import {
  executeRatCommand,
  runLocalSearchOrAsk,
  runLocalTranslation,
} from '../transport/ratClient';
import { routeUserInput } from '../transport/router';
import type { ModuleActionEvent, ModuleHostContext, UiModuleDefinition } from '../types/moduleContract';
import type {
  DocumentReaderData,
  NoteOrTranslateData,
  ProposedAction,
  ViewSpec,
  WorkspaceDocument,
} from '../types/viewSpec';
import { AdaptiveHost } from './AdaptiveHost';
import { CliBlocksView } from './CliBlocksView';
import { CodeReviewView } from './CodeReviewView';
import { DocumentReaderView } from './DocumentReaderView';
import { latencyBenchModuleDefinition } from './ExternalModuleDemo';
import { HarnessActionCard } from './HarnessActionCard';
import { ModulesDrawer } from './ModulesDrawer';
import { NoteTranslateView } from './NoteTranslateView';
import { RunMonitorView } from './RunMonitorView';
import { SearchResultsView } from './SearchResultsView';

let registryBootstrapped = false;
function ensureBuiltinsRegistered() {
  if (registryBootstrapped) return;
  registryBootstrapped = true;
  brickRegistry.registerBuiltin('search_results', SearchResultsView);
  brickRegistry.registerBuiltin('document_reader', DocumentReaderView);
  brickRegistry.registerBuiltin('run_monitor', RunMonitorView);
  brickRegistry.registerBuiltin('code_review', CodeReviewView);
  brickRegistry.registerBuiltin('note_or_translate', NoteTranslateView);
  brickRegistry.registerBuiltin('action_card', HarnessActionCard);
  brickRegistry.registerBuiltin('cli_blocks', CliBlocksView);
  brickRegistry.registerModule(latencyBenchModuleDefinition);
}

const STARTER_PROMPTS = [
  { label: 'runs status', prompt: 'runs status' },
  { label: 'How does exit code 3 work?', prompt: 'How does exit code 3 work?' },
  { label: 'review src/transport/', prompt: 'review src/transport/' },
  { label: 'Audit two-repo architecture and propose migration plan', prompt: 'Audit the two-repo architecture between local RAT and external harness and propose a migration plan' },
];

export function WorkbenchShell() {
  ensureBuiltinsRegistered();

  const workspace = useWorkspaceStore();
  const chat = useChatStore();

  const [input, setInput] = useState('');
  const [forceMode, setForceMode] = useState<'auto' | 'local' | 'harness'>('auto');
  const [isDragOver, setIsDragOver] = useState(false);
  const [uploadNotice, setUploadNotice] = useState<string | null>(null);
  const [modulesVersion, setModulesVersion] = useState(0);

  const composerRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const chatEndRef = useRef<HTMLDivElement>(null);
  const harnessAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return brickRegistry.subscribe(() => setModulesVersion((v) => v + 1));
  }, []);

  const registeredModules = useMemo(
    () => brickRegistry.listModules(),
    [modulesVersion]
  );

  const hostContext: ModuleHostContext = useMemo(
    () => ({
      documents: workspace.documents,
      notes: workspace.notes,
      activeViewId: workspace.workbenchSpec?.id ?? null,
      tokens: {
        theme: workspace.theme,
        surfaceClass: 'bg-white dark:bg-[#11161F]',
        borderClass: 'border-slate-200 dark:border-[#222A38]',
        textPrimaryClass: 'text-slate-900 dark:text-[#E6EDF3]',
        textMutedClass: 'text-slate-600 dark:text-[#9BA7B8]',
        monoClass: 'font-mono tabular-nums',
      },
    }),
    [workspace.documents, workspace.notes, workspace.workbenchSpec?.id, workspace.theme]
  );

  const liveRoutePreview = useMemo(() => {
    if (!input.trim()) return null;
    return routeUserInput(input, {
      docCount: workspace.documents.length,
      modules: registeredModules.map((m) => ({ id: m.id, title: m.title, triggers: m.triggers })),
      forceTarget: forceMode === 'auto' ? undefined : forceMode,
    });
  }, [input, workspace.documents.length, registeredModules, forceMode]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [chat.messages.length]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        composerRef.current?.focus();
      } else if ((e.metaKey || e.ctrlKey) && e.key === '.') {
        e.preventDefault();
        workspace.setModulesDrawerOpen((v) => !v);
      } else if (e.key === 'Escape') {
        if (workspace.modulesDrawerOpen) {
          workspace.setModulesDrawerOpen(false);
        } else if (workspace.workbenchOpen && !workspace.workbenchPinned) {
          workspace.closeWorkbench();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [workspace]);

  const openDocumentInWorkbench = useCallback(
    (doc: WorkspaceDocument, pageNumber = 1, highlightTerms?: string[]) => {
      const spec: ViewSpec<DocumentReaderData> = {
        id: `view-doc-${doc.id}-p${pageNumber}-${Date.now()}`,
        schemaVersion: 1,
        kind: 'document_reader',
        title: doc.name,
        subtitle: `Page ${pageNumber} / ${doc.pages.length}`,
        mountSlot: 'workbench',
        data: {
          docId: doc.id,
          docName: doc.name,
          pageNumber,
          highlightTerms,
        },
        meta: {
          command: 'read-page',
          exitCode: 0,
          transport: 'local-engine',
        },
      };
      workspace.openInWorkbench(spec);
    },
    [workspace]
  );

  const runDirectCommand = useCallback(
    async (argv: string[], silentUserTurn = false) => {
      if (!silentUserTurn) {
        chat.appendUserMessage(`rat ${argv.join(' ')}`);
      }
      chat.setIsBusy(true);
      try {
        const result = await executeRatCommand(argv, {
          documents: workspace.documents,
          notes: workspace.notes,
          activeRun: workspace.activeRun,
          onUpdateRun: workspace.setActiveRun,
        });

        const route = routeUserInput(argv.join(' '), {
          docCount: workspace.documents.length,
          modules: registeredModules.map((m) => ({ id: m.id, title: m.title, triggers: m.triggers })),
          forceTarget: 'local',
        });

        chat.appendAssistantMessage({
          text: result.assistantReply,
          route,
          viewSpec: result.viewSpec,
        });

        if (result.viewSpec.mountSlot === 'workbench') {
          workspace.openInWorkbench(result.viewSpec);
        }
      } finally {
        chat.setIsBusy(false);
      }
    },
    [chat, workspace, registeredModules]
  );

  const dispatchHarnessEscalation = useCallback(
    async (promptText: string, routeOverride?: ReturnType<typeof routeUserInput>) => {
      harnessAbortRef.current?.abort();
      const controller = new AbortController();
      harnessAbortRef.current = controller;

      const route =
        routeOverride ??
        routeUserInput(`/harness ${promptText}`, {
          docCount: workspace.documents.length,
          modules: registeredModules.map((m) => ({ id: m.id, title: m.title, triggers: m.triggers })),
          forceTarget: 'harness',
        });

      const assistantId = chat.appendAssistantMessage({
        text: 'Escalated to the heavy-reasoning harness. Streaming stage progress below.',
        route,
      });

      chat.setIsBusy(true);
      try {
        await runHarnessJob(
          {
            prompt: promptText,
            context: {
              docCount: workspace.documents.length,
              docNames: workspace.documents.map((d) => d.name),
              activeRun: workspace.activeRun?.name ?? null,
            },
          },
          {
            onUpdate: (jobState) => {
              const cardSpec = createHarnessViewSpec(jobState);
              chat.updateAssistantMessage(assistantId, (prev) => ({
                ...prev,
                text:
                  jobState.stage === 'done'
                    ? `Harness completed in ${jobState.elapsedMs}ms with ${jobState.actions.length} concrete action(s).`
                    : jobState.stage === 'error'
                      ? `Harness error: ${jobState.error ?? 'Unknown failure'}`
                      : jobState.stage === 'cancelled'
                        ? 'Harness job cancelled.'
                        : 'Escalated to the heavy-reasoning harness...',
                harnessJob: jobState,
                viewSpec: cardSpec,
              }));
            },
          },
          controller.signal
        );
      } finally {
        chat.setIsBusy(false);
      }
    },
    [chat, workspace, registeredModules]
  );

  const handleSubmit = useCallback(
    async (rawText: string) => {
      const trimmed = rawText.trim();
      if (!trimmed || chat.isBusy) return;

      const decision = routeUserInput(trimmed, {
        docCount: workspace.documents.length,
        modules: registeredModules.map((m) => ({ id: m.id, title: m.title, triggers: m.triggers })),
        forceTarget: forceMode === 'auto' ? undefined : forceMode,
      });

      chat.appendUserMessage(trimmed);
      setInput('');
      setForceMode('auto');

      if (decision.target === 'escalate_harness') {
        await dispatchHarnessEscalation(decision.query, decision);
        return;
      }

      if (decision.target === 'external_module' && decision.moduleId) {
        const mod = brickRegistry.getModule(decision.moduleId);
        if (mod) {
          const spec = mod.buildSpec
            ? mod.buildSpec(decision.query, hostContext)
            : {
                id: `view-mod-${mod.id}-${Date.now()}`,
                schemaVersion: 1 as const,
                kind: 'external_module' as const,
                moduleId: mod.id,
                title: mod.title,
                mountSlot: mod.mountSlot,
                data: { moduleId: mod.id, query: decision.query },
                meta: { command: `module:${mod.id}`, exitCode: 0 as const, transport: 'module' as const },
              };
          chat.appendAssistantMessage({
            text: `Mounted registered module "${mod.title}" (${mod.id}).`,
            route: decision,
            viewSpec: spec,
          });
          if (mod.mountSlot === 'workbench') {
            workspace.openInWorkbench(spec);
          }
          return;
        }
      }

      if (decision.target === 'local_cli' && decision.command) {
        await runDirectCommand(decision.command, true);
        return;
      }

      if (decision.target === 'local_translate') {
        chat.setIsBusy(true);
        try {
          const res = await runLocalTranslation(decision.query, decision.direction ?? 'en-vi');
          chat.appendAssistantMessage({
            text: res.assistantReply,
            route: decision,
            viewSpec: res.viewSpec,
          });
          workspace.openInWorkbench(res.viewSpec);
        } finally {
          chat.setIsBusy(false);
        }
        return;
      }

      if (decision.target === 'local_note') {
        if (decision.query) {
          workspace.addNote({
            title: decision.query.slice(0, 64),
            body: decision.query,
            tags: ['chat'],
          });
        }
        const spec: ViewSpec<NoteOrTranslateData> = {
          id: `view-notes-${Date.now()}`,
          schemaVersion: 1,
          kind: 'note_or_translate',
          title: 'Workspace Notes',
          subtitle: `${workspace.notes.length + (decision.query ? 1 : 0)} note(s)`,
          mountSlot: 'workbench',
          data: {
            mode: 'notes',
            notes: workspace.notes,
          },
          meta: {
            command: 'notes',
            exitCode: 0,
            transport: 'local-engine',
          },
        };
        chat.appendAssistantMessage({
          text: decision.query
            ? `Saved note and opened local notes workbench.`
            : `Opened local workspace notes (${workspace.notes.length} saved).`,
          route: decision,
          viewSpec: spec,
        });
        workspace.openInWorkbench(spec);
        return;
      }

      // Fast local search or grounded page-cited Q&A
      chat.setIsBusy(true);
      try {
        const mode = decision.target === 'local_ask' ? 'ask' : 'search';
        const res = await runLocalSearchOrAsk(decision.query, mode, workspace.documents);
        chat.appendAssistantMessage({
          text: res.assistantReply,
          route: decision,
          viewSpec: res.viewSpec,
        });
      } finally {
        chat.setIsBusy(false);
      }
    },
    [chat, workspace, registeredModules, forceMode, dispatchHarnessEscalation, hostContext, runDirectCommand]
  );

  const handleProposedAction = useCallback(
    async (action: ProposedAction) => {
      if (action.kind === 'cancel') {
        chat.updateProposedActionStatus(action.id, 'dismissed', 'Dismissed by user.');
        return;
      }

      if (action.kind === 'save_note') {
        const payload = action.payload ?? {};
        const created = workspace.addNote({
          title: String(payload.title ?? action.label),
          body: String(payload.body ?? action.description ?? action.label),
          tags: Array.isArray(payload.tags) ? (payload.tags as string[]) : ['action'],
        });
        chat.updateProposedActionStatus(action.id, 'executed', `Saved note "${created.title}"`);
        return;
      }

      if (action.kind === 'run_command' && action.command) {
        chat.updateProposedActionStatus(action.id, 'executed', `Ran rat ${action.command.join(' ')}`);
        await runDirectCommand(action.command);
        return;
      }

      if (action.kind === 'open_view') {
        const payload = action.payload ?? {};
        if (typeof payload.escalatePrompt === 'string') {
          chat.updateProposedActionStatus(action.id, 'executed', 'Escalated to harness');
          await dispatchHarnessEscalation(payload.escalatePrompt);
          return;
        }
        chat.updateProposedActionStatus(action.id, 'executed', 'Opened view');
        return;
      }

      if (action.kind === 'apply_change') {
        const summary = String(action.payload?.changeSummary ?? action.description ?? action.label);
        workspace.addNote({
          title: `Applied: ${action.label}`,
          body: summary,
          tags: ['applied-change', 'harness'],
        });
        chat.updateProposedActionStatus(action.id, 'executed', 'Change checkpoint recorded in notes');
        return;
      }

      if (action.kind === 'retry') {
        chat.updateProposedActionStatus(action.id, 'executed', 'Retried');
        const lastUser = [...chat.messages].reverse().find((m) => m.role === 'user');
        if (lastUser) {
          await dispatchHarnessEscalation(lastUser.text);
        }
      }
    },
    [chat, workspace, runDirectCommand, dispatchHarnessEscalation]
  );

  const handleModuleAction = useCallback(
    async (event: ModuleActionEvent) => {
      switch (event.type) {
        case 'run_command':
          if (event.command) {
            await runDirectCommand(event.command);
          }
          break;
        case 'open_document':
          if (event.docId) {
            const doc = workspace.documents.find((d) => d.id === event.docId);
            if (doc) {
              openDocumentInWorkbench(doc, event.pageNumber ?? 1, event.highlightTerms);
            }
          }
          break;
        case 'save_note':
          if (event.note) {
            workspace.addNote(event.note);
          }
          break;
        case 'open_view':
          if (event.viewSpec) {
            workspace.openInWorkbench(event.viewSpec);
          }
          break;
        case 'send_chat':
          if (event.chatMessage) {
            await handleSubmit(event.chatMessage);
          }
          break;
        case 'escalate_harness':
          if (event.chatMessage) {
            const cleaned = event.chatMessage.replace(/^\/harness\s*/i, '').trim();
            chat.appendUserMessage(event.chatMessage);
            await dispatchHarnessEscalation(cleaned);
          }
          break;
        case 'execute_proposed_action':
          if (event.action) {
            await handleProposedAction(event.action);
          }
          break;
      }
    },
    [
      runDirectCommand,
      workspace,
      openDocumentInWorkbench,
      handleSubmit,
      chat,
      dispatchHarnessEscalation,
      handleProposedAction,
    ]
  );

  const handleFilesIngest = useCallback(
    async (files: FileList | File[]) => {
      const list = Array.from(files);
      if (list.length === 0) return;
      setUploadNotice(`Indexing ${list.length} file(s)...`);
      try {
        const added: WorkspaceDocument[] = [];
        for (const file of list) {
          const parsed = await parseUploadedFile(file);
          workspace.addDocument(parsed);
          added.push(parsed);
        }
        const names = added.map((d) => `${d.name} (${d.pages.length}p)`).join(', ');
        setUploadNotice(`Indexed ${names}`);
        chat.appendAssistantMessage({
          text: `Indexed ${added.length} local file(s): ${names}. Ask any question for page-cited answers.`,
        });
        if (added[0]) {
          openDocumentInWorkbench(added[0], 1);
        }
        setTimeout(() => setUploadNotice(null), 3500);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to parse file';
        setUploadNotice(`Upload error: ${msg}`);
        setTimeout(() => setUploadNotice(null), 4000);
      }
    },
    [workspace, chat, openDocumentInWorkbench]
  );

  const handleMountModule = useCallback(
    (mod: UiModuleDefinition<any>) => {
      const spec = mod.buildSpec
        ? mod.buildSpec('', hostContext)
        : {
            id: `view-mod-${mod.id}-${Date.now()}`,
            schemaVersion: 1 as const,
            kind: 'external_module' as const,
            moduleId: mod.id,
            title: mod.title,
            mountSlot: mod.mountSlot,
            data: { moduleId: mod.id },
            meta: { command: `module:${mod.id}`, exitCode: 0 as const, transport: 'module' as const },
          };
      workspace.openInWorkbench(spec);
    },
    [hostContext, workspace]
  );

  const isResting = chat.messages.length === 0 && !workspace.workbenchOpen;

  return (
    <div
      className="h-screen w-screen overflow-hidden flex flex-col bg-[#F8FAFC] dark:bg-[#0B0E14] text-slate-900 dark:text-[#E6EDF3]"
      onDragOver={(e) => {
        e.preventDefault();
        setIsDragOver(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setIsDragOver(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setIsDragOver(false);
        if (e.dataTransfer.files?.length) {
          void handleFilesIngest(e.dataTransfer.files);
        }
      }}
    >
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept=".pdf,.md,.markdown,.txt,.json"
        className="hidden"
        onChange={(e) => {
          if (e.target.files?.length) {
            void handleFilesIngest(e.target.files);
            e.target.value = '';
          }
        }}
      />

      {/* Minimal Single-Row Header: Brand — Quiet Context — Compact Drawer & Theme */}
      <header className="h-12 px-4 sm:px-6 border-b border-slate-200 dark:border-[#222A38] bg-white/90 dark:bg-[#0E1219]/95 flex items-center justify-between gap-4 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <span className="text-sm font-bold tracking-tight text-slate-900 dark:text-[#E6EDF3] whitespace-nowrap shrink-0">
            RAT
          </span>
          <span className="text-slate-300 dark:text-[#2E384A]" aria-hidden="true">/</span>
          <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-[#7F8C9F] truncate">
            {workspace.documents.length} docs · {workspace.notes.length} notes · {registeredModules.length} modules
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {chat.messages.length > 0 && (
            <button
              type="button"
              aria-label="Reset conversation"
              onClick={() => {
                chat.clearMessages();
                workspace.closeWorkbench();
              }}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs text-slate-600 dark:text-[#9BA7B8] hover:text-slate-900 dark:hover:text-[#E6EDF3] rounded hover:bg-slate-100 dark:hover:bg-[#171E2B] transition-colors whitespace-nowrap shrink-0"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Clear</span>
            </button>
          )}

          <button
            type="button"
            aria-label="Open workspace modules and documents"
            onClick={() => workspace.setModulesDrawerOpen(true)}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded border border-slate-200 dark:border-[#2A3446] text-slate-800 dark:text-[#E6EDF3] hover:bg-slate-100 dark:hover:bg-[#171E2B] transition-colors whitespace-nowrap shrink-0"
          >
            <Layers className="h-3.5 w-3.5" />
            <span>Workspace</span>
            <kbd className="hidden md:inline text-[10px] font-mono text-slate-400 dark:text-[#68768A] ml-1">
              ⌘.
            </kbd>
          </button>

          <button
            type="button"
            aria-label={workspace.theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            onClick={workspace.toggleTheme}
            className="p-1.5 rounded border border-slate-200 dark:border-[#2A3446] text-slate-600 dark:text-[#9BA7B8] hover:text-slate-900 dark:hover:text-[#E6EDF3] hover:bg-slate-100 dark:hover:bg-[#171E2B] transition-colors shrink-0"
          >
            {workspace.theme === 'dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
          </button>
        </div>
      </header>

      {/* Main Content Area: Centered Chat Stream OR Balanced Chat + Workbench Split */}
      <div className="flex-1 min-h-0 flex relative">
        {/* Chat Column */}
        <main
          className={`flex-1 min-w-0 flex flex-col ${
            workspace.workbenchOpen ? 'lg:w-[54%] lg:flex-none' : 'w-full'
          }`}
        >
          <div className="flex-1 overflow-y-auto px-4 sm:px-6">
            {isResting ? (
              <div className="h-full max-w-2xl mx-auto flex flex-col justify-center py-10 space-y-6">
                <div className="space-y-2">
                  <h1
                    className="text-2xl sm:text-3xl font-semibold tracking-tight text-slate-900 dark:text-[#E6EDF3]"
                    style={{ textWrap: 'balance' }}
                  >
                    Local deterministic desk. Heavy thinking on demand.
                  </h1>
                  <p className="text-sm text-slate-600 dark:text-[#8E9BAF] leading-relaxed max-w-xl">
                    Chat directly to search indexed documents with page citations, monitor Apple Silicon MLX runs, audit code, mount external modules, or escalate multi-step reasoning into concrete actions.
                  </p>
                </div>

                <div className="grid sm:grid-cols-2 gap-2 pt-1">
                  {STARTER_PROMPTS.map((item) => (
                    <button
                      key={item.label}
                      type="button"
                      onClick={() => void handleSubmit(item.prompt)}
                      className="text-left px-3.5 py-2.5 rounded-md border border-slate-200 dark:border-[#222A38] bg-white dark:bg-[#11161F] hover:border-slate-300 dark:hover:border-[#344156] hover:bg-slate-50 dark:hover:bg-[#151C28] transition-colors group"
                    >
                      <div className="text-xs font-mono text-slate-800 dark:text-[#E6EDF3] group-hover:text-blue-600 dark:group-hover:text-blue-400 truncate">
                        {item.label}
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <div className="max-w-3xl mx-auto py-6 space-y-6">
                {chat.messages.map((msg) => (
                  <article key={msg.id} className="space-y-2.5 rat-enter">
                    {msg.role === 'user' ? (
                      <div className="flex justify-end">
                        <div className="max-w-[85%] rounded-lg px-3.5 py-2.5 bg-slate-900 text-white dark:bg-[#1C2433] dark:text-[#E6EDF3] border border-transparent dark:border-[#2C3648] text-sm leading-relaxed">
                          {msg.text}
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-2.5">
                        <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono tabular-nums text-slate-500 dark:text-[#7F8C9F]">
                          <span className="font-semibold text-slate-800 dark:text-[#C9D3DF]">RAT</span>
                          {msg.route && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span
                                className={
                                  msg.route.target === 'escalate_harness'
                                    ? 'text-blue-600 dark:text-blue-400'
                                    : ''
                                }
                              >
                                {msg.route.label}
                              </span>
                            </>
                          )}
                          <span aria-hidden="true">·</span>
                          <span>{msg.timestamp}</span>
                        </div>

                        <p className="text-sm leading-relaxed text-slate-800 dark:text-[#D4DDE8]">
                          {msg.text}
                        </p>

                        {msg.viewSpec && (
                          <AdaptiveHost
                            spec={msg.viewSpec}
                            slot="inline"
                            host={hostContext}
                            onOpenInWorkbench={workspace.openInWorkbench}
                            emitAction={handleModuleAction}
                          />
                        )}
                      </div>
                    )}
                  </article>
                ))}
                <div ref={chatEndRef} />
              </div>
            )}
          </div>

          {/* Single Unified Chat-First Composer */}
          <div className="shrink-0 px-4 sm:px-6 pb-4 pt-2 border-t border-slate-200/80 dark:border-[#1B2230] bg-[#F8FAFC] dark:bg-[#0B0E14]">
            <div className="max-w-3xl mx-auto space-y-2">
              {uploadNotice && (
                <div className="flex items-center justify-between text-xs font-mono text-blue-700 dark:text-blue-400 px-1">
                  <span>{uploadNotice}</span>
                  <button
                    type="button"
                    aria-label="Dismiss upload notice"
                    onClick={() => setUploadNotice(null)}
                    className="p-0.5 hover:opacity-75"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleSubmit(input);
                }}
                className={`rounded-lg border transition-colors bg-white dark:bg-[#11161F] ${
                  isDragOver
                    ? 'border-blue-500 ring-2 ring-blue-500/20'
                    : 'border-slate-300 dark:border-[#283244] focus-within:border-blue-500 dark:focus-within:border-blue-500'
                }`}
              >
                <textarea
                  ref={composerRef}
                  rows={2}
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      void handleSubmit(input);
                    }
                  }}
                  placeholder="Ask RAT, run a command (runs, review, status, translate:, benchmark), or drop PDF/MD files..."
                  aria-label="Chat prompt input"
                  className="w-full px-3.5 pt-3 pb-1.5 text-sm bg-transparent text-slate-900 dark:text-[#E6EDF3] placeholder:text-slate-400 dark:placeholder:text-[#5E6B7E] focus:outline-none resize-none"
                />

                <div className="flex flex-wrap items-center justify-between gap-2 px-3 pb-2.5 pt-1">
                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <button
                      type="button"
                      aria-label="Attach PDF, Markdown, or text file"
                      onClick={() => fileInputRef.current?.click()}
                      className="inline-flex items-center gap-1 px-2 py-1 text-xs text-slate-600 dark:text-[#9BA7B8] hover:text-slate-900 dark:hover:text-[#E6EDF3] rounded hover:bg-slate-100 dark:hover:bg-[#1A2230] transition-colors whitespace-nowrap shrink-0"
                    >
                      <Paperclip className="h-3.5 w-3.5" />
                      <span>Drop / attach</span>
                    </button>

                    {/* Route override control: Auto / Local / Harness */}
                    <div
                      role="group"
                      aria-label="Execution route override"
                      className="inline-flex items-center rounded border border-slate-200 dark:border-[#242D3E] p-0.5 text-[11px] font-mono"
                    >
                      {(['auto', 'local', 'harness'] as const).map((m) => (
                        <button
                          key={m}
                          type="button"
                          onClick={() => setForceMode(m)}
                          className={`px-2 py-0.5 rounded-xs transition-colors whitespace-nowrap shrink-0 ${
                            forceMode === m
                              ? 'bg-slate-900 text-white dark:bg-[#E6EDF3] dark:text-[#0B0E14] font-medium'
                              : 'text-slate-500 dark:text-[#8492A6] hover:text-slate-900 dark:hover:text-[#E6EDF3]'
                          }`}
                        >
                          {m}
                        </button>
                      ))}
                    </div>

                    {liveRoutePreview && (
                      <span className="hidden sm:inline text-[11px] font-mono text-slate-500 dark:text-[#7F8C9F] truncate">
                        → {liveRoutePreview.label}
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <span className="hidden md:inline text-[11px] font-mono text-slate-400 dark:text-[#5E6B7E]">
                      ⌘K focus · Esc collapse
                    </span>
                    <button
                      type="submit"
                      disabled={!input.trim() || chat.isBusy}
                      aria-label="Send prompt"
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md bg-blue-600 text-white hover:bg-blue-500 disabled:opacity-40 transition-colors whitespace-nowrap shrink-0"
                    >
                      <span>{chat.isBusy ? 'Running' : 'Send'}</span>
                      <ArrowUp className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </form>
            </div>
          </div>
        </main>

        {/* Focused Adaptive Workbench Pane (mounted dynamically when needed) */}
        {workspace.workbenchOpen && workspace.workbenchSpec && (
          <aside
            aria-label="Adaptive workbench pane"
            className="fixed inset-0 z-30 lg:static lg:z-auto lg:w-[46%] lg:flex-none h-full"
          >
            <AdaptiveHost
              spec={workspace.workbenchSpec}
              slot="workbench"
              host={hostContext}
              pinned={workspace.workbenchPinned}
              onTogglePin={workspace.toggleWorkbenchPin}
              onClose={workspace.closeWorkbench}
              emitAction={handleModuleAction}
            />
          </aside>
        )}

        {/* Drag-and-drop overlay */}
        {isDragOver && (
          <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60">
            <div className="px-6 py-4 rounded-lg border border-blue-500 bg-[#11161F] text-sm font-medium text-[#E6EDF3]">
              Drop PDF, Markdown, or TXT files to index locally in RAT
            </div>
          </div>
        )}
      </div>

      <ModulesDrawer
        open={workspace.modulesDrawerOpen}
        onClose={() => workspace.setModulesDrawerOpen(false)}
        documents={workspace.documents}
        onUploadClick={() => fileInputRef.current?.click()}
        onOpenDocument={(doc) => openDocumentInWorkbench(doc, 1)}
        onRemoveDocument={workspace.removeDocument}
        modules={registeredModules}
        onMountModule={handleMountModule}
        onRunCommand={(argv) => void runDirectCommand(argv)}
        bridgeHealth={workspace.bridgeHealth}
      />
    </div>
  );
}
