import { useState } from 'react';
import { CheckCircle2, ExternalLink, Loader2, RefreshCw, XCircle } from 'lucide-react';
import type { QuizSet, WorkspaceDocument } from '../types';

interface QuizWorkspaceProps {
  documents: WorkspaceDocument[];
  activeQuiz: QuizSet | null;
  onGenerateQuiz: (doc: WorkspaceDocument, topic: string, count: number) => Promise<void>;
  generating: boolean;
  error: string | null;
  onOpenPage: (docId: string, pageNumber: number) => void;
  onUploadClick: () => void;
}

export function QuizWorkspace({
  documents,
  activeQuiz,
  onGenerateQuiz,
  generating,
  error,
  onOpenPage,
  onUploadClick,
}: QuizWorkspaceProps) {
  const [selectedDocId, setSelectedDocId] = useState(activeQuiz?.docId || documents[0]?.id || '');
  const [topic, setTopic] = useState('');
  const [count, setCount] = useState(4);
  const [answers, setAnswers] = useState<Record<string, number>>({});

  const effectiveDocId = documents.some((d) => d.id === selectedDocId)
    ? selectedDocId
    : (documents[0]?.id ?? '');

  const [trackedQuizId, setTrackedQuizId] = useState(activeQuiz?.id ?? '');
  if (trackedQuizId !== (activeQuiz?.id ?? '')) {
    setTrackedQuizId(activeQuiz?.id ?? '');
    setAnswers({});
  }

  const answeredCount = Object.keys(answers).length;
  const correctCount = (activeQuiz?.questions ?? []).reduce((acc, q) => {
    return acc + (answers[q.id] === q.correctIndex ? 1 : 0);
  }, 0);

  async function handleGenerate(e: React.FormEvent) {
    e.preventDefault();
    const doc = documents.find((d) => d.id === effectiveDocId) ?? documents[0];
    if (!doc || generating) return;
    await onGenerateQuiz(doc, topic.trim(), count);
  }

  return (
    <div className="space-y-4">
      {/* Compact Generator Controls */}
      <form onSubmit={handleGenerate} className="grid gap-2.5 sm:grid-cols-[1fr_1fr_auto_auto] sm:items-end">
        <div>
          <label htmlFor="quiz-doc-select" className="block text-[11.5px] font-medium text-[var(--muted)]">
            Tài liệu
          </label>
          <select
            id="quiz-doc-select"
            value={effectiveDocId}
            onChange={(e) => setSelectedDocId(e.target.value)}
            disabled={documents.length === 0}
            className="mt-1 w-full rounded-xl border border-[var(--hairline)] bg-[var(--sticker)] px-2.5 py-1.5 text-xs text-[var(--ink)] disabled:opacity-60"
          >
            {documents.length === 0 ? (
              <option value="">Chưa có tệp nào</option>
            ) : (
              documents.map((doc) => (
                <option key={doc.id} value={doc.id}>
                  {doc.name}
                </option>
              ))
            )}
          </select>
        </div>

        <div>
          <label htmlFor="quiz-topic-input" className="block text-[11.5px] font-medium text-[var(--muted)]">
            Chủ đề (tùy chọn)
          </label>
          <input
            id="quiz-topic-input"
            type="text"
            value={topic}
            onChange={(e) => setTopic(e.target.value)}
            placeholder="Dijkstra, tín chỉ…"
            className="mt-1 w-full rounded-xl border border-[var(--hairline)] bg-[var(--sticker)] px-2.5 py-1.5 text-xs text-[var(--ink)] placeholder:text-[var(--muted)]"
          />
        </div>

        <div>
          <label htmlFor="quiz-count-select" className="block text-[11.5px] font-medium text-[var(--muted)]">
            Số câu
          </label>
          <select
            id="quiz-count-select"
            value={count}
            onChange={(e) => setCount(Number(e.target.value))}
            className="mt-1 w-full rounded-xl border border-[var(--hairline)] bg-[var(--sticker)] px-2 py-1.5 font-mono-tabular text-xs text-[var(--ink)]"
          >
            <option value={3}>3</option>
            <option value={4}>4</option>
            <option value={5}>5</option>
          </select>
        </div>

        <button
          type="submit"
          disabled={generating || documents.length === 0}
          className="die-cut die-cut-active inline-flex h-[32px] cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-3.5 font-hand text-[15.5px] disabled:opacity-50"
        >
          {generating && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          <span>{generating ? 'đang soạn…' : 'tạo đề'}</span>
        </button>
      </form>

      {error && (
        <div className="rounded-xl border border-[var(--danger)] bg-[color-mix(in_srgb,var(--danger)_10%,var(--sticker))] px-3.5 py-2.5 text-xs text-[var(--danger)]">
          {error}
        </div>
      )}

      {/* Active Quiz Questions */}
      {!activeQuiz ? (
        <section
          aria-label="Chưa có bài trắc nghiệm"
          className="border-t border-[var(--hairline)] py-6 text-center"
        >
          <p className="font-hand text-[20px] text-[var(--ink)]">
            {documents.length === 0
              ? 'thêm ít nhất một tệp tài liệu để Chuột tạo đề ôn tập nhé.'
              : 'chọn tài liệu phía trên rồi bấm "tạo đề" để bắt đầu ôn tập.'}
          </p>
          {documents.length === 0 && (
            <button
              type="button"
              onClick={onUploadClick}
              className="rat-hand-btn mt-3 px-3.5 py-1 font-hand text-[15px]"
            >
              thêm tệp tài liệu
            </button>
          )}
        </section>
      ) : (
        <section aria-label="Bài trắc nghiệm" className="border-t border-[var(--hairline)] pt-3.5">
          <div className="flex flex-wrap items-baseline justify-between gap-2 pb-3">
            <div>
              <h2 className="font-hand text-[22px] font-normal leading-tight text-[var(--ink)]">
                {activeQuiz.title}
              </h2>
            <p className="mt-0.5 text-xs text-[var(--muted)]">
              {activeQuiz.docName} · {activeQuiz.questions.length} câu trích trang
            </p>
          </div>

          <div className="flex items-center gap-2.5">
            <span className="font-mono-tabular text-xs font-semibold text-[var(--ink)]">
              Đúng {correctCount}/{activeQuiz.questions.length}
            </span>
            {answeredCount > 0 && (
              <button
                type="button"
                onClick={() => setAnswers({})}
                className="rat-hand-btn font-hand px-2.5 py-0.5 text-[14px]"
              >
                <RefreshCw className="h-3 w-3" />
                <span>làm lại</span>
              </button>
            )}
          </div>
        </div>

        <div className="max-h-[340px] space-y-4 overflow-y-auto pr-1">
          {activeQuiz.questions.map((q, qIdx) => {
            const picked = answers[q.id];
            const isAnswered = picked !== undefined;
            const isCorrect = picked === q.correctIndex;

            return (
              <article key={q.id} className="space-y-2 border-b border-[var(--hairline)] pb-4 last:border-b-0 last:pb-0">
                <div className="flex items-start justify-between gap-2.5">
                  <h3 className="text-[13.5px] font-semibold leading-snug text-[var(--ink)]">
                    <span className="mr-1.5 font-mono-tabular text-[var(--accent)]">
                      {qIdx + 1}.
                    </span>
                    {q.question}
                  </h3>
                  <button
                    type="button"
                    onClick={() => onOpenPage(activeQuiz.docId, q.sourcePage)}
                    className="rat-sticker inline-flex shrink-0 items-center gap-1 px-2 py-0.5 font-mono-tabular text-[11px] text-[var(--muted)] hover:text-[var(--ink)]"
                  >
                    <span>tr.{q.sourcePage}</span>
                    <ExternalLink className="h-2.5 w-2.5" />
                  </button>
                </div>

                <div className="grid gap-2 sm:grid-cols-2">
                  {q.options.map((opt, optIdx) => {
                    const chosen = picked === optIdx;
                    const rightOption = optIdx === q.correctIndex;
                    let borderClass = 'border-[var(--hairline)] bg-[var(--sticker)] hover:border-[var(--accent)]';
                    if (isAnswered) {
                      if (rightOption) {
                        borderClass = 'border-2 border-[var(--ok)] bg-[color-mix(in_srgb,var(--ok)_16%,var(--sticker))] font-medium';
                      } else if (chosen) {
                        borderClass = 'border-2 border-[var(--danger)] bg-[color-mix(in_srgb,var(--danger)_14%,var(--sticker))]';
                      } else {
                        borderClass = 'border-[var(--hairline)] bg-[var(--sticker)] opacity-60';
                      }
                    }

                    return (
                      <button
                        key={optIdx}
                        type="button"
                        disabled={isAnswered}
                        onClick={() => setAnswers((prev) => ({ ...prev, [q.id]: optIdx }))}
                        className={`flex items-start gap-2 rounded-xl border p-2.5 text-left text-xs transition-colors disabled:cursor-default ${borderClass}`}
                      >
                        <span
                          className={`mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md border font-mono-tabular text-[11px] font-semibold ${
                            isAnswered && rightOption
                              ? 'border-[var(--ok)] bg-[var(--ok)] text-[var(--accent-fg)]'
                              : isAnswered && chosen
                                ? 'border-[var(--danger)] bg-[var(--danger)] text-[var(--accent-fg)]'
                                : 'border-[var(--hairline)] text-[var(--muted)]'
                          }`}
                        >
                          {String.fromCharCode(65 + optIdx)}
                        </span>
                        <span className="flex-1 leading-relaxed text-[var(--ink)]">{opt}</span>
                      </button>
                    );
                  })}
                </div>

                {isAnswered && (
                  <div
                    className={`flex items-start gap-2 rounded-xl px-3 py-2 text-xs leading-relaxed ${
                      isCorrect
                        ? 'bg-[color-mix(in_srgb,var(--ok)_12%,var(--sticker))] text-[var(--ink)]'
                        : 'bg-[color-mix(in_srgb,var(--warn)_14%,var(--sticker))] text-[var(--ink)]'
                    }`}
                  >
                    {isCorrect ? (
                      <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--ok)]" />
                    ) : (
                      <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--danger)]" />
                    )}
                    <div>
                      <span className="font-semibold">
                        {isCorrect ? 'Chính xác. ' : 'Chưa đúng. '}
                      </span>
                      <span>{q.explanation}</span>
                    </div>
                  </div>
                )}
              </article>
            );
          })}
          </div>
        </section>
      )}
    </div>
  );
}
