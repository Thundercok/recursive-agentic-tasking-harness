import { memo } from 'react';
import {
  CLI_CATEGORY_LABELS,
  type WorkGraphCliCommandDef,
} from '../engine/workGraphCli';

interface SlashCommandMenuProps {
  commands: readonly WorkGraphCliCommandDef[];
  activeIndex: number;
  onSelect: (cmd: WorkGraphCliCommandDef) => void;
  onHover?: (index: number) => void;
  testId?: string;
}

export const SlashCommandMenu = memo(function SlashCommandMenu({
  commands,
  activeIndex,
  onSelect,
  onHover,
  testId = 'slash-command-menu',
}: SlashCommandMenuProps) {
  if (commands.length === 0) return null;

  return (
    <div
      role="listbox"
      aria-label="RAT CLI slash commands"
      data-testid={testId}
      className="mb-1.5 max-h-[260px] overflow-y-auto rounded-[10px] border border-[var(--border)] bg-[var(--bg)] shadow-[0_10px_28px_rgba(20,20,19,0.10)]"
    >
      <div className="flex items-center justify-between border-b border-[var(--border)] px-3 py-1.5 font-mono text-[11px] text-[var(--muted)]">
        <span>RAT CLI commands</span>
        <span>↑↓ navigate · Tab fill · Enter run</span>
      </div>
      <div className="py-1">
        {commands.map((cmd, idx) => {
          const isActive = idx === activeIndex;
          return (
            <button
              key={cmd.name}
              type="button"
              role="option"
              aria-selected={isActive}
              data-testid={`slash-cmd-${cmd.name}`}
              onMouseEnter={() => onHover?.(idx)}
              onMouseDown={(e) => {
                // Prevent textarea blur before selection
                e.preventDefault();
                onSelect(cmd);
              }}
              className={`flex w-full items-baseline justify-between gap-3 px-3 py-1.5 text-left transition-colors cursor-pointer ${
                isActive ? 'bg-[var(--bg-hover)] text-[var(--ink)]' : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)]'
              }`}
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline gap-2">
                  <span className="font-mono text-[12.5px] font-medium text-[var(--ink)]">
                    /{cmd.name}
                  </span>
                  {cmd.usage !== `/${cmd.name}` && (
                    <span className="truncate font-mono text-[11px] text-[var(--muted)]">
                      {cmd.usage.replace(`/${cmd.name}`, '').trim()}
                    </span>
                  )}
                </div>
                <div className="truncate text-[12.5px] text-[var(--muted)]">{cmd.summary}</div>
              </div>
              <span className="shrink-0 font-mono text-[11px] text-[var(--muted)]">
                {CLI_CATEGORY_LABELS[cmd.category]}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
});
