import { useState } from 'react';
import type { CSSProperties } from 'react';
import {
  ArrowLeft,
  BookmarkPlus,
  Check,
  ExternalLink,
  Paperclip,
  RotateCcw,
  Sparkles,
  Terminal,
} from 'lucide-react';
import type {
  DeskResult,
  SearchHit,
  StepPhase,
  StepState,
  SuggestedModuleAction,
} from '../types';
import { formatQaSourceLabel } from '../engine/qaBridge';
import { DoodleStepIcon } from './DoodleIcons';

interface ChuotCardProps {
  result: DeskResult | null;
  steps: StepState;
  isWorking: boolean;
  canGoBack: boolean;
  onGoBack: () => void;
  onCopyAnswer: () => void;
  copied: boolean;
  onOpenPage: (docId: string, pageNumber: number, terms?: string[]) => void;
  onSaveToNotes: (result: DeskResult) => void;
  savedNoteIds: Set<string>;
  onAskAboutHit: (hit: SearchHit) => void;
  onPickDifferentFile: () => void;
  onUploadClick: () => void;
  onFocusComposer: () => void;
  onRunSlashCommand: (command: string) => void;
  onRetryQuery: (query: string) => void;
  onRunSuggestedAction: (action: SuggestedModuleAction) => void;
}

const STATE_WORDS: Record<keyof StepState, Partial<Record<StepPhase, string>>> = {
  find: { working: 'chờ chút', done: '', missed: 'trống' },
  check: { working: 'chờ chút', done: '' },
  quote: { working: 'chờ chút', done: '' },
};

