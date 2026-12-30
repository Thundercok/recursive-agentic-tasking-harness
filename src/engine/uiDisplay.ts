/**
 * Shared UI display helpers and z-index layer contract so RAT Desk's chrome,
 * overlays, and labels stay consistent without altering its visual style.
 */

export const INBOX_REPO_ID = '_inbox';
export const UNIVERSE_REPO_ID = 'Github';

/** Named stacking tiers used across Workspace overlays, drawers, and popovers. */
export const UI_LAYER = {
  canvas: 'z-10',
  canvasHud: 'z-20',
  chrome: 'z-30',
  dock: 'z-40',
  popover: 'z-50',
  modal: 'z-60',
  toast: 'z-70',
} as const;

/** Maps internal repository sentinel IDs to human-friendly UI labels. */
export function formatRepoDisplayName(
  repoId: string,
  customTitles?: Readonly<Record<string, string>>
): string {
  const custom = customTitles?.[repoId]?.trim();
  if (custom) return custom;
  if (repoId === INBOX_REPO_ID) return 'Inbox';
  if (repoId === UNIVERSE_REPO_ID) return 'Projects';
  return repoId;
}

/** True when the viewport should use compact single-row mobile canvas chrome. */
export function isCompactViewport(widthPx: number): boolean {
  return widthPx < 768;
}

/**
 * Formats a token count cleanly without ever rounding small chats down to "0k".
 * Examples: 420 -> "420", 1420 -> "1.4k", 18300 -> "18k".
 */
export function formatTokenCount(
  tokens: number | null | undefined,
  options?: { unit?: boolean }
): string {
  if (typeof tokens !== 'number' || !Number.isFinite(tokens) || tokens <= 0) {
    return '';
  }
  const suffix = options?.unit ? ' tok' : '';
  if (tokens < 1000) {
    return `${Math.round(tokens)}${suffix}`;
  }
  if (tokens < 10_000) {
    const compact = (tokens / 1000).toFixed(1).replace(/\.0$/, '');
    return `${compact}k${suffix}`;
  }
  return `${Math.round(tokens / 1000)}k${suffix}`;
}

/** Formats an estimated USD cost compactly without noisy 4-decimal precision. */
export function formatUsdCompact(usd: number | null | undefined): string {
  if (typeof usd !== 'number' || !Number.isFinite(usd) || usd <= 0) {
    return '$0.00';
  }
  if (usd < 0.01) {
    return '<$0.01';
  }
  return `$${usd.toFixed(2)}`;
}

