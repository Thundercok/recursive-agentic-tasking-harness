import { useEffect, useRef, useState } from 'react';
import { shouldHoldWakeLock } from '../engine/pwaHelpers';

interface WakeLockSentinelLike {
  released?: boolean;
  release: () => Promise<void>;
  addEventListener?: (type: string, listener: () => void) => void;
  removeEventListener?: (type: string, listener: () => void) => void;
}

interface NavigatorWithWakeLock {
  wakeLock?: {
    request: (type: 'screen') => Promise<WakeLockSentinelLike>;
  };
}

export function useWakeLock(params: {
  superviseMode: boolean;
  keepAwakeEnabled: boolean;
  hasActiveRun: boolean;
}) {
  const { superviseMode, keepAwakeEnabled, hasActiveRun } = params;
  const sentinelRef = useRef<WakeLockSentinelLike | null>(null);
  const [held, setHeld] = useState(false);

  const supported =
    typeof navigator !== 'undefined' &&
    Boolean((navigator as unknown as NavigatorWithWakeLock).wakeLock?.request);

  useEffect(() => {
    if (!supported) return;
    let cancelled = false;

    const releaseLock = async () => {
      const current = sentinelRef.current;
      sentinelRef.current = null;
      setHeld(false);
      if (current && !current.released) {
        try {
          await current.release();
        } catch {
          // ignore
        }
      }
    };

    const syncLock = async () => {
      const wantsLock = shouldHoldWakeLock({
        superviseMode,
        keepAwakeEnabled,
        hasActiveRun,
        documentHidden: typeof document !== 'undefined' && document.hidden,
      });

      if (!wantsLock) {
        await releaseLock();
        return;
      }

      if (sentinelRef.current && !sentinelRef.current.released) {
        return;
      }

      try {
        const wl = (navigator as unknown as NavigatorWithWakeLock).wakeLock;
        if (!wl) return;
        const sentinel = await wl.request('screen');
        if (cancelled) {
          void sentinel.release().catch(() => {});
          return;
        }
        sentinelRef.current = sentinel;
        setHeld(true);
        sentinel.addEventListener?.('release', () => {
          if (sentinelRef.current === sentinel) {
            sentinelRef.current = null;
            setHeld(false);
          }
        });
      } catch {
        setHeld(false);
      }
    };

    void syncLock();

    const onVisibility = () => {
      void syncLock();
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisibility);
      void releaseLock();
    };
  }, [hasActiveRun, keepAwakeEnabled, superviseMode, supported]);

  return { supported, held };
}
