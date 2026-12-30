import { useEffect, useRef } from 'react';
import { sharedEscapeStack } from '../engine/escapeStack';

let attached = false;

function handleGlobalEscape(e: KeyboardEvent) {
  if (e.key !== 'Escape' || e.isComposing || e.defaultPrevented) return;
  if (sharedEscapeStack.size === 0) return;
  if (sharedEscapeStack.dispatchTop()) {
    e.preventDefault();
    e.stopPropagation();
  }
}

function syncGlobalListener() {
  if (typeof window === 'undefined') return;
  if (sharedEscapeStack.size > 0 && !attached) {
    window.addEventListener('keydown', handleGlobalEscape, true);
    attached = true;
  } else if (sharedEscapeStack.size === 0 && attached) {
    window.removeEventListener('keydown', handleGlobalEscape, true);
    attached = false;
  }
}

/**
 * Registers an active overlay on the single ordered Escape stack.
 * Higher priority always closes first without DOM scraping or listener races.
 */
export function useEscapeLayer(active: boolean, priority: number, onClose: () => void): void {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!active) return;
    const unregister = sharedEscapeStack.register(priority, () => onCloseRef.current());
    syncGlobalListener();
    return () => {
      unregister();
      syncGlobalListener();
    };
  }, [active, priority]);
}
