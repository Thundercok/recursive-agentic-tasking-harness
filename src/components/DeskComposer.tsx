import { useEffect, useState } from 'react';
import type { RefObject } from 'react';
import { ArrowUp, ChevronUp, EyeOff, Paperclip, X } from 'lucide-react';
import type { DeskVisibility } from '../types';
import { DoodleSparkles } from './DoodleIcons';

interface DeskComposerProps {
  inputRef: RefObject<HTMLInputElement | null>;
  value: string;
  onChange: (val: string) => void;
  onSubmit: (query: string) => void;
  onAttachClick: () => void;
  onOpenLibrary: () => void;
  disabled: boolean;
  scopeLabel: string;
  voiceLine: string;
  isTypingVoice: boolean;
  deskVisibility: DeskVisibility;
  onExpandDesk: () => void;
  onHideToPocket: () => void;
}

const PLACEHOLDERS = [
  'hỏi Chuột, gõ tìm: Dijkstra, dịch: ... hay /rat status',
  'thử: thời hạn bảo lưu tín chỉ là bao lâu?',
  'thử: /rat tools',
];

const QUICK_PROMPTS = [
  {
    label: 'tín chỉ?',
    query: 'Điều kiện chuyển tiếp và công nhận tín chỉ tương đương giữa hai chương trình là gì?',
  },
  { label: 'tìm: Dijkstra', query: 'tìm: Dijkstra' },
  { label: '/rat status', query: '/rat status' },
  { label: 'thử ngoài tệp', query: 'Lịch thi cuối kỳ môn Kỹ thuật số là ngày nào?' },
];

