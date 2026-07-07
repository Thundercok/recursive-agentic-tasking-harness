import { useEffect, useMemo, useState } from 'react';
import type { RefObject } from 'react';
import { ArrowUp, ChevronUp, EyeOff, Paperclip, Sparkles, X } from 'lucide-react';
import type { DeskVisibility, Mood } from '../types';
import { routeInput } from '../engine/goalRouter';
import {
  AnimatedChuotMascot,
  DoodleLibraryIcon,
  DoodleMoonIcon,
  DoodleSparkles,
  DoodleSunIcon,
  SparkleBurst,
} from './DoodleIcons';

interface DeskComposerProps {
  inputRef: RefObject<HTMLInputElement | null>;
  value: string;
  onChange: (val: string) => void;
  onSubmit: (query: string) => void;
  onAttachClick: () => void;
  onOpenLibrary: () => void;
  disabled: boolean;
  docCount: number;
  scopeLabel: string;
  voiceLine: string;
  isTypingVoice: boolean;
  deskVisibility: DeskVisibility;
  hasActiveSheet: boolean;
  mood: Mood;
  onChangeMood: (mood: Mood) => void;
  onExpandDesk: () => void;
  onHideToPocket: () => void;
  pokeStage: 0 | 1 | 2 | 3;
  pokeBurstKey: number;
  onPokeMascot: () => void;
}

const PLACEHOLDERS = [
  'nhắn Chuột hoặc thả tệp vào đây — dịch, ghi chú, ôn tập, /rat tools…',
  'thử: dịch: Modular agents adapt to every task',
  'thử: ghi chú: kiểm tra lại đề cương chương 3',
  'thử: /rat tools',
];

