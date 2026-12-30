import { memoryTone, onTrackTone, type ChatHealth } from './usage';
import type { RawLogEntry, WorkNode } from './workGraph';

/**
 * Resolves live backend ChatHealth when available, or deterministically derives a realistic
 * ChatHealth estimate from a chat's logged tokens, turn count, rounds, failed checks, and files.
 * Ensures ChatHealthBars is never silently missing in sample mode, hover cards, or offline views.
 */
export function resolveChatHealth(
  node: WorkNode,
  liveHealth?: ChatHealth | null,
  extraMessages?: readonly RawLogEntry[]
): ChatHealth {
  if (liveHealth) return liveHealth;

  const messages = extraMessages && extraMessages.length > 0 ? extraMessages : node.rawLog ?? [];
  let loggedTokens = 0;
  let failedChecks = 0;
  let passedChecks = 0;
  for (const m of messages) {
    if (typeof m.tokens === 'number' && Number.isFinite(m.tokens) && m.tokens > 0) {
      loggedTokens += m.tokens;
    }
    if (m.checkPassed === false) failedChecks++;
    if (m.checkPassed === true) passedChecks++;
  }

  const loopSteps = node.loopPath ?? [];
  let rounds = 1;
  for (const step of loopSteps) {
    if (step === 'fix' || step === 'continue' || step === 'stronger') rounds++;
  }

  // Estimate context window pressure (128k–200k effective budget)
  const inferredTokens =
    loggedTokens > 0
      ? loggedTokens
      : messages.length * 4800 + (node.files?.length ?? 0) * 6500 + (rounds - 1) * 32000;
  // Multi-round failed/fixing chats consume noticeably more context budget
  const pressureTokens = inferredTokens + (node.status === 'red' ? 38000 : 0) + (rounds > 1 ? (rounds - 1) * 26000 : 0);
  const usedFraction = Math.min(0.92, Math.max(0.06, pressureTokens / 160_000));
  const memoryPct = Math.max(8, Math.min(96, Math.round((1 - usedFraction) * 100)));

  // Estimate on-track score (drops on failed checks, red status, multi-round fixes)
  let onTrackPct = 94;
  if (node.status === 'red') onTrackPct -= 42;
  else if (node.status === 'needs_you') onTrackPct -= 16;
  onTrackPct -= failedChecks * 14;
  onTrackPct -= Math.max(0, rounds - 1) * 12;
  if (passedChecks > 0 && node.status !== 'red') onTrackPct = Math.min(98, onTrackPct + 4);
  onTrackPct = Math.max(22, Math.min(98, Math.round(onTrackPct)));

  const memTone = memoryTone(memoryPct);
  const trackTone = onTrackTone(onTrackPct);

  let level: ChatHealth['level'] = 'ok';
  let verdict = 'Plenty of room and staying on track';
  if (memTone === 'empty' || trackTone === 'empty') {
    level = 'rot';
    verdict =
      memTone === 'empty'
        ? 'Context nearly full — start a fresh handoff chat'
        : 'Looping on failures — hand off to a fresh chat';
  } else if (memTone === 'low' || trackTone === 'low') {
    level = 'drifting';
    verdict =
      memTone === 'low'
        ? 'Context getting tight — consider a fresh handoff'
        : 'Some drift detected — review or hand off fresh';
  }

  return {
    level,
    verdict,
    memoryPct,
    onTrackPct,
  };
}

export function isLowMemoryHealth(health: ChatHealth | null | undefined): boolean {
  return Boolean(health && health.memoryPct !== null && health.memoryPct <= 35);
}

export function isCriticalMemoryHealth(health: ChatHealth | null | undefined): boolean {
  return Boolean(health && health.memoryPct !== null && health.memoryPct <= 25);
}
