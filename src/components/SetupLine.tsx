import { memo, type ReactNode } from 'react';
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
export const SetupLine = memo(function SetupLine({ setup, onNextMode, onChange, onPickModel }: SetupLineProps) {
  if (!setup) return null;
  const text = describeSetup(onPickModel ? { ...setup, model: null } : setup); // the model has its own button then
  return (
    <div data-testid="setup-line" className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1.5 text-[12px] text-[var(--ink-secondary)]">
      <Part onClick={onNextMode} testId="setup-mode" title={onNextMode ? 'Next mode' : 'This chat’s mode'}>
        <span className="font-semibold" style={{ color: text.readOnly ? 'var(--ok)' : 'var(--accent)' }}>
          {text.mode}
        </span>{' '}
        <span className="text-[var(--muted)]">{text.allows}</span>
      </Part>
      <Part onClick={onChange} testId="setup-agent" title={onChange ? 'Choose agent, model or effort' : 'This chat’s agent'}>
        <span>{text.agent}</span>
        {onChange && <span className="ml-1 text-[10px] text-[var(--muted)]" aria-hidden="true">▾</span>}
      </Part>
      {onPickModel && (
        <Part onClick={onPickModel} testId="setup-model" title={setup.model ? `Model: ${setup.model}` : setup.agent && setup.agent !== 'auto' ? 'Use this lane’s configured default model' : 'RAT chooses a model for each task'}>
          <span>{setup.model ? (setup.agent?.startsWith('agy-') ? modelStem(setup.model) : setup.model) : setup.agent && setup.agent !== 'auto' ? 'lane default' : 'auto model'}</span>
          <span className="ml-1 text-[10px] text-[var(--muted)]" aria-hidden="true">▾</span>
        </Part>
      )}
    </div>
  );
});
