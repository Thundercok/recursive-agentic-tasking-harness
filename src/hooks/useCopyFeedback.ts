import { useCallback, useRef, useState } from 'react';
import { copyTextToClipboard, type CopyFeedback } from '../engine/clipboard';

/** Copy button state that says "Copy failed" when the clipboard refused, instead of a false "Copied". */
export function useCopyFeedback(resetMs = 1500) {
  const [state, setState] = useState<CopyFeedback>('idle');
  const timerRef = useRef<number | null>(null);
  const copy = useCallback(
    async (text: string) => {
      const ok = await copyTextToClipboard(text);
      setState(ok ? 'copied' : 'failed');
      if (timerRef.current) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => setState('idle'), ok ? resetMs : resetMs * 2);
    },
    [resetMs]
  );
  return { state, copy };
}
