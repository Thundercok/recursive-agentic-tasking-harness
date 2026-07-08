export type HardwareLedTone = 'teal' | 'green' | 'amber' | 'red' | 'off';

interface HardwareLedProps {
  tone: HardwareLedTone;
  size?: 'xs' | 'sm' | 'md';
  pulse?: boolean;
  title?: string;
  className?: string;
}

const LED_TONE_CLASS: Record<HardwareLedTone, string> = {
  teal: 'bg-[#1ae0d4]',
  green: 'bg-[#22c55e]',
  amber: 'bg-[#ff8f29]',
  red: 'bg-[#ef4444]',
  off: 'bg-[#4c676c]',
};

const LED_SIZE_CLASS: Record<'xs' | 'sm' | 'md', string> = {
  xs: 'h-2 w-2',
  sm: 'h-2.5 w-2.5',
  md: 'h-3 w-3',
};

export function HardwareLed({
  tone,
  size = 'sm',
  pulse = false,
  title,
  className = '',
}: HardwareLedProps) {
  return (
    <span
      aria-hidden="true"
      title={title}
      className={`inline-block shrink-0 rounded-full ${LED_TONE_CLASS[tone]} ${LED_SIZE_CLASS[size]} ${
        pulse ? 'agent-p-lane-dot-pulse' : ''
      } ${className}`.trim()}
    />
  );
}
