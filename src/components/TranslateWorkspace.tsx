import { useState } from 'react';
import {
  ArrowLeftRight,
  BookmarkPlus,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Loader2,
} from 'lucide-react';
import type { TranslationRecord } from '../types';

interface TranslateWorkspaceProps {
  sourceText: string;
  direction: 'en-vi' | 'vi-en';
  onChangeSource: (text: string) => void;
  onChangeDirection: (dir: 'en-vi' | 'vi-en') => void;
  onTranslate: (text: string, direction: 'en-vi' | 'vi-en') => Promise<void>;
  loading: boolean;
  error: string | null;
  activeRecord: TranslationRecord | null;
  history: TranslationRecord[];
  onSelectHistory: (rec: TranslationRecord) => void;
  onSaveToNotes: (rec: TranslationRecord) => void;
}

const SAMPLE_SNIPPETS: Array<{ label: string; direction: 'en-vi' | 'vi-en'; text: string }> = [
  {
    label: 'Hybrid Search (En → Vi)',
    direction: 'en-vi',
    text: 'Reciprocal Rank Fusion combines lexical BM25 scores with dense semantic embeddings without requiring score normalization across heterogeneous retrieval pipelines.',
  },
  {
    label: 'Quy chế tín chỉ (Vi → En)',
    direction: 'vi-en',
    text: 'Học phần đã tích lũy phải đạt từ điểm C trở lên và khối lượng kiến thức đạt tối thiểu 80% độ tương đồng để được xét công nhận tín chỉ tương đương.',
  },
];

