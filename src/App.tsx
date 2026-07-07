import { useCallback, useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { Check, ChevronDown, Loader2, Upload } from 'lucide-react';
import type {
  ActiveRoute,
  AgentToolStep,
  DeskResult,
  DeskVisibility,
  Mood,
  PageReaderState,
  SearchHit,
  SmartNote,
  StepState,
  SuggestedModuleAction,
  TranslationRecord,
  WorkspaceDocument,
  WorkspaceTab,
} from './types';
import { hybridSearchPages, verifyAnswerAgainstEvidence } from './engine/hybridSearch';
import { routeInput } from './engine/goalRouter';
import { getExtension } from './engine/extensions';
import type { ExtensionRunResult } from './engine/extensions';
import './engine/quizExtension';
import './engine/harnessExtension';
import './engine/libraryExtension';
import { executeSlashCommandWithBridge } from './engine/slashCommands';
import { isDesktopShell, resolveShowWallpaper } from './engine/shellEnv';
import { formatTranslationSourceLabel, requestTranslation } from './engine/translateBridge';
import { formatQaSourceLabel, requestDocumentAnswer } from './engine/qaBridge';
import { parseUploadedFile } from './engine/pdfParser';
import { MoodBackdrop } from './components/MoodBackdrop';
import {
  DoodleDeskIcon,
  DoodleLibraryIcon,
  DoodleMoonIcon,
  DoodleNotesIcon,
  DoodleQuizIcon,
  DoodleSunIcon,
  DoodleTranslateIcon,
} from './components/DoodleIcons';
import { DocumentSidebar } from './components/DocumentSidebar';
import { ChuotCard } from './components/ChuotCard';
import { DeskComposer } from './components/DeskComposer';
import { PageReaderPane } from './components/PageReaderPane';
import { TranslateWorkspace } from './components/TranslateWorkspace';
import { ExtensionHost } from './components/ExtensionHost';
import { NotesWorkspace } from './components/NotesWorkspace';
import { DebugLabDrawer } from './components/DebugLabDrawer';
import { QuickHelpModal } from './components/QuickHelpModal';
import { CornerPeekCompanion } from './components/CornerPeekCompanion';
import { PreviewWallpaperStage } from './components/PreviewWallpaperStage';
import {
  createInitialCompanionState,
  isCompactCornerMode,
  transitionCompanionState,
  type CompanionPresenceState,
  type CompanionState,
  type StageObstacle,
  type StageRect,
} from './engine/companionState';
import { PREVIEW_SAMPLE_DOCS } from './data/previewSampleDocs';

const STORAGE_DOCS_KEY = 'rat_desk_custom_docs_v1';
const STORAGE_NOTES_KEY = 'rat_desk_notes_v1';
const STORAGE_MOOD_KEY = 'rat_desk_mood_v2';
const STORAGE_CALM_KEY = 'rat_desk_calm_v1';
const SESSION_DEBUG_KEY = 'rat_desk_debug_v1';

const IDLE_STEPS: StepState = { find: '', check: '', quote: '' };
const SEARCH_ONLY_STEPS: StepState = { find: 'done', check: '', quote: '' };
const DONE_STEPS: StepState = { find: 'done', check: 'done', quote: 'done' };

function stepsForDeskResult(res: DeskResult | undefined): StepState {
  if (!res) return IDLE_STEPS;
  if (res.kind === 'answer') return DONE_STEPS;
  if (res.kind === 'search') return SEARCH_ONLY_STEPS;
  if (res.kind === 'missed') return { find: 'missed', check: '', quote: '' };
  return IDLE_STEPS;
}

function detectInitialDebugMode(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const params = new URLSearchParams(window.location.search);
    const param = params.get('debug');
    if (param === '1' || param === 'true' || window.location.hash === '#debug') {
      window.sessionStorage.setItem(SESSION_DEBUG_KEY, '1');
      return true;
    }
    if (param === '0' || param === 'false') {
      window.sessionStorage.removeItem(SESSION_DEBUG_KEY);
      return false;
    }
    return window.sessionStorage.getItem(SESSION_DEBUG_KEY) === '1';
  } catch {
    return false;
  }
}

const POKE_LINES: Record<1 | 2 | 3, string> = {
  1: 'hửm? cần Chuột mở công cụ nào nè?',
  2: 'ối! giật cả mình luôn đó!',
  3: 'chóng mặt quá… nhắn lệnh đi nào!',
};

function loadStoredJson<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

const MODE_STICKERS: Array<{
  id: WorkspaceTab;
  label: string;
  sub: string;
  tilt: string;
  renderIcon: () => React.ReactNode;
}> = [
  {
    id: 'desk',
    label: 'hỏi đáp',
    sub: 'desk',
    tilt: '-rotate-[1.5deg]',
    renderIcon: () => <DoodleDeskIcon className="h-6 w-6" />,
  },
  {
    id: 'translate',
    label: 'dịch thuật',
    sub: 'en↔vi',
    tilt: 'rotate-[1deg]',
    renderIcon: () => <DoodleTranslateIcon className="h-6 w-6" />,
  },
  {
    id: 'extension',
    label: 'tiện ích',
    sub: 'ext',
    tilt: '-rotate-[1deg]',
    renderIcon: () => <DoodleQuizIcon className="h-6 w-6" />,
  },
  {
    id: 'notes',
    label: 'sổ tay',
    sub: 'notes',
    tilt: 'rotate-[1.5deg]',
    renderIcon: () => <DoodleNotesIcon className="h-6 w-6" />,
  },
];

