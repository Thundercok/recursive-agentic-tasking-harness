import { useEffect } from 'react';
import { Keyboard, X } from 'lucide-react';
import { WORKSPACE_SHORTCUT_LIST } from '../engine/keyboardShortcuts';

export interface ShortcutsModalProps {
  open: boolean;
  onClose: () => void;
}

export function ShortcutsModal({ open, onClose }: ShortcutsModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, onClose]);

  if (!open) return null;

  const groups = ['Navigation', 'Workspace', 'Composer'] as const;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Keyboard shortcuts"
      data-testid="shortcuts-modal"
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 px-4 backdrop-blur-[2px]"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[490px] overflow-hidden rounded-[12px] border border-[var(--border)] bg-[var(--bg)] text-[var(--ink)] shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-[var(--border)] px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Keyboard size={16} className="text-[var(--accent)]" />
            <h2 className="text-[14.5px] font-semibold text-[var(--ink)]">Keyboard Shortcuts</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close shortcuts"
            className="flex h-7 w-7 items-center justify-center rounded-[6px] border border-[var(--border)] bg-[var(--bg-subtle)] text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
          >
            <X size={14} />
          </button>
        </div>

        <div className="max-h-[70vh] overflow-y-auto px-5 py-4 space-y-4">
          {groups.map((grp) => (
            <div key={grp} className="space-y-1.5">
              <div className="font-mono text-[10px] uppercase tracking-[0.11em] text-[var(--muted)]">
                {grp}
              </div>
              <div className="divide-y divide-[var(--border)]/60 rounded-[8px] border border-[var(--border)] bg-[var(--bg-subtle)]/40">
                {WORKSPACE_SHORTCUT_LIST.filter((r) => r.group === grp).map((row) => (
                  <div
                    key={row.label}
                    className="flex items-center justify-between gap-3 px-3 py-2 text-[12px]"
                  >
                    <span className="text-[var(--ink-secondary)]">{row.label}</span>
                    <span className="flex shrink-0 items-center gap-1">
                      {row.keys.map((k, idx) => (
                        <kbd
                          key={idx}
                          className="inline-flex min-w-[22px] items-center justify-center rounded-[5px] border border-[var(--border)] bg-[var(--bg)] px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-[var(--ink)]"
                        >
                          {k}
                        </kbd>
                      ))}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
