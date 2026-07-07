import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  BookOpen,
  ChevronDown,
  Folder,
  Moon,
  Search,
  Sun,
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
  type WorkspaceSection,
  type WorkspaceSnapshot,
} from './engine/workspaceStore';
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
import { QuickHelpModal } from './components/QuickHelpModal';
import { BotanicalDeskBackdrop } from './components/BotanicalDeskBackdrop';
import { resolveShowWallpaper } from './engine/shellEnv';
import type { ChuotMood } from './components/ChuotMark';

const CHUOT_POKE_LINES = [
  'ears perked! what are we building next?',
  'ready when you are — try /rat status or drop a file.',
  'local-first and listening quietly.',
  'need a second opinion? try Agent Workbench or /vitals.',
];

const NAV_ITEMS: Array<{
  id: WorkspaceSection;
  label: string;
  icon: typeof Search;
}> = [
  { id: 'workspace', label: 'Workspace', icon: Search },
  { id: 'agent', label: 'Agent', icon: Swords },
  { id: 'knowledge', label: 'Knowledge', icon: BookOpen },
  { id: 'diagnostics', label: 'Vitals', icon: Activity },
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

function computeRouteHint(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  if (/^\/handoff\b/i.test(trimmed)) return 'rat_core · handoff';
  if (/^\/vitals\b/i.test(trimmed)) return 'diagnostics · vitals';
  if (/^\/evolve\b/i.test(trimmed)) return 'workbench · evolve';
  if (/^\/history\b/i.test(trimmed)) return 'workbench · history';
  if (/^\/race\b/i.test(trimmed)) return 'workbench · race';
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

  // Layout overlays (opens folded as the calm centered Chuột companion; unfolds on submit or click)
  const [sheetOpen, setSheetOpen] = useState(false);
  const showWallpaper = useMemo(() => resolveShowWallpaper(), []);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [quickHelpOpen, setQuickHelpOpen] = useState(false);
  const [activeSection, setActiveSection] = useState<WorkspaceSection>('workspace');
  const [knowledgeTab, setKnowledgeTab] = useState<KnowledgeSubTab>('documents');

  // Companion mood & quiet whisper line
  const [pokeIndex, setPokeIndex] = useState(0);
  const [companionNote, setCompanionNote] = useState<string | null>(null);
  const [chuotMood, setChuotMood] = useState<ChuotMood>('idle');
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

  const flashMood = useCallback((mood: ChuotMood, line?: string, durationMs = 2600) => {
    setChuotMood(mood);
    if (line) setCompanionNote(line);
    if (moodTimerRef.current) {
      window.clearTimeout(moodTimerRef.current);
    }
    moodTimerRef.current = window.setTimeout(() => {
      setChuotMood('idle');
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

  const routeHint = useMemo(() => computeRouteHint(composerText), [composerText]);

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

  // Main message submission & real routing pipeline
  const submitPrompt = useCallback(
    async (rawText: string, attachedItems: MessageAttachment[] = []) => {
      const trimmed = rawText.trim();
      if (!trimmed && attachedItems.length === 0) return;
      if (isBusy) return;

      // Direct view shortcuts that navigate immediately
      if (/^\/vitals\b/i.test(trimmed)) {
        setActiveSection('diagnostics');
        void refreshHealth();
        void ratCore.refreshStatusAndVitals();
        return;
      }
      if (/^\/history\b/i.test(trimmed)) {
        setActiveSection('agent');
        ratCore.setActiveSubView('history');
        void ratCore.refreshHistory();
        return;
      }
      if (/^\/evolve\b/i.test(trimmed)) {
        setActiveSection('agent');
        ratCore.setActiveSubView('evolve');
        void ratCore.refreshEvolve();
        return;
      }
      if (/^\/race(?:\s|$)/i.test(trimmed)) {
        setActiveSection('agent');
        ratCore.setActiveSubView('run');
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

      setActiveSection('workspace');
      setIsBusy(true);
      const startedAt = performance.now();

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
          setActiveSection('knowledge');
          setKnowledgeTab('notes');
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
          setActiveSection('knowledge');
          setKnowledgeTab('translate');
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
        const resp = await fetch('/api/chat/stream', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            message: trimmed || 'Inspect the attached file(s) and summarize key findings.',
            history: historyPayload,
            projectName: activeProject.name,
            docNames: documents.map((d) => d.name),
            images: imagePayload,
            textExcerpts: excerptPayload,
          }),
        });

        if (!resp.ok) {
          const errBody = (await resp.json().catch(() => ({}))) as { error?: string; code?: string };
          const elapsed = Number(((performance.now() - startedAt) / 1000).toFixed(2));
          const isUnconfigured = resp.status === 503 || errBody.code === 'NO_GEMINI_KEY';
          const honestReply = isUnconfigured
            ? [
                'Streaming chat requires `GEMINI_API_KEY` on the server, which is currently not configured.',
                '',
                'Local deterministic workflows are active right now:',
                '- Run `/rat status`, `/rat doctor`, or `/rat search <terms>` for local CLI & index queries.',
                '- Prefix with `agent: <task>` to package a `case_brief` and verify through the harness.',
                '- Prefix with `ghi chú: <text>` to save Markdown notes, or upload PDFs/Markdown into **Knowledge** for offline hybrid search.',
                '- Open **Diagnostics** to inspect local agent runtimes, quotas, and session vitals.',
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
        let streamModel = health?.model || 'gemini';

        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split('\n\n');
          buffer = frames.pop() ?? '';

          for (const frame of frames) {
            const line = frame
              .split('\n')
              .find((l) => l.startsWith('data:'));
            if (!line) continue;
            const rawJson = line.slice(5).trim();
            if (!rawJson) continue;
            try {
              const event = JSON.parse(rawJson) as {
                delta?: string;
                done?: boolean;
                model?: string;
                error?: string;
              };
              if (event.error) {
                throw new Error(event.error);
              }
              if (event.model) {
                streamModel = event.model;
              }
              if (event.delta) {
                accumulated += event.delta;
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
      handleCreateNote,
      health,
      isBusy,
      notes,
      patchMessageInConversation,
      ratCore,
      refreshHealth,
    ]
  );

  const handleComposerSubmit = useCallback(() => {
    const text = composerText;
    const atts = attachments;
    setComposerText('');
    setAttachments([]);
    void submitPrompt(text, atts);
  }, [attachments, composerText, submitPrompt]);

  // Global keyboard shortcuts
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
        setActiveSection('workspace');
        window.setTimeout(() => composerRef.current?.focus(), 20);
        return;
      }

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        setSidebarOpen((v) => !v);
        return;
      }

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'i') {
        e.preventDefault();
        setInspectorOpen((v) => !v);
        return;
      }

      if (e.key === '?' && !isEditing && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        setQuickHelpOpen((v) => !v);
        return;
      }

      if (e.key === 'Escape') {
        if (quickHelpOpen) {
          setQuickHelpOpen(false);
        } else if (pageReader) {
          setPageReader(null);
        } else if (sidebarOpen) {
          setSidebarOpen(false);
        } else if (inspectorOpen) {
          setInspectorOpen(false);
        }
      }
    }

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [inspectorOpen, pageReader, quickHelpOpen, sidebarOpen]);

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
    if (isBusy) return 'Chuột is working through your request…';
    if (companionNote) return companionNote;
    if (attachments.length > 0) {
      return `${attachments.length} file${attachments.length === 1 ? '' : 's'} ready — ask Chuột anything!`;
    }
    if (documents.length > 0) {
      return `document tools are ready for ${documents[0].name} — ask Chuột now.`;
    }
    if (activeConversation.messages.length > 0) {
      return 'what should we explore or verify next?';
    }
    return 'what are we building today? ask Chuột or drop a file.';
  }, [activeConversation.messages.length, attachments.length, companionNote, documents, isBusy]);

  const activeDocLabel = useMemo(() => {
    if (attachments.length > 0) return `file: ${attachments[0].name}`;
    if (documents.length > 0) return `doc: ${documents[0].name}`;
    return null;
  }, [attachments, documents]);

  function handleSelectSection(sec: WorkspaceSection) {
    setSheetOpen(true);
    setActiveSection(sec);
    if (sec === 'diagnostics') {
      void refreshHealth();
      void ratCore.refreshStatusAndVitals();
    } else if (sec === 'agent') {
      void ratCore.refreshStatusAndVitals();
    }
  }

  return (
    <div
      className={`relative flex min-h-screen w-screen flex-col items-center justify-center overflow-x-hidden px-3 py-6 text-[var(--ink)] sm:px-6 sm:py-10 ${
        showWallpaper ? 'rat-desk-backdrop' : 'bg-transparent'
      }`}
    >
      {showWallpaper && <BotanicalDeskBackdrop theme={theme} />}

      {/* Compact Centered Floating Handmade Widget Stack */}
      <div
        className={`relative z-10 flex w-full flex-col gap-4 transition-[max-width] duration-200 ease-out ${
          sheetOpen ? 'max-w-[780px]' : 'max-w-[650px]'
        }`}
      >
        {/* Top Unfolded Warm Paper Sheet (cleanly foldable!) */}
        {sheetOpen && (
          <div className="rat-sheet-unfold relative">
            {/* Subtle tucked back-sheet slip */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute -bottom-2 -right-1.5 left-2.5 top-2 rounded-[26px] border border-[var(--border-ink)]/40 bg-[var(--bg-surface)]/55"
            />
            <div
              data-testid="rat-unfolded-sheet"
              className="rat-sheet relative z-10 flex max-h-[72vh] flex-col"
            >
              {/* Compact Handmade Header — rat desk · inline mode pills · Sun/Moon · library & fold */}
              <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-t-[24px] px-4 pt-3 pb-2.5 sm:flex-nowrap sm:px-5">
                <button
                  type="button"
                  onClick={() => handleSelectSection('workspace')}
                  className="order-1 inline-flex shrink-0 items-center gap-1.5 transition-opacity hover:opacity-80 cursor-pointer sm:order-none"
                  title="Workspace"
                >
                  <span className="font-hand text-[24px] leading-none text-[var(--ink)]">
                    rat desk
                  </span>
                  <span className="hidden rounded-full border border-[var(--border-ink)] bg-[var(--sticker)] px-2 py-0.5 font-hand text-[12px] leading-none text-[var(--ink-secondary)] md:inline-block">
                    by chuột
                  </span>
                </button>

                {/* Compact Inline Mode Navigation Track */}
                <nav
                  aria-label="Primary workspace navigation"
                  className="rat-nav-track order-3 flex w-full items-center justify-between gap-0.5 p-0.5 sm:order-none sm:w-auto sm:justify-start"
                >
                  {NAV_ITEMS.map((item) => {
                    const active = activeSection === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        data-testid={`nav-${item.id}`}
                        aria-current={active ? 'page' : undefined}
                        onClick={() => handleSelectSection(item.id)}
                        className={`flex-1 rounded-full px-2.5 py-1 text-center font-hand text-[14.5px] leading-none transition-colors whitespace-nowrap cursor-pointer sm:flex-none sm:px-3 ${
                          active
                            ? 'bg-[var(--accent)] text-[var(--accent-fg)] shadow-xs'
                            : 'text-[var(--ink-secondary)] hover:text-[var(--ink)]'
                        }`}
                      >
                        {item.label}
                      </button>
                    );
                  })}
                </nav>

                {/* Right: Sun/Moon pill · library (N) · fold */}
                <div className="order-2 flex shrink-0 items-center gap-1.5 sm:order-none">
                  <button
                    type="button"
                    data-testid="theme-toggle"
                    onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
                    aria-label={
                      theme === 'light'
                        ? 'Switch to Lantern Evening dark theme'
                        : 'Switch to Linen Paper light theme'
                    }
                    title={
                      theme === 'light'
                        ? 'Linen Paper (switch to Lantern)'
                        : 'Lantern Evening (switch to Linen)'
                    }
                    className="inline-flex shrink-0 items-center gap-0.5 rounded-full border border-[var(--border-ink)] bg-[var(--sticker)] p-0.5 transition-colors hover:border-[var(--line)] cursor-pointer"
                  >
                    <span
                      className={`inline-flex h-5.5 w-5.5 items-center justify-center rounded-full transition-colors ${
                        theme === 'light'
                          ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                          : 'text-[var(--muted)]'
                      }`}
                    >
                      <Sun className="h-3 w-3" />
                    </span>
                    <span
                      className={`inline-flex h-5.5 w-5.5 items-center justify-center rounded-full transition-colors ${
                        theme === 'dark'
                          ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                          : 'text-[var(--muted)]'
                      }`}
                    >
                      <Moon className="h-3 w-3" />
                    </span>
                  </button>

                  <button
                    type="button"
                    data-testid="toggle-sidebar-btn"
                    onClick={() => setSidebarOpen((v) => !v)}
                    aria-expanded={sidebarOpen}
                    aria-label="Open notebooks and projects"
                    title={`${activeProject.name} · Projects & threads (⌘B)`}
                    className="inline-flex h-7 items-center gap-1 rounded-full border border-[var(--border-ink)] bg-[var(--sticker)] px-2.5 text-[12px] text-[var(--ink-secondary)] transition-colors hover:border-[var(--line)] hover:text-[var(--ink)] cursor-pointer"
                  >
                    <Folder className="h-3.5 w-3.5 text-[var(--accent)]" />
                    <span className="font-mono-tabular text-[11px]">
                      {activeProjectConversationsCount}
                    </span>
                  </button>

                  <button
                    type="button"
                    data-testid="header-fold-btn"
                    onClick={() => setSheetOpen(false)}
                    title="Fold sheet"
                    className="inline-flex h-7 items-center gap-1 rounded-full border border-[var(--border-ink)] bg-[var(--sticker)] px-2.5 font-hand text-[14px] leading-none text-[var(--ink-secondary)] transition-colors hover:border-[var(--line)] hover:text-[var(--ink)] cursor-pointer"
                  >
                    <ChevronDown className="h-3.5 w-3.5" />
                    <span className="hidden sm:inline">fold</span>
                  </button>
                </div>
              </header>

              {/* Quiet Status Bar with Context Health stepped meter & live race verification pulse */}
              <QuietStatusBar
                pinnedLane={ratCore.pinnedLane}
                onChangeLane={ratCore.setPinnedLane}
                status={ratCore.status}
                contextHealth={contextHealth}
                activeTask={ratCore.activeTask}
                lastRun={ratCore.lastRun}
                runningHandoff={ratCore.runningHandoff}
                refreshing={ratCore.loadingStatus || loadingHealth}
                onRunHandoff={() => void submitPrompt('/handoff', [])}
                onRefresh={() => {
                  void refreshHealth();
                  void ratCore.refreshStatusAndVitals();
                }}
                onNewConversation={() => {
                  setWorkspace((prev) => createConversation(prev));
                  setSelectedTraceMessageId(null);
                  setActiveSection('workspace');
                  window.setTimeout(() => composerRef.current?.focus(), 20);
                }}
                onOpenVitals={() => handleSelectSection('diagnostics')}
                onOpenAgentRun={() => {
                  setActiveSection('agent');
                  ratCore.setActiveSubView('run');
                }}
              />

            {/* Active View Body inside Unified Paper Sheet */}
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-b-[24px]">
              {activeSection === 'workspace' && (
                <main className="flex min-h-0 flex-1 flex-col overflow-hidden">
                  <ConversationView
                    projectName={activeProject.name}
                    messages={activeConversation.messages}
                    selectedTraceMessageId={inspectorOpen ? inspectedMessage?.id ?? null : null}
                    onInspectMessage={(msgId) => {
                      setSelectedTraceMessageId(msgId);
                      setInspectorOpen(true);
                    }}
                    onSaveToNote={handleCreateNote}
                    onOpenPage={(docId, pageNumber, terms = []) =>
                      setPageReader({ docId, pageNumber, highlightTerms: terms })
                    }
                    onRunQuickPrompt={(prompt) => {
                      setSheetOpen(true);
                      void submitPrompt(prompt, []);
                    }}
                    onOpenWorkbench={() => handleSelectSection('agent')}
                    onOpenKnowledge={(tab) => {
                      if (tab) setKnowledgeTab(tab);
                      handleSelectSection('knowledge');
                    }}
                    hasGeminiKey={Boolean(health?.hasGeminiKey)}
                    docCount={documents.length}
                  />
                </main>
              )}

              {activeSection === 'agent' && (
                <AgentWorkbench
                  core={ratCore}
                  onSaveToNote={handleCreateNote}
                  onOpenDiagnostics={() => handleSelectSection('diagnostics')}
                />
              )}

              {activeSection === 'knowledge' && (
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
                    setActiveSection('workspace');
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
              )}

              {activeSection === 'diagnostics' && (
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
              )}
            </div>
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
          chuotMood={chuotMood}
          onPokeChuot={handlePokeChuot}
          sheetOpen={sheetOpen}
          onToggleSheet={() => setSheetOpen((v) => !v)}
          theme={theme}
          onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
          activeDocLabel={activeDocLabel}
          onOpenShortcuts={() => setQuickHelpOpen(true)}
          textareaRef={composerRef}
        />
      </div>

      {/* Floating Left Notebook Pocket Drawer (Projects & Conversations) */}
      <WorkspaceSidebar
        open={sidebarOpen}
        onClose={() => setSidebarOpen(false)}
        projects={workspace.projects}
        activeProject={activeProject}
        onSelectProject={(projectId) => {
          setWorkspace((prev) => switchProject(prev, projectId));
          setSelectedTraceMessageId(null);
        }}
        onCreateProject={(name) => {
          setWorkspace((prev) => createProject(prev, name));
          setActiveSection('workspace');
          setSelectedTraceMessageId(null);
          showToast(`Created project "${name}"`);
        }}
        conversations={workspace.conversations}
        activeConversationId={activeConversation.id}
        onSelectConversation={(convId) => {
          setWorkspace((prev) => ({ ...prev, activeConversationId: convId }));
          setActiveSection('workspace');
          setSelectedTraceMessageId(null);
        }}
        onCreateConversation={() => {
          setWorkspace((prev) => createConversation(prev));
          setActiveSection('workspace');
          setSelectedTraceMessageId(null);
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

      {/* Floating Right Execution Transparency Inspector */}
      <ExecutionInspector
        open={inspectorOpen}
        onClose={() => setInspectorOpen(false)}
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
            setActiveSection('workspace');
            setComposerText(`What does ${doc.name} page ${pageNum} say about `);
            window.setTimeout(() => composerRef.current?.focus(), 20);
          }}
          onTranslatePage={(text, docName, pageNum) => {
            setPageReader(null);
            setActiveSection('knowledge');
            setKnowledgeTab('translate');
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

      {/* Floating Keyboard Shortcuts Modal */}
      <QuickHelpModal open={quickHelpOpen} onClose={() => setQuickHelpOpen(false)} />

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
