import { useMemo, type CSSProperties } from 'react';
import { Check, FileEdit, ShieldAlert } from 'lucide-react';

export type RubberStampVariant = 'verified' | 'draft' | 'rejected';

interface RubberStampProps {
  variant: RubberStampVariant;
  label?: string;
  compact?: boolean;
  className?: string;
}

const DEFAULT_LABELS: Record<RubberStampVariant, string> = {
  verified: 'verified',
  draft: 'draft',
  rejected: 'rejected',
};

const MIN_STAMP_ROTATION_DEG = -5;
const MAX_STAMP_ROTATION_DEG = 5;
const MIN_ABS_TILT_DEG = 0.8;

/**
 * Generates an organic hand-pressed angle within [-5deg, 5deg], avoiding
 * dead-flat values near 0deg so each stamp reads like real ink on paper.
 */
function pickOrganicRotationDeg(): number {
  const span = MAX_STAMP_ROTATION_DEG - MIN_STAMP_ROTATION_DEG;
  let angle = MIN_STAMP_ROTATION_DEG + Math.random() * span;
  if (Math.abs(angle) < MIN_ABS_TILT_DEG) {
    angle = (angle < 0 ? -1 : 1) * (MIN_ABS_TILT_DEG + Math.random() * 1.4);
  }
  return Math.round(angle * 100) / 100;
}

/**
 * Handcrafted editorial ink-pad rubber stamp for ConversationView slips.
 * Keyed on variant+label so transitions (e.g. draft -> verified) replay the
 * tactile slide-in and scale-down stamp press animation into a fresh organic tilt.
 */
export function RubberStamp({
  variant,
  label,
  compact = false,
  className = '',
}: RubberStampProps) {
  const displayLabel = (label?.trim() || DEFAULT_LABELS[variant]).toUpperCase();
  const rotationDeg = useMemo(() => pickOrganicRotationDeg(), [variant, displayLabel]);
  const stampStyle = {
    '--stamp-tilt': `${rotationDeg}deg`,
  } as CSSProperties;

  return (
    <span
      key={`${variant}-${displayLabel}`}
      role="status"
      aria-label={`Message status: ${displayLabel.toLowerCase()}`}
      data-testid={`rubber-stamp-${variant}`}
      data-stamp-variant={variant}
      data-stamp-tilt={`${rotationDeg}deg`}
      style={stampStyle}
      className={`rat-rubber-stamp rat-rubber-stamp--${variant} ${
        compact ? 'rat-rubber-stamp--compact' : ''
      } ${className}`.trim()}
    >
      <span className="rat-rubber-stamp__inner">
        {variant === 'verified' ? (
          <Check className="h-2.5 w-2.5 shrink-0 stroke-[2.6]" aria-hidden="true" />
        ) : variant === 'rejected' ? (
          <ShieldAlert className="h-2.5 w-2.5 shrink-0 stroke-[2.2]" aria-hidden="true" />
        ) : (
          <FileEdit className="h-2.5 w-2.5 shrink-0 stroke-[2.1]" aria-hidden="true" />
        )}
        <span className="font-hand leading-none">{displayLabel}</span>
      </span>
    </span>
  );
}
