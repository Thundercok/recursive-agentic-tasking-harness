export type CoreTaskPhase = 'worktree' | 'running' | 'verifying';

export interface ActiveCoreTask {
  prompt: string;
  isRace: boolean;
  lanes: string[];
  startedAt: number;
  phase: CoreTaskPhase;
}

export interface LaneVisualAccent {
  id: 'sage' | 'lavender' | 'marigold' | 'blush';
  stroke: string;
  dot: string;
  tint: string;
  badgeText: string;
}

export const CORE_TASK_PHASES: readonly CoreTaskPhase[] = [
  'worktree',
  'running',
  'verifying',
] as const;

export const LANE_ACCENTS: readonly LaneVisualAccent[] = [
  {
    id: 'lavender',
    stroke: 'var(--slate-ink)',
    dot: 'var(--slate-ink)',
    tint: 'var(--slate-soft)',
    badgeText: 'var(--slate-ink)',
  },
  {
    id: 'sage',
    stroke: 'var(--accent)',
    dot: 'var(--accent)',
    tint: 'var(--accent-subtle)',
    badgeText: 'var(--accent)',
  },
  {
    id: 'marigold',
    stroke: 'var(--marigold)',
    dot: 'var(--marigold)',
    tint: 'var(--marigold-soft)',
    badgeText: 'var(--warn)',
  },
  {
    id: 'blush',
    stroke: 'var(--blush-ink)',
    dot: 'var(--blush-ink)',
    tint: 'var(--blush-soft)',
    badgeText: 'var(--blush-ink)',
  },
] as const;

export function getLaneAccent(index: number): LaneVisualAccent {
  const safeIndex = Math.abs(Math.floor(index)) % LANE_ACCENTS.length;
  return LANE_ACCENTS[safeIndex];
}

export function getCorePhaseLabel(phase: CoreTaskPhase, isRace: boolean): string {
  switch (phase) {
    case 'worktree':
      return isRace ? 'spinning up worktrees' : 'preparing worktree';
    case 'running':
      return isRace ? 'racing lanes' : 'running agent';
    case 'verifying':
      return 'verifying claims';
  }
}

export function getCorePhaseShort(phase: CoreTaskPhase): string {
  switch (phase) {
    case 'worktree':
      return 'worktree';
    case 'running':
      return 'execute';
    case 'verifying':
      return 'verify';
  }
}

export function getCorePhaseIndex(phase: CoreTaskPhase): number {
  return CORE_TASK_PHASES.indexOf(phase);
}

export function formatElapsedSeconds(startedAt: number, now: number = Date.now()): string {
  const diffMs = Math.max(0, now - startedAt);
  const seconds = diffMs / 1000;
  return `${seconds.toFixed(1)}s`;
}

export function buildActiveCoreTask(opts: {
  prompt: string;
  agent?: string;
  raceAgents?: string[];
  startedAt?: number;
}): ActiveCoreTask {
  const raceLanes = (opts.raceAgents ?? []).map((l) => l.trim()).filter(Boolean);
  const isRace = raceLanes.length >= 2;
  const lanes = isRace
    ? raceLanes
    : [opts.agent && opts.agent.trim() ? opts.agent.trim() : 'auto'];

  return {
    prompt: opts.prompt.trim(),
    isRace,
    lanes,
    startedAt: opts.startedAt ?? Date.now(),
    phase: 'worktree',
  };
}
