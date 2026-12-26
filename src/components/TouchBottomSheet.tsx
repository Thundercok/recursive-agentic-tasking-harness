import { useEffect, useRef, useState, type ReactNode } from 'react';

export type SheetDetent = 'peek' | 'full';

interface TouchBottomSheetProps {
  open: boolean;
  onClose: () => void;
  ariaLabel: string;
  initialDetent?: SheetDetent;
  testId?: string;
  children: ReactNode;
}

export function TouchBottomSheet({
  open,
  onClose,
  ariaLabel,
  initialDetent = 'peek',
  testId = 'touch-bottom-sheet',
  children,
}: TouchBottomSheetProps) {
  const [detent, setDetent] = useState<SheetDetent>(initialDetent);
  const [dragOffsetY, setDragOffsetY] = useState(0);
  const [keyboardInset, setKeyboardInset] = useState(0);
  const dragStartRef = useRef<{ y: number; pointerId: number } | null>(null);

  useEffect(() => {
    if (open) {
      setDetent(initialDetent);
      setDragOffsetY(0);
    }
  }, [open, initialDetent]);

  useEffect(() => {
    if (!open) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  useEffect(() => {
    if (!open || typeof window === 'undefined' || !window.visualViewport) {
      setKeyboardInset(0);
      return;
    }
    const vv = window.visualViewport;
    const update = () => {
      const hiddenBottom = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
      setKeyboardInset(hiddenBottom > 60 ? hiddenBottom : 0);
    };
    update();
    vv.addEventListener('resize', update);
    vv.addEventListener('scroll', update);
    return () => {
      vv.removeEventListener('resize', update);
      vv.removeEventListener('scroll', update);
    };
  }, [open]);

  if (!open) return null;

  function handleHandlePointerDown(e: React.PointerEvent<HTMLButtonElement>) {
    e.currentTarget.setPointerCapture(e.pointerId);
    dragStartRef.current = { y: e.clientY, pointerId: e.pointerId };
  }

  function handleHandlePointerMove(e: React.PointerEvent<HTMLButtonElement>) {
    if (!dragStartRef.current || dragStartRef.current.pointerId !== e.pointerId) return;
    const delta = e.clientY - dragStartRef.current.y;
    setDragOffsetY(Math.max(-140, Math.min(260, delta)));
  }

  function handleHandlePointerUp(e: React.PointerEvent<HTMLButtonElement>) {
    if (!dragStartRef.current || dragStartRef.current.pointerId !== e.pointerId) return;
    const delta = e.clientY - dragStartRef.current.y;
    dragStartRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    setDragOffsetY(0);

    if (delta > 90) {
      if (detent === 'full') {
        setDetent('peek');
      } else {
        onClose();
      }
    } else if (delta < -60) {
      setDetent('full');
    } else if (Math.abs(delta) < 8) {
      // Simple tap on the drag handle toggles between peek and full height
      setDetent((prev) => (prev === 'peek' ? 'full' : 'peek'));
    }
  }

  const sheetMaxHeight = detent === 'full' ? '88dvh' : '54dvh';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={ariaLabel}
      data-testid={testId}
      data-detent={detent}
      className="fixed inset-0 z-40 flex flex-col justify-end bg-black/30"
      style={keyboardInset > 0 ? { paddingBottom: keyboardInset } : undefined}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        style={{
          maxHeight: sheetMaxHeight,
          transform: dragOffsetY !== 0 ? `translate3d(0, ${dragOffsetY}px, 0)` : undefined,
        }}
        className="flex w-full flex-col overflow-hidden rounded-t-[14px] border-t border-[var(--border)] bg-[var(--bg)] shadow-lg transition-[max-height] duration-150"
      >
        <button
          type="button"
          data-testid={`${testId}-handle`}
          aria-label={detent === 'full' ? 'Collapse sheet' : 'Expand sheet'}
          onPointerDown={handleHandlePointerDown}
          onPointerMove={handleHandlePointerMove}
          onPointerUp={handleHandlePointerUp}
          onPointerCancel={handleHandlePointerUp}
          className="flex min-h-[44px] w-full shrink-0 touch-none items-center justify-center border-b border-[var(--border)]/60 bg-[var(--bg)] cursor-grab active:cursor-grabbing"
        >
          <span className="h-1.5 w-11 rounded-full bg-[var(--border)]" />
        </button>

        <div className="rat-safe-bottom flex min-h-0 flex-1 flex-col overflow-hidden !px-0 !pb-[env(safe-area-inset-bottom,0px)]">
          {children}
        </div>
      </div>
    </div>
  );
}
