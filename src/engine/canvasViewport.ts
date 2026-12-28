import type { ViewportTransform } from './graphLayout';
import {
  computeZoomAroundPoint,
  GRAPH_MAX_SCALE,
  GRAPH_MIN_SCALE_TOUCH,
  type Point2D,
} from './graphGestures';

/**
 * Produces a GPU-composited CSS transform string using `translate3d(..., 0)`
 * so pan and pinch-zoom stay on the hardware compositor layer without layout thrash.
 */
export function formatCssTransform3d(transform: ViewportTransform): string {
  const x = Math.round(transform.x * 100) / 100;
  const y = Math.round(transform.y * 100) / 100;
  const scale = Math.round(transform.scale * 1000) / 1000;
  return `translate3d(${x}px, ${y}px, 0) scale(${scale})`;
}

export interface WheelGestureInput {
  deltaX: number;
  deltaY: number;
  deltaMode: number;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  focal: Point2D;
}

export interface WheelGestureResult {
  kind: 'zoom' | 'pan';
  nextTransform: ViewportTransform;
}

/**
 * Normalizes mouse wheel, trackpad two-finger scroll, and trackpad pinch (`ctrlKey` / `metaKey`)
 * into smooth clamped ViewportTransform updates.
 */
export function normalizeWheelGesture(
  prev: ViewportTransform,
  input: WheelGestureInput,
  options: {
    minScale?: number;
    maxScale?: number;
    wheelMode?: 'zoom-and-pinch' | 'pan-and-pinch';
  } = {}
): WheelGestureResult {
  const minScale = options.minScale ?? GRAPH_MIN_SCALE_TOUCH;
  const maxScale = options.maxScale ?? GRAPH_MAX_SCALE;
  const wheelMode = options.wheelMode ?? 'zoom-and-pinch';

  // Convert DOM_DELTA_LINE (1) and DOM_DELTA_PAGE (2) to pixel equivalents
  const modeMultiplier = input.deltaMode === 1 ? 18 : input.deltaMode === 2 ? 280 : 1;
  const dx = input.deltaX * modeMultiplier;
  const dy = input.deltaY * modeMultiplier;

  const isPinch = input.ctrlKey || input.metaKey;
  const shouldPan =
    !isPinch &&
    (input.shiftKey || (wheelMode === 'pan-and-pinch' && (Math.abs(dx) > 0 || Math.abs(dy) > 0)) || Math.abs(dx) > Math.abs(dy) * 1.15);

  if (shouldPan) {
    const panX = input.shiftKey && Math.abs(dx) < 0.5 ? -dy : -dx;
    const panY = input.shiftKey && Math.abs(dx) < 0.5 ? 0 : -dy;
    return {
      kind: 'pan',
      nextTransform: {
        x: Math.round(prev.x + panX),
        y: Math.round(prev.y + panY),
        scale: prev.scale,
      },
    };
  }

  // Smooth exponential zoom curve — pinch gestures have finer deltaY steps than discrete mouse wheels
  const clampedDelta = Math.max(-180, Math.min(180, dy));
  const sensitivity = isPinch ? 0.0085 : 0.0018;
  const factor = Math.exp(-clampedDelta * sensitivity);
  const targetScale = prev.scale * factor;

  return {
    kind: 'zoom',
    nextTransform: computeZoomAroundPoint(prev, targetScale, input.focal, minScale, maxScale),
  };
}

export interface RafTransformSchedulerOptions {
  /** Called at most once per animation frame with the latest transform (for direct GPU DOM transform). */
  onFrame: (transform: ViewportTransform) => void;
  /** Called on debounced settle or explicit commit (for syncing React HUD / minimap state). */
  onCommit: (transform: ViewportTransform) => void;
  /** Debounce delay in ms before syncing React state after continuous wheel/pinch ticks. */
  commitDebounceMs?: number;
  requestFrame?: (cb: () => void) => number;
  cancelFrame?: (id: number) => void;
  setTimer?: (cb: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (id: ReturnType<typeof setTimeout>) => void;
}

export interface RafTransformScheduler {
  /** Coalesces rapid pointer/wheel updates into a single rAF GPU paint and debounced React commit. */
  schedule: (next: ViewportTransform) => void;
  /** Immediately paints via onFrame and commits via onCommit (for pointerup, Fit, Focus, reset). */
  commitNow: (next?: ViewportTransform) => void;
  /** Returns the latest scheduled or committed transform. */
  getLatest: () => ViewportTransform | null;
  /** Cancels any pending animation frame and commit timer. */
  cancel: () => void;
}

/**
 * Coalesces high-frequency pan, pinch-zoom, and wheel events into a single
 * `requestAnimationFrame` DOM paint + debounced React state sync so dragging/zooming
 * stays locked at 60fps without React reconciliation storms.
 */
export function createRafTransformScheduler(
  options: RafTransformSchedulerOptions
): RafTransformScheduler {
  const {
    onFrame,
    onCommit,
    commitDebounceMs = 90,
    requestFrame = (cb) =>
      typeof globalThis.requestAnimationFrame === 'function'
        ? globalThis.requestAnimationFrame(cb)
        : (setTimeout(cb, 16) as unknown as number),
    cancelFrame = (id) => {
      if (typeof globalThis.cancelAnimationFrame === 'function') {
        globalThis.cancelAnimationFrame(id);
      } else {
        clearTimeout(id as unknown as ReturnType<typeof setTimeout>);
      }
    },
    setTimer = (cb, ms) => setTimeout(cb, ms),
    clearTimer = (id) => clearTimeout(id),
  } = options;

  let rafId: number | null = null;
  let commitTimerId: ReturnType<typeof setTimeout> | null = null;
  let latest: ViewportTransform | null = null;
  let lastCommitted: ViewportTransform | null = null;

  const sameTransform = (a: ViewportTransform | null, b: ViewportTransform | null): boolean =>
    Boolean(a && b && a.x === b.x && a.y === b.y && a.scale === b.scale);

  const scheduleCommitTimer = () => {
    if (commitTimerId !== null) {
      clearTimer(commitTimerId);
      commitTimerId = null;
    }
    commitTimerId = setTimer(() => {
      commitTimerId = null;
      if (latest && !sameTransform(latest, lastCommitted)) {
        lastCommitted = latest;
        onCommit(latest);
      }
    }, commitDebounceMs);
  };

  const schedule = (next: ViewportTransform) => {
    latest = next;
    if (rafId === null) {
      rafId = requestFrame(() => {
        rafId = null;
        if (latest) {
          onFrame(latest);
        }
      });
    }
    scheduleCommitTimer();
  };

  const commitNow = (next?: ViewportTransform) => {
    if (next) {
      latest = next;
    }
    if (rafId !== null) {
      cancelFrame(rafId);
      rafId = null;
    }
    if (commitTimerId !== null) {
      clearTimer(commitTimerId);
      commitTimerId = null;
    }
    if (latest) {
      onFrame(latest);
      if (!sameTransform(latest, lastCommitted)) {
        lastCommitted = latest;
        onCommit(latest);
      }
    }
  };

  const cancel = () => {
    if (rafId !== null) {
      cancelFrame(rafId);
      rafId = null;
    }
    if (commitTimerId !== null) {
      clearTimer(commitTimerId);
      commitTimerId = null;
    }
  };

  return {
    schedule,
    commitNow,
    getLatest: () => latest,
    cancel,
  };
}
