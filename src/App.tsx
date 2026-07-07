import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  BookOpen,
  Folder,
  Search,
  Swords,
} from 'lucide-react';
import type {
  CitationSource,
  PageReaderState,
  SmartNote,
  TranslationRecord,
  WorkspaceDocument,
} from './types';
import { hybridSearchPages, verifyAnswerAgainstEvidence } from './engine/hybridSearch';
import { routeInput } from './engine/goalRouter';
import { harnessExtension, type HarnessExtensionPayload } from './engine/harnessExtension';
import './engine/libraryExtension';
import { executeSlashCommandWithBridge } from './engine/slashCommands';
import { formatTranslationSourceLabel, requestTranslation } from './engine/translateBridge';
import { formatQaSourceLabel, requestDocumentAnswer } from './engine/qaBridge';
import { parseUploadedFile } from './engine/pdfParser';
import {
  createConversation,
  createProject,
  deleteConversation,
  deriveConversationTitle,
  loadWorkspaceSnapshot,
  makeId,
  renameConversation,
  saveWorkspaceSnapshot,
  setConversationArchived,
  switchProject,
  type ConversationMessage,
  type ExecutionTrace,
  type KnowledgeSubTab,
  type MessageAttachment,
  type QuietDrawerKind,
  type WorkspaceSnapshot,
} from './engine/workspaceStore';
import {
  requestUndoPatch,
  type AgentSubView,
  type RatCoreAgentName,
} from './engine/ratCoreBridge';
import type { PaletteItem, PaletteScope } from './engine/commandPalette';
import { useRatCore } from './hooks/useRatCore';
import { WorkspaceSidebar } from './components/WorkspaceSidebar';
import { ConversationView } from './components/ConversationView';
import { MessageComposer } from './components/MessageComposer';
import { ExecutionInspector } from './components/ExecutionInspector';
import { AgentWorkbench } from './components/AgentWorkbench';
import { KnowledgeView } from './components/KnowledgeView';
import { DiagnosticsView, type ServerHealthInfo } from './components/DiagnosticsView';
import { computeWorkspaceContextHealth } from './engine/contextHealth';
import { QuietStatusBar } from './components/QuietStatusBar';
import { PageReaderPane } from './components/PageReaderPane';
import { CommandPalette } from './components/CommandPalette';
import { QuietSlideDrawer } from './components/QuietSlideDrawer';
import { BotanicalDeskBackdrop } from './components/BotanicalDeskBackdrop';
import { resolveShowWallpaper } from './engine/shellEnv';

const CHUOT_POKE_LINES = [
  'ears perked! press ⌘K to jump anywhere.',
  'toggle race in the dock to verify 2–4 agents on worktrees.',
  'local-first and listening quietly.',
  'try /rat status, /handoff, or drop a file.',
];

const STORAGE_DOCS_KEY = 'rat_desk_custom_docs_v1';
const STORAGE_NOTES_KEY = 'rat_desk_notes_v1';
const STORAGE_THEME_KEY = 'rat_theme_v3';

const ALLOWED_IMAGE_MIME = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

function loadStoredJson<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(new Error(`Could not read ${file.name}`));
    reader.readAsDataURL(file);
  });
}

function computeRouteHint(input: string, raceMode: boolean, raceLaneCount: number): string | null {
  const trimmed = input.trim();
  if (!trimmed) return raceMode ? `rat_core · parallel race (${raceLaneCount} lanes)` : null;
  if (/^\/handoff\b/i.test(trimmed)) return 'rat_core · handoff';
  if (/^\/vitals\b/i.test(trimmed)) return 'drawer · vitals';
  if (/^\/evolve\b/i.test(trimmed)) return 'drawer · evolve';
  if (/^\/history\b/i.test(trimmed)) return 'drawer · history';
  if (/^\/race\b/i.test(trimmed) || raceMode) {
    return `rat_core · parallel race (${raceLaneCount} lanes)`;
  }
  const route = routeInput(trimmed);
  if (route.kind === 'tools') return 'local CLI bridge';
  if (route.kind === 'extension') return 'agent harness · case_brief';
  if (route.kind === 'translate') return `translate · ${route.direction ?? 'en-vi'}`;
  if (route.kind === 'notes') return 'knowledge · save note';
  if (route.kind === 'search') return 'local hybrid search';
  return null;
}