export function DeskComposer({
  inputRef,
  value,
  onChange,
  onSubmit,
  onAttachClick,
  onOpenLibrary,
  disabled,
  docCount,
  scopeLabel,
  voiceLine,
  isTypingVoice,
  deskVisibility,
  hasActiveSheet,
  mood,
  onChangeMood,
  onExpandDesk,
  onHideToPocket,
  pokeStage,
  pokeBurstKey,
  onPokeMascot,
}: DeskComposerProps) {
  const [placeholderIdx, setPlaceholderIdx] = useState(0);
  const [submitBurstKey, setSubmitBurstKey] = useState(0);

  useEffect(() => {
    const id = window.setInterval(() => {
      setPlaceholderIdx((i) => (i + 1) % PLACEHOLDERS.length);
    }, 4400);
    return () => window.clearInterval(id);
  }, []);

  const routePreview = useMemo(() => {
    const trimmed = value.trim();
    return trimmed ? routeInput(trimmed) : null;
  }, [value]);

  function handleFormSubmit(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = value.trim();
    if (!trimmed || disabled) return;
    setSubmitBurstKey((k) => k + 1);
    onSubmit(trimmed);
  }

  const displayVoice =
    voiceLine ||
    (deskVisibility === 'whisper'
      ? 'nhắn Chuột điều bạn cần — mình mở đúng công cụ nhé.'
      : 'hỏi tài liệu, dịch đoạn, ghi chú, hay gõ /rat nhé.');

  return (
    <section
      aria-label="Hộp thoại và ô lệnh của Chuột"
      data-testid="chuot-dialogue-box"
      className={`chuot-dialogue-box chuot-box-rise font-hand w-full px-5 pb-4 pt-6 sm:px-6 ${
        deskVisibility === 'full' ? 'mt-7' : 'mt-0'
      }`}
    >
      {/* Top-left straddling Animated Peeking Chuột Mascot + Chuột tag */}
      <div className="rat-edge -top-[28px] left-[16px] flex items-end gap-1.5">
        <button
          type="button"
          onClick={onPokeMascot}
          aria-label="Chọc Chuột"
          title="Chọc Chuột thử xem!"
          className="relative -mb-1 cursor-pointer bg-transparent p-0 transition-transform hover:scale-110 active:scale-95"
        >
          <SparkleBurst burstKey={pokeBurstKey} />
          <AnimatedChuotMascot
            isWorking={disabled}
            pokeStage={pokeStage}
            className="h-11 w-11 drop-shadow-[0_3px_5px_var(--shadow-ink)]"
          />
        </button>

        <span className="mb-1 inline-block rounded-[10px] border-[2.25px] border-[var(--line)] bg-[var(--accent)] px-3.5 pb-[4px] pt-[2px] text-[19.5px] leading-none tracking-[0.04em] text-[var(--accent-fg)] shadow-[0_0_0_2.5px_var(--sticker-rim)]">
          Chuột
        </span>
      </div>

      {/* Top-right straddling edge controls */}
      <div className="rat-edge -top-[16px] right-[16px] flex items-center gap-1.5">
        {deskVisibility === 'whisper' && (
          <>
            <div
              role="group"
              aria-label="Chọn ánh sáng bàn giấy"
              className="die-cut inline-flex h-7 items-center gap-0.5 rounded-full p-0.5"
            >
              <button
                type="button"
                aria-label="Chế độ ngày giấy kem"
                aria-pressed={mood === 'linen'}
                onClick={() => onChangeMood('linen')}
                className={`inline-flex h-6 w-7 cursor-pointer items-center justify-center rounded-full transition-colors ${
                  mood === 'linen'
                    ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                    : 'text-[var(--muted)] hover:text-[var(--ink)]'
                }`}
              >
                <DoodleSunIcon className={`h-3.5 w-3.5 ${mood === 'linen' ? 'sun-active-icon' : ''}`} />
              </button>
              <button
                type="button"
                aria-label="Chế độ đêm đèn dầu"
                aria-pressed={mood === 'lantern'}
                onClick={() => onChangeMood('lantern')}
                className={`inline-flex h-6 w-7 cursor-pointer items-center justify-center rounded-full transition-colors ${
                  mood === 'lantern'
                    ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                    : 'text-[var(--muted)] hover:text-[var(--ink)]'
                }`}
              >
                <DoodleMoonIcon className={`h-3.5 w-3.5 ${mood === 'lantern' ? 'moon-active-icon' : ''}`} />
              </button>
            </div>

            <button
              type="button"
              data-testid="open-library-btn"
              onClick={onOpenLibrary}
              className="rat-hand-btn h-7 whitespace-nowrap px-2.5 text-[14px]"
            >
              <DoodleLibraryIcon className="h-3.5 w-3.5 text-[var(--accent)]" />
              <span>thư viện ({docCount})</span>
            </button>

            {hasActiveSheet && (
              <button
                type="button"
                onClick={onExpandDesk}
                className="rat-hand-btn h-7 whitespace-nowrap px-2.5 text-[14px]"
              >
                <ChevronUp className="h-3.5 w-3.5" />
                <span>mở lại</span>
              </button>
            )}
          </>
        )}

        <button
          type="button"
          onClick={onHideToPocket}
          aria-label="Ẩn gọn Chuột vào góc màn hình"
          title="Ẩn gọn vào góc (Esc)"
          className="rat-hand-btn h-7 whitespace-nowrap px-2.5 text-[14px]"
        >
          <EyeOff className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">ẩn gọn</span>
        </button>
      </div>

      {/* Sparkling lowercase voice line */}
      <div className="mb-2.5 flex items-center gap-1.5" aria-live="polite">
        <p className="text-[21px] leading-[1.2] tracking-[0.025em] text-[var(--ink)] sm:text-[23.5px]">
          {displayVoice}
          {isTypingVoice && <span className="rat-caret" aria-hidden="true" />}
        </p>
        <DoodleSparkles className="h-5 w-7 shrink-0" />
      </div>

      {/* Minimal embedded Ask-RAT chat input & file drop attach */}
      <form
        onSubmit={handleFormSubmit}
        className="flex items-center gap-2 rounded-[14px] border-[1.75px] border-[color-mix(in_srgb,var(--line)_42%,transparent)] bg-[color-mix(in_srgb,var(--sticker)_86%,transparent)] px-3 py-1.5 transition-all duration-200 focus-within:border-[var(--accent)] focus-within:shadow-[0_0_0_3px_color-mix(in_srgb,var(--accent)_16%,transparent)]"
      >
        <button
          type="button"
          onClick={onAttachClick}
          aria-label="Đính kèm tệp tài liệu"
          title="Tải lên hoặc thả tệp PDF, MD, TXT"
          className="grid h-8 w-8 shrink-0 cursor-pointer place-items-center rounded-lg text-[var(--muted)] transition-all duration-150 hover:scale-105 hover:bg-[color-mix(in_srgb,var(--accent)_14%,transparent)] hover:text-[var(--ink)] active:scale-95"
        >
          <Paperclip className="h-4 w-4" />
        </button>

        <input
          ref={inputRef}
          type="text"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={PLACEHOLDERS[placeholderIdx]}
          aria-label="Hỏi Chuột hoặc chọn công cụ bằng lời nhắn"
          autoComplete="off"
          disabled={disabled}
          className="min-w-0 flex-1 border-0 bg-transparent font-sans text-[13.5px] text-[var(--ink)] outline-none placeholder:text-[var(--muted)] disabled:opacity-60"
        />

        {value && (
          <button
            type="button"
            onClick={() => onChange('')}
            aria-label="Xóa nội dung ô nhập"
            className="grid h-7 w-7 shrink-0 cursor-pointer place-items-center rounded-lg text-[var(--muted)] transition-transform hover:scale-110 hover:text-[var(--ink)]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}

        <button
          type="submit"
          disabled={disabled || !value.trim()}
          aria-label="Gửi tin nhắn cho Chuột"
          className="relative grid h-8 w-8 shrink-0 cursor-pointer place-items-center rounded-full border-[1.75px] border-[var(--line)] bg-[var(--accent)] text-[var(--accent-fg)] transition-transform duration-150 hover:scale-110 active:scale-90 disabled:cursor-not-allowed disabled:opacity-45"
        >
          <SparkleBurst burstKey={submitBurstKey} />
          <ArrowUp className="h-4 w-4" />
        </button>
      </form>

      {/* Quiet minimal footer: live route preview while typing, or subtle drop hint + scope */}
      <div className="mt-2 flex min-h-[22px] flex-wrap items-center justify-between gap-2 font-sans text-[11.5px] text-[var(--muted)]">
        {routePreview ? (
          <div
            key={routePreview.kind}
            data-testid="live-intent-preview"
            className="intent-whisper-in flex items-center gap-1.5"
          >
            <Sparkles className="h-3 w-3 text-[var(--accent)]" />
            <span className="font-medium text-[var(--accent)]">{routePreview.label}</span>
            <span className="font-mono-tabular text-[11px] opacity-80">
              · ↵ {routePreview.toolTag}
            </span>
          </div>
        ) : (
          <span className="opacity-80">thả tệp PDF, MD, TXT vào bất cứ đâu để mở</span>
        )}

        <div className="ml-auto flex items-center gap-2">
          {docCount > 0 && scopeLabel && (
            <button
              type="button"
              data-testid="active-file-pill"
              onClick={onOpenLibrary}
              className="max-w-[190px] cursor-pointer truncate rounded-full border border-[color-mix(in_srgb,var(--line)_25%,transparent)] bg-[color-mix(in_srgb,var(--sticker)_78%,transparent)] px-2 py-0.5 text-[11px] text-[var(--ink)] transition-colors hover:border-[var(--accent)]"
              title={scopeLabel}
            >
              {scopeLabel}
            </button>
          )}
          <span className="font-mono-tabular text-[11px] opacity-80">⌘K</span>
        </div>
      </div>
    </section>
  );
}
