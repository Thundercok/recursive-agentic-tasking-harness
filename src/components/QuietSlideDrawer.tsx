import type { ReactNode } from 'react';
import { X } from 'lucide-react';

interface QuietSlideDrawerProps {
  open: boolean;
  title: string;
  subtitle?: string;
  icon?: ReactNode;
  testId: string;
  onClose: () => void;
  children: ReactNode;
}

/**
 * Quiet slide-in antique-paper drawer for secondary tools (Knowledge, Vitals & Run History)
 * so the main unfolded sheet remains a calm, single-flow coding & orchestration canvas.
 */
export function QuietSlideDrawer({
  open,
  title,
  subtitle,
  icon,
  testId,
  onClose,
  children,
}: QuietSlideDrawerProps) {
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-40 flex justify-end p-3 sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      <div
        className="rat-backdrop-fade fixed inset-0 bg-[rgba(34,27,20,0.28)] backdrop-blur-[2px]"
        onClick={onClose}
        aria-hidden="true"
      />

      <aside
        data-testid={testId}
        className="rat-sheet rat-drawer-slide relative z-10 flex h-full w-full max-w-[680px] flex-col overflow-hidden"
      >
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--hairline)] px-4 py-3 sm:px-5">
          <div className="flex min-w-0 items-center gap-2">
            {icon}
            <h2 className="truncate font-hand text-[22px] leading-none text-[var(--ink)]">
              {title}
            </h2>
            {subtitle && (
              <span className="hidden truncate text-[12px] text-[var(--muted)] sm:inline">
                · {subtitle}
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label={`Close ${title}`}
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[var(--muted)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--ink)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">{children}</div>
      </aside>
    </div>
  );
}