export function DeskComposer({
  inputRef,
  value,
  onChange,
  onSubmit,
  onAttachClick,
  onOpenLibrary,
  disabled,
  scopeLabel,
  voiceLine,
  isTypingVoice,
  deskVisibility,
  onExpandDesk,
  onHideToPocket,
}: DeskComposerProps) {
  const [placeholderIdx, setPlaceholderIdx] = useState(0);

  useEffect(() => {
    const id = window.setInterval(() => {
      setPlaceholderIdx((i) => (i + 1) % PLACEHOLDERS.length);
    }, 4200);
    return () => window.clearInterval(id);
  }, []);

  function handleFormSubmit(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = value.trim();
    if (!trimmed || disabled) return;
    onSubmit(trimmed);
  }

  const displayVoice = voiceLine || 'hỏi tài liệu, tìm đoạn, hay gõ /rat nhé.';

  return (
    <section
      aria-label="Hộp thoại và ô lệnh của Chuột"
      data-testid="chuot-dialogue-box"
      className="chuot-dialogue-box font-hand mt-7 w-full px-5 pb-3.5 pt-6 sm:px-6"
    >
      {/* Top-left straddling Chuột tag (exact purpl Ant tab silhouette) */}
      <div className="rat-edge -top-[18px] left-[20px] flex items-center gap-2">
        <span className="inline-block rounded-[10px] border-[2.25px] border-[var(--line)] bg-[var(--accent)] px-4 pb-[5px] pt-[3px] text-[20px] leading-none tracking-[0.04em] text-[var(--accent-fg)] shadow-[0_0_0_2.5px_var(--sticker-rim)]">
          Chuột
        </span>
      </div>

      {/* Top-right straddling quick-tuck / expand controls */}
      <div className="rat-edge -top-[15px] right-[18px] flex items-center gap-1.5">
        {deskVisibility === 'whisper' && (
          <button
            type="button"
            onClick={onExpandDesk}
            className="rat-hand-btn h-7 whitespace-nowrap px-3 text-[14px]"
          >
            <ChevronUp className="h-3.5 w-3.5" />
            <span>mở bàn</span>
          </button>
        )}
        <button
          type="button"
          onClick={onHideToPocket}
          aria-label="Ẩn gọn Chuột vào góc màn hình"
          title="Ẩn gọn vào góc (Esc)"
          className="rat-hand-btn h-7 whitespace-nowrap px-2.5 text-[14px]"
        >
          <EyeOff className="h-3.5 w-3.5" />
          <span>ẩn gọn</span>
        </button>
      </div>

      {/* Sparkling lowercase voice line (purpl "a chorus shimmer-verb. ✨" motif) */}
      <div className="mb-2.5 flex items-center gap-1.5" aria-live="polite">
        <p className="text-[22px] leading-[1.2] tracking-[0.03em] text-[var(--ink)] sm:text-[24px]">
          {displayVoice}
          {isTypingVoice && <span className="rat-caret" aria-hidden="true" />}
        </p>
        <DoodleSparkles className="h-5 w-7 shrink-0" />
      </div>

      {/* Clean embedded ask / command input */}
      <form
        onSubmit={handleFormSubmit}
        className="flex items-center gap-2 rounded-[14px] border-[1.75px] border-[color-mix(in_srgb,var(--line)_42%,transparent)] bg-[color-mix(in_srgb,var(--sticker)_84%,transparent)] px-3 py-1.5 transition-colors focus-within:border-[var(--accent)]"
      >
        <button
          type="button"
          onClick={onAttachClick}
          aria-label="Đính kèm tệp tài liệu"
          title="Tải lên PDF, MD hoặc TXT"
          className="grid h-7 w-7 shrink-0 place-items-center rounded-lg text-[var(--muted)] transition-colors hover:bg-[color-mix(in_srgb,var(--accent)_14%,transparent)] hover:text-[var(--ink)]"
        >
          <Paperclip className="h-4 w-4" />
        </button>

        <input
          ref={inputRef}
          type="text"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={PLACEHOLDERS[placeholderIdx]}
          aria-label="Hỏi Chuột hoặc tìm tài liệu"
          autoComplete="off"
          disabled={disabled}
          className="min-w-0 flex-1 border-0 bg-transparent font-sans text-[13.5px] text-[var(--ink)] outline-none placeholder:text-[var(--muted)] disabled:opacity-60"
        />

        {value && (
          <button
            type="button"
            onClick={() => onChange('')}
            aria-label="Xóa nội dung ô nhập"
            className="grid h-7 w-7 shrink-0 place-items-center rounded-lg text-[var(--muted)] hover:text-[var(--ink)]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}

        <button
          type="submit"
          disabled={disabled || !value.trim()}
          aria-label="Gửi câu hỏi"
          className="grid h-8 w-8 shrink-0 cursor-pointer place-items-center rounded-full border-[1.75px] border-[var(--line)] bg-[var(--accent)] text-[var(--accent-fg)] transition-transform hover:scale-105 active:scale-95 disabled:cursor-not-allowed disabled:opacity-45"
        >
          <ArrowUp className="h-4 w-4" />
        </button>
      </form>

      {/* Quiet scope + quick starter stickers */}
      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
        {!value.trim() ? (
          <div className="flex flex-wrap items-center gap-1.5 font-hand">
            {QUICK_PROMPTS.map((s) => (
              <button
                key={s.label}
                type="button"
                disabled={disabled}
                onClick={() => onSubmit(s.query)}
                className="rat-sticker whitespace-nowrap px-2.5 pb-[2px] pt-[1px] text-[14px] text-[var(--muted)] transition-colors hover:text-[var(--ink)] disabled:opacity-50"
              >
                {s.label}
              </button>
            ))}
          </div>
        ) : (
          <span className="font-sans text-[11.5px] text-[var(--muted)]">
            Nhấn Enter để gửi · Esc để thu gọn
          </span>
        )}

        <div className="ml-auto flex items-center gap-2 font-sans text-[11.5px] text-[var(--muted)]">
          <button
            type="button"
            onClick={onOpenLibrary}
            className="max-w-[180px] truncate underline decoration-dotted underline-offset-4 transition-colors hover:text-[var(--ink)]"
          >
            {scopeLabel}
          </button>
          <span aria-hidden="true">·</span>
          <span className="font-mono-tabular text-[11px] opacity-80">⌘K</span>
        </div>
      </div>
    </section>
  );
}
