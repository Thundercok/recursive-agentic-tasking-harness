import type { QuizQuestion, QuizSet, WorkspaceDocument } from '../types';
import { registerExtension } from './extensions';
import type { DeskExtension, ExtensionContext, ExtensionRunResult } from './extensions';

export interface QuizExtensionPayload {
  quiz: QuizSet | null;
  topic: string;
  docId: string | null;
  count: number;
}

const QUIZ_TRIGGER_RE =
  /^(?:mở\s+)?(?:quiz|trắc nghiệm|trac nghiem|tạo\s+(?:\d+\s+)?câu\s+(?:hỏi\s+)?trắc nghiệm|tao\s+(?:\d+\s+)?cau\s+(?:hoi\s+)?trac nghiem|ôn tập|on tap)\b/i;

const QUIZ_STRIP_RE =
  /^(?:mở\s+)?(?:quiz|trắc nghiệm|trac nghiem|tạo\s+(?:\d+\s+)?câu\s+(?:hỏi\s+)?trắc nghiệm|tao\s+(?:\d+\s+)?cau\s+(?:hoi\s+)?trac nghiem|ôn tập|on tap)\s*[:\-]?\s*/i;

export function parseQuizCommand(rawInput: string): { topic: string; count: number } {
  const trimmed = rawInput.trim();
  const countMatch = trimmed.match(/\b(\d+)\s+c[aâ]u\b/i);
  const parsedCount = countMatch ? Number(countMatch[1]) : 4;
  const count = Math.max(3, Math.min(8, Number.isFinite(parsedCount) ? parsedCount : 4));
  const topic = trimmed.replace(QUIZ_STRIP_RE, '').trim();
  return { topic, count };
}

export async function generateQuizForDocument(
  doc: WorkspaceDocument,
  topic: string,
  count: number,
  fetchImpl: typeof fetch = globalThis.fetch
): Promise<QuizSet> {
  const resp = await fetchImpl('/api/quiz', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      docName: doc.name,
      topic,
      count,
      pages: doc.pages,
    }),
  });
  const data = (await resp.json()) as {
    title?: string;
    questions?: Array<{
      question: string;
      options: string[];
      correctIndex: number;
      explanation: string;
      sourcePage: number;
    }>;
    error?: string;
  };
  if (!resp.ok) {
    throw new Error(data.error || `Không tạo được đề (${resp.status})`);
  }

  const questions: QuizQuestion[] = Array.isArray(data.questions)
    ? data.questions.map((q, idx) => ({
        id: `q-${Date.now()}-${idx}`,
        question: q.question,
        options: q.options,
        correctIndex: q.correctIndex,
        explanation: q.explanation,
        sourcePage: q.sourcePage || doc.pages[0]?.pageNumber || 1,
      }))
    : [];

  if (questions.length === 0) {
    throw new Error('Mô hình không trả về câu hỏi hợp lệ. Hãy thử lại.');
  }

  return {
    id: `quiz-${Date.now()}`,
    docId: doc.id,
    docName: doc.name,
    title: data.title || `Ôn tập: ${doc.name}`,
    questions,
    createdAt: new Date().toISOString().slice(0, 10),
  };
}

export const quizExtension: DeskExtension<QuizExtensionPayload> = {
  id: 'quiz',
  label: 'ôn tập',
  toolTag: 'quiz_studio',

  match(input: string) {
    const trimmed = input.trim();
    if (!QUIZ_TRIGGER_RE.test(trimmed)) return null;
    const { topic } = parseQuizCommand(trimmed);
    return {
      matched: true,
      payload: topic,
      label: topic ? `ôn tập: ${topic}` : 'mở góc ôn tập',
    };
  },

  async run(
    input: string,
    ctx: ExtensionContext
  ): Promise<ExtensionRunResult<QuizExtensionPayload>> {
    const { topic, count } = parseQuizCommand(input);
    const targetDoc =
      ctx.documents.find((d) => d.id === ctx.selectedDocId) ?? ctx.documents[0] ?? null;

    if (!targetDoc) {
      return {
        extensionId: 'quiz',
        extensionLabel: 'ôn tập',
        viewSpec: {
          kind: 'quiz',
          title: 'Ôn tập trắc nghiệm',
          subtitle: 'Thêm ít nhất một tệp để soạn câu hỏi trích trang',
          badge: 'quiz',
        },
        payload: {
          quiz: null,
          topic,
          docId: null,
          count,
        },
        voiceLine: 'góc ôn tập đã mở — thêm một tệp để Chuột soạn câu hỏi nhé.',
        traceLabel: 'chờ thêm tệp',
      };
    }

    const quiz = await generateQuizForDocument(
      targetDoc,
      topic,
      count,
      ctx.fetchImpl ?? globalThis.fetch
    );

    return {
      extensionId: 'quiz',
      extensionLabel: 'ôn tập',
      viewSpec: {
        kind: 'quiz',
        title: quiz.title,
        subtitle: `${quiz.docName} · ${quiz.questions.length} câu trích trang`,
        badge: 'quiz',
      },
      payload: {
        quiz,
        topic,
        docId: targetDoc.id,
        count,
      },
      voiceLine: `đã soạn ${quiz.questions.length} câu hỏi ôn tập từ ${targetDoc.name}.`,
      traceLabel: `${quiz.questions.length} câu sẵn sàng`,
    };
  },
};

export function registerBuiltinExtensions(): void {
  registerExtension(quizExtension);
}

// Register built-in quiz extension on module load
registerBuiltinExtensions();