export default function App() {
  const [mood, setMood] = useState<Mood>(() => {
    const saved = loadStoredJson<string>(STORAGE_MOOD_KEY, 'linen');
    return saved === 'lantern' ? 'lantern' : 'linen';
  });
  const [moodFlashKey, setMoodFlashKey] = useState(0);
  const [calm, setCalm] = useState<boolean>(() =>
    loadStoredJson<boolean>(
      STORAGE_CALM_KEY,
      typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
    )
  );
  const [desktopShell] = useState<boolean>(() => isDesktopShell());
  const [showWallpaper, setShowWallpaper] = useState<boolean>(() => resolveShowWallpaper());
  const [debugMode, setDebugMode] = useState<boolean>(() => detectInitialDebugMode());
  const [debugSlowMo, setDebugSlowMo] = useState(false);
  const [quickHelpOpen, setQuickHelpOpen] = useState(false);

  // Companion placement state machine (desk_center | corner_peek | behind_window | smart_dodge)
  const [companionState, setCompanionState] = useState<CompanionState>(() =>
    createInitialCompanionState()
  );
  const [mockWindowVisible, setMockWindowVisible] = useState(false);
  const [mockWindowTitle, setMockWindowTitle] = useState('Keynote — Slides.key');
  const [mockWindowRect, setMockWindowRect] = useState<StageRect>({
    x: 340,
    y: 180,
    width: 360,
    height: 210,
  });
  const nudgeCounterRef = useRef(0);

  // Chat-first default: start in 'whisper' ("Ask RAT" box only!) and unfold modular sheets on demand
  const [deskVisibility, setDeskVisibility] = useState<DeskVisibility>('whisper');
  const [activeRoute, setActiveRoute] = useState<ActiveRoute | null>(null);
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('desk');
  const [toolSteps, setToolSteps] = useState<AgentToolStep[]>([]);
  const [documents, setDocuments] = useState<WorkspaceDocument[]>(() =>
    loadStoredJson<WorkspaceDocument[]>(STORAGE_DOCS_KEY, [])
  );
  const [selectedDocId, setSelectedDocId] = useState<string | null>(null);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [windowDragActive, setWindowDragActive] = useState(false);

  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const hiddenUploadInputRef = useRef<HTMLInputElement>(null);

  // Playful 3-stage Chuột poke state (ROADMAP 4.2)
  const [pokeStage, setPokeStage] = useState<0 | 1 | 2 | 3>(0);
  const [pokeBurstKey, setPokeBurstKey] = useState(0);
  const pokeTimerRef = useRef<number | null>(null);

  // Desk state & navigation stack
  const [deskHistory, setDeskHistory] = useState<DeskResult[]>([]);
  const [steps, setSteps] = useState<StepState>({ find: '', check: '', quote: '' });
  const [voiceLine, setVoiceLine] = useState('');
  const [isTypingVoice, setIsTypingVoice] = useState(false);
  const [isWorking, setIsWorking] = useState(false);
  const [composerText, setComposerText] = useState('');
  const [copiedAnswer, setCopiedAnswer] = useState(false);
  const composerInputRef = useRef<HTMLInputElement>(null);
  const runIdRef = useRef(0);

  // Slide-over Page Reader
  const [pageReader, setPageReader] = useState<PageReaderState | null>(null);

  // Translate state
  const [translateSource, setTranslateSource] = useState('');
  const [translateDirection, setTranslateDirection] = useState<'en-vi' | 'vi-en'>('en-vi');
  const [translateLoading, setTranslateLoading] = useState(false);
  const [translateError, setTranslateError] = useState<string | null>(null);
  const [translateHistory, setTranslateHistory] = useState<TranslationRecord[]>([]);
  const [activeTranslation, setActiveTranslation] = useState<TranslationRecord | null>(null);

  // Dynamic extension host state
  const [activeExtensionId, setActiveExtensionId] = useState<string>('quiz');
  const [extensionResult, setExtensionResult] = useState<ExtensionRunResult | null>(null);
  const [extensionLoading, setExtensionLoading] = useState(false);
  const [extensionError, setExtensionError] = useState<string | null>(null);

  // Notes state
  const [notes, setNotes] = useState<SmartNote[]>(() =>
    loadStoredJson<SmartNote[]>(STORAGE_NOTES_KEY, [])
  );
  const [savedResultIds, setSavedResultIds] = useState<Set<string>>(new Set());

  const currentResult = deskHistory[deskHistory.length - 1] ?? null;
  const selectedDoc = documents.find((d) => d.id === selectedDocId) ?? null;
  const hasActiveSheet =
    activeRoute !== null ||
    deskHistory.length > 0 ||
    activeTab !== 'desk' ||
    activeTranslation !== null ||
    extensionResult !== null;

  const handleChangeMood = useCallback(
    (nextMood: Mood) => {
      if (nextMood === mood) return;
      setMood(nextMood);
      if (!calm) {
        setMoodFlashKey((k) => k + 1);
      }
    },
    [mood, calm]
  );

  const handlePokeMascot = useCallback(() => {
    setPokeStage((prev) => {
      const next = (prev >= 3 ? 1 : prev + 1) as 1 | 2 | 3;
      setVoiceLine(POKE_LINES[next]);
      setIsTypingVoice(false);
      return next;
    });
    setPokeBurstKey((k) => k + 1);
    if (pokeTimerRef.current) {
      window.clearTimeout(pokeTimerRef.current);
    }
    pokeTimerRef.current = window.setTimeout(() => {
      setPokeStage(0);
    }, 1600);
  }, []);

  // Sync mood & calm attributes to <html> and desk state to <body>
  useEffect(() => {
    document.documentElement.dataset.mood = mood;
    try {
      window.localStorage.setItem(STORAGE_MOOD_KEY, JSON.stringify(mood));
    } catch {
      // ignore
    }
  }, [mood]);

  useEffect(() => {
    document.documentElement.classList.toggle('calm', calm);
    try {
      window.localStorage.setItem(STORAGE_CALM_KEY, JSON.stringify(calm));
    } catch {
      // ignore
    }
  }, [calm]);

  useEffect(() => {
    document.documentElement.dataset.wallpaper = showWallpaper ? 'on' : 'off';
    document.documentElement.dataset.desktopShell = desktopShell ? 'true' : 'false';
  }, [showWallpaper, desktopShell]);

  useEffect(() => {
    document.documentElement.classList.toggle('debug-slowmo', debugMode && debugSlowMo);
    try {
      if (debugMode) {
        window.sessionStorage.setItem(SESSION_DEBUG_KEY, '1');
      } else {
        window.sessionStorage.removeItem(SESSION_DEBUG_KEY);
      }
    } catch {
      // ignore
    }
  }, [debugMode, debugSlowMo]);

  useEffect(() => {
    const state = isWorking
      ? 'working'
      : currentResult?.kind === 'missed'
        ? 'missed'
        : 'done';
    document.body.dataset.deskState = state;
  }, [isWorking, currentResult?.kind]);

  // Persist custom documents & notes
  useEffect(() => {
    try {
      const customDocs = documents.filter((d) => !d.isSeeded);
      window.localStorage.setItem(STORAGE_DOCS_KEY, JSON.stringify(customDocs));
    } catch {
      // ignore quota errors
    }
  }, [documents]);

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_NOTES_KEY, JSON.stringify(notes));
    } catch {
      // ignore
    }
  }, [notes]);

  const sleep = useCallback(
    (ms: number) =>
      new Promise<void>((resolve) => window.setTimeout(resolve, calm ? Math.min(ms, 25) : ms)),
    [calm]
  );

  const sayVoice = useCallback(
    async (text: string, myRun: number) => {
      if (calm) {
        if (myRun === runIdRef.current) {
          setVoiceLine(text);
          setIsTypingVoice(false);
        }
        return;
      }
      setIsTypingVoice(true);
      setVoiceLine('');
      for (let i = 1; i <= text.length; i += 1) {
        if (myRun !== runIdRef.current) return;
        setVoiceLine(text.slice(0, i));
        await new Promise<void>((resolve) => window.setTimeout(resolve, 16));
      }
      if (myRun === runIdRef.current) {
        setIsTypingVoice(false);
      }
    },
    [calm]
  );

  const pushDeskResult = useCallback((res: DeskResult) => {
    setDeskHistory((prev) => [...prev.slice(-9), res]);
  }, []);

  const handleOpenPage = useCallback(
    (docId: string, pageNumber: number, terms: string[] = []) => {
      setPageReader({ docId, pageNumber, highlightTerms: terms });
    },
    []
  );

  const handleUploadFiles = useCallback(async (files: FileList) => {
    setUploading(true);
    setUploadError(null);
    setToolSteps([{ id: 'ingest', tool: 'file_ingest', label: 'đọc & lập chỉ mục tệp', status: 'running' }]);
    try {
      const parsed: WorkspaceDocument[] = [];
      for (const file of Array.from(files)) {
        const doc = await parseUploadedFile(file);
        parsed.push(doc);
      }
      if (parsed.length > 0) {
        const nextDocs = [...parsed, ...documents];
        setDocuments(nextDocs);
        setSelectedDocId(parsed[0].id);
        setActiveExtensionId('library');
        const libExt = getExtension('library');
        if (libExt) {
          void libExt
            .run('library', { documents: nextDocs, selectedDocId: parsed[0].id, notes })
            .then((res) => setExtensionResult(res))
            .catch(() => {});
        }
        setDeskVisibility('full');
        setActiveTab('desk');
        setVoiceLine(`đã bật công cụ tài liệu cho ${parsed[0].name}, hỏi Chuột ngay nhé.`);
        setToolSteps([
          { id: 'ingest', tool: 'doc_library', label: `${parsed[0].name}`, status: 'done' },
          { id: 'ready', tool: 'hybrid_index', label: `${parsed[0].pages.length} trang sẵn sàng`, status: 'done' },
        ]);
        setPageReader({
          docId: parsed[0].id,
          pageNumber: parsed[0].pages[0]?.pageNumber ?? 1,
          highlightTerms: [],
        });
      }
    } catch (err) {
      setToolSteps([{ id: 'ingest', tool: 'doc_library', label: 'không đọc được tệp', status: 'missed' }]);
      setUploadError(
        err instanceof Error ? `Không đọc được tệp: ${err.message}` : 'Không thể đọc tệp vừa chọn.'
      );
    } finally {
      setUploading(false);
    }
  }, [documents, notes]);

  const handleTranslate = useCallback(
    async (
      text: string,
      direction: 'en-vi' | 'vi-en',
      meta?: { docName?: string; page?: number }
    ) => {
      setTranslateLoading(true);
      setTranslateError(null);
      setToolSteps([
        { id: 'route', tool: 'intent_router', label: 'chọn dịch thuật', status: 'done' },
        {
          id: 'tr',
          tool: 'translate_card',
          label: direction === 'en-vi' ? 'Anh → Việt' : 'Việt → Anh',
          status: 'running',
        },
      ]);
      try {
        const record = await requestTranslation({
          text,
          direction,
          docName: meta?.docName,
          page: meta?.page,
        });
        setActiveTranslation(record);
        setTranslateHistory((prev) => [record, ...prev.slice(0, 14)]);
        const sourceLabel = formatTranslationSourceLabel(record.source);
        setToolSteps([
          { id: 'route', tool: 'intent_router', label: 'chọn dịch thuật', status: 'done' },
          {
            id: 'tr',
            tool: 'translate_card',
            label:
              record.glossary.length > 0
                ? `${sourceLabel} · ${record.glossary.length} thuật ngữ`
                : sourceLabel,
            status: 'done',
          },
        ]);
      } catch (err) {
        setToolSteps([
          { id: 'route', tool: 'intent_router', label: 'chọn dịch thuật', status: 'done' },
          { id: 'tr', tool: 'translate_card', label: 'chưa dịch được', status: 'missed' },
        ]);
        setTranslateError(err instanceof Error ? err.message : 'Không thể dịch văn bản.');
      } finally {
        setTranslateLoading(false);
      }
    },
    []
  );

  const handleRunExtension = useCallback(
    async (extensionId: string, rawInput: string, overrideDocId?: string | null) => {
      const ext = getExtension(extensionId);
      setActiveExtensionId(extensionId);
      setActiveTab('extension');
      if (!ext) {
        setExtensionError(`Không tìm thấy tiện ích "${extensionId}".`);
        return;
      }

      const effectiveDocId = overrideDocId !== undefined ? overrideDocId : selectedDocId;
      setExtensionLoading(true);
      setExtensionError(null);
      setVoiceLine(`đang mở tiện ích ${ext.label}…`);
      setToolSteps([
        { id: 'route', tool: 'intent_router', label: `tiện ích: ${ext.label}`, status: 'done' },
        { id: 'ext', tool: ext.toolTag, label: 'đang xử lý…', status: 'running' },
      ]);

      try {
        const result = await ext.run(rawInput, {
          documents,
          selectedDocId: effectiveDocId,
          notes,
        });
        setExtensionResult(result);
        if (result.voiceLine) {
          setVoiceLine(result.voiceLine);
        }
        setToolSteps([
          { id: 'route', tool: 'intent_router', label: `tiện ích: ${ext.label}`, status: 'done' },
          {
            id: 'ext',
            tool: ext.toolTag,
            label: result.traceLabel || ext.label,
            status: 'done',
          },
        ]);
      } catch (err) {
        setToolSteps([
          { id: 'route', tool: 'intent_router', label: `tiện ích: ${ext.label}`, status: 'done' },
          { id: 'ext', tool: ext.toolTag, label: 'chưa hoàn tất', status: 'missed' },
        ]);
        setExtensionError(err instanceof Error ? err.message : 'Không thể chạy tiện ích.');
      } finally {
        setExtensionLoading(false);
      }
    },
    [documents, notes, selectedDocId]
  );

  const runDeskQuery = useCallback(
    async (rawInput: string, overrideDocId?: string | null) => {
      const trimmed = rawInput.trim();
      if (!trimmed) return;
      setComposerText('');

      const nextRoute = routeInput(trimmed);
      setActiveRoute(nextRoute);

      const effectiveDocId = overrideDocId !== undefined ? overrideDocId : selectedDocId;
      const scopeDoc = documents.find((d) => d.id === effectiveDocId) ?? null;

      // 0. Legacy library route fallback -> delegate to registered library extension
      if (nextRoute.kind === 'library') {
        setDeskVisibility('full');
        void handleRunExtension('library', nextRoute.rawInput, effectiveDocId);
        return;
      }

      // Unfold the modular notebook sheet smoothly for every tool/chat interaction
      setDeskVisibility('full');

      // 1. Slash command (/rat ...)
      if (nextRoute.kind === 'tools') {
        if (/^\/rat\s+debug(\s|$)/i.test(nextRoute.payload)) {
          const nextDebug = !debugMode;
          setDebugMode(nextDebug);
          if (!nextDebug) setDebugSlowMo(false);
          setIsWorking(false);
          setSteps(IDLE_STEPS);
          setVoiceLine(
            nextDebug
              ? 'đã bật Chuột Lab preview ở góc dưới trái nhé.'
              : 'đã tắt Chuột Lab, bàn giấy gọn sạch lại rồi.'
          );
          setToolSteps([
            { id: 'route', tool: 'intent_router', label: 'lệnh hệ thống', status: 'done' },
            {
              id: 'dbg',
              tool: 'chuot_lab',
              label: nextDebug ? 'đã bật preview lab' : 'đã tắt preview lab',
              status: 'done',
            },
          ]);
          return;
        }
        const myRun = ++runIdRef.current;
        setActiveTab('desk');
        setIsWorking(true);
        setSteps(IDLE_STEPS);
        setVoiceLine(`đang chạy ${nextRoute.payload}…`);
        setToolSteps([
          { id: 'route', tool: 'intent_router', label: 'lệnh hệ thống', status: 'done' },
          { id: 'cmd', tool: nextRoute.toolTag, label: `${nextRoute.payload}…`, status: 'running' },
        ]);
        const spec = await executeSlashCommandWithBridge(nextRoute.payload, documents, notes);
        if (myRun !== runIdRef.current) return;
        const sourceLabel = spec.source === 'python-cli' ? 'python cli' : 'browser fallback';
        setIsWorking(false);
        setVoiceLine(
          spec.exitCode === 3
            ? `lệnh ${nextRoute.payload} bị từ chối (exit 3).`
            : `xong lệnh ${nextRoute.payload}.`
        );
        setSteps(IDLE_STEPS);
        setToolSteps([
          { id: 'route', tool: 'intent_router', label: 'lệnh hệ thống', status: 'done' },
          {
            id: 'cmd',
            tool: nextRoute.toolTag,
            label: `${nextRoute.payload} · ${sourceLabel}`,
            status: spec.exitCode && spec.exitCode !== 0 ? 'missed' : 'done',
          },
        ]);
        pushDeskResult({
          id: `cmd-${Date.now()}`,
          kind: 'command',
          query: nextRoute.payload,
          fileName: spec.source === 'python-cli' ? 'RAT Python CLI' : 'RAT Web Kernel',
          commandSpec: spec,
          createdAt: new Date().toISOString().slice(0, 10),
        });
        return;
      }

      // 2. Seamless Translation routing via chat -> auto-runs live AI translation
      if (nextRoute.kind === 'translate') {
        const direction = nextRoute.direction ?? 'en-vi';
        setActiveTab('translate');
        setTranslateDirection(direction);
        if (nextRoute.payload) {
          setTranslateSource(nextRoute.payload);
          setVoiceLine('đã mở bàn dịch thuật và dịch ngay cho bạn.');
          void handleTranslate(nextRoute.payload, direction);
        } else {
          setVoiceLine('bàn dịch thuật mở sẵn rồi, dán đoạn cần dịch nhé.');
          setToolSteps([
            { id: 'route', tool: 'intent_router', label: nextRoute.label, status: 'done' },
            { id: 'tr', tool: nextRoute.toolTag, label: 'sẵn sàng', status: 'done' },
          ]);
        }
        return;
      }

      // 3. Dynamic Extension routing via registry (e.g. quiz: / ôn tập, custom agents)
      if (nextRoute.kind === 'extension' && nextRoute.extensionId) {
        void handleRunExtension(nextRoute.extensionId, nextRoute.rawInput, effectiveDocId);
        return;
      }

      // 4. Smart Notes routing via chat ("ghi chú: ...", "mở sổ tay")
      if (nextRoute.kind === 'notes') {
        setActiveTab('notes');
        if (nextRoute.payload) {
          const nowIso = new Date().toISOString();
          const newNote: SmartNote = {
            id: `note-${Date.now()}`,
            title: nextRoute.payload.slice(0, 56),
            content: nextRoute.payload,
            tags: ['Từ lời nhắn'],
            createdAt: nowIso,
            updatedAt: nowIso,
          };
          setNotes((prev) => [newNote, ...prev]);
          setVoiceLine('đã ghi nhanh vào sổ tay cho bạn rồi nhé.');
          setToolSteps([
            { id: 'route', tool: 'intent_router', label: nextRoute.label, status: 'done' },
            { id: 'note', tool: nextRoute.toolTag, label: 'đã lưu ghi chú mới', status: 'done' },
          ]);
        } else {
          setVoiceLine('sổ tay của bạn mở sẵn đây rồi.');
          setToolSteps([
            { id: 'route', tool: 'intent_router', label: nextRoute.label, status: 'done' },
            { id: 'note', tool: nextRoute.toolTag, label: `${notes.length} ghi chú`, status: 'done' },
          ]);
        }
        return;
      }

      setActiveTab('desk');
      const myRun = ++runIdRef.current;

      // 5. Conversational AI Modular Agent when workspace has 0 uploaded files
      if (documents.length === 0) {
        setIsWorking(true);
        const placeholderId = `chat-${Date.now()}`;
        setToolSteps([
          { id: 'route', tool: 'intent_router', label: 'nhận diện ý định', status: 'done' },
          { id: 'chat', tool: 'chat_agent', label: 'đang suy nghĩ…', status: 'running' },
        ]);
        pushDeskResult({
          id: placeholderId,
          kind: 'chat',
          query: trimmed,
          fileName: 'Chuột · Trợ lý mô-đun',
          createdAt: new Date().toISOString().slice(0, 10),
        });
        await sayVoice('để Chuột xem nên mở công cụ nào giúp bạn nhé.', myRun);
        if (myRun !== runIdRef.current) return;

        const defaultActions: SuggestedModuleAction[] = [
          { label: 'thêm tệp PDF / MD / TXT', kind: 'upload' },
          { label: 'mở dịch thuật', kind: 'tab', tab: 'translate' },
          { label: 'mở sổ tay', kind: 'tab', tab: 'notes' },
          { label: '/rat tools', kind: 'query', query: '/rat tools' },
        ];

        try {
          const resp = await fetch('/api/chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ message: trimmed, docCount: 0, docNames: [] }),
          });
          const data = await resp.json();
          if (myRun !== runIdRef.current) return;

          if (!resp.ok) {
            throw new Error(data.error || 'Chưa kết nối mô hình');
          }

          const suggestedMod = data.suggestedModule as WorkspaceTab | 'library' | 'quiz' | undefined;
          const primaryAction: SuggestedModuleAction =
            suggestedMod === 'library'
              ? { label: data.suggestedLabel || 'thêm tệp tài liệu', kind: 'upload' }
              : suggestedMod === 'quiz'
                ? {
                    label: data.suggestedLabel || 'mở ôn tập',
                    kind: 'extension',
                    extensionId: 'quiz',
                  }
                : suggestedMod && suggestedMod !== 'desk'
                  ? {
                      label: data.suggestedLabel || `mở ${suggestedMod}`,
                      kind: 'tab',
                      tab: suggestedMod,
                    }
                  : { label: 'thêm tệp PDF / MD / TXT', kind: 'upload' };

          setToolSteps([
            { id: 'route', tool: 'intent_router', label: 'nhận diện ý định', status: 'done' },
            { id: 'chat', tool: 'chat_agent', label: `gợi ý: ${suggestedMod || 'desk'}`, status: 'done' },
          ]);
          setVoiceLine('chọn công cụ bên trên hoặc nhắn tiếp cho Chuột nhé.');
          setIsWorking(false);
          setDeskHistory((prev) => [
            ...prev.slice(0, -1),
            {
              id: placeholderId,
              kind: 'chat',
              query: trimmed,
              fileName: 'Chuột · Trợ lý mô-đun',
              title: data.title || 'Chuột nghe đây',
              summaryText: data.reply,
              suggestedActions: [
                primaryAction,
                ...defaultActions.filter((a) => a.label !== primaryAction.label).slice(0, 3),
              ],
              createdAt: new Date().toISOString().slice(0, 10),
            },
          ]);
        } catch {
          if (myRun !== runIdRef.current) return;
          setToolSteps([
            { id: 'route', tool: 'intent_router', label: 'chọn mô-đun cục bộ', status: 'done' },
            { id: 'ready', tool: 'modular_ui', label: '4 công cụ sẵn sàng', status: 'done' },
          ]);
          setVoiceLine('thư viện đang trống — thả tệp hoặc chọn công cụ ngay nhé.');
          setIsWorking(false);
          setDeskHistory((prev) => [
            ...prev.slice(0, -1),
            {
              id: placeholderId,
              kind: 'chat',
              query: trimmed,
              fileName: 'Chuột · Chế độ cục bộ',
              title: 'Chuột sẵn sàng mở đúng công cụ cho bạn',
              summaryText:
                'Hiện chưa có tệp tài liệu nào trong ngăn thư viện để tìm trích trang. Bạn có thể thả tệp PDF/MD/TXT vào màn hình, hoặc nhắn trực tiếp "dịch: ...", "ghi chú: ...", "ôn tập" hay "/rat tools" để Chuột mở ngay giao diện tương ứng.',
              suggestedActions: defaultActions,
              createdAt: new Date().toISOString().slice(0, 10),
            },
          ]);
        }
        return;
      }

      // 6. Instant Hybrid Search ("tìm: ..." or ROADMAP 0.1 search guard phrases)
      if (nextRoute.kind === 'search') {
        const hits = hybridSearchPages(documents, nextRoute.payload, {
          docId: effectiveDocId ?? undefined,
          limit: 6,
        });

        if (hits.length === 0) {
          setIsWorking(false);
          setVoiceLine('chưa thấy đoạn nào khớp từ khóa đó.');
          setSteps({ find: 'missed', check: '', quote: '' });
          setToolSteps([
            { id: 'route', tool: 'intent_router', label: 'tìm nhanh', status: 'done' },
            { id: 'search', tool: 'hybrid_search', label: '0 đoạn khớp', status: 'missed' },
          ]);
          pushDeskResult({
            id: `miss-${Date.now()}`,
            kind: 'missed',
            query: trimmed,
            fileName: scopeDoc ? scopeDoc.name : `Thư viện (${documents.length} tệp)`,
            createdAt: new Date().toISOString().slice(0, 10),
          });
          return;
        }

        setIsWorking(false);
        setVoiceLine(`tìm thấy ${hits.length} đoạn khớp rồi nè.`);
        setSteps(SEARCH_ONLY_STEPS);
        setToolSteps([
          { id: 'route', tool: 'intent_router', label: 'tìm nhanh', status: 'done' },
          { id: 'search', tool: 'hybrid_search', label: `${hits.length} đoạn khớp`, status: 'done' },
        ]);
        pushDeskResult({
          id: `search-${Date.now()}`,
          kind: 'search',
          query: trimmed,
          fileName: scopeDoc
            ? scopeDoc.name
            : `${hits[0].docName} (+${Math.max(0, hits.length - 1)} đoạn)`,
          docId: hits[0].docId,
          pageNumber: hits[0].pageNumber,
          searchHits: hits,
          createdAt: new Date().toISOString().slice(0, 10),
        });
        return;
      }

      // 7. Grounded Cited Q&A with StepStickers, Live Tool Trace & Typewriter VoiceLine
      setIsWorking(true);
      setSteps({ find: 'working', check: '', quote: '' });
      setToolSteps([
        { id: 'route', tool: 'intent_router', label: 'hỏi tài liệu', status: 'done' },
        { id: 'search', tool: 'hybrid_search', label: 'đang quét trang…', status: 'running' },
      ]);
      const placeholderId = `ask-${Date.now()}`;
      pushDeskResult({
        id: placeholderId,
        kind: 'answer',
        query: trimmed,
        fileName: scopeDoc ? scopeDoc.name : `Đang quét ${documents.length} tệp…`,
        createdAt: new Date().toISOString().slice(0, 10),
      });

      await sayVoice('để Chuột tìm trong tệp nhé.', myRun);
      await sleep(240);
      if (myRun !== runIdRef.current) return;

      const hits = hybridSearchPages(documents, trimmed, {
        docId: effectiveDocId ?? undefined,
        limit: 4,
      });

      if (hits.length === 0) {
        setSteps({ find: 'missed', check: '', quote: '' });
        setToolSteps([
          { id: 'route', tool: 'intent_router', label: 'hỏi tài liệu', status: 'done' },
          { id: 'search', tool: 'hybrid_search', label: 'không thấy đoạn khớp', status: 'missed' },
        ]);
        await sayVoice('tệp này không nói gì về điều đó.', myRun);
        await sleep(280);
        if (myRun !== runIdRef.current) return;
        setIsWorking(false);
        setDeskHistory((prev) => [
          ...prev.slice(0, -1),
          {
            id: placeholderId,
            kind: 'missed',
            query: trimmed,
            fileName: scopeDoc ? scopeDoc.name : `Thư viện (${documents.length} tệp)`,
            createdAt: new Date().toISOString().slice(0, 10),
          },
        ]);
        return;
      }

      const passages = hits.map((hit) => {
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

      setSteps({ find: 'done', check: 'working', quote: '' });
      setToolSteps([
        { id: 'route', tool: 'intent_router', label: 'hỏi tài liệu', status: 'done' },
        { id: 'search', tool: 'hybrid_search', label: `trang ${passages[0].pageNumber}`, status: 'done' },
        { id: 'verify', tool: 'cite_verify', label: 'đối chiếu trang gốc…', status: 'running' },
      ]);
      setDeskHistory((prev) => [
        ...prev.slice(0, -1),
        {
          ...prev[prev.length - 1],
          fileName: passages[0].docName,
          docId: passages[0].docId,
          pageNumber: passages[0].pageNumber,
        },
      ]);

      const voicePromise = sayVoice(
        `thấy ở trang ${passages[0].pageNumber}. giờ so lại với trang gốc.`,
        myRun
      );

      try {
        const data = await requestDocumentAnswer({ query: trimmed, passages });
        await voicePromise;
        if (myRun !== runIdRef.current) return;

        if (!data.found) {
          setSteps({ find: 'missed', check: '', quote: '' });
          setToolSteps([
            { id: 'route', tool: 'intent_router', label: 'hỏi tài liệu', status: 'done' },
            { id: 'search', tool: 'hybrid_search', label: `trang ${passages[0].pageNumber}`, status: 'done' },
            { id: 'verify', tool: 'cite_verify', label: 'chưa khớp câu hỏi', status: 'missed' },
          ]);
          setVoiceLine('đoạn tìm thấy không khớp câu hỏi.');
          setIsWorking(false);
          setDeskHistory((prev) => [
            ...prev.slice(0, -1),
            {
              id: placeholderId,
              kind: 'missed',
              query: trimmed,
              fileName: passages[0].docName,
              createdAt: new Date().toISOString().slice(0, 10),
            },
          ]);
          return;
        }

        setSteps({ find: 'done', check: 'done', quote: 'working' });
        await sleep(180);
        if (myRun !== runIdRef.current) return;

        const bullets = data.bullets;
        const primaryIdx = data.primarySourceIndex;
        const primary = passages[primaryIdx];

        const combinedAnswerText = [
          data.title ?? '',
          ...bullets.map((b) => `${b.term} ${b.detail}`),
        ].join(' ');
        const verification = verifyAnswerAgainstEvidence(
          combinedAnswerText,
          passages.map((p) => p.text)
        );
        const sourceLabel = formatQaSourceLabel(data.source);

        setSteps(DONE_STEPS);
        setToolSteps([
          { id: 'route', tool: 'intent_router', label: 'hỏi tài liệu', status: 'done' },
          { id: 'search', tool: 'hybrid_search', label: `trang ${primary.pageNumber}`, status: 'done' },
          {
            id: 'verify',
            tool: 'cite_verify',
            label: `${sourceLabel} · ${verification.label}`,
            status: verification.passed ? 'done' : 'missed',
          },
        ]);
        setVoiceLine(`xong rồi, trích từ trang ${primary.pageNumber}.`);
        setIsWorking(false);
        setDeskHistory((prev) => [
          ...prev.slice(0, -1),
          {
            id: placeholderId,
            kind: 'answer',
            query: trimmed,
            fileName: primary.docName,
            docId: primary.docId,
            pageNumber: primary.pageNumber,
            title: data.title || 'Kết quả từ tài liệu',
            bullets,
            answerSource: data.source,
            answerEngine: data.engine,
            sources: passages.slice(0, 3).map((p, idx) => ({
              docId: p.docId,
              docName: p.docName,
              pageNumber: p.pageNumber,
              section:
                idx === primaryIdx && data.sectionLabel
                  ? data.sectionLabel
                  : p.heading || `trang ${p.pageNumber}`,
              excerpt: p.text.slice(0, 180),
            })),
            verification,
            createdAt: new Date().toISOString().slice(0, 10),
          },
        ]);
      } catch (err) {
        if (myRun !== runIdRef.current) return;
        setSteps({ find: 'done', check: 'missed', quote: '' });
        setToolSteps([
          { id: 'route', tool: 'intent_router', label: 'hỏi tài liệu', status: 'done' },
          { id: 'search', tool: 'hybrid_search', label: `trang ${passages[0].pageNumber}`, status: 'done' },
          { id: 'verify', tool: 'cite_verify', label: 'chưa kết nối AI', status: 'missed' },
        ]);
        setVoiceLine('chưa gọi được mô hình AI lúc này.');
        setIsWorking(false);
        setDeskHistory((prev) => [
          ...prev.slice(0, -1),
          {
            id: placeholderId,
            kind: 'error',
            query: trimmed,
            fileName: passages[0].docName,
            errorMessage: err instanceof Error ? err.message : 'Không thể kết nối mô hình AI.',
            createdAt: new Date().toISOString().slice(0, 10),
          },
        ]);
      }
    },
    [
      debugMode,
      documents,
      notes,
      selectedDocId,
      pushDeskResult,
      sayVoice,
      sleep,
      handleTranslate,
      handleRunExtension,
    ]
  );

  // Preview Debug Lab helpers (zero-API deterministic verification & sample docs)
  const ensurePreviewSampleDocs = useCallback((): WorkspaceDocument[] => {
    const existingIds = new Set(documents.map((d) => d.id));
    const missing = PREVIEW_SAMPLE_DOCS.filter((d) => !existingIds.has(d.id));
    if (missing.length === 0) return documents;
    const merged = [...missing, ...documents];
    setDocuments(merged);
    return merged;
  }, [documents]);

  const handleLoadSampleDocs = useCallback(() => {
    const merged = ensurePreviewSampleDocs();
    setSelectedDocId(PREVIEW_SAMPLE_DOCS[0].id);
    setDeskVisibility('full');
    setActiveTab('desk');
    setVoiceLine(`đã nạp ${PREVIEW_SAMPLE_DOCS.length} tệp mẫu preview (${merged.length} tệp sẵn sàng).`);
    setToolSteps([
      { id: 'dbg-load', tool: 'chuot_lab', label: 'nạp 2 tệp mẫu preview', status: 'done' },
      { id: 'dbg-idx', tool: 'hybrid_index', label: '6 trang sẵn sàng', status: 'done' },
    ]);
  }, [ensurePreviewSampleDocs]);

  const handleClearSampleDocs = useCallback(() => {
    const seededIds = new Set(PREVIEW_SAMPLE_DOCS.map((d) => d.id));
    setDocuments((prev) => prev.filter((d) => !seededIds.has(d.id)));
    if (selectedDocId && seededIds.has(selectedDocId)) {
      setSelectedDocId(null);
    }
    if (pageReader && seededIds.has(pageReader.docId)) {
      setPageReader(null);
    }
    setVoiceLine('đã gỡ các tệp mẫu preview khỏi thư viện.');
  }, [pageReader, selectedDocId]);

  const runDebugPlainSearchDemo = useCallback(() => {
    const docs = ensurePreviewSampleDocs();
    const query =
      'tìm: Điều kiện chuyển tiếp và công nhận tín chỉ tương đương: học phần đạt từ điểm C trở lên (6.5/10), độ tương đồng nội dung tối thiểu 80%, thời hạn bảo lưu không quá 5 năm';
    const nextRoute = routeInput(query);
    setActiveRoute(nextRoute);
    setDeskVisibility('full');
    setActiveTab('desk');
    const hits = hybridSearchPages(docs, nextRoute.payload, { limit: 6 });
    setIsWorking(false);
    setVoiceLine(`tìm thấy ${hits.length} đoạn khớp (chỉ tìm từ khóa, chưa đối chiếu AI).`);
    setSteps(SEARCH_ONLY_STEPS);
    setToolSteps([
      { id: 'route', tool: 'intent_router', label: 'tìm nhanh', status: 'done' },
      { id: 'search', tool: 'hybrid_search', label: `${hits.length} đoạn khớp`, status: 'done' },
    ]);
    pushDeskResult({
      id: `dbg-search-${Date.now()}`,
      kind: 'search',
      query,
      fileName: hits[0] ? `${hits[0].docName} (+${Math.max(0, hits.length - 1)} đoạn)` : 'Thư viện',
      docId: hits[0]?.docId,
      pageNumber: hits[0]?.pageNumber,
      searchHits: hits,
      createdAt: new Date().toISOString().slice(0, 10),
    });
  }, [ensurePreviewSampleDocs, pushDeskResult]);

  const runDebugMissedGateDemo = useCallback(() => {
    const docs = ensurePreviewSampleDocs();
    const query = 'tìm: Giá cổ phiếu dầu khí hôm nay tăng bao nhiêu?';
    const nextRoute = routeInput(query);
    setActiveRoute(nextRoute);
    setDeskVisibility('full');
    setActiveTab('desk');
    const hits = hybridSearchPages(docs, nextRoute.payload, { limit: 4 });
    setIsWorking(false);
    setSteps({ find: hits.length > 0 ? 'done' : 'missed', check: '', quote: '' });
    setVoiceLine('tệp này không nói gì về điều đó — cổng bằng chứng chặn bịa đặt.');
    setToolSteps([
      { id: 'route', tool: 'intent_router', label: 'cổng bằng chứng', status: 'done' },
      { id: 'search', tool: 'hybrid_search', label: '0 đoạn khớp', status: 'missed' },
    ]);
    pushDeskResult({
      id: `dbg-miss-${Date.now()}`,
      kind: 'missed',
      query,
      fileName: `Thư viện (${docs.length} tệp)`,
      createdAt: new Date().toISOString().slice(0, 10),
    });
  }, [ensurePreviewSampleDocs, pushDeskResult]);

  const runDebugQaDemo = useCallback(
    async (mode: 'verified' | 'mismatch') => {
      const docs = ensurePreviewSampleDocs();
      const targetDoc = docs.find((d) => d.id === 'preview-quy-che-2026') ?? PREVIEW_SAMPLE_DOCS[0];
      const page = targetDoc.pages.find((p) => p.pageNumber === 8) ?? targetDoc.pages[0];
      const query =
        mode === 'verified'
          ? 'Điều kiện chuyển tiếp và công nhận tín chỉ tương đương là gì?'
          : 'Lệ phí và thời hạn bảo lưu chuyển đổi tín chỉ là bao nhiêu?';

      const myRun = ++runIdRef.current;
      setActiveRoute(routeInput(query));
      setDeskVisibility('full');
      setActiveTab('desk');
      setIsWorking(true);
      setSteps({ find: 'working', check: '', quote: '' });
      setToolSteps([
        { id: 'route', tool: 'chuot_lab', label: 'mô phỏng hỏi đáp', status: 'done' },
        { id: 'search', tool: 'hybrid_search', label: 'đang quét trang…', status: 'running' },
      ]);
      const placeholderId = `dbg-qa-${Date.now()}`;
      pushDeskResult({
        id: placeholderId,
        kind: 'answer',
        query,
        fileName: targetDoc.name,
        createdAt: new Date().toISOString().slice(0, 10),
      });

      await sayVoice('để Chuột tìm trong tệp nhé.', myRun);
      await sleep(220);
      if (myRun !== runIdRef.current) return;

      setSteps({ find: 'done', check: 'working', quote: '' });
      setToolSteps([
        { id: 'route', tool: 'chuot_lab', label: 'mô phỏng hỏi đáp', status: 'done' },
        { id: 'search', tool: 'hybrid_search', label: `trang ${page.pageNumber}`, status: 'done' },
        { id: 'verify', tool: 'cite_verify', label: 'đối chiếu trang gốc…', status: 'running' },
      ]);
      await sayVoice(`thấy ở trang ${page.pageNumber}. giờ so lại với trang gốc.`, myRun);
      await sleep(240);
      if (myRun !== runIdRef.current) return;

      setSteps({ find: 'done', check: 'done', quote: 'working' });
      await sleep(180);
      if (myRun !== runIdRef.current) return;

      const title =
        mode === 'verified'
          ? 'Điều kiện công nhận tín chỉ tương đương'
          : 'Kiểm thử phát hiện số liệu lệch nguồn';
      const bullets =
        mode === 'verified'
          ? [
              { term: 'Điểm học phần', detail: 'đạt từ điểm C trở lên (6.5/10).' },
              { term: 'Độ tương đồng nội dung', detail: 'tối thiểu 80% giữa hai chương trình.' },
              { term: 'Thời hạn bảo lưu', detail: 'không quá 5 năm kể từ ngày hoàn thành.' },
            ]
          : [
              { term: 'Lệ phí quy đổi', detail: 'sinh viên nộp 950000 đồng mỗi học phần.' },
              { term: 'Thời hạn bảo lưu', detail: 'kéo dài tối đa 12 năm không giới hạn.' },
            ];

      const verification = verifyAnswerAgainstEvidence(
        [title, ...bullets.map((b) => `${b.term} ${b.detail}`)].join(' '),
        [page.text]
      );

      setSteps(DONE_STEPS);
      setToolSteps([
        { id: 'route', tool: 'chuot_lab', label: 'mô phỏng hỏi đáp', status: 'done' },
        { id: 'search', tool: 'hybrid_search', label: `trang ${page.pageNumber}`, status: 'done' },
        {
          id: 'verify',
          tool: 'cite_verify',
          label: verification.label,
          status: verification.passed ? 'done' : 'missed',
        },
      ]);
      setVoiceLine(
        verification.passed
          ? `xong rồi, trích từ trang ${page.pageNumber} và đạt kiểm tra.`
          : 'phát hiện số liệu lệch trang gốc — đã gắn dấu cảnh báo.'
      );
      setIsWorking(false);
      setDeskHistory((prev) => [
        ...prev.slice(0, -1),
        {
          id: placeholderId,
          kind: 'answer',
          query,
          fileName: targetDoc.name,
          docId: targetDoc.id,
          pageNumber: page.pageNumber,
          title,
          bullets,
          sources: [
            {
              docId: targetDoc.id,
              docName: targetDoc.name,
              pageNumber: page.pageNumber,
              section: page.heading || `trang ${page.pageNumber}`,
              excerpt: page.text.slice(0, 180),
            },
          ],
          verification,
          createdAt: new Date().toISOString().slice(0, 10),
        },
      ]);
    },
    [ensurePreviewSampleDocs, pushDeskResult, sayVoice, sleep]
  );

  // Global keyboard shortcuts:
  // - Cmd/Ctrl+K or '/' summons the desk & focuses Chuột input
  // - Escape unwinds overlays -> desk history -> full -> whisper -> pocket
  const getStageViewport = useCallback(
    () => ({
      width: typeof window !== 'undefined' ? window.innerWidth : 1280,
      height: typeof window !== 'undefined' ? window.innerHeight : 800,
    }),
    []
  );

  const handleSelectCompanionMode = useCallback(
    (mode: CompanionPresenceState) => {
      const vp = getStageViewport();
      if (mode === 'desk_center') {
        setDeskVisibility((prev) => (prev === 'pocket' ? 'whisper' : prev));
        setCompanionState((prev) =>
          transitionCompanionState(prev, { type: 'set_mode', mode: 'desk_center' })
        );
        return;
      }

      if (mode === 'corner_peek') {
        setCompanionState((prev) =>
          transitionCompanionState(prev, { type: 'set_mode', mode: 'corner_peek' })
        );
        return;
      }

      if (mode === 'behind_window') {
        setDeskVisibility((prev) => (prev === 'pocket' ? 'whisper' : prev));
        const centeredRect: StageRect = {
          x: Math.max(24, Math.round(vp.width / 2 - 190)),
          y: Math.max(76, Math.round(vp.height / 2 - 110)),
          width: Math.min(380, Math.max(260, vp.width - 48)),
          height: 210,
        };
        setMockWindowTitle('Focus Editor — Notes.md');
        setMockWindowRect(centeredRect);
        setMockWindowVisible(true);
        setCompanionState((prev) =>
          transitionCompanionState(prev, { type: 'set_mode', mode: 'behind_window' })
        );
        return;
      }

      // smart_dodge: place a blocking focus window over bottom-right so Chuột auto-relocates
      const blockerWidth = Math.min(340, Math.max(240, vp.width - 48));
      const blockerHeight = 190;
      const blockingRect: StageRect = {
        x: Math.max(20, vp.width - blockerWidth - 16),
        y: Math.max(76, vp.height - blockerHeight - 16),
        width: blockerWidth,
        height: blockerHeight,
      };
      const blockerTitle = 'Focus Area — Bottom Right';
      setMockWindowTitle(blockerTitle);
      setMockWindowRect(blockingRect);
      setMockWindowVisible(true);
      const obstacles: StageObstacle[] = [
        { id: 'mock-window', label: blockerTitle, rect: blockingRect },
      ];
      setCompanionState((prev) =>
        transitionCompanionState(prev, {
          type: 'set_mode',
          mode: 'smart_dodge',
          obstacles,
          viewport: vp,
        })
      );
    },
    [getStageViewport]
  );

  const handleMoveMockWindow = useCallback(
    (nextRect: StageRect) => {
      setMockWindowRect(nextRect);
      setCompanionState((prev) =>
        transitionCompanionState(prev, {
          type: 'evaluate_obstacles',
          obstacles: [{ id: 'mock-window', label: mockWindowTitle, rect: nextRect }],
          viewport: getStageViewport(),
        })
      );
    },
    [getStageViewport, mockWindowTitle]
  );

  const handleCloseMockWindow = useCallback(() => {
    setMockWindowVisible(false);
    setCompanionState((prev) =>
      transitionCompanionState(prev, {
        type: 'evaluate_obstacles',
        obstacles: [],
        viewport: getStageViewport(),
      })
    );
  }, [getStageViewport]);

  const handleToggleMockWindow = useCallback(() => {
    setMockWindowVisible((wasVisible) => {
      const nextVisible = !wasVisible;
      setCompanionState((prev) =>
        transitionCompanionState(prev, {
          type: 'evaluate_obstacles',
          obstacles: nextVisible
            ? [{ id: 'mock-window', label: mockWindowTitle, rect: mockWindowRect }]
            : [],
          viewport: getStageViewport(),
        })
      );
      return nextVisible;
    });
  }, [getStageViewport, mockWindowRect, mockWindowTitle]);

  const handleSendPreviewNudge = useCallback(() => {
    const messages = [
      'Chuột thấy 1 trích dẫn liên quan sẵn sàng dán vào slide.',
      'Bản dịch cục bộ đã xong — bấm để mở nhanh trên bàn giấy.',
      'Đã đối chiếu số liệu gốc · sẵn sàng khi bạn nhấn ⌘K.',
    ];
    const idx = nudgeCounterRef.current % messages.length;
    nudgeCounterRef.current += 1;
    setCompanionState((prev) =>
      transitionCompanionState(prev, {
        type: 'send_nudge',
        text: messages[idx],
        id: `nudge-${Date.now()}-${nudgeCounterRef.current}`,
        promoteToCorner: true,
      })
    );
  }, []);

  useEffect(() => {
    if (companionState.mode !== 'smart_dodge') return;
    function onResize() {
      setCompanionState((prev) =>
        transitionCompanionState(prev, {
          type: 'evaluate_obstacles',
          obstacles: mockWindowVisible
            ? [{ id: 'mock-window', label: mockWindowTitle, rect: mockWindowRect }]
            : [],
          viewport: getStageViewport(),
        })
      );
    }
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [companionState.mode, getStageViewport, mockWindowRect, mockWindowTitle, mockWindowVisible]);

  // Global keyboard shortcuts:
  // - ? or Cmd/Ctrl+/ opens Quick Help modal
  // - Cmd/Ctrl+S saves active desk result / translation to Smart Notes
  // - Cmd/Ctrl+K or / summons & focuses Chuột
  // - Esc closes overlays or tucks to pocket
  // - Cmd/Ctrl+1..3 opens search hits
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      const isEditing =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.tagName === 'SELECT' ||
        target?.isContentEditable;

      if ((e.altKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        setDebugMode((prev) => {
          const next = !prev;
          if (!next) setDebugSlowMo(false);
          return next;
        });
        return;
      }

      if (
        ((e.metaKey || e.ctrlKey) && e.key === '/') ||
        (e.key === '?' && !isEditing && !e.metaKey && !e.ctrlKey && !e.altKey)
      ) {
        e.preventDefault();
        setQuickHelpOpen((prev) => !prev);
        return;
      }

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (activeTab === 'translate' && activeTranslation) {
          handleSaveTranslationToNotes(activeTranslation);
          setVoiceLine('đã lưu nhanh bản dịch vào sổ tay (Ctrl/⌘S).');
        } else if (currentResult && !savedResultIds.has(currentResult.id)) {
          handleSaveDeskResultToNotes(currentResult);
          setVoiceLine('đã lưu nhanh kết quả vào sổ tay (Ctrl/⌘S).');
        } else if (activeTab === 'notes') {
          setVoiceLine('sổ tay đã được lưu tự động trên máy.');
        } else {
          setVoiceLine('chưa có kết quả mới để lưu — thử hỏi Chuột trước nhé.');
        }
        return;
      }

      if (((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') || (e.key === '/' && !isEditing)) {
        e.preventDefault();
        setQuickHelpOpen(false);
        setCompanionState((prev) =>
          transitionCompanionState(prev, { type: 'set_mode', mode: 'desk_center' })
        );
        setDeskVisibility((prev) => (prev === 'pocket' ? 'whisper' : prev));
        window.setTimeout(() => composerInputRef.current?.focus(), 20);
        return;
      }

      if (e.key === 'Escape') {
        if (quickHelpOpen) {
          setQuickHelpOpen(false);
          return;
        }
        if (pageReader) {
          setPageReader(null);
          return;
        }
        if (libraryOpen) {
          setLibraryOpen(false);
          if (activeRoute?.kind === 'library') {
            setActiveRoute(null);
          }
          return;
        }
        if (companionState.mode === 'behind_window') {
          setCompanionState((prev) =>
            transitionCompanionState(prev, { type: 'set_mode', mode: 'desk_center' })
          );
          return;
        }
        if (deskVisibility === 'full') {
          if (activeTab === 'desk' && deskHistory.length > 1) {
            const nextHistory = deskHistory.slice(0, -1);
            setDeskHistory(nextHistory);
            setSteps(stepsForDeskResult(nextHistory[nextHistory.length - 1]));
            setVoiceLine('');
            setIsWorking(false);
            return;
          }
          setDeskVisibility('whisper');
          return;
        }
        if (deskVisibility === 'whisper') {
          setDeskVisibility('pocket');
          return;
        }
      }

      if ((e.metaKey || e.ctrlKey) && ['1', '2', '3'].includes(e.key)) {
        if (activeTab === 'desk' && currentResult?.kind === 'search' && currentResult.searchHits) {
          const idx = Number(e.key) - 1;
          const hit = currentResult.searchHits[idx];
          if (hit) {
            e.preventDefault();
            handleOpenPage(hit.docId, hit.pageNumber, hit.matchedTerms);
          }
        }
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    activeRoute?.kind,
    activeTab,
    activeTranslation,
    companionState.mode,
    currentResult,
    deskHistory,
    deskVisibility,
    libraryOpen,
    pageReader,
    quickHelpOpen,
    savedResultIds,
    handleOpenPage,
  ]);

  function handleCopyAnswer() {
    if (!currentResult) return;
    let text = currentResult.query;
    if (currentResult.kind === 'answer') {
      const lines = (currentResult.bullets ?? []).map((b) => `- ${b.term}: ${b.detail}`);
      text = `${currentResult.title ?? ''}\n${lines.join('\n')}\n(Nguồn: ${currentResult.fileName}${
        currentResult.pageNumber ? `, trang ${currentResult.pageNumber}` : ''
      })`;
    } else if (currentResult.kind === 'search' && currentResult.searchHits) {
      text = currentResult.searchHits
        .map((h) => `${h.docName} (trang ${h.pageNumber}): ${h.snippet}`)
        .join('\n');
    } else if (currentResult.kind === 'command' && currentResult.commandSpec) {
      text = `${currentResult.commandSpec.title}\n${currentResult.commandSpec.summary}`;
    } else if (currentResult.kind === 'chat' && currentResult.summaryText) {
      text = `${currentResult.title ?? ''}\n${currentResult.summaryText}`;
    }
    navigator.clipboard?.writeText(text);
    setCopiedAnswer(true);
    window.setTimeout(() => setCopiedAnswer(false), 1400);
  }

  function handleSaveDeskResultToNotes(res: DeskResult) {
    const content =
      res.bullets && res.bullets.length > 0
        ? res.bullets.map((b) => `- **${b.term}**: ${b.detail}`).join('\n')
        : res.summaryText || res.query;
    const nowIso = new Date().toISOString();
    const newNote: SmartNote = {
      id: `note-${Date.now()}`,
      title: res.title || res.query.slice(0, 60),
      content,
      sourceDocName: res.fileName,
      sourcePage: res.pageNumber,
      tags: ['Từ Chuột'],
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    setNotes((prev) => [newNote, ...prev]);
    setSavedResultIds((prev) => new Set(prev).add(res.id));
  }

  function handleSaveTranslationToNotes(rec: TranslationRecord) {
    const nowIso = new Date().toISOString();
    const newNote: SmartNote = {
      id: `note-${Date.now()}`,
      title: `Bản dịch (${rec.direction === 'en-vi' ? 'Anh → Việt' : 'Việt → Anh'})`,
      content: `${rec.translatedText}\n\n---\nGốc:\n${rec.sourceText}`,
      sourceDocName: rec.sourceDocName,
      sourcePage: rec.sourcePage,
      tags: ['Dịch thuật'],
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    setNotes((prev) => [newNote, ...prev]);
  }

  function handleSaveExcerptToNotes(
    docName: string,
    pageNumber: number,
    heading: string,
    text: string
  ) {
    const nowIso = new Date().toISOString();
    const newNote: SmartNote = {
      id: `note-${Date.now()}`,
      title: heading,
      content: text,
      sourceDocName: docName,
      sourcePage: pageNumber,
      tags: ['Trích đoạn'],
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    setNotes((prev) => [newNote, ...prev]);
    setDeskVisibility('full');
    setActiveTab('notes');
  }

  function handleRunSuggestedAction(action: SuggestedModuleAction) {
    if (action.kind === 'upload') {
      hiddenUploadInputRef.current?.click();
    } else if (action.kind === 'library') {
      setLibraryOpen(true);
    } else if (action.kind === 'extension') {
      setActiveExtensionId(action.extensionId ?? 'quiz');
      setDeskVisibility('full');
      setActiveTab('extension');
    } else if (action.kind === 'tab' && action.tab) {
      setDeskVisibility('full');
      setActiveTab(action.tab);
    } else if (action.kind === 'query' && action.query) {
      void runDeskQuery(action.query);
    }
  }

  const readerDoc = pageReader
    ? documents.find((d) => d.id === pageReader.docId) ?? null
    : null;

  return (
    <div
      className="relative flex min-h-screen flex-col items-center justify-center px-3.5 py-6 sm:px-6"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setWindowDragActive(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) {
          setWindowDragActive(false);
        }
      }}
      onDrop={async (e) => {
        e.preventDefault();
        setWindowDragActive(false);
        if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
          await handleUploadFiles(e.dataTransfer.files);
        }
      }}
    >
      <MoodBackdrop mood={mood} moodFlashKey={moodFlashKey} showWallpaper={showWallpaper} />

      {/* Preview Wallpaper Stage Test Harness (browser preview / ?debug=1 only; hidden in ?desktop=1) */}
      <PreviewWallpaperStage
        visible={showWallpaper}
        companionState={companionState}
        mockWindowVisible={mockWindowVisible}
        mockWindowRect={mockWindowRect}
        mockWindowTitle={mockWindowTitle}
        onSelectMode={handleSelectCompanionMode}
        onSendNudge={handleSendPreviewNudge}
        onToggleMockWindow={handleToggleMockWindow}
        onMoveMockWindow={handleMoveMockWindow}
        onCloseMockWindow={handleCloseMockWindow}
        onOpenQuickHelp={() => setQuickHelpOpen(true)}
      />

      {/* Hidden file picker shared by paperclip & upload actions */}
      <input
        ref={hiddenUploadInputRef}
        type="file"
        accept=".pdf,.txt,.md,.markdown,.json,.csv"
        multiple
        className="hidden"
        onChange={async (e) => {
          if (e.target.files && e.target.files.length > 0) {
            await handleUploadFiles(e.target.files);
            e.target.value = '';
          }
        }}
      />

      {/* Full-window drag-and-drop linen overlay */}
      {windowDragActive && (
        <div className="panel-reveal fixed inset-4 z-50 flex flex-col items-center justify-center rounded-[26px] border-[2.5px] border-dashed border-[var(--accent)] bg-[color-mix(in_srgb,var(--paper)_92%,transparent)] backdrop-blur-sm">
          <Upload className="rat-breathe h-10 w-10 text-[var(--accent)]" />
          <p className="font-hand mt-2 text-[26px] text-[var(--ink)]">
            thả tệp vào đây để Chuột mở công cụ tài liệu
          </p>
        </div>
      )}

      {/* Compact Corner Companion (Fullscreen Corner / Smart Dodge states) */}
      {isCompactCornerMode(companionState.mode) ? (
        <CornerPeekCompanion
          state={companionState}
          isWorking={isWorking}
          onSummonCenter={() => {
            handleSelectCompanionMode('desk_center');
            window.setTimeout(() => composerInputRef.current?.focus(), 40);
          }}
          onDismissNudge={() =>
            setCompanionState((prev) =>
              transitionCompanionState(prev, { type: 'dismiss_nudge' })
            )
          }
        />
      ) : deskVisibility === 'pocket' ? (
        <div className="relative z-10 flex min-h-[70vh] w-full flex-col items-center justify-center">
          <button
            type="button"
            data-testid="pocket-restore-trigger"
            onClick={() => {
              setDeskVisibility(hasActiveSheet ? 'full' : 'whisper');
              window.setTimeout(() => composerInputRef.current?.focus(), 40);
            }}
            className="die-cut pocket-float fixed bottom-6 right-6 z-30 flex cursor-pointer items-center gap-2.5 rounded-full px-4 py-2 font-hand text-[19px] text-[var(--ink)]"
          >
            <span
              aria-hidden="true"
              className={`h-2.5 w-2.5 rounded-full bg-[var(--accent)] ${isWorking ? 'animate-pulse' : ''}`}
            />
            <span>gọi Chuột</span>
            <span className="font-mono-tabular text-[11px] text-[var(--muted)]">⌘K</span>
          </button>
        </div>
      ) : (
        /* Chat-First Floating Companion: starts as serene Ask-RAT box, unfolds modular sheet on demand */
        <main
          data-active-route={activeRoute?.kind ?? 'none'}
          data-companion-mode={companionState.mode}
          className={`relative w-full transition-all duration-300 ${
            companionState.mode === 'behind_window'
              ? 'z-10 scale-[0.985] opacity-90'
              : 'z-30'
          } ${deskVisibility === 'whisper' ? 'max-w-[610px]' : 'max-w-[655px]'}`}
        >
          {/* Modular Notebook Sheet — unfolds with paper-stack backing above the Chuột box when triggered */}
          {deskVisibility === 'full' && (
            <div className="sheet-stack-wrap sheet-unfold w-full">
              <div className="sheet-backing" aria-hidden="true" />
              <section
                aria-label="Bàn giấy RAT Desk"
                data-testid="main-notebook-panel"
                className="linen-notebook-panel w-full px-4 pb-5 pt-4 sm:px-6 sm:pt-5"
              >
                {/* Row 1: purpl-inspired Sticker Header (Brand | Sun-Moon | Library + Tuck) */}
                <header className="relative z-10 flex flex-wrap items-center justify-between gap-2 pb-3">
                  {/* Brand sticker lockup */}
                  <button
                    type="button"
                    onClick={() => setActiveTab('desk')}
                    className="flex shrink-0 cursor-pointer items-baseline gap-2 text-left"
                  >
                    <span className="font-hand sticker-text-pop whitespace-nowrap text-[28px] leading-none tracking-[0.02em] text-[var(--ink)]">
                      rat desk
                    </span>
                    <span className="rat-sticker -rotate-2 whitespace-nowrap px-2 py-0.5 font-hand text-[13px] leading-none text-[var(--muted)]">
                      by chuột
                    </span>
                  </button>

                  {/* Center Sun / Moon mood toggle sticker */}
                  <div
                    role="group"
                    aria-label="Chọn ánh sáng bàn giấy"
                    className="die-cut inline-flex shrink-0 items-center gap-1 rounded-full p-1"
                  >
                    <button
                      type="button"
                      aria-label="Chế độ ngày giấy kem"
                      aria-pressed={mood === 'linen'}
                      onClick={() => handleChangeMood('linen')}
                      className={`inline-flex h-7 w-8 cursor-pointer items-center justify-center rounded-full transition-colors ${
                        mood === 'linen'
                          ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                          : 'text-[var(--muted)] hover:text-[var(--ink)]'
                      }`}
                    >
                      <DoodleSunIcon className={`h-4 w-4 ${mood === 'linen' ? 'sun-active-icon' : ''}`} />
                    </button>
                    <button
                      type="button"
                      aria-label="Chế độ đêm đèn dầu"
                      aria-pressed={mood === 'lantern'}
                      onClick={() => handleChangeMood('lantern')}
                      className={`inline-flex h-7 w-8 cursor-pointer items-center justify-center rounded-full transition-colors ${
                        mood === 'lantern'
                          ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                          : 'text-[var(--muted)] hover:text-[var(--ink)]'
                      }`}
                    >
                      <DoodleMoonIcon className={`h-4 w-4 ${mood === 'lantern' ? 'moon-active-icon' : ''}`} />
                    </button>
                  </div>

                  {/* Right utility stickers: On-demand file count (only when files attached) + Tuck */}
                  <div className="flex shrink-0 items-center gap-2">
                    {documents.length > 0 && (
                      <button
                        type="button"
                        data-testid="open-library-btn"
                        onClick={() => setLibraryOpen(true)}
                        className="die-cut inline-flex h-8 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full px-3 font-hand text-[15px] text-[var(--ink)]"
                      >
                        <DoodleLibraryIcon className="h-4 w-4 text-[var(--accent)]" />
                        <span>tệp ({documents.length})</span>
                      </button>
                    )}

                    <button
                      type="button"
                      data-testid="tuck-panel-btn"
                      onClick={() => setDeskVisibility('whisper')}
                      aria-label="Thu gọn bàn giấy xuống hộp thoại Chuột"
                      title="Thu gọn (Esc)"
                      className="die-cut inline-flex h-8 cursor-pointer items-center gap-1 whitespace-nowrap rounded-full px-2.5 font-hand text-[14.5px] text-[var(--muted)] hover:text-[var(--ink)]"
                    >
                      <ChevronDown className="h-3.5 w-3.5" />
                      <span className="hidden sm:inline">thu gọn</span>
                    </button>
                  </div>
                </header>

                {/* Row 2: Live Modular Tool-Call Trace Ribbon (appears cleanly when Chuột runs tools via chat) */}
                {toolSteps.length > 0 && (
                  <div
                    aria-label="Chuỗi công cụ Chuột vừa gọi"
                    data-testid="agent-tool-trace"
                    className="relative z-10 mb-3 flex flex-wrap items-center gap-1.5 border-t border-[var(--hairline)] pt-2.5 font-sans text-[11px]"
                  >
                    {toolSteps.map((st, idx) => (
                      <div key={`${st.id}-${st.status}`} className="flex items-center gap-1.5">
                        <span
                          style={{ '--stagger': idx } as CSSProperties}
                          className={`tool-pill-pop inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 ${
                            st.status === 'running'
                              ? 'border-[var(--honey)] bg-[color-mix(in_srgb,var(--glow1)_45%,var(--sticker))] text-[var(--ink)]'
                              : st.status === 'missed'
                                ? 'border-[var(--warn)] bg-[color-mix(in_srgb,var(--warn)_14%,var(--sticker))] text-[var(--warn)]'
                                : 'border-[color-mix(in_srgb,var(--accent)_45%,transparent)] bg-[color-mix(in_srgb,var(--accent)_11%,var(--sticker))] text-[var(--ink)]'
                          }`}
                        >
                          {st.status === 'running' ? (
                            <Loader2 className="h-3 w-3 animate-spin text-[var(--honey)]" />
                          ) : (
                            <Check
                              className={`h-3 w-3 ${
                                st.status === 'missed' ? 'text-[var(--warn)]' : 'text-[var(--ok)]'
                              }`}
                            />
                          )}
                          <span className="font-mono-tabular font-medium text-[var(--accent)]">
                            {st.tool}
                          </span>
                          <span className="text-[var(--muted)]">· {st.label}</span>
                        </span>
                        {idx < toolSteps.length - 1 && (
                          <span aria-hidden="true" className="text-[var(--muted)] opacity-60">
                            →
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {/* Row 3: 4 Illustrated Die-Cut Sticker Mode Controls */}
                <nav
                  aria-label="Các công cụ của RAT Desk"
                  className="relative z-10 mb-4 grid grid-cols-4 gap-2 border-y border-[var(--hairline)] py-3 sm:gap-3"
                >
                  {MODE_STICKERS.map((mode) => {
                    const active = activeTab === mode.id;
                    return (
                      <button
                        key={mode.id}
                        type="button"
                        aria-current={active ? 'page' : undefined}
                        onClick={() => setActiveTab(mode.id)}
                        className={`die-cut group flex cursor-pointer flex-col items-center justify-center gap-1 rounded-[16px] px-2 py-2 text-center ${mode.tilt} ${
                          active ? 'die-cut-active' : 'text-[var(--ink)]'
                        }`}
                      >
                        <span
                          className={`grid h-9 w-9 place-items-center rounded-full transition-transform duration-200 group-hover:-rotate-6 group-hover:scale-110 ${
                            active
                              ? 'bg-[var(--sticker-rim)] shadow-[0_2px_6px_-2px_var(--shadow-ink)]'
                              : 'bg-[color-mix(in_srgb,var(--paper-alt)_75%,transparent)]'
                          }`}
                        >
                          {mode.renderIcon()}
                        </span>
                        <span className="font-hand whitespace-nowrap text-[15.5px] leading-none tracking-[0.01em] sm:text-[16.5px]">
                          {mode.label}
                        </span>
                      </button>
                    );
                  })}
                </nav>

                {/* Row 4: Active Modular Surface (smooth swap animation per module) */}
                <div key={activeTab} className="module-swap relative z-10">
                  {activeTab === 'desk' && (
                    <ChuotCard
                      result={currentResult}
                      steps={steps}
                      isWorking={isWorking}
                      canGoBack={deskHistory.length > 1}
                      onGoBack={() => {
                        if (deskHistory.length <= 1) return;
                        const nextHistory = deskHistory.slice(0, -1);
                        setDeskHistory(nextHistory);
                        setSteps(stepsForDeskResult(nextHistory[nextHistory.length - 1]));
                        setVoiceLine('');
                        setIsWorking(false);
                      }}
                      onCopyAnswer={handleCopyAnswer}
                      copied={copiedAnswer}
                      onOpenPage={handleOpenPage}
                      onSaveToNotes={handleSaveDeskResultToNotes}
                      savedNoteIds={savedResultIds}
                      onAskAboutHit={(hit: SearchHit) => {
                        void runDeskQuery(
                          `Tóm tắt ý chính của ${hit.heading || `trang ${hit.pageNumber}`} trong ${hit.docName}?`,
                          hit.docId
                        );
                      }}
                      onPickDifferentFile={() => {
                        setSelectedDocId(null);
                        setLibraryOpen(true);
                      }}
                      onUploadClick={() => hiddenUploadInputRef.current?.click()}
                      onFocusComposer={() => composerInputRef.current?.focus()}
                      onRunSlashCommand={(cmd) => void runDeskQuery(cmd)}
                      onRetryQuery={(q) => void runDeskQuery(q)}
                      onRunSuggestedAction={handleRunSuggestedAction}
                    />
                  )}

                  {activeTab === 'translate' && (
                    <TranslateWorkspace
                      sourceText={translateSource}
                      direction={translateDirection}
                      onChangeSource={setTranslateSource}
                      onChangeDirection={setTranslateDirection}
                      onTranslate={(text, dir) => handleTranslate(text, dir)}
                      loading={translateLoading}
                      error={translateError}
                      activeRecord={activeTranslation}
                      history={translateHistory}
                      onSelectHistory={(rec) => {
                        setActiveTranslation(rec);
                        setTranslateSource(rec.sourceText);
                        setTranslateDirection(rec.direction);
                      }}
                      onSaveToNotes={handleSaveTranslationToNotes}
                    />
                  )}

                  {activeTab === 'extension' && (
                    <ExtensionHost
                      extension={getExtension(activeExtensionId) ?? null}
                      runResult={
                        extensionResult?.extensionId === activeExtensionId ? extensionResult : null
                      }
                      loading={extensionLoading}
                      error={extensionError}
                      documents={documents}
                      onGenerateQuiz={(doc, topic, count) =>
                        handleRunExtension(
                          'quiz',
                          topic
                            ? `tạo ${count} câu trắc nghiệm: ${topic}`
                            : `tạo ${count} câu trắc nghiệm`,
                          doc.id
                        )
                      }
                      onOpenPage={(docId, page) => handleOpenPage(docId, page)}
                      onUploadClick={() => hiddenUploadInputRef.current?.click()}
                      onOpenLibrary={() => setLibraryOpen(true)}
                      onSaveNote={(title, content, tags) => {
                        const nowIso = new Date().toISOString();
                        const newNote: SmartNote = {
                          id: `note-${Date.now()}`,
                          title,
                          content,
                          tags: tags && tags.length > 0 ? tags : ['Bàn giao'],
                          createdAt: nowIso,
                          updatedAt: nowIso,
                        };
                        setNotes((prev) => [newNote, ...prev]);
                        setVoiceLine('đã lưu kế hoạch bàn giao vào sổ tay cho bạn.');
                      }}
                      onRunCommand={(cmd) => void runDeskQuery(cmd)}
                      onOpenTab={(tab) => setActiveTab(tab)}
                    />
                  )}

                  {activeTab === 'notes' && (
                    <NotesWorkspace
                      notes={notes}
                      onCreateNote={(title, content, tags) => {
                        const nowIso = new Date().toISOString();
                        const newNote: SmartNote = {
                          id: `note-${Date.now()}`,
                          title,
                          content,
                          tags,
                          createdAt: nowIso,
                          updatedAt: nowIso,
                        };
                        setNotes((prev) => [newNote, ...prev]);
                      }}
                      onUpdateNote={(id, title, content) => {
                        const nowIso = new Date().toISOString();
                        setNotes((prev) =>
                          prev.map((n) =>
                            n.id === id
                              ? {
                                  ...n,
                                  title,
                                  content,
                                  createdAt: n.createdAt ?? n.updatedAt,
                                  updatedAt: nowIso,
                                }
                              : n
                          )
                        );
                      }}
                      onDeleteNote={(id) => setNotes((prev) => prev.filter((n) => n.id !== id))}
                    />
                  )}
                </div>
              </section>
            </div>
          )}

          {/* Primary Chat-First Box: Floating Hand-Inked Chuột Dialogue & Command Box */}
          <DeskComposer
            inputRef={composerInputRef}
            value={composerText}
            onChange={setComposerText}
            onSubmit={(q) => void runDeskQuery(q)}
            onAttachClick={() => hiddenUploadInputRef.current?.click()}
            onOpenLibrary={() => setLibraryOpen(true)}
            disabled={isWorking}
            docCount={documents.length}
            scopeLabel={
              selectedDoc
                ? `tệp: ${selectedDoc.name}`
                : documents.length > 0
                  ? `toàn bộ ${documents.length} tệp`
                  : 'chưa có tệp · thêm tệp'
            }
            voiceLine={voiceLine}
            isTypingVoice={isTypingVoice}
            deskVisibility={deskVisibility}
            hasActiveSheet={hasActiveSheet}
            mood={mood}
            onChangeMood={handleChangeMood}
            onExpandDesk={() => setDeskVisibility('full')}
            onHideToPocket={() => setDeskVisibility('pocket')}
            pokeStage={pokeStage}
            pokeBurstKey={pokeBurstKey}
            onPokeMascot={handlePokeMascot}
          />
        </main>
      )}

      {/* Slide-Over Document Library Drawer (hidden until summoned) */}
      <DocumentSidebar
        documents={documents}
        selectedDocId={selectedDocId}
        onSelectDoc={(docId) => setSelectedDocId(docId)}
        onInspectDoc={(docId, page) => handleOpenPage(docId, page ?? 1)}
        onUploadFiles={handleUploadFiles}
        onDeleteDoc={(docId) => {
          setDocuments((prev) => prev.filter((d) => d.id !== docId));
          if (selectedDocId === docId) setSelectedDocId(null);
          if (pageReader?.docId === docId) setPageReader(null);
        }}
        uploading={uploading}
        uploadError={uploadError}
        open={libraryOpen}
        onClose={() => {
          setLibraryOpen(false);
          if (activeRoute?.kind === 'library') {
            setActiveRoute(null);
          }
        }}
        calm={calm}
        onToggleCalm={() => setCalm((c) => !c)}
      />

      {/* Slide-Over Page Reader Sheet */}
      {readerDoc && pageReader && (
        <PageReaderPane
          document={readerDoc}
          pageNumber={pageReader.pageNumber}
          highlightTerms={pageReader.highlightTerms}
          onChangePage={(p) =>
            setPageReader((prev) => (prev ? { ...prev, pageNumber: p } : null))
          }
          onClose={() => setPageReader(null)}
          onAskAboutPage={(doc, p) => {
            setPageReader(null);
            setSelectedDocId(doc.id);
            setDeskVisibility('full');
            setActiveTab('desk');
            setComposerText(`Tóm tắt nội dung trang ${p} của ${doc.name}?`);
            composerInputRef.current?.focus();
          }}
          onTranslatePage={(text, docName, p) => {
            setPageReader(null);
            setTranslateSource(text);
            setTranslateDirection('vi-en');
            setDeskVisibility('full');
            setActiveTab('translate');
            void handleTranslate(text, 'vi-en', { docName, page: p });
          }}
          onSaveExcerpt={handleSaveExcerptToNotes}
        />
      )}
      {/* Preview Debug Mode: Chuột Lab (hidden unless ?debug=1, /rat debug, or Alt+Shift+D) */}
      <DebugLabDrawer
        enabled={debugMode}
        onDisable={() => {
          setDebugMode(false);
          setDebugSlowMo(false);
        }}
        mood={mood}
        onToggleMood={() => handleChangeMood(mood === 'linen' ? 'lantern' : 'linen')}
        isDesktopShell={desktopShell}
        showWallpaper={showWallpaper}
        onToggleWallpaper={() => setShowWallpaper((w) => !w)}
        slowMo={debugSlowMo}
        onToggleSlowMo={() => setDebugSlowMo((s) => !s)}
        calm={calm}
        onToggleCalm={() => setCalm((c) => !c)}
        deskVisibility={deskVisibility}
        onChangeVisibility={setDeskVisibility}
        activeRoute={activeRoute}
        steps={steps}
        currentResult={currentResult}
        docCount={documents.length}
        seededDocCount={documents.filter((d) => d.isSeeded).length}
        noteCount={notes.length}
        onLoadSampleDocs={handleLoadSampleDocs}
        onClearSampleDocs={handleClearSampleDocs}
        onRunPlainSearchDemo={runDebugPlainSearchDemo}
        onRunVerifiedQaDemo={() => void runDebugQaDemo('verified')}
        onRunMismatchQaDemo={() => void runDebugQaDemo('mismatch')}
        onRunMissedGateDemo={runDebugMissedGateDemo}
        onPokeMascot={handlePokeMascot}
        companionState={companionState}
        onSelectCompanionMode={handleSelectCompanionMode}
        onOpenQuickHelp={() => setQuickHelpOpen(true)}
      />

      {/* Quick Help Keyboard Shortcuts Modal (? or Cmd/Ctrl+/) */}
      <QuickHelpModal open={quickHelpOpen} onClose={() => setQuickHelpOpen(false)} />
    </div>
  );
}
