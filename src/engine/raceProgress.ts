export type CoreTaskPhase = 'worktree' | 'running' | 'verifying';
export type CoreLaneRuntimeStatus = 'worktree' | 'running' | 'verifying' | 'done' | 'error';

export interface CoreLaneRuntimeState {
  status: CoreLaneRuntimeStatus;
  detail?: string;
  verdict?: string;
  seconds?: number;
}

export interface RatCoreProgressEvent {
  phase?: CoreTaskPhase;
  lane?: string;
  laneStatus?: CoreLaneRuntimeStatus;
  detail?: string;
  verdict?: string;
  seconds?: number;
  completedLanes?: number;
  totalLanes?: number;
}

export interface ActiveCoreTask {
  prompt: string;
  isRace: boolean;
  lanes: string[];
  startedAt: number;
  phase: CoreTaskPhase;
  phaseDetail?: string;
  laneStates: Record<string, CoreLaneRuntimeState>;
  completedLanes: number;
  totalLanes: number;
  progressRatio: number;
  liveFeedback: boolean;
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
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  // Races run for minutes: "5m 12s" reads at a glance, "312.4s" does not.
  const whole = Math.floor(seconds);
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = whole % 60;
  return h > 0 ? `${h}h ${m}m ${s}s` : `${m}m ${s}s`;
}

export function computeRaceProgressRatio(opts: {
  phase: CoreTaskPhase;
  completedLanes: number;
  totalLanes: number;
  activeDetails?: number;
}): number {
  const total = Math.max(1, opts.totalLanes);
  const completed = Math.max(0, Math.min(total, opts.completedLanes));
  if (opts.phase === 'worktree') {
    return 0.18;
  }
  if (opts.phase === 'verifying') {
    return completed >= total ? 0.92 : 0.84;
  }
  // Running phase: 0.30 base + up to 0.54 scaled by completed lanes + small live step signal
  const laneShare = (completed / total) * 0.54;
  const stepPulse = opts.activeDetails && opts.activeDetails > 0 ? Math.min(0.08, opts.activeDetails * 0.02) : 0;
  return Number(Math.min(0.88, 0.30 + laneShare + stepPulse).toFixed(3));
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

  const laneStates: Record<string, CoreLaneRuntimeState> = {};
  for (const lane of lanes) {
    laneStates[lane] = { status: 'worktree' };
  }

  return {
    prompt: opts.prompt.trim(),
    isRace,
    lanes,
    startedAt: opts.startedAt ?? Date.now(),
    phase: 'worktree',
    phaseDetail: isRace ? `preparing ${lanes.length} worktrees` : 'preparing worktree',
    laneStates,
    completedLanes: 0,
    totalLanes: lanes.length,
    progressRatio: computeRaceProgressRatio({
      phase: 'worktree',
      completedLanes: 0,
      totalLanes: lanes.length,
    }),
    liveFeedback: false,
  };
}

export function applyRaceProgressEvent(
  task: ActiveCoreTask,
  event: RatCoreProgressEvent
): ActiveCoreTask {
  const nextPhase: CoreTaskPhase =
    event.phase === 'worktree' || event.phase === 'running' || event.phase === 'verifying'
      ? event.phase
      : task.phase;

  const nextLaneStates: Record<string, CoreLaneRuntimeState> = { ...task.laneStates };
  const nextLanes = [...task.lanes];

  if (typeof event.lane === 'string' && event.lane.trim()) {
    const laneName = event.lane.trim();
    // If single-lane task started as 'auto' and rat resolved concrete lane, replace cleanly
    if (!task.isRace && nextLanes.length === 1 && nextLanes[0] === 'auto' && laneName !== 'auto') {
      delete nextLaneStates['auto'];
      nextLanes[0] = laneName;
    } else if (!nextLanes.includes(laneName)) {
      nextLanes.push(laneName);
    }

    const prevLane = nextLaneStates[laneName] ?? { status: 'running' };
    const laneStatus: CoreLaneRuntimeStatus =
      event.laneStatus === 'worktree' ||
      event.laneStatus === 'running' ||
      event.laneStatus === 'verifying' ||
      event.laneStatus === 'done' ||
      event.laneStatus === 'error'
        ? event.laneStatus
        : nextPhase === 'worktree'
          ? 'worktree'
          : 'running';

    nextLaneStates[laneName] = {
      status: laneStatus,
      detail: typeof event.detail === 'string' && event.detail.trim() ? event.detail.trim() : prevLane.detail,
      verdict: typeof event.verdict === 'string' ? event.verdict : prevLane.verdict,
      seconds: typeof event.seconds === 'number' && Number.isFinite(event.seconds) ? event.seconds : prevLane.seconds,
    };
  }

  const totalLanes = Math.max(
    nextLanes.length,
    typeof event.totalLanes === 'number' && event.totalLanes > 0 ? Math.round(event.totalLanes) : task.totalLanes
  );

  const countedDone = Object.values(nextLaneStates).filter(
    (s) => s.status === 'done' || s.status === 'error'
  ).length;
  const completedLanes = Math.max(
    countedDone,
    typeof event.completedLanes === 'number' && Number.isFinite(event.completedLanes)
      ? Math.max(0, Math.round(event.completedLanes))
      : task.completedLanes
  );

  const activeDetails = Object.values(nextLaneStates).filter((s) => Boolean(s.detail)).length;
  const progressRatio = Math.max(
    task.progressRatio,
    computeRaceProgressRatio({
      phase: nextPhase,
      completedLanes,
      totalLanes,
      activeDetails,
    })
  );

  return {
    ...task,
    lanes: nextLanes,
    phase: nextPhase,
    phaseDetail:
      typeof event.detail === 'string' && event.detail.trim()
        ? event.detail.trim()
        : task.phaseDetail,
    laneStates: nextLaneStates,
    completedLanes,
    totalLanes,
    progressRatio,
    liveFeedback: true,
  };
}
