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
        className="agent-p-backdrop-fade fixed inset-0 bg-[rgba(23,21,18,0.34)] backdrop-blur-[1.5px]"
        onClick={onClose}
        aria-hidden="true"
      />

      <aside
        data-testid={testId}
        className={`agent-p-drawer-slide relative z-10 flex h-full w-full ${maxWidthClassName} flex-col overflow-hidden border-l border-[var(--border-ink)] bg-[var(--bg-surface)] shadow-[var(--sheet-shadow)]`}
      >
        <div className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-[var(--hairline)] px-4 sm:px-5">
          <div className="flex min-w-0 items-center gap-2">
            {icon}
            <h2 className="truncate font-display text-[15px] font-semibold text-[var(--ink)]">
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
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[var(--muted)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--ink)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">{children}</div>
      </aside>
    </div>
  );
}
