import test from 'node:test';
import assert from 'node:assert/strict';
import { computeCompanionBleedGeometry } from './companionBleed';

test('computeCompanionBleedGeometry adapts mask radii to wide desktop vs tall mobile aspect ratios without clipping', () => {
  const desktop = computeCompanionBleedGeometry({
    width: 720,
    height: 330,
    viewportWidth: 1440,
    viewportHeight: 900,
  });
  assert.ok(desktop.aspectRatio > 2);
  assert.ok(desktop.insetX >= 70 && desktop.insetX <= 88);
  assert.ok(desktop.maskRxPct <= 50 && desktop.maskRyPct <= 50);

  const mobile = computeCompanionBleedGeometry({
    width: 358,
    height: 440,
    viewportWidth: 390,
    viewportHeight: 844,
  });
  assert.ok(mobile.aspectRatio < 1);
  // Mobile horizontal inset must stay inside the 16px viewport gutter so nothing clips
  assert.ok(mobile.insetX <= 16, `expected mobile insetX <= 16, got ${mobile.insetX}`);
  assert.ok(mobile.maskRxPct <= 50 && mobile.maskRyPct <= 50);
  assert.ok(mobile.maskRxPct < desktop.maskRxPct);
  assert.ok(mobile.coreStopPct < desktop.coreStopPct);
});
