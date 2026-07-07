import { useEffect } from 'react';
import { Keyboard, X } from 'lucide-react';

interface QuickHelpModalProps {
  open: boolean;
  onClose: () => void;
}

const SHORTCUTS = [
  { keys: '⌘K / Ctrl+K', desc: 'Focus message composer' },
  { keys: '⌘B / Ctrl+B', desc: 'Toggle project & conversation sidebar' },
  { keys: '⌘I / Ctrl+I', desc: 'Toggle Execution Transparency Inspector' },
  { keys: 'Enter / ⇧Enter', desc: 'Send message / insert newline' },
  { keys: 'Esc', desc: 'Close modal or active overlay' },
  { keys: '?', desc: 'Toggle this keyboard reference' },
];

const COMMANDS = [
  { cmd: '/rat status', desc: 'Inspect indexed documents and CLI bridge' },
  { cmd: '/rat search <terms>', desc: 'Run hybrid search across project files' },
  { cmd: '/rat doctor', desc: 'Run local RAT environment health checks' },
  { cmd: 'agent: <task>', desc: 'Package case_brief and delegate to agent harness' },
  { cmd: '/race <task>', desc: 'Open multi-agent parallel race workbench' },
  { cmd: '/handoff', desc: 'Compress active session context (0 cloud quota)' },
  { cmd: '/vitals', desc: 'Inspect Claude Code & Antigravity context health' },
  { cmd: '/evolve', desc: 'Analyze run history and draft Ollama improvements' },
  { cmd: 'dịch: <text>', desc: 'Translate English ↔ Vietnamese with glossary' },
  { cmd: 'ghi chú: <text>', desc: 'Save a quick note into project Knowledge' },
];

export function QuickHelpModal({ open, onClose }: QuickHelpModalProps) {
  useEffect(() => {
    if (!open) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Keyboard shortcuts and commands"
      data-testid="quick-help-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-[rgba(34,27,20,0.3)] p-4 backdrop-blur-[2px]"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="rat-sheet workspace-fade-in w-full max-w-lg overflow-hidden">
        <div className="flex items-center justify-between border-b border-[var(--border)] px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Keyboard className="h-4 w-4 text-[var(--accent)]" />
            <h2 className="font-hand text-[22px] leading-none text-[var(--ink)]">
              Shortcuts &amp; Commands
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close shortcuts"
            className="inline-flex h-7 w-7 items-center justify-center rounded-full text-[var(--muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--ink)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="max-h-[75vh] space-y-5 overflow-y-auto p-5 text-[12.5px]">
          <section className="space-y-2">
            <h3 className="font-hand text-[16px] text-[var(--muted)]">Keyboard Shortcuts</h3>
            <div className="divide-y divide-[var(--border)] overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--sticker)]">
              {SHORTCUTS.map((s) => (
                <div
                  key={s.keys}
                  className="flex items-center justify-between gap-3 px-3.5 py-2"
                >
                  <span className="text-[var(--ink-secondary)]">{s.desc}</span>
                  <kbd className="rounded-full border border-[var(--border-ink)] bg-[var(--bg-elevated)] px-2 py-0.5 font-mono-tabular text-[11px] text-[var(--ink)]">
                    {s.keys}
                  </kbd>
                </div>
              ))}
            </div>
          </section>

          <section className="space-y-2">
            <h3 className="font-hand text-[16px] text-[var(--muted)]">
              Composer Commands &amp; Prefixes
            </h3>
            <div className="divide-y divide-[var(--border)] overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--sticker)]">
              {COMMANDS.map((c) => (
                <div
                  key={c.cmd}
                  className="flex flex-col gap-0.5 px-3.5 py-2 sm:flex-row sm:items-center sm:justify-between sm:gap-3"
                >
                  <code className="font-mono-tabular text-[11.5px] text-[var(--accent)]">
                    {c.cmd}
                  </code>
                  <span className="text-[12px] text-[var(--muted)]">{c.desc}</span>
                </div>
              ))}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
