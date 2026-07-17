export interface ClipboardEnv {
  clipboard?: { writeText: (text: string) => Promise<void> } | null;
  /** Fallback for pages without the async Clipboard API (plain http on a LAN address). */
  execCopy?: (text: string) => boolean;
}

function defaultExecCopy(text: string): boolean {
  if (typeof document === 'undefined') return false;
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.select();
  try {
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    document.body.removeChild(area);
  }
}

/** Copy text and say whether it worked, so a Copy button never shows "Copied" when nothing was copied. */
export async function copyTextToClipboard(text: string, env?: ClipboardEnv): Promise<boolean> {
  const clipboard =
    env && 'clipboard' in env ? env.clipboard : typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
  const execCopy = env?.execCopy ?? defaultExecCopy;
  if (clipboard?.writeText) {
    try {
      await clipboard.writeText(text);
      return true;
    } catch {
      // fall through to the legacy path
    }
  }
  try {
    return execCopy(text);
  } catch {
    return false;
  }
}

export type CopyFeedback = 'idle' | 'copied' | 'failed';

export function copyFeedbackLabel(state: CopyFeedback, idle = 'Copy'): string {
  return state === 'copied' ? 'Copied' : state === 'failed' ? 'Copy failed' : idle;
}
