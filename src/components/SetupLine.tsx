import type { ReactNode } from 'react';
import { modelStem } from '../engine/modelPicks';
import { describeSetup, type TurnSetup } from '../engine/turnSetup';

interface SetupLineProps {
  /** Null while a chat's own settings are still being read. */
  setup: TurnSetup | null;
  /** Left out for an existing chat: it runs with what was set for it. */
  onNextMode?: () => void;
  onChange?: () => void;
  onPickModel?: () => void;
}

function Part({ onClick, title, testId, children }: { onClick?: () => void; title: string; testId: string; children: ReactNode }) {
  const look = 'min-w-0 truncate rounded-[5px] py-0.5 text-[11px]';
  if (!onClick) return <span data-testid={testId} title={title} className={look}>{children}</span>;
  return (
    <button
      type="button"
      data-testid={testId}
      title={title}
      onClick={onClick}
      className={`${look} border border-[var(--border)]/75 bg-[var(--bg-subtle)]/55 px-1.5 hover:border-[var(--ink-secondary)] hover:text-[var(--ink)] transition-colors cursor-pointer`}
    >
      {children}
    </button>
  );
}

/** Always in sight under a message box: what the next message runs with. */
export function SetupLine({ setup, onNextMode, onChange, onPickModel }: SetupLineProps) {
  if (!setup) return null;
  const text = describeSetup(onPickModel ? { ...setup, model: null } : setup); // the model has its own button then
  return (
    <div data-testid="setup-line" className="mt-1.5 flex items-center gap-2 text-[11px] text-[var(--muted)]">
      <Part onClick={onNextMode} testId="setup-mode" title={onNextMode ? 'Next mode' : 'This chat’s mode'}>
        <span className="font-medium" style={{ color: text.readOnly ? 'var(--ok)' : 'var(--accent)' }}>
          {text.mode}
        </span>{' '}
        <span className="hidden sm:inline text-[var(--muted)]">· {text.allows}</span>
      </Part>
      <Part onClick={onChange} testId="setup-agent" title={onChange ? 'Change agent, model or effort' : 'This chat’s agent'}>
        {text.agent}
      </Part>
      {onPickModel && (
        <Part onClick={onPickModel} testId="setup-model" title={setup.model ? `Model: ${setup.model}` : 'Choose a model'}>
          {setup.model ? modelStem(setup.model) : 'default model'}
        </Part>
      )}
    </div>
  );
}