export function TranslateWorkspace({
  sourceText,
  direction,
  onChangeSource,
  onChangeDirection,
  onTranslate,
  loading,
  error,
  activeRecord,
  history,
  onSelectHistory,
  onSaveToNotes,
}: TranslateWorkspaceProps) {
  const [copied, setCopied] = useState(false);
  const [savedId, setSavedId] = useState<string | null>(null);
  const [showOriginalDrawer, setShowOriginalDrawer] = useState(false);

  const dirLabel = direction === 'en-vi' ? 'Anh → Việt' : 'Việt → Anh';

  function handleSwap() {
    const nextDir = direction === 'en-vi' ? 'vi-en' : 'en-vi';
    onChangeDirection(nextDir);
    if (activeRecord?.translatedText) {
      onChangeSource(activeRecord.translatedText);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!sourceText.trim() || loading) return;
    await onTranslate(sourceText.trim(), direction);
  }

  function handleCopy() {
    if (!activeRecord?.translatedText) return;
    navigator.clipboard?.writeText(activeRecord.translatedText);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1400);
  }

  return (
    <div className="space-y-4">
      {/* Direction Swap + Sample Triggers */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {SAMPLE_SNIPPETS.map((sample) => (
            <button
              key={sample.label}
              type="button"
              onClick={() => {
                onChangeDirection(sample.direction);
                onChangeSource(sample.text);
              }}
              className="rat-sticker whitespace-nowrap px-2.5 py-1 text-xs text-[var(--muted)] transition-colors hover:text-[var(--ink)]"
            >
              {sample.label}
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={handleSwap}
          aria-label="Đổi chiều dịch Anh và Việt"
          className="rat-hand-btn font-hand whitespace-nowrap px-3 py-1 text-[15px]"
        >
          <ArrowLeftRight className="h-3.5 w-3.5 text-[var(--accent)]" />
          <span>{dirLabel}</span>
        </button>
      </div>

      {/* Input Form */}
      <form onSubmit={handleSubmit} className="space-y-2.5">
        <label htmlFor="rat-translate-source" className="sr-only">
          Đoạn văn cần dịch
        </label>
        <textarea
          id="rat-translate-source"
          rows={3}
          value={sourceText}
          onChange={(e) => onChangeSource(e.target.value)}
          placeholder={
            direction === 'en-vi'
              ? 'Dán đoạn văn tiếng Anh từ giáo trình, bài báo hoặc tài liệu…'
              : 'Nhập đoạn văn tiếng Việt cần dịch sang tiếng Anh học thuật…'
          }
          className="w-full resize-y rounded-[14px] border-[1.75px] border-[color-mix(in_srgb,var(--line)_35%,transparent)] bg-[var(--sticker)] p-3 text-sm leading-relaxed text-[var(--ink)] placeholder:text-[var(--muted)]"
        />

        <div className="flex items-center justify-between gap-3">
          <span className="font-mono-tabular text-xs text-[var(--muted)]">
            {sourceText.trim() ? `${sourceText.trim().split(/\s+/).length} từ` : 'Chưa nhập văn bản'}
          </span>
          <button
            type="submit"
            disabled={loading || !sourceText.trim()}
            className="die-cut die-cut-active inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full px-4 py-1.5 font-hand text-[16px] disabled:cursor-not-allowed disabled:opacity-45"
          >
            {loading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            <span>{loading ? 'đang dịch…' : 'dịch ngay'}</span>
          </button>
        </div>
      </form>

      {error && (
        <div className="rounded-xl border border-[var(--danger)] bg-[color-mix(in_srgb,var(--danger)_10%,var(--sticker))] px-3.5 py-2.5 text-xs text-[var(--danger)]">
          {error}
        </div>
      )}

      {/* Active Translation Output */}
      {activeRecord && (
        <section
          aria-label="Kết quả bản dịch"
          data-testid="translation-result-card"
          className="border-t border-[var(--hairline)] pt-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--muted)]">
              <span className="font-hand text-[15.5px] text-[var(--accent)]">
                {activeRecord.direction === 'en-vi' ? 'Anh → Việt' : 'Việt → Anh'}
              </span>
              <span
                data-testid="translation-source-pill"
                className={`inline-flex items-center rounded-full border px-2 py-0.5 font-mono-tabular text-[10.5px] ${
                  activeRecord.source === 'local'
                    ? 'border-[color-mix(in_srgb,var(--ok)_45%,transparent)] bg-[color-mix(in_srgb,var(--ok)_10%,var(--sticker))] text-[var(--ok)]'
                    : 'border-[var(--hairline)] bg-[color-mix(in_srgb,var(--sticker)_78%,transparent)] text-[var(--muted)]'
                }`}
              >
                {activeRecord.source === 'local' ? 'local model' : 'gemini'}
              </span>
              {activeRecord.sourceDocName && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="truncate">
                    {activeRecord.sourceDocName}
                    {activeRecord.sourcePage ? ` (tr.${activeRecord.sourcePage})` : ''}
                  </span>
                </>
              )}
            </div>

            <div className="flex items-center gap-1.5 font-hand">
              <button
                type="button"
                onClick={handleCopy}
                className="rat-hand-btn px-3 py-0.5 text-[14px]"
              >
                {copied ? <Check className="h-3.5 w-3.5 text-[var(--ok)]" /> : <Copy className="h-3.5 w-3.5" />}
                <span>{copied ? 'đã chép' : 'sao chép'}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  onSaveToNotes(activeRecord);
                  setSavedId(activeRecord.id);
                }}
                className="rat-hand-btn px-3 py-0.5 text-[14px]"
              >
                {savedId === activeRecord.id ? (
                  <Check className="h-3.5 w-3.5 text-[var(--ok)]" />
                ) : (
                  <BookmarkPlus className="h-3.5 w-3.5" />
                )}
                <span>{savedId === activeRecord.id ? 'đã lưu' : 'lưu sổ tay'}</span>
              </button>
            </div>
          </div>

          <p className="mt-3 whitespace-pre-wrap rounded-[14px] border border-[var(--hairline)] bg-[var(--sticker)] p-3.5 text-[14.5px] leading-[1.68] text-[var(--ink)]">
            {activeRecord.translatedText}
          </p>

          {activeRecord.glossary.length > 0 && (
            <div className="mt-3.5">
              <h3 className="text-xs font-semibold text-[var(--muted)]">Thuật ngữ nổi bật</h3>
              <div className="mt-2 grid gap-2 sm:grid-cols-2">
                {activeRecord.glossary.map((item, idx) => (
                  <div
                    key={idx}
                    className="rounded-xl border border-[var(--hairline)] bg-[color-mix(in_srgb,var(--sticker)_84%,transparent)] px-3 py-2 text-xs"
                  >
                    <div className="font-medium text-[var(--ink)]">
                      <span>{item.source}</span>
                      <span className="mx-1.5 text-[var(--accent)]">→</span>
                      <span className="text-[var(--accent)]">{item.target}</span>
                    </div>
                    {item.note && <div className="mt-0.5 text-[11px] text-[var(--muted)]">{item.note}</div>}
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="mt-3">
            <button
              type="button"
              onClick={() => setShowOriginalDrawer((o) => !o)}
              aria-expanded={showOriginalDrawer}
              className="inline-flex items-center gap-1 text-xs font-medium text-[var(--muted)] hover:text-[var(--ink)]"
            >
              {showOriginalDrawer ? (
                <ChevronUp className="h-3.5 w-3.5" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" />
              )}
              <span>Đoạn gốc</span>
            </button>
            {showOriginalDrawer && (
              <p className="mt-2 whitespace-pre-wrap rounded-xl bg-[color-mix(in_srgb,var(--sticker)_75%,transparent)] p-3 text-xs leading-relaxed text-[var(--muted)]">
                {activeRecord.sourceText}
              </p>
            )}
          </div>
        </section>
      )}

      {history.length > 1 && (
        <section className="border-t border-[var(--hairline)] pt-3">
          <h3 className="text-xs font-semibold text-[var(--muted)]">Lịch sử dịch gần đây</h3>
          <div className="mt-1.5 divide-y divide-[var(--hairline)]">
            {history.slice(0, 4).map((rec) => (
              <button
                key={rec.id}
                type="button"
                onClick={() => onSelectHistory(rec)}
                className="flex w-full items-center justify-between gap-3 py-1.5 text-left text-xs transition-colors hover:text-[var(--accent)]"
              >
                <span className="truncate text-[var(--ink)]">{rec.sourceText}</span>
                <span className="shrink-0 font-mono-tabular text-[11px] text-[var(--muted)]">
                  {rec.direction === 'en-vi' ? 'EN→VI' : 'VI→EN'}
                </span>
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