export function ChuotCard({
  result,
  steps,
  isWorking,
  canGoBack,
  onGoBack,
  onCopyAnswer,
  copied,
  onOpenPage,
  onSaveToNotes,
  savedNoteIds,
  onAskAboutHit,
  onPickDifferentFile,
  onUploadClick,
  onFocusComposer,
  onRunSlashCommand,
  onRetryQuery,
  onRunSuggestedAction,
}: ChuotCardProps) {
  const [questionOpen, setQuestionOpen] = useState(false);

  if (!result) {
    return (
      <section
        aria-label="Bàn giấy sẵn sàng của Chuột"
        data-testid="chuot-empty-state"
        className="font-hand w-full py-4 text-center"
      >
        <p className="text-[22px] leading-snug text-[var(--ink)]">
          bàn giấy đang trống, thả tệp vào hoặc nhắn Chuột bên dưới nhé.
        </p>
        <p className="mt-1 font-sans text-xs text-[var(--muted)]">
          Hỗ trợ PDF, Markdown và TXT để hỏi đáp trích trang, tìm nhanh, dịch thuật và ôn tập.
        </p>
        <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
          <button
            type="button"
            onClick={onUploadClick}
            className="die-cut die-cut-active inline-flex cursor-pointer items-center gap-1.5 rounded-full px-3.5 py-1 text-[15.5px]"
          >
            <Paperclip className="h-3.5 w-3.5" />
            <span>thêm tệp PDF / MD / TXT</span>
          </button>
          <button
            type="button"
            onClick={() => onRunSlashCommand('/p tools')}
            className="agent-p-hand-btn px-3 py-1 text-[14.5px]"
          >
            <Terminal className="h-3.5 w-3.5" />
            <span>/p tools</span>
          </button>
          <button
            type="button"
            onClick={onFocusComposer}
            className="agent-p-hand-btn px-3 py-1 text-[14.5px]"
          >
            <span>hỏi Chuột ngay</span>
          </button>
        </div>
      </section>
    );
  }

  const isSaved = savedNoteIds.has(result.id);
  const stepEntries: Array<{ key: keyof StepState; label: string; tilt: string }> = [
    { key: 'find', label: 'tìm đoạn', tilt: '-rotate-2' },
    { key: 'check', label: 'đối chiếu', tilt: '' },
    { key: 'quote', label: 'trích nguồn', tilt: 'rotate-[1.5deg]' },
  ];

  const primarySource = result.sources?.[0];
  const showStepRibbon = result.kind !== 'chat' && result.kind !== 'command';

  return (
    <section
      aria-label="Kết quả tài liệu của Chuột"
      data-testid="chuot-card"
      className="font-hand w-full"
    >
      {/* Top Question Strip + Quiet Utility Stickers */}
      <div className="flex items-center gap-2">
        {canGoBack && (
          <button
            type="button"
            onClick={onGoBack}
            aria-label="Quay lại kết quả trước"
            className="agent-p-hand-btn h-8 shrink-0 px-2.5 text-[14px]"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>lùi</span>
          </button>
        )}

        <button
          type="button"
          onClick={() => setQuestionOpen((o) => !o)}
          aria-expanded={questionOpen}
          className="flex min-w-0 flex-1 cursor-pointer items-baseline gap-2.5 rounded-[12px] border-[1.75px] border-dashed border-[color-mix(in_srgb,var(--line)_45%,transparent)] bg-[color-mix(in_srgb,var(--sticker)_62%,transparent)] px-3 py-1.5 text-left text-[16.5px] transition-colors hover:bg-[color-mix(in_srgb,var(--accent)_8%,var(--sticker))]"
        >
          <span className="shrink-0 font-sans text-[10.5px] font-semibold tracking-[0.06em] text-[var(--accent)]">
            HỎI
          </span>
          <span className={`min-w-0 flex-1 text-[var(--ink)] ${questionOpen ? 'whitespace-normal' : 'truncate'}`}>
            {result.query}
          </span>
        </button>

        <button
          type="button"
          onClick={onCopyAnswer}
          className="agent-p-hand-btn h-8 shrink-0 whitespace-nowrap px-3 text-[14.5px]"
        >
          {copied ? 'đã chép' : 'sao chép'}
        </button>
      </div>

      {/* 3 Die-Cut Verification Step Stickers (for document/command runs) */}
      {showStepRibbon && (
        <div
          className="my-3.5 grid grid-cols-[minmax(0,1fr)_24px_minmax(0,1fr)_24px_minmax(0,1fr)] items-start text-center"
          aria-label="Tiến trình kiểm chứng của Chuột"
        >
          {stepEntries.map((entry, idx) => {
            const phase = steps[entry.key];
            const word = STATE_WORDS[entry.key][phase] ?? '';
            const dotColor =
              phase === 'missed'
                ? 'text-[var(--warn)] border-[var(--warn)] bg-[color-mix(in_srgb,var(--warn)_11%,var(--sticker))]'
                : phase === 'done'
                  ? 'text-[var(--ok)] border-[var(--ok)] bg-[color-mix(in_srgb,var(--ok)_12%,var(--sticker))] step-done-pop'
                  : phase === 'working'
                    ? 'text-[var(--accent)] border-[var(--accent)] agent-p-breathe'
                    : 'text-[color-mix(in_srgb,var(--line)_40%,transparent)] opacity-55';
            const nextKey = stepEntries[idx + 1]?.key;
            const arrowMarching =
              phase === 'working' || (nextKey && steps[nextKey] === 'working');
            return (
              <div key={entry.key} className="contents">
                <div className="grid justify-items-center gap-1" data-step={entry.key} data-phase={phase}>
                  <span
                    className={`agent-p-sticker grid h-9 w-9 place-items-center rounded-[11px] transition-all duration-300 ${dotColor}`}
                  >
                    <DoodleStepIcon kind={entry.key} phase={phase} />
                  </span>
                  <span
                    className={`agent-p-sticker whitespace-nowrap px-2.5 pb-[2px] pt-[1px] text-[14.5px] leading-[1.2] transition-opacity duration-300 ${entry.tilt} ${
                      phase === '' ? 'opacity-60' : ''
                    }`}
                  >
                    {entry.label}
                  </span>
                  {word ? (
                    <span
                      className={`-mt-0.5 text-[12.5px] leading-4 ${
                        phase === 'missed' ? 'text-[var(--warn)]' : 'text-[var(--muted)]'
                      }`}
                    >
                      {word}
                    </span>
                  ) : (
                    <span className="h-3" aria-hidden="true" />
                  )}
                </div>

                {idx < 2 && (
                  <svg
                    className={`mt-2.5 h-4 w-[24px] transition-opacity duration-500 ${
                      steps[entry.key] === 'done' || arrowMarching ? 'opacity-75' : 'opacity-25'
                    }`}
                    viewBox="0 0 24 16"
                    fill="none"
                    stroke="var(--line)"
                    strokeWidth="1.75"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path className={arrowMarching ? 'ink-march' : ''} d="M2 8h17" />
                    <path d="M14.5 3.5 19.5 8l-5 4.5" />
                  </svg>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* File Citation Row + Tilted Sage Verification Stamp */}
      <div
        className={`flex min-h-[28px] flex-wrap items-center gap-2 border-t border-[var(--hairline)] pt-2.5 ${
          showStepRibbon ? '' : 'mt-3'
        }`}
      >
        <span className="truncate font-sans text-[12.5px] font-medium text-[var(--muted)]">
          {result.fileName}
        </span>

        {result.pageNumber !== undefined && !isWorking && (
          <button
            type="button"
            onClick={() => {
              if (result.docId && result.pageNumber) {
                onOpenPage(result.docId, result.pageNumber);
              }
            }}
            className="agent-p-sticker cursor-pointer whitespace-nowrap px-2.5 pb-[1px] text-[14.5px] text-[var(--ink)] hover:bg-[color-mix(in_srgb,var(--accent)_14%,var(--sticker))]"
          >
            trang {result.pageNumber}
          </button>
        )}

        {result.kind === 'answer' && result.answerSource && !isWorking && (
          <span
            data-testid="qa-source-pill"
            className={`inline-flex items-center rounded-full border px-2 py-0.5 font-mono-tabular text-[10.5px] ${
              result.answerSource === 'local'
                ? 'border-[color-mix(in_srgb,var(--ok)_45%,transparent)] bg-[color-mix(in_srgb,var(--ok)_10%,var(--sticker))] text-[var(--ok)]'
                : 'border-[var(--hairline)] bg-[color-mix(in_srgb,var(--sticker)_78%,transparent)] text-[var(--muted)]'
            }`}
          >
            {formatQaSourceLabel(result.answerSource)}
          </span>
        )}

        {result.verification && !isWorking && (
          <span
            key={result.id}
            className={`agent-p-stamp ml-auto whitespace-nowrap rounded-[8px] border-[1.75px] px-2.5 pb-[1px] text-[14px] ${
              result.verification.passed
                ? 'border-[var(--ok)] bg-[color-mix(in_srgb,var(--ok)_12%,var(--sticker))] text-[var(--ok)]'
                : 'border-[var(--warn)] bg-[color-mix(in_srgb,var(--warn)_14%,var(--sticker))] text-[var(--warn)]'
            }`}
          >
            {result.verification.label}
          </span>
        )}
      </div>

      {/* Working quiet notebook skeleton */}
      {isWorking && (
        <div className="mt-3 space-y-2 py-2" aria-live="polite">
          <div className="h-4 w-2/5 animate-pulse rounded-full bg-[color-mix(in_srgb,var(--line)_12%,transparent)]" />
          <div className="h-3.5 w-full animate-pulse rounded-full bg-[color-mix(in_srgb,var(--line)_9%,transparent)]" />
          <div className="h-3.5 w-5/6 animate-pulse rounded-full bg-[color-mix(in_srgb,var(--line)_9%,transparent)]" />
        </div>
      )}

      {/* Conversational / Modular Routing Reply Card */}
      {!isWorking && result.kind === 'chat' && (
        <div className="mt-2.5" aria-live="polite" data-testid="chuot-chat-card">
          {result.title && (
            <h2 className="stagger-item mb-1.5 flex items-center gap-1.5 text-[23px] font-normal leading-tight text-[var(--ink)]">
              <Sparkles className="h-4 w-4 text-[var(--accent)]" />
              <span>{result.title}</span>
            </h2>
          )}
          {result.summaryText && (
            <p
              className="stagger-item font-sans text-[14px] leading-[1.65] text-[var(--ink)]"
              style={{ '--stagger': 1 } as CSSProperties}
            >
              {result.summaryText}
            </p>
          )}
          {result.suggestedActions && result.suggestedActions.length > 0 && (
            <div className="mt-3.5 flex flex-wrap gap-2">
              {result.suggestedActions.map((act, idx) => (
                <button
                  key={`${act.label}-${idx}`}
                  type="button"
                  onClick={() => onRunSuggestedAction(act)}
                  style={{ '--stagger': idx + 2 } as CSSProperties}
                  className={`stagger-item cursor-pointer whitespace-nowrap px-3.5 py-1 text-[15px] ${
                    idx === 0
                      ? 'die-cut die-cut-active rounded-full'
                      : 'agent-p-hand-btn'
                  }`}
                >
                  {act.label}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Grounded Answer Body */}
      {!isWorking && result.kind === 'answer' && (
        <div className="mt-2.5" aria-live="polite">
          {result.title && (
            <h2 className="stagger-item mb-2 text-[24px] font-normal leading-tight text-[var(--ink)]">
              {result.title}
            </h2>
          )}

          {result.bullets && result.bullets.length > 0 ? (
            <ol className="m-0 list-decimal space-y-1.5 pl-5 font-sans text-[14px] leading-[1.6] text-[var(--ink)] marker:font-semibold marker:text-[var(--accent)]">
              {result.bullets.map((b, i) => (
                <li
                  key={i}
                  className="stagger-item pl-1"
                  style={{ '--stagger': i + 1 } as CSSProperties}
                >
                  <span className="font-semibold text-[var(--accent)]">{b.term}</span>
                  <span>{b.detail.startsWith(':') ? b.detail : `: ${b.detail}`}</span>
                </li>
              ))}
            </ol>
          ) : (
            result.summaryText && (
              <p className="stagger-item font-sans text-[14px] leading-[1.6] text-[var(--ink)]">
                {result.summaryText}
              </p>
            )
          )}

          {/* Inset Evidence Strip */}
          {primarySource && (
            <div
              className="stagger-item mt-3.5 flex items-center gap-3 rounded-[14px] border-[1.75px] border-[color-mix(in_srgb,var(--line)_55%,transparent)] bg-[color-mix(in_srgb,var(--sticker)_78%,transparent)] px-3.5 py-2.5"
              style={{ '--stagger': (result.bullets?.length ?? 1) + 1 } as CSSProperties}
            >
              <div className="min-w-0 flex-1">
                <div className="truncate font-hand text-[16px] leading-snug text-[var(--ink)]">
                  Nguồn: {primarySource.docName.replace(/\.[^.]+$/, '')} ·{' '}
                  {primarySource.section || `trang ${primarySource.pageNumber}`}
                </div>
                <div className="font-sans text-[11.5px] text-[var(--muted)]">
                  {result.sources?.length ?? 1} tham chiếu ·{' '}
                  {result.verification?.passed
                    ? 'đã đối chiếu trực tiếp với trang gốc'
                    : 'cần mở trang gốc để kiểm tra thêm'}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => onSaveToNotes(result)}
                  aria-label={isSaved ? 'Đã lưu vào sổ tay' : 'Lưu vào sổ tay'}
                  title={isSaved ? 'Đã lưu vào sổ tay' : 'Lưu vào sổ tay'}
                  className="agent-p-hand-btn h-8 w-8"
                >
                  {isSaved ? (
                    <Check className="h-3.5 w-3.5 text-[var(--ok)]" />
                  ) : (
                    <BookmarkPlus className="h-3.5 w-3.5" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onOpenPage(
                      primarySource.docId,
                      primarySource.pageNumber,
                      result.bullets?.map((b) => b.term) ?? []
                    )
                  }
                  aria-label={`Mở trang ${primarySource.pageNumber}`}
                  title={`Mở trang ${primarySource.pageNumber}`}
                  className="agent-p-hand-btn h-8 px-2.5 text-[14px]"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">đọc trang</span>
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Hybrid Search Results View */}
      {!isWorking && result.kind === 'search' && (
        <div className="mt-3 space-y-2.5" aria-live="polite">
          <div className="flex items-baseline justify-between gap-2">
            <h2 className="text-[22px] font-normal text-[var(--ink)]">
              Tìm thấy {result.searchHits?.length ?? 0} đoạn khớp
            </h2>
            <span className="font-mono-tabular text-[11px] text-[var(--muted)]">
              BM25 + RRF · ⌘1..3
            </span>
          </div>

          <div className="max-h-[300px] space-y-2 overflow-y-auto pr-0.5">
            {(result.searchHits ?? []).map((hit, idx) => (
              <div
                key={`${hit.docId}-${hit.pageNumber}`}
                style={{ '--stagger': idx } as CSSProperties}
                className="search-hit-card stagger-item rounded-[13px] border border-[var(--hairline)] bg-[color-mix(in_srgb,var(--sticker)_82%,transparent)] p-3 font-sans"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 text-xs">
                      <span className="font-mono-tabular text-[11px] font-semibold text-[var(--accent)]">
                        ⌘{idx + 1}
                      </span>
                      <span className="truncate font-semibold text-[var(--ink)]">
                        {hit.docName}
                      </span>
                      <span className="shrink-0 font-mono-tabular text-[11px] text-[var(--muted)]">
                        · trang {hit.pageNumber}
                      </span>
                    </div>
                    {hit.heading && (
                      <div className="mt-0.5 text-xs font-medium text-[var(--accent)]">
                        {hit.heading}
                      </div>
                    )}
                  </div>
                  <span
                    data-testid="search-hit-score"
                    className="shrink-0 font-mono-tabular text-[11px] text-[var(--muted)]"
                  >
                    {Math.min(100, Math.round(hit.score * 100))}%
                  </span>
                </div>

                <p className="mt-1.5 text-xs leading-relaxed text-[var(--ink)]">
                  {hit.snippet}
                </p>

                <div className="mt-2 flex flex-wrap items-center gap-2 font-hand">
                  <button
                    type="button"
                    onClick={() => onOpenPage(hit.docId, hit.pageNumber, hit.matchedTerms)}
                    className="agent-p-hand-btn px-3 py-0.5 text-[14px]"
                  >
                    <ExternalLink className="h-3 w-3" />
                    <span>mở trang {hit.pageNumber}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onAskAboutHit(hit)}
                    className="agent-p-hand-btn px-3 py-0.5 text-[14px]"
                  >
                    <span>hỏi Chuột tóm tắt</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Not-Found / Missed Evidence Gate */}
      {!isWorking && result.kind === 'missed' && (
        <div className="mt-3 py-1" aria-live="polite" data-testid="not-found-state">
          <p className="font-sans text-[14.5px] leading-relaxed text-[var(--ink)]">
            Tệp đang chọn không có đoạn nào nói về điều bạn hỏi.
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={onPickDifferentFile}
              className="agent-p-hand-btn px-3.5 py-1 text-[15px]"
            >
              <Paperclip className="h-3.5 w-3.5" />
              <span>chọn tệp khác</span>
            </button>
            <button
              type="button"
              onClick={onFocusComposer}
              className="agent-p-hand-btn px-3.5 py-1 text-[15px]"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>hỏi cách khác</span>
            </button>
          </div>
        </div>
      )}

      {/* Slash Command ViewSpec Table */}
      {!isWorking && result.kind === 'command' && result.commandSpec && (
        <div className="mt-3 font-sans" aria-live="polite" data-testid="command-viewspec">
          <div className="flex flex-wrap items-center gap-2">
            <Terminal className="h-4 w-4 text-[var(--accent)]" />
            <h2 className="font-hand text-[22px] font-normal text-[var(--ink)]">
              {result.commandSpec.title}
            </h2>
            <span
              data-testid="command-source-badge"
              className={`ml-auto inline-flex items-center rounded-full border px-2 py-0.5 font-mono-tabular text-[10.5px] ${
                result.commandSpec.source === 'python-cli'
                  ? 'border-[color-mix(in_srgb,var(--ok)_45%,transparent)] bg-[color-mix(in_srgb,var(--ok)_10%,var(--sticker))] text-[var(--ok)]'
                  : 'border-[var(--hairline)] bg-[color-mix(in_srgb,var(--sticker)_78%,transparent)] text-[var(--muted)]'
              }`}
            >
              {result.commandSpec.source === 'python-cli' ? 'python cli' : 'browser fallback'}
            </span>
            {result.commandSpec.exitCode !== undefined && result.commandSpec.exitCode !== 0 && (
              <span
                data-testid="command-exit-badge"
                className={`inline-flex items-center rounded-full border px-2 py-0.5 font-mono-tabular text-[10.5px] ${
                  result.commandSpec.exitCode === 3
                    ? 'border-[color-mix(in_srgb,var(--warn)_55%,transparent)] bg-[color-mix(in_srgb,var(--warn)_12%,var(--sticker))] text-[var(--warn)]'
                    : 'border-[color-mix(in_srgb,var(--danger)_45%,transparent)] bg-[color-mix(in_srgb,var(--danger)_10%,var(--sticker))] text-[var(--danger)]'
                }`}
              >
                exit {result.commandSpec.exitCode}
              </span>
            )}
          </div>
          <p className="mt-0.5 text-xs leading-relaxed text-[var(--muted)]">
            {result.commandSpec.summary}
          </p>

          {result.commandSpec.exitCode === 3 && (
            <div
              data-testid="command-refusal-note"
              className="mt-2 rounded-[11px] border border-[color-mix(in_srgb,var(--warn)_55%,transparent)] bg-[color-mix(in_srgb,var(--warn)_10%,var(--sticker))] px-3 py-2 text-xs text-[var(--warn)]"
            >
              <span className="font-mono-tabular font-semibold">exit 3 · bị từ chối:</span>{' '}
              <span className="text-[var(--ink)]">
                {result.commandSpec.refusalNote ||
                  'Lệnh bị từ chối bởi chính sách bảo vệ của Agent-P CLI.'}
              </span>
            </div>
          )}

          <div className="mt-2.5 max-h-[250px] overflow-auto rounded-xl border border-[var(--hairline)] bg-[var(--sticker)]">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[var(--hairline)] text-[var(--muted)]">
                  {result.commandSpec.columns.map((col) => (
                    <th key={col} className="whitespace-nowrap px-3 py-2 font-semibold">
                      {col}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {result.commandSpec.rows.map((row, rIdx) => (
                  <tr
                    key={rIdx}
                    className="border-b border-[var(--hairline)] last:border-b-0 hover:bg-[color-mix(in_srgb,var(--accent)_8%,transparent)]"
                  >
                    {row.map((cell, cIdx) => (
                      <td
                        key={cIdx}
                        className={`px-3 py-2 text-[var(--ink)] ${
                          cIdx === 0 ? 'font-medium' : 'font-mono-tabular text-[11.5px]'
                        }`}
                      >
                        {cell}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {result.commandSpec.actions && result.commandSpec.actions.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-2 font-hand">
              {result.commandSpec.actions.map((act) => (
                <button
                  key={act.command}
                  type="button"
                  onClick={() => onRunSlashCommand(act.command)}
                  className="agent-p-hand-btn px-3 py-0.5 text-[14.5px]"
                >
                  {act.label}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Honest Error State */}
      {!isWorking && result.kind === 'error' && (
        <div className="mt-3 rounded-[13px] border-[1.75px] border-[var(--danger)] bg-[color-mix(in_srgb,var(--danger)_10%,var(--sticker))] p-3.5 font-sans">
          <p className="text-sm font-medium text-[var(--danger)]">
            {result.errorMessage || 'Đã xảy ra lỗi khi xử lý yêu cầu.'}
          </p>
          <div className="mt-2.5 flex gap-2 font-hand">
            <button
              type="button"
              onClick={() => onRetryQuery(result.query)}
              className="agent-p-hand-btn px-3 py-0.5 text-[14.5px]"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>thử lại</span>
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
