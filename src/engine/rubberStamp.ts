import type { ConversationMessage } from './workspaceStore';

export type RubberStampVariant = 'verified' | 'signed' | 'draft' | 'rejected';

export const STAMP_DEFAULT_LABELS: Record<RubberStampVariant, string> = {
  verified: 'verified',
  signed: 'signed',
  draft: 'draft',
  rejected: 'rejected',
};

const ORGANIC_MIN_DEG = -5;
const ORGANIC_MAX_DEG = 5;
const ORGANIC_MIN_ABS_DEG = 0.8;

// Formal, upright angle band for official agent-reviewed 'signed' stamps
const FORMAL_MIN_DEG = -1.35;
const FORMAL_MAX_DEG = 1.35;
const FORMAL_MIN_ABS_DEG = 0.25;

/**
 * Picks a deterministic-testable stamp rotation angle in degrees:
 * - `'signed'` stamps get a formal, upright tilt within [-1.35deg, 1.35deg]
 * - `'verified' | 'draft' | 'rejected'` stamps get an organic hand-pressed tilt
 *   within [-5deg, 5deg], avoiding dead-flat 0deg impressions.
 */
export function pickStampRotationDeg(
  variant: RubberStampVariant,
  randomFn: () => number = Math.random
): number {
  const isFormal = variant === 'signed';
  const minDeg = isFormal ? FORMAL_MIN_DEG : ORGANIC_MIN_DEG;
  const maxDeg = isFormal ? FORMAL_MAX_DEG : ORGANIC_MAX_DEG;
  const minAbs = isFormal ? FORMAL_MIN_ABS_DEG : ORGANIC_MIN_ABS_DEG;
  const jitter = isFormal ? 0.45 : 1.4;

  const r1 = Math.max(0, Math.min(0.999999, randomFn()));
  let angle = minDeg + r1 * (maxDeg - minDeg);
  if (Math.abs(angle) < minAbs) {
    const r2 = Math.max(0, Math.min(0.999999, randomFn()));
    angle = (angle < 0 ? -1 : 1) * (minAbs + r2 * jitter);
  }
  angle = Math.max(minDeg, Math.min(maxDeg, angle));
  return Math.round(angle * 100) / 100;
}

/**
 * Resolves the editorial rubber-stamp status & label for an assistant message.
 * Precedence:
 * 1. Streaming messages are always `'draft'`.
 * 2. Explicitly signed / officially reviewed messages render `'signed'`.
 * 3. Verified execution verdicts or clean zero-exit CLI results render `'verified'`.
 * 4. Rejected verdicts or errored messages render `'rejected'`.
 * 5. Otherwise `'draft'`.
 */
export function resolveMessageStamp(msg: ConversationMessage): {
  variant: RubberStampVariant;
  label: string;
} {
  if (msg.streaming) {
    return { variant: 'draft', label: 'draft' };
  }

  const verStatus = msg.execution?.verification.status ?? 'unverified';

  if (msg.reviewStatus === 'signed' || verStatus === 'signed') {
    return { variant: 'signed', label: 'signed' };
  }

  if (
    verStatus === 'verified' ||
    msg.coreRun?.winner?.verdict === 'verified' ||
    // Only the RAT CLI's own exit 0 is a check; a browser-side lookup (help, a search with no hits) verified nothing.
    (msg.commandSpec != null && msg.commandSpec.exitCode === 0 && msg.commandSpec.source === 'python-cli')
  ) {
    return { variant: 'verified', label: 'verified' };
  }

  if (
    verStatus === 'rejected' ||
    msg.coreRun?.winner?.verdict === 'rejected' ||
    Boolean(msg.error)
  ) {
    return { variant: 'rejected', label: 'rejected' };
  }

  return { variant: 'draft', label: 'draft' };
}
