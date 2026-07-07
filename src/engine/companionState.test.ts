import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  createInitialCompanionState,
  getCornerRect,
  isCompactCornerMode,
  rectsOverlap,
  resolveUnobstructedCorner,
  transitionCompanionState,
  type StageObstacle,
  type StageViewport,
} from './companionState.ts';

const VIEWPORT: StageViewport = { width: 1280, height: 800 };

describe('companionState placement state machine', () => {
  it('starts in desk_center anchored to bottom-right by default', () => {
    const state = createInitialCompanionState();
    assert.equal(state.mode, 'desk_center');
    assert.equal(state.preferredCorner, 'bottom-right');
    assert.equal(state.activeCorner, 'bottom-right');
    assert.equal(state.dodged, false);
    assert.equal(state.nudge, null);
    assert.equal(isCompactCornerMode(state.mode), false);
  });

  it('transitions cleanly across all four presence states', () => {
    let state = createInitialCompanionState();

    state = transitionCompanionState(state, {
      type: 'set_mode',
      mode: 'corner_peek',
    });
    assert.equal(state.mode, 'corner_peek');
    assert.equal(isCompactCornerMode(state.mode), true);

    state = transitionCompanionState(state, {
      type: 'set_mode',
      mode: 'behind_window',
    });
    assert.equal(state.mode, 'behind_window');
    assert.equal(isCompactCornerMode(state.mode), false);

    state = transitionCompanionState(state, {
      type: 'set_mode',
      mode: 'smart_dodge',
      obstacles: [],
      viewport: VIEWPORT,
    });
    assert.equal(state.mode, 'smart_dodge');
    assert.equal(state.activeCorner, 'bottom-right');
    assert.equal(state.dodged, false);

    state = transitionCompanionState(state, {
      type: 'set_mode',
      mode: 'desk_center',
    });
    assert.equal(state.mode, 'desk_center');
  });

  it('detects overlap with padding accurately', () => {
    const a = { x: 100, y: 100, width: 100, height: 50 };
    const overlapping = { x: 195, y: 120, width: 80, height: 50 };
    const nearbyInsidePadding = { x: 205, y: 120, width: 80, height: 50 };
    const far = { x: 400, y: 400, width: 80, height: 50 };

    assert.equal(rectsOverlap(a, overlapping, 0), true);
    assert.equal(rectsOverlap(a, nearbyInsidePadding, 10), true);
    assert.equal(rectsOverlap(a, nearbyInsidePadding, 0), false);
    assert.equal(rectsOverlap(a, far, 10), false);
  });

  it('auto-relocates to an unobstructed corner in smart_dodge when preferred corner is blocked', () => {
    const bottomRightRect = getCornerRect('bottom-right', VIEWPORT);
    const blocker: StageObstacle = {
      id: 'focus-box',
      label: 'Keynote Focus Box',
      rect: {
        x: bottomRightRect.x - 40,
        y: bottomRightRect.y - 30,
        width: 240,
        height: 160,
      },
    };

    const initial = createInitialCompanionState();
    const dodged = transitionCompanionState(initial, {
      type: 'set_mode',
      mode: 'smart_dodge',
      obstacles: [blocker],
      viewport: VIEWPORT,
    });

    assert.equal(dodged.mode, 'smart_dodge');
    assert.equal(dodged.activeCorner, 'bottom-left');
    assert.equal(dodged.dodged, true);
    assert.equal(dodged.blockedByLabel, 'Keynote Focus Box');

    // Moving blocker out of the way returns Chuột to its preferred corner
    const cleared = transitionCompanionState(dodged, {
      type: 'evaluate_obstacles',
      obstacles: [
        {
          id: 'focus-box',
          label: 'Keynote Focus Box',
          rect: { x: 420, y: 260, width: 240, height: 160 },
        },
      ],
      viewport: VIEWPORT,
    });

    assert.equal(cleared.activeCorner, 'bottom-right');
    assert.equal(cleared.dodged, false);
    assert.equal(cleared.blockedByLabel, null);
  });

  it('falls through multiple blocked corners until finding a free one', () => {
    const br = getCornerRect('bottom-right', VIEWPORT);
    const bl = getCornerRect('bottom-left', VIEWPORT);
    const obstacles: StageObstacle[] = [
      { id: 'win-1', label: 'Window A', rect: br },
      { id: 'win-2', label: 'Window B', rect: bl },
    ];

    const resolved = resolveUnobstructedCorner('bottom-right', obstacles, VIEWPORT);
    assert.equal(resolved.corner, 'top-right');
    assert.equal(resolved.dodged, true);
    assert.equal(resolved.blockedByLabel, 'Window A');
  });

  it('attaches and dismisses dynamic corner nudges and can promote desk_center to corner_peek', () => {
    const start = createInitialCompanionState();
    const nudged = transitionCompanionState(start, {
      type: 'send_nudge',
      text: 'Chuột tìm thấy 2 đoạn trùng ý trong tài liệu.',
      id: 'nudge-1',
      now: 1700000000000,
      promoteToCorner: true,
    });

    assert.equal(nudged.mode, 'corner_peek');
    assert.deepEqual(nudged.nudge, {
      id: 'nudge-1',
      text: 'Chuột tìm thấy 2 đoạn trùng ý trong tài liệu.',
      createdAt: 1700000000000,
    });

    const dismissed = transitionCompanionState(nudged, { type: 'dismiss_nudge' });
    assert.equal(dismissed.nudge, null);
    assert.equal(dismissed.mode, 'corner_peek');
  });
});
