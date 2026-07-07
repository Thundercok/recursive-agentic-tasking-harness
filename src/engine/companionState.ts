export type CompanionPresenceState =
  | 'desk_center'
  | 'corner_peek'
  | 'behind_window'
  | 'smart_dodge';

export type CornerSlot =
  | 'bottom-right'
  | 'bottom-left'
  | 'top-right'
  | 'top-left';

export interface StageRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface StageObstacle {
  id: string;
  label: string;
  rect: StageRect;
}

export interface StageViewport {
  width: number;
  height: number;
}

export interface CompanionNudge {
  id: string;
  text: string;
  createdAt: number;
}

export interface CompanionState {
  mode: CompanionPresenceState;
  preferredCorner: CornerSlot;
  activeCorner: CornerSlot;
  dodged: boolean;
  blockedByLabel: string | null;
  nudge: CompanionNudge | null;
}

export type CompanionAction =
  | {
      type: 'set_mode';
      mode: CompanionPresenceState;
      obstacles?: StageObstacle[];
      viewport?: StageViewport;
    }
  | {
      type: 'evaluate_obstacles';
      obstacles: StageObstacle[];
      viewport: StageViewport;
    }
  | {
      type: 'set_preferred_corner';
      corner: CornerSlot;
      obstacles?: StageObstacle[];
      viewport?: StageViewport;
    }
  | {
      type: 'send_nudge';
      text: string;
      id?: string;
      now?: number;
      promoteToCorner?: boolean;
    }
  | {
      type: 'dismiss_nudge';
    };

export const CORNER_PRIORITY_ORDER: readonly CornerSlot[] = [
  'bottom-right',
  'bottom-left',
  'top-right',
  'top-left',
];

export const DEFAULT_BADGE_SIZE = { width: 156, height: 68 } as const;
export const DEFAULT_CORNER_MARGIN = 20;

export function createInitialCompanionState(
  overrides: Partial<CompanionState> = {},
): CompanionState {
  const preferredCorner = overrides.preferredCorner ?? 'bottom-right';
  return {
    mode: overrides.mode ?? 'desk_center',
    preferredCorner,
    activeCorner: overrides.activeCorner ?? preferredCorner,
    dodged: overrides.dodged ?? false,
    blockedByLabel: overrides.blockedByLabel ?? null,
    nudge: overrides.nudge ?? null,
  };
}

export function rectsOverlap(a: StageRect, b: StageRect, padding = 10): boolean {
  if (a.width <= 0 || a.height <= 0 || b.width <= 0 || b.height <= 0) {
    return false;
  }
  return !(
    a.x + a.width + padding <= b.x ||
    b.x + b.width + padding <= a.x ||
    a.y + a.height + padding <= b.y ||
    b.y + b.height + padding <= a.y
  );
}

export function getCornerRect(
  corner: CornerSlot,
  viewport: StageViewport,
  badgeSize: { width: number; height: number } = DEFAULT_BADGE_SIZE,
  margin = DEFAULT_CORNER_MARGIN,
): StageRect {
  const safeW = Math.max(viewport.width, badgeSize.width + margin * 2);
  const safeH = Math.max(viewport.height, badgeSize.height + margin * 2);

  const x = corner.endsWith('right')
    ? safeW - badgeSize.width - margin
    : margin;
  const y = corner.startsWith('bottom')
    ? safeH - badgeSize.height - margin
    : margin + 44; // keep clear of top preview bar / macOS menubar

  return {
    x,
    y,
    width: badgeSize.width,
    height: badgeSize.height,
  };
}

