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
        aria-label="Switch to O.W.C.A. Daylight Lab light theme"
        title="O.W.C.A. Daylight Lab (light)"
        className={`inline-flex ${btnSize} items-center justify-center rounded-[5px] transition-all cursor-pointer ${
          isLight
            ? 'owca-rocker-thumb text-[#d9650a]'
            : 'hover:text-white'
        }`}
      >
        <Sun className={iconSize} />
      </button>
      <button
        type="button"
        onClick={() => onChange('dark')}
        aria-pressed={!isLight}
        aria-label="Switch to Underground Lair dark theme"
        title="Underground Lair (dark)"
        className={`inline-flex ${btnSize} items-center justify-center rounded-[5px] transition-all cursor-pointer ${
          !isLight
            ? 'owca-rocker-thumb text-[#5eead4]'
            : 'hover:text-white'
        }`}
      >
        <Moon className={iconSize} />
      </button>
    </div>
  );
}
