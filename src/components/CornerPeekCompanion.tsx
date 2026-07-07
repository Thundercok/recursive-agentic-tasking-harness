import { Bell, CornerDownLeft, X } from 'lucide-react';
import type { CompanionState, CornerSlot } from '../engine/companionState';

interface CornerPeekCompanionProps {
  state: CompanionState;
  isWorking: boolean;
  onSummonCenter: () => void;
  onDismissNudge: () => void;
}

const CORNER_POSITION_CLASSES: Record<CornerSlot, string> = {
  'bottom-right': 'bottom-5 right-5 items-end',
  'bottom-left': 'bottom-5 left-5 items-start',
  'top-right': 'top-16 right-5 items-end',
  'top-left': 'top-16 left-5 items-start',
};

export function CornerPeekCompanion({
  state,
  isWorking,
  onSummonCenter,
  onDismissNudge,
}: CornerPeekCompanionProps) {
  const isTop = state.activeCorner.startsWith('top');
  const posClass = CORNER_POSITION_CLASSES[state.activeCorner];

  const nudgeBubble = state.nudge ? (
    <div
      data-testid="corner-nudge-bubble"
      role="status"
      aria-live="polite"
      className="panel-reveal linen-notebook-panel flex max-w-[270px] items-start gap-2 rounded-2xl px-3 py-2 text-left font-sans text-[12px] text-[var(--ink)] shadow-lg"
    >
      <Bell className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
      <div className="min-w-0 flex-1">
        <p className="leading-snug">{state.nudge.text}</p>
        <button
          type="button"
          onClick={onSummonCenter}
          className="mt-1 inline-flex cursor-pointer items-center gap-1 text-[11px] font-medium text-[var(--accent)] hover:underline"
        >
          <CornerDownLeft className="h-3 w-3" />
          <span>Mở Chuột</span>
        </button>
      </div>
      <button
        type="button"
        data-testid="dismiss-nudge-btn"
        onClick={onDismissNudge}
        aria-label="Ẩn thông báo nhỏ"
        className="inline-flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--muted)] hover:bg-[var(--hairline)] hover:text-[var(--ink)]"
      >
        <X className="h-3 w-3" />
      </button>
    </div>
  ) : null;

  return (
    <div
      data-testid="corner-peek-companion"
      data-mode={state.mode}
      data-corner={state.activeCorner}
      data-dodged={state.dodged ? 'true' : 'false'}
      className={`fixed z-[35] flex flex-col gap-2 transition-all duration-300 ease-out ${posClass}`}
    >
      {!isTop && nudgeBubble}

      <button
        type="button"
        data-testid="corner-peek-summon-btn"
        onClick={onSummonCenter}
        title="Nhấn để gọi Chuột về trung tâm (⌘K)"
        className="die-cut pocket-float group flex cursor-pointer items-center gap-2.5 rounded-full px-4 py-2 text-left transition-transform hover:scale-[1.03]"
      >
        <span
          aria-hidden="true"
          className={`h-2.5 w-2.5 shrink-0 rounded-full bg-[var(--accent)] ${
            isWorking ? 'animate-pulse' : ''
          }`}
        />
        <div className="leading-tight">
          <div className="flex items-center gap-1.5">
            <span className="font-hand text-[18px] text-[var(--ink)]">chuột</span>
            <span className="rounded-full bg-[color-mix(in_srgb,var(--accent)_14%,transparent)] px-1.5 py-0.5 font-mono-tabular text-[9.5px] text-[var(--accent)]">
              {state.dodged ? `né · ${state.activeCorner}` : state.mode === 'smart_dodge' ? 'dodge' : 'corner'}
            </span>
          </div>
          <p className="font-sans text-[10.5px] text-[var(--muted)]">
            {state.dodged && state.blockedByLabel
              ? `Tránh ${state.blockedByLabel}`
              : 'Nhấn hoặc ⌘K để gọi'}
          </p>
        </div>
      </button>

      {isTop && nudgeBubble}
    </div>
  );
}
