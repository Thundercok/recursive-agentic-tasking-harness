import { useEffect, useMemo, useState } from 'react';
import type { RefObject } from 'react';
import { ArrowUp, ChevronUp, EyeOff, Paperclip, Sparkles, X } from 'lucide-react';
import type { DeskVisibility, Mood } from '../types';
import { routeInput } from '../engine/goalRouter';
import {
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
  'nhắn Chuột điều bạn muốn làm…',
  'thử: agent: tóm tắt kế hoạch chiều nay',
  'thử: ghi chú: việc cần làm trước 5 giờ',
  'thử: dịch: Quiet desktop companion',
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
      ? 'chào bạn — cần Chuột giúp gì trên máy nè?'
      : 'ghi chú, dịch nhanh, tìm tệp, hay gọi agent đều được nhé.');

  return (
    <section
      aria-label="Hộp thoại và ô lệnh của Chuột"
      data-testid="chuot-dialogue-box"
      className={`chuot-dialogue-box chuot-box-rise font-hand w-full px-5 pb-4 pt-6 sm:px-6 ${
        deskVisibility === 'full' ? 'mt-7' : 'mt-0'
      }`}
    >
      {/* Top-left straddling Chuột badge (clean tag ready for custom artist renders) */}
      <div className="rat-edge -top-[16px] left-[16px] flex items-center">
        <button
          type="button"
          onClick={onPokeMascot}
          aria-label="Chọc Chuột"
          title="Chọc Chuột thử xem!"
          className={`chuot-name-tag relative inline-flex cursor-pointer items-center rounded-[11px] px-3.5 pb-[4px] pt-[2px] text-[19.5px] leading-none tracking-[0.04em] ${
            pokeStage === 1
              ? 'chuot-poke-1'
              : pokeStage === 2
                ? 'chuot-poke-2'
                : pokeStage === 3
                  ? 'chuot-poke-3'
                  : ''
          }`}
        >
          <SparkleBurst burstKey={pokeBurstKey} />
          <span>Chuột</span>
        </button>
      </div>

      {/* Top-right straddling edge controls */}
      <div className="rat-edge -top-[16px] right-[16px] flex items-center gap-2">
        {deskVisibility === 'whisper' && (
          <>
            <div
              role="group"
              aria-label="Chọn ánh sáng bàn giấy"
              className="chuot-edge-pill inline-flex h-7 items-center gap-0.5 rounded-full p-0.5"
            >
              <button
                type="button"
                aria-label="Chế độ ngày giấy kem"
                aria-pressed={mood === 'linen'}
                onClick={() => onChangeMood('linen')}
                className={`inline-flex h-6 w-7 cursor-pointer items-center justify-center rounded-full transition-colors ${
                  mood === 'linen'
                    ? 'bg-[var(--accent)] text-[var(--accent-fg)] shadow-[inset_0_1px_0_rgba(255,255,255,0.28)]'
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
                    ? 'bg-[var(--accent)] text-[var(--accent-fg)] shadow-[inset_0_1px_0_rgba(255,255,255,0.28)]'
                    : 'text-[var(--muted)] hover:text-[var(--ink)]'
                }`}
              >
                <DoodleMoonIcon className={`h-3.5 w-3.5 ${mood === 'lantern' ? 'moon-active-icon' : ''}`} />
              </button>
            </div>

            {hasActiveSheet && (
              <button
                type="button"
                onClick={onExpandDesk}
                className="chuot-edge-pill inline-flex h-7 cursor-pointer items-center gap-1 whitespace-nowrap rounded-full px-2.5 text-[14px]"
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
          className="chuot-edge-pill inline-flex h-7 cursor-pointer items-center gap-1 whitespace-nowrap rounded-full px-2.5 text-[14px]"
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
        className="chuot-input-well flex items-center gap-2 rounded-[15px] px-3 py-1.5"
      >
        <button
          type="button"
          onClick={onAttachClick}
          aria-label="Đính kèm tệp"
          title="Đính kèm hoặc thả tệp để kích hoạt công cụ tài liệu"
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
          className="chuot-send-btn relative grid h-8 w-8 shrink-0 cursor-pointer place-items-center rounded-full disabled:cursor-not-allowed disabled:opacity-45 disabled:shadow-none"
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
          <span data-testid="composer-idle-hint" className="opacity-80">
            mở ứng dụng, tìm tệp, ghi chú, hoặc gọi agent…
          </span>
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
