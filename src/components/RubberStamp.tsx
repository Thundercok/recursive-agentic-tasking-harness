import { useMemo, type CSSProperties } from 'react';
import { Check, Feather, FileEdit, ShieldAlert } from 'lucide-react';
import {
  pickStampRotationDeg,
  STAMP_DEFAULT_LABELS,
  type RubberStampVariant,
} from '../engine/rubberStamp';

export type { RubberStampVariant };

interface RubberStampProps {
  variant: RubberStampVariant;
  label?: string;
  title?: string;
  compact?: boolean;
  className?: string;
}

/**
 * Handcrafted editorial ink-pad rubber stamp for ConversationView slips.
 * Keyed on variant+label so transitions (e.g. draft -> verified -> signed) replay
 * the tactile slide-in and scale-down stamp press animation into a fresh angle:
 * - 'signed' uses archival blue ink and a formal upright tilt ([-1.35deg, 1.35deg])
 * - 'verified' / 'draft' / 'rejected' use organic tilts ([-5deg, 5deg])
 */
export function RubberStamp({
  variant,
  label,
  title,
  compact = false,
  className = '',
}: RubberStampProps) {
  const displayLabel = (label?.trim() || STAMP_DEFAULT_LABELS[variant]).toUpperCase();
  const rotationDeg = useMemo(() => pickStampRotationDeg(variant), [variant, displayLabel]);
  const stampStyle = {
    '--stamp-tilt': `${rotationDeg}deg`,
  } as CSSProperties;

  return (
    <span
      key={`${variant}-${displayLabel}`}
      role="status"
      title={title}
      aria-label={`Message status: ${displayLabel.toLowerCase()}`}
      data-testid={`rubber-stamp-${variant}`}
      data-stamp-variant={variant}
      data-stamp-tilt={`${rotationDeg}deg`}
      style={stampStyle}
      className={`agent-p-rubber-stamp agent-p-rubber-stamp--${variant} ${
        compact ? 'agent-p-rubber-stamp--compact' : ''
      } ${className}`.trim()}
    >
      <span className="agent-p-rubber-stamp__inner">
        {variant === 'signed' ? (
          <Feather className="h-2.5 w-2.5 shrink-0 stroke-[2.3]" aria-hidden="true" />
        ) : variant === 'verified' ? (
          <Check className="h-2.5 w-2.5 shrink-0 stroke-[2.6]" aria-hidden="true" />
        ) : variant === 'rejected' ? (
          <ShieldAlert className="h-2.5 w-2.5 shrink-0 stroke-[2.2]" aria-hidden="true" />
        ) : (
          <FileEdit className="h-2.5 w-2.5 shrink-0 stroke-[2.1]" aria-hidden="true" />
        )}
        <span className="font-mono-tabular font-semibold leading-none">{displayLabel}</span>
      </span>
    </span>
  );
}
