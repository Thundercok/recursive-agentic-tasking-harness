import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createRafTransformScheduler,
  formatCssTransform3d,
  normalizeWheelGesture,
} from './canvasViewport';

test('formatCssTransform3d emits GPU-composited translate3d + scale transform', () => {
  assert.equal(formatCssTransform3d({ x: 120.4, y: -48.6, scale: 1.25 }), 'translate3d(120.4px, -48.6px, 0) scale(1.25)');
  assert.equal(formatCssTransform3d({ x: 0, y: 0, scale: 1 }), 'translate3d(0px, 0px, 0) scale(1)');
});

test('normalizeWheelGesture distinguishes trackpad pinch zoom from shift/horizontal pan', () => {
  const start = { x: 100, y: 80, scale: 1 };

  const pinchZoom = normalizeWheelGesture(start, {
    deltaX: 0,
    deltaY: -40,
    deltaMode: 0,
    ctrlKey: true,
    metaKey: false,
    shiftKey: false,
    focal: { x: 400, y: 300 },
  });
  assert.equal(pinchZoom.kind, 'zoom');
  assert.ok(pinchZoom.nextTransform.scale > 1, 'negative pinch deltaY should zoom in');

  const horizPan = normalizeWheelGesture(start, {
    deltaX: 35,
    deltaY: 4,
    deltaMode: 0,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    focal: { x: 400, y: 300 },
  });
  assert.equal(horizPan.kind, 'pan');
  assert.equal(horizPan.nextTransform.scale, 1);
  assert.equal(horizPan.nextTransform.x, 65);
  assert.equal(horizPan.nextTransform.y, 76);
});

test('createRafTransformScheduler coalesces 25 rapid ticks into 1 animation frame and 1 debounced commit', () => {
  const frameQueue: Array<() => void> = [];
  const timerQueue: Array<() => void> = [];
  const frames: Array<{ x: number; y: number; scale: number }> = [];
  const commits: Array<{ x: number; y: number; scale: number }> = [];

  const scheduler = createRafTransformScheduler({
    onFrame: (t) => frames.push(t),
    onCommit: (t) => commits.push(t),
    commitDebounceMs: 80,
    requestFrame: (cb) => {
      frameQueue.push(cb);
      return frameQueue.length;
    },
    cancelFrame: () => {},
    setTimer: (cb) => {
      timerQueue.push(cb);
      return timerQueue.length as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimer: () => {
      timerQueue.length = 0;
    },
  });

  for (let i = 1; i <= 25; i += 1) {
    scheduler.schedule({ x: i * 4, y: i * 2, scale: 1 });
  }

  assert.equal(frameQueue.length, 1, 'should schedule at most 1 rAF per frame');
  assert.equal(frames.length, 0);
  assert.equal(commits.length, 0);

  // Fire single animation frame
  frameQueue.shift()!();
  assert.equal(frames.length, 1);
  assert.deepEqual(frames[0], { x: 100, y: 50, scale: 1 });
  assert.equal(commits.length, 0, 'React commit should still be debounced until settle');

  // Fire settled commit timer
  assert.equal(timerQueue.length, 1);
  timerQueue.shift()!();
  assert.equal(commits.length, 1);
  assert.deepEqual(commits[0], { x: 100, y: 50, scale: 1 });
});

test('createRafTransformScheduler commitNow flushes immediately and cancels pending frame', () => {
  let cancelled = 0;
  const frames: Array<{ x: number; y: number; scale: number }> = [];
  const commits: Array<{ x: number; y: number; scale: number }> = [];

  const scheduler = createRafTransformScheduler({
    onFrame: (t) => frames.push(t),
    onCommit: (t) => commits.push(t),
    requestFrame: () => 42,
    cancelFrame: () => {
      cancelled += 1;
    },
    setTimer: () => 99 as unknown as ReturnType<typeof setTimeout>,
    clearTimer: () => {},
  });

  scheduler.schedule({ x: 10, y: 20, scale: 1 });
  scheduler.commitNow({ x: 30, y: 40, scale: 1.2 });

  assert.equal(cancelled, 1);
  assert.deepEqual(frames, [{ x: 30, y: 40, scale: 1.2 }]);
  assert.deepEqual(commits, [{ x: 30, y: 40, scale: 1.2 }]);
});
