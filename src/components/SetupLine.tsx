import type { ReactNode } from 'react';
import { describeSetup, type TurnSetup } from '../engine/turnSetup';

interface SetupLineProps {
  /** Null while a chat's own settings are still being read. */
  setup: TurnSetup | null;
  /** Left out for an existing chat: it runs with what was set for it. */
  onNextMode?: () => void;
  onChange?: () => void;
}

function Part({ onClick, title, testId, children }: { onClick?: () => void; title: string; testId: string; children: ReactNode }) {
  const look = 'min-w-0 truncate rounded-[6px] py-0.5';
  if (!onClick) return <span data-testid={testId} title={title} className={look}>{children}</span>;
  return (
    <button
      type="button"
      data-testid={testId}
      title={title}
      onClick={onClick}
      className={`${look} border border-[var(--border)] px-2 hover:border-[var(--ink-secondary)] cursor-pointer`}
    >
      {children}
    </button>
  );
}

/** Always in sight under a message box: what the next message runs with. */
export function SetupLine({ setup, onNextMode, onChange }: SetupLineProps) {
  if (!setup) return null;
  const text = describeSetup(setup);
  return (
    <div data-testid="setup-line" className="mt-2 flex items-center gap-3 text-[12px] text-[var(--ink-secondary)]">
      <Part onClick={onNextMode} testId="setup-mode" title={onNextMode ? 'Next mode' : 'This chat’s mode'}>
        <span className="font-semibold" style={{ color: text.readOnly ? 'var(--ok)' : 'var(--accent)' }}>
          {text.mode}
        </span>{' '}
        <span className="text-[var(--muted)]">{text.allows}</span>
      </Part>
      <Part onClick={onChange} testId="setup-agent" title={onChange ? 'Change agent, model or effort' : 'This chat’s agent'}>
        {text.agent}
      </Part>
    </div>
  );
}
