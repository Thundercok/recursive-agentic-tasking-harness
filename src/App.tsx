import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronDown, Upload } from 'lucide-react';
import type {
  DeskResult,
  DeskVisibility,
  Mood,
  PageReaderState,
  QuizSet,
  SearchHit,
  SmartNote,
  StepState,
  TranslationRecord,
  WorkspaceDocument,
  WorkspaceTab,
} from './types';
import { SEED_DOCUMENTS, SEED_NOTES, SEED_QUIZ } from './data/seedDocuments';
import { hybridSearchPages, verifyAnswerAgainstEvidence } from './engine/hybridSearch';
import { routeComposerIntent } from './engine/goalRouter';
import { executeSlashCommand } from './engine/slashCommands';
import { parseUploadedFile } from './engine/pdfParser';
import { MoodBackdrop } from './components/MoodBackdrop';
import {
  DoodleDeskIcon,
  DoodleLibraryIcon,
  DoodleMoonIcon,
  DoodleMouseBadge,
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
import { QuizWorkspace } from './components/QuizWorkspace';
import { NotesWorkspace } from './components/NotesWorkspace';

const STORAGE_DOCS_KEY = 'rat_desk_custom_docs_v1';
const STORAGE_NOTES_KEY = 'rat_desk_notes_v1';
const STORAGE_MOOD_KEY = 'rat_desk_mood_v2';
const STORAGE_CALM_KEY = 'rat_desk_calm_v1';

const INITIAL_DESK_RESULT: DeskResult = {
  id: 'seed-initial-answer',
  kind: 'answer',
  query: 'Điều kiện chuyển tiếp và công nhận tín chỉ tương đương giữa hai chương trình là gì?',
  fileName: 'Quy chế học vụ 2026.pdf',
  docId: 'doc-quy-che-2026',
  pageNumber: 8,
  title: 'Điều kiện công nhận tín chỉ',
  bullets: [
    { term: 'Điểm số tối thiểu', detail: 'học phần đạt từ điểm C trở lên (6.5/10 hoặc 2.0/4.0).' },
    {
      term: 'Tương đương chương trình',
      detail: 'khối lượng kiến thức và đề cương chi tiết đạt tối thiểu 80% độ tương đồng.',
    },
    {
      term: 'Thời hạn bảo lưu',
      detail: 'không quá 5 năm tính đến thời điểm nộp hồ sơ xét chuyển đổi.',
    },
  ],
  sources: [
    {
      docId: 'doc-quy-che-2026',
      docName: 'Quy chế học vụ 2026.pdf',
      pageNumber: 8,
      section: 'mục 8 · chuyển đổi tín chỉ',
      excerpt:
        'Điều kiện chuyển tiếp và công nhận tín chỉ tương đương giữa hai chương trình đào tạo gồm 3 yêu cầu bắt buộc...',
    },
  ],
  verification: {
    passed: true,
    matchRatio: 0.92,
    matchedClaims: 18,
    totalClaims: 20,
    label: 'đạt kiểm tra',
  },
  createdAt: '2026-11-30',
};

const DONE_STEPS: StepState = { find: 'done', check: 'done', quote: 'done' };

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
    id: 'quiz',
    label: 'ôn tập',
    sub: 'quiz',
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
  const [calm, setCalm] = useState<boolean>(() =>
    loadStoredJson<boolean>(
      STORAGE_CALM_KEY,
      typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
    )
  );

  // 3-tier non-intrusive floating visibility: full | whisper | pocket
  const [deskVisibility, setDeskVisibility] = useState<DeskVisibility>('full');
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('desk');
  const [documents, setDocuments] = useState<WorkspaceDocument[]>(() => {
    const custom = loadStoredJson<WorkspaceDocument[]>(STORAGE_DOCS_KEY, []);
    return [...custom, ...SEED_DOCUMENTS];
  });
  const [selectedDocId, setSelectedDocId] = useState<string | null>(null);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [windowDragActive, setWindowDragActive] = useState(false);

  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const hiddenUploadInputRef = useRef<HTMLInputElement>(null);

  // Desk state & navigation stack
  const [deskHistory, setDeskHistory] = useState<DeskResult[]>([INITIAL_DESK_RESULT]);
  const [steps, setSteps] = useState<StepState>(DONE_STEPS);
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

  // Quiz state
  const [activeQuiz, setActiveQuiz] = useState<QuizSet>(SEED_QUIZ);
  const [quizLoading, setQuizLoading] = useState(false);
  const [quizError, setQuizError] = useState<string | null>(null);

  // Notes state
  const [notes, setNotes] = useState<SmartNote[]>(() =>
    loadStoredJson<SmartNote[]>(STORAGE_NOTES_KEY, SEED_NOTES)
  );
  const [savedResultIds, setSavedResultIds] = useState<Set<string>>(new Set());

  const currentResult = deskHistory[deskHistory.length - 1] ?? INITIAL_DESK_RESULT;
  const selectedDoc = documents.find((d) => d.id === selectedDocId) ?? null;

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
    const state = isWorking
      ? 'working'
      : currentResult.kind === 'missed'
        ? 'missed'
        : 'done';
    document.body.dataset.deskState = state;
  }, [isWorking, currentResult.kind]);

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
    (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, calm ? Math.min(ms, 25) : ms)),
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
        await new Promise<void>((resolve) => window.setTimeout(resolve, 18));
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
    try {
      const parsed: WorkspaceDocument[] = [];
      for (const file of Array.from(files)) {
        const doc = await parseUploadedFile(file);
        parsed.push(doc);
      }
      if (parsed.length > 0) {
        setDocuments((prev) => [...parsed, ...prev]);
        setSelectedDocId(parsed[0].id);
        setDeskVisibility('full');
        setPageReader({
          docId: parsed[0].id,
          pageNumber: parsed[0].pages[0]?.pageNumber ?? 1,
          highlightTerms: [],
        });
      }
    } catch (err) {
      setUploadError(
        err instanceof Error ? `Không đọc được tệp: ${err.message}` : 'Không thể đọc tệp vừa chọn.'
      );
    } finally {
      setUploading(false);
    }
  }, []);

  const handleTranslate = useCallback(
    async (
      text: string,
      direction: 'en-vi' | 'vi-en',
      meta?: { docName?: string; page?: number }
    ) => {
      setTranslateLoading(true);
      setTranslateError(null);
      try {
        const resp = await fetch('/api/translate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text, direction }),
        });
        const data = await resp.json();
        if (!resp.ok) {
          throw new Error(data.error || `Lỗi dịch thuật (${resp.status})`);
        }
        const record: TranslationRecord = {
          id: `tr-${Date.now()}`,
          direction: data.direction || direction,
          sourceText: text,
          translatedText: data.translatedText || '',
          glossary: Array.isArray(data.glossary) ? data.glossary : [],
          sourceDocName: meta?.docName,
          sourcePage: meta?.page,
          createdAt: new Date().toISOString().slice(0, 10),
        };
        setActiveTranslation(record);
        setTranslateHistory((prev) => [record, ...prev.slice(0, 14)]);
      } catch (err) {
        setTranslateError(err instanceof Error ? err.message : 'Không thể dịch văn bản.');
      } finally {
        setTranslateLoading(false);
      }
    },
    []
  );

  const handleGenerateQuiz = useCallback(
    async (doc: WorkspaceDocument, topic: string, count: number) => {
      setQuizLoading(true);
      setQuizError(null);
      try {
        const resp = await fetch('/api/quiz', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            docName: doc.name,
            topic,
            count,
            pages: doc.pages,
          }),
        });
        const data = await resp.json();
        if (!resp.ok) {
          throw new Error(data.error || `Không tạo được đề (${resp.status})`);
        }
        const questions = Array.isArray(data.questions)
          ? data.questions.map(
              (
                q: {
                  question: string;
                  options: string[];
                  correctIndex: number;
                  explanation: string;
                  sourcePage: number;
                },
                idx: number
              ) => ({
                id: `q-${Date.now()}-${idx}`,
                question: q.question,
                options: q.options,
                correctIndex: q.correctIndex,
                explanation: q.explanation,
                sourcePage: q.sourcePage || doc.pages[0]?.pageNumber || 1,
              })
            )
          : [];
        if (questions.length === 0) {
          throw new Error('Mô hình không trả về câu hỏi hợp lệ. Hãy thử lại.');
        }
        setActiveQuiz({
          id: `quiz-${Date.now()}`,
          docId: doc.id,
          docName: doc.name,
          title: data.title || `Ôn tập: ${doc.name}`,
          questions,
          createdAt: new Date().toISOString().slice(0, 10),
        });
      } catch (err) {
        setQuizError(err instanceof Error ? err.message : 'Không thể tạo bộ câu hỏi.');
      } finally {
        setQuizLoading(false);
      }
    },
    []
  );

  const runDeskQuery = useCallback(
    async (rawInput: string, overrideDocId?: string | null) => {
      const trimmed = rawInput.trim();
      if (!trimmed) return;
      setComposerText('');
      setDeskVisibility('full');
      setActiveTab('desk');

      const intent = routeComposerIntent(trimmed);
      const effectiveDocId = overrideDocId !== undefined ? overrideDocId : selectedDocId;
      const scopeDoc = documents.find((d) => d.id === effectiveDocId) ?? null;

      // 1. Slash command (/rat ...)
      if (intent.type === 'command') {
        const spec = executeSlashCommand(intent.command, documents, notes);
        setIsWorking(false);
        setVoiceLine(`xong lệnh ${intent.command}.`);
        setSteps(DONE_STEPS);
        pushDeskResult({
          id: `cmd-${Date.now()}`,
          kind: 'command',
          query: intent.command,
          fileName: 'RAT Web Kernel',
          commandSpec: spec,
          createdAt: new Date().toISOString().slice(0, 10),
        });
        return;
      }

      // 2. Translation routing
      if (intent.type === 'translate') {
        setTranslateSource(intent.text);
        setTranslateDirection(intent.direction);
        setActiveTab('translate');
        setVoiceLine('chuyển sang bàn dịch thuật nhé.');
        void handleTranslate(intent.text, intent.direction);
        return;
      }

      // 3. Quiz routing
      if (intent.type === 'quiz') {
        const targetDoc = scopeDoc ?? documents[0];
        setActiveTab('quiz');
        setVoiceLine('để Chuột soạn bộ câu hỏi ôn tập.');
        if (targetDoc) {
          void handleGenerateQuiz(targetDoc, intent.topic, 4);
        }
        return;
      }

      const myRun = ++runIdRef.current;

      // 4. Instant Hybrid Search
      if (intent.type === 'search') {
        const hits = hybridSearchPages(documents, intent.query, {
          docId: effectiveDocId ?? undefined,
          limit: 6,
        });

        if (hits.length === 0) {
          setIsWorking(false);
          setVoiceLine('chưa thấy đoạn nào khớp từ khóa đó.');
          setSteps({ find: 'missed', check: '', quote: '' });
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
        setSteps(DONE_STEPS);
        pushDeskResult({
          id: `search-${Date.now()}`,
          kind: 'search',
          query: trimmed,
          fileName: scopeDoc ? scopeDoc.name : `${hits[0].docName} (+${Math.max(0, hits.length - 1)} đoạn)`,
          docId: hits[0].docId,
          pageNumber: hits[0].pageNumber,
          searchHits: hits,
          createdAt: new Date().toISOString().slice(0, 10),
        });
        return;
      }

      // 5. Grounded Cited Q&A with StepStickers & VoiceLine
      setIsWorking(true);
      setSteps({ find: 'working', check: '', quote: '' });
      const placeholderId = `ask-${Date.now()}`;
      pushDeskResult({
        id: placeholderId,
        kind: 'answer',
        query: trimmed,
        fileName: scopeDoc ? scopeDoc.name : `Đang quét ${documents.length} tệp…`,
        createdAt: new Date().toISOString().slice(0, 10),
      });

      await sayVoice('để Chuột tìm trong tệp nhé.', myRun);
      await sleep(300);
      if (myRun !== runIdRef.current) return;

      const hits = hybridSearchPages(documents, trimmed, {
        docId: effectiveDocId ?? undefined,
        limit: 4,
      });

      if (hits.length === 0) {
        setSteps({ find: 'missed', check: '', quote: '' });
        await sayVoice('tệp này không nói gì về điều đó.', myRun);
        await sleep(360);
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
        const resp = await fetch('/api/ask', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ query: trimmed, passages }),
        });
        const data = await resp.json();
        await voicePromise;
        if (myRun !== runIdRef.current) return;

        if (!resp.ok) {
          throw new Error(data.error || `Lỗi máy chủ (${resp.status})`);
        }

        if (data.found === false) {
          setSteps({ find: 'missed', check: '', quote: '' });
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
        await sleep(200);
        if (myRun !== runIdRef.current) return;

        const bullets: Array<{ term: string; detail: string }> = Array.isArray(data.bullets)
          ? data.bullets
          : [];
        const primaryIdx =
          typeof data.primarySourceIndex === 'number' &&
          data.primarySourceIndex >= 0 &&
          data.primarySourceIndex < passages.length
            ? data.primarySourceIndex
            : 0;
        const primary = passages[primaryIdx];

        const combinedAnswerText = [
          data.title ?? '',
          ...bullets.map((b) => `${b.term} ${b.detail}`),
        ].join(' ');
        const verification = verifyAnswerAgainstEvidence(
          combinedAnswerText,
          passages.map((p) => p.text)
        );

        setSteps(DONE_STEPS);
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
      documents,
      notes,
      selectedDocId,
      pushDeskResult,
      sayVoice,
      sleep,
      handleTranslate,
      handleGenerateQuiz,
    ]
  );

  // Global keyboard shortcuts:
  // - Cmd/Ctrl+K or '/' summons the desk & focuses Chuột input
  // - Escape unwinds overlays -> desk history -> full -> whisper -> pocket
  // - Cmd/Ctrl+1..3 opens search hits
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      const isEditing =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.tagName === 'SELECT' ||
        target?.isContentEditable;

      if (((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') || (e.key === '/' && !isEditing)) {
        e.preventDefault();
        setDeskVisibility((prev) => (prev === 'pocket' ? 'full' : prev));
        window.setTimeout(() => composerInputRef.current?.focus(), 20);
        return;
      }

      if (e.key === 'Escape') {
        if (pageReader) {
          setPageReader(null);
          return;
        }
        if (libraryOpen) {
          setLibraryOpen(false);
          return;
        }
        if (deskVisibility === 'full') {
          if (activeTab === 'desk' && deskHistory.length > 1) {
            setDeskHistory((prev) => prev.slice(0, -1));
            setSteps(DONE_STEPS);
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
        if (activeTab === 'desk' && currentResult.kind === 'search' && currentResult.searchHits) {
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
  }, [activeTab, currentResult, deskHistory.length, deskVisibility, libraryOpen, pageReader, handleOpenPage]);

  function handleCopyAnswer() {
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
    const newNote: SmartNote = {
      id: `note-${Date.now()}`,
      title: res.title || res.query.slice(0, 60),
      content,
      sourceDocName: res.fileName,
      sourcePage: res.pageNumber,
      tags: ['Từ Chuột'],
      updatedAt: new Date().toISOString().slice(0, 10),
    };
    setNotes((prev) => [newNote, ...prev]);
    setSavedResultIds((prev) => new Set(prev).add(res.id));
  }

  function handleSaveTranslationToNotes(rec: TranslationRecord) {
    const newNote: SmartNote = {
      id: `note-${Date.now()}`,
      title: `Bản dịch (${rec.direction === 'en-vi' ? 'Anh → Việt' : 'Việt → Anh'})`,
      content: `${rec.translatedText}\n\n---\nGốc:\n${rec.sourceText}`,
      sourceDocName: rec.sourceDocName,
      sourcePage: rec.sourcePage,
      tags: ['Dịch thuật'],
      updatedAt: new Date().toISOString().slice(0, 10),
    };
    setNotes((prev) => [newNote, ...prev]);
  }

  function handleSaveExcerptToNotes(
    docName: string,
    pageNumber: number,
    heading: string,
    text: string
  ) {
    const newNote: SmartNote = {
      id: `note-${Date.now()}`,
      title: heading,
      content: text,
      sourceDocName: docName,
      sourcePage: pageNumber,
      tags: ['Trích đoạn'],
      updatedAt: new Date().toISOString().slice(0, 10),
    };
    setNotes((prev) => [newNote, ...prev]);
    setDeskVisibility('full');
    setActiveTab('notes');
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
      <MoodBackdrop />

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
        <div className="fixed inset-4 z-50 flex flex-col items-center justify-center rounded-[26px] border-[2.5px] border-dashed border-[var(--accent)] bg-[color-mix(in_srgb,var(--paper)_90%,transparent)] backdrop-blur-sm">
          <Upload className="h-9 w-9 text-[var(--accent)]" />
          <p className="font-hand mt-2 text-[26px] text-[var(--ink)]">
            thả tệp PDF, MD hoặc TXT vào bàn giấy của Chuột
          </p>
        </div>
      )}

      {/* Corner Pocket Mode: tiny non-intrusive die-cut trigger */}
      {deskVisibility === 'pocket' ? (
        <div className="relative z-10 flex min-h-[70vh] w-full flex-col items-center justify-center">
          <button
            type="button"
            data-testid="pocket-restore-trigger"
            onClick={() => {
              setDeskVisibility('full');
              window.setTimeout(() => composerInputRef.current?.focus(), 40);
            }}
            className="die-cut fixed bottom-6 right-6 z-30 flex cursor-pointer items-center gap-2.5 rounded-full px-4 py-2.5 font-hand text-[19px] text-[var(--ink)]"
          >
            <DoodleMouseBadge className="h-7 w-7" />
            <span>gọi Chuột</span>
            <span className="font-mono-tabular text-[11px] text-[var(--muted)]">⌘K</span>
          </button>
        </div>
      ) : (
        /* Compact Floating Two-Panel Desktop Companion (purpl silhouette) */
        <main
          className={`relative z-10 w-full transition-all duration-200 ${
            deskVisibility === 'whisper'
              ? 'mt-auto mb-4 max-w-[600px]'
              : 'max-w-[650px]'
          }`}
        >
          {/* Panel 1: Floating Cream Notebook Panel (folds away smoothly in whisper mode) */}
          {deskVisibility === 'full' && (
            <section
              aria-label="Bàn giấy RAT Desk"
              data-testid="main-notebook-panel"
              className="linen-notebook-panel panel-reveal w-full px-4 pb-5 pt-4 sm:px-6 sm:pt-5"
            >
              {/* Row 1: purpl-inspired Sticker Header (Brand | Sun-Moon | Library + Tuck) */}
              <header className="relative z-10 flex flex-wrap items-center justify-between gap-2 pb-3.5">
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

                {/* Center Sun / Moon mood toggle sticker (purpl homage) */}
                <div
                  role="group"
                  aria-label="Chọn ánh sáng bàn giấy"
                  className="die-cut inline-flex shrink-0 items-center gap-1 rounded-full p-1"
                >
                  <button
                    type="button"
                    aria-label="Chế độ ngày giấy kem"
                    aria-pressed={mood === 'linen'}
                    onClick={() => setMood('linen')}
                    className={`inline-flex h-7 w-8 cursor-pointer items-center justify-center rounded-full transition-colors ${
                      mood === 'linen'
                        ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                        : 'text-[var(--muted)] hover:text-[var(--ink)]'
                    }`}
                  >
                    <DoodleSunIcon className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    aria-label="Chế độ đêm đèn dầu"
                    aria-pressed={mood === 'lantern'}
                    onClick={() => setMood('lantern')}
                    className={`inline-flex h-7 w-8 cursor-pointer items-center justify-center rounded-full transition-colors ${
                      mood === 'lantern'
                        ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                        : 'text-[var(--muted)] hover:text-[var(--ink)]'
                    }`}
                  >
                    <DoodleMoonIcon className="h-4 w-4" />
                  </button>
                </div>

                {/* Right utility stickers: Library drawer + Tuck away */}
                <div className="flex shrink-0 items-center gap-2">
                  <button
                    type="button"
                    data-testid="open-library-btn"
                    onClick={() => setLibraryOpen(true)}
                    className="die-cut inline-flex h-8 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full px-3 font-hand text-[15px] text-[var(--ink)]"
                  >
                    <DoodleLibraryIcon className="h-4 w-4 text-[var(--accent)]" />
                    <span>thư viện ({documents.length})</span>
                  </button>

                  <button
                    type="button"
                    data-testid="tuck-panel-btn"
                    onClick={() => setDeskVisibility('whisper')}
                    aria-label="Thu gọn bàn giấy xuống thanh Chuột"
                    title="Thu gọn (Esc)"
                    className="die-cut inline-flex h-8 cursor-pointer items-center gap-1 whitespace-nowrap rounded-full px-2.5 font-hand text-[14.5px] text-[var(--muted)] hover:text-[var(--ink)]"
                  >
                    <ChevronDown className="h-3.5 w-3.5" />
                    <span className="hidden sm:inline">thu gọn</span>
                  </button>
                </div>
              </header>

              {/* Row 2: 4 Illustrated Die-Cut Sticker Mode Controls */}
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
                        className={`grid h-9 w-9 place-items-center rounded-full transition-transform duration-150 group-hover:scale-105 ${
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

              {/* Row 3: Active Mode Surface */}
              <div className="relative z-10">
                {activeTab === 'desk' && (
                  <ChuotCard
                    result={currentResult}
                    steps={steps}
                    isWorking={isWorking}
                    canGoBack={deskHistory.length > 1}
                    onGoBack={() => {
                      setDeskHistory((prev) => (prev.length > 1 ? prev.slice(0, -1) : prev));
                      setSteps(DONE_STEPS);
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
                    onFocusComposer={() => composerInputRef.current?.focus()}
                    onRunSlashCommand={(cmd) => void runDeskQuery(cmd)}
                    onRetryQuery={(q) => void runDeskQuery(q)}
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

                {activeTab === 'quiz' && (
                  <QuizWorkspace
                    documents={documents}
                    activeQuiz={activeQuiz}
                    onGenerateQuiz={handleGenerateQuiz}
                    generating={quizLoading}
                    error={quizError}
                    onOpenPage={(docId, page) => handleOpenPage(docId, page)}
                  />
                )}

                {activeTab === 'notes' && (
                  <NotesWorkspace
                    notes={notes}
                    onCreateNote={(title, content, tags) => {
                      const newNote: SmartNote = {
                        id: `note-${Date.now()}`,
                        title,
                        content,
                        tags,
                        updatedAt: new Date().toISOString().slice(0, 10),
                      };
                      setNotes((prev) => [newNote, ...prev]);
                    }}
                    onUpdateNote={(id, title, content) => {
                      setNotes((prev) =>
                        prev.map((n) =>
                          n.id === id
                            ? { ...n, title, content, updatedAt: new Date().toISOString().slice(0, 10) }
                            : n
                        )
                      );
                    }}
                    onDeleteNote={(id) => setNotes((prev) => prev.filter((n) => n.id !== id))}
                  />
                )}
              </div>
            </section>
          )}

          {/* Panel 2: Floating Hand-Inked Chuột Dialogue & Command Box */}
          <DeskComposer
            inputRef={composerInputRef}
            value={composerText}
            onChange={setComposerText}
            onSubmit={(q) => void runDeskQuery(q)}
            onAttachClick={() => hiddenUploadInputRef.current?.click()}
            onOpenLibrary={() => setLibraryOpen(true)}
            disabled={isWorking}
            scopeLabel={
              selectedDoc
                ? `tệp: ${selectedDoc.name}`
                : `toàn bộ ${documents.length} tệp`
            }
            voiceLine={voiceLine}
            isTypingVoice={isTypingVoice}
            deskVisibility={deskVisibility}
            onExpandDesk={() => setDeskVisibility('full')}
            onHideToPocket={() => setDeskVisibility('pocket')}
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
        onClose={() => setLibraryOpen(false)}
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
          onSaveExcerpt={(docName, p, heading, text) => {
            setPageReader(null);
            handleSaveExcerptToNotes(docName, p, heading, text);
          }}
        />
      )}
    </div>
  );
}
