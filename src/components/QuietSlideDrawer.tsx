import type { ReactNode } from 'react';
import { X } from 'lucide-react';

interface QuietSlideDrawerProps {
  open: boolean;
  title: string;
  subtitle?: string;
  icon?: ReactNode;
  testId: string;
  maxWidthClassName?: string;
  onClose: () => void;
  children: ReactNode;
}

export function QuietSlideDrawer({
  open,
  title,
  subtitle,
  icon,
  testId,
  maxWidthClassName = 'max-w-[640px]',
  onClose,
  children,
}: QuietSlideDrawerProps) {
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-40 flex justify-end"
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      <div
        className="agent-p-backdrop-fade fixed inset-0 bg-[rgba(8,14,18,0.48)] backdrop-blur-[2px]"
        onClick={onClose}
        aria-hidden="true"
      />

      <aside
        data-testid={testId}
        className={`agent-p-drawer-slide relative z-10 flex h-full w-full ${maxWidthClassName} flex-col overflow-hidden border-l border-[var(--border-ink)] bg-[var(--bg-surface)] shadow-[var(--sheet-shadow)]`}
      >
        <div className="owca-brushed-bar flex h-12 shrink-0 items-center justify-between gap-3 px-4 sm:px-5">
          <div className="flex min-w-0 items-center gap-2 text-[#f8fffe]">
            {icon}
            <h2 className="truncate font-display text-[15.5px] font-bold text-[#faf8f0] drop-shadow-[0_1px_0_rgba(6,40,40,0.65)]">
              {title}
            </h2>
            {subtitle && (
              <span className="hidden truncate text-[12px] text-[#bfece7] sm:inline">
                · {subtitle}
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label={`Close ${title}`}
            className="agent-p-sticker-btn h-7 w-7 shrink-0 p-0"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">{children}</div>
      </aside>
    </div>
  );
}
