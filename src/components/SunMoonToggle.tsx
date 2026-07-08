import { Moon, Sun } from 'lucide-react';

interface SunMoonToggleProps {
  theme: 'light' | 'dark';
  onChange: (next: 'light' | 'dark') => void;
  compact?: boolean;
}

export function SunMoonToggle({ theme, onChange, compact = false }: SunMoonToggleProps) {
  const isLight = theme === 'light';
  const btnSize = compact ? 'h-5 w-5' : 'h-6 w-6';
  const iconSize = compact ? 'h-3 w-3' : 'h-3.5 w-3.5';

  return (
    <div
      role="group"
      aria-label="Theme mode"
      data-testid="theme-toggle"
      className="agent-p-sunmoon-toggle shrink-0"
    >
      <button
        type="button"
        onClick={() => onChange('light')}
        aria-pressed={isLight}
        aria-label="Switch to light linen theme"
        title="Sun — Warm linen theme"
        className={`inline-flex ${btnSize} items-center justify-center rounded-full transition-colors cursor-pointer ${
          isLight
            ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
            : 'text-[var(--muted)] hover:text-[var(--ink)]'
        }`}
      >
        <Sun className={iconSize} />
      </button>
      <button
        type="button"
        onClick={() => onChange('dark')}
        aria-pressed={!isLight}
        aria-label="Switch to dark parchment theme"
        title="Moon — Evening parchment theme"
        className={`inline-flex ${btnSize} items-center justify-center rounded-full transition-colors cursor-pointer ${
          !isLight
            ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
            : 'text-[var(--muted)] hover:text-[var(--ink)]'
        }`}
      >
        <Moon className={iconSize} />
      </button>
    </div>
  );
}
