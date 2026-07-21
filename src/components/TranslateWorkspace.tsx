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
import { useCopyFeedback } from '../hooks/useCopyFeedback';
import { copyFeedbackLabel } from '../engine/clipboard';
import { swapTranslationSource } from '../engine/translateBridge';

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
    label: 'Technical Spec (Vi → En)',
    direction: 'vi-en',
    text: 'Mọi tác vụ chạy agent đều được cô lập trong git worktree riêng biệt và kiểm chứng lại các khẳng định trước khi hợp nhất thay đổi.',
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
  const { state: copyState, copy } = useCopyFeedback(1400);
  const copied = copyState === 'copied';
  const [savedId, setSavedId] = useState<string | null>(null);
  const [showOriginalDrawer, setShowOriginalDrawer] = useState(false);

  const dirLabel = direction === 'en-vi' ? 'English → Vietnamese' : 'Vietnamese → English';

  function handleSwap() {
    const nextDir = direction === 'en-vi' ? 'vi-en' : 'en-vi';
    onChangeDirection(nextDir);
    onChangeSource(swapTranslationSource(sourceText, activeRecord));
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!sourceText.trim() || loading) return;
    await onTranslate(sourceText.trim(), direction);
  }

  function handleCopy() {
    if (!activeRecord?.translatedText) return;
    void copy(activeRecord.translatedText);
  }

  return (
    <div className="space-y-5">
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
              className="rat-soft-chip px-3 py-1 text-[12px] text-[var(--ink-secondary)] transition-colors hover:border-[var(--border-ink)] hover:bg-[var(--sticker)] hover:text-[var(--ink)] cursor-pointer"
            >
              {sample.label}
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={handleSwap}
          aria-label="Swap translation direction"
          className="rat-hand-btn px-3 py-1 text-[12px] font-medium"
        >
          <ArrowLeftRight className="h-3.5 w-3.5 text-[var(--accent)]" />
          <span>{dirLabel}</span>
        </button>
      </div>

      {/* Input Form */}
      <form onSubmit={handleSubmit} className="space-y-2.5">
        <label htmlFor="rat-translate-source" className="sr-only">
          Source text to translate
        </label>
        <textarea
          id="rat-translate-source"
          rows={4}
          value={sourceText}
          onChange={(e) => onChangeSource(e.target.value)}
          placeholder={
            direction === 'en-vi'
              ? 'Paste English technical documentation, papers, or excerpts…'
              : 'Enter Vietnamese text to translate into technical English…'
          }
          className="w-full resize-y rounded-xl border border-[var(--border-ink)] bg-[var(--sticker)] p-3.5 text-[13.5px] leading-relaxed text-[var(--ink)] placeholder:text-[var(--muted)] outline-none focus:border-[var(--accent)]"
        />

        <div className="flex items-center justify-between gap-3">
          <span className="font-mono-tabular text-[11.5px] text-[var(--muted)]">
            {sourceText.trim() ? `${sourceText.trim().split(/\s+/).length} words` : 'Empty input'}
          </span>
          <button
            type="submit"
            disabled={loading || !sourceText.trim()}
            className="rat-hand-btn rat-hand-btn-primary px-4 py-1.5 text-[12.5px] font-medium disabled:opacity-45 disabled:cursor-not-allowed"
          >
            {loading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            <span>{loading ? 'Translating…' : 'Translate'}</span>
          </button>
        </div>
      </form>

      {error && (
        <div
          role="alert"
          className="rounded-lg border border-[var(--danger)]/35 bg-[var(--danger-subtle)] px-3.5 py-2.5 text-[12.5px] text-[var(--ink)]"
        >
          {error}
        </div>
      )}

      {/* Active Translation Output */}
      {activeRecord && (
        <section
          aria-label="Translation output"
          data-testid="translation-result-card"
          className="space-y-3 border-t border-[var(--border)] pt-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 font-mono-tabular text-[11.5px] text-[var(--muted)]">
              <span className="font-medium text-[var(--ink)]">
                {activeRecord.direction === 'en-vi' ? 'EN → VI' : 'VI → EN'}
              </span>
              <span aria-hidden="true">·</span>
              <span
                data-testid="translation-source-pill"
                className={activeRecord.source === 'local' ? 'text-[var(--ok)]' : 'text-[var(--accent)]'}
              >
                {activeRecord.source === 'local' ? 'local model' : 'gemini'}
              </span>
              {activeRecord.sourceDocName && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="truncate">
                    {activeRecord.sourceDocName}
                    {activeRecord.sourcePage ? ` (p.${activeRecord.sourcePage})` : ''}
                  </span>
                </>
              )}
            </div>

            <div className="flex items-center gap-1.5 text-[12px]">
              <button
                type="button"
                onClick={handleCopy}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-ink)] bg-[var(--sticker)] px-2.5 py-1 text-[var(--ink-secondary)] transition-colors hover:border-[var(--line)] hover:text-[var(--ink)] cursor-pointer"
              >
                {copied ? <Check className="h-3.5 w-3.5 text-[var(--ok)]" /> : <Copy className="h-3.5 w-3.5" />}
                <span>{copyFeedbackLabel(copyState)}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  onSaveToNotes(activeRecord);
                  setSavedId(activeRecord.id);
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-ink)] bg-[var(--sticker)] px-2.5 py-1 text-[var(--ink-secondary)] transition-colors hover:border-[var(--line)] hover:text-[var(--ink)] cursor-pointer"
              >
                {savedId === activeRecord.id ? (
                  <Check className="h-3.5 w-3.5 text-[var(--ok)]" />
                ) : (
                  <BookmarkPlus className="h-3.5 w-3.5" />
                )}
                <span>{savedId === activeRecord.id ? 'Saved' : 'Save note'}</span>
              </button>
            </div>
          </div>

          <p className="whitespace-pre-wrap rounded-xl border border-[var(--border)] bg-[var(--sticker)] p-4 text-[14px] leading-[1.7] text-[var(--ink)]">
            {activeRecord.translatedText}
          </p>

          {activeRecord.glossary.length > 0 && (
            <div className="space-y-2">
              <h3 className="text-[11.5px] font-medium text-[var(--muted)]">Key terminology</h3>
              <div className="grid gap-2 sm:grid-cols-2">
                {activeRecord.glossary.map((item, idx) => (
                  <div
                    key={idx}
                    className="rounded-xl border border-[var(--border)] bg-[var(--sticker)] px-3 py-2 text-[12px]"
                  >
                    <div className="font-medium text-[var(--ink)]">
                      <span>{item.source}</span>
                      <span className="mx-1.5 text-[var(--muted)]">→</span>
                      <span className="text-[var(--accent)]">{item.target}</span>
                    </div>
                    {item.note && (
                      <div className="mt-0.5 text-[11.5px] text-[var(--muted)]">{item.note}</div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          <div>
            <button
              type="button"
              onClick={() => setShowOriginalDrawer((o) => !o)}
              aria-expanded={showOriginalDrawer}
              className="inline-flex items-center gap-1 text-[12px] text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
            >
              {showOriginalDrawer ? (
                <ChevronUp className="h-3.5 w-3.5" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" />
              )}
              <span>Source excerpt</span>
            </button>
            {showOriginalDrawer && (
              <p className="mt-2 whitespace-pre-wrap rounded-lg border border-[var(--border)] bg-[var(--bg-code)] p-3 text-[12.5px] leading-relaxed text-[var(--muted)]">
                {activeRecord.sourceText}
              </p>
            )}
          </div>
        </section>
      )}

      {history.length > 1 && (
        <section className="space-y-2 border-t border-[var(--border)] pt-4">
          <h3 className="text-[11.5px] font-medium text-[var(--muted)]">Recent translations</h3>
          <div className="divide-y divide-[var(--border)] rounded-lg border border-[var(--border)] bg-[var(--bg-surface)]">
            {history.slice(0, 5).map((rec) => (
              <button
                key={rec.id}
                type="button"
                onClick={() => onSelectHistory(rec)}
                className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-[12.5px] transition-colors hover:bg-[var(--bg-elevated)] cursor-pointer"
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
