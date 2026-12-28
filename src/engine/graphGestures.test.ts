import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clampScale,
  computeCenterOnNodeTransform,
  computeFocusNodeTransform,
  computePinchTransform,
  computeResponsiveFitViewport,
  computeZoomAroundPoint,
  exceededPanThreshold,
  GRAPH_MAX_SCALE,
  GRAPH_MIN_SCALE_TOUCH,
} from './graphGestures';

test('clampScale respects touch min and max bounds', () => {
  assert.equal(clampScale(0.1), GRAPH_MIN_SCALE_TOUCH);
  assert.equal(clampScale(3.2), GRAPH_MAX_SCALE);
  assert.equal(clampScale(0.75), 0.75);
});

test('exceededPanThreshold separates small touch jitter from pan drag', () => {
  assert.equal(exceededPanThreshold(3, 4), false); // hypot = 5 < 8
  assert.equal(exceededPanThreshold(6, 6), true); // hypot ~ 8.48 >= 8
});

test('computeZoomAroundPoint keeps focal world coordinate pinned', () => {
  const prev = { x: 40, y: 20, scale: 1.0 };
  const focal = { x: 240, y: 120 }; // world (200, 100)
  const next = computeZoomAroundPoint(prev, 1.5, focal);
  assert.equal(next.scale, 1.5);
  assert.equal(next.x + 200 * next.scale, focal.x);
  assert.equal(next.y + 100 * next.scale, focal.y);
});

test('computePinchTransform zooms and translates smoothly with two fingers', () => {
  const startTransform = { x: 0, y: 0, scale: 1.0 };
  const next = computePinchTransform({
    startTransform,
    startDistance: 100,
    startMidpoint: { x: 200, y: 200 },
    currentDistance: 150,
    currentMidpoint: { x: 250, y: 220 },
  });
  assert.equal(next.scale, 1.5);
  // World point (200, 200) should now map to (250, 220)
  assert.equal(next.x, 250 - 200 * 1.5);
  assert.equal(next.y, 220 - 200 * 1.5);
});

test('computeResponsiveFitViewport scales down wide graphs cleanly for portrait tablets', () => {
  const bounds = { minX: 0, minY: 0, maxX: 1200, maxY: 500, width: 1200, height: 500 };
  const fit = computeResponsiveFitViewport(bounds, 820, 960, {
    padding: 24,
    minScale: GRAPH_MIN_SCALE_TOUCH,
    bottomInset: 72,
  });
  assert.ok(fit.scale >= GRAPH_MIN_SCALE_TOUCH && fit.scale < 1.0);
  assert.ok(fit.x >= 0);
});

test('computeCenterOnNodeTransform centers a node above bottom sheet inset', () => {
  const t = computeCenterOnNodeTransform({
    nodeX: 300,
    nodeY: 200,
    nodeWidth: 200,
    nodeHeight: 80,
    viewportWidth: 800,
    viewportHeight: 1000,
    scale: 1.0,
    bottomInset: 400,
  });
  // Node center (400, 240) -> viewport center (400, 300)
  assert.equal(t.x, 0);
  assert.equal(t.y, 60);
});

test('computeFocusNodeTransform zooms into a clicked node cleanly without horizontal clipping', () => {
  // Desktop split-view: ~464px canvas beside a wide chat panel
  const focused = computeFocusNodeTransform({
    nodeX: 600,
    nodeY: 240,
    nodeWidth: 248,
    nodeHeight: 92,
    viewportWidth: 464,
    viewportHeight: 860,
  });
  assert.ok(focused.scale > 1.0 && focused.scale <= 1.22);
  const leftPx = focused.x + 600 * focused.scale;
  const rightPx = leftPx + 248 * focused.scale;
  assert.ok(leftPx >= 40, `Expected left breathing room, got ${leftPx}`);
  assert.ok(rightPx <= 464 - 40, `Expected right breathing room, got ${rightPx}`);
  assert.ok(Math.abs((leftPx + rightPx) / 2 - 232) <= 2);

  // Tight viewport clamps to minScale instead of clipping awkwardly
  const tight = computeFocusNodeTransform({
    nodeX: 100,
    nodeY: 100,
    nodeWidth: 248,
    nodeHeight: 92,
    viewportWidth: 300,
    viewportHeight: 600,
  });
  assert.ok(tight.scale >= 0.85 && tight.scale <= 1.0);
});
