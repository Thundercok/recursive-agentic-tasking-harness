import { useEffect, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import {
  AppWindow,
  Bell,
  HelpCircle,
  Layers,
  Maximize2,
  Move,
  ShieldAlert,
  X,
} from 'lucide-react';
import type {
  CompanionPresenceState,
  CompanionState,
  StageObstacle,
  StageRect,
} from '../engine/companionState';

interface PreviewWallpaperStageProps {
  visible: boolean;
  companionState: CompanionState;
  mockWindowVisible: boolean;
  mockWindowRect: StageRect;
  mockWindowTitle: string;
  onSelectMode: (mode: CompanionPresenceState) => void;
  onSendNudge: () => void;
  onToggleMockWindow: () => void;
  onMoveMockWindow: (rect: StageRect) => void;
  onCloseMockWindow: () => void;
  onOpenQuickHelp: () => void;
  onObstaclesChange?: (obstacles: StageObstacle[]) => void;
}

const STAGE_BUTTONS: Array<{
  mode: CompanionPresenceState;
  label: string;
  shortLabel: string;
}> = [
  { mode: 'desk_center', label: 'Center', shortLabel: 'Center' },
  { mode: 'corner_peek', label: 'Fullscreen Corner', shortLabel: 'Corner' },
  { mode: 'behind_window', label: 'Behind Window', shortLabel: 'Behind' },
  {
    mode: 'smart_dodge',
    label: 'Blocked Corner / Smart Dodge',
    shortLabel: 'Smart Dodge',
  },
];

export function PreviewWallpaperStage({
  visible,
  companionState,
  mockWindowVisible,
  mockWindowRect,
  mockWindowTitle,
  onSelectMode,
  onSendNudge,
  onToggleMockWindow,
  onMoveMockWindow,
  onCloseMockWindow,
  onOpenQuickHelp,
}: PreviewWallpaperStageProps) {
  const dragOffsetRef = useRef<{ dx: number; dy: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const [stripExpanded, setStripExpanded] = useState(false);

  useEffect(() => {
    if (!dragging) return;

    function handlePointerMove(e: PointerEvent) {
      if (!dragOffsetRef.current) return;
      const nextX = Math.max(
        12,
        Math.min(
          window.innerWidth - mockWindowRect.width - 12,
          Math.round(e.clientX - dragOffsetRef.current.dx),
        ),
      );
      const nextY = Math.max(
        52,
        Math.min(
          window.innerHeight - mockWindowRect.height - 12,
          Math.round(e.clientY - dragOffsetRef.current.dy),
        ),
      );
      onMoveMockWindow({
        ...mockWindowRect,
        x: nextX,
        y: nextY,
      });
    }

    function handlePointerUp() {
      dragOffsetRef.current = null;
      setDragging(false);
    }

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
    };
  }, [dragging, mockWindowRect, onMoveMockWindow]);

  if (!visible) return null;

  function startDrag(e: ReactPointerEvent<HTMLDivElement>) {
    if ((e.target as HTMLElement).closest('button')) return;
    dragOffsetRef.current = {
      dx: e.clientX - mockWindowRect.x,
      dy: e.clientY - mockWindowRect.y,
    };
    setDragging(true);
  }

  const isBehindMode = companionState.mode === 'behind_window';
  const showFullStrip = stripExpanded || companionState.mode !== 'desk_center' || mockWindowVisible;

  return (
    <>
      {/* Quiet expandable desktop stage controls (preview/debug only) */}
      <nav
        aria-label="Preview desktop companion states"
        data-testid="wallpaper-stage-strip"
        className={`fixed top-3 z-40 flex max-w-[calc(100vw-1.5rem)] flex-wrap items-center gap-1 rounded-full border border-[color-mix(in_srgb,var(--hairline)_75%,transparent)] bg-[color-mix(in_srgb,var(--paper)_62%,transparent)] px-2 py-1 font-sans text-[11px] text-[var(--muted)] backdrop-blur-md transition-all duration-200 hover:bg-[color-mix(in_srgb,var(--paper)_86%,transparent)] ${
          showFullStrip ? 'left-1/2 w-max -translate-x-1/2 justify-center' : 'right-3.5'
        }`}
      >
        <button
          type="button"
          data-testid="stage-toggle-btn"
          aria-expanded={showFullStrip}
          onClick={() => setStripExpanded((v) => !v)}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-full px-2 py-0.5 font-mono-tabular text-[10.5px] tracking-wide text-[var(--muted)] transition-colors hover:text-[var(--ink)]"
          title="Mở/thu gọn thanh thử nghiệm vị trí Chuột"
        >
          <Layers className="h-3 w-3" />
          <span>stage</span>
        </button>

        {showFullStrip && (
          <>
            <span aria-hidden="true" className="mx-0.5 h-3.5 w-px bg-[var(--hairline)] opacity-70" />

            {STAGE_BUTTONS.map((btn) => {
              const active = companionState.mode === btn.mode;
              return (
                <button
                  key={btn.mode}
                  type="button"
                  data-testid={`stage-btn-${btn.mode}`}
                  aria-pressed={active}
                  onClick={() => onSelectMode(btn.mode)}
                  className={`cursor-pointer whitespace-nowrap rounded-full px-2.5 py-0.5 transition-colors ${
                    active
                      ? 'bg-[color-mix(in_srgb,var(--accent)_18%,var(--paper))] font-medium text-[var(--ink)] ring-1 ring-[color-mix(in_srgb,var(--accent)_45%,transparent)]'
                      : 'text-[var(--muted)] hover:bg-[color-mix(in_srgb,var(--sticker)_70%,transparent)] hover:text-[var(--ink)]'
                  }`}
                >
                  <span className="hidden sm:inline">{btn.label}</span>
                  <span className="sm:hidden">{btn.shortLabel}</span>
                </button>
              );
            })}

            <span aria-hidden="true" className="mx-0.5 h-3.5 w-px bg-[var(--hairline)] opacity-70" />

            <button
              type="button"
              data-testid="stage-btn-nudge"
              onClick={onSendNudge}
              className="inline-flex cursor-pointer items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-0.5 text-[var(--muted)] transition-colors hover:bg-[color-mix(in_srgb,var(--sticker)_70%,transparent)] hover:text-[var(--ink)]"
            >
              <Bell className="h-3 w-3 text-[var(--accent)]" />
              <span>Send Nudge</span>
            </button>

            <button
              type="button"
              data-testid="stage-btn-mock-window"
              aria-pressed={mockWindowVisible}
              onClick={onToggleMockWindow}
              title="Bật/tắt cửa sổ ứng dụng mô phỏng để kéo thử"
              className={`inline-flex cursor-pointer items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 transition-colors ${
                mockWindowVisible
                  ? 'bg-[color-mix(in_srgb,var(--ink)_10%,transparent)] text-[var(--ink)]'
                  : 'text-[var(--muted)] hover:bg-[color-mix(in_srgb,var(--sticker)_70%,transparent)] hover:text-[var(--ink)]'
              }`}
            >
              <AppWindow className="h-3 w-3" />
              <span className="hidden lg:inline">App Window</span>
            </button>
          </>
        )}

        <span aria-hidden="true" className="mx-0.5 h-3.5 w-px bg-[var(--hairline)] opacity-70" />

        <button
          type="button"
          data-testid="stage-btn-help"
          onClick={onOpenQuickHelp}
          aria-label="Mở bảng phím tắt Quick Help (?)"
          title="Phím tắt (?)"
          className="inline-flex cursor-pointer items-center gap-1 rounded-full px-1.5 py-0.5 text-[var(--muted)] transition-colors hover:bg-[color-mix(in_srgb,var(--sticker)_70%,transparent)] hover:text-[var(--ink)]"
        >
          <HelpCircle className="h-3.5 w-3.5" />
          <span className="font-mono-tabular text-[10.5px]">?</span>
        </button>
      </nav>

      {/* Lightweight draggable mock desktop app window (for testing behind_window & smart_dodge) */}
      {mockWindowVisible && (
        <section
          data-testid="mock-app-window"
          data-layer={isBehindMode ? 'above-chuot' : 'below-chuot'}
          aria-label="Mock desktop app window"
          style={{
            left: `${mockWindowRect.x}px`,
            top: `${mockWindowRect.y}px`,
            width: `${mockWindowRect.width}px`,
            height: `${mockWindowRect.height}px`,
          }}
          className={`fixed flex flex-col overflow-hidden rounded-2xl border border-[color-mix(in_srgb,var(--line)_55%,transparent)] bg-[color-mix(in_srgb,var(--paper)_90%,var(--sticker))] shadow-[0_18px_40px_rgba(32,24,18,0.18)] backdrop-blur-md transition-shadow ${
            isBehindMode ? 'z-20' : 'z-[15]'
          } ${dragging ? 'cursor-grabbing ring-2 ring-[var(--accent)]' : ''}`}
        >
          {/* Draggable macOS-like window chrome */}
          <div
            data-testid="mock-app-window-handle"
            onPointerDown={startDrag}
            className="flex cursor-grab select-none items-center justify-between gap-2 border-b border-[var(--hairline)] bg-[color-mix(in_srgb,var(--sticker)_88%,transparent)] px-3 py-2 active:cursor-grabbing"
          >
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                aria-label="Đóng cửa sổ mô phỏng"
                onClick={onCloseMockWindow}
                className="h-3 w-3 cursor-pointer rounded-full bg-[#e56b5d] transition-opacity hover:opacity-85"
              />
              <span className="h-3 w-3 rounded-full bg-[#eab84f]" />
              <span className="h-3 w-3 rounded-full bg-[#64b678]" />
            </div>

            <div className="flex min-w-0 items-center gap-1.5 font-sans text-[11.5px] font-medium text-[var(--ink)]">
              <Move className="h-3 w-3 shrink-0 text-[var(--muted)]" />
              <span className="truncate">{mockWindowTitle}</span>
            </div>

            <button
              type="button"
              onClick={onCloseMockWindow}
              aria-label="Đóng cửa sổ mô phỏng"
              className="inline-flex h-5 w-5 cursor-pointer items-center justify-center rounded text-[var(--muted)] hover:bg-[var(--hairline)] hover:text-[var(--ink)]"
            >
              <X className="h-3 w-3" />
            </button>
          </div>

          {/* Lightweight mock workspace content */}
          <div className="flex flex-1 flex-col justify-between p-3.5 font-sans text-[12px] text-[var(--muted)]">
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 font-medium text-[var(--ink)]">
                  {companionState.mode === 'smart_dodge' ? (
                    <ShieldAlert className="h-3.5 w-3.5 text-[var(--accent)]" />
                  ) : (
                    <Maximize2 className="h-3.5 w-3.5 text-[var(--accent)]" />
                  )}
                  <span>
                    {isBehindMode
                      ? 'Cửa sổ đang đè phía trước Chuột'
                      : companionState.mode === 'smart_dodge'
                        ? 'Vùng tập trung góc màn hình'
                        : 'Cửa sổ ứng dụng mô phỏng'}
                  </span>
                </span>
                <span className="font-mono-tabular text-[10px] opacity-75">
                  {Math.round(mockWindowRect.x)},{Math.round(mockWindowRect.y)}
                </span>
              </div>

              <div className="space-y-1.5 pt-1">
                <div className="h-2.5 w-4/5 rounded-full bg-[color-mix(in_srgb,var(--hairline)_85%,transparent)]" />
                <div className="h-2.5 w-3/5 rounded-full bg-[color-mix(in_srgb,var(--hairline)_70%,transparent)]" />
                <div className="h-2.5 w-2/3 rounded-full bg-[color-mix(in_srgb,var(--hairline)_55%,transparent)]" />
              </div>
            </div>

            <div className="flex items-center justify-between border-t border-[var(--hairline)] pt-2 text-[11px]">
              <span>
                {isBehindMode
                  ? 'Chuột nằm thụ động phía sau (layer z-10)'
                  : companionState.mode === 'smart_dodge'
                    ? 'Kéo cửa sổ vào các góc để thấy Chuột tự né'
                    : 'Kéo thanh tiêu đề để di chuyển tự do'}
              </span>
              {isBehindMode && (
                <button
                  type="button"
                  data-testid="mock-window-summon-chuot"
                  onClick={() => onSelectMode('desk_center')}
                  className="ml-2 shrink-0 cursor-pointer font-medium text-[var(--accent)] hover:underline"
                >
                  Gọi Chuột lên
                </button>
              )}
            </div>
          </div>
        </section>
      )}
    </>
  );
}