export function resolveUnobstructedCorner(
  preferred: CornerSlot,
  obstacles: StageObstacle[],
  viewport: StageViewport,
  badgeSize: { width: number; height: number } = DEFAULT_BADGE_SIZE,
): {
  corner: CornerSlot;
  dodged: boolean;
  blockedByLabel: string | null;
} {
  const ordered: CornerSlot[] = [
    preferred,
    ...CORNER_PRIORITY_ORDER.filter((slot) => slot !== preferred),
  ];

  const preferredRect = getCornerRect(preferred, viewport, badgeSize);
  const preferredBlocker = obstacles.find((obs) =>
    rectsOverlap(preferredRect, obs.rect),
  );

  if (!preferredBlocker) {
    return {
      corner: preferred,
      dodged: false,
      blockedByLabel: null,
    };
  }

  for (const candidate of ordered.slice(1)) {
    const candidateRect = getCornerRect(candidate, viewport, badgeSize);
    const blocked = obstacles.some((obs) =>
      rectsOverlap(candidateRect, obs.rect),
    );
    if (!blocked) {
      return {
        corner: candidate,
        dodged: true,
        blockedByLabel: preferredBlocker.label,
      };
    }
  }

  // All 4 corners are occupied: pick the corner with the smallest overlap area
  let bestSlot: CornerSlot = ordered[1] ?? preferred;
  let minOverlapArea = Number.POSITIVE_INFINITY;
  for (const candidate of ordered) {
    const cRect = getCornerRect(candidate, viewport, badgeSize);
    const area = obstacles.reduce((sum, obs) => {
      const ix = Math.max(
        0,
        Math.min(cRect.x + cRect.width, obs.rect.x + obs.rect.width) -
          Math.max(cRect.x, obs.rect.x),
      );
      const iy = Math.max(
        0,
        Math.min(cRect.y + cRect.height, obs.rect.y + obs.rect.height) -
          Math.max(cRect.y, obs.rect.y),
      );
      return sum + ix * iy;
    }, 0);
    if (area < minOverlapArea) {
      minOverlapArea = area;
      bestSlot = candidate;
    }
  }

  return {
    corner: bestSlot,
    dodged: bestSlot !== preferred,
    blockedByLabel: preferredBlocker.label,
  };
}

export function transitionCompanionState(
  prev: CompanionState,
  action: CompanionAction,
): CompanionState {
  switch (action.type) {
    case 'set_mode': {
      const nextMode = action.mode;
      if (nextMode === 'smart_dodge' && action.obstacles && action.viewport) {
        const resolved = resolveUnobstructedCorner(
          prev.preferredCorner,
          action.obstacles,
          action.viewport,
        );
        return {
          ...prev,
          mode: nextMode,
          activeCorner: resolved.corner,
          dodged: resolved.dodged,
          blockedByLabel: resolved.blockedByLabel,
        };
      }
      if (nextMode === 'corner_peek') {
        return {
          ...prev,
          mode: nextMode,
          activeCorner: prev.preferredCorner,
          dodged: false,
          blockedByLabel: null,
        };
      }
      return {
        ...prev,
        mode: nextMode,
        dodged: false,
        blockedByLabel: null,
      };
    }

    case 'evaluate_obstacles': {
      if (prev.mode !== 'smart_dodge') {
        return prev;
      }
      const resolved = resolveUnobstructedCorner(
        prev.preferredCorner,
        action.obstacles,
        action.viewport,
      );
      if (
        resolved.corner === prev.activeCorner &&
        resolved.dodged === prev.dodged &&
        resolved.blockedByLabel === prev.blockedByLabel
      ) {
        return prev;
      }
      return {
        ...prev,
        activeCorner: resolved.corner,
        dodged: resolved.dodged,
        blockedByLabel: resolved.blockedByLabel,
      };
    }

    case 'set_preferred_corner': {
      const nextBase: CompanionState = {
        ...prev,
        preferredCorner: action.corner,
        activeCorner: action.corner,
        dodged: false,
        blockedByLabel: null,
      };
      if (prev.mode === 'smart_dodge' && action.obstacles && action.viewport) {
        return transitionCompanionState(nextBase, {
          type: 'evaluate_obstacles',
          obstacles: action.obstacles,
          viewport: action.viewport,
        });
      }
      return nextBase;
    }

    case 'send_nudge': {
      const text = action.text.trim();
      if (!text) return prev;
      const now = action.now ?? Date.now();
      const id = action.id ?? `nudge-${now}`;
      const nextMode =
        action.promoteToCorner &&
        prev.mode !== 'corner_peek' &&
        prev.mode !== 'smart_dodge'
          ? 'corner_peek'
          : prev.mode;
      return {
        ...prev,
        mode: nextMode,
        nudge: { id, text, createdAt: now },
      };
    }

    case 'dismiss_nudge': {
      if (!prev.nudge) return prev;
      return {
        ...prev,
        nudge: null,
      };
    }
  }
}

export function isCompactCornerMode(mode: CompanionPresenceState): boolean {
  return mode === 'corner_peek' || mode === 'smart_dodge';
}

export function getCompanionModeLabel(mode: CompanionPresenceState): string {
  switch (mode) {
    case 'desk_center':
      return 'Center';
    case 'corner_peek':
      return 'Fullscreen Corner';
    case 'behind_window':
      return 'Behind Window';
    case 'smart_dodge':
      return 'Smart Dodge';
  }
}
