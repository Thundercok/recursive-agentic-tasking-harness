import { Keyboard } from 'lucide-react';
import { ESCAPE_PRIORITY } from '../engine/escapeStack';
import { shortcutKeysForDisplay, WORKSPACE_SHORTCUT_LIST } from '../engine/keyboardShortcuts';
import { useEscapeLayer } from '../hooks/useEscapeLayer';
import { DeskKbd } from './deskUi';

export interface ShortcutsModalProps {
  open: boolean;
  onClose: () => void;
}

export function ShortcutsModal({ open, onClose }: ShortcutsModalProps) {
  useEscapeLayer(open, ESCAPE_PRIORITY.shortcutsModal, onClose);

  if (!open) return null;

  const groups = ['Navigation', 'Workspace', 'Composer'] as const;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Keyboard shortcuts"
      data-testid="shortcuts-modal"
      onClick={onClose}
      className="fixed inset-0 z-60 flex items-center justify-center bg-black/45 px-4 backdrop-blur-[2px]"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="desk-panel w-full max-w-[490px] overflow-hidden text-[var(--ink)]"
      >
        <div className="flex items-center justify-between border-b border-[var(--border)] px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Keyboard size={16} className="text-[var(--accent)]" />
            <h2 className="text-[14px] font-semibold text-[var(--ink)]">Keyboard shortcuts</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close shortcuts"
            className="desk-btn desk-btn-secondary px-2.5"
          >
            Close
          </button>
        </div>

        <div className="max-h-[70vh] overflow-y-auto px-5 py-4 space-y-4">
          {groups.map((grp) => (
            <div key={grp} className="space-y-1.5">
              <div className="font-mono text-[11px] uppercase tracking-[0.11em] text-[var(--muted)]">
                {grp}
              </div>
              <div className="divide-y divide-[var(--border)]/60 rounded-[8px] border border-[var(--border)] bg-[var(--bg-subtle)]/40">
                {WORKSPACE_SHORTCUT_LIST.filter((r) => r.group === grp).map((row) => (
                  <div
                    key={row.label}
                    className="flex items-center justify-between gap-3 px-3 py-2 text-[12.5px]"
                  >
                    <span className="text-[var(--ink-secondary)]">{row.label}</span>
                    <span className="flex shrink-0 flex-nowrap items-center gap-1 whitespace-nowrap">
                      {shortcutKeysForDisplay(row.keys).map((k, idx) => (
                        <DeskKbd key={`${row.label}-${idx}`}>{k}</DeskKbd>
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
