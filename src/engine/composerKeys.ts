/** Keyboard decisions for the composer, kept pure so they can be tested without a DOM. */

export interface KeyLike {
  key: string;
  isComposing?: boolean;
  keyCode?: number;
  defaultPrevented?: boolean;
}

/** Telex/VNI and other IMEs confirm a word with Enter; that keydown has isComposing (Safari: keyCode 229). */
export function isImeComposing(e: KeyLike): boolean {
  return Boolean(e.isComposing) || e.keyCode === 229;
}

/**
 * The window-level Esc that stops a streaming reply must not fire when the composer already handled the key
 * (it would stop twice) or when Esc is closing a dialog, palette or drawer.
 */
export function shouldGlobalEscapeStopStream(e: KeyLike, dialogOpen: boolean): boolean {
  if (e.key !== 'Escape') return false;
  if (e.defaultPrevented) return false;
  return !dialogOpen;
}

export const ESC_CLEAR_WINDOW_MS = 1500;

/** A stray Esc used to wipe the whole draft; now the first Esc arms and a second one within 1.5 s clears. */
export function escapeClearAction(armedAt: number | null, now: number): 'arm' | 'clear' {
  return armedAt !== null && now - armedAt <= ESC_CLEAR_WINDOW_MS ? 'clear' : 'arm';
}
