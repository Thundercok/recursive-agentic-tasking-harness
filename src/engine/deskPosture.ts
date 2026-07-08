export type DeskPostureMode = 'companion' | 'sheet' | 'workbench';

export interface DeskPostureState {
  mode: DeskPostureMode;
  sidebarOpen: boolean;
}

export const DEFAULT_DESK_POSTURE: DeskPostureState = {
  mode: 'companion',
  sidebarOpen: true,
};

export function isDeskPostureMode(value: unknown): value is DeskPostureMode {
  return value === 'companion' || value === 'sheet' || value === 'workbench';
}

/**
 * Normalizes persisted desk posture state, migrating legacy two-state
 * `{ expanded: boolean; sidebarOpen: boolean }` records cleanly into the
 * three-tier continuum: `companion` (Ask-only) <-> `sheet` (Floating Desk Sheet)
 * <-> `workbench` (Full-Screen Workbench).
 */
export function normalizeDeskPosture(raw: unknown): DeskPostureState {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_DESK_POSTURE };
  }
  const rec = raw as Record<string, unknown>;
  const sidebarOpen = typeof rec.sidebarOpen === 'boolean' ? rec.sidebarOpen : true;

  if (isDeskPostureMode(rec.mode)) {
    return { mode: rec.mode, sidebarOpen };
  }
  if (typeof rec.expanded === 'boolean') {
    return {
      mode: rec.expanded ? 'workbench' : 'companion',
      sidebarOpen,
    };
  }
  return { mode: 'companion', sidebarOpen };
}

/**
 * Cycles posture forward or backward across the 3-tier continuum.
 */
export function stepDeskPosture(
  current: DeskPostureMode,
  direction: 'expand' | 'fold'
): DeskPostureMode {
  if (direction === 'expand') {
    if (current === 'companion') return 'sheet';
    return 'workbench';
  }
  if (current === 'workbench') return 'sheet';
  return 'companion';
}

export function getPostureLabel(mode: DeskPostureMode): string {
  switch (mode) {
    case 'companion':
      return 'Ask';
    case 'sheet':
      return 'Sheet';
    case 'workbench':
      return 'Full';
  }
}