export default function App() {
  // Theme (Warm Linen Paper default, Lantern Evening dark toggle)
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    try {
      return window.localStorage.getItem(STORAGE_THEME_KEY) === 'dark' ? 'dark' : 'light';
    } catch {
      return 'light';
    }
  });

  // Layout overlays (opens folded as the calm centered Chuột companion; unfolds into single-flow sheet + quiet drawers)
  const [sheetOpen, setSheetOpen] = useState(false);
  const showWallpaper = useMemo(() => resolveShowWallpaper(), []);
  const [activeDrawer, setActiveDrawer] = useState<QuietDrawerKind>('none');
  const [vitalsDrawerTab, setVitalsDrawerTab] = useState<'vitals' | 'agent'>('vitals');
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteScope, setPaletteScope] = useState<PaletteScope>('all');
  const [knowledgeTab, setKnowledgeTab] = useState<KnowledgeSubTab>('documents');

  // Inline parallel --race state right from the composer dock
  const [raceMode, setRaceMode] = useState(false);
  const [raceLanes, setRaceLanes] = useState<RatCoreAgentName[]>(['agy-claude', 'ollama']);

  // Companion quiet whisper line
  const [pokeIndex, setPokeIndex] = useState(0);
  const [companionNote, setCompanionNote] = useState<string | null>(null);
  const moodTimerRef = useRef<number | null>(null);

  // Workspace projects & conversations
  const [workspace, setWorkspace] = useState<WorkspaceSnapshot>(() => loadWorkspaceSnapshot());
  const [selectedTraceMessageId, setSelectedTraceMessageId] = useState<string | null>(null);

  // Composer & streaming state
  const [composerText, setComposerText] = useState('');
  const [attachments, setAttachments] = useState<MessageAttachment[]>([]);
  const [isBusy, setIsBusy] = useState(false);
  const [isStreaming, setIsStreaming] = useState(false);
  const abortControllerRef = useRef<AbortController | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);

  // Documents, notes, page reader, translation
  const [documents, setDocuments] = useState<WorkspaceDocument[]>(() =>
    loadStoredJson<WorkspaceDocument[]>(STORAGE_DOCS_KEY, [])
  );
  const [uploadingDocs, setUploadingDocs] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [notes, setNotes] = useState<SmartNote[]>(() =>
    loadStoredJson<SmartNote[]>(STORAGE_NOTES_KEY, [])
  );
  const [pageReader, setPageReader] = useState<PageReaderState | null>(null);

  const [translateSource, setTranslateSource] = useState('');
  const [translateDirection, setTranslateDirection] = useState<'en-vi' | 'vi-en'>('en-vi');
  const [translateLoading, setTranslateLoading] = useState(false);
  const [translateError, setTranslateError] = useState<string | null>(null);
  const [translateHistory, setTranslateHistory] = useState<TranslationRecord[]>([]);
  const [activeTranslation, setActiveTranslation] = useState<TranslationRecord | null>(null);

  // Server health & rat_core integration
  const [health, setHealth] = useState<ServerHealthInfo | null>(null);
  const [loadingHealth, setLoadingHealth] = useState(false);
  const ratCore = useRatCore(true);

  // Quiet status toast
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((message: string) => {
    setToast(message);
    if (toastTimerRef.current) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => setToast(null), 2800);
  }, []);

  const flashMood = useCallback((_mood: string, line?: string, durationMs = 2600) => {
    if (line) setCompanionNote(line);
    if (moodTimerRef.current) {
      window.clearTimeout(moodTimerRef.current);
    }
    moodTimerRef.current = window.setTimeout(() => {
      if (line) setCompanionNote(null);
    }, durationMs);
  }, []);

  const handlePokeChuot = useCallback(() => {
    const line = CHUOT_POKE_LINES[pokeIndex % CHUOT_POKE_LINES.length];
    setPokeIndex((i) => i + 1);
    flashMood('happy', line, 3200);
  }, [flashMood, pokeIndex]);

  // Derived active project & conversation
  const activeProject = useMemo(
    () => workspace.projects.find((p) => p.id === workspace.activeProjectId) ?? workspace.projects[0],
    [workspace.projects, workspace.activeProjectId]
  );

  const activeConversation = useMemo(
    () =>
      workspace.conversations.find((c) => c.id === workspace.activeConversationId) ??
      workspace.conversations[0],
    [workspace.conversations, workspace.activeConversationId]
  );

  const inspectedMessage = useMemo(() => {
    const msgs = activeConversation?.messages ?? [];
    if (selectedTraceMessageId) {
      const match = msgs.find((m) => m.id === selectedTraceMessageId);
      if (match) return match;
    }
    for (let i = msgs.length - 1; i >= 0; i -= 1) {
      if (msgs[i].execution) return msgs[i];
    }
    return null;
  }, [activeConversation?.messages, selectedTraceMessageId]);

  const activeReaderDoc = useMemo(
    () => (pageReader ? documents.find((d) => d.id === pageReader.docId) ?? null : null),
    [documents, pageReader]
  );

  const routeHint = useMemo(
    () => computeRouteHint(composerText, raceMode, raceLanes.length),
    [composerText, raceLanes.length, raceMode]
  );

  // Sync dark/light class
  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    try {
      window.localStorage.setItem(STORAGE_THEME_KEY, theme);
    } catch {
      // ignore
    }
  }, [theme]);

  // Clear timers on unmount
  useEffect(() => {
    return () => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
      if (moodTimerRef.current) window.clearTimeout(moodTimerRef.current);
    };
  }, []);

  // Persist workspace snapshot, docs, notes cleanly
  useEffect(() => {
    const ok = saveWorkspaceSnapshot(workspace);
    if (!ok) {
      showToast('Browser storage quota reached — older history was not persisted.');
    }
  }, [workspace, showToast]);

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_DOCS_KEY, JSON.stringify(documents));
    } catch {
      showToast('Indexed document exceeds browser storage quota; kept in memory for this session.');
    }
  }, [documents, showToast]);

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_NOTES_KEY, JSON.stringify(notes));
    } catch {
      // ignore
    }
  }, [notes]);

  // Load server health
  const refreshHealth = useCallback(async () => {
    setLoadingHealth(true);
    try {
      const resp = await fetch('/api/health');
      if (resp.ok) {
        const data = (await resp.json()) as ServerHealthInfo;
        setHealth(data);
      }
    } catch {
      // ignore network error; UI reflects null gracefully
    } finally {
      setLoadingHealth(false);
    }
  }, []);

  useEffect(() => {
    void refreshHealth();
  }, [refreshHealth]);

  // Helper to update messages inside a specific conversation immutably
  const appendMessagesToConversation = useCallback(
    (conversationId: string, nextMessages: ConversationMessage[], autoTitle?: string) => {
      const now = new Date().toISOString();
      setWorkspace((prev) => ({
        ...prev,
        conversations: prev.conversations.map((conv) => {
          if (conv.id !== conversationId) return conv;
          const shouldRetitle =
            Boolean(autoTitle) && conv.messages.length === 0 && conv.title === 'New session';
          return {
            ...conv,
            title: shouldRetitle && autoTitle ? autoTitle : conv.title,
            updatedAt: now,
            messages: [...conv.messages, ...nextMessages],
          };
        }),
      }));
    },
    []
  );

  const patchMessageInConversation = useCallback(
    (
      conversationId: string,
      messageId: string,
      updater: (msg: ConversationMessage) => ConversationMessage
    ) => {
      const now = new Date().toISOString();
      setWorkspace((prev) => ({
        ...prev,
        conversations: prev.conversations.map((conv) =>
          conv.id === conversationId
            ? {
                ...conv,
                updatedAt: now,
                messages: conv.messages.map((m) => (m.id === messageId ? updater(m) : m)),
              }
            : conv
        ),
      }));
    },
    []
  );

  // Notes handlers
  const handleCreateNote = useCallback(
    (title: string, content: string, tags: string[] = ['Notes']) => {
      const now = new Date().toISOString();
      const note: SmartNote = {
        id: makeId('note'),
        title: title.trim() || 'Untitled note',
        content,
        tags,
        createdAt: now,
        updatedAt: now,
      };
      setNotes((prev) => [note, ...prev]);
      showToast('Saved to Notes');
    },
    [showToast]
  );

  const handleUpdateNote = useCallback((id: string, title: string, content: string) => {
    const now = new Date().toISOString();
    setNotes((prev) =>
      prev.map((n) => (n.id === id ? { ...n, title, content, updatedAt: now } : n))
    );
  }, []);

  const handleDeleteNote = useCallback(
    (id: string) => {
      setNotes((prev) => prev.filter((n) => n.id !== id));
      showToast('Note deleted');
    },
    [showToast]
  );

  // Document ingestion (Knowledge view)
  const handleUploadDocuments = useCallback(
    async (files: FileList) => {
      setUploadingDocs(true);
      setUploadError(null);
      try {
        const parsed: WorkspaceDocument[] = [];
        for (const file of Array.from(files)) {
          const doc = await parseUploadedFile(file);
          parsed.push(doc);
        }
        if (parsed.length > 0) {
          setDocuments((prev) => [...parsed, ...prev]);
          showToast(
            `Indexed ${parsed.length} file${parsed.length === 1 ? '' : 's'} (${parsed[0].pages.length}p)`
          );
        }
      } catch (err) {
        setUploadError(err instanceof Error ? err.message : 'Failed to parse uploaded file.');
      } finally {
        setUploadingDocs(false);
      }
    },
    [showToast]
  );

  // Composer file / image attachment handler
  const handleAttachFiles = useCallback(
    async (files: FileList) => {
      const nextAtts: MessageAttachment[] = [];
      const newlyIndexed: WorkspaceDocument[] = [];

      for (const file of Array.from(files)) {
        if (ALLOWED_IMAGE_MIME.has(file.type)) {
          try {
            const dataUrl = await readFileAsDataUrl(file);
            const commaIdx = dataUrl.indexOf(',');
            const base64Data = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : '';
            nextAtts.push({
              id: makeId('att'),
              name: file.name,
              kind: 'image',
              mimeType: file.type,
              sizeBytes: file.size,
              previewDataUrl: dataUrl,
              base64Data,
            });
          } catch {
            showToast(`Could not read image ${file.name}`);
          }
        } else {
          try {
            const doc = await parseUploadedFile(file);
            newlyIndexed.push(doc);
            const firstExcerpt = doc.pages
              .slice(0, 2)
              .map((p) => p.text)
              .join('\n\n')
              .slice(0, 3600);
            nextAtts.push({
              id: makeId('att'),
              name: doc.name,
              kind: 'document',
              mimeType: file.type || 'text/plain',
              sizeBytes: file.size,
              textExcerpt: firstExcerpt,
              pageCount: doc.pages.length,
            });
          } catch (err) {
            showToast(
              err instanceof Error ? `Could not read ${file.name}: ${err.message}` : `Failed to attach ${file.name}`
            );
          }
        }
      }

      if (newlyIndexed.length > 0) {
        setDocuments((prev) => [...newlyIndexed, ...prev]);
      }
      if (nextAtts.length > 0) {
        setAttachments((prev) => [...prev, ...nextAtts].slice(0, 6));
      }
    },
    [showToast]
  );

  // Translation handler (Knowledge -> Translate)
  const handleRunTranslateTab = useCallback(
    async (text: string, direction: 'en-vi' | 'vi-en', meta?: { docName?: string; page?: number }) => {
      setTranslateLoading(true);
      setTranslateError(null);
      try {
        const record = await requestTranslation({
          text,
          direction,
          docName: meta?.docName,
          page: meta?.page,
        });
        setActiveTranslation(record);
        setTranslateHistory((prev) => [record, ...prev.slice(0, 14)]);
      } catch (err) {
        setTranslateError(err instanceof Error ? err.message : 'Translation failed.');
      } finally {
        setTranslateLoading(false);
      }
    },
    []
  );

  const handleStopStreaming = useCallback(() => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    setIsStreaming(false);
    setIsBusy(false);
  }, []);

  const openPalette = useCallback((scope: PaletteScope = 'all') => {
    setPaletteScope(scope);
    setPaletteOpen(true);
  }, []);

  const openDrawer = useCallback(
    (
      drawer: QuietDrawerKind,
      opts?: {
        knowledgeTab?: KnowledgeSubTab;
        vitalsTab?: 'vitals' | 'agent';
        agentSubView?: AgentSubView;
      }
    ) => {
      setActiveDrawer(drawer);
      if (drawer === 'knowledge' && opts?.knowledgeTab) {
        setKnowledgeTab(opts.knowledgeTab);
      }
      if (drawer === 'vitals') {
        const nextTab = opts?.vitalsTab ?? 'vitals';
        setVitalsDrawerTab(nextTab);
        void refreshHealth();
        void ratCore.refreshStatusAndVitals();
        if (opts?.agentSubView) {
          ratCore.setActiveSubView(opts.agentSubView);
          if (opts.agentSubView === 'history') {
            void ratCore.refreshHistory();
          } else if (opts.agentSubView === 'evolve') {
            void ratCore.refreshEvolve();
          }
        }
      }
    },
    [ratCore, refreshHealth]
  );

  const handleToggleRaceLane = useCallback(
    (lane: RatCoreAgentName) => {
      setRaceLanes((prev) => {
        const exists = prev.includes(lane);
        if (exists) {
          if (prev.length <= 2) {
            showToast('Parallel --race needs at least 2 lanes.');
            return prev;
          }
          return prev.filter((item) => item !== lane);
        }
        if (prev.length >= 4) {
          showToast('Parallel --race supports up to 4 lanes.');
          return prev;
        }
        return [...prev, lane];
      });
    },
    [showToast]
  );

  const handleCheckUndoPatch = useCallback(
    async (messageId: string, patch: string) => {
      const convId = activeConversation.id;
      patchMessageInConversation(convId, messageId, (m) => ({
        ...m,
        undoState: { status: 'checking', message: 'Running git apply -R --check…' },
      }));
      const res = await requestUndoPatch(patch, false);
      patchMessageInConversation(convId, messageId, (m) => ({
        ...m,
        undoState: res.ok
          ? { status: 'confirm', message: res.message }
          : { status: 'conflict', message: res.message },
      }));
    },
    [activeConversation.id, patchMessageInConversation]
  );

  const handleApplyUndoPatch = useCallback(
    async (messageId: string, patch: string) => {
      const convId = activeConversation.id;
      patchMessageInConversation(convId, messageId, (m) => ({
        ...m,
        undoState: { status: 'checking', message: 'Reversing verified diff cleanly…' },
      }));
      const res = await requestUndoPatch(patch, true);
      if (res.ok && res.applied) {
        patchMessageInConversation(convId, messageId, (m) => ({
          ...m,
          undoState: { status: 'reverted', message: res.message },
        }));
        showToast('Patch safely reversed');
        flashMood('happy', 'cleanly reversed without touching newer edits!');
      } else {
        patchMessageInConversation(convId, messageId, (m) => ({
          ...m,
          undoState: { status: 'conflict', message: res.message },
        }));
      }
    },
    [activeConversation.id, flashMood, patchMessageInConversation, showToast]
  );

  // Main message submission & real routing pipeline
  const submitPrompt = useCallback(
    async (rawText: string, attachedItems: MessageAttachment[] = []) => {
      const trimmed = rawText.trim();
      if (!trimmed && attachedItems.length === 0) return;
      if (isBusy) return;

      // Direct drawer shortcuts that open immediately without cluttering the thread
      if (/^\/vitals\b/i.test(trimmed)) {
        openDrawer('vitals', { vitalsTab: 'vitals' });
        return;
      }
      if (/^\/history\b/i.test(trimmed)) {
        openDrawer('vitals', { vitalsTab: 'agent', agentSubView: 'history' });
        return;
      }
      if (/^\/evolve\b/i.test(trimmed)) {
        openDrawer('vitals', { vitalsTab: 'agent', agentSubView: 'evolve' });
        return;
      }

      // Bare "/race" arms parallel race mode right in the dock
      const isSlashRace = /^\/race(?:\s|$)/i.test(trimmed);
      if (isSlashRace && !trimmed.replace(/^\/race\s*/i, '').trim()) {
        setRaceMode(true);
        showToast(`Parallel --race armed (${raceLanes.join(' vs ')}) — describe your coding task.`);
        window.setTimeout(() => composerRef.current?.focus(), 20);
        return;
      }

      const convId = activeConversation.id;
      const now = new Date().toISOString();
      const userMsg: ConversationMessage = {
        id: makeId('msg-u'),
        role: 'user',
        content: trimmed || `Attached ${attachedItems.map((a) => a.name).join(', ')}`,
        createdAt: now,
        attachments: attachedItems.length > 0 ? attachedItems : undefined,
      };
      const assistantMsgId = makeId('msg-a');
      const autoTitle = deriveConversationTitle(userMsg.content);

      setSheetOpen(true);
      setIsBusy(true);
      const startedAt = performance.now();

      // 0. Inline Parallel --race execution (from composer toggle or "/race <task>")
      if (raceMode || isSlashRace) {
        const racePrompt = isSlashRace ? trimmed.replace(/^\/race\s*/i, '').trim() : trimmed;
        const placeholder: ConversationMessage = {
          id: assistantMsgId,
          role: 'assistant',
          content: '',
          createdAt: now,
          streaming: true,
          execution: {
            agent: raceLanes.join(' vs '),
            routeKind: 'rat_core:race',
            routeReason: `Parallel isolated git worktree race (${raceLanes.length} lanes)`,
            escalated: true,
            escalationNote: `Racing ${raceLanes.join(', ')} with deterministic verifier`,
            stage: 'executing',
            processStatus: 'running',
            verification: {
              status: 'unverified',
              label: `Racing ${raceLanes.length} lanes on isolated worktrees…`,
            },
            steps: raceLanes.map((lane, idx) => ({
              id: `lane-${idx}`,
              label: `Spawn worktree · ${lane}`,
              status: 'running',
            })),
          },
        };
        appendMessagesToConversation(convId, [userMsg, placeholder], autoTitle);
        setSelectedTraceMessageId(assistantMsgId);

        const res = await ratCore.runCoreTask({
          prompt: racePrompt,
          raceAgents: raceLanes,
        });
        const elapsed = Number(((performance.now() - startedAt) / 1000).toFixed(2));
        const winnerObj = res.winner ?? null;
        const winnerName = winnerObj?.agent || res.candidates?.[0]?.agent || raceLanes[0];
        const isVerified = winnerObj?.verdict === 'verified';
        const candidates = res.candidates ?? [];
        const summaryBody = res.ok
          ? isVerified
            ? `**${winnerName}** won the parallel race and passed verification${res.reason ? ` (${res.reason})` : ''}. Review the verified diff below or safely undo it in one step.`
            : `Race finished (**${winnerName}**) with verdict \`${winnerObj?.verdict ?? res.mode}\`${res.reason ? `: ${res.reason}` : '.'}`
          : res.reason || 'Parallel race could not run because local agent runtimes are offline.';

        patchMessageInConversation(convId, assistantMsgId, (m) => ({
          ...m,
          content: summaryBody,
          streaming: false,
          coreRun: res,
          error: res.ok ? undefined : res.reason,
          execution: {
            agent: winnerName,
            routeKind: 'rat_core:race',
            routeReason: `Parallel worktree race (${raceLanes.join(' vs ')})`,
            escalated: true,
            escalationNote: res.reason || undefined,
            stage: res.ok ? 'completed' : 'failed',
            processStatus: res.ok ? (isVerified ? 'ok' : 'refused') : 'error',
            diff: winnerObj?.diff || undefined,
            taskId: winnerObj?.task_id || undefined,
            verification: {
              status: isVerified ? 'verified' : res.ok ? 'low' : 'rejected',
              label: isVerified
                ? `Winner ${winnerName} verified on isolated worktree`
                : res.reason || 'Race unverified',
              unsupportedClaims: winnerObj?.unsupported_claims,
            },
            seconds: winnerObj?.seconds || elapsed,
            tokens: winnerObj?.tokens ?? undefined,
            steps:
              candidates.length > 0
                ? candidates.map((cand, idx) => ({
                    id: cand.task_id || `cand-${idx}`,
                    label: `${cand.agent} (${cand.seconds.toFixed(1)}s)`,
                    detail: cand.verdict,
                    status: cand.verdict === 'verified' ? 'done' : 'missed',
                  }))
                : [
                    {
                      id: 'race',
                      label: 'POST /api/rat-core/run',
                      detail: res.ok ? res.mode : 'unavailable',
                      status: res.ok ? 'done' : 'missed',
                    },
                  ],
          },
        }));

        if (isVerified) {
          flashMood('happy', `${winnerName} won and verified cleanly!`);
        }
        setIsBusy(false);
        return;
      }

      // 1. /handoff -> real rat_core handoff endpoint
      if (/^\/handoff\b/i.test(trimmed)) {
        const placeholder: ConversationMessage = {
          id: assistantMsgId,
          role: 'assistant',
          content: '',
          createdAt: now,
          streaming: true,
          execution: {
            agent: 'rat_core',
            routeKind: 'rat_core:handoff',
            routeReason: 'Zero-quota session context compression',
            escalated: false,
            stage: 'executing',
            processStatus: 'running',
            verification: { status: 'unverified', label: 'Compressing active session…' },
            steps: [{ id: 's1', label: 'POST /api/rat-core/handoff', status: 'running' }],
          },
        };
        appendMessagesToConversation(convId, [userMsg, placeholder], autoTitle);
        setSelectedTraceMessageId(assistantMsgId);

        const res = await ratCore.runHandoff();
        const elapsed = Number(((performance.now() - startedAt) / 1000).toFixed(2));
        const body = res.ok
          ? [
              `Handoff completed (**${res.new_chat_id || 'new session'}**) using ${res.used_ollama ? 'local Ollama (0 cloud quota)' : 'deterministic compression'}.`,
              '',
              res.summary ? `\`\`\`\n${res.summary}\n\`\`\`` : '',
            ]
              .filter(Boolean)
              .join('\n')
          : res.reason || 'No active Claude Code or Antigravity session log found to compress.';

        patchMessageInConversation(convId, assistantMsgId, (m) => ({
          ...m,
          content: body,
          streaming: false,
          execution: {
            agent: 'rat_core',
            routeKind: 'rat_core:handoff',
            routeReason: 'Zero-quota session context compression',
            escalated: false,
            stage: res.ok ? 'completed' : 'failed',
            processStatus: res.ok ? 'ok' : 'refused',
            verification: {
              status: res.ok ? 'verified' : 'low',
              label: res.ok
                ? `Compressed ${res.tokens_before} → ${res.tokens_after} tokens`
                : 'No active host session detected',
            },
            seconds: elapsed,
            steps: [
              {
                id: 's1',
                label: 'POST /api/rat-core/handoff',
                detail: res.ok ? 'ok' : 'unavailable',
                status: res.ok ? 'done' : 'missed',
              },
            ],
          },
        }));
        setIsBusy(false);
        return;
      }

      const route = routeInput(trimmed);

      // 2. /rat ... slash commands -> real Python CLI bridge (/api/rat/exec) + browser fallback
      if (route.kind === 'tools') {
        const placeholder: ConversationMessage = {
          id: assistantMsgId,
          role: 'assistant',
          content: '',
          createdAt: now,
          streaming: true,
          execution: {
            agent: 'rat-cli',
            routeKind: 'cli:slash',
            routeReason: 'Allowlisted deterministic CLI command',
            escalated: false,
            stage: 'executing',
            processStatus: 'running',
            verification: { status: 'unverified', label: 'Running command…' },
            steps: [{ id: 'cmd', label: route.payload, status: 'running' }],
          },
        };
        appendMessagesToConversation(convId, [userMsg, placeholder], autoTitle);
        setSelectedTraceMessageId(assistantMsgId);

        const spec = await executeSlashCommandWithBridge(route.payload, documents, notes);
        const elapsed = Number(((performance.now() - startedAt) / 1000).toFixed(2));
        const exitCode = typeof spec.exitCode === 'number' ? spec.exitCode : 0;
        const procStatus = exitCode === 3 ? 'refused' : exitCode === 0 ? 'ok' : 'error';

        patchMessageInConversation(convId, assistantMsgId, (m) => ({
          ...m,
          content: spec.summary || spec.title,
          streaming: false,
          commandSpec: spec,
          execution: {
            agent: spec.source === 'python-cli' ? 'rat-python-cli' : 'rat-web-kernel',
            routeKind: 'cli:slash',
            routeReason: 'Deterministic allowlisted CLI execution',
            escalated: false,
            stage: procStatus === 'error' ? 'failed' : 'completed',
            processStatus: procStatus,
            exitCode,
            verification: {
              status: procStatus === 'ok' ? 'verified' : procStatus === 'refused' ? 'low' : 'rejected',
              label:
                procStatus === 'ok'
                  ? `Deterministic command completed (${spec.source ?? 'local'})`
                  : procStatus === 'refused'
                    ? spec.refusalNote || 'Command refused by safety policy (exit 3)'
                    : `Command exited with code ${exitCode}`,
            },
            commands: [
              {
                command: spec.command,
                exitCode,
                latencyMs: spec.latencyMs,
                transport: spec.source ?? 'local',
              },
            ],
            seconds: elapsed,
            steps: [
              { id: 'route', label: 'Intent router', detail: 'cli:slash', status: 'done' },
              {
                id: 'exec',
                label: spec.command,
                detail: `exit ${exitCode}`,
                status: procStatus === 'ok' ? 'done' : 'missed',
              },
            ],
          },
        }));
        setIsBusy(false);
        return;
      }

      // 3. Notes prefix ("ghi chú: ..." / "note: ...")
      if (route.kind === 'notes') {
        if (!route.payload) {
          openDrawer('knowledge', { knowledgeTab: 'notes' });
          setIsBusy(false);
          return;
        }
        const title = route.payload.slice(0, 56);
        handleCreateNote(title, route.payload, ['Workspace']);
        const confirmMsg: ConversationMessage = {
          id: assistantMsgId,
          role: 'assistant',
          content: `Saved note **${title}** to Knowledge → Notes.`,
          createdAt: now,
          execution: {
            agent: 'local-notes',
            routeKind: 'knowledge:note',
            routeReason: 'Direct note prefix detected',
            escalated: false,
            stage: 'completed',
            processStatus: 'ok',
            verification: { status: 'verified', label: 'Persisted to local Notes store' },
            seconds: 0.01,
            steps: [{ id: 'n1', label: 'Save Markdown note', detail: 'localStorage', status: 'done' }],
          },
        };
        appendMessagesToConversation(convId, [userMsg, confirmMsg], autoTitle);
        setSelectedTraceMessageId(assistantMsgId);
        setIsBusy(false);
        return;
      }

      // 4. Translation prefix ("dịch: ..." / "translate: ...")
      if (route.kind === 'translate') {
        const direction = route.direction ?? 'en-vi';
        if (!route.payload) {
          openDrawer('knowledge', { knowledgeTab: 'translate' });
          setTranslateDirection(direction);
          setIsBusy(false);
          return;
        }
        const placeholder: ConversationMessage = {
          id: assistantMsgId,
          role: 'assistant',
          content: '',
          createdAt: now,
          streaming: true,
          execution: {
            agent: 'translator',
            routeKind: `translate:${direction}`,
            routeReason: 'Translation prefix detected',
            escalated: false,
            stage: 'executing',
            processStatus: 'running',
            verification: { status: 'unverified', label: 'Translating via local/Gemini bridge…' },
            steps: [{ id: 'tr', label: `POST /api/translate (${direction})`, status: 'running' }],
          },
        };
        appendMessagesToConversation(convId, [userMsg, placeholder], autoTitle);
        setSelectedTraceMessageId(assistantMsgId);

        try {
          const rec = await requestTranslation({ text: route.payload, direction });
          const elapsed = Number(((performance.now() - startedAt) / 1000).toFixed(2));
          setActiveTranslation(rec);
          setTranslateHistory((prev) => [rec, ...prev.slice(0, 14)]);
          const glossaryMd =
            rec.glossary.length > 0
              ? `\n\n| Source | Target | Note |\n| --- | --- | --- |\n${rec.glossary
                  .map((g) => `| ${g.source} | ${g.target} | ${g.note || ''} |`)
                  .join('\n')}`
              : '';

          patchMessageInConversation(convId, assistantMsgId, (m) => ({
            ...m,
            content: `${rec.translatedText}${glossaryMd}`,
            streaming: false,
            execution: {
              agent: formatTranslationSourceLabel(rec.source),
              routeKind: `translate:${direction}`,
              routeReason: 'Local OPUS-MT / Argos first, Gemini fallback',
              escalated: rec.source !== 'local',
              escalationNote: rec.source !== 'local' ? 'Fell back to Gemini translation API' : undefined,
              stage: 'completed',
              processStatus: 'ok',
              verification: {
                status: 'verified',
                label: `Translated via ${rec.engine || formatTranslationSourceLabel(rec.source)}`,
              },
              seconds: elapsed,
              steps: [
                {
                  id: 'tr',
                  label: 'POST /api/translate',
                  detail: rec.engine || rec.source || 'done',
                  status: 'done',
                },
              ],
            },
          }));
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Translation endpoint unavailable.';
          patchMessageInConversation(convId, assistantMsgId, (m) => ({
            ...m,
            content: 'Translation could not be completed because neither a local translation model nor `GEMINI_API_KEY` is configured on the server.',
            error: msg,
            streaming: false,
            execution: {
              agent: 'translator',
              routeKind: `translate:${direction}`,
              escalated: false,
              stage: 'failed',
              processStatus: 'error',
              verification: { status: 'unverified', label: msg },
              steps: [{ id: 'tr', label: 'POST /api/translate', detail: 'error', status: 'missed' }],
            },
          }));
        }
        setIsBusy(false);
        return;
      }

      // 5. Agent delegation ("agent: ..." / "@agent ..." / "handoff: ...") -> /api/harness/run
      if (route.kind === 'extension' && route.extensionId === 'harness') {
        const placeholder: ConversationMessage = {
          id: assistantMsgId,
          role: 'assistant',
          content: '',
          createdAt: now,
          streaming: true,
          execution: {
            agent: ratCore.pinnedLane === 'auto' ? 'agent-harness' : ratCore.pinnedLane,
            routeKind: 'harness:case_brief',
            routeReason: 'Explicit agent delegation prefix',
            escalated: true,
            escalationNote: 'Packaged case_brief for agent harness execution',
            stage: 'executing',
            processStatus: 'running',
            verification: { status: 'unverified', label: 'Running harness & verifier…' },
            steps: [
              { id: 'b', label: 'Build case_brief', status: 'done' },
              { id: 'h', label: 'POST /api/harness/run', status: 'running' },
            ],
          },
        };
        appendMessagesToConversation(convId, [userMsg, placeholder], autoTitle);
        setSelectedTraceMessageId(assistantMsgId);

        const result = await harnessExtension.run(trimmed, {
          documents,
          selectedDocId: null,
          notes,
          preferredAgent: ratCore.pinnedLane,
        });
        const payload = result.payload as HarnessExtensionPayload | undefined;
        const report = payload?.caseReport;
        const elapsed = Number(((performance.now() - startedAt) / 1000).toFixed(2));
        const verdictStatus = report?.verifier_verdict.status ?? 'low';
        const resolvedAgent =
          report?.cost.agents[0]?.name ??
          result.viewSpec.actionCard?.targetAgent ??
          'local-harness-stub';

        const mdLines = [
          report?.answer || result.viewSpec.actionCard?.outcome || 'Agent handoff completed.',
        ];
        if (report?.claims && report.claims.length > 0) {
          mdLines.push('', '### Claims & Evidence');
          for (const claim of report.claims) {
            mdLines.push(
              `- ${claim.text} (${claim.evidence_refs.map((r) => `\`${r}\``).join(', ')})`
            );
          }
        }
        if (result.viewSpec.actionCard?.rationale?.length) {
          mdLines.push('', '### Execution Boundary');
          for (const line of result.viewSpec.actionCard.rationale) {
            mdLines.push(`- ${line}`);
          }
        }

        patchMessageInConversation(convId, assistantMsgId, (m) => ({
          ...m,
          content: mdLines.join('\n'),
          streaming: false,
          execution: {
            agent: resolvedAgent,
            routeKind: `harness:${payload?.mode ?? 'local-stub'}`,
            routeReason: `Endpoint: ${payload?.endpoint ?? 'local://harness-stub'}`,
            escalated: payload?.mode === 'external-harness' || payload?.mode === 'local-adapter',
            escalationNote:
              payload?.mode === 'local-stub'
                ? 'No external harness configured — ran deterministic local stub'
                : `Routed via ${payload?.mode}`,
            stage: 'completed',
            processStatus: report?.status === 'failed' ? 'error' : 'ok',
            exitCode: 0,
            verification: {
              status: verdictStatus,
              label:
                verdictStatus === 'verified'
                  ? 'All claims verified against evidence'
                  : verdictStatus === 'rejected'
                    ? 'Verifier rejected unsupported claims'
                    : 'Low confidence / local stub without live rat_core trace',
              unsupportedClaims: report?.verifier_verdict.unsupported_claims,
            },
            tokens: report?.cost.tokens ?? 0,
            seconds: report?.cost.seconds || elapsed,
            steps: [
              { id: 'b', label: 'Build case_brief', detail: report?.case_id, status: 'done' },
              {
                id: 'h',
                label: 'POST /api/harness/run',
                detail: payload?.mode ?? 'local-stub',
                status: 'done',
              },
              {
                id: 'v',
                label: 'Verify case_report',
                detail: verdictStatus,
                status: verdictStatus === 'verified' ? 'done' : 'missed',
              },
            ],
          },
        }));
        setIsBusy(false);
        return;
      }

      // 6. Explicit local hybrid search ("tìm: ..." / "search: ...")
      if (route.kind === 'search') {
        const hits = hybridSearchPages(documents, route.payload, { limit: 6 });
        const elapsed = Number(((performance.now() - startedAt) / 1000).toFixed(2));
        const msg: ConversationMessage = {
          id: assistantMsgId,
          role: 'assistant',
          content:
            hits.length > 0
              ? `Found **${hits.length}** matching page${hits.length === 1 ? '' : 's'} for \`${route.payload}\`. Click any result to open the exact page.`
              : documents.length === 0
                ? 'No indexed documents yet. Attach a PDF, Markdown, or text file to search locally.'
                : `No passages matched \`${route.payload}\` across ${documents.length} indexed document${documents.length === 1 ? '' : 's'}.`,
          createdAt: now,
          searchHits: hits,
          execution: {
            agent: 'hybrid-search',
            routeKind: 'retrieval:bm25+semantic',
            routeReason: 'Local deterministic RRF hybrid index',
            escalated: false,
            stage: 'completed',
            processStatus: 'ok',
            verification: {
              status: hits.length > 0 ? 'verified' : 'low',
              label: `${hits.length} indexed passage${hits.length === 1 ? '' : 's'} retrieved locally`,
            },
            seconds: elapsed,
            steps: [
              {
                id: 'hs',
                label: 'BM25 + Semantic RRF search',
                detail: `${hits.length} hits`,
                status: hits.length > 0 ? 'done' : 'missed',
              },
            ],
          },
        };
        appendMessagesToConversation(convId, [userMsg, msg], autoTitle);
        setSelectedTraceMessageId(assistantMsgId);
        setIsBusy(false);
        return;
      }

      // 7. Grounded document Q&A when documents exist, no image attachments, and hybrid search hits strongly
      const hasImages = attachedItems.some((a) => a.kind === 'image');
      const docHits =
        documents.length > 0 && !hasImages && trimmed
          ? hybridSearchPages(documents, trimmed, { limit: 4 })
          : [];

      if (docHits.length > 0 && (attachedItems.some((a) => a.kind === 'document') || docHits[0].score >= 0.25)) {
        const passages = docHits.map((hit) => {
          const doc = documents.find((d) => d.id === hit.docId);
          const page = doc?.pages.find((p) => p.pageNumber === hit.pageNumber);
          return {
            docId: hit.docId,
            docName: hit.docName,
            pageNumber: hit.pageNumber,
            heading: page?.heading ?? hit.heading,
            text: page?.text ?? hit.snippet,
          };
        });

        const placeholder: ConversationMessage = {
          id: assistantMsgId,
          role: 'assistant',
          content: '',
          createdAt: now,
          streaming: true,
          execution: {
            agent: 'grounded-qa',
            routeKind: 'rag:hybrid+verify',
            routeReason: `Matched ${passages.length} indexed passages`,
            escalated: false,
            stage: 'verifying',
            processStatus: 'running',
            verification: { status: 'unverified', label: 'Checking passages & verifying claims…' },
            steps: [
              { id: 's1', label: 'Hybrid search', detail: `${passages.length} passages`, status: 'done' },
              { id: 's2', label: 'POST /api/ask', status: 'running' },
            ],
          },
        };
        appendMessagesToConversation(convId, [userMsg, placeholder], autoTitle);
        setSelectedTraceMessageId(assistantMsgId);

        const citations: CitationSource[] = passages.slice(0, 3).map((p) => ({
          docId: p.docId,
          docName: p.docName,
          pageNumber: p.pageNumber,
          section: p.heading || `p.${p.pageNumber}`,
          excerpt: p.text.slice(0, 180),
        }));

        try {
          const data = await requestDocumentAnswer({ query: trimmed, passages });
          const elapsed = Number(((performance.now() - startedAt) / 1000).toFixed(2));
          if (!data.found || data.bullets.length === 0) {
            patchMessageInConversation(convId, assistantMsgId, (m) => ({
              ...m,
              content:
                'Retrieved passages did not directly answer the question. Review the closest indexed excerpts below.',
              streaming: false,
              searchHits: docHits,
              citations,
              execution: {
                agent: formatQaSourceLabel(data.source),
                routeKind: 'rag:hybrid+verify',
                escalated: data.source !== 'local',
                stage: 'completed',
                processStatus: 'ok',
                verification: {
                  status: 'low',
                  label: 'No direct grounded match confirmed by model',
                },
                seconds: elapsed,
                steps: [
                  { id: 's1', label: 'Hybrid search', detail: `${passages.length} hits`, status: 'done' },
                  { id: 's2', label: 'POST /api/ask', detail: 'not found', status: 'missed' },
                ],
              },
            }));
          } else {
            const combinedText = [
              data.title ?? '',
              ...data.bullets.map((b) => `${b.term} ${b.detail}`),
            ].join(' ');
            const ver = verifyAnswerAgainstEvidence(
              combinedText,
              passages.map((p) => p.text)
            );
            const md = [
              data.title ? `### ${data.title}` : '',
              ...data.bullets.map((b) => `- **${b.term}**: ${b.detail}`),
            ]
              .filter(Boolean)
              .join('\n');

            patchMessageInConversation(convId, assistantMsgId, (m) => ({
              ...m,
              content: md,
              streaming: false,
              citations,
              execution: {
                agent: formatQaSourceLabel(data.source),
                routeKind: 'rag:hybrid+verify',
                routeReason: `Grounded against ${passages.length} local passages`,
                escalated: data.source !== 'local',
                escalationNote:
                  data.source !== 'local' ? 'Local SLM unavailable; used Gemini fallback' : undefined,
                stage: 'completed',
                processStatus: 'ok',
                verification: {
                  status: ver.passed ? 'verified' : 'low',
                  label: `${ver.label} (${ver.matchedClaims}/${ver.totalClaims} claims matched)`,
                },
                seconds: elapsed,
                steps: [
                  { id: 's1', label: 'Hybrid search', detail: `${passages.length} hits`, status: 'done' },
                  { id: 's2', label: 'POST /api/ask', detail: data.engine, status: 'done' },
                  {
                    id: 's3',
                    label: 'Citation verifier',
                    detail: ver.passed ? 'passed' : 'partial',
                    status: ver.passed ? 'done' : 'missed',
                  },
                ],
              },
            }));
          }
        } catch {
          // Honest local fallback: show exact retrieved excerpts without faking an LLM synthesis
          const elapsed = Number(((performance.now() - startedAt) / 1000).toFixed(2));
          patchMessageInConversation(convId, assistantMsgId, (m) => ({
            ...m,
            content:
              'Local synthesis model and `GEMINI_API_KEY` are currently unavailable, so RAT returned the top verbatim passages directly from your local hybrid index:',
            streaming: false,
            searchHits: docHits,
            citations,
            execution: {
              agent: 'hybrid-search (offline)',
              routeKind: 'rag:local-excerpts',
              routeReason: 'Verbatim retrieval fallback when synthesis model is offline',
              escalated: false,
              stage: 'completed',
              processStatus: 'ok',
              verification: {
                status: 'verified',
                label: 'Verbatim excerpts from indexed source pages',
              },
              seconds: elapsed,
              steps: [
                { id: 's1', label: 'Hybrid search', detail: `${passages.length} hits`, status: 'done' },
                { id: 's2', label: 'POST /api/ask', detail: 'offline (excerpt fallback)', status: 'missed' },
              ],
            },
          }));
        }
        setIsBusy(false);
        return;
      }

      // 8. General conversation & multimodal streaming via POST /api/chat/stream
      const historyPayload = activeConversation.messages.slice(-10).map((m) => ({
        role: m.role,
        content: m.content,
      }));
      const imagePayload = attachedItems
        .filter((a) => a.kind === 'image' && a.base64Data)
        .map((a) => ({
          name: a.name,
          mimeType: a.mimeType,
          data: a.base64Data as string,
        }));
      const excerptPayload = attachedItems
        .filter((a) => a.kind === 'document' && a.textExcerpt)
        .map((a) => ({
          name: a.name,
          excerpt: a.textExcerpt as string,
        }));

      const placeholder: ConversationMessage = {
        id: assistantMsgId,
        role: 'assistant',
        content: '',
        createdAt: now,
        streaming: true,
        execution: {
          agent: health?.hasGeminiKey ? health.model || 'gemini' : 'local-workspace',
          routeKind: imagePayload.length > 0 ? 'chat:multimodal-stream' : 'chat:stream',
          routeReason:
            imagePayload.length > 0
              ? `Streaming multimodal request (${imagePayload.length} image${imagePayload.length === 1 ? '' : 's'})`
              : 'Streaming workspace conversation',
          escalated: Boolean(health?.hasGeminiKey),
          escalationNote: health?.hasGeminiKey
            ? 'Routed to configured Gemini streaming API'
            : undefined,
          stage: 'executing',
          processStatus: 'running',
          verification: { status: 'unverified', label: 'Streaming response…' },
          steps: [{ id: 'st', label: 'POST /api/chat/stream', status: 'running' }],
        },
      };
      appendMessagesToConversation(convId, [userMsg, placeholder], autoTitle);
      setSelectedTraceMessageId(assistantMsgId);

      const controller = new AbortController();
      abortControllerRef.current = controller;
      setIsStreaming(true);

      try {
        const userMessageText = trimmed || 'Inspect the attached file(s) and summarize key findings.';
        const streamMessages = [
          ...historyPayload,
          { role: 'user', content: userMessageText },
        ];
        const streamAttachments = [
          ...imagePayload,
          ...excerptPayload.map((e) => ({ name: e.name, textExcerpt: e.excerpt })),
        ];

        const resp = await fetch('/api/chat/stream', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            messages: streamMessages,
            attachments: streamAttachments,
            projectContext: {
              projectName: activeProject.name,
              docNames: documents.map((d) => d.name),
              activeLane: ratCore.pinnedLane,
            },
          }),
        });

        if (!resp.ok) {
          const errBody = (await resp.json().catch(() => ({}))) as { error?: string; code?: string };
          const elapsed = Number(((performance.now() - startedAt) / 1000).toFixed(2));
          const isUnconfigured = resp.status === 503 || errBody.code === 'NO_GEMINI_KEY';
          const honestReply = isUnconfigured
            ? [
                'Streaming chat uses your free-tier `GEMINI_API_KEY` (`gemini-4-hydrogen` / `gemini-3.1-flash-lite`) or a local free/prepaid CLI runtime (`ollama`, `claude`, `gemini`), none of which are active on this server yet.',
                '',
                'To enable live replies without a paid billing plan:',
                '- Add a free `GEMINI_API_KEY` in **Settings > Secrets** (or local `.env`), or run locally with your prepaid CLI / free Ollama.',
                '- Local deterministic tools work right now: `/rat status`, `/rat search <terms>`, `ghi chú: <text>`, and **Knowledge** offline search.',
              ].join('\n')
            : errBody.error || `Chat stream failed with HTTP ${resp.status}.`;

          patchMessageInConversation(convId, assistantMsgId, (m) => ({
            ...m,
            content: honestReply,
            error: isUnconfigured ? undefined : errBody.error || `HTTP ${resp.status}`,
            streaming: false,
            execution: {
              agent: 'local-deterministic',
              routeKind: 'chat:stream',
              routeReason: isUnconfigured
                ? 'GEMINI_API_KEY not configured on server'
                : `HTTP ${resp.status}`,
              escalated: false,
              stage: isUnconfigured ? 'completed' : 'failed',
              processStatus: isUnconfigured ? 'refused' : 'error',
              verification: {
                status: 'unverified',
                label: isUnconfigured
                  ? 'Offline local mode — no remote LLM call made'
                  : errBody.error || 'Request failed',
              },
              seconds: elapsed,
              steps: [
                {
                  id: 'st',
                  label: 'POST /api/chat/stream',
                  detail: isUnconfigured ? '503 (unconfigured)' : `HTTP ${resp.status}`,
                  status: 'missed',
                },
              ],
            },
          }));
          return;
        }

        const reader = resp.body?.getReader();
        if (!reader) throw new Error('ReadableStream not supported');

        const decoder = new TextDecoder();
        let buffer = '';
        let accumulated = '';
        let streamModel = health?.model || 'gemini-4-hydrogen';

        const processFrame = (frame: string) => {
          const dataLines = frame
            .split(/\r?\n/)
            .filter((l) => l.startsWith('data:'))
            .map((l) => l.slice(5).trim())
            .filter(Boolean);
          if (dataLines.length === 0) return;
          const rawJson = dataLines.join('\n');
          try {
            const event = JSON.parse(rawJson) as {
              type?: string;
              text?: string;
              delta?: string;
              done?: boolean;
              model?: string;
              error?: string;
              message?: string;
            };
            if (event.type === 'error' || event.error) {
              throw new Error(event.message || event.error || 'Stream error');
            }
            if (event.model) {
              streamModel = event.model;
            }
            const chunkText = event.text ?? event.delta;
            if (chunkText) {
              accumulated += chunkText;
              patchMessageInConversation(convId, assistantMsgId, (m) => ({
                ...m,
                content: accumulated,
              }));
            }
          } catch (parseErr) {
            if (parseErr instanceof Error && parseErr.message !== 'Unexpected end of JSON input') {
              throw parseErr;
            }
          }
        };

        while (true) {
          const { value, done } = await reader.read();
          if (value) {
            buffer += decoder.decode(value, { stream: !done });
            const frames = buffer.split(/\r?\n\r?\n/);
            buffer = frames.pop() ?? '';
            for (const frame of frames) {
              processFrame(frame);
            }
          }
          if (done) {
            const tail = decoder.decode();
            if (tail) buffer += tail;
            if (buffer.trim()) {
              processFrame(buffer);
            }
            break;
          }
        }

        const elapsed = Number(((performance.now() - startedAt) / 1000).toFixed(2));
        patchMessageInConversation(convId, assistantMsgId, (m) => ({
          ...m,
          content: accumulated || '(Empty response)',
          streaming: false,
          execution: {
            ...(m.execution as ExecutionTrace),
            agent: streamModel,
            stage: 'completed',
            processStatus: 'ok',
            verification: {
              status: 'unverified',
              label: 'LLM conversational response (not run through deterministic code verifier)',
            },
            seconds: elapsed,
            steps: [
              { id: 'st', label: 'POST /api/chat/stream', detail: streamModel, status: 'done' },
            ],
          },
        }));
        void ratCore.refreshPrepaidQuota();
      } catch (err) {
        const elapsed = Number(((performance.now() - startedAt) / 1000).toFixed(2));
        const aborted = err instanceof DOMException && err.name === 'AbortError';
        patchMessageInConversation(convId, assistantMsgId, (m) => ({
          ...m,
          content: m.content || (aborted ? 'Generation stopped.' : ''),
          error: aborted ? undefined : err instanceof Error ? err.message : 'Stream failed.',
          streaming: false,
          execution: {
            ...(m.execution as ExecutionTrace),
            stage: aborted ? 'completed' : 'failed',
            processStatus: aborted ? 'ok' : 'error',
            verification: {
              status: 'unverified',
              label: aborted ? 'Stopped by user' : 'Stream interrupted',
            },
            seconds: elapsed,
            steps: [
              {
                id: 'st',
                label: 'POST /api/chat/stream',
                detail: aborted ? 'stopped' : 'error',
                status: aborted ? 'done' : 'missed',
              },
            ],
          },
        }));
      } finally {
        abortControllerRef.current = null;
        setIsStreaming(false);
        setIsBusy(false);
      }
    },
    [
      activeConversation.id,
      activeConversation.messages,
      activeProject.name,
      appendMessagesToConversation,
      documents,
      flashMood,
      handleCreateNote,
      health,
      isBusy,
      notes,
      openDrawer,
      patchMessageInConversation,
      raceLanes,
      raceMode,
      ratCore,
      showToast,
    ]
  );

  const handleComposerSubmit = useCallback(() => {
    const text = composerText;
    const atts = attachments;
    setComposerText('');
    setAttachments([]);
    void submitPrompt(text, atts);
  }, [attachments, composerText, submitPrompt]);

  const handleExecutePaletteItem = useCallback(
    (item: PaletteItem) => {
      setPaletteOpen(false);
      const act = item.action;
      switch (act.type) {
        case 'select-project':
          setWorkspace((prev) => switchProject(prev, act.projectId));
          setSelectedTraceMessageId(null);
          setSheetOpen(true);
          showToast(`Switched project to ${item.title}`);
          break;
        case 'create-project':
          openDrawer('notebooks');
          break;
        case 'select-thread': {
          const targetConv = workspace.conversations.find((c) => c.id === act.conversationId);
          setWorkspace((prev) => ({
            ...prev,
            activeProjectId: targetConv ? targetConv.projectId : prev.activeProjectId,
            activeConversationId: act.conversationId,
          }));
          setSelectedTraceMessageId(null);
          setSheetOpen(true);
          window.setTimeout(() => composerRef.current?.focus(), 20);
          break;
        }
        case 'create-thread':
          setWorkspace((prev) => createConversation(prev));
          setSelectedTraceMessageId(null);
          setSheetOpen(true);
          window.setTimeout(() => composerRef.current?.focus(), 20);
          break;
        case 'select-lane':
          ratCore.setPinnedLane(act.lane);
          showToast(`Agent lane set to ${act.lane}`);
          flashMood('happy', `routed to ${act.lane}!`);
          break;
        case 'toggle-race':
          setRaceMode((prev) => {
            const next = !prev;
            showToast(
              next
                ? `Parallel --race armed (${raceLanes.join(' vs ')})`
                : 'Parallel --race turned off'
            );
            return next;
          });
          window.setTimeout(() => composerRef.current?.focus(), 20);
          break;
        case 'run-handoff':
          setSheetOpen(true);
          void submitPrompt('/handoff', []);
          break;
        case 'toggle-sheet':
          setSheetOpen((v) => !v);
          break;
        case 'toggle-theme':
          setTheme((t) => (t === 'dark' ? 'light' : 'dark'));
          break;
        case 'open-drawer':
          if (act.drawer === 'vitals') {
            if (act.subTab === 'history' || act.subTab === 'evolve' || act.subTab === 'run') {
              openDrawer('vitals', { vitalsTab: 'agent', agentSubView: act.subTab });
            } else {
              openDrawer('vitals', { vitalsTab: 'vitals' });
            }
          } else if (act.drawer === 'knowledge') {
            openDrawer('knowledge', {
              knowledgeTab:
                act.subTab === 'notes' || act.subTab === 'translate' ? act.subTab : 'documents',
            });
          } else {
            openDrawer(act.drawer);
          }
          break;
      }
    },
    [flashMood, openDrawer, raceLanes, ratCore, showToast, submitPrompt, workspace.conversations]
  );

  // Global keyboard shortcuts (⌘K all · ⌘P projects · ⌘O threads · ⌘B notebooks · ⌘I inspector)
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      const isEditing =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.tagName === 'SELECT' ||
        target?.isContentEditable;

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteScope('all');
        setPaletteOpen((v) => !v);
        return;
      }

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'p') {
        e.preventDefault();
        openPalette('projects');
        return;
      }

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'o') {
        e.preventDefault();
        openPalette('threads');
        return;
      }

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        setActiveDrawer((prev) => (prev === 'notebooks' ? 'none' : 'notebooks'));
        return;
      }

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'i') {
        e.preventDefault();
        setActiveDrawer((prev) => (prev === 'inspector' ? 'none' : 'inspector'));
        return;
      }

      if (e.key === '?' && !isEditing && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        openPalette('actions');
        return;
      }

      if (e.key === 'Escape') {
        if (paletteOpen) {
          setPaletteOpen(false);
        } else if (pageReader) {
          setPageReader(null);
        } else if (activeDrawer !== 'none') {
          setActiveDrawer('none');
        }
      }
    }

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeDrawer, openPalette, pageReader, paletteOpen]);

  const activeProjectConversationsCount = useMemo(
    () =>
      workspace.conversations.filter((c) => c.projectId === activeProject.id && !c.archived).length,
    [workspace.conversations, activeProject.id]
  );

  const contextHealth = useMemo(
    () =>
      computeWorkspaceContextHealth({
        messages: activeConversation.messages,
        attachments,
        documents,
        hostSession: ratCore.vitals?.sessions[0] ?? null,
      }),
    [activeConversation.messages, attachments, documents, ratCore.vitals]
  );

  const companionLine = useMemo(() => {
    if (ratCore.activeTask) {
      return `Chuột is racing ${ratCore.activeTask.lanes.join(' vs ')} on isolated worktrees…`;
    }
    if (isBusy) return 'Chuột is working through your request…';
    if (companionNote) return companionNote;
    if (raceMode) {
      return `parallel --race armed (${raceLanes.join(' vs ')}) — describe your coding task.`;
    }
    if (attachments.length > 0) {
      return `${attachments.length} file${attachments.length === 1 ? '' : 's'} ready — ask Chuột anything!`;
    }
    if (documents.length > 0) {
      return `document tools are ready for ${documents[0].name} — ask Chuột now.`;
    }
    if (activeConversation.messages.length > 0) {
      return 'what should we verify or build next?';
    }
    return 'what are we building today? press ⌘K or toggle race.';
  }, [
    activeConversation.messages.length,
    attachments.length,
    companionNote,
    documents,
    isBusy,
    raceLanes,
    raceMode,
    ratCore.activeTask,
  ]);

  const activeDocLabel = useMemo(() => {
    if (attachments.length > 0) return `file: ${attachments[0].name}`;
    if (documents.length > 0) return `doc: ${documents[0].name}`;
    return null;
  }, [attachments, documents]);

  return (
    <div
      className={`relative flex min-h-screen w-screen flex-col items-center justify-center overflow-x-hidden px-3 py-6 text-[var(--ink)] sm:px-6 sm:py-10 ${
        showWallpaper ? 'rat-desk-backdrop' : 'bg-transparent'
      }`}
    >
      {showWallpaper && <BotanicalDeskBackdrop theme={theme} />}

      {/* Compact Centered Floating Handmade Widget Stack */}
      <div
        className={`relative z-10 flex w-full flex-col gap-4 transition-[max-width] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] ${
          sheetOpen ? 'max-w-[780px]' : 'max-w-[650px]'
        }`}
      >
        {/* Top Unfolded Warm Paper Sheet (cleanly foldable!) */}
        {sheetOpen && (
          <div className="rat-sheet-unfold relative z-20">
            {/* Subtle tucked back-sheet slip */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute -bottom-2 -right-1.5 left-2.5 top-2 rounded-[26px] border border-[var(--border-ink)]/40 bg-[var(--bg-surface)]/55"
            />
            <div
              data-testid="rat-unfolded-sheet"
              className="rat-sheet relative z-10 flex max-h-[72vh] flex-col"
            >
              {/* Minimal Unboxed Header — desk / project · quiet ⌘K, Knowledge, Vitals ghost buttons */}
              <header className="flex shrink-0 items-center justify-between gap-2 rounded-t-[24px] px-4 pt-3 pb-2 sm:px-5">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="shrink-0 font-hand text-[23px] leading-none text-[var(--ink)]">
                    desk
                  </span>
                  <span aria-hidden="true" className="text-[var(--muted)]/50">
                    /
                  </span>
                  <button
                    type="button"
                    data-testid="toggle-sidebar-btn"
                    onClick={() =>
                      setActiveDrawer((prev) => (prev === 'notebooks' ? 'none' : 'notebooks'))
                    }
                    aria-expanded={activeDrawer === 'notebooks'}
                    aria-label="Open notebooks and projects"
                    title={`${activeProject.name} · Projects & threads (⌘B)`}
                    className={`inline-flex h-7 max-w-[160px] items-center gap-1.5 rounded-full px-2 text-[12.5px] transition-colors cursor-pointer sm:max-w-[200px] ${
                      activeDrawer === 'notebooks'
                        ? 'bg-[var(--accent-subtle)] text-[var(--ink)]'
                        : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--ink)]'
                    }`}
                  >
                    <Folder className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                    <span className="truncate font-medium">{activeProject.name}</span>
                    <span className="shrink-0 font-mono-tabular text-[10.5px] text-[var(--muted)]">
                      {activeProjectConversationsCount}
                    </span>
                  </button>
                </div>

                {/* Right: 3 quiet borderless ghost controls (⌘K · Knowledge · Vitals) */}
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    data-testid="header-palette-trigger"
                    onClick={() => openPalette('all')}
                    title="Jump to threads, projects, agent lanes, or actions (⌘K)"
                    className="inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 font-mono-tabular text-[11px] text-[var(--muted)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--ink)] cursor-pointer"
                  >
                    <Search className="h-3.5 w-3.5 text-[var(--accent)]" />
                    <span>⌘K</span>
                  </button>

                  <button
                    type="button"
                    data-testid="open-knowledge-drawer"
                    onClick={() =>
                      activeDrawer === 'knowledge'
                        ? setActiveDrawer('none')
                        : openDrawer('knowledge')
                    }
                    aria-expanded={activeDrawer === 'knowledge'}
                    aria-label="Open Knowledge drawer (Documents, Notes, Translate)"
                    title="Knowledge (Docs, Notes, Translate)"
                    className={`inline-flex h-7 w-7 items-center justify-center rounded-full transition-colors cursor-pointer ${
                      activeDrawer === 'knowledge'
                        ? 'bg-[var(--accent-subtle)] text-[var(--accent)]'
                        : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--ink)]'
                    }`}
                  >
                    <BookOpen className="h-3.5 w-3.5" />
                  </button>

                  <button
                    type="button"
                    data-testid="open-vitals-drawer"
                    onClick={() =>
                      activeDrawer === 'vitals'
                        ? setActiveDrawer('none')
                        : openDrawer('vitals', { vitalsTab: 'vitals' })
                    }
                    aria-expanded={activeDrawer === 'vitals'}
                    aria-label="Open Vitals, Run History & Evolve drawer"
                    title="Vitals, Run History & Evolve"
                    className={`inline-flex h-7 w-7 items-center justify-center rounded-full transition-colors cursor-pointer ${
                      activeDrawer === 'vitals'
                        ? 'bg-[var(--accent-subtle)] text-[var(--accent)]'
                        : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--ink)]'
                    }`}
                  >
                    <Activity className="h-3.5 w-3.5" />
                  </button>
                </div>
              </header>

              {/* Quiet Status Bar with backend Prepaid Quota Consumption Bar & live race pulse */}
              <QuietStatusBar
                pinnedLane={ratCore.pinnedLane}
                onChangeLane={ratCore.setPinnedLane}
                status={ratCore.status}
                contextHealth={contextHealth}
                prepaidQuota={ratCore.prepaidQuota}
                loadingQuota={ratCore.loadingQuota}
                quotaError={ratCore.quotaError}
                onUpdatePrepaidQuota={(payload) => void ratCore.mutatePrepaidQuota(payload)}
                activeTask={ratCore.activeTask}
                lastRun={ratCore.lastRun}
                runningHandoff={ratCore.runningHandoff}
                refreshing={ratCore.loadingStatus || ratCore.loadingQuota || loadingHealth}
                onRunHandoff={() => void submitPrompt('/handoff', [])}
                onRefresh={() => {
                  void refreshHealth();
                  void ratCore.refreshStatusAndVitals();
                }}
                onNewConversation={() => {
                  setWorkspace((prev) => createConversation(prev));
                  setSelectedTraceMessageId(null);
                  window.setTimeout(() => composerRef.current?.focus(), 20);
                }}
                onOpenVitals={() => openDrawer('vitals', { vitalsTab: 'vitals' })}
                onOpenAgentRun={() =>
                  openDrawer('vitals', { vitalsTab: 'agent', agentSubView: 'run' })
                }
              />

              {/* Single-Flow Coding & Orchestration Stream */}
              <main className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-b-[24px]">
                <ConversationView
                  projectName={activeProject.name}
                  messages={activeConversation.messages}
                  activeTask={ratCore.activeTask}
                  raceMode={raceMode}
                  selectedTraceMessageId={
                    activeDrawer === 'inspector' ? inspectedMessage?.id ?? null : null
                  }
                  onInspectMessage={(msgId) => {
                    setSelectedTraceMessageId(msgId);
                    setActiveDrawer('inspector');
                  }}
                  onSaveToNote={handleCreateNote}
                  onOpenPage={(docId, pageNumber, terms = []) =>
                    setPageReader({ docId, pageNumber, highlightTerms: terms })
                  }
                  onRunQuickPrompt={(prompt) => {
                    setSheetOpen(true);
                    void submitPrompt(prompt, []);
                  }}
                  onOpenPalette={() => openPalette('all')}
                  onToggleRaceMode={() => {
                    setRaceMode((prev) => {
                      const next = !prev;
                      showToast(
                        next
                          ? `Parallel --race armed (${raceLanes.join(' vs ')})`
                          : 'Parallel --race turned off'
                      );
                      return next;
                    });
                    window.setTimeout(() => composerRef.current?.focus(), 20);
                  }}
                  onOpenVitals={() => openDrawer('vitals', { vitalsTab: 'vitals' })}
                  onOpenKnowledge={(tab) =>
                    openDrawer('knowledge', { knowledgeTab: tab ?? 'documents' })
                  }
                  onCheckUndoPatch={(msgId, patch) => void handleCheckUndoPatch(msgId, patch)}
                  onApplyUndoPatch={(msgId, patch) => void handleApplyUndoPatch(msgId, patch)}
                  hasGeminiKey={Boolean(health?.hasGeminiKey)}
                  docCount={documents.length}
                />
              </main>
            </div>
          </div>
        )}

        {/* Always-Ready Floating Chuột Composer Dock */}
        <MessageComposer
          value={composerText}
          onChange={setComposerText}
          onSubmit={() => {
            setSheetOpen(true);
            handleComposerSubmit();
          }}
          onStopStreaming={handleStopStreaming}
          isBusy={isBusy}
          isStreaming={isStreaming}
          attachments={attachments}
          onAttachFiles={(files) => {
            void handleAttachFiles(files);
            flashMood('happy', 'files tucked in — ask Chuột anything about them!');
          }}
          onRemoveAttachment={(id) =>
            setAttachments((prev) => prev.filter((a) => a.id !== id))
          }
          routeHint={routeHint}
          companionLine={companionLine}
          onPokeChuot={handlePokeChuot}
          sheetOpen={sheetOpen}
          onToggleSheet={() => setSheetOpen((v) => !v)}
          theme={theme}
          onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
          raceMode={raceMode}
          raceLanes={raceLanes}
          runtimes={ratCore.status?.runtimes ?? []}
          onToggleRaceMode={() => {
            setRaceMode((prev) => {
              const next = !prev;
              showToast(
                next
                  ? `Parallel --race armed (${raceLanes.join(' vs ')})`
                  : 'Parallel --race turned off'
              );
              return next;
            });
          }}
          onToggleRaceLane={handleToggleRaceLane}
          activeDocLabel={activeDocLabel}
          onOpenPalette={() => openPalette('all')}
          textareaRef={composerRef}
        />
      </div>

      {/* Floating Left Notebook Pocket Drawer (Projects & Conversations) */}
      <WorkspaceSidebar
        open={activeDrawer === 'notebooks'}
        onClose={() => setActiveDrawer('none')}
        projects={workspace.projects}
        activeProject={activeProject}
        onSelectProject={(projectId) => {
          setWorkspace((prev) => switchProject(prev, projectId));
          setSelectedTraceMessageId(null);
          setSheetOpen(true);
        }}
        onCreateProject={(name) => {
          setWorkspace((prev) => createProject(prev, name));
          setSelectedTraceMessageId(null);
          setSheetOpen(true);
          showToast(`Created project "${name}"`);
        }}
        conversations={workspace.conversations}
        activeConversationId={activeConversation.id}
        onSelectConversation={(convId) => {
          setWorkspace((prev) => ({ ...prev, activeConversationId: convId }));
          setSelectedTraceMessageId(null);
          setSheetOpen(true);
        }}
        onCreateConversation={() => {
          setWorkspace((prev) => createConversation(prev));
          setSelectedTraceMessageId(null);
          setSheetOpen(true);
        }}
        onRenameConversation={(convId, title) => {
          setWorkspace((prev) => renameConversation(prev, convId, title));
        }}
        onArchiveConversation={(convId, archived) => {
          setWorkspace((prev) => setConversationArchived(prev, convId, archived));
          showToast(archived ? 'Conversation archived' : 'Conversation restored');
        }}
        onDeleteConversation={(convId) => {
          setWorkspace((prev) => deleteConversation(prev, convId));
          setSelectedTraceMessageId(null);
          showToast('Conversation deleted');
        }}
      />

      {/* Quiet Right Slide-In Drawer: Knowledge (Documents, Notes, Translate) */}
      <QuietSlideDrawer
        open={activeDrawer === 'knowledge'}
        title="knowledge"
        subtitle={`${documents.length} docs · ${notes.length} notes`}
        icon={<BookOpen className="h-4 w-4 text-[var(--accent)]" />}
        testId="knowledge-drawer"
        onClose={() => setActiveDrawer('none')}
      >
        <KnowledgeView
          activeTab={knowledgeTab}
          onChangeTab={setKnowledgeTab}
          documents={documents}
          uploading={uploadingDocs}
          uploadError={uploadError}
          onUploadFiles={(files) => void handleUploadDocuments(files)}
          onDeleteDocument={(docId) => {
            setDocuments((prev) => prev.filter((d) => d.id !== docId));
            if (pageReader?.docId === docId) setPageReader(null);
            showToast('Document removed from index');
          }}
          onOpenPage={(docId, pageNumber) =>
            setPageReader({ docId, pageNumber, highlightTerms: [] })
          }
          onAskAboutDocument={(doc) => {
            setActiveDrawer('none');
            setSheetOpen(true);
            setComposerText(`Summarize key points in ${doc.name}`);
            window.setTimeout(() => composerRef.current?.focus(), 20);
          }}
          notes={notes}
          onCreateNote={handleCreateNote}
          onUpdateNote={handleUpdateNote}
          onDeleteNote={handleDeleteNote}
          translateSource={translateSource}
          translateDirection={translateDirection}
          onChangeTranslateSource={setTranslateSource}
          onChangeTranslateDirection={setTranslateDirection}
          onTranslate={(text, dir) => handleRunTranslateTab(text, dir)}
          translateLoading={translateLoading}
          translateError={translateError}
          activeTranslation={activeTranslation}
          translateHistory={translateHistory}
          onSelectTranslationHistory={(rec) => {
            setActiveTranslation(rec);
            setTranslateDirection(rec.direction);
            setTranslateSource(rec.sourceText);
          }}
          onSaveTranslationToNotes={(rec) => {
            handleCreateNote(
              `Translation (${rec.direction.toUpperCase()})`,
              `${rec.translatedText}\n\n---\n\n> Source:\n> ${rec.sourceText}`,
              ['Translation']
            );
          }}
        />
      </QuietSlideDrawer>

      {/* Quiet Right Slide-In Drawer: Vitals, Run History & Evolve */}
      <QuietSlideDrawer
        open={activeDrawer === 'vitals'}
        title="vitals & history"
        subtitle="live quotas · worktree logs · evolve"
        icon={<Activity className="h-4 w-4 text-[var(--accent)]" />}
        testId="vitals-drawer"
        onClose={() => setActiveDrawer('none')}
      >
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--hairline)] px-4 py-2 sm:px-5">
          <div className="rat-nav-track inline-flex items-center gap-0.5 p-0.5">
            <button
              type="button"
              data-testid="vitals-drawer-tab-vitals"
              onClick={() => {
                setVitalsDrawerTab('vitals');
                void refreshHealth();
                void ratCore.refreshStatusAndVitals();
              }}
              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 font-hand text-[14.5px] leading-none transition-colors cursor-pointer ${
                vitalsDrawerTab === 'vitals'
                  ? 'bg-[var(--accent)] text-[var(--accent-fg)] shadow-xs'
                  : 'text-[var(--ink-secondary)] hover:text-[var(--ink)]'
              }`}
            >
              <Activity className="h-3.5 w-3.5" />
              <span>Vitals</span>
            </button>
            <button
              type="button"
              data-testid="vitals-drawer-tab-agent"
              onClick={() => {
                setVitalsDrawerTab('agent');
                void ratCore.refreshHistory();
              }}
              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 font-hand text-[14.5px] leading-none transition-colors cursor-pointer ${
                vitalsDrawerTab === 'agent'
                  ? 'bg-[var(--accent)] text-[var(--accent-fg)] shadow-xs'
                  : 'text-[var(--ink-secondary)] hover:text-[var(--ink)]'
              }`}
            >
              <Swords className="h-3.5 w-3.5" />
              <span>Workbench &amp; History</span>
            </button>
          </div>
        </div>

        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {vitalsDrawerTab === 'vitals' ? (
            <DiagnosticsView
              core={ratCore}
              health={health}
              loadingHealth={loadingHealth}
              onRefreshAll={() => {
                void refreshHealth();
                void ratCore.refreshStatusAndVitals();
              }}
              onSaveToNote={handleCreateNote}
            />
          ) : (
            <AgentWorkbench
              core={ratCore}
              onSaveToNote={handleCreateNote}
              onOpenDiagnostics={() => setVitalsDrawerTab('vitals')}
            />
          )}
        </div>
      </QuietSlideDrawer>

      {/* Floating Right Execution Transparency Inspector */}
      <ExecutionInspector
        open={activeDrawer === 'inspector'}
        onClose={() => setActiveDrawer('none')}
        message={inspectedMessage}
        status={ratCore.status}
        pinnedLane={ratCore.pinnedLane}
        rawPreview={ratCore.rawPreview}
        loadingRaw={ratCore.loadingRaw}
        onFetchRawLog={(taskId) => void ratCore.inspectRawLog(taskId)}
      />

      {/* Floating Document Page Reader Sheet */}
      {activeReaderDoc && pageReader && (
        <PageReaderPane
          document={activeReaderDoc}
          pageNumber={pageReader.pageNumber}
          highlightTerms={pageReader.highlightTerms}
          onChangePage={(pageNumber) =>
            setPageReader((prev) => (prev ? { ...prev, pageNumber } : null))
          }
          onClose={() => setPageReader(null)}
          onAskAboutPage={(doc, pageNum) => {
            setPageReader(null);
            setActiveDrawer('none');
            setSheetOpen(true);
            setComposerText(`What does ${doc.name} page ${pageNum} say about `);
            window.setTimeout(() => composerRef.current?.focus(), 20);
          }}
          onTranslatePage={(text, docName, pageNum) => {
            setPageReader(null);
            openDrawer('knowledge', { knowledgeTab: 'translate' });
            setTranslateSource(text);
            void handleRunTranslateTab(text, translateDirection, { docName, page: pageNum });
          }}
          onSaveExcerpt={(docName, pageNum, heading, text) => {
            handleCreateNote(heading, `> Source: ${docName} · p.${pageNum}\n\n${text}`, [
              'Excerpt',
            ]);
          }}
        />
      )}

      {/* Live Fuzzy ⌘K Command Palette */}
      <CommandPalette
        open={paletteOpen}
        initialScope={paletteScope}
        onClose={() => setPaletteOpen(false)}
        onExecute={handleExecutePaletteItem}
        projects={workspace.projects}
        activeProjectId={activeProject.id}
        conversations={workspace.conversations}
        activeConversationId={activeConversation.id}
        pinnedLane={ratCore.pinnedLane}
        status={ratCore.status}
        raceMode={raceMode}
        raceLanes={raceLanes}
        sheetOpen={sheetOpen}
        theme={theme}
        docCount={documents.length}
        noteCount={notes.length}
      />

      {/* Quiet Warm Paper Toast */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="rat-paper-sheet workspace-fade-in fixed bottom-5 right-5 z-50 rounded-full px-4 py-1.5 font-hand text-[15.5px] text-[var(--ink)]"
        >
          {toast}
        </div>
      )}
    </div>
  );
}
